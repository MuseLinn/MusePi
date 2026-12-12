import { describe, expect, it } from "bun:test";
import {
	getPanelOccupancy,
	MAX_PANEL_WIDTH,
	MIN_CHAT_WIDTH,
	maxPanelWidth,
	PANEL_CARD_GUTTER_PX,
	PANEL_SEAM_GAP_PX,
	PANEL_WIDTH_COLLAPSE_PX,
	panelFits,
	panelRowWidth,
	setPanelOccupancy,
	subscribePanelOccupancy,
} from "@musepi/client-core/src/lib/panel-width";

/**
 * The chat column's minimum is the width that is never traded away.
 *
 * An earlier version floored the answer at the PANEL's minimum, which only moved
 * the violation: measured on the real shell at 980–1180px the chat column came
 * out 280–304px against its 320px floor while the panel held 260. The panel is
 * now the surface that gives way, and its own floor is the fold point
 * (`panelFits`), not a clamp.
 */
describe("maxPanelWidth", () => {
	it("caps the panel so the chat column keeps its minimum, gutters included", () => {
		// Wide window: row right edge 1520, chat column starts at 232. The seam
		// gap AND the panel's own two card gutters come off the room.
		expect(maxPanelWidth(1520, 232)).toBe(1520 - 232 - MIN_CHAT_WIDTH - PANEL_SEAM_GAP_PX - PANEL_CARD_GUTTER_PX * 2);
	});

	it("keeps the absolute maximum on a very wide window", () => {
		expect(maxPanelWidth(2400, 200)).toBe(MAX_PANEL_WIDTH);
	});

	it("gives the panel the room that is left, even below its own minimum", () => {
		// 600 - 500 - 320 - 16 is negative: no room at all, so the answer is 0
		// rather than a 260px panel eating the chat column.
		expect(maxPanelWidth(600, 500)).toBe(0);
		// 20px of room above the chat minimum: the panel is clamped to what fits.
		// 500 + minChat + seam + 20 = the panel's right edge.
		expect(maxPanelWidth(500 + MIN_CHAT_WIDTH + PANEL_SEAM_GAP_PX + PANEL_CARD_GUTTER_PX * 2 + 20, 500)).toBe(20);
	});

	it("falls back to the absolute maximum when the layout cannot be measured", () => {
		expect(maxPanelWidth(Number.NaN, 100)).toBe(MAX_PANEL_WIDTH);
	});
});

describe("panelFits", () => {
	it("folds below the width that still holds a usable surface", () => {
		expect(panelFits(PANEL_WIDTH_COLLAPSE_PX - 1)).toBe(false);
		expect(panelFits(PANEL_WIDTH_COLLAPSE_PX)).toBe(true);
		expect(panelFits(0)).toBe(false);
	});
});

/**
 * The session info dock budgets beside the panel, so it needs the panel's row
 * footprint from the panel rather than from a rect it measures itself: a rect
 * read during a drag would make the seat follow every frame of the resize.
 */
describe("panelRowWidth", () => {
	it("spends nothing while folded, and the card plus both gutters when docked", () => {
		expect(panelRowWidth({ open: false, maximized: false, width: 480 })).toBe(0);
		expect(panelRowWidth({ open: true, maximized: false, width: 480 })).toBe(480 + PANEL_CARD_GUTTER_PX * 2);
	});

	it("spends nothing while maximized: the float covers the chat instead of sitting beside it", () => {
		expect(panelRowWidth({ open: true, maximized: true, width: 900 })).toBe(0);
	});

	it("ignores a negative or unmeasured width instead of subtracting from the row", () => {
		expect(panelRowWidth({ open: true, maximized: false, width: -20 })).toBe(PANEL_CARD_GUTTER_PX * 2);
	});
});

describe("panel occupancy store", () => {
	it("notifies subscribers once per real change and stops after unsubscribe", () => {
		let calls = 0;
		const unsubscribe = subscribePanelOccupancy(() => {
			calls += 1;
		});
		setPanelOccupancy({ open: true, maximized: false, width: 400 });
		expect(calls).toBe(1);
		// Same answer again: nothing changed, so nothing re-renders.
		setPanelOccupancy({ open: true, maximized: false, width: 400 });
		expect(calls).toBe(1);
		expect(getPanelOccupancy()).toEqual({ open: true, maximized: false, width: 400 });

		setPanelOccupancy({ open: false, maximized: false, width: 0 });
		expect(calls).toBe(2);
		unsubscribe();
		setPanelOccupancy({ open: true, maximized: false, width: 400 });
		expect(calls).toBe(2);
		setPanelOccupancy({ open: false, maximized: false, width: 0 });
	});
});
