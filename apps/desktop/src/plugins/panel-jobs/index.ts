/**
 * 能力缝声明（索引：docs/capability-seams.md；形态同 panel-notes）：
 * - 名称+ns：`panel-jobs` 桌面 Cordis 插件、`panel.tab.jobs` 面板槽位。
 * - 输入：宿主 rpc/session 与 jobs 通道（面板可见性）；数据走 daemon
 *   session.jobs / session.jobOutput 轮询（仅可见时）。
 * - 输出：右侧面板后台任务表面 —— 运行中/最近任务、取消、选中任务的
 *   实时输出尾；agents 面的后台任务折叠段复用同一 JobsPane 组件。
 * - 生命周期：面板随插件 fiber 与槽位挂载/卸载；任务状态归 daemon，
 *   面板不持有权威副本，输出尾仅本pane 累积。
 * - 启停：停用时移除任务入口与渲染，不保留宿主备用实现（同文件工作区）。
 * - 冲突：沿用注册表 `jobs` 表面 id（secondary 组），旧布局直接恢复。
 * - 检视入口：本目录与 `jobs-pane.test.tsx`、`context-panel-agents-jobs`。
 */
interface PanelJobsPluginApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string; availability?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-panel-jobs";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: PanelJobsPluginApi): void {
	ctx.slots.register({
		slot: "panel.tab.jobs",
		moduleUrl: "./page.tsx",
		label: "后台任务",
		availability: "always",
	});
}
