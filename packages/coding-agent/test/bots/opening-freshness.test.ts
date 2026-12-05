/**
 * When a bot chat counts as "already begun".
 *
 * This is the predicate behind the reported bug: a bot greeted the user on every
 * visit instead of once. The gate looked for a `user` message, but the opening
 * kickoff is itself written as a `developer` message — so the greeting the bot
 * had just sent was invisible to the check that was supposed to stop a second
 * one. Every reopen looked fresh.
 *
 * The tests below use the real shape of the entry list rather than a boolean
 * stub, because a stub would have kept passing through the bug.
 */
import { describe, expect, test } from "bun:test";
import { transcriptHasBegun } from "../../src/bots/opening";

describe("transcriptHasBegun", () => {
	test("an empty transcript has not begun", () => {
		expect(transcriptHasBegun([])).toBe(false);
	});

	test("the opening's own developer message counts — this is the bug", () => {
		// The kickoff is synthetic, so it persists as `developer`. Reading only
		// `user` messages made this look like an untouched chat and greeted
		// again on every visit.
		expect(transcriptHasBegun([{ type: "message", message: { role: "developer" } } as never])).toBe(true);
	});

	test("a user message counts", () => {
		expect(transcriptHasBegun([{ type: "message", message: { role: "user" } } as never])).toBe(true);
	});

	test("an assistant reply counts", () => {
		expect(transcriptHasBegun([{ type: "message", message: { role: "assistant" } } as never])).toBe(true);
	});

	test("non-message entries do not count", () => {
		// Compaction, model changes and retry markers are housekeeping; none of
		// them mean the bot has said anything.
		expect(transcriptHasBegun([{ type: "compaction" }, { type: "model_change" }, { type: "retry" }])).toBe(false);
	});

	test("one message among housekeeping still counts", () => {
		expect(transcriptHasBegun([{ type: "compaction" }, { type: "message" }])).toBe(true);
	});
});
