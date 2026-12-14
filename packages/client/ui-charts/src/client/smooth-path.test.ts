import { describe, expect, test } from "bun:test";
import { smoothLinePath } from "./smooth-path";

describe("smoothLinePath", () => {
	test("degenerate inputs stay literal", () => {
		expect(smoothLinePath([])).toBe("");
		expect(smoothLinePath([{ x: 10, y: 20 }])).toBe("M10.00,20.00");
		expect(
			smoothLinePath([
				{ x: 0, y: 0 },
				{ x: 30, y: 10 },
			]),
		).toBe("M0.00,0.00 L30.00,10.00");
	});

	test("the curve starts and ends exactly on the endpoints", () => {
		const d = smoothLinePath([
			{ x: 0, y: 40 },
			{ x: 10, y: 10 },
			{ x: 20, y: 30 },
			{ x: 30, y: 5 },
		]);
		expect(d.startsWith("M0.00,40.00 C")).toBe(true);
		expect(d.endsWith("30.00,5.00")).toBe(true);
		// One cubic segment per interval.
		expect(d.split(" C")).toHaveLength(4 - 1 + 1);
	});

	test("every interior point is an exact segment endpoint", () => {
		const d = smoothLinePath([
			{ x: 0, y: 0 },
			{ x: 10, y: 20 },
			{ x: 20, y: 0 },
			{ x: 30, y: 20 },
		]);
		for (const p of ["10.00,20.00", "20.00,0.00"]) expect(d).toContain(p);
	});
});
