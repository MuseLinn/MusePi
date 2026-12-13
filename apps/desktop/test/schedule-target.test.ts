/**
 * Delivery-target reads and writes, as the task editor uses them.
 *
 * A task pins itself to a conversation, opens one and reuses it, or starts fresh
 * each run. The editor only shows two of those as plain choices — `this_chat`
 * appears only when the task already names a conversation — so the interesting
 * cases are the refusals and the round trip.
 */
import { describe, expect, test } from "bun:test";
import { targetChoiceOf, targetForChoice, targetLabelKey } from "../src/lib/schedule-target";

describe("schedule target editing", () => {
	test("a record with no target reads as the fresh-session choice", () => {
		expect(targetChoiceOf(undefined)).toBe("new");
	});

	test("a session or once target reads as its own choice", () => {
		expect(targetChoiceOf({ kind: "session", sessionId: "s1" })).toBe("this_chat");
		expect(targetChoiceOf({ kind: "new_once", createdSessionId: "s2" })).toBe("new_once");
		expect(targetChoiceOf({ kind: "new" })).toBe("new");
	});

	test("choosing this_chat with nothing to pin to is refused", () => {
		// Writing it anyway would arm a task whose destination cannot resolve,
		// and it would run somewhere the editor never showed.
		expect(targetForChoice("this_chat", undefined) === null).toBe(true);
		expect(targetForChoice("this_chat", { kind: "new" }) === null).toBe(true);
	});

	test("choosing this_chat keeps the conversation the task already names", () => {
		expect(targetForChoice("this_chat", { kind: "session", sessionId: "s1" })).toEqual({
			kind: "session",
			sessionId: "s1",
		});
	});

	test("switching away from new_once and back does not abandon its conversation", () => {
		// The first run of a `new_once` task records the conversation it opened.
		// A round trip through another choice must not discard it and mint a
		// second one on the next run.
		const opened = { kind: "new_once" as const, createdSessionId: "s9" };
		const away = targetForChoice("new", opened);
		expect(away).toEqual({ kind: "new" });
		// Coming back from a plain `new` starts a fresh once-target: the old id
		// belonged to a target that no longer exists.
		expect(targetForChoice("new_once", away)).toEqual({ kind: "new_once" });
		// But switching between two non-new choices keeps it.
		expect(targetForChoice("new_once", opened)).toEqual(opened);
	});

	test("every choice has a label key", () => {
		for (const choice of ["this_chat", "new_once", "new", "bot"] as const) {
			expect(targetLabelKey(choice)).toStartWith("settings.scheduledTarget");
		}
	});

	test("a create.botId reads as the bot choice, under a pinned session it does not", () => {
		// The destination bot is a create-spec fact, not a target kind: the
		// conversation is still created fresh, and a pinned session wins over
		// it (the daemon ignores botId beside this_chat).
		expect(targetChoiceOf({ kind: "new_once" }, "bot-1")).toBe("bot");
		expect(targetChoiceOf(undefined, "bot-1")).toBe("bot");
		expect(targetChoiceOf({ kind: "session", sessionId: "s1" }, "bot-1")).toBe("this_chat");
		expect(targetChoiceOf({ kind: "new_once" })).toBe("new_once");
	});

	test("the bot choice resolves like new_once and never to a pinned session", () => {
		const opened = { kind: "new_once" as const, createdSessionId: "s9" };
		expect(targetForChoice("bot", opened)).toEqual(opened);
		expect(targetForChoice("bot", undefined)).toEqual({ kind: "new_once" });
		expect(targetForChoice("bot", { kind: "session", sessionId: "s1" })).toEqual({ kind: "new_once" });
	});
});
