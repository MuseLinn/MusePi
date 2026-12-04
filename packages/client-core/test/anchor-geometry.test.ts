import { describe, expect, it } from "bun:test";
import { captureTopAnchor, rowOffset, shiftCorrection } from "../src/components/transcript/anchor-geometry";

/** Minimal DOM stand-in: the module reads only rects and `dataset.entryKey`. */
function row(key: string, top: number, height: number): HTMLElement {
	const el = {
		dataset: { entryKey: key },
		getBoundingClientRect: () => ({
			top,
			bottom: top + height,
			height,
			left: 0,
			right: 0,
			width: 0,
			x: 0,
			y: top,
			toJSON: () => ({}),
		}),
	};
	return el as unknown as HTMLElement;
}

function scroller(top: number) {
	return {
		getBoundingClientRect: () => ({
			top,
			bottom: top + 500,
			height: 500,
			left: 0,
			right: 0,
			width: 0,
			x: 0,
			y: top,
			toJSON: () => ({}),
		}),
	} as unknown as HTMLElement;
}

function root(rows: HTMLElement[]): ParentNode {
	return {
		querySelectorAll: () => rows,
	} as unknown as ParentNode;
}

describe("captureTopAnchor", () => {
	it("captures the topmost row that is still visible", () => {
		// The reader's eye is on the first row whose bottom edge is still inside
		// the scrollport; a row scrolled entirely past it holds nothing.
		const s = scroller(100);
		const rows = [row("a", 40, 30), row("b", 70, 40), row("c", 110, 40)];
		// "a" ends at 70, above the scrollport top (100) → skipped.
		expect(captureTopAnchor(s, root(rows))).toEqual({ key: "b", top: -30 });
	});

	it("opts out when no row is visible or layout is absent", () => {
		// jsdom reports every box as zero: that must not look like "the reader is
		// at row 0", which would freeze the wrong anchor.
		expect(captureTopAnchor(scroller(0), root([]))).toBeNull();
		expect(captureTopAnchor(scroller(0), root([row("a", 0, 0)]))).toBeNull();
	});
});

describe("rowOffset", () => {
	it("reports where the tracked row sits now", () => {
		const s = scroller(100);
		expect(rowOffset(s, root([row("a", 130, 40)]), "a")).toBe(30);
	});

	it("reports null once the row unmounted", () => {
		// An unmounted row cannot hold the reader; the caller must treat this as
		// "anchor gone", never as "unchanged".
		expect(rowOffset(scroller(100), root([]), "a")).toBeNull();
		expect(rowOffset(scroller(100), root([row("a", 130, 40)]), "missing")).toBeNull();
	});
});

describe("shiftCorrection", () => {
	it("moves the scroll in the direction that undoes the drift", () => {
		// A row that drifted DOWN (current > wanted) needs a LARGER scrollTop. The
		// negated version of this made the row run away instead of holding — the
		// same sign trap the disclosure hold hit.
		expect(shiftCorrection(200, 100)).toBe(100);
		expect(shiftCorrection(100, 200)).toBe(-100);
		// Sub-pixel noise must not cause a scroll write.
		expect(shiftCorrection(100.4, 100)).toBe(0);
	});
});
