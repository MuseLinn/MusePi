/**
 * Contract: a peer that loses its radio retries as soon as the platform says
 * the network is back.
 *
 * Backoff is there to spare a host that is down, not to punish a phone whose
 * Wi-Fi just returned; the ladder's ceiling is 30 s.
 *
 * Scope, stated plainly: this pins the retry behaviour, not a reproduced
 * defect. Toggling an emulator radio does not reach the WebView (`online` and
 * `offline` never fire), and a real share stop ends the peer terminally, so
 * the long-wait path was never observed end to end here.
 *
 * The socket constructs `WebSocket` and reads an injected `key`, so the test
 * swaps the global constructor and counts instantiations instead of watching
 * traffic.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { CollabSocket } from "../src/socket.ts";

class FakeSocket {
	static readonly OPEN = 1;
	static opened: FakeSocket[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onerror: (() => void) | null = null;
	readyState = 0;
	bufferedAmount = 0;
	binaryType = "arraybuffer";
	sent: unknown[] = [];

	constructor() {
		FakeSocket.opened.push(this);
	}

	send(data: unknown): void {
		this.sent.push(data);
	}
	close(): void {
		this.readyState = 3;
	}
}

const listeners = new Map<string, Set<() => void>>();
const originalWebSocket = globalThis.WebSocket;
const originalWindow = (globalThis as { window?: unknown }).window;

function install() {
	listeners.clear();
	FakeSocket.opened = [];
	(globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
	(globalThis as { window?: unknown }).window = {
		addEventListener: (name: string, handler: () => void) => {
			const set = listeners.get(name) ?? new Set();
			set.add(handler);
			listeners.set(name, set);
		},
		removeEventListener: (name: string, handler: () => void) => {
			listeners.get(name)?.delete(handler);
		},
	};
}

function fireOnline(): void {
	for (const handler of listeners.get("online") ?? []) handler();
}

/** A peer in plaintext mode: no key handling, so the drop path is the only
 *  thing under test. */
function makeSocket(): CollabSocket<unknown> {
	return new CollabSocket<unknown>({
		wsUrl: "ws://127.0.0.1:1/r/roomkey",
		role: "peer",
		plaintext: true,
	});
}

/** Drive the close handler the way a dropped socket does. */
function drop(socket: CollabSocket<unknown>): void {
	const ws = FakeSocket.opened.at(-1);
	expect(ws).toBeDefined();
	// Close code 1006 is a transport drop: transient, so a retry is scheduled.
	ws?.onclose?.call(ws, { code: 1006, reason: "" } as CloseEvent);
	void socket;
}

afterEach(() => {
	(globalThis as { WebSocket: unknown }).WebSocket = originalWebSocket;
	(globalThis as { window?: unknown }).window = originalWindow;
});

describe("retry on network restore", () => {
	it("retries immediately instead of waiting out the backoff", () => {
		install();
		const socket = makeSocket();
		socket.connect();
		const beforeDrop = FakeSocket.opened.length;
		drop(socket);
		expect(listeners.get("online")?.size ?? 0).toBeGreaterThan(0);

		fireOnline();

		// One more socket, without advancing any clock: the timer was skipped.
		expect(FakeSocket.opened.length).toBeGreaterThan(beforeDrop);
		socket.close();
	});

	it("removes the listener when the socket is closed", () => {
		install();
		const socket = makeSocket();
		socket.connect();
		drop(socket);
		expect(listeners.get("online")?.size ?? 0).toBeGreaterThan(0);

		socket.close();

		expect(listeners.get("online")?.size ?? 0).toBe(0);
	});

	it("disarms the online listener on open and does not leak across retries", () => {
		install();
		const socket = makeSocket();
		socket.connect();
		drop(socket);
		expect(listeners.get("online")?.size ?? 0).toBe(1);

		fireOnline();
		const reopened = FakeSocket.opened.at(-1)!;
		reopened.readyState = 1;
		reopened.onopen?.call(reopened);

		expect(listeners.get("online")?.size ?? 0).toBe(0);
		socket.close();
	});

	it("queues multiple frames in order under backpressure and only drains when open", async () => {
		install();
		const socket = makeSocket();
		socket.connect();
		const ws = FakeSocket.opened.at(-1)!;
		ws.readyState = 1;
		ws.bufferedAmount = 128 * 1024;
		ws.onopen?.call(ws);

		socket.send({ seq: 1 });
		socket.send({ seq: 2 });
		socket.send({ seq: 3 });
		await new Promise(resolve => setTimeout(resolve, 10));
		expect(ws.sent).toHaveLength(0);

		// Draining restores all three envelopes in send order.
		ws.bufferedAmount = 0;
		await new Promise(resolve => setTimeout(resolve, 60));
		expect(ws.sent).toHaveLength(3);
		const decoded = ws.sent.map(
			buf => JSON.parse(new TextDecoder().decode((buf as Uint8Array).subarray(4))) as { seq: number },
		);
		expect(decoded).toEqual([{ seq: 1 }, { seq: 2 }, { seq: 3 }]);
		socket.close();
	});

	it("advances immediately to the next candidate on fast 1006 close", () => {
		install();
		const socket = new CollabSocket<unknown>({
			wsUrl: "wss://192.168.1.5:7655/r/roomkey",
			wsUrls: ["wss://192.168.1.5:7655/r/roomkey", "ws://192.168.1.5:7654/r/roomkey"],
			connectTimeoutMs: 6000,
			role: "peer",
			plaintext: true,
		});
		socket.connect();
		expect(socket.currentUrl).toBe("wss://192.168.1.5:7655/r/roomkey");

		drop(socket);

		expect(socket.currentUrl).toBe("ws://192.168.1.5:7654/r/roomkey");
		expect(FakeSocket.opened).toHaveLength(2);
		socket.close();
	});
});
