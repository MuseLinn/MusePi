/**
 * 可见持久终端工具（`terminal_*` / `user_terminal_*`）。
 *
 * 工具实现留在核心（`tools/terminal.ts`，经进程默认的 SessionTerminals
 * 核心工作），本包只做能力登记：`registerToolProvider` 把实现挂进插件层
 * （近层覆盖核心工厂表，同一实现），`activateCapability` 把工具域激活
 * 记在包的挂载上——与 `musepi-tool-web` 同一形态。终端核心本身由
 * `musepi-terminal` 的 session-terminals 组件提供（`sessionTerminals`
 * 服务），本包不构造它。
 */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import {
	TerminalCloseTool,
	TerminalListTool,
	TerminalOpenTool,
	TerminalReadTool,
	TerminalSendTool,
	TerminalSignalTool,
	UserTerminalListTool,
	UserTerminalReadTool,
} from "@musepi/pi-coding-agent/tools/terminal";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";

export const name = "musepi-tool-terminal";
export const inject = [] as const;

const PROVIDERS = [
	["terminal_open", TerminalOpenTool],
	["terminal_send", TerminalSendTool],
	["terminal_read", TerminalReadTool],
	["terminal_list", TerminalListTool],
	["terminal_close", TerminalCloseTool],
	["terminal_signal", TerminalSignalTool],
	["user_terminal_list", UserTerminalListTool],
	["user_terminal_read", UserTerminalReadTool],
] as const;

export function apply(ctx: PluginAPI): void {
	for (const [toolName, ToolClass] of PROVIDERS) {
		ctx.effect!(() => activateCapability("tool", toolName), `tool-terminal:activate:${toolName}`);
		ctx.effect!(
			() => registerToolProvider(toolName, session => new ToolClass(session)),
			`tool-terminal:provide:${toolName}`,
		);
	}
}
