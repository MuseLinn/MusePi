import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import {
	PLAY_SPLASH_EVENT,
	showOnboardingSpotlight,
	showOnboardingTour,
	SPLASH_SEEN_KEY,
	SPLASH_VERSION,
} from "@musepi/client-core/src/lib/onboarding";
import { OnboardingSpotlight } from "@musepi/client-ui-composer/src/composer/OnboardingSpotlight";
import { SplashCurtain } from "@musepi/client-ui-composer/src/composer/SplashCurtain";
import { StartupSplash } from "@musepi/client-ui-layout/src/client/StartupSplash";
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

describe("SplashCurtain (replay curtain using real MusePi BrandMark)", () => {
	test("stays dormant by default (no double splash), replays with BrandMark, and skips cleanly on Escape", async () => {
		let leaked = false;
		const afterListener = (): void => {
			leaked = true;
		};
		try {
			act(() => {
				root.render(<SplashCurtain />);
			});
			expect(host.querySelector("[data-splash-curtain]") === null).toBe(true);

			act(() => {
				window.dispatchEvent(new CustomEvent(PLAY_SPLASH_EVENT));
			});
			expect(host.querySelector("[data-splash-curtain]") === null).toBe(false);
			expect(host.querySelector(".gui-brand-mark-svg") === null).toBe(false);
			expect(host.querySelector(".mp-splash-mark")?.textContent?.trim()).toBe("");

			// Register after SplashCurtain mounts so capture order checks stopImmediatePropagation().
			document.addEventListener("keydown", afterListener, true);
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
	});

	test("honors gui-motion-off by fading without spawning particle overlays", async () => {
		document.documentElement.classList.add("gui-motion-off");
		act(() => {
			root.render(<SplashCurtain autoPlay />);
		});
		expect(localStorage.getItem(SPLASH_SEEN_KEY)).toBe(SPLASH_VERSION);
		expect(document.querySelectorAll(".mp-fx-layer").length).toBe(0);
		await wait(200);
		expect(host.querySelector("[data-splash-curtain]") === null).toBe(true);
	});
});

describe("StartupSplash (comic-poof transition on every cold-boot completion)", () => {
	test("fires speedline + poof overlays when ready flips true, and skips them under gui-motion-off", () => {
		act(() => {
			root.render(<StartupSplash phase="connect" ready={false} />);
		});
		expect(document.querySelectorAll(".mp-fx-layer").length).toBe(0);
		const orb = host.querySelector<HTMLElement>(".gui-splash-orb-sphere");
		if (orb) stubRect(orb, { left: 400, top: 240, width: 84, height: 84 });

		act(() => {
			root.render(<StartupSplash phase="compose" ready />);
		});
		expect(document.querySelectorAll(".mp-fx-layer").length).toBeGreaterThanOrEqual(2);

		document.querySelectorAll(".mp-fx-layer").forEach(node => node.remove());
		document.documentElement.classList.add("gui-motion-off");
		act(() => {
			root.render(<StartupSplash phase="connect" ready={false} />);
		});
		act(() => {
			root.render(<StartupSplash phase="compose" ready />);
		});
		expect(document.querySelectorAll(".mp-fx-layer").length).toBe(0);
	});
});

describe("OnboardingSpotlight (single cue & multi-step transparent Settings tour)", () => {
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

	test("renders explicit contextual cue and clears on Escape", async () => {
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
			expect(host.querySelector(".mp-spotlight-step") === null).toBe(true);

			act(() => {
				document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
			});
			expect(host.querySelector("[data-onboarding-spotlight]") === null).toBe(true);
		} finally {
			target.remove();
		}
	});

	test("walks through multi-step transparent Settings tour via Next and Done", async () => {
		const searchEl = document.createElement("div");
		searchEl.className = "gui-settings-search-row";
		const titleEl = document.createElement("h2");
		titleEl.className = "gui-settings-page-title";
		const footerEl = document.createElement("div");
		footerEl.setAttribute("data-settings-footer-strip", "");
		document.body.append(searchEl, titleEl, footerEl);
		stubRect(searchEl, { left: 16, top: 64, width: 220, height: 36 });
		stubRect(titleEl, { left: 260, top: 64, width: 180, height: 36 });
		stubRect(footerEl, { left: 16, top: 640, width: 220, height: 42 });

		try {
			act(() => {
				root.render(<OnboardingSpotlight />);
			});
			act(() => {
				showOnboardingTour([
					{ selector: ".gui-settings-search-row", title: "Search or browse sections", body: "Find options fast." },
					{ selector: ".gui-settings-page-title", title: "Changes apply live", body: "No save button needed." },
					{
						selector: "[data-settings-footer-strip]",
						title: "Revisit guides anytime",
						body: "Reopen setup here.",
					},
				]);
			});
			await wait(40);
			expect(host.querySelector(".mp-spotlight-step")?.textContent).toBe("1 / 3");
			expect(host.textContent).toContain("Search or browse sections");

			act(() => {
				host.querySelector<HTMLButtonElement>(".mp-spotlight-next")?.click();
			});
			await wait(20);
			expect(host.querySelector(".mp-spotlight-step")?.textContent).toBe("2 / 3");
			expect(host.textContent).toContain("Changes apply live");

			act(() => {
				host.querySelector<HTMLButtonElement>(".mp-spotlight-next")?.click();
			});
			await wait(20);
			expect(host.querySelector(".mp-spotlight-step")?.textContent).toBe("3 / 3");
			expect(host.querySelector(".mp-spotlight-next")?.textContent).toBe("Done");

			act(() => {
				host.querySelector<HTMLButtonElement>(".mp-spotlight-next")?.click();
			});
			expect(host.querySelector("[data-onboarding-spotlight]") === null).toBe(true);
		} finally {
			searchEl.remove();
			titleEl.remove();
			footerEl.remove();
		}
	});
});
