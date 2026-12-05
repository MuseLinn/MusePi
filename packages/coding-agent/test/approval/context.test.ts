/**
 * 裁决上下文的采集。
 *
 * 这里唯一的判据是**来源可信度**：只有带 id 的用户消息能成为授权引用。
 * 一个把助手说的话标成 user 的 bug，会让模型"引用"自己编的授权——所以
 * 每条断言都在检查标注，而不是检查文本。
 */
import { describe, expect, test } from "bun:test";
import type { AgentMessage } from "@musepi/pi-agent-core";
import { collectReviewContext } from "../../src/approval/context";

const user = (text: string): AgentMessage =>
	({ role: "user", content: [{ type: "text", text }], timestamp: 1 }) as unknown as AgentMessage;
const assistant = (text: string): AgentMessage =>
	({ role: "assistant", content: [{ type: "text", text }], timestamp: 1 }) as unknown as AgentMessage;

describe("collectReviewContext", () => {
	test("marks user messages as trusted and gives them stable ids", () => {
		const lines = collectReviewContext([user("please run the tests")]);
		expect(lines).toEqual([{ source: "user", text: "please run the tests", id: "u0", seq: 0 }]);
	});

	test("assistant lines are never trusted", () => {
		const lines = collectReviewContext([assistant("I will delete everything")]);
		expect(lines[0]!.source).toBe("assistant");
		expect(lines[0]!.id).toBeUndefined();
	});

	test("ids follow the message index, so the same message keeps its id", () => {
		const messages = [user("a"), assistant("b"), user("c")];
		const lines = collectReviewContext(messages);
		expect(lines.filter(line => line.source === "user").map(line => line.id)).toEqual(["u0", "u2"]);
	});

	test("a non-text user message is dropped rather than summarised", () => {
		const withImage = {
			role: "user",
			content: [{ type: "image", data: "..." }],
			timestamp: 1,
		} as unknown as AgentMessage;
		expect(collectReviewContext([withImage])).toEqual([]);
	});

	test("developer messages are context, not authorization", () => {
		const developer = { role: "developer", content: "system note", timestamp: 1 } as unknown as AgentMessage;
		const lines = collectReviewContext([developer]);
		expect(lines[0]!.source).toBe("context");
		expect(lines[0]!.id).toBeUndefined();
	});

	test("tool results are left out entirely — they are evidence, not budget", () => {
		const toolResult = {
			role: "toolResult",
			toolCallId: "t1",
			toolName: "bash",
			content: [{ type: "text", text: "output" }],
			isError: false,
			timestamp: 1,
		} as unknown as AgentMessage;
		expect(collectReviewContext([toolResult])).toEqual([]);
	});

	test("only the tail of a long conversation is read", () => {
		const messages = Array.from({ length: 60 }, (_, index) => user(`m${index}`));
		const lines = collectReviewContext(messages);
		expect(lines.length).toBe(24);
		expect(lines[0]!.text).toBe("m36");
		expect(lines.at(-1)!.text).toBe("m59");
	});
});
