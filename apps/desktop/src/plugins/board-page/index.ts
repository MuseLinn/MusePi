/**
 * 能力缝声明（索引：docs/capability-seams.md；形态同 capability-center）：
 * - 名称+ns：`board-page` 桌面 Cordis 插件、keyed `main`（key `board`）整页槽位。
 * - 输入：宿主 rpc/cwd 与 page 通道（返回、看板跳转消费、对话创建交接）；
 *   数据走 daemon board.* RPC。
 * - 输出：左栏「看板」目的地整页 —— 看板画布、组件编辑、对话创建。
 * - 生命周期：随插件 fiber 与目的地挂载/卸载；看板数据归 daemon，
 *   页面不持有权威副本（跳转 id 由宿主消费后清除）。
 * - 启停：停用时看板目的地消失（同能力中心），无宿主备用实现；
 *   已打开时宿主退回聊天页。
 * - 冲突：独占 keyed `main` 的 `board` 键。
 * - 检视入口：本目录与 `page-title-geometry` 探针。
 */
interface BoardPagePluginApi {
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

export const name = "musepi-board-page";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: BoardPagePluginApi): void {
	ctx.slots.register({
		slot: "main",
		key: "board",
		moduleUrl: "./page.tsx",
		label: "看板",
	});
}
