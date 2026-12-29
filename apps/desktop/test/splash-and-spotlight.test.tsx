import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	PLAY_SPLASH_EVENT,
	SPLASH_SEEN_KEY,
	SPLASH_VERSION,
	showOnboardingSpotlight,
} from "@musepi/client-core/src/lib/onboarding";
import { OnboardingSpotlight } from "@musepi/client-ui-composer/src/composer/OnboardingSpotlight";
import { SplashCurtain } from "@musepi/client-ui-composer/src/composer/SplashCurtain";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

let root: Root;
let host: HTMLDivElement;
let previousLocale: ReturnType<typeof getLocaleSnapshot>;

async function wait(ms: number): Promise<void> {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, ms));
	});
}

function stubRect(el: HTMLElement, rect: Partial<DOMRect>): void {
	const full = {
		x: rect.left ?? 0,
		y: rect.top ?? 0,
		left: rect.left ?? 0,
		top: rect.top ?? 0,
		width: rect.width ?? 0,
		height: rect.height ?? 0,
		right: (rect.left ?? 0) + (rect.width ?? 0),
		bottom: (rect.top ?? 0) + (rect.height ?? 0),
		toJSON: () => ({}),
	} as DOMRect;
	el.getBoundingClientRect = () => full;
}

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("en-US");
	localStorage.clear();
	document.documentElement.classList.remove("gui-motion-off");
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	document.querySelectorAll(".mp-fx-layer").forEach(node => node.remove());
	document.documentElement.classList.remove("gui-motion-off");
	localStorage.clear();
	setLocale(previousLocale);
});

describe("SplashCurtain (Variant C comic-poof reveal)", () => {
	test("auto-plays once when unseen, skips on Escape without leaking to listeners, and stays hidden afterwards", async () => {
		let leaked = false;
		const afterListener = (): void => {
			leaked = true;
		};
		try {
			act(() => {
				root.render(<SplashCurtain />);
			});
			// Register after SplashCurtain mounts so capture order checks stopImmediatePropagation().
			document.addEventListener("keydown", afterListener, true);
			expect(host.querySelector("[data-splash-curtain]") === null).toBe(false);

			act(() => {
				document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
			});
			expect(leaked).toBe(false);
			expect(localStorage.getItem(SPLASH_SEEN_KEY)).toBe(SPLASH_VERSION);
			expect(host.querySelector("[data-splash-curtain]")?.getAttribute("data-phase")).toBe("leaving");

			await wait(200);
			expect(host.querySelector("[data-splash-curtain]") === null).toBe(true);
		} finally {
			document.removeEventListener("keydown", afterListener, true);
		}

		// Second mount with SPLASH_SEEN_KEY already recorded renders nothing.
		act(() => root.unmount());
		root = createRoot(host);
		act(() => {
			root.render(<SplashCurtain />);
		});
		expect(host.querySelector("[data-splash-curtain]") === null).toBe(true);

		// Explicit replay event re-opens the curtain.
		act(() => {
			window.dispatchEvent(new CustomEvent(PLAY_SPLASH_EVENT));
		});
		expect(host.querySelector("[data-splash-curtain]") === null).toBe(false);
	});

	test("honors gui-motion-off by fading without spawning particle overlays", async () => {
		document.documentElement.classList.add("gui-motion-off");
		act(() => {
			root.render(<SplashCurtain />);
		});
		expect(localStorage.getItem(SPLASH_SEEN_KEY)).toBe(SPLASH_VERSION);
		expect(document.querySelectorAll(".mp-fx-layer").length).toBe(0);
		await wait(200);
		expect(host.querySelector("[data-splash-curtain]") === null).toBe(true);
	});
});

describe("OnboardingSpotlight (non-blocking contextual live cue)", () => {
	test("hands off on firstRun only and clears on real composer submit rather than empty or Shift+Enter", async () => {
		const composer = document.createElement("div");
		composer.className = "gui-composer-shell";
		const textarea = document.createElement("textarea");
		const sendBtn = document.createElement("button");
		sendBtn.type = "button";
		sendBtn.className = "gui-composer-send";
		composer.append(textarea, sendBtn);
		document.body.appendChild(composer);
		stubRect(composer, { left: 120, top: 520, width: 540, height: 64 });

		try {
			act(() => {
				root.render(<OnboardingSpotlight />);
			});

			// Returning replay (firstRun: false) does not pop a cue.
			act(() => {
				window.dispatchEvent(new CustomEvent("musepi-onboarding-finished", { detail: { firstRun: false } }));
			});
			await wait(300);
			expect(host.querySelector("[data-onboarding-spotlight]") === null).toBe(true);

			// First run shows the non-blocking first-send cue anchored to the composer.
			act(() => {
				window.dispatchEvent(new CustomEvent("musepi-onboarding-finished", { detail: { firstRun: true } }));
			});
			await wait(320);
			expect(host.querySelector("[data-onboarding-spotlight]") === null).toBe(false);
			expect(host.textContent).toContain("Send your first message");

			// Empty Enter and Shift+Enter keep the cue visible.
			act(() => {
				textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
			});
			expect(host.querySelector("[data-onboarding-spotlight]") === null).toBe(false);
			textarea.value = "Hello MusePi";
			act(() => {
				textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
			});
			expect(host.querySelector("[data-onboarding-spotlight]") === null).toBe(false);

			// Non-empty Enter submits and clears the cue.
			act(() => {
				textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
			});
			expect(host.querySelector("[data-onboarding-spotlight]") === null).toBe(true);
		} finally {
			composer.remove();
		}
	});

	test("renders explicit contextual cue and clears on Escape or click-dismiss", async () => {
		const target = document.createElement("div");
		target.className = "gui-settings-content";
		document.body.appendChild(target);
		stubRect(target, { left: 260, top: 80, width: 480, height: 320 });

		try {
			act(() => {
				root.render(<OnboardingSpotlight />);
			});

			act(() => {
				showOnboardingSpotlight({
					selector: ".gui-settings-content",
					title: "Connect a model provider",
					body: "Add an API key to start.",
					autoDismissOn: "manual",
				});
			});
			await wait(40);
			expect(host.querySelector("[data-onboarding-spotlight]") === null).toBe(false);
			expect(host.textContent).toContain("Connect a model provider");

			act(() => {
				document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
			});
			expect(host.querySelector("[data-onboarding-spotlight]") === null).toBe(true);
		} finally {
			target.remove();
		}
	});
});
