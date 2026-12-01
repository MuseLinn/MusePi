/**
 * Contract: a guest that loses its radio retries as soon as the platform says
 * the network is back.
 *
 * Backoff is there to spare a host that is down, not to punish a phone whose
 * Wi-Fi just returned; the ladder's ceiling is 30 s.
 *
 * Scope, stated plainly: this pins the retry behaviour, not a reproduced
 * defect. Toggling an emulator radio does not reach the WebView (`online` and
 * `offline` never fire), and a real share stop ends the guest terminally, so
 * the long-wait path was never observed end to end here.
 *
 * The socket constructs `WebSocket` and reads an injected `key`, so the test
 * swaps the global constructor and counts instantiations instead of watching
 * traffic.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { CollabSocket } from "../src/socket.ts";

class FakeSocket {
	static opened: FakeSocket[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onerror: (() => void) | null = null;
	readyState = 0;
	binaryType = "arraybuffer";

	constructor() {
		FakeSocket.opened.push(this);
	}

	send(): void {}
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

/** A guest in plaintext mode: no key handling, so the drop path is the only
 *  thing under test. */
function makeSocket(): CollabSocket<unknown> {
	return new CollabSocket<unknown>({
		wsUrl: "ws://127.0.0.1:1/r/roomkey",
		role: "guest",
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
});
