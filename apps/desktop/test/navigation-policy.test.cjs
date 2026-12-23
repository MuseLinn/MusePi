const { describe, expect, test } = require("bun:test");
const { isAppLocalNavigation, isExternalHttpUrl } = require("../electron/navigation-policy.cjs");

describe("main-window navigation policy", () => {
	test("treats only exact loopback hosts as in-window navigation", () => {
		expect(isAppLocalNavigation("http://127.0.0.1:5173/")).toBe(true);
		expect(isAppLocalNavigation("http://localhost:8300/index.html")).toBe(true);
		expect(isAppLocalNavigation("file:///tmp/index.html")).toBe(true);
		expect(isAppLocalNavigation("http://localhost.evil.example/steal")).toBe(false);
		expect(isAppLocalNavigation("http://127.0.0.1.attacker.example/")).toBe(false);
		expect(isAppLocalNavigation("https://example.com/")).toBe(false);
	});

	test("openExternal requires an http(s) URL with a scheme separator", () => {
		expect(isExternalHttpUrl("https://example.com/x")).toBe(true);
		expect(isExternalHttpUrl("javascript:alert(1)")).toBe(false);
		expect(isExternalHttpUrl("file:///tmp/x")).toBe(false);
	});
});
