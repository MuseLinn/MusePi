import type { CSSProperties, ReactNode } from "react";

/**
 * Shared hover detail card for the zero-dependency charts (dsbot usage
 * parity): bucket window title, full total, then one row per series with
 * value > 0 sorted descending, share % only when more than one row shows.
 * Surface rides the shared glass tokens so every host's floating layer
 * reads identically; positioning is the chart's job (flip side by index).
 */

export interface ChartTipRow {
	name: string;
	color: string;
	valueLabel: string;
	shareLabel?: string;
}

export function ChartTip({
	title,
	totalLabel,
	rows,
	style,
}: {
	title: string;
	totalLabel: ReactNode;
	rows: ChartTipRow[];
	style: CSSProperties;
}): ReactNode {
	return (
		<div
			className="gui-chart-tip"
			style={{
				position: "absolute",
				top: 6,
				zIndex: 3,
				minWidth: 176,
				maxWidth: 276,
				padding: "10px 12px",
				borderRadius: "var(--radius-lg)",
				border: "1px solid var(--glass-border)",
				background: "var(--glass-bg-strong)",
				boxShadow: "var(--glass-shadow)",
				backdropFilter: "blur(var(--gui-glass-blur)) saturate(var(--gui-glass-saturate))",
				WebkitBackdropFilter: "blur(var(--gui-glass-blur)) saturate(var(--gui-glass-saturate))",
				pointerEvents: "none",
				...style,
			}}
		>
			<div style={{ fontSize: "var(--ui-font-size-xs)", color: "var(--color-text-muted)", marginBottom: 2 }}>
				{title}
			</div>
			<div
				style={{ fontSize: "var(--ui-font-size-sm)", fontWeight: 600, color: "var(--color-text)", marginBottom: 6 }}
			>
				{totalLabel}
			</div>
			{rows.map(row => (
				<div
					key={row.name}
					style={{
						display: "flex",
						alignItems: "center",
						gap: 6,
						fontSize: "var(--ui-font-size-xs)",
						color: "var(--color-text-muted)",
						padding: "1px 0",
					}}
				>
					<span
						aria-hidden="true"
						style={{ width: 8, height: 8, borderRadius: 999, background: row.color, flex: "none" }}
					/>
					<span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
						{row.name}
					</span>
					<b style={{ color: "var(--color-text)", fontVariantNumeric: "tabular-nums" }}>{row.valueLabel}</b>
					{row.shareLabel ? (
						<small style={{ minWidth: 30, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
							{row.shareLabel}
						</small>
					) : null}
				</div>
			))}
		</div>
	);
}

/** Tooltip side rule (dsbot): past the midpoint the card anchors right of
 *  the hovered point, before it anchors left — always fully on-chart. */
export function tipStyleFor(index: number, count: number, pointX: number, chartW: number): CSSProperties {
	return index >= count / 2 ? { right: chartW - pointX + 8 } : { left: pointX + 8 };
}

/** Rows for one hovered bucket: positive series values, descending, with
 *  share % only when more than one row shows (dsbot rule). */
export function tipRowsFor(
	series: ReadonlyArray<{ name: string; color: string; value: number }>,
	formatValue: (n: number) => string,
): { rows: ChartTipRow[]; total: number } {
	const total = series.reduce((s, se) => s + (se.value > 0 ? se.value : 0), 0);
	const positive = series
		.filter(se => se.value > 0)
		.sort((a, b) => b.value - a.value)
		.map(se => ({
			name: se.name,
			color: se.color,
			valueLabel: formatValue(se.value),
			value: se.value,
		}));
	const showShare = positive.length > 1 && total > 0;
	return {
		total,
		rows: positive.map(row => ({
			name: row.name,
			color: row.color,
			valueLabel: row.valueLabel,
			...(showShare ? { shareLabel: `${Math.round((row.value / total) * 100)}%` } : {}),
		})),
	};
}
