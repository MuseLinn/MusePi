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

function view(store: GuiSessionStore, rpc: RpcClient, mini = false) {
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
			mini={mini}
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

describe("session switch stress (#W382 step 3)", () => {
	it("rapid A-B-A-B lands on the committed lane every step, no third lane", async () => {
		seedAgentRole("wb-1", ROWS["wb-1"]!);
		seedAgentRole("bot-1", ROWS["bot-1"]!);
		const rpc = makeRpc();
		const wbStore = new GuiSessionStore("wb-1", { entries: entriesWith("wb text"), cursor: 0 }, "C:/workspace");
		const botStore = new GuiSessionStore("bot-1", { entries: entriesWith("bot text"), cursor: 0 }, "C:/workspace");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const frames: string[] = [];
		const sample = () => {
			const v = laneOf(host);
			if (frames[frames.length - 1] !== v) frames.push(v);
		};
		await act(async () => root.render(view(wbStore, rpc)));
		await act(async () => {
			await Bun.sleep(20);
		});
		sample();
		for (const [id, store] of [
			["bot-1", botStore],
			["wb-1", wbStore],
			["bot-1", botStore],
			["wb-1", wbStore],
		] as const) {
			await act(async () => {
				root.render(view(store, rpc));
				sample();
			});
			await act(async () => {
				await Bun.sleep(15);
			});
			sample();
			void id;
		}
		// No frame ever shows a lane that was not committed at some point,
		// and the final frame is the last committed lane.
		expect(frames.every(f => f === "coder" || f === "bot" || f === "none")).toBe(true);
		expect(frames[frames.length - 1]).toBe("coder");
		await act(async () => root.unmount());
		host.remove();
		wbStore.dispose();
		botStore.dispose();
	}, 60_000);

	it("streaming switch keeps each session's content on its own surface", async () => {
		seedAgentRole("bot-1", ROWS["bot-1"]!);
		seedAgentRole("wb-1", ROWS["wb-1"]!);
		const rpc = makeRpc();
		const botStore = new GuiSessionStore(
			"bot-1",
			{
				entries: entriesWith("BOTSTREAM mid-turn partial"),
				cursor: 0,
				state: { isStreaming: true },
			} as ConstructorParameters<typeof GuiSessionStore>[1],
			"C:/workspace",
		);
		const wbStore = new GuiSessionStore(
			"wb-1",
			{ entries: entriesWith("WB settled text"), cursor: 0 },
			"C:/workspace",
		);
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => root.render(view(botStore, rpc)));
		await act(async () => {
			await Bun.sleep(30);
		});
		expect(host.textContent).toContain("BOTSTREAM");
		await act(async () => root.render(view(wbStore, rpc)));
		await act(async () => {
			await Bun.sleep(30);
		});
		expect(laneOf(host)).toBe("coder");
		expect(host.textContent).toContain("WB settled text");
		expect(host.textContent).not.toContain("BOTSTREAM");
		await act(async () => root.render(view(botStore, rpc)));
		await act(async () => {
			await Bun.sleep(30);
		});
		expect(laneOf(host)).toBe("bot");
		expect(host.textContent).toContain("BOTSTREAM");
		await act(async () => root.unmount());
		host.remove();
		botStore.dispose();
		wbStore.dispose();
	}, 60_000);

	it("pending approval card stays with its session across switches", async () => {
		seedAgentRole("bot-1", ROWS["bot-1"]!);
		seedAgentRole("wb-1", ROWS["wb-1"]!);
		const rpc = makeRpc();
		const botStore = new GuiSessionStore(
			"bot-1",
			{
				entries: entriesWith("bot text"),
				cursor: 0,
				pendingApprovals: [{ requestId: "ap-1", tool: "write", prompt: "Allow tool: write" }],
			} as ConstructorParameters<typeof GuiSessionStore>[1],
			"C:/workspace",
		);
		const wbStore = new GuiSessionStore("wb-1", { entries: entriesWith("wb text"), cursor: 0 }, "C:/workspace");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		await act(async () => root.render(view(botStore, rpc)));
		await act(async () => {
			await Bun.sleep(30);
		});
		expect(host.querySelector(".gui-approval-card")).toBeTruthy();
		await act(async () => root.render(view(wbStore, rpc)));
		await act(async () => {
			await Bun.sleep(30);
		});
		expect(host.querySelector(".gui-approval-card") === null).toBe(true);
		await act(async () => root.render(view(botStore, rpc)));
		await act(async () => {
			await Bun.sleep(30);
		});
		expect(host.querySelector(".gui-approval-card")).toBeTruthy();
		await act(async () => root.unmount());
		host.remove();
		botStore.dispose();
		wbStore.dispose();
	}, 60_000);

	it("mini-surface switches wb->bot->dm->wb land on committed lanes (#W406 narrow)", async () => {
		// happy-dom matchMedia does not evaluate viewport width, so the mini
		// surface is driven through the ChatView `mini` prop — the same lane
		// state machine the narrow drawer hosts. Media-query layout itself
		// is covered by the probe frames, not this harness.
		seedAgentRole("wb-1", ROWS["wb-1"]!);
		seedAgentRole("bot-1", ROWS["bot-1"]!);
		seedAgentRole("dm-1", ROWS["dm-1"]!);
		const rpc = makeRpc();
		const wbStore = new GuiSessionStore("wb-1", { entries: entriesWith("wb text"), cursor: 0 }, "C:/workspace");
		const botStore = new GuiSessionStore("bot-1", { entries: entriesWith("bot text"), cursor: 0 }, "C:/workspace");
		const dmStore = new GuiSessionStore("dm-1", { entries: entriesWith("dm text"), cursor: 0 }, "C:/workspace");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const frames: string[] = [];
		const sample = () => {
			const v = `${laneOf(host)}${hasDmCapsule(host) ? "+dm" : ""}`;
			if (frames[frames.length - 1] !== v) frames.push(v);
		};
		await act(async () => root.render(view(wbStore, rpc, true)));
		await act(async () => {
			await Bun.sleep(20);
		});
		sample();
		for (const store of [botStore, dmStore, wbStore]) {
			await act(async () => {
				root.render(view(store, rpc, true));
				sample();
			});
			await act(async () => {
				await Bun.sleep(25);
			});
			sample();
		}
		expect(frames[0]).toBe("coder");
		expect(frames[frames.length - 1]).toBe("coder");
		expect(frames).toContain("bot");
		expect(frames).toContain("group+dm");
		await act(async () => root.unmount());
		host.remove();
		wbStore.dispose();
		botStore.dispose();
		dmStore.dispose();
	}, 60_000);
});
