import { CornerUpLeft } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { haptic } from "../../lib/haptics";
import { isMobileSurface } from "../../lib/surface";
import "../../styles/swipe-reply.css";

/** Damped horizontal offset (px) that arms the reply trigger. */
export const SWIPE_THRESHOLD = 46;
/** Asymptotic ceiling (px) for the rubber-band swipe excursion. */
export const SWIPE_MAX_OFFSET = 64;
/** Exponential rubber-band decay constant (px). */
export const SWIPE_DECAY = 82;
/** Minimum horizontal travel (px) before locking onto a swipe gesture. */
export const SWIPE_LOCK_DX = 10;
/** Minimum horizontal-to-vertical dominance ratio required to lock swipe. */
export const SWIPE_LOCK_RATIO = 1.4;
/** Maximum length of an auto-extracted swipe quote snippet. */
export const SWIPE_QUOTE_MAX_CHARS = 400;

/** Smooth exponential rubber-band curve: monotonic and strictly capped at SWIPE_MAX_OFFSET. */
export function rubberBandSwipe(dx: number): number {
	if (dx <= 0 || !Number.isFinite(dx)) return 0;
	return SWIPE_MAX_OFFSET * (1 - Math.exp(-dx / SWIPE_DECAY));
}

/** Normalize and cap raw message text into a clean quote snippet. */
export function formatSwipeQuoteSnippet(raw: string | undefined): string {
	if (!raw) return "";
	const cleaned = raw
		.replace(/\r\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	if (cleaned.length <= SWIPE_QUOTE_MAX_CHARS) return cleaned;
	return `${cleaned.slice(0, SWIPE_QUOTE_MAX_CHARS - 1).trimEnd()}…`;
}

const HORIZONTAL_SCROLL_SELECTOR =
	".tr-table-scroll, pre, .katex-display, .tr-mermaid, .tr-mermaid-ascii, .tv-pre, .tv-diff, .tv-diff-sbs-cell, .tr-usage";
const INTERACTIVE_SELECTOR = "button, a, input, textarea, select, [role='button'], [contenteditable='true']";

/**
 * Walk from `target` up to `boundary` and return true when the touch started
 * inside an interactive control or a horizontally overflowing inner container
 * (wide markdown tables, code blocks, display math, diagrams, diffs).
 */
export function shouldExcludeSwipeTarget(target: EventTarget | null, boundary: HTMLElement): boolean {
	let node: Element | null = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
	while (node !== null && node !== boundary) {
		if (node.matches(INTERACTIVE_SELECTOR)) return true;
		if (node instanceof HTMLElement) {
			const overflowsX = node.scrollWidth > node.clientWidth + 2;
			if (overflowsX) {
				if (node.matches(HORIZONTAL_SCROLL_SELECTOR)) return true;
				const overflowX = getComputedStyle(node).overflowX;
				if (overflowX === "auto" || overflowX === "scroll" || overflowX === "overlay") {
					return true;
				}
			}
		}
		node = node.parentElement;
	}
	return false;
}

function hasActiveSelectionWithin(boundary: HTMLElement): boolean {
	if (typeof window === "undefined") return false;
	const selection = window.getSelection();
	if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
	const range = selection.getRangeAt(0);
	return boundary.contains(range.commonAncestorContainer) && selection.toString().trim().length > 0;
}

function isTouchOrMobileSurface(): boolean {
	if (isMobileSurface()) return true;
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
	return window.matchMedia("(pointer: coarse)").matches || window.matchMedia("(hover: none)").matches;
}

function readReducedMotion(): boolean {
	if (typeof window === "undefined") return false;
	const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
	const motionOff = typeof document !== "undefined" && document.documentElement.classList.contains("gui-motion-off");
	return mq || motionOff;
}

// One shared reduced-motion watcher across all mounted transcript rows so a
// 40-row viewport registers a single MediaQueryList listener + MutationObserver.
const reducedMotionListeners = new Set<(reduced: boolean) => void>();
let reducedMotionCleanup: (() => void) | null = null;

function subscribeReducedMotion(listener: (reduced: boolean) => void): () => void {
	reducedMotionListeners.add(listener);
	if (reducedMotionCleanup === null && typeof window !== "undefined") {
		const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
		const notify = (event?: MediaQueryListEvent): void => {
			const mqMatches = typeof event?.matches === "boolean" ? event.matches : mq?.matches === true;
			const motionOff =
				typeof document !== "undefined" && document.documentElement.classList.contains("gui-motion-off");
			const next = mqMatches || motionOff;
			for (const cb of reducedMotionListeners) cb(next);
		};
		mq?.addEventListener?.("change", notify);
		const observer =
			typeof MutationObserver !== "undefined" && typeof document !== "undefined"
				? new MutationObserver(() => notify())
				: null;
		observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
		reducedMotionCleanup = () => {
			mq?.removeEventListener?.("change", notify);
			observer?.disconnect();
			reducedMotionCleanup = null;
		};
	}
	return () => {
		reducedMotionListeners.delete(listener);
		if (reducedMotionListeners.size === 0) {
			reducedMotionCleanup?.();
		}
	};
}

function useReducedMotion(): boolean {
	const [reduced, setReduced] = useState<boolean>(readReducedMotion);

	useEffect(() => {
		setReduced(readReducedMotion());
		return subscribeReducedMotion(setReduced);
	}, []);

	return reduced;
}

export interface SwipeReplyRowProps {
	/** Triggered when a swipe crosses SWIPE_THRESHOLD and releases cleanly. */
	onSwipeReply(): void;
	children: ReactNode;
	/**
	 * Explicit gesture activation override:
	 * - `true`: active even on fine-pointer desktops (still ignores mouse pointers).
	 * - `false`: disabled on all surfaces.
	 * - `undefined`: active automatically on touch / mobile surfaces only.
	 */
	enabled?: boolean;
	/** Optional accessible title for the reply pill hint. */
	replyLabel?: string;
	className?: string;
}

type GestureSource = "none" | "touch" | "pointer";
type GestureLock = "pending" | "horizontal";

/**
 * Horizontal swipe-to-reply wrapper for transcript message rows.
 *
 * Engages only on touch gestures (never hijacking desktop mouse text
 * selection), enforces a strict horizontal directional lock (`|dx| > 10` and
 * `|dx| > |dy| * 1.4`), aborts inside horizontally scrollable blocks or
 * interactive controls, applies exponential rubber-band resistance capped at
 * 64px, fires a one-shot `haptic(10)` detent at 46px, and snaps back on
 * release via pure CSS GPU `translate3d`.
 */
export function SwipeReplyRow({
	onSwipeReply,
	children,
	enabled,
	replyLabel,
	className,
}: SwipeReplyRowProps): ReactNode {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const [offset, setOffset] = useState(0);
	const [dragging, setDragging] = useState(false);
	const [armed, setArmed] = useState(false);
	const reducedMotion = useReducedMotion();

	const active = enabled === true ? true : enabled === false ? false : isTouchOrMobileSurface();

	const sourceRef = useRef<GestureSource>("none");
	const pointerIdRef = useRef<number | null>(null);
	const lockRef = useRef<GestureLock>("pending");
	const startXRef = useRef(0);
	const startYRef = useRef(0);
	const offsetRef = useRef(0);
	const draggingRef = useRef(false);
	const crossedRef = useRef(false);
	const onSwipeReplyRef = useRef(onSwipeReply);
	onSwipeReplyRef.current = onSwipeReply;

	useEffect(() => {
		if (active) return;
		sourceRef.current = "none";
		pointerIdRef.current = null;
		lockRef.current = "pending";
		offsetRef.current = 0;
		draggingRef.current = false;
		crossedRef.current = false;
		setDragging(false);
		setArmed(false);
		setOffset(0);
	}, [active]);

	useEffect(() => {
		const el = hostRef.current;
		if (!el || !active) return;

		const resetVisual = (): void => {
			offsetRef.current = 0;
			crossedRef.current = false;
			setArmed(false);
			setOffset(0);
		};

		const abort = (): void => {
			sourceRef.current = "none";
			pointerIdRef.current = null;
			lockRef.current = "pending";
			if (draggingRef.current) {
				draggingRef.current = false;
				setDragging(false);
			}
			resetVisual();
		};

		const begin = (
			source: Exclude<GestureSource, "none">,
			clientX: number,
			clientY: number,
			target: EventTarget | null,
		): void => {
			if (shouldExcludeSwipeTarget(target, el) || hasActiveSelectionWithin(el)) return;
			sourceRef.current = source;
			lockRef.current = "pending";
			startXRef.current = clientX;
			startYRef.current = clientY;
			offsetRef.current = 0;
			crossedRef.current = false;
		};

		const move = (clientX: number, clientY: number, preventDefault: () => void): void => {
			const dx = clientX - startXRef.current;
			const dy = clientY - startYRef.current;
			const absDx = Math.abs(dx);
			const absDy = Math.abs(dy);

			if (lockRef.current === "pending") {
				if (absDx > SWIPE_LOCK_DX && absDx > absDy * SWIPE_LOCK_RATIO) {
					if (dx <= 0) {
						abort();
						return;
					}
					lockRef.current = "horizontal";
					if (!draggingRef.current) {
						draggingRef.current = true;
						setDragging(true);
					}
				} else if (absDy > SWIPE_LOCK_DX || (absDx > SWIPE_LOCK_DX && absDx <= absDy * SWIPE_LOCK_RATIO)) {
					abort();
					return;
				} else {
					return;
				}
			}

			preventDefault();
			if (dx <= 0) {
				offsetRef.current = 0;
				setOffset(0);
				if (crossedRef.current) {
					crossedRef.current = false;
					setArmed(false);
				}
				return;
			}

			const damped = rubberBandSwipe(dx);
			offsetRef.current = damped;
			setOffset(damped);
			if (damped >= SWIPE_THRESHOLD && !crossedRef.current) {
				crossedRef.current = true;
				setArmed(true);
				haptic(10);
			} else if (damped < SWIPE_THRESHOLD && crossedRef.current) {
				crossedRef.current = false;
				setArmed(false);
			}
		};

		const finish = (): void => {
			const shouldTrigger = lockRef.current === "horizontal" && offsetRef.current >= SWIPE_THRESHOLD;
			abort();
			if (shouldTrigger) {
				onSwipeReplyRef.current();
			}
		};

		const onTouchStart = (event: TouchEvent): void => {
			if (event.touches.length !== 1) {
				if (sourceRef.current !== "none") abort();
				return;
			}
			// Real mobile browsers dispatch pointerdown(touch) immediately before
			// touchstart. Hand off seamlessly to touch events so touchmove can
			// prevent vertical scroll drift once horizontal lock engages.
			if (sourceRef.current === "pointer") {
				pointerIdRef.current = null;
			}
			const touch = event.touches[0]!;
			begin("touch", touch.clientX, touch.clientY, event.target);
		};

		const onTouchMove = (event: TouchEvent): void => {
			if (sourceRef.current !== "touch") return;
			if (event.touches.length !== 1) {
				abort();
				return;
			}
			const touch = event.touches[0]!;
			move(touch.clientX, touch.clientY, () => event.preventDefault());
		};

		const onTouchEnd = (): void => {
			if (sourceRef.current !== "touch") return;
			finish();
		};

		const onTouchCancel = (): void => {
			if (sourceRef.current !== "touch") return;
			abort();
		};

		const onPointerDown = (event: PointerEvent): void => {
			// Never hijack mouse/pen text selection on desktop or hybrid devices.
			if (event.pointerType !== "touch") return;
			if (sourceRef.current === "touch") return;
			pointerIdRef.current = event.pointerId;
			begin("pointer", event.clientX, event.clientY, event.target);
		};

		const onPointerMove = (event: PointerEvent): void => {
			if (sourceRef.current !== "pointer" || event.pointerId !== pointerIdRef.current) return;
			move(event.clientX, event.clientY, () => event.preventDefault());
		};

		const onPointerUp = (event: PointerEvent): void => {
			if (sourceRef.current !== "pointer" || event.pointerId !== pointerIdRef.current) return;
			finish();
		};

		const onPointerCancel = (event: PointerEvent): void => {
			if (sourceRef.current !== "pointer" || event.pointerId !== pointerIdRef.current) return;
			abort();
		};

		el.addEventListener("touchstart", onTouchStart, { passive: true });
		el.addEventListener("touchmove", onTouchMove, { passive: false });
		el.addEventListener("touchend", onTouchEnd);
		el.addEventListener("touchcancel", onTouchCancel);
		el.addEventListener("pointerdown", onPointerDown, { passive: true });
		el.addEventListener("pointermove", onPointerMove, { passive: false });
		el.addEventListener("pointerup", onPointerUp);
		el.addEventListener("pointercancel", onPointerCancel);

		return () => {
			el.removeEventListener("touchstart", onTouchStart);
			el.removeEventListener("touchmove", onTouchMove);
			el.removeEventListener("touchend", onTouchEnd);
			el.removeEventListener("touchcancel", onTouchCancel);
			el.removeEventListener("pointerdown", onPointerDown);
			el.removeEventListener("pointermove", onPointerMove);
			el.removeEventListener("pointerup", onPointerUp);
			el.removeEventListener("pointercancel", onPointerCancel);
		};
	}, [active]);

	const progress = Math.min(1, Math.max(0, offset / SWIPE_THRESHOLD));

	return (
		<div
			ref={hostRef}
			className={className ? `sr-row ${className}` : "sr-row"}
			data-swipe-reply=""
			data-enabled={active ? "true" : "false"}
			data-dragging={dragging ? "true" : "false"}
			data-armed={armed ? "true" : "false"}
			data-reduced-motion={reducedMotion ? "true" : "false"}
			style={
				{
					"--swipe-progress": progress.toFixed(4),
					"--swipe-px": `${offset.toFixed(2)}px`,
				} as CSSProperties
			}
		>
			<div className="sr-rail" aria-hidden="true" title={replyLabel}>
				<span className="sr-pill">
					<CornerUpLeft size={15} strokeWidth={2.2} className="sr-pill-icon" />
				</span>
			</div>
			<div className="sr-content">{children}</div>
		</div>
	);
}
