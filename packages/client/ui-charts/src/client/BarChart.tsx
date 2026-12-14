import type { ReactNode } from "react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChartTip, tipRowsFor, tipStyleFor } from "./chart-tip";

/**
 * Zero-dependency responsive stacked bar chart.
 *
 * Same pixel-coordinate contract as {@link LineChart}: ResizeObserver measures
 * the container, geometry renders against a 1:1 viewBox, and colors are CSS
 * values (`var(--…)` works) so bars track the accent/theme tokens. Multiple
 * series stack bottom-up per x position — the daily token trend, or any
 * per-category breakdown over time.
 */

export interface BarChartSerie {
	/** Legend / tooltip label. */
	name: string;
	/** CSS color value; `var(--…)` works for theme tracking. */
	color: string;
	/** One value per x position; every serie must share the same length. */
	data: number[];
}

export interface BarChartProps {
	/** Series stacked bottom-up, in draw order. */
	series: BarChartSerie[];
	/** x-axis labels, aligned to `serie.data`; rendered sparsely. */
	labels?: string[];
	/** Fixed height px; width follows the container. */
	height?: number;
	/** Y-axis ceiling; defaults to a nice round-up of the max column total. */
	yMax?: number;
	/** Y-axis tick formatter. */
	formatY?: (n: number) => string;
	/** Gap between bars, 0–1 as a fraction of the bar slot (default 0.25). */
	gap?: number;
	className?: string;
	/** Opt-in hover detail layer (default off): pointer over a column dims
	 *  the others and opens the glass tooltip (bucket title, per-series
	 *  values + share, total). Touch taps land on the same layer. */
	hover?: boolean;
	/** Series name kept at full strength while others dim to 20%
	 *  (legend-hover cross-highlight, host-owned state). */
	highlight?: string | null;
	/** Tooltip row formatter (default `formatY`). */
	formatTipValue?: (n: number) => string;
	/** Tooltip total label (default: grouped integer). */
	tipTotalLabel?: (total: number) => ReactNode;
	/** Hovered column index changes (null on leave). */
	onHoverIndex?: (index: number | null) => void;
}

const PAD = { top: 10, right: 8, bottom: 20, left: 44 } as const;

function niceCeil(v: number): number {
	if (!Number.isFinite(v) || v <= 0) return 1;
	const exp = Math.floor(Math.log10(v));
	const base = 10 ** exp;
	for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
		if (v <= m * base) return m * base;
	}
	return 10 * base;
}

export function BarChart({
	series,
	labels,
	height = 160,
	yMax,
	formatY = String,
	gap = 0.25,
	className,
	hover = false,
	highlight = null,
	formatTipValue,
	tipTotalLabel,
	onHoverIndex,
}: BarChartProps): ReactNode {
	const uid = useId().replace(/:/g, "");
	const wrapRef = useRef<HTMLDivElement | null>(null);
	const [width, setWidth] = useState(0);
	const [hoverIndex, setHoverIndex] = useState<number | null>(null);
	const setHover = (index: number | null): void => {
		setHoverIndex(index);
		onHoverIndex?.(index);
	};
	// Top-corner radius from the design token (--radius-sm), read off the
	// measured element so the chart follows the theme instead of a guess.
	const [radiusPx, setRadiusPx] = useState(4);

	useLayoutEffect(() => {
		const el = wrapRef.current;
		if (!el) return;
		const measure = (): void => {
			setWidth(el.clientWidth);
			const parsed = Number.parseFloat(getComputedStyle(el).getPropertyValue("--radius-sm"));
			if (Number.isFinite(parsed) && parsed > 0) setRadiusPx(parsed);
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	const n = series[0]?.data.length ?? 0;
	const totalAt = (i: number): number => series.reduce((s, se) => s + (se.data[i] ?? 0), 0);
	const max = yMax ?? niceCeil(Math.max(0, ...Array.from({ length: n }, (_, i) => totalAt(i))));
	const H = height;
	const W = Math.max(1, width);

	const plotW = W - PAD.left - PAD.right;
	const plotH = H - PAD.top - PAD.bottom;
	const slotW = n > 0 ? plotW / n : 0;
	const barW = slotW * (1 - gap);
	const xAt = (i: number): number => PAD.left + slotW * i + (slotW - barW) / 2;
	const yAt = (v: number): number => PAD.top + (1 - v / max) * plotH;

	const labelStep = Math.max(1, Math.ceil(n / 6));

	const onPointer = (event: React.PointerEvent): void => {
		if (!hover || n === 0) return;
		const rect = wrapRef.current?.getBoundingClientRect();
		if (!rect) return;
		const localX = event.clientX - rect.left;
		const idx = Math.min(n - 1, Math.max(0, Math.floor((localX - PAD.left) / slotW)));
		if (idx !== hoverIndex) setHover(idx);
	};
	const segOpacity = (i: number, name: string): number | undefined => {
		if (highlight && highlight !== name) return 0.2;
		if (hoverIndex != null && i !== hoverIndex) return 0.3;
		return undefined;
	};
	const tip =
		hover && hoverIndex != null && hoverIndex < n
			? (() => {
					const { rows, total } = tipRowsFor(
						series.map(se => ({ name: se.name, color: se.color, value: se.data[hoverIndex] ?? 0 })),
						formatTipValue ?? formatY,
					);
					return { rows, total, title: labels?.[hoverIndex] ?? "" };
				})()
			: null;

	return (
		<div
			ref={wrapRef}
			className={className}
			data-hover-index={hoverIndex ?? undefined}
			style={{ width: "100%", height, position: "relative" }}
			onPointerMove={hover ? onPointer : undefined}
			onPointerDown={hover ? onPointer : undefined}
			onPointerLeave={hover ? () => setHover(null) : undefined}
		>
			{width > 0 && n > 0 && (
				<svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${n} bars`}>
					{[0, 0.25, 0.5, 0.75, 1].map(f => {
						const gy = yAt(max * f);
						return (
							<g key={f}>
								<line
									x1={PAD.left}
									x2={W - PAD.right}
									y1={gy}
									y2={gy}
									stroke="var(--color-border)"
									strokeOpacity="0.35"
									strokeWidth="1"
								/>
								<text
									x={PAD.left - 8}
									y={gy + 3}
									textAnchor="end"
									style={{ fontSize: 9, fill: "var(--color-text-faint)" }}
								>
									{formatY(max * f)}
								</text>
							</g>
						);
					})}

					{Array.from({ length: n }, (_, i) => {
						let acc = 0;
						// The topmost visible segment carries the rounded top
						// corners; stacked middle segments stay square so the
						// seams between series remain crisp.
						const topSi = series.reduce((top, se, si) => ((se.data[i] ?? 0) > 0 ? si : top), -1);
						return series.map((se, si) => {
							const v = se.data[i] ?? 0;
							if (v <= 0) return null;
							const segTop = yAt(acc + v);
							const segBottom = yAt(acc);
							acc += v;
							const x = xAt(i);
							const segH = Math.max(0.5, segBottom - segTop);
							const title = `${se.name} · ${labels?.[i] ?? ""} ${formatY(v)}`.trim();
							if (si !== topSi) {
								return (
									<rect
										key={`${i}-${si}`}
										x={x}
										y={segTop}
										width={barW}
										height={segH}
										fill={se.color}
										opacity={segOpacity(i, se.name)}
									>
										<title>{title}</title>
									</rect>
								);
							}
							const r = Math.max(0, Math.min(radiusPx, barW / 2, segH));
							const f2 = (v2: number): string => v2.toFixed(2);
							const d = `M${f2(x)},${f2(segBottom)} L${f2(x)},${f2(segTop + r)} Q${f2(x)},${f2(segTop)} ${f2(x + r)},${f2(segTop)} L${f2(x + barW - r)},${f2(segTop)} Q${f2(x + barW)},${f2(segTop)} ${f2(x + barW)},${f2(segTop + r)} L${f2(x + barW)},${f2(segBottom)} Z`;
							return (
								<path key={`${i}-${si}`} d={d} fill={se.color} opacity={segOpacity(i, se.name)}>
									<title>{title}</title>
								</path>
							);
						});
					})}

					{labels?.map((label, i) =>
						i % labelStep === 0 || i === n - 1 ? (
							<text
								key={i}
								x={xAt(i) + barW / 2}
								y={H - 6}
								textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"}
								style={{ fontSize: 9, fill: "var(--color-text-faint)" }}
							>
								{label}
							</text>
						) : null,
					)}
				</svg>
			)}
			{tip && hoverIndex != null && (
				<ChartTip
					title={tip.title}
					totalLabel={tipTotalLabel ? tipTotalLabel(tip.total) : Math.round(tip.total).toLocaleString("en-US")}
					rows={tip.rows}
					style={tipStyleFor(hoverIndex, n, xAt(hoverIndex) + barW / 2, W)}
				/>
			)}
		</div>
	);
}
