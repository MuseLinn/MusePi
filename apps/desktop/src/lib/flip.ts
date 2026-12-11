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

export const FLIP_DURATION_MS = 220;

function prefersReducedMotion(): boolean {
	return typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface FlipPoint {
	x: number;
	y: number;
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
	if (prefersReducedMotion()) return;
	for (const el of root.querySelectorAll<HTMLElement>(selector)) {
		const key = el.getAttribute(keyAttr);
		if (!key) continue;
		const prevPoint = prev.get(key);
		if (prevPoint === undefined) continue;
		const rect = el.getBoundingClientRect();
		const dx = prevPoint.x - rect.left;
		const dy = prevPoint.y - rect.top;
		if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) continue;
		el.animate([{ transform: `translate(${dx}px, ${dy}px)` }], {
			duration: durationMs,
			easing: "cubic-bezier(0.22, 1, 0.36, 1)",
		});
	}
}
