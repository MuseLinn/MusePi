/**
 * A scroll box that shows its thumb only while it is being scrolled.
 *
 * The sheet's list is the surface this exists for. It has a hard job: it can
 * scroll (a long history), it must never show a bar at rest (a permanent bar
 * beside a column of glass cards reads as a second, narrower card), and it must
 * never change width while folding a group open (the fold is a height
 * animation, and a bar appearing mid-fold narrows the list for a frame — the
 * cards visibly jump left, then back when it disappears).
 *
 * A reserved gutter solves the width jump but paints a permanent empty strip; a
 * fully hidden bar solves both and loses the scroll affordance. KiroCrew's rule
 * is the third option, and it is the one implemented here: the column the thumb
 * would occupy is always reserved (`scrollbar-gutter: stable`), and the thumb is
 * transparent until the box is actually scrolled, then fades out
 * `SCROLL_REVEAL_LINGER_MS` later. Revealing therefore never moves content, and
 * resting state shows nothing.
 *
 * `overflow-x: clip` is deliberate alongside it: the y axis computes `auto`
 * beside it, and the sheet's cards must never be able to widen the list.
 */

/** How long the thumb stays after the last scroll, matching macOS's overlay bar
 *  — long enough to grab. */
export const SCROLL_REVEAL_LINGER_MS = 800;

/** The attribute the stylesheet keys the visible-thumb rule on. */
export const SCROLLING_ATTR = "data-scrolling";

/**
 * Mark `element` while it scrolls, so its thumb paints.
 *
 * Installed on the element itself rather than document-wide on purpose: this is
 * one list in one sheet, and a document capture listener would also paint
 * unrelated scrollers the rest of the app deliberately leaves bar-free.
 *
 * Returns the uninstaller; a listener that outlives its element keeps the
 * stylesheet rule alive for a node no longer on screen.
 */
export function revealScrollbarOnScroll(element: HTMLElement | null): () => void {
	if (!element) return () => {};
	let timer: ReturnType<typeof setTimeout> | null = null;
	const mark = (): void => {
		if (!element.hasAttribute(SCROLLING_ATTR)) element.setAttribute(SCROLLING_ATTR, "");
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => {
			timer = null;
			element.removeAttribute(SCROLLING_ATTR);
		}, SCROLL_REVEAL_LINGER_MS);
	};
	element.addEventListener("scroll", mark, { passive: true });
	return () => {
		element.removeEventListener("scroll", mark);
		if (timer) clearTimeout(timer);
		element.removeAttribute(SCROLLING_ATTR);
	};
}
