import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { useEffect, useRef } from "react";
import { registerPointerLightSurface } from "../../lib/pointer-light-bus";

/**
 * Mouse-follow spotlight card with restrained 1px `--accent` near-field edge
 * glow, driven by the shared `pointer-light-bus` (single window listener,
 * ResizeObserver-cached rects, rAF batching, 0fps sleep on blur/reduced-motion).
 */
export function SpotlightCard({
	children,
	className,
	spotlightColor = "rgba(255, 255, 255, 0.12)",
	glowSize = 240,
	restingOpacity = 0.25,
	nearDistance = 160,
	...props
}: HTMLAttributes<HTMLDivElement> & {
	children: ReactNode;
	/** Glow tint (theme-aware callers pass an accent-tinted rgba). */
	spotlightColor?: string;
	/** Glow radius, px. */
	glowSize?: number;
	/** Opacity while the pointer is outside the card. */
	restingOpacity?: number;
	/** Distance beyond the card border (px) where the 1px rim starts lighting up. */
	nearDistance?: number;
}): ReactNode {
	const ref = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		return registerPointerLightSurface(el, { glowSize, nearDistance, restingOpacity });
	}, [glowSize, nearDistance, restingOpacity]);

	const glowStyle: CSSProperties = {
		background: `radial-gradient(${glowSize}px circle at var(--gui-ptr-x, 50%) var(--gui-ptr-y, 50%), ${spotlightColor}, transparent 70%)`,
		opacity: `var(--gui-ptr-strength, ${restingOpacity})`,
	};

	return (
		<div {...props} ref={ref} className={`gui-spotlight${className ? ` ${className}` : ""}`}>
			<div className="gui-spotlight-glow" aria-hidden="true" style={glowStyle} />
			{children}
		</div>
	);
}
