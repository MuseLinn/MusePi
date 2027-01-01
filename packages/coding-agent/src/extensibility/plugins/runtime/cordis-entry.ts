/**
 * The cordis plugin entry triple — `name` / `inject` / `Config` / `apply`.
 *
 * musePi runs plugins on cordis (`@deepseek-ai/cordis`): each user plugin is a
 * fiber under `musepi-dynamic-extensions`, and each registration it makes is an
 * effect on that fiber. So the honest entry shape is the framework's own — the
 * previous `export default function (pi)` shape is the Pi/omp legacy surface
 * (`extensibility/extensions/`), which stays exactly as upstream wrote it.
 *
 * Both shapes load, and the difference is what the host can do for you:
 *
 * | | legacy factory | cordis triple |
 * |---|---|---|
 * | identity | derived from the file path | declared `name` |
 * | dependencies | none — the plugin guesses | `inject`, checked before mount |
 * | config | manifest `musepi.config` → `apply(ctx, config)` | n/a (no config argument) |
 * | on missing dep | half-loads, fails at first use | refuses to mount, says why |
 *
 * The triple is *optional* per capability so this can land incrementally: a
 * plugin that only adds `name` gets better diagnostics; one that adds `inject`
 * gets the dependency gate.
 */

import { Service } from "@deepseek-ai/cordis";
import { logger } from "@musepi/pi-utils";
import { PLUGIN_SERVICE_NAMES } from "../services/plugin-carrier";

/** A plugin entry in cordis shape. */
export interface CordisPluginEntry {
	/** Diagnostic name for the fiber and `inspect()`. Defaults to the path-derived name. */
	readonly name?: string;
	/** Service names this plugin requires to be mountable. */
	readonly inject?: readonly string[];
	/** Service names this plugin provides to others. */
	readonly provide?: readonly string[];
	/** Declarative config schema. Presence makes `apply` receive the config;
	 *  a cordis object entry also receives the manifest-declared fields, so a
	 *  package can keep its schema in `musepi.config` instead. */
	readonly Config?: unknown;
	/**
	 * The entry body. May RETURN the objects its `provide` names refer to,
	 * keyed by name — that is what the mount's delivered map hands to a consumer.
	 *
	 * Returning nothing is fine for a plugin that provides names only as a
	 * declaration (or provides none); those names resolve to `undefined` for a
	 * consumer, which is a question the consumer must handle anyway because a
	 * provider can unload at any time.
	 */
	apply(ctx: unknown, config?: unknown): unknown;
}

/** What a plugin module may export: any accepted entry shape. */
export type PluginEntryModule =
	| CordisPluginEntry
	// Legacy: a bare factory taking the façade API.
	| ((api: never, config?: unknown) => unknown)
	| { default?: CordisPluginEntry | ((api: never, config?: unknown) => unknown) };

/** A factory in the shape the mount pipeline expects.
 *
 *  The second argument is the plugin's declared config, present only for a
 *  cordis entry. A legacy factory ignores it — passing an extra argument to a
 *  function that declares one parameter is indistinguishable from not passing
 *  it, so both shapes can be called through this one type. */
export type PluginEntryFactory = (api: never, config?: unknown) => unknown;

/**
 * What a plugin can `inject`.
 *
 * Resolved in this order:
 *  1. a host service (see {@link HOST_SERVICES});
 *  2. a service another plugin `provide`s — but only once that plugin is
 *     MOUNTED, because a provided name is only real while its provider lives.
 *
 * Anything else is missing, and the plugin is refused rather than half-loaded.
 */
export interface ServiceRegistry {
	/** Names this host provides itself. */
	readonly host: ReadonlySet<string>;
	/** Whether a plugin-provided service is currently available. */
	hasProvided(name: string): boolean;
	/** Who provides `name` (for the refusal message). */
	providerOf(name: string): string | undefined;
	/**
	 * The service object itself, or `undefined` when it is not available.
	 *
	 * This is the delivery half of `inject`: the gate refuses a plugin whose
	 * dependencies nothing provides, and this hands the name over. Both read the
	 * same registry, so a dependency that passed the gate is reachable.
	 */
	resolve<T = unknown>(name: string): T | undefined;
}

/** The host's own services. */
export const HOST_SERVICES: ReadonlySet<string> = new Set([
	// The process root's rows. `ensureRootServices` installs one instance of
	// each before the first plugin fiber, so a plugin may declare any of them.
	...PLUGIN_SERVICE_NAMES,
	// Daemon-owned seams that are not plugin-facing rows of their own.
	"llm",
	"attachments",
]);

/**
 * Host-scope additions to {@link HOST_SERVICES}.
 *
 * `compat` is a root service row, but only a host-scope plugin may inject it:
 * it registers foreign-format detectors into the same registry host readers
 * use. Session and preset registries deliberately keep using
 * `HOST_SERVICES` without this addition, so their mount gate refuses it.
 */
export const HOST_SCOPE_SERVICES: ReadonlySet<string> = new Set([...HOST_SERVICES, "compat"]);

/** A registry that knows only the host (no plugin providers). */
export function hostOnlyRegistry(): ServiceRegistry {
	return {
		host: HOST_SERVICES,
		hasProvided: () => false,
		providerOf: () => undefined,
		resolve: () => undefined,
	};
}

/**
 * A plugin's declared service dependencies, in either entry shape.
 *
 * An object entry carries them as `inject`; a class carries them as
 * `static inject` (the upstream convention, because a class cannot have an
 * instance field before it is constructed). Reading only the object shape made a
 * class-shaped plugin's dependencies invisible, so the gate let it mount and it
 * failed later on first use instead of being refused at load.
 */
export function declaredInject(entry: CordisPluginEntry | PluginEntryFactory | null): readonly string[] {
	if (entry === null) return [];
	// A class carries its dependencies on the CONSTRUCTOR (`static inject`), because an
	// instance field cannot exist before construction. Reading only the instance shape made a
	// class-shaped plugin's dependencies invisible — the gate said "nothing required", let it
	// mount, and it failed later on first use. The comment above described this; the code did
	// not, so every `Service` subclass silently lost its `inject`.
	const raw =
		(entry as { inject?: unknown }).inject ??
		(entry as { static?: unknown } & { constructor?: { inject?: unknown } }).constructor?.inject ??
		(entry as unknown as { constructor: { inject?: unknown } }).constructor?.inject;
	if (Array.isArray(raw)) {
		return raw.filter((name): name is string => typeof name === "string" && name.length > 0);
	}
	if (typeof raw === "object" && raw !== null) {
		const record = raw as Record<string, unknown>;
		// Cordis 4.x structured inject: `{ required?: string[], optional?: string[] }`
		if ("required" in record || "optional" in record) {
			const req = record.required;
			if (!Array.isArray(req)) return [];
			return req.filter((name): name is string => typeof name === "string" && name.length > 0);
		}
		// Cordis 4.x map inject: `{ serviceName: true | { required?: boolean } }`
		const out: string[] = [];
		for (const [key, spec] of Object.entries(record)) {
			if (!key) continue;
			if (spec === true) {
				out.push(key);
			} else if (typeof spec === "object" && spec !== null && (spec as { required?: unknown }).required !== false) {
				out.push(key);
			}
		}
		return out;
	}
	return [];
}

/** A plugin's declared provided services, in either entry shape. */
export function declaredProvide(entry: CordisPluginEntry | PluginEntryFactory | null): readonly string[] {
	if (entry === null) return [];
	// Same shape rule as `declaredInject`: a class names its provided services on the
	// constructor. Missing this meant a `Service` subclass published nothing — the host had no
	// name to hand a consumer even though the service object existed.
	const raw =
		(entry as { provide?: unknown }).provide ??
		(entry as unknown as { constructor: { provide?: unknown } }).constructor?.provide;
	if (!Array.isArray(raw)) return [];
	return raw.filter((name): name is string => typeof name === "string" && name.length > 0);
}

/** Names in `inject` that cannot be satisfied. Empty = mountable. */
export function missingServiceDependencies(
	entry: CordisPluginEntry | PluginEntryFactory | null,
	registry: ServiceRegistry = hostOnlyRegistry(),
): string[] {
	return declaredInject(entry).filter(name => !registry.host.has(name) && !registry.hasProvided(name));
}

/** Names a plugin's `provide` declares, normalized (non-strings dropped). */
export function providedServices(entry: CordisPluginEntry | PluginEntryFactory | null): string[] {
	return [...declaredProvide(entry)];
}

/** Whether a module value is a cordis triple (has `apply`). */
export function isCordisPluginEntry(value: unknown): value is CordisPluginEntry {
	return typeof value === "object" && value !== null && typeof (value as { apply?: unknown }).apply === "function";
}

/** Whether a value is a bare legacy factory. */
export function isBareFactory(value: unknown): value is PluginEntryFactory {
	return typeof value === "function";
}

/**
 * Whether a function value must be invoked with `new` rather than called.
 *
 * Only `class` syntax needs it. Cordis's own heuristic (`prototype` present → construct)
 * counts a plain `function (ctx, config)` as a constructor, but that is exactly Track B's
 * legacy factory shape (`export default function (pi)`); constructing it hands the entry the
 * context instead of the facade, so every flat `pi.register*` call disappears. A generator
 * has a prototype too and is called, never constructed.
 */
export function isConstructorPlugin(value: PluginEntryFactory): boolean {
	const GeneratorFunction = function* () {}.constructor;
	const AsyncGeneratorFunction = async function* () {}.constructor;
	if (value instanceof GeneratorFunction || value instanceof AsyncGeneratorFunction) return false;
	return /^\s*class\b/.test(Function.prototype.toString.call(value));
}

/**
 * Normalize any accepted module shape to the plugin's entry.
 *
 * Returns `null` when nothing usable is exported — the caller turns that into a
 * structured load error rather than throwing, because one malformed plugin must
 * not take down the rest of the set.
 */
export function resolvePluginEntry(module: PluginEntryModule): CordisPluginEntry | PluginEntryFactory | null {
	// `{ default }` wrapper (TS transpiles `export default` to it).
	const inner =
		typeof module === "object" && module !== null && "default" in module
			? (module as { default?: unknown }).default
			: module;
	if (inner !== undefined && inner !== null) {
		if (isCordisPluginEntry(inner)) return inner;
		if (isBareFactory(inner)) return inner;
	}
	// A module whose entry is the module itself: named `apply` / `inject` /
	// `name` exports, no default. The Cordis entry shape is `{ name, apply }`,
	// and the host's own plugins are written exactly that way, so a session
	// loader that only looked at `default` would silently mount none of them.
	if (
		typeof module === "object" &&
		module !== null &&
		typeof (module as CordisPluginEntry).apply === "function" &&
		isCordisPluginEntry(module as CordisPluginEntry)
	) {
		return module as CordisPluginEntry;
	}
	return null;
}

/** The declared name of a plugin entry, for diagnostics. */
export function entryName(entry: CordisPluginEntry | PluginEntryFactory, fallback: string): string {
	if (isBareFactory(entry)) return fallback;
	return entry.name ?? fallback;
}

/**
 * Adapt a resolved entry to the invocation shape the loader pipeline expects.
 *
 * A cordis entry's `apply` is bound so it can be called as a plain factory; the
 * `config` argument is threaded separately by the caller (see
 * `readPluginEntryConfig`).
 *
 * A function entry keeps its CALLING CONVENTION: one that must be constructed is
 * constructed. A plugin written as a class is the upstream default shape, and
 * flattening it to a call throws before any of its code runs — so the adapter
 * preserves `new` instead of assuming every function is a plain factory.
 */
export function toFactory(entry: CordisPluginEntry | PluginEntryFactory): PluginEntryFactory {
	if (isBareFactory(entry)) {
		if (!isConstructorPlugin(entry)) return entry;
		// Wrapped so the pipeline keeps one calling convention; `new` happens here.
		//
		// A class plugin's constructor is a CORDIS constructor: it calls
		// `super(ctx, 'name')`, so the first argument must be the Cordis context.
		// Every entry that reaches the loader already receives one — the plugin
		// pipeline passes a real `Context`, and the compatibility base exists only
		// for foreign extensions, which are plain factories, never Cordis classes.
		const Ctor = entry as unknown as new (ctx: unknown, config?: unknown) => unknown;
		const constructed: PluginEntryFactory = async (ctx, config) => {
			const instance = new Ctor(ctx, config);
			// Cordis runs `[Service.init]` after construction when a plugin is mounted with
			// `ctx.plugin()`; this host mounts through `bus.inject`, which does not. Without
			// this call a service that starts work in `init` never starts, and its inner
			// service stays undefined — leaving a consumer holding the mount instead of the
			// service. Calling it here keeps both mount paths equivalent.
			const initKey = (Service as unknown as { init: symbol }).init;
			const initBody = (instance as Record<symbol, unknown>)[initKey];
			if (typeof initBody === "function") await (initBody as () => Promise<void>).call(instance);
			return instance;
		};
		return constructed;
	}
	return entry.apply.bind(entry) as PluginEntryFactory;
}

/** Log a plugin's declared shape once, so a mis-shaped entry is diagnosable. */
export function logEntryShape(name: string, entry: CordisPluginEntry | PluginEntryFactory): void {
	if (isBareFactory(entry)) {
		logger.debug("plugin entry (legacy factory)", { name });
		return;
	}
	logger.debug("plugin entry (cordis triple)", {
		name,
		inject: entry.inject ?? [],
		provide: entry.provide ?? [],
		hasConfig: entry.Config !== undefined,
	});
}
