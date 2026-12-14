/**
 * 能力缝声明（索引：docs/capability-seams.md「Cordis 二级左栏面板」）：
 * - 名称+ns：`bot-lane` 桌面 Cordis 插件、`sidebar.panel.bot` 前缀席位，
 *   并以 `destinations.register` 贡献 rail 目的地 `bot`（`panelId: "bot"`）。
 * - 输入：宿主共享的 rpc 桥（`bot.list` / `bot.get` / `bot.upsert` /
 *   `session.create`）、`data-panel` 显隐权威、keeper 上的 `--gui-side-w` 宽度变量。
 * - 输出：左侧栏一个 bot 目的地与其二级面板——bot 列表（15s 轮询，daemon 不广播）、
 *   选中态、开始对话/重命名动作；对话本身仍走既有会话页，面板不画 transcript。
 * - 生命周期：随插件 fiber 与槽位挂载/卸载；轮询定时器随之清除，面板内选中与
 *   错误态在目的地切换和 hover-peek 期间因宿主常驻挂载而保留。
 * - 启停：**没有内建回退**。父插件停用或编译失败时目的地随之消失——bot 通道
 *   的入口就是这条插件，宿主不保留一份离线版本（`capability` 有内建面板可退，
 *   bot 没有）。已打开的 bot 会话不随之丢失：它是普通会话，经「首页」目的地
 *   的会话列表重新进入。
 * - 冲突：不注册第二个 rail 目的地，不在会话页内复制 bot 列表；面板只发动作，
 *   bot 身份的写入归 `bot.upsert` 一条路径。
 * - 检视入口：本目录与 `test/bot-lane-plugin.test.tsx`。
 */
interface BotLanePluginApi {
	readonly destinations: {
		register(destination: {
			id: string;
			label: string;
			icon: string;
			morphIcon?: { idle: string; current: string };
			panelId?: string;
			/** Conversations opened here stay here (the lane owns the column). */
			keepsLane?: boolean;
			order?: number;
		}): void;
	};
	readonly slots: {
		register(component: {
			slot: string;
			id?: string;
			moduleUrl: string;
			label?: string;
			icon?: string;
			order?: number;
			keywords?: readonly string[];
			availability?: string;
		}): void;
	};
	setLabel(label: string): void;
}

export const name = "musepi-bot-lane";
export const inject = ["destinations", "slots"] as const;
export const provide = [] as const;

export function apply(ctx: BotLanePluginApi): void {
	// A dot-free key, not a written label: the rail resolves it through `tLoose`
	// exactly like the built-in `"rail sessions"`, so a zh-CN UI shows Bot
	// without the plugin reaching the renderer's locale state (it cannot — this
	// runs in the daemon). The slot label is inventory text, like every sibling
	// panel's.
	ctx.destinations.register({
		id: "bot",
		label: "rail bots",
		icon: "robot",
		// A host-known pair, so the glyph carries selection the way every
		// built-in destination does: one icon that changes shape, not a colour
		// change on a shape that stays put. A name the host does not know is
		// dropped and the static `icon` stands.
		morphIcon: { idle: "bot", current: "bot" },
		panelId: "bot",
		// The lane's own conversations are chats, not places: opening a bot must
		// fill this lane's column instead of swapping the whole workbench in.
		keepsLane: true,
		// Directly under 会话: the lane is a second list of conversations, so it
		// belongs beside the first one rather than after the page destinations
		// (tasks / board / capability), which are places, not conversations.
		order: 5,
	});
	ctx.slots.register({
		slot: "sidebar.panel.bot",
		moduleUrl: "./panel.tsx",
		label: "Bots",
	});
	// Settings → Bot 分区 (dsbot Team>Bots parity): the team roster home. The
	// host's built-in nav row (`bots` in settings-nav) carries the label/icon;
	// this claim only supplies the page, so no label/icon override is sent.
	ctx.slots.register({
		slot: "settings.section",
		id: "bots",
		moduleUrl: "./bot-settings-page.tsx",
		keywords: ["bot", "机器人", "团队", "成员", "roster", "team"],
		availability: "always",
	});
}
