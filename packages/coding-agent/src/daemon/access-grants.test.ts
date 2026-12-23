import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { isMethodAllowedForScope, RemoteAccessGrantStore } from "./access-grants";
import { startDaemon } from "./server";
import { startDaemonWeb } from "./static-web";

const MASTER_TOKEN = "master-secret-token-for-grants-test-123";

function extractCookiePair(setCookie: string | null): string {
	expect(setCookie).toBeTruthy();
	return (setCookie ?? "").split(";")[0] ?? "";
}

async function wsRpc(
	wsUrl: string,
	cookie: string,
	method: string,
	params: Record<string, unknown> = {},
): Promise<{ result?: unknown; error?: { message: string } }> {
	return await new Promise((resolve, reject) => {
		const ws = new WebSocket(wsUrl, { headers: { cookie } } as unknown as string[]);
		const timer = setTimeout(() => {
			ws.close();
			reject(new Error(`ws timeout for ${method}`));
		}, 5000);
		ws.addEventListener("open", () => {
			ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
		});
		ws.addEventListener("message", ev => {
			clearTimeout(timer);
			const msg = JSON.parse(String(ev.data)) as { result?: unknown; error?: { message: string } };
			ws.close();
			resolve(msg);
		});
		ws.addEventListener("error", err => {
			clearTimeout(timer);
			reject(err);
		});
	});
}

describe("access-grants", () => {
	it("allows all methods for owner and enforces explicit read-only allowlist for viewer", () => {
		expect(isMethodAllowedForScope("session.create", "owner")).toBe(true);
		expect(isMethodAllowedForScope("system.shutdown", "owner")).toBe(true);

		expect(isMethodAllowedForScope("system.ping", "viewer")).toBe(true);
		expect(isMethodAllowedForScope("session.list", "viewer")).toBe(true);
		expect(isMethodAllowedForScope("extensions.list", "viewer")).toBe(true);
		expect(isMethodAllowedForScope("fs.list", "viewer")).toBe(true);

		expect(isMethodAllowedForScope("session.send", "viewer")).toBe(false);
		expect(isMethodAllowedForScope("session.create", "viewer")).toBe(false);
		expect(isMethodAllowedForScope("settings.set", "viewer")).toBe(false);
		expect(isMethodAllowedForScope("terminal.open", "viewer")).toBe(false);
		expect(isMethodAllowedForScope("system.shutdown", "viewer")).toBe(false);
		expect(isMethodAllowedForScope("remote-access.grant.create", "viewer")).toBe(false);
		expect(isMethodAllowedForScope("remote-access.revokeDevice", "viewer")).toBe(false);
	});

	it("mints grants, honors TTL expiry, and revokes live connections immediately", () => {
		let now = 1_000_000;
		const store = new RemoteAccessGrantStore(() => now);
		const { grant, token } = store.createGrant({ name: "My iPad", scope: "viewer", ttlMinutes: 10 });
		expect(grant.id.startsWith("gw_")).toBe(true);
		expect(grant.canWrite).toBe(false);
		expect(grant.revoked).toBe(false);

		expect(store.authenticateToken(token)).toEqual({ id: grant.id, scope: "viewer" });
		expect(store.authenticateToken("bad-token")).toBeNull();

		let closed = false;
		store.attachConnection(grant.id, "ws-1", () => {
			closed = true;
		});
		expect(store.list()[0]?.online).toBe(true);

		const disconnected = store.revoke(grant.id);
		expect(disconnected).toBe(1);
		expect(closed).toBe(true);
		expect(store.authenticateToken(token)).toBeNull();
		expect(store.isGrantActive(grant.id)).toBeNull();
		expect(store.list()[0]?.revoked).toBe(true);

		const { grant: expiring, token: expToken } = store.createGrant({
			name: "Temp",
			scope: "owner",
			ttlMinutes: 1,
		});
		expect(store.isGrantActive(expiring.id)?.scope).toBe("owner");
		now += 61_000;
		expect(store.isGrantActive(expiring.id)).toBeNull();
		expect(store.authenticateToken(expToken)).toBeNull();
	});

	it("invalidates viewer cookie and disconnects live WS immediately on revoke", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "musepi-grant-ws-"));
		const store = new RemoteAccessGrantStore();
		const { grant, token } = store.createGrant({ name: "Viewer Browser", scope: "viewer" });
		try {
			await writeFile(path.join(dir, "index.html"), "<!doctype html><html><body>ok</body></html>");
			const handle = await startDaemonWeb({
				port: 0,
				distDir: dir,
				surface: "desktop",
				requireAuth: true,
				token: MASTER_TOKEN,
				grantStore: store,
				ws: { onMessage: () => {}, onClose: () => {} },
			});
			try {
				const login = await fetch(`${handle.url}__auth/login`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ token }),
				});
				expect(login.status).toBe(200);
				expect(await login.json()).toEqual({ ok: true, scope: "viewer" });
				const cookie = extractCookiePair(login.headers.get("set-cookie"));

				const statusBefore = (await (
					await fetch(`${handle.url}__auth/status`, { headers: { cookie } })
				).json()) as { authenticated: boolean; authRequired: boolean; scope?: string };
				expect(statusBefore).toEqual({ authenticated: true, authRequired: true, scope: "viewer" });

				const wsUrl = `${handle.url.replace("http://", "ws://")}ws`;
				const closeCode = await new Promise<number>((resolve, reject) => {
					const ws = new WebSocket(wsUrl, { headers: { cookie } } as unknown as string[]);
					const timer = setTimeout(() => {
						ws.close();
						reject(new Error("expected revoked close"));
					}, 4000);
					ws.addEventListener("open", () => {
						// Give server websocket.open a tick to attach grant binding.
						setTimeout(() => {
							expect(store.revoke(grant.id)).toBe(1);
						}, 30);
					});
					ws.addEventListener("close", ev => {
						clearTimeout(timer);
						resolve(ev.code);
					});
					ws.addEventListener("error", err => {
						clearTimeout(timer);
						reject(err);
					});
				});
				expect(closeCode).toBe(4003);

				const statusAfter = (await (await fetch(`${handle.url}__auth/status`, { headers: { cookie } })).json()) as {
					authenticated: boolean;
				};
				expect(statusAfter.authenticated).toBe(false);
			} finally {
				await handle.close();
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("enforces owner vs viewer scopes end-to-end through startDaemon RPC", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "musepi-grant-daemon-"));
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
			remoteToken: MASTER_TOKEN,
			cwd: dir,
			onShutdownComplete: () => {},
		});
		try {
			const webUrl = daemon.webUrl!;
			const wsUrl = `${webUrl.replace("http://", "ws://")}ws`;
			const ownerLogin = await fetch(`${webUrl}__auth/login`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ token: MASTER_TOKEN }),
			});
			const ownerCookie = extractCookiePair(ownerLogin.headers.get("set-cookie"));

			const created = await wsRpc(wsUrl, ownerCookie, "remote-access.grant.create", {
				name: "Read-only Phone",
				scope: "viewer",
			});
			expect(created.error).toBeUndefined();
			const { grant, token: viewerToken } = created.result as {
				grant: { id: string; scope: string };
				token: string;
			};
			expect(grant.scope).toBe("viewer");

			const viewerLogin = await fetch(`${webUrl}__auth/login`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ token: viewerToken }),
			});
			expect(viewerLogin.status).toBe(200);
			const viewerCookie = extractCookiePair(viewerLogin.headers.get("set-cookie"));

			// Viewer can ping & list sessions, but cannot mutate or manage grants.
			const ping = await wsRpc(wsUrl, viewerCookie, "system.ping");
			expect(ping.error).toBeUndefined();
			const list = await wsRpc(wsUrl, viewerCookie, "session.list");
			expect(list.error).toBeUndefined();
			const deniedCreate = await wsRpc(wsUrl, viewerCookie, "session.create");
			expect(deniedCreate.error?.message).toContain("forbidden");
			const deniedGrant = await wsRpc(wsUrl, viewerCookie, "remote-access.grant.create", { name: "x" });
			expect(deniedGrant.error?.message).toContain("forbidden");

			// Owner revokes viewer via unified remote-access.revokeDevice.
			const revoked = await wsRpc(wsUrl, ownerCookie, "remote-access.revokeDevice", { deviceId: grant.id });
			expect(revoked.error).toBeUndefined();
			const afterStatus = (await (
				await fetch(`${webUrl}__auth/status`, { headers: { cookie: viewerCookie } })
			).json()) as { authenticated: boolean };
			expect(afterStatus.authenticated).toBe(false);
		} finally {
			if (prevDist === undefined) delete process.env.MUSEPI_DESKTOP_DIST;
			else process.env.MUSEPI_DESKTOP_DIST = prevDist;
			await daemon.close();
			await rm(dir, { recursive: true, force: true });
		}
	}, 20_000);
});
