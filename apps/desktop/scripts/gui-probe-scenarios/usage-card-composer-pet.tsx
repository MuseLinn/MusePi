import { setLocale, setThemePreference } from "@musepi/client-core";
import { companionArtForId } from "@musepi/client-core/src/lib/companion";
import { ComposerFrame } from "@musepi/client-core/src/lib/composer-frame";
import { refreshFlattenedRootColorTokens } from "@musepi/client-core/src/lib/theme";
import { CompanionArt } from "@musepi/client-ui-composer/src/composer/CompanionArt";
import { WelcomeStatsCard } from "@musepi/client-ui-composer/src/composer/WelcomeStatsCard";
import { type GuiScenario, measure, mount, sleep } from "../gui-probe-helpers";

function syncProbeTheme(): void {
	const theme = document.documentElement.getAttribute("data-theme");
	if (theme === "light" || theme === "dark") setThemePreference(theme);
	refreshFlattenedRootColorTokens();
}

async function syncProbeThemeSettled(): Promise<void> {
	syncProbeTheme();
	// Scheme changes run a short color transition; capture after it settles.
	await sleep(400);
}

function themeInkOk(): boolean {
	const theme = document.documentElement.getAttribute("data-theme");
	const text = getComputedStyle(document.documentElement).getPropertyValue("--color-text");
	if (theme === "dark") return !text.includes("0.26");
	if (theme === "light") return text.includes("0.26") || text.includes("0.24");
	return false;
}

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
		],
	};
	localStorage.setItem(
		"musepi-gui-usage-stats",
		JSON.stringify({ "30d": { main, yearly: { ...main, timeSeries: series } } }),
	);
	localStorage.setItem("musepi-gui-welcome-stats", "expanded");
	localStorage.setItem("musepi-gui-usage-metric-mode", "all");
}

function truncatedSeg(body: ParentNode): boolean {
	return Array.from(body.querySelectorAll(".gui-welcome-stats .gui-seg-item")).some(el => {
		const label = el.querySelector(".gui-seg-item-label") ?? el;
		return label.scrollWidth > label.clientWidth + 1 || el.scrollWidth > el.clientWidth + 1;
	});
}

async function sampleFrameDeltas(sampleMs = 480): Promise<{ frames: number; p95: number; max: number }> {
	const deltas: number[] = [];
	let last = performance.now();
	const start = last;
	await new Promise<void>(resolve => {
		const tick = (now: number) => {
			deltas.push(now - last);
			last = now;
			if (now - start >= sampleMs) resolve();
			else requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
	const sorted = deltas.slice(1).sort((a, b) => a - b);
	const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
	return { frames: sorted.length, p95, max: sorted[sorted.length - 1] ?? 0 };
}

async function waitForStatsSettled(): Promise<void> {
	const deadline = performance.now() + 900;
	while (performance.now() < deadline) {
		const surface = document.querySelector(".gui-welcome-stats-surface");
		const running = surface
			? surface.getAnimations({ subtree: true }).some(animation => animation.playState === "running")
			: false;
		if (!running) return;
		await sleep(40);
	}
}

function rangeLabelVisible(body: ParentNode): boolean {
	return Array.from(body.querySelectorAll(".gui-welcome-stats .gui-seg-item-label")).some(
		el => (el.textContent ?? "").includes("30 天") && el.scrollWidth <= el.clientWidth + 1,
	);
}

function ComposerPetPreview({
	mood,
	state,
}: {
	mood: "rest" | "working" | "waiting" | "error";
	state?: "writing" | "searching" | "drowsy" | null;
}): React.ReactNode {
	const art = companionArtForId("pixel:musepi");
	return (
		<div
			className="gui-composer-pet-probe"
			style={{ width: 560, height: 320, paddingTop: 160, boxSizing: "border-box", overflow: "visible" }}
		>
			<div className="gui-composer" style={{ width: "100%" }}>
				<ComposerFrame
					attachments={[]}
					onRemoveAttachment={() => {}}
					onEditSketch={() => {}}
					footerLeft={null}
					footerRight={null}
					pet={({ hovered, hopping, reaction }) => (
						<CompanionArt
							mood={hopping ? "dragging" : hovered ? "hover" : mood}
							state={hovered ? null : (state ?? null)}
							art={art}
							size={48}
							interaction={reaction}
						/>
					)}
				>
					<div className="gui-ta-stack">
						<textarea className="gui-ta-welcome" defaultValue="" placeholder="Message" />
					</div>
				</ComposerFrame>
			</div>
		</div>
	);
}

const scenarios = {
	"welcome-stats-workbench": {
		capture: ".gui-welcome-stats-surface",
		width: 640,
		async render(root) {
			setLocale("zh-CN");
			seedUsageCache();
			await mount(<WelcomeStatsCard rpc={null} scene="workbench" />, root);
			await sleep(320);
			await waitForStatsSettled();
		},
		async measure(body) {
			await syncProbeThemeSettled();
			const panel = body.querySelector(".gui-welcome-stats");
			const surface = body.querySelector<HTMLElement>(".gui-welcome-stats-surface");
			const overflow = panel ? panel.getBoundingClientRect().width > window.innerWidth : true;
			return {
				elements: measure(body, {
					panel: ".gui-welcome-stats",
					surface: ".gui-welcome-stats-surface",
				}),
				kpiCount: body.querySelectorAll(".gui-welcome-stats__kpi").length,
				heatCount: body.querySelectorAll(".gui-welcome-stats__cell").length,
				noOverflow: !overflow,
				noTruncatedSeg: !truncatedSeg(body),
				rangeLabelVisible: rangeLabelVisible(body),
				scene: surface?.dataset.scene ?? "",
				themeInkOk: themeInkOk(),
				reduced:
					window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
					document.documentElement.classList.contains("gui-motion-off"),
				morphUsesLayout: Boolean(surface?.style.width || surface?.style.height),
				frame: await sampleFrameDeltas(),
			};
		},
		expect: {
			kpiCount: { min: 6 },
			heatCount: 140,
			noOverflow: true,
			noTruncatedSeg: true,
			rangeLabelVisible: true,
			scene: "workbench",
			morphUsesLayout: false,
			themeInkOk: true,
		},
	},
	"welcome-stats-bot": {
		capture: ".gui-welcome-stats-surface",
		width: 640,
		async render(root) {
			setLocale("zh-CN");
			localStorage.setItem("musepi-gui-welcome-stats", "expanded");
			await mount(<WelcomeStatsCard rpc={null} scene="bot" bots={[{ id: "b1", name: "Coder" }]} />, root);
			await sleep(320);
			await waitForStatsSettled();
		},
		async measure(body) {
			await syncProbeThemeSettled();
			const surface = body.querySelector<HTMLElement>(".gui-welcome-stats-surface");
			return {
				elements: measure(body, { panel: ".gui-welcome-stats" }),
				scene: surface?.dataset.scene ?? "",
				emptyCopy: (body.textContent ?? "").includes("暂无 Bot 用量记录"),
				noTruncatedSeg: !truncatedSeg(body),
				themeInkOk: themeInkOk(),
			};
		},
		expect: {
			scene: "bot",
			emptyCopy: true,
			noTruncatedSeg: true,
			themeInkOk: true,
		},
	},
	"welcome-stats-compact": {
		capture: ".gui-welcome-stats-surface",
		width: 640,
		async render(root) {
			setLocale("zh-CN");
			seedUsageCache();
			localStorage.setItem("musepi-gui-welcome-stats", "compact");
			await mount(<WelcomeStatsCard rpc={null} scene="workbench" />, root);
			await sleep(320);
			await waitForStatsSettled();
		},
		async measure(body) {
			await syncProbeThemeSettled();
			const surface = body.querySelector<HTMLElement>(".gui-welcome-stats-surface");
			return {
				elements: measure(body, { surface: ".gui-welcome-stats-surface" }),
				mode: surface?.dataset.mode ?? "",
				hasPill: body.querySelector(".gui-welcome-stats-pill") !== null,
				themeInkOk: themeInkOk(),
			};
		},
		expect: {
			mode: "compact",
			hasPill: true,
			themeInkOk: true,
		},
	},
	"composer-pixel-idle": {
		capture: ".gui-composer-pet-probe",
		width: 640,
		height: 420,
		async render(root) {
			setLocale("zh-CN");
			await mount(<ComposerPetPreview mood="rest" />, root);
			await sleep(320);
		},
		async measure(body) {
			await syncProbeThemeSettled();
			const pet = body.querySelector<HTMLElement>(".gui-composer-pet");
			const img = body.querySelector<HTMLImageElement>(".gui-pixel-stage");
			const petStyle = pet ? getComputedStyle(pet) : null;
			return {
				elements: measure(body, { pet: ".gui-composer-pet", stage: ".gui-pixel-stage" }),
				frame: body.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame") ?? "",
				pixelated: img ? getComputedStyle(img).imageRendering : "",
				integerScale: Number.isInteger(Number(img?.dataset.pixelScale ?? "0")),
				boxShadow: petStyle?.boxShadow ?? "",
				filter: petStyle?.filter ?? "",
				ariaHidden: pet?.getAttribute("aria-hidden") === "true",
				themeInkOk: themeInkOk(),
			};
		},
		expect: {
			frame: "idle",
			pixelated: "pixelated",
			integerScale: true,
			boxShadow: "none",
			filter: "none",
			ariaHidden: true,
			themeInkOk: true,
		},
	},
	"composer-pixel-working": {
		capture: ".gui-composer-pet-probe",
		width: 640,
		height: 420,
		async render(root) {
			setLocale("zh-CN");
			await mount(<ComposerPetPreview mood="working" state="writing" />, root);
			await sleep(320);
		},
		async measure(body) {
			await syncProbeThemeSettled();
			return {
				elements: measure(body, { pet: ".gui-composer-pet" }),
				frame: body.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame") ?? "",
				themeInkOk: themeInkOk(),
			};
		},
		expect: { frame: "working", themeInkOk: true },
	},
	"composer-pixel-waiting": {
		capture: ".gui-composer-pet-probe",
		width: 640,
		height: 420,
		async render(root) {
			setLocale("zh-CN");
			await mount(<ComposerPetPreview mood="waiting" />, root);
			await sleep(320);
		},
		async measure(body) {
			await syncProbeThemeSettled();
			return {
				elements: measure(body, { pet: ".gui-composer-pet" }),
				frame: body.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame") ?? "",
				themeInkOk: themeInkOk(),
			};
		},
		expect: { frame: "idle", themeInkOk: true },
	},
	"composer-pixel-sleep": {
		capture: ".gui-composer-pet-probe",
		width: 640,
		height: 420,
		async render(root) {
			setLocale("zh-CN");
			await mount(<ComposerPetPreview mood="rest" state="drowsy" />, root);
			await sleep(320);
		},
		async measure(body) {
			await syncProbeThemeSettled();
			return {
				elements: measure(body, { pet: ".gui-composer-pet" }),
				frame: body.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame") ?? "",
				themeInkOk: themeInkOk(),
			};
		},
		expect: { frame: "sleep", themeInkOk: true },
	},
	"composer-pixel-hover": {
		capture: ".gui-composer-pet-probe",
		width: 640,
		height: 420,
		async render(root) {
			setLocale("zh-CN");
			await mount(<ComposerPetPreview mood="rest" />, root);
			await sleep(40);
			const pet = document.querySelector<HTMLElement>(".gui-composer-pet");
			pet?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
			await sleep(40);
		},
		async measure(body) {
			await syncProbeThemeSettled();
			const hint = body.querySelector<HTMLElement>(".gui-composer-pet__hint");
			return {
				elements: measure(body, { pet: ".gui-composer-pet", hint: ".gui-composer-pet__hint" }),
				frame: body.querySelector("[data-pixel-frame]")?.getAttribute("data-pixel-frame") ?? "",
				hintVisible: hint !== null,
				hintInert: hint ? getComputedStyle(hint).pointerEvents === "none" : false,
				themeInkOk: themeInkOk(),
			};
		},
		expect: {
			frame: "happy",
			hintVisible: true,
			hintInert: true,
			themeInkOk: true,
		},
		steps: [{ hover: ".gui-composer-pet" }, { waitMs: 200 }],
	},
} satisfies Record<string, GuiScenario>;

export default scenarios;
