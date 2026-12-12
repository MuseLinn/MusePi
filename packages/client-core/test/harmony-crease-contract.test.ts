import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract for the fold crease rectangle (`creaseRectOf` in the harmony
 * shell's window-model).
 *
 * `display.getCurrentFoldCreaseRegion()` reports in the display's natural
 * portrait space even when the window runs landscape. Measured on a real
 * Pura X Max (2026-12-12), both half-fold postures arrived as the same
 * portrait horizontal band — {left: 0, top: 511, width: 782, height: 84} —
 * including the book posture in a landscape window, where the band should
 * have been the vertical strip {left: 511, top: 0, width: 84, height: 782}.
 * The fix transposes the rect for a landscape window at parse time; this
 * test pins both calibrations against the REAL source (transpiled and
 * evaluated), so disabling the transpose turns it red.
 */
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const MODEL_SRC = readFileSync(join(HARMONY, "entry/src/main/ets/common/window-model.ets"), "utf8");
const ENTRY_SRC = readFileSync(join(HARMONY, "entry/src/main/ets/entryability/EntryAbility.ets"), "utf8");

interface CreaseRect {
	left: number;
	top: number;
	width: number;
	height: number;
	vertical: boolean;
}

type CreaseRectOf = (
	leftPx: number,
	topPx: number,
	widthPx: number,
	heightPx: number,
	scale: number,
	landscape: boolean,
) => CreaseRect;

function loadCreaseRectOf(): CreaseRectOf {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(MODEL_SRC).replace(/^export\s+/gm, "");
	const factory = new Function(`${js}\nreturn creaseRectOf;`) as () => CreaseRectOf;
	return factory();
}

const creaseRectOf = loadCreaseRectOf();

// The band the hardware reported, in px at density 3, for BOTH postures.
const PX = { left: 0, top: 511 * 3, width: 782 * 3, height: 84 * 3 };

describe("creaseRectOf lands in window space", () => {
	test("portrait window: the laptop-posture band passes through unchanged", () => {
		// Calibration ①: portrait window, hinge across the middle.
		expect(creaseRectOf(PX.left, PX.top, PX.width, PX.height, 3, false)).toEqual({
			left: 0,
			top: 511,
			width: 782,
			height: 84,
			vertical: false,
		});
	});

	test("landscape window: the same band transposes to the vertical strip", () => {
		// Calibration ②: landscape window, book posture. Same hardware rect,
		// transposed into window space.
		expect(creaseRectOf(PX.left, PX.top, PX.width, PX.height, 3, true)).toEqual({
			left: 511,
			top: 0,
			width: 84,
			height: 782,
			vertical: true,
		});
	});

	test("transpose is an axis swap, not a hard-coded rotation", () => {
		// A rect that arrives vertical transposes to horizontal in landscape.
		expect(creaseRectOf(100, 0, 84, 1106, 1, true)).toEqual({
			left: 0,
			top: 100,
			width: 1106,
			height: 84,
			vertical: false,
		});
	});

	test("a non-positive scale falls back to 1 instead of dividing by zero", () => {
		expect(creaseRectOf(0, 511, 782, 84, 0, false)).toEqual({
			left: 0,
			top: 511,
			width: 782,
			height: 84,
			vertical: false,
		});
	});
});

describe("the ability feeds the window orientation in", () => {
	test("publishFoldCrease derives landscape from the window rect", () => {
		expect(ENTRY_SRC).toMatch(/size\.width > size\.height/);
		expect(ENTRY_SRC).toMatch(/creaseRectOf\(rect\.left, rect\.top, rect\.width, rect\.height, scale, landscape\)/);
	});
});
