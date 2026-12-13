import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The phone settings list speaks the same language as the HarmonyOS one.
 *
 * The two shells are the same product on two platforms, and the settings page
 * is the screen a person compares side by side. The HarmonyOS shell settled
 * three decisions on device that this page had not adopted:
 *
 *  - list cards at 22vp radius (this page used the generic 16px card step);
 *  - a small round colour disc before every destination label;
 *  - the hue belongs to the DESTINATION, fixed, never derived from the accent
 *    (its `tileColor()` explains why: an accent-derived hue turns two
 *    unrelated sections the same shade).
 *
 * Measured before this change at 412 CSS px: no disc at all, and the group
 * radius was 16px.
 */

const CSS = fs.readFileSync(path.resolve(import.meta.dir, "../src/components/shell/shell.css"), "utf8");
const TSX = fs.readFileSync(path.resolve(import.meta.dir, "../src/components/shell/MobileSettings.tsx"), "utf8");
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");

const css = stripComments(CSS);

describe("the settings list geometry matches the other shell", () => {
	test("list cards use the 22px settings radius, not the generic card step", () => {
		// Literal px radii are banned repo-wide (check-radius-tokens), so the
		// 22px HarmonyOS-parity step lives in the --radius-3xl token; the
		// contract is unchanged: settings lists do not use the generic step.
		const group = /\.sh-setting-group\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(group).toContain("border-radius: var(--radius-3xl)");
		expect(group).not.toContain("--radius-2xl");
	});
});

describe("every destination carries its own coloured disc", () => {
	test("the disc is a fixed 20px round tile", () => {
		const tile = /\.sh-setting-tile\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(tile).toMatch(/width:\s*20px/);
		expect(tile).toMatch(/height:\s*20px/);
		expect(tile).toMatch(/border-radius:\s*50%/);
	});

	test("hues are declared per destination, never from the accent", () => {
		// The HarmonyOS rule: `--tile-color` is a literal, so a user-chosen
		// accent cannot collapse two sections into one shade.
		const tileRules = [...css.matchAll(/\.sh-setting-tile\[data-tile="([a-z]+)"\]\s*\{\s*--tile-color:\s*([^;]+);/g)];
		expect(tileRules.length).toBeGreaterThanOrEqual(4);
		for (const [, name, value] of tileRules) {
			expect({ name, value }).toEqual({ name, value: expect.stringMatching(/^#/) });
		}
		// And the section-level default that the single-destination sections use.
		expect(css).toMatch(/\.sh-mobile-settings-section\[data-tile="notifications"\]\s*\{[^}]*--tile-color:\s*#/);
	});

	test("the destinations inside one section do NOT share a hue", () => {
		// Measured twice during the change: first all four Appearance rows were
		// section-red (one colour), then two pairs still collided (three
		// colours for four destinations). Both look like "it works" in a
		// screenshot until the discs are counted.
		const hues = [
			...css.matchAll(
				/\.sh-setting-tile\[data-tile="(theme|accent|font|language)"\]\s*\{\s*--tile-color:\s*([^;]+);/g,
			),
		];
		expect(hues.length).toBe(4);
		const distinct = new Set(hues.map(m => m[2]!.trim().toLowerCase()));
		expect(distinct.size).toBe(4);
	});

	test("each of the four appearance rows names itself", () => {
		for (const tile of ["theme", "accent", "font", "language"]) {
			expect(TSX).toContain(`tile="${tile}"`);
		}
	});

	test("sections declare their destination so the hue has an owner", () => {
		for (const tile of ["appearance", "computers", "notifications", "storage", "about"]) {
			expect(TSX).toContain(`data-tile="${tile}"`);
		}
	});

	test("the disc is decorative, so it never becomes a duplicate label", () => {
		// `aria-hidden` on the tile: the row text is the accessible name.
		const tile = /<span className="sh-setting-tile"[^>]*aria-hidden="true"/.exec(TSX);
		expect(tile).not.toBeNull();
	});
});
