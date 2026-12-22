import { describe, expect, it } from "bun:test";
import { spinDelta } from "./sliding-number";

describe("SlidingNumber spinDelta (30-slot direction-aware odometer)", () => {
	it("returns 0 when the digit is unchanged", () => {
		expect(spinDelta(5, 5, 1)).toBe(0);
		expect(spinDelta(0, 0, -1)).toBe(0);
	});

	it("rolls forward across 9 -> 0 when value increases", () => {
		expect(spinDelta(9, 0, 1)).toBe(1);
		expect(spinDelta(8, 2, 1)).toBe(4);
		expect(spinDelta(2, 7, 1)).toBe(5);
	});

	it("rolls backward across 0 -> 9 when value decreases", () => {
		expect(spinDelta(0, 9, -1)).toBe(-1);
		expect(spinDelta(2, 8, -1)).toBe(-4);
		expect(spinDelta(7, 2, -1)).toBe(-5);
	});
});
