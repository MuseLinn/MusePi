import { describe, expect, it } from "bun:test";
import { HostClient } from "../src/lib/host-client";
import { parseDirectHostLink } from "../src/lib/use-connection";

describe("parseDirectHostLink", () => {
	it("parses direct ws/wss and musepi-host:// links while leaving collab room links alone", () => {
		expect(parseDirectHostLink("wss://my-mac.tailnet.ts.net/ws?token=abc123")).toEqual({
			wsUrl: "wss://my-mac.tailnet.ts.net/ws",
			token: "abc123",
		});
		expect(parseDirectHostLink("ws://127.0.0.1:8300")).toEqual({
			wsUrl: "ws://127.0.0.1:8300/",
		});
		expect(parseDirectHostLink("musepi-host://my-mac.tailnet.ts.net?token=xyz")).toEqual({
			wsUrl: "wss://my-mac.tailnet.ts.net/ws",
			token: "xyz",
		});
		expect(parseDirectHostLink("musepi-host://127.0.0.1:8321?token=local")).toEqual({
			wsUrl: "ws://127.0.0.1:8321/ws",
			token: "local",
		});
		expect(parseDirectHostLink("wss://relay.example.com/r/roomAbc123456#secret")).toBeNull();
		expect(parseDirectHostLink("https://relay.example.com/#roomAbc123456.secret")).toBeNull();
	});
});

describe("HostClient workspace parity", () => {
	it("loads workspace sessions, enters directory view, and switches sessions cleanly", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(req, srv) {
				if (srv.upgrade(req)) return undefined as unknown as Response;
				return new Response("expected ws", { status: 426 });
			},
			websocket: {
				message(ws, raw) {
					const req = JSON.parse(String(raw)) as { id: number; method: string; params?: unknown };
					calls.push({ method: req.method, params: req.params });
					if (req.method === "session.list") {
						ws.send(
							JSON.stringify({
								jsonrpc: "2.0",
								id: req.id,
								result: [
									{
										id: "s1",
										title: "First",
										cwd: "/repo/a",
										messageCount: 3,
										working: false,
										paused: false,
										live: true,
										updatedAt: 1000,
									},
									{
										id: "s2",
										title: "Second",
										cwd: "/repo/b",
										messageCount: 7,
										working: true,
										paused: false,
										live: true,
										updatedAt: 2000,
									},
								],
							}),
						);
						return;
					}
					if (req.method === "models.listAvailable") {
						ws.send(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: [] }));
						return;
					}
					if (req.method === "session.subscribe") {
						const sessionId = (req.params as { sessionId: string }).sessionId;
						ws.send(
							JSON.stringify({
								jsonrpc: "2.0",
								id: req.id,
								result: {
									initial: {
										header: { type: "session", version: 3, id: sessionId, timestamp: "", cwd: "/repo" },
										entries: [],
										state: { isStreaming: sessionId === "s2", sessionName: sessionId },
										agents: [],
									},
								},
							}),
						);
						return;
					}
					ws.send(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { ok: true } }));
				},
			},
		});
		const client = new HostClient(`ws://127.0.0.1:${server.port}/`);
		try {
			client.connect();
			await waitFor(() => client.getSnapshot().phase === "live");
			expect(client.workspace?.map(s => s.id)).toEqual(["s1", "s2"]);
			expect(client.focusedSessionId).toBe("s1");

			client.selectWorkspaceSession(null);
			expect(client.getSnapshot().phase).toBe("workspace");
			expect(client.focusedSessionId).toBeNull();

			client.selectWorkspaceSession("s2");
			await waitFor(() => client.getSnapshot().phase === "live" && client.focusedSessionId === "s2");
			expect(client.getSnapshot().working).toBe(true);
			expect(calls.some(c => c.method === "session.unsubscribe")).toBe(true);
		} finally {
			client.close();
			await server.stop(true);
		}
	});
});

async function waitFor(pred: () => boolean, timeoutMs = 4000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (pred()) return;
		await new Promise(resolve => setTimeout(resolve, 15));
	}
	throw new Error("condition timed out");
}
