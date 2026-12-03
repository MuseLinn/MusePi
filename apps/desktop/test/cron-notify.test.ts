/**
 * Which finished runs are news.
 *
 * The old rule was an in-memory set of run ids plus a first-poll baseline: it
 * answered "already told you" only while the window stayed open, so a routine
 * that ran while the app was closed was absorbed on the next launch and never
 * mentioned. These assertions pin the timestamp rule that replaced it.
 */
import { describe, expect, test } from "bun:test";
import { observeCronRuns, runsSince } from "../src/lib/cron-notify";

const run = (id: string, taskId: string, finishedAt: number, status = "success") => ({
	id,
	taskId,
	status,
	finishedAt,
});

describe("runs since the mark", () => {
	test("a run that settled after the mark is news", () => {
		expect(runsSince([run("a", "t1", 200)], 100).map(r => r.id)).toEqual(["a"]);
	});

	test("a run at or before the mark is not", () => {
		expect(runsSince([run("a", "t1", 100), run("b", "t2", 50)], 100)).toEqual([]);
	});

	test("a run still in flight is never news", () => {
		// `finishedAt` is what the mark compares; a running row has none, and its
		// terminal transition is a later poll's news.
		expect(runsSince([{ id: "a", taskId: "t1", status: "running" }], 0)).toEqual([]);
	});

	test("several runs of one routine announce only the newest", () => {
		// A week away leaves one note per routine, not one per occurrence: the
		// older runs would stack into the same deck and say nothing new.
		const fresh = runsSince([run("a", "t1", 200), run("b", "t1", 300), run("c", "t2", 250)], 100);
		expect(fresh.map(r => r.id)).toEqual(["c", "b"]);
	});

	test("news is ordered oldest first, so the feed reads as a timeline", () => {
		const fresh = runsSince([run("late", "t1", 400), run("early", "t2", 200)], 100);
		expect(fresh.map(r => r.id)).toEqual(["early", "late"]);
	});

	test("a failure is news like any other settled run", () => {
		expect(runsSince([run("a", "t1", 200, "error")], 100).map(r => r.id)).toEqual(["a"]);
	});
});

describe("one poll", () => {
	test("the first observation of a profile adopts what is already there", () => {
		// No mark means no history of having been told: replaying a backlog on a
		// fresh install would open the app with a week of old results.
		const observation = observeCronRuns([run("a", "t1", 200)], undefined, 1_000);
		expect(observation.fresh).toEqual([]);
		expect(observation.mark).toBe(1_000);
	});

	test("a later poll compares against the mark it was given", () => {
		const observation = observeCronRuns([run("a", "t1", 1_500)], 1_000, 2_000);
		expect(observation.fresh.map(r => r.id)).toEqual(["a"]);
		expect(observation.mark).toBe(2_000);
	});

	test("the mark is the observation time, not the newest run's end", () => {
		// A run settling between the response and this line is still newer than
		// the mark, so the next poll reports it instead of losing it.
		const observation = observeCronRuns([run("a", "t1", 1_200)], 1_000, 2_000);
		expect(observation.mark).toBe(2_000);
	});
});

describe("a silent routine", () => {
	test("is never news, even when it settled after the mark", () => {
		// KiroCrew's `job.silent`: the run still happens in its conversation, and
		// only the announcement is dropped. A chatty routine must not be able to
		// turn the center into a ticker.
		expect(runsSince([run("a", "quiet", 200)], 100, new Set(["quiet"]))).toEqual([]);
	});

	test("does not silence its neighbours", () => {
		const fresh = runsSince([run("a", "quiet", 200), run("b", "loud", 210)], 100, new Set(["quiet"]));
		expect(fresh.map(r => r.id)).toEqual(["b"]);
	});

	test("is skipped on the first observation too", () => {
		const observation = observeCronRuns([run("a", "quiet", 200)], undefined, 1_000, new Set(["quiet"]));
		expect(observation.fresh).toEqual([]);
		expect(observation.mark).toBe(1_000);
	});
});
