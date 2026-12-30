import { motionDisabled } from "@musepi/client-motion";
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createThresholdHaptic } from "../../lib/haptic-moments";
import { hapticSemantic } from "../../lib/haptics";

const RING_RADIUS = 6;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const DEFAULT_HOLD_MS = 650;
const TICK_DETENTS = [0.25, 0.5, 0.75] as const;

export interface HoldConfirmButtonProps {
	/** When true, pointer activation requires holding for `holdMs` instead of tapping. */
	requireHold: boolean;
	/** Required hold duration in milliseconds. Defaults to 650 ms. */
	holdMs?: number;
	label: string;
	className?: string;
	disabled?: boolean;
	onConfirm: () => void;
}

/**
 * Risk-graded confirmation button.
 *
 * Low/normal actions confirm on a single tap. High-risk actions require a
 * sustained hold with a charging SVG ring and stepped `tick` haptics via
 * `createThresholdHaptic`; releasing early cancels cleanly without firing.
 * Keyboard / assistive activation (`event.detail === 0`) remains reachable.
 */
export function HoldConfirmButton({
	requireHold,
	holdMs = DEFAULT_HOLD_MS,
	label,
	className,
	disabled = false,
	onConfirm,
}: HoldConfirmButtonProps): ReactNode {
	const [holding, setHolding] = useState(false);
	const [progress, setProgress] = useState(0);
	const rafRef = useRef<number | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const activeRef = useRef(false);
	const activePointerIdRef = useRef<number | null>(null);
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	const onConfirmRef = useRef(onConfirm);
	onConfirmRef.current = onConfirm;

	const stop = useCallback((): void => {
		activeRef.current = false;
		const pointerId = activePointerIdRef.current;
		activePointerIdRef.current = null;
		if (pointerId !== null) {
			try {
				buttonRef.current?.releasePointerCapture?.(pointerId);
			} catch {
				// Pointer capture may already have been released by the browser.
			}
		}
		if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
		}
		if (timerRef.current !== null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
		setHolding(false);
		setProgress(0);
	}, []);

	useEffect(() => {
		if (!requireHold || disabled) stop();
	}, [requireHold, disabled, stop]);

	useEffect(() => () => stop(), [stop]);

	const complete = useCallback((): void => {
		if (!activeRef.current) return;
		stop();
		hapticSemantic("confirm");
		onConfirmRef.current();
	}, [stop]);

	const onPointerDown = useCallback(
		(event: ReactPointerEvent<HTMLButtonElement>): void => {
			if (!requireHold || disabled) return;
			if (event.pointerType === "mouse" && event.button !== 0) return;

			stop();
			activeRef.current = true;
			if (typeof event.pointerId === "number") {
				activePointerIdRef.current = event.pointerId;
				try {
					event.currentTarget.setPointerCapture?.(event.pointerId);
				} catch {
					// Synthetic events in tests may not register an active pointer id.
				}
			}
			setHolding(true);

			const detents = TICK_DETENTS.map(threshold =>
				createThresholdHaptic({
					threshold,
					hysteresis: 0.05,
					fire: () => hapticSemantic("tick"),
				}),
			);

			if (motionDisabled() || typeof requestAnimationFrame !== "function") {
				timerRef.current = setTimeout(() => {
					timerRef.current = null;
					complete();
				}, holdMs);
				return;
			}

			const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
			const step = (): void => {
				if (!activeRef.current) return;
				const now = typeof performance !== "undefined" ? performance.now() : Date.now();
				const next = Math.min(1, Math.max(0, (now - startedAt) / Math.max(1, holdMs)));
				for (const detent of detents) detent.update(next);
				if (next >= 1) {
					complete();
					return;
				}
				setProgress(next);
				rafRef.current = requestAnimationFrame(step);
			};
			rafRef.current = requestAnimationFrame(step);
		},
		[requireHold, disabled, holdMs, stop, complete],
	);

	const onClick = useCallback(
		(event: ReactMouseEvent<HTMLButtonElement>): void => {
			if (disabled) return;
			if (!requireHold) {
				hapticSemantic("confirm");
				onConfirmRef.current();
				return;
			}
			// Keyboard / assistive activation only; pointer taps must complete the hold.
			if (event.detail === 0) {
				hapticSemantic("confirm");
				onConfirmRef.current();
			}
		},
		[disabled, requireHold],
	);

	const onPointerRelease = useCallback(
		(event: ReactPointerEvent<HTMLButtonElement>): void => {
			if (
				activePointerIdRef.current !== null &&
				typeof event.pointerId === "number" &&
				event.pointerId !== activePointerIdRef.current
			) {
				return;
			}
			stop();
		},
		[stop],
	);

	const onPointerLeave = useCallback(
		(event: ReactPointerEvent<HTMLButtonElement>): void => {
			// When pointer capture is active on touch/pen, leaving the visual box
			// still cancels only if capture isn't held (otherwise lostpointercapture handles it).
			if (activePointerIdRef.current !== null) {
				try {
					if (event.currentTarget.hasPointerCapture?.(activePointerIdRef.current)) return;
				} catch {
					// Fall through to cancel safely.
				}
			}
			stop();
		},
		[stop],
	);

	if (!requireHold) {
		return (
			<button type="button" className={className} disabled={disabled} onClick={onClick}>
				{label}
			</button>
		);
	}

	const dashOffset = RING_CIRCUMFERENCE * (1 - progress);
	return (
		<button
			ref={buttonRef}
			type="button"
			className={`sh-hold-btn${className ? ` ${className}` : ""}`}
			disabled={disabled}
			data-hold-required="true"
			data-holding={holding ? "true" : undefined}
			style={{ "--hold-progress": String(progress) } as CSSProperties}
			onContextMenu={event => event.preventDefault()}
			onPointerDown={onPointerDown}
			onPointerUp={onPointerRelease}
			onPointerLeave={onPointerLeave}
			onPointerCancel={onPointerRelease}
			onLostPointerCapture={stop}
			onClick={onClick}
		>
			<svg className="sh-hold-ring" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
				<circle className="sh-hold-ring-track" cx="8" cy="8" r={RING_RADIUS} fill="none" strokeWidth="2" />
				<circle
					className="sh-hold-ring-fill"
					cx="8"
					cy="8"
					r={RING_RADIUS}
					fill="none"
					strokeWidth="2"
					strokeDasharray={RING_CIRCUMFERENCE}
					strokeDashoffset={dashOffset}
					strokeLinecap="round"
				/>
			</svg>
			<span className="sh-hold-btn-label">{label}</span>
		</button>
	);
}
