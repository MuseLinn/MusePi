import { setLocale } from "@musepi/client-core";
import { BUILTIN_PIXEL_PETS } from "@musepi/client-core/src/lib/pixel-pets";
import { StreamInkFeatherController } from "@musepi/client-core/src/lib/stream-ink-highlights";
import { AnimatedPixelPet } from "@musepi/client-ui-composer/src/composer/AnimatedPixelPet";
import { SubagentMiniPets } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { InterfaceLayoutPicker } from "@musepi/client-ui-composer/src/composer/InterfaceLayoutPicker";
import { OnboardingOverlay } from "@musepi/client-ui-composer/src/composer/OnboardingOverlay";
import { PixelPetEditor } from "@musepi/client-ui-composer/src/composer/PixelPetEditor";
import { WelcomeStatsCard } from "@musepi/client-ui-composer/src/composer/WelcomeStatsCard";
import { LadderSlider } from "@musepi/client-ui-settings-form/src/client/LadderSliderBase";
import { useState } from "react";
import { type GuiScenario, measure, mount, readBox, sleep } from "../gui-probe-helpers";

function seedUsageCache(): void {
	const now = Date.now();
	const dayMs = 24 * 60 * 60 * 1000;
	const series = Array.from({ length: 120 }, (_, i) => {
		const wave = ((i * 7 + 3) % 11) / 10;
		const active = i % 3 !== 0 || i > 95;
		const tokens = active ? Math.round(wave * 18_000_000) : 0;
		return {
			timestamp: now - (119 - i) * dayMs,
			requests: active ? Math.max(1, Math.round(wave * 42)) : 0,
			tokens,
		};
	});
	const main = {
		sessionCount: 18,
		overall: {
			totalRequests: 4324,
			totalInputTokens: 320_000_000,
			totalOutputTokens: 18_500_000,
			totalCacheReadTokens: 860_000_000,
			totalCacheWriteTokens: 14_000_000,
			totalTokens: 1_212_500_000,
			totalCost: 48.32,
		},
		timeSeries: series.slice(-30),
		byModel: [
			{
				provider: "google",
				model: "gemini-2.5-pro",
				totalRequests: 1820,
				totalInputTokens: 140_000_000,
				totalOutputTokens: 8_200_000,
				totalCacheReadTokens: 420_000_000,
				totalCacheWriteTokens: 6_000_000,
				totalTokens: 574_200_000,
			},
			{
				provider: "anthropic",
				model: "claude-sonnet-4",
				totalRequests: 1340,
				totalInputTokens: 110_000_000,
				totalOutputTokens: 6_100_000,
				totalCacheReadTokens: 290_000_000,
				totalCacheWriteTokens: 5_000_000,
				totalTokens: 411_100_000,
			},
			{
				provider: "deepseek",
				model: "deepseek-reasoner",
				totalRequests: 1164,
				totalInputTokens: 70_000_000,
				totalOutputTokens: 4_200_000,
				totalCacheReadTokens: 150_000_000,
				totalCacheWriteTokens: 3_000_000,
				totalTokens: 227_200_000,
			},
		],
	};
	localStorage.setItem(
		"musepi-gui-usage-stats",
		JSON.stringify({ "30d": { main, yearly: { ...main, timeSeries: series } } }),
	);
	localStorage.setItem("musepi-gui-welcome-stats", "expanded");
	localStorage.setItem("musepi-gui-usage-metric-mode", "all");
}

function SliderGallery(): React.ReactNode {
	const [g, setG] = useState<string | null>("high");
	const [c, setC] = useState<string | null>("xhigh");
	const [d, setD] = useState<string | null>("medium");
	const [o, setO] = useState<string | null>("auto");
	return (
		<div
			className="gui-prism-slider-gallery"
			style={{
				display: "grid",
				gap: 18,
				width: 340,
				maxWidth: "100%",
				padding: 20,
				borderRadius: 16,
				border: "1px solid var(--border)",
				background: "var(--card)",
			}}
		>
			<div>
				<div style={{ fontSize: 12, opacity: 0.72, marginBottom: 6 }}>Gemini (energy + starfield)</div>
				<LadderSlider
					efforts={["low", "medium", "high", "xhigh"]}
					value={g}
					brandTone="gemini"
					onCommit={setG}
				/>
			</div>
			<div>
				<div style={{ fontSize: 12, opacity: 0.72, marginBottom: 6 }}>Claude (warm tint)</div>
				<LadderSlider
					efforts={["low", "medium", "high", "xhigh"]}
					value={c}
					brandTone="claude"
					onCommit={setC}
				/>
			</div>
			<div>
				<div style={{ fontSize: 12, opacity: 0.72, marginBottom: 6 }}>DeepSeek (ocean tint)</div>
				<LadderSlider
					efforts={["low", "medium", "high", "xhigh"]}
					value={d}
					brandTone="deepseek"
					onCommit={setD}
				/>
			</div>
			<div>
				<div style={{ fontSize: 12, opacity: 0.72, marginBottom: 6 }}>OpenAI / Default (auto)</div>
				<LadderSlider
					efforts={["low", "medium", "high", "xhigh"]}
					value={o}
					resolved="high"
					brandTone="default"
					onCommit={setO}
				/>
			</div>
		</div>
	);
}

function PixelPetGallery(): React.ReactNode {
	const [pet, setPet] = useState(BUILTIN_PIXEL_PETS[0]!);
	const [mood, setMood] = useState<"idle" | "working" | "happy" | "sleep">("working");
	return (
		<div className="gui-prism-pixel-probe" style={{ display: "grid", gap: 16, maxWidth: 700 }}>
			<div
				className="gui-pet-studio"
				style={{ marginBottom: 0 }}
			>
				<div className="gui-pet-studio__stage">
					<div className="gui-pet-studio__canvas">
						<AnimatedPixelPet pet={pet} state={mood} size={56} />
					</div>
					<div className="gui-pet-studio__meta">
						<span className="gui-pet-studio__title">
							{pet.name}
							{pet.source === "musepi" && <span className="gui-pet-source-badge">MusePi</span>}
							{pet.source === "mit" && <span className="gui-pet-source-badge gui-pet-source-badge--mit">MIT</span>}
						</span>
						<span className="gui-pet-studio__desc">{pet.description}</span>
					</div>
				</div>
				<div className="gui-pet-studio__moods">
					{(["idle", "working", "happy", "sleep"] as const).map(state => (
						<button
							key={state}
							type="button"
							className={`gui-pixel-chip${mood === state ? " gui-pixel-chip--active" : ""}`}
							onClick={() => setMood(state)}
						>
							{state === "idle" ? "待机" : state === "working" ? "工作中" : state === "happy" ? "开心" : "休眠"}
						</button>
					))}
				</div>
			</div>
			<div
				style={{
					display: "flex",
					alignItems: "flex-end",
					justifyContent: "space-between",
					gap: 12,
					flexWrap: "wrap",
					padding: 14,
					borderRadius: 14,
					border: "1px solid var(--border)",
					background: "var(--card)",
				}}
			>
				<div style={{ display: "flex", gap: 14, alignItems: "flex-end", flexWrap: "wrap" }}>
					{BUILTIN_PIXEL_PETS.map(c => (
						<button
							key={c.id}
							type="button"
							onClick={() => setPet(c)}
							style={{
								display: "grid",
								justifyItems: "center",
								gap: 4,
								padding: "6px 8px",
								borderRadius: 10,
								border: c.id === pet.id ? "1.5px solid var(--color-accent)" : "1px solid transparent",
								background: "transparent",
								cursor: "pointer",
							}}
						>
							<AnimatedPixelPet pet={c} state={c.id === pet.id ? mood : "idle"} size={40} />
							<span style={{ fontSize: 11, color: "var(--color-text)" }}>{c.name}</span>
						</button>
					))}
				</div>
				<div style={{ display: "grid", justifyItems: "end", gap: 4 }}>
					<SubagentMiniPets count={5} size={22} forceShow />
					<span style={{ fontSize: 11, opacity: 0.65 }}>Subagent minis (5 active)</span>
				</div>
			</div>
			<PixelPetEditor initialPet={pet} canDelete={false} onSave={setPet} onCancel={() => {}} />
		</div>
	);
}

function StreamAndCaretPreview(): React.ReactNode {
	return (
		<div className="gui-prism-stream-probe" style={{ display: "grid", gap: 18, maxWidth: 620 }}>
			<div
				className="tr-md tr-md--streaming"
				style={{
					padding: 18,
					borderRadius: 14,
					border: "1px solid var(--border)",
					background: "var(--card)",
					fontSize: 15,
					lineHeight: 1.6,
				}}
			>
				<p id="ink-demo-p">
					Streaming prose uses zero DOM mutations via CSS.highlights to feather incoming tokens smoothly across five opacity steps.
				</p>
			</div>
			<div
				className="musepi-cm-smooth-caret"
				style={{
					position: "relative",
					padding: "14px 16px",
					borderRadius: 12,
					border: "1px solid var(--border)",
					background: "var(--card)",
					fontSize: 14,
				}}
			>
				<span>询问任务或提出问题？</span>
				<span
					className="musepi-smooth-caret"
					style={{
						opacity: 1,
						transform: "translate3d(170px, 14px, 0)",
						height: 18,
					}}
				/>
			</div>
		</div>
	);
}

const scenarios = {
	"welcome-stats-expanded": {
		capture: ".gui-welcome-stats",
		async render(root) {
			setLocale("zh-CN");
			seedUsageCache();
			await mount(<WelcomeStatsCard rpc={null} />, root);
			await sleep(80);
		},
		async measure(body) {
			const panel = body.querySelector(".gui-welcome-stats");
			const heatCount = body.querySelectorAll(".gui-welcome-stats__cell").length;
			const overflow = panel ? panel.getBoundingClientRect().width > window.innerWidth : true;
			const kpiCount = body.querySelectorAll(".gui-welcome-stats__kpi").length;
			const truncatedSeg = Array.from(body.querySelectorAll(".gui-welcome-stats .gui-seg-item")).some(
				el => el.scrollWidth > el.clientWidth + 1,
			);
			return {
				elements: measure(body, {
					panel: ".gui-welcome-stats",
					bookNote: ".gui-welcome-stats__book",
				}),
				kpiCount,
				heatCount,
				noOverflow: !overflow,
				noTruncatedSeg: !truncatedSeg,
			};
		},
		expect: {
			panel: { "box.w": { min: 380, max: 660 }, "box.h": { min: 180, max: 620 } },
			kpiCount: { min: 6 },
			heatCount: 140,
			noOverflow: true,
			noTruncatedSeg: true,
		},
		steps: [
			{ waitMs: 300 },
			{
				movePath: [
					{ selector: ".gui-welcome-stats", fx: 0.15, fy: 0.2, waitMs: 180 },
					{ selector: ".gui-welcome-stats", fx: 0.5, fy: 0.1, waitMs: 180 },
					{ selector: ".gui-welcome-stats", fx: 0.85, fy: 0.35, waitMs: 220 },
				],
			},
			{ click: ".gui-welcome-stats__head-left button.gui-seg-item:nth-of-type(2)" },
			{ waitMs: 350 },
		],
	},
	"thinking-slider-tinted": {
		capture: ".gui-prism-slider-gallery",
		async render(root) {
			setLocale("zh-CN");
			await mount(<SliderGallery />, root);
			await sleep(120);
		},
		async measure(body) {
			const energyCount = body.querySelectorAll(".gui-slider-energy").length;
			const starCount = body.querySelectorAll(".gui-slider-star").length;
			const runningAnims = document.getAnimations().filter(a => a.playState === "running").length;
			return {
				elements: measure(body, { gallery: ".gui-prism-slider-gallery" }),
				energyCount,
				starCount,
				runningAnims,
			};
		},
		expect: {
			gallery: { "box.w": { min: 300, max: 420 }, "box.h": { min: 180, max: 460 } },
			energyCount: { min: 4 },
			starCount: { min: 28 },
		},
		steps: [
			{ waitMs: 250 },
			{ drag: ".gui-prism-slider-gallery .gui-slider-track", dragDx: 80, dragDy: 0 },
			{ waitMs: 400 },
		],
	},
	"pixel-pet-editor": {
		capture: ".gui-prism-pixel-probe",
		async render(root) {
			setLocale("zh-CN");
			await mount(<PixelPetGallery />, root);
			await sleep(100);
		},
		async measure(body) {
			const mini = body.querySelector<HTMLElement>(".gui-subagent-mini");
			const miniShadow = mini ? getComputedStyle(mini).boxShadow : "none";
			const miniRendering = mini ? getComputedStyle(mini).imageRendering : "";
			const miniCount = body.querySelectorAll(".gui-subagent-mini").length;
			const moreBadge = body.querySelector(".gui-subagent-minis__more")?.textContent?.trim() ?? "";
			const cellCount = body.querySelectorAll(".gui-pixel-cell").length;
			return {
				elements: measure(body, {
					probe: ".gui-prism-pixel-probe",
					editor: ".gui-pixel-editor",
				}),
				miniCount,
				moreBadge,
				miniShadow,
				miniRendering,
				cellCount,
			};
		},
		expect: {
			miniCount: 3,
			moreBadge: "+2",
			miniShadow: "none",
			miniRendering: "pixelated",
			cellCount: { min: 196 },
			editor: { "box.h": { min: 220, max: 760 } },
		},
	},
	"layout-picker": {
		capture: ".gui-layout-grid",
		async render(root) {
			setLocale("zh-CN");
			await mount(
				<div style={{ maxWidth: 560, padding: 16 }}>
					<InterfaceLayoutPicker />
				</div>,
				root,
			);
			await sleep(80);
		},
		async measure(body) {
			const cards = body.querySelectorAll('[role="radio"]').length;
			return {
				elements: measure(body, { picker: ".gui-layout-grid" }),
				cards,
			};
		},
		expect: {
			cards: 2,
			picker: { "box.w": { min: 300, max: 600 }, "box.h": { min: 80, max: 220 } },
		},
		steps: [
			{ waitMs: 250 },
			{
				movePath: [
					{ selector: ".gui-layout-grid", fx: 0.2, fy: 0.5, waitMs: 220 },
					{ selector: ".gui-layout-grid", fx: 0.78, fy: 0.5, waitMs: 250 },
				],
			},
			{ click: '.gui-layout-grid [role="radio"]:first-child' },
			{ waitMs: 300 },
		],
	},
	"onboarding-step2": {
		capture: "viewport",
		async render(root) {
			setLocale("zh-CN");
			localStorage.removeItem("musepi-gui-onboarding-done");
			localStorage.setItem("musepi-gui-onboarding-step", "0");
			await mount(<OnboardingOverlay rpc={null} />, root);
			await sleep(100);
			// Step directly to Step 2 via the interactive progress pill strip.
			const pills = document.querySelectorAll<HTMLButtonElement>("button.gui-onboarding-dot");
			if (pills[2]) {
				pills[2].click();
				await sleep(300);
			}
		},
		async measure(body) {
			const card = readBox(body.querySelector(".gui-onboarding-card"));
			const hasAurora = body.querySelectorAll(".gui-onboarding-aurora").length;
			const pillCount = body.querySelectorAll("button.gui-onboarding-dot").length;
			return {
				elements: measure(body, {
					card: ".gui-onboarding-card",
					layoutPicker: ".gui-layout-grid",
				}),
				hasAurora,
				pillCount,
				fitsViewport: card !== null && card.w <= window.innerWidth && card.h <= window.innerHeight,
			};
		},
		expect: {
			hasAurora: { min: 1 },
			pillCount: 5,
			fitsViewport: true,
		},
	},
	"stream-highlights-and-caret": {
		capture: ".gui-prism-stream-probe",
		async render(root) {
			await mount(<StreamAndCaretPreview />, root);
			const p = document.getElementById("ink-demo-p");
			const textNode = p?.firstChild;
			if (textNode && textNode.nodeType === Node.TEXT_NODE) {
				const ctrl = new StreamInkFeatherController();
				const t = textNode as Text;
				const len = t.data.length;
				const now = performance.now();
				ctrl.pushTextDelta(t, Math.max(0, len - 18), len, now);
				ctrl.pushTextDelta(t, Math.max(0, len - 36), Math.max(0, len - 18), now - 70);
				ctrl.pushTextDelta(t, Math.max(0, len - 54), Math.max(0, len - 36), now - 130);
				ctrl.pushTextDelta(t, Math.max(0, len - 72), Math.max(0, len - 54), now - 190);
				ctrl.pushTextDelta(t, Math.max(0, len - 90), Math.max(0, len - 72), now - 250);
				ctrl.step(now);
			}
			await sleep(40);
		},
		async measure(body) {
			const registry = (CSS as unknown as { highlights?: Map<string, Set<Range>> }).highlights;
			const bucketSizes = [0, 1, 2, 3, 4].map(i => registry?.get(`musepi-stream-f${i}`)?.size ?? 0);
			const caret = body.querySelector<HTMLElement>(".musepi-smooth-caret");
			const caretStyle = caret ? getComputedStyle(caret) : null;
			const reduced =
				window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
				document.documentElement.classList.contains("gui-motion-off");
			return {
				elements: measure(body, {
					probe: ".gui-prism-stream-probe",
					caret: ".musepi-smooth-caret",
				}),
				highlightsSupported: Boolean(registry),
				bucketSizes,
				reduced,
				caretVisibleOk: reduced
					? caretStyle?.display === "none"
					: caretStyle?.position === "absolute" && caretStyle?.width === "1.75px",
			};
		},
		expect: {
			highlightsSupported: true,
			caretVisibleOk: true,
		},
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
