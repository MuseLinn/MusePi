/**
 * Reader-row geometry: which row is the reader looking at, and where is it.
 *
 * Every compensation in this transcript needs the same two answers about the
 * MOUNTED rows. KiroCrew factored them into pure functions over the scroller and
 * a `node → index` registry (`anchorGeometry.ts`) so the shift compensation and
 * the saved reading position resolve a row the same way; this is that pair,
 * narrowed to what this transcript needs.
 *
 * They read layout and write nothing, so they can run from a scroll callback
 * (live rows) or from a render-phase capture (the previous commit's rows).
 */

/** A row the reader is looking at, captured before a commit moves it. */
export interface TopAnchor {
	/** Stable identity of the row (`data-entry-key`). */
	key: string;
	/** The row's top edge, relative to the scroller's own top. */
	top: number;
}

/** Where a mounted row's top edge sits, relative to the scroller's top. */
function offsetIn(scroller: HTMLElement, node: HTMLElement): number {
	return node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
}

/** Rows the caller has mounted, in document order. */
function mountedRows(root: ParentNode): HTMLElement[] {
	return [...root.querySelectorAll<HTMLElement>(".tr-vrow[data-entry-key]")];
}

/**
 * Capture the topmost row that is still visible — the one the reader's eye is
 * on — and its offset.
 *
 * Rows entirely above the scrollport are skipped: their screen position is
 * off-screen, so holding it would hold nothing the reader can see.
 *
 * Returns null when nothing is mounted or layout is unavailable (jsdom reports
 * every box as zero).
 */
export function captureTopAnchor(scroller: HTMLElement, root: ParentNode): TopAnchor | null {
	if (typeof scroller.getBoundingClientRect !== "function") return null;
	const scrollerTop = scroller.getBoundingClientRect().top;
	let best: TopAnchor | null = null;
	let bestTop = Number.POSITIVE_INFINITY;
	for (const node of mountedRows(root)) {
		const rect = node.getBoundingClientRect();
		// Zero-height boxes carry no information (and jsdom's all-zero layout must
		// not masquerade as "the reader is at the top of row 0").
		if (rect.height <= 0) continue;
		if (rect.bottom - scrollerTop <= 0) continue;
		const top = rect.top - scrollerTop;
		if (top < bestTop) {
			bestTop = top;
			best = { key: node.dataset.entryKey ?? "", top };
		}
	}
	return best;
}

/**
 * Where the row with `key` sits now, or null when it is no longer mounted.
 *
 * A row that unmounted cannot hold the reader's position — the caller must treat
 * null as "this anchor is gone", not as "unchanged".
 */
export function rowOffset(scroller: HTMLElement, root: ParentNode, key: string): number | null {
	if (key === "") return null;
	for (const node of mountedRows(root)) {
		if (node.dataset.entryKey !== key) continue;
		const rect = node.getBoundingClientRect();
		if (rect.height <= 0) return null;
		return offsetIn(scroller, node);
	}
	return null;
}

/**
 * The scrollTop delta that puts `key` back at `wantedTop`.
 *
 * The row's offset inside the scroller is `constant - scrollTop`, so a row that
 * drifted DOWN (current > wanted) needs a LARGER scrollTop. Negating the
 * subtraction makes the row run away instead of holding — the same sign trap
 * the disclosure hold had.
 */
export function shiftCorrection(currentTop: number, wantedTop: number): number {
	return Math.round(currentTop - wantedTop);
}
