import { ChartTip } from "@musepi/client-ui-charts/client";
/**
 * ChartTip hierarchy: bucket title (quiet), total (loud), series rows
 * (one shared text size, tabular numeric columns right-aligned on fixed
 * edges). Rendered single-row (no share) and multi-row (with shares) —
 * the two shapes BarChart/LineChart hover actually produces.
 */
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

function scene(): ReactNode {
	return (
		<div
			style={
				{
					width: 460,
					padding: 28,
					display: "flex",
					flexDirection: "column",
					gap: 28,
					background: "var(--color-background)",
					color: "var(--color-text)",
				} as CSSProperties
			}
		>
			<ChartTip
				title="6月12日 14:00 – 15:00"
				totalLabel="总计 1.20M tokens"
				rows={[{ name: "DeepSeek V4 Pro", color: "#e0a94a", valueLabel: "1.20M" }]}
				style={{ position: "relative", top: 0, left: 0 }}
			/>
			<ChartTip
				title="6月12日"
				totalLabel="总计 3.42M tokens"
				rows={[
					{ name: "DeepSeek V4 Pro", color: "#e0a94a", valueLabel: "2.40M", shareLabel: "70%" },
					{ name: "Qwen3 Coder", color: "#5b8def", valueLabel: "910K", shareLabel: "27%" },
					{ name: "其他", color: "#9aa3ad", valueLabel: "110K", shareLabel: "3%" },
				]}
				style={{ position: "relative", top: 0, left: 0 }}
			/>
		</div>
	);
}

function box(el: Element | null | undefined): DOMRect | null {
	return el instanceof HTMLElement ? el.getBoundingClientRect() : null;
}

function spread(values: number[]): number {
	return values.length === 0 ? -1 : Math.round((Math.max(...values) - Math.min(...values)) * 10) / 10;
}

function measureTip() {
	const tips = document.querySelectorAll(".gui-chart-tip");
	const multi = tips[1];
	const rows = multi ? [...multi.querySelectorAll("[data-chart-tip-row]")] : [];
	const rowBoxes = rows.map(box);
	const values = rows.map(r => box(r.querySelector("[data-chart-tip-value]")));
	const shares = rows.map(r => box(r.querySelector("[data-chart-tip-share]")));
	const first = rows[0];
	const fontSizeOf = (sel: string) => {
		const el = first?.querySelector<HTMLElement>(sel);
		return el ? Number.parseFloat(getComputedStyle(el).fontSize) : -1;
	};
	const dot = box(first?.querySelector("[data-chart-tip-dot]"));
	const row0 = rowBoxes[0];
	const titleEl = multi?.querySelector<HTMLElement>("[data-chart-tip-title]");
	const totalEl = multi?.querySelector<HTMLElement>("[data-chart-tip-total]");
	return {
		rowCount: rows.length,
		rowHeightSpread: spread(rowBoxes.map(b => b?.height ?? -1)),
		valueRightSpread: spread(values.map(b => b?.right ?? -1)),
		shareRightSpread: spread(shares.map(b => b?.right ?? -1)),
		// One text size across name/value/share: the old <b>/<small> pairing
		// shrank the share and shouted the value inside the same row.
		rowFontSizeSpread: spread([
			fontSizeOf("[data-chart-tip-name]"),
			fontSizeOf("[data-chart-tip-value]"),
			fontSizeOf("[data-chart-tip-share]"),
		]),
		dotCenterOffset: dot && row0 ? Math.round(Math.abs(dot.top + dot.height / 2 - (row0.top + row0.height / 2))) : -1,
		titleFontSize: titleEl ? Number.parseFloat(getComputedStyle(titleEl).fontSize) : -1,
		totalFontSize: totalEl ? Number.parseFloat(getComputedStyle(totalEl).fontSize) : -1,
	};
}

export default {
	"chart tip hierarchy light": {
		capture: "viewport",
		async render(root: HTMLElement) {
			await mount(scene(), root);
			await sleep(200);
			document.documentElement.dataset.theme = "light";
			await sleep(150);
			return undefined;
		},
		measure: measureTip,
		expect: {
			rowCount: 3,
			rowHeightSpread: { max: 1 },
			valueRightSpread: { max: 1 },
			shareRightSpread: { max: 1 },
			rowFontSizeSpread: { max: 0.5 },
			dotCenterOffset: { max: 1 },
			titleFontSize: { min: 12, max: 13.4 },
			totalFontSize: { min: 13.6, max: 14.4 },
		},
	},
} satisfies Record<string, GuiScenario>;
