/**
 * W577: semantic card tones (`data-tone` in gui-tone.css) — visual ramp and
 * WCAG contrast audit. Four tone cards render the four text levels
 * (text / secondary / muted / faint) plus real board-widget selectors that
 * consume `--color-text-faint`, so the frames show whether any substantive
 * information sits on a weak step.
 *
 * The measurement checks the live computed colors (canvas-composited sRGB, so
 * oklab color-mix and alpha labels are measured as painted) across every
 * theme preset × light/dark × accent mode, and reports the minimum contrast
 * per tone/label. Regression contract: >= 4.5:1 for label-3 and label-4.
 */
import type { ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const PRESETS = [
	"default",
	"warm",
	"cool",
	"midnight",
	"openchamber",
	"graphite",
	"catppuccin",
	"nord",
	"tokyonight",
	"anthro",
	"aura",
	"ayu",
	"dracula",
	"gruvbox",
	"kanagawa",
	"monokai",
	"solarized",
	"vesper",
];
const ACCENTS = ["theme", "brand", "mono", "ocean", "jade"] as const;

const TONES = [
	{ id: "default", title: "默认 · Default" },
	{ id: "blue", title: "蓝色 · Blue" },
	{ id: "light", title: "浅色 · Light" },
	{ id: "dark", title: "深色 · Dark" },
] as const;

function ToneCard({ id, title }: { id: string; title: string }): ReactNode {
	const line = (level: string, color: string, sample: string): ReactNode => (
		<div data-w577-tone-line={level} style={{ color }}>
			{level} · {sample}
		</div>
	);
	return (
		<div
			className="gui-board-card"
			data-tone={id}
			data-w577-tone={id}
			style={{ position: "relative", display: "flex", width: "100%", height: "auto", minWidth: 0 }}
		>
			<div
				className="gui-board-card-inner"
				data-w577-tone-surface=""
				style={{
					width: "100%",
					height: "auto",
					display: "flex",
					flexDirection: "column",
					gap: 6,
					padding: "12px 14px",
					border: "1px solid var(--gui-tone-separator)",
					minWidth: 0,
					fontSize: 12,
					lineHeight: 1.4,
					overflow: "visible",
				}}
			>
				<div data-w577-tone-title="" style={{ color: "var(--color-text)", fontSize: 13, fontWeight: 600 }}>
					{title}
				</div>
				{line("label-1", "var(--color-text)", "正文 Content · 默认模型")}
				{line("label-2", "var(--color-text-secondary)", "次要说明 Secondary · 12 次调用")}
				{line("label-3", "var(--color-text-muted)", "辅助信息 Muted · 更新于 10:30")}
				{line("label-4", "var(--color-text-faint)", "弱提示 Faint · 3 项 · 删除")}
				<div
					style={{
						display: "flex",
						flexDirection: "column",
						gap: 4,
						marginTop: 4,
						paddingTop: 8,
						borderTop: "1px solid var(--gui-tone-separator)",
					}}
				>
					<div className="gui-widget-clock-state">专注中 · 25:00</div>
					<div className="gui-widget-todo-empty">暂无待办</div>
					<div className="gui-widget-todo-text--done">已完成事项</div>
					<div className="gui-widget-calc-cell-label">结果 · 128</div>
				</div>
				{/* Offscreen probes: the tone contract also derives sunken/hover
				 * surfaces from ink; text rendered on them must keep its contrast. */}
				{(["sunken", "hover"] as const).map(kind => (
					<div
						key={kind}
						data-w577-derived-surface={kind}
						aria-hidden="true"
						style={{
							position: "absolute",
							left: -9999,
							top: 0,
							width: 4,
							height: 4,
							overflow: "hidden",
							background: kind === "sunken" ? "var(--color-surface-sunken)" : "var(--color-surface-hover)",
							fontSize: 4,
						}}
					>
						{(
							[
								["label-1", "var(--color-text)"],
								["label-2", "var(--color-text-secondary)"],
								["label-3", "var(--color-text-muted)"],
								["label-4", "var(--color-text-faint)"],
							] as const
						).map(([level, color]) => (
							<span key={level} data-w577-derived-line={level} style={{ color }}>
								x
							</span>
						))}
					</div>
				))}
			</div>
		</div>
	);
}

function stageWidth(): number {
	return Math.min(760, Math.max(280, window.innerWidth - 60));
}

async function render(root: HTMLElement): Promise<void> {
	localStorage.clear();
	await mount(
		<div
			data-w577-tone-stage=""
			style={{
				width: stageWidth(),
				maxWidth: "100%",
				padding: "20px 18px",
				boxSizing: "border-box",
				background: "var(--color-background)",
				color: "var(--color-text)",
				margin: "0 auto",
			}}
		>
			<div style={{ fontSize: 12, color: "var(--color-text-muted)", marginBottom: 10 }}>
				卡片语义色阶 · 四档文字（正文 / 次要 / 辅助 / 弱提示）与看板 widget 同一表面
			</div>
			<div
				data-w577-theme-probe=""
				aria-hidden="true"
				style={{
					position: "absolute",
					left: -9999,
					top: 0,
					width: 4,
					height: 4,
					color: "var(--fg)",
					backgroundColor: "var(--bg-raised)",
					fontSize: 4,
				}}
			>
				主题
			</div>
			<div
				data-w577-tone-grid=""
				style={{
					display: "grid",
					gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
					gap: 12,
					alignItems: "stretch",
				}}
			>
				{TONES.map(tone => (
					<ToneCard key={tone.id} id={tone.id} title={tone.title} />
				))}
			</div>
		</div>,
		root,
	);
	await sleep(260);
}

function canvasRgb(color: string, backdrop?: string): [number, number, number] {
	const canvas = document.createElement("canvas");
	canvas.width = 1;
	canvas.height = 1;
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	if (!ctx) return [255, 0, 255];
	if (backdrop) {
		ctx.fillStyle = backdrop;
		ctx.fillRect(0, 0, 1, 1);
	}
	ctx.fillStyle = color;
	ctx.fillRect(0, 0, 1, 1);
	const d = ctx.getImageData(0, 0, 1, 1).data;
	return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
}

function luminance([r, g, b]: [number, number, number]): number {
	const lin = (v: number): number => {
		const c = v / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: string, b: string): number {
	const la = luminance(canvasRgb(a, b));
	const lb = luminance(canvasRgb(b));
	return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

interface ToneSample {
	tone: string;
	bg: string;
	labels: Record<string, { color: string; ratio: number }>;
}

function sampleCurrentTones(): ToneSample[] {
	return TONES.map(({ id }) => {
		const card = document.querySelector<HTMLElement>(`[data-w577-tone="${id}"]`);
		const surface = card?.querySelector<HTMLElement>("[data-w577-tone-surface]");
		if (!card || !surface) return { tone: id, bg: "", labels: {} };
		const bg = getComputedStyle(surface).backgroundColor;
		const labels: Record<string, { color: string; ratio: number }> = {};
		for (const level of ["label-1", "label-2", "label-3", "label-4"]) {
			const line = card.querySelector<HTMLElement>(`[data-w577-tone-line="${level}"]`);
			const color = line ? getComputedStyle(line).color : "";
			labels[level] = {
				color,
				ratio: line && bg ? Math.round(contrast(getComputedStyle(line).color, bg) * 100) / 100 : 0,
			};
		}
		return { tone: id, bg, labels };
	});
}

function matrixAudit() {
	const html = document.documentElement;
	const saved = {
		theme: html.getAttribute("data-theme") ?? "",
		scheme: html.getAttribute("data-color-scheme") ?? "",
		uiTheme: html.getAttribute("data-ui-theme") ?? "",
		accent: html.getAttribute("data-accent") ?? "",
	};
	const worst: Record<string, { ratio: number; where: string; color: string; bg: string }> = {};
	const failures: string[] = [];
	let combos = 0;
	let baseFgMin = 21;
	let lowBaseCombos = 0;
	try {
		for (const scheme of ["dark", "light"] as const) {
			for (const preset of PRESETS) {
				for (const accent of ACCENTS) {
					html.setAttribute("data-theme", scheme);
					html.setAttribute("data-color-scheme", scheme);
					if (preset === "default") html.removeAttribute("data-ui-theme");
					else html.setAttribute("data-ui-theme", preset);
					html.setAttribute("data-accent", accent);
					combos += 1;
					const baseProbe = document.querySelector<HTMLElement>("[data-w577-theme-probe]");
					if (baseProbe) {
						const baseStyle = getComputedStyle(baseProbe);
						baseFgMin = Math.min(
							baseFgMin,
							Math.round(contrast(baseStyle.color, baseStyle.backgroundColor) * 100) / 100,
						);
					}
					for (const { id } of TONES) {
						const surface = document.querySelector<HTMLElement>(
							`[data-w577-tone="${id}"] [data-w577-tone-surface]`,
						);
						if (!surface) continue;
						const bg = getComputedStyle(surface).backgroundColor;
						for (const level of ["label-1", "label-2", "label-3", "label-4"]) {
							const line = surface.querySelector<HTMLElement>(`[data-w577-tone-line="${level}"]`);
							if (!line) continue;
							const fg = getComputedStyle(line).color;
							const ratio = Math.round(contrast(fg, bg) * 100) / 100;
							const key = `${id}/${level}`;
							const prev = worst[key];
							if (!prev || ratio < prev.ratio) {
								worst[key] = { ratio, where: `${scheme}/${preset}/${accent}`, color: fg, bg };
							}
							if ((level === "label-3" || level === "label-4") && ratio < 4.5) {
								failures.push(`${key} ${ratio} @ ${scheme}/${preset}/${accent}`);
							}
						}
						for (const kind of ["sunken", "hover"] as const) {
							const derived = surface.querySelector<HTMLElement>(`[data-w577-derived-surface="${kind}"]`);
							if (!derived) continue;
							const derivedBg = getComputedStyle(derived).backgroundColor;
							for (const level of ["label-1", "label-2", "label-3", "label-4"]) {
								const span = derived.querySelector<HTMLElement>(`[data-w577-derived-line="${level}"]`);
								if (!span) continue;
								const fg = getComputedStyle(span).color;
								const ratio = Math.round(contrast(fg, derivedBg) * 100) / 100;
								const key = `${id}/${kind}/${level}`;
								const prev = worst[key];
								if (!prev || ratio < prev.ratio) {
									worst[key] = { ratio, where: `${scheme}/${preset}/${accent}`, color: fg, bg: derivedBg };
								}
								if (ratio < 4.5) {
									failures.push(`${key} ${ratio} @ ${scheme}/${preset}/${accent}`);
								}
							}
						}
					}
					if (baseProbe) {
						const baseStyle = getComputedStyle(baseProbe);
						if (contrast(baseStyle.color, baseStyle.backgroundColor) < 4.5) lowBaseCombos += 1;
					}
				}
			}
		}
	} finally {
		if (saved.theme) html.setAttribute("data-theme", saved.theme);
		else html.removeAttribute("data-theme");
		if (saved.scheme) html.setAttribute("data-color-scheme", saved.scheme);
		else html.removeAttribute("data-color-scheme");
		if (saved.uiTheme) html.setAttribute("data-ui-theme", saved.uiTheme);
		else html.removeAttribute("data-ui-theme");
		if (saved.accent) html.setAttribute("data-accent", saved.accent);
		else html.removeAttribute("data-accent");
	}
	const minFor = (level: string): number => {
		const values = Object.entries(worst)
			.filter(([key]) => key.endsWith(`/${level}`))
			.map(([, value]) => value.ratio);
		return values.length > 0 ? Math.min(...values) : 21;
	};
	const min3 = minFor("label-3");
	const min4 = minFor("label-4");
	return {
		combos,
		baseFgMin: Math.round(baseFgMin * 100) / 100,
		lowBaseCombos,
		minLabel3: Math.round(min3 * 100) / 100,
		minLabel4: Math.round(min4 * 100) / 100,
		failureCount: failures.length,
		failures: failures.slice(0, 8),
		worst,
	};
}

export default {
	"w577-tone-contrast": {
		capture: "[data-w577-tone-stage]",
		async render(root) {
			await render(root);
		},
		measure() {
			const matrix = matrixAudit();
			return {
				visible: sampleCurrentTones(),
				matrix,
				failureCount: matrix.failureCount,
				minLabel3: matrix.minLabel3,
				minLabel4: matrix.minLabel4,
			};
		},
		expect: {
			failureCount: 0,
			minLabel3: { min: 4.5 },
			minLabel4: { min: 4.5 },
		},
	},
} satisfies Record<string, GuiScenario>;
