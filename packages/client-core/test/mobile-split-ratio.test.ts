import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
	clampMobileSplitRatio,
	isMobileInspectorSplitActive,
	snapMobileSplitRatio,
} from "../src/lib/mobile-split-ratio";

GlobalRegistrator.register();

afterAll(() => {
	void GlobalRegistrator.unregister();
});

describe("mobile inspector split ratios", () => {
	test("clamps to the EasyGo 1:2–2:1 chat share range", () => {
		expect(clampMobileSplitRatio(0.1)).toBe(1 / 3);
		expect(clampMobileSplitRatio(0.9)).toBe(2 / 3);
		expect(clampMobileSplitRatio(0.5)).toBe(0.5);
	});

	test("snaps a nearby drag to 1:2, 1:1, or 2:1", () => {
		expect(snapMobileSplitRatio(0.34, 900)).toBe(1 / 3);
		expect(snapMobileSplitRatio(0.51, 900)).toBe(1 / 2);
		expect(snapMobileSplitRatio(0.66, 900)).toBe(2 / 3);
		expect(snapMobileSplitRatio(0.42, 900)).toBe(0.42);
	});

	test("collapses inspector split on a phone-width window", () => {
		const origScreen = window.screen;
		const origWidth = window.innerWidth;
		const origHeight = window.innerHeight;
		try {
			Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 412 });
			Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 915 });
			Object.defineProperty(window, "screen", { configurable: true, value: { width: 412, height: 915 } });
			expect(isMobileInspectorSplitActive(true, false)).toBe(false);

			Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 940 });
			Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 820 });
			Object.defineProperty(window, "screen", { configurable: true, value: { width: 940, height: 820 } });
			expect(isMobileInspectorSplitActive(true, false)).toBe(true);
			document.documentElement.dataset.harmonyChrome = "rail";
			expect(isMobileInspectorSplitActive(true, false)).toBe(true);
		} finally {
			Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
			Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: origHeight });
			Object.defineProperty(window, "screen", { configurable: true, value: origScreen });
			delete document.documentElement.dataset.harmonyChrome;
		}
	});
});
