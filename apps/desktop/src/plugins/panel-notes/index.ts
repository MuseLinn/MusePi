/**
 * 能力缝声明（索引：docs/capability-seams.md；形态同 file-workspace）：
 * - 名称+ns：`panel-notes` 桌面 Cordis 插件、`panel.tab.notes` 面板槽位。
 * - 输入：宿主 rpc/cwd/session 与 knowledge 通道（`knowledge` show 请求靠
 *   nonce 触发、待办转新会话回调）；数据走 daemon knowledge store。
 * - 输出：项目知识全表面 —— 笔记 / 待办 / 计划 / 记忆四段。
 * - 生命周期：面板随插件 fiber 与槽位挂载/卸载；知识数据归 daemon，
 *   面板不持有权威副本。
 * - 启停：停用时移除项目知识入口和渲染，不保留宿主备用实现（同文件工作区）。
 * - 冲突：沿用注册表 `notes` 表面 id，旧布局直接恢复，不建第二套知识面。
 * - 检视入口：本目录与 `notes-pane.test.tsx`。
 */
interface PanelNotesPluginApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string; availability?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-panel-notes";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: PanelNotesPluginApi): void {
	ctx.slots.register({
		slot: "panel.tab.notes",
		moduleUrl: "./page.tsx",
		label: "项目知识",
		availability: "always",
	});
}
