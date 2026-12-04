import { describe, expect, it } from "bun:test";
import { HOLD_MS, holdCorrection } from "../src/components/transcript/hold-scroll";

describe("holdCorrection", () => {
	it("moves scrollTop by the drift, not against it", () => {
		// A row's offset inside the scroller is `constant - scrollTop`. A row that
		// drifted DOWN (current 200 while it belongs at 100) is fixed by scrolling
		// FURTHER DOWN, so the delta is positive. The reverse sign makes the row
		// run away from where the reader clicked — the defect this pins.
		expect(holdCorrection(200, 100)).toBe(100);
		expect(holdCorrection(100, 200)).toBe(-100);
		// A row already where it belongs needs no write at all: sub-pixel noise
		// must not cause a scroll event per frame.
		expect(holdCorrection(100.4, 100)).toBe(0);
	});

	it("holds for a window at least as long as the disclosure track", () => {
		// The track's transition is 220ms; a shorter hold lets the tail of the
		// animation carry the row away after the loop has stopped.
		expect(HOLD_MS).toBeGreaterThanOrEqual(220);
	});
});
