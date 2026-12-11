import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBotWork, deleteBotWorks, listBotWorks, readBotWork, updateBotWork } from "./work";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "bot-work-"));
}

describe("bot work store", () => {
	test("creates a running delegation with a short reference and reads it back", () => {
		const dir = tempDir();
		const work = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "画图", context: "发布" }, dir, 1_000);
		expect(work.id).toMatch(/^w1-/);
		expect(work.status).toBe("running");
		expect(readBotWork(work.id, dir)).toMatchObject({
			fromBotId: "chief",
			toBotId: "writer",
			task: "画图",
			status: "running",
		});
		expect(readBotWork("w999-nope", dir)).toBeNull();
	});

	test("deleting a bot removes its works from both sides and only those", () => {
		const dir = tempDir();
		const handedOut = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "画图" }, dir, 1_000);
		const handedIn = createBotWork({ fromBotId: "helper", toBotId: "chief", task: "整理" }, dir, 2_000);
		const untouched = createBotWork({ fromBotId: "helper", toBotId: "writer", task: "别的" }, dir, 3_000);
		expect(deleteBotWorks("chief", dir)).toBe(2);
		expect(readBotWork(handedOut.id, dir)).toBeNull();
		expect(readBotWork(handedIn.id, dir)).toBeNull();
		expect(readBotWork(untouched.id, dir)).not.toBeNull();
		expect(deleteBotWorks("chief", dir)).toBe(0);
	});

	test("a cancelled work stays cancelled when its turn later settles", () => {
		const dir = tempDir();
		const work = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "画图" }, dir, 1_000);
		expect(updateBotWork(work.id, { status: "cancelled" }, dir, 2_000)?.status).toBe("cancelled");
		// The finishing turn tries to record done+reply; the guard refuses.
		const after = updateBotWork(work.id, { status: "done", reply: "画好了" }, dir, 3_000);
		expect(after?.status).toBe("cancelled");
		expect(after?.reply).toBeUndefined();
	});

	test("finishing a running work records the reply; questions ride along", () => {
		const dir = tempDir();
		const work = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "画图" }, dir, 1_000);
		updateBotWork(work.id, { question: "尺寸？", questionAnswer: "1200×630" }, dir, 1_500);
		const done = updateBotWork(work.id, { status: "done", reply: "画好了" }, dir, 2_000);
		expect(done).toMatchObject({ status: "done", reply: "画好了", question: "尺寸？", questionAnswer: "1200×630" });
	});

	test("lists newest first, filtered by delegator", () => {
		const dir = tempDir();
		createBotWork({ fromBotId: "chief", toBotId: "writer", task: "一" }, dir, 1_000);
		createBotWork({ fromBotId: "writer", toBotId: "chief", task: "二" }, dir, 2_000);
		createBotWork({ fromBotId: "chief", toBotId: "writer", task: "三" }, dir, 3_000);
		expect(listBotWorks({ fromBotId: "chief" }, dir).map(work => work.task)).toEqual(["三", "一"]);
		expect(listBotWorks({}, dir)).toHaveLength(3);
	});
});
