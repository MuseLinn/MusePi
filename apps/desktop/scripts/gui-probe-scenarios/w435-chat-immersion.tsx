import type { RpcClient } from "@musepi/client-core";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
/**
 * #W435 immersive chat stream audit: a real ChatView (bot lane and workbench)
 * inside the real glass workspace with a left pane card, so the chat column's
 * background and its top/bottom feather bands can be compared against the
 * cards around it.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

const BOT = { id: "kimi", name: "Kimi" };

function makeEntries(): SessionEntry[] {
	const list: unknown[] = [];
	for (let turn = 0; turn < 9; turn++) {
		list.push({
			type: "message",
			id: `u${turn}`,
			parentId: turn === 0 ? null : `a${turn - 1}`,
			timestamp: `2026-01-15T03:${String(turn * 2).padStart(2, "0")}:00.000Z`,
			message: {
				role: "user",
				timestamp: turn * 2,
				content: `第 ${turn + 1} 轮：帮我看一下发布说明里这几块改动，按模块分组整理，并标出缺失的两条。`,
			},
		});
		list.push({
			type: "message",
			id: `a${turn}`,
			parentId: `u${turn}`,
			timestamp: `2026-01-15T03:${String(turn * 2 + 1).padStart(2, "0")}:00.000Z`,
			message: {
				role: "assistant",
				timestamp: turn * 2 + 1,
				content: [
					{
						type: "text",
						text: `已经按模块整理完第 ${turn + 1} 轮。桌面端两条、插件一条、发布说明两条，缺失的部分我补在了末尾；设置项与本地 Agent 的改动仍然单独成组，方便对照。`,
					},
				],
				provider: "agnes",
				model: "agnes-3.0-flash",
				api: "openai-completions",
				usage: {
					input: 10,
					output: 5,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 15,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
			},
		});
	}
	return list as SessionEntry[];
}

function rpcFor(bot: boolean): RpcClient {
	return {
		request: async (method: string) => {
			if (method.startsWith("models.list")) return [];
			if (method === "session.list") {
				return [
					{
						id: "session-1",
						agentRole: bot ? { id: "bot", name: BOT.name, ownerId: BOT.id } : { id: "coder" },
					},
				];
			}
			if (method === "bot.get") return BOT;
			if (method === "settings.get") return {};
			if (method === "git.status") return { error: "not a repository" };
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

function stage(bot: boolean): ReactNode {
	const entries = makeEntries();
	const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
	return (
		<div
			className="gui-main"
			style={
				{
					width: 1180,
					height: 700,
					display: "flex",
					gap: 8,
					boxSizing: "border-box",
					padding: "0 8px 8px 0",
				} as CSSProperties
			}
		>
			<div
				className="gui-pane-side gui-side-panel"
				style={{
					width: 250,
					margin: "8px 0 0 8px",
					borderRadius: 16,
					flexShrink: 0,
					background: "var(--color-surface)",
					boxShadow: "var(--gui-card-shadow)",
					border: "1px solid var(--border)",
				}}
			>
				<div className="gui-pane-drag" />
				<div style={{ padding: 16, fontSize: 13 }}>会话 / 项目 / 分组列表（外壳对照）</div>
			</div>
			<div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
				<div style={{ height: 48, flexShrink: 0 }} />
				<div className="gui-chat-col" style={{ flex: 1, minHeight: 0, display: "flex" }}>
					<ChatView
						store={store}
						rpc={rpcFor(bot)}
						onSend={() => {}}
						onStop={() => {}}
						onDecideApproval={() => {}}
						busy={false}
						project="C:/workspace"
						onProject={() => {}}
						onSubmitNewSession={() => {}}
						rightPanelOpen={false}
						terminalOpen={false}
						focusMode={false}
						onToggleFocus={() => {}}
						sessionInfoOpen={false}
						onToggleSessionInfo={() => {}}
					/>
				</div>
			</div>
			<div
				className="gui-pane-right--inner gui-float-card"
				style={{
					width: 230,
					margin: "8px 0 0 0",
					flexShrink: 0,
					background: "var(--color-surface)",
					border: "1px solid var(--border)",
				}}
			>
				<div style={{ padding: 16, fontSize: 13 }}>右侧面板（卡片对照）</div>
			</div>
		</div>
	);
}

async function scrolledStage(root: HTMLElement, bot: boolean): Promise<void> {
	await mount(stage(bot), root);
	await sleep(900);
	const scroller = root.querySelector<HTMLElement>(".gui-chat-column .gui-transcript");
	// The view follows its tail while rows settle; pin a mid-conversation scroll
	// a few times until it sticks so both scroll edges are active in the frame.
	for (let attempt = 0; attempt < 4; attempt++) {
		if (!scroller) break;
		scroller.scrollTop = 420;
		scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
		await sleep(180);
	}
}

function styleOf(el: HTMLElement | null): Record<string, unknown> {
	if (!el) return { found: false };
	const cs = getComputedStyle(el);
	const r = el.getBoundingClientRect();
	return {
		found: true,
		background: cs.backgroundColor,
		backgroundImage: cs.backgroundImage === "none" ? "none" : cs.backgroundImage.slice(0, 120),
		borderRadius: cs.borderRadius,
		boxShadow: cs.boxShadow === "none" ? "none" : cs.boxShadow.slice(0, 90),
		overflow: cs.overflow,
		mask: cs.maskImage === "none" ? "none" : cs.maskImage.slice(0, 100),
		opacity: cs.opacity,
		rect: { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) },
		element: readElement(el),
	};
}

const pseudoBg = (el: Element | null, pseudo: "::before" | "::after"): string => {
	if (!el) return "missing";
	const cs = getComputedStyle(el, pseudo);
	return `${cs.content} | ${cs.backgroundColor} | ${cs.backgroundImage === "none" ? "none" : cs.backgroundImage.slice(0, 80)} | pos=${cs.position}`;
};

function measureChat(body: ParentNode): Record<string, unknown> {
	const q = (sel: string) => body.querySelector<HTMLElement>(sel);
	const scroller = q(".gui-chat-column .gui-transcript");
	const list = q(".gui-chat-column .gui-transcript .tr-root");
	const fadeTop = q(".gui-chat-fade--top");
	const fadeEnd = q(".gui-chat-fade--end");
	const column = q(".gui-chat-column");
	const transcriptWrap = q(".gui-transcript-wrap");
	const outside = document
		.elementsFromPoint(40, 320)
		.map(el => `${el.tagName}.${(el as HTMLElement).className}`.slice(0, 60));
	const inside = document
		.elementsFromPoint(634, 320)
		.map(el => `${el.tagName}.${(el as HTMLElement).className}`.slice(0, 60));
	return {
		elements: {
			main: styleOf(q(".gui-main")),
			chatCol: styleOf(q(".gui-chat-col")),
			chatSurface: styleOf(q(".gui-chat-surface")),
			scenes: styleOf(q(".gui-scenes")),
			sceneChat: styleOf(q(".gui-scene-chat")),
			chatColumn: styleOf(column),
			chatBody: styleOf(q(".gui-chat-body")),
			transcriptWrap: styleOf(transcriptWrap),
			transcript: styleOf(scroller),
			fadeTop: styleOf(fadeTop),
			fadeEnd: styleOf(fadeEnd),
			composer: styleOf(q(".gui-composer-shell") ?? q(".gui-composer-frame")),
		},
		pseudo: {
			chatColBefore: pseudoBg(q(".gui-chat-col"), "::before"),
			chatColAfter: pseudoBg(q(".gui-chat-col"), "::after"),
			surfaceBefore: pseudoBg(q(".gui-chat-surface"), "::before"),
			sceneBefore: pseudoBg(q(".gui-scene-chat"), "::before"),
			columnBefore: pseudoBg(column, "::before"),
			columnAfter: pseudoBg(column, "::after"),
			transcriptBefore: pseudoBg(scroller, "::before"),
			transcriptAfter: pseudoBg(scroller, "::after"),
			wrapBefore: pseudoBg(transcriptWrap, "::before"),
			wrapAfter: pseudoBg(transcriptWrap, "::after"),
		},
		atOutside: outside,
		atInside: inside,
		topScroll: scroller?.dataset.topScroll ?? null,
		bottomScroll: scroller?.dataset.bottomScroll ?? null,
		scrollTop: scroller?.scrollTop ?? null,
		scrollHeight: scroller?.scrollHeight ?? null,
		clientHeight: scroller?.clientHeight ?? null,
		innerScrollHeight: list?.scrollHeight ?? null,
		track: q(".tr-back-bottom")?.dataset ?? null,
	};
}

const chatExpect = {
	// The feather bands paint no surface colour: pure blur, masked.
	fadeTop: { backgroundImage: "none" },
	fadeEnd: { backgroundImage: "none" },
	// The stream floats on the same glass as the workspace — no column fill.
	chatColumn: { background: "rgba(0, 0, 0, 0)" },
	// Both scroll edges active in this frame.
	topScroll: "true",
	bottomScroll: "true",
};

export default {
	"bot chat stream": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await scrolledStage(root, true);
		},
		measure: measureChat,
		expect: chatExpect,
	},
	"session chat stream": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await scrolledStage(root, false);
		},
		measure: measureChat,
		expect: chatExpect,
	},
} satisfies Record<string, GuiScenario>;
