import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	BUILTIN_AORA_ART_ID,
	BUILTIN_VECTOR_ART_ID,
	DEFAULT_SPRITE_ART_ID,
} from "@musepi/client-core/src/lib/companion";
import { COMPANION_DECOR_KEY } from "@musepi/client-core/src/lib/companion-decor";
import { OnboardingOverlay } from "@musepi/client-ui-composer/src/composer/OnboardingOverlay";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

let root: Root;
let host: HTMLDivElement;
let previousLocale: string;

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

function button(label: string): HTMLButtonElement {
	const match = [...host.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === label);
	if (!match) throw new Error(`Missing button: ${label}. Content: ${host.textContent}`);
	return match;
}

function showPersonalize(): void {
	act(() => {
		root.render(<OnboardingOverlay rpc={null} providerEvent={null} />);
	});
	const lastStep = host.querySelectorAll(".gui-onboarding-dot").length - 1;
	expect(lastStep).toBeGreaterThanOrEqual(0);
	act(() => {
		window.dispatchEvent(new CustomEvent("musepi-open-onboarding", { detail: { step: lastStep } }));
	});
	act(() => button("Personalize & companion").click());
}

function companionOptions(): HTMLButtonElement[] {
	return [...host.querySelectorAll<HTMLButtonElement>('.gui-obo-pet-grid [role="radio"]')];
}

describe("onboarding pet personalization", () => {
	test("picks the drawing style first, then selects within that mode", () => {
		showPersonalize();
		// The default style is vector, so the grid offers the sphere and Aora.
		expect(companionOptions()).toHaveLength(2);
		expect(companionOptions()[0]?.querySelector(".gui-pet svg") === null).toBe(false);
		expect(companionOptions()[1]?.textContent).toContain("Aora");

		act(() => companionOptions()[0]?.click());
		expect(localStorage.getItem("musepi-gui-pet-id")).toBe(BUILTIN_VECTOR_ART_ID);
		expect(host.querySelector(".gui-obo-pet-composer-bar .gui-pet svg") === null).toBe(false);

		act(() => companionOptions()[1]?.click());
		expect(localStorage.getItem("musepi-gui-pet-id")).toBe(BUILTIN_AORA_ART_ID);

		// Switching style restores that mode's selection and its own grid.
		act(() => button("Spritesheet").click());
		expect(localStorage.getItem("musepi-gui-pet-id")).toBe(DEFAULT_SPRITE_ART_ID);
		expect(companionOptions().length).toBeGreaterThan(1);
		expect(host.querySelector(".gui-obo-pet-composer-bar .gui-petdex-sprite") === null).toBe(false);

		act(() => {
			companionOptions()[0]?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
			);
		});
		expect(companionOptions()[1]?.getAttribute("aria-checked")).toBe("true");
		expect(document.activeElement).toBe(companionOptions()[1]);
	});

	test("scopes decoration controls to the vector pet and updates both real previews", () => {
		showPersonalize();
		act(() => button("Spritesheet").click());
		expect(host.querySelector(".gui-obo-pers-decor-note")?.textContent).toContain("baked bitmap");
		for (const control of host.querySelectorAll<HTMLButtonElement>(".gui-obo-pers-decor button")) {
			expect(control.disabled).toBe(true);
		}

		act(() => button("Vector companion").click());
		act(() => companionOptions()[0]?.click());
		act(() => button("Music note").click());
		expect(JSON.parse(localStorage.getItem(COMPANION_DECOR_KEY) ?? "{}")).toMatchObject({ accessory: "note" });
		expect(companionOptions()[0]?.querySelector(".gui-pet-svg__accessory") === null).toBe(false);
		expect(host.querySelector(".gui-obo-pet-composer-bar .gui-pet-svg__accessory") === null).toBe(false);
	});

	test("shows the selected pet and a glass message bubble in desktop mode", () => {
		showPersonalize();
		act(() => companionOptions()[0]?.click());
		act(() => button("On desktop").click());

		const preview = host.querySelector(".gui-obo-pers-desktop");
		expect(preview === null).toBe(false);
		expect(preview?.querySelector(".gui-obo-pers-desktop-pet .gui-pet svg") === null).toBe(false);
		expect(preview?.querySelector(".gui-obo-pers-desktop-bubble")?.textContent).toContain("1 messages total");
		expect(host.querySelector(".gui-obo-pet-inline-preview") === null).toBe(true);
		expect(localStorage.getItem("musepi-gui-pet-mode")).toBe("desktop");

		act(() => button("Spritesheet").click());
		expect(preview?.querySelector(".gui-obo-pers-desktop-pet .gui-petdex-sprite") === null).toBe(false);
		expect(host.querySelector(".gui-obo-pers-desktop-bubble") === null).toBe(false);
	});
});
