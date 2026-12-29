import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { DONE_KEY } from "@musepi/client-core/src/lib/onboarding";
import { ONBOARDING_PROVIDER_STEP, OnboardingOverlay } from "@musepi/client-ui-composer/src/composer/OnboardingOverlay";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

let root: Root;
let host: HTMLDivElement;
let previousLocale: ReturnType<typeof getLocaleSnapshot>;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("en-US");
	localStorage.clear();
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	localStorage.clear();
	setLocale(previousLocale);
});

function renderOverlay(step?: number): void {
	act(() => {
		root.render(<OnboardingOverlay rpc={null} providerEvent={null} />);
	});
	if (step !== undefined) {
		act(() => {
			window.dispatchEvent(new CustomEvent("musepi-open-onboarding", { detail: { step } }));
		});
	}
}

function clickDot(index: number): void {
	const dots = [...host.querySelectorAll<HTMLButtonElement>(".gui-onboarding-dot")];
	const target = dots[index];
	if (!target) throw new Error(`Missing pager dot ${index} (count=${dots.length})`);
	act(() => {
		target.click();
	});
}

describe("OnboardingOverlay desktop walkthrough (Wave-16 polished real components)", () => {
	test("step 0 renders live language, theme, palette, and accent preview alongside appearance controls", () => {
		renderOverlay();

		// No legacy cramped miniature app window or clipped engine segmented bar.
		expect(host.querySelector(".gui-obo-morph-window") === null).toBe(true);
		expect(host.querySelector(".gui-obo-engine-seg") === null).toBe(true);
		expect(host.querySelector('[data-slice="appearance-live"]') === null).toBe(false);

		expect(host.querySelector('[data-preview-chip="language"]')?.textContent).toContain("English");
		expect(host.querySelector('[data-preview-chip="palette"]')?.textContent?.length).toBeGreaterThan(0);
		expect(host.querySelector('[data-preview-chip="accent"]')?.textContent?.length).toBeGreaterThan(0);
		expect(host.querySelector(".gui-obo-chat-user-bubble")?.textContent).toContain("calm palette");

		// Language & appearance controls remain intact.
		expect(host.textContent).toContain("Language");
		expect(host.textContent).toContain("Interface theme");
	});

	test("tracks directional step transitions via Button, dots, and keyboard", () => {
		renderOverlay();

		expect(host.querySelector(".gui-onboarding-backdrop")?.getAttribute("data-step")).toBe("0");
		expect(host.querySelector(".gui-onboarding-next.gui-pbtn") === null).toBe(false);

		act(() => {
			host.querySelector<HTMLButtonElement>(".gui-onboarding-next")?.click();
		});
		expect(host.querySelector(".gui-onboarding-backdrop")?.getAttribute("data-step")).toBe(
			String(ONBOARDING_PROVIDER_STEP),
		);
		expect(host.querySelector(".gui-obo-step-motion")?.getAttribute("data-step-dir")).toBe("fwd");
		expect(host.querySelector('[data-slice="providers-vault"]') === null).toBe(false);
		expect(host.querySelector(".gui-obo-vault-slice") === null).toBe(false);
		expect(host.querySelector(".gui-obo-acp-note")?.textContent).toContain("Claude Code");

		clickDot(3);
		expect(host.querySelector(".gui-onboarding-backdrop")?.getAttribute("data-step")).toBe("3");
		expect(host.querySelector(".gui-obo-step-motion")?.getAttribute("data-step-dir")).toBe("fwd");

		// Escape steps backward with directional back animation.
		act(() => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		});
		expect(host.querySelector(".gui-onboarding-backdrop")?.getAttribute("data-step")).toBe("2");
		expect(host.querySelector(".gui-obo-step-motion")?.getAttribute("data-step-dir")).toBe("back");
	});

	test("step 2 renders AGY breadcrumb header + split dock + Swarm status card slice in engineering layout and switches live to knowledge layout", () => {
		renderOverlay();
		clickDot(2);

		expect(host.querySelector('[data-slice="workbench-swarm"]') === null).toBe(false);
		expect(host.querySelector(".gui-obo-session-tabs--live") === null).toBe(true);
		expect(host.querySelector(".gui-obo-breadcrumb")?.textContent).toContain("MusePi");
		expect(host.querySelector(".gui-obo-breadcrumb")?.textContent).toContain("auth-refactor");
		expect(host.querySelector(".gui-obo-mention-chip")?.textContent).toContain("auth.ts");
		expect(host.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("Diff");
		expect(host.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("Files");
		expect(host.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("Term");
		expect(host.querySelector(".gui-obo-swarm-rail")?.textContent).toContain("Coordinator");
		expect(host.querySelector(".gui-obo-swarm-rail")?.textContent).toContain("Verifier");
		expect(host.querySelectorAll(".gui-spotlight").length).toBeGreaterThanOrEqual(4);

		// Switching to Knowledge Work transforms the right preview into a calm reader workspace.
		act(() => {
			host.querySelector<HTMLButtonElement>('[data-layout-choice="knowledge"]')?.click();
		});
		expect(host.querySelector('[data-slice="workbench-knowledge"]') === null).toBe(false);
		expect(host.querySelector(".gui-obo-session-tabs") === null).toBe(true);
		expect(host.querySelector(".gui-obo-breadcrumb") === null).toBe(true);
		expect(host.querySelector(".gui-obo-dock-tabs") === null).toBe(true);
		expect(host.querySelector(".gui-obo-swarm-rail") === null).toBe(true);
	});

	test("step 3 mounts the REAL VoiceOrb in both setup hero and truthful voice slice with mode picker", async () => {
		renderOverlay(3);
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		const voiceHero = host.querySelector(".gui-obo-voice-hero");
		expect(voiceHero === null).toBe(false);
		expect(voiceHero?.classList.contains("gui-spotlight")).toBe(true);
		// Real VoiceOrb component (`.gui-voice-orb`) replaces legacy fake `.gui-obo-orb`.
		expect(host.querySelector(".gui-obo-orb") === null).toBe(true);
		const realOrbs = [...host.querySelectorAll(".gui-voice-orb")];
		expect(realOrbs.length).toBe(2);
		expect(realOrbs[0]?.getAttribute("data-phase")).toBe("listening");

		// Real Button tablist drives VoiceOrb phase synchronously across left hero and right slice.
		const modeTabs = [...host.querySelectorAll<HTMLButtonElement>('.gui-obo-voice-modes [role="tab"]')];
		expect(modeTabs.map(el => el.textContent?.trim())).toEqual(["Speech Dictation", "Voice Orb", "Read Aloud"]);
		expect(modeTabs.every(el => el.classList.contains("gui-pbtn"))).toBe(true);
		expect(voiceHero?.getAttribute("data-voice-mode")).toBe("dictation");

		act(() => modeTabs[1]?.click());
		expect(voiceHero?.getAttribute("data-voice-mode")).toBe("orb");
		expect(host.querySelector(".gui-obo-voice-slice .gui-voice-orb")?.getAttribute("data-phase")).toBe(
			"transcribing",
		);

		act(() => modeTabs[2]?.click());
		expect(voiceHero?.getAttribute("data-voice-mode")).toBe("read-aloud");
		expect(host.querySelector(".gui-obo-voice-slice .gui-voice-orb")?.getAttribute("data-phase")).toBe("working");

		expect(host.querySelector('[data-slice="voice-orb"]') === null).toBe(false);
		expect(host.querySelectorAll(".gui-obo-voice-slice-wave i").length).toBe(7);
		expect(host.textContent?.toLowerCase()).not.toContain("full-duplex");
	});

	test("step 4 keeps left column focused on summary & optional setup and right column as quick-start launchpad", () => {
		renderOverlay(4);

		const leftPane = host.querySelector(".gui-onboarding-pane");
		const rightPane = host.querySelector(".gui-onboarding-visual");
		expect(leftPane === null).toBe(false);
		expect(rightPane === null).toBe(false);

		const chips = [...host.querySelectorAll(".gui-obo-summary-chip")].map(el => el.textContent);
		expect(chips).toHaveLength(3);
		expect(chips.some(text => text?.includes("Layout"))).toBe(true);
		expect(chips.some(text => text?.includes("Tabs"))).toBe(false);
		expect(chips.some(text => text?.includes("Smooth caret"))).toBe(true);
		expect(chips.some(text => text?.includes("Stats"))).toBe(true);

		// Redundant pillar wall removed from left column; launchpad lives exclusively in right column.
		expect(leftPane?.querySelector(".gui-obo-pillar-card") === null).toBe(true);
		expect(rightPane?.querySelector('[data-slice="ready-launchpad"]') === null).toBe(false);
		expect(rightPane?.querySelectorAll("[data-stage-action].gui-spotlight").length).toBe(4);
		expect(host.textContent).not.toContain("Design mode (new)");

		const branchLabels = [...host.querySelectorAll(".gui-obo-branch-head")].map(el => el.textContent);
		expect(branchLabels).toEqual(["Import sessions", "Personalize & companion", "Local memory"]);

		act(() => {
			host.querySelector<HTMLButtonElement>(".gui-onboarding-next")?.click();
		});
		expect(localStorage.getItem(DONE_KEY)).toBe("1");
	});

	test("renders localized zh-CN copy across all steps without raw key leaks or false full-duplex claims", () => {
		setLocale("zh-CN");
		renderOverlay();

		for (let i = 0; i < 5; i++) {
			clickDot(i);
			const text = host.textContent ?? "";
			expect(text).not.toContain("settings.onboarding");
			expect(text).not.toContain("全双工");
			expect(host.querySelector("[data-dot-matrix]") === null).toBe(true);
		}

		expect(host.textContent).toContain("语音光球与离线听写");
		expect(host.textContent).toContain("多引擎智能体工作台");
		expect(host.textContent).toContain("自由分屏与 Swarm 编排");
		expect(host.textContent).toContain("跨端随行与本地 Linux");
		expect(host.textContent).not.toContain("设计模式（新）");

		clickDot(0);
		expect(host.querySelector('[data-preview-chip="language"]')?.textContent).toContain("中文");
	});

	test("skip-to-chat completes onboarding from step 0 and emits firstRun finished event", async () => {
		let receivedFirstRun: boolean | null = null;
		const onFinished = (e: Event): void => {
			receivedFirstRun = (e as CustomEvent<{ firstRun?: boolean }>).detail?.firstRun ?? null;
		};
		window.addEventListener("musepi-onboarding-finished", onFinished);
		try {
			renderOverlay();
			const skipBtn = host.querySelector<HTMLButtonElement>(".gui-onboarding-skip");
			expect(skipBtn === null).toBe(false);
			expect(skipBtn?.textContent).toContain("Skip to chat");
			act(() => {
				skipBtn?.click();
			});
			expect(localStorage.getItem(DONE_KEY)).toBe("1");
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 260));
			});
			expect(receivedFirstRun === true).toBe(true);
		} finally {
			window.removeEventListener("musepi-onboarding-finished", onFinished);
		}
	});
});
