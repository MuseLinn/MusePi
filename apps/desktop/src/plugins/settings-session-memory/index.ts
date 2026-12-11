/**
 * 六字段能力缝声明（docs/capability-seams.md 待补「Cordis 会话与记忆设置页」行）：
 * - 名称+ns：`settings-session-memory` 桌面 Cordis 插件、`settings.section` 设置页（id `session-memory`）。
 * - 输入：宿主传入的 rpc/sessionId/onOpenSession；会话与记忆的插件接管页经本页内的子插槽解析（dsh `children` 语义）。
 * - 输出：设置页「会话与记忆」整页 —— 会话组（可被 sessions 插件接管）、记忆组（可被 memory 插件接管）、提示词组与插件子导航标签。
 * - 生命周期：页面随设置页导航挂载/卸载；子插槽贡献随其声明父级存活。
 * - 启停：停用插件后该页导航行消失（dsh 插件页语义），无内置回退；sessions/memory 子页各自独立启停。
 * - 冲突：独占 `settings.section` 的 `session-memory` 页 id；nav 行身份/本地化标签由宿主模板行提供，注册不带 label/icon/order 以免覆盖本地化。
 * - 检视入口：本目录与 `test/memory-plugin.test.tsx`、`test/settings-subnav-tabs.test.ts`。
 */
interface SettingsSessionMemoryPluginApi {
	readonly slots: {
		register(component: { slot: string; id?: string; moduleUrl: string; label?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-settings-session-memory";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: SettingsSessionMemoryPluginApi): void {
	ctx.slots.register({
		slot: "settings.section",
		id: "session-memory",
		moduleUrl: "./page.tsx",
	});
}
