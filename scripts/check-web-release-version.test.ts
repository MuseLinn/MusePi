import { describe, expect, test } from "bun:test";
import { staleFallbacks } from "./check-web-release-version";

const html = (...versions: string[]) => versions.map(v => `<span data-release-version>${v}</span>`).join("\n");

describe("staleFallbacks", () => {
	test("accepts matching stable placeholders", () => {
		expect(staleFallbacks(html("v0.8.2", "v0.8.2"), "0.8.2")).toEqual([]);
	});

	test("accepts matching numbered-beta placeholders whole", () => {
		expect(staleFallbacks(html("v0.8.2-beta.1", "v0.8.2-beta.1"), "0.8.2-beta.1")).toEqual([]);
	});

	test("flags a beta placeholder against a stable release", () => {
		expect(staleFallbacks(html("v0.8.2-beta.1"), "0.8.2")).toEqual(["v0.8.2-beta.1"]);
	});

	test("flags a stable placeholder against a beta release", () => {
		expect(staleFallbacks(html("v0.8.2"), "0.8.2-beta.1")).toEqual(["v0.8.2"]);
	});

	test("flags only the placeholders that drifted", () => {
		expect(staleFallbacks(html("v0.8.2", "v0.8.1"), "0.8.2")).toEqual(["v0.8.1"]);
	});
});
