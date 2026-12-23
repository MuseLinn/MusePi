import { type RefObject, useEffect, useState } from "react";
import { type ListWindowBounds, listWindowBounds } from "./list-window";

const DEFAULT_VIEW_H = 400;

function nearestScroller(node: HTMLElement | null): HTMLElement | null {
	let current = node;
	while (current) {
		const overflowY = current.ownerDocument.defaultView?.getComputedStyle(current).overflowY;
		if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return current;
		current = current.parentElement;
	}
	return node;
}

/**
 * Tracks the nearest scroll ancestor of `anchorRef` and returns the index
 * window that should stay mounted. Short lists skip windowing so existing
 * rows stay fully present.
 */
export function useListWindow(
	anchorRef: RefObject<HTMLElement | null>,
	count: number,
	rowH: number,
	buffer = 8,
	threshold = 40,
): ListWindowBounds {
	const [scrollTop, setScrollTop] = useState(0);
	const [viewH, setViewH] = useState(DEFAULT_VIEW_H);

	useEffect(() => {
		if (count <= threshold) return;
		const scroller = nearestScroller(anchorRef.current);
		if (!scroller) return;
		const measure = (): void => {
			setScrollTop(scroller.scrollTop);
			setViewH(scroller.clientHeight || DEFAULT_VIEW_H);
		};
		measure();
		scroller.addEventListener("scroll", measure, { passive: true });
		const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
		observer?.observe(scroller);
		return () => {
			scroller.removeEventListener("scroll", measure);
			observer?.disconnect();
		};
	}, [anchorRef, count, threshold]);

	if (count <= threshold) return { start: 0, end: count, padTop: 0, padBottom: 0 };
	return listWindowBounds(count, scrollTop, viewH, rowH, buffer);
}
