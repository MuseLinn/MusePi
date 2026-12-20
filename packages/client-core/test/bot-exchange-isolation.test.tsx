import { afterAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { SessionEntry } from "@musepi/pi-wire";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Transcript } from "../src/components/transcript/Transcript";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	void GlobalRegistrator.unregister();
});

function botMessageEntry(id: string, fromBotId: string, fromName: string, text: string, ts: number): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: new Date(ts).toISOString(),
		message: {
			role: "user",
			content: `[${fromName}]\n${text}`,
			timestamp: ts,
			displayContext: [{ kind: "bot-message", fromBotId, fromName }],
		},
	} as unknown as SessionEntry;
}

function humanUserEntry(id: string, text: string, ts: number): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: new Date(ts).toISOString(),
		message: { role: "user", content: text, timestamp: ts },
	} as unknown as SessionEntry;
}

function assistantEntry(id: string, content: unknown[], ts: number): SessionEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: new Date(ts).toISOString(),
		message: {
			role: "assistant",
			content,
			timestamp: ts,
			stopReason: "stop",
		},
	} as unknown as SessionEntry;
}

describe("bot-to-bot exchange isolation in receiver 1v1 chat", () => {
	it("keeps the received capsule visible and hides Bot B's private reply to Bot A, while keeping replies to the human visible", async () => {
		const entries: SessionEntry[] = [
			botMessageEntry("u-bot-1", "xiaoyan", "小研", "请向主人打个招呼", 1000),
			assistantEntry("a-bot-1", [{ type: "text", text: "chat1-private-reply-to-xiaoyan" }], 1100),
			humanUserEntry("u-human-1", "你好小绿", 2000),
			assistantEntry("a-human-1", [{ type: "text", text: "reply-to-human-visible" }], 2100),
		];

		const hostEl = document.createElement("div");
		document.body.appendChild(hostEl);
		const root = createRoot(hostEl);
		try {
			await act(async () => {
				root.render(
					createElement(Transcript, {
						entries,
						stream: null,
						streamDone: true,
						activeTools: new Map(),
						working: false,
						botChat: true,
						lane: "bot",
						sessionKey: "bot-xiaolv",
						host: { selfBotId: "xiaolv", openBotDm: async () => "dm-s" },
					}),
				);
			});

			// The received marker capsule stays visible so the user can click into the DM overlay.
			expect(hostEl.querySelector("[data-bot-marker-peer='xiaoyan']")).toBeTruthy();
			// Bot B's reply to Bot A must NOT pollute Bot B's 1v1 human chat.
			expect(hostEl.textContent).not.toContain("chat1-private-reply-to-xiaoyan");
			// Bot B's reply to the human user stays visible.
			expect(hostEl.textContent).toContain("reply-to-human-visible");
		} finally {
			await act(async () => {
				root.unmount();
			});
			hostEl.remove();
		}
	});

	it("keeps error replies and interactive/peer tool calls visible in 1v1 chat, and keeps all replies visible in directRoom", async () => {
		const entries: SessionEntry[] = [
			botMessageEntry("u-bot-2", "xiaoyan", "小研", "请确认", 1000),
			assistantEntry("a-bot-err", [{ type: "text", text: "bot-turn-error-visible" }], 1100),
			assistantEntry(
				"a-bot-ask",
				[
					{ type: "toolCall", id: "tc-ask", name: "ask", arguments: { question: "需要确认" } },
					{ type: "text", text: "ask-card-turn-visible" },
				],
				1200,
			),
			assistantEntry(
				"a-bot-notify",
				[
					{
						type: "toolCall",
						id: "tc-notify",
						name: "notify_user",
						arguments: { title: "打招呼", message: "主人好，我是小蓝" },
					},
					{ type: "text", text: "notify-user-turn-visible" },
				],
				1250,
			),
			assistantEntry(
				"a-bot-direct-user",
				[
					{
						type: "toolCall",
						id: "tc-msg-user",
						name: "message_user",
						arguments: { message: "direct-1v1-greeting-to-human" },
					},
				],
				1280,
			),
			assistantEntry("a-bot-plain", [{ type: "text", text: "hidden-plain-reply" }], 1300),
		];
		(entries[1] as unknown as { message: { stopReason: string } }).message.stopReason = "error";

		const hostEl = document.createElement("div");
		document.body.appendChild(hostEl);
		const root = createRoot(hostEl);
		try {
			await act(async () => {
				root.render(
					createElement(Transcript, {
						entries,
						stream: null,
						streamDone: true,
						activeTools: new Map(),
						working: false,
						botChat: true,
						lane: "bot",
						sessionKey: "bot-xiaolv-edge",
						host: { selfBotId: "xiaolv", openBotDm: async () => "dm-s" },
					}),
				);
			});

			expect(hostEl.textContent).toContain("bot-turn-error-visible");
			expect(hostEl.textContent).toContain("ask-card-turn-visible");
			expect(hostEl.textContent).toContain("notify-user-turn-visible");
			expect(hostEl.textContent).toContain("direct-1v1-greeting-to-human");
			expect(hostEl.textContent).not.toContain("hidden-plain-reply");

			// In the two-bot DM overlay (directRoom: true), plain replies are NOT hidden.
			await act(async () => {
				root.render(
					createElement(Transcript, {
						entries,
						stream: null,
						streamDone: true,
						activeTools: new Map(),
						working: false,
						botChat: true,
						directRoom: true,
						lane: "bot",
						sessionKey: "dm-room-1",
						host: { selfBotId: "xiaolv", openBotDm: async () => "dm-s" },
					}),
				);
			});

			expect(hostEl.textContent).toContain("hidden-plain-reply");
		} finally {
			await act(async () => {
				root.unmount();
			});
			hostEl.remove();
		}
	});

	it("consolidates consecutive bot-to-bot received messages into one marker and marks deleted peers as inert", async () => {
		const entries: SessionEntry[] = [
			botMessageEntry("u-bot-a1", "xiaoyan", "小研", "第一条", 1000),
			assistantEntry("a-bot-a1", [{ type: "text", text: "hidden-1" }], 1100),
			botMessageEntry("u-bot-a2", "xiaoyan", "小研", "第二条", 2000),
			assistantEntry("a-bot-a2", [{ type: "text", text: "hidden-2" }], 2100),
			botMessageEntry("u-bot-b1", "xiaocheng", "小橙", "第三条", 3000),
			assistantEntry("a-bot-b1", [{ type: "text", text: "hidden-3" }], 3100),
			humanUserEntry("u-human-after", "继续", 4000),
		];

		const hostEl = document.createElement("div");
		document.body.appendChild(hostEl);
		const root = createRoot(hostEl);
		try {
			await act(async () => {
				root.render(
					createElement(Transcript, {
						entries,
						stream: null,
						streamDone: true,
						activeTools: new Map(),
						working: false,
						botChat: true,
						lane: "bot",
						sessionKey: "bot-xiaozi-consolidated",
						host: {
							selfBotId: "xiaozi",
							openBotDm: async () => "dm-s",
							// xiaozi & xiaocheng are alive; xiaoyan was deleted (returns undefined)
							botFaceInfo: id =>
								id === "xiaozi"
									? { name: "小紫", color: "#a855f7" }
									: id === "xiaocheng"
										? { name: "小橙", color: "#f97316" }
										: undefined,
						},
					}),
				);
			});

			// 3 consecutive bot exchanges collapse into a single summary marker.
			const markers = hostEl.querySelectorAll("[data-bot-marker]");
			expect(markers.length).toBe(1);
			expect(markers[0]?.getAttribute("data-bot-marker-count")).toBe("3");

			// Alive peer (xiaocheng) stays clickable; deleted peer (xiaoyan) is marked deleted and inert.
			const alivePeer = hostEl.querySelector("[data-bot-marker-peer='xiaocheng']");
			const deletedPeer = hostEl.querySelector("[data-bot-marker-peer='xiaoyan']");
			expect(alivePeer?.tagName).toBe("BUTTON");
			expect(deletedPeer?.tagName).toBe("SPAN");
			expect(deletedPeer?.hasAttribute("data-bot-marker-deleted")).toBe(true);
		} finally {
			await act(async () => {
				root.unmount();
			});
			hostEl.remove();
		}
	});
});
