"use strict";

/**
 * Pure window-rect math for the desktop pet (W526, anchor stability W550).
 *
 * The renderer owns how big the capsule content is; the main process owns
 * where the window sits. When the capsule window shrink-wraps or expands, the
 * window's BOTTOM-CENTER stays put (the pill rests near the bottom of the
 * saved footprint) and the new rect is clamped inside the display's work area
 * so multi-display / negative origins / DPI work areas never push it off
 * screen. Classic mode keeps the fixed 320×290 box; this helper just anchors
 * whichever size was requested.
 *
 * Rounding note (W550 root cause): deriving the centre from integer window
 * bounds and rounding `centre - width / 2` on every resize loses half a pixel
 * each time the width parity alternates (morphs pass through odd and even
 * widths). `anchoredPetFrame` therefore accepts a saved floating-point
 * bottom-centre anchor; the stateful `createPetFrameAnchor` keeps that anchor
 * across resizes and is only re-captured when the window is actually moved
 * (drag, dock/settle, display topology). The stateless fallback uses whole
 * half-width translation steps so even callers that only have integer bounds
 * cannot accumulate rounding drift.
 */

function finiteNumber(value) {
	return typeof value === "number" && Number.isFinite(value);
}

/** Bottom-centre anchor from an actual window rect (may be a .5 centre). */
function petAnchorFromBounds(bounds) {
	return { centerX: bounds.x + bounds.width / 2, bottom: bounds.y + bounds.height };
}

function validAnchor(anchor) {
	return Boolean(anchor) && finiteNumber(anchor.centerX) && finiteNumber(anchor.bottom);
}

function anchoredPetFrame({ current, size, workArea, anchor }) {
	const maxW = Math.max(1, Math.floor(workArea.width));
	const maxH = Math.max(1, Math.floor(workArea.height));
	const width = Math.max(1, Math.min(Math.round(size.width), maxW));
	const height = Math.max(1, Math.min(Math.round(size.height), maxH));
	let x;
	let y;
	if (validAnchor(anchor)) {
		x = Math.round(anchor.centerX - width / 2);
		y = Math.round(anchor.bottom - height);
	} else {
		// Stateless fallback: preserve the integer left-half and bottom edge so
		// alternating odd/even widths return to the same rect instead of losing
		// 0.5px on every rounding step.
		x = current.x + Math.floor(current.width / 2) - Math.floor(width / 2);
		y = current.y + current.height - height;
	}
	x = Math.min(Math.max(x, workArea.x), workArea.x + workArea.width - width);
	y = Math.min(Math.max(y, workArea.y), workArea.y + workArea.height - height);
	return { x, y, width, height };
}

/**
 * Stateful floating-point anchor for one pet window. `resize` is idempotent
 * under intermediate or alternating sizes and leaves the anchor untouched even
 * when the computed frame is clamped against a work-area edge; callers
 * `capture` the actual bounds after a real move (drag, settle/dock, display
 * topology change) and `clear` it when the window closes.
 */
function createPetFrameAnchor() {
	let anchor = null;
	return {
		current() {
			return validAnchor(anchor) ? { centerX: anchor.centerX, bottom: anchor.bottom } : null;
		},
		capture(bounds) {
			if (!bounds || !finiteNumber(bounds.x) || !finiteNumber(bounds.y) || !finiteNumber(bounds.width) || !finiteNumber(bounds.height)) {
				anchor = null;
				return null;
			}
			anchor = petAnchorFromBounds(bounds);
			return this.current();
		},
		clear() {
			anchor = null;
		},
		resize({ current, size, workArea }) {
			if (!validAnchor(anchor)) anchor = petAnchorFromBounds(current);
			return anchoredPetFrame({ current, size, workArea, anchor });
		},
	};
}

/** Vertical placement for the bubbles stack. Prefer sitting above the pet;
 *  when the work-area top leaves no room, park below the pet window and
 *  clamp into the work area so the stack never covers the sprite. */
function placeBubblesStackY({ petTop, petBottom, stackHeight, workAreaY, workAreaBottom, gap }) {
	const above = petTop - gap - stackHeight;
	if (above >= workAreaY) return above;
	return Math.min(petBottom + gap, workAreaBottom - stackHeight);
}

module.exports = { anchoredPetFrame, createPetFrameAnchor, petAnchorFromBounds, placeBubblesStackY };
