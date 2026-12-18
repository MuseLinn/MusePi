import { describe, expect, test } from "bun:test";
import type { BotWork } from "./work";
import { formatWorkResultMessage, MAX_WORK_RESULT_CHARS, workResultDeliveryLane } from "./work-return";

function work(overrides: Partial<BotWork> = {}): BotWork {
	return {
		id: "w7-abcd",
		fromBotId: "chief",
		toBotId: "writer",
		task: "画一张发布海报",
		status: "done",
		reply: "海报画好了",
		createdAt: 1,
		updatedAt: 2,
		...overrides,
	};
}

describe("delegated work result auto-return message", () => {
	test("done result names the receiver, work and status, and says it is not a user message", () => {
		const text = formatWorkResultMessage(work(), { toName: "小研" });
		expect(text).toContain("work w7-abcd delegated to 小研");
		expect(text).toContain("not a user message");
		expect(text).toContain("Delegated to: 小研 (writer)");
		expect(text).toContain("Status: done");
		expect(text).toContain("Task: 画一张发布海报");
		expect(text).toContain("Result:\n海报画好了");
		expect(text).toContain("not a message from the user");
		expect(text).toContain("do not poll or wait");
		expect(text).toContain('check_work(workId "w7-abcd")');
		expect(text).toContain("Respect any newer user instruction or cancellation");
	});

	test("failed and abandoned outcomes carry their error and recovery guidance", () => {
		const failed = formatWorkResultMessage(work({ status: "failed", reply: undefined, error: "boom" }), {
			toName: "小研",
		});
		expect(failed).toContain("Status: failed");
		expect(failed).toContain("Failure:\nboom");
		expect(failed).toContain("resume_work");
		const abandoned = formatWorkResultMessage(
			work({ status: "abandoned", reply: undefined, error: "missing access" }),
			{ toName: "小研" },
		);
		expect(abandoned).toContain("Status: abandoned");
		expect(abandoned).toContain("Abandoned:\nmissing access");
	});

	test("long replies are capped at 12000 characters with a check_work pointer", () => {
		const longReply = `START-${"x".repeat(MAX_WORK_RESULT_CHARS + 500)}-END`;
		const text = formatWorkResultMessage(work({ reply: longReply }), { toName: "Writer" });
		expect(text).not.toContain("-END");
		expect(text).not.toContain("x".repeat(MAX_WORK_RESULT_CHARS + 1));
		expect(text).toContain(`START-${"x".repeat(MAX_WORK_RESULT_CHARS - "START-".length)}`);
		expect(text).toContain(`[Result truncated to ${MAX_WORK_RESULT_CHARS} characters.`);
		expect(text).toContain('use check_work with workId "w7-abcd"');
	});

	test("delivery lane wakes only an idle, card-free delegator; busy or card-waiting queues", () => {
		expect(workResultDeliveryLane({})).toBe("wake");
		expect(workResultDeliveryLane({ streaming: true })).toBe("followUp");
		expect(workResultDeliveryLane({ awaitingUserCard: true })).toBe("followUp");
		expect(workResultDeliveryLane({ streaming: false, awaitingUserCard: false })).toBe("wake");
	});
});
