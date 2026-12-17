/**
 * 能力缝声明（索引：docs/capability-seams.md；形态同 capability-center / bot-lane）：
 * - 名称+ns：`pr-board` 桌面 Cordis 插件、keyed `main`（key `prboard`）整页槽位，
 *   并以 `destinations.register` 自带左栏目的地 `prboard`（无 panelId 的整页目的地，
 *   选中即经宿主 viewSwap 打开本页，与旧内建目的地同语义）。
 * - 输入：宿主 rpc 与 page 通道（返回）；看板项目记忆归本面
 *   localStorage（musepi-prboard-project），数据走 pr-center 的 RPC。
 * - 输出：左栏「问题与拉取请求」目的地整页 —— PR/issue 中心。
 * - 生命周期：随插件 fiber 与目的地挂载/卸载；PR 数据归 daemon。
 * - 启停：停用时 PR 看板目的地与整页槽位一同消失（同能力中心），无宿主备用实现；
 *   已打开时宿主退回聊天页。
 * - 冲突：独占 keyed `main` 的 `prboard` 键与 rail 目的地 `prboard`。
 * - 检视入口：本目录与 `page-title-geometry` 探针。
 */
interface PrBoardPluginApi {
	readonly destinations: {
		register(destination: {
			id: string;
			label: string;
			icon: string;
			order?: number;
			/** W456: named host morph pair so the 问题与拉取请求 rail row
			 *  animates on selection like every other primary destination. */
			morphIcon?: { idle: string; current: string };
		}): void;
	};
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
export const inject = ["destinations", "slots"] as const;
export const provide = [] as const;

export function apply(ctx: PrBoardPluginApi): void {
	// The rail destination travels with the plugin (order 30 — the slot the
	// host's built-in column used between board and artifacts). The label is
	// the host translation key, resolved by the rail's loose lookup exactly
	// like the built-in row did; no panelId, because the destination owns
	// the whole column (its page), not a second-tier panel.
	ctx.destinations.register({
		id: "prboard",
		label: "settings.prBoard",
		icon: "git-pull-request",
		order: 30,
		morphIcon: { idle: "prboard", current: "prboard" },
	});
	ctx.slots.register({
		slot: "main",
		key: "prboard",
		moduleUrl: "./page.tsx",
		label: "问题与拉取请求",
	});
}
