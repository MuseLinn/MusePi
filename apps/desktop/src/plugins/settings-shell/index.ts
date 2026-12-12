/**
 * 能力缝声明（索引：docs/capability-seams.md；形态同 panel 外壳）：
 * - 名称+ns：`settings-shell` 桌面 Cordis 插件、`settings.shell` 单槽位。
 * - 输入：宿主 rpc/session/cwd 与 settingsShell 通道（provider 事件流、
 *   返回、初始分区/行跳转 nonce、开会话、建会话、实例 pill 元素）。
 * - 输出：设置壳本体 —— 导航列（槽位面板）、分区内容出口、窗口拖拽条；
 *   分区页面仍由各 settings.section 插件贡献，本包只拥有壳。
 * - 生命周期：随插件 fiber 与槽位挂载/卸载；访问过的分区在本壳实例
 *   内保活（上限 8），卸载即回收。
 * - 启停：停用时设置面不可达（无宿主备用壳，同能力中心整页的处置）。
 * - 冲突：独占 `settings.shell`；内置分区仍经 settings.section 贡献。
 * - 检视入口：本目录与 `settings-shell.test.tsx`、`settings-switch` 探针。
 */
interface SettingsShellPluginApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string; availability?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-settings-shell";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: SettingsShellPluginApi): void {
	ctx.slots.register({
		slot: "settings.shell",
		moduleUrl: "./SettingsView.tsx",
		label: "设置外壳",
		availability: "always",
	});
}
