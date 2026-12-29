import { existsSync, readdirSync, readFileSync, realpathSync, type Stats, statSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import * as path from "node:path";
import {
	EXTENSION_HOST_MODULES,
	type ExtensionHostModuleDeclaration,
	matchExtensionHostModule,
} from "@musepi/collab-proto/extension-host-modules";
import { slotSeatKey } from "@musepi/collab-proto/extension-slots";
import { getExtensionArtifactCacheDir, logger } from "@musepi/pi-utils";
import type {
	ResolvedPluginTheme,
	ResolvedThemeWallpapers,
	ThemeLoadError,
	WallpaperSurfaceName,
} from "@musepi/pi-utils/ui-theme-schema";
import type { BunPlugin } from "bun";
import { LEGACY_EXTENSION_MODULE_KIND, PLUGIN_MODULE_KIND } from "../capability/extension-module";
import type { Extension } from "../extensibility/extensions/types";
import type { PresetPluginRow } from "../presets/resolve";
import {
	fallbackThemeSwatches,
	isReservedThemeName,
	resolveWallpaperSurface,
	sanitizeThemeSlug,
} from "./services/ui-theme-service";

/**
 * Renderer-side slot components: the daemon
 * compiles each extension-contributed component module to self-contained
 * ESM JavaScript (react bundled in) and serves the code through
 * `extensions.list`. The GUI dynamically imports it (blob: URL) and mounts
 * the default export into the named slot — enable/disable of the extension
 * takes effect on the next slot refresh.
 *
 * Track ownership: **serves both.** The slot compiler and the load-once cache
 * are keyed by entry path, which is the same identity both tracks use, so a
 * cordis plugin and a legacy extension contribute components through one
 * implementation. `loadExtensionOnce` runs the shared mount pipeline rather than
 * a track-specific loader, which is what keeps a class-shaped plugin loadable
 * here (see the note on that function).
 *
 * Trust model: an enabled extension already executes arbitrary code in the
 * daemon process; rendering its component in the GUI is the same trust
 * domain, not a new escalation.
 */

/**
 * How many plugin entry graphs may be imported at once, and how many
 * `Bun.build` compilations may run at once. Lists load ~120 plugin entries and
 * compile dozens of components in one `extensions.list`; running everything in
 * parallel would spike memory in the daemon, while running one at a time is
 * what made a cold boot take seconds. These bounds are engineering constants,
 * not user settings; tests read the peak counters below to prove the gates
 * hold.
 */
export const EXTENSION_LOAD_CONCURRENCY = 6;
export const EXTENSION_BUILD_CONCURRENCY = 4;

/** Counters for profiling and tests: where a cold `extensions.list` spent its time. */
export interface ExtensionArtifactStats {
	compileMemoryHits: number;
	compilePrebuiltHits: number;
	compileDiskHits: number;
	compileDiskMisses: number;
	compileJoins: number;
	builds: number;
	cacheWriteSuccesses: number;
	cacheWriteFailures: number;
	diskReadMs: number;
	buildMs: number;
	buildActive: number;
	buildPeak: number;
	loadMemoryHits: number;
	loadJoins: number;
	loadMisses: number;
	loadMs: number;
	loadActive: number;
	loadPeak: number;
	declarationCacheHits: number;
	declarationMemHits: number;
	declarationCacheMisses: number;
	declarationCacheWrites: number;
	declarationCacheWriteFailures: number;
	sourceStampWalks: number;
	sourceStampMs: number;
}

function emptyStats(): ExtensionArtifactStats {
	return {
		compileMemoryHits: 0,
		compilePrebuiltHits: 0,
		compileDiskHits: 0,
		compileDiskMisses: 0,
		compileJoins: 0,
		builds: 0,
		cacheWriteSuccesses: 0,
		cacheWriteFailures: 0,
		diskReadMs: 0,
		buildMs: 0,
		buildActive: 0,
		buildPeak: 0,
		loadMemoryHits: 0,
		loadJoins: 0,
		loadMisses: 0,
		loadMs: 0,
		loadActive: 0,
		loadPeak: 0,
		declarationCacheHits: 0,
		declarationMemHits: 0,
		declarationCacheMisses: 0,
		declarationCacheWrites: 0,
		declarationCacheWriteFailures: 0,
		sourceStampWalks: 0,
		sourceStampMs: 0,
	};
}

let artifactStats = emptyStats();

/** Snapshot of artifact compilation/load counters (test- and profile-readable). */
export function extensionArtifactStats(): ExtensionArtifactStats {
	return { ...artifactStats };
}

/** Reset counters (tests call this between scenarios). */
export function resetExtensionArtifactStats(): void {
	artifactStats = emptyStats();
}

/** Small FIFO gate; release hands the slot straight to the next waiter. */
function createGate(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
	let active = 0;
	const waiters: Array<() => void> = [];
	return async <T>(task: () => Promise<T>): Promise<T> => {
		if (active < limit) active += 1;
		else {
			await new Promise<void>(resolve => waiters.push(resolve));
		}
		try {
			return await task();
		} finally {
			const next = waiters.shift();
			if (next) next();
			else active -= 1;
		}
	};
}

const withLoadSlot = createGate(EXTENSION_LOAD_CONCURRENCY);
const withBuildSlot = createGate(EXTENSION_BUILD_CONCURRENCY);

function isActiveModuleEntry(entry: { kind: string; state: string; path: string }): boolean {
	return (
		(entry.kind === LEGACY_EXTENSION_MODULE_KIND || entry.kind === PLUGIN_MODULE_KIND) && entry.state === "active"
	);
}

/** One compiled slot component served to the renderer. */
export interface SlotComponent {
	slot: string;
	extensionId: string;
	label?: string;
	/** Self-contained ESM JavaScript (react bundled in). Empty on compile failure. */
	code: string;
	/** Compile error message (debug only — the renderer renders empty on failure). */
	error?: string;
	/** Component-scoped CSS (extracted from the component's own `import
	 *  "./x.css"` chains; rendered via a <style> tag by the host). */
	css?: string;
	/** Build-time artifact files backing this component. URL delivery hands the
	 *  file to the artifact origin instead of reading it; inline delivery reads
	 *  it once. Never serialized to a client. */
	codeFile?: string;
	cssFile?: string;
	/** List-slot render order (ascending; registration order otherwise). */
	order?: number;
	/** Entry identity within its slot (one dock entry per pill). */
	id?: string;
	availability?: "always" | "on-demand";
	/** conversation.chat.node seat: node kinds (transcriptNodeKind entryKey) this
	 *  renderer owns. No entryKinds -> does not participate in per-kind node
	 *  dispatch. Entry-key analog. */
	entryKinds?: string[];
	/** Keyed-seat dispatch key (entryKey analog), when the seat is keyed. */
	key?: string;
}

/** One compiled per-tool view served to the renderer (registerToolView —
 *  ). The GUI dispatches by tool name. */
export interface ToolViewItem {
	tool: string;
	extensionId: string;
	label?: string;
	/** Self-contained ESM JavaScript (react bundled in). Empty on compile failure. */
	code: string;
	/** Build-time artifact backing this view (see SlotComponent.codeFile). */
	codeFile?: string;
	cssFile?: string;
	/** Compile error message (the renderer falls back to the generic view). */
	error?: string;
	/** Component-scoped CSS (extracted like slot components). */
	css?: string;
}

/**
 * One widget type contributed by an active extension (registerWidget), for
 * extensions.list `widgets`. The metadata is serialized here — defaults is
 * invoked once — because the GUI registry needs plain data plus a module.
 */
/** One markdown block renderer contributed by an extension: the kind it claims
 *  plus its compiled renderer module. */
export interface MarkdownBlockViewItem {
	kind: string;
	extensionId: string;
	label: string;
	description?: string;
	code: string;
	css?: string;
	error?: string;
}

export interface WidgetViewItem {
	type: string;
	extensionId: string;
	label: string;
	description?: string;
	fields: Array<{
		key: string;
		type: "number" | "string" | "boolean" | "select";
		label?: string;
		options?: readonly string[];
		min?: number;
		max?: number;
		step?: number;
	}>;
	defaults: Record<string, unknown>;
	tone?: string;
	code: string;
	error?: string;
	css?: string;
}

/** One virtual skill declared by an active extension (registerSkill),
 *  merged into the daemon skills.list / extension center. */
export interface ExtensionSkillItem {
	name: string;
	description: string;
	content: string;
	hide?: boolean;
	/** Extension entry path that declared it (identity for _source). */
	extensionPath: string;
}
/** One status-bar segment contributed by an active extension
 *  (registerStatusBarSegment), in the extensions.list wire shape. The segment
 *  renders statically (`label`) in the GUI status bar after the built-in
 *  model/mode/context segments, ordered by `order`. */
export interface StatusBarSegmentItem {
	/** Unique segment id (`statusbar.seg.<id>` slot key). */
	id: string;
	/** Static display label. */
	label: string;
	/** Order among daemon-contributed segments (ascending; registration order otherwise). */
	order?: number;
	/** Forward-compat renderer hint for hosts that register named renderers. */
	renderKey?: string;
	/** Extension entry path that contributed it (identity). */
	extensionPath: string;
}
/** One scrollbar skin contributed by an active extension
 *  (registerScrollbarSkin), in the extensions.list wire shape. The GUI merges
 *  it over its built-in catalog by id; `extensionPath` is the identity used to
 *  drop it when the plugin unloads. */
export interface ScrollbarSkinItem {
	id: string;
	displayName: string;
	base: "gummy" | "pacman";
	colors: { accent: string; track: string; eaten: string };
	size: number;
	pacGlyph?: string | null;
	/** Extension entry path that contributed it (identity). */
	extensionPath: string;
}

export interface SendFlightCurveItem {
	id: string;
	displayName: string;
	position: {
		response: number;
		dampingFraction: number;
		initialVelocity?: number;
		delayMs?: number;
		maxOvershootPx?: number;
	};
	scale: {
		response: number;
		dampingFraction: number;
		initialVelocity?: number;
		delayMs?: number;
		maxOvershootPx?: number;
	};
	height: {
		response: number;
		dampingFraction: number;
		initialVelocity?: number;
		delayMs?: number;
		maxOvershootPx?: number;
	};
	surfacePulse?: { response: number; dampingFraction: number; delayMs?: number; amount: number };
	arcLiftPx: number;
	extensionPath: string;
}

export interface MotionEffectItem {
	id: string;
	displayName: string;
	base: "poof" | "comic-puff" | "ripple" | "spark" | "speedline";
	colors?: { primary?: string; secondary?: string };
	scale?: number;
	durationMs?: number;
	extensionPath: string;
}
/** One rail destination contributed by an active extension
 *  (registerDestination), in the extensions.list wire shape. The GUI merges it
 *  over its built-in left column by id. `label` is literal display text (the
 *  rail's lookup shows a dot-free string as written, and a dotted one as
 *  everything after its first dot, so plugins need no entries unless the label
 *  contains a dot) and `icon` an icon name. `extensionPath` is provenance: which
 *  entry contributed this row, for diagnostics. */
export interface ExtensionDestinationItem {
	id: string;
	label: string;
	icon: string;
	morphIcon?: { idle: string; current: string };
	panelId?: string;
	/** Conversations opened from this destination stay on it. */
	keepsLane?: boolean;
	order?: number;
	/** Which entry module contributed this row, for diagnostics. */
	extensionPath: string;
}

/** One rail destination lifted from a plugin entry module at build time
 *  (`destinations.register({...})` literal). The daemon serves it in the light
 *  nav response without loading the plugin's module graph. */
export interface ManifestDestination {
	id: string;
	label: string;
	icon: string;
	morphIcon?: { idle: string; current: string };
	panelId?: string;
	keepsLane?: boolean;
	order?: number;
}

/** Raw-extension load cache: entry path → loaded extension (factory runs once
 *  per cache window).
 *
 *  Load-once is the lifecycle contract: a session-less RPC caller (a settings
 *  panel, a status-bar segment collector) must dispatch to the SAME loaded
 *  module instance across calls, exactly the way a live session does. Loading
 *  the entry per call cost seconds (Bun transpiles the module graph) and made
 *  every slot-panel RPC time out. Invalidation is explicit — see
 *  {@link invalidateExtensionLoadCache} — instead of a short TTL, so a panel
 *  refresh never pays the load again while an install/enable/disable still
 *  takes effect immediately. */
const extensionLoadCache = new Map<string, { at: number; extension: Extension }>();
/** Shared in-flight loads: concurrent collectors ask for the same entry. */
const extensionLoadInflight = new Map<string, Promise<Extension | null>>();
/** Shared in-flight contribution reads (disk declaration cache or plugin load). */
const contributionLoadInflight = new Map<string, Promise<Extension | null>>();
/** In-memory declaration cache so repeated `extensions.list` / `themes.list` avoid
 *  re-statting, re-walking `sourceStamp`, and re-parsing `decl-*.json` from disk. */
const contributionMemCache = new Map<string, { extension: Extension | null }>();

/** Bumped on invalidation so an in-flight load/compile from before the edit
 *  cannot populate a cache (memory or disk) after the invalidation. */
let artifactCacheGeneration = 0;

/** Safety net for entries whose invalidation was missed; long enough that a
 *  panel's repeated RPCs reuse the instance. */
const EXTENSION_LOAD_TTL_MS = 30 * 60_000;

const hostScopeEntryCache = new Map<string, boolean>();

function isHostScopePluginEntry(entryPath: string): boolean {
	const cached = hostScopeEntryCache.get(entryPath);
	if (cached !== undefined) return cached;
	let dir = path.dirname(path.resolve(entryPath));
	let result = false;
	for (let depth = 0; depth < 3; depth++) {
		const manifestPath = path.join(dir, "package.json");
		if (existsSync(manifestPath)) {
			try {
				const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as { musepi?: { scope?: unknown } };
				result = parsed?.musepi?.scope === "host";
			} catch {
				result = false;
			}
			break;
		}
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	hostScopeEntryCache.set(entryPath, result);
	return result;
}

/** Drop every cached entry (install / uninstall / enable / disable / HMR). */
export function invalidateExtensionLoadCache(): void {
	artifactCacheGeneration += 1;
	extensionLoadCache.clear();
	extensionLoadInflight.clear();
	contributionLoadInflight.clear();
	contributionMemCache.clear();
	hostScopeEntryCache.clear();
}

/** Drop one entry (its factory or a module in its graph changed). */
export function invalidateExtensionLoad(entryPath: string): void {
	artifactCacheGeneration += 1;
	extensionLoadCache.delete(entryPath);
	hostScopeEntryCache.delete(entryPath);
	for (const key of extensionLoadInflight.keys()) {
		if (key.endsWith(`\0${entryPath}`)) extensionLoadInflight.delete(key);
	}
	for (const key of contributionLoadInflight.keys()) {
		if (key.endsWith(`\0${entryPath}`)) contributionLoadInflight.delete(key);
	}
	for (const key of contributionMemCache.keys()) {
		if (key.endsWith(`\0${entryPath}`)) contributionMemCache.delete(key);
	}
}

/** Compile cache: abs path + mtime → compiled code + extracted css. */
const compileCache = new Map<string, { mtimeMs: number; code: string; css?: string }>();
const compileInflight = new Map<string, Promise<{ code: string; css?: string }>>();

/**
 * Compiled artifacts survive the daemon that produced them. A cold daemon
 * recompiles every active component before the first `extensions.list` can
 * answer — the desktop composition is tens of components and tens of megabytes
 * — even when nothing behind them changed. Keep the output on disk and
 * revalidate it against the inputs that decide it.
 *
 * `stamp` is the newest mtime across the workspace sources a component can
 * embed, so any app edit invalidates everything that could carry it;
 * over-invalidating costs one recompile, under-invalidating ships stale code.
 * `version` covers the compiler's record shape; `contract` is the fingerprint
 * of the host-module table (a host contract change invalidates every artifact
 * even when no source file moved).
 */
const ARTIFACT_CACHE_VERSION = "2";
const WORKSPACE_STAMP_TTL_MS = 10_000;
const artifactStamps = new Map<string, { at: number; stamp: number }>();

/** Root of the workspace containing `startDir`, when the manifests declare one. */
function findWorkspaceRoot(startDir: string): string | undefined {
	let dir = startDir;
	for (;;) {
		try {
			const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as {
				workspaces?: unknown;
			};
			if (manifest.workspaces !== undefined) return dir;
		} catch {
			// no readable manifest here — keep climbing
		}
		const parent = path.dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

const NON_SOURCE_DIRS = new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	".turbo",
	"coverage",
	"test",
	"tests",
	"__tests__",
	"examples",
	"scripts",
	"release",
]);

/**
 * Every workspace package a compiled component can pull source from. Packages
 * are walked at their roots rather than only `<pkg>/src`: client plugins keep
 * their `index.ts` / `*.tsx` / `*.css` at the package root, and nested
 * workspace groups (`packages/client/*`) were missing entirely before — both
 * let an edit keep a stale disk artifact (and a stale prebuilt stamp).
 */
function workspaceSourceRoots(root: string): string[] {
	const roots: string[] = [];
	const addPackage = (dir: string): void => {
		if (existsSync(path.join(dir, "package.json"))) roots.push(dir);
	};
	for (const group of ["apps", "packages"]) {
		const groupDir = path.join(root, group);
		let children: string[];
		try {
			children = readdirSync(groupDir);
		} catch {
			continue;
		}
		for (const child of children) {
			if (child.startsWith(".") || NON_SOURCE_DIRS.has(child)) continue;
			const dir = path.join(groupDir, child);
			if (existsSync(path.join(dir, "package.json"))) {
				roots.push(dir);
				continue;
			}
			let nested: string[];
			try {
				nested = readdirSync(dir);
			} catch {
				continue;
			}
			for (const sub of nested) {
				if (sub.startsWith(".") || NON_SOURCE_DIRS.has(sub)) continue;
				addPackage(path.join(dir, sub));
			}
		}
	}
	return roots;
}

/** Newest mtime under `root`; VCS, dependencies, tests, docs, and build output never count. */
function newestMtime(root: string, depth = 0): number {
	let stat: Stats;
	try {
		stat = statSync(root);
	} catch {
		return 0;
	}
	if (!stat.isDirectory()) return stat.mtimeMs;
	let entries: string[];
	try {
		entries = readdirSync(root);
	} catch {
		return stat.mtimeMs;
	}
	let newest = stat.mtimeMs;
	for (const name of entries) {
		if (name.startsWith(".") || NON_SOURCE_DIRS.has(name)) continue;
		// Package-root README/CHANGELOG edits are not plugin inputs; counting
		// them would invalidate every compiled artifact on a release-notes edit.
		if (depth === 0 && (name.endsWith(".md") || name.endsWith(".mdx"))) continue;
		newest = Math.max(newest, newestMtime(path.join(root, name), depth + 1));
	}
	return newest;
}

/** Newest source mtime that decides `entryPath`'s compiled output. */
export function sourceStamp(entryPath: string): number {
	const dir = path.dirname(entryPath);
	const root = findWorkspaceRoot(dir);
	// One walk per workspace, not per entry: a component set of two dozen entries
	// would otherwise re-walk the same tree two dozen times inside one call.
	const key = root ?? dir;
	const cached = artifactStamps.get(key);
	if (cached && Date.now() - cached.at < WORKSPACE_STAMP_TTL_MS) return cached.stamp;
	const roots = root === undefined ? [dir] : workspaceSourceRoots(root);
	const startedAt = performance.now();
	let stamp = 0;
	for (const source of roots) stamp = Math.max(stamp, newestMtime(source));
	artifactStats.sourceStampWalks += 1;
	artifactStats.sourceStampMs += performance.now() - startedAt;
	artifactStamps.set(key, { at: Date.now(), stamp });
	return stamp;
}

/** One component's on-disk artifact plus the inputs that produced it. */
interface ArtifactCacheRecord {
	version: string;
	contract?: string;
	bun: string;
	stamp: number;
	entryMtimeMs: number;
	entrySize: number;
	code: string;
	css?: string;
}

function artifactCacheFile(componentPath: string): string {
	const key = Bun.hash(path.resolve(componentPath).replace(/\\/g, "/")).toString(36);
	return path.join(getExtensionArtifactCacheDir(), `${key}.json`);
}

async function readArtifactCache(
	componentPath: string,
	stamp: number,
	entry: { mtimeMs: number; size: number },
): Promise<{ code: string; css?: string } | undefined> {
	const startedAt = performance.now();
	try {
		const text = await readFile(artifactCacheFile(componentPath), "utf8");
		const record = JSON.parse(text) as ArtifactCacheRecord;
		if (record.version !== ARTIFACT_CACHE_VERSION) return undefined;
		if (record.contract !== artifactHostContract()) return undefined;
		if (record.bun !== Bun.version) return undefined;
		if (record.stamp !== stamp) return undefined;
		if (record.entryMtimeMs !== entry.mtimeMs || record.entrySize !== entry.size) return undefined;
		return { code: record.code, css: record.css };
	} catch {
		return undefined;
	} finally {
		artifactStats.diskReadMs += performance.now() - startedAt;
	}
}

async function writeArtifactCache(componentPath: string, record: ArtifactCacheRecord): Promise<boolean> {
	const target = artifactCacheFile(componentPath);
	const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
	try {
		await mkdir(path.dirname(target), { recursive: true });
		await Bun.write(tmp, JSON.stringify(record));
		await rename(tmp, target);
		artifactStats.cacheWriteSuccesses += 1;
		return true;
	} catch (error) {
		// A cache the daemon cannot write is a slow boot, never a failed one.
		artifactStats.cacheWriteFailures += 1;
		logger.warn("extension artifact cache write failed", { componentPath, error: String(error) });
		try {
			await rm(tmp, { force: true });
		} catch {
			// best-effort cleanup
		}
		return false;
	}
}

// CommonJS is intentional here. Bun's virtual-ESM interop can emit an empty
// exports object for these host-only modules; a direct export preserves both
// default and named imports without bundling a second copy.
const HOST_REACT_MODULE = `module.exports = window.MusePiReact;`;
const HOST_REACT_DOM_MODULE = `module.exports = window.MusePiReactDOM;`;
const HOST_REACT_DOM_CLIENT_MODULE = `module.exports = window.MusePiReactDOMClient;`;
const HOST_JSX_MODULE = `module.exports = window.MusePiReact;`;

/** Namespace for imports resolved through {@link EXTENSION_HOST_MODULES}. */
const HOST_MODULE_NAMESPACE = "musepi-host-module";

const HOST_MODULE_DECLARATIONS: readonly ExtensionHostModuleDeclaration[] = EXTENSION_HOST_MODULES;

/** Fingerprint of the host-module contract baked into every compiled artifact. */
let hostContractCache: string | undefined;
function artifactHostContract(): string {
	hostContractCache ??= Bun.hash(
		JSON.stringify(
			[...HOST_MODULE_DECLARATIONS].sort((a, b) =>
				`${a.path ?? a.specifier ?? ""}`.localeCompare(`${b.path ?? b.specifier ?? ""}`),
			),
		),
	).toString(36);
	return hostContractCache;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function alternation(parts: readonly string[]): string {
	return parts.length > 0 ? parts.join("|") : "(?!)";
}

const HOST_MODULE_RELATIVE_FILTER = new RegExp(
	// The basename check keeps decoys like `notlib/x` out; the callback then
	// resolves the full identity, including sibling imports inside `lib`
	// (`./x`) and client-core's own relative `../i18n`, through the
	// importer-aware matcher. Specifier basenames participate so a bare entry
	// (`@musepi/client-core/src/i18n`) also lets its relative spelling
	// (`../i18n/index.js`) reach the callback.
	`(?:^|[\\\\/])(?:${alternation(
		HOST_MODULE_DECLARATIONS.flatMap(entry => {
			const candidates = [
				entry.path ? (entry.path.split("/").at(-1) ?? entry.path) : undefined,
				entry.specifier ? (entry.specifier.split("/").at(-1) ?? entry.specifier) : undefined,
			];
			return candidates.filter((candidate): candidate is string => candidate !== undefined).map(escapeRegExp);
		}),
	)})(?:/index)?(?:\\.(?:tsx?|mjs|cjs|js))?$`,
);
const HOST_MODULE_BARE_FILTER = new RegExp(
	`^(?:${alternation(
		HOST_MODULE_DECLARATIONS.flatMap(entry => (entry.specifier ? [escapeRegExp(entry.specifier)] : [])),
	)}|@musepi/client-locale(?:/client)?)$`,
);
const HOST_MODULE_LOCALE_INDEX_FILTER = /^\.\/index(?:\.(?:tsx?|mjs|cjs|js))?$/;

/**
 * The table entry may be absent when the renderer predates a newly declared
 * module; failing with the key names the missing contract instead of surfacing
 * a property access on undefined.
 */
function hostModuleContents(key: string): string {
	const keyLiteral = JSON.stringify(key);
	const message = JSON.stringify(`MusePiHostModules is missing "${key}"`);
	return [
		`if (!window.MusePiHostModules?.[${keyLiteral}]) {`,
		`\tthrow new Error(${message});`,
		"}",
		`module.exports = window.MusePiHostModules[${keyLiteral}];`,
	].join("\n");
}

function hostModulesPlugin(): BunPlugin {
	return {
		name: "musepi-host-modules",
		setup(build) {
			build.onResolve({ filter: HOST_MODULE_RELATIVE_FILTER }, args => {
				const key = matchExtensionHostModule(args.path, args.importer);
				return key === undefined ? undefined : { path: key, namespace: HOST_MODULE_NAMESPACE };
			});
			build.onResolve({ filter: HOST_MODULE_BARE_FILTER }, args => {
				const key = matchExtensionHostModule(args.path, args.importer);
				return key === undefined ? undefined : { path: key, namespace: HOST_MODULE_NAMESPACE };
			});
			build.onResolve({ filter: HOST_MODULE_LOCALE_INDEX_FILTER }, args => {
				const key = matchExtensionHostModule(args.path, args.importer);
				return key === undefined ? undefined : { path: key, namespace: HOST_MODULE_NAMESPACE };
			});
			build.onLoad({ filter: /.*/, namespace: HOST_MODULE_NAMESPACE }, args => ({
				contents: hostModuleContents(args.path),
				loader: "js",
			}));
			build.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, args => ({
				path: args.path,
				namespace: "musepi-host-react",
			}));
			build.onLoad({ filter: /.*/, namespace: "musepi-host-react" }, args => {
				// Bare `react-dom` is its own specifier: without it the ternary fell
				// through to the React module, so `import { flushSync } from
				// "react-dom"` (what @tanstack/react-virtual does) compiled to
				// `window.MusePiReact.flushSync` — undefined at runtime, and the
				// exception surfaced the first time a virtualized list measured.
				const contents = args.path.includes("jsx-")
					? HOST_JSX_MODULE
					: args.path === "react-dom" || args.path.startsWith("react-dom/")
						? args.path === "react-dom/client"
							? HOST_REACT_DOM_CLIENT_MODULE
							: HOST_REACT_DOM_MODULE
						: HOST_REACT_MODULE;
				return { contents, loader: "js" };
			});
		},
	};
}

async function loadExtensionOnce(entryPath: string, cwd: string): Promise<Extension | null> {
	const cached = extensionLoadCache.get(entryPath);
	if (cached && Date.now() - cached.at < EXTENSION_LOAD_TTL_MS) {
		artifactStats.loadMemoryHits += 1;
		return cached.extension;
	}
	const inflightKey = `${cwd}\0${entryPath}`;
	const joined = extensionLoadInflight.get(inflightKey);
	if (joined) {
		artifactStats.loadJoins += 1;
		return joined;
	}
	const generation = artifactCacheGeneration;
	artifactStats.loadMisses += 1;
	const task = (async (): Promise<Extension | null> => {
		// The SAME pipeline the host and session loaders use. This used to call the
		// legacy loader, which is a second reading of what a plugin module is: it
		// treats a function export as a factory and calls it, so a class-shaped plugin
		// that mounted everywhere else threw here — and this is the path an `ext.call`
		// falls back to when the cordis runtime does not recognize the entry, so the
		// symptom was "the plugin's own panel cannot reach it" for a plugin that was
		// running fine.
		const { loadSessionPlugins } = await import("../extensibility/plugins/runtime/session-loader");
		const { EventBus } = await import("../utils/event-bus");
		const extension = await withLoadSlot(async () => {
			artifactStats.loadActive += 1;
			artifactStats.loadPeak = Math.max(artifactStats.loadPeak, artifactStats.loadActive);
			const startedAt = performance.now();
			try {
				const result = await loadSessionPlugins([entryPath], cwd, new EventBus());
				const loaded = result.extensions[0] ?? null;
				if (loaded === null && result.errors.length > 0) {
					logger.warn("extension load for an RPC call failed", { entryPath, errors: result.errors });
				}
				return loaded;
			} finally {
				artifactStats.loadMs += performance.now() - startedAt;
				artifactStats.loadActive -= 1;
			}
		});
		if (generation === artifactCacheGeneration) {
			extensionLoadCache.set(entryPath, { at: Date.now(), extension });
		}
		return extension;
	})();
	extensionLoadInflight.set(inflightKey, task);
	const clear = (): void => {
		if (extensionLoadInflight.get(inflightKey) === task) extensionLoadInflight.delete(inflightKey);
	};
	task.then(clear, clear);
	return task;
}

type ContributionExtension = Pick<
	Extension,
	| "path"
	| "resolvedPath"
	| "components"
	| "toolViews"
	| "widgets"
	| "markdownBlocks"
	| "statusBarSegments"
	| "scrollbarSkins"
	| "sendFlightCurves"
	| "motionEffects"
	| "uiThemes"
	| "destinations"
>;

/**
 * Declarations a plugin made at load time, cached on disk so a cold daemon
 * (same workspace sources, same host contract) can assemble `extensions.list`
 * without re-importing 120 plugin module graphs just to find zero or a few
 * surfaces. Only workspace plugins are cached and entries declaring widgets
 * are skipped (widget `defaults()` is evaluated fresh at registration).
 */
interface ContributionCacheRecord {
	version: string;
	contract: string;
	bun: string;
	stamp: number;
	entryMtimeMs: number;
	entrySize: number;
	cwd: string;
	resolvedPath: string;
	components: Extension["components"];
	toolViews: Extension["toolViews"];
	markdownBlocks: Extension["markdownBlocks"];
	statusBarSegments: Extension["statusBarSegments"];
	scrollbarSkins: Extension["scrollbarSkins"];
	sendFlightCurves?: Extension["sendFlightCurves"];
	motionEffects?: Extension["motionEffects"];
	uiThemes?: Extension["uiThemes"];
	destinations: Extension["destinations"];
}

function contributionCacheFile(entryPath: string): string {
	const key = Bun.hash(`decl:${path.resolve(entryPath).replace(/\\/g, "/")}`).toString(36);
	return path.join(getExtensionArtifactCacheDir(), `decl-${key}.json`);
}

async function readContributionCache(
	entryPath: string,
	cwd: string,
	stamp: number,
	entry: { mtimeMs: number; size: number },
): Promise<ContributionExtension | undefined> {
	try {
		const record = JSON.parse(await readFile(contributionCacheFile(entryPath), "utf8")) as ContributionCacheRecord;
		if (record.version !== ARTIFACT_CACHE_VERSION) return undefined;
		if (record.contract !== artifactHostContract()) return undefined;
		if (record.bun !== Bun.version) return undefined;
		if (record.stamp !== stamp) return undefined;
		if (record.entryMtimeMs !== entry.mtimeMs || record.entrySize !== entry.size) return undefined;
		if (record.cwd !== cwd) return undefined;
		if (typeof record.resolvedPath !== "string" || record.resolvedPath.length === 0) return undefined;
		const arrays = [
			record.components,
			record.toolViews,
			record.markdownBlocks,
			record.statusBarSegments,
			record.scrollbarSkins,
			record.destinations,
		];
		if (!arrays.every(Array.isArray)) return undefined;
		return {
			path: entryPath,
			resolvedPath: record.resolvedPath,
			components: record.components,
			toolViews: record.toolViews,
			widgets: [],
			markdownBlocks: record.markdownBlocks,
			statusBarSegments: record.statusBarSegments,
			scrollbarSkins: record.scrollbarSkins,
			sendFlightCurves: Array.isArray(record.sendFlightCurves) ? record.sendFlightCurves : [],
			motionEffects: Array.isArray(record.motionEffects) ? record.motionEffects : [],
			uiThemes: Array.isArray(record.uiThemes) ? record.uiThemes : [],
			destinations: record.destinations,
		};
	} catch {
		return undefined;
	}
}

async function writeContributionCache(
	entryPath: string,
	cwd: string,
	stamp: number,
	entry: { mtimeMs: number; size: number },
	extension: Extension,
): Promise<void> {
	const record: ContributionCacheRecord = {
		version: ARTIFACT_CACHE_VERSION,
		contract: artifactHostContract(),
		bun: Bun.version,
		stamp,
		entryMtimeMs: entry.mtimeMs,
		entrySize: entry.size,
		cwd,
		resolvedPath: extension.resolvedPath ?? entryPath,
		components: extension.components ?? [],
		toolViews: extension.toolViews ?? [],
		markdownBlocks: extension.markdownBlocks ?? [],
		statusBarSegments: extension.statusBarSegments ?? [],
		scrollbarSkins: extension.scrollbarSkins ?? [],
		sendFlightCurves: extension.sendFlightCurves ?? [],
		motionEffects: extension.motionEffects ?? [],
		uiThemes: extension.uiThemes ?? [],
		destinations: extension.destinations ?? [],
	};
	const target = contributionCacheFile(entryPath);
	const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
	try {
		await mkdir(path.dirname(target), { recursive: true });
		await Bun.write(tmp, JSON.stringify(record));
		await rename(tmp, target);
		artifactStats.declarationCacheWrites += 1;
	} catch (error) {
		artifactStats.declarationCacheWriteFailures += 1;
		logger.warn("extension declaration cache write failed", { entryPath, error: String(error) });
		try {
			await rm(tmp, { force: true });
		} catch {
			// best-effort cleanup
		}
	}
}

/** Contribution collectors read declarations; workspace entries can hit the disk declaration cache. */
async function loadContributionExtension(entryPath: string, cwd: string): Promise<Extension | null> {
	// Host-scope plugins (`musepi.scope === "host"`) are mounted once by
	// `ensureHostPlugins` and contribute no GUI slots/views/destinations.
	// Re-mounting them through `loadSessionPlugins` here only triggers
	// duplicate backend/setting registration warnings on packaged boots.
	if (isHostScopePluginEntry(entryPath)) return null;
	const key = `${cwd}\0${entryPath}`;
	const mem = contributionMemCache.get(key);
	if (mem !== undefined) {
		artifactStats.declarationMemHits += 1;
		return mem.extension;
	}
	const joined = contributionLoadInflight.get(key);
	if (joined) return joined;
	const generation = artifactCacheGeneration;
	const task = (async (): Promise<Extension | null> => {
		const cacheable = findWorkspaceRoot(path.dirname(entryPath)) !== undefined;
		let entry: { mtimeMs: number; size: number } | undefined;
		if (cacheable) {
			try {
				const info = await Bun.file(entryPath).stat();
				entry = { mtimeMs: info.mtimeMs, size: info.size };
			} catch {
				entry = undefined;
			}
		}
		let stamp = 0;
		if (cacheable && entry !== undefined) {
			stamp = sourceStamp(entryPath);
			const cached = await readContributionCache(entryPath, cwd, stamp, entry);
			if (cached) {
				artifactStats.declarationCacheHits += 1;
				const ext = cached as unknown as Extension;
				if (generation === artifactCacheGeneration) {
					contributionMemCache.set(key, { extension: ext });
				}
				return ext;
			}
		}
		if (cacheable) artifactStats.declarationCacheMisses += 1;
		const extension = await loadExtensionOnce(entryPath, cwd);
		if (
			cacheable &&
			entry !== undefined &&
			extension !== null &&
			(extension.widgets?.length ?? 0) === 0 &&
			generation === artifactCacheGeneration
		) {
			await writeContributionCache(entryPath, cwd, stamp, entry, extension);
		}
		if (generation === artifactCacheGeneration && (extension === null || (extension.widgets?.length ?? 0) === 0)) {
			contributionMemCache.set(key, { extension });
		}
		return extension;
	})();
	contributionLoadInflight.set(key, task);
	const clear = (): void => {
		if (contributionLoadInflight.get(key) === task) contributionLoadInflight.delete(key);
	};
	task.then(clear, clear);
	return task;
}

/**
 * The one build configuration for a compiled component. The daemon's on-demand
 * compile and an app's build-time artifact pass must emit the same module shape,
 * or a prebuilt artifact would behave differently from a freshly compiled one:
 * host modules externalized, and React bound to the host's instance —
 * components reference React through the `React` identifier (never a bare
 * import), and a bundled copy would double-react and null the hooks dispatcher.
 */
/**
 * The build-time artifact files for a component, when a host built them.
 * Returns paths, not bytes: a caller that delivers URLs can hand the file to
 * the artifact origin, so `extensions.list` never reads (or hashes) the whole
 * composition. Validation is the entry's own mtime and size plus the file's
 * presence — see {@link declaredComponents} for why no workspace walk runs here.
 */
/**
 * Slot declarations a host lifted at build time, with their artifact files.
 * When present the daemon assembles the surface straight from build output;
 * without them it has to mount each plugin's module graph, which is the single
 * most expensive step of the first registry call.
 *
 * Freshness is the artifact's own (entry mtime and size, file present), not a
 * workspace walk: the manifest is rewritten by the same build that wrote the
 * files, and a stale `dist` is what the app already refuses to launch with. A
 * full source walk here cost ~600 ms on every cold registry call.
 */
function declaredComponents(entryPath: string):
	| Array<{
			slot: string;
			label?: string;
			codeFile: string;
			cssFile?: string;
			order?: number;
			id?: string;
			key?: string;
			entryKinds?: string[];
			availability?: "always" | "on-demand";
			icon?: string;
			keywords?: string[];
	  }>
	| undefined {
	const dir = process.env.MUSEPI_PLUGIN_ARTIFACTS;
	if (!dir) return undefined;
	const manifest = readPrebuiltManifest(dir);
	if (manifest.declarations === undefined) return undefined;
	const rows = manifest.declarations[path.resolve(entryPath).replaceAll("\\", "/")];
	// A row with an empty array is the build saying "this entry declares no
	// slot components" — known-empty, so the collector skips the module load.
	// Only an absent row / absent declarations table stays unknown.
	if (rows === undefined) return undefined;
	if (rows.length === 0) return [];
	const out: Array<{
		slot: string;
		label?: string;
		codeFile: string;
		cssFile?: string;
		order?: number;
		id?: string;
		key?: string;
		entryKinds?: string[];
		availability?: "always" | "on-demand";
		icon?: string;
		keywords?: string[];
	}> = [];
	for (const row of rows) {
		const codeFile = path.join(dir, row.file);
		if (!existsSync(codeFile)) return undefined;
		const cssFile = row.css === undefined ? undefined : path.join(dir, row.css);
		if (cssFile !== undefined && !existsSync(cssFile)) return undefined;
		// The manifest is build output, but the daemon only ever saw it as JSON:
		// an unrecognised availability word must fall back to the load path's
		// meaning (a launchable tab) rather than reach the rail filter as junk.
		const availability =
			row.availability === "always" || row.availability === "on-demand" ? row.availability : undefined;
		out.push({
			slot: row.slot,
			...(row.label ? { label: row.label } : {}),
			codeFile,
			...(cssFile ? { cssFile } : {}),
			...(row.order !== undefined ? { order: row.order } : {}),
			...(row.id ? { id: row.id } : {}),
			...(row.key ? { key: row.key } : {}),
			...(row.entryKinds && row.entryKinds.length > 0 ? { entryKinds: row.entryKinds } : {}),
			...(availability ? { availability } : {}),
		});
	}
	return out;
}

/**
 * Whether the build says a plugin declares a given optional surface. `true` or
 * `undefined` keeps the load path (unknown means "cannot tell"); only an
 * explicit `false` skips it, which is what removes a module-graph load per
 * plugin from the collectors that would otherwise enumerate an empty set.
 */
function declaredSurface(
	entryPath: string,
	kind: "toolViews" | "widgets" | "markdownBlocks" | "statusBar" | "skins" | "motion" | "uiThemes" | "destinations",
): boolean | undefined {
	const dir = process.env.MUSEPI_PLUGIN_ARTIFACTS;
	if (!dir) return undefined;
	const surfaces = readPrebuiltManifest(dir).surfaces;
	if (surfaces === undefined) return undefined;
	const row = surfaces[path.resolve(entryPath).replaceAll("\\", "/")];
	return row?.[kind];
}

/**
 * Whether the build manifest scanned this plugin entry at all (it then has a
 * `surfaces` row, possibly all false). A scanned entry with no slot
 * declarations contributes no slot component, so the slot collector skips
 * loading its module graph; an entry the build never saw keeps the load path.
 */
function manifestScannedEntry(entryPath: string): boolean {
	const dir = process.env.MUSEPI_PLUGIN_ARTIFACTS;
	if (!dir) return false;
	const surfaces = readPrebuiltManifest(dir).surfaces;
	if (!surfaces) return false;
	return Object.hasOwn(surfaces, path.resolve(entryPath).replaceAll("\\", "/"));
}

/**
 * Build-time rail destinations for one entry module. `undefined` means the
 * manifest cannot answer (no build pass, or the entry is a third-party plugin
 * the build never saw) — the full list keeps the load path for those.
 * `[]` means the build recorded the entry with no destination surface.
 */
function declaredDestinations(entryPath: string): ManifestDestination[] | undefined {
	const dir = process.env.MUSEPI_PLUGIN_ARTIFACTS;
	if (!dir) return undefined;
	const manifest = readPrebuiltManifest(dir);
	const key = path.resolve(entryPath).replaceAll("\\", "/");
	const rows = manifest.destinations?.[key];
	if (rows !== undefined) return rows;
	if (manifest.surfaces?.[key]?.destinations === false) return [];
	return undefined;
}

export function prebuiltArtifactFiles(componentPath: string): { codeFile: string; cssFile?: string } | undefined {
	const dir = process.env.MUSEPI_PLUGIN_ARTIFACTS;
	if (!dir) return undefined;
	let entry: { mtimeMs: number; size: number };
	try {
		const info = statSync(componentPath);
		entry = { mtimeMs: info.mtimeMs, size: info.size };
	} catch {
		return undefined;
	}
	const manifest = readPrebuiltManifest(dir);
	const record = manifest.entries?.[path.resolve(componentPath).replaceAll("\\", "/")];
	if (!record) return undefined;
	if (record.mtimeMs !== entry.mtimeMs || record.size !== entry.size) return undefined;
	const codeFile = path.join(dir, record.file);
	if (!existsSync(codeFile)) return undefined;
	const cssFile = record.css === undefined ? undefined : path.join(dir, record.css);
	return cssFile === undefined || existsSync(cssFile) ? { codeFile, ...(cssFile ? { cssFile } : {}) } : { codeFile };
}

export function componentBuildConfig(entrypoints: string[]): Bun.BuildConfig {
	return {
		entrypoints,
		format: "esm",
		target: "browser",
		minify: true,
		sourcemap: "none",
		plugins: [hostModulesPlugin()],
		jsx: {
			runtime: "classic",
			factory: "window.MusePiReact.createElement",
			fragment: "window.MusePiReact.Fragment",
		},
		define: {
			React: "window.MusePiReact",
			"process.env.NODE_ENV": '"production"',
		},
	} satisfies Bun.BuildConfig;
}

/**
 * A host that compiled its own plugins during its build publishes the result
 * here (`MUSEPI_PLUGIN_ARTIFACTS` → a directory with `manifest.json`). The
 * daemon then serves that artifact instead of compiling again, and the artifact
 * shares the host's build graph rather than duplicating it at every boot.
 * Validation is the same pair the disk cache uses: the entry's own mtime/size
 * and the workspace stamp at build time.
 */
interface PrebuiltManifest {
	stamp?: number;
	entries?: Record<string, { file: string; css?: string; mtimeMs: number; size: number }>;
	/** Slot declarations per plugin entry module, lifted at build time. */
	declarations?: Record<
		string,
		Array<{
			slot: string;
			file: string;
			css?: string;
			label?: string;
			order?: number;
			/** Entry identity within the slot (one dock entry per pill). */
			id?: string;
			/** Keyed-seat dispatch key (entryKey analog). */
			key?: string;
			entryKinds?: string[];
			/** Written by the host's build; validated on read, never trusted raw. */
			availability?: string;
			/** Settings-page nav glyph / search keywords (owner options). */
			icon?: string;
			keywords?: string[];
		}>
	>;
	/** Rail destinations per plugin entry module, lifted from the literal
	 *  `destinations.register({...})` call at build time. */
	destinations?: Record<string, ManifestDestination[]>;
	/** What each plugin declares, so a collector can skip a plugin with none. */
	surfaces?: Record<
		string,
		{
			toolViews?: boolean;
			widgets?: boolean;
			markdownBlocks?: boolean;
			statusBar?: boolean;
			skins?: boolean;
			motion?: boolean;
			uiThemes?: boolean;
			destinations?: boolean;
		}
	>;
}

let prebuiltCache: { at: number; dir: string; manifest: PrebuiltManifest } | undefined;

/** The manifest, re-read at most every two seconds so a rebuild lands without
 *  a daemon restart while a burst of components still shares one read. */
function readPrebuiltManifest(dir: string): PrebuiltManifest {
	const now = Date.now();
	if (!prebuiltCache || prebuiltCache.dir !== dir || now - prebuiltCache.at > 2_000) {
		let manifest: PrebuiltManifest = {};
		try {
			manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as PrebuiltManifest;
		} catch {
			// No build-time pass ran for this host — compile on demand as before.
		}
		prebuiltCache = { at: now, dir, manifest };
	}
	return prebuiltCache.manifest;
}

function readPrebuiltArtifact(
	componentPath: string,
	stamp: number,
	entry: { mtimeMs: number; size: number },
): { code: string; css?: string } | undefined {
	const dir = process.env.MUSEPI_PLUGIN_ARTIFACTS;
	if (!dir) return undefined;
	const manifest = readPrebuiltManifest(dir);
	const record = manifest.entries?.[path.resolve(componentPath).replace(/\\/g, "/")];
	if (!record) return undefined;
	if (manifest.stamp !== stamp) return undefined;
	if (record.mtimeMs !== entry.mtimeMs || record.size !== entry.size) return undefined;
	try {
		const code = readFileSync(path.join(dir, record.file), "utf8");
		const css = record.css ? readFileSync(path.join(dir, record.css), "utf8") : undefined;
		return css ? { code, css } : { code };
	} catch {
		return undefined;
	}
}

export async function compileComponentModule(
	componentPath: string,
	options?: { plugins?: BunPlugin[] },
): Promise<{ code: string; css?: string }> {
	const customPlugins = Boolean(options?.plugins?.length);
	let entry: { mtimeMs: number; size: number } | undefined;
	try {
		const info = await Bun.file(componentPath).stat();
		entry = { mtimeMs: info.mtimeMs, size: info.size };
	} catch {
		// Path vanished — fall through to a fresh compile attempt.
	}
	const cached = compileCache.get(componentPath);
	if (!customPlugins && cached && entry !== undefined && cached.mtimeMs === entry.mtimeMs) {
		artifactStats.compileMemoryHits += 1;
		return { code: cached.code, css: cached.css };
	}
	const inflightKey = customPlugins ? undefined : componentPath;
	if (inflightKey !== undefined) {
		const joined = compileInflight.get(inflightKey);
		if (joined) {
			artifactStats.compileJoins += 1;
			return joined;
		}
	}
	const generation = artifactCacheGeneration;
	const task = (async (): Promise<{ code: string; css?: string }> => {
		// Revalidated against the sources that decide the output, so a daemon that
		// just started serves what the previous one compiled instead of rebuilding
		// the whole plugin composition. Caller plugins change the output shape,
		// so every cache read/write is bypassed while they are present.
		const stamp = sourceStamp(componentPath);
		if (entry !== undefined && !customPlugins) {
			const built = readPrebuiltArtifact(componentPath, stamp, entry);
			if (built) {
				artifactStats.compilePrebuiltHits += 1;
				if (generation === artifactCacheGeneration) {
					compileCache.set(componentPath, { mtimeMs: entry.mtimeMs, code: built.code, css: built.css });
				}
				return built;
			}
			const stored = await readArtifactCache(componentPath, stamp, entry);
			if (stored) {
				artifactStats.compileDiskHits += 1;
				if (generation === artifactCacheGeneration) {
					compileCache.set(componentPath, { mtimeMs: entry.mtimeMs, code: stored.code, css: stored.css });
				}
				return stored;
			}
			artifactStats.compileDiskMisses += 1;
		}

		const config = componentBuildConfig([componentPath]);
		const built = await withBuildSlot(async () => {
			artifactStats.builds += 1;
			artifactStats.buildActive += 1;
			artifactStats.buildPeak = Math.max(artifactStats.buildPeak, artifactStats.buildActive);
			const startedAt = performance.now();
			try {
				const result = await Bun.build(
					customPlugins ? { ...config, plugins: [...(config.plugins ?? []), ...options!.plugins!] } : config,
				);
				const output = result.outputs[0];
				if (!output) {
					throw new Error(result.logs.map(l => l.message).join("; ") || "no output");
				}
				const code = await output.text();
				// Component-scoped CSS: the component's `import "./x.css"` chains are
				// extracted by bun.build into a separate css output — carry it alongside
				// the code so the host can inject a <style> (previously dropped, so
				// component styling was silently lost).
				let css: string | undefined;
				const cssOutput = result.outputs.find(o => o.path.endsWith(".css"));
				if (cssOutput) {
					const text = await cssOutput.text();
					if (text.trim().length > 0) css = text;
				}
				// Release-staged components are already bundled JavaScript. Their extracted
				// companion stylesheet must survive the second, no-op compilation pass.
				if (!css && componentPath.endsWith(".js")) {
					const companion = componentPath.replace(/\.js$/, ".css");
					if (await Bun.file(companion).exists()) css = await Bun.file(companion).text();
				}
				return { code, css };
			} finally {
				artifactStats.buildMs += performance.now() - startedAt;
				artifactStats.buildActive -= 1;
			}
		});
		if (entry !== undefined && !customPlugins && generation === artifactCacheGeneration) {
			compileCache.set(componentPath, { mtimeMs: entry.mtimeMs, code: built.code, css: built.css });
			await writeArtifactCache(componentPath, {
				version: ARTIFACT_CACHE_VERSION,
				contract: artifactHostContract(),
				bun: Bun.version,
				stamp,
				entryMtimeMs: entry.mtimeMs,
				entrySize: entry.size,
				code: built.code,
				css: built.css,
			});
		}
		return built;
	})();
	if (inflightKey !== undefined) {
		compileInflight.set(inflightKey, task);
		const clear = (): void => {
			if (compileInflight.get(inflightKey) === task) compileInflight.delete(inflightKey);
		};
		task.then(clear, clear);
	}
	return task;
}

/**
 * Collect compiled slot components from the unified extension list
 * (extensions.list shape): only active extension-module entries contribute,
 * matched by entry path. The raw factory runs once per 10s window, so a
 * repeated list call never double-registers tools/handlers.
 */
export async function collectSlotComponents(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
): Promise<SlotComponent[]> {
	// One promise per entry and per component, flattened in input order. Loads
	// and builds are gated inside loadExtensionOnce / compileComponentModule,
	// so starting every branch here only gives the gates work to overlap.
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<SlotComponent[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			// A host that lifted slot declarations at build time answers here without
			// mounting the plugin: loading every plugin's module graph just to learn
			// which slots it declares was the single most expensive step of the first
			// registry call (measured ~2 s for the desktop composition).
			const declared = declaredComponents(entry.path);
			if (declared !== undefined) {
				return declared.map(row => ({
					slot: row.slot,
					extensionId: entry.path,
					...(row.label ? { label: row.label } : {}),
					code: "",
					codeFile: row.codeFile,
					...(row.cssFile ? { cssFile: row.cssFile } : {}),
					...(row.order !== undefined ? { order: row.order } : {}),
					...(row.id ? { id: row.id } : {}),
					...(row.key ? { key: row.key } : {}),
					...(row.entryKinds && row.entryKinds.length > 0 ? { entryKinds: row.entryKinds } : {}),
					...(row.availability ? { availability: row.availability } : {}),
					...(row.icon ? { icon: row.icon } : {}),
					...(row.keywords && row.keywords.length > 0 ? { keywords: row.keywords } : {}),
				}));
			}
			// The build scanned this plugin and lifted no slot declaration: loading
			// its module graph could only find nothing (64 bundled tool plugins used
			// to be mounted here for nothing, dominating the first full list).
			if (manifestScannedEntry(entry.path)) return [];
			const extension = await loadContributionExtension(entry.path, cwd);
			if (!extension) return [];
			return await Promise.all(
				(extension.components ?? []).map(async (component): Promise<SlotComponent> => {
					const absPath = path.resolve(extension.resolvedPath, "..", component.moduleUrl);
					try {
						// A host-built artifact is delivered as a file: reading it here would
						// move the whole composition through the daemon for no reason.
						const built = prebuiltArtifactFiles(absPath);
						if (built) {
							return {
								slot: component.slot,
								extensionId: extension.path,
								label: component.label,
								code: "",
								codeFile: built.codeFile,
								...(built.cssFile ? { cssFile: built.cssFile } : {}),
								...(component.order !== undefined ? { order: component.order } : {}),
								...(component.id ? { id: component.id } : {}),
								...(component.availability ? { availability: component.availability } : {}),
								...(component.entryKinds && component.entryKinds.length > 0
									? { entryKinds: component.entryKinds }
									: {}),
								...(component.key ? { key: component.key } : {}),
								...(component.icon ? { icon: component.icon } : {}),
								...(component.keywords && component.keywords.length > 0
									? { keywords: component.keywords }
									: {}),
							};
						}
						const compiled = await compileComponentModule(absPath);
						return {
							slot: component.slot,
							extensionId: extension.path,
							label: component.label,
							code: compiled.code,
							...(compiled.css ? { css: compiled.css } : {}),
							...(component.order !== undefined ? { order: component.order } : {}),
							...(component.id ? { id: component.id } : {}),
							...(component.availability ? { availability: component.availability } : {}),
							...(component.entryKinds && component.entryKinds.length > 0
								? { entryKinds: component.entryKinds }
								: {}),
							...(component.key ? { key: component.key } : {}),
							...(component.icon ? { icon: component.icon } : {}),
							...(component.keywords && component.keywords.length > 0 ? { keywords: component.keywords } : {}),
						};
					} catch (error) {
						// A broken component must not fail the whole extensions.list —
						// the renderer shows the slot as empty until fixed.
						return {
							slot: component.slot,
							extensionId: extension.path,
							label: component.label ?? component.moduleUrl,
							code: "",
							error: String(error),
							...(component.order !== undefined ? { order: component.order } : {}),
							...(component.id ? { id: component.id } : {}),
							...(component.availability ? { availability: component.availability } : {}),
							...(component.key ? { key: component.key } : {}),
							...(component.icon ? { icon: component.icon } : {}),
							...(component.keywords && component.keywords.length > 0 ? { keywords: component.keywords } : {}),
						};
					}
				}),
			);
		}),
	);
	return perEntry.flat();
}

/** Drop the load-once + compile caches — called by the daemon's extension
 *  watcher (HMR) when extension source/config files change, so the next
 *  extensions.list serves freshly compiled components. */
export function invalidateExtensionCaches(): void {
	artifactCacheGeneration += 1;
	extensionLoadCache.clear();
	extensionLoadInflight.clear();
	contributionLoadInflight.clear();
	contributionMemCache.clear();
	compileCache.clear();
	compileInflight.clear();
	// Source edits are what invalidate the on-disk artifacts; dropping the
	// memo makes the next lookup re-walk the tree instead of trusting a stamp
	// taken before the change.
	artifactStamps.clear();
}

function normalizeCachePath(filePath: string): string {
	const normalized = path.resolve(filePath).replace(/\\/g, "/");
	return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function entryAffectedByPaths(entryPath: string, changedNormalized: readonly string[]): boolean {
	const normalizedEntry = normalizeCachePath(entryPath);
	const entryDir = path.posix.dirname(normalizedEntry);
	return changedNormalized.some(
		changed =>
			changed === normalizedEntry || changed.startsWith(`${entryDir}/`) || normalizedEntry.startsWith(`${changed}/`),
	);
}

/** Path-scoped HMR cache invalidation: evicts only plugins touching `changedPaths`
 *  so editing one plugin never drops compiled/loaded state for unrelated plugins. */
export function invalidateExtensionPaths(changedPaths: readonly string[]): void {
	if (changedPaths.length === 0) {
		invalidateExtensionCaches();
		return;
	}
	const changedNormalized = changedPaths.map(normalizeCachePath);
	artifactCacheGeneration += 1;
	for (const key of extensionLoadCache.keys()) {
		if (entryAffectedByPaths(key, changedNormalized)) extensionLoadCache.delete(key);
	}
	for (const key of extensionLoadInflight.keys()) {
		const entryPath = key.slice(key.lastIndexOf("\0") + 1);
		if (entryAffectedByPaths(entryPath, changedNormalized)) extensionLoadInflight.delete(key);
	}
	for (const key of contributionMemCache.keys()) {
		const entryPath = key.slice(key.lastIndexOf("\0") + 1);
		if (entryAffectedByPaths(entryPath, changedNormalized)) contributionMemCache.delete(key);
	}
	for (const key of contributionLoadInflight.keys()) {
		const entryPath = key.slice(key.lastIndexOf("\0") + 1);
		if (entryAffectedByPaths(entryPath, changedNormalized)) contributionLoadInflight.delete(key);
	}
	for (const key of compileCache.keys()) {
		if (entryAffectedByPaths(key, changedNormalized)) compileCache.delete(key);
	}
	for (const key of compileInflight.keys()) {
		if (entryAffectedByPaths(key, changedNormalized)) compileInflight.delete(key);
	}
	for (const key of artifactStamps.keys()) {
		const normalizedRoot = normalizeCachePath(key);
		if (changedNormalized.some(changed => changed === normalizedRoot || changed.startsWith(`${normalizedRoot}/`))) {
			artifactStamps.delete(key);
		}
	}
	const artifactsDir = process.env.MUSEPI_PLUGIN_ARTIFACTS;
	if (artifactsDir) {
		const normalizedArtifacts = normalizeCachePath(artifactsDir);
		if (
			changedNormalized.some(
				changed => changed === normalizedArtifacts || changed.startsWith(`${normalizedArtifacts}/`),
			)
		) {
			prebuiltCache = undefined;
		}
	}
}

/**
 * 校验扩展的槽位组件能否编译(extension_validate 工具 /modes validate
 * 挂载校验用):不注册、不改缓存,只试编译每个组件模块。
 * 返回 { moduleUrl, error }[];空数组 = 全部可编译。
 */
export async function validateExtensionComponents(
	extension: Pick<Extension, "resolvedPath" | "components">,
): Promise<Array<{ moduleUrl: string; error: string }>> {
	const out: Array<{ moduleUrl: string; error: string }> = [];
	for (const component of extension.components ?? []) {
		const absPath = path.resolve(extension.resolvedPath, "..", component.moduleUrl);
		try {
			await compileComponentModule(absPath);
		} catch (error) {
			out.push({ moduleUrl: component.moduleUrl, error: String(error) });
		}
	}
	return out;
}

/** A preset declared by an extension (registerMode, modes v2 §5.5) in the
 *  modes.list wire shape; `source: "extension"` distinguishes it from
 *  file-based presets so the GUI can show the provider. */
export interface ExtensionModeItem {
	id: string;
	builtin: false;
	label?: string;
	description?: string;
	extends: [];
	extensions?: string[];
	hasPrompt: boolean;
	promptComplete: boolean;
	settingsKeys: string[];
	/** Composition declared by the extension, same shape as a file preset's. */
	plugins: PresetPluginRow[];
	source: "extension";
}

/**
 * Collect presets declared by active extension-module entries (registerMode),
 * for modes.list merging. Id collisions with file-based presets are resolved
 * by the caller (file wins — user data layer beats extension code layer).
 * Shares the 10s load-once cache with collectSlotComponents, so a repeated
 * list call never re-runs extension factories.
 */
export async function collectExtensionModes(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
): Promise<ExtensionModeItem[]> {
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<ExtensionModeItem[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			const extension = await loadExtensionOnce(entry.path, cwd);
			if (!extension) return [];
			const out: ExtensionModeItem[] = [];
			// 单模式防御:畸形 mode 项(缺 id/类型错)只跳过该模式,不影响
			// 同扩展其余模式与整个 modes.list —— 扩展代码层故障不拖垮 UI。
			for (const mode of extension.modes ?? []) {
				try {
					if (!mode || typeof mode.id !== "string" || mode.id.length === 0) continue;
					out.push({
						id: mode.id,
						builtin: false,
						label: mode.label,
						description: mode.description,
						extends: [],
						extensions: mode.extensions,
						hasPrompt: (mode.prompt?.length ?? 0) > 0,
						promptComplete: mode.promptComplete === true,
						settingsKeys: Object.keys(mode.settings ?? {}),
						plugins: mode.plugins ?? [],
						source: "extension",
					});
				} catch (err) {
					console.warn(`extension mode skipped (${mode?.id ?? "<unknown>"}):`, err);
				}
			}
			return out;
		}),
	);
	return perEntry.flat();
}

/**
 * Invoke a daemon-side JSON-RPC method registered by an extension
 * (registerRpc). Unknown methods throw so the daemon surfaces a JSON-RPC error
 * to the GUI caller.
 *
 * Dispatch prefers a CORDIS-MANAGED instance when the host registered a lookup
 * for it. That matters for correctness, not just efficiency: plugin entries are
 * loaded through `loadLegacyPiModule`, which stamps every load with
 * `?mtime=<tag>` so Bun rekeys the module (the mechanism HMR depends on). Two
 * loaders therefore produce TWO module instances, and module-level state written
 * by one is invisible to the other — a plugin that captures the session context
 * on the session instance would have its `ext.call` handler (different instance)
 * see `null`.
 *
 * Registering the resolver from the daemon (which owns the cordis runtime) keeps
 * one instance for both faces. When no resolver is registered — a bare
 * extension file, a test, a host without the runtime — this falls back to the
 * artifact-compiler cache, which stays correct for RPCs that hold no module
 * state.
 */
let rpcDispatcher: ExtensionRpcDispatcher | null = null;

/** Route an RPC to the host's own (cordis-managed) extension instance. */
export type ExtensionRpcDispatcher = (
	entryPath: string,
	method: string,
	params: unknown,
	ctx: { cwd: string; sessionId?: string },
) => Promise<{ found: false } | { found: true; value: unknown }>;

/** Install the host's dispatcher (called once by the daemon at boot). */
export function setExtensionRpcDispatcher(dispatcher: ExtensionRpcDispatcher | null): void {
	rpcDispatcher = dispatcher;
}

export async function invokeExtensionRpc(
	entryPath: string,
	cwd: string,
	method: string,
	params: unknown,
	ctx: { cwd: string; sessionId?: string },
): Promise<unknown> {
	if (rpcDispatcher !== null) {
		const routed = await rpcDispatcher(entryPath, method, params, ctx);
		if (routed.found) return routed.value;
	}
	const extension = await loadExtensionOnce(entryPath, cwd);
	if (!extension) throw new Error(`extension not loadable: ${entryPath}`);
	const handler = extension.rpcs.get(method);
	if (!handler) throw new Error(`unknown extension rpc method "${method}" (extension ${entryPath})`);
	return await handler(params, ctx);
}

/**
 * Collect virtual skills declared by active extension-module entries
 * (registerSkill), for merging into
 * the daemon skills.list / extension center alongside file-discovered
 * skills. Shares the 10s load-once cache.
 */
export async function collectExtensionSkills(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
): Promise<ExtensionSkillItem[]> {
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<ExtensionSkillItem[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			const extension = await loadExtensionOnce(entry.path, cwd);
			if (!extension) return [];
			const out: ExtensionSkillItem[] = [];
			for (const skill of extension.skills ?? []) {
				try {
					if (!skill || typeof skill.name !== "string" || skill.name.length === 0) continue;
					out.push({
						name: skill.name,
						description: skill.description ?? "",
						content: skill.content ?? "",
						...(skill.hide !== undefined ? { hide: skill.hide } : {}),
						extensionPath: entry.path,
					});
				} catch (err) {
					console.warn(`extension skill skipped (${skill?.name ?? "<unknown>"}):`, err);
				}
			}
			return out;
		}),
	);
	return perEntry.flat();
}

/**
 * Collect compiled per-tool views declared by active extension-module
 * entries (registerToolView), for
 * extensions.list `toolViews`. A broken view does not fail the whole list —
 * it carries `error` and the renderer falls back to the generic view.
 */
/**
 * Collect status-bar segments declared by active extension-module entries
 * (registerStatusBarSegment), for extensions.list `statusBarSegments`.
 * Shares the 10s load-once cache so a repeated list call never re-runs
 * extension factories. A malformed segment (missing id/label) is skipped —
 * extension code faults must not break the whole status bar.
 */
export async function collectStatusBarSegments(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
): Promise<StatusBarSegmentItem[]> {
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<StatusBarSegmentItem[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			if (declaredSurface(entry.path, "statusBar") === false) return [];
			const extension = await loadContributionExtension(entry.path, cwd);
			if (!extension) return [];
			const out: StatusBarSegmentItem[] = [];
			for (const seg of extension.statusBarSegments ?? []) {
				try {
					if (!seg || typeof seg.id !== "string" || seg.id.length === 0) continue;
					if (typeof seg.label !== "string" || seg.label.length === 0) continue;
					out.push({
						id: seg.id,
						label: seg.label,
						...(seg.order !== undefined ? { order: seg.order } : {}),
						...(seg.renderKey !== undefined ? { renderKey: seg.renderKey } : {}),
						extensionPath: entry.path,
					});
				} catch (err) {
					console.warn(`extension status-bar segment skipped (${seg?.id ?? "<unknown>"}):`, err);
				}
			}
			return out;
		}),
	);
	return perEntry.flat();
}

/**
 * Collect scrollbar skins declared by active extension-module entries
 * (registerScrollbarSkin), for extensions.list `scrollbarSkins`. Shares the
 * load-once cache; a malformed skin is skipped so one bad theme bundle cannot
 * take the skin catalog down with it.
 */
export async function collectScrollbarSkins(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
): Promise<ScrollbarSkinItem[]> {
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<ScrollbarSkinItem[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			if (declaredSurface(entry.path, "skins") === false) return [];
			const extension = await loadContributionExtension(entry.path, cwd);
			if (!extension) return [];
			const out: ScrollbarSkinItem[] = [];
			for (const skin of extension.scrollbarSkins ?? []) {
				try {
					if (!skin || typeof skin.id !== "string" || skin.id.length === 0) continue;
					if (typeof skin.displayName !== "string" || skin.displayName.length === 0) continue;
					if (skin.base !== "gummy" && skin.base !== "pacman") continue;
					if (!skin.colors || typeof skin.colors.accent !== "string") continue;
					out.push({
						id: skin.id,
						displayName: skin.displayName,
						base: skin.base,
						colors: skin.colors,
						size: skin.size,
						...(skin.pacGlyph ? { pacGlyph: skin.pacGlyph } : {}),
						extensionPath: entry.path,
					});
				} catch (err) {
					console.warn(`extension scrollbar skin skipped (${skin?.id ?? "<unknown>"}):`, err);
				}
			}
			return out;
		}),
	);
	return perEntry.flat();
}

/** Collect send-flight curves declared by active extensions (`registerSendFlightCurve`). */
export async function collectSendFlightCurves(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
): Promise<SendFlightCurveItem[]> {
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<SendFlightCurveItem[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			if (declaredSurface(entry.path, "motion") === false) return [];
			const extension = await loadContributionExtension(entry.path, cwd);
			if (!extension) return [];
			const out: SendFlightCurveItem[] = [];
			for (const curve of extension.sendFlightCurves ?? []) {
				if (!curve || typeof curve.id !== "string" || !curve.id.trim()) continue;
				if (typeof curve.displayName !== "string" || !curve.displayName.trim()) continue;
				out.push({ ...curve, extensionPath: entry.path });
			}
			return out;
		}),
	);
	return perEntry.flat();
}

/** Collect landing effects declared by active extensions (`registerMotionEffect`). */
export async function collectMotionEffects(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
): Promise<MotionEffectItem[]> {
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<MotionEffectItem[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			if (declaredSurface(entry.path, "motion") === false) return [];
			const extension = await loadContributionExtension(entry.path, cwd);
			if (!extension) return [];
			const out: MotionEffectItem[] = [];
			for (const effect of extension.motionEffects ?? []) {
				if (!effect || typeof effect.id !== "string" || !effect.id.trim()) continue;
				if (typeof effect.displayName !== "string" || !effect.displayName.trim()) continue;
				out.push({ ...effect, extensionPath: entry.path });
			}
			return out;
		}),
	);
	return perEntry.flat();
}

const UI_THEME_WALLPAPER_SURFACES: readonly WallpaperSurfaceName[] = ["home", "chat", "chatColumn"] as const;

/**
 * Collect declarative GUI themes registered by active Cordis plugins
 * (`ctx.ui.theme` / `registerUiTheme`), resolving optional relative wallpapers
 * through the same sandboxed SVG/raster sanitizer used by `UiThemeService`.
 */
export async function collectUiThemes(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
): Promise<{ themes: ResolvedPluginTheme[]; errors: ThemeLoadError[] }> {
	const errors: ThemeLoadError[] = [];
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<ResolvedPluginTheme[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			if (declaredSurface(entry.path, "uiThemes") === false) return [];
			const extension = await loadContributionExtension(entry.path, cwd);
			if (!extension || !Array.isArray(extension.uiThemes) || extension.uiThemes.length === 0) return [];
			const pluginDir = path.dirname(extension.resolvedPath ?? entry.path);
			let rootReal = pluginDir;
			try {
				rootReal = realpathSync(pluginDir);
			} catch {
				// fallback to pluginDir if realpath unavailable
			}
			const pluginName = path.basename(pluginDir);
			const pluginId = sanitizeThemeSlug(pluginName);
			const out: ResolvedPluginTheme[] = [];
			for (const theme of extension.uiThemes) {
				if (!theme || typeof theme.id !== "string" || typeof theme.label !== "string") continue;
				const rawId = sanitizeThemeSlug(theme.id);
				const label = theme.label.trim().slice(0, 64);
				if (!label || isReservedThemeName(rawId, label)) {
					errors.push({
						source: pluginName,
						error: `reserved built-in theme name "${theme.label}"`,
					});
					continue;
				}
				let wallpapers: ResolvedThemeWallpapers | undefined;
				if (theme.wallpapers) {
					const resolved: ResolvedThemeWallpapers = {};
					for (const surface of UI_THEME_WALLPAPER_SURFACES) {
						const spec = theme.wallpapers[surface];
						if (!spec) continue;
						const asset = resolveWallpaperSurface(
							rootReal,
							spec,
							surface,
							pluginName,
							path.basename(entry.path),
							errors,
						);
						if (asset) resolved[surface] = asset;
					}
					if (Object.keys(resolved).length > 0) wallpapers = resolved;
				}
				out.push({
					id: `plugin:${pluginId}:${rawId}`,
					rawId,
					label,
					mode: theme.mode === "light" ? "light" : "dark",
					source: "plugin",
					pluginId,
					pluginName,
					...(theme.description ? { description: theme.description } : {}),
					seeds: theme.seeds ?? {},
					...(theme.syntax ? { syntax: theme.syntax } : {}),
					...(wallpapers ? { wallpapers } : {}),
					swatches: fallbackThemeSwatches(theme.seeds ?? {}, theme.mode === "light" ? "light" : "dark"),
				});
			}
			return out;
		}),
	);
	return { themes: perEntry.flat(), errors };
}

function destinationItem(destination: ManifestDestination, extensionPath: string): ExtensionDestinationItem {
	const morph = destination.morphIcon;
	return {
		id: destination.id,
		label: destination.label,
		icon: destination.icon,
		...(morph ? { morphIcon: { idle: morph.idle, current: morph.current } } : {}),
		...(destination.panelId ? { panelId: destination.panelId } : {}),
		...(destination.keepsLane === true ? { keepsLane: true } : {}),
		...(destination.order !== undefined ? { order: destination.order } : {}),
		extensionPath,
	};
}

/**
 * Collect rail destinations declared by active extension-module entries
 * (registerDestination), for extensions.list `destinations`. The build-time
 * manifest answers first (no plugin load); entries the manifest cannot answer
 * for keep the load-once path. `manifestOnly` skips those entries instead —
 * the light nav response stays cheap and the full list reconciles whatever a
 * third-party plugin registers at runtime. A malformed destination is skipped
 * so one bad plugin cannot empty the left column.
 */
export async function collectDestinations(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
	options?: { manifestOnly?: boolean },
): Promise<ExtensionDestinationItem[]> {
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<ExtensionDestinationItem[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			const declared = declaredDestinations(entry.path);
			if (declared !== undefined) {
				return declared.map(destination => destinationItem(destination, entry.path));
			}
			if (options?.manifestOnly) return [];
			if (declaredSurface(entry.path, "destinations") === false) return [];
			const extension = await loadContributionExtension(entry.path, cwd);
			if (!extension) return [];
			const out: ExtensionDestinationItem[] = [];
			for (const destination of extension.destinations ?? []) {
				try {
					if (!destination || typeof destination.id !== "string" || destination.id.length === 0) continue;
					if (typeof destination.label !== "string" || destination.label.length === 0) continue;
					if (typeof destination.icon !== "string" || destination.icon.length === 0) continue;
					out.push(destinationItem(destination, entry.path));
				} catch (err) {
					console.warn(`extension destination skipped (${destination?.id ?? "<unknown>"}):`, err);
				}
			}
			return out;
		}),
	);
	return perEntry.flat();
}

/** Seat keys (`slot` or `slot#entryKey`) contributed by one slot component. */
function seatKeysOf(component: { slot: string; key?: string; entryKinds?: readonly string[] }): string[] {
	const keys: string[] = [];
	if (component.key !== undefined && component.key.length > 0) keys.push(slotSeatKey(component.slot, component.key));
	for (const kind of component.entryKinds ?? []) {
		if (kind.length > 0) keys.push(slotSeatKey(component.slot, kind));
	}
	if (keys.length === 0) keys.push(slotSeatKey(component.slot));
	return keys;
}

/** Sorted, de-duplicated seat keys of a compiled component set (full list). */
export function slotKeysOfComponents(
	components: ReadonlyArray<{ slot: string; key?: string; entryKinds?: readonly string[] }>,
): string[] {
	const keys = new Set<string>();
	for (const component of components) {
		for (const key of seatKeysOf(component)) keys.add(key);
	}
	return [...keys].sort();
}

/**
 * Seat keys the build manifest already declares for active extension-module
 * entries. No plugin is loaded and no component is compiled; entries the
 * manifest cannot answer for are left to the full list (which ships
 * `slotKeysOfComponents` and reconciles the client). The rail's built-in
 * gates (scheduled / board / capability) are all first-party manifest
 * declarations, so they resolve on the first light response.
 */
export function collectDeclaredSlotKeys(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
): string[] {
	const keys = new Set<string>();
	for (const entry of extensions) {
		if (
			(entry.kind !== LEGACY_EXTENSION_MODULE_KIND && entry.kind !== PLUGIN_MODULE_KIND) ||
			entry.state !== "active"
		)
			continue;
		const declared = declaredComponents(entry.path);
		if (!declared) continue;
		for (const row of declared) {
			for (const key of seatKeysOf(row)) keys.add(key);
		}
	}
	return [...keys].sort();
}

export async function collectToolViews(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
): Promise<ToolViewItem[]> {
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<ToolViewItem[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			if (declaredSurface(entry.path, "toolViews") === false) return [];
			const extension = await loadContributionExtension(entry.path, cwd);
			if (!extension) return [];
			return await Promise.all(
				(extension.toolViews ?? []).map(async (view): Promise<ToolViewItem> => {
					const absPath = path.resolve(extension.resolvedPath, "..", view.moduleUrl);
					try {
						const compiled = await compileComponentModule(absPath);
						return {
							tool: view.tool,
							extensionId: extension.path,
							label: view.label,
							code: compiled.code,
							...(compiled.css ? { css: compiled.css } : {}),
						};
					} catch (error) {
						return {
							tool: view.tool,
							extensionId: extension.path,
							label: view.label ?? view.moduleUrl,
							code: "",
							error: String(error),
						};
					}
				}),
			);
		}),
	);
	return perEntry.flat();
}

/**
 * Collect widget types declared by active extension-module entries
 * (registerWidget), for extensions.list `widgets`.
 *
 * Metadata and renderer travel together so the GUI can register a working
 * type from one item. A broken module still ships the metadata with `error`
 * set — the type stays valid for agents and the board, and the renderer shows
 * the standard unavailable card instead of the type vanishing.
 */
/**
 * Compile markdown block renderers contributed by extensions
 * (`registerMarkdownBlock`) — same contract as `collectWidgetViews`: the
 * module is compiled once here and imported by the GUI's block registry, so a
 * plugin can replace `table` or introduce a kind of its own.
 */
export async function collectMarkdownBlockViews(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
): Promise<MarkdownBlockViewItem[]> {
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<MarkdownBlockViewItem[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			if (declaredSurface(entry.path, "markdownBlocks") === false) return [];
			const extension = await loadContributionExtension(entry.path, cwd);
			if (!extension) return [];
			return await Promise.all(
				(extension.markdownBlocks ?? []).map(async (block): Promise<MarkdownBlockViewItem> => {
					const meta = {
						kind: block.kind,
						extensionId: extension.path,
						label: block.label,
						...(block.description ? { description: block.description } : {}),
					};
					const absPath = path.resolve(extension.resolvedPath, "..", block.moduleUrl);
					try {
						const compiled = await compileComponentModule(absPath);
						return { ...meta, code: compiled.code, ...(compiled.css ? { css: compiled.css } : {}) };
					} catch (error) {
						return { ...meta, code: "", error: String(error) };
					}
				}),
			);
		}),
	);
	return perEntry.flat();
}

export async function collectWidgetViews(
	extensions: ReadonlyArray<{ kind: string; state: string; path: string }>,
	cwd: string,
): Promise<WidgetViewItem[]> {
	const perEntry = await Promise.all(
		extensions.map(async (entry): Promise<WidgetViewItem[]> => {
			if (!isActiveModuleEntry(entry)) return [];
			if (declaredSurface(entry.path, "widgets") === false) return [];
			const extension = await loadContributionExtension(entry.path, cwd);
			if (!extension) return [];
			return await Promise.all(
				(extension.widgets ?? []).map(async (widget): Promise<WidgetViewItem> => {
					const absPath = path.resolve(extension.resolvedPath, "..", widget.moduleUrl);
					let defaults: Record<string, unknown> = {};
					try {
						const value = widget.defaults();
						if (value && typeof value === "object" && !Array.isArray(value)) {
							defaults = value as Record<string, unknown>;
						}
					} catch {
						defaults = {};
					}
					const meta = {
						type: widget.type,
						extensionId: extension.path,
						label: widget.label,
						...(widget.description ? { description: widget.description } : {}),
						fields: widget.fields,
						defaults,
						...(widget.tone ? { tone: widget.tone } : {}),
					};
					try {
						const compiled = await compileComponentModule(absPath);
						return {
							...meta,
							code: compiled.code,
							...(compiled.css ? { css: compiled.css } : {}),
						};
					} catch (error) {
						return { ...meta, code: "", error: String(error) };
					}
				}),
			);
		}),
	);
	return perEntry.flat();
}
