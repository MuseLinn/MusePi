/**
 * `compat` — the host-side registry the compatibility base reports foreign
 * package formats through.
 *
 * Reading a foreign package's declaration is a host question, not a plugin
 * capability: the install report and the profile inventory ask "what does this
 * package declare, and can this host account for it?" for formats MusePi does
 * not natively load — the dsh bundle declaration today, other vendor formats
 * as they are supported. Each format is one {@link CompatProvider}: an `id`
 * plus a `describe(dir)` that reads the declaration and stops there.
 *
 * Host code reads only this registry. There is no direct import of a format
 * detector at a call site and no fallback path: a format with no provider
 * registered answers `undefined`, which every caller already treats as "not
 * this format" — the same way `describeDshBundle` answers `isBundle: false`
 * for a package that declares no bundle. Splitting a provider out into its
 * own host plugin later is a registration change, not a call-site change.
 *
 * This service is deliberately **host-only**:
 *
 * - It is not in `PLUGIN_SERVICE_NAMES`, so the Track B adapter does not
 *   inject it into foreign extensions, and no first-party entry declares it.
 * - It is not in `HOST_SERVICES`, so the mount gate refuses a plugin that
 *   declares `inject: ["compat"]` — a plugin fiber has no business answering
 *   host questions about other packages.
 * - It is not in `PLUGIN_SERVICES` either. `ensurePluginServices` mounts that
 *   list unconditionally once per root; a second mounting owner for the same
 *   name would either double-provide (Cordis throws) or race the first. This
 *   file is the single mounting owner, via {@link ensureCompatService}.
 *
 * The one provider registered today is the dsh-bundle detector, registered in
 * the constructor so that "compat exists" and "the dsh format is describable"
 * are the same fact. `describeDshBundle` itself stays a plain exported
 * function — the provider is a registration, not a replacement.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { dshBundleCompatProvider } from "../dsh/dsh-bundle";
import { hostRoot } from "../runtime/host-root";

/** One foreign format's read-only detector, registered on {@link CompatService}. */
export interface CompatProvider<T = unknown> {
	/** The format's registry id, e.g. `"dsh-bundle"`. Unique per registry. */
	readonly id: string;
	/** Read what the package in `dir` declares. Never loads or applies it. */
	describe(dir: string): Promise<T>;
}

/** The `compat` service: every registered format detector, by id. */
export class CompatService extends Service {
	// A plain field, not `#providers`: Cordis binds service methods to its own
	// `this`, and a `#` brand check fails on that proxy. Every other service
	// keeps state the same way.
	private readonly providerMap = new Map<string, CompatProvider>();

	constructor(ctx: Context) {
		super(ctx, "compat");
		this.register(dshBundleCompatProvider);
	}

	/**
	 * Register one format detector.
	 *
	 * A duplicate `id` throws rather than replacing: two detectors claiming
	 * the same format would make every answer depend on registration order,
	 * and the person who has to debug that is never the person who wrote
	 * either detector.
	 */
	register(provider: CompatProvider): void {
		if (this.providerMap.has(provider.id)) {
			throw new Error(`compat provider "${provider.id}" is already registered`);
		}
		this.providerMap.set(provider.id, provider);
	}

	/**
	 * Describe the package in `dir` through the provider registered as `id`.
	 *
	 * `undefined` when no provider carries that id — the registry's way of
	 * saying the format is not supported here. A provider that exists always
	 * answers, including "this package is not in my format".
	 */
	async describe<T = unknown>(id: string, dir: string): Promise<T | undefined> {
		const provider = this.providerMap.get(id);
		if (provider === undefined) return undefined;
		return (await provider.describe(dir)) as T;
	}

	/** The registered provider ids, in registration order. */
	providers(): string[] {
		return [...this.providerMap.keys()];
	}
}

const COMPAT_INSTALLED = Symbol.for("musepi.compatService");

/**
 * The process's `compat` service, mounted on the root on first use.
 *
 * The mounting promise is keyed on the root itself (the same guard shape
 * `ensurePluginServices` uses), so a fresh root after `resetHostRoot` mounts
 * a fresh service instead of resolving to the detached one. Host code that
 * needs a format answer calls this; it is also the reason the capability
 * report works in a process where no plugin fiber has ever run.
 */
export function ensureCompatService(): Promise<CompatService> {
	const marked = hostRoot() as Context & { [COMPAT_INSTALLED]?: Promise<CompatService> };
	marked[COMPAT_INSTALLED] ??= (async () => {
		const existing = marked.get("compat", false) as CompatService | undefined;
		if (existing !== undefined) return existing;
		await marked.plugin(CompatService);
		const mounted = marked.get("compat", false) as CompatService | undefined;
		if (mounted === undefined) {
			throw new Error("compat service did not provide itself on the host root");
		}
		return mounted;
	})();
	return marked[COMPAT_INSTALLED];
}
