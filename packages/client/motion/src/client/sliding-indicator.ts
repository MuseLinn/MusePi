import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { motionDisabled } from "./motion-tokens";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface IndicatorBox {
	x: number;
	y: number;
	w: number;
	h: number;
}

export type IndicatorMeasureMode = "offset" | "rect";

export interface SlidingIndicatorOptions {
	/** CSS selector matching the active item inside the container. */
	selector?: string;
	/** Geometry measurement mode:
	 *  - `"offset"` (default for `useSlidingThumb`): scroll-independent
	 *    `offsetLeft/offsetTop/offsetWidth/offsetHeight`.
	 *  - `"rect"` (default for `useSlidingIndicator`): `getBoundingClientRect()`
	 *    normalized against ancestor scale transforms. */
	mode?: IndicatorMeasureMode;
}

export const DEFAULT_INDICATOR_SELECTOR = "[aria-selected='true'], [aria-current='page'], [data-active='true']";
export const DEFAULT_THUMB_SELECTOR = "[data-thumb-active]";

/**
 * Shared geometry measurement for both imperative (`.gui-slide-thumb`) and
 * declarative (`<SlidingIndicator>`) selection indicators.
 */
export function measureIndicatorBox(
	container: HTMLElement,
	selector: string,
	mode: IndicatorMeasureMode,
): IndicatorBox | null {
	const activeEl = container.querySelector<HTMLElement>(selector);
	if (!activeEl) return null;
	if (mode === "offset") {
		return {
			x: activeEl.offsetLeft,
			y: activeEl.offsetTop,
			w: activeEl.offsetWidth,
			h: activeEl.offsetHeight,
		};
	}
	const cRect = container.getBoundingClientRect();
	const aRect = activeEl.getBoundingClientRect();
	if (aRect.width === 0 && aRect.height === 0) return null;
	const scaleX = container.offsetWidth > 0 && cRect.width > 0 ? cRect.width / container.offsetWidth : 1;
	const scaleY = container.offsetHeight > 0 && cRect.height > 0 ? cRect.height / container.offsetHeight : 1;
	return {
		x: Math.round(((aRect.left - cRect.left) / scaleX + container.scrollLeft - container.clientLeft) * 10) / 10,
		y: Math.round(((aRect.top - cRect.top) / scaleY + container.scrollTop - container.clientTop) * 10) / 10,
		w: Math.round((aRect.width / scaleX) * 10) / 10,
		h: Math.round((aRect.height / scaleY) * 10) / 10,
	};
}

function observeIndicatorHost(
	container: HTMLElement,
	selector: string,
	onMeasure: () => void,
): { disconnect(): void; schedule(): void } {
	let rafId = 0;
	const schedule = (): void => {
		if (typeof requestAnimationFrame !== "function") {
			onMeasure();
			return;
		}
		if (rafId) return;
		rafId = requestAnimationFrame(() => {
			rafId = 0;
			onMeasure();
		});
	};

	let ro: ResizeObserver | undefined;
	if (typeof ResizeObserver !== "undefined") {
		ro = new ResizeObserver(schedule);
		ro.observe(container);
		const activeEl = container.querySelector<HTMLElement>(selector);
		if (activeEl) ro.observe(activeEl);
	}
	return {
		schedule,
		disconnect() {
			ro?.disconnect();
			if (rafId && typeof cancelAnimationFrame === "function") {
				cancelAnimationFrame(rafId);
				rafId = 0;
			}
		},
	};
}

/**
 * Declarative state hook powering `<SlidingIndicator>`.
 * First paint snaps in place without sliding from `(0, 0)`; later updates
 * glide once `armed` turns true on the next frame (skipped when motion is off).
 */
export function useSlidingIndicator(
	containerRef: RefObject<HTMLElement | null>,
	activeKey: string | number | null | undefined,
	options?: SlidingIndicatorOptions,
): { box: IndicatorBox | null; armed: boolean } {
	const selector = options?.selector ?? DEFAULT_INDICATOR_SELECTOR;
	const mode = options?.mode ?? "rect";
	const [box, setBox] = useState<IndicatorBox | null>(null);
	const [armed, setArmed] = useState(false);
	const hadBoxRef = useRef(false);
	const boundContainerRef = useRef<HTMLElement | null>(null);

	const bind = useCallback(
		(container: HTMLElement): (() => void) => {
			let armFrame = 0;
			const measure = (): void => {
				const next = measureIndicatorBox(container, selector, mode);
				if (!next) {
					setBox(null);
					return;
				}
				setBox(prev =>
					prev && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h ? prev : next,
				);
				if (!hadBoxRef.current) {
					hadBoxRef.current = true;
					if (!motionDisabled() && typeof requestAnimationFrame === "function") {
						armFrame = requestAnimationFrame(() => setArmed(true));
					}
				}
			};
			measure();
			const observer = observeIndicatorHost(container, selector, measure);
			return () => {
				observer.disconnect();
				if (armFrame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(armFrame);
			};
		},
		[selector, mode],
	);

	useIsomorphicLayoutEffect(() => {
		const container = containerRef.current;
		boundContainerRef.current = container;
		if (!container) return;
		return bind(container);
	}, [containerRef, activeKey, bind]);

	useEffect(() => {
		const container = containerRef.current;
		if (!container) {
			setBox(null);
			return;
		}
		if (boundContainerRef.current === container) return;
		boundContainerRef.current = container;
		return bind(container);
	}, [containerRef, activeKey, bind]);

	return { box, armed };
}

export interface SlidingThumb {
	setRoot(el: HTMLElement | null): void;
	thumbRef: RefObject<HTMLSpanElement | null>;
	place(): void;
	onScroll(): void;
}

/**
 * Imperative traveling selection wash for single-select rails (`.gui-slide-thumb`).
 * Shares `measureIndicatorBox` and `ResizeObserver` coalescing with
 * `useSlidingIndicator`, mutating one GPU-composited thumb element directly
 * with zero React re-renders per scroll or resize.
 */
export function useSlidingThumb(activeKey: string | null, options?: SlidingIndicatorOptions): SlidingThumb {
	const selector = options?.selector ?? DEFAULT_THUMB_SELECTOR;
	const mode = options?.mode ?? "offset";
	const rootRef = useRef<HTMLElement | null>(null);
	const thumbRef = useRef<HTMLSpanElement | null>(null);
	const hostRef = useRef<{ disconnect(): void; schedule(): void } | null>(null);
	const placedRef = useRef(false);

	const place = useCallback((): void => {
		const root = rootRef.current;
		const thumb = thumbRef.current;
		if (!root || !thumb) return;
		const next = measureIndicatorBox(root, selector, mode);
		if (!next) {
			thumb.style.opacity = "0";
			return;
		}
		const first = !placedRef.current;
		if (first) thumb.style.transition = "none";
		thumb.style.opacity = "1";
		thumb.style.width = `${next.w}px`;
		thumb.style.height = `${next.h}px`;
		thumb.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`;
		if (first) {
			void thumb.offsetWidth;
			thumb.style.transition = "";
			placedRef.current = true;
		}
	}, [selector, mode]);

	const schedulePlace = useCallback((): void => {
		hostRef.current?.schedule();
	}, []);

	const setRoot = useCallback(
		(el: HTMLElement | null): void => {
			hostRef.current?.disconnect();
			hostRef.current = null;
			rootRef.current = el;
			placedRef.current = false;
			if (!el) return;
			hostRef.current = observeIndicatorHost(el, selector, place);
			place();
		},
		[selector, place],
	);

	useIsomorphicLayoutEffect(place, [activeKey, place]);

	useEffect(() => {
		window.addEventListener("resize", schedulePlace);
		return () => {
			window.removeEventListener("resize", schedulePlace);
			hostRef.current?.disconnect();
			hostRef.current = null;
		};
	}, [schedulePlace]);

	return { setRoot, thumbRef, place, onScroll: schedulePlace };
}
