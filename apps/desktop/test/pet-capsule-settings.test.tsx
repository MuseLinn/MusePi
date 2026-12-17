/**
 * W480 — the 「迷你界面和伙伴」 settings page: three-way desktop capsule style
 * (classic / pure / Muse), pref write + pet-changed dispatch, live preview,
 * input-mode / disabled gating, and the localized nav label.
 */
import "./happy-dom-shim";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale, t, tLoose } from "@musepi/client-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

let PetSettingsPage: typeof import("../src/plugins/ui-companion/page").default;
const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");

const roots: Root[] = [];
let container: HTMLDivElement;

beforeAll(async () => {
	setLocale("zh-CN");
	({ default: PetSettingsPage } = await import("../src/plugins/ui-companion/page"));
});

afterAll(() => setLocale(previousLocale));

beforeEach(() => {
	for (const key of [
		"musepi-gui-pet",
		"musepi-gui-pet-mode",
		"musepi-gui-pet-id",
		"musepi-gui-pet-scale",
		"musepi-gui-pet-dock",
		"musepi-gui-pet-capsule-style",
		"musepi-gui-petdex",
		"musepi-pet-vector-id",
		"musepi-pet-sprite-id",
	]) {
		localStorage.removeItem(key);
	}
	localStorage.setItem("musepi-gui-pet", "1");
	localStorage.setItem("musepi-gui-pet-mode", "desktop");
	container = document.createElement("div");
	document.body.appendChild(container);
});

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	container.remove();
});

function mountPage(): HTMLDivElement {
	const root = createRoot(container);
	roots.push(root);
	act(() => {
		root.render(createElement(PetSettingsPage));
	});
	return container;
}

function capsuleButtons(page: HTMLElement): HTMLButtonElement[] {
	return [...page.querySelectorAll<HTMLButtonElement>("[data-pet-capsule-setting] button")];
}

function clickByText(page: HTMLElement, text: string): void {
	const target = [...page.querySelectorAll<HTMLButtonElement>("button")].find(
		button => button.textContent?.trim() === text,
	);
	if (!target) throw new Error(`button not found: ${text}`);
	act(() => {
		target.click();
	});
}

describe("settings page: desktop capsule style row + preview", () => {
	test("desktop mode shows the three-way style row, defaults to classic and previews the classic body", () => {
		const page = mountPage();
		const row = page.querySelector<HTMLElement>("[data-pet-capsule-setting]");
		expect(row !== null).toBe(true);
		expect(row?.textContent).toContain(t("settings.petCapsuleStyle"));
		expect(capsuleButtons(page).map(button => button.textContent?.trim())).toEqual([
			t("settings.petCapsuleClassic"),
			t("settings.petCapsulePure"),
			t("settings.petCapsuleMuse"),
		]);
		expect(
			capsuleButtons(page)
				.find(button => button.getAttribute("aria-checked") === "true")
				?.textContent?.trim(),
		).toBe(t("settings.petCapsuleClassic"));
		const preview = page.querySelector<HTMLElement>("[data-pet-capsule-preview]");
		expect(preview?.getAttribute("data-capsule-style")).toBe("classic");
		expect(preview?.querySelector(".gui-pet-capsule-preview__classic") !== null).toBe(true);
		expect(preview?.querySelector(".gui-pet-capsule") === null).toBe(true);
		// The old dock setting stays (now grouped under the same desktop block).
		expect(page.textContent).toContain(t("settings.dockScreenEdge"));
	});

	test("choosing Muse writes the pref, dispatches pet-changed and swaps the preview to the shared pill", () => {
		const page = mountPage();
		let changed = 0;
		const onChange = (): void => {
			changed += 1;
		};
		window.addEventListener("musepi-pet-changed", onChange);
		try {
			clickByText(page, t("settings.petCapsuleMuse"));
			expect(localStorage.getItem("musepi-gui-pet-capsule-style")).toBe("muse");
			expect(changed).toBeGreaterThanOrEqual(1);
			const preview = page.querySelector<HTMLElement>("[data-pet-capsule-preview]");
			expect(preview?.getAttribute("data-capsule-style")).toBe("muse");
			const pill = preview?.querySelector<HTMLElement>(".gui-pet-capsule");
			expect(pill?.getAttribute("data-capsule-style")).toBe("muse");
			expect(pill?.querySelector(".gui-pet-capsule__avatar") !== null).toBe(true);
			expect(pill?.querySelector("[data-capsule-name]")?.textContent).toBe(t("settings.builtinPet"));
			expect(
				capsuleButtons(page)
					.find(button => button.getAttribute("aria-checked") === "true")
					?.textContent?.trim(),
			).toBe(t("settings.petCapsuleMuse"));

			clickByText(page, t("settings.petCapsulePure"));
			expect(localStorage.getItem("musepi-gui-pet-capsule-style")).toBe("pure");
			expect(changed).toBeGreaterThanOrEqual(2);
			const purePreview = page.querySelector<HTMLElement>("[data-pet-capsule-preview]");
			expect(purePreview?.getAttribute("data-capsule-style")).toBe("pure");
			expect(purePreview?.querySelector(".gui-pet-capsule--pure") !== null).toBe(true);
			expect(purePreview?.querySelector("[data-capsule-name]") === null).toBe(true);
		} finally {
			window.removeEventListener("musepi-pet-changed", onChange);
		}
	});

	test("a stored capsule style is read on mount", () => {
		localStorage.setItem("musepi-gui-pet-capsule-style", "pure");
		const page = mountPage();
		expect(page.querySelector<HTMLElement>("[data-pet-capsule-preview]")?.getAttribute("data-capsule-style")).toBe(
			"pure",
		);
		expect(page.querySelector(".gui-pet-capsule--pure") !== null).toBe(true);
	});

	test("input mode keeps the capsule style and preview out of the page", () => {
		localStorage.setItem("musepi-gui-pet-mode", "input");
		const page = mountPage();
		expect(page.querySelector("[data-pet-capsule-setting]") === null).toBe(true);
		expect(page.querySelector("[data-pet-capsule-preview]") === null).toBe(true);
		expect(page.textContent).toContain(t("settings.displayPosition"));
		expect(page.textContent).not.toContain(t("settings.dockScreenEdge"));
	});

	test("disabling companions hides the capsule style and preview with the rest", () => {
		localStorage.setItem("musepi-gui-pet", "0");
		const page = mountPage();
		expect(page.querySelector("[data-pet-capsule-setting]") === null).toBe(true);
		expect(page.querySelector("[data-pet-capsule-preview]") === null).toBe(true);
		expect(page.textContent).toContain(t("settings.showAgentCompanion"));
	});

	test("section groups are short and named for the new page", () => {
		const page = mountPage();
		const titles = [...page.querySelectorAll<HTMLElement>(".gui-settings-section-title")].map(node =>
			node.textContent?.trim(),
		);
		expect(titles).toEqual([t("settings.petSectionDisplay"), t("settings.petSectionLook")]);
	});
});

describe("new page name localization", () => {
	test("the plugin label resolves in English through tLoose", () => {
		setLocale("zh-CN");
		expect(tLoose("迷你界面和伙伴")).toBe("迷你界面和伙伴");
		setLocale("en-US");
		expect(tLoose("迷你界面和伙伴")).toBe("Mini interface & companions");
		expect(t("settings.agentCompanion")).toBe("Mini interface & companions");
		expect(t("settings.petCapsuleMuse")).toBe("Muse capsule");
		setLocale("zh-CN");
	});
});
