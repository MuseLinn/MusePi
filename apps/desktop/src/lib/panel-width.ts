/**
 * Right-panel width budget — the chat column wins.
 *
 * The drag used to clamp only to [260, 1200] regardless of the window, so the
 * chat column could be squeezed to nothing. The next fix capped the panel while
 * keeping its own 260px floor, which moved the violation instead of removing
 * it: measured on the real shell at 980–1180px the chat column was 280–304px
 * against its 320px minimum, and the welcome card's copy reflowed to one
 * character per line.
 *
 * So the chat column's minimum is the one that is never traded away. The panel
 * gives ground first — down to `PANEL_WIDTH_COLLAPSE_PX`, after which it has no
 * usable content width and the caller folds it.
 */
import {
	CARD_GUTTER_PX,
	MIN_CHAT_WIDTH_PX,
	PANEL_WIDTH_COLLAPSE_PX,
	PANEL_WIDTH_MAX_PX,
	PANEL_WIDTH_MIN_PX,
} from "@musepi/client-core/src/lib/layout-metrics";

export const MIN_PANEL_WIDTH = PANEL_WIDTH_MIN_PX;
export const MAX_PANEL_WIDTH = PANEL_WIDTH_MAX_PX;

/** The chat column never shrinks below this (readable messages + a usable
 *  composer). 320 keeps a message column readable and still fits the
 *  composer once the model capsule shrinks its label instead of wrapping. */
export const MIN_CHAT_WIDTH = MIN_CHAT_WIDTH_PX;

/**
 * Widest the panel may be while the chat column keeps `minChat`.
 *
 * The result is NOT floored at the panel minimum: below that the panel is the
 * surface that gives way, so a cramped window gets a narrow panel (or a folded
 * one) instead of an unreadable chat column. Zero means "no room at all".
 *
 * The gap between the two cards is part of what the panel may not take: the
 * earlier formula measured only the chat column and the panel's right edge, so
 * a panel at its exact budget still left the chat column 16px short of its
 * minimum — measured at 1180px as chat 304px with a 16px gutter beside it.
 *
 * @param panelRight the panel's right edge (window chrome minus the rail)
 * @param chatLeft   the chat column's left edge (sidebar + insets)
 */
export function maxPanelWidth(
	panelRight: number,
	chatLeft: number,
	minChat: number = MIN_CHAT_WIDTH,
	absoluteMax: number = MAX_PANEL_WIDTH,
): number {
	if (!Number.isFinite(panelRight) || !Number.isFinite(chatLeft)) return absoluteMax;
	// The answer is a PANEL width, so the panel's own card gutters come off the
	// room too. Leaving them in made every clamp compare a panel width against a
	// row span and lose by exactly those gutters (measured: a 267px panel held
	// while the budget worked out to 215).
	const room = panelRight - chatLeft - minChat - PANEL_SEAM_GAP_PX;
	return Math.max(0, Math.min(absoluteMax, room - PANEL_CARD_GUTTER_PX * 2));
}

/** The gap the two cards keep between them: one card gutter on each side
 *  (`.gui-chat-column` and `.gui-pane-right--inner` both carry the gutter). */
export const PANEL_SEAM_GAP_PX = CARD_GUTTER_PX * 2;

export {
	PANEL_WIDTH_COLLAPSE_PX,
	PANEL_WIDTH_DEFAULT_PX,
} from "@musepi/client-core/src/lib/layout-metrics";

/** Does the room left for the panel still hold a usable surface? */
export function panelFits(available: number): boolean {
	return available >= PANEL_WIDTH_COLLAPSE_PX;
}

/** Card gutter each workspace card carries on both sides (gui-chat.css
 *  `--gui-card-gutter`). The panel's row footprint is its card plus these. */
export const PANEL_CARD_GUTTER_PX = CARD_GUTTER_PX;

/**
 * What the right panel currently takes from the shared workspace row.
 *
 * The docked panel is a flex item, so its width is the row's, and anything
 * else that wants a column beside it has to budget for it. The session info
 * card cannot measure the panel: the panel is its own subtree with its own
 * drag state, and reading a rect during the card's render would make the seat
 * follow a resize frame by frame. `ContextPanel` publishes the width it
 * renders with instead — the user's setting, not a layout output, so the
 * answer is stable and already final in the commit that opens the panel.
 */
export interface PanelOccupancy {
	open: boolean;
	maximized: boolean;
	width: number;
}

const PANEL_CLOSED: PanelOccupancy = { open: false, maximized: false, width: 0 };

let panelOccupancy: PanelOccupancy = PANEL_CLOSED;
const panelOccupancyListeners = new Set<() => void>();

export function setPanelOccupancy(next: PanelOccupancy): void {
	const current = panelOccupancy;
	if (current.open === next.open && current.maximized === next.maximized && current.width === next.width) return;
	panelOccupancy = next;
	for (const listener of panelOccupancyListeners) listener();
}

export function subscribePanelOccupancy(listener: () => void): () => void {
	panelOccupancyListeners.add(listener);
	return () => panelOccupancyListeners.delete(listener);
}

export function getPanelOccupancy(): PanelOccupancy {
	return panelOccupancy;
}

/**
 * Row width the open panel spends: its card plus both gutters. A folded panel
 * spends nothing, and a maximized one spends nothing either — it is a fixed
 * overlay over the chat column, not a flex sibling.
 */
export function panelRowWidth(occupancy: PanelOccupancy = panelOccupancy): number {
	if (!occupancy.open || occupancy.maximized) return 0;
	return Math.max(0, Math.round(occupancy.width)) + PANEL_CARD_GUTTER_PX * 2;
}
