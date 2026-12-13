import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import type { GroupSnapshot } from "../src/lib/notification-groups";
import {
	groupTransitions,
	learningIsNew,
	startTeamActivityWatcher,
	type WorkSnapshot,
	workFingerprint,
	workTransition,
} from "../src/lib/team-notifications";

/**
 * The team watcher raises centre notes only for transitions (the seed poll
 * is silent), one per learning proposal and per work settle/question. The
 * dispatch sink is injected here so the assertions read the notes, not the
 * toast stack.
 */

function work(over: Partial<WorkSnapshot>): WorkSnapshot {
	return {
		id: "w1",
		status: "running",
		task: "做海报",
		updatedAt: 100,
		...over,
	};
}

describe("workTransition", () => {
	it("stays silent before the seed and on no-change", () => {
		expect(workTransition(undefined, work({ status: "done" }), false) === null).toBe(true);
		expect(workTransition(work({}), work({}), true) === null).toBe(true);
		expect(workFingerprint(work({ question: "尺寸？" }))).toBe("running|尺寸？");
	});

	it("a work first seen settled (after seed) still earns its note", () => {
		expect(workTransition(undefined, work({ status: "done" }), true)).toMatchObject({
			event: "completion",
			dedupeKey: "work:w1:done",
		});
		expect(workTransition(undefined, work({ status: "failed" }), true)).toMatchObject({
			event: "error",
			dedupeKey: "work:w1:failed",
		});
		expect(workTransition(undefined, work({ status: "cancelled" }), true) === null).toBe(true);
		expect(workTransition(undefined, work({}), true) === null).toBe(true);
	});

	it("a fresh blocking question outranks everything, per-question key", () => {
		const t = workTransition(work({}), work({ question: "尺寸用多大？", updatedAt: 200 }), true);
		expect(t).toMatchObject({ event: "question", dedupeKey: "work:w1:question:200" });
		expect(t?.details).toBe("尺寸用多大？");
	});

	it("settle transitions: done completes, failed/abandoned error, cancel/resume silent", () => {
		const running = work({});
		expect(workTransition(running, work({ status: "done", reply: "好了" }), true)).toMatchObject({
			event: "completion",
			details: "好了",
		});
		expect(workTransition(running, work({ status: "failed" }), true)?.event).toBe("error");
		expect(workTransition(running, work({ status: "abandoned" }), true)?.event).toBe("error");
		expect(workTransition(running, work({ status: "cancelled" }), true) === null).toBe(true);
		expect(
			workTransition(work({ status: "abandoned" }), work({ status: "running", updatedAt: 300 }), true),
		).toBeNull();
	});

	it("group transitions: goal done, run limit/failed, fresh hold; pauses silent", () => {
		const base: GroupSnapshot = {
			id: "room-1",
			name: "海报组",
			goal: { objective: "做完海报", status: "active", updatedAt: 5 },
			goalRun: { status: "working", coordinatorBotId: "chief", turnCount: 3, maxTurns: 20 },
		};
		expect(groupTransitions(base, { ...base, goal: { ...base.goal, status: "done", updatedAt: 9 } }, false)).toEqual(
			[],
		);
		const done = groupTransitions(
			base,
			{
				...base,
				goal: { ...base.goal, status: "done", updatedAt: 9 },
				goalRun: { ...base.goalRun, status: "done", turnCount: 7 },
			},
			true,
		);
		// Goal-done folds the simultaneous run-done into itself.
		expect(done).toHaveLength(1);
		expect(done[0]).toMatchObject({ event: "completion", dedupeKey: "group:room-1:goal:done:9" });
		expect(
			groupTransitions(base, { ...base, goalRun: { ...base.goalRun, status: "limit", turnCount: 20 } }, true)[0],
		).toMatchObject({ event: "error", dedupeKey: "group:room-1:run:limit:20" });
		expect(
			groupTransitions(base, { ...base, goalRun: { ...base.goalRun, status: "failed", turnCount: 4 } }, true)[0],
		).toMatchObject({ event: "error", dedupeKey: "group:room-1:run:failed:4" });
		expect(groupTransitions(base, { ...base, hold: true }, true)[0]).toMatchObject({
			event: "question",
			dedupeKey: "group:room-1:hold",
		});
		// Own presses stay silent: pause, resume, release.
		expect(groupTransitions(base, { ...base, goal: { ...base.goal, status: "paused" } }, true)).toEqual([]);
		expect(groupTransitions({ ...base, hold: true }, base, true)).toEqual([]);
	});

	it("learningIsNew gates on the seed and the seen set", () => {
		expect(learningIsNew(new Set(), "writer:learn-a", false)).toBe(false);
		expect(learningIsNew(new Set(), "writer:learn-a", true)).toBe(true);
		expect(learningIsNew(new Set(["writer:learn-a"]), "writer:learn-a", true)).toBe(false);
	});
});

interface Captured {
	event: string;
	lastMessage: string;
	meta?: Readonly<Record<string, string>>;
	details?: string;
	dedupeKey?: string;
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise(resolve => setTimeout(resolve, 15));
	}
	throw new Error("condition not met within timeout");
}

describe("startTeamActivityWatcher", () => {
	it("seeds silently, then notes new learnings and work transitions once", async () => {
		const notes: Captured[] = [];
		const works: Array<Record<string, unknown>> = [
			{
				id: "w-old",
				fromBotId: "chief",
				toBotId: "writer",
				fromName: "Chief",
				toName: "Writer",
				task: "旧活",
				status: "running",
				question: "老问题",
				createdAt: 1,
				updatedAt: 2,
			},
		];
		const learnings: Record<string, Array<Record<string, unknown>>> = {
			chief: [],
			writer: [
				{
					id: "learn-old",
					action: "create",
					name: "old-skill",
					description: "启动前就挂着的",
					body: "x",
					at: 1,
				},
			],
		};
		const groups: Array<Record<string, unknown>> = [
			{
				id: "room-1",
				name: "海报组",
				memberIds: ["chief", "writer"],
				goal: { objective: "做完海报", status: "active", byBotId: "chief", updatedAt: 5 },
				goalRun: { status: "working", coordinatorBotId: "chief", turnCount: 3, maxTurns: 20 },
				sessionId: "sess-room",
			},
		];
		const rpc = {
			request: async (method: string, params?: { id?: string }) => {
				if (method === "bot.list")
					return [
						{ id: "chief", name: "Chief" },
						{ id: "writer", name: "Writer" },
					];
				if (method === "bot.works") return works;
				if (method === "group.list") return groups;
				if (method === "bot.learnings") return learnings[params?.id ?? ""] ?? [];
				throw new Error(`unexpected ${method}`);
			},
		};
		const stop = startTeamActivityWatcher(rpc as never, {
			intervalMs: 25,
			dispatch: (event, ctx, opts) => {
				notes.push({ event, lastMessage: ctx.lastMessage, ...opts });
			},
		});
		try {
			// Seed poll: the pre-existing pending learning and blocked work
			// raise nothing.
			await new Promise(resolve => setTimeout(resolve, 150));
			expect(notes).toEqual([]);

			// A newly proposed learning raises exactly its question note.
			learnings.writer = [
				...learnings.writer,
				{ id: "learn-new", action: "create", name: "poster-flow", description: "画海报的流程", body: "y", at: 2 },
			];
			await waitFor(() => notes.length === 1);
			expect(notes[0]).toMatchObject({
				event: "question",
				dedupeKey: "learning:writer:learn-new",
				meta: { botId: "writer", learningId: "learn-new", member: "writer", memberLabel: "Writer" },
			});

			// The blocked work finishing raises its completion note, once.
			works[0] = { ...works[0], status: "done", question: undefined, reply: "做完了", updatedAt: 9 };
			await waitFor(() => notes.length === 2);
			expect(notes[1]).toMatchObject({
				event: "completion",
				dedupeKey: "work:w-old:done",
				meta: { workId: "w-old", member: "writer" },
			});
			await new Promise(resolve => setTimeout(resolve, 120));
			expect(notes.length).toBe(2);

			// The room goal finishing raises its completion note with the
			// room session attached for the jump.
			groups[0] = {
				...groups[0],
				goal: { objective: "做完海报", status: "done", byBotId: "chief", updatedAt: 42 },
				goalRun: { status: "done", coordinatorBotId: "chief", turnCount: 7, maxTurns: 20 },
			};
			await waitFor(() => notes.length === 3);
			expect(notes[2]).toMatchObject({
				event: "completion",
				dedupeKey: "group:room-1:goal:done:42",
				meta: { groupId: "room-1", member: "chief", memberLabel: "Chief" },
				sessionId: "sess-room",
			});
		} finally {
			stop();
		}
	});
});
