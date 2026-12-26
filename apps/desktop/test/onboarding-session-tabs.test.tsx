import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { DONE_KEY } from "@musepi/client-core/src/lib/onboarding";
import { SESSION_TABS_CHANGED_EVENT, SESSION_TABS_ENABLED_KEY } from "@musepi/client-core/src/lib/session-tabs";
import { OnboardingOverlay } from "@musepi/client-ui-composer/src/composer/OnboardingOverlay";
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

function mountOnboarding(step?: number): void {
	act(() => {
		root.render(<OnboardingOverlay rpc={null} providerEvent={null} />);
	});
	if (step !== undefined) {
		act(() => {
			window.dispatchEvent(new CustomEvent("musepi-open-onboarding", { detail: { step } }));
		});
	}
}

function showWorkspacePreferencesStep(): void {
	for (let i = 0; i < 2; i++) {
		act(() => {
			host.querySelector<HTMLButtonElement>(".gui-onboarding-next")?.click();
		});
	}
}

function closeOnboarding(): void {
	act(() => {
		host.querySelector<HTMLButtonElement>(".gui-onboarding-close")?.click();
	});
}

describe("onboarding session tabs retirement", () => {
	test("first launch renders no session-tabs toggle or strip and closing does not write session-tabs storage", () => {
		let changes = 0;
		const onChange = (): void => {
			changes += 1;
		};
		window.addEventListener(SESSION_TABS_CHANGED_EVENT, onChange);
		try {
			mountOnboarding();
			showWorkspacePreferencesStep();

			const switches = [...host.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
			expect(switches).toHaveLength(1);
			expect(switches[0]?.getAttribute("aria-label")).toBe("Smooth typing caret");
			expect(host.querySelector(".gui-obo-session-tabs") === null).toBe(true);
			expect(host.querySelector('[data-breadcrumb-preview="1"]') === null).toBe(false);

			closeOnboarding();

			expect(localStorage.getItem(SESSION_TABS_ENABLED_KEY) === null).toBe(true);
			expect(localStorage.getItem(DONE_KEY)).toBe("1");
			expect(changes).toBe(0);
		} finally {
			window.removeEventListener(SESSION_TABS_CHANGED_EVENT, onChange);
		}
	});

	test("preserves any pre-existing session-tabs storage value untouched across onboarding replay", () => {
		localStorage.setItem(SESSION_TABS_ENABLED_KEY, "0");
		mountOnboarding(2);

		expect(host.querySelector(".gui-obo-session-tabs") === null).toBe(true);
		expect(host.textContent).not.toContain("Session tabs");
		closeOnboarding();

		expect(localStorage.getItem(SESSION_TABS_ENABLED_KEY)).toBe("0");

		act(() => {
			window.dispatchEvent(new CustomEvent("musepi-open-onboarding", { detail: { step: 2 } }));
		});
		expect(host.querySelector(".gui-obo-session-tabs") === null).toBe(true);
		expect(localStorage.getItem(SESSION_TABS_ENABLED_KEY)).toBe("0");
	});
});
