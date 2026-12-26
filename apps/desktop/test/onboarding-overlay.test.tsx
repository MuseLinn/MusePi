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

describe("OnboardingOverlay desktop walkthrough", () => {
	test("step 0 renders interactive multi-engine workbench stage alongside language & theme setup", () => {
		renderOverlay();

		const pills = [...host.querySelectorAll<HTMLButtonElement>(".gui-obo-engine-pill")];
		expect(pills.map(p => p.textContent)).toEqual(["MusePi Native", "Claude Code", "Codex CLI", "Gemini CLI"]);
		expect(pills[0]?.getAttribute("aria-pressed")).toBe("true");
		expect(host.querySelector(".gui-obo-window-posture")?.textContent).toContain("Approval-first");
		expect(host.querySelector(".gui-obo-tool-name")?.textContent).toBe("edit · auth-session.ts");

		// Switch through ACP third-party runtimes and verify live card & posture updates.
		act(() => pills[1]?.click());
		expect(pills[1]?.getAttribute("aria-pressed")).toBe("true");
		expect(pills[0]?.getAttribute("aria-pressed")).toBe("false");
		expect(host.querySelector(".gui-obo-window-posture")?.textContent).toContain("ACP Bridge");
		expect(host.querySelector(".gui-obo-tool-name")?.textContent).toBe("patch · agent-router.ts");

		act(() => pills[2]?.click());
		expect(host.querySelector(".gui-obo-tool-name")?.textContent).toBe("bash · bun test --ci");

		act(() => pills[3]?.click());
		expect(host.querySelector(".gui-obo-tool-name")?.textContent).toBe("inspect · schema.sql");

		// Language & appearance controls remain intact.
		expect(host.textContent).toContain("Language");
		expect(host.textContent).toContain("Interface theme");
	});

	test("tracks directional step transitions via buttons, dots, and keyboard", () => {
		renderOverlay();

		expect(host.querySelector(".gui-onboarding-backdrop")?.getAttribute("data-step")).toBe("0");

		act(() => {
			host.querySelector<HTMLButtonElement>(".gui-onboarding-next")?.click();
		});
		expect(host.querySelector(".gui-onboarding-backdrop")?.getAttribute("data-step")).toBe(
			String(ONBOARDING_PROVIDER_STEP),
		);
		expect(host.querySelector(".gui-obo-step-motion")?.getAttribute("data-step-dir")).toBe("fwd");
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

	test("step 2 showcases split workbench, right dock, @ mentions, and Swarm topology", () => {
		renderOverlay();
		clickDot(2);

		expect(host.querySelector(".gui-obo-session-tabs") === null).toBe(false);
		expect(host.querySelector(".gui-obo-mention-chip")?.textContent).toContain("auth.ts");
		expect(host.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("Diff");
		expect(host.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("Files");
		expect(host.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("Term");
		expect(host.querySelector(".gui-obo-swarm-rail")?.textContent).toContain("Coordinator");
		expect(host.querySelector(".gui-obo-swarm-rail")?.textContent).toContain("Verifier");
		expect(host.querySelector(".gui-obo-cap-card")?.textContent).toContain("4-way drag-to-split");
		expect(host.querySelector(".gui-obo-cap-card")?.textContent).toContain("Swarm multi-agent");
	});

	test("step 3 showcases Voice Orb, full-duplex voice modes, cross-device trio, and keyboard shortcuts", async () => {
		renderOverlay(3);
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		// Pure CSS/SVG Voice Orb hero with interactive mode tabs (zero canvas).
		const voiceHero = host.querySelector(".gui-obo-voice-hero");
		expect(voiceHero === null).toBe(false);
		expect(host.querySelector(".gui-obo-voice-hero .gui-obo-orb") === null).toBe(false);
		expect(host.querySelector(".gui-obo-voice-hero canvas") === null).toBe(true);
		const modeTabs = [...host.querySelectorAll<HTMLButtonElement>('.gui-obo-voice-modes [role="tab"]')];
		expect(modeTabs.map(el => el.textContent)).toEqual(["Full-Duplex", "Voice Orb", "Live Dictation"]);
		expect(voiceHero?.getAttribute("data-voice-mode")).toBe("full-duplex");
		act(() => modeTabs[1]?.click());
		expect(voiceHero?.getAttribute("data-voice-mode")).toBe("orb");
		act(() => modeTabs[2]?.click());
		expect(voiceHero?.getAttribute("data-voice-mode")).toBe("dictation");

		// Right-pane full-duplex preview + cross-device continuity trio.
		expect(host.querySelector(".gui-obo-voice-preview--duplex") === null).toBe(false);
		const syncTrio = host.querySelector(".gui-obo-sync-trio");
		expect(syncTrio === null).toBe(false);
		expect(syncTrio?.textContent).toContain("Desktop");
		expect(syncTrio?.textContent).toContain("Android / HarmonyOS");
		expect(syncTrio?.textContent).toContain("MatePad Edge · Linux");

		const kbdTexts = [...host.querySelectorAll(".gui-obo-kbd")].map(el => el.textContent);
		expect(kbdTexts).toEqual(["⌘K / Ctrl+K", "/", "@", "Enter / ⇧Enter"]);
		expect(host.querySelector(".gui-obo-craft-card")?.textContent).toContain("HarmonyOS");
	});

	test("step 4 renders modern 5-capability launchpad without outdated design-mode clutter and finishes cleanly", () => {
		renderOverlay(4);

		const chips = [...host.querySelectorAll(".gui-obo-summary-chip")].map(el => el.textContent);
		expect(chips).toHaveLength(4);
		expect(chips.some(text => text?.includes("Layout"))).toBe(true);
		expect(chips.some(text => text?.includes("Tabs"))).toBe(true);
		expect(chips.some(text => text?.includes("Smooth caret"))).toBe(true);
		expect(chips.some(text => text?.includes("Stats"))).toBe(true);

		// Modern launchpad is visible immediately without expanding an accordion.
		const launchpad = host.querySelector(".gui-obo-launchpad");
		expect(launchpad === null).toBe(false);
		const pillars = [...host.querySelectorAll(".gui-obo-pillar-card")];
		expect(pillars).toHaveLength(5);
		expect(launchpad?.textContent).toContain("Full-Duplex Voice Orb");
		expect(launchpad?.textContent).toContain("Multi-engine workbench");
		expect(launchpad?.textContent).toContain("Split panes & Swarm Hub");
		expect(launchpad?.textContent).toContain("Cross-device continuity");
		expect(launchpad?.textContent).toContain("Theme plugins & Liquid Glass");

		// Outdated "Design mode (new)" branch is retired.
		expect(host.textContent).not.toContain("Design mode (new)");

		// Clean optional shortcuts remain available.
		const branchLabels = [...host.querySelectorAll(".gui-obo-branch-head")].map(el => el.textContent);
		expect(branchLabels).toEqual(["Import sessions", "Personalize", "Memory"]);

		// Completing marks DONE_KEY immediately.
		act(() => {
			host.querySelector<HTMLButtonElement>(".gui-onboarding-next")?.click();
		});
		expect(localStorage.getItem(DONE_KEY)).toBe("1");
	});

	test("renders localized zh-CN copy across all steps without raw key leaks or canvas/DotMatrixMark", () => {
		setLocale("zh-CN");
		renderOverlay();

		for (let i = 0; i < 5; i++) {
			clickDot(i);
			const text = host.textContent ?? "";
			expect(text).not.toContain("settings.onboarding");
			expect(host.querySelector(".gui-onboarding-visual canvas") === null).toBe(true);
			expect(host.querySelector("[data-dot-matrix]") === null).toBe(true);
		}

		// Verify zh-CN text on final step and step 0.
		expect(host.textContent).toContain("全双工语音光球");
		expect(host.textContent).toContain("多引擎智能体工作台");
		expect(host.textContent).toContain("自由分屏与 Swarm 编排");
		expect(host.textContent).toContain("跨端随行与本地 Linux");
		expect(host.textContent).toContain("主题插件与液态玻璃");
		expect(host.textContent).not.toContain("设计模式（新）");

		clickDot(0);
		expect(host.querySelector(".gui-obo-engine-pill")?.textContent).toBe("MusePi 原生引擎");
	});
});
