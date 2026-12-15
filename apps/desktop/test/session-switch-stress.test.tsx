import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import { seedAgentRole } from "@musepi/client-core/src/lib/agent-role";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

/**
 * Session-switch settle + correctness (#W382 steps 2–3): switching the
 * ChatView store between lanes must land on the committed lane with no
 * wrong-lane stable frame. Timings are logged (happy-dom overhead
 * included) — only lane correctness is asserted, so the suite stays
 * deterministic; run durations are medians of 5 in the log lines.
 */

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
	"grp-1": { id: "group", name: "Design", ownerId: "design" },
	"dm-1": { id: "group", name: "Hagen", ownerId: "room-dm" },
};

function makeRpc(): RpcClient {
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
				return [
					{ id: "room-dm", name: "DM", dm: true, memberIds: ["kimi", "hagen"], adminIds: ["kimi"] },
					{ id: "design", name: "Design", memberIds: ["kimi", "hagen", "leo"], adminIds: ["kimi"] },
				];
			if (method === "bot.get") return { id: "kimi", name: "Kimi", avatar: "punk:notes", color: "#4f7cff" };
			if (method === "bot.list")
				return [
					{ id: "kimi", name: "Kimi" },
					{ id: "hagen", name: "Hagen" },
				];
			if (method === "bot.avatarRead") return { dataUrl: "data:image/png;base64,iVBORw0KGgo=" };
			if (method === "settings.get") return {};
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
}

function view(store: GuiSessionStore, rpc: RpcClient) {
	return (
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
	);
}

const laneOf = (host: HTMLElement): string =>
	host.querySelector("[data-agent-role]")?.getAttribute("data-agent-role") ?? "none";
const hasDmCapsule = (host: HTMLElement): boolean => host.querySelector(".gui-dm-close-capsule") !== null;

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)]!;
}

async function settle(
	host: HTMLElement,
	renderNext: () => void,
	predicate: () => boolean,
): Promise<{ ms: number; frames: string[] }> {
	const frames: string[] = [];
	const sample = () => {
		const v = `${laneOf(host)}${hasDmCapsule(host) ? "+dm" : ""}`;
		if (frames[frames.length - 1] !== v) frames.push(v);
	};
	const t0 = performance.now();
	await act(async () => {
		renderNext();
		sample();
	});
	for (let i = 0; i < 240; i++) {
		await act(async () => {
			await Bun.sleep(5);
		});
		sample();
		if (predicate()) {
			await act(async () => {
				await Bun.sleep(10);
			});
			sample();
			break;
		}
	}
	return { ms: performance.now() - t0, frames };
}

async function benchSwitch(fromId: string, toId: string, reps = 5): Promise<void> {
	const times: number[] = [];
	let firstFrames: string[] = [];
	for (let rep = 0; rep < reps; rep++) {
		seedAgentRole(fromId, ROWS[fromId]!);
		seedAgentRole(toId, ROWS[toId]!);
		const rpc = makeRpc();
		const fromStore = new GuiSessionStore(
			fromId,
			{ entries: entriesWith(`${fromId} text`), cursor: 0 },
			"C:/workspace",
		);
		const toStore = new GuiSessionStore(toId, { entries: entriesWith(`${toId} text`), cursor: 0 }, "C:/workspace");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root: Root = createRoot(host);
		await act(async () => root.render(view(fromStore, rpc)));
		await act(async () => {
			await Bun.sleep(30);
		});
		const targetLane = ROWS[toId]!.id;
		const targetDm = toId === "dm-1";
		const { ms, frames } = await settle(
			host,
			() => root.render(view(toStore, rpc)),
			() => laneOf(host) === targetLane && hasDmCapsule(host) === targetDm,
		);
		times.push(ms);
		firstFrames = frames;
		expect(laneOf(host)).toBe(targetLane);
		expect(hasDmCapsule(host)).toBe(targetDm);
		await act(async () => root.unmount());
		host.remove();
		fromStore.dispose();
		toStore.dispose();
	}
	console.log(
		`SWITCH ${fromId}(${ROWS[fromId]!.id}) -> ${toId}(${ROWS[toId]!.id}) median=${median(times).toFixed(1)}ms runs=[${times.map(v => v.toFixed(1)).join(",")}] frames=${JSON.stringify(firstFrames)}`,
	);
}

describe("session switch settle (#W382 step 2)", () => {
	it("workbench -> bot settles on the bot lane", async () => {
		await benchSwitch("wb-1", "bot-1");
	}, 120_000);

	it("bot -> workbench settles on the coder lane", async () => {
		await benchSwitch("bot-1", "wb-1");
	}, 120_000);

	it("bot -> group settles on the group lane", async () => {
		await benchSwitch("bot-1", "grp-1");
	}, 120_000);

	it("entering DM shows the DM capsule with the lane", async () => {
		await benchSwitch("wb-1", "dm-1");
	}, 120_000);

	it("leaving DM clears the capsule with the lane", async () => {
		await benchSwitch("dm-1", "wb-1");
	}, 120_000);
});
