import { describe, expect, test } from "bun:test";
import { isAllowedLoopbackHostHeader, isAllowedLoopbackOrigin, isLoopbackHostname } from "./loopback-guard";

describe("loopback Host / Origin guard", () => {
	test("accepts loopback Host headers and rejects DNS-rebinding names", () => {
		expect(isAllowedLoopbackHostHeader("127.0.0.1:8300")).toBe(true);
		expect(isAllowedLoopbackHostHeader("localhost:5173")).toBe(true);
		expect(isAllowedLoopbackHostHeader("[::1]:8300")).toBe(true);
		expect(isAllowedLoopbackHostHeader("evil.example:8300")).toBe(false);
		expect(isAllowedLoopbackHostHeader("localhost.evil.example")).toBe(false);
		expect(isLoopbackHostname("localhost.evil.example")).toBe(false);
	});

	test("admits missing Origin and loopback browser Origins only", () => {
		expect(isAllowedLoopbackOrigin(undefined)).toBe(true);
		expect(isAllowedLoopbackOrigin("null")).toBe(true);
		expect(isAllowedLoopbackOrigin("file://")).toBe(true);
		expect(isAllowedLoopbackOrigin("http://127.0.0.1:5173")).toBe(true);
		expect(isAllowedLoopbackOrigin("https://evil.example")).toBe(false);
		expect(isAllowedLoopbackOrigin("http://localhost.evil.example")).toBe(false);
	});
});
