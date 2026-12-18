import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { capsuleWindowSize, PET_CAPSULE_WINDOW_PAD } from "../src/lib/pet-capsule-frame";

const require = createRequire(import.meta.url);
const { anchoredPetFrame } = require("../electron/pet-frame.cjs") as {
	anchoredPetFrame(input: {
		current: { x: number; y: number; width: number; height: number };
		size: { width: number; height: number };
		workArea: { x: number; y: number; width: number; height: number };
	}): { x: number; y: number; width: number; height: number };
};

function box(left: number, top: number, width: number, height: number) {
	return { left, top, right: left + width, bottom: top + height, width, height };
}

describe("W526 capsule window sizing", () => {
	test("rest pill shrink-wraps to pill + padding (no classic panel box)", () => {
		const size = capsuleWindowSize({ pill: box(100, 40, 148, 48) });
		expect(size).toEqual({
			width: 148 + PET_CAPSULE_WINDOW_PAD.x * 2,
			height: 48 + PET_CAPSULE_WINDOW_PAD.top + PET_CAPSULE_WINDOW_PAD.bottom,
		});
		expect(size!.height).toBeLessThan(80);
	});

	test("expanded quickbar adds its height; a right-overhanging badge widens both sides around the pill center", () => {
		const rest = capsuleWindowSize({ pill: box(100, 40, 148, 48) })!;
		const expanded = capsuleWindowSize({
			pill: box(100, 40, 176, 48),
			quickbar: box(116, 96, 144, 24),
		})!;
		expect(expanded.width).toBe(176 + PET_CAPSULE_WINDOW_PAD.x * 2);
		expect(expanded.height).toBe(48 + 8 + 24 + PET_CAPSULE_WINDOW_PAD.top + PET_CAPSULE_WINDOW_PAD.bottom);
		expect(expanded.height - rest.height).toBe(32);

		const withBadge = capsuleWindowSize({
			pill: box(100, 40, 148, 48),
			badge: box(240, 40, 28, 22), // 8px beyond the pill's right edge (248)
		})!;
		// Center stays at pill center (174); right extent is 268 → half = 94.
		expect(withBadge.width).toBe(94 * 2 + PET_CAPSULE_WINDOW_PAD.x * 2);
		expect(withBadge.width).toBeGreaterThan(rest.width);
	});

	test("a zero-height hidden quickbar and an unlaid pill report nothing / ignore the hidden bar", () => {
		expect(capsuleWindowSize({ pill: box(0, 0, 0, 0) })).toBeNull();
		const size = capsuleWindowSize({ pill: box(0, 0, 148, 48), quickbar: box(0, 50, 140, 0) })!;
		expect(size.height).toBe(48 + PET_CAPSULE_WINDOW_PAD.top + PET_CAPSULE_WINDOW_PAD.bottom);
	});
});

describe("W526 pet window anchoring", () => {
	const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

	test("resizes keep the bottom-center anchored", () => {
		const current = { x: 1584, y: 734, width: 320, height: 290 };
		const next = anchoredPetFrame({ current, size: { width: 172, height: 68 }, workArea });
		expect(next).toEqual({ x: 1658, y: 956, width: 172, height: 68 });
		expect(next.x + next.width / 2).toBe(current.x + current.width / 2);
		expect(next.y + next.height).toBe(current.y + current.height);
	});

	test("expansion grows upward without leaving the work area; clamping never pushes past an edge", () => {
		const current = { x: 1658, y: 956, width: 172, height: 68 };
		const expanded = anchoredPetFrame({ current, size: { width: 200, height: 108 }, workArea });
		expect(expanded).toEqual({ x: 1644, y: 916, width: 200, height: 108 });
		const bottomEdge = anchoredPetFrame({
			current: { x: 1660, y: 980, width: 200, height: 60 },
			size: { width: 240, height: 130 },
			workArea,
		});
		expect(bottomEdge.y + bottomEdge.height).toBe(1040);
		expect(bottomEdge.x + bottomEdge.width).toBeLessThanOrEqual(1920);
		const rightEdge = anchoredPetFrame({
			current: { x: 1820, y: 900, width: 90, height: 60 },
			size: { width: 160, height: 72 },
			workArea,
		});
		expect(rightEdge.x + rightEdge.width).toBe(1920);
	});

	test("multi-display negative origins and oversized requests stay inside the display", () => {
		const leftDisplay = { x: -1280, y: 0, width: 1280, height: 1024 };
		const placed = anchoredPetFrame({
			current: { x: -200, y: 900, width: 172, height: 68 },
			size: { width: 300, height: 80 },
			workArea: leftDisplay,
		});
		expect(placed.x).toBeGreaterThanOrEqual(-1280);
		expect(placed.x + placed.width).toBeLessThanOrEqual(0);
		expect(placed.y + placed.height).toBe(968);
		expect(placed.y).toBeGreaterThanOrEqual(leftDisplay.y);
		expect(placed.y + placed.height).toBeLessThanOrEqual(leftDisplay.y + leftDisplay.height);
		const capped = anchoredPetFrame({
			current: { x: 100, y: 100, width: 320, height: 290 },
			size: { width: 4000, height: 4000 },
			workArea,
		});
		expect(capped).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });
	});
});
