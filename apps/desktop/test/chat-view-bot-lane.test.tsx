import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import { t } from "@musepi/client-core";
import { seedAgentRole } from "@musepi/client-core/src/lib/agent-role";
import { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { ChatView, resolveMessageLayout } from "@musepi/client-ui-conversation/src/client/ChatView";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";

/**
 * The chat view declares the session's lane to the transcript.
 *
 * The transcript hides tool activity per lane (its own suite covers that), but
 * only the HOST knows which lane it opened: the role rides the `session.list`
 * row as `agentRole`. These cases pin that mapping — a bot session's work stays
 * off the conversation, and a failed call still shows.
 */

const TOOL_NAME = "probe_tool";
/** The card's readable title, which is what the transcript renders; the raw
 *  call name is an identifier, not copy. */
const TOOL_LABEL = "Probe tool";
const TOOL_CALL_ID = "call-1";

function entriesWith(resultIsError: boolean, assistantStopReason = "toolUse"): SessionEntry[] {
	return [
		{
			type: "message",
			id: "user-1",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", timestamp: 1, content: "check the tree" },
		},
		{
			type: "message",
			id: "assistant-1",
			parentId: null,
			timestamp: "2026-01-01T00:00:01.000Z",
			message: {
				role: "assistant",
				timestamp: 2,
				content: [
					{ type: "text", text: "Running it." },
					{ type: "toolCall", id: TOOL_CALL_ID, name: TOOL_NAME, arguments: { path: "." } },
				],
				stopReason: assistantStopReason,
			},
		},
		{
			type: "message",
			id: "result-1",
			parentId: null,
			timestamp: "2026-01-01T00:00:02.000Z",
			message: {
				role: "toolResult",
				toolCallId: TOOL_CALL_ID,
				toolName: TOOL_NAME,
				content: [{ type: "text", text: resultIsError ? "exit 1" : "ok" }],
				isError: resultIsError,
				timestamp: 3,
			},
		},
	] as unknown as SessionEntry[];
}

async function render(
	role: { id: string; name?: string; ownerId?: string },
	resultIsError = false,
	opts: {
		withMessages?: boolean;
		/** Assistant fixture stop reason; "stop" for a settled reply (actions shown). */
		assistantStopReason?: string;
		avatar?: string;
		background?: { kind: string; value?: string };
		settings?: Record<string, unknown>;
		opening?: { ok: true; started: boolean } | "throw";
	} = {},
): Promise<{
	html: string;
	openingCalls: Array<Record<string, unknown>>;
	assistantActionTitles: string[];
}> {
	const openingCalls: Array<Record<string, unknown>> = [];
	const rpc = {
		request: async (method: string, params?: Record<string, unknown>) => {
			if (method.startsWith("models.list")) return [];
			if (method === "session.list")
				return [
					{
						id: "session-1",
						agentRole: role,
						owner: role.ownerId ? { kind: "bot", id: role.ownerId } : undefined,
					},
				];
			if (method === "bot.get")
				return {
					id: role.ownerId ?? "kimi",
					name: role.name ?? "Kimi",
					avatar: opts.avatar ?? "punk:notes",
					color: "#4f7cff",
					background: opts.background,
				};
			if (method === "bot.avatarRead") return { dataUrl: "data:image/png;base64,iVBORw0KGgo=" };
			if (method === "bot.opening") {
				openingCalls.push(params ?? {});
				if (opts.opening === "throw") throw new Error("no model");
				return opts.opening ?? { ok: true, started: false };
			}
			if (method === "settings.get") return opts.settings ?? {};
			return {};
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	const store = new GuiSessionStore(
		"session-1",
		{ entries: opts.withMessages === false ? [] : entriesWith(resultIsError, opts.assistantStopReason), cursor: 0 },
		"C:/workspace",
	);
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(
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
			/>,
		);
	});
	// The role and the bot identity are read in effects; let them land.
	await act(async () => {
		for (let index = 0; index < 6; index++) await Bun.sleep(10);
	});
	const html = host.innerHTML;
	const assistantActionTitles = [
		...host.querySelectorAll<HTMLElement>(".tr-row--assistant .tr-action, .tr-row--assistant .tr-bot-react"),
	].map(b => b.title || b.getAttribute("aria-label") || "");
	await act(async () => root.unmount());
	host.remove();
	store.dispose();
	return { html, openingCalls, assistantActionTitles };
}

/** Mount like `render` but sample the painted island role per frame until
 *  it settles — the sequence a user sees (W301). The `session.list` read is
 *  gated: the first sample is taken BEFORE the row lands, exactly like a
 *  click whose daemon round trip has not answered yet. */
async function renderRoleFrames(
	role: { id: string; name?: string; ownerId?: string },
	opts: { seed?: boolean; sessionId?: string } = {},
): Promise<string[]> {
	const sessionId = opts.sessionId ?? "session-1";
	if (opts.seed) seedAgentRole(sessionId, role);
	let releaseList: (rows: unknown[]) => void = () => {};
	const listGate = new Promise<unknown[]>(resolve => {
		releaseList = resolve;
	});
	const rpc = {
		request: (method: string) => {
			if (method.startsWith("models.list")) return Promise.resolve([]);
			if (method === "session.list") return listGate;
			if (method === "bot.get")
				return Promise.resolve({
					id: role.ownerId ?? "kimi",
					name: role.name ?? "Kimi",
					avatar: "punk:notes",
					color: "#4f7cff",
				});
			if (method === "bot.avatarRead") return Promise.resolve({ dataUrl: "data:image/png;base64,iVBORw0KGgo=" });
			if (method === "settings.get") return Promise.resolve({});
			return Promise.resolve({});
		},
		addEventListener: () => () => {},
	} as unknown as RpcClient;
	const store = new GuiSessionStore(sessionId, { entries: entriesWith(false), cursor: 0 }, "C:/workspace");
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	const frames: string[] = [];
	const sample = (): void => {
		const el = host.querySelector("[data-agent-role]");
		const value = el?.getAttribute("data-agent-role") ?? "none";
		if (frames[frames.length - 1] !== value) frames.push(value);
	};
	await act(async () => {
		root.render(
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
			/>,
		);
		sample();
	});
	// First painted frames, taken while the row read is still in flight.
	// ("none" is the pre-mount/boot frame before the island exists; the
	// first non-"none" sample is the first role a user can see.)
	sample();
	for (let index = 0; index < 5; index++) {
		await act(async () => {
			await Bun.sleep(10);
		});
		sample();
	}
	releaseList([
		{
			id: sessionId,
			agentRole: role,
			owner: role.ownerId ? { kind: "bot", id: role.ownerId } : undefined,
		},
	]);
	for (let index = 0; index < 12; index++) {
		await act(async () => {
			await Bun.sleep(10);
		});
		sample();
		if (frames[frames.length - 1] === role.id) break;
	}
	await act(async () => root.unmount());
	host.remove();
	store.dispose();
	return frames;
}

describe("ChatView lane", () => {
	it("keeps the workbench lane's tool card", async () => {
		expect((await render({ id: "coder" })).html).toContain(TOOL_LABEL);
	});

	it("shows the turn navigator on the workbench, never on the bot lane", async () => {
		// The marker rail is a workbench turn axis: bot 1v1 chats and rooms
		// (both `toolLaneOf === "bot"`) carry no rail at all, while the
		// workbench keeps it. The fixture entries carry a user turn, so the
		// rail has marks to draw whenever it is mounted.
		expect((await render({ id: "coder" })).html).toContain("gui-turn-nav");
		expect((await render({ id: "bot", name: "Kimi", ownerId: "kimi" })).html).not.toContain("gui-turn-nav");
		expect((await render({ id: "group", name: "设计组", ownerId: "design" })).html).not.toContain("gui-turn-nav");
	});

	it("cold-opening a seeded bot chat paints the bot lane on its first frame (no double jump)", async () => {
		// W301: a click-known bot session must land on the bot lane on its
		// FIRST frame, before the session.list row lands. The seed is the
		// synchronous answer useAgentRole reads while the row is in flight;
		// without it the first frame falls back to coder (next case).
		const frames = await renderRoleFrames(
			{ id: "bot", name: "Kimi", ownerId: "kimi" },
			{ seed: true, sessionId: "session-w301-seeded" },
		);
		expect(frames.find(frame => frame !== "none")).toBe("bot");
		expect(frames).not.toContain("coder");
	});

	it("an unseeded cold open paints the coder fallback until the row lands", async () => {
		// The other half of the W301 evidence: with no seed, the first frame
		// is the workbench fallback and the lane flips only when the row
		// read settles — the reported double jump. Every host entry that
		// knows the lane at click time must therefore seed (or be seeded by
		// the shell from its known row) before the session switches.
		const frames = await renderRoleFrames(
			{ id: "bot", name: "Kimi", ownerId: "kimi" },
			{ sessionId: "session-w301-unseeded" },
		);
		expect(frames.find(frame => frame !== "none")).toBe("coder");
		expect(frames).toContain("bot");
	});

	it("keeps a bot session's tool card out of the conversation", async () => {
		expect((await render({ id: "bot", name: "Kimi", ownerId: "kimi" })).html).not.toContain(TOOL_LABEL);
	});

	it("still shows a bot session's failed tool call", async () => {
		expect((await render({ id: "bot", name: "Kimi", ownerId: "kimi" }, true)).html).toContain(TOOL_LABEL);
	});
});

/**
 * A bot's chat shows the BOT's chrome.
 *
 * `agentRole.ownerId` is the address every bot surface keys on: without it the
 * capsule fell back to the workbench lane and the right pane opened the
 * coding-session inspector. These assertions pin the consequence the
 * 0.8.0 regression produced — a bot lane with workbench chrome.
 */
describe("a bot chat's identity chrome", () => {
	it("tags the capsule as the bot lane, named after the bot", async () => {
		const { html } = await render({ id: "bot", name: "Kimi", ownerId: "kimi" });
		expect(html).toContain('data-agent-role="bot"');
		expect(html).toContain("Kimi");
		// The workbench lane's name would mean the role never arrived.
		expect(html).not.toContain('data-agent-role="coder"');
		// The capsule must draw the bot's configured face, not a seed of the
		// session id that ignores the identity's avatar.
		expect(html).toContain('data-bot-face="punk"');
	});

	it("draws a pet/companion body on the capsule, not a generic pink face", async () => {
		// The screenshot regression: sidebar and pane showed the fruit body while
		// the capsule kept the app-wide preset. Assert the configured family AND
		// style reach the capsule hooks.
		const { html } = await render({ id: "bot", name: "Bot123", ownerId: "bot123" }, false, { avatar: "pet/heart" });
		expect(html).toContain('data-bot-face="pet"');
		expect(html).toContain('data-bot-face-style="heart"');
	});

	it("wires the ownerId into the bot's own first-run intro", async () => {
		// An empty bot conversation carries the identity's setup block, keyed by
		// the BOT id — the contract `readAgentRole` used to drop.
		const empty = await render({ id: "bot", name: "Kimi", ownerId: "kimi" }, false, { withMessages: false });
		expect(empty.html).toContain('data-bot-intro="kimi"');
	});

	it("fires bot.opening on an empty bot chat and surfaces a skipped opening", async () => {
		const empty = await render({ id: "bot", name: "Kimi", ownerId: "kimi" }, false, {
			withMessages: false,
			opening: { ok: true, started: false },
		});
		expect(empty.openingCalls.length).toBeGreaterThan(0);
		expect(empty.openingCalls[0]).toMatchObject({ id: "kimi", sessionId: "session-1" });
		expect(empty.html).toContain("data-bot-opening-hint");
	});

	it("does not swallow a failed opening permanently", async () => {
		const empty = await render({ id: "bot", name: "Kimi", ownerId: "kimi" }, false, {
			withMessages: false,
			opening: "throw",
		});
		expect(empty.openingCalls.length).toBeGreaterThan(0);
		expect(empty.html).toContain("data-bot-opening-hint");
	});

	it("does not put the bot intro on a workbench session", async () => {
		const coder = await render({ id: "coder" }, false, { withMessages: false });
		expect(coder.html).not.toContain("data-bot-intro");
	});
});

describe("a bot chat's configured background", () => {
	it("paints a color background layer in the bot's own chat only", async () => {
		const bot = await render({ id: "bot", name: "Kimi", ownerId: "kimi" }, false, {
			background: { kind: "color", value: "#112233" },
		});
		expect(bot.html).toContain("data-bot-chat-background");
		expect(bot.html).toContain("112233");

		// Same identity, workbench lane: the surface never reads a bot background.
		const coder = await render({ id: "coder" }, false, {
			background: { kind: "color", value: "#112233" },
		});
		expect(coder.html).not.toContain("data-bot-chat-background");

		// A group room is not a one-to-one bot chat.
		const group = await render({ id: "group", name: "Room", ownerId: "room-1" }, false, {
			background: { kind: "color", value: "#112233" },
		});
		expect(group.html).not.toContain("data-bot-chat-background");
	});

	it("paints a gradient background in the bot's own chat", async () => {
		const bot = await render({ id: "bot", name: "Kimi", ownerId: "kimi" }, false, {
			background: { kind: "gradient", value: "linear-gradient(135deg, #111111, #222222)" },
		});
		expect(bot.html).toContain("data-bot-chat-background");
		expect(bot.html).toContain("linear-gradient");
	});

	it("paints an image background from the bot's background asset", async () => {
		const bot = await render({ id: "bot", name: "Kimi", ownerId: "kimi" }, false, {
			background: { kind: "image", value: "background.png" },
		});
		expect(bot.html).toContain("data-bot-chat-background");
		expect(bot.html).toContain("data:image/png");
	});
});

describe("message layout fallback chain", () => {
	it("resolves bot-dedicated > global > lane default, workbench global-only", () => {
		// Bot lane: dedicated wins over global.
		expect(resolveMessageLayout({ botConfigured: "flat", configured: "bubble", isBotLane: true })).toBe("flat");
		expect(resolveMessageLayout({ botConfigured: "bubble", configured: "flat", isBotLane: true })).toBe("bubble");
		// Bot lane without a dedicated value: global, then bubble default.
		expect(resolveMessageLayout({ configured: "flat", isBotLane: true })).toBe("flat");
		expect(resolveMessageLayout({ isBotLane: true })).toBe("bubble");
		expect(resolveMessageLayout({ botConfigured: undefined, configured: undefined, isBotLane: true })).toBe("bubble");
		// Invalid stored values fall through, never win.
		expect(resolveMessageLayout({ botConfigured: "grid", configured: "flat", isBotLane: true })).toBe("flat");
		expect(resolveMessageLayout({ botConfigured: "grid", configured: 42, isBotLane: true })).toBe("bubble");
		// Workbench: dedicated value is invisible; global then flat default.
		expect(resolveMessageLayout({ botConfigured: "flat", configured: "bubble", isBotLane: false })).toBe("bubble");
		expect(resolveMessageLayout({ botConfigured: "bubble", isBotLane: false })).toBe("flat");
		expect(resolveMessageLayout({ isBotLane: false })).toBe("flat");
	});

	it("renders the bot-dedicated layout in a bot chat and ignores it in the workbench", async () => {
		const bot = await render({ id: "bot", name: "Kimi", ownerId: "kimi" }, false, {
			settings: { "chat.botMessageLayout": "flat", "chat.messageLayout": "bubble" },
		});
		expect(bot.html).toContain('data-message-layout="flat"');

		const coder = await render({ id: "coder" }, false, {
			settings: { "chat.botMessageLayout": "flat", "chat.messageLayout": "bubble" },
		});
		expect(coder.html).toContain('data-message-layout="bubble"');

		const botDefault = await render({ id: "bot", name: "Kimi", ownerId: "kimi" });
		expect(botDefault.html).toContain('data-message-layout="bubble"');
	});
});

describe("botChat wiring (all hosts share ChatView)", () => {
	it("bot and room lanes get the reaction button, workbench does not", async () => {
		const bot = await render({ id: "bot", name: "Kimi", ownerId: "kimi" });
		expect(bot.html).toContain("data-bot-reaction-button");

		const group = await render({ id: "group", name: "Room", ownerId: "room-1" });
		expect(group.html).toContain("data-bot-reaction-button");

		const coder = await render({ id: "coder" });
		expect(coder.html).not.toContain("data-bot-reaction-button");
	});

	it("bot lane hides fork/edit/retry/revert and keeps quote primary; workbench keeps them", async () => {
		// A settled reply (stopReason "stop"): mid-turn toolUse rows hide the
		// toolbar by design, so lane action rules are asserted on a final reply.
		const bot = await render({ id: "bot", name: "Kimi", ownerId: "kimi" }, false, { assistantStopReason: "stop" });
		const titles = bot.assistantActionTitles.join(" | ");
		expect(titles).toContain(t("settings.botReact"));
		expect(titles).toContain(t("settings.quoteReply"));
		expect(titles).not.toContain(t("settings.retry"));
		expect(titles).not.toContain(t("settings.editResend"));
		expect(titles).not.toContain(t("general.forkSessionMessage"));
		expect(titles).not.toContain(t("general.revertMessage"));

		const coder = await render({ id: "coder" }, false, { assistantStopReason: "stop" });
		const coderTitles = coder.assistantActionTitles.join(" | ");
		expect(coderTitles).toContain(t("settings.retry"));
		expect(coderTitles).toContain(t("general.forkSessionMessage"));
		expect(coderTitles).not.toContain(t("settings.botReact"));
	});

	it("bot rows show the timestamp outside the hover actions; workbench rows do not", async () => {
		const bot = await render({ id: "bot", name: "Kimi", ownerId: "kimi" });
		expect(bot.html).toContain("tr-bot-time");

		const coder = await render({ id: "coder" });
		expect(coder.html).not.toContain("tr-bot-time");
	});
});

describe("DM island capsule order flips with the viewing bot", () => {
	const dmRoom = {
		id: "dm-hagen-leo",
		name: "我 ↔ Leo",
		dm: true,
		memberIds: ["hagen", "leo"],
		members: [
			{ id: "hagen", name: "Hagen" },
			{ id: "leo", name: "Leo" },
		],
	};
	const peerBots = [
		{ id: "hagen", name: "Hagen" },
		{ id: "leo", name: "Leo" },
	];

	/** Mount ChatView on one session, then switch the store to the DM room
	 *  session in the SAME instance (the app's session-switch shape), and
	 *  read the island capsule order. `cold` mounts straight on the DM
	 *  session — the restore/search entry with no bot context. Since #W236
	 *  the island position carries the two-bot capsule alone: there is no
	 *  pill title to read, and the viewer flip shows only in segment order
	 *  (no 「我」 anywhere). */
	async function islandForEntry(entry: "hagen" | "leo" | "cold"): Promise<{ islandName: string; capsule: string[] }> {
		const roleFor = (sessionId: string): { id: string; name?: string; ownerId?: string } => {
			if (sessionId === "dm-session") return { id: "group", name: dmRoom.name, ownerId: dmRoom.id };
			const botId = sessionId === "leo-session" ? "leo" : "hagen";
			return { id: "bot", name: botId === "leo" ? "Leo" : "Hagen", ownerId: botId };
		};
		const rpc = {
			request: async (method: string, params?: Record<string, unknown>) => {
				if (method.startsWith("models.list")) return [];
				if (method === "session.list") {
					const sessionId = String(params?.sessionId ?? "");
					const role = roleFor(sessionId);
					return [
						{
							id: sessionId,
							agentRole: role,
							owner: role.ownerId ? { kind: "group", id: role.ownerId } : undefined,
						},
					];
				}
				if (method === "group.list") return [dmRoom];
				if (method === "bot.list") return peerBots;
				if (method === "bot.get") {
					const id = String(params?.id ?? "hagen");
					return { id, name: id === "leo" ? "Leo" : "Hagen" };
				}
				if (method === "settings.get") return {};
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		const view = (store: GuiSessionStore) => (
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
		const settle = async (): Promise<void> => {
			await act(async () => {
				for (let index = 0; index < 30; index++) await Bun.sleep(10);
			});
		};
		const stores: GuiSessionStore[] = [];
		try {
			if (entry === "cold") {
				const dmStore = new GuiSessionStore(
					"dm-session",
					{ entries: entriesWith(false), cursor: 0 },
					"C:/workspace",
				);
				stores.push(dmStore);
				await act(async () => root.render(view(dmStore)));
			} else {
				const botStore = new GuiSessionStore(
					entry === "leo" ? "leo-session" : "hagen-session",
					{ entries: entriesWith(false), cursor: 0 },
					"C:/workspace",
				);
				stores.push(botStore);
				await act(async () => root.render(view(botStore)));
				await settle();
				const dmStore = new GuiSessionStore(
					"dm-session",
					{ entries: entriesWith(false), cursor: 0 },
					"C:/workspace",
				);
				stores.push(dmStore);
				await act(async () => root.render(view(dmStore)));
			}
			await settle();
			return {
				islandName: host.querySelector(".gui-agent-island-name")?.textContent ?? "",
				capsule: [...host.querySelectorAll(".gui-bot-dm-capsule-name")].map(node => node.textContent ?? ""),
			};
		} finally {
			await act(async () => root.unmount());
			host.remove();
			for (const store of stores) store.dispose();
		}
	}

	it("from Hagen's chat the DM island capsule is viewer-first with no pill title", async () => {
		const seen = await islandForEntry("hagen");
		expect(seen.islandName).toBe("");
		expect(seen.capsule).toEqual(["Hagen", "Leo"]);
	});

	it("from Leo's chat the same room's capsule flips to Leo first", async () => {
		const seen = await islandForEntry("leo");
		expect(seen.islandName).toBe("");
		expect(seen.capsule).toEqual(["Leo", "Hagen"]);
	});

	it("cold entry (restore/search, no bot context) keeps storage order without flipping", async () => {
		const seen = await islandForEntry("cold");
		expect(seen.islandName).toBe("");
		expect(seen.capsule).toEqual(["Hagen", "Leo"]);
	});
});
