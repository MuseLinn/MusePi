import { describe, expect, test } from "bun:test";
import { cjkRatio } from "./check-translation-language";

/**
 * The gate exists because `verify-translation-pairing` compares hashes: a pair whose
 * English side is a copy of the Chinese body is perfectly "consistent" and every existing
 * check stays green. Three documents shipped that way.
 */
describe("translation language sanity", () => {
	test("counts CJK ideographs as a share of the document", () => {
		expect(cjkRatio("all english words here")).toBe(0);
		expect(cjkRatio("全部中文内容")).toBe(1);
	});

	test("an English doc with a few Chinese examples stays under the threshold", () => {
		// Clean pairs measured at or below 1%; the ceiling is 5%.
		const body = `${"The shell owns its widths. ".repeat(200)}宽度`;
		expect(cjkRatio(body)).toBeLessThan(0.05);
	});

	test("a copied Chinese body is caught", () => {
		const body = "# 命名\n\n这份文档说明命名约定。\n" + "每个控件只能有一个名字。\n".repeat(50);
		expect(cjkRatio(body)).toBeGreaterThan(0.05);
	});

	test("an empty document has no ratio rather than dividing by zero", () => {
		expect(cjkRatio("")).toBe(0);
	});
});
