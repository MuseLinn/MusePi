import { describe, expect, test } from "bun:test";
import { createThresholdHaptic } from "../src/lib/haptic-moments";

describe("createThresholdHaptic", () => {
	test("fires once on upward crossing and ignores further movement above threshold", () => {
		let count = 0;
		const detent = createThresholdHaptic({ threshold: 56, hysteresis: 8, fire: () => count++ });
		expect(detent.update(20)).toBe(false);
		expect(detent.update(55.9)).toBe(false);
		expect(detent.update(56)).toBe(true);
		expect(detent.update(72)).toBe(false);
		expect(detent.update(58)).toBe(false);
		expect(count).toBe(1);
	});

	test("suppresses jitter inside the hysteresis band", () => {
		let count = 0;
		const detent = createThresholdHaptic({ threshold: 100, hysteresis: 10, fire: () => count++ });
		expect(detent.update(100)).toBe(true);
		expect(detent.update(95)).toBe(false);
		expect(detent.update(91)).toBe(false);
		expect(detent.update(105)).toBe(false);
		expect(count).toBe(1);
	});

	test("re-arms after falling to threshold - hysteresis and fires again on next crossing", () => {
		let count = 0;
		const detent = createThresholdHaptic({ threshold: 100, hysteresis: 10, fire: () => count++ });
		expect(detent.update(102)).toBe(true);
		expect(detent.update(90)).toBe(false);
		expect(detent.update(101)).toBe(true);
		expect(count).toBe(2);
	});

	test("reset clears latch immediately regardless of hysteresis", () => {
		let count = 0;
		const detent = createThresholdHaptic({ threshold: 50, fire: () => count++ });
		expect(detent.update(50)).toBe(true);
		detent.reset();
		expect(detent.update(50)).toBe(true);
		expect(count).toBe(2);
	});
});
