import { describe, expect, it } from "bun:test";
import {
	CARD_GUTTER_PX,
	MIN_CHAT_WIDTH_PX,
	PANEL_RAIL_WIDTH_PX,
	PANEL_WIDTH_MIN_PX,
	RAIL_WIDTH_PX,
} from "@musepi/client-core/src/lib/layout-metrics";

import { sidebarDrawerThreshold } from "../src/lib/sidebar-drawer";

/**
 * Rails, the panel rail and the gutters the docked row spends.
 *
 * Derived from the SAME constants the helper reads, never restated: this file
 * used to hard-code `FRAME = 120` (rail 52 + panel rail 44 + 24), which drifted
 * the moment the row's gutter count changed from three to seven and turned a
 * correct implementation into two red tests.
 */
const FRAME = RAIL_WIDTH_PX + PANEL_RAIL_WIDTH_PX + CARD_GUTTER_PX * 7 + 1;

describe("sidebarDrawerThreshold", () => {
	it("reserves the session minimum when no panel is docked", () => {
		expect(sidebarDrawerThreshold(256, false)).toBe(FRAME + 256 + MIN_CHAT_WIDTH_PX);
	});

	it("adds the docked panel's minimum when the panel is open", () => {
		expect(sidebarDrawerThreshold(256, true)).toBe(FRAME + 256 + MIN_CHAT_WIDTH_PX + PANEL_WIDTH_MIN_PX);
	});

	it("tracks a dragged sidebar width", () => {
		expect(sidebarDrawerThreshold(420, false) - sidebarDrawerThreshold(180, false)).toBe(240);
	});
});
