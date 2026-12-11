import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The getting-started card is a shared glass pane, not a bespoke surface.
 *
 * It sits inside the sidebar card, so its material has to read as the same
 * glass one step down; it used to paint its own hairline + 6% wash, which in a
 * stack of glass surfaces read as an unrelated second material. The progress
 * track is the other half of the contract: at 0 % it must not look like a
 * divider under the header.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

const CARD = "apps/desktop/src/components/GettingStartedCard.tsx";
const PANEL_CSS = "apps/desktop/src/styles/gui-side-panel.css";
const GLASS_CSS = "apps/desktop/src/styles/gui-glass.css";

describe("getting-started card", () => {
	test("mounts the shared liquid-glass material", () => {
		const src = read(CARD);
		expect(src).toContain('className="gui-getting-started gui-liquid-glass"');
	});

	test("keeps its own material rules out of the glass sheet", () => {
		const glass = read(GLASS_CSS);
		// `.gui-getting-started` is named by the shared L1 group and by the
		// contrast block, which is expected. What must not survive is a rule of
		// its own painting a second fill or a second shadow under the pane's.
		expect(glass).not.toContain(".gui-getting-started-progress {");
		const lines = glass.split("\n");
		const index = lines.indexOf(".gui-getting-started {");
		// -1: it is never the sole selector of a rule. Otherwise its previous
		// non-empty line would end with a comma, marking a shared group.
		if (index >= 0) {
			const previous = lines
				.slice(0, index)
				.reverse()
				.find(line => line.trim() !== "");
			expect(previous?.trim().endsWith(","), "a standalone card rule is back").toBe(true);
		}
	});

	test("a nested pane carries no outer lift of its own", () => {
		const css = read(PANEL_CSS);
		const rule = css.match(/\.gui-getting-started \{([^}]*)\}/)?.[1] ?? "";
		expect(rule, ".gui-getting-started rule missing").not.toBe("");
		expect(rule).toContain("box-shadow: none;");
		// A tighter blur than the app-level token: this pane is 10px from the
		// card behind it, not floating over the desktop.
		expect(rule).toContain("--gui-liquid-glass-blur:");
	});

	test("the progress track is quiet at zero and a meter otherwise", () => {
		const css = read(PANEL_CSS);
		expect(css).toContain('.gui-getting-started-progress[data-empty="true"]');
		expect(read(CARD)).toContain('data-empty={doneCount === 0 ? "true" : undefined}');
	});

	test("a finished row recedes and loses its affordance", () => {
		const css = read(PANEL_CSS);
		expect(css).toContain(".gui-getting-started-row--done {");
		// The trailing affordance is rendered only for pending rows: a chevron,
		// or on the next row the named "Try it" pill instead.
		const src = read(CARD);
		expect(src).toContain("{done ? null : isNext ? (");
		expect(src).toContain("gui-getting-started-row-try");
		expect(src).toContain('<Icon name="arrow-right-s"');
	});

	test("the overflow menu is the shared popup, never a downward dropdown", () => {
		// Regression: the card docks at the bottom of an overflow:hidden
		// sidebar, and the old hand-rolled menu opened downward from the ⋯ —
		// the sidebar clipped it (first item half-visible under the card).
		// MenuPopup portals to the root and flips up when space runs out below.
		const src = read(CARD);
		expect(src).toContain('import { MenuPopup } from "./MenuPopup";');
		expect(src).toContain("anchor={moreRef.current}");
		expect(src).toContain('align="right"');
		const css = read(PANEL_CSS);
		const rule = css.match(/\.gui-getting-started-menu \{([^}]*)\}/)?.[1] ?? "";
		expect(rule, ".gui-getting-started-menu rule missing").not.toBe("");
		// The shared shell owns position/z-index/face; this class only sizes it.
		expect(rule).not.toContain("position:");
		expect(rule).not.toContain("top:");
	});

	test("the first pending row is the emphasised next step", () => {
		const css = read(PANEL_CSS);
		expect(css).toContain(".gui-getting-started-item--next {");
		expect(css).toContain(".gui-getting-started-row-blurb {");
		const src = read(CARD);
		expect(src).toContain("gui-getting-started-item--next");
		// The blurb renders only on that row, and every step declares one.
		expect(src).toContain('{isNext && <span className="gui-getting-started-row-blurb">');
		expect(src).toContain("gettingStartedAppearanceBlurb");
	});

	test("the done circle is a toggle that does not navigate", () => {
		const src = read(CARD);
		expect(src).toContain('className="gui-getting-started-check"');
		expect(src).toContain("aria-pressed={done}");
		expect(src).toContain("onClick={() => toggleDone(step.id)}");
	});
});
