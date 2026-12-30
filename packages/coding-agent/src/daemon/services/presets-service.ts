/**
 * PresetsService — agent presets as an L2 daemon service.
 *
 * Seam:
 * - Input: `presets.*` (settings editor) and `agentPresets.*` (declarative
 *   preset surface) routes, the presets directory, the session/header store for
 *   per-session selection, and the extension registry that contributes preset
 *   sources.
 *
 *   `modes.*` was the old spelling of the `presets.*` routes; the daemon still
 *   answers it so an older client keeps working, but nothing in-tree uses it.
 * - Output: summary rows, one preset's full document, validation verdicts, and
 *   save/delete/select acks. Every write broadcasts `modes-changed`.
 * - Lifecycle: reads go through the host's `PresetRegistry` (layered lookup
 *   file > profile > session > static extension modes, with its resolved
 *   cache); writes land in the profile patch and invalidate that registry
 *   before broadcasting `modes-changed`.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import { discoverMarkdownAgentPresets, findMarkdownAgentPreset } from "../../presets/markdown-agents";
import { listAllPresets, PresetRegistry, presetUsableIn } from "../../presets/registry";
import type { DaemonSessionHost } from "../session-host";
import type { DaemonService } from "./types";

/** Extension row these presets need: identity, mount path, and the
 *  kind/state pair `collectExtensionModes` filters on. */
export interface KnownExtension {
	id: string;
	kind: string;
	state: string;
	path: string;
}

export interface PresetsServiceDeps {
	/** The one preset directory file-backed presets live in. */
	modesDir(): string;
	/** Home whose profile holds preset declarations. Overridable so a harness
	 *  writes into its own tree instead of the user's profile. */
	homeDir?(): string;
	knownExtensions(): Promise<readonly KnownExtension[]>;
	broadcastModesChanged(): void;
	/** The host-owned preset registry (DaemonSessionHost constructs the
	 *  daemon singleton). Absent in standalone harnesses: the service then
	 *  builds a local registry from the deps above — same semantics, no
	 *  sharing with session resolves. */
	presetRegistry?: PresetRegistry;
}

export type { ListAllPresetsDeps, PresetSummaryRow } from "../../presets/registry";
export { listAllPresets, presetUsableIn };

export class PresetsService implements DaemonService {
	readonly key = "presets";
	readonly routes = {
		"presets.list": "list",
		"presets.getDefault": "getDefault",
		"presets.setDefault": "setDefault",
		"presets.get": "get",
		"presets.save": "save",
		"presets.delete": "remove",
		"presets.validate": "validate",
		"modes.list": "list",
		"modes.getDefault": "getDefault",
		"modes.setDefault": "setDefault",
		"modes.get": "get",
		"modes.save": "save",
		"modes.delete": "remove",
		"modes.validate": "validate",
		"agentPresets.list": "agentPresets",
		"agentPresets.read": "agentPreset",
		"agentPresets.select": "selectAgentPreset",
	} as const;

	private readonly host: Pick<DaemonSessionHost, "cwd" | "get" | "persistHeaderPatch"> & PresetsServiceDeps;
	/** The layered preset read side: injected host singleton in the daemon,
	 *  a deps-built local registry in standalone harnesses. */
	readonly #registry: PresetRegistry;

	constructor(host: Pick<DaemonSessionHost, "cwd" | "get" | "persistHeaderPatch"> & PresetsServiceDeps) {
		this.host = host;
		this.#registry =
			host.presetRegistry ??
			new PresetRegistry({
				modesDir: () => host.modesDir(),
				cwd: () => host.cwd(),
				homeDir: () => host.homeDir?.() ?? os.homedir(),
			});
	}

	/** The read scope for this service's routes: host cwd + injected home,
	 *  matching the profile partition the registry preloads for them. */
	#scope(): { cwd: string; homeDir: string } {
		return { cwd: this.host.cwd(), homeDir: this.#home() };
	}

	/** P0-② 挂载校验：白名单扩展实际加载 + 槽位组件编译。不建会话
	 *  （standingKeyFor 即「真实挂载但不建 agent」）。 */
	async #validateModeMounting(def: { extensions?: string[] }, errors: string[]): Promise<void> {
		const extensions = def.extensions ?? [];
		if (extensions.length === 0) return;
		const cwd = this.host.cwd();
		const { loadExtensions } = await import("../../extensibility/extensions/loader");
		const { validateExtensionComponents } = await import("../extension-artifact-compiler");
		const known = await this.host.knownExtensions();
		for (const id of extensions) {
			const entry = known.find(e => e.id === id);
			if (!entry) continue; // 未找到已由 validateMode 报
			const result = await loadExtensions([entry.path], cwd);
			if (result.errors.length > 0) {
				for (const err of result.errors) errors.push(`扩展 "${id}" 加载失败: ${err.error}`);
				continue;
			}
			const ext = result.extensions[0];
			if (!ext) {
				errors.push(`扩展 "${id}" 加载后为空`);
				continue;
			}
			const bad = await validateExtensionComponents(ext);
			for (const c of bad) errors.push(`扩展 "${id}" 组件 "${c.moduleUrl}" 编译失败: ${c.error}`);
		}
	}

	async list(params: unknown): Promise<unknown> {
		const dir = this.host.modesDir();
		const modes = await this.#registry.listAll({
			modesDir: () => dir,
			homeDir: () => this.#home(),
			cwd: () => this.host.cwd(),
			knownExtensions: () => this.host.knownExtensions(),
		});
		return { modes, modesDir: dir };
	}

	async getDefault(params: unknown): Promise<unknown> {
		const { readDefaultPresetId } = await import("../../extensibility/plugins/profile/profile-presets");
		return { id: await readDefaultPresetId(this.host.cwd(), os.homedir()) };
	}

	async setDefault(params: unknown): Promise<unknown> {
		const p = (params ?? {}) as { id?: unknown };
		if (typeof p.id !== "string" || p.id === "") throw new Error("mode id is required");
		const { writeDefaultPresetId } = await import("../../extensibility/plugins/profile/profile-presets");
		const id = await writeDefaultPresetId(this.host.cwd(), os.homedir(), p.id);
		this.host.broadcastModesChanged();
		return { ok: true, id };
	}

	/** The home profile declarations belong to (a harness may redirect it). */
	#home(): string {
		return this.host.homeDir?.() ?? os.homedir();
	}

	async get(params: unknown): Promise<unknown> {
		// 单预设完整定义(设置页编辑器用):presets.list 是摘要,编辑页
		// 按需拉完整(含 prompt 区块数组/settings 覆盖)。
		const { ensureModeTemplates } = await import("../../presets/resolve");
		const p = (params ?? {}) as { id: string };
		const dir = this.host.modesDir();
		ensureModeTemplates(dir);
		// Through the registry's layered lookup (file > profile > static
		// extension modes): the extension code layer used to be missing
		// here, so a preset `presets.list` showed could `Unknown mode` on get.
		const scope = this.#scope();
		await this.#registry.ensureProfile(scope.cwd, scope.homeDir);
		const def = this.#registry.lookup(p.id, scope);
		if (!def) throw new Error(`Unknown mode: ${p.id}`);
		return def;
	}

	async save(params: unknown): Promise<unknown> {
		// 保存 = 校验(结构 + 环/悬空 + 扩展存在性)→ 写文件 → 广播。
		const {
			loadModeFile,
			resolveMode,
			validateMode,
			MODE_ID_PATTERN,
			modeFilePath,
			ensureModeTemplates,
			BUILTIN_MODE_TEMPLATES,
		} = await import("../../presets/resolve");
		const p = (params ?? {}) as {
			id: string;
			label?: string;
			description?: string;
			extends?: string[];
			extensions?: string[];
			prompt?: unknown[];
			promptComplete?: boolean;
			runtimeContext?: boolean;
			settings?: Record<string, unknown>;
		};
		if (!MODE_ID_PATTERN.test(p.id)) throw new Error(`invalid mode id: ${p.id}`);
		// 内置预设(work/chat/design/creator)不可被保存覆盖(
		// system preset 对齐:shipped 预设属于部署,authoring 拒绝写)。
		// 与 modes.delete 同一 guard;手改磁盘文件仍允许(文件级自由)。
		if (p.id in BUILTIN_MODE_TEMPLATES) {
			throw new Error(`built-in preset "${p.id}" cannot be overwritten — copy it to a new id instead`);
		}
		const dir = this.host.modesDir();
		ensureModeTemplates(dir);
		const knownExtensions = (await this.host.knownExtensions()).map(e => e.id);
		const def = {
			id: p.id,
			label: p.label,
			description: p.description,
			extends: p.extends,
			extensions: p.extensions,
			prompt: p.prompt as never,
			promptComplete: p.promptComplete,
			runtimeContext: p.runtimeContext,
			settings: p.settings,
		};
		const errors = validateMode(def as never, { knownExtensions });
		if (errors.length > 0) throw new Error(`mode validation failed:\n${errors.join("\n")}`);
		// 环/悬空引用经 resolveMode 验证(knownExtensions 同样参与)。
		// 新建时文件尚不存在 —— 顶层 id 用内存 def(否则 load 命中
		// undefined 报"未定义的预设"),继承链其余 id 仍走文件。
		resolveMode(p.id, mid => (mid === p.id ? (def as never) : loadModeFile(dir, mid)), {
			knownExtensions,
		});
		// A preset is one declaration row in the profile patch — the same place any
		// Cordis plugin declaration lives. The row id is derived from the preset id,
		// so a save always rewrites that declaration instead of appending another.
		const { writeProfilePreset } = await import("../../extensibility/plugins/profile/profile-presets");
		await writeProfilePreset(this.host.cwd(), this.#home(), def as never, 0);
		// 写后失效先于广播:任何会话(含在役)的下一次 resolve 都不得再命中
		// 旧定义——resolved 缓存与 profile 预载分区一并丢弃,读路由按需重载。
		this.#registry.invalidateAll();
		this.host.broadcastModesChanged();
		return { ok: true };
	}

	async remove(params: unknown): Promise<unknown> {
		const { listModeIds, loadModeFile, modeFilePath, MODE_ID_PATTERN, BUILTIN_MODE_TEMPLATES } =
			await import("../../presets/resolve");
		const p = (params ?? {}) as { id: string };
		if (!MODE_ID_PATTERN.test(p.id)) throw new Error(`invalid mode id: ${p.id}`);
		// 内置预设(work/chat/design/creator)不可删。
		if (p.id in BUILTIN_MODE_TEMPLATES) throw new Error(`built-in preset "${p.id}" cannot be deleted`);
		const dir = this.host.modesDir();
		const referencing = listModeIds(dir).filter(
			other => other !== p.id && (loadModeFile(dir, other)?.extends ?? []).includes(p.id),
		);
		if (referencing.length > 0) {
			throw new Error(`mode "${p.id}" is referenced by: ${referencing.join(", ")}`);
		}
		const { removeProfilePreset } = await import("../../extensibility/plugins/profile/profile-presets");
		await removeProfilePreset(this.host.cwd(), this.#home(), p.id);
		// 写后失效先于广播（同 save）：在役会话也不得再 resolve 到已删行。
		this.#registry.invalidateAll();
		this.host.broadcastModesChanged();
		return { ok: true };
	}

	async validate(params: unknown): Promise<unknown> {
		const { resolveMode, validateMode, MODE_ID_PATTERN } = await import("../../presets/resolve");
		const p = (params ?? {}) as { id: string };
		if (!MODE_ID_PATTERN.test(p.id)) return { valid: false, errors: [`invalid mode id: ${p.id}`] };
		const knownExtensions = (await this.host.knownExtensions()).map(e => e.id);
		const errors: string[] = [];
		try {
			// Same layered lookup as get (file > profile > static extension
			// modes): the extension layer used to be missing here too.
			const scope = this.#scope();
			await this.#registry.ensureProfile(scope.cwd, scope.homeDir);
			const def = this.#registry.lookup(p.id, scope);
			if (!def) errors.push(`mode "${p.id}" not found`);
			else {
				errors.push(...validateMode(def as never, { knownExtensions }));
				// The preset under test resolves to the looked-up definition
				// itself; its extends chain then walks the registry layers.
				resolveMode(p.id, mid => (mid === p.id ? (def as never) : this.#registry.lookup(mid, scope)), {
					knownExtensions,
				});
				// P0-② 挂载校验:白名单扩展
				// 实际加载 + 槽位组件编译。不建会话(standingKeyFor 即
				// "真实挂载但不建 agent")。
				await this.#validateModeMounting(def as never, errors);
			}
		} catch (error) {
			errors.push(String((error as Error).message));
		}
		return errors.length > 0 ? { valid: false, errors } : { valid: true };
	}

	async agentPresets(params: unknown): Promise<unknown> {
		// Every declarative preset source — file presets, profile presets,
		// extension modes, and read-only markdown agents discovered from
		// workspace `.agents/agents/*.md` and installed plugin `agents/*.md`
		// directories. File/profile/extension presets win an id collision.
		const { listModeIds, loadModeFile, ensureModeTemplates, BUILTIN_MODE_TEMPLATES } =
			await import("../../presets/resolve");
		const { readDefaultPresetId, collectProfilePresetDefinitions } =
			await import("../../extensibility/plugins/profile/profile-presets");
		const { listHostExtensionModes } = await import("../../extensibility/extensions/host-modes");
		const p = (params ?? {}) as { cwd?: string };
		const cwd = typeof p.cwd === "string" && p.cwd.trim() ? p.cwd.trim() : this.host.cwd();
		const dir = this.host.modesDir();
		ensureModeTemplates(dir);
		const home = this.#home();
		const defaultId = await readDefaultPresetId(cwd, home);
		const presets: Array<{
			id: string;
			name: string;
			description?: string;
			order: number;
			default: boolean;
			builtin?: boolean;
			source: "file" | "profile" | "extension" | "workspace" | `plugin:${string}`;
		}> = [];
		const seen = new Set<string>();
		for (const [index, id] of listModeIds(dir).entries()) {
			const def = loadModeFile(dir, id);
			presets.push({
				id,
				name: def?.label ?? id,
				description: def?.description,
				order: index,
				default: id === defaultId,
				builtin: id in BUILTIN_MODE_TEMPLATES,
				source: "file",
			});
			seen.add(id);
		}
		for (const def of await collectProfilePresetDefinitions(cwd, home)) {
			if (seen.has(def.id)) continue;
			presets.push({
				id: def.id,
				name: def.label ?? def.id,
				description: def.description,
				order: presets.length,
				default: def.id === defaultId,
				builtin: false,
				source: "profile",
			});
			seen.add(def.id);
		}
		for (const { mode } of listHostExtensionModes()) {
			if (seen.has(mode.id)) continue;
			presets.push({
				id: mode.id,
				name: mode.label ?? mode.id,
				description: mode.description,
				order: 1000 + presets.length,
				default: mode.id === defaultId,
				builtin: false,
				source: "extension",
			});
			seen.add(mode.id);
		}
		for (const agent of discoverMarkdownAgentPresets(cwd, home)) {
			if (seen.has(agent.id)) continue;
			presets.push({
				id: agent.id,
				name: agent.name,
				description: agent.description,
				order: 2000 + presets.length,
				default: agent.id === defaultId,
				builtin: false,
				source: agent.source,
			});
			seen.add(agent.id);
		}
		return { presets };
	}

	async agentPreset(params: unknown): Promise<unknown> {
		// The preset's document. File presets return their YAML bytes; profile
		// and extension presets are serialized here (dynamic prompt text is
		// shown as a placeholder, never as code); markdown agents return their
		// source markdown document verbatim.
		const { loadModeFile, modeFilePath, ensureModeTemplates } = await import("../../presets/resolve");
		const { collectProfilePresetDefinitions } = await import("../../extensibility/plugins/profile/profile-presets");
		const { listHostExtensionModes } = await import("../../extensibility/extensions/host-modes");
		const p = (params ?? {}) as { agentPreset?: string; id?: string; cwd?: string };
		const id = p.agentPreset ?? p.id;
		if (typeof id !== "string" || id === "") throw new Error("agentPreset is required");
		const cwd = typeof p.cwd === "string" && p.cwd.trim() ? p.cwd.trim() : this.host.cwd();
		const dir = this.host.modesDir();
		ensureModeTemplates(dir);
		if (loadModeFile(dir, id)) {
			return { id, document: fs.readFileSync(modeFilePath(dir, id), "utf8"), source: "file" };
		}
		const home = this.#home();
		const profile = (await collectProfilePresetDefinitions(cwd, home)).find(def => def.id === id);
		if (profile) return { id, document: `${Bun.YAML.stringify(profile, null, 2)}\n`, source: "profile" };
		const mode = listHostExtensionModes().find(entry => entry.mode.id === id)?.mode;
		if (mode) {
			const document = {
				...mode,
				prompt: mode.prompt?.map(section => ({
					...section,
					text: typeof section.text === "string" ? section.text : "<dynamic>",
				})),
			};
			return { id, document: `${Bun.YAML.stringify(document, null, 2)}\n`, source: "extension" };
		}
		const mdAgent = findMarkdownAgentPreset(id, cwd, home);
		if (mdAgent) {
			return {
				id: mdAgent.id,
				document: fs.readFileSync(mdAgent.filePath, "utf8"),
				source: mdAgent.source,
			};
		}
		throw new Error(`Unknown agent preset: ${id}`);
	}

	async selectAgentPreset(params: unknown): Promise<unknown> {
		// Switch the session's preset and persist it in the session header
		// (stored as `modeId`, read back as agentPreset).
		const p = (params ?? {}) as { sessionId?: string; agentPreset?: string | null };
		if (typeof p.sessionId !== "string" || p.sessionId === "") throw new Error("sessionId is required");
		const id = p.agentPreset ?? null;
		const live = this.host.get(p.sessionId);
		if (live) {
			const result = await live.agentSession.setMode(id, { hot: true });
			if (!result.ok) throw new Error(result.error ?? "preset switch failed");
			if (!result.deferred) this.host.persistHeaderPatch(p.sessionId, { agentPreset: id });
			return { ok: true, deferred: result.deferred === true, agentPreset: id };
		}
		if (!this.host.persistHeaderPatch(p.sessionId, { agentPreset: id })) {
			throw new Error(`Unknown session: ${p.sessionId}`);
		}
		return { ok: true, persisted: true, agentPreset: id };
	}
}
