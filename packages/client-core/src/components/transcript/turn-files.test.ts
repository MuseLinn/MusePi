import { describe, expect, test } from "bun:test";
import type { SessionEntry } from "@musepi/pi-wire";
import { collectTurnReviews } from "./turn-files";

/**
 * collectTurnReviews: per-turn changed files for the review surface.
 * Turn boundaries mirror the transcript's own (a user message flushes);
 * only successful edit/write-class calls count, and a file's carried diffs
 * aggregate in execution order.
 */

const base = { parentId: null, timestamp: "0" };
let seq = 0;
function withId(overrides: object): SessionEntry {
	return { ...base, id: `e${++seq}`, ...overrides } as unknown as SessionEntry;
}

const userMsg = (): SessionEntry =>
	withId({ type: "message", message: { role: "user", content: "hi", timestamp: 100 } });

const editCall = (callId: string, path: string): SessionEntry =>
	withId({
		type: "message",
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "edit", arguments: { content: `[${path}]` } }],
			timestamp: 101,
		},
	});

const editResult = (callId: string, path: string, diff: string, isError = false): SessionEntry =>
	withId({
		type: "message",
		message: {
			role: "toolResult",
			toolCallId: callId,
			toolName: "edit",
			content: [{ type: "text", text: "ok" }],
			details: { path, diff },
			isError,
			timestamp: 102,
		},
	});

const writeCall = (callId: string, path: string): SessionEntry =>
	withId({
		type: "message",
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "write", arguments: { path, content: "fresh" } }],
			timestamp: 103,
		},
	});

const writeResult = (callId: string): SessionEntry =>
	withId({
		type: "message",
		message: {
			role: "toolResult",
			toolCallId: callId,
			toolName: "write",
			content: [{ type: "text", text: "ok" }],
			isError: false,
			timestamp: 104,
		},
	});

describe("collectTurnReviews", () => {
	test("groups files by turn with their diffs in execution order", () => {
		const entries: SessionEntry[] = [
			userMsg(),
			editCall("c1", "src/a.ts"),
			editResult("c1", "src/a.ts", "@@ -1 +1 @@\n-a\n+b\n"),
			editCall("c2", "src/a.ts"),
			editResult("c2", "src/a.ts", "@@ -1 +1 @@\n-b\n+c\n"),
			userMsg(),
			writeCall("c3", "docs/new.md"),
			writeResult("c3"),
		];

		const reviews = collectTurnReviews(entries);
		expect(reviews).toHaveLength(2);

		const [first, second] = reviews;
		expect(first?.files).toHaveLength(1);
		expect(first?.files[0]?.path).toBe("src/a.ts");
		expect(first?.files[0]?.hasDiff).toBe(true);
		expect(first?.files[0]?.added).toBe(2);
		expect(first?.files[0]?.diffs).toHaveLength(2);

		// A plain write carries no diff: the file is listed, honestly diff-less.
		expect(second?.files).toHaveLength(1);
		expect(second?.files[0]?.path).toBe("docs/new.md");
		expect(second?.files[0]?.hasDiff).toBe(false);
		expect(second?.files[0]?.diffs).toBeUndefined();
	});

	test("a failed-only write surfaces as a failed row, not silently nothing (#W380)", () => {
		const entries: SessionEntry[] = [
			userMsg(),
			editCall("c1", "src/a.ts"),
			editResult("c1", "src/a.ts", "diff", true),
			userMsg(),
			editCall("c2", "src/b.ts"),
			editResult("c2", "src/b.ts", "@@ -1 +1 @@\n-x\n+y\n"),
		];

		const reviews = collectTurnReviews(entries);
		expect(reviews).toHaveLength(2);
		expect(reviews[0]?.files).toEqual([{ path: "src/a.ts", added: 0, removed: 0, hasDiff: false, failed: true }]);
		expect(reviews[1]?.files[0]?.path).toBe("src/b.ts");
		expect(reviews[1]?.files[0]?.failed).toBeUndefined();
	});

	test("fail-then-succeed on the same path keeps only the success (#W380)", () => {
		const entries: SessionEntry[] = [
			userMsg(),
			editCall("c1", "src/a.ts"),
			editResult("c1", "src/a.ts", "diff", true),
			editCall("c2", "src/a.ts"),
			editResult("c2", "src/a.ts", "@@ -1 +1 @@\n-x\n+y\n"),
		];

		const reviews = collectTurnReviews(entries);
		expect(reviews).toHaveLength(1);
		expect(reviews[0]?.files).toHaveLength(1);
		expect(reviews[0]?.files[0]?.failed).toBeUndefined();
		expect(reviews[0]?.files[0]?.added).toBe(1);
	});

	test("no mutation calls means no reviews", () => {
		expect(collectTurnReviews([])).toEqual([]);
		expect(collectTurnReviews([userMsg()])).toEqual([]);
	});
});
