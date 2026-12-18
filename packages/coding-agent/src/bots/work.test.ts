import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	claimBotWorkResultDelivery,
	createBotWork,
	deleteBotWorks,
	listBotWorks,
	readBotWork,
	resumeBotWork,
	updateBotWork,
	waitingWorksOf,
} from "./work";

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

	test("an abandoned work stays abandoned when its turn settles, and resumes explicitly", () => {
		const dir = tempDir();
		const work = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "画图" }, dir, 1_000);
		updateBotWork(work.id, { question: "尺寸？", questionAnswer: "1200×630" }, dir, 1_500);
		expect(updateBotWork(work.id, { status: "abandoned" }, dir, 2_000)?.status).toBe("abandoned");
		// The aborted turn settling later cannot overwrite the abandonment.
		expect(updateBotWork(work.id, { status: "done", reply: "硬做完了" }, dir, 3_000)?.status).toBe("abandoned");
		// Resume is the explicit backward move: error cleared, exchange kept.
		const resumed = resumeBotWork(work.id, dir, 4_000);
		expect(resumed).toMatchObject({ status: "running", question: "尺寸？", questionAnswer: "1200×630" });
		expect(resumed?.error).toBeUndefined();
		// A running or done work does not resume.
		expect(resumeBotWork(work.id, dir, 5_000)?.updatedAt).toBe(4_000);
		updateBotWork(work.id, { status: "done" }, dir, 6_000);
		expect(resumeBotWork(work.id, dir, 7_000)?.status).toBe("done");
		// Failed resumes too, with its error cleared.
		const failed = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "别的" }, dir, 8_000);
		updateBotWork(failed.id, { status: "failed", error: "boom" }, dir, 9_000);
		const retried = resumeBotWork(failed.id, dir, 10_000);
		expect(retried?.status).toBe("running");
		expect(retried?.error).toBeUndefined();
	});

	test("lists newest first, filtered by delegator", () => {
		const dir = tempDir();
		createBotWork({ fromBotId: "chief", toBotId: "writer", task: "一" }, dir, 1_000);
		createBotWork({ fromBotId: "writer", toBotId: "chief", task: "二" }, dir, 2_000);
		createBotWork({ fromBotId: "chief", toBotId: "writer", task: "三" }, dir, 3_000);
		expect(listBotWorks({ fromBotId: "chief" }, dir).map(work => work.task)).toEqual(["三", "一"]);
		expect(listBotWorks({}, dir)).toHaveLength(3);
	});

	test("waiting works are the running delegations a bot handed out, oldest first", () => {
		const dir = tempDir();
		const first = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "一" }, dir, 10_000);
		const second = createBotWork({ fromBotId: "chief", toBotId: "designer", task: "二" }, dir, 30_000);
		const incoming = createBotWork({ fromBotId: "helper", toBotId: "chief", task: "三" }, dir, 5_000);
		const settled = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "四" }, dir, 1_000);
		updateBotWork(first.id, { status: "done", reply: "好了" }, dir, 40_000);
		updateBotWork(settled.id, { status: "cancelled" }, dir, 2_000);
		const waiting = waitingWorksOf(listBotWorks({ fromBotId: "chief" }, dir), "chief");
		// Only the still-running outgoing work counts; incoming work is what the
		// bot is doing, not something it waits on; settled records are history.
		expect(waiting).toEqual([{ workId: second.id, toBotId: "designer", since: 30_000 }]);
		expect(waitingWorksOf(listBotWorks({}, dir), "designer")).toEqual([]);
		expect(incoming.status).toBe("running");
	});

	test("result delivery claim is atomic and one-shot; resume allows a fresh claim", () => {
		const dir = tempDir();
		const work = createBotWork(
			{ fromBotId: "chief", fromSessionId: "sess-chief", toBotId: "writer", task: "画图" },
			dir,
			1_000,
		);
		expect(readBotWork(work.id, dir)?.fromSessionId).toBe("sess-chief");
		expect(claimBotWorkResultDelivery(work.id, dir, 2_000).claimed).toBe(false);
		updateBotWork(work.id, { status: "cancelled" }, dir, 2_500);
		expect(claimBotWorkResultDelivery(work.id, dir, 2_600).claimed).toBe(false);

		const next = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "画图" }, dir, 3_000);
		updateBotWork(next.id, { status: "done", reply: "好了" }, dir, 4_000);
		const first = claimBotWorkResultDelivery(next.id, dir, 5_000);
		expect(first.claimed).toBe(true);
		expect(first.work?.resultDeliveredAt).toBe(5_000);
		expect(claimBotWorkResultDelivery(next.id, dir, 6_000).claimed).toBe(false);
		expect(readBotWork(next.id, dir)?.resultDeliveredAt).toBe(5_000);

		// Failed and abandoned are terminal-deliverable; resume reopens the claim.
		const failed = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "别的" }, dir, 7_000);
		updateBotWork(failed.id, { status: "failed", error: "boom" }, dir, 8_000);
		updateBotWork(failed.id, { resultDeliveryError: "session missing" }, dir, 8_500);
		const resumed = resumeBotWork(failed.id, dir, 9_000);
		expect(resumed?.status).toBe("running");
		expect(resumed?.resultDeliveredAt).toBeUndefined();
		expect(resumed?.resultDeliveryError).toBeUndefined();
		updateBotWork(failed.id, { status: "failed", error: "boom again" }, dir, 10_000);
		expect(claimBotWorkResultDelivery(failed.id, dir, 11_000).claimed).toBe(true);
	});
});
