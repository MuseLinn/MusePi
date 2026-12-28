/**
 * FLIP reorder animation: when a keyed list reorders by state change, rows
 * snap from their previous position instead of jumping. Capture rects
 * BEFORE the state change (`captureRectsByKey`), then play after render
 * (`animateFlip` from a layout effect on the new order) — the moved element
 * starts at its old offset and settles into its new slot.
 *
 * Reduced motion skips the animation entirely (the reorder itself is the
 * information; the travel is decoration).
 */

import { motionDisabled } from "@musepi/client-motion/client";

export const FLIP_DURATION_MS = 220;

export interface FlipPoint {
	x: number;
	y: number;
}

/** Current viewport origin of an element (what the FLIP helpers compare). */
export function pointOf(el: Element): FlipPoint {
	const r = el.getBoundingClientRect();
	return { x: r.left, y: r.top };
}

/**
 * Cross-instance handoff: a row dragged from one list into another unmounts
 * in the source and mounts fresh in the target, so per-instance capture
 * never sees its previous slot. The drop site captures the source row's
 * point (`offerFlipHandoff`); the target instance consumes it on the next
 * layout pass and animates the new row in from there. Entries expire fast —
 * a stale point would slide a row in from a place it never was.
 */
export const FLIP_HANDOFF_TTL_MS = 1_000;

const flipHandoffs = new Map<string, { point: FlipPoint; at: number }>();

export function offerFlipHandoff(key: string, point: FlipPoint): void {
	flipHandoffs.set(key, { point, at: Date.now() });
}

/** Take (and clear) a still-fresh handoff point for `key`, or null. */
export function takeFlipHandoff(key: string): FlipPoint | null {
	const handoff = flipHandoffs.get(key);
	if (!handoff) return null;
	flipHandoffs.delete(key);
	return Date.now() - handoff.at <= FLIP_HANDOFF_TTL_MS ? handoff.point : null;
}

/** Snapshot each element's rect origin per element, keyed by `keyAttr`. */
export function captureRectsByKey(root: ParentNode, selector: string, keyAttr: string): Map<string, FlipPoint> {
	const rects = new Map<string, FlipPoint>();
	for (const el of root.querySelectorAll<HTMLElement>(selector)) {
		const key = el.getAttribute(keyAttr);
		if (key) {
			const r = el.getBoundingClientRect();
			rects.set(key, { x: r.left, y: r.top });
		}
	}
	return rects;
}

/**
 * Animate every element (keyed like `captureRectsByKey`) from its captured
 * origin to its current one, on whichever axis moved (vertical lists move
 * in y, tab strips in x). Elements without a captured rect (new rows) and
 * unmoved rows (≤1px on both axes) are left alone.
 */
export function animateFlip(
	root: ParentNode,
	selector: string,
	keyAttr: string,
	prev: ReadonlyMap<string, FlipPoint>,
	durationMs: number = FLIP_DURATION_MS,
): void {
	if (motionDisabled() || prev.size === 0) return;

	// Phase 1 (Batched Read): measure all moved items before issuing any WAAPI writes.
	const moves: Array<{ el: HTMLElement; dx: number; dy: number }> = [];
	for (const el of root.querySelectorAll<HTMLElement>(selector)) {
		const key = el.getAttribute(keyAttr);
		if (!key) continue;
		const prevPoint = prev.get(key);
		if (prevPoint === undefined) continue;
		const rect = el.getBoundingClientRect();
		const dx = prevPoint.x - rect.left;
		const dy = prevPoint.y - rect.top;
		if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) continue;
		moves.push({ el, dx, dy });
	}

	// Phase 2 (Batched Write): animate each moved element from its old offset to settled (none).
	for (const { el, dx, dy } of moves) {
		el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], {
			duration: durationMs,
			easing: "cubic-bezier(0.22, 1, 0.36, 1)",
		});
	}
}
