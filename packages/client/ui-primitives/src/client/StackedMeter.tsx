import type { ReactNode } from "react";
import "./StackedMeter.css";

export interface StackedMeterSegment {
	key: string;
	label: string;
	value: number;
	formattedValue?: string;
	tone: "input" | "output" | "cache-read" | "cache-write" | "accent" | "success" | "warn" | "hot";
}

/**
 * Multi-segment proportional stacked bar (or single-value meter) with
 * bidirectional hover highlighting. Pure CSS transitions, zero rAF loops.
 */
export function StackedMeter({
	segments,
	activeKey = null,
	onHoverKey,
	size = "md",
	ariaLabel,
	className,
}: {
	segments: readonly StackedMeterSegment[];
	/** Currently highlighted segment key (e.g. linked to hovered StatTile). */
	activeKey?: string | null;
	onHoverKey?: (key: string | null) => void;
	size?: "sm" | "md";
	ariaLabel?: string;
	className?: string;
}): ReactNode {
	const positive = segments.filter(s => s.value > 0);
	const total = positive.reduce((acc, s) => acc + s.value, 0);

	return (
		<div
			className={`gui-stacked-meter${className ? ` ${className}` : ""}`}
			data-size={size}
			data-has-active={activeKey !== null ? "true" : undefined}
			role={ariaLabel ? "img" : undefined}
			aria-label={ariaLabel}
			aria-hidden={ariaLabel ? undefined : true}
		>
			{total > 0
				? positive.map(seg => {
						const pct = (seg.value / total) * 100;
						const isActive = activeKey === seg.key;
						const titleText = `${seg.label}: ${seg.formattedValue ?? seg.value} (${pct.toFixed(1)}%)`;
						return (
							<span
								key={seg.key}
								className="gui-stacked-meter__seg"
								data-tone={seg.tone}
								data-active={isActive ? "true" : undefined}
								style={{ width: `${Math.max(2.5, pct)}%` }}
								title={titleText}
								onMouseEnter={onHoverKey ? () => onHoverKey(seg.key) : undefined}
								onMouseLeave={onHoverKey ? () => onHoverKey(null) : undefined}
							/>
						);
					})
				: null}
		</div>
	);
}
