/**
 * Bot mode hides the MESSAGE navigation rail, not the app rail (W277).
 *
 * The turn-position rail (`.gui-turn-nav`, one mark per user turn) is a
 * workbench turn axis. In the bot lane — 1v1 bot chats and room timelines
 * alike, both `toolLaneOf(role) === "bot"` — ChatView must not render it,
 * while the workbench session keeps it. The left app rail is a different
 * strip entirely and stays standing in bot mode (W271's fold was reverted).
 *
 * Both scenes mount the REAL ChatView on the same entry fixture, differing
 * only in the session's agentRole row, and measure the rail's presence plus
 * the find-bar inset fallback (no rail → plain edge inset, no fake gap).
 */
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement, sleep } from "../gui-probe-helpers";

function entries(): SessionEntry[] {
	const turns: SessionEntry[] = [];
	for (let index = 1; index <= 4; index++) {
		turns.push({
			type: "message",
			id: `user-${index}`,
			parentId: null,
			timestamp: `2026-01-01T00:00:0${index}.000Z`,
			message: { role: "user", timestamp: index * 2, content: `第 ${index} 轮问题` },
		} as SessionEntry);
		turns.push({
			type: "message",
			id: `assistant-${index}`,
			parentId: null,
			timestamp: `2026-01-01T00:00:0${index + 1}.000Z`,
			message: { role: "assistant", timestamp: index * 2 + 1, content: [{ type: "text", text: `回复 ${index}` }] },
		} as SessionEntry);
	}
	return turns;
}

function rpcFor(role: { id: string; name?: string; ownerId?: string }) {
	return {
		request: async (method: string) =>
			method === "session.list"
				? [
						{
							id: "session-1",
							agentRole: role,
							owner: role.ownerId ? { kind: "bot", id: role.ownerId } : undefined,
						},
					]
				: method === "bot.get"
					? { id: role.ownerId ?? "kimi", name: role.name ?? "Kimi", avatar: "punk:notes" }
					: method === "models.list"
						? []
						: {},
		addEventListener: () => () => undefined,
	} as never;
}

function chat(role: { id: string; name?: string; ownerId?: string }) {
	const store = new GuiSessionStore("session-1", { entries: entries(), cursor: 0 }, "C:/workspace");
	return (
		<div className="gui-chat-col" style={{ width: 720, height: 640 } as CSSProperties}>
			<ChatView
				store={store}
				rpc={rpcFor(role)}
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
			/>
		</div>
	);
}

function turnMeasurements(body: ParentNode) {
	const rail = body.querySelector(".gui-turn-nav");
	const chatBody = body.querySelector<HTMLElement>(".gui-chat-body");
	return {
		elements: {
			rail: readElement(rail),
			chatBody: readElement(chatBody),
		},
		railPresent: rail !== null,
		findInset: chatBody?.style.getPropertyValue("--gui-find-inset-end").trim() ?? null,
	};
}

const scenarios = {
	"workbench-keeps-turn-nav": {
		capture: ".gui-chat-body",
		async render(root: HTMLElement) {
			await mount(chat({ id: "coder" }), root);
			await sleep(300);
		},
		async measure(body: ParentNode) {
			return turnMeasurements(body);
		},
		expect: {
			railPresent: true,
			rail: { "box.w": { min: 10 } },
		},
	},
	"bot-lane-hides-turn-nav": {
		capture: ".gui-chat-body",
		async render(root: HTMLElement) {
			await mount(chat({ id: "bot", name: "Kimi", ownerId: "kimi" }), root);
			await sleep(300);
		},
		async measure(body: ParentNode) {
			return turnMeasurements(body);
		},
		expect: {
			railPresent: false,
			// No rail to measure: the find-bar clearance falls back to the
			// plain 14px edge inset instead of a phantom rail width.
			findInset: "14px",
		},
	},
	"room-hides-turn-nav": {
		capture: ".gui-chat-body",
		async render(root: HTMLElement) {
			await mount(chat({ id: "group", name: "设计组", ownerId: "design" }), root);
			await sleep(300);
		},
		async measure(body: ParentNode) {
			return turnMeasurements(body);
		},
		expect: {
			railPresent: false,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
