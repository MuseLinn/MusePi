import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The phone connect screen keeps its card surface.
 *
 * The folded-Pura-X-Max height fix (459x672 — the card must not outgrow the
 * viewport) shipped with five surface resets alongside it: `padding: 0`,
 * `background: transparent`, `border: 0`, `box-shadow: none`,
 * `backdrop-filter: none`. The height rule was right; the flattening travelled
 * with it to every phone. Measured at 412x915: computed padding 0px, fill
 * transparent, no border — the dot-matrix page showed straight through the
 * panel, and the three entries read as three loose pills on the wallpaper.
 *
 * A still frame made it easy to miss because nothing overflowed and every
 * control was still reachable. These pin what the eye skipped.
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

describe("the phone connect card is still a surface", () => {
	const css = stripComments(CSS);

	test("the phone block does not flatten the card", () => {
		const block = connectPhoneBlock(css);
		// Find the `.sh-connect-card` rule inside the phone block.
		const rule = /\.sh-connect-card\s*\{([^}]*)\}/.exec(block)?.[1];
		expect(rule).toBeDefined();
		const body = rule!;
		// The three that removed the material outright.
		expect(body).not.toMatch(/background:\s*transparent/);
		expect(body).not.toMatch(/border:\s*0\s*;/);
		expect(body).not.toMatch(/box-shadow:\s*none/);
		// And padding must be a real value, not the 0 that made the entries
		// float edge-to-edge inside an invisible box.
		expect(body).toMatch(/padding:\s*\d+px/);
	});

	test("height is still bounded, which is what that block is for", () => {
		// Removing the flattening must not remove the fix it shipped with: a
		// tall pair-code form has to scroll inside the card, not push the page.
		const block = connectPhoneBlock(css);
		const body = /\.sh-connect-card\s*\{([^}]*)\}/.exec(block)?.[1] ?? "";
		expect(body).toMatch(/max-height:\s*100%/);
		expect(body).toMatch(/overflow-y:\s*(auto|overlay)/);
	});

	test("the card sizes to its content so the host can centre it", () => {
		// `.sh-connect` centres with `place-items: safe center`. A card that
		// fills the row leaves no free space, so centring silently did nothing:
		// measured card top y=215 in a 915px viewport, i.e. ~194px of dead page
		// above and ~270px below.
		const block = connectPhoneBlock(css);
		const body = /\.sh-connect-card\s*\{([^}]*)\}/.exec(block)?.[1] ?? "";
		expect(body).toMatch(/height:\s*fit-content/);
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
