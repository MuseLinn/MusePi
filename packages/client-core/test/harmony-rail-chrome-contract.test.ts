import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract: the pushed chrome layout names what the shell paints.
 *
 * From `lg` up the shell paints a side rail and the page must reserve
 * NO bottom strip; below that the floating pill rides at the bottom
 * and the page reserves its measured height. One predicate
 * (`sideRailOn()`) drives the painted builders, the layout answer and
 * the push, so the three can never disagree. The reported rail gutter
 * is page-side (0): the shell's Row already starts the WebView past
 * the rail and the session column, so a window-space number (the old
 * `form.rail` session-column width) would pad twice.
 */
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");
const APP = readFileSync(join(import.meta.dir, "../src/app.tsx"), "utf8");

function methodOf(name: string): string {
	const start = INDEX.indexOf(`${name}():`);
	const decl = INDEX.indexOf(name, start);
	expect(decl, `${name} exists`).toBeGreaterThan(-1);
	const next = INDEX.indexOf("\n\tprivate ", decl + 1);
	const builder = INDEX.indexOf("\n\t@Builder", decl + 1);
	const ends = [next, builder].filter(end => end > decl);
	const end = ends.length > 0 ? Math.min(...ends) : decl + 2000;
	return INDEX.slice(decl, end);
}

describe("the shell reports the painted chrome", () => {
	test("chromeLayout follows the same predicate as the painted rail", () => {
		const body = methodOf("chromeLayout");
		expect(body).toContain("return this.sideRailOn() ? 'rail' : 'bottom';");
		expect(INDEX).not.toContain("return 'bottom';\n\t}\n\n\t/**");
	});

	test("the push reserves the bottom strip only below the rail", () => {
		const body = INDEX.slice(
			INDEX.indexOf("private pushChromeLayout"),
			INDEX.indexOf("private pushChromeLayout") + 1200,
		);
		expect(body).toContain("const layout = this.chromeLayout();");
		expect(body).toContain("const reserve = layout === 'rail' ? 0 : this.bottomChromeHeight();");
		expect(body).toContain("const rail = 0;");
	});

	test("the bridge answer and the push agree (getChromeLayout)", () => {
		expect(INDEX).toContain("getChromeLayout: (): string => this.chromeLayout()");
	});
});

describe("the page consumes the rail report honestly", () => {
	test("rail mode zeroes the bottom reserve and pads by the reported gutter", () => {
		expect(APP).toContain('root.style.setProperty("--harmony-rail", `${rail}px`);');
		expect(APP).toContain('layout === "rail" ? "0px" : `${reserve && reserve > 0 ? reserve : 96}px`');
	});

	test("the window form's column width never overwrites the gutter", () => {
		expect(APP).not.toContain('root.style.setProperty("--harmony-rail", `${form.rail}px`)');
	});
});
