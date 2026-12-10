/**
 * `send_notification` / `dismiss_notification`: a notification the model
 * publishes its own, distinct from `notify_user`.
 *
 * `notify_user` writes a progress row INTO the conversation; it is part of the
 * transcript and leaves with the turn. These publish to the notification bell:
 * a durable note the reader can come back to after the turn is long gone, which
 * is what a long-running job needs ("the nightly build failed") and what a
 * progress update must not be used for.
 *
 * 六字段能力缝声明（索引：docs/capability-seams.md「通知工具」）：
 * - 名称+ns：`musepi-notification-tools` 插件、Agent 工具 `send_notification`
 *   与 `dismiss_notification`、`notice` / `notice_dismiss` 会话事件。
 * - 输入：`title`（必填）、`message`、`details`、`level`、`key`。
 * - 输出：一条可持久回看的铃铛通知；`dismiss_notification` 按 `key` 撤回它。
 * - 生命周期：工具随会话工具面挂载；通知本身归渲染端历史 store，工具退出不删。
 * - 启停：插件停用即两个工具从工具面消失，已发出的通知保持可见。
 * - 冲突：与 `notify_user` 语义分离——后者只写会话内进度卡，不写铃铛。
 * - 检视入口：本目录与 `packages/coding-agent/test/plugins/send-notification.test.ts`。
 */
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { DismissNotificationTool } from "./dismiss-tool";
import { registerNotificationToolPrompts } from "./prompts";
import { SendNotificationTool } from "./tool";

export const name = "musepi-notification-tools";
export const inject = ["tools", "systemPrompt"] as const;
export const provide = [] as const;

export function apply(ctx: PluginAPI): void {
	ctx.tools.register(new SendNotificationTool());
	ctx.tools.register(new DismissNotificationTool());
	// The guidance travels with the tools: removing the plugin removes the
	// sentence that tells the model when to reach for them.
	ctx.on("session_start", () => {
		if (ctx.systemPrompt.host) registerNotificationToolPrompts(ctx.systemPrompt.host);
	});
}

export type { SendNotificationDetails } from "./tool";
export type { AgentTool, AgentToolResult };
