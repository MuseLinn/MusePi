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

describe("OnboardingOverlay desktop walkthrough (Wave-14 real components)", () => {
	test("step 0 renders focused engine-switcher Segmented + complete message bubble slice alongside language & theme setup", () => {
		renderOverlay();

		// No legacy cramped miniature app window.
		expect(host.querySelector(".gui-obo-morph-window") === null).toBe(true);
		expect(host.querySelector('[data-slice="appearance-engines"]') === null).toBe(false);

		const engineRadios = [...host.querySelectorAll<HTMLButtonElement>('.gui-obo-engine-seg [role="radio"]')];
		expect(engineRadios.map(el => el.textContent?.trim())).toEqual([
			"MusePi Native",
			"Claude Code",
			"Codex CLI",
			"Gemini CLI",
		]);
		expect(engineRadios[0]?.getAttribute("aria-checked")).toBe("true");
		expect(host.querySelector(".gui-obo-window-posture")?.textContent).toContain("Approval-first");
		expect(host.querySelector(".gui-obo-tool-name")?.textContent).toBe("edit · auth-session.ts");

		// Switch through ACP third-party runtimes and verify live slice updates.
		act(() => engineRadios[1]?.click());
		expect(engineRadios[1]?.getAttribute("aria-checked")).toBe("true");
		expect(host.querySelector(".gui-obo-window-posture")?.textContent).toContain("ACP Bridge");
		expect(host.querySelector(".gui-obo-tool-name")?.textContent).toBe("patch · agent-router.ts");

		act(() => engineRadios[2]?.click());
		expect(host.querySelector(".gui-obo-tool-name")?.textContent).toBe("bash · bun test --ci");

		act(() => engineRadios[3]?.click());
		expect(host.querySelector(".gui-obo-tool-name")?.textContent).toBe("inspect · schema.sql");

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

	test("step 2 renders focused split header + Swarm status card slice with real Switch & Segmented controls", () => {
		renderOverlay();
		clickDot(2);

		expect(host.querySelector('[data-slice="workbench-swarm"]') === null).toBe(false);
		expect(host.querySelector(".gui-obo-session-tabs--live") === null).toBe(false);
		expect(host.querySelector(".gui-obo-mention-chip")?.textContent).toContain("auth.ts");
		expect(host.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("Diff");
		expect(host.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("Files");
		expect(host.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("Term");
		expect(host.querySelector(".gui-obo-swarm-rail")?.textContent).toContain("Coordinator");
		expect(host.querySelector(".gui-obo-swarm-rail")?.textContent).toContain("Verifier");
		expect(host.querySelectorAll(".gui-spotlight").length).toBeGreaterThanOrEqual(4);
	});

	test("step 3 mounts the REAL VoiceOrb in both setup hero and focused waveform slice with Segmented mode picker", async () => {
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
		expect(modeTabs.map(el => el.textContent?.trim())).toEqual(["Full-Duplex", "Voice Orb", "Live Dictation"]);
		expect(modeTabs.every(el => el.classList.contains("gui-pbtn"))).toBe(true);
		expect(voiceHero?.getAttribute("data-voice-mode")).toBe("full-duplex");

		act(() => modeTabs[1]?.click());
		expect(voiceHero?.getAttribute("data-voice-mode")).toBe("orb");
		expect(host.querySelector(".gui-obo-voice-slice .gui-voice-orb")?.getAttribute("data-phase")).toBe("working");

		act(() => modeTabs[2]?.click());
		expect(voiceHero?.getAttribute("data-voice-mode")).toBe("dictation");
		expect(host.querySelector(".gui-obo-voice-slice .gui-voice-orb")?.getAttribute("data-phase")).toBe(
			"transcribing",
		);

		expect(host.querySelector('[data-slice="voice-orb"]') === null).toBe(false);
		expect(host.querySelectorAll(".gui-obo-voice-slice-wave i").length).toBe(7);
	});

	test("step 4 renders pointer-spotlight launchpad cards and completes cleanly", () => {
		renderOverlay(4);

		const chips = [...host.querySelectorAll(".gui-obo-summary-chip")].map(el => el.textContent);
		expect(chips).toHaveLength(4);
		expect(chips.some(text => text?.includes("Layout"))).toBe(true);
		expect(chips.some(text => text?.includes("Tabs"))).toBe(true);
		expect(chips.some(text => text?.includes("Smooth caret"))).toBe(true);
		expect(chips.some(text => text?.includes("Stats"))).toBe(true);

		const launchpad = host.querySelector(".gui-obo-launchpad");
		expect(launchpad === null).toBe(false);
		const pillars = [...host.querySelectorAll(".gui-obo-pillar-card")];
		expect(pillars).toHaveLength(5);
		expect(pillars.every(card => card.classList.contains("gui-spotlight"))).toBe(true);

		expect(host.querySelector('[data-slice="ready-launchpad"]') === null).toBe(false);
		expect(host.querySelectorAll("[data-stage-action].gui-spotlight").length).toBe(4);
		expect(host.textContent).not.toContain("Design mode (new)");

		const branchLabels = [...host.querySelectorAll(".gui-obo-branch-head")].map(el => el.textContent);
		expect(branchLabels).toEqual(["Import sessions", "Personalize", "Memory"]);

		act(() => {
			host.querySelector<HTMLButtonElement>(".gui-onboarding-next")?.click();
		});
		expect(localStorage.getItem(DONE_KEY)).toBe("1");
	});

	test("renders localized zh-CN copy across all steps without raw key leaks or DotMatrixMark", () => {
		setLocale("zh-CN");
		renderOverlay();

		for (let i = 0; i < 5; i++) {
			clickDot(i);
			const text = host.textContent ?? "";
			expect(text).not.toContain("settings.onboarding");
			expect(host.querySelector("[data-dot-matrix]") === null).toBe(true);
		}

		expect(host.textContent).toContain("全双工语音光球");
		expect(host.textContent).toContain("多引擎智能体工作台");
		expect(host.textContent).toContain("自由分屏与 Swarm 编排");
		expect(host.textContent).toContain("跨端随行与本地 Linux");
		expect(host.textContent).toContain("主题插件与液态玻璃");
		expect(host.textContent).not.toContain("设计模式（新）");

		clickDot(0);
		expect(host.querySelector('.gui-obo-engine-seg [role="radio"]')?.textContent).toContain("MusePi 原生引擎");
	});
});
