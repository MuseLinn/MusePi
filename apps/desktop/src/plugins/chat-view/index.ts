/**
 * 能力缝声明（索引：docs/capability-seams.md「Cordis 会话页」）：
 * - 名称+ns：`chat-view` 桌面 Cordis 插件；`main`（key `conversation`）与 `conversation.composer.bar` 两个槽位。
 * - 输入：宿主唯一的会话 store、工作区状态和 daemon RPC。
 * - 输出：欢迎页、会话 transcript，以及输入卡（与页面同插件注册，为该 single 席位的默认占据者）；右栏由 panel.shell 独立挂载。
 * - 生命周期：页面随插件 fiber 与槽位挂载/卸载；会话 store 与工作区状态仍由宿主持有并经 props 传入。
 * - 启停：停用时移除会话页，不保留静态 ChatView 备用实现。
 * - 冲突：不复制会话 store 或右栏状态，不建立第二个 ChatView/输入卡。
 * - 检视入口：本目录与 `chat-view-plugin.test.tsx`。
 */
interface ChatViewPluginApi {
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

export const name = "musepi-chat-view";
export const inject = ["slots"] as const;
export const provide = [] as const;

export function apply(ctx: ChatViewPluginApi): void {
	ctx.slots.register({
		slot: "main",
		key: "conversation",
		moduleUrl: "./page.tsx",
		label: "会话",
	});
	// The input card is this plugin's own surface: it registers the bar seat's
	// default occupant. Sibling plugins contribute into the
	// `conversation.input.*` seats and `conversation.composer.dock`; none of
	// them owns the card.
	ctx.slots.register({
		slot: "conversation.composer.bar",
		moduleUrl: "./composer.tsx",
		label: "输入卡",
	});
}
