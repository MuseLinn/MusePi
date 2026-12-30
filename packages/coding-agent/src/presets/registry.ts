/**
 * PresetRegistry — the ONE read side every preset consumer resolves through.
 *
 * Lookup order (first hit wins), the single place this order lives:
 *   1. file      — `<modesDir>/<id>.json`, read fresh; resolved results are
 *                  cached with lazy mtime invalidation over every file the
 *                  extends chain touched (the old `createModeResolver`
 *                  discipline, now registry-owned).
 *   2. profile   — bundle-declared preset definitions. Collecting them is
 *                  async (profile projection), so they are PRELOADED into a
 *                  partition map by {@link PresetRegistry.ensureProfile} and
 *                  `lookup` stays synchronous. See the preload note there:
 *                  callers needing this layer must await `ensureProfile`
 *                  first — the registry never collects behind `lookup`'s back.
 *   3. session   — a live provider function supplied per session scope
 *                  (the session runner's extension modes, or the initially
 *                  loaded set before the runner exists). It is called fresh
 *                  on every lookup and is NEVER snapshot-cached: resolved
 *                  entries for a scope are keyed by the scope's
 *                  `sessionVersion()` fingerprint, so a hot enable/disable
 *                  that changes the session layer simply misses the cache.
 *   4. static    — host-registered extension modes
 *                  (`listHostExtensionModes`), read live on every lookup;
 *                  the resolved-cache key carries their fingerprint too, so
 *                  a host mount/unmount also misses rather than serving a
 *                  stale resolution.
 *
 * One registry per daemon: `DaemonSessionHost` constructs it and injects it
 * into `PresetsService` and (through session-create options) the sdk session
 * face. A standalone sdk session without an injected registry builds a
 * session-local one with the same semantics.
 *
 * Writes stay with their owners (PresetsService's profile-row writes,
 * hand-edited files); the registry only invalidates — see `invalidateAll`.
 */
import { statSync } from "node:fs";
import { listHostExtensionModes } from "../extensibility/extensions/host-modes";
import { findMarkdownAgentPreset, markdownAgentToModeDefinition } from "./markdown-agents";
import {
	ensureModeTemplates,
	listModeIds,
	loadModeFile,
	type ModeDefinition,
	ModeError,
	modeFilePath,
	type ResolvedMode,
	resolveMode,
} from "./resolve";

export interface PresetRegistryDeps {
	/** The one preset directory file-backed presets live in. */
	modesDir(): string;
	/** Default cwd for the profile partition when a scope carries none. */
	cwd(): string;
	/** Home whose profile holds preset declarations. */
	homeDir(): string;
}

/**
 * Per-session read scope layered over the registry: the live session modes
 * plus the version fingerprint that keys their resolved-cache entries.
 * `cwd`/`homeDir` select the profile partition (preloaded via
 * `ensureProfile`); absent means the registry's own deps.
 */
export interface PresetResolveScope {
	cwd?: string;
	homeDir?: string;
	/** Live session-layer lookup (runner/initial extension modes). Called
	 *  fresh on every lookup — the registry never snapshots its results
	 *  into an unversioned cache. */
	sessionMode?: (modeId: string) => ModeDefinition | undefined;
	/** Fingerprint of the session layer's current contents. When it
	 *  changes, resolved entries computed against the old layer miss.
	 *  Absent = session layer treated as versionless (daemon scope). */
	sessionVersion?: () => string;
}

/** Short content hash for cache-key fingerprints (collision ⇒ one extra
 *  stale-free resolve miss is impossible: a collision only risks serving the
 *  entry computed for identical inputs, which is the same entry). */
function fingerprint(text: string): string {
	let hash = 5381;
	for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
	return hash.toString(36);
}

export class PresetRegistry {
	readonly #deps: PresetRegistryDeps;
	/** Preloaded profile partitions: `${cwd}\0${home}` → definitions by id. */
	readonly #profilePartitions = new Map<string, Map<string, ModeDefinition>>();
	/** In-flight `ensureProfile` collects, single-flight per partition. */
	readonly #profileInflight = new Map<string, Promise<void>>();
	/** Resolved-mode cache, keyed by layer fingerprints + mode id. */
	readonly #resolved = new Map<string, ResolvedMode>();
	/** File-layer mtimes of every file the cached resolutions touched. */
	readonly #mtimes = new Map<string, number>();

	constructor(deps: PresetRegistryDeps) {
		this.#deps = deps;
	}

	/**
	 * Preload one profile partition so synchronous `lookup` can see the
	 * profile layer.
	 *
	 * PROFILE PRELOAD POINT — the only place profile definitions enter the
	 * registry. `lookup`/`resolve` are sync and deliberately read ONLY the
	 * preloaded partition: a caller that needs profile presets must
	 * `await ensureProfile(cwd)` first (daemon startup's preset preload loop,
	 * the host session-create path, PresetsService reads, and the sdk's
	 * initial resolve all do). Re-ensuring re-collects (single-flight), so
	 * freshness matches the old collect-per-call sites; when the collected
	 * partition differs from the preloaded one, resolved entries are dropped.
	 */
	async ensureProfile(cwd: string = this.#deps.cwd(), homeDir: string = this.#deps.homeDir()): Promise<void> {
		const key = `${cwd}\u0000${homeDir}`;
		const inflight = this.#profileInflight.get(key);
		if (inflight) return inflight;
		const pending = (async () => {
			const { collectProfilePresetDefinitions } = await import("../extensibility/plugins/profile/profile-presets");
			const defs = await collectProfilePresetDefinitions(cwd, homeDir);
			const partition = new Map(defs.map(def => [def.id, def]));
			const previous = this.#profilePartitions.get(key);
			this.#profilePartitions.set(key, partition);
			if (previous && fingerprint(JSON.stringify([...previous.values()])) !== fingerprint(JSON.stringify(defs))) {
				this.#resolved.clear();
			}
		})();
		this.#profileInflight.set(key, pending);
		try {
			await pending;
		} finally {
			this.#profileInflight.delete(key);
		}
	}

	#profilePartition(scope?: PresetResolveScope): Map<string, ModeDefinition> | undefined {
		const cwd = scope?.cwd ?? this.#deps.cwd();
		const homeDir = scope?.homeDir ?? this.#deps.homeDir();
		return this.#profilePartitions.get(`${cwd}\u0000${homeDir}`);
	}

	/** Fingerprint of the static (host-registered) extension layer, read live. */
	#staticFingerprint(): string {
		const hosted = listHostExtensionModes();
		if (hosted.length === 0) return "";
		return fingerprint(hosted.map(entry => `${entry.extensionId}\u0000${JSON.stringify(entry.mode)}`).join("\u0000"));
	}

	/**
	 * The one preset definition lookup: file > profile (preloaded) >
	 * session (live provider) > static host modes. Synchronous; the profile
	 * layer is whatever `ensureProfile` last loaded for the scope's
	 * partition — an unpreloaded partition simply misses that layer.
	 * Copies are returned for the profile/static layers so callers cannot
	 * mutate registry-owned definitions.
	 */
	lookup(modeId: string, scope?: PresetResolveScope): ModeDefinition | undefined {
		const dir = this.#deps.modesDir();
		const file = loadModeFile(dir, modeId);
		if (file !== undefined) return file;
		const profile = this.#profilePartition(scope)?.get(modeId);
		if (profile !== undefined) return { ...profile };
		const session = scope?.sessionMode?.(modeId);
		if (session !== undefined) return session;
		const hosted = listHostExtensionModes().find(entry => entry.mode.id === modeId);
		if (hosted) return { ...hosted.mode } as ModeDefinition;
		const cwd = scope?.cwd ?? this.#deps.cwd();
		const homeDir = scope?.homeDir ?? this.#deps.homeDir();
		const mdAgent = findMarkdownAgentPreset(modeId, cwd, homeDir);
		return mdAgent ? markdownAgentToModeDefinition(mdAgent) : undefined;
	}

	/** File-layer freshness: any touched file whose mtime moved (or vanished)
	 *  drops the whole resolved cache — the createModeResolver discipline. */
	#refreshIfStale(): void {
		const dir = this.#deps.modesDir();
		for (const [cachedId, mtime] of this.#mtimes) {
			let current: number;
			try {
				current = statSync(modeFilePath(dir, cachedId)).mtimeMs;
			} catch {
				this.#mtimes.clear();
				this.#resolved.clear();
				return;
			}
			if (current !== mtime) {
				this.#mtimes.clear();
				this.#resolved.clear();
				return;
			}
		}
	}

	/**
	 * Resolve one preset through the layered lookup, with extends-chain
	 * expansion (`resolveMode`). Results are cached under layer
	 * fingerprints (session version + static layer) and returned as copies,
	 * so a cached resolution is never handed to two callers by reference.
	 * Unknown ids throw `ModeError` listing the file layer's ids, exactly
	 * as `createModeResolver` did.
	 */
	resolve(modeId: string, scope?: PresetResolveScope): ResolvedMode {
		this.#refreshIfStale();
		const scopeCwd = scope?.cwd ?? this.#deps.cwd();
		const scopeHome = scope?.homeDir ?? this.#deps.homeDir();
		const key = `${scopeCwd}\u0000${scopeHome}\u0000${scope?.sessionVersion?.() ?? ""}\u0000${this.#staticFingerprint()}\u0000${modeId}`;
		const hit = this.#resolved.get(key);
		if (hit) return structuredClone(hit);
		const dir = this.#deps.modesDir();
		const touched = new Set<string>();
		const load = (mid: string): ModeDefinition | undefined => {
			touched.add(mid);
			return this.lookup(mid, scope);
		};
		const effectiveModeId = modeId === "creator" && load("creator") === undefined ? "work" : modeId;
		if (load(effectiveModeId) === undefined) {
			const available = listModeIds(dir).join(", ") || "none";
			throw new ModeError(`未找到预设(available: ${available})`, modeId);
		}
		const out = resolveMode(effectiveModeId, load);
		for (const mid of touched) {
			// Pure profile/session/static modes have no file to stamp; their
			// layers invalidate through fingerprints and `invalidateAll`.
			try {
				this.#mtimes.set(mid, statSync(modeFilePath(dir, mid)).mtimeMs);
			} catch {
				/* ENOENT: not a file-layer mode */
			}
		}
		this.#resolved.set(key, out);
		return structuredClone(out);
	}

	/**
	 * Drop every cache this registry owns: resolved entries, file mtimes,
	 * and preloaded profile partitions. Call after any write that changes
	 * what resolution would return (preset save/delete, profile edits) —
	 * the next `ensureProfile` re-preloads the profile layer. Session-layer
	 * freshness does NOT depend on this (version fingerprints handle it).
	 */
	invalidateAll(): void {
		this.#resolved.clear();
		this.#mtimes.clear();
		this.#profilePartitions.clear();
	}

	/** Authoritative enumeration; see {@link listAllPresets}. */
	listAll(deps: ListAllPresetsDeps): Promise<PresetSummaryRow[]> {
		return listAllPresets(deps);
	}
}

/**
 * One preset row from {@link listAllPresets}. `origin` names the layer that
 * won the id; `usable` is false only when the winning layer's definition
 * could not be read (a file preset whose document failed to parse).
 */
export interface PresetSummaryRow {
	id: string;
	builtin: boolean;
	label?: string;
	description?: string;
	extends: string[];
	extensions?: string[];
	hasPrompt: boolean;
	promptComplete: boolean;
	settingsKeys: string[];
	plugins?: { name: string; id?: string; enabled?: boolean }[];
	source?: "extension";
	origin: "file" | "profile" | "extension";
	usable: boolean;
	unusableReason?: string;
}

export interface ListAllPresetsDeps {
	modesDir(): string;
	homeDir(): string;
	cwd(): string;
	knownExtensions(): Promise<readonly PresetKnownExtension[]>;
}

/** Extension row enumeration needs: identity, mount path, and the
 *  kind/state pair `collectExtensionModes` filters on. */
export interface PresetKnownExtension {
	id: string;
	kind: string;
	state: string;
	path: string;
}

/**
 * The authoritative preset enumeration: every preset id visible to
 * resolution, first-hit deduped in resolver lookup order
 * (file > profile > extension code) — the ONE place that order lives.
 * `presets.list` renders these rows; other surfaces (bot duplicate
 * hard-check, catalog completeness tests) ask this same function what
 * exists instead of re-deriving it.
 */
export async function listAllPresets(deps: ListAllPresetsDeps): Promise<PresetSummaryRow[]> {
	const { listModeIds, loadModeFile: loadFile, BUILTIN_MODE_TEMPLATES } = await import("./resolve");
	const { t } = await import("../i18n/index.js");
	const dir = deps.modesDir();
	ensureModeTemplates(dir);
	// 读取面覆盖旧目录：升级后既有预设仍然出现，且同 id 时先读到的优先。
	const ids = listModeIds(dir);
	const modes: PresetSummaryRow[] = ids.map(id => {
		// A document that fails to parse used to fail the whole list; the row
		// now reads as unusable so one bad file cannot hide every preset.
		let def: ReturnType<typeof loadFile>;
		let unreadable = false;
		try {
			def = loadFile(dir, id);
		} catch {
			def = undefined;
			unreadable = true;
		}
		// 内置模板(work/chat/design/creator)显示名走 i18n(BUILT_IN_PRESET_KEYS
		// 对齐);用户自定义用文件 label。
		const builtinName = t(`preset ${id} name` as never);
		const builtinDesc = t(`preset ${id} description` as never);
		const isBuiltinLabel = !builtinName.startsWith("preset ");
		return {
			id,
			builtin: id in BUILTIN_MODE_TEMPLATES,
			label: isBuiltinLabel ? builtinName : (def?.label ?? id),
			description: isBuiltinLabel ? builtinDesc : def?.description,
			extends: def?.extends ?? [],
			extensions: def?.extensions,
			hasPrompt: (def?.prompt?.length ?? 0) > 0,
			promptComplete: def?.promptComplete === true,
			settingsKeys: Object.keys(def?.settings ?? {}),
			// The composition travels with the preset: which plugins it stacks,
			// in order, with the enable switch. A preset IS a plugin composition,
			// and a summary that carried only its prompt/settings could not answer
			// "what does switching to this preset install?".
			plugins: def?.plugins ?? [],
			origin: "file",
			usable: def !== undefined && !unreadable,
			...(unreadable ? { unusableReason: "preset document could not be read" } : {}),
		};
	});
	const seen = new Set(ids);
	const { collectProfilePresetDefinitions } = await import("../extensibility/plugins/profile/profile-presets");
	for (const def of await collectProfilePresetDefinitions(deps.cwd(), deps.homeDir())) {
		if (seen.has(def.id)) continue;
		seen.add(def.id);
		modes.push({
			id: def.id,
			builtin: false,
			label: def.label,
			description: def.description,
			extends: def.extends ?? [],
			extensions: def.extensions,
			hasPrompt: (def.prompt?.length ?? 0) > 0,
			promptComplete: def.promptComplete === true,
			settingsKeys: Object.keys(def.settings ?? {}),
			plugins: def.plugins ?? [],
			source: "extension",
			origin: "profile",
			usable: true,
		});
	}
	// 文件 > profile > 扩展代码层，与注册表 lookup 序一致（单点真源在此与 PresetRegistry.lookup）。
	const { collectExtensionModes } = await import("../daemon/extension-artifact-compiler");
	for (const em of await collectExtensionModes(await deps.knownExtensions(), deps.cwd())) {
		if (seen.has(em.id)) continue;
		seen.add(em.id);
		modes.push({ ...em, origin: "extension", usable: true });
	}
	return modes;
}

/**
 * Whether a preset id is in the enumerated set AND usable — the predicate
 * duplicate-hard-checks consume (dsbot `checkedPreset` parity).
 */
export function presetUsableIn(rows: readonly PresetSummaryRow[], presetId: string | undefined): boolean {
	if (!presetId) return true;
	const row = rows.find(candidate => candidate.id === presetId);
	return row?.usable ?? false;
}
