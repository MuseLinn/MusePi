/**
 * `compat` — **Track B's** host-side registry for foreign package formats.
 *
 * Track A (the dsh-aligned cordis plugin system) never reads it: its
 * dependencies are the services it injects. Compat exists so the host can
 * report what a package built for another harness declares, and so a future
 * format plugin can register itself without a call-site change.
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
 *
 * 能力缝声明（兼容底座外来格式）：
 * - 名称+ns：`compat`（宿主服务，无 RPC ns）。
 * - 输入：`register(provider)` 一个 `{ id, describe(dir) }`；`describe(id, dir)` 按 id 读；
 *   `describeAll(dir)` 问全部 provider，只保留答过的。
 * - 输出：provider 注册表与各自的只读清单；未注册的格式回答 `undefined`，不造假。
 * - 生命周期：进程根上单独按需挂载一次（`ensureCompatService`），root 重置后重建；
 *   provider 由所有者或宿主插件在挂载时注册。
 * - 启停：always-on；内建 provider 无独立开关，宿主插件注册的 provider 随其 fiber 回收。
 * - 冲突：重复 id 抛错不覆盖；会话与 preset 注册表不含此名，挂载门直接拒绝。
 *   检视入口：本文件 + `compat/format-providers.ts` + `runtime/root-services.ts`。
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

	/**
	 * Describe the package in `dir` through every provider, keeping only the
	 * formats that recognized it.
	 *
	 * The report does not name format ids: a new provider participates as soon
	 * as it is registered. A provider that does not recognize the package
	 * answers `undefined` and is dropped here, so "no formats" means exactly
	 * that rather than a list of empty answers.
	 */
	async describeAll(dir: string): Promise<Array<{ id: string; inventory: unknown }>> {
		// No directory means no declaration to read. Returning before the stats
		// keeps an install with no resolved path (a refused or pending package)
		// from paying one filesystem round trip per provider.
		if (dir === "") return [];
		const described = await Promise.all(
			[...this.providerMap.values()].map(async provider => ({
				id: provider.id,
				inventory: await provider.describe(dir),
			})),
		);
		return described.filter(entry => entry.inventory !== undefined);
	}
}
