import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The lg-tier side rail: at ≥840px the bottom pill stands up on the left.
 *
 * Threshold parity is the contract: the HarmonyOS shell's `metricsOf`
 * assigns `lg` from 840vp, and the web shell's `wide` tier starts at the
 * same width (`SHELL_MEDIUM_MAX_PX + 1`). The rail is driven by ONE class
 * (`sh-side-rail` on the document element) toggled from the same matchMedia
 * listener family that owns `--sh-tabbar-space`, so the bar can never show
 * in both postures at once and the bottom reserve collapses in the same
 * frame the left reserve appears. HarmonyOS is untouched: MobileTabBar has
 * always rendered null there (native bar), and this rail is the web seat of
 * the same navigation for Android / mobile PWA only.
 *
 * The half-fold anchor matters: a vertically centred column would straddle
 * a horizontal crease, so half-folded the rail pins to the top pane.
 */

const SRC = path.resolve(import.meta.dir, "../src");
const read = (rel: string): string => fs.readFileSync(path.join(SRC, rel), "utf8");
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");

const CSS = stripComments(read("components/shell/shell.css"));
const APP = stripComments(read("app.tsx"));
const TABBAR = stripComments(read("components/shell/MobileTabBar.tsx"));
const FOLD = stripComments(read("styles/fold-posture.css"));

/** Body of the (last) rule with this exact selector; "" when absent.
 *  Anchored at a line start so a longer selector carrying this one as a
 *  suffix (the half-fold rail rule) cannot stand in for the base rule. */
function ruleBody(css: string, selector: string): string {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const matches = [...css.matchAll(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, "g"))];
	return matches.length === 0 ? "" : (matches[matches.length - 1]![1] ?? "");
}

describe("the lg side rail is one posture of the one tab bar", () => {
	test("app.tsx derives the rail from the shared 840px threshold", () => {
		expect(APP).toContain("SHELL_MEDIUM_MAX_PX");
		expect(APP).toContain("(min-width: ${SHELL_MEDIUM_MAX_PX + 1}px)");
		expect(APP).toContain('root.classList.toggle("sh-side-rail", rail)');
		// The bottom reserve collapses in rail posture, in the same write.
		expect(APP).toMatch(/rail \|\| root\.dataset\.harmonyChrome === "rail" \? "0px"/);
	});

	test("the rail is the bottom bar stood up on the left edge", () => {
		const rail = ruleBody(CSS, ".sh-side-rail .sh-tabbar");
		expect(rail).toContain("flex-direction: column");
		expect(rail).toContain("left:");
		expect(rail).toContain("var(--safe-left");
		expect(rail).toContain("bottom: auto");
	});

	test("the app column yields the rail's width, not squeezed content", () => {
		const app = ruleBody(CSS, ".sh-side-rail .sh-app");
		expect(app).toMatch(/padding-left:\s*calc\(107px/);
		expect(app).toContain("var(--safe-left");
		// The disconnected branch never mounts .sh-app, so the connect page
		// and the tab pages carry the same reserve on their own: measured on
		// device, the connect card slid under the capsule without it.
		expect(CSS).toMatch(
			/\.sh-side-rail \.sh-connect,\s*\.sh-side-rail \.sh-tab-page\s*\{[^}]*padding-left:\s*calc\(107px/,
		);
	});

	test("the active destination reads as a light capsule, not the accent tile", () => {
		const indicator = ruleBody(CSS, ".sh-side-rail .sh-tabbar-indicator");
		expect(indicator).toContain("color-mix(in oklab, var(--color-accent) 16%");
		expect(ruleBody(CSS, ".sh-side-rail .sh-tabbar-item--active")).toContain("color: var(--color-accent)");
	});

	test("half-fold anchors the rail to the top pane (no crease straddle)", () => {
		const half = ruleBody(FOLD + CSS, '[data-harmony-fold="half"] .sh-side-rail .sh-tabbar');
		expect(half).toContain("var(--safe-top");
		expect(half).toContain("transform: none");
	});

	test("HarmonyOS still renders no web bar at any tier", () => {
		expect(TABBAR).toContain("if (isHarmonyShell()) return null;");
	});
});

describe("fold-posture selectors hang off the html ancestor", () => {
	test("the posture attribute is published on <html>, so .sh-app never carries it", () => {
		// app.tsx writes dataset.harmonyFold on document.documentElement; the
		// previous `.sh-app[data-harmony-fold=…]` selectors could never match
		// and the whole sheet was dead. Guard the ancestor form.
		expect(FOLD).not.toContain('.sh-app[data-harmony-fold="half"] {');
		expect(FOLD).toContain('[data-harmony-fold="half"] .sh-app');
		expect(FOLD).toContain('[data-harmony-fold="half"][data-harmony-crease="vertical"] .sh-app');
	});
});
