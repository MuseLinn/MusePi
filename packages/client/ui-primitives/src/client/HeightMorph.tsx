import { animateSpring, motionDisabled, type SpringOptions } from "@musepi/client-core";
import type { ReactNode } from "react";
import { useLayoutEffect, useRef } from "react";

/** The fade that rides along with the morph — unchanged from the CSS
 *  version, and still the container's own `gui-morph-fade` animation. */
const FADE_ANIM = "gui-morph-fade-in 160ms ease";

/** The spring's settle time, in seconds. */
const MORPH_SETTLE_S = 0.32;

/**
 * Overshoot, as a fraction of the height the morph travels.
 * Scales down with distance and caps pixel overshoot to stay physical.
 */
export function morphBounce(delta: number): number {
	const fraction = Math.max(0.04, Math.min(0.12, 6 / Math.max(24, delta)));
	return Math.min(fraction, 12 / Math.max(24, delta));
}

/**
 * 高度形变动效规范 (height-morph standard) — interruptible spring height morph.
 *
 * When `morphKey` changes mid-flight (e.g. rapid expand ↔ collapse clicks),
 * the new spring starts from the LIVE visual height and inherits the current
 * physical velocity (`px/s` converted to normalized progress velocity) so the
 * surface smoothly decelerates and reverses with zero snap.
 */
export function HeightMorph({
	morphKey,
	className,
	children,
	innerRef,
	fade = true,
	onSettled,
}: {
	/** Value whose change triggers the morph (tab id, toggle state, …). */
	morphKey: unknown;
	className?: string;
	children: ReactNode;
	/** Extra ref for the morph container. */
	innerRef?: React.Ref<HTMLDivElement>;
	/** Restart the container fade on each morph. */
	fade?: boolean;
	/** Called once the height spring settles back to natural layout. */
	onSettled?: () => void;
}): ReactNode {
	const ref = useRef<HTMLDivElement | null>(null);
	const prevKey = useRef(morphKey);
	const prevHeight = useRef(0);
	/** Live visual height (px) while a spring is in flight. */
	const liveHeight = useRef<number | null>(null);
	/** Live physical velocity (px/s) while a spring is in flight. */
	const liveVelocity = useRef(0);
	const onSettledRef = useRef(onSettled);
	onSettledRef.current = onSettled;
	/** True while a morph is in flight. */
	const morphing = useRef(false);
	const el = ref.current;
	// Capture the current visual height during render (before DOM commit).
	// When interrupted mid-flight, prefer the exact live spring height so
	// rapid expand ↔ collapse toggles reverse smoothly from where the box
	// actually sits on screen instead of snapping back to a stale pre-flight value.
	if (el) {
		if (morphing.current && liveHeight.current !== null) {
			prevHeight.current = liveHeight.current;
		} else {
			prevHeight.current = el.getBoundingClientRect().height;
		}
	}
	useLayoutEffect(() => {
		const node = ref.current;
		if (!node || prevKey.current === morphKey) return;
		prevKey.current = morphKey;
		if (fade) {
			node.style.animation = "none";
			void node.offsetHeight;
			node.style.animation = FADE_ANIM;
		}
		// Release any prior inline pin before measuring the new natural target.
		node.style.transition = "none";
		node.style.height = "";
		node.style.overflow = "";
		void node.offsetHeight;
		const target = node.offsetHeight;
		const from = prevHeight.current;
		const delta = Math.abs(target - from);
		if (delta < 1) {
			liveHeight.current = null;
			liveVelocity.current = 0;
			return;
		}
		if (motionDisabled()) {
			liveHeight.current = null;
			liveVelocity.current = 0;
			node.style.height = "";
			node.style.overflow = "";
			return;
		}
		// Inherit physical velocity from an interrupted spring (clamped so an
		// extreme velocity spike cannot cause wild overshoot).
		const rawNormVel = liveVelocity.current / (target - from);
		const initialVelocity = Number.isFinite(rawNormVel) ? Math.max(-8, Math.min(8, rawNormVel)) : 0;

		morphing.current = true;
		liveHeight.current = from;
		node.dataset.morphing = "true";
		node.style.transition = "none";
		node.style.height = `${from}px`;
		node.style.overflow = "hidden";
		void node.offsetHeight;

		let targetHeight = target;
		let fromHeight = from;
		const spring: SpringOptions = {
			from: 0,
			to: 1,
			velocity: initialVelocity,
			visualDuration: MORPH_SETTLE_S,
			bounce: morphBounce(delta),
			maxDuration: MORPH_SETTLE_S * 3,
		};
		let settled = false;
		const settle = (notify = true, interrupted = false): void => {
			if (settled) return;
			settled = true;
			stop?.();
			morphing.current = false;
			if (!interrupted) {
				liveHeight.current = null;
				liveVelocity.current = 0;
			}
			delete node.dataset.morphing;
			node.style.height = "";
			node.style.transition = "";
			node.style.overflow = "";
			if (notify) onSettledRef.current?.();
		};
		let stop: (() => void) | undefined;
		stop = animateSpring(
			spring,
			(progress: number, _elapsed: number, velocity: number) => {
				const pinnedHeight = node.style.height;
				node.style.height = "auto";
				const natural = node.offsetHeight;
				node.style.height = pinnedHeight;
				if (natural > 0 && Math.abs(natural - targetHeight) > 1 && progress < 1) {
					const current = fromHeight + (targetHeight - fromHeight) * progress;
					targetHeight = natural;
					fromHeight = (current - targetHeight * progress) / Math.max(0.05, 1 - progress);
				}
				const nextPx = Math.max(0, fromHeight + (targetHeight - fromHeight) * progress);
				liveHeight.current = nextPx;
				liveVelocity.current = (targetHeight - fromHeight) * velocity;
				node.style.height = `${nextPx}px`;
				const remainingPx = Math.abs(targetHeight - fromHeight) * Math.abs(progress - 1);
				const movingPx = Math.abs(targetHeight - fromHeight) * Math.abs(velocity);
				if (remainingPx < 0.5 && movingPx < 4) settle(true, false);
			},
			() => settle(true, false),
		);
		return () => {
			// Interrupted by a newer morph (or unmount): keep liveHeight/liveVelocity
			// intact for the immediately following effect, while releasing the pin.
			settle(false, true);
		};
	}, [morphKey, fade]);
	return (
		<div
			className={`${fade ? "gui-morph-fade" : ""}${className ? `${fade ? " " : ""}${className}` : ""}`}
			ref={el => {
				ref.current = el;
				if (typeof innerRef === "function") innerRef(el);
				else if (innerRef) innerRef.current = el;
			}}
		>
			{children}
		</div>
	);
}
