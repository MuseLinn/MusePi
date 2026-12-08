import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract for the native accent picker on HarmonyOS.
 *
 * Two defects were found only by driving the real device, and both are the kind
 * a type check cannot see:
 *
 * 1. `HdsColorPicker` reports ArkUI's `#AARRGGBB`, not `#RRGGBB`. Reading the
 *    first six digits took the alpha and red channels: picking red `#FFFA5053`
 *    applied `#FFFF50` — a yellow.
 * 2. The native tab bar cannot read the page's CSS variables, so the page
 *    pushes the resolved accent to it. A preset change moves `data-accent`, and
 *    an attribute observer caught that; one CUSTOM colour replacing another
 *    leaves `data-accent="custom"` untouched, so nothing fired and the bar kept
 *    the previous colour.
 */
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const SETTINGS = readFileSync(join(HARMONY, "entry/src/main/ets/components/MuseSettings.ets"), "utf8");
const PREFS = readFileSync(join(import.meta.dir, "../src/lib/native-prefs.ts"), "utf8");

describe("the native picker's colour is parsed as ARGB", () => {
	test("an 8-digit value is sliced from the END, never the start", () => {
		// The exact expression, so a future edit that "simplifies" the slice
		// cannot silently reintroduce the alpha bug.
		const body = /private applyCustomAccent\(hex: string\)[\s\S]*?\n\t\}/.exec(SETTINGS)?.[0];
		expect(body).toBeDefined();
		expect(body).toMatch(/slice\(2\)/);
		expect(body).not.toMatch(/slice\(0,\s*6\)/);
	});

	test("the regex accepts both widths", () => {
		const body = /private applyCustomAccent\(hex: string\)[\s\S]*?\n\t\}/.exec(SETTINGS)?.[0];
		expect(body).toContain("{6}|[0-9a-fA-F]{8}");
	});
});

describe("the native bar follows the accent store, not the DOM", () => {
	test("the custom-accent entry point does not read --accent on the same tick", () => {
		// The swap runs behind a ~560ms veil, so a synchronous read returns the
		// PREVIOUS colour. The push has to come from the accent subscription.
		const body = /export function applyNativeCustomAccent[\s\S]*?\n\}/.exec(PREFS)?.[0];
		expect(body).toBeDefined();
		expect(body).not.toMatch(/pushAccentColor\(\)/);
	});

	test("the bridge subscribes to accent changes and pushes the bar colour", () => {
		const body = /export function installNativePrefBridge[\s\S]*?\n\}/.exec(PREFS)?.[0];
		expect(body).toBeDefined();
		expect(body).toMatch(/onAccentChange\(/);
		expect(body).toMatch(/pushAccentColor\(\)/);
	});
});
