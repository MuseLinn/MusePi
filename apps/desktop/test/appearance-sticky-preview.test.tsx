import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import AppearanceSettingsPage from "../src/plugins/ui-settings-appearance/page";

const roots: Root[] = [];
const hosts: HTMLElement[] = [];
let previousLocale: ReturnType<typeof getLocaleSnapshot>;
let originalIntersectionObserver: typeof IntersectionObserver | undefined;
let ioCallbacks: IntersectionObserverCallback[] = [];

beforeEach(() => {
	previousLocale = getLocaleSnapshot();
	setLocale("zh-CN");
	localStorage.clear();
	document.documentElement.classList.remove("gui-motion-off");
	ioCallbacks = [];
	originalIntersectionObserver = globalThis.IntersectionObserver;

	class MockIntersectionObserver {
		readonly root = null;
		readonly rootMargin = "0px";
		readonly thresholds = [0];
		constructor(cb: IntersectionObserverCallback) {
			ioCallbacks.push(cb);
		}
		observe(_target: Element): void {}
		unobserve(_target: Element): void {}
		disconnect(): void {}
		takeRecords(): IntersectionObserverEntry[] {
			return [];
		}
	}
	globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;
});

afterEach(() => {
	while (roots.length) act(() => roots.pop()?.unmount());
	while (hosts.length) hosts.pop()?.remove();
	localStorage.clear();
	document.documentElement.classList.remove("gui-motion-off");
	setLocale(previousLocale);
	if (originalIntersectionObserver) {
		globalThis.IntersectionObserver = originalIntersectionObserver;
	}
});

function mount(node: React.ReactNode): { root: Root; host: HTMLDivElement } {
	const host = document.createElement("div");
	document.body.appendChild(host);
	hosts.push(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => {
		root.render(node);
	});
	return { root, host };
}

function fireHeroIntersection(isIntersecting: boolean): void {
	act(() => {
		for (const cb of ioCallbacks) {
			cb(
				[
					{
						isIntersecting,
						boundingClientRect: { bottom: isIntersecting ? 320 : -20 } as DOMRectReadOnly,
					} as IntersectionObserverEntry,
				],
				{} as IntersectionObserver,
			);
		}
	});
}

describe("AppearanceSettingsPage floating sticky preview", () => {
	it("keeps a persistent zero-height dock across visibility toggles and drives expand/collapse via Reveal", () => {
		const { host } = mount(<AppearanceSettingsPage rpc={null} />);

		// Always mounted in DOM so appearing/disappearing never mutates scrollHeight.
		const dock = host.querySelector<HTMLDivElement>(".gui-appearance-sticky-dock");
		expect(dock !== null).toBe(true);
		expect(dock?.dataset.visible).toBe("false");
		expect(dock?.classList.contains("gui-appearance-sticky-dock--visible")).toBe(false);
		expect(dock?.getAttribute("aria-hidden")).toBe("true");

		// Scrolling hero out of view reveals the same dock node smoothly.
		fireHeroIntersection(false);
		expect(host.querySelector(".gui-appearance-sticky-dock")).toBe(dock);
		expect(dock?.dataset.visible).toBe("true");
		expect(dock?.classList.contains("gui-appearance-sticky-dock--visible")).toBe(true);
		expect(dock?.getAttribute("aria-hidden")).toBe("false");

		// Body is wrapped in @musepi/client-ui-primitives Reveal (.gui-collapse) instead of bare conditional mount.
		const reveal = dock?.querySelector<HTMLDivElement>(".gui-appearance-sticky-reveal.gui-collapse");
		expect(reveal !== null).toBe(true);
		expect(reveal?.classList.contains("gui-collapse--open")).toBe(false);
		expect(reveal?.querySelector(".gui-appearance-sticky-canvas") != null).toBe(true);

		// Clicking expand toggles Reveal open on the same node.
		const toggleBtn = dock?.querySelector<HTMLButtonElement>("button[aria-expanded]");
		expect(toggleBtn !== null).toBe(true);
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");

		act(() => toggleBtn?.click());
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(reveal?.classList.contains("gui-collapse--open")).toBe(true);
		expect(dock?.querySelector(".gui-appearance-sticky-preview--collapsed") == null).toBe(true);

		// Clicking collapse folds Reveal back while keeping the canvas node mounted for smooth exit animation.
		act(() => toggleBtn?.click());
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(reveal?.classList.contains("gui-collapse--open")).toBe(false);
		expect(reveal?.querySelector(".gui-appearance-sticky-canvas") != null).toBe(true);
		expect(dock?.querySelector(".gui-appearance-sticky-preview--collapsed") != null).toBe(true);

		// Scrolling hero back into view hides the dock without unmounting it.
		fireHeroIntersection(true);
		expect(host.querySelector(".gui-appearance-sticky-dock")).toBe(dock);
		expect(dock?.dataset.visible).toBe("false");
		expect(dock?.classList.contains("gui-appearance-sticky-dock--visible")).toBe(false);
		expect(dock?.getAttribute("aria-hidden")).toBe("true");
	});

	it("defines zero-height overlay dock and visibility transitions in gui-chat.css", () => {
		const cssPath = path.resolve(import.meta.dir, "../src/styles/gui-chat.css");
		const css = fs.readFileSync(cssPath, "utf8");

		const dockMatch = css.match(/\.gui-appearance-sticky-dock\s*\{([^}]*)\}/);
		expect(dockMatch !== null).toBe(true);
		const dockBody = dockMatch?.[1] ?? "";
		expect(dockBody).toContain("position: sticky;");
		expect(dockBody).toContain("height: 0;");
		expect(dockBody).toContain("overflow: visible;");
		expect(dockBody).toContain("pointer-events: none;");

		expect(css).toContain(".gui-appearance-sticky-dock > .gui-appearance-sticky-preview");
		expect(css).toContain(".gui-appearance-sticky-dock--visible > .gui-appearance-sticky-preview");
		expect(css).not.toContain("@keyframes gui-appearance-sticky-in");

		// Collapsed radius must stay bounded (--radius-3xl) instead of --radius-full (9999px)
		// so mid-collapse height does not clip the card into a giant oval.
		const collapsedMatch = css.match(/\.gui-appearance-sticky-preview--collapsed\s*\{([^}]*)\}/);
		expect(collapsedMatch !== null).toBe(true);
		const collapsedBody = collapsedMatch?.[1] ?? "";
		expect(collapsedBody).toContain("border-radius: var(--radius-3xl);");
		expect(collapsedBody).not.toContain("--radius-full");
	});
});
