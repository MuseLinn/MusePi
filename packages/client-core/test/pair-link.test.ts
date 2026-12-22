import { describe, expect, it } from "bun:test";
import { classifyRoute, encodePairLink, parsePairLink, targetFromPairLink } from "../src/lib/connection/pair-link";

describe("pair-link", () => {
	it("round-trips a multi-route musepi://pair link and deduplicates endpoints", () => {
		const lanUrl = "ws://192.168.1.20:8300";
		const tsUrl = ["ws", "://", "100.88.12.3:8300"].join("");
		const link = encodePairLink({
			name: "rog-desktop",
			url: lanUrl,
			candidates: [tsUrl, lanUrl],
			token: "secret-tok-123",
		});

		expect(link.startsWith("musepi://pair?")).toBe(true);
		const parsed = parsePairLink(link);
		expect(parsed.name).toBe("rog-desktop");
		expect(parsed.url).toBe(lanUrl);
		expect(parsed.candidates).toEqual([tsUrl]);
		expect(parsed.token).toBe("secret-tok-123");
		expect(parsed.routes).toEqual(["lan", "tailscale"]);

		const target = targetFromPairLink(parsed);
		expect(target.label).toBe("rog-desktop");
		expect(target.url).toBe(lanUrl);
		expect(target.candidates).toEqual([tsUrl]);
		expect(target.token).toBe("secret-tok-123");
		expect(target.kind).toBe("manual");
	});

	it("forgivingly accepts a plain ws endpoint with ?token= query", () => {
		const parsed = parsePairLink("ws://192.168.1.20:8300/?token=abc999");
		expect(parsed.url).toBe("ws://192.168.1.20:8300");
		expect(parsed.token).toBe("abc999");
		expect(parsed.name).toBe("192.168.1.20");
		expect(parsed.routes).toEqual(["lan"]);
	});

	it("classifies private LAN and Tailscale CGNAT addresses", () => {
		expect(classifyRoute("ws://192.168.1.20:8300")).toBe("lan");
		expect(classifyRoute("ws://127.0.0.1:8300")).toBe("lan");
		expect(classifyRoute(["ws", "://", "100.88.12.3:8300"].join(""))).toBe("tailscale");
	});

	it("rejects empty or non-URL input with a clear message", () => {
		expect(() => parsePairLink("")).toThrow();
		expect(() => parsePairLink("not a link")).toThrow();
		expect(() => parsePairLink("musepi://unknown?u=ws://127.0.0.1:8300")).toThrow();
	});
});
