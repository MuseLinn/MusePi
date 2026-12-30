import { describe, expect, it } from "bun:test";
import { resolveActiveTargetId } from "@musepi/client-core/src/lib/connection/target-store";
import { localTarget } from "@musepi/client-core/src/lib/connection/targets";
import { buildCandidateUrls } from "@musepi/client-core/src/lib/remote-hosts";
import {
	bindGatewayLocalTarget,
	clearHashToken,
	extractHashToken,
	isRemoteWebBrowser,
	logoutWebGateway,
	probeWebGateway,
	resolveGatewayActiveTargetId,
	sameOriginWsUrl,
} from "../src/lib/web-gateway";

describe("web-gateway helpers", () => {
	it("maps HTTP(S) origins to same-origin WS(S) URLs", () => {
		expect(sameOriginWsUrl("/ws", { protocol: "https:", host: "my-mac.tailnet.ts.net" })).toBe(
			"wss://my-mac.tailnet.ts.net/ws",
		);
		expect(sameOriginWsUrl("ws", { protocol: "http:", host: "127.0.0.1:8321" })).toBe("ws://127.0.0.1:8321/ws");
	});

	it("extracts and clears #token= from URL hash without dropping sibling params", () => {
		expect(extractHashToken("#token=abc123")).toBe("abc123");
		expect(extractHashToken("#view=chat&token=xyz789")).toBe("xyz789");
		expect(extractHashToken("#view=chat")).toBeNull();
		expect(extractHashToken("")).toBeNull();

		const replaced: string[] = [];
		const fakeWin = {
			location: { pathname: "/", search: "?a=1", hash: "#view=chat&token=secret" },
			history: {
				replaceState: (_data: unknown, _unused: string, url: string) => {
					replaced.push(url);
				},
			},
		} as unknown as Pick<Window, "location" | "history">;
		clearHashToken(fakeWin);
		expect(replaced).toEqual(["/?a=1#view=chat"]);
	});

	it("returns null on Vite dev server / missing /__daemon.json responses", async () => {
		const loc = { protocol: "http:", host: "127.0.0.1:5173", hash: "" };
		const notFound = await probeWebGateway({
			loc,
			fetchImpl: async () => new Response("nope", { status: 404 }),
		});
		expect(notFound).toBeNull();

		const spaHtml = await probeWebGateway({
			loc,
			fetchImpl: async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } }),
		});
		expect(spaHtml).toBeNull();
	});

	it("exchanges #token= for session cookie, clears hash, and reports authenticated status", async () => {
		const calls: string[] = [];
		let cleared = false;
		const loc = { protocol: "https:", host: "my-mac.tailnet.ts.net", hash: "#token=boot-secret" };
		const result = await probeWebGateway({
			loc,
			onClearHash: () => {
				cleared = true;
			},
			fetchImpl: async (input, init) => {
				const url = String(input);
				calls.push(`${init?.method ?? "GET"} ${url}`);
				if (url === "/__daemon.json") {
					return new Response(JSON.stringify({ surface: "desktop", wsPath: "/ws", authRequired: true }), {
						headers: { "content-type": "application/json" },
					});
				}
				if (url === "/__auth/login") {
					expect(JSON.parse(String(init?.body))).toEqual({ token: "boot-secret" });
					return new Response(JSON.stringify({ ok: true }), {
						headers: { "content-type": "application/json" },
					});
				}
				if (url === "/__auth/status") {
					return new Response(JSON.stringify({ authenticated: true, authRequired: true }), {
						headers: { "content-type": "application/json" },
					});
				}
				return new Response(null, { status: 404 });
			},
		});
		expect(cleared).toBe(true);
		expect(calls).toEqual(["GET /__daemon.json", "POST /__auth/login", "GET /__auth/status"]);
		expect(result).toEqual({
			wsUrl: "wss://my-mac.tailnet.ts.net/ws",
			authRequired: true,
			authenticated: true,
			surface: "desktop",
		});
	});

	it("treats a loopback desktop gateway without auth as an owner session", async () => {
		const result = await probeWebGateway({
			loc: { protocol: "http:", host: "127.0.0.1:8321", hash: "" },
			fetchImpl: async input => {
				const url = String(input);
				if (url === "/__daemon.json") {
					return new Response(JSON.stringify({ surface: "desktop", wsPath: "/ws", authRequired: false }), {
						headers: { "content-type": "application/json" },
					});
				}
				return new Response(null, { status: 404 });
			},
		});
		expect(result).toEqual({
			wsUrl: "ws://127.0.0.1:8321/ws",
			authRequired: false,
			authenticated: true,
			surface: "desktop",
			scope: "owner",
		});
	});

	it("records viewer scope from /__auth/status", async () => {
		const result = await probeWebGateway({
			loc: { protocol: "https:", host: "my-mac.tailnet.ts.net", hash: "" },
			fetchImpl: async input => {
				const url = String(input);
				if (url === "/__daemon.json") {
					return new Response(JSON.stringify({ surface: "desktop", wsPath: "/ws", authRequired: true }), {
						headers: { "content-type": "application/json" },
					});
				}
				return new Response(JSON.stringify({ authenticated: true, authRequired: true, scope: "viewer" }), {
					headers: { "content-type": "application/json" },
				});
			},
		});
		expect(result).toEqual({
			wsUrl: "wss://my-mac.tailnet.ts.net/ws",
			authRequired: true,
			authenticated: true,
			surface: "desktop",
			scope: "viewer",
		});
	});

	it("reports unauthenticated when auth is required and no session cookie exists", async () => {
		const result = await probeWebGateway({
			loc: { protocol: "https:", host: "my-mac.tailnet.ts.net", hash: "" },
			fetchImpl: async input => {
				const url = String(input);
				if (url === "/__daemon.json") {
					return new Response(JSON.stringify({ surface: "desktop", wsPath: "/ws", authRequired: true }), {
						headers: { "content-type": "application/json" },
					});
				}
				return new Response(JSON.stringify({ authenticated: false, authRequired: true }), {
					headers: { "content-type": "application/json" },
				});
			},
		});
		expect(result).toEqual({
			wsUrl: "wss://my-mac.tailnet.ts.net/ws",
			authRequired: true,
			authenticated: false,
			surface: "desktop",
		});
	});

	it("posts to /__auth/logout and swallows network failures gracefully", async () => {
		const calls: string[] = [];
		await logoutWebGateway(async (input, init) => {
			calls.push(`${init?.method ?? "GET"} ${String(input)}`);
			return new Response(JSON.stringify({ ok: true }));
		});
		expect(calls).toEqual(["POST /__auth/logout"]);

		await logoutWebGateway(async () => {
			throw new Error("offline");
		});
	});

	it("binds the local row to same-origin /ws so the browser never dials :8300", () => {
		const stored = localTarget(8300);
		const gatewayUrl = "ws://127.0.0.1:18765/ws";
		expect(resolveActiveTargetId([stored], gatewayUrl, null)).toBeNull();
		expect(buildCandidateUrls(stored)).toEqual(["ws://127.0.0.1:8300"]);

		const bound = bindGatewayLocalTarget(stored, gatewayUrl);
		expect(bound.url).toBe(gatewayUrl);
		expect(bound.candidates).toBeUndefined();
		expect(buildCandidateUrls(bound)).toEqual([gatewayUrl]);
		expect(resolveGatewayActiveTargetId([stored], gatewayUrl, null, gatewayUrl)).toBe("local");
		expect(resolveGatewayActiveTargetId([stored], stored.url, null, gatewayUrl)).toBe("local");
		expect(bindGatewayLocalTarget({ ...stored, id: "ssh-1", kind: "ssh" }, gatewayUrl).url).toBe(stored.url);
	});

	it("detects plain HTTP(S) browsers separately from file:// and Electron shells", () => {
		expect(isRemoteWebBrowser({ protocol: "https:" })).toBe(true);
		expect(isRemoteWebBrowser({ protocol: "http:" })).toBe(true);
		expect(isRemoteWebBrowser({ protocol: "file:" })).toBe(false);
		expect(isRemoteWebBrowser({ protocol: "about:" })).toBe(false);
	});
});
