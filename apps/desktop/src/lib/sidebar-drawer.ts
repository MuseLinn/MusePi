import {
	CARD_GUTTER_PX,
	MIN_CHAT_WIDTH_PX,
	PANEL_RAIL_WIDTH_PX,
	PANEL_WIDTH_MIN_PX,
	RAIL_WIDTH_PX,
} from "@musepi/client-core/src/lib/layout-metrics";

/**
 * Viewport width below which the sidebar becomes an overlay drawer.
 *
 * The drawer threshold is NOT a fixed window breakpoint: a docked sidebar
 * plus a docked panel could squeeze the session column below the width it
 * needs to stay readable while the window itself was still "wide". Reserving
 * the session minimum (and the panel minimum when the panel is docked) means
 * the sidebar folds exactly when its slot would steal that width.
 */
export function sidebarDrawerThreshold(sideWidth: number, panelOpen: boolean): number {
	// Every gap the docked row spends, counted from a measured shell rather than
	// derived: at 800px the chat column starts 348px in (rail 52 + 5 gutters +
	// sidebar 256) and ends 61px before the window's right edge (2 gutters + the
	// 44px rail). Seven gutters in total.
	//
	// The trail was `CARD_GUTTER_PX * 3` and then `* 4`, each time short of the
	// real thing: the session card carries a gutter on BOTH sides of both seams,
	// so a window that "fit" by the formula still left the chat column under its
	// minimum (measured: 374 against 400 at 800px).
	const gutters = CARD_GUTTER_PX * 7;
	// One pixel of rounding: the measured need was 809 and the sum lands on 808,
	// because the cards round their edges independently. Reserving it keeps the
	// answer on the safe side of the chat column's floor.
	const rounding = 1;
	return (
		RAIL_WIDTH_PX +
		sideWidth +
		MIN_CHAT_WIDTH_PX +
		PANEL_RAIL_WIDTH_PX +
		gutters +
		rounding +
		(panelOpen ? PANEL_WIDTH_MIN_PX : 0)
	);
}
