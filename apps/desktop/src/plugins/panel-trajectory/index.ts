/**
 * 能力缝声明（索引：docs/capability-seams.md；形态同 panel-notes）：
 * - 名称+ns：`panel-trajectory` 桌面 Cordis 插件、`panel.tab.trajectory` 面板槽位。
 * - 输入：宿主 trajectory 通道（entries 窗口、更早历史分页、分支导航回调）；
 *   entries 与分页状态归宿主会话 store，本面不发 RPC。
 * - 输出：右侧面板轨迹表面 —— 会话时间线与分支树两模式、上翻更早历史、
 *   跳转/分支/切换/分叉；turn-map 几何与数据派生仍由宿主 lib 共享。
 * - 生命周期：面板随插件 fiber 与槽位挂载/卸载；状态（模式、选择）归本面，
 *   entries 归宿主。
 * - 启停：停用时移除轨迹入口与渲染，不保留宿主备用实现（同文件工作区）。
 * - 冲突：沿用注册表 `trajectory` 表面 id，旧布局直接恢复。
 * - 检视入口：本目录与 `trajectory-view`、`trajectory-tree-actions` 测试。
 */
interface PanelTrajectoryPluginApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string; availability?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-panel-trajectory";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: PanelTrajectoryPluginApi): void {
	ctx.slots.register({
		slot: "panel.tab.trajectory",
		moduleUrl: "./page.tsx",
		label: "轨迹",
		availability: "always",
	});
}
