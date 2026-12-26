import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract: the `fontScale` preference reaches native ArkUI text.
 *
 * The setting is one shared value (`fontScale`: 13 | 15 | 17, the
 * `--gui-font-scale` base the web layer renders from). Before this, the
 * shell never read it: the native composer, connect guide, disconnected
 * layer and tab labels kept their designed sizes while the web surface
 * honoured the stop — one screen, two type scales.
 *
 * The route mirrors the accent sync: the shell mirrors the stop into a
 * reactive `@Local` seeded from its preference store and moved by both
 * writers (`setPref` page→native, `applyPref` native→page), and a
 * page-origin change is published by the font-size control through
 * `publishFontScalePref`. The scaling itself lives in a pure module so
 * the stop arithmetic is pinned against the real source, not a copy.
 */
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const FONT_SCALE_SRC = readFileSync(join(HARMONY, "entry/src/main/ets/common/font-scale.ets"), "utf8");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");
const SETTINGS = readFileSync(join(HARMONY, "entry/src/main/ets/components/MuseSettings.ets"), "utf8");
const PREFS = readFileSync(join(import.meta.dir, "../src/lib/native-prefs.ts"), "utf8");
const MOBILE_SETTINGS = readFileSync(join(import.meta.dir, "../src/components/shell/MobileSettings.tsx"), "utf8");

interface FontScaleModule {
	fontScaleStepOf(value: string): number;
	scaledFontSize(base: number, step: number): number;
}

function loadFontScale(): FontScaleModule {
	const transpiler = new Bun.Transpiler({ loader: "ts" });
	const js = transpiler.transformSync(FONT_SCALE_SRC).replace(/^export\s+/gm, "");
	const factory = new Function(`${js}\nreturn { fontScaleStepOf, scaledFontSize };`) as () => FontScaleModule;
	return factory();
}

const { fontScaleStepOf, scaledFontSize } = loadFontScale();

describe("the stop arithmetic matches the shared preference", () => {
	test("all five stops parse, legacy 13 migrates to 14, and anything else is the default", () => {
		expect(fontScaleStepOf("12")).toBe(12);
		expect(fontScaleStepOf("13")).toBe(14);
		expect(fontScaleStepOf("14")).toBe(14);
		expect(fontScaleStepOf("15")).toBe(15);
		expect(fontScaleStepOf("17")).toBe(17);
		expect(fontScaleStepOf("19")).toBe(19);
		expect(fontScaleStepOf("16")).toBe(15);
		expect(fontScaleStepOf("99")).toBe(15);
		expect(fontScaleStepOf("")).toBe(15);
	});

	test("sizes scale proportionally to the 15 default stop", () => {
		expect(scaledFontSize(15, 12)).toBe(12);
		expect(scaledFontSize(15, 14)).toBe(14);
		expect(scaledFontSize(15, 15)).toBe(15);
		expect(scaledFontSize(15, 17)).toBe(17);
		expect(scaledFontSize(15, 19)).toBe(19);
		expect(scaledFontSize(26, 17)).toBe(29);
		expect(scaledFontSize(22, 14)).toBe(21);
		expect(scaledFontSize(11, 17)).toBe(12);
		expect(scaledFontSize(12.5, 17)).toBe(14);
	});

	test("an unknown stop falls back to the base size, never below 1vp", () => {
		expect(scaledFontSize(16, 99)).toBe(16);
		expect(scaledFontSize(1, 12)).toBe(1);
	});
});

describe("the shell mirrors the stop from its preference store", () => {
	test("seeded at boot and moved by both pref writers", () => {
		expect(INDEX).toContain("@Local nativeFontScaleStep: number = 15");
		expect(INDEX).toContain("this.nativeFontScaleStep = effectiveFontScaleStep(");
		const setPref = /setPref\(key: string, value: string\): void \{[\s\S]*?\n\t\}/.exec(INDEX)?.[0];
		expect(setPref).toBeDefined();
		expect(setPref).toContain("key === 'fontScale'");
		expect(setPref).toContain("this.nativeFontScaleStep = effectiveFontScaleStep(value,");
		const applyPref = /private applyPref\(key: string, value: string\): void \{[\s\S]*?\n\t\}/.exec(INDEX)?.[0];
		expect(applyPref).toBeDefined();
		expect(applyPref).toContain("key === 'fontScale'");
		expect(applyPref).toContain("this.nativeFontScaleStep = effectiveFontScaleStep(value,");
	});
});

describe("native text follows the stop", () => {
	test("the composer input and its placeholder scale", () => {
		expect(INDEX).toContain(".fontSize(this.nativeFontSize(15))");
		expect(INDEX).toContain(".placeholderFont({ size: this.nativeFontSize(15) })");
	});

	test("the connect guide and disconnected layer titles scale", () => {
		expect(INDEX).toContain(".fontSize(this.nativeFontSize(this.sideRailOn() ? 26 : 21))");
		expect(INDEX).toContain(".fontSize(this.nativeFontSize(22))");
	});

	test("navigation labels scale in both chrome forms", () => {
		expect(INDEX).toContain("font: { size: this.nativeFontSize(11), weight: FontWeight.Medium }");
		expect(INDEX).toContain(".fontSize(this.nativeFontSize(11))");
	});

	test("no native text size in Index.ets is left unscaled", () => {
		expect(INDEX).not.toMatch(/\.fontSize\(\d/);
		expect(INDEX).not.toMatch(/\.placeholderFont\(\{ size: \d/);
		expect(INDEX).not.toMatch(/\.textFont\(\{ size: \d/);
	});
});

describe("the settings page's own rows follow the stop", () => {
	test("row text scales through the same font-scale module", () => {
		expect(SETTINGS).toContain("from '../common/font-scale';");
		expect(SETTINGS).toContain(
			"return scaledFontSize(base, effectiveFontScaleStep(this.fontScale, this.fontFollowSystem, this.systemFontScale));",
		);
		expect(SETTINGS).toContain("modifier.titleSize = this.fs(13);");
	});

	test("no settings row text size is left unscaled", () => {
		// The one remaining literal is the sub-page title (22, hierarchy).
		const literals = SETTINGS.match(/\.fontSize\(\d+\)/g) ?? [];
		expect(literals).toEqual([".fontSize(22)"]);
	});
});

describe("a page-origin change reaches the shell", () => {
	test("native-prefs publishes validated fontScale values", () => {
		const body = /export function publishFontScalePref[\s\S]*?\n\}/.exec(PREFS)?.[0];
		expect(body).toBeDefined();
		expect(body).toContain('pushPref("fontScale", value)');
		expect(body).toContain('"13"');
		expect(body).toContain('"17"');
	});

	test("the font-size control publishes without changing its application", () => {
		expect(MOBILE_SETTINGS).toContain("publishFontScalePref(value)");
		// The web application point is untouched: same CSS variable, same key.
		expect(MOBILE_SETTINGS).toContain('document.documentElement.style.setProperty("--gui-font-scale", `${value}px`)');
		expect(MOBILE_SETTINGS).toContain("localStorage.setItem(INTERFACE_FONT_SCALE_KEY, value)");
	});
});
