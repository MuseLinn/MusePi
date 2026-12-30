import { animateSpring, motionDisabled, type SpringOptions } from "@musepi/client-motion/client";
import type { ReactNode } from "react";
import { useLayoutEffect, useRef } from "react";

/** The fade that rides along with the morph — unchanged from the CSS
 *  version, and still the container's own `gui-morph-fade` animation. */
const FADE_ANIM = "gui-morph-fade-in 180ms cubic-bezier(0.22, 1, 0.36, 1)";

/** Asymmetric settle times: expanding breathes softly, collapsing lands briskly without dragging. */
const EXPAND_SETTLE_S = 0.32;
const COLLAPSE_SETTLE_S = 0.24;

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
	/** Set when children re-render or resize mid-flight so the next frame re-measures once. */
	const dirty = useRef(false);
	const el = ref.current;
	// Capture the current visual height during render only when a morph is
	// actually starting (before DOM commit). Measuring on unrelated re-renders
	// forced synchronous layout across every HeightMorph consumer (including
	// IslandDeck inside ChatView). When interrupted mid-flight, prefer the exact
	// live spring height so rapid expand ↔ collapse toggles reverse smoothly.
	if (el && prevKey.current !== morphKey) {
		if (morphing.current && liveHeight.current !== null) {
			prevHeight.current = liveHeight.current;
		} else {
			prevHeight.current = el.getBoundingClientRect().height;
		}
	}
	// Mark target height dirty when React commits updated children mid-flight
	// without changing `morphKey` (e.g. async data arriving during expansion).
	useLayoutEffect(() => {
		if (morphing.current) dirty.current = true;
	});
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
		// Pin flexShrink=0 while measuring and morphing so flex-column ancestors
		// never crush an overflow:hidden morph container (whose automatic
		// min-height drops to 0) below its true content height.
		const prevFlexShrink = node.style.flexShrink;
		const prevWillChange = node.style.willChange;
		node.style.transition = "none";
		node.style.height = "";
		node.style.overflow = "";
		node.style.flexShrink = "0";
		void node.offsetHeight;
		const target = node.offsetHeight;
		const from = prevHeight.current;
		const delta = Math.abs(target - from);
		if (delta < 1) {
			liveHeight.current = null;
			liveVelocity.current = 0;
			node.style.flexShrink = prevFlexShrink;
			return;
		}
		if (motionDisabled()) {
			liveHeight.current = null;
			liveVelocity.current = 0;
			node.style.height = "";
			node.style.overflow = "";
			node.style.flexShrink = prevFlexShrink;
			return;
		}
		// Inherit physical velocity from an interrupted spring (clamped so an
		// extreme velocity spike cannot cause wild overshoot).
		const rawNormVel = liveVelocity.current / (target - from);
		const initialVelocity = Number.isFinite(rawNormVel) ? Math.max(-8, Math.min(8, rawNormVel)) : 0;

		morphing.current = true;
		dirty.current = false;
		liveHeight.current = from;
		node.dataset.morphing = "true";
		node.style.transition = "none";
		node.style.height = `${from}px`;
		node.style.overflow = "hidden";
		node.style.willChange = "height";
		void node.offsetHeight;

		// Observe direct children for async content resizes (images, fonts,
		// lazy panels) instead of forcing a synchronous `height="auto"` reflow
		// on every animation frame.
		let ro: ResizeObserver | undefined;
		if (typeof ResizeObserver !== "undefined") {
			ro = new ResizeObserver(() => {
				if (morphing.current) dirty.current = true;
			});
			for (const child of node.children) ro.observe(child);
		}

		let targetHeight = target;
		let fromHeight = from;
		const expanding = target > from;
		const settleS = expanding ? EXPAND_SETTLE_S : COLLAPSE_SETTLE_S;
		const spring: SpringOptions = {
			from: 0,
			to: 1,
			velocity: initialVelocity,
			visualDuration: settleS,
			// Overshooting an expand breathes softly past the card bottom, whereas
			// overshooting a shrink dips BELOW the target height and clips the
			// resting surface (e.g. a 28px pill) under `overflow: hidden`. Use a
			// critically damped spring (bounce = 0) on collapse with a brisker
			// settle time for a smooth, decisive landing with zero clipping.
			bounce: expanding ? morphBounce(delta) : 0,
			maxDuration: settleS * 3,
		};
		let settled = false;
		const settle = (notify = true, interrupted = false): void => {
			if (settled) return;
			settled = true;
			stop?.();
			ro?.disconnect();
			morphing.current = false;
			dirty.current = false;
			if (!interrupted) {
				liveHeight.current = null;
				liveVelocity.current = 0;
			}
			delete node.dataset.morphing;
			node.style.height = "";
			node.style.transition = "";
			node.style.overflow = "";
			node.style.flexShrink = prevFlexShrink;
			node.style.willChange = prevWillChange;
			if (notify) onSettledRef.current?.();
		};
		let stop: (() => void) | undefined;
		stop = animateSpring(
			spring,
			(progress: number, _elapsed: number, velocity: number) => {
				if (dirty.current && progress < 1) {
					dirty.current = false;
					const pinnedHeight = node.style.height;
					node.style.height = "auto";
					const natural = node.offsetHeight;
					node.style.height = pinnedHeight;
					if (natural > 0 && Math.abs(natural - targetHeight) > 1) {
						const current = fromHeight + (targetHeight - fromHeight) * progress;
						targetHeight = natural;
						fromHeight = (current - targetHeight * progress) / Math.max(0.05, 1 - progress);
					}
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
