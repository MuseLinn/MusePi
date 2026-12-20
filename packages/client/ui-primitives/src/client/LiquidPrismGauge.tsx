import type { CSSProperties, PointerEvent, ReactNode } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import "./LiquidPrismGauge.css";

export type LiquidPrismTone = "idle" | "ok" | "warn" | "hot";

/**
 * MusePi liquid-glass prism orb gauge.
 *
 * States:
 * - `idle`: unmeasured / 0%, frosted breathing prism glass
 * - `ok` (<80%): serene dual-layer GPU wave + caustic meniscus glow
 * - `warn` (80%–89%): amber energized glow + pulsing threshold horizon
 * - `hot` (>=90%): crimson-coral urgent aura + rapid wave/bubbles
 *
 * Interactions (zero idle rAF loops):
 * - Pointer hover: curved glass specular tracks cursor + subtle lift
 * - Click / Enter / Space (when `secondaryValue` or `onClick` is set):
 *   triggers a physical ripple pulse and toggles between primary % and
 *   secondary readout (e.g. remaining context headroom).
 */
export function LiquidPrismGauge({
	percent,
	threshold = 85,
	size = 76,
	label,
	hint,
	valueNode,
	secondaryValue,
	secondaryLabel,
	onClick,
}: {
	/** 0..100 utilization percentage, or null when unmeasured. */
	percent: number | null;
	/** Optional reference horizon line (0..100, default 85). Set null to hide. */
	threshold?: number | null;
	/** Diameter in pixels (default 76). */
	size?: number;
	/** Accessible meter label. */
	label?: string;
	/** Tooltip hint shown on hover. */
	hint?: string;
	/** Optional custom center numeric node (e.g. SlidingNumber). */
	valueNode?: ReactNode;
	/** Optional alternate center value shown when toggled by clicking the orb. */
	secondaryValue?: ReactNode;
	/** Tiny caption under `secondaryValue` (e.g. "剩余"). */
	secondaryLabel?: string;
	/** Optional custom click handler. */
	onClick?: () => void;
}): ReactNode {
	const uid = useId();
	const orbRef = useRef<HTMLDivElement | null>(null);
	const rippleTimerRef = useRef<number | null>(null);
	const [showSecondary, setShowSecondary] = useState(false);
	const [rippling, setRippling] = useState(false);

	const clamped = percent === null || !Number.isFinite(percent) ? null : Math.min(100, Math.max(0, percent));
	const tone: LiquidPrismTone = clamped === null ? "idle" : clamped >= 90 ? "hot" : clamped >= 80 ? "warn" : "ok";
	// Keep a minimal visible meniscus at low non-zero values so the liquid reads alive.
	const visualFill = clamped === null ? 0 : clamped === 0 ? 0 : Math.min(100, Math.max(9, clamped));
	const offsetPct = 100 - visualFill;
	const showBubbles = clamped !== null && clamped >= 8;
	const interactive = secondaryValue !== undefined || onClick !== undefined;
	const gradFront = `${uid}-front`;
	const gradBack = `${uid}-back`;

	useEffect(
		() => () => {
			if (rippleTimerRef.current !== null) window.clearTimeout(rippleTimerRef.current);
		},
		[],
	);

	// Reset secondary toggle if data disappears.
	useEffect(() => {
		if (secondaryValue === undefined) setShowSecondary(false);
	}, [secondaryValue]);

	const handlePointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
		const el = orbRef.current;
		if (!el) return;
		const rect = el.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		const px = Math.min(100, Math.max(0, ((event.clientX - rect.left) / rect.width) * 100));
		const py = Math.min(100, Math.max(0, ((event.clientY - rect.top) / rect.height) * 100));
		el.style.setProperty("--orb-px", `${px.toFixed(1)}%`);
		el.style.setProperty("--orb-py", `${py.toFixed(1)}%`);
	}, []);

	const handlePointerLeave = useCallback(() => {
		const el = orbRef.current;
		if (!el) return;
		el.style.removeProperty("--orb-px");
		el.style.removeProperty("--orb-py");
	}, []);

	const triggerAction = useCallback(() => {
		if (!interactive) return;
		if (secondaryValue !== undefined) setShowSecondary(prev => !prev);
		onClick?.();
		setRippling(false);
		if (rippleTimerRef.current !== null) window.clearTimeout(rippleTimerRef.current);
		// Re-trigger CSS ripple animation cleanly on next frame.
		requestAnimationFrame(() => {
			setRippling(true);
			rippleTimerRef.current = window.setTimeout(() => {
				setRippling(false);
				rippleTimerRef.current = null;
			}, 560);
		});
	}, [interactive, onClick, secondaryValue]);

	const orbStyle = {
		"--orb-size": `${size}px`,
		"--orb-offset": `${offsetPct}%`,
	} as CSSProperties;

	return (
		<div
			ref={orbRef}
			className="gui-liquid-orb"
			data-tone={tone}
			data-interactive={interactive ? "true" : undefined}
			data-mode={showSecondary ? "secondary" : "primary"}
			data-rippling={rippling ? "true" : undefined}
			style={orbStyle}
			role={interactive ? "button" : "meter"}
			tabIndex={interactive ? 0 : undefined}
			title={hint}
			aria-label={label}
			aria-pressed={interactive ? showSecondary : undefined}
			aria-valuemin={interactive ? undefined : 0}
			aria-valuemax={interactive ? undefined : 100}
			aria-valuenow={interactive || clamped === null ? undefined : Math.round(clamped)}
			onPointerMove={handlePointerMove}
			onPointerLeave={handlePointerLeave}
			onClick={interactive ? triggerAction : undefined}
			onKeyDown={
				interactive
					? event => {
							if (event.key === "Enter" || event.key === " ") {
								event.preventDefault();
								triggerAction();
							}
						}
					: undefined
			}
		>
			{clamped !== null && clamped > 0 ? (
				<div className="gui-liquid-orb__fill" aria-hidden="true">
					<svg
						className="gui-liquid-orb__wave gui-liquid-orb__wave--back"
						viewBox="0 0 200 14"
						preserveAspectRatio="none"
					>
						<defs>
							<linearGradient id={gradBack} x1="0%" y1="0%" x2="100%" y2="0%">
								<stop offset="0%" stopColor="var(--orb-c2)" />
								<stop offset="50%" stopColor="var(--orb-c1)" />
								<stop offset="100%" stopColor="var(--orb-c2)" />
							</linearGradient>
						</defs>
						<path d="M0 7 Q25 1 50 7 T100 7 T150 7 T200 7 L200 14 L0 14 Z" fill={`url(#${gradBack})`} />
					</svg>
					<svg
						className="gui-liquid-orb__wave gui-liquid-orb__wave--front"
						viewBox="0 0 200 14"
						preserveAspectRatio="none"
					>
						<defs>
							<linearGradient id={gradFront} x1="0%" y1="0%" x2="100%" y2="0%">
								<stop offset="0%" stopColor="var(--orb-c1)" />
								<stop offset="50%" stopColor="var(--orb-c3)" />
								<stop offset="100%" stopColor="var(--orb-c1)" />
							</linearGradient>
						</defs>
						<path d="M0 7 Q25 13 50 7 T100 7 T150 7 T200 7 L200 14 L0 14 Z" fill={`url(#${gradFront})`} />
					</svg>
					<div className="gui-liquid-orb__body" />
					{showBubbles ? (
						<>
							<span className="gui-liquid-orb__bubble gui-liquid-orb__bubble--1" />
							<span className="gui-liquid-orb__bubble gui-liquid-orb__bubble--2" />
							<span className="gui-liquid-orb__bubble gui-liquid-orb__bubble--3" />
						</>
					) : null}
				</div>
			) : null}

			{threshold !== null && threshold > 0 && threshold < 100 ? (
				<span className="gui-liquid-orb__threshold" style={{ top: `${100 - threshold}%` }} aria-hidden="true" />
			) : null}

			<span className="gui-liquid-orb__ripple" aria-hidden="true" />
			<div className="gui-liquid-orb__glass" aria-hidden="true" />

			<div className="gui-liquid-orb__center">
				{showSecondary && secondaryValue !== undefined ? (
					<div className="gui-liquid-orb__alt">
						<span className="gui-liquid-orb__alt-val tabular-nums">{secondaryValue}</span>
						{secondaryLabel ? <span className="gui-liquid-orb__alt-lbl">{secondaryLabel}</span> : null}
					</div>
				) : (
					<span className="gui-liquid-orb__pct tabular-nums">
						{clamped === null ? (
							"—"
						) : (
							<>
								{valueNode ?? Math.round(clamped)}
								<span className="gui-liquid-orb__unit">%</span>
							</>
						)}
					</span>
				)}
			</div>
		</div>
	);
}
