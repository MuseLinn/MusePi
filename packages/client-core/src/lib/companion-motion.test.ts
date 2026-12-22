import { describe, expect, it } from "bun:test";
import { blinkStageAt, motionTransform } from "./companion-motion";

describe("companion-motion", () => {
	it("produces volume-conserving squash at bob bottom and subtle stretch at bob top", () => {
		const motion = { bob: [4, 1000] as [number, number], squash: 0.3 };
		const top = motionTransform(motion, 250, 1, 200);
		const bottom = motionTransform(motion, 750, 1, 200);

		const topScale = /scale\(([\d.]+) ([\d.]+)\)/.exec(top);
		const bottomScale = /scale\(([\d.]+) ([\d.]+)\)/.exec(bottom);
		expect(topScale).not.toBeNull();
		expect(bottomScale).not.toBeNull();
		// Top stretches vertically (sy > 1, sx < 1).
		expect(Number(topScale![2])).toBeGreaterThan(1);
		expect(Number(topScale![1])).toBeLessThan(1);
		// Bottom squashes vertically (sy < 1, sx > 1).
		expect(Number(bottomScale![2])).toBeLessThan(1);
		expect(Number(bottomScale![1])).toBeGreaterThan(1);
	});

	it("drives 3-stage eyelid blinks and periodic double-blinks, disabling cleanly at 0ms", () => {
		expect(blinkStageAt(100, 0)).toBe("open");
		expect(blinkStageAt(10, 4000)).toBe("half");
		expect(blinkStageAt(80, 4000)).toBe("closed");
		expect(blinkStageAt(150, 4000)).toBe("half");
		expect(blinkStageAt(300, 4000)).toBe("open");
		// Cycle 4 triggers double-blink sequence.
		const base = 4 * 4000;
		expect(blinkStageAt(base + 10, 4000)).toBe("half");
		expect(blinkStageAt(base + 80, 4000)).toBe("closed");
		expect(blinkStageAt(base + 150, 4000)).toBe("half");
		expect(blinkStageAt(base + 210, 4000)).toBe("open");
		expect(blinkStageAt(base + 280, 4000)).toBe("half");
		expect(blinkStageAt(base + 340, 4000)).toBe("closed");
		expect(blinkStageAt(base + 410, 4000)).toBe("half");
		expect(blinkStageAt(base + 500, 4000)).toBe("open");
	});
});
