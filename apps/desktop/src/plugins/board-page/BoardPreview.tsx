import { t } from "@musepi/client-core/src/i18n/index.js";
import type { BoardWidget } from "@musepi/client-core/src/widgets/registry";
import { memo, type ReactNode } from "react";
import { type BoardPreviewSpec, widgetPreviewSpec } from "../../lib/board-model";

/**
 * Pure-DOM, zero-iframe, zero-timer miniature card preview for BoardHome.
 *
 * Previously each collection card mounted 4 live sandboxed iframes (12+
 * iframes with ticking intervals on first open), and `WidgetFit` could not
 * downscale fixed-height iframes so text clipped and native scrollbars showed.
 * This component renders crisp, theme-matched vector/DOM summaries instead.
 */

const htmlSummaryCache = new Map<string, BoardPreviewSpec>();

function stripTags(raw: string): string {
	return raw
		.replace(/<style[\s\S]*?<\/style>/gi, " ")
		.replace(/<script[\s\S]*?<\/script>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/\s+/g, " ")
		.trim();
}

/** Extract a safe, lightweight visual summary from arbitrary user HTML cards. */
export function extractHtmlPreview(title: string, html: string): BoardPreviewSpec {
	const cleanTitle = title.trim() || t("settings.widget");
	const cacheKey = `${cleanTitle}\u0000${html.length}:${html.slice(0, 80)}:${html.slice(-40)}`;
	const cached = htmlSummaryCache.get(cacheKey);
	if (cached) return cached;

	const lower = html.toLowerCase();
	let spec: BoardPreviewSpec;

	if (cleanTitle.includes("木鱼") || (lower.includes("<svg") && lower.includes("木鱼"))) {
		spec = { kind: "woodblock", label: cleanTitle, value: "功德 +1", sub: "轻点敲击" };
	} else {
		const headingMatch = html.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i);
		const label = headingMatch ? stripTags(headingMatch[1]!).slice(0, 18) || cleanTitle : cleanTitle;
		const bullets = Array.from(html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi))
			.map(m => stripTags(m[1]!).slice(0, 20))
			.filter(Boolean)
			.slice(0, 3);
		if (bullets.length >= 2) {
			spec = {
				kind: "list",
				label,
				rows: bullets.map(name => ({ name })),
			};
		} else {
			const plain = stripTags(html);
			const numMatch = plain.match(/[+\-−]?\d[\d,.]*(?:%|ms|ml|元|亿|分|次|天)?/);
			const snippet = plain.replace(label, "").trim().slice(0, 36);
			spec = {
				kind: numMatch && numMatch[0].length <= 10 ? "kpi" : "quote",
				label,
				...(numMatch && numMatch[0].length <= 10 ? { value: numMatch[0] } : {}),
				...(snippet ? { sub: snippet } : {}),
			};
		}
	}

	if (htmlSummaryCache.size > 128) htmlSummaryCache.clear();
	htmlSummaryCache.set(cacheKey, spec);
	return spec;
}

function sparkPath(points: readonly number[], width = 120, height = 34): { line: string; area: string } {
	if (points.length < 2) return { line: "", area: "" };
	const max = Math.max(...points);
	const min = Math.min(...points);
	const span = max - min || 1;
	const coords = points.map((p, i) => {
		const x = (width * i) / (points.length - 1);
		const y = height - 4 - ((p - min) / span) * (height - 8);
		return `${x.toFixed(1)},${y.toFixed(1)}`;
	});
	const line = coords.join(" ");
	return { line, area: `0,${height} ${line} ${width},${height}` };
}

function PreviewVisual({ spec }: { spec: BoardPreviewSpec }): ReactNode {
	const deltaCls =
		spec.deltaTone === "up"
			? "gui-bp-delta--up"
			: spec.deltaTone === "down"
				? "gui-bp-delta--down"
				: "gui-bp-delta--flat";

	switch (spec.kind) {
		case "spark": {
			const pts = spec.points ?? [3, 4, 3.8, 5, 4.6, 5.8, 5.4, 6.2];
			const { line, area } = sparkPath(pts, 120, 32);
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
						{spec.delta && <span className={`gui-bp-delta ${deltaCls}`}>{spec.delta}</span>}
					</div>
					{spec.value && <div className="gui-bp-value">{spec.value}</div>}
					<svg className="gui-bp-spark" viewBox="0 0 120 32" preserveAspectRatio="none" aria-hidden="true">
						<polygon points={area} fill="var(--color-accent)" opacity="0.16" />
						<polyline
							points={line}
							fill="none"
							stroke="var(--color-accent)"
							strokeWidth="1.8"
							strokeLinejoin="round"
						/>
					</svg>
				</div>
			);
		}
		case "bars": {
			const pts = spec.points ?? [45, 70, 55, 85, 64, 52, 78];
			const max = Math.max(...pts, 1);
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
						{spec.value && <span className="gui-bp-num">{spec.value}</span>}
					</div>
					<div className="gui-bp-bars" aria-hidden="true">
						{pts.map((v, i) => (
							<i
								key={`${spec.label}:${i}`}
								style={{ height: `${Math.max(16, Math.round((v / max) * 100))}%` }}
							/>
						))}
					</div>
				</div>
			);
		}
		case "list": {
			const rows = (spec.rows ?? []).slice(0, 3);
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
						{spec.value && <span className="gui-bp-num">{spec.value}</span>}
					</div>
					<div className="gui-bp-list">
						{rows.map((r, i) => (
							<div key={`${r.name}:${i}`} className="gui-bp-row">
								<span
									className={`gui-bp-dot${r.done ? " gui-bp-dot--done" : r.tone === "warn" ? " gui-bp-dot--warn" : r.tone === "up" || r.tone === "ok" ? " gui-bp-dot--ok" : r.tone === "down" || r.tone === "bad" ? " gui-bp-dot--bad" : ""}`}
								/>
								<span className={`gui-bp-row-name${r.done ? " gui-bp-row-name--done" : ""}`}>{r.name}</span>
								{r.value && (
									<span
										className={`gui-bp-row-val${r.tone === "up" || r.tone === "ok" ? " gui-bp-delta--up" : r.tone === "down" || r.tone === "bad" ? " gui-bp-delta--down" : ""}`}
									>
										{r.value}
									</span>
								)}
							</div>
						))}
					</div>
				</div>
			);
		}
		case "clock":
		case "fx": {
			const rows = (spec.rows ?? []).slice(0, 2);
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
						{spec.delta && <span className={`gui-bp-delta ${deltaCls}`}>{spec.delta}</span>}
					</div>
					{spec.value && <div className="gui-bp-value gui-bp-value--lg">{spec.value}</div>}
					{rows.length > 0 ? (
						<div className="gui-bp-chips">
							{rows.map((r, i) => (
								<span key={`${r.name}:${i}`} className="gui-bp-chip">
									{r.name}
									{r.value ? ` ${r.value}` : ""}
								</span>
							))}
						</div>
					) : (
						spec.sub && <div className="gui-bp-sub">{spec.sub}</div>
					)}
				</div>
			);
		}
		case "gauge": {
			const ratio = Math.max(0, Math.min(1, spec.ratio ?? 0.68));
			return (
				<div className="gui-bp gui-bp--center">
					<div className="gui-bp-head" style={{ width: "100%" }}>
						<span className="gui-bp-label">{spec.label}</span>
						{spec.sub && <span className="gui-bp-delta gui-bp-delta--up">{spec.sub}</span>}
					</div>
					<svg viewBox="0 0 80 48" className="gui-bp-gauge" aria-hidden="true">
						<path
							d="M8 42 A32 32 0 0 1 72 42"
							fill="none"
							stroke="var(--border)"
							strokeWidth="6"
							strokeLinecap="round"
						/>
						<path
							d="M8 42 A32 32 0 0 1 72 42"
							fill="none"
							stroke="var(--color-accent)"
							strokeWidth="6"
							strokeLinecap="round"
							strokeDasharray="101"
							strokeDashoffset={Math.round(101 * (1 - ratio))}
						/>
						<text x="40" y="38" textAnchor="middle" fill="var(--color-text)" fontSize="16" fontWeight="500">
							{spec.value ?? Math.round(ratio * 100)}
						</text>
					</svg>
				</div>
			);
		}
		case "donut":
		case "ring": {
			const ratio = Math.max(0, Math.min(1, spec.ratio ?? 0.64));
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
					</div>
					<div className="gui-bp-ring-row">
						<svg viewBox="0 0 48 48" className="gui-bp-ring" aria-hidden="true">
							<circle cx="24" cy="24" r="18" fill="none" stroke="var(--border)" strokeWidth="5" />
							<circle
								cx="24"
								cy="24"
								r="18"
								fill="none"
								stroke="var(--color-accent)"
								strokeWidth="5"
								strokeLinecap="round"
								strokeDasharray="113"
								strokeDashoffset={Math.round(113 * (1 - ratio))}
								transform="rotate(-90 24 24)"
							/>
						</svg>
						<div className="gui-bp-ring-copy">
							<div className="gui-bp-value">{spec.value ?? `${Math.round(ratio * 100)}%`}</div>
							{spec.sub && <div className="gui-bp-sub">{spec.sub}</div>}
						</div>
					</div>
				</div>
			);
		}
		case "heat": {
			const tiles = (spec.rows ?? []).slice(0, 4);
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
					</div>
					<div className="gui-bp-heat">
						{tiles.map((t, i) => (
							<span
								key={`${t.name}:${i}`}
								className={`gui-bp-htile${t.tone === "down" ? " gui-bp-htile--down" : " gui-bp-htile--up"}`}
							>
								{t.name}
							</span>
						))}
					</div>
				</div>
			);
		}
		case "heatmap": {
			const levels = [0, 1, 2, 3, 1, 2, 4, 2, 0, 3, 2, 1, 4, 3, 1, 2, 3, 0, 2, 4, 1];
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
						{spec.value && <span className="gui-bp-num">{spec.value}</span>}
					</div>
					<div className="gui-bp-hmap" aria-hidden="true">
						{levels.map((lv, i) => (
							<i key={`hm:${i}`} className={`gui-bp-hm gui-bp-hm--${lv}`} />
						))}
					</div>
				</div>
			);
		}
		case "steps": {
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
						{spec.value && <span className="gui-bp-num">{spec.value}</span>}
					</div>
					<div className="gui-bp-steps" aria-hidden="true">
						{[0, 1, 2, 3, 4].map(i => (
							<i key={`st:${i}`} className={i < 2 ? "is-done" : i === 2 ? "is-now" : ""} />
						))}
					</div>
				</div>
			);
		}
		case "calendar": {
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
						{spec.value && <span className="gui-bp-num">{spec.value}</span>}
					</div>
					<div className="gui-bp-cal" aria-hidden="true">
						{Array.from({ length: 14 }, (_, i) => (
							<i key={`c:${i}`} className={i === 9 ? "is-today" : ""} />
						))}
					</div>
				</div>
			);
		}
		case "woodblock": {
			return (
				<div className="gui-bp gui-bp--wood">
					<div className="gui-bp-head" style={{ width: "100%" }}>
						<span className="gui-bp-label">{spec.label}</span>
						<span className="gui-bp-num">{spec.value ?? "+1"}</span>
					</div>
					<svg viewBox="0 0 80 44" className="gui-bp-fish" aria-hidden="true">
						<line x1="68" y1="30" x2="54" y2="12" stroke="#c88d55" strokeWidth="3.5" strokeLinecap="round" />
						<circle cx="52" cy="10" r="4.5" fill="#d9a16b" />
						<ellipse cx="36" cy="25" rx="22" ry="15" fill="var(--color-accent)" opacity="0.82" />
						<rect x="24" y="23" width="24" height="4.5" rx="2.2" fill="rgba(20,12,8,0.58)" />
					</svg>
				</div>
			);
		}
		case "wave": {
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
					</div>
					<div className="gui-bp-bars gui-bp-bars--wave" aria-hidden="true">
						{[28, 64, 42, 82, 54, 70, 38, 60].map((h, i) => (
							<i key={`wv:${i}`} style={{ height: `${h}%` }} />
						))}
					</div>
					{spec.sub && <div className="gui-bp-sub">{spec.sub}</div>}
				</div>
			);
		}
		case "note":
		case "quote": {
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
					</div>
					<div className="gui-bp-quote">{spec.sub ?? spec.value ?? "—"}</div>
				</div>
			);
		}
		default: {
			const ratio = typeof spec.ratio === "number" ? Math.max(0, Math.min(1, spec.ratio)) : null;
			return (
				<div className="gui-bp">
					<div className="gui-bp-head">
						<span className="gui-bp-label">{spec.label}</span>
					</div>
					{spec.value && <div className="gui-bp-value">{spec.value}</div>}
					{ratio !== null && (
						<div className="gui-bp-track" aria-hidden="true">
							<i style={{ width: `${Math.round(ratio * 100)}%` }} />
						</div>
					)}
					{spec.sub && <div className="gui-bp-sub">{spec.sub}</div>}
				</div>
			);
		}
	}
}

export const BoardPreviewCell = memo(function BoardPreviewCell({
	widget,
	delayMs,
}: {
	widget: BoardWidget;
	delayMs: number;
}): ReactNode {
	const structured = widgetPreviewSpec(widget);
	const rawHtml = typeof widget.data.html === "string" ? widget.data.html : "";
	const spec =
		structured ??
		(rawHtml ? extractHtmlPreview(widget.title, rawHtml) : { kind: "kpi", label: widget.title, sub: widget.type });
	return (
		<div className="gui-board-home-preview-cell" data-tone="default" style={{ animationDelay: `${delayMs}ms` }}>
			<PreviewVisual spec={spec} />
		</div>
	);
});
