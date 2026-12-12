/**
 * 能力缝声明（索引：docs/capability-seams.md；形态同 capability-center）：
 * - 名称+ns：`scheduled-tasks` 桌面 Cordis 插件、keyed `main`（key `scheduled`）整页槽位。
 * - 输入：宿主 rpc 与 page 通道（返回、预选任务、打开会话）；数据走
 *   daemon cron.* RPC 与 crons.changed 广播。
 * - 输出：左栏「任务中心」目的地整页 —— 定时任务列表/编辑、运行记录。
 * - 生命周期：随插件 fiber 与目的地挂载/卸载；任务状态归 daemon，
 *   页面不持有权威副本。
 * - 启停：停用时任务中心目的地消失（同能力中心），无宿主备用实现；
 *   已打开时宿主退回聊天页。二级左栏面板（sidebar.panel.scheduled）
 *   仍是独立贡献，不受本页启停影响。
 * - 冲突：独占 keyed `main` 的 `scheduled` 键。
 * - 检视入口：本目录与 `scheduled-panel`、`task-center-views` 测试。
 */
interface ScheduledTasksPluginApi {
	readonly slots: {
		register(component: {
			slot: string;
			key?: string;
			moduleUrl: string;
			label: string;
			availability?: string;
		}): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-scheduled-tasks";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: ScheduledTasksPluginApi): void {
	ctx.slots.register({
		slot: "main",
		key: "scheduled",
		moduleUrl: "./page.tsx",
		label: "任务中心",
	});
}
