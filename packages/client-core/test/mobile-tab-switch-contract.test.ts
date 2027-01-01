import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Mobile tab-switch contracts that regressed and are invisible to a screenshot.
 *
 * Each one was measured on an API 36 emulator at 412x915 CSS px against a live
 * mock host, and each looked fine in a still frame — the tab bar was on screen,
 * the settings page rendered, the transcript was there. What was wrong only
 * showed up in a frame sequence or a geometry read, which is exactly the kind
 * of defect a screenshot review keeps passing.
 */

const SHELL = path.resolve(import.meta.dir, "../src/components/shell/shell.css");
const MOBILE_CSS = path.resolve(import.meta.dir, "../src/styles/mobile.css");
const MOBILE_HTML = path.resolve(import.meta.dir, "../mobile.html");
const MOBILE_PKG = path.resolve(import.meta.dir, "../../../apps/mobile/package.json");
const APP = path.resolve(import.meta.dir, "../src/app.tsx");
const MORPH = path.resolve(import.meta.dir, "../src/lib/scene-morph.ts");

const CSS = fs.readFileSync(SHELL, "utf8");
const MOBILE_CSS_SRC = fs.readFileSync(MOBILE_CSS, "utf8");
const MOBILE_HTML_SRC = fs.readFileSync(MOBILE_HTML, "utf8");
const MOBILE_PKG_SRC = fs.readFileSync(MOBILE_PKG, "utf8");
const APP_SRC = fs.readFileSync(APP, "utf8");
const MORPH_SRC = fs.readFileSync(MORPH, "utf8");

const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");

describe("a connected tab switch animates like the disconnected one", () => {
	// The enter beat used to be attached only to `.sh-tab-scene`, which wraps
	// just the DISCONNECTED branch. Connected chat -> settings was an instant
	// repaint: measured `animation: none`, no leaving clone, destination swapped
	// between two adjacent frames.
	test("the destination element carries the same enter animation", () => {
		const css = stripComments(CSS);
		expect(css).toMatch(/\.sh-content\[data-tab-scene\][\s\S]{0,200}sh-tab-scene-in/);
	});

	test("motion-off and reduced motion skip it", () => {
		const css = stripComments(CSS);
		expect(css).toMatch(/\.gui-motion-off[^{]*\[data-tab-scene\][^{]*\{[^}]*animation:\s*none/);
		expect(css).toMatch(
			/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\[data-tab-scene\][\s\S]*?animation:\s*none/,
		);
	});

	test("the connected screens announce their destination", () => {
		// Without the marker there is no element for the rule above to match.
		expect(APP_SRC).toContain("data-tab-scene={mobileTab}");
	});

	test("the tab mirror lands before the paint, not after it", () => {
		// A passive effect let one painted frame show Settings selected while the
		// transcript was still mounted — the flash people report as "still there
		// for a moment". The mirror must be a layout effect.
		expect(APP_SRC).toMatch(/useLayoutEffect\(\(\) => \{\s*setActivePanel/);
	});
});

describe("the accent tile flight can actually find its source rect", () => {
	// The cache is keyed by id before the switch and read by id after it. Keyed
	// per destination, the outgoing id could never match the incoming lookup, so
	// `takeMorphRect` always returned null and the tile teleported 76px with no
	// flight (`anims: []` on the indicator through the whole switch).
	test("every destination resolves to ONE travelling id", () => {
		const constant = /TAB_DESTINATION_MORPH_ID\s*=\s*"([^"]+)"/.exec(MORPH_SRC);
		expect(constant).not.toBeNull();
		const body = /export function tabMorphId\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(MORPH_SRC);
		expect(body).not.toBeNull();
		// The function must return the constant, never interpolate the argument.
		expect(body![1]).not.toMatch(/\$\{/);
		expect(body![1]).toContain("TAB_DESTINATION_MORPH_ID");
	});

	test("the leaving scene is found on both branches", () => {
		// selectTab used to query `.sh-tab-scene` only, so on a connected screen
		// it found nothing and skipped both the rect cache and the freeze.
		expect(APP_SRC).toContain(".sh-tab-scene, .sh-content[data-tab-scene]");
	});
});

describe("a settings hint wraps instead of running out of its card", () => {
	// `.sh-setting-label` is `flex: 0 0 auto` + `nowrap`, sized for a bare
	// subject so a two-glyph label never renders vertically. Rows that put a
	// full sentence in that span inherited both, so the span refused to shrink:
	// measured 353px wide inside a 334px card, overflowing to x=405 against a
	// card edge at x=371, with the group's `overflow: hidden` cutting the tail.
	test("a label carrying a hint is allowed to wrap and shrink", () => {
		const css = stripComments(CSS);
		const rule = /:has\(>\s*\.sh-setting-hint\)\s*\{([^}]*)\}/.exec(css);
		expect(rule).not.toBeNull();
		const body = rule![1]!;
		expect(body).toMatch(/white-space:\s*normal/);
		expect(body).toMatch(/min-width:\s*0/);
		// `flex: 0 0 auto` here would re-create the overflow.
		expect(body).not.toMatch(/flex:\s*0\s+0\s+auto/);
	});

	test("the bare label keeps its single line", () => {
		// The reason the nowrap exists: a two-glyph subject at 320px must not
		// break into one glyph per line.
		//
		// The selector is anchored to the START of a line so it matches the
		// standalone rule, not the descendant override
		// `.sh-setting-label-row > .sh-setting-label` — which is declared
		// EARLIER in the file and has no `white-space` at all, so the unanchored
		// pattern was asserting against the wrong rule and could never pass.
		const css = stripComments(CSS);
		const rule = /^\.sh-setting-label\s*\{([^}]*)\}/m.exec(css);
		expect(rule).not.toBeNull();
		expect(rule![1]).toMatch(/white-space:\s*nowrap/);
	});

	test("a bare switch label wraps instead of colliding with the toggle", () => {
		const css = stripComments(CSS);
		const rule = /\.sh-mobile-switch\s+\.sh-setting-label\s*\{([^}]*)\}/.exec(css);
		expect(rule).not.toBeNull();
		const body = rule![1]!;
		expect(body).toMatch(/white-space:\s*normal/);
		expect(body).toMatch(/min-width:\s*0/);
	});
});

describe("the panel owns one bottom reserve under the floating bar", () => {
	// `.sh-has-tabbar .sh-panel` was declared TWICE. The later copy
	// (`--sh-tabbar-space + 8px`) won on source order and dropped the 18px
	// breathing room and the keyboard inset, so the panel reserved 84px where it
	// needs 18 + 76: measured on device as the last settings row sitting under
	// the pill once scrolled.
	test("the padding rule is declared exactly once", () => {
		const css = stripComments(CSS);
		const matches = css.match(/\.sh-has-tabbar\s+\.sh-panel\s*\{/g) ?? [];
		expect(matches.length).toBe(1);
	});

	test("that one rule keeps the 18px rhythm and the keyboard inset", () => {
		const css = stripComments(CSS);
		const body = /\.sh-has-tabbar\s+\.sh-panel\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(body).toMatch(/padding-bottom:\s*calc\(\s*18px/);
		expect(body).toContain("--mp-keyboard-inset");
		expect(body).toContain("--sh-tabbar-space");
	});
});

describe("the settings destination feathers like the transcript", () => {
	// Feathers were wired to `.tr-root` only. A settings row scrolling under the
	// floating bar stayed sharp while a chat message dissolved, so the same bar
	// appeared to sit on two different materials.
	test("the panel scroll host carries an edge mask", () => {
		const css = stripComments(CSS);
		// `.sh-panel` is also declared as a base block earlier in the sheet, so
		// match the block that actually carries the mask rather than the first
		// `.sh-panel {` in the file.
		const blocks = [...css.matchAll(/\.sh-panel\s*\{([^}]*)\}/g)].map(m => m[1]!);
		const masked = blocks.find(body => /mask-image\s*:\s*linear-gradient/.test(body));
		expect(masked).toBeDefined();
		// Both edges: the header band above, the pill below.
		expect(masked).toMatch(/transparent\s+0/);
		expect(masked).toMatch(/transparent\s+100%/);
	});

	test("the mask never rides a backdrop-filter element", () => {
		// Chromium skips backdrop sampling on a masked element and paints only the
		// tint, so the feather must fade the scroller's own pixels.
		const css = stripComments(CSS);
		const panelBlock = /\.sh-panel\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(panelBlock).not.toContain("backdrop-filter");
	});
});

describe("tab transitions stay layered below the floating bar and directional", () => {
	test("the leaving scene clone sits below the floating tab bar (z-index < 60)", () => {
		const css = stripComments(CSS);
		const body = /\.sh-scene-leaving\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		const z = Number(/z-index:\s*(\d+)/.exec(body)?.[1]);
		expect(Number.isFinite(z)).toBe(true);
		expect(z).toBeLessThan(60);
	});

	test("forward and backward tab directions map to horizontal enter offsets", () => {
		const css = stripComments(CSS);
		expect(css).toContain('[data-tab-dir="forward"]');
		expect(css).toContain('[data-tab-dir="backward"]');
		expect(css).toContain("--tab-enter-x: 72px;");
		expect(css).toContain("--tab-enter-x: -72px;");
	});

	test("disabled tab dimming never fades the active tab capsule", () => {
		const css = stripComments(CSS);
		expect(css).toContain(".sh-tabbar-item:disabled:not(.sh-tabbar-item--active)");
	});

	test("leaving scene clone budget covers Connect/Settings and flyElement holds frame 0", () => {
		const limit = Number(/const MAX_LEAVE_CLONE_NODES\s*=\s*(\d+)/.exec(MORPH_SRC)?.[1]);
		expect(Number.isFinite(limit)).toBe(true);
		expect(limit).toBeGreaterThanOrEqual(600);
		expect(MORPH_SRC).toContain('fill: "backwards"');
		const pruneFn = /function pruneOffscreenCloneBlocks\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(MORPH_SRC)?.[1] ?? "";
		expect(pruneFn).toContain('style.visibility = "hidden"');
		expect(pruneFn).not.toContain(".remove()");
	});

	test("mobile.html disables ServiceWorker registration on native shells and cleans stale caches", () => {
		expect(MOBILE_HTML_SRC).toContain("isNativePlatform");
		expect(MOBILE_HTML_SRC).toContain("harmonyNative");
		expect(MOBILE_HTML_SRC).toContain("getRegistrations()");
		expect(MOBILE_HTML_SRC).toContain("reg.unregister()");
		expect(MOBILE_HTML_SRC).toContain("musepi-collab-");
	});

	test("mobile android:launch script targets the debug applicationId", () => {
		const pkg = JSON.parse(MOBILE_PKG_SRC) as { scripts?: Record<string, string> };
		expect(pkg.scripts?.["android:launch"]).toContain("com.musepi.mobile.debug/com.musepi.mobile.MainActivity");
	});

	test("mobile drawer slide-in animates and respects reduced motion", () => {
		const css = stripComments(MOBILE_CSS_SRC);
		expect(css).toContain("sh-mobile-rail-in");
		expect(css).toContain("sh-mobile-rail-backdrop-in");
		expect(css).toMatch(
			/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.sh-app\[data-surface="mobile"\]\s+\.sh-rail[\s\S]*?animation:\s*none/,
		);
		expect(css).toMatch(
			/:root\.gui-motion-off\s+\.sh-app\[data-surface="mobile"\]\s+\.sh-rail[\s\S]*?animation:\s*none/,
		);
	});
});
