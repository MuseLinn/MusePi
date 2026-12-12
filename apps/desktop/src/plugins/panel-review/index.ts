/**
 * 能力缝声明（索引：docs/capability-seams.md；形态同 panel-notes）：
 * - 名称+ns：`panel-review` 桌面 Cordis 插件、`panel.tab.review` 面板槽位。
 * - 输入：宿主 rpc/cwd/session 与 review 通道（会话 entries、回合文件
 *   定位请求 nonce、打开文件回调）；数据优先 daemon 回合快照 RPC，
 *   entries 派生为回退。
 * - 输出：右侧面板回合评审表面 —— 一回合改动文件清单与逐操作差异
 *   （Monaco 对比），由会话 turn-files 卡打开（session-scoped）。
 * - 生命周期：面板随插件 fiber 与槽位挂载/卸载；entries 归宿主会话
 *   store 快照，面板不持有权威副本。
 * - 启停：停用时移除评审入口与渲染，不保留宿主备用实现（同文件工作区）。
 * - 冲突：沿用注册表 `review` 表面 id，旧布局直接恢复。
 * - 检视入口：本目录与 `right-panel-heads` 探针。
 */
interface PanelReviewPluginApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string; availability?: string }): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-panel-review";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: PanelReviewPluginApi): void {
	ctx.slots.register({
		slot: "panel.tab.review",
		moduleUrl: "./page.tsx",
		label: "本回合改动",
		availability: "always",
	});
}
