import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import "../styles/sliding-number.css";
import { motionDisabled } from "@musepi/client-motion/client";

/**
 * 30-slot three-band odometer track (`0..9, 0..9, 0..9`).
 *
 * Resting digits always sit in the middle band (`10 + digit`). When the number
 * increases (`direction = 1`), `9 → 0` rolls forward (`19 → 20`) instead of
 * reversing back to `0`; when decreasing (`direction = -1`), `0 → 9` rolls
 * backward (`10 → 9`). Once the CSS transition finishes (or the fallback timer
 * fires), the reel silently resets back to `10 + digit` with `0ms` duration.
 */
export const SLIDING_TRACK_LENGTH = 30;
const TRACK = Array.from({ length: SLIDING_TRACK_LENGTH }, (_, i) => i % 10);
const FALLBACK_PAD_MS = 120;

export function spinDelta(from: number, to: number, direction: 1 | -1): number {
	if (from === to) return 0;
	if (direction === 1) return to > from ? to - from : 10 - from + to;
	return to < from ? to - from : -(from + (10 - to));
}

function canAnimateMotion(element: HTMLElement | null): boolean {
	return Boolean(element?.isConnected) && !motionDisabled();
}

interface DigitState {
	digit: number;
	step: number;
	rolling: boolean;
}

function SlidingDigit({
	value,
	direction,
	duration,
}: {
	value: number;
	direction: 1 | -1;
	duration: number;
}): ReactNode {
	const [state, setState] = useState<DigitState>(() => ({
		digit: value,
		step: value + 10,
		rolling: false,
	}));
	const stripRef = useRef<HTMLSpanElement>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const clearTimer = (): void => {
		if (timerRef.current !== null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	};

	const settle = (): void => {
		clearTimer();
		setState(prev => (prev.rolling ? { digit: prev.digit, step: prev.digit + 10, rolling: false } : prev));
	};

	useEffect(() => {
		setState(prev => {
			if (prev.digit === value) return prev;
			const delta = spinDelta(prev.digit, value, direction);
			const targetStep = prev.step + delta;
			if (
				!canAnimateMotion(stripRef.current) ||
				delta === 0 ||
				targetStep < 0 ||
				targetStep >= SLIDING_TRACK_LENGTH
			) {
				clearTimer();
				return { digit: value, step: value + 10, rolling: false };
			}
			clearTimer();
			timerRef.current = setTimeout(settle, duration + FALLBACK_PAD_MS);
			return { digit: value, step: targetStep, rolling: true };
		});
	}, [value, direction, duration]);

	useEffect(() => () => clearTimer(), []);

	return (
		<span className="gui-sliding-digit" data-rolling={state.rolling ? "true" : "false"}>
			<span className="gui-sliding-digit__static" data-digit={value} />
			<span
				ref={stripRef}
				className="gui-sliding-digit__strip"
				style={
					{
						"--gui-sliding-offset": String(state.step),
						"--gui-sliding-duration": `${duration}ms`,
					} as CSSProperties
				}
				onTransitionEnd={event => {
					if (event.target === stripRef.current && event.propertyName === "transform") settle();
				}}
				onTransitionCancel={event => {
					if (event.target === stripRef.current && event.propertyName === "transform") settle();
				}}
			>
				{TRACK.map((digit, index) => (
					<span key={index} className="gui-sliding-digit__cell" data-digit={digit} />
				))}
			</span>
		</span>
	);
}

interface TokenSlot {
	key: string;
	digit: number | null;
	char: string;
}

/**
 * Split a formatted numeric string into stable character slots.
 * Digits are keyed by their position from the right so growing/shrinking
 * magnitudes (e.g. `9 → 10` or `999 → 1,000`) keep existing least-significant
 * reels mounted and rolling instead of remounting every digit.
 */
function tokenizeFormatted(text: string): TokenSlot[] {
	const chars = [...text];
	const slots: TokenSlot[] = new Array(chars.length);
	let digitFromRight = 0;
	let staticFromRight = 0;
	for (let i = chars.length - 1; i >= 0; i -= 1) {
		const ch = chars[i]!;
		if (ch >= "0" && ch <= "9") {
			slots[i] = { key: `d${digitFromRight}`, digit: ch.charCodeAt(0) - 48, char: ch };
			digitFromRight += 1;
		} else {
			slots[i] = { key: `s${staticFromRight}:${ch}`, digit: null, char: ch };
			staticFromRight += 1;
		}
	}
	return slots;
}

function formatDefault(value: number, padStart: boolean, decimalSeparator: string, decimals?: number): string {
	const safe = Number.isFinite(value) ? value : 0;
	const sign = safe < 0 ? "-" : "";
	const abs = Math.abs(safe);
	const fixed = decimals !== undefined ? abs.toFixed(decimals) : abs.toString();
	const [intPart, decPart] = fixed.split(".");
	const padded = padStart && Number(intPart) < 10 ? `0${intPart}` : intPart;
	return decPart !== undefined ? `${sign}${padded}${decimalSeparator}${decPart}` : `${sign}${padded}`;
}

export interface SlidingNumberProps {
	value: number;
	/** Optional formatter (e.g. `formatCompactCount`, `n => \`${n.toFixed(1)}%\``). */
	format?: (n: number) => string;
	/** Zero-pad integers below 10 to two digits (timer-style). */
	padStart?: boolean;
	decimalSeparator?: string;
	/** Fixed decimal places (toFixed semantics — keeps trailing zeros). */
	decimals?: number;
	/** Roll transition duration in milliseconds (default 420ms). */
	duration?: number;
	className?: string;
}

export function SlidingNumber({
	value,
	format,
	padStart = false,
	decimalSeparator = ".",
	decimals,
	duration = 420,
	className,
}: SlidingNumberProps): ReactNode {
	const safeValue = Number.isFinite(value) ? value : 0;
	const prevRef = useRef<number>(safeValue);
	const dirRef = useRef<1 | -1>(1);
	if (safeValue !== prevRef.current) {
		dirRef.current = safeValue > prevRef.current ? 1 : -1;
		prevRef.current = safeValue;
	}
	const direction = dirRef.current;

	const formatted = format ? format(safeValue) : formatDefault(safeValue, padStart, decimalSeparator, decimals);
	const slots = useMemo(() => tokenizeFormatted(formatted), [formatted]);

	return (
		<span className={`gui-sliding-number${className ? ` ${className}` : ""}`}>
			<span className="gui-sliding-number__sr">{formatted}</span>
			<span className="gui-sliding-number__visual" aria-hidden="true">
				{slots.map(slot =>
					slot.digit !== null ? (
						<SlidingDigit key={slot.key} value={slot.digit} direction={direction} duration={duration} />
					) : (
						<span key={slot.key} className="gui-sliding-static" data-char={slot.char} />
					),
				)}
			</span>
		</span>
	);
}
