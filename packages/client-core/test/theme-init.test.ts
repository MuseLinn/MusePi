import { afterAll, describe, expect, test, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();

// Non-browser runs (happy-dom, node e2e booting the client tree) have no
// matchMedia. dsh alignment: the theme service captures the query only
// when it exists (`typeof matchMedia === 'undefined' ? undefined : …`),
// `system` then resolves to light, reduced-motion reads as no preference,
// and NO subscription is attempted — module import must not throw.
Object.defineProperty(window, "matchMedia", { value: undefined, configurable: true });

const theme = await import("../src/lib/theme");
const { motionDisabled } = await import("@musepi/client-motion/client");

afterAll(() => {
	void GlobalRegistrator.unregister();
});

describe("theme initialization without matchMedia", () => {
	test("module loads and resolves system to light (no media signal)", () => {
		expect(document.documentElement.dataset.theme).toBe("light");
		expect(document.documentElement.dataset.colorScheme).toBe("light");
	});

	test("explicit preference still applies without a media query", () => {
		vi.useFakeTimers();
		try {
			// The swap rides the veil's 560ms morph timer, and the veil
			// itself lives ~820ms — a second flip inside it is dropped.
			theme.setThemePreference("dark");
			vi.advanceTimersByTime(950);
			expect(document.documentElement.dataset.theme).toBe("dark");
			theme.setThemePreference("system");
			vi.advanceTimersByTime(950);
			expect(document.documentElement.dataset.theme).toBe("light");
		} finally {
			vi.useRealTimers();
		}
	});

	test("reduced-motion reads as no preference instead of throwing", () => {
		expect(motionDisabled()).toBe(false);
	});
});
