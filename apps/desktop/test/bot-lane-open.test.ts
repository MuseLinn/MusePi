import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	bootRestoreAction,
	botFirstRunVisible,
	botOwnerOfSession,
	confirmedDeletedLaneSessions,
	destinationForSelectedSession,
	EMPTY_SCENES,
	groupOwnerOfSession,
	hasPublishedSessionMeta,
	type InterfaceScenes,
	isDirectRoomSessionRole,
	isLaneRoleId,
	laneNameOf,
	laneOpenLeavesLane,
	recordInterfaceScene,
	resolveLandingScene,
	selectedSessionLaneKind,
	selectionLaneSync,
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

describe("botOwnerOfSession", () => {
	const bots = [{ id: "kimi", currentSessionId: "sess-kimi-cur", parts: ["sess-kimi-old"] }, { id: "marvin" }];

	it("finds the owner by current part", () => {
		expect(botOwnerOfSession(bots, "sess-kimi-cur")).toBe("kimi");
	});

	it("finds the owner by an archived part", () => {
		// The open chat may be any part, not only the current one (a part
		// switch archives the outgoing session into `parts`).
		expect(botOwnerOfSession(bots, "sess-kimi-old")).toBe("kimi");
	});

	it("answers null for a session no bot owns", () => {
		expect(botOwnerOfSession(bots, "sess-coder")).toBeNull();
		expect(botOwnerOfSession([], "sess-kimi-cur")).toBeNull();
	});
});

describe("bootRestoreAction", () => {
	it("restores a workbench session the list proves (unchanged behaviour)", () => {
		expect(bootRestoreAction({ inMeta: true, metaLoaded: true, botOwnerId: null, botListLoaded: false })).toBe(
			"restore",
		);
	});

	it("restores a bot session the workbench list cannot prove", () => {
		// The W285 regression: a bot chat persisted at quit is absent from
		// the workbench meta table, so the old check fell into the
		// "session deleted" branch, landed on the welcome page and erased
		// the persisted id. Bot-side ownership must restore it instead.
		expect(bootRestoreAction({ inMeta: false, metaLoaded: true, botOwnerId: "kimi", botListLoaded: true })).toBe(
			"restore-bot",
		);
	});

	it("clears the persisted id only when it exists nowhere", () => {
		// All lists loaded and none holds the id (deleted elsewhere):
		// forgetting it is the established semantics, kept.
		expect(
			bootRestoreAction({
				inMeta: false,
				metaLoaded: true,
				botOwnerId: null,
				botListLoaded: true,
				groupOwnerId: null,
				groupListLoaded: true,
			}),
		).toBe("clear");
	});

	it("restores a room session the other lists cannot prove", () => {
		// The W286 follow-up: a room timeline persisted at quit is in neither
		// the workbench meta table nor any bot's parts, so the two-source
		// check still erased it. Group-side ownership restores it (the
		// caller seeds the group role, landing the shell in the lane).
		expect(
			bootRestoreAction({
				inMeta: false,
				metaLoaded: true,
				botOwnerId: null,
				botListLoaded: true,
				groupOwnerId: "design",
				groupListLoaded: true,
			}),
		).toBe("restore-group");
	});

	it("waits until the group list has also answered before clearing", () => {
		// A room id read as absent because group.list had not landed yet is
		// the same false-clear as W285's, one lane over.
		expect(
			bootRestoreAction({
				inMeta: false,
				metaLoaded: true,
				botOwnerId: null,
				botListLoaded: true,
				groupOwnerId: null,
				groupListLoaded: false,
			}),
		).toBe("wait");
	});

	it("waits while either list is still in flight", () => {
		// Clearing on a half-loaded list is how a live bot id got erased:
		// no answer until both facts are known.
		expect(bootRestoreAction({ inMeta: false, metaLoaded: false, botOwnerId: null, botListLoaded: false })).toBe(
			"wait",
		);
		expect(bootRestoreAction({ inMeta: false, metaLoaded: true, botOwnerId: null, botListLoaded: false })).toBe(
			"wait",
		);
		expect(bootRestoreAction({ inMeta: false, metaLoaded: false, botOwnerId: "kimi", botListLoaded: true })).toBe(
			"wait",
		);
	});
});

describe("groupOwnerOfSession", () => {
	const groups = [
		{ id: "design", sessionId: "sess-room-cur", currentSessionId: "sess-room-cur", parts: ["sess-room-old"] },
		// A pre-parts room: no recorded pointer, only the resolved sessionId
		// the daemon's owner scan picked (group.list's `sessionId` field).
		{ id: "legacy", sessionId: "sess-room-legacy" },
		{ id: "empty-room", sessionId: null },
	];

	it("finds the owner by the resolved session pointer", () => {
		expect(groupOwnerOfSession(groups, "sess-room-cur")).toBe("design");
		expect(groupOwnerOfSession(groups, "sess-room-legacy")).toBe("legacy");
	});

	it("finds the owner by an archived part", () => {
		expect(groupOwnerOfSession(groups, "sess-room-old")).toBe("design");
	});

	it("answers null for a session no room owns", () => {
		expect(groupOwnerOfSession(groups, "sess-bot")).toBeNull();
		expect(groupOwnerOfSession([], "sess-room-cur")).toBeNull();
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

	it("reads a marker-only sessionMeta row as unpublished, never as a coder row", () => {
		// Regression (W431): the pause writers used to synthesize a `sessionMeta`
		// row for a session the list had not published. That row has no
		// `agentRole`, so `metaKnown` came out true, the lane read as `coder`,
		// and a freshly created bot chat jumped to the workbench welcome page
		// until the next `session.list` poll restored its role.
		const partialRow = { paused: true };
		expect(hasPublishedSessionMeta(partialRow)).toBe(false);
		expect(hasPublishedSessionMeta(undefined)).toBe(false);
		expect(hasPublishedSessionMeta(null)).toBe(false);
		const kind = selectedSessionLaneKind({
			selectedId: "new-bot-session",
			roleId: (partialRow as { agentRole?: { id: string } }).agentRole?.id,
			metaKnown: hasPublishedSessionMeta(partialRow),
			seedRoleId: "bot",
		});
		expect(kind).toBe("lane");
		// Staying in the bot lane is the point: a "coder" reading would have
		// cleared the destination to null (workbench welcome).
		expect(destinationForSelectedSession({ kind, destinationId: "bot", laneRegistered: true, blocked: false })).toBe(
			undefined,
		);
		expect(destinationForSelectedSession({ kind, destinationId: null, laneRegistered: true, blocked: false })).toBe(
			"bot",
		);
		// A real session.list row carries the role and stays authoritative.
		expect(hasPublishedSessionMeta({ agentRole: { id: "coder" } })).toBe(true);
		expect(hasPublishedSessionMeta({ agentRole: { id: "bot", name: "Bot" } })).toBe(true);
	});

	it("decides the lane only from published rows and never fabricates a pause row", () => {
		// Wiring check (same shape as the commitSelection pin above): both lane
		// decisions gate on a published row, and the two pause writers decorate
		// an existing row instead of inserting a role-less one.
		const app = fs.readFileSync(path.join(import.meta.dir, "../src/app.tsx"), "utf8");
		expect(app).toContain("metaKnown: hasPublishedSessionMeta(selectedSessionMeta)");
		expect(app).toContain("metaKnown: hasPublishedSessionMeta(pickedMeta)");
		expect(app).not.toContain("const row = prev.get(sessionId) ?? {};");
		expect(app).not.toContain("const row = next.get(id) ?? {};");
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

	it("decides seed and destination synchronously at selection time (W301)", () => {
		// The click is the moment both facts are known where they are known
		// at all: the shell's published row carries the lane role, and an
		// opener's seed carries it before the row lands. Taking both HERE —
		// in the same batch as the selection — is what keeps the first
		// painted frame off the workbench; the effect-side sync alone
		// paints one home frame first.
		const laneMeta = { id: "bot", name: "Kimi", ownerId: "kimi" };
		expect(
			selectionLaneSync({
				metaKnown: true,
				metaRole: laneMeta,
				destinationId: null,
				laneRegistered: true,
				blocked: false,
			}),
		).toEqual({ seedRole: laneMeta, destination: "bot" });
		// Already on the lane: no destination move, but the seed still
		// stands so the chat's first frame reads the lane.
		expect(
			selectionLaneSync({
				metaKnown: true,
				metaRole: laneMeta,
				destinationId: "bot",
				laneRegistered: true,
				blocked: false,
			}).destination,
		).toBeUndefined();
		// A seeded opener (no row yet): destination follows the seed; the
		// entry already seeded, so no seed comes back.
		expect(
			selectionLaneSync({
				metaKnown: false,
				seedRoleId: "group",
				destinationId: null,
				laneRegistered: true,
				blocked: false,
			}),
		).toEqual({ destination: "bot" });
		// Nothing known yet: leave both alone (the row/effect sync decides
		// later) rather than guessing the shell onto an interface.
		expect(
			selectionLaneSync({
				metaKnown: false,
				destinationId: "bot",
				laneRegistered: true,
				blocked: false,
			}),
		).toEqual({});
		// A known coder row hands the shell back synchronously and never
		// seeds (the coder fallback is correct for it by construction).
		const coderSync = selectionLaneSync({
			metaKnown: true,
			metaRole: { id: "coder" },
			destinationId: "bot",
			laneRegistered: true,
			blocked: false,
		});
		expect(coderSync.seedRole).toBeUndefined();
		expect(coderSync.destination).toBeNull();
		// Blocked (settings/page owns the shell): the destination wait is
		// deferred to the effect sync, but the seed is still taken — the
		// chat surface reads it whatever owns the frame around it.
		const blockedSync = selectionLaneSync({
			metaKnown: true,
			metaRole: laneMeta,
			destinationId: null,
			laneRegistered: true,
			blocked: true,
		});
		expect(blockedSync.seedRole).toEqual(laneMeta);
		expect(blockedSync.destination).toBeUndefined();
	});

	it("wires the sync into commitSelection, before the selection commits (W301)", () => {
		// The pure decision above only prevents the flash if the pick
		// applies it in the same batch — after the paint is the defect.
		// Pin the wiring and its order inside the scheduler's select hook:
		// decision first, then the selected id.
		const app = fs.readFileSync(path.join(import.meta.dir, "../src/app.tsx"), "utf8");
		const start = app.indexOf("const commitSelection");
		const end = app.indexOf("const doOpenSession", start);
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		const body = app.slice(start, end);
		const syncAt = body.indexOf("selectionLaneSync(");
		const commitAt = body.indexOf("setSelectedId(sessionId)");
		expect(syncAt).toBeGreaterThan(-1);
		expect(commitAt).toBeGreaterThan(syncAt);
		expect(body).toContain("seedAgentRole(sessionId, laneSync.seedRole)");
		expect(body).toContain("setContributedDestinationId(laneSync.destination)");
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
		// W447: a two-bot DM room (group lane + dm flag) is filtered from the
		// bot-lane tab strip; plain group rooms and bots stay.
		expect(isDirectRoomSessionRole({ id: "group", dm: true })).toBe(true);
		expect(isDirectRoomSessionRole({ id: "group" })).toBe(false);
		expect(isDirectRoomSessionRole({ id: "bot", dm: true })).toBe(false);
		expect(isDirectRoomSessionRole(undefined)).toBe(false);
	});

	it("the bot-lane tab derivation filters DM roles through isDirectRoomSessionRole (W447)", () => {
		const app = fs.readFileSync(path.join(import.meta.dir, "../src/app.tsx"), "utf8");
		const start = app.indexOf('if (contributedDestinationId === "bot")');
		const end = app.indexOf("const rows: SessionTabRow[] = []", start);
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		const block = app.slice(start, end);
		expect(block).toContain("isLaneRoleId(role?.id)");
		expect(block).toContain("isDirectRoomSessionRole(role)");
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
	it("clears the bot lane latch when an open is abandoned", () => {
		// A stale persisted bot/group session that fails to restore cleared
		// selectedId but left the lane latched: the app launched into the bot
		// lane with only the landing ("pick a bot") and no conversation. The
		// abandon path must release the lane, not leave a selected-looking shell.
		const app = fs.readFileSync(path.join(import.meta.dir, "../src/app.tsx"), "utf8");
		const start = app.indexOf("const abandonSession = useCallback");
		const end = app.indexOf("const commitSelection", start);
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		expect(app.slice(start, end)).toContain(
			'setContributedDestinationId(current => (current === "bot" ? null : current))',
		);
	});
});

describe("confirmedDeletedLaneSessions", () => {
	const botRow = (ownerId: string): { agentRole: { id: string; ownerId: string } } => ({
		agentRole: { id: "bot", ownerId },
	});
	const groupRow = (ownerId: string): { agentRole: { id: string; ownerId: string } } => ({
		agentRole: { id: "group", ownerId },
	});

	it("confirms a missing bot/group session only when its owner is absent from a fresh roster", () => {
		const missing: Array<readonly [string, { agentRole: { id: string; ownerId: string } }]> = [
			["sess-bob", botRow("bob")],
			["sess-alice", botRow("alice")],
			["sess-room", groupRow("design")],
			["sess-room-live", groupRow("ops")],
			["sess-coder", { agentRole: { id: "coder", ownerId: "" } }],
		];
		expect(
			confirmedDeletedLaneSessions({
				missing,
				botIds: new Set(["alice"]),
				groupIds: new Set(["ops"]),
			}),
		).toEqual(["sess-bob", "sess-room"]);
	});

	it("does not close an edited bot chat when the session list is transiently missing its row", () => {
		// The avatar/settings save case: bots.changed fires, a racing session
		// refresh omits the live session for one tick, but the bot still exists.
		expect(
			confirmedDeletedLaneSessions({
				missing: [["sess-alice", botRow("alice")]],
				botIds: new Set(["alice"]),
				groupIds: new Set(),
			}),
		).toEqual([]);
	});

	it("stays conservative when a roster read failed (null): no confirmation, no close", () => {
		expect(
			confirmedDeletedLaneSessions({
				missing: [
					["sess-alice", botRow("alice")],
					["sess-room", groupRow("design")],
				],
				botIds: null,
				groupIds: null,
			}),
		).toEqual([]);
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
