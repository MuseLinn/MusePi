/**
 * 能力缝声明（索引：docs/capability-seams.md「进程沙箱」）：
 * - 名称+ns：`musepi-sandbox` Cordis 插件、`sandbox` 服务、消费方经 `ctx.get("sandbox")`。
 * - 输入：审批档位（`tools.approvalMode`）、工作区根、每次调用的额外可写根。
 * - 输出：应当 spawn 的 argv（已插入平台 runner）、执行完整度、拒绝签名。
 * - 生命周期：provider 首次请求时构造并缓存；插件卸载时 `[Symbol.dispose]` 撤销临时 ACL 授权。
 * - 启停：与其它 Cordis 插件一致。关掉本插件后，**需要边界的档位拒绝执行**而不是无约束
 *   放行（`SandboxUnavailableError`），与 dsh 的 `SANDBOX_UNAVAILABLE` 语义同构。
 * - 冲突：独占 `sandbox` 服务名；不注册任何工具，只提供包装能力。
 * - 检视入口：`packages/sandbox/`、`packages/sandbox-local/`、
 *   `packages/sandbox-windows-acl/`、`packages/win32-process/`。
 *
 * 为什么是插件而不是能力层函数：dsh 把它做成插件行（`bundle/base/cordis.patch.yml` 的
 * `sandbox` / `sandbox-policy` 行），因为部署要能按平台关掉、替换后端、并在 profile 里配。
 * 这里沿用同一套，且用 Cordis 原生形态：`Service` 子类 + `super(ctx, "sandbox")`。
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { ConfinedArgv, SandboxPolicy, SandboxProvider } from "@musepi/sandbox";

export const name = "musepi-sandbox";

export interface Config {
	/** 覆盖平台 runner 链（测试与特殊部署）。空数组表示按平台自动选择。 */
	runnerCommand?: string[];
	/** runner 失败时 stderr 里的致命签名，配合 `runnerCommand` 使用。 */
	runnerFailureSignatures?: string[];
	/** 探测 runner 可用的超时。 */
	probeTimeoutMs?: number;
}

/**
 * The `sandbox` service a consumer resolves.
 *
 * Deliberately two methods: a consumer asks this host to wrap an argv, or asks whether a
 * boundary is possible at all. It never reaches the platform backend, which is what keeps
 * bwrap/Landlock/Seatbelt/ACL out of every call site.
 */
export class SandboxPlugin extends Service {
	/** Nothing to wait for: a provider is loaded lazily on first `confine()`. */
	static inject = [] as const;

	/**
	 * The name this service publishes under.
	 *
	 * On the CONSTRUCTOR, which is where a class carries it — `super(ctx, "sandbox")` below
	 * registers it in Cordis, and this is what the host reads to know the name exists before
	 * mounting anything that declares `inject: ["sandbox"]`.
	 */
	static provide = ["sandbox"] as const;

	private readonly config: Config;
	/** One provider per host; created on first need, then cached (null = cannot confine). */
	private provider: SandboxProvider | null | undefined;

	constructor(ctx: Context, config?: Config) {
		super(ctx, "sandbox");
		this.config = config ?? {};
		// The fiber owns the backend: unloading the plugin disposes the provider, which
		// revokes the temp ACL grants it made. Nothing is left to the caller's bookkeeping.
		ctx.effect(
			() => () => {
				const current = this.provider;
				this.provider = undefined;
				if (current && typeof (current as unknown as { dispose?: () => void }).dispose === "function") {
					(current as unknown as { dispose: () => void }).dispose();
				}
			},
			"sandbox:provider",
		);
	}

	/**
	 * Wrap one execution's argv for confinement under `policy`.
	 *
	 * Throws when no backend exists: returning the original argv would silently remove the
	 * boundary the caller's approval level promised.
	 */
	async confine(argv: readonly string[], policy: SandboxPolicy, signal?: AbortSignal): Promise<ConfinedArgv> {
		const selected = await this.loadProvider();
		if (selected === null) {
			const { SandboxUnavailableError } = await import("@musepi/sandbox");
			throw new SandboxUnavailableError(policy.mode, "no sandbox backend is available on this host");
		}
		return selected.confine(argv, policy, signal);
	}

	/** Whether this host can enforce a boundary at all. */
	async available(): Promise<boolean> {
		return (await this.loadProvider()) !== null;
	}

	/** Load the platform backend lazily. `null` means this host cannot confine. */
	private async loadProvider(): Promise<SandboxProvider | null> {
		if (this.provider !== undefined) return this.provider;
		try {
			const [{ Context: CordisContext }, { LocalSandboxProvider }] = await Promise.all([
				import("@deepseek-ai/cordis"),
				import("@musepi/sandbox-local"),
			]);
			this.provider = new LocalSandboxProvider(new CordisContext(), {
				runnerCommand: this.config.runnerCommand ?? [],
				runnerFailureSignatures: this.config.runnerFailureSignatures ?? [],
				probeTimeoutMs: this.config.probeTimeoutMs ?? 5_000,
			}) as unknown as SandboxProvider;
			return this.provider;
		} catch {
			// No backend for this platform, or its runtime is missing. Recorded so the cost
			// is one failed import rather than one per command.
			this.provider = null;
			return null;
		}
	}
}

export default SandboxPlugin;
