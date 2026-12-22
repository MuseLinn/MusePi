import "./status.css";
import { type ReactNode, useEffect, useRef, useState } from "react";

/** The two motion-off sources, matching BlurText's runtime check. A disabled
 *  host must swap copy instantly: with `animation:none` there is no
 *  animationend to retire a leaving layer, so JS has to skip it entirely. */
function motionOff(): boolean {
	if (typeof document === "undefined") return false;
	return (
		document.documentElement.classList.contains("gui-motion-off") ||
		(typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true)
	);
}

const FALLBACK_RETIRE_MS = 260;

export interface StatusTextProps {
	text: string | null;
	className?: string;
	/** Compact single-line inline mode for tight chrome (island, badges, pod rows). */
	inline?: boolean;
	/** ARIA role for the wrapper (default `"status"`; use `"none"` inside interactive buttons). */
	role?: "status" | "none";
}

interface SlotState {
	text: string | null;
	gen: number;
}

/**
 * One status line that cross-fades with a subtle vertical slide when its copy
 * changes. Outgoing and incoming strings share one grid cell so a state change
 * never moves the surrounding layout.
 *
 * - First mount renders at rest without an entrance flash (`gen === 0`).
 * - The leaving layer paints its text via CSS `::before { content: attr(data-text) }`
 *   with `aria-hidden="true"`, so `textContent` and assistive tech always see
 *   only the current copy.
 * - A fallback timer retires the leaving layer if `animationend` never fires.
 */
export function StatusText({ text, className, inline = false, role = "status" }: StatusTextProps): ReactNode {
	const [current, setCurrent] = useState<SlotState>(() => ({ text, gen: 0 }));
	const [leaving, setLeaving] = useState<{ text: string; gen: number } | null>(null);
	const previous = useRef(text);
	const genRef = useRef(0);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		if (previous.current === text) return;
		const outgoing = previous.current;
		previous.current = text;
		if (timerRef.current !== null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
		if (motionOff()) {
			setLeaving(null);
			setCurrent({ text, gen: 0 });
			return;
		}
		const nextGen = genRef.current + 1;
		genRef.current = nextGen;
		if (outgoing !== null) {
			setLeaving({ text: outgoing, gen: nextGen });
			timerRef.current = setTimeout(() => {
				timerRef.current = null;
				setLeaving(prev => (prev?.gen === nextGen ? null : prev));
			}, FALLBACK_RETIRE_MS);
		} else {
			setLeaving(null);
		}
		setCurrent({ text, gen: nextGen });
	}, [text]);

	useEffect(
		() => () => {
			if (timerRef.current !== null) {
				clearTimeout(timerRef.current);
				timerRef.current = null;
			}
		},
		[],
	);

	return (
		<span
			className={`gui-status-text${className ? ` ${className}` : ""}`}
			data-inline={inline ? "true" : undefined}
			role={role === "status" ? "status" : undefined}
			aria-live={role === "status" ? "polite" : undefined}
		>
			<span className="gui-status-text-stack">
				{leaving !== null && (
					<span
						key={`out-${leaving.gen}`}
						className="gui-status-text-leaving"
						data-text={leaving.text}
						aria-hidden="true"
						onAnimationEnd={() => {
							if (timerRef.current !== null) {
								clearTimeout(timerRef.current);
								timerRef.current = null;
							}
							setLeaving(prev => (prev?.gen === leaving.gen ? null : prev));
						}}
					/>
				)}
				{current.text !== null && (
					<span
						key={`in-${current.gen}`}
						className="gui-status-text-current"
						data-entering={current.gen > 0 ? "true" : undefined}
					>
						{current.text}
					</span>
				)}
			</span>
		</span>
	);
}
