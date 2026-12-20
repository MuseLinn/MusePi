import { describe, expect, test } from "bun:test";
import {
	clampCaretRatio,
	shouldSnapCaret,
	snapDevicePx,
} from "./composer-smooth-caret";

describe("composer-smooth-caret helpers", () => {
	test("snaps coordinates to device pixel boundaries and clamps invalid DPR", () => {
		expect(snapDevicePx(10.33, 2)).toBe(10.5);
		expect(snapDevicePx(10.33, 1)).toBe(10);
		expect(snapDevicePx(10.26, 0)).toBe(10);
		expect(snapDevicePx(Number.NaN, 2)).toBe(0);
	});

	test("clamps horizontal caret ratio to keep snow shed away from rounded corners", () => {
		expect(clampCaretRatio(0, 400)).toBe(0.06);
		expect(clampCaretRatio(400, 400)).toBe(0.94);
		expect(clampCaretRatio(200, 400)).toBe(0.5);
		expect(clampCaretRatio(200, 0)).toBe(0.5);
	});

	test("snaps immediately on focus, scroll, empty reset, doc replacement, reduced motion, or huge jumps", () => {
		const base = {
			wasVisible: true,
			scrollOnly: false,
			becameEmpty: false,
			docReplaced: false,
			reducedMotion: false,
			prevX: 100,
			prevY: 20,
			nextX: 108,
			nextY: 20,
		};

		expect(shouldSnapCaret(base)).toBe(false);
		expect(shouldSnapCaret({ ...base, wasVisible: false })).toBe(true);
		expect(shouldSnapCaret({ ...base, scrollOnly: true })).toBe(true);
		expect(shouldSnapCaret({ ...base, becameEmpty: true })).toBe(true);
		expect(shouldSnapCaret({ ...base, docReplaced: true })).toBe(true);
		expect(shouldSnapCaret({ ...base, reducedMotion: true })).toBe(true);
		expect(shouldSnapCaret({ ...base, nextX: 900 })).toBe(true);
		expect(shouldSnapCaret({ ...base, nextY: 320 })).toBe(true);
	});
});
