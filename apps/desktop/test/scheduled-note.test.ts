/**
 * The note a finished run leaves behind.
 *
 * What made the old cron toast useless is pinned here: it shared one dedupe
 * key with every session completion, so a routine's result replaced the
 * previous one and read as "app"; its title was a template and its body was the
 * task name. These assertions are about the four facts that make a routine's
 * history readable later — who ran, what it said, which conversation, and one
 * row per run.
 */
import { describe, expect, test } from "bun:test";
import { isSettledRun, scheduledRunNote } from "@musepi/client-core/src/lib/scheduled-note";

const base = {
	taskId: "task-1",
	taskName: "Morning queue check",
	runId: "run-1",
	status: "success",
	fallbackTitle: "Task Center",
	fallbackBody: "Scheduled task completed",
};

describe("a scheduled run's note", () => {
	test("names the routine and carries what it said", () => {
		const note = scheduledRunNote({ ...base, summary: "queue is empty" });
		expect(note.title).toBe("Morning queue check");
		expect(note.message).toBe("queue is empty");
		expect(note.kind).toBe("success");
	});

	test("reads as a cron note, not as an app notice", () => {
		const note = scheduledRunNote({ ...base, summary: "done" });
		// The origin axis is what the inbox filters on; the old toast derived
		// "app" from its shared key and could never be found under a schedule.
		expect(note.origin).toBe("cron");
		expect(note.channel).toBe("cron");
	});

	test("one routine's runs stack, and one run is one row", () => {
		const first = scheduledRunNote({ ...base, runId: "run-1", summary: "one" });
		const second = scheduledRunNote({ ...base, runId: "run-2", summary: "two" });
		expect(first.group).toBe(second.group);
		expect(first.dedupeKey).not.toBe(second.dedupeKey);
	});

	test("two routines never share a deck", () => {
		const mine = scheduledRunNote({ ...base, summary: "a" });
		const other = scheduledRunNote({ ...base, taskId: "task-2", taskName: "Nightly", summary: "b" });
		expect(mine.group).not.toBe(other.group);
	});

	test("a failure's body is the failure, and what it said becomes detail", () => {
		const note = scheduledRunNote({
			...base,
			status: "error",
			error: "model refused",
			summary: "still checking",
		});
		expect(note.kind).toBe("error");
		expect(note.message).toBe("model refused");
		expect(note.details).toBe("still checking");
	});

	test("a failure with nothing said has no empty detail", () => {
		const note = scheduledRunNote({ ...base, status: "error", error: "model refused" });
		expect(note.details).toBeUndefined();
	});

	test("a run that said nothing gets the caller's sentence, not an empty card", () => {
		const note = scheduledRunNote({ ...base });
		expect(note.message).toBe("Scheduled task completed");
	});

	test("an unnamed task falls back to the caller's title", () => {
		const note = scheduledRunNote({ ...base, taskName: "   " });
		expect(note.title).toBe("Task Center");
	});

	test("the note carries the conversation only when the daemon named one", () => {
		expect(scheduledRunNote({ ...base, sessionId: "session-9" }).sessionId).toBe("session-9");
		expect(scheduledRunNote(base).sessionId).toBeUndefined();
	});

	test("only a settled run is worth a note", () => {
		expect(isSettledRun("success")).toBe(true);
		expect(isSettledRun("error")).toBe(true);
		// A run still in flight has no outcome to report, and announcing it would
		// put a note in the feed for every poll tick.
		expect(isSettledRun("running")).toBe(false);
	});
});
