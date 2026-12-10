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
 * This service is a root row like the other plugin-facing services, but it
 * is deliberately not session-injectable:
 *
 * - It is not in `PLUGIN_SERVICE_NAMES`, so the Track B adapter does not
 *   inject it into foreign extensions, and the mount pool never hands it to
 *   a session plugin by default.
 * - Only the host-scope registry names it as a host service. Session and
 *   preset registries deliberately omit it, so their mount gate refuses
 *   `inject: ["compat"]` there.
 * - A host-scope plugin may inject it to register another foreign format;
 *   that is the same registry host readers use, so there is still one
 *   implementation and one answer.
 *
 * Mounting lives in `runtime/root-services.ts`, the single owner for every
 * root service row. This class only owns the provider map.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";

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
