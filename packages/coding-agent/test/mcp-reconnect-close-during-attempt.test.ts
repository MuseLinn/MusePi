/**
 * Regression: a transport close that lands while a reconnect attempt for the
 * same server is still in flight must not be swallowed by the pending promise.
 *
 * When a server answers the reconnect's `tools/list` and drops its stream
 * before the attempt resolves, the old path returned the pending promise from
 * `reconnectServer()` and forgot the close entirely: the attempt then resolved
 * with a connection whose transport was already closed, `getConnectionStatus()`
 * kept reporting "connected" indefinitely, and the crash breaker never saw the
 * second crash.
 *
 * The streamable-HTTP fixture below makes that window deterministic: the
 * reconnect's `tools/list` response is held open while the newly opened SSE
 * stream is closed, then the response is released so the attempt settles
 * against a dead stream. The manager must end "disconnected" (the limiter of 1
 * lets the breaker count the close during the attempt as the second crash).
 */
import { afterEach, describe, expect, it } from "bun:test";
import * as os from "node:os";
import { MCPManager } from "@musepi/pi-coding-agent/mcp/manager";
import type { MCPHttpServerConfig } from "@musepi/pi-coding-agent/mcp/types";

describe("MCP reachability during a pending reconnect", () => {
	let server: ReturnType<typeof Bun.serve> | undefined;
	let manager: MCPManager | undefined;

	afterEach(async () => {
		await manager?.disconnectAll();
		manager = undefined;
		await server?.stop(true);
		server = undefined;
	});

	it("does not keep reporting a connection that closed during the attempt as connected", async () => {
		const sseControllers: ReadableStreamDefaultController<Uint8Array>[] = [];
		const sseWaiters: Array<{ count: number; resolve: () => void }> = [];
		const notifySse = (): void => {
			for (let index = sseWaiters.length - 1; index >= 0; index--) {
				const waiter = sseWaiters[index]!;
				if (sseControllers.length >= waiter.count) {
					waiter.resolve();
					sseWaiters.splice(index, 1);
				}
			}
		};
		const waitForSse = (count: number): Promise<void> => {
			if (sseControllers.length >= count) return Promise.resolve();
			return new Promise<void>(resolve => sseWaiters.push({ count, resolve }));
		};
		const makeGate = () => {
			let release!: () => void;
			const promise = new Promise<void>(resolve => {
				release = resolve;
			});
			return { promise, release };
		};
		let gate: ReturnType<typeof makeGate> | null = null;
		let toolsListCalls = 0;

		server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				if (request.method === "GET") {
					if (!(request.headers.get("accept") ?? "").includes("text/event-stream")) {
						return new Response("method not allowed", { status: 405 });
					}
					const stream = new ReadableStream<Uint8Array>({
						start(controller) {
							// A comment frame flushes the response headers so the
							// transport's startup wait resolves; the stream then stays
							// open until the test closes it.
							controller.enqueue(new TextEncoder().encode(": open\n\n"));
							sseControllers.push(controller);
							notifySse();
						},
					});
					return new Response(stream, {
						headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
					});
				}
				if (request.method !== "POST") return new Response(null, { status: 202 });
				const message = (await request.json()) as { id?: number | string; method?: string };
				if (message.id === undefined) return new Response(null, { status: 202 });
				const reply = (result: unknown) =>
					new Response(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }), {
						headers: { "content-type": "application/json", "mcp-session-id": "race-session" },
					});
				if (message.method === "initialize") {
					return reply({
						protocolVersion: "2025-03-26",
						capabilities: { tools: {} },
						serverInfo: { name: "race-http", version: "1.0.0" },
					});
				}
				if (message.method === "tools/list") {
					toolsListCalls++;
					if (gate) await gate.promise;
					return reply({ tools: [] });
				}
				return reply({});
			},
		});

		manager = new MCPManager(os.tmpdir(), null, { reconnectBurstLimit: 1 });
		const config: MCPHttpServerConfig = { type: "http", url: `http://127.0.0.1:${server.port}/mcp` };
		await manager.connectServers({ race: config }, {});
		expect(manager.getConnectionStatus("race")).toBe("connected");
		await waitForSse(1);
		expect(toolsListCalls).toBe(1);

		// Hold the NEXT tools/list (the reconnect's) so the close below lands
		// while the reconnect attempt is still pending; then release it so the
		// attempt settles against the already-closed stream.
		const held = makeGate();
		gate = held;
		sseControllers[0]!.close();
		await waitForSse(2);
		sseControllers[1]!.close();
		await Bun.sleep(25);
		gate = null;
		held.release();

		const deadline = Date.now() + 2_000;
		while (manager.getConnectionStatus("race") !== "disconnected" && Date.now() < deadline) {
			await Bun.sleep(5);
		}
		expect(manager.getConnectionStatus("race")).toBe("disconnected");
	}, 10_000);
});
