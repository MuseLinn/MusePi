import { useEffect, useRef } from "react";

const DURATION = 240;
const EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

/**
 * Reliable collapse/expand animation for .gui-collapse blocks.
 *
 * Chromium's `grid-template-rows: 0fr ↔ 1fr` transition only plays one
 * way: 0fr → 1fr animates, but 1fr → 0fr snaps instantly (the start
 * value resolves to max-content and transitions from a flex track are
 * skipped). That made expansion smooth and collapse a hard pop — and the
 * open ease-out curve jumps ~30% of the height in the first frame.
 *
 * Instead the inner element's height is animated with explicit px:
 * - expand:   lock to current height → 0px → scrollHeight → back to auto
 *   on transitionend (so later content changes re-flow freely)
 * - collapse: lock to scrollHeight → 0px (stays hidden)
 *
 * Clipping exists only for the animation (inline `overflow: hidden`, set at
 * the start and cleared on settle): a settled-open block releases it so
 * hover shadows and focus rings near its edge paint freely — the same
 * contract FoldRegion keeps in CSS. Permanent clipping sliced settings
 * buttons' hover shadows at their section's foot.
 *
 * The transition is applied inline so no CSS transition runs on initial
 * mount (first paint shows the target state without animation).
 */
export function useCollapse(open: boolean): (el: HTMLDivElement | null) => void {
	const innerRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const inner = innerRef.current;
		if (!inner) return;

		// Motion-off (settings toggle or OS reduced-motion): land on the target
		// state with no intermediate frames — §5u forbids animation there.
		const motionOff =
			document.documentElement.classList.contains("gui-motion-off") ||
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		if (motionOff) {
			inner.style.transition = "none";
			inner.style.height = open ? "auto" : "0px";
			inner.style.overflow = "";
			return;
		}

		// Already at the target state — nothing to animate.
		const current = inner.style.height;
		if (open && (current === "" || current === "auto")) return;
		if (!open && current === "0px") return;

		inner.style.transition = "none";
		inner.style.overflow = "hidden";
		if (open) {
			// From the locked height (0 after a collapse, px mid-flight,
			// auto after a settled expand) to the measured content height.
			const from = current === "auto" || current === "" ? 0 : parseFloat(current);
			inner.style.height = `${Number.isFinite(from) ? from : 0}px`;
		} else {
			// Pin to the height the block is PAINTING, not to `scrollHeight`: the
			// inner clips at the height it was given, so `scrollHeight` reports the
			// content that overflows that box (65px behind a 42px fold). Pinning to
			// it made the first frame GROW by that overflow before it eased down.
			const natural = inner.clientHeight || inner.offsetHeight || inner.scrollHeight;
			inner.style.height = `${natural}px`;
		}
		// Force a reflow so the start value sticks before the transition
		// is enabled.
		void inner.offsetHeight;
		inner.style.transition = `height ${DURATION}ms ${EASING}`;
		inner.style.height = open ? `${inner.scrollHeight}px` : "0px";

		const settle = (): void => {
			// Returning to auto after an expand keeps the block responsive
			// to content changes; a collapsed block stays at 0px. Either way
			// the animation's clip releases back to the stylesheet contract
			// (visible when open, hidden when closed).
			if (open) inner.style.height = "auto";
			inner.style.overflow = "";
		};
		const timer = setTimeout(settle, DURATION + 60);
		// Guard against bubbled child transitionend events (e.g. chip hover or
		// bar width transitions inside Reveal) settling the height prematurely.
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
