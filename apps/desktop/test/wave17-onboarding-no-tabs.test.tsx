import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { setInterfaceLayout } from "@musepi/client-core/src/lib/interface-layout";
import { DONE_KEY } from "@musepi/client-core/src/lib/onboarding";
import { SESSION_TABS_ENABLED_KEY } from "@musepi/client-core/src/lib/session-tabs";
import { OnboardingOverlay } from "@musepi/client-ui-composer/src/composer/OnboardingOverlay";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

let root: Root;
let host: HTMLDivElement;
let previousLocale: ReturnType<typeof getLocaleSnapshot>;

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
	setInterfaceLayout("engineering");
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	localStorage.clear();
	setInterfaceLayout("engineering");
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

describe("Wave-17 Stream 17C — Retire session-tabs UI from onboarding", () => {
	test("step 2 omits the session-tabs toggle and renders AGY breadcrumb + dock + Swarm in engineering layout", () => {
		renderOverlay(2);

		const leftPane = host.querySelector(".gui-onboarding-pane");
		const rightPane = host.querySelector(".gui-onboarding-visual");
		expect(leftPane === null).toBe(false);
		expect(rightPane === null).toBe(false);

		// Left pane: no SessionTabsSetup toggle or "多会话标签页"/"多标签" copy; only smooth caret switch remains.
		const leftText = leftPane!.textContent ?? "";
		expect(leftText).not.toContain("多会话标签页");
		expect(leftText).not.toContain("多标签");
		expect(leftText).not.toContain("标签页");
		const switches = [...leftPane!.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
		expect(switches).toHaveLength(1);
		expect(switches[0]?.getAttribute("aria-label")).toContain("平滑打字光标");

		// Right pane: no fake session-tabs strip; crisp AGY breadcrumb header + Split/Dock + Swarm preview.
		expect(rightPane!.querySelector(".gui-obo-session-tabs") === null).toBe(true);
		expect(rightPane!.querySelector(".gui-obo-session-tabs--live") === null).toBe(true);
		const breadcrumb = rightPane!.querySelector('[data-breadcrumb-preview="1"]');
		expect(breadcrumb === null).toBe(false);
		expect(breadcrumb?.querySelector(".gui-obo-breadcrumb-project")?.textContent).toBe("MusePi");
		expect(breadcrumb?.querySelector(".gui-obo-breadcrumb-sep")?.textContent).toBe("/");
		expect(breadcrumb?.querySelector(".gui-obo-breadcrumb-session")?.textContent).toBe("auth-refactor");

		expect(rightPane!.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("变更");
		expect(rightPane!.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("文件");
		expect(rightPane!.querySelector(".gui-obo-dock-tabs")?.textContent).toContain("终端");
		expect(rightPane!.querySelector(".gui-obo-swarm-rail")?.textContent).toContain("协调者");
		expect(rightPane!.querySelector(".gui-obo-swarm-rail")?.textContent).toContain("校验");
	});

	test("step 2 switches crisply between engineering breadcrumb preview and calm knowledge preview with zero session tabs", () => {
		renderOverlay(2);

		const knowledgeBtn = host.querySelector<HTMLButtonElement>('[data-layout-choice="knowledge"]');
		expect(knowledgeBtn === null).toBe(false);
		act(() => knowledgeBtn!.click());

		expect(host.querySelector('[data-slice="workbench-knowledge"]') === null).toBe(false);
		expect(host.querySelector('[data-layout-preview="knowledge"]') === null).toBe(false);
		expect(host.querySelector(".gui-obo-session-tabs") === null).toBe(true);
		expect(host.querySelector(".gui-obo-breadcrumb") === null).toBe(true);
		expect(host.querySelector(".gui-obo-dock-tabs") === null).toBe(true);
		expect(host.querySelector(".gui-obo-swarm-rail") === null).toBe(true);
		expect(host.querySelector(".gui-obo-knowledge-card")?.textContent).toContain("专注写作与知识研究");

		const engineeringBtn = host.querySelector<HTMLButtonElement>('[data-layout-choice="engineering"]');
		expect(engineeringBtn === null).toBe(false);
		act(() => engineeringBtn!.click());

		expect(host.querySelector('[data-slice="workbench-swarm"]') === null).toBe(false);
		expect(host.querySelector('[data-breadcrumb-preview="1"]')?.textContent).toContain("MusePi/auth-refactor");
		expect(host.querySelector(".gui-obo-session-tabs") === null).toBe(true);
	});

	test("step 4 summary omits the session-tabs chip in both zh-CN and en-US and finish does not write session-tabs storage", () => {
		renderOverlay(4);

		const zhChips = [...host.querySelectorAll(".gui-obo-summary-chip")].map(el => el.textContent?.trim() ?? "");
		expect(zhChips).toHaveLength(3);
		expect(zhChips.some(text => text.includes("布局"))).toBe(true);
		expect(zhChips.some(text => text.includes("平滑光标"))).toBe(true);
		expect(zhChips.some(text => text.includes("空态统计"))).toBe(true);
		expect(zhChips.some(text => text.includes("多标签"))).toBe(false);

		act(() => setLocale("en-US"));
		const enChips = [...host.querySelectorAll(".gui-obo-summary-chip")].map(el => el.textContent?.trim() ?? "");
		expect(enChips).toHaveLength(3);
		expect(enChips.some(text => text.includes("Layout"))).toBe(true);
		expect(enChips.some(text => text.includes("Smooth caret"))).toBe(true);
		expect(enChips.some(text => text.includes("Stats"))).toBe(true);
		expect(enChips.some(text => text.includes("Tabs"))).toBe(false);

		act(() => {
			host.querySelector<HTMLButtonElement>(".gui-onboarding-next")?.click();
		});
		expect(localStorage.getItem(DONE_KEY)).toBe("1");
		expect(localStorage.getItem(SESSION_TABS_ENABLED_KEY) === null).toBe(true);
	});
});
