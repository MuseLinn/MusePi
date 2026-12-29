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

function firstRule(selector: string): string {
	const match = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].find(rule => rule[1]!.trim() === selector);
	return match?.[2] ?? "";
}

/** Declarations of the first rule whose selector list contains `anchor`
 *  (the shared header rules list the tab-bar and compact selectors). */
function ruleContaining(anchor: string): string {
	const at = css.indexOf(anchor);
	if (at < 0) return "";
	const open = css.indexOf("{", at);
	const close = css.indexOf("}", open);
	return open >= 0 && close > open ? css.slice(open + 1, close) : "";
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

	test("header icon buttons are not given individual liquid-glass panes", () => {
		// One container owns the glass (island / right capsule); stamping the
		// warp material on every icon made three visual systems in one row.
		expect(HEADER_TSX).not.toMatch(/mobile \? " gui-liquid-glass" : ""/);
		expect(HEADER_TSX).toContain("const iconClass =");
	});

	test("the header controls share the island's 44px glass baseline", () => {
		const disc = ruleContaining(".sh-has-tabbar .sh-header .sh-btn-icon,");
		expect(disc).toContain("width: var(--control-height-touch)");
		expect(disc).toContain("height: var(--control-height-touch)");
		expect(disc).toContain("min-width: var(--control-height-touch)");
		expect(disc).toContain("min-height: var(--control-height-touch)");
		expect(disc).toContain("background: var(--glass-bg-strong)");
		expect(disc).toContain("box-shadow: var(--glass-shadow)");

		const island = lastRule(".sh-mobile-island .gui-agent-island");
		expect(island).toContain("height: var(--control-height-touch)");
		expect(island).toContain("background: var(--glass-bg-strong)");
		expect(island).toContain("box-shadow: var(--glass-shadow)");

		const capsule = ruleContaining("html.sh-has-tabbar .sh-header-capsule,");
		expect(capsule).toContain("height: 44px");
		expect(capsule).toContain("background: var(--glass-bg-strong)");
		expect(capsule).toContain("box-shadow: var(--glass-shadow)");

		const hit = ruleContaining(".sh-has-tabbar .sh-header .sh-btn-icon::after,");
		expect(hit).toContain("content: none");
	});

	test("no later phone rule re-sizes the header controls", () => {
		expect(css).not.toMatch(/\.sh-header-right \.sh-btn-icon \{\s*width:\s*44px/);
	});

	test("the phone centring stays out of the wide desktop header", () => {
		const base = firstRule(".sh-header-left");
		expect(base).toContain("align-items: baseline");
		expect(base).toContain("gap: 10px");
		const compact = ruleContaining(".sh-has-tabbar .sh-header-left,");
		expect(compact).toContain("align-items: center");
		expect(compact).toContain("gap: 8px");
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

describe("dark-mode scrim parity and zero-cost dissolve on split & sheet views", () => {
	test("dark-mode header scrim matches the dark mobile ground", () => {
		expect(MOBILE_CSS).toContain(':root[data-theme="dark"] .sh-has-tabbar .sh-header::before');
		expect(MOBILE_CSS).toContain("color-mix(in oklab, var(--bg) 88%, #05080f 12%)");
	});

	test("wide Android tablets and foldables get zero-cost transcript edge dissolve", () => {
		expect(MOBILE_CSS).toContain('.sh-app[data-surface="mobile"] .sh-transcript .tr-root[data-top-scroll="true"]');
		expect(MOBILE_CSS).toContain('.sh-app[data-surface="mobile"] .sh-transcript .tr-root[data-bottom-scroll="true"]');
		expect(MOBILE_CSS).toContain(
			'.sh-app[data-surface="mobile"] .sh-transcript .tr-root[data-top-scroll="true"][data-bottom-scroll="true"]',
		);
	});

	test("modal sheets dissolve scroll edges without adding backdrop-filter", () => {
		const splitCss = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/mobile-split.css"), "utf8");
		const hubCss = fs.readFileSync(path.resolve(import.meta.dir, "../src/styles/bot-manage-hub.css"), "utf8");
		expect(splitCss).toContain('.ams-body[data-top-scroll="true"]');
		expect(splitCss).toContain('.ams-body[data-bottom-scroll="true"]');
		expect(splitCss).toContain('.ams-body[data-top-scroll="true"][data-bottom-scroll="true"]');
		expect(hubCss).toContain('.bm-hub-body[data-top-scroll="true"]');
		expect(hubCss).toContain('.bm-hub-body[data-bottom-scroll="true"]');
		expect(hubCss).toContain('.bm-hub-body[data-top-scroll="true"][data-bottom-scroll="true"]');
	});
});
