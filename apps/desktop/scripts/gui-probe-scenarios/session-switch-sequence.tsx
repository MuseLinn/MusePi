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
	// The probe viewport is the surface width: below 600px this is the mini
	// window's pure-chat surface, not a squeezed desktop workspace. Passing
	// mini at desktop widths would hide the rail legitimately shown there.
	const mini = typeof window !== "undefined" && window.innerWidth < 600;
	return (
		<div
			data-switch-stage=""
			style={
				{
					// Fluid on purpose: the probe's --width drives the viewport, and a
					// hard 900px stage would make a --width 390 run measure desktop
					// layout at phone width (#W417 narrow pass). A percentage of the
					// probe root collapsed under phone emulation, so the stage
					// takes the viewport width outright, capped for desktop runs.
					width: "100vw",
					maxWidth: 900,
					boxSizing: "border-box",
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
				mini={mini}
				/>
			</div>
		</div>
	);
}

function boxOf(node: Element | null): { w: number; h: number; left: number } | null {
	if (!node) return null;
	const box = node.getBoundingClientRect();
	return { w: Math.round(box.width), h: Math.round(box.height), left: Math.round(box.left) };
}

function laneMeasure(body: ParentNode, expectedLane: string, expectedText: string) {
	const island = body.querySelector<HTMLElement>(".gui-agent-island");
	const column = body.querySelector<HTMLElement>(".gui-chat-column");
	const islandBox = island?.getBoundingClientRect();
	const columnBox = column?.getBoundingClientRect();
	const surface = body.querySelector<HTMLElement>(".gui-chat-surface");
	const row = surface?.firstElementChild ?? null;
	return {
		elements: { island: readElement(island), chatColumn: readElement(column) },
		geometry: {
			root: boxOf(body.querySelector("#root")),
			bodyChild: boxOf(body.firstElementChild),
			stage: boxOf(body.querySelector("[data-switch-stage]")),
			surface: boxOf(surface),
			row: boxOf(row),
			scenes: boxOf(body.querySelector(".gui-scenes")),
			sceneChat: boxOf(body.querySelector(".gui-scene-chat")),
			sceneInnerRow: boxOf(body.querySelector(".gui-scene-chat > div")),
			slotHost: boxOf(body.querySelector("[data-slot], slot, .gui-pane-side, .gui-pane-right--inner")),
			rightRail: boxOf(body.querySelector(".gui-right-rail")),
			welcome: boxOf(body.querySelector(".gui-scene-welcome")),
		},
		lane: island?.dataset.agentRole ?? null,
		hasText: body.textContent?.includes(expectedText) ?? false,
		notBlank: (body.textContent?.trim().length ?? 0) > 20,
		expects: island?.dataset.agentRole === expectedLane,
		innerWidth: typeof window === "undefined" ? null : window.innerWidth,
		islandWidth: islandBox ? Math.round(islandBox.width) : null,
		chatColumnWidth: columnBox ? Math.round(columnBox.width) : null,
		// A collapsed column/island is a layout failure even when the text
		// exists in the DOM: the narrow run once passed with a 20px island.
		layoutUsable:
			(islandBox?.width ?? 0) >= 80 &&
			(columnBox?.width ?? 0) >= 240,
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
		expect: { lane: "coder", hasText: true, notBlank: true, expects: true, layoutUsable: true },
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
		expect: { lane: "bot", hasText: true, notBlank: true, expects: true, layoutUsable: true },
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
		expect: { lane: "group", hasText: true, notBlank: true, expects: true, layoutUsable: true, hasDmCapsule: true },
	},
} satisfies Record<string, GuiScenario>;
