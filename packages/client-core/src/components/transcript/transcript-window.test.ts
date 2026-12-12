/**
 * The sliding window that replaced row virtualization.
 *
 * Virtualization mounted only the rows intersecting the viewport, which for this
 * transcript meant 5 rows swapped per frame — new rows entered the screen before
 * they were mounted, and the reader saw bare background until the next frame.
 * These assert the properties that make the window invisible instead: it is always
 * full, it moves in steps small enough to mount, and it follows an insertion.
 */
import { describe, expect, test } from "bun:test";
import {
	capWindowEnd,
	resolveTranscriptWindow,
	TRANSCRIPT_FIRST_FRAME_ROWS,
	TRANSCRIPT_WINDOW_MAX,
	TRANSCRIPT_WINDOW_SIZE,
	TRANSCRIPT_WINDOW_STEP,
	tailWindowStart,
	windowAfterPrepend,
	windowAround,
	windowEarlier,
	windowLater,
} from "./transcript-window";

const rows = (n: number) => Array.from({ length: n }, (_, i) => `row-${i}`);

describe("transcript window", () => {
	test("first-frame window is a strict prefix of the resting window", () => {
		// Cold mounts paint TRANSCRIPT_FIRST_FRAME_ROWS rows, then Transcript
		// expands upward to TRANSCRIPT_WINDOW_SIZE — the expansion delta must
		// stay positive and the first-frame start must be the expansion base.
		expect(TRANSCRIPT_FIRST_FRAME_ROWS).toBeLessThan(TRANSCRIPT_WINDOW_SIZE);
		expect(tailWindowStart(500, TRANSCRIPT_FIRST_FRAME_ROWS)).toBe(500 - TRANSCRIPT_FIRST_FRAME_ROWS);
		expect(tailWindowStart(10, TRANSCRIPT_FIRST_FRAME_ROWS)).toBe(0);
	});

	test("a window following the tail is exactly the newest rows", () => {
		const { visible, earlierCount, laterCount } = resolveTranscriptWindow(rows(500), {
			start: tailWindowStart(500),
			end: null,
		});
		expect(visible).toHaveLength(TRANSCRIPT_WINDOW_SIZE);
		expect(visible.at(-1)).toBe("row-499");
		expect(laterCount).toBe(0);
		expect(earlierCount).toBe(500 - TRANSCRIPT_WINDOW_SIZE);
	});

	test("a short transcript is drawn whole", () => {
		const { visible, earlierCount, laterCount } = resolveTranscriptWindow(rows(10), { start: 0, end: null });
		expect(visible).toHaveLength(10);
		expect(earlierCount).toBe(0);
		expect(laterCount).toBe(0);
	});

	test("scrolling up one step adds rows above and keeps the cap", () => {
		const start = { start: 300, end: 420 };
		const moved = windowEarlier(start, 500);
		expect(moved.start).toBe(300 - TRANSCRIPT_WINDOW_STEP);
		// Still inside the cap: nothing was dropped from the bottom.
		expect((moved.end ?? 500) - moved.start).toBeLessThanOrEqual(TRANSCRIPT_WINDOW_MAX);
	});

	test("a window at the cap drops from the far edge, never above the reader", () => {
		// At the cap, one step down must evict exactly one step from the top.
		const full = { start: 100, end: 100 + TRANSCRIPT_WINDOW_MAX };
		const moved = windowLater(full, 1000);
		expect(moved.start).toBe(100 + TRANSCRIPT_WINDOW_STEP);
		expect((moved.end ?? 0) - moved.start).toBe(TRANSCRIPT_WINDOW_MAX);
	});

	test("reaching the newest row makes the window follow again", () => {
		const moved = windowLater({ start: 800, end: 900 }, 905);
		// end reaches total, so it becomes null: the window grows with new rows
		// instead of freezing at the count it happened to have.
		expect(moved.end).toBeNull();
	});

	test("an insertion shifts the window so the reader stays on the same rows", () => {
		// Scrolled into history, then 40 older rows arrive from the paging load:
		// every visible row's index moved by 40, so the window must move too.
		const before = { start: 200, end: 320 };
		const after = windowAfterPrepend(before, 40, 540);
		expect(after.start).toBe(240);
		expect(after.end).toBe(360);
	});

	test("an insertion while following the tail keeps following", () => {
		const after = windowAfterPrepend({ start: 380, end: null }, 40, 540);
		expect(after.end).toBeNull();
	});

	test("a bounds that no longer fits falls back to the tail, never to an empty screen", () => {
		// A fold shrank the row count under the window: an empty result here would
		// paint nothing at all.
		const { visible, startIndex, endIndex } = resolveTranscriptWindow(rows(50), { start: 400, end: 520 });
		expect(visible.length).toBeGreaterThan(0);
		expect(startIndex).toBe(0);
		expect(endIndex).toBe(50);
	});

	test("an end below the start is treated as the tail too", () => {
		const { visible } = resolveTranscriptWindow(rows(100), { start: 80, end: 40 });
		expect(visible).toHaveLength(100);
	});

	test("a jump centres the target row", () => {
		const around = windowAround(500, 1000);
		const { visible } = resolveTranscriptWindow(rows(1000), around);
		expect(visible).toContain("row-500");
		// Centred: roughly half the window sits above the target.
		const offset = 500 - around.start;
		expect(offset).toBe(Math.floor(TRANSCRIPT_WINDOW_SIZE / 2));
	});

	test("the cap is never exceeded, in any direction", () => {
		let bounds = { start: 0, end: 700 as number | null };
		for (let i = 0; i < 40; i++) {
			bounds = capWindowEnd(windowLater(windowEarlier(bounds, 1000), 1000), 1000);
			expect((bounds.end ?? 1000) - bounds.start).toBeLessThanOrEqual(TRANSCRIPT_WINDOW_MAX);
		}
	});
});
