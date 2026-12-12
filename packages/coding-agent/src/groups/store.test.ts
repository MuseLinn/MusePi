import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	adminsOf,
	type GroupIdentity,
	goalRunAfterWrite,
	groupWorkspaceDir,
	listGroups,
	mutateGroupTasks,
	readGroup,
	responderOf,
	setGroupCurrentPart,
	writeGroup,
} from "./store";

function tempAgentDir(): string {
	return mkdtempSync(join(tmpdir(), "groups-"));
}

const room = (overrides: Partial<GroupIdentity> = {}): GroupIdentity => ({
	id: "design",
	name: "Design",
	memberIds: ["hagen", "ruanqing"],
	...overrides,
});

describe("group timeline parts", () => {
	it("archives the outgoing part once and points current at the new session", () => {
		const agentDir = tempAgentDir();
		writeGroup(room({ bulletin: "keep me" }), agentDir);
		setGroupCurrentPart("design", null, "s1", agentDir);
		let stored = readGroup("design", agentDir);
		expect(stored?.currentSessionId).toBe("s1");
		expect(stored?.parts).toBeUndefined();
		expect(stored?.bulletin).toBe("keep me");

		setGroupCurrentPart("design", "s1", "s2", agentDir);
		setGroupCurrentPart("design", "s1", "s3", agentDir); // retry: no duplicate archive row
		stored = readGroup("design", agentDir);
		expect(stored?.currentSessionId).toBe("s3");
		expect(stored?.parts).toEqual(["s1"]);
	});

	it("a whole-replace write that carries parts through keeps them", () => {
		const agentDir = tempAgentDir();
		writeGroup(room(), agentDir);
		setGroupCurrentPart("design", null, "s1", agentDir);
		setGroupCurrentPart("design", "s1", "s2", agentDir);
		const current = readGroup("design", agentDir)!;
		writeGroup({ ...current, name: "Design II" }, agentDir);
		const stored = readGroup("design", agentDir);
		expect(stored?.name).toBe("Design II");
		expect(stored?.currentSessionId).toBe("s2");
		expect(stored?.parts).toEqual(["s1"]);
	});
});

describe("group store", () => {
	it("round-trips a room through its own directory", () => {
		const agentDir = tempAgentDir();
		writeGroup(room({ bulletin: "只在工作日回", pinned: true, hidden: true }), agentDir);
		// Display fields survive the write; `picked` only keeps real values, so a
		// missing field reads back absent rather than as a default.
		expect(readGroup("design", agentDir)).toEqual({
			id: "design",
			name: "Design",
			memberIds: ["hagen", "ruanqing"],
			bulletin: "只在工作日回",
			pinned: true,
			hidden: true,
		});
	});

	it("round-trips admins, and resolves them to members only", () => {
		const agentDir = tempAgentDir();
		writeGroup(room({ adminIds: ["ruanqing"] }), agentDir);
		expect(readGroup("design", agentDir)?.adminIds).toEqual(["ruanqing"]);
		// No stored list: the first member administers, so a pre-admin room
		// still has exactly one accountable owner.
		expect(adminsOf(room())).toEqual(["hagen"]);
		// A stored name that left the room stops administering.
		expect(adminsOf(room({ adminIds: ["ghost", "ruanqing", "ruanqing"] }))).toEqual(["ruanqing"]);
		expect(adminsOf(room({ adminIds: ["ghost"] }))).toEqual(["hagen"]);
	});

	it("round-trips the room goal and drops a malformed one without losing the room", () => {
		const agentDir = tempAgentDir();
		writeGroup(
			room({ goal: { objective: "发布 0.8.0", status: "paused", byBotId: "hagen", updatedAt: 42 } }),
			agentDir,
		);
		expect(readGroup("design", agentDir)?.goal).toEqual({
			objective: "发布 0.8.0",
			status: "paused",
			byBotId: "hagen",
			updatedAt: 42,
		});
		writeGroup(room({ goal: { objective: "  ", status: "bogus" as never, updatedAt: 1 } }), agentDir);
		// An unusable goal reads back absent; the room itself survives.
		expect(readGroup("design", agentDir)?.goal).toBeUndefined();
		expect(readGroup("design", agentDir)?.name).toBe("Design");
	});

	it("refuses a room without members, and one whose id could escape its directory", () => {
		const agentDir = tempAgentDir();
		// A room is a set of bots: zero members is not an empty room, it is a
		// broken one — `responderOf` would have nobody to fall back to.
		writeGroup({ id: "empty", name: "Empty", memberIds: [] }, agentDir);
		expect(readGroup("empty", agentDir)).toBeNull();
		expect(() => writeGroup({ id: "../escape", name: "Escape", memberIds: ["a"] }, agentDir)).toThrow(
			/Invalid group id/,
		);
	});

	it("lists only readable rooms, skipping loose files", () => {
		const agentDir = tempAgentDir();
		writeGroup(room({ id: "b", name: "B" }), agentDir);
		writeGroup(room({ id: "a", name: "A" }), agentDir);
		expect(listGroups(agentDir).map(group => group.id)).toEqual(["a", "b"]);
	});

	it("gives a room its own workspace outside any member's folder", () => {
		const agentDir = tempAgentDir();
		// The shared timeline must not live inside one member's identity, which
		// is what a `bots/<id>` path would do.
		const dir = groupWorkspaceDir("design", agentDir);
		expect(dir).toBe(join(agentDir, "workspace", "design"));
	});
});

describe("responderOf", () => {
	it("falls back to the first member when nothing was chosen", () => {
		expect(responderOf(room())).toEqual({ kind: "member", botId: "hagen" });
	});

	it("keeps a responder that points at a member", () => {
		expect(responderOf(room({ responder: { kind: "member", botId: "ruanqing" } }))).toEqual({
			kind: "member",
			botId: "ruanqing",
		});
	});

	it("repairs a responder that points outside the room", () => {
		// A member removed after the room was written would otherwise leave a
		// responder nobody answers, so the pointer is re-resolved on read.
		expect(responderOf(room({ responder: { kind: "member", botId: "gone" } }))).toEqual({
			kind: "member",
			botId: "hagen",
		});
		expect(responderOf(room({ responder: { kind: "auto", fallbackBotId: "gone" } }))).toEqual({
			kind: "auto",
			fallbackBotId: "hagen",
		});
	});

	it("leaves the kind alone when it has no target", () => {
		expect(responderOf(room({ responder: { kind: "everyone" } }))).toEqual({ kind: "everyone" });
		expect(responderOf(room({ responder: { kind: "mentions" } }))).toEqual({ kind: "mentions" });
	});
});

describe("a room's shared to-do list", () => {
	it("round-trips items and keeps their written order", () => {
		const agentDir = tempAgentDir();
		writeGroup(
			room({
				todos: [
					{ id: "t1", text: "整理 r15 的改动", createdAt: 1 },
					{ id: "t2", text: "回复 Hagen", done: true, createdAt: 2 },
				],
			}),
			agentDir,
		);
		// Written order is preserved: sorting completed items last is the
		// panel's decision, and reordering on disk would move a row the person
		// is about to click.
		expect(readGroup("design", agentDir)?.todos).toEqual([
			{ id: "t1", text: "整理 r15 的改动", createdAt: 1 },
			{ id: "t2", text: "回复 Hagen", done: true, createdAt: 2 },
		]);
	});

	it("drops a malformed item without losing the room", () => {
		const agentDir = tempAgentDir();
		// Write a room file whose to-do list has one good item and several
		// shapes that are not items. Losing the room because of one bad row is
		// far worse than losing the row.
		mkdirSync(join(agentDir, "groups", "design"), { recursive: true });
		writeFileSync(
			join(agentDir, "groups", "design", "group.json"),
			JSON.stringify({
				id: "design",
				name: "Design",
				memberIds: ["hagen"],
				todos: [{ id: "ok", text: "kept", createdAt: 3 }, { id: "no-text" }, { text: "no id" }, null, "string"],
			}),
		);
		expect(readGroup("design", agentDir)?.todos).toEqual([{ id: "ok", text: "kept", createdAt: 3 }]);
	});
});

describe("goalRunAfterWrite + hold", () => {
	const goal = (status: "active" | "paused" | "done", objective = "上线"): GroupIdentity["goal"] => ({
		objective,
		status,
		updatedAt: 1,
	});

	it("starts a run for a new active goal, coordinated by the first admin", () => {
		const next = goalRunAfterWrite(room({ goal: goal("active"), adminIds: ["ruanqing"] }), 100);
		expect(next.goalRun).toMatchObject({
			status: "working",
			coordinatorBotId: "ruanqing",
			turnCount: 0,
			objective: "上线",
		});
		// No admins stored: the first member coordinates.
		const fallback = goalRunAfterWrite(room({ goal: goal("active") }), 100);
		expect(fallback.goalRun?.coordinatorBotId).toBe("hagen");
	});

	it("pauses, resumes and closes the run with the goal; a new objective restarts it", () => {
		const running = goalRunAfterWrite(room({ goal: goal("active") }), 100);
		const paused = goalRunAfterWrite({ ...running, goal: goal("paused") }, 200);
		expect(paused.goalRun?.status).toBe("paused");
		const resumed = goalRunAfterWrite({ ...paused, goal: goal("active") }, 300);
		expect(resumed.goalRun).toMatchObject({ status: "working", turnCount: 0 });
		const done = goalRunAfterWrite({ ...resumed, goal: goal("done") }, 400);
		expect(done.goalRun?.status).toBe("done");
		// Same objective re-activated after done starts a FRESH run (turnCount resets).
		const restarted = goalRunAfterWrite({ ...done, goal: goal("active") }, 500);
		expect(restarted.goalRun).toMatchObject({ status: "working", turnCount: 0 });
		// A different objective replaces the run wholesale.
		const replaced = goalRunAfterWrite({ ...restarted, goal: goal("active", "改版") }, 600);
		expect(replaced.goalRun).toMatchObject({ objective: "改版", turnCount: 0 });
		// Unchanged active goal: same record back (callers skip the rewrite).
		const same = goalRunAfterWrite(restarted, 700);
		expect(same).toBe(restarted);
	});

	it("round-trips hold and goalRun through the record, and drops a malformed run", () => {
		const agentDir = tempAgentDir();
		writeGroup(
			room({
				hold: true,
				goal: goal("active"),
				goalRun: {
					status: "working",
					coordinatorBotId: "hagen",
					objective: "上线",
					turnCount: 3,
					maxTurns: 20,
					updatedAt: 9,
				},
			}),
			agentDir,
		);
		const read = readGroup("design", agentDir);
		expect(read?.hold).toBe(true);
		expect(read?.goalRun).toMatchObject({ turnCount: 3, status: "working" });
		mkdirSync(join(agentDir, "groups", "design"), { recursive: true });
		writeFileSync(
			join(agentDir, "groups", "design", "group.json"),
			JSON.stringify({ id: "design", name: "Design", memberIds: ["hagen"], goalRun: { junk: 1 } }),
		);
		expect(readGroup("design", agentDir)?.goalRun).toBeUndefined();
		expect(readGroup("design", agentDir)?.name).toBe("Design");
	});
});

describe("a room's task board", () => {
	it("adds, updates progress/status, reassigns and removes", () => {
		const added = mutateGroupTasks([], "add", { title: "做海报", botId: "writer", byBotId: "chief" }, 100);
		expect(added).toHaveLength(1);
		expect(added[0]).toMatchObject({ title: "做海报", botId: "writer", status: "open", byBotId: "chief" });
		const id = added[0]!.id;

		const doing = mutateGroupTasks(added, "update", { taskId: id, status: "doing", progress: "初稿" }, 200);
		expect(doing[0]).toMatchObject({ status: "doing", progress: "初稿", updatedAt: 200 });
		const cleared = mutateGroupTasks(doing, "update", { taskId: id, progress: "  " }, 300);
		expect(cleared[0]?.progress).toBeUndefined();
		const reassigned = mutateGroupTasks(cleared, "update", { taskId: id, botId: "chief" }, 400);
		expect(reassigned[0]?.botId).toBe("chief");
		const unassigned = mutateGroupTasks(reassigned, "update", { taskId: id, botId: "" }, 500);
		expect(unassigned[0]?.botId).toBeUndefined();
		expect(mutateGroupTasks(unassigned, "remove", { taskId: id }, 600)).toEqual([]);
	});

	it("refuses blanks, unknown tasks and bad statuses", () => {
		expect(() => mutateGroupTasks([], "add", { title: "  " })).toThrow(/title required/);
		expect(() => mutateGroupTasks([], "update", { taskId: "nope", status: "doing" })).toThrow(/no task/);
		const added = mutateGroupTasks([], "add", { title: "x" }, 100);
		expect(() => mutateGroupTasks(added, "update", { taskId: added[0]!.id, status: "maybe" })).toThrow(
			/status must be/,
		);
		expect(() => mutateGroupTasks(added, "frobnicate", {})).toThrow(/action must be/);
	});

	it("round-trips through the record (the upsert carry)", () => {
		const agentDir = tempAgentDir();
		const tasks = mutateGroupTasks([], "add", { title: "做海报", botId: "hagen" }, 100);
		writeGroup(room({ tasks }), agentDir);
		expect(readGroup("design", agentDir)?.tasks).toEqual(tasks);
	});
});
