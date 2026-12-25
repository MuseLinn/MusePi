import type { CSSProperties, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { haptic } from "../../lib/haptics";
import "../../styles/pull-to-refresh.css";

/** Pull distance (px, damped) that triggers a refresh. */
export const PULL_THRESHOLD = 56;
/** Hard asymptotic ceiling so a long drag never opens more than a header's worth. */
export const MAX_PULL = 96;
/** Exponential rubber-band decay constant (px). */
export const PULL_DECAY = 140;

/** Smooth exponential rubber-band curve: monotonic, strictly bounded by MAX_PULL. */
export function rubberBandPull(dy: number): number {
	if (dy <= 0 || !Number.isFinite(dy)) return 0;
	return MAX_PULL * (1 - Math.exp(-dy / PULL_DECAY));
}

function isVerticalScroller(node: HTMLElement): boolean {
	const style = getComputedStyle(node);
	const scrolls = style.overflowY === "auto" || style.overflowY === "scroll" || style.overflowY === "overlay";
	return scrolls && node.scrollHeight > node.clientHeight;
}

/**
 * The element that actually scrolls, walking up from the touch origin (and
 * checking descendants when a synthetic event targets the pull host directly).
 *
 * This used to read an ancestor wrapper that never scrolls, so `scrollTop` was
 * always 0 and a downward drag anywhere in a conversation was captured as a
 * pull. Walking from the real touch target finds whichever container actually
 * owns the vertical overflow (`.tr-root` in transcripts, `.ss-list` in sheets).
 */
function scrollHost(from: HTMLElement, boundary?: HTMLElement): HTMLElement | null {
	for (let node: HTMLElement | null = from; node !== null; node = node.parentElement) {
		if (isVerticalScroller(node)) return node;
	}
	if (boundary && from === boundary) {
		const queue: HTMLElement[] = Array.from(boundary.children).filter(
			(child): child is HTMLElement => child instanceof HTMLElement,
		);
		for (let i = 0; i < queue.length; i++) {
			const node = queue[i]!;
			if (isVerticalScroller(node)) return node;
			for (const child of Array.from(node.children)) {
				if (child instanceof HTMLElement) queue.push(child);
			}
		}
	}
	return null;
}

function isTouchSurface(): boolean {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
	return window.matchMedia("(pointer: coarse)").matches || window.matchMedia("(hover: none)").matches;
}

function useReducedMotion(): boolean {
	const [reduced, setReduced] = useState<boolean>(() => {
		if (typeof window === "undefined") return false;
		const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
		const motionOff =
			typeof document !== "undefined" && document.documentElement.classList.contains("gui-motion-off");
		return mq || motionOff;
	});

	useEffect(() => {
		if (typeof window === "undefined") return;
		const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
		const sync = (event?: MediaQueryListEvent): void => {
			const mqMatches = typeof event?.matches === "boolean" ? event.matches : mq?.matches === true;
			const motionOff =
				typeof document !== "undefined" && document.documentElement.classList.contains("gui-motion-off");
			setReduced(mqMatches || motionOff);
		};
		sync();
		mq?.addEventListener?.("change", sync);
		const observer =
			typeof MutationObserver !== "undefined" && typeof document !== "undefined"
				? new MutationObserver(() => sync())
				: null;
		observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
		return () => {
			mq?.removeEventListener?.("change", sync);
			observer?.disconnect();
		};
	}, []);

	return reduced;
}

export interface PullToRefreshProps {
	onRefresh(): void | Promise<void>;
	children: ReactNode;
	variant?: "transcript" | "list";
	disabled?: boolean;
}

/**
 * Pull-to-refresh for touch surfaces (transcript and session lists).
 *
 * The gesture is a convenience, never the only path. It only arms when the real
 * vertical scroller is at its top, ignores horizontal swipes, applies smooth
 * exponential rubber-band damping, fires a single light haptic pulse when
 * crossing threshold, and reveals a CSS-driven MusePi light-well brand emblem.
 *
 * Touch-only: fine-pointer desktop surfaces get the plain children untouched.
 */
export function PullToRefresh({
	onRefresh,
	children,
	variant = "transcript",
	disabled = false,
}: PullToRefreshProps): ReactNode {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const [pull, setPull] = useState(0);
	const [dragging, setDragging] = useState(false);
	const [armed, setArmed] = useState(false);
	const [busy, setBusy] = useState(false);
	const reducedMotion = useReducedMotion();

	const pullRef = useRef(0);
	const startRef = useRef(0);
	const startXRef = useRef(0);
	const activeRef = useRef(false);
	const engagedRef = useRef(false);
	const draggingRef = useRef(false);
	const crossedRef = useRef(false);
	const busyRef = useRef(false);
	const mountedRef = useRef(true);
	const onRefreshRef = useRef(onRefresh);
	onRefreshRef.current = onRefresh;

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	useEffect(() => {
		if (!disabled) return;
		activeRef.current = false;
		engagedRef.current = false;
		draggingRef.current = false;
		crossedRef.current = false;
		pullRef.current = 0;
		setDragging(false);
		setArmed(false);
		setPull(0);
	}, [disabled]);

	useEffect(() => {
		const el = hostRef.current;
		if (!el || disabled || !isTouchSurface()) return;

		const reset = (): void => {
			pullRef.current = 0;
			crossedRef.current = false;
			setArmed(false);
			setPull(0);
		};

		const finishDrag = (): void => {
			activeRef.current = false;
			engagedRef.current = false;
			if (draggingRef.current) {
				draggingRef.current = false;
				setDragging(false);
			}
			crossedRef.current = false;
			setArmed(false);
		};

		const onStart = (event: TouchEvent): void => {
			if (busyRef.current || event.touches.length !== 1) return;
			const target = event.target;
			const origin =
				target instanceof HTMLElement
					? target
					: target instanceof Node && target.parentElement
						? target.parentElement
						: el;
			const box = scrollHost(origin, el);
			if (box !== null && box.scrollTop > 0) return;
			const touch = event.touches[0]!;
			startRef.current = touch.clientY;
			startXRef.current = touch.clientX;
			engagedRef.current = false;
			activeRef.current = true;
		};

		const onMove = (event: TouchEvent): void => {
			if (!activeRef.current || event.touches.length !== 1) return;
			const touch = event.touches[0]!;
			const dy = touch.clientY - startRef.current;
			const dx = touch.clientX - startXRef.current;
			if (!engagedRef.current && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
				activeRef.current = false;
				return;
			}
			if (dy <= 0) {
				reset();
				return;
			}
			const damped = rubberBandPull(dy);
			if (!draggingRef.current) {
				draggingRef.current = true;
				setDragging(true);
			}
			pullRef.current = damped;
			setPull(damped);
			if (damped >= PULL_THRESHOLD && !crossedRef.current) {
				crossedRef.current = true;
				setArmed(true);
				haptic(10);
			} else if (damped < PULL_THRESHOLD && crossedRef.current) {
				crossedRef.current = false;
				setArmed(false);
			}
			if (damped > 6) {
				engagedRef.current = true;
				event.preventDefault();
			}
		};

		const onEnd = (): void => {
			if (!activeRef.current) return;
			const reached = pullRef.current >= PULL_THRESHOLD;
			finishDrag();
			if (!reached) {
				reset();
				return;
			}
			busyRef.current = true;
			pullRef.current = PULL_THRESHOLD;
			setBusy(true);
			setPull(PULL_THRESHOLD);
			void Promise.resolve()
				.then(() => onRefreshRef.current())
				.catch(() => {})
				.finally(() => {
					busyRef.current = false;
					if (!mountedRef.current) return;
					setBusy(false);
					reset();
				});
		};

		const onCancel = (): void => {
			if (!activeRef.current) return;
			finishDrag();
			reset();
		};

		el.addEventListener("touchstart", onStart, { passive: true });
		el.addEventListener("touchmove", onMove, { passive: false });
		el.addEventListener("touchend", onEnd);
		el.addEventListener("touchcancel", onCancel);
		return () => {
			el.removeEventListener("touchstart", onStart);
			el.removeEventListener("touchmove", onMove);
			el.removeEventListener("touchend", onEnd);
			el.removeEventListener("touchcancel", onCancel);
		};
	}, [disabled]);

	const pullPx = busy ? PULL_THRESHOLD : pull;
	const progress = busy ? 1 : Math.min(1, Math.max(0, pull / PULL_THRESHOLD));

	return (
		<div
			ref={hostRef}
			className={`sh-pull ptr-host ptr-host--${variant}`}
			data-pull-variant={variant}
			data-dragging={dragging ? "true" : "false"}
			data-armed={armed ? "true" : "false"}
			data-busy={busy ? "true" : "false"}
			data-disabled={disabled ? "true" : "false"}
			data-reduced-motion={reducedMotion ? "true" : "false"}
			style={
				{
					"--pull-progress": progress.toFixed(4),
					"--pull-px": `${pullPx.toFixed(2)}px`,
				} as CSSProperties
			}
		>
			<div className="ptr-well" aria-hidden="true">
				<div className="ptr-halo" />
				<div className="ptr-horizon" />
				<div className="ptr-emblem">
					<svg
						className="ptr-emblem-svg"
						viewBox="0 0 32 32"
						fill="none"
						xmlns="http://www.w3.org/2000/svg"
						aria-hidden="true"
					>
						<circle className="ptr-emblem-dot" cx="16" cy="5.2" r="1.25" />
						<circle className="ptr-emblem-dot" cx="9.2" cy="6.8" r="0.9" />
						<circle className="ptr-emblem-dot" cx="22.8" cy="6.2" r="0.9" />
						<path
							d="M6.4 11.6C9.5 9.3 13.8 9.2 18.8 9.6C21.8 9.85 24.1 9.5 25.8 8.5"
							stroke="currentColor"
							strokeWidth="2.35"
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
						<path
							d="M12.5 10.3C12.2 15.6 11.3 19.9 9.5 23.4"
							stroke="currentColor"
							strokeWidth="2.35"
							strokeLinecap="round"
						/>
						<path
							d="M20.2 10.2C19.6 14.9 19.5 18.9 20.5 21.8C21 23.1 22.3 23.6 23.7 22.8"
							stroke="currentColor"
							strokeWidth="2.35"
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
					</svg>
				</div>
			</div>
			{children}
		</div>
	);
}
