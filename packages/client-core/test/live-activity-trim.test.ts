import { describe, expect, test } from "bun:test";
import {
	LIVE_ACTIVITY_ROWS_UNLIMITED,
	type LiveTrimUnit,
	planLiveActivityTrim,
} from "../src/components/transcript/round-collapse";

/**
 * Running-turn tail trim (display.liveActivityRows).
 *
 * A turn that runs for minutes streams a row per tool call, so the transcript
 * scrolls away from the work. Trimming to the latest units holds the tail
 * still while the count keeps the earlier ones accounted for.
 *
 * The contract that matters is which units are dropped: only whole units in
 * the in-flight span (a tool run is one unit — the boundary never splits a
 * run), and never more than there are. Off by default — a running turn stays
 * fully expanded unless the user asks otherwise, because watching the agent
 * work is the transcript.
 */

/** One standalone work row per unit, idxs given explicitly. */
const rows = (...idxs: number[]): LiveTrimUnit[] => idxs.map(startIdx => ({ startIdx, entryRows: 1, visualRows: 1 }));

describe("planLiveActivityTrim", () => {
	test("is off by default — a short running turn stays fully expanded", () => {
		expect(LIVE_ACTIVITY_ROWS_UNLIMITED).toBe(0);
		expect(planLiveActivityTrim(rows(1, 2, 3, 4, 5), LIVE_ACTIVITY_ROWS_UNLIMITED)).toBeNull();
	});

	test("keeps the tail and counts what it dropped", () => {
		const trim = planLiveActivityTrim(rows(10, 11, 12, 13, 14, 15, 16, 17, 18, 19), 7);
		// 10 units, 7 visible → the first 3 fold behind the count.
		expect(trim).toEqual({ firstVisibleIdx: 13, hiddenCount: 3 });
	});

	test("does nothing when the units already fit", () => {
		// Trimming to a count equal to (or above) the visual count would add a
		// "+0 more" line and hide nothing.
		expect(planLiveActivityTrim(rows(1, 2, 3), 3)).toBeNull();
		expect(planLiveActivityTrim(rows(1, 2, 3), 10)).toBeNull();
	});

	test("holds the newest unit when asked for one", () => {
		// The strictest setting: a reader watching only the current step.
		expect(planLiveActivityTrim(rows(5, 6, 7, 8), 1)).toEqual({ firstVisibleIdx: 8, hiddenCount: 3 });
	});

	test("treats a negative setting as off rather than hiding everything", () => {
		// A hand-edited config must not blank the transcript.
		expect(planLiveActivityTrim(rows(1, 2, 3), -1)).toBeNull();
	});

	test("an empty span never produces a dangling first row", () => {
		expect(planLiveActivityTrim([], 7)).toBeNull();
	});

	test("never splits a run: the boundary lands on a unit start and counts entry rows", () => {
		// A collapsed run of 40 entry rows paints ONE summary line. With a
		// budget of 3 visual rows: run(1 line) + two standalone rows fit, so
		// the run stays whole and visible instead of being cut mid-run.
		const units: LiveTrimUnit[] = [
			{ startIdx: 10, entryRows: 40, visualRows: 1 },
			{ startIdx: 50, entryRows: 1, visualRows: 1 },
			{ startIdx: 51, entryRows: 1, visualRows: 1 },
		];
		expect(planLiveActivityTrim(units, 3)).toBeNull();

		// Budget 2: the run drops whole (40 entry rows behind the count) and
		// the boundary is the next unit's start — never inside the run.
		expect(planLiveActivityTrim(units, 2)).toEqual({ firstVisibleIdx: 50, hiddenCount: 40 });
	});

	test("an expanded run counts its entry rows against the budget", () => {
		const units: LiveTrimUnit[] = [
			{ startIdx: 1, entryRows: 1, visualRows: 1 },
			{ startIdx: 2, entryRows: 6, visualRows: 6 },
			{ startIdx: 8, entryRows: 1, visualRows: 1 },
		];
		// Budget 8: everything fits (1 + 6 + 1).
		expect(planLiveActivityTrim(units, 8)).toBeNull();
		// Budget 7: tail(1) + run(6) = 7 fits; the leading standalone drops.
		expect(planLiveActivityTrim(units, 7)).toEqual({ firstVisibleIdx: 2, hiddenCount: 1 });
		// Budget 6: run(6) + tail(1) = 7 > 6 — drop the run whole rather than
		// trimming into it; only the tail unit stays.
		expect(planLiveActivityTrim(units, 6)).toEqual({ firstVisibleIdx: 8, hiddenCount: 7 });
	});

	test("the tail unit is kept whole even when it alone exceeds the budget", () => {
		const units: LiveTrimUnit[] = [
			{ startIdx: 1, entryRows: 1, visualRows: 1 },
			{ startIdx: 2, entryRows: 30, visualRows: 30 },
		];
		expect(planLiveActivityTrim(units, 5)).toEqual({ firstVisibleIdx: 2, hiddenCount: 1 });
	});
});
