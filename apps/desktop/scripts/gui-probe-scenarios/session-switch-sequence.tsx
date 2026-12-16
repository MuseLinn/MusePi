/**
 * Whole-window switch sequence (#W413): ChatView mounted at each lane
 * landing (workbench → bot → DM), full window capture per step. The island
 * identity + lane signatures in each frame are the settled-state evidence;
 * intra-switch frame honesty is asserted by the happy-dom stress suite.
 */
import { seedAgentRole } from "../../../../packages/client-core/src/lib/agent-role";
import { GuiSessionStore } from "../../../../packages/client-core/src/lib/session-store";
import { ChatView } from "../../../../packages/client/ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import type { CSSProperties } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, readElement } from "../gui-probe-helpers";

function entriesWith(text: string): SessionEntry[] {
	return [
		{
			type: "message",
			id: "user-1",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", timestamp: 1, content: "hello" },
		},
		{
			type: "message",
			id: "assistant-1",
			parentId: null,
			timestamp: "2026-01-01T00:00:01.000Z",
			message: { role: "assistant", timestamp: 2, content: [{ type: "text", text }] },
		},
	] as unknown as SessionEntry[];
}

const ROWS: Record<string, { id: string; name?: string; ownerId?: string }> = {
	"wb-1": { id: "coder" },
	"bot-1": { id: "bot", name: "Kimi", ownerId: "kimi" },
	"dm-1": { id: "group", name: "Hagen", ownerId: "room-dm" },
};

function makeRpc() {
	return {
		request: async (method: string, params?: Record<string, unknown>) => {
			if (method.startsWith("models.list")) return [];
			if (method === "session.list") {
				const wanted = params?.sessionId as string | undefined;
				return Object.entries(ROWS)
					.filter(([id]) => !wanted || id === wanted)
					.map(([id, role]) => ({
						id,
						agentRole: role,
						owner: role.ownerId ? { kind: role.id === "group" ? "group" : "bot", id: role.ownerId } : undefined,
					}));
			}
			if (method === "group.list")
				return [{ id: "room-dm", name: "DM", dm: true, memberIds: ["kimi", "hagen"], adminIds: ["kimi"] }];
			if (method === "bot.get") return { id: "kimi", name: "Kimi", avatar: "punk:notes", color: "#4f7cff" };
			if (method === "bot.list") return [{ id: "kimi", name: "Kimi" }, { id: "hagen", name: "Hagen" }];
			if (method === "bot.avatarRead") return { dataUrl: "data:image/png;base64,iVBORw0KGgo=" };
			if (method === "settings.get") return {};
			return {};
		},
		addEventListener: () => () => {},
	} as never;
}

function frame(sessionId: string, text: string) {
	seedAgentRole(sessionId, ROWS[sessionId]!);
	const rpc = makeRpc();
	const store = new GuiSessionStore(sessionId, { entries: entriesWith(text), cursor: 0 }, "C:/workspace");
	return (
		<div
			style={
				{
					width: 900,
					height: 1200,
					background: "var(--color-background)",
					display: "flex",
					flexDirection: "column",
				} as CSSProperties
			}
		>
			<div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" } as CSSProperties}>
				<ChatView
				store={store}
				rpc={rpc}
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
		</div>
	);
}

function laneMeasure(body: ParentNode, expectedLane: string, expectedText: string) {
	const island = body.querySelector<HTMLElement>(".gui-agent-island");
	return {
		elements: { island: readElement(island) },
		lane: island?.dataset.agentRole ?? null,
		hasText: body.textContent?.includes(expectedText) ?? false,
		notBlank: (body.textContent?.trim().length ?? 0) > 20,
		expects: island?.dataset.agentRole === expectedLane,
	};
}

export default {
	"session-switch-seq-workbench": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(frame("wb-1", "workbench settled reply"), root);
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body: ParentNode) {
			return laneMeasure(body, "coder", "workbench settled reply");
		},
		expect: { lane: "coder", hasText: true, notBlank: true, expects: true },
	},
	"session-switch-seq-bot": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(frame("bot-1", "bot settled reply"), root);
			await new Promise(resolve => setTimeout(resolve, 500));
		},
		async measure(body: ParentNode) {
			return laneMeasure(body, "bot", "bot settled reply");
		},
		expect: { lane: "bot", hasText: true, notBlank: true, expects: true },
	},
	"session-switch-seq-dm": {
		capture: "body",
		async render(root: HTMLElement) {
			await mount(frame("dm-1", "dm settled reply"), root);
			await new Promise(resolve => setTimeout(resolve, 700));
		},
		async measure(body: ParentNode) {
			const base = laneMeasure(body, "group", "dm settled reply");
			return {
				...base,
				hasDmCapsule: body.querySelector(".gui-dm-close-capsule") !== null,
			};
		},
		expect: { lane: "group", hasText: true, notBlank: true, expects: true, hasDmCapsule: true },
	},
} satisfies Record<string, GuiScenario>;
