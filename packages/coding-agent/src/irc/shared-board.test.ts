import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { IrcBus } from "./bus";
import { type BoardEvent, SharedBoard } from "./shared-board";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-shared-board-"));
	try {
		return await fn(dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

describe("SharedBoard", () => {
	test("supports atomic single-winner claiming, release, and optimistic version updates", () => {
		const board = new SharedBoard({ boardId: "swarm-1" });
		const task = board.createTask({
			id: "t1",
			title: "Audit auth module",
			createdBy: "Main",
			tags: ["security"],
		});
		expect(task.status).toBe("open");
		expect(task.version).toBe(1);

		const claimA = board.claimTask("t1", "worker-a");
		expect(claimA.ok).toBe(true);
		if (claimA.ok) {
			expect(claimA.task.owner).toBe("worker-a");
			expect(claimA.task.version).toBe(2);
		}

		// Concurrent second worker cannot double-claim the same task.
		const claimB = board.claimTask("t1", "worker-b");
		expect(claimB.ok).toBe(false);
		if (!claimB.ok) {
			expect(claimB.reason).toContain("worker-a");
		}

		// Stale expectedVersion is rejected.
		const staleUpdate = board.updateTask("t1", "worker-a", { status: "done", expectedVersion: 1 });
		expect(staleUpdate.ok).toBe(false);

		// Non-owner cannot release without force; owner can release back to open.
		expect(board.releaseTask("t1", "worker-b").ok).toBe(false);
		const released = board.releaseTask("t1", "worker-a");
		expect(released.ok).toBe(true);
		if (released.ok) {
			expect(released.task.status).toBe("open");
			expect(released.task.owner).toBeUndefined();
		}

		// Worker B can now claim and complete it.
		expect(board.claimTask("t1", "worker-b").ok).toBe(true);
		const completed = board.updateTask("t1", "worker-b", {
			status: "done",
			result: "No critical issues found.",
			expectedVersion: 4,
		});
		expect(completed.ok).toBe(true);
		if (completed.ok) {
			expect(completed.task.status).toBe("done");
			expect(completed.task.result).toBe("No critical issues found.");
		}
	});

	test("enforces DAG dependencies in listClaimableTasks and claimTask", () => {
		const board = new SharedBoard({ boardId: "dag-board" });
		board.createTask({ id: "scan", title: "Scan files", createdBy: "Main" });
		board.createTask({ id: "patch", title: "Apply patch", createdBy: "Main", dependsOn: ["scan"] });

		expect(board.listClaimableTasks().map(t => t.id)).toEqual(["scan"]);
		const premature = board.claimTask("patch", "worker-1");
		expect(premature.ok).toBe(false);
		if (!premature.ok) {
			expect(premature.reason).toContain("scan");
		}

		board.claimTask("scan", "worker-1");
		board.updateTask("scan", "worker-1", { status: "done", result: "3 sites" });
		expect(board.listClaimableTasks().map(t => t.id)).toEqual(["patch"]);
		expect(board.claimTask("patch", "worker-2").ok).toBe(true);
	});

	test("persists append-only JSONL events and recovers across restart even with a truncated tail line", async () => {
		await withTempDir(async dir => {
			const filePath = path.join(dir, "boards", "swarm.jsonl");
			const events: BoardEvent[] = [];
			const board = await SharedBoard.open(filePath, "swarm-persist");
			const unsubscribe = board.subscribe(ev => events.push(ev));

			board.createTask({ id: "t1", title: "Build parser", createdBy: "Main" });
			board.claimTask("t1", "worker-1");
			board.postNote({ author: "worker-1", kind: "finding", body: "Found edge case in lexer", taskId: "t1" });
			board.updateTask("t1", "worker-1", { status: "done", result: "Parser fixed" });
			unsubscribe();
			await board.flush();

			expect(events).toHaveLength(4);

			// Simulate a crash leaving a truncated trailing JSONL fragment.
			await fs.appendFile(filePath, '{"seq":5,"type":"note.post","truncated', "utf8");

			const reopened = await SharedBoard.open(filePath, "swarm-persist");
			const snap = reopened.snapshot();
			expect(snap.eventCount).toBe(4);
			expect(snap.tasks).toHaveLength(1);
			expect(snap.tasks[0]?.status).toBe("done");
			expect(snap.tasks[0]?.result).toBe("Parser fixed");
			expect(snap.notes).toHaveLength(1);
			expect(snap.notes[0]?.body).toBe("Found edge case in lexer");
		});
	});

	test("IrcBus.openBoard caches per boardId and resets cleanly for tests", async () => {
		await withTempDir(async dir => {
			IrcBus.resetGlobalForTests();
			const bus = IrcBus.global();
			const filePath = path.join(dir, "irc-board.jsonl");
			const b1 = await bus.openBoard("team-a", { filePath });
			const b2 = await bus.openBoard("team-a", { filePath });
			expect(b1).toBe(b2);
			expect(bus.getBoard("team-a")).toBe(b1);

			b1.createTask({ id: "x1", title: "Check bus", createdBy: "Main" });
			await b1.flush();

			IrcBus.resetGlobalForTests();
			expect(IrcBus.global().getBoard("team-a")).toBeUndefined();
			const recovered = await IrcBus.global().openBoard("team-a", { filePath });
			expect(recovered.getTask("x1")?.title).toBe("Check bus");
			IrcBus.resetGlobalForTests();
		});
	});
});
