import { useEffect, useRef } from "react";

const DURATION = 240;
const MIN_INTERRUPT_DURATION = 120;
const EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

/**
 * Reliable, mid-flight interruptible collapse/expand animation for `.gui-collapse` blocks.
 *
 * Always reads the live visual height (`getBoundingClientRect().height`) before
 * starting a new transition so rapid open ↔ close clicks reverse smoothly from
 * the exact mid-flight pixel position instead of snapping back to 0px or auto.
 */
export function useCollapse(open: boolean): (el: HTMLDivElement | null) => void {
	const innerRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const inner = innerRef.current;
		if (!inner) return;

		const motionOff =
			document.documentElement.classList.contains("gui-motion-off") ||
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		if (motionOff) {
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

		inner.style.transition = "none";
		inner.style.overflow = "hidden";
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
		const duration =
			fullHeight > 0 && delta < fullHeight
				? Math.max(MIN_INTERRUPT_DURATION, Math.round(DURATION * (delta / fullHeight)))
				: DURATION;

		inner.style.transition = `height ${duration}ms ${EASING}`;
		inner.style.height = `${targetHeight}px`;

		const settle = (): void => {
			if (open) inner.style.height = "auto";
			inner.style.overflow = "";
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
		};
	}, [open]);

	return (el: HTMLDivElement | null): void => {
		innerRef.current = el;
	};
}
