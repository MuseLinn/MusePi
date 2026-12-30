import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { startArtifactServer } from "./artifact-server";
import { startDaemon } from "./server";
import { startDaemonWeb } from "./static-web";

const DESKTOP_DIST = path.resolve(import.meta.dir, "../../../../apps/desktop", "dist");
const SECRET = "gateway-test-secret-token-123456";

function extractCookiePair(setCookie: string | null): string {
	expect(setCookie).toBeTruthy();
	return (setCookie ?? "").split(";")[0] ?? "";
}

describe("desktop web gateway (single-origin HTTP + WS + cookie auth)", () => {
	it("serves desktop index and desktop asset MIME types without exposing token in /__daemon.json", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "musepi-gateway-dist-"));
		try {
			await writeFile(path.join(dir, "index.html"), "<!doctype html><html><body>desktop</body></html>");
			await writeFile(path.join(dir, "worker.wasm"), new Uint8Array([0x00, 0x61, 0x73, 0x6d]));
			await writeFile(path.join(dir, "pet.webp"), new Uint8Array([0x52, 0x49, 0x46, 0x46]));
			const handle = await startDaemonWeb({
				port: 0,
				distDir: dir,
				surface: "desktop",
				requireAuth: true,
				token: SECRET,
				ws: { onMessage: () => {}, onClose: () => {} },
			});
			try {
				const rootRes = await fetch(handle.url);
				expect(rootRes.status).toBe(200);
				expect(await rootRes.text()).toContain("desktop");

				const shellParamRes = await fetch(`${handle.url}?shell=1`);
				const shellHtml = await shellParamRes.text();
				expect(shellHtml).not.toContain("MusePiCompatHost");

				const wasmRes = await fetch(`${handle.url}worker.wasm`);
				expect(wasmRes.headers.get("content-type")).toBe("application/wasm");

				const webpRes = await fetch(`${handle.url}pet.webp`);
				expect(webpRes.headers.get("content-type")).toBe("image/webp");

				const cfgRes = await fetch(`${handle.url}__daemon.json`);
				expect(cfgRes.status).toBe(200);
				expect(cfgRes.headers.get("cache-control")).toBe("no-store");
				const cfg = (await cfgRes.json()) as Record<string, unknown>;
				expect(cfg.surface).toBe("desktop");
				expect(cfg.wsPath).toBe("/ws");
				expect(cfg.authRequired).toBe(true);
				expect("token" in cfg).toBe(false);
				expect("wsUrl" in cfg).toBe(false);
			} finally {
				await handle.close();
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("enforces login rate limiting, HttpOnly Secure cookie, logout, and auth on /ws, artifacts, and plugin routes", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "musepi-gateway-auth-"));
		const artifacts = startArtifactServer({ bind: false });
		try {
			await writeFile(path.join(dir, "index.html"), "<!doctype html><html><body>ok</body></html>");
			const handle = await startDaemonWeb({
				port: 0,
				distDir: dir,
				surface: "desktop",
				requireAuth: true,
				token: SECRET,
				ws: {
					onMessage: (conn, text) => {
						const req = JSON.parse(text) as { id: number; method: string };
						conn.send({ jsonrpc: "2.0", id: req.id, result: { pong: true, method: req.method } });
					},
					onClose: () => {},
				},
			});
			artifacts.setOrigin(handle.url);
			artifacts.publish("slot-gw.js", "export const ok = true;");
			handle.routes?.register({
				kind: "prefix",
				path: "/extensions/artifacts/",
				handler: request => artifacts.handle(request, { trustGatewayOrigin: true }),
			});
			handle.routes?.register({
				kind: "exact",
				path: "/api/test",
				handler: () => new Response("secret-data"),
			});

			try {
				// Unauthenticated probes fail with 401.
				expect((await fetch(`${handle.url}ws`)).status).toBe(401);
				expect((await fetch(`${handle.url}extensions/artifacts/slot-gw.js`)).status).toBe(401);
				expect((await fetch(`${handle.url}api/test`)).status).toBe(401);

				// Status starts false.
				const status0 = (await (await fetch(`${handle.url}__auth/status`)).json()) as {
					authenticated: boolean;
					authRequired: boolean;
				};
				expect(status0).toEqual({ authenticated: false, authRequired: true });

				// Cross-origin login is rejected.
				const xOriginLogin = await fetch(`${handle.url}__auth/login`, {
					method: "POST",
					headers: { "content-type": "application/json", origin: "https://evil.example" },
					body: JSON.stringify({ token: SECRET }),
				});
				expect(xOriginLogin.status).toBe(403);

				// Rate limit kicks in after 10 bad tokens.
				for (let i = 0; i < 10; i++) {
					const bad = await fetch(`${handle.url}__auth/login`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ token: "wrong-token" }),
					});
					expect(bad.status).toBe(401);
				}
				const limited = await fetch(`${handle.url}__auth/login`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ token: SECRET }),
				});
				expect(limited.status).toBe(429);

				// Fresh server for valid login + WS + artifact checks (same IP cleared only after window).
				await handle.close();
				const h2 = await startDaemonWeb({
					port: 0,
					distDir: dir,
					surface: "desktop",
					requireAuth: true,
					token: SECRET,
					ws: {
						onMessage: (conn, text) => {
							const req = JSON.parse(text) as { id: number; method: string };
							conn.send({ jsonrpc: "2.0", id: req.id, result: { pong: true, method: req.method } });
						},
						onClose: () => {},
					},
				});
				h2.routes?.register({
					kind: "prefix",
					path: "/extensions/artifacts/",
					handler: request => artifacts.handle(request, { trustGatewayOrigin: true }),
				});
				try {
					const loginRes = await fetch(`${h2.url}__auth/login`, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-forwarded-proto": "https",
							host: "my-mac.tailnet.ts.net",
							origin: "https://my-mac.tailnet.ts.net",
						},
						body: JSON.stringify({ token: SECRET }),
					});
					expect(loginRes.status).toBe(200);
					const setCookie = loginRes.headers.get("set-cookie");
					expect(setCookie).toContain("HttpOnly");
					expect(setCookie).toContain("SameSite=Lax");
					expect(setCookie).toContain("Secure");
					const cookie = extractCookiePair(setCookie);

					// Authenticated status + artifact fetch with forwarded Host + ETag 304.
					const status1 = (await (await fetch(`${h2.url}__auth/status`, { headers: { cookie } })).json()) as {
						authenticated: boolean;
					};
					expect(status1.authenticated).toBe(true);

					const artRes = await fetch(`${h2.url}extensions/artifacts/slot-gw.js`, {
						headers: { cookie, host: "my-mac.tailnet.ts.net" },
					});
					expect(artRes.status).toBe(200);
					expect(await artRes.text()).toContain("export const ok = true;");
					const etag = artRes.headers.get("etag") ?? "";
					const art304 = await fetch(`${h2.url}extensions/artifacts/slot-gw.js`, {
						headers: { cookie, host: "my-mac.tailnet.ts.net", "if-none-match": etag },
					});
					expect(art304.status).toBe(304);

					// Cross-origin WS upgrade with valid cookie is rejected (CSWSH guard).
					const evilWsRes = await fetch(`${h2.url}ws`, {
						headers: {
							cookie,
							origin: "https://evil.example",
							upgrade: "websocket",
							connection: "Upgrade",
							"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
							"sec-websocket-version": "13",
						},
					});
					expect(evilWsRes.status).toBe(403);

					// Same-origin authenticated WS upgrades and completes JSON-RPC round-trip.
					const wsUrl = `${h2.url.replace("http://", "ws://")}ws`;
					const rpcResult = await new Promise<{ pong: boolean; method: string }>((resolve, reject) => {
						const ws = new WebSocket(wsUrl, {
							headers: { cookie, host: "my-mac.tailnet.ts.net", origin: "http://my-mac.tailnet.ts.net" },
						} as unknown as string[]);
						const timer = setTimeout(() => {
							ws.close();
							reject(new Error("ws timeout"));
						}, 4000);
						ws.addEventListener("open", () => {
							ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "system.ping", params: {} }));
						});
						ws.addEventListener("message", ev => {
							clearTimeout(timer);
							const msg = JSON.parse(String(ev.data)) as { result: { pong: boolean; method: string } };
							ws.close();
							resolve(msg.result);
						});
						ws.addEventListener("error", err => {
							clearTimeout(timer);
							reject(err);
						});
					});
					expect(rpcResult).toEqual({ pong: true, method: "system.ping" });

					// Logout clears cookie.
					const logoutRes = await fetch(`${h2.url}__auth/logout`, {
						method: "POST",
						headers: { cookie },
					});
					expect(logoutRes.status).toBe(200);
					expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
				} finally {
					await h2.close();
				}
			} finally {
				await handle.close();
			}
		} finally {
			await artifacts.close();
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("runs end-to-end through startDaemon in desktop web mode", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "musepi-gateway-e2e-"));
		const distDir = path.join(dir, "dist");
		await mkdir(distDir, { recursive: true });
		await writeFile(path.join(distDir, "index.html"), "<!doctype html><title>MusePi</title>");
		const prevDist = process.env.MUSEPI_DESKTOP_DIST;
		process.env.MUSEPI_DESKTOP_DIST = distDir;
		const socketPath = path.join(dir, "daemon.sock");
		const daemon = await startDaemon({
			socketPath,
			webPort: 0,
			webSurface: "desktop",
			remoteToken: SECRET,
			cwd: dir,
			onShutdownComplete: () => {},
		});
		try {
			expect(daemon.webUrl).toBeTruthy();
			const webUrl = daemon.webUrl!;
			expect((await fetch(webUrl)).status).toBe(200);

			const loginRes = await fetch(`${webUrl}__auth/login`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ token: SECRET }),
			});
			expect(loginRes.status).toBe(200);
			const cookie = extractCookiePair(loginRes.headers.get("set-cookie"));

			const wsUrl = `${webUrl.replace("http://", "ws://")}ws`;
			const ping = await new Promise<unknown>((resolve, reject) => {
				const ws = new WebSocket(wsUrl, { headers: { cookie } } as unknown as string[]);
				const timer = setTimeout(() => {
					ws.close();
					reject(new Error("daemon ws ping timeout"));
				}, 5000);
				ws.addEventListener("open", () => {
					ws.send(JSON.stringify({ jsonrpc: "2.0", id: 42, method: "system.ping", params: {} }));
				});
				ws.addEventListener("message", ev => {
					clearTimeout(timer);
					const msg = JSON.parse(String(ev.data)) as { id: number; result?: unknown; error?: unknown };
					if (msg.error) {
						ws.close();
						reject(new Error(JSON.stringify(msg.error)));
						return;
					}
					ws.close();
					resolve(msg.result);
				});
				ws.addEventListener("error", err => {
					clearTimeout(timer);
					reject(err);
				});
			});
			expect(ping).toBeTruthy();
			expect(DESKTOP_DIST.endsWith("dist")).toBe(true);
		} finally {
			if (prevDist === undefined) delete process.env.MUSEPI_DESKTOP_DIST;
			else process.env.MUSEPI_DESKTOP_DIST = prevDist;
			await daemon.close();
			await rm(dir, { recursive: true, force: true });
		}
	}, 20_000);

	it("serves the desktop SPA on loopback without a login gate when no remote token is set", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "musepi-gateway-loopback-"));
		const distDir = path.join(dir, "dist");
		await mkdir(distDir, { recursive: true });
		await writeFile(path.join(distDir, "index.html"), "<!doctype html><title>MusePi</title>");
		const prevDist = process.env.MUSEPI_DESKTOP_DIST;
		process.env.MUSEPI_DESKTOP_DIST = distDir;
		const socketPath = path.join(dir, "daemon.sock");
		const daemon = await startDaemon({
			socketPath,
			webPort: 0,
			webSurface: "desktop",
			cwd: dir,
			onShutdownComplete: () => {},
		});
		try {
			expect(daemon.webUrl).toBeTruthy();
			const webUrl = daemon.webUrl!;
			const cfg = (await (await fetch(`${webUrl}__daemon.json`)).json()) as Record<string, unknown>;
			expect(cfg.surface).toBe("desktop");
			expect(cfg.wsPath).toBe("/ws");
			expect(cfg.authRequired).toBe(false);
			expect("token" in cfg).toBe(false);

			const wsUrl = `${webUrl.replace("http://", "ws://")}ws`;
			const ping = await new Promise<unknown>((resolve, reject) => {
				const ws = new WebSocket(wsUrl);
				const timer = setTimeout(() => {
					ws.close();
					reject(new Error("loopback desktop ws ping timeout"));
				}, 5000);
				ws.addEventListener("open", () => {
					ws.send(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "system.ping", params: {} }));
				});
				ws.addEventListener("message", ev => {
					clearTimeout(timer);
					const msg = JSON.parse(String(ev.data)) as { id: number; result?: unknown; error?: unknown };
					if (msg.error) {
						ws.close();
						reject(new Error(JSON.stringify(msg.error)));
						return;
					}
					ws.close();
					resolve(msg.result);
				});
				ws.addEventListener("error", err => {
					clearTimeout(timer);
					reject(err);
				});
			});
			expect(ping).toBeTruthy();
		} finally {
			if (prevDist === undefined) delete process.env.MUSEPI_DESKTOP_DIST;
			else process.env.MUSEPI_DESKTOP_DIST = prevDist;
			await daemon.close();
			await rm(dir, { recursive: true, force: true });
		}
	}, 20_000);
});
