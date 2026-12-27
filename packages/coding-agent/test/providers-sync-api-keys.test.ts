import { describe, expect, test } from "bun:test";
import { ProvidersService } from "../src/daemon/services/providers-service";
import type { DaemonConnection } from "../src/daemon/session-host";

function makeService(rows: Array<{ id: number; provider: string; credential: Record<string, unknown> }>) {
	return new ProvidersService({
		ensureRegistry: async () =>
			({
				authStorage: {
					listStoredCredentials: () => rows,
				},
			}) as never,
		emitEvent: () => {},
		nextEventSeq: () => 1,
		broadcastModelsChanged: () => {},
	});
}

const loopbackConn = { remoteAddress: "127.0.0.1" } as unknown as DaemonConnection;
const remoteConn = { remoteAddress: "192.168.1.42" } as unknown as DaemonConnection;

describe("ProvidersService API key sync", () => {
	test("rejects non-loopback callers for listSyncableApiKeys and syncApiKeys", async () => {
		const service = makeService([]);
		await expect(service.listSyncableApiKeys({}, remoteConn)).rejects.toThrow(/loopback/i);
		await expect(service.syncApiKeys({ targetWsUrl: "ws://127.0.0.1:9999" }, remoteConn)).rejects.toThrow(
			/loopback/i,
		);
	});

	test("rejects non-loopback targetWsUrl", async () => {
		const service = makeService([]);
		await expect(service.syncApiKeys({ targetWsUrl: "ws://example.com:8300" }, loopbackConn)).rejects.toThrow(
			/loopback/i,
		);
	});

	test("listSyncableApiKeys returns metadata only and excludes OAuth credentials", async () => {
		const service = makeService([
			{ id: 1, provider: "openai", credential: { type: "api_key", key: "sk-secret-openai" } },
			{ id: 2, provider: "anthropic", credential: { type: "oauth", access: "tok-secret" } },
			{ id: 3, provider: "openai", credential: { type: "api_key", key: "sk-secret-openai-2" } },
		]);
		const res = (await service.listSyncableApiKeys({}, loopbackConn)) as {
			providers: Array<{ providerId: string; name: string; count: number }>;
		};
		expect(res.providers).toEqual([{ providerId: "openai", name: expect.any(String), count: 2 }]);
		expect(JSON.stringify(res)).not.toContain("sk-secret");
		expect(JSON.stringify(res)).not.toContain("tok-secret");
	});

	test("syncApiKeys pushes only api_key entries to loopback target and never returns raw keys", async () => {
		const received: Array<{ method: string; params: { providerId?: string; apiKey?: string } }> = [];
		const server = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch(req, srv) {
				if (srv.upgrade(req)) return undefined;
				return new Response("upgrade required", { status: 400 });
			},
			websocket: {
				message(ws, message) {
					const msg = JSON.parse(String(message)) as {
						id: number;
						method: string;
						params: { providerId?: string; apiKey?: string };
					};
					received.push({ method: msg.method, params: msg.params });
					ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }));
				},
			},
		});
		try {
			const service = makeService([
				{ id: 1, provider: "openai", credential: { type: "api_key", key: "sk-sync-1" } },
				{ id: 2, provider: "anthropic", credential: { type: "oauth", access: "oauth-skip" } },
			]);
			const res = (await service.syncApiKeys(
				{ targetWsUrl: `ws://127.0.0.1:${server.port}`, targetToken: "t-local" },
				loopbackConn,
			)) as { synced: string[]; skipped: string[]; failed: unknown[] };
			expect(res).toEqual({ synced: ["openai"], skipped: ["anthropic"], failed: [] });
			expect(JSON.stringify(res)).not.toContain("sk-sync-1");
			expect(received).toEqual([
				{ method: "providers.importApiKey", params: { providerId: "openai", apiKey: "sk-sync-1" } },
			]);
		} finally {
			server.stop(true);
		}
	});
});
