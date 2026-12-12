import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The phone connect screen is a flat page, deliberately.
 *
 * This file used to pin the opposite: a glass card surface, after a
 * height-fix flattening (padding 0 / transparent / no border) shipped by
 * accident and left three loose pills on the wallpaper. The product
 * direction changed with the entry-flow rework: the connect screen is no
 * longer a first-run dialog but a permanent management page, laid out like
 * the HarmonyOS native page — full-bleed column, list rows, no floating
 * panel. Flattening is now the design; what must NOT regress is the part
 * the accident actually broke: real padding (safe areas + tab bar + IME
 * owned by the column) and exactly one scroll owner (the page, not a
 * card-inside-a-scroller). These pin the new contract.
 */

const CSS = fs.readFileSync(path.resolve(import.meta.dir, "../src/components/shell/shell.css"), "utf8");
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every `@media (max-width: 640px)` block, brace-matched.
 *
 * There are several in this sheet (the composer preview, the header, the
 * connect screen …), so taking the first `indexOf` finds the wrong one and
 * every assertion then silently reads an empty rule. The connect screen's own
 * block is the one that mentions `.sh-connect-card`. */
function phoneBlocks(css: string): string[] {
	const blocks: string[] = [];
	const opener = "@media (max-width: 640px)";
	let from = 0;
	for (;;) {
		const at = css.indexOf(opener, from);
		if (at === -1) break;
		const open = css.indexOf("{", at);
		if (open === -1) break;
		let depth = 0;
		let i = open;
		for (; i < css.length; i++) {
			if (css[i] === "{") depth++;
			else if (css[i] === "}") {
				depth--;
				if (depth === 0) break;
			}
		}
		blocks.push(css.slice(open, i + 1));
		from = i + 1;
	}
	return blocks;
}

/** The phone block that owns the connect card. */
function connectPhoneBlock(css: string): string {
	const block = phoneBlocks(css).find(b => b.includes(".sh-connect-card"));
	expect(block).toBeDefined();
	return block!;
}

describe("the phone connect page is flat by design, with real padding", () => {
	const css = stripComments(CSS);

	test("the flat surface is deliberate and the padding carries the safe areas", () => {
		const block = connectPhoneBlock(css);
		const rule = /\.sh-connect-card\s*\{([^}]*)\}/.exec(block)?.[1];
		expect(rule).toBeDefined();
		const body = rule!;
		// Flat by design (see header): no glass panel, no radius, no shadow.
		expect(body).toMatch(/background:\s*transparent/);
		expect(body).toMatch(/box-shadow:\s*none/);
		// But the padding is a real, safe-area-aware value — the accident this
		// file originally caught was padding: 0, entries floating edge-to-edge
		// inside an invisible box. The column owns safe-top, safe-bottom, the
		// IME inset and the floating tab bar space.
		expect(body).toMatch(/var\(--safe-top/);
		expect(body).toMatch(/var\(--safe-bottom/);
		expect(body).toMatch(/var\(--sh-tabbar-space/);
		expect(body).not.toMatch(/padding:\s*0\s*;/);
	});

	test("scroll lives on the page, not inside the card", () => {
		// The old card scrolled internally under a page scroller. The flat
		// page scrolls as one column; the card must not re-impose a height
		// ceiling or its own overflow (the folded-viewport trap returns as
		// content clipped between two scrollers).
		const block = connectPhoneBlock(css);
		const body = /\.sh-connect-card\s*\{([^}]*)\}/.exec(block)?.[1] ?? "";
		expect(body).toMatch(/overflow:\s*visible/);
		expect(body).toMatch(/max-height:\s*none/);
	});

	test("the column is full-bleed, not a centred card", () => {
		const block = connectPhoneBlock(css);
		const body = /\.sh-connect-card\s*\{([^}]*)\}/.exec(block)?.[1] ?? "";
		expect(body).toMatch(/max-width:\s*none/);
		expect(body).toMatch(/margin:\s*0\s*;/);
	});

	test("the headline spans the card instead of a stale 340px", () => {
		// The card's inner width at 412px is 355px. A 340px ceiling made the
		// headline stop short of the entries under it while sharing their left
		// edge, so the column read as ragged.
		const block = connectPhoneBlock(css);
		const body = /\.sh-connect-hero h1\s*\{([^}]*)\}/.exec(block)?.[1] ?? "";
		expect(body).not.toMatch(/max-width:\s*340px/);
		expect(body).toMatch(/max-width:\s*100%/);
	});
});
