/**
 * Contract: one room, several endpoints. A candidate that refuses or hangs
 * is walked past immediately; the candidate that opened leads the next
 * cycle, so a phone that fell back to its tunnel stops re-dialling the dead
 * LAN address first after every drop.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { CollabSocket } from "../src/socket.ts";

type Behavior = "open" | "close" | "hang";

class FakeSocket {
	static behaviors = new Map<string, Behavior>();
	static created: FakeSocket[] = [];
	readonly url: string;
	readyState = 0;
	binaryType = "";
	closed = false;
	onopen: (() => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onerror: (() => void) | null = null;

	constructor(url: string) {
		this.url = url;
		FakeSocket.created.push(this);
		const base = url.split("?")[0] as string;
		const behavior = [...FakeSocket.behaviors.entries()].find(([prefix]) => base.startsWith(prefix))?.[1] ?? "close";
		if (behavior === "open") {
			queueMicrotask(() => {
				this.readyState = 1;
				this.onopen?.();
			});
		} else if (behavior === "close") {
			queueMicrotask(() => {
				this.readyState = 3;
				this.onclose?.call(this, { code: 1006, reason: "" } as CloseEvent);
			});
		}
		// "hang" never opens or closes: only the attempt timeout moves past it.
	}

	send(): void {}

	close(): void {
		this.closed = true;
		this.readyState = 3;
	}

	dropEstablished(): void {
		this.readyState = 3;
		this.onclose?.call(this, { code: 1006, reason: "" } as CloseEvent);
	}
}

const originalWebSocket = globalThis.WebSocket;

function install(behaviors: Record<string, Behavior>): void {
	FakeSocket.behaviors = new Map(Object.entries(behaviors));
	FakeSocket.created = [];
	(globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
}

function makeSocket(wsUrls: string[]): CollabSocket<unknown> {
	return new CollabSocket<unknown>({
		wsUrl: wsUrls[0] as string,
		wsUrls,
		role: "peer",
		plaintext: true,
		connectTimeoutMs: 40,
	});
}

/** Poll (bounded) until `condition` holds; returns whether it ever did. */
async function until(condition: () => boolean, budgetMs = 2500): Promise<boolean> {
	const deadline = Date.now() + budgetMs;
	while (Date.now() < deadline) {
		if (condition()) return true;
		await new Promise(resolve => setTimeout(resolve, 15));
	}
	return condition();
}

afterEach(() => {
	(globalThis as { WebSocket: unknown }).WebSocket = originalWebSocket;
});

const LAN = "ws://192.168.1.5:7466/r/roomroomroom1";
const TUNNEL = "wss://nas.example.com:7655/r/roomroomroom1";
const TAILNET = "wss://box.tailnet.ts.net/r/roomroomroom1";

describe("candidate walk", () => {
	it("falls through a refused candidate to the one that opens", async () => {
		install({ [LAN]: "close", [TUNNEL]: "open" });
		const attempts: string[] = [];
		const socket = makeSocket([LAN, TUNNEL]);
		socket.onRouteAttempt = url => attempts.push(url);
		let opened = false;
		socket.onOpen = () => {
			opened = true;
		};
		socket.connect();
		expect(await until(() => opened)).toBe(true);
		expect(socket.currentUrl).toBe(TUNNEL);
		expect(socket.connectionState).toBe("open");
		expect(attempts).toEqual([LAN, TUNNEL]);
		socket.close();
		expect(socket.connectionState).toBe("closed");
	});

	it("abandons a hanging candidate on the attempt timeout", async () => {
		install({ [LAN]: "hang", [TAILNET]: "open" });
		const socket = makeSocket([LAN, TAILNET]);
		let opened = false;
		socket.onOpen = () => {
			opened = true;
		};
		socket.connect();
		expect(await until(() => opened)).toBe(true);
		expect(socket.currentUrl).toBe(TAILNET);
		expect(FakeSocket.created[0]?.closed).toBe(true);
		socket.close();
	});

	it("tries the last winner first after an established drop", async () => {
		install({ [LAN]: "close", [TUNNEL]: "open" });
		const socket = makeSocket([LAN, TUNNEL]);
		let opens = 0;
		socket.onOpen = () => {
			opens++;
		};
		socket.connect();
		expect(await until(() => opens === 1)).toBe(true);
		const winner = FakeSocket.created.at(-1);
		expect(winner?.url.startsWith(TUNNEL)).toBe(true);
		const before = FakeSocket.created.length;
		winner?.dropEstablished();
		expect(await until(() => FakeSocket.created.length > before)).toBe(true);
		expect(FakeSocket.created[before]?.url.startsWith(TUNNEL)).toBe(true);
		socket.close();
	});

	it("keeps cycling transiently when every candidate refuses", async () => {
		install({ [LAN]: "close", [TUNNEL]: "close" });
		const socket = makeSocket([LAN, TUNNEL]);
		const closes: Array<[string, boolean]> = [];
		socket.onClose = (reason, willReconnect) => closes.push([reason, willReconnect]);
		socket.connect();
		expect(await until(() => FakeSocket.created.length >= 4)).toBe(true);
		// Never terminal: an all-refused cycle backs off and tries again.
		expect(closes.every(([, willReconnect]) => willReconnect)).toBe(true);
		socket.close();
	});
});
