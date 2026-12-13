import { describe, expect, it } from "bun:test";
import { parseHexRgb } from "@musepi/client-core/src/vendor/thinking-orbs/engine/tint";

describe("orb ink tint", () => {
	it("parses three- and six-digit hex inks", () => {
		expect(parseHexRgb("#ef4444")).toEqual([239, 68, 68]);
		expect(parseHexRgb("2563eb")).toEqual([37, 99, 235]);
		expect(parseHexRgb("#0ea")).toEqual([0, 238, 170]);
		expect(parseHexRgb("not-a-color") === null).toBe(true);
	});
});
