/**
 * 六字段能力缝声明（docs/capability-seams.md 追加「Cordis 通知中心」）：
 * - 名称+ns：`musepi-notification-center` 桌面 Cordis 插件、`header.notifications`
 *   （铃铛 + 右缘侧栏，single）与 `main`（key `notifications`，收件箱页）两个槽位。
 * - 输入：`@musepi/client-core` 的通知历史 store（`notification-history.ts`），
 *   以及外壳的 `notification-nav` 事件（铃铛的「打开收件箱」→ 页面席位）。
 * - 输出：顶栏末尾的铃铛与滑动侧栏；收件箱整页（统计、搜索、列表 + 详情）。
 * - 生命周期：随插件 fiber 挂载/卸载；历史是渲染进程状态，停用插件不删除它。
 * - 启停：停用时两个席位无占据者，顶栏不出现铃铛、收件箱不可达；宿主不保留
 *   内建副本（通知 UI 的整体归属就是本插件）。
 * - 冲突：独占两个席位；不与 `shell.overlay` 或 `panel.shell` 重叠。
 * - 检视入口：本目录与 `test/notifications-plugin.test.tsx`。
 */
interface NotificationsPluginApi {
	readonly slots: {
		register(component: { slot: string; key?: string; moduleUrl: string; label: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-notification-center";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: NotificationsPluginApi): void {
	ctx.slots.register({
		slot: "header.notifications",
		moduleUrl: "./bell.tsx",
		label: "通知",
	});
	ctx.slots.register({
		slot: "main",
		key: "notifications",
		moduleUrl: "./page.tsx",
		label: "通知收件箱",
	});
}
