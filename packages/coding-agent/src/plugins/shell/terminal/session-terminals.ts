/**
 * 能力缝声明（M2-2.4 纪律，索引：docs/capability-seams.md）：
 * - 名称+ns：`musepi-terminal` 的 session-terminals 组件、`sessionTerminals`
 *   服务，消费方经 `ctx.get("sessionTerminals")` 或进程默认单例读取。
 * - 输入：daemon 的 `terminal.*` RPC（TerminalService 转发并注入 sink）、
 *   agent 的 `terminal_*` 工具（经进程默认单例）。
 * - 输出：同一 {@link SessionTerminals} 核心——会话终端记录、屏幕渲染、
 *   接管/交还状态机。RPC 面与工具面共用一个实例，Agent 开的终端因此会
 *   出现在 GUI dock 里。
 * - 生命周期：host 插件卸载时 dispose 全部终端；进程内只应有一个实例
 *   （daemon 未挂载本插件时 TerminalService 用同型核心作回退）。
 * - 启停：与其它 host 插件一致；关掉后 TerminalService 回退自有核心，
 *   工具仍可用（进程默认单例由回退核心安装）。
 * - 冲突：独占 `sessionTerminals` 服务名；不注册工具（工具由
 *   `musepi-tool-terminal` 注册），只提供核心。
 */
import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import {
	createTerminalPtyLauncher,
	SessionTerminals,
	setDefaultSessionTerminals,
	type TerminalDownstream,
} from "@musepi/pi-coding-agent/daemon/session-terminals";
import { registerBuiltinTerminalBackends } from "@musepi/pi-coding-agent/daemon/terminal-provider";
import { defaultTerminalRegistry, type TerminalRegistry } from "@musepi/pi-coding-agent/daemon/terminal-registry";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";

export const name = "musepi-terminal-session-terminals";

/** The `sessionTerminals` service a consumer resolves. */
export class SessionTerminalsPlugin extends Service {
	static inject = [] as const;
	static provide = ["sessionTerminals"] as const;

	readonly core: SessionTerminals;
	#sink: ((conn: unknown, event: TerminalDownstream) => void) | undefined;

	constructor(ctx: Context) {
		super(ctx, "sessionTerminals");
		const api = ctx as unknown as PluginAPI;
		const registry = (api.get("terminal:backends") as TerminalRegistry | undefined) ?? defaultTerminalRegistry;
		if (!registry.hasBackend("bun-pty") && !registry.hasBackend("node-pty")) {
			registerBuiltinTerminalBackends(registry);
		}
		// The daemon host wiring publishes `terminal:deps` (settings reader +
		// plugin-load prepare) for exactly this consumer; outside the daemon
		// the launcher reads the global settings file directly.
		const daemonDeps = api.get("terminal:deps") as
			| {
					settings?: () => Promise<{ getRaw(key: string): unknown } | null>;
					prepare?: () => Promise<void>;
			  }
			| undefined;
		this.core = new SessionTerminals({
			launch: createTerminalPtyLauncher({
				registry,
				prepare: daemonDeps?.prepare,
				settings: async () => {
					if (daemonDeps?.settings) return daemonDeps.settings();
					try {
						const { Settings } = await import("@musepi/pi-coding-agent/config/settings");
						return await Settings.init();
					} catch {
						return null;
					}
				},
			}),
			sink: (conn: unknown, event: TerminalDownstream) => this.#sink?.(conn, event),
		});
		setDefaultSessionTerminals(this.core);
		ctx.effect(
			() => () => {
				void this.core.disposeAll();
			},
			"session-terminals:dispose",
		);
	}

	/** Wire downstream fan-out (the daemon RPC layer owns connection envelopes). */
	setSink(sink: (conn: unknown, event: TerminalDownstream) => void): void {
		this.#sink = sink;
	}
}

export default SessionTerminalsPlugin;
