import type { ReactNode } from "react";
import "./StatTile.css";

export type StatTileLayout = "stacked" | "inline";
export type StatTileDotTone = "input" | "output" | "cache-read" | "cache-write" | "accent" | "success" | "warn" | "hot";

/**
 * Compact KPI tile shared across inspector panels, usage cards, and settings.
 * Supports stacked (big number over label) and inline (dot + label | value)
 * layouts plus hover linkage with `StackedMeter`.
 */
export function StatTile({
	label,
	value,
	dotTone,
	layout = "stacked",
	active = false,
	dimmed = false,
	compact = false,
	title,
	className,
	valueClassName,
	labelClassName,
	onMouseEnter,
	onMouseLeave,
}: {
	label: ReactNode;
	value: ReactNode;
	dotTone?: StatTileDotTone;
	layout?: StatTileLayout;
	active?: boolean;
	dimmed?: boolean;
	compact?: boolean;
	title?: string;
	className?: string;
	valueClassName?: string;
	labelClassName?: string;
	onMouseEnter?: () => void;
	onMouseLeave?: () => void;
}): ReactNode {
	return (
		<div
			className={`gui-stat-tile${className ? ` ${className}` : ""}`}
			data-layout={layout}
			data-compact={compact ? "true" : undefined}
			data-active={active ? "true" : undefined}
			data-dimmed={dimmed ? "true" : undefined}
			title={title}
			onMouseEnter={onMouseEnter}
			onMouseLeave={onMouseLeave}
		>
			{layout === "stacked" ? (
				<>
					<div className={`gui-stat-tile__val tabular-nums${valueClassName ? ` ${valueClassName}` : ""}`}>
						{value}
					</div>
					<div className={`gui-stat-tile__lbl${labelClassName ? ` ${labelClassName}` : ""}`}>
						{dotTone ? <i className="gui-stat-tile__dot" data-tone={dotTone} aria-hidden="true" /> : null}
						<span>{label}</span>
					</div>
				</>
			) : (
				<>
					<span className={`gui-stat-tile__lbl${labelClassName ? ` ${labelClassName}` : ""}`}>
						{dotTone ? <i className="gui-stat-tile__dot" data-tone={dotTone} aria-hidden="true" /> : null}
						<span className="gui-stat-tile__lbl-text">{label}</span>
					</span>
					<span className={`gui-stat-tile__val tabular-nums${valueClassName ? ` ${valueClassName}` : ""}`}>
						{value}
					</span>
				</>
			)}
		</div>
	);
}
