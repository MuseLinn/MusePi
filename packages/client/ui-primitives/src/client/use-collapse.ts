import { motionDisabled } from "@musepi/client-motion/client";
import { useCallback, useLayoutEffect, useRef } from "react";

const EXPAND_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const COLLAPSE_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";
const MIN_INTERRUPT_DURATION = 110;

/**
 * Distance-adaptive duration with asymmetric open/close pacing:
 * expanding breathes slightly longer with a lively ease-out, while collapsing
 * uses a gentler departure (`0.4, 0, 0.2, 1`) and settles briskly so tall
 * blocks don't snap shut or drag.
 */
function collapseDuration(open: boolean, delta: number, fullHeight: number): number {
	const base = open
		? Math.min(300, Math.max(200, Math.round(175 + Math.sqrt(Math.max(0, fullHeight)) * 6)))
		: Math.min(230, Math.max(160, Math.round(140 + Math.sqrt(Math.max(0, fullHeight)) * 4.5)));
	if (fullHeight > 0 && delta < fullHeight) {
		return Math.max(MIN_INTERRUPT_DURATION, Math.round(base * (delta / fullHeight)));
	}
	return base;
}

/**
 * Reliable, mid-flight interruptible collapse/expand animation for `.gui-collapse` blocks.
 *
 * Always reads the live visual height (`getBoundingClientRect().height`) before
 * starting a new transition so rapid open ↔ close clicks reverse smoothly from
 * the exact mid-flight pixel position instead of snapping back to 0px or auto.
 */
export function useCollapse(open: boolean): (el: HTMLDivElement | null) => void {
	const innerRef = useRef<HTMLDivElement | null>(null);
	const initializedRef = useRef(false);

	useLayoutEffect(() => {
		const inner = innerRef.current;
		if (!inner) return;

		if (motionDisabled()) {
			initializedRef.current = true;
			inner.style.transition = "none";
			inner.style.height = open ? "auto" : "0px";
			inner.style.overflow = "";
			return;
		}

		// Snap initial mount synchronously before paint and before parent
		// HeightMorph measures target height; only animate real subsequent toggles.
		if (!initializedRef.current) {
			initializedRef.current = true;
			inner.style.transition = "none";
			inner.style.height = open ? "auto" : "0px";
			inner.style.overflow = "";
			return;
		}

		// Measure the live rendered height BEFORE touching inline styles so
		// interrupting a running CSS transition picks up its true visual px.
		const rectHeight = inner.getBoundingClientRect().height;
		const fallbackHeight = inner.clientHeight || inner.offsetHeight;
		const liveHeight = rectHeight > 0 ? rectHeight : fallbackHeight;

		const current = inner.style.height;
		if (open && (current === "" || current === "auto")) return;
		if (!open && current === "0px" && liveHeight < 0.5) return;

		const prevFlexShrink = inner.style.flexShrink;
		const prevWillChange = inner.style.willChange;
		inner.style.transition = "none";
		inner.style.overflow = "hidden";
		inner.style.flexShrink = "0";
		inner.style.willChange = "height";
		const fromHeight = open
			? current === "auto" || current === ""
				? 0
				: liveHeight
			: liveHeight || inner.scrollHeight;
		inner.style.height = `${fromHeight}px`;

		// Force a reflow so the live start height sticks before enabling transition.
		void inner.offsetHeight;
		const fullHeight = inner.scrollHeight;
		const targetHeight = open ? fullHeight : 0;
		const delta = Math.abs(targetHeight - fromHeight);
		const duration = collapseDuration(open, delta, fullHeight);
		const easing = open ? EXPAND_EASING : COLLAPSE_EASING;

		inner.style.transition = `height ${duration}ms ${easing}`;
		inner.style.height = `${targetHeight}px`;

		let settled = false;
		const settle = (): void => {
			if (settled) return;
			settled = true;
			if (open) inner.style.height = "auto";
			inner.style.transition = "";
			inner.style.overflow = "";
			inner.style.flexShrink = prevFlexShrink;
			inner.style.willChange = prevWillChange;
		};
		const timer = setTimeout(settle, duration + 60);
		const onEnd = (ev: TransitionEvent): void => {
			if (ev.target !== inner || ev.propertyName !== "height") return;
			clearTimeout(timer);
			settle();
		};
		inner.addEventListener("transitionend", onEnd);
		return () => {
			clearTimeout(timer);
			inner.removeEventListener("transitionend", onEnd);
			inner.style.flexShrink = prevFlexShrink;
			inner.style.willChange = prevWillChange;
		};
	}, [open]);

	return useCallback((el: HTMLDivElement | null): void => {
		if (innerRef.current !== el) {
			innerRef.current = el;
			if (el === null) initializedRef.current = false;
		}
	}, []);
}
