/**
 * Session-level plugin loading, on the same pipeline as the host-level runtime.
 *
 * A session used to load its plugins through the legacy extension loader. That is
 * a second implementation of the same job, and it drifted: the two paths
 * disagreed about which module shapes count as a plugin, so a plugin written as a
 * class loaded at the host level and threw "cannot be invoked without 'new'" at
 * the session level — the same file, two answers, and the failure surfaced as a
 * log line from the loader its author was not using.
 *
 * This walks the SAME {@link mountPlugin} the cordis runtime uses, so a plugin's
 * shape, its declared dependencies, its config and its registration ledger mean
 * one thing wherever it loads. What differs is only the CONTEXT: a session binds
 * its own `ExtensionAPI` (cwd, event bus, runtime), because an extension instance
 * closes over those and sharing one across sessions would route a tool back
 * through the wrong session.
 *
 * Session policy stays in this module rather than in the mount pipeline:
 *
 * - the compatibility gate (a plugin whose declared condition does not hold is
 *   skipped, not errored — the condition is how it says "not in this
 *   configuration"), and
 * - the `ExtensionRuntime` the rest of the host reads, which is where a plugin's
 *   queued provider / media-provider / design-system registrations land.
 */

import { readFileSync } from "node:fs";
import * as path from "node:path";
import { logger } from "@musepi/pi-utils";
import type { Settings } from "../../../config/settings";
import type { PromptHostSurface } from "../../../prompts/host";
import type { EventBus } from "../../../utils/event-bus";
import { enablementAllowsPath } from "../../enablement-manifest";
import type { Extension, LoadExtensionsResult } from "../../extensions/types";
import { PluginRuntime } from "../../plugin-runtime/plugin-api";
import { readCompatibilityExemptions, resolveCompatibilityPath } from "../compat/compatibility-store";
import { compatibilityGateForExtensionPath, pluginCompatibilityWarning } from "../compat/plugin-compatibility";
import type { CordisPluginEntry, ServiceRegistry } from "./cordis-entry";
import { HOST_SERVICES, providedServices } from "./cordis-entry";
import { disposePluginPrimitives } from "./cordis-primitives";
import { readDeclaredPluginConfig } from "./declared-config";
import type { MountContext } from "./mount";
import { mountPlugin } from "./mount";

/** What a session load may vary. */
export interface SessionPluginLoadOptions {
	/** Re-evaluate the module instead of reusing the process-wide instance (HMR). */
	fresh?: boolean;
	/** Disabled component ids, spelled `<plugin>/<component>`. */
	disabledComponents?: ReadonlySet<string>;
	/**
	 * Reads a plugin's declared config. Defaults to the plugin config store; a
	 * caller with its own settings source can substitute it.
	 */
	readConfig?: MountContext["readConfig"];
	/**
	 * The owning session's prompt host, carried on the runtime so factories
	 * reach it through `pi.promptHost`. Absent when no session is wiring one.
	 */
	promptHost?: PromptHostSurface;
	/** The session's Settings instance, so settings-backed config reaches `apply`. */
	settings?: Settings;
	/**
	 * Mount into an existing runtime instead of a fresh one. The preload path
	 * (CLI `preloadedExtensions`) reuses the caller's runtime so the core
	 * prompt packages' registrations land in the same pending queues and
	 * prompt-host ledgers the session will drain; the default stays a new
	 * runtime so unrelated loads never share lifecycle state.
	 */
	runtime?: LoadExtensionsResult["runtime"];
}

/**
 * Process-wide cache of session plugin loads, keyed by cwd + entry list.
 *
 * A preset mounts once and every session of that preset joins its
 * scope. The equivalent here is the `(cwd, entry set)` pair, because a plugin
 * instance captures `cwd` at apply time; session-bound work (listeners, prompt
 * contributions, effects) is owned by the session scope, so one instance set
 * can serve several sessions without cross-talk.
 *
 * Inline factory extensions never reach this cache: they are per-session by
 * construction and are loaded by the caller.
 */
interface CachedSessionLoad {
	readonly result: LoadExtensionsResult;
	/** Live sessions joined to this generation. A retired generation is kept
	 *  alive for them and disposed when the last one releases (preset GC). */
	users: number;
	retired: boolean;
	/** Registrations queued during the first load, replayed to every session
	 *  that acquires the cache entry. A session may carry its own ModelRegistry,
	 *  so draining once would leave the second session without them. */
	readonly pending: {
		providers: LoadExtensionsResult["runtime"]["pendingProviderRegistrations"];
		media: LoadExtensionsResult["runtime"]["pendingMediaProviderRegistrations"];
		design: LoadExtensionsResult["runtime"]["pendingDesignSystemRegistrations"];
	};
}

const sessionLoadCache = new Map<string, Promise<CachedSessionLoad>>();

let nextPluginScope = 0;

/** One identity per mounted plugin generation (the agent scope). */
function mintPluginScope(): string {
	return `plugin-scope-${++nextPluginScope}`;
}

/** Extensions owned by a cached generation. A per-session reload must not
 *  dispose one another live session is still using. */
const sharedExtensions = new WeakSet<Extension>();

/** Whether this instance belongs to a cached (cross-session) generation. */
export function isSharedSessionExtension(extension: Extension): boolean {
	return sharedExtensions.has(extension);
}

async function disposeCachedGeneration(entry: CachedSessionLoad): Promise<void> {
	for (const extension of entry.result.extensions) await disposePluginPrimitives(extension);
}

/**
 * Retire the generation that owns `extension` (a per-session reload or
 * removal). New sessions load a fresh generation; sessions already joined keep
 * the old one until they release, then it is disposed.
 */
export function retireSessionPluginGeneration(extension: Extension): void {
	for (const [key, pending] of sessionLoadCache) {
		void pending
			.then(entry => {
				if (!entry.result.extensions.includes(extension)) return;
				sessionLoadCache.delete(key);
				entry.retired = true;
				if (entry.users === 0) void disposeCachedGeneration(entry);
			})
			.catch(() => {});
	}
}

/** Cache identity for one session load. The cwd is load-bearing: plugins
 *  capture it in `apply`. */
export function sessionPluginCacheKey(paths: readonly string[], cwd: string): string {
	return `${path.resolve(cwd)}\u0000${[...paths]
		.map(entry => path.resolve(entry))
		.sort()
		.join("\u0000")}`;
}

/** Drop every cached load (tests, and a full plugin-set change). */
export function clearSessionPluginCache(): void {
	sessionLoadCache.clear();
}

/**
 * Load the session's plugins, reusing a previous load for the same
 * `(cwd, entry set)`.
 *
 * `fresh` and a caller-supplied runtime bypass the cache: both mean "this load
 * must be its own instance" (HMR re-evaluation, the CLI preload).
 */
export interface CachedSessionPluginLoad {
	result: LoadExtensionsResult;
	/** Leave this generation. The last user of a retired generation disposes it. */
	release(): void;
}

export async function loadSessionPluginsCached(
	paths: readonly string[],
	cwd: string,
	eventBus: EventBus,
	options: SessionPluginLoadOptions = {},
): Promise<CachedSessionPluginLoad> {
	if (options.fresh === true || options.runtime !== undefined) {
		return { result: await loadSessionPlugins(paths, cwd, eventBus, options), release: () => {} };
	}
	const key = sessionPluginCacheKey(paths, cwd);
	let pending = sessionLoadCache.get(key);
	if (!pending) {
		pending = (async () => {
			const result = await loadSessionPlugins(paths, cwd, eventBus, options);
			for (const extension of result.extensions) sharedExtensions.add(extension);
			return {
				result,
				users: 0,
				retired: false,
				pending: {
					providers: [...result.runtime.pendingProviderRegistrations],
					media: [...result.runtime.pendingMediaProviderRegistrations],
					design: [...result.runtime.pendingDesignSystemRegistrations],
				},
			};
		})();
		sessionLoadCache.set(key, pending);
		// A load that throws is not cached; the next session retries.
		pending.catch(() => sessionLoadCache.delete(key));
	}
	const entry = await pending;
	entry.users += 1;
	let released = false;
	const release = (): void => {
		if (released) return;
		released = true;
		entry.users = Math.max(0, entry.users - 1);
		if (entry.users === 0 && entry.retired) void disposeCachedGeneration(entry);
	};
	// Refill the queues: a session with its own ModelRegistry must still see
	// the registrations, and `sdk` drains them per session.
	entry.result.runtime.pendingProviderRegistrations = [...entry.pending.providers];
	entry.result.runtime.pendingMediaProviderRegistrations = [...entry.pending.media];
	entry.result.runtime.pendingDesignSystemRegistrations = [...entry.pending.design];
	return { result: entry.result, release };
}

/**
 * Load plugin entries for one session.
 *
 * Failures are collected rather than thrown: one malformed plugin must not cost
 * the session every other plugin it had.
 */
export async function loadSessionPlugins(
	paths: readonly string[],
	cwd: string,
	eventBus: EventBus,
	options: SessionPluginLoadOptions = {},
): Promise<LoadExtensionsResult> {
	// The runtime is constructed up front because every mount registers into
	// it; a caller-injected runtime (preload path) replaces the fresh one so
	// its pending queues and ledgers stay the session's single source.
	const runtime = options.runtime ?? new PluginRuntime();
	runtime.pluginScope ??= mintPluginScope();
	const scope = runtime.pluginScope;
	runtime.promptHost = options.promptHost;
	runtime.sessionEventBus = eventBus;
	const extensions: Extension[] = [];
	const errors: Array<{ path: string; error: string }> = [];

	const admissible = await sessionAdmissiblePaths(paths, errors);
	if (admissible.length === 0) return { extensions, errors, runtime };

	const readConfig = options.readConfig ?? (await defaultSessionConfigReader(options.settings));

	// Plugins resolve each other's declared `provide` names within one session.
	// Without this registry every cross-plugin dependency failed the `inject`
	// gate ("service-missing"), because nothing recorded what a sibling
	// published — a plugin pair that works in the desktop daemon limped along
	// in the terminal with a load warning instead of loading. It hangs off the
	// runtime so a later hot reload mounts through the same ledger: recording
	// only inside this loop left the reload path with no provider names at all.
	if (runtime.sessionServices === undefined) runtime.sessionServices = new SessionServiceLedger();
	const services = runtime.sessionServices;
	// Declaration order decides who may depend on whom, so a provider that
	// sorts after its consumer would be refused for no reason. Load order is
	// dependency order; discovery order is a file-system accident.
	const ordered = orderByDeclaredServices(admissible);

	for (const entryPath of ordered) {
		// No `wrapApi`: `mountPlugin` builds the API itself from `ctx.runtime`,
		// `cwd` and `eventBus` — the three things that make this the SESSION's
		// plugin rather than a shared one. Overriding it here would hand the
		// plugin a second API that bypasses the cordis primitives.
		const mounted = await mountPlugin({
			entryPath,
			cwd,
			eventBus,
			runtime: runtime as unknown as MountContext["runtime"],
			readConfig,
			fresh: options.fresh === true,
			scope,
			serviceRegistry: services.registry,
		});
		if (!mounted.ok) {
			errors.push({ path: entryPath, error: `${mounted.code}: ${mounted.message}` });
			continue;
		}
		// Publish what this plugin declared, so a later mount's `inject` finds it.
		services.publish(mounted.extension.resolvedPath, mounted.entry, mounted.published);
		extensions.push(mounted.extension);
	}

	return { extensions, errors, runtime };
}

/**
 * Service names one session's plugins publish to each other.
 *
 * Read by the `inject` gate before a mount and by `pi.service(name)` after it,
 * from the same map — so a dependency that passed the gate is reachable, and a
 * name never outlives the plugin that provided it. One ledger serves a whole
 * session: the initial load fills it, and `reloadSessionPlugin` remounts
 * against it, which is why it lives on the runtime rather than in the load
 * loop that first created it.
 */
export class SessionServiceLedger {
	/**
	 * Keyed by service name. `source` is the resolved entry path, which stays
	 * stable across a reload even when the replacement renames itself — that is
	 * what lets a reload retract the names the previous instance published.
	 */
	readonly #provided = new Map<string, { owner: string; source: string; service?: unknown }>();

	readonly registry: ServiceRegistry = {
		host: HOST_SERVICES,
		hasProvided: name => this.#provided.has(name),
		providerOf: name => this.#provided.get(name)?.owner,
		resolve: <T = unknown>(name: string): T | undefined => this.#provided.get(name)?.service as T | undefined,
	};

	/**
	 * Publish what one entry declares, retracting names it no longer declares.
	 *
	 * A reload re-runs this for the same `source`, so a name the replacement
	 * dropped must disappear rather than keep pointing at the instance it came
	 * from — otherwise `hasProvided` answers yes for a service nothing serves.
	 * Call it only after a successful mount: retracting first would strip a
	 * working plugin's names when its replacement fails to load.
	 */
	publish(source: string, entry: CordisPluginEntry | null, published: Record<string, unknown> | undefined): void {
		const owner = entry?.name ?? source;
		const declared = new Set(providedServices(entry));
		for (const [name, record] of this.#provided) {
			if (record.source === source && !declared.has(name)) this.#provided.delete(name);
		}
		for (const service of declared) {
			// Each name takes its own field, so `pi.service("a")` never receives
			// the whole publish object.
			this.#provided.set(service, { owner, source, service: published?.[service] });
		}
	}
}

/**
 * Order entries so every plugin mounts after the plugins whose `provide` it
 * `inject`s. Discovery order comes from the file system (alphabetical), which
 * put `board` before `visuals` and refused a dependency that was about to
 * exist. Declaration order is the only correct order for this gate; a cycle
 * keeps discovery order (neither can be satisfied first, and the gate already
 * reports whichever one loses).
 */
function orderByDeclaredServices(paths: readonly string[]): string[] {
	const declared = paths.map(entryPath => {
		const entry = readDeclaredServiceNames(entryPath);
		return { entryPath, provide: entry.provide, inject: entry.inject };
	});
	const byService = new Map<string, string>();
	for (const item of declared) {
		for (const service of item.provide) if (!byService.has(service)) byService.set(service, item.entryPath);
	}

	const ordered: string[] = [];
	const placed = new Set<string>();
	const visiting = new Set<string>();
	const visit = (entryPath: string): void => {
		if (placed.has(entryPath) || visiting.has(entryPath)) return;
		visiting.add(entryPath);
		const item = declared.find(candidate => candidate.entryPath === entryPath);
		for (const service of item?.inject ?? []) {
			const provider = byService.get(service);
			if (provider !== undefined && provider !== entryPath) visit(provider);
		}
		visiting.delete(entryPath);
		if (placed.has(entryPath)) return;
		placed.add(entryPath);
		ordered.push(entryPath);
	};
	for (const item of declared) visit(item.entryPath);
	return ordered;
}

/** Names one plugin declares in a static `inject` / `provide` export. */
function readDeclaredServiceNames(entryPath: string): { inject: readonly string[]; provide: readonly string[] } {
	// A static read, not an import: ordering must not evaluate a plugin before
	// its own mount (a plugin may register on import), and a gate that needs
	// the module would be a second load of it.
	let source: string;
	try {
		source = readFileSync(entryPath, "utf8");
	} catch {
		return { inject: [], provide: [] };
	}
	const read = (field: "inject" | "provide"): string[] => {
		const array = new RegExp(`export\\s+const\\s+${field}\\s*=\\s*\\[([^\\]]*)\\]`, "u").exec(source);
		if (!array) return [];
		return [...array[1].matchAll(/"([^"]+)"|'([^']+)'/gu)].map(match => match[1] ?? match[2] ?? "");
	};
	return { inject: read("inject"), provide: read("provide") };
}

/** Apply the session's pre-flight policy: enablement condition + compatibility. */
async function sessionAdmissiblePaths(
	paths: readonly string[],
	errors: Array<{ path: string; error: string }>,
): Promise<string[]> {
	if (paths.length === 0) return [];
	const { exemptions, warnings } = readCompatibilityExemptions(resolveCompatibilityPath());
	for (const warning of warnings) logger.warn(warning);
	const admissible: string[] = [];
	for (const entryPath of paths) {
		// Checked before any import, so a gated-out plugin never runs code.
		if (!(await enablementAllowsPath(entryPath))) continue;
		const gate = await compatibilityGateForExtensionPath(entryPath, exemptions);
		if (gate && gate.status !== "exempted") {
			errors.push({ path: entryPath, error: pluginCompatibilityWarning(gate) });
			continue;
		}
		if (gate) logger.warn("compatibility exemption active, loading anyway", { path: entryPath });
		admissible.push(entryPath);
	}
	return admissible;
}

/** The default config reader: the shared Track A reader (one store, one id). */
export async function defaultSessionConfigReader(settings?: Settings): Promise<MountContext["readConfig"]> {
	return entryPath => readDeclaredPluginConfig(entryPath, settings);
}

/**
 * Remount one Track A entry in place, through the same pipeline as its first
 * mount: the inject gate, the declared `Config` (validated and defaulted), and
 * the fiber ledger all apply again. Used by a session's hot reload so a config
 * edit replaces the plugin instead of leaving the old instance running.
 */
export async function reloadSessionPlugin(options: {
	entryPath: string;
	cwd: string;
	runtime: LoadExtensionsResult["runtime"];
	eventBus: EventBus;
	settings?: Settings;
}): Promise<{ extension: Extension | null; errors: string[] }> {
	const readConfig = await defaultSessionConfigReader(options.settings);
	const scope = options.runtime.pluginScope ?? mintPluginScope();
	options.runtime.pluginScope = scope;
	// Same ledger the first load populated: a plugin that `inject`s a service
	// its sibling provides must remount against what that sibling published,
	// not an empty registry that reports the dependency as missing.
	if (options.runtime.sessionServices === undefined) {
		options.runtime.sessionServices = new SessionServiceLedger();
	}
	const services = options.runtime.sessionServices;
	const mounted = await mountPlugin({
		entryPath: options.entryPath,
		cwd: options.cwd,
		eventBus: options.eventBus,
		runtime: options.runtime as unknown as MountContext["runtime"],
		readConfig,
		fresh: true,
		scope,
		serviceRegistry: services.registry,
	});
	if (mounted.ok) {
		// The replacement may declare a different `provide` set than the instance
		// it replaced. Reconciling after a successful mount both publishes the
		// new names and retracts the ones the old instance served, so a dropped
		// name cannot keep answering `hasProvided` for a service nothing runs.
		services.publish(mounted.extension.resolvedPath, mounted.entry, mounted.published);
	}
	return mounted.ok
		? { extension: mounted.extension, errors: [] }
		: { extension: null, errors: [`${mounted.code}: ${mounted.message}`] };
}
