import { describe, expect, test } from "bun:test";
import { computePointerLight } from "./pointer-light-bus";

describe("pointer-light-bus", () => {
	const rect = { left: 100, top: 100, width: 200, height: 100 };

	test("reports full spotlight strength and edge intensity when pointer is inside", () => {
		const result = computePointerLight(150, 140, rect, 160, 0.25);
		expect(result.inside).toBe(true);
		expect(result.localX).toBe(50);
		expect(result.localY).toBe(40);
		expect(result.strength).toBe(1);
		expect(result.edgeAlpha).toBe(1);
	});

	test("attenuates near-field rim glow smoothly across adjacent surfaces", () => {
		const near = computePointerLight(380, 150, rect, 160, 0.2);
		expect(near.inside).toBe(false);
		expect(near.strength).toBe(0.2);
		expect(near.edgeAlpha).toBeCloseTo(0.5, 3);

		const far = computePointerLight(600, 150, rect, 160, 0.2);
		expect(far.inside).toBe(false);
		expect(far.edgeAlpha).toBe(0);
	});
});
