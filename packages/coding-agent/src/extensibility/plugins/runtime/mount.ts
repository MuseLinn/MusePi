/**
 * Track A mount pipeline — the cordis plugin system's own import + bind.
 *
 * musePi has TWO plugin tracks, and this is the one that is musePi's own:
 *
 * - **Track A — `plugins/`**: musePi plugins running on cordis
 *   (`@deepseek-ai/cordis`). Each plugin is a fiber; each registration is an
 *   effect on it. The entry shape is the framework's own
 *   (`name` / `inject` / `Config` / `apply`), see `cordis-entry.ts`.
 * - **Track B — `extensions/`**: forward compatibility for extensions written
 *   for other agents (Pi / omp / Claude Code / Codex). That code is upstream's,
 *   kept byte-for-byte, and speaks the `pi.*` façade.
 *
 * Why this module exists rather than reusing `extensions/loader.ts`: that file
 * is Track B's, and the whole point of keeping it is that it stays identical to
 * upstream so a merge is a no-op. Routing Track A's mounts through it meant
 * every cordis feature (dependency gates, declared config, module identity)
 * landed in the legacy file, and the two tracks' behaviour got coupled through
 * shared code that only one of them owns. So Track A mounts here.
 *
 * What it deliberately still shares: the module loader
 * (`loadLegacyPiModule`), because there is one way to import a user-supplied TS
 * entry in this host. The API is **not** shared: this pipeline hands every entry
 * its real Cordis `Context` and refuses a foreign `export default (pi)`
 * extension (`entry-shape`) — those are mounted by the compatibility layer with
 * its adapter, so the plugin pipeline has exactly one API.
 *
 * The split is therefore about *policy* (identity, dependency gating, config
 * validation) living on the track that owns it, not about forking mechanisms.
 */

import { type Context, Service } from "@deepseek-ai/cordis";

import { runWithToolProviderOwner } from "../../../tools/tool-ownership";
import type { EventBus } from "../../../utils/event-bus";
import type { DynamicExtensionLoadErrorCode } from "../../extensions/dynamic-extension-error";
import { DynamicExtensionLoadError } from "../../extensions/dynamic-extension-error";
import { recordHostExtensionModes } from "../../extensions/host-modes";
import type { Extension, ExtensionAPI, ExtensionFactory } from "../../extensions/types";
import { runPluginInFiber } from "../../plugin-runtime/plugin-api";
import { withHostGuard } from "../../utils";
// STATIC, not `await import()`: this module holds process-wide state (the source
// graph snapshot the loader records, and the module cache it keys imports on). A
// dynamic import resolved to a second instance in practice — the loader wrote
// into one copy while the runtime read the other and saw no record at all, so
// every plugin looked like a one-file graph and no edit was ever detected.
import { entryNeedsGraphSnapshot, loadLegacyPiModule } from "../compat/legacy-pi-compat";
import {
	type CordisPluginEntry,
	declaredInject,
	hostOnlyRegistry,
	isConstructorPlugin,
	isCordisPluginEntry,
	type PluginEntryFactory,
	providedServices,
	resolvePluginEntry,
	type ServiceRegistry,
	toFactory,
} from "./cordis-entry";
import { disposePluginPrimitives } from "./cordis-primitives";
import { validateDeclaredPluginConfig, wrapVolatileConfig } from "./declared-config";

/** One runtime mount request. A composition row keeps its own identity and
 * config even when another row resolves to the same entry file. Plain string
 * inputs remain the package-level form with no row overrides. */
export interface PluginRuntimeTarget {
	readonly path: string;
	readonly rowId?: string;
	readonly config?: Record<string, unknown>;
	readonly additionalInject?: readonly string[];
}

/** A mount that could not proceed, with the reason and a stable code. */
export interface MountFailure {
	ok: false;
	/** Machine-readable cause, for the management surface.
	 *
	 *  `entry-missing` / `service-missing` are this pipeline's own; the rest are
	 *  propagated verbatim from a structured error thrown inside the ledger (a
	 *  command collision, a rejected manifest, a plain throw reported as
	 *  `factory-threw`), so the attribution survives instead of being flattened
	 *  into one generic code. */
	code: DynamicExtensionLoadErrorCode;
	message: string;
}

/** A mount that succeeded. `ok` is a literal so callers can narrow on it. */
export interface MountedPlugin {
	ok: true;
	extension: Extension;
	/** The evaluated namespace, retained so a failed profile batch can remount
	 *  the previous instance without importing mutated disk sources again. */
	module: unknown;
	/** The entry as the plugin exported it, in either shape (null when it used the
	 *  bare legacy factory form). A class entry is the class itself. */
	entry: CordisPluginEntry | PluginEntryFactory | null;
	/** The plugin's declared config, already coerced. Empty when none declared. */
	config: Record<string, unknown>;
	/** What `apply` returned: the objects its `provide` names refer to, keyed by
	 *  name. `undefined` for a legacy factory or a cordis entry that returns
	 *  nothing — both mean "publishes no objects", which is legal. */
	published?: Record<string, unknown>;
}

/** Either a mounted plugin or the reason it could not be mounted. */
export type MountResult = MountedPlugin | MountFailure;

/** Everything a mount needs, supplied by the caller (the cordis runtime). */
export interface MountContext {
	/** Absolute entry path. */
	entryPath: string;
	cwd: string;
	eventBus: EventBus;
	runtime: Parameters<typeof runPluginInFiber>[1];
	/**
	 * Reads this plugin's config values out of the store, coerced to its fields.
	 *
	 * Called ONLY when the entry is a cordis triple. A legacy factory declares no
	 * config, so it must not pay for the read — and must not be able to fail
	 * because of it.
	 */
	readConfig: (entryPath: string) => Promise<{ fields: readonly unknown[]; values: Record<string, unknown> }>;
	/**
	 * Resolves `inject` names: host services plus services other MOUNTED plugins
	 * `provide`. Omitted = host services only, which is the right default for a
	 * mount that is not part of a running plugin set (tests, one-off loads).
	 */
	serviceRegistry?: ServiceRegistry;
	/** Extra dependencies declared by a composition row, in addition to the module's own `inject`. */
	additionalInject?: readonly string[];
	/**
	 * Wraps the API so registrations become fiber effects (the ledger). The
	 * cordis runtime passes its own; tests can pass identity.
	 */
	wrapApi?: (api: ExtensionAPI, extension: Extension) => ExtensionAPI;
	/** Re-evaluate the module instead of reusing the process-wide instance. */
	fresh?: boolean;
	/** A namespace already imported by a profile transaction preflight. */
	module?: unknown;
	/** Tag this instance as part of one preset generation, so instance-level
	 *  listeners are filtered to sessions that joined that preset. */
	scopeTag?: object;
	/**
	 * The Cordis scope this plugin fiber is created in.
	 *
	 * Defaults to the runtime's root bus. A preset passes its own scope so a
	 * sibling row's `provide` is visible to this plugin's `ctx.get(...)` (Cordis
	 * visibility runs down the tree), which makes plugin-to-plugin delivery
	 * native instead of a side registry.
	 */
	mountContext?: Context;
	/** The plugin generation receiving this mount's tool-provider registrations
	 *  (the agent scope). Omitted mounts register into the global layer. */
	scope?: string;
}

/**
 * Create an empty `Extension` for a plugin entry.
 *
 * Track B's `createPluginRecord` is module-private, and reaching into it would
 * couple the two tracks again — exactly what this split removes. The shape is
 * declared in `extensions/types.ts` (shared vocabulary, not Track B policy), so
 * Track A builds its own and both tracks agree on the object the rest of the
 * host reads.
 */
function createPluginExtension(entryPath: string, resolvedPath: string): Extension {
	return {
		path: entryPath,
		resolvedPath,
		track: "plugin",
		tools: new Map(),
		assistantThinkingRenderers: [],
		fileWriteFallbackHandlers: [],
		fileDeleteFallbackHandlers: [],
		messageRenderers: new Map(),
		composerShapes: new Map(),
		commands: new Map(),
		flags: new Map(),
		shortcuts: new Map(),
		settings: new Map(),
		components: [],
		promptSections: [],
		modes: [],
		rpcs: new Map(),
		webRoutes: [],
		skills: [],
		subagents: new Map(),
		toolViews: [],
		widgets: [],
		markdownBlocks: [],
		notificationChannels: [],
		services: [],
		memoryBackendProviders: [],
		themeTokens: [],
		mediaProviders: [],
		designSystems: [],
		statusBarSegments: [],
		scrollbarSkins: [],
		sendFlightCurves: [],
		motionEffects: [],
		uiThemes: [],
		destinations: [],
		magicKeywords: [],
	};
}

/** Resolve a loaded module to a callable entry body.
 *
 *  Returns `null` when nothing usable is exported, which the caller turns into a
 *  structured load error rather than a throw (one malformed plugin must not take
 *  down the rest of the set). */
function resolveFactory(module: unknown): PluginEntryFactory | null {
	const entry = resolvePluginEntry(module as never);
	if (entry === null) return null;
	// One adapter for both shapes: it preserves the calling convention, so a
	// class is constructed rather than called. Dispatching here on `isBareFactory`
	// and returning the value as-is bypassed that and handed a class to the
	// pipeline as if it were a plain factory.
	return toFactory(entry);
}

/** Import an entry without binding it. Profile reloads run this phase for the
 *  whole affected batch before disposing any active fiber. */
export async function importPluginEntry(entryPath: string, fresh: boolean): Promise<unknown> {
	// The graph snapshot rewrites `@(scope)/pi-*` shims in the entry's own
	// source. An entry compiled as part of the host already resolves those,
	// and snapshotting it reads the host's whole graph (~55s measured for the
	// bundled keyword package), so it is skipped when it cannot help.
	// The host guard fences process.exit/stdin hijacks during evaluation: the
	// same import serves a foreign extension when the host-level fiber runtime
	// reads the entry shape before choosing a track.
	return withHostGuard(async () =>
		loadLegacyPiModule(entryPath, {
			fresh,
			snapshot: await entryNeedsGraphSnapshot(entryPath),
		}),
	);
}

export function pluginEntryAcceptsConfig(entry: unknown): boolean {
	return (
		(entry as { Config?: unknown } | null)?.Config !== undefined ||
		(isCordisPluginEntry(entry) && entry.apply.length >= 2)
	);
}

/**
 * Import one plugin entry and bind it.
 *
 * The order matters: the entry's SHAPE is read before anything is registered, so
 * a plugin that declares a service the host lacks is refused without having
 * registered a single tool. That is the difference between "this plugin is not
 * installed" and "this plugin is installed but half of it is missing".
 */
/** Whether a plugin's return value is a Cordis service instance rather than a publish map. */
function isServiceInstance(value: object): boolean {
	return value instanceof Service;
}

/**
 * What a `Service` plugin actually hands to consumers.
 *
 * A class may register itself (`super(ctx, name)`) and still delegate the behaviour to an
 * object it owns — `musepi-hmr` does exactly that, because the watcher's lifetime is its own
 * and the plugin is only the mount. When the instance exposes a `service` property, that is
 * what a consumer wants; otherwise the instance is the service.
 *
 * Without this a consumer received the mount instead of the service and called methods the
 * mount does not have (`service.requestRestart is not a function`), which is a regression the
 * plugin-loading tests caught.
 */
function publishedServiceFor(instance: object): object {
	const inner = (instance as { service?: unknown }).service;
	return inner !== undefined && inner !== null && typeof inner === "object" ? inner : instance;
}

export async function mountPlugin(ctx: MountContext): Promise<MountResult> {
	let module: unknown;
	try {
		module = ctx.module !== undefined ? ctx.module : await importPluginEntry(ctx.entryPath, ctx.fresh === true);
	} catch (err) {
		return {
			ok: false,
			code: "entry-missing",
			message: `failed to import plugin entry: ${err instanceof Error ? err.message : String(err)}`,
		};
	}

	const inner =
		typeof module === "object" && module !== null && "default" in module
			? (module as { default?: unknown }).default
			: module;
	// Either shape can DECLARE dependencies (`inject` on an object, `static inject`
	// on a class), so the gate reads the resolved entry rather than only the
	// object form — otherwise a class plugin bypassed the gate entirely and failed
	// later, on first use, with no mention of the missing service.
	const entry = resolvePluginEntry(module as never);
	const declared = isCordisPluginEntry(inner) ? inner : null;
	// A plugin is a cordis entry: a named triple (`name` / `inject` / `apply`) or a
	// `Service` class. `export default function (pi)` is a foreign extension and
	// belongs to the compatibility layer, which mounts it through the extension
	// loader with the adapter. Accepting it here would put a second API into the
	// plugin pipeline.
	if (typeof entry === "function" && !isConstructorPlugin(entry)) {
		return {
			ok: false,
			code: "entry-shape",
			message: `plugin entry is a foreign extension (\`export default function (pi)\`); a plugin must export a named cordis entry (\`export const name\` / \`export const inject\` / \`export function apply(ctx)\`) or a Service class: ${ctx.entryPath}`,
		};
	}
	const factory = resolveFactory(module);
	if (factory === null) {
		return {
			ok: false,
			code: "entry-missing",
			message: `plugin entry exports nothing loadable (expected a cordis \`{ name, inject, apply }\` or a Service class): ${ctx.entryPath}`,
		};
	}

	// Declared dependencies are checked BEFORE binding (see the doc above).
	{
		const registry = ctx.serviceRegistry ?? hostOnlyRegistry();
		const required = new Set([...declaredInject(entry), ...(ctx.additionalInject ?? [])]);
		const missing = [...required].filter(name => !registry.host.has(name) && !registry.hasProvided(name));
		if (missing.length > 0) {
			const providers = missing.map(name => {
				const who = ctx.serviceRegistry?.providerOf(name);
				return who === undefined ? name : `${name} (provided by ${who}, not mounted)`;
			});
			return {
				ok: false,
				code: "service-missing",
				message: `plugin requires service(s) this host does not provide: ${providers.join(", ")}`,
			};
		}
	}

	// Read the declared config only for an entry that can receive one: an
	// exported `Config` (object or class form), or a cordis object entry whose
	// `apply` declares a second parameter. First-party packages keep their
	// schema in the manifest (`musepi.config`), which only matters to an entry
	// that reads the argument. A bare legacy factory always skips the read.
	let values: Record<string, unknown> = {};
	if (pluginEntryAcceptsConfig(entry)) {
		const read = await ctx.readConfig(ctx.entryPath).catch(() => ({ values: {} }));
		try {
			values = wrapVolatileConfig(entry, await validateDeclaredPluginConfig(entry, read.values));
		} catch (error) {
			return {
				ok: false,
				code: "config-invalid",
				message: `invalid config: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
	}
	const extension = createPluginExtension(ctx.entryPath, ctx.entryPath);

	try {
		// The factory runs inside the extension's own Cordis fiber, so listeners
		// and apply-time effects are owned by the instance (a plugin is a
		// fiber). A cordis entry receives its declared config; the legacy factory
		// keeps the single-argument call (passing a second arg is indistinguishable
		// from not passing it, but the types are clearer this way).
		//
		// A cordis entry's RETURN value is what it publishes: an object keyed by
		// the names in its `provide`, handed to consumers through the scope it
		// was provided on (`ctx.get(name)` for its siblings). A legacy factory's
		// return is ignored — it predates the contract and returning something
		// there is not a publish.
		const runFactory = () =>
			runPluginInFiber(
				extension,
				ctx.runtime,
				ctx.cwd,
				ctx.eventBus,
				factory as unknown as ExtensionFactory,
				// A plugin is handed the real Cordis context it was mounted under. Every
				// capability is a service on that context, and `effect` / `on` / `logger` are
				// Cordis's own — the plugin pipeline builds no second API.
				ownContext =>
					ctx.wrapApi === undefined
						? (ownContext as unknown as ExtensionAPI)
						: ctx.wrapApi(ownContext as unknown as ExtensionAPI, extension),
				values,
				ctx.scopeTag,
				ctx.serviceRegistry,
				providedServices(entry),
				ctx.mountContext,
				[...declaredInject(entry), ...(ctx.additionalInject ?? [])],
			);
		// Tool-provider registrations belong to the generation that mounted this
		// entry, so a later generation shadows them instead of colliding.
		const returned =
			ctx.scope === undefined
				? await runFactory()
				: await runWithToolProviderOwner(ctx.scope, extension.resolvedPath, runFactory);
		// Only a plain object is a publish. A string/number/array returned by a
		// cordis entry is not one, and treating it as such would hand a consumer
		// nonsense under a name it trusts.
		//
		// A CORDIS CLASS plugin is the exception, and the important one: a `Service`
		// subclass registers itself in `super(ctx, name)`, so its instance IS the service for
		// every name it `provide`s. Reading its own fields as published names gave consumers
		// `{ ctx, name }` instead of the service — the plugin mounted, nothing was handed over,
		// and a consumer's `inject` saw a name that resolved to the wrong object.
		const provides = providedServices(entry);
		const published =
			typeof returned === "object" && returned !== null && !Array.isArray(returned)
				? isServiceInstance(returned)
					? Object.fromEntries(provides.map(name => [name, publishedServiceFor(returned)]))
					: (returned as Record<string, unknown>)
				: undefined;
		// Host-level preset registry: a mode is listable without a live session
		// once any mount has declared it (presets register at host level).
		recordHostExtensionModes([extension]);
		return { ok: true, extension, module, entry, config: values, published };
	} catch (err) {
		// A plugin that throws mid-apply may already have registered primitives,
		// and their cleanups live in the effect ledger. Dropping the ledger
		// entries alone would strand them: a memory backend provider registered
		// before the throw stays registered, so the rollback remount fails with
		// "already registered" and the host is left without its process-wide
		// registrations. Run the effects while the extension still owns them.
		try {
			await disposePluginPrimitives(extension);
		} catch (cleanupError) {
			console.warn("[plugin] cleanup after a failed apply failed:", cleanupError);
		}
		// A structured error thrown from inside the ledger (a command-name
		// collision, a manifest rejection) already carries the right code.
		// Wrapping it as a generic failure would bury the attribution — the
		// whole reason those errors are structured.
		if (err instanceof DynamicExtensionLoadError) {
			return { ok: false, code: err.code, message: err.message };
		}
		return {
			ok: false,
			code: "factory-threw",
			message: `plugin failed during apply: ${err instanceof Error ? err.message : String(err)}`,
		};
	}
}
