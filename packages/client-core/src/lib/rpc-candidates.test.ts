/**
 * RpcClient candidate walk: several endpoints for the SAME daemon are tried
 * in priority order until one handshake completes; the winner is remembered
 * and tried first on the next connect. A hanging candidate times out and
 * falls through instead of stalling the walk.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { RpcClient } from "./rpc";

type Behavior = "open" | "error" | "hang";

class FakeWebSocket {
	static behaviors = new Map<string, Behavior>();
	static instances: FakeWebSocket[] = [];
	url: string;
	readyState = 0;
	closed = false;
	readonly #listeners = new Map<string, Array<(event: never) => void>>();

	constructor(url: string) {
		this.url = url;
		FakeWebSocket.instances.push(this);
		const behavior = FakeWebSocket.behaviors.get(url) ?? "error";
		if (behavior === "open") {
			queueMicrotask(() => {
				this.readyState = 1;
				this.#fire("open");
			});
		} else if (behavior === "error") {
			queueMicrotask(() => this.#fire("error"));
		}
		// "hang" never fires: only the attempt timeout can move past it.
	}

	addEventListener(type: string, listener: (event: never) => void): void {
		const list = this.#listeners.get(type) ?? [];
		list.push(listener);
		this.#listeners.set(type, list);
	}

	removeEventListener(type: string, listener: (event: never) => void): void {
		const list = this.#listeners.get(type) ?? [];
		this.#listeners.set(
			type,
			list.filter(item => item !== listener),
		);
	}

	send(): void {}

	close(): void {
		this.closed = true;
		this.readyState = 3;
	}

	#fire(type: string): void {
		for (const listener of this.#listeners.get(type) ?? []) listener({ type } as never);
	}
}

const realWebSocket = globalThis.WebSocket;

beforeEach(() => {
	FakeWebSocket.instances = [];
	FakeWebSocket.behaviors = new Map();
	(globalThis as { WebSocket: unknown }).WebSocket = FakeWebSocket;
});

afterEach(() => {
	(globalThis as { WebSocket: unknown }).WebSocket = realWebSocket;
});

describe("RpcClient candidate walk", () => {
	it("falls through a refused first candidate to the one that opens", async () => {
		FakeWebSocket.behaviors.set("ws://lan:8300", "error");
		FakeWebSocket.behaviors.set("wss://tunnel.example.com", "open");
		const client = new RpcClient(["ws://lan:8300", "wss://tunnel.example.com"]);
		await client.connect();
		expect(client.connectedUrl).toBe("wss://tunnel.example.com");
		expect(FakeWebSocket.instances.map(ws => ws.url)).toEqual(["ws://lan:8300", "wss://tunnel.example.com"]);
		client.close();
	});

	it("tries the last winner first on the next connect", async () => {
		FakeWebSocket.behaviors.set("ws://lan:8300", "error");
		FakeWebSocket.behaviors.set("wss://tunnel.example.com", "open");
		const client = new RpcClient(["ws://lan:8300", "wss://tunnel.example.com"]);
		await client.connect();
		client.close();
		FakeWebSocket.instances = [];
		await client.connect();
		expect(FakeWebSocket.instances[0]?.url).toBe("wss://tunnel.example.com");
		client.close();
	});

	it("abandons a hanging candidate on the attempt timeout", async () => {
		FakeWebSocket.behaviors.set("ws://dead:8300", "hang");
		FakeWebSocket.behaviors.set("ws://lan:8300", "open");
		const client = new RpcClient(["ws://dead:8300", "ws://lan:8300"], { connectTimeoutMs: 40 });
		await client.connect();
		expect(client.connectedUrl).toBe("ws://lan:8300");
		expect(FakeWebSocket.instances[0]?.closed).toBe(true);
		client.close();
	});

	it("rejects naming the primary endpoint when every candidate fails", async () => {
		FakeWebSocket.behaviors.set("ws://lan:8300", "error");
		FakeWebSocket.behaviors.set("wss://tunnel.example.com", "error");
		const client = new RpcClient(["ws://lan:8300", "wss://tunnel.example.com"]);
		await expect(client.connect()).rejects.toThrow("cannot connect to wss://tunnel.example.com");
	});

	it("keeps single-string construction working exactly as before", async () => {
		FakeWebSocket.behaviors.set("ws://only:8300", "open");
		const client = new RpcClient("ws://only:8300");
		await client.connect();
		expect(client.connectedUrl).toBe("ws://only:8300");
		client.close();
	});
});
