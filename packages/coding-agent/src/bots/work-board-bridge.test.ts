import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { SharedBoard } from "../irc/shared-board";
import type { BotWork } from "./work";
import { mapBotWorkStatusToBoardStatus, mirrorBotWorkToSharedBoard, syncBotWorkToBoard } from "./work-board-bridge";

function sampleWork(overrides: Partial<BotWork> = {}): BotWork {
	return {
		id: "w1-abcd",
		fromBotId: "chief",
		toBotId: "writer",
		task: "Draft release changelog",
		context: "Focus on Phase 4 highlights",
		status: "running",
		createdAt: 1000,
		updatedAt: 1000,
		...overrides,
	};
}

describe("bots/work-board-bridge", () => {
	test("maps all BotWork statuses onto SharedBoard task statuses", () => {
		expect(mapBotWorkStatusToBoardStatus("running")).toBe("claimed");
		expect(mapBotWorkStatusToBoardStatus("done")).toBe("done");
		expect(mapBotWorkStatusToBoardStatus("failed")).toBe("blocked");
		expect(mapBotWorkStatusToBoardStatus("abandoned")).toBe("blocked");
		expect(mapBotWorkStatusToBoardStatus("cancelled")).toBe("cancelled");
	});

	test("projects create, question/answer notes, failure, resume, and completion onto SharedBoard", () => {
		const board = new SharedBoard({ boardId: "bot-team" });

		const created = syncBotWorkToBoard(board, sampleWork());
		expect(created.id).toBe("w1-abcd");
		expect(created.status).toBe("claimed");
		expect(created.owner).toBe("writer");
		expect(created.createdBy).toBe("chief");
		expect(created.tags).toEqual(["bot-work", "to:writer"]);

		syncBotWorkToBoard(board, sampleWork({ question: "Include internal commits?" }), {
			author: "writer",
			kind: "blocker",
			body: "Include internal commits?",
		});
		syncBotWorkToBoard(
			board,
			sampleWork({ question: "Include internal commits?", questionAnswer: "Only user-facing ones." }),
			{ author: "chief", kind: "decision", body: "Only user-facing ones." },
		);

		const failed = syncBotWorkToBoard(board, sampleWork({ status: "failed", error: "Temporary timeout" }));
		expect(failed.status).toBe("blocked");
		expect(failed.result).toBe("Temporary timeout");

		const resumed = syncBotWorkToBoard(board, sampleWork({ status: "running" }));
		expect(resumed.status).toBe("claimed");

		const done = syncBotWorkToBoard(board, sampleWork({ status: "done", reply: "Changelog drafted." }));
		expect(done.status).toBe("done");
		expect(done.result).toBe("Changelog drafted.");

		const snapshot = board.snapshot();
		expect(snapshot.tasks).toHaveLength(1);
		expect(snapshot.notes).toHaveLength(2);
		expect(snapshot.notes.map(n => n.kind)).toEqual(["blocker", "decision"]);
	});

	test("persists mirrored BotWork events to <agentDir>/works/board.jsonl", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-bot-board-"));
		try {
			await mirrorBotWorkToSharedBoard(tmpDir, sampleWork({ id: "w9-beef" }));
			await mirrorBotWorkToSharedBoard(tmpDir, sampleWork({ id: "w9-beef", status: "done", reply: "All set" }));

			const reloaded = await SharedBoard.open(path.join(tmpDir, "works", "board.jsonl"), "bot-team");
			const task = reloaded.getTask("w9-beef");
			expect(task?.status).toBe("done");
			expect(task?.result).toBe("All set");
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});
});
