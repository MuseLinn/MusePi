import { describe, expect, test } from "bun:test";
import { normalizeToolResult } from "../../../src/tools/execution/tool-result";

/**
 * A tool return is coerced into the standard result shape.
 *
 * This was inline in the extension wrapper, where a first-party tool depended on
 * the compatibility layer to have its return value understood. Now it is pipeline
 * code, so it must hold for every tool — including the shapes an extension is most
 * likely to get wrong.
 */
describe("normalizeToolResult", () => {
	test("turns a bare string into one text block", () => {
		expect(normalizeToolResult("done")).toEqual({
			content: [{ type: "text", text: "done" }],
			details: undefined,
		});
	});

	test("turns null into an empty text block rather than dropping it", () => {
		// A handler that returns nothing still produced an outcome; an empty string
		// keeps the row renderable instead of leaving the call with no result.
		expect(normalizeToolResult(null)).toEqual({
			content: [{ type: "text", text: "" }],
			details: undefined,
		});
	});

	test("stringifies an object that has no content array", () => {
		const result = normalizeToolResult({ ok: true });
		expect(result.content).toEqual([{ type: "text", text: "[object Object]" }]);
	});

	test("passes a well-formed result through untouched", () => {
		const wellFormed = { content: [{ type: "text" as const, text: "real" }], details: { n: 1 } };
		// Same object, not a copy: the caller may hold a reference to it.
		expect(normalizeToolResult(wellFormed)).toBe(wellFormed);
	});

	test("keeps an array-shaped content result", () => {
		const multi = { content: [{ type: "text" as const, text: "a" }] };
		expect(normalizeToolResult(multi)).toBe(multi);
	});
});
