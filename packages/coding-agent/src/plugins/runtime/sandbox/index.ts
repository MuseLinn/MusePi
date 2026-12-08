/**
 * 能力缝声明（索引：docs/capability-seams.md「进程沙箱」）：
 * - 名称+ns：`musepi-sandbox` Cordis 插件、`sandbox` 服务、`tools/execution/*` 的消费方。
 * - 输入：审批档位（`tools.approvalMode`）、工作区根、每次调用的额外可写根。
 * - 输出：应当 spawn 的 argv（已插入平台 runner）、执行完整度、拒绝签名。
 * - 生命周期：provider 在首次需要时构造并缓存；插件卸载时 `dispose()` 撤销临时 ACL 授权。
 * - 启停：与其它 Cordis 插件一致。关掉本插件后，**需要边界的档位拒绝执行**而不是无约束
 *   放行（`SandboxUnavailableError`），与 dsh 的 `SANDBOX_UNAVAILABLE` 语义同构。
 * - 冲突：独占 `sandbox` 服务名；不注册任何工具，只提供包装能力。
 * - 检视入口：`packages/sandbox/`、`packages/sandbox-local/`、
 *   `packages/sandbox-windows-acl/`、`packages/win32-process/`。
 *
 * 为什么是插件而不是能力层函数：dsh 把它做成插件行（`bundle/base/cordis.patch.yml` 的
 * `sandbox` / `sandbox-policy` 行），因为部署要能按平台关掉、替换后端、并在 profile 里配
 * `mode` / `workspaceRoot`。这里沿用同一套：插件 `provide` 出 `sandbox` 服务，
 * 消费方 `inject: ["sandbox"]` 后用 `ctx.service("sandbox")` 取。
 */

import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import type { ConfinedArgv, SandboxPolicy, SandboxProvider } from "@musepi/sandbox";

export const name = "musepi-sandbox";
export const inject = [] as const;
export const provide = ["sandbox"] as const;

export interface Config {
	/** 覆盖平台 runner 链（测试与特殊部署）。空数组表示按平台自动选择。 */
	runnerCommand?: string[];
	/** runner 失败时 stderr 里的致命签名，配合 `runnerCommand` 使用。 */
	runnerFailureSignatures?: string[];
	/** 探测 runner 可用的超时。 */
	probeTimeoutMs?: number;
}

/** The `sandbox` service this plugin provides. */
export interface SandboxService {
	/** Wrap one execution's argv for confinement under `policy`. */
	confine(argv: readonly string[], policy: SandboxPolicy, signal?: AbortSignal): Promise<ConfinedArgv>;
	/** Whether this host can enforce anything at all. */
	available(): Promise<boolean>;
	/** Release the backend (plugin unload, tests). */
	dispose(): void;
}

/** One provider per host; created on first need, then cached (null = cannot confine). */
let provider: SandboxProvider | null | undefined;

/** Load the platform backend lazily. `null` means this host cannot confine. */
async function loadProvider(config: Config): Promise<SandboxProvider | null> {
	if (provider !== undefined) return provider;
	try {
		const [{ Context }, { LocalSandboxProvider }] = await Promise.all([
			import("@deepseek-ai/cordis"),
			import("@musepi/sandbox-local"),
		]);
		provider = new LocalSandboxProvider(new Context(), {
			runnerCommand: config.runnerCommand ?? [],
			runnerFailureSignatures: config.runnerFailureSignatures ?? [],
			probeTimeoutMs: config.probeTimeoutMs ?? 5_000,
		}) as unknown as SandboxProvider;
		return provider;
	} catch {
		// No backend for this platform, or its runtime is missing. Recorded so the cost is
		// one failed import rather than one per command.
		provider = null;
		return null;
	}
}

/**
 * The entry body.
 *
 * Returns the `sandbox` service, keyed by the name `provide` declares — that is what
 * `ctx.service("sandbox")` hands to a consumer.
 */
export function apply(_ctx: PluginAPI, config?: Config): { sandbox: SandboxService } {
	const settings = config ?? {};
	const service: SandboxService = {
		async confine(argv, policy, signal) {
			const selected = await loadProvider(settings);
			if (selected === null) {
				// Fail closed: returning the original argv would silently remove the boundary
				// the caller's approval level promised.
				const { SandboxUnavailableError } = await import("@musepi/sandbox");
				throw new SandboxUnavailableError(policy.mode, "no sandbox backend is available on this host");
			}
			return selected.confine(argv, policy, signal);
		},
		async available() {
			return (await loadProvider(settings)) !== null;
		},
		dispose() {
			const current = provider;
			provider = undefined;
			if (current && typeof (current as unknown as { dispose?: () => void }).dispose === "function") {
				(current as unknown as { dispose: () => void }).dispose();
			}
		},
	};
	return { sandbox: service };
}