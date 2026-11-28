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
	// Gutters on both sides of the session card, plus the panel's own card.
	return (
		RAIL_WIDTH_PX +
		sideWidth +
		MIN_CHAT_WIDTH_PX +
		PANEL_RAIL_WIDTH_PX +
		CARD_GUTTER_PX * 3 +
		(panelOpen ? PANEL_WIDTH_MIN_PX : 0)
	);
}
