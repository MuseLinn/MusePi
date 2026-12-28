import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

/**
 * useSlidingThumb — the traveling selection wash for single-select rails,
 * extracted from the model selector's rail (the original, and still the
 * reference feel): ONE absolutely-positioned thumb (`.gui-slide-thumb`)
 * slides to the active row instead of every row repainting its own
 * background, so switching reads as a move.
 *
 * Contract:
 * - The container takes `setRoot` as its ref callback and the caller
 *   renders exactly one `<span className="gui-slide-thumb" ref={thumbRef}>`
 *   inside it (the container must be `position: relative`).
 * - The active row carries `data-thumb-active=""`; rows sit above the
 *   thumb (`position: relative; z-index: 1`) and paint no fill of their
 *   own while active — the thumb IS the fill.
 * - Geometry comes from the active row itself (`offsetLeft`/`offsetTop`/
 *   `offsetWidth`/`offsetHeight`, measured against the container's padding
 *   box and already scroll-independent). Never hardcode an offset: the
 *   container's padding, dividers and gutters all shift the content box.
 * - Groups with independent selections (the PR rail's sort/state/people)
 *   instantiate one hook per group.
 *
 * The first placement suppresses the transition (mount-in-place); later
 * placements glide. Re-placement happens on active-key change, container
 * resize, window resize, and scroll (focus scrolls the row after the
 * click that placed the thumb).
 */
export interface SlidingThumb {
	setRoot(el: HTMLElement | null): void;
	thumbRef: React.RefObject<HTMLSpanElement | null>;
	place(): void;
	onScroll(): void;
}

export function useSlidingThumb(activeKey: string | null): SlidingThumb {
	const rootRef = useRef<HTMLElement | null>(null);
	const thumbRef = useRef<HTMLSpanElement | null>(null);
	const observerRef = useRef<ResizeObserver | null>(null);
	const placedRef = useRef(false);
	const rafRef = useRef(0);

	const place = useCallback((): void => {
		const root = rootRef.current;
		const thumb = thumbRef.current;
		if (!root || !thumb) return;
		const active = root.querySelector<HTMLElement>("[data-thumb-active]");
		if (!active) {
			thumb.style.opacity = "0";
			return;
		}
		const first = !placedRef.current;
		if (first) thumb.style.transition = "none";
		thumb.style.opacity = "1";
		thumb.style.width = `${active.offsetWidth}px`;
		thumb.style.height = `${active.offsetHeight}px`;
		thumb.style.transform = `translate3d(${active.offsetLeft}px, ${active.offsetTop}px, 0)`;
		if (first) {
			// Flush the no-transition placement before restoring the glide,
			// so a first mount (e.g. a popup rail) paints in place.
			void thumb.offsetWidth;
			thumb.style.transition = "";
			placedRef.current = true;
		}
	}, []);

	/** Coalesce high-frequency ResizeObserver / resize / scroll events into one rAF. */
	const schedulePlace = useCallback((): void => {
		if (rafRef.current) return;
		rafRef.current = requestAnimationFrame(() => {
			rafRef.current = 0;
			place();
		});
	}, [place]);

	const setRoot = useCallback(
		(el: HTMLElement | null): void => {
			observerRef.current?.disconnect();
			observerRef.current = null;
			if (rafRef.current) {
				cancelAnimationFrame(rafRef.current);
				rafRef.current = 0;
			}
			rootRef.current = el;
			placedRef.current = false;
			if (!el) return;
			if (typeof ResizeObserver !== "undefined") {
				const observer = new ResizeObserver(schedulePlace);
				observer.observe(el);
				observerRef.current = observer;
			}
			place();
		},
		[place, schedulePlace],
	);

	useLayoutEffect(place, [activeKey, place]);

	useEffect(() => {
		window.addEventListener("resize", schedulePlace);
		return () => {
			window.removeEventListener("resize", schedulePlace);
			observerRef.current?.disconnect();
			observerRef.current = null;
			if (rafRef.current) {
				cancelAnimationFrame(rafRef.current);
				rafRef.current = 0;
			}
		};
	}, [schedulePlace]);

	return { setRoot, thumbRef, place, onScroll: schedulePlace };
}
