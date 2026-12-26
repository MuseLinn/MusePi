import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, type ResolvedPluginTheme, setLocale, setPluginThemes } from "@musepi/client-core";
import { setInterfaceLayout } from "@musepi/client-core/src/lib/interface-layout";
import { OnboardingOverlay } from "@musepi/client-ui-composer/src/composer/OnboardingOverlay";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

let root: Root;
let host: HTMLDivElement;
let previousLocale: ReturnType<typeof getLocaleSnapshot>;

const CHIIKAWA_THEMES: ResolvedPluginTheme[] = [
	{
		id: "plugin:chiikawa:light",
		rawId: "chiikawa-light",
		label: "Chiikawa 全家福",
		mode: "light",
		source: "plugin",
		pluginName: "chiikawa-theme",
		seeds: {
			background: "#fff8f2",
			foreground: "#2d2420",
			primary: "#ff8ba7",
			card: "#ffffff",
		},
		swatches: {
			bg: "#fff8f2",
			card: "#ffffff",
			accent: "#ff8ba7",
			fg: "#2d2420",
		},
	},
	{
		id: "plugin:chiikawa:dark",
		rawId: "chiikawa-dark",
		label: "Chiikawa 全家福",
		mode: "dark",
		source: "plugin",
		pluginName: "chiikawa-theme",
		seeds: {
			background: "#1c1822",
			foreground: "#f7eef4",
			primary: "#ff9ebb",
			card: "#26202e",
		},
		swatches: {
			bg: "#1c1822",
			card: "#26202e",
			accent: "#ff9ebb",
			fg: "#f7eef4",
		},
	},
];

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
	setInterfaceLayout("engineering");
	setPluginThemes([], []);
	host = document.createElement("div");
	host.id = "root";
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	localStorage.clear();
	setInterfaceLayout("engineering");
	setPluginThemes([], []);
	setLocale(previousLocale);
});

function renderOverlay(step?: number): void {
	act(() => {
		root.render(<OnboardingOverlay rpc={null} />);
	});
	if (step !== undefined) {
		act(() => {
			window.dispatchEvent(new CustomEvent("musepi-open-onboarding", { detail: { step } }));
		});
	}
}

describe("Wave-16 Stream 16A onboarding polish", () => {
	test("resolves plugin paired theme labels cleanly and never shows raw pair: prefix", () => {
		setPluginThemes(CHIIKAWA_THEMES, []);
		renderOverlay(0);

		// Switch theme mode to Unified ("深浅统一").
		const unifiedRadio = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
			el => el.textContent?.trim() === "深浅统一",
		);
		expect(unifiedRadio === undefined).toBe(false);
		act(() => unifiedRadio!.click());

		const selectTrigger = host.querySelector<HTMLButtonElement>(".gui-obo-palette-select");
		expect(selectTrigger === null).toBe(false);

		// Open dropdown and choose paired plugin theme.
		act(() => selectTrigger!.click());
		const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
		const chiikawaOption = options.find(opt => opt.textContent?.includes("Chiikawa 全家福"));
		expect(chiikawaOption === undefined).toBe(false);
		expect(options.every(opt => !opt.textContent?.includes("pair:"))).toBe(true);

		act(() => chiikawaOption!.click());

		// Trigger and Step 0 live preview palette chip display clean label, never raw pair:.
		expect(selectTrigger!.textContent?.trim()).toBe("Chiikawa 全家福");
		expect(selectTrigger!.textContent).not.toContain("pair:");
		const paletteChip = host.querySelector('[data-preview-chip="palette"]');
		expect(paletteChip?.textContent).toContain("Chiikawa 全家福");
		expect(paletteChip?.textContent).not.toContain("pair:");
	});

	test("Escape closes an open GuiSelect dropdown on step 0 without closing modal, and on later steps without stepping back", () => {
		renderOverlay(0);

		const trigger = host.querySelector<HTMLButtonElement>(".gui-obo-palette-select");
		expect(trigger === null).toBe(false);

		// Open dropdown.
		act(() => trigger!.click());
		expect(trigger!.getAttribute("aria-expanded")).toBe("true");
		expect(document.querySelector('[role="listbox"]') === null).toBe(false);

		// First Escape closes ONLY the dropdown and returns focus to the trigger.
		const firstEsc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
		act(() => {
			document.dispatchEvent(firstEsc);
		});

		expect(firstEsc.defaultPrevented).toBe(true);
		expect(trigger!.getAttribute("aria-expanded")).toBe("false");
		expect(document.activeElement).toBe(trigger);

		// Modal stays open on Step 0 and is NOT closing.
		const backdrop = host.querySelector(".gui-onboarding-backdrop");
		expect(backdrop === null).toBe(false);
		expect(backdrop?.getAttribute("data-step")).toBe("0");
		expect(backdrop?.classList.contains("gui-onboarding-backdrop--closing")).toBe(false);

		// Second Escape (with dropdown closed) now closes the modal from Step 0.
		const secondEsc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
		act(() => {
			document.dispatchEvent(secondEsc);
		});
		expect(
			host.querySelector(".gui-onboarding-backdrop")?.classList.contains("gui-onboarding-backdrop--closing"),
		).toBe(true);
	});

	test("step 0 right preview responds live to language, theme, and accent controls with zero clipped engine switcher", () => {
		renderOverlay(0);

		expect(host.querySelector('[data-slice="appearance-live"]') === null).toBe(false);
		expect(host.querySelector(".gui-obo-engine-seg") === null).toBe(true);
		expect(host.querySelector('[data-preview-chip="language"]')?.textContent).toContain("中文");

		// Switch language to English -> preview translates live.
		const englishRadio = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
			el => el.textContent?.trim() === "English",
		);
		expect(englishRadio === undefined).toBe(false);
		act(() => englishRadio!.click());
		expect(host.querySelector('[data-preview-chip="language"]')?.textContent).toContain("English");
		expect(host.querySelector(".gui-obo-chat-user-bubble")?.textContent).toContain("calm palette");

		// Switch theme to Light -> preview reflects light scheme live.
		const lightRadio = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
			el => el.textContent?.trim() === "Light",
		);
		expect(lightRadio === undefined).toBe(false);
		act(() => lightRadio!.click());
		expect(host.querySelector('[data-slice="appearance-live"]')?.getAttribute("data-preview-scheme")).toBe("light");
		expect(host.querySelector('[data-preview-chip="scheme"]')?.textContent).toContain("Light");

		// Switch accent to Ocean -> preview updates accent chip live.
		const oceanBtn = [...host.querySelectorAll<HTMLButtonElement>(".gui-obo-appearance-card")].find(el =>
			el.textContent?.includes("Ocean"),
		);
		expect(oceanBtn === undefined).toBe(false);
		act(() => oceanBtn!.click());
		expect(host.querySelector('[data-slice="appearance-live"]')?.getAttribute("data-preview-accent")).toBe("ocean");
		expect(host.querySelector('[data-preview-chip="accent"]')?.textContent).toContain("Ocean");
	});

	test("step 2 live-switches between Software Engineering workbench and calm Knowledge Work preview", () => {
		renderOverlay(2);

		// Default is Software Engineering: Diff/Files/Term dock + @auth.ts + Swarm rail.
		expect(host.querySelector('[data-slice="workbench-swarm"]') === null).toBe(false);
		expect(host.querySelector(".gui-obo-dock-tabs") === null).toBe(false);
		expect(host.querySelector(".gui-obo-swarm-rail") === null).toBe(false);

		// Switch to Knowledge Work ("知识工作").
		const knowledgeBtn = host.querySelector<HTMLButtonElement>('[data-layout-choice="knowledge"]');
		expect(knowledgeBtn === null).toBe(false);
		act(() => knowledgeBtn!.click());

		expect(host.querySelector('[data-slice="workbench-knowledge"]') === null).toBe(false);
		expect(host.querySelector('[data-layout-preview="knowledge"]') === null).toBe(false);
		expect(host.querySelector(".gui-obo-knowledge-reader") === null).toBe(false);
		// No coding dock or Swarm strip in Knowledge Work preview!
		expect(host.querySelector(".gui-obo-dock-tabs") === null).toBe(true);
		expect(host.querySelector(".gui-obo-swarm-rail") === null).toBe(true);

		// Welcome stats mode updates live in preview.
		const hiddenStatsBtn = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
			el => el.textContent?.trim() === "关闭",
		);
		expect(hiddenStatsBtn === undefined).toBe(false);
		act(() => hiddenStatsBtn!.click());
		expect(host.querySelector('[data-stats-preview="hidden"]') === null).toBe(false);

		// Switch back to Software Engineering -> restores full workbench preview.
		const engineeringBtn = host.querySelector<HTMLButtonElement>('[data-layout-choice="engineering"]');
		expect(engineeringBtn === null).toBe(false);
		act(() => engineeringBtn!.click());
		expect(host.querySelector('[data-slice="workbench-swarm"]') === null).toBe(false);
		expect(host.querySelector(".gui-obo-dock-tabs") === null).toBe(false);
		expect(host.querySelector(".gui-obo-swarm-rail") === null).toBe(false);
	});

	test("step 3 voice setup uses truthful dictation, orb, and read-aloud modes with real VoiceOrb", async () => {
		renderOverlay(3);
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		const text = host.textContent ?? "";
		expect(text).toContain("语音听写与朗读播报");
		expect(text).not.toContain("全双工");

		const modeTabs = [...host.querySelectorAll<HTMLButtonElement>('.gui-obo-voice-modes [role="tab"]')];
		expect(modeTabs.map(el => el.textContent?.trim())).toEqual(["语音听写", "语音光球", "朗读播报"]);

		// Real VoiceOrb renders in both panes and switches phase truthfully per mode.
		expect(host.querySelectorAll(".gui-voice-orb").length).toBe(2);
		expect(host.querySelector(".gui-obo-voice-slice .gui-voice-orb")?.getAttribute("data-phase")).toBe("listening");

		act(() => modeTabs[1]!.click());
		expect(host.querySelector(".gui-obo-voice-slice .gui-voice-orb")?.getAttribute("data-phase")).toBe(
			"transcribing",
		);

		act(() => modeTabs[2]!.click());
		expect(host.querySelector(".gui-obo-voice-slice .gui-voice-orb")?.getAttribute("data-phase")).toBe("working");
		expect(host.querySelector(".gui-obo-voice-slice")?.textContent).toContain("TTS 朗读播报");
	});

	test("step 4 eliminates left/right duplication and keeps left compact while right serves as launchpad", () => {
		renderOverlay(4);

		const leftPane = host.querySelector(".gui-onboarding-pane");
		const rightPane = host.querySelector(".gui-onboarding-visual");
		expect(leftPane === null).toBe(false);
		expect(rightPane === null).toBe(false);

		// Left column: setup summary chips (layout, smooth caret, stats — no session tabs) + optional quick setup branches only (no pillar wall).
		expect(leftPane!.querySelectorAll(".gui-obo-summary-chip").length).toBe(3);
		expect(leftPane!.querySelectorAll(".gui-obo-pillar-card").length).toBe(0);
		expect(leftPane!.querySelector(".gui-obo-launchpad") === null).toBe(true);
		const branches = [...leftPane!.querySelectorAll(".gui-obo-branch-head")].map(el => el.textContent?.trim());
		expect(branches).toEqual(["导入会话", "个性化与伙伴", "本地记忆"]);

		// Right column: 4 focused launchpad highlight cards + primary start CTA.
		const stageCards = [...rightPane!.querySelectorAll("[data-stage-action].gui-spotlight")];
		expect(stageCards.length).toBe(4);
		const stageTitles = [...rightPane!.querySelectorAll(".gui-obo-stage-action-title")].map(el =>
			el.textContent?.trim(),
		);
		const leftText = leftPane!.textContent ?? "";
		for (const title of stageTitles) {
			expect(title && title.length > 0).toBe(true);
			expect(leftText).not.toContain(title!);
		}

		// Expanding Personalize swaps right launchpad to live CompanionArt preview.
		const personalizeBtn = [...leftPane!.querySelectorAll<HTMLButtonElement>(".gui-obo-branch-head")].find(el =>
			el.textContent?.includes("个性化与伙伴"),
		);
		expect(personalizeBtn === undefined).toBe(false);
		act(() => personalizeBtn!.click());
		expect(rightPane!.querySelector(".gui-obo-pet-slice") === null).toBe(false);
		expect(rightPane!.querySelector('[data-slice="ready-launchpad"]') === null).toBe(true);
	});
});
