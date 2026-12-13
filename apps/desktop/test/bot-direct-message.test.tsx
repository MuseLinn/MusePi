import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import {
	BotDirectMessageButton,
	directRoomId,
	ensureDirectRoom,
} from "@musepi/client-ui-agents/src/client/BotDirectMessageButton";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ToolCard } from "@musepi/client-core/src/components/transcript/ToolCard";

/**
 * The private-chat entry that lives in a bot's own conversation.
 *
 * The contract worth pinning: one room per PAIR, in either direction. Two
 * entries (A opening it on B, B opening it on A) must land on one timeline —
 * a private chat that splits into two is not a private chat.
 */

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await flush();
	return container;
}

describe("directRoomId", () => {
	it("is the same id whichever side opens the chat", () => {
		// The pair, not the direction, is the identity of a private chat.
		expect(directRoomId("hagen", "leo")).toBe(directRoomId("leo", "hagen"));
	});

	it("uses only characters a group id allows", () => {
		const id = directRoomId("hagen", "ruanqing");
		expect(/^[A-Za-z0-9._-]+$/.test(id)).toBe(true);
		expect(id.startsWith(".")).toBe(false);
	});
});

describe("ensureDirectRoom", () => {
	it("creates the room once and opens its timeline", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				return method === "session.create" ? { sessionId: "session-dm" } : { ok: true };
			},
		};
		await expect(ensureDirectRoom(rpc as never, "hagen", "leo", { from: "Hagen", to: "Leo" }, [])).resolves.toBe(
			"session-dm",
		);
		expect(calls[0]).toEqual({
			method: "group.upsert",
			params: {
				id: directRoomId("hagen", "leo"),
				name: "Hagen ↔ Leo",
				memberIds: ["hagen", "leo"],
				dm: true,
			},
		});
		// The room is opened by id alone: a room owns its timeline and its folder.
		expect(calls[1]).toEqual({ method: "session.create", params: { groupId: directRoomId("hagen", "leo") } });
	});

	it("reuses an existing room instead of rewriting it", async () => {
		const calls: string[] = [];
		const rpc = {
			request: async (method: string) => {
				calls.push(method);
				return method === "session.create" ? { sessionId: "session-dm" } : { ok: true };
			},
		};
		const existing = [{ id: directRoomId("hagen", "leo"), memberIds: ["hagen", "leo"], dm: true }];
		await ensureDirectRoom(rpc as never, "leo", "hagen", { from: "Leo", to: "Hagen" }, existing);
		// No second upsert: a chat that already exists must not be rewritten on
		// every open.
		expect(calls).toEqual(["session.create"]);
	});
});

describe("BotDirectMessageButton", () => {
	const peers = [
		{ id: "leo", name: "Leo" },
		{ id: "dan", name: "Dan" },
	];

	it("offers every other bot once opened, and never itself", async () => {
		const rpc = { request: async () => ({ ok: true }) };
		const container = await mount(
			<BotDirectMessageButton
				rpc={rpc as never}
				fromBotId="hagen"
				others={[{ id: "hagen", name: "Hagen" }, ...peers]}
			/>,
		);
		const trigger = container.querySelector<HTMLElement>("[data-bot-action='direct-message']")!;
		expect(trigger !== null).toBe(true);
		await act(async () => trigger.click());
		await flush();
		const offered = [...container.querySelectorAll<HTMLElement>("[data-dm-peer]")].map(node => node.dataset.dmPeer);
		// A bot cannot privately chat with itself.
		expect(offered).toEqual(["leo", "dan"]);
	});

	it("opens the pair's shared conversation when a peer is picked", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "group.list") return [];
				return method === "session.create" ? { sessionId: "session-dm" } : { ok: true };
			},
		};
		const opened: string[] = [];
		const container = await mount(
			<BotDirectMessageButton rpc={rpc as never} fromBotId="hagen" others={peers} onOpen={id => opened.push(id)} />,
		);
		await act(async () => container.querySelector<HTMLElement>("[data-bot-action='direct-message']")!.click());
		await flush();
		await act(async () => container.querySelector<HTMLElement>("[data-dm-peer='leo']")!.click());
		await flush(10);
		expect(opened).toEqual(["session-dm"]);
		expect(calls.some(call => call.method === "group.upsert")).toBe(true);
	});

	it("renders nothing when there is no other bot to talk to", async () => {
		const rpc = { request: async () => ({ ok: true }) };
		const container = await mount(
			<BotDirectMessageButton rpc={rpc as never} fromBotId="hagen" others={[{ id: "hagen", name: "Hagen" }]} />,
		);
		// A lone bot has no one to private-message, so the entry is absent rather
		// than disabled.
		expect(container.querySelector("[data-bot-action='direct-message']") === null).toBe(true);
	});
});

describe("message_bot marker", () => {
	it("renders a centered clickable pill instead of a tool card, and opens the pair's DM", async () => {
		const opened: Array<[string, string]> = [];
		const host = {
			selfBotId: "hagen",
			botFaceInfo: () => ({ name: "Leo", color: "#2563eb" }),
			openBotDm: async (from: string, to: string) => {
				opened.push([from, to]);
				return "session-dm";
			},
		};
		const container = await mount(
			<ToolCard
				toolCallId="call-1"
				name="message_bot"
				args={{ to: "leo", mode: "reply", text: "hi" }}
				result={
					{
						content: [
							{
								type: "text",
								text: JSON.stringify({
									to: { id: "leo", name: "Leo" },
									mode: "reply",
									woke: true,
									reply: "ok",
								}),
							},
						],
					} as never
				}
				running={false}
				host={host as never}
			/>,
		);
		// Centered event row, not a folded tool card: no card head, one pill.
		expect(container.querySelector(".tv-card") === null).toBe(true);
		const pill = container.querySelector<HTMLElement>("[data-bot-marker]")!;
		expect(pill !== null).toBe(true);
		expect(pill.textContent).toContain("Leo");
		await act(async () => pill.click());
		await flush(10);
		// The click resolves through the host to the pair's DM session open.
		expect(opened).toEqual([["hagen", "leo"]]);
	});

	it("stays inert text when the host cannot open a DM", async () => {
		const container = await mount(
			<ToolCard
				toolCallId="call-2"
				name="message_bot"
				args={{ to: "leo" }}
				result={
					{
						content: [
							{
								type: "text",
								text: JSON.stringify({ to: { id: "leo", name: "Leo" }, mode: "note", woke: false }),
							},
						],
					} as never
				}
				running={false}
			/>,
		);
		const marker = container.querySelector<HTMLElement>("[data-bot-marker]")!;
		expect(marker !== null).toBe(true);
		// No host capability: static pill, not a button posing as one.
		expect(marker.tagName).toBe("SPAN");
	});
});
