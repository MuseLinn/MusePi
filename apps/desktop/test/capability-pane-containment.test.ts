import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The capability pane must not trap `position: fixed` descendants.
 *
 * `.gui-capability-pane--on` used to fill its entrance animation
 * (`both`), pinning `transform: translateY(0)` on the pane forever. A
 * non-`none` transform is a containing block for fixed descendants, so
 * the collection sheet's `position: fixed; inset: 0` covered the tall
 * pane inside the page scroller instead of the viewport — it centred
 * against the full scroll height and scrolled away with the list. The
 * sheet now portals, but the pane keeps the same no-fill contract as
 * `.gui-view-enter` so the next fixed layer inside a pane is not trapped
 * the same way.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const WORKSPACE_CSS = path.join(REPO_ROOT, "apps/desktop/src/styles/gui-workspace.css");

function ruleBody(css: string, selector: string): string | undefined {
	const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
	for (const match of source.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
		const selectors = (match[1] ?? "")
			.split(",")
			.map(part => part.trim())
			.filter(Boolean);
		if (selectors.includes(selector)) return match[2];
	}
	return undefined;
}

describe("capability pane entrance and fixed containing blocks", () => {
	const css = fs.readFileSync(WORKSPACE_CSS, "utf8");

	test("the pane entrance carries no fill mode", () => {
		const body = ruleBody(css, ".gui-capability-pane--on");
		expect(body === undefined).toBe(false);
		expect(body).toContain("animation: gui-capability-pane-in");
		expect(body).not.toContain("both");
		expect(body).not.toContain("forwards");
	});

	test("the entrance keyframes end at transform: none, not a 0px matrix", () => {
		const start = css.indexOf("@keyframes gui-capability-pane-in");
		expect(start).toBeGreaterThan(-1);
		const segment = css.slice(start, start + 400);
		expect(segment).toContain("transform: none");
		expect(segment).not.toContain("translateY(0)");
	});
});
