"use strict";

/**
 * Pure window-rect math for the desktop pet (W526).
 *
 * The renderer owns how big the capsule content is; the main process owns
 * where the window sits. When the capsule window shrink-wraps or expands, the
 * window's BOTTOM-CENTER stays put (the pill rests near the bottom of the
 * saved footprint) and the new rect is clamped inside the display's work area
 * so multi-display / negative origins / DPI work areas never push it off
 * screen. Classic mode keeps the fixed 320×290 box; this helper just anchors
 * whichever size was requested.
 */
function anchoredPetFrame({ current, size, workArea }) {
	const maxW = Math.max(1, Math.floor(workArea.width));
	const maxH = Math.max(1, Math.floor(workArea.height));
	const width = Math.max(1, Math.min(Math.round(size.width), maxW));
	const height = Math.max(1, Math.min(Math.round(size.height), maxH));
	const centerX = current.x + current.width / 2;
	const bottom = current.y + current.height;
	let x = Math.round(centerX - width / 2);
	let y = Math.round(bottom - height);
	x = Math.min(Math.max(x, workArea.x), workArea.x + workArea.width - width);
	y = Math.min(Math.max(y, workArea.y), workArea.y + workArea.height - height);
	return { x, y, width, height };
}

module.exports = { anchoredPetFrame };
