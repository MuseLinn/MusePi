import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The phone's chrome is immersive: the top is not a bar, the bottom is not a
 * reserved strip, and the objects that float over the page are glass.
 *
 * Both complaints came from the same source — the shell painting BANDS. The
 * header was a 58%-tinted slab with a hairline under it; the app reserved a
 * 76px strip at the bottom that nothing ever painted, so the surface stopped
 * short of the screen edge and the floating pill sat in a gap of bare
 * background. The HarmonyOS shell had already answered both with its
 * IMMERSIVE_GRADIENT_BLUR title bar and its overlapping bottom tabs.
 *
 * These tests guard the SHAPE, because each rule is one edit away from being
 * undone by a neighbouring block: this sheet gives the header's icon buttons a
 * 44px floor in four different places, and three of them silently turned the
 * discs into ellipses while the screenshot still looked plausible.
 */

const ROOT = path.resolve(import.meta.dir, "../src/components/shell");
const CSS = fs.readFileSync(path.join(ROOT, "shell.css"), "utf8");
const MOBILE_CSS = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/mobile.css"), "utf8");
const HEADER_TSX = fs.readFileSync(path.join(ROOT, "HeaderBar.tsx"), "utf8");
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");
const css = stripComments(CSS);

/** The declarations of the LAST rule whose selector is EXACTLY this one, which
 *  is what the cascade ends up applying.
 *
 *  Split into rules first, then compare the whole selector: a plain
 *  `new RegExp(selector)` search finds `.sh-composer` inside
 *  `.sh-has-tabbar .sh-composer` and returns the wrong block. */
function lastRule(selector: string): string {
	const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(match => match[1]!.trim() === selector);
	return rules.length === 0 ? "" : (rules[rules.length - 1]![2] ?? "");
}

describe("the header is the top edge of the page, not a bar on it", () => {
	test("it paints no plate and draws no hairline", () => {
		const header = lastRule(".sh-has-tabbar .sh-header");
		expect(header).toContain("background: transparent");
		expect(header).toMatch(/border-bottom:\s*0\b/);
	});

	test("the full-width band does not blur its backdrop", () => {
		// The 0.8.0 device run: this blur cost 33ms/frame against 17ms without it,
		// on the one band that sits over content rather than over an object.
		const header = lastRule(".sh-has-tabbar .sh-header");
		expect(header).toMatch(/backdrop-filter:\s*none/);
	});

	test("the title still has a scrim to sit on", () => {
		const scrim = lastRule(".sh-has-tabbar .sh-header::before");
		expect(scrim).toContain("linear-gradient");
		expect(scrim).toContain("transparent");
	});

	test("the scrim is the PAGE's colour, not a lighter token", () => {
		// Shipped twice wrong: painted in `--bg`, while the mobile ground is
		// `--bg` mixed 6% toward black (styles/mobile.css). A fade only
		// disappears when its colour matches what it fades out of.
		const scrim = lastRule(".sh-has-tabbar .sh-header::before");
		expect(scrim).toContain("--header-ground");
		expect(scrim).toContain("color-mix(in oklab, var(--bg) 94%, oklch(0 0 0))");
		// And that mix must be the same one the mobile ground uses.
		expect(MOBILE_CSS).toContain("color-mix(in oklab, var(--bg) 94%, oklch(0 0 0) 6%)");
	});

	test("the icon discs are glass, and only on a phone", () => {
		// A phone header has two or three objects over a gradient page; the
		// desktop toolbar has twelve in a bar that already blurs, where twelve
		// warp layers would cost twelve backdrop samples for nothing.
		expect(HEADER_TSX).toMatch(/mobile \? " gui-liquid-glass" : ""/);
	});

	test("the discs are square and their hit area clears the platform floor", () => {
		const disc = lastRule(".sh-has-tabbar .sh-header .sh-btn-icon");
		// Width, height AND min/max: four other rules in this sheet set a 44/48px
		// floor, and leaving one of them in place made the disc 44 wide by 40
		// tall — an ellipse under `border-radius: 50%`.
		const width = /width:\s*(\d+)px/.exec(disc)?.[1];
		expect(width).toBeDefined();
		expect(disc).toContain(`height: ${width}px`);
		expect(disc).toContain(`min-width: ${width}px`);
		expect(disc).toContain(`max-width: ${width}px`);

		// The floor is about the TARGET, not the paint: a small disc with a
		// padding `::after` is still a 44px finger target. Asserted as
		// arithmetic so the painted size can change without this test becoming
		// a rubber stamp — the number it pins is the one that matters.
		const inset = /inset:\s*(-\d+)px/.exec(lastRule(".sh-has-tabbar .sh-header .sh-btn-icon::after"))?.[1];
		expect(inset).toBeDefined();
		const hit = Number(width) + Math.abs(Number(inset)) * 2;
		expect(hit).toBeGreaterThanOrEqual(44);
	});

	test("the disc paints no body fill", () => {
		// Glass is the frost and the rim; a tinted body reads as a painted grey
		// plate, and over the flat page behind the header the tint is the only
		// thing visible. Both `.sh-btn` (`--bg-raised`) and `.gui-liquid-glass`
		// (`--glass-pane-tint`) would otherwise fill it.
		const disc = lastRule(".sh-has-tabbar .sh-header .sh-btn-icon");
		expect(disc).toContain("background: transparent");
		expect(disc).not.toContain("--glass-pane-tint");
	});

	test("no later phone rule re-sizes the discs", () => {
		// The 599px block used to re-declare 44x44, which outranks the disc rule.
		expect(css).not.toMatch(/\.sh-header-right \.sh-btn-icon \{\s*width:\s*44px/);
	});
});

describe("the bottom of the screen is content, not a reserved strip", () => {
	test("the app reaches the screen edge", () => {
		const app = lastRule(".sh-has-tabbar .sh-app");
		expect(app).toMatch(/padding-bottom:\s*0\b/);
	});

	test("the surfaces that own a scroller keep their own reserve", () => {
		// The reserve did not disappear; it moved to each scroll host, so the last
		// row can still be scrolled clear of the pill.
		expect(css).toMatch(/\.sh-has-tabbar \.sh-panel \{[^}]*var\(--sh-tabbar-space/);
		expect(css).toMatch(/\.sh-tab-page \{[^}]*var\(--sh-tabbar-space/);
	});

	test("the composer clears the pill instead of hiding under it", () => {
		// Measured on device before this: the input box sat at 838–872 while the
		// floating bar occupied 821–881, so the bar covered the field a thumb
		// types into. The composer must still PAINT to the edge — only its
		// content moves up — or the bottom of the screen shows a strip of page.
		const composer = lastRule(".sh-has-tabbar .sh-composer");
		expect(composer).toContain("--sh-tabbar-space");
		expect(lastRule(".sh-composer")).toContain("linear-gradient");
	});
});
