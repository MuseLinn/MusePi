import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseMorphRectJson } from "../src/lib/capacitor";
import { seedMorphRect, sessionTitleMorphId, takeMorphRect } from "../src/lib/scene-morph";

const ROOT = join(import.meta.dir, "../../..");
const INDEX_ETS = readFileSync(join(ROOT, "apps/harmony/entry/src/main/ets/pages/Index.ets"), "utf8");
const HEADER_BAR = readFileSync(join(import.meta.dir, "../src/components/shell/HeaderBar.tsx"), "utf8");
const MOBILE_CSS = readFileSync(join(import.meta.dir, "../src/styles/mobile.css"), "utf8");

function loadFormatMorphRectJson(): (gx: number, gy: number, w: number, h: number, webOffsetX: number) => string {
	const start = INDEX_ETS.indexOf("function formatMorphRectJson(");
	const end = INDEX_ETS.indexOf("/**\n * One section of the session list.", start);
	expect(start).toBeGreaterThan(-1);
	expect(end).toBeGreaterThan(start);
	const js = new Bun.Transpiler({ loader: "ts" }).transformSync(INDEX_ETS.slice(start, end));
	return new Function(`${js}\nreturn formatMorphRectJson;`)() as (
		gx: number,
		gy: number,
		w: number,
		h: number,
		webOffsetX: number,
	) => string;
}

const formatMorphRectJson = loadFormatMorphRectJson();

describe("bridged FLIP rect cache and parsing", () => {
	test("seedMorphRect stores valid rects and rejects degenerate or non-finite inputs", () => {
		const id = sessionTitleMorphId("sess-1");
		seedMorphRect(id, { left: 16, top: 240, width: 280, height: 52 });
		expect(takeMorphRect(id)).toEqual({ left: 16, top: 240, width: 280, height: 52 });
		// Consuming clears the cache.
		expect(takeMorphRect(id) === null).toBe(true);

		seedMorphRect(id, { left: 0, top: 0, width: 0, height: 44 });
		expect(takeMorphRect(id) === null).toBe(true);
		seedMorphRect(id, { left: Number.NaN, top: 0, width: 100, height: 44 });
		expect(takeMorphRect(id) === null).toBe(true);
		seedMorphRect("   ", { left: 10, top: 20, width: 100, height: 44 });
		expect(takeMorphRect("   ") === null).toBe(true);
	});

	test("parseMorphRectJson validates JSON payload safely", () => {
		expect(parseMorphRectJson('{"left":12.5,"top":180,"width":220,"height":48}')).toEqual({
			left: 12.5,
			top: 180,
			width: 220,
			height: 48,
		});
		expect(parseMorphRectJson(undefined)).toBeUndefined();
		expect(parseMorphRectJson("")).toBeUndefined();
		expect(parseMorphRectJson("{not-json")).toBeUndefined();
		expect(parseMorphRectJson('{"left":0,"top":0,"width":-10,"height":40}')).toBeUndefined();
		expect(parseMorphRectJson('{"left":0,"top":0,"width":"100","height":40}')).toBeUndefined();
	});

	test("HarmonyOS formatMorphRectJson subtracts webOffsetX and rejects invalid bounds", () => {
		const json = formatMorphRectJson(280.44, 144.26, 200.12, 56.78, 220);
		expect(parseMorphRectJson(json)).toEqual({
			left: 60.4,
			top: 144.3,
			width: 200.1,
			height: 56.8,
		});
		expect(formatMorphRectJson(0, 0, 0, 40, 0)).toBe("");
		expect(formatMorphRectJson(Number.NaN, 0, 100, 40, 0)).toBe("");
	});
});

describe("bridged FLIP and single-layer backdrop blur contracts", () => {
	test("HeaderBar seeds originRect before selecting the picked session", () => {
		const seedIdx = HEADER_BAR.indexOf("seedMorphRect(sessionTitleMorphId(detail.id), detail.originRect)");
		const selectIdx = HEADER_BAR.indexOf("onSelectSession(detail.id)");
		expect(seedIdx).toBeGreaterThan(-1);
		expect(selectIdx).toBeGreaterThan(seedIdx);
	});

	test("HarmonyOS pushes clickAreaRectJson on pick and mirrors native modal open state", () => {
		expect(INDEX_ETS).toContain("private clickAreaRectJson(event: ClickEvent): string");
		expect(INDEX_ETS).toContain("this.pushSessionAction('pick', row.id, this.clickAreaRectJson(event));");
		expect(INDEX_ETS).toContain("this.sessionAction('pick', row.id, this.clickAreaRectJson(event));");
		expect(INDEX_ETS).toContain("@Monitor('sessionSheetOpen', 'sheetVisible', 'modelSheetOpen')");
		expect(INDEX_ETS).toContain("window.__musepiNativeModal");
		expect(MOBILE_CSS).toContain('html[data-native-modal-open="true"]');
		expect(MOBILE_CSS).toContain("backdrop-filter: none;");
	});
});
