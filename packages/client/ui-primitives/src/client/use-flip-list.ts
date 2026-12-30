import { motionDisabled } from "@musepi/client-motion/client";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface FlipListOptions {
	/** CSS attribute selector for tracked rows (default `"[data-flip-key]"`). */
	selector?: string;
	/** Transition duration in ms (default `220`). */
	durationMs?: number;
	/** Minimum pixel delta before animating (default `1`). */
	thresholdPx?: number;
}

/**
 * Lightweight GPU-only FLIP animation for reordered or inserted/removed lists
 * (e.g., pending-approval subagent promotion, todo reordering, notification
 * feed updates).
 *
 * Attach `data-flip-key={id}` to each list item inside `containerRef` and pass
 * the ordered `keys` array. Only animates `transform` (zero layout thrash) and
 * no-ops cleanly under `.gui-motion-off` or `prefers-reduced-motion`.
 */
export function useFlipList(
	containerRef: RefObject<HTMLElement | null>,
	keys: readonly string[],
	options?: FlipListOptions,
): void {
	const selector = options?.selector ?? "[data-flip-key]";
	const durationMs = options?.durationMs ?? 220;
	const thresholdPx = options?.thresholdPx ?? 1;
	const prevRectsRef = useRef<Map<string, DOMRect>>(new Map());
	const keySignature = keys.join("\0");

	useIsomorphicLayoutEffect(() => {
		const container = containerRef.current;
		if (!container) {
			prevRectsRef.current.clear();
			return;
		}

		const items = [...container.querySelectorAll<HTMLElement>(selector)];
		const nextRects = new Map<string, DOMRect>();
		for (const el of items) {
			const k = el.getAttribute("data-flip-key");
			if (!k) continue;
			nextRects.set(k, el.getBoundingClientRect());
		}

		const prevRects = prevRectsRef.current;
		prevRectsRef.current = nextRects;

		if (prevRects.size === 0 || motionDisabled()) return;

		const animated: HTMLElement[] = [];
		for (const el of items) {
			const k = el.getAttribute("data-flip-key");
			if (!k) continue;
			const prev = prevRects.get(k);
			const next = nextRects.get(k);
			if (!prev || !next) continue;
			const dx = prev.left - next.left;
			const dy = prev.top - next.top;
			if (Math.abs(dx) < thresholdPx && Math.abs(dy) < thresholdPx) continue;

			el.style.transition = "none";
			el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
			animated.push(el);
		}

		if (animated.length === 0) return;

		// Force one style flush so the inverted position commits before playing.
		void container.offsetHeight;

		const timers: ReturnType<typeof setTimeout>[] = [];
		const cleanups: Array<() => void> = [];
		for (const el of animated) {
			const prevWillChange = el.style.willChange;
			el.style.willChange = "transform";
			el.style.transition = `transform ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;
			el.style.transform = "";
			let done = false;
			const cleanup = (): void => {
				if (done) return;
				done = true;
				el.style.transition = "";
				el.style.willChange = prevWillChange;
				el.removeEventListener("transitionend", onEnd);
			};
			const onEnd = (e: TransitionEvent): void => {
				if (e.target === el && e.propertyName === "transform") cleanup();
			};
			el.addEventListener("transitionend", onEnd);
			cleanups.push(cleanup);
			timers.push(setTimeout(cleanup, durationMs + 80));
		}

		return () => {
			for (const t of timers) clearTimeout(t);
			for (const fn of cleanups) fn();
		};
	}, [containerRef, keySignature, selector, durationMs, thresholdPx]);
}
