import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import {
	botFirstRunVisible,
	botLaneHidesRail,
	destinationForSelectedSession,
	EMPTY_SCENES,
	type InterfaceScenes,
	isLaneRoleId,
	laneNameOf,
	laneOpenLeavesLane,
	recordInterfaceScene,
	resolveLandingScene,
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

describe("botLaneHidesRail", () => {
	it("folds the rail while the bot destination is active", () => {
		// Bot mode owns the whole left edge; the lane panel's own back
		// action (not the rail) is the way back to 会话.
		expect(botLaneHidesRail({ destinationId: "bot", settingsActive: false })).toBe(true);
	});

	it("exempts the settings shell", () => {
		// Settings reuses the workspace layout with the rail standing; folding
		// it there would strand the account/settings entries.
		expect(botLaneHidesRail({ destinationId: "bot", settingsActive: true })).toBe(false);
	});

	it("keeps the rail on every other destination", () => {
		expect(botLaneHidesRail({ destinationId: null, settingsActive: false })).toBe(false);
		expect(botLaneHidesRail({ destinationId: "scheduled", settingsActive: false })).toBe(false);
		expect(botLaneHidesRail({ destinationId: "pages", settingsActive: false })).toBe(false);
	});
});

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

	it("reads a seeded lane before the row lands, and the row wins once known", () => {
		// The opener that minted the session knows its lane synchronously
		// (seedAgentRole); the shell must not wait for the list row to
		// learn it — that wait is the workbench flash on a bot open.
		expect(
			selectedSessionLaneKind({ selectedId: "s1", roleId: undefined, metaKnown: false, seedRoleId: "bot" }),
		).toBe("lane");
		expect(
			selectedSessionLaneKind({ selectedId: "s1", roleId: undefined, metaKnown: false, seedRoleId: "group" }),
		).toBe("lane");
		expect(
			selectedSessionLaneKind({ selectedId: "s1", roleId: undefined, metaKnown: false, seedRoleId: "coder" }),
		).toBe("unknown");
		// The published row is authoritative over the seed.
		expect(selectedSessionLaneKind({ selectedId: "s1", roleId: "coder", metaKnown: true, seedRoleId: "bot" })).toBe(
			"coder",
		);
	});

	it("syncs a lane chat opened from anywhere into the bot interface", () => {
		const base = { kind: "lane" as const, destinationId: null, laneRegistered: true, blocked: false };
		expect(destinationForSelectedSession(base)).toBe("bot");
		expect(destinationForSelectedSession({ ...base, destinationId: "bot" })).toBeUndefined();
	});

	it("hands a coder chat back to the workbench", () => {
		const base = { kind: "coder" as const, destinationId: "bot", laneRegistered: true, blocked: false };
		expect(destinationForSelectedSession(base) === null).toBe(true);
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

	it("records each interface's scene without touching the other's", () => {
		// A coder pick rewrites only the coder scene.
		const afterCoder = recordInterfaceScene(EMPTY_SCENES, { kind: "coder", selectedId: "c1", destinationId: null });
		expect(afterCoder.coder).toEqual({ kind: "session", id: "c1" });
		expect(afterCoder.lane).toEqual({ kind: "empty" });
		// A lane pick rewrites only the lane scene; the coder scene survives
		// the trip, so going home restores c1 — not the newest coder chat.
		const afterLane = recordInterfaceScene(afterCoder, { kind: "lane", selectedId: "b1", destinationId: "bot" });
		expect(afterLane.lane).toEqual({ kind: "session", id: "b1" });
		expect(afterLane.coder).toEqual({ kind: "session", id: "c1" });
		// A newer coder pick replaces the remembered one.
		const afterCoder2 = recordInterfaceScene(afterLane, { kind: "coder", selectedId: "c2", destinationId: null });
		expect(afterCoder2.coder).toEqual({ kind: "session", id: "c2" });
		expect(afterCoder2.lane).toEqual({ kind: "session", id: "b1" });
	});

	it("empties only the current interface's scene when the selection clears", () => {
		const scenes: InterfaceScenes = {
			coder: { kind: "session", id: "c1" },
			lane: { kind: "session", id: "b1" },
		};
		// New task in the workbench: welcome there, lane memory intact.
		const workbenchCleared = recordInterfaceScene(scenes, { kind: "unknown", selectedId: null, destinationId: null });
		expect(workbenchCleared.coder).toEqual({ kind: "empty" });
		expect(workbenchCleared.lane).toEqual({ kind: "session", id: "b1" });
		// Lane-local clear (entering the lane on its landing): the mirror.
		const laneCleared = recordInterfaceScene(scenes, { kind: "unknown", selectedId: null, destinationId: "bot" });
		expect(laneCleared.lane).toEqual({ kind: "empty" });
		expect(laneCleared.coder).toEqual({ kind: "session", id: "c1" });
		// Unknown kind with a selection records nothing yet.
		expect(recordInterfaceScene(scenes, { kind: "unknown", selectedId: "c9", destinationId: null })).toBe(scenes);
	});

	it("lands on the remembered scene, falling back to empty when it was deleted", () => {
		const exists = (id: string) => id !== "gone";
		expect(resolveLandingScene({ kind: "session", id: "c1" }, exists)).toEqual({ kind: "session", id: "c1" });
		expect(resolveLandingScene({ kind: "session", id: "gone" }, exists)).toEqual({ kind: "empty" });
		expect(resolveLandingScene({ kind: "empty" }, exists)).toEqual({ kind: "empty" });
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
		expect(laneNameOf({ agentRole: { id: "bot", name: "   " } }) === null).toBe(true);
		expect(laneNameOf({ agentRole: { id: "bot" } }) === null).toBe(true);
	});

	it("never names a non-bot row from its role", () => {
		// A coder / subagent / advisor row's label is the session title, not the
		// lane's agent name; inventing one here would rename real sessions.
		expect(laneNameOf({ agentRole: { id: "coder", name: "助手" } }) === null).toBe(true);
		expect(laneNameOf({ agentRole: { id: "subagent", name: "sonic" } }) === null).toBe(true);
		expect(laneNameOf({}) === null).toBe(true);
		expect(laneNameOf(undefined) === null).toBe(true);
	});
});
