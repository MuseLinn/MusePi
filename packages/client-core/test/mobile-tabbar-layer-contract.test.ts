import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The floating tab bar's layer and its lifetime.
 *
 * Two bugs, one root cause: the bar was treated as if it were above the phone's
 * own modals.
 *
 *  1. LAYER. The transient popover scrim sat at z-index 30 while the bar was at
 *     60, so an open menu's scrim could not cover the bar: the pill stayed
 *     bright and tappable while everything else was modal. Measured on device —
 *     `popZ 31, overlayZ 30, barZ 60` — and a tap on the bar navigated the page
 *     out from under the open menu.
 *
 *  2. LIFETIME. Nothing took a popover down when the destination changed, and
 *     the destination also changes WITHOUT a tap (connecting auto-switches to
 *     chat). So the "more" menu stayed open over the Settings page with its
 *     scrim still swallowing taps.
 */

const SRC = path.resolve(import.meta.dir, "../src");
const read = (rel: string): string => fs.readFileSync(path.join(SRC, rel), "utf8");
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");

const CSS = stripComments(read("components/shell/shell.css"));
const APP = stripComments(read("app.tsx"));
const HEADER = stripComments(read("components/shell/HeaderBar.tsx"));
const TABBAR = stripComments(read("components/shell/MobileTabBar.tsx"));
const CAPACITOR = stripComments(read("lib/capacitor.ts"));

/** Every rule in the sheet as `{ selector, body }`, media-nested rules included.
 *
 *  A naive regex or an `indexOf` scan mis-attributes a rule when the selector
 *  is a SUFFIX of another: `.sh-tabbar` inside `.sh-ime-open .sh-tabbar`
 *  (which sets `display: none`) was read as the bar's own rule and hid its
 *  `z-index: 60` from the assertion. Selectors are therefore taken as the text
 *  between the previous rule boundary and the `{`. */
function rules(css: string): Array<{ selector: string; body: string }> {
	const out: Array<{ selector: string; body: string }> = [];
	for (let i = 0; i < css.length; i++) {
		if (css[i] !== "{") continue;
		// The selector is the text between the nearest preceding brace and this
		// one — correct for media-nested rules without tracking a cursor.
		let boundary = i - 1;
		while (boundary >= 0 && css[boundary] !== "{" && css[boundary] !== "}") boundary--;
		const selector = css.slice(boundary + 1, i).trim();
		// Brace-match the body.
		let depth = 0;
		let end = i;
		for (; end < css.length; end++) {
			if (css[end] === "{") depth++;
			else if (css[end] === "}") {
				depth--;
				if (depth === 0) break;
			}
		}
		if (!selector.startsWith("@")) out.push({ selector, body: css.slice(i + 1, end) });
	}
	return out;
}

const RULES = rules(CSS);

function lastRule(selector: string): string {
	const found = RULES.filter(rule => rule.selector === selector);
	return found.length === 0 ? "" : (found[found.length - 1]!.body ?? "");
}

const zIndexOf = (selector: string): number => {
	// The EFFECTIVE z-index: the last one declared among every rule with this
	// exact selector. A later rule that only touches padding must not hide the
	// layer a previous one set (`.ss-backdrop` is declared twice).
	const values = RULES.filter(rule => rule.selector === selector)
		.map(rule => /z-index:\s*(-?\d+)/.exec(rule.body)?.[1])
		.filter((value): value is string => value !== undefined);
	return values.length === 0 ? Number.NaN : Number(values[values.length - 1]);
};

describe("the tab bar sits under every modal scrim", () => {
	test("the bar's own layer is the chrome layer", () => {
		// Registered once, so this test also fails loudly if a second rule for
		// the bar quietly reintroduces a different layer.
		expect(zIndexOf(".sh-tabbar")).toBe(60);
	});

	test("header popovers ride the shared floating layer above the bar", () => {
		// W233 migration: the hand-rolled switcher overlay/popover (own
		// fixed offsets) is gone; all three header popovers go through
		// useFloatingMenu, whose .gui-menu-popup shell sits at --z-menu —
		// the top of the ladder, above the tab bar (60) and the sheets.
		for (const hook of [
			"useFloatingMenu(panelMenuOpen",
			"useFloatingMenu(moreOpen",
			"useFloatingMenu(appearanceOpen",
		]) {
			expect(HEADER).toContain(hook);
		}
		for (const render of ["panelMenu.renderMenu(", "moreMenu.renderMenu(", "appearanceMenu.renderMenu("]) {
			expect(HEADER).toContain(render);
		}
		expect(HEADER).not.toContain("sh-switcher-overlay");
		expect(HEADER).not.toContain("sh-switcher-pop");
		expect(CSS).not.toContain(".sh-switcher-pop {");
		const menuCss = fs.readFileSync(
			path.resolve(import.meta.dir, "../../../apps/desktop/src/styles/gui-settings.css"),
			"utf8",
		);
		expect(menuCss).toContain("z-index: var(--z-menu)");
	});

	test("real sheets still outrank the bar", () => {
		// The ladder now: chrome 60 → sheets 2000 → shared menus --z-menu.
		// The sheet family (.ss-backdrop) stillsit above the bar it must
		// cover; menus sit above sheets by design (they open from inside
		// dialogs), with the mutex keeping exactly one open at a time.
		expect(zIndexOf(".ss-backdrop")).toBeGreaterThan(zIndexOf(".sh-tabbar"));
	});
});

describe("a destination change takes transient popovers down", () => {
	test("the shell announces the change, keyed on the tab", () => {
		// Keyed on `mobileTab`, not on a click: the tab also changes without one
		// (the auto-switch on connect/disconnect), and a menu left open across
		// that has no row to own.
		expect(CAPACITOR).toContain('DISMISS_TRANSIENT_EVENT = "musepi:dismiss-transient"');
		expect(APP).toMatch(/dispatchEvent\(new CustomEvent\(DISMISS_TRANSIENT_EVENT\)\)/);
		// Keyed on the tab specifically.
		const effect = /window\.dispatchEvent\(new CustomEvent\(DISMISS_TRANSIENT_EVENT\)\);\s*\}, \[([^\]]*)\]\)/.exec(
			APP,
		);
		expect(effect?.[1]).toBe("mobileTab");
	});

	test("the header closes every popover it owns", () => {
		// All three, or one kind of menu survives the change.
		for (const setter of ["setMoreOpen(false)", "setPanelMenuOpen(false)", "setAppearanceOpen(false)"]) {
			expect(HEADER).toContain(setter);
		}
		expect(HEADER).toContain("addEventListener(DISMISS_TRANSIENT_EVENT, dismiss)");
		expect(HEADER).toContain("removeEventListener(DISMISS_TRANSIENT_EVENT, dismiss)");
	});
});

describe("the bar is shell chrome, mounted once", () => {
	test("exactly one mount site", () => {
		// It was written out twice, once per branch (disconnected / connected),
		// and the copies disagreed about `chatAvailable` — `false` in one,
		// `true` in the other. React reused the DOM node because both sat at the
		// same position with the same type, so a screenshot could not show the
		// duplication and a tag-and-check probe could not either: the node
		// survived. One insertion before it in either branch would have
		// remounted the bar and dropped its glass warp and indicator geometry.
		const sites = [...APP.matchAll(/<MobileTabBar\b/g)].length;
		expect(sites).toBe(1);
	});

	test("the bar is a sibling of the current screen, not inside one", () => {
		// `screen` is the branch result; the bar follows it. If the bar were
		// rendered by the branch it would be per-destination again.
		expect(APP).toMatch(/\{screen\}/);
		expect(APP).toMatch(/\{showTabBar && \(\s*<MobileTabBar/);
	});

	test("chat availability is derived once, from the connection", () => {
		// The two copies disagreed; the single one reads the state.
		expect(APP).toMatch(/<MobileTabBar[^>]*chatAvailable=\{client !== null\}/);
		// And no hardcoded `false` is left to fight it.
		expect(APP).not.toMatch(/<MobileTabBar[^>]*chatAvailable=\{false\}/);
	});

	test("it renders whenever the surface is a phone, not per destination", () => {
		// "Always visible" has to be structural: the condition depends on the
		// surface, not on which tab is showing.
		expect(APP).toContain("const showTabBar = mobileSurface && !desktopSurface;");
	});
});

describe("the chat tab carries the running state", () => {
	test("working renders the dot on the chat tab only", () => {
		expect(TABBAR).toContain("working = false");
		expect(TABBAR).toMatch(/tab === "chat" && working/);
		expect(TABBAR).toContain("sh-tabbar-dot");
		expect(TABBAR).toContain("agents.agentStatusRunning");
	});

	test("the app feeds the live working selector into the bar", () => {
		// App-level client is nullable, so the subscription is the local
		// null-tolerant hook rather than Session's usePeerSelector.
		expect(APP).toMatch(/function useTabWorking\(client: SessionClient \| null\): boolean/);
		expect(APP).toMatch(/getSnapshot\(\)\.working === true/);
		expect(APP).toMatch(/<MobileTabBar[^>]*working=\{tabWorking\}/);
	});

	test("the dot is styled as a corner mark in the bar's own sheet", () => {
		const body = lastRule(".sh-tabbar-dot");
		expect(body).toContain("position: absolute");
		expect(body).toContain("border-radius: 999px");
	});
});

describe("the travelling accent tile has exactly one owner", () => {
	test("one effect writes the indicator geometry", () => {
		// Two effects used to write the same inline width/transform on `[active]`
		// — the second after paint, re-stating what the flight had animated. A
		// second owner of one style is how the two drift apart.
		const writes = [...TABBAR.matchAll(/indicator\.style\.transform\s*=/g)].length;
		expect(writes).toBe(1);
	});

	test("the tile re-seats when the bar's own box changes shape (rail flip)", () => {
		// Regression (W217 emulator): crossing the lg breakpoint flipped the
		// rail class after the window-resize place() had already measured the
		// bottom-bar geometry, stranding the tile outside the rail. The bar
		// observes its own size (239×60 ↔ 91×200) so the flip re-places it.
		expect(TABBAR).toContain("new ResizeObserver");
		expect(TABBAR).toContain("ro.observe(nav)");
	});

	test("the write happens before paint", () => {
		// A `useEffect` here would place the tile one frame late: the bar would
		// paint once with the tile at the previous slot (or at width 0 on mount).
		expect(TABBAR).toContain("useLayoutEffect(");
		expect(TABBAR).not.toContain("useEffect(");
	});
});
