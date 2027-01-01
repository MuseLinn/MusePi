import { afterEach, describe, expect, it } from "bun:test";
import { RpcClient } from "./rpc";

class FakeWebSocket {
	static instances: FakeWebSocket[] = [];
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;
	url: string;
	readyState = 0;
	readonly #listeners = new Map<string, Array<(event: never) => void>>();

	constructor(url: string) {
		this.url = url;
		FakeWebSocket.instances.push(this);
		queueMicrotask(() => {
			this.readyState = 1;
			this.#fire("open", {});
		});
	}

	addEventListener(type: string, listener: (event: never) => void): void {
		const list = this.#listeners.get(type) ?? [];
		list.push(listener);
		this.#listeners.set(type, list);
	}

	removeEventListener(): void {}

	send(payload?: string): void {
		if (!payload) return;
		const req = JSON.parse(payload) as { id?: number; method?: string };
		if (typeof req.id !== "number") return;
		queueMicrotask(() => {
			this.#fire("message", { data: JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { pong: true } }) });
		});
	}

	close(): void {
		this.readyState = 3;
	}

	drop(code: number, reason: string): void {
		this.readyState = 3;
		this.#fire("close", { code, reason });
	}

	#fire(type: string, event: unknown): void {
		for (const listener of this.#listeners.get(type) ?? []) listener(event as never);
	}
}

describe("RpcClient lastClose", () => {
	const original = globalThis.WebSocket;

	afterEach(() => {
		globalThis.WebSocket = original;
		FakeWebSocket.instances = [];
	});

	it("records daemon revoke close code 4003 for the recovery path", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const client = new RpcClient("ws://127.0.0.1:8300");
		await client.connect();
		client.run();
		const socket = FakeWebSocket.instances[0];
		expect(socket).toBeDefined();
		socket?.drop(4003, "device revoked");
		expect(client.lastClose).toEqual({ code: 4003, reason: "device revoked" });
		client.close();
	});

	it("records JSON-RPC round-trip time only for system.ping replies", async () => {
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		const client = new RpcClient("ws://127.0.0.1:8300");
		await client.connect();
		client.run();
		expect(client.lastRttMs).toBeNull();
		await client.request("session.list");
		expect(client.lastRttMs).toBeNull();
		expect(client.pingSeq).toBe(0);
		await client.request("system.ping");
		expect(typeof client.lastRttMs).toBe("number");
		expect((client.lastRttMs ?? -1) >= 0).toBe(true);
		expect(client.pingSeq).toBe(1);
		client.close();
	});
});
