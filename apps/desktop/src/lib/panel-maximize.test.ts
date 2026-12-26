import { describe, expect, it } from "bun:test";
import { panelSeamX, seamAnchorRight } from "@musepi/client-core/src/lib/panel-maximize";

/**
 * The right panel's width grip sits in the middle of the gap between the scene
 * card (or the docked session-info card beside it) and the panel. `null` is
 * the contract that hides the band: a band left at its previous seam is the
 * reported "握把错位" after a scene swap.
 */
describe("panelSeamX", () => {
	it("sits in the middle of the card/panel gap", () => {
		expect(panelSeamX({ right: 1000 }, { left: 1016 }, 1600)).toBe(1008);
	});

	it("places nothing without a card", () => {
		expect(panelSeamX(null, { left: 1016 }, 1600)).toBeNull();
	});

	it("places nothing when the card is parked off-screen", () => {
		expect(panelSeamX({ right: 0 }, { left: 1016 }, 1600)).toBeNull();
		expect(panelSeamX({ right: 1600 }, { left: 0 }, 1600)).toBeNull();
	});

	it("keeps the seam when the panel covers the card (maximized)", () => {
		// Worst case for the old `cardRect.right >= panelRect.left` guard: a
		// left-parked scene card under a maximized panel still has a seam.
		expect(panelSeamX({ right: 1200 }, { left: 280 }, 1600)).toBe(740);
	});
});

describe("seamAnchorRight", () => {
	it("uses the docked session-info card right edge when the seat is open", () => {
		expect(seamAnchorRight({ right: 700 }, { right: 1004, width: 304, height: 600 }, { right: 996 })).toEqual({
			right: 996,
		});
	});

	it("clips to the seat edge while the session-info seat is shrinking closed", () => {
		expect(seamAnchorRight({ right: 860 }, { right: 1004, width: 144, height: 600 }, { right: 1148 })).toEqual({
			right: 1004,
		});
	});

	it("falls back to the scene card when the seat is closed or absent", () => {
		expect(seamAnchorRight({ right: 1000 }, { right: 1000, width: 0, height: 600 }, { right: 1000 })).toEqual({
			right: 1000,
		});
		expect(seamAnchorRight({ right: 1000 }, null, null)).toEqual({ right: 1000 });
		expect(seamAnchorRight(null, null, null)).toBeNull();
	});
});
