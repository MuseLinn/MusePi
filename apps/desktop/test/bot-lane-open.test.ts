import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import {
	botFirstRunVisible,
	destinationForSelectedSession,
	isLaneRoleId,
	laneNameOf,
	laneOpenLeavesLane,
	latestCoderSessionId,
	selectedSessionLaneKind,
	tabEligibleForRole,
} from "../src/lib/bot-lane-open";

/**
 * Opening a bot must not leave the bot lane.
 *
 * Every case here is a user-visible regression from 0.8.0, and each one is a
 * decision the shell used to make inline in `app.tsx` where no test could see
 * it:
 *
 *  - clicking a bot cleared the destination, so the rail, header, capsule and
 *    right pane all became the workbench's;
 *  - the lane's first-run page keyed on the open session, so a populated lane
 *    with no chat open said "还没有 bot";
 *  - a named bot chat fell back to the tree label, which excludes bot rows, and
 *    read as 未命名会话.
 */

describe("laneOpenLeavesLane", () => {
	it("keeps a lane that owns its conversations", () => {
		// The bot lane shows the chat in its own column; clearing the
		// destination here is what detached a bot chat from its lane.
		expect(laneOpenLeavesLane([{ id: "bot", keepsLane: true }], "bot")).toBe(false);
	});

	it("leaves a destination that is only a place", () => {
		// A page listing sessions is not a conversation surface: the chat
		// replaces it, exactly as a sidebar row does.
		expect(laneOpenLeavesLane([{ id: "session-manager" }], "session-manager")).toBe(true);
	});

	it("leaves when no destination is active", () => {
		expect(laneOpenLeavesLane([{ id: "bot", keepsLane: true }], null)).toBe(true);
	});

	it("leaves when the active id is not a known destination", () => {
		// A plugin that was disabled leaves its id latched; the next open must
		// still behave like the workbench path.
		expect(laneOpenLeavesLane([{ id: "bot", keepsLane: true }], "gone")).toBe(true);
	});

	it("reads the ACTIVE destination's declaration, not any declaration", () => {
		const destinations = [{ id: "bot", keepsLane: true }, { id: "pages" }];
		expect(laneOpenLeavesLane(destinations, "bot")).toBe(false);
		expect(laneOpenLeavesLane(destinations, "pages")).toBe(true);
	});
});

describe("botFirstRunVisible", () => {
	it("shows only on the bot lane with no chat and zero bots", () => {
		expect(botFirstRunVisible({ destinationId: "bot", selectedId: null, botCount: 0 })).toBe(true);
	});

	it("stays away once a bot exists, even with no chat open", () => {
		// The 0.8.0 lie: a populated lane with no open session claimed no bots.
		expect(botFirstRunVisible({ destinationId: "bot", selectedId: null, botCount: 3 })).toBe(false);
	});

	it("stays away once a chat is open", () => {
		expect(botFirstRunVisible({ destinationId: "bot", selectedId: "session-1", botCount: 0 })).toBe(false);
	});

	it("stays away before the list has been read", () => {
		// An unread list is not evidence of an empty lane; flashing the page
		// while `bot.list` is in flight is the same wrong claim, earlier.
		expect(botFirstRunVisible({ destinationId: "bot", selectedId: null, botCount: null })).toBe(false);
	});

	it("stays away on any other destination", () => {
		expect(botFirstRunVisible({ destinationId: "home", selectedId: null, botCount: 0 })).toBe(false);
		expect(botFirstRunVisible({ destinationId: null, selectedId: null, botCount: 0 })).toBe(false);
	});
});

describe("interface follows the conversation", () => {
	it("reads the lane from the selected row, and stays unknown until it is known", () => {
		expect(selectedSessionLaneKind({ selectedId: "s1", roleId: "bot", metaKnown: true })).toBe("lane");
		expect(selectedSessionLaneKind({ selectedId: "s1", roleId: "group", metaKnown: true })).toBe("lane");
		expect(selectedSessionLaneKind({ selectedId: "s1", roleId: undefined, metaKnown: true })).toBe("coder");
		expect(selectedSessionLaneKind({ selectedId: "s1", roleId: "coder", metaKnown: true })).toBe("coder");
		// Cold start / a pick whose row has not published yet: guessing here
		// would bounce the shell to the wrong interface.
		expect(selectedSessionLaneKind({ selectedId: "s1", roleId: "bot", metaKnown: false })).toBe("unknown");
		expect(selectedSessionLaneKind({ selectedId: null, roleId: undefined, metaKnown: false })).toBe("unknown");
	});

	it("syncs a lane chat opened from anywhere into the bot interface", () => {
		const base = { kind: "lane" as const, destinationId: null, laneRegistered: true, blocked: false };
		expect(destinationForSelectedSession(base)).toBe("bot");
		expect(destinationForSelectedSession({ ...base, destinationId: "bot" })).toBeUndefined();
	});

	it("hands a coder chat back to the workbench", () => {
		const base = { kind: "coder" as const, destinationId: "bot", laneRegistered: true, blocked: false };
		expect(destinationForSelectedSession(base)).toBeNull();
		expect(destinationForSelectedSession({ ...base, destinationId: null })).toBeUndefined();
	});

	it("never syncs while settings or a page owns the shell, or without the lane", () => {
		expect(
			destinationForSelectedSession({
				kind: "lane",
				destinationId: null,
				laneRegistered: true,
				blocked: true,
			}),
		).toBeUndefined();
		expect(
			destinationForSelectedSession({
				kind: "lane",
				destinationId: null,
				laneRegistered: false,
				blocked: false,
			}),
		).toBeUndefined();
		expect(
			destinationForSelectedSession({
				kind: "unknown",
				destinationId: "bot",
				laneRegistered: true,
				blocked: false,
			}),
		).toBeUndefined();
	});

	it("keeps lane chats out of the header tabs", () => {
		expect(isLaneRoleId("bot")).toBe(true);
		expect(isLaneRoleId("group")).toBe(true);
		expect(isLaneRoleId("coder")).toBe(false);
		expect(isLaneRoleId(undefined)).toBe(false);
		expect(tabEligibleForRole("bot")).toBe(false);
		expect(tabEligibleForRole("group")).toBe(false);
		expect(tabEligibleForRole("coder")).toBe(true);
		expect(tabEligibleForRole(undefined)).toBe(true);
	});

	it("lands 首页 on the latest coder chat, skipping lane and inspection rows", () => {
		const rows = [
			{ id: "bot-1", roleId: "bot", updatedAt: "2026-12-12T10:00:00Z" },
			{ id: "sub-1", updatedAt: "2026-12-12T11:00:00Z", subagent: true },
			{ id: "adv-1", updatedAt: "2026-12-12T11:30:00Z", advisor: true },
			{ id: "coder-old", updatedAt: "2026-12-11T09:00:00Z" },
			{ id: "coder-new", timestamp: "2026-12-12T09:00:00Z" },
		];
		expect(latestCoderSessionId(rows)).toBe("coder-new");
		expect(latestCoderSessionId(rows, "coder-new")).toBe("coder-old");
		expect(latestCoderSessionId([{ id: "bot-1", roleId: "group" }])).toBeNull();
		expect(latestCoderSessionId([])).toBeNull();
	});
});

describe("laneNameOf", () => {
	it("names a bot chat from its lane row", () => {
		// The tree excludes bot rows, so this is the only label a fresh bot
		// chat has before it speaks.
		expect(laneNameOf({ agentRole: { id: "bot", name: "Hagen" } })).toBe("Hagen");
	});

	it("trims and rejects a blank name", () => {
		expect(laneNameOf({ agentRole: { id: "bot", name: "  Hagen  " } })).toBe("Hagen");
		expect(laneNameOf({ agentRole: { id: "bot", name: "   " } })).toBeNull();
		expect(laneNameOf({ agentRole: { id: "bot" } })).toBeNull();
	});

	it("never names a non-bot row from its role", () => {
		// A coder / subagent / advisor row's label is the session title, not the
		// lane's agent name; inventing one here would rename real sessions.
		expect(laneNameOf({ agentRole: { id: "coder", name: "助手" } })).toBeNull();
		expect(laneNameOf({ agentRole: { id: "subagent", name: "sonic" } })).toBeNull();
		expect(laneNameOf({})).toBeNull();
		expect(laneNameOf(undefined)).toBeNull();
	});
});
