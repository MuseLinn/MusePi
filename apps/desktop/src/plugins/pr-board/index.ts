/**
 * 能力缝声明（索引：docs/capability-seams.md；形态同 capability-center）：
 * - 名称+ns：`pr-board` 桌面 Cordis 插件、keyed `main`（key `prboard`）整页槽位。
 * - 输入：宿主 rpc 与 page 通道（返回）；看板项目记忆归本面
 *   localStorage（musepi-prboard-project），数据走 pr-center 的 RPC。
 * - 输出：左栏「问题与拉取请求」目的地整页 —— PR/issue 中心。
 * - 生命周期：随插件 fiber 与目的地挂载/卸载；PR 数据归 daemon。
 * - 启停：停用时 PR 看板目的地消失（同能力中心），无宿主备用实现；
 *   已打开时宿主退回聊天页。
 * - 冲突：独占 keyed `main` 的 `prboard` 键。
 * - 检视入口：本目录与 `page-title-geometry` 探针。
 */
interface PrBoardPluginApi {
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

export const name = "musepi-pr-board";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: PrBoardPluginApi): void {
	ctx.slots.register({
		slot: "main",
		key: "prboard",
		moduleUrl: "./page.tsx",
		label: "问题与拉取请求",
	});
}
