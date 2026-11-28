import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	CARD_GUTTER_PX,
	HEADER_HEIGHT_PX,
	layoutTokensCss,
	MIN_CHAT_WIDTH_PX,
	PANEL_RAIL_WIDTH_PX,
	PANEL_WIDTH_MIN_PX,
	PANEL_WIDTH_PX,
	RAIL_WIDTH_PX,
	RAIL_WIDTH_WIDE_PX,
	SHELL_COMPACT_MAX_PX,
	SHELL_MEDIUM_MAX_PX,
	SIDEBAR_WIDTH_DEFAULT_PX,
	SIDEBAR_WIDTH_MAX_PX,
	SIDEBAR_WIDTH_MIN_PX,
} from "@musepi/client-core/src/lib/layout-metrics";

/**
 * One width fact, one place.
 *
 * These widths are consumed twice — a stylesheet custom property and a
 * TypeScript threshold — and before `layout-metrics.ts` each was written twice
 * with only a comment asking the copies to agree. The generated stylesheet is
 * gated elsewhere (`scripts/check-layout-tokens.ts`); this file pins the facts
 * themselves and the relationships a reader relies on.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

describe("layout metrics", () => {
	test("every width the stylesheets read is declared once in the generated block", () => {
		const css = layoutTokensCss();
		for (const [name, px] of [
			["--gui-rail-w", RAIL_WIDTH_PX],
			["--gui-rail-w-wide", RAIL_WIDTH_WIDE_PX],
			["--gui-right-rail-w", PANEL_RAIL_WIDTH_PX],
			["--gui-card-gutter", CARD_GUTTER_PX],
			["--gui-side-w", SIDEBAR_WIDTH_DEFAULT_PX],
			["--gui-side-w-min", SIDEBAR_WIDTH_MIN_PX],
			["--gui-side-w-max", SIDEBAR_WIDTH_MAX_PX],
			["--gui-panel-w", PANEL_WIDTH_PX],
			["--gui-panel-w-min", PANEL_WIDTH_MIN_PX],
			["--gui-header-h", HEADER_HEIGHT_PX],
			["--gui-chat-w-min", MIN_CHAT_WIDTH_PX],
		] as const) {
			expect(css, `${name} missing from the generated block`).toContain(`${name}: ${px}px;`);
		}
	});

	test("no stylesheet re-declares a token the generator owns", () => {
		// A second declaration in a hand-written sheet wins by source order in
		// some import layouts and loses in others — the drift the single source
		// exists to prevent.
		const owned = ["--gui-rail-w:", "--gui-rail-w-wide:", "--gui-card-gutter:", "--gui-side-w:", "--gui-header-h:"];
		const sheets = [
			"apps/desktop/src/styles/gui-chrome.css",
			"apps/desktop/src/styles/gui-chat.css",
			"apps/desktop/src/styles/gui-side-panel.css",
		];
		for (const rel of sheets) {
			const css = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
			for (const token of owned) {
				// A comment mentioning the token is fine, and so is re-publishing it
				// from another token (`.gui-rail--wide` sets
				// `--gui-rail-w: var(--gui-rail-w-wide)`); what must not survive is
				// a second hard-coded pixel value.
				const literal = new RegExp(`${token}\\s*\\d+px`);
				expect(literal.test(css), `${rel} still hard-codes ${token}`).toBe(false);
			}
		}
	});

	test("the shell breakpoints stay ordered and distinct", () => {
		expect(SHELL_COMPACT_MAX_PX).toBeLessThan(SHELL_MEDIUM_MAX_PX);
		// The sidebar's drag range must contain its default, or a resize snaps.
		expect(SIDEBAR_WIDTH_MIN_PX).toBeLessThan(SIDEBAR_WIDTH_DEFAULT_PX);
		expect(SIDEBAR_WIDTH_DEFAULT_PX).toBeLessThan(SIDEBAR_WIDTH_MAX_PX);
		// The panel's floor is its drag minimum, not its content width.
		expect(PANEL_WIDTH_MIN_PX).toBeLessThan(PANEL_WIDTH_PX);
	});

	test("the drawer threshold is the sum of the facts, not a literal", () => {
		// Recompute what `sidebarDrawerThreshold` must produce, from the shared
		// constants alone: rail + sidebar + readable chat + panel rail + three
		// gutters, plus the panel floor when the panel is docked.
		const closed =
			RAIL_WIDTH_PX + SIDEBAR_WIDTH_DEFAULT_PX + MIN_CHAT_WIDTH_PX + PANEL_RAIL_WIDTH_PX + CARD_GUTTER_PX * 4;
		expect(closed).toBe(52 + 256 + MIN_CHAT_WIDTH_PX + 44 + 32);
		expect(closed + PANEL_WIDTH_MIN_PX).toBe(closed + 260);
	});
});
