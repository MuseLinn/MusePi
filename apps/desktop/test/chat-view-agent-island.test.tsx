import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setLocale, t } from "@musepi/client-core";
import { resetResolvedRoles } from "@musepi/client-core/src/lib/agent-role";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

/**
 * One agent identity per conversation.
 *
 * The per-row orb / user chip are gone: the agent orb lives in the centered
 * island above the transcript, and every row receives an EMPTY gutter so the
 * body reclaims that column (geometry is pinned by
 * agent-island-geometry.test.ts — happy-dom lays nothing out).
 *
 * These assertions are structural: one island inside the chat head, correct
 * status projection, the role read from the session's `session.list` row, and
 * no avatar (and no reserved gutter content) anywhere in the transcript rows.
 */

interface FakeRpcOptions {
	/** One `agentRole` payload returned by `session.list`, or a failure. */
	role?: { id: string; name?: string; ownerId?: string } | "fail";
	/** The session id the `session.list` row answers for (default session-1). */
	sessionId?: string;
	/** One room row returned by `group.list` (the room this session belongs to). */
	room?: Record<string, unknown>;
	/** Rows returned by `bot.list` (the roster the room faces enrich from). */
	bots?: unknown[];
	/** Rows returned by `bot.works` (the delegations the works pod reads). */
	works?: unknown[];
	/** Payload returned by `bot.get` (default `{}` — no identity resolves). */
	botGet?: unknown;
}

function makeRpc(options: FakeRpcOptions = {}): {
	rpc: RpcClient;
	calls: string[];
	requests: Array<{ method: string; params: unknown }>;
} {
	const calls: string[] = [];
	const requests: Array<{ method: string; params: unknown }> = [];
	const rpc = {
		request: async (method: string, params?: unknown) => {
			calls.push(method);
			requests.push({ method, params });
			if (method.startsWith("models.list")) return [];
			if (method === "git.branches") return { error: "not a repository" };
			if (method === "session.list") {
				if (options.role === "fail") throw new Error("daemon unreachable");
				return [{ id: options.sessionId ?? "session-1", agentRole: options.role ?? { id: "coder" } }];
			}
			if (method === "group.list") return options.room ? [options.room] : [];
			if (method === "bot.list") return options.bots ?? [];
			if (method === "bot.works") return options.works ?? [];
			if (method === "bot.get") return options.botGet ?? {};
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	return { rpc, calls, requests };
}

const entries = [
	{
		type: "message",
		id: "user-1",
		parentId: null,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "user", timestamp: 1, content: "explain the diff" },
	},
	{
		type: "message",
		id: "assistant-1",
		parentId: "user-1",
		timestamp: "2026-01-01T00:00:01.000Z",
		message: {
			role: "assistant",
			timestamp: 2,
			content: [{ type: "text", text: "The diff adds one guard." }],
		},
	},
] as unknown as SessionEntry[];

function view(
	store: GuiSessionStore,
	rpc: RpcClient,
	{
		focusMode = false,
		readOnly = false,
		onOpenSession,
	}: { focusMode?: boolean; readOnly?: boolean; onOpenSession?(sessionId: string): void } = {},
) {
	return (
		<ChatView
			store={store}
			rpc={rpc}
			onOpenSession={onOpenSession}
			readOnly={readOnly}
			onSend={() => {}}
			onStop={() => {}}
			onDecideApproval={() => {}}
			busy={false}
			project="C:/workspace"
			onProject={() => {}}
			onSubmitNewSession={() => {}}
			rightPanelOpen={false}
			terminalOpen={false}
			focusMode={focusMode}
			onToggleFocus={() => {}}
			sessionInfoOpen
			onToggleSessionInfo={() => {}}
		/>
	);
}

async function mount(
	store: GuiSessionStore,
	rpc: RpcClient,
	options: { focusMode?: boolean; readOnly?: boolean } = {},
): Promise<{ host: HTMLElement; unmount: () => Promise<void> }> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => root.render(view(store, rpc, options)));
	return {
		host,
		unmount: async () => {
			await act(async () => root.unmount());
			host.remove();
			store.dispose();
		},
	};
}

beforeEach(() => {
	setLocale("zh-CN");
	// Resolved roles are process-lifetime now (#W407): reset per test so a
	// stubbed row from an earlier case cannot leak its lane into this one.
	resetResolvedRoles();
	// The orb itself is a canvas animation; keep it out of this structural test
	// so the assertion is about the island, not the renderer.
	localStorage.setItem("musepi-gui-avatars", "0");
});

afterEach(() => {
	localStorage.clear();
	document.body.innerHTML = "";
});

afterAll(() => {
	setLocale("en-US");
});

describe("agent island", () => {
	it("renders exactly one island inside the chat head", async () => {
		const { rpc } = makeRpc();
		const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
		const { host, unmount } = await mount(store, rpc);
		const heads = host.querySelectorAll(".gui-chat-head");
		expect(heads.length).toBe(1);
		expect(heads[0]?.querySelectorAll(".gui-agent-island").length).toBe(1);
		// The island is chrome, never a second transcript row.
		expect(host.querySelector(".gui-transcript .gui-agent-island") === null).toBe(true);
		await unmount();
	});

	it("projects the session agent's role and the idle state at rest", async () => {
		const { rpc, calls } = makeRpc();
		const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
		const { host, unmount } = await mount(store, rpc);
		const island = host.querySelector<HTMLElement>(".gui-agent-island");
		expect(island?.dataset.agentStatus).toBe("idle");
		expect(island?.dataset.agentRole).toBe("coder");
		expect(island?.querySelector(".gui-agent-island-name")?.textContent).toBe("助手");
		// The lane rides as a compact tag beside the name, never replacing the
		// live state.
		expect(island?.querySelector(".gui-agent-role-tag")?.textContent).toBe("编码");
		expect(island?.querySelector(".gui-agent-island-status")?.textContent).toBe("空闲");
		// One row read, scoped to this session.
		expect(calls.filter(method => method === "session.list")).toHaveLength(1);
		await unmount();
	});

	it("falls back to the coder lane when the session row cannot be read", async () => {
		const { rpc } = makeRpc({ role: "fail" });
		const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
		const { host, unmount } = await mount(store, rpc);
		const island = host.querySelector<HTMLElement>(".gui-agent-island");
		expect(island?.dataset.agentRole).toBe("coder");
		expect(island?.querySelector(".gui-agent-island-name")?.textContent).toBe("助手");
		expect(island?.querySelector(".gui-agent-role-tag")?.textContent).toBe("编码");
		await unmount();
	});

	it("shows a subagent's own definition name, never the session's coder role", async () => {
		const { rpc } = makeRpc({ role: { id: "subagent", name: "sonic" } });
		const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
		const { host, unmount } = await mount(store, rpc);
		const island = host.querySelector<HTMLElement>(".gui-agent-island");
		expect(island?.dataset.agentRole).toBe("subagent");
		expect(island?.querySelector(".gui-agent-island-name")?.textContent).toBe("sonic");
		expect(island?.querySelector(".gui-agent-role-tag")?.textContent).toBe("子代理");
		await unmount();
	});

	it("starts an advisor transcript as the advisor before the row lands", async () => {
		// The app already knows a read-only transcript is an advisor; the island
		// must not flash the workbench's coder while the row read is in flight.
		const { rpc } = makeRpc({ role: "fail" });
		const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
		const { host, unmount } = await mount(store, rpc, { readOnly: true });
		const island = host.querySelector<HTMLElement>(".gui-agent-island");
		expect(island?.dataset.agentRole).toBe("advisor");
		expect(island?.querySelector(".gui-agent-island-name")?.textContent).toBe("顾问");
		// The lane tag would repeat the name, so it is not rendered.
		expect(island?.querySelector(".gui-agent-role-tag") === null).toBe(true);
		await unmount();
	});

	it("projects a pending approval as the waiting state", async () => {
		const { rpc } = makeRpc();
		const pendingApprovals = [{ requestId: "approval-1", tool: "bash", prompt: "Run the test suite?" }];
		const store = new GuiSessionStore("session-1", { entries, cursor: 0, pendingApprovals }, "C:/workspace");
		const { host, unmount } = await mount(store, rpc);
		const island = host.querySelector<HTMLElement>(".gui-agent-island");
		expect(island?.dataset.agentStatus).toBe("waiting");
		expect(island?.querySelector(".gui-agent-island-status")?.textContent).toBe("等待批准");
		await unmount();
	});

	it("leaves the head row in focus mode, which hides the island with it", async () => {
		const { rpc } = makeRpc();
		const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
		const { host, unmount } = await mount(store, rpc, { focusMode: true });
		const head = host.querySelector<HTMLElement>(".gui-chat-head");
		expect(head?.classList.contains("gui-chat-head--focused-hidden")).toBe(true);
		// Still the one island — it must not float over the full-screen composer.
		expect(head?.querySelectorAll(".gui-agent-island").length).toBe(1);
		await unmount();
	});

	it("leaves no avatar and no gutter content in the transcript rows", async () => {
		const { rpc } = makeRpc();
		const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
		const { host, unmount } = await mount(store, rpc);
		const transcript = host.querySelector(".gui-transcript");
		expect(transcript !== null).toBe(true);
		expect(transcript?.querySelectorAll(".gui-user-avatar").length).toBe(0);
		expect(transcript?.querySelectorAll(".gui-agent-avatar-cycle").length).toBe(0);
		for (const gutter of transcript?.querySelectorAll(".tr-gutter") ?? []) {
			expect(gutter.textContent?.trim()).toBe("");
		}
		await unmount();
	});

	it("gives the tail presence row the same 28px orb the island carries", async () => {
		// A working session with no reply yet: the presence row stands where the
		// answer will land, and it must carry the SAME identity as the island
		// rather than a second, differently-sized mark. The store marks itself
		// working on the user's own message, which is the real trigger.
		//
		// The suite's beforeEach turns the orb off (musepi-gui-avatars=0) so the
		// island assertions stay structural; this case is ABOUT the mark, so it
		// turns it back on and restores the suite default afterwards.
		localStorage.setItem("musepi-gui-avatars", "1");
		try {
			const workingEntries: SessionEntry[] = [
				...entries,
				{
					type: "message",
					id: "user-2",
					parentId: null,
					timestamp: "2026-07-09T00:00:00Z",
					message: { role: "user", content: [{ type: "text", text: "继续" }], timestamp: Date.now() },
				} as SessionEntry,
			];
			const { rpc } = makeRpc();
			const store = new GuiSessionStore("session-1", { entries: workingEntries, cursor: 0 }, "C:/workspace");
			// apply() takes the full stream envelope, not a bare event.
			store.apply({
				kind: "event",
				seq: 1,
				payload: {
					type: "message_start",
					message: { role: "user", content: [{ type: "text", text: "继续" }], timestamp: Date.now() },
				},
			} as never);
			const { host, unmount } = await mount(store, rpc);
			const row = host.querySelector(".presence");
			expect(row !== null).toBe(true);
			const avatar = row?.querySelector(".presence-avatar");
			expect(avatar !== null).toBe(true);
			expect(avatar?.querySelector("svg, canvas, span") !== null).toBe(true);
			await unmount();
		} finally {
			localStorage.setItem("musepi-gui-avatars", "0");
		}
	});

	it("a direct room's island carries no group tag, goal or works pods", async () => {
		// A DM room rendered with group chrome: the 群聊 lane tag, the goal pod
		// (even swapping the goal objective into the name line), and the works
		// pod are group-workspace furniture. A private chat's identity surface
		// is the DM capsule beside the island, not the group pods.
		const room = {
			id: "dm-hagen-leo",
			name: "我 ↔ Leo",
			dm: true,
			members: [
				{ id: "hagen", name: "Hagen" },
				{ id: "leo", name: "Leo" },
			],
			goal: { objective: "ship the thing", status: "active" },
		};
		const { rpc, calls } = makeRpc({
			role: { id: "group", name: "我 ↔ Leo", ownerId: "dm-hagen-leo" },
			room,
			bots: [
				{ id: "hagen", name: "Hagen" },
				{ id: "leo", name: "Leo" },
			],
			works: [
				{
					id: "w1",
					fromBotId: "hagen",
					toBotId: "leo",
					task: "draft",
					status: "running",
					createdAt: 1,
					updatedAt: 1,
				},
			],
		});
		const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
		const { host, unmount } = await mount(store, rpc);
		await act(async () => {});
		const islandBody = host.querySelector<HTMLElement>(".gui-agent-island-body");
		expect(islandBody !== null).toBe(true);
		// Expand the deck (hover + focus, as in agent-island-pods) so absent
		// pods are absent from a rendered deck, not from a collapsed one.
		await act(async () => {
			islandBody?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			host.querySelector<HTMLElement>("[data-bot-dm-seg]")?.focus();
		});
		expect(host.querySelector('[data-pod="group-goal"]') === null).toBe(true);
		expect(host.querySelector('[data-pod="works"]') === null).toBe(true);
		// #W236: the island position carries the two-bot capsule alone — no
		// pill button, no 「我 ↔ X」 title, no status line, and exactly ONE
		// capsule in the head (the island one; no head-corner twin).
		expect(host.querySelector(".gui-agent-island") === null).toBe(true);
		expect(host.querySelector(".gui-agent-island-name") === null).toBe(true);
		expect(host.querySelector(".gui-agent-island-status") === null).toBe(true);
		expect(host.querySelector(".gui-agent-role-tag") === null).toBe(true);
		expect(host.querySelectorAll("[data-bot-dm-capsule]").length).toBe(1);
		expect(islandBody?.querySelector("[data-bot-dm-capsule]") !== null).toBe(true);
		// #W226: both capsule segments are buttons into that bot's own chat;
		// the bottom-center close capsule floats in the DM room; DM rows
		// keep quote/more but drop the emoji reaction bar.
		expect(host.querySelector("[data-bot-dm-close-bottom]") !== null).toBe(true);
		expect(host.querySelector("[data-bot-reaction-button]") === null).toBe(true);
		expect(host.querySelector(".tr-bot-more") !== null).toBe(true);
		// #W229: the head capsule carries no × — leaving the room is the
		// liquid-glass button hung on the island body plus the bottom
		// capsule — and a DM room renders no composer at all (read-only
		// timeline; talking to a bot goes through its 1v1 lane).
		expect(host.querySelector("[data-bot-dm-close]") === null).toBe(true);
		expect(host.querySelector("[data-bot-dm-close-island]") !== null).toBe(true);
		expect(host.querySelector(".gui-composer") === null).toBe(true);
		const seg = host.querySelector<HTMLButtonElement>("[data-bot-dm-seg='leo']");
		expect(seg !== null).toBe(true);
		await act(async () => seg?.click());
		expect(calls).toContain("session.create");
		await unmount();
	});

	it("a normal group room keeps its tag, goal pod and works pod", async () => {
		// The control case: identical goal/works fixtures in a non-direct room
		// keep the full group chrome, so the DM assertions above cannot pass
		// merely because the fixtures failed to load.
		const room = {
			id: "room-1",
			name: "Design room",
			members: [
				{ id: "hagen", name: "Hagen" },
				{ id: "leo", name: "Leo" },
			],
			goal: { objective: "ship the thing", status: "active" },
		};
		const { rpc } = makeRpc({
			role: { id: "group", name: "Design room", ownerId: "room-1" },
			room,
			bots: [
				{ id: "hagen", name: "Hagen" },
				{ id: "leo", name: "Leo" },
			],
			works: [
				{
					id: "w1",
					fromBotId: "hagen",
					toBotId: "leo",
					task: "draft",
					status: "running",
					createdAt: 1,
					updatedAt: 1,
				},
			],
		});
		const store = new GuiSessionStore("session-1", { entries, cursor: 0 }, "C:/workspace");
		const { host, unmount } = await mount(store, rpc);
		await act(async () => {});
		// W447: a plain group room carries the centered room capsule — the same
		// single-row form as the DM head (member faces + the room name, or the
		// live goal objective) — instead of the old two-line island pill with a
		// group role tag and status line. The island body's pods stay: the goal
		// and works pods still open on hover/focus.
		const capsule = host.querySelector<HTMLElement>("[data-bot-room-capsule]");
		expect(capsule !== null).toBe(true);
		expect(capsule?.closest(".gui-agent-island-body") !== null).toBe(true);
		expect(capsule?.querySelector(".gui-room-capsule-name")?.textContent).toBe("ship the thing");
		expect(capsule?.getAttribute("title")).toBe("Design room");
		expect(capsule?.querySelectorAll(".gui-room-face").length).toBe(2);
		expect(host.querySelector(".gui-agent-island") === null).toBe(true);
		expect(host.querySelector(".gui-agent-role-tag") === null).toBe(true);
		expect(host.querySelector(".gui-agent-island-status") === null).toBe(true);
		await act(async () => {
			host
				.querySelector<HTMLElement>(".gui-agent-island-body")
				?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
			capsule?.focus();
		});
		expect(host.querySelector('[data-pod="group-goal"]') !== null).toBe(true);
		expect(host.querySelector('[data-pod="works"]') !== null).toBe(true);
		// No DM furniture in a plain group room (control case): no bottom
		// capsule, no island close button — and the composer is present.
		expect(host.querySelector("[data-bot-dm-close-bottom]") === null).toBe(true);
		expect(host.querySelector("[data-bot-dm-close-island]") === null).toBe(true);
		expect(host.querySelector(".gui-composer") !== null).toBe(true);
		await unmount();
	});

	it("a DM room line names its speaker with face and tint, quote/more present, reactions gone", async () => {
		// The suite mounts with avatars off; the speaker face needs them on.
		localStorage.setItem("musepi-gui-avatars", "1");
		// Production DM lines are room-message customs (the daemon writes
		// speakerKind/botId/name into details). The head must carry the
		// speaker's face and tinted name, and the row keeps the 1v1-lane
		// actions — quote primary, more menu — without the reaction bar.
		const dmEntries = [
			{
				type: "custom_message",
				id: "dm-p1",
				parentId: null,
				timestamp: "2026-01-15T10:00:00.000Z",
				customType: "room-message",
				content: "帮我看一下这份设计稿的结论是否落地。",
				details: { speakerKind: "person", name: "" },
				display: true,
			},
			{
				type: "custom_message",
				id: "dm-b1",
				parentId: "dm-p1",
				timestamp: "2026-01-15T10:01:00.000Z",
				customType: "room-message",
				content: "已经按裁决改完，结论见附件。",
				details: { speakerKind: "bot", botId: "hagen", name: "Hagen·统筹" },
				display: true,
			},
			{
				type: "custom_message",
				id: "dm-b2",
				parentId: "dm-b1",
				timestamp: "2026-01-15T10:02:00.000Z",
				customType: "room-message",
				content: "补充一句：走新图标那套。",
				details: { speakerKind: "bot", botId: "hagen", name: "Hagen·统筹" },
				display: true,
			},
		] as unknown as SessionEntry[];
		const bots = [
			{ id: "hagen", name: "Hagen·统筹", avatar: "hex", color: "#0ea371" },
			{ id: "leo", name: "Leo", color: "#4f7cff" },
		];
		const { rpc, calls, requests } = makeRpc({
			role: { id: "group", name: "我 ↔ Leo", ownerId: "dm-hagen-leo" },
			room: {
				id: "dm-hagen-leo",
				name: "我 ↔ Leo",
				dm: true,
				members: [
					{ id: "hagen", name: "Hagen·统筹" },
					{ id: "leo", name: "Leo" },
				],
			},
			bots,
		});
		// Enter the DM the way a person does: from Leo's own lane first (so
		// the viewing bot is known), then the same ChatView instance swaps
		// to the DM session — the quote state rides that swap.
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const botStore = new GuiSessionStore("session-bot", { entries, cursor: 0 }, "C:/workspace");
		const { rpc: botRpc } = makeRpc({
			sessionId: "session-bot",
			role: { id: "bot", name: "Leo", ownerId: "leo" },
			botGet: { id: "leo", name: "Leo" },
			bots,
		});
		// The host applies onOpenSession by swapping back to Leo's bot
		// session; the callback only records the landing (#W235 acceptance),
		// and the test body performs the swap below, like the real page.
		let landed = false;
		const recordLanding = (): void => {
			landed = true;
		};
		await act(async () => root.render(view(botStore, botRpc, { onOpenSession: recordLanding })));
		await act(async () => {});
		const store = new GuiSessionStore("session-1", { entries: dmEntries, cursor: 0 }, "C:/workspace");
		await act(async () => root.render(view(store, rpc, { onOpenSession: recordLanding })));
		await act(async () => {});
		await act(async () => {});
		const unmount = async (): Promise<void> => {
			await act(async () => root.unmount());
			host.remove();
			store.dispose();
			botStore.dispose();
		};
		// #W236: a DM bot line draws as a left assistant bubble row (dm class),
		// never split by viewer; the person's line is a dm user row.
		// #W253: the face moved to the lead column beside the bubble; on a
		// same-speaker chain the name shows once (head) and the lead avatar
		// once (tail, column reserved invisibly between).
		expect(host.querySelector(".tr-row--dm.tr-row--assistant .tr-room-lead") !== null).toBe(true);
		expect(host.querySelectorAll(".tr-room-lead--hidden").length).toBe(1);
		expect(
			[...host.querySelectorAll(".tr-row--dm.tr-row--assistant .tr-room-speaker")].map(el => el.textContent),
		).toEqual(["Hagen·统筹"]);
		expect(host.querySelector(".tr-row--dm.tr-row--user") !== null).toBe(true);
		const speaker = host.querySelector<HTMLElement>(".tr-row--dm.tr-row--assistant .tr-room-speaker");
		expect(speaker?.textContent).toBe("Hagen·统筹");
		const color = speaker?.style.color ?? "";
		expect(color === "#0ea371" || color === "rgb(14, 163, 113)").toBe(true);
		expect(host.querySelector(".tr-row--dm.tr-row--assistant .tr-bot-more") !== null).toBe(true);
		expect(host.querySelectorAll(".tr-row--dm.tr-row--assistant .tr-actions button").length).toBeGreaterThanOrEqual(
			2,
		);
		expect(host.querySelector("[data-bot-reaction-button]") === null).toBe(true);
		// Quoting a DM line exits toward the viewing bot's 1v1 lane (the
		// quote rides the shared quotes state into that lane's composer):
		// the lane opens through the same session.create the capsule uses.
		const quoteBtn = [
			...host.querySelectorAll<HTMLButtonElement>(".tr-row--dm.tr-row--assistant .tr-actions button"),
		].find(button => button.title === t("settings.quoteReply"));
		expect(quoteBtn !== undefined).toBe(true);
		await act(async () => quoteBtn?.click());
		await act(async () => {});
		await act(async () => {});
		expect(calls).toContain("session.create");
		// The landing session is created for the VIEWING bot (Leo), and the
		// quote arrives in that lane's composer as a chip carrying the
		// speaker's name + the quoted body (nothing is sent).
		expect(requests.filter(request => request.method === "session.create")).toEqual([
			{ method: "session.create", params: { botId: "leo" } },
		]);
		expect(landed).toBe(true);
		// The host lands the same ChatView instance in Leo's lane; the quote
		// state rides the swap, so the chip shows in that lane's composer.
		await act(async () => root.render(view(botStore, botRpc, { onOpenSession: recordLanding })));
		for (let tick = 0; tick < 6; tick++) await act(async () => {});
		const composer = host.querySelector(".gui-composer");
		expect(composer !== null).toBe(true);
		// The quote rides as a grouped chip in the landed composer; opening
		// it shows the quoted entry, speaker name + body included.
		const chip = host.querySelector<HTMLButtonElement>('.gui-quote-chip[data-quote-kind="chat-quote"]');
		expect(chip !== null).toBe(true);
		await act(async () => chip?.click());
		await act(async () => {});
		expect(document.body.textContent ?? "").toContain("Hagen·统筹：已经按裁决改完，结论见附件。");
		await unmount();

		// Control: in a plain group room, bot lines stay custom rows with
		// quote/copy secondary actions (no reaction controls, no DM speak/save).
		const { rpc: groupRpc } = makeRpc({
			role: { id: "group", name: "Design room", ownerId: "room-1" },
			room: {
				id: "room-1",
				name: "Design room",
				members: [
					{ id: "hagen", name: "Hagen·统筹" },
					{ id: "leo", name: "Leo" },
				],
			},
			bots,
		});
		const groupStore = new GuiSessionStore("session-1", { entries: dmEntries, cursor: 0 }, "C:/workspace");
		const group = await mount(groupStore, groupRpc);
		await act(async () => {});
		await act(async () => {});
		expect(group.host.querySelector(".tr-row--custom .tr-room-speaker")?.textContent).toBe("Hagen·统筹");
		expect(group.host.querySelector(".tr-row--custom [data-bot-reaction-button]") === null).toBe(true);
		expect(group.host.querySelector(".tr-row--custom .tr-bot-more") !== null).toBe(true);
		const groupActionTitles = [
			...group.host.querySelectorAll<HTMLButtonElement>(".tr-row--custom .tr-actions button"),
		].map(button => button.title);
		expect(groupActionTitles).toContain(t("settings.quoteReply"));
		expect(groupActionTitles).not.toContain(t("settings.readAloud"));
		expect(groupActionTitles).not.toContain(t("settings.saveImage"));
		await group.unmount();
	});
});
