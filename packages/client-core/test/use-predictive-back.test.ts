import { describe, expect, test } from "bun:test";
import { predictiveBackStyle } from "../src/lib/use-predictive-back";

describe("predictiveBackStyle", () => {
	test("clamps progress into [0, 1] and handles non-finite input", () => {
		expect(predictiveBackStyle(-0.4, "left")).toEqual({
			transform: "translateX(0px) scale(1)",
			radiusFactor: 0,
		});
		expect(predictiveBackStyle(1.8, "left")).toEqual({
			transform: "translateX(8px) scale(0.9)",
			radiusFactor: 1,
		});
		expect(predictiveBackStyle(Number.NaN, "right")).toEqual({
			transform: "translateX(0px) scale(1)",
			radiusFactor: 0,
		});
	});

	test("uses positive X shift for left edge and negative X shift for right edge", () => {
		expect(predictiveBackStyle(0.5, "left")).toEqual({
			transform: "translateX(4px) scale(0.95)",
			radiusFactor: 0.5,
		});
		expect(predictiveBackStyle(0.5, "right")).toEqual({
			transform: "translateX(-4px) scale(0.95)",
			radiusFactor: 0.5,
		});
	});
});
