import { describe, expect, test } from "bun:test";
import { normalizeLanPairOrigin, startLanPairRequest } from "../src/lib/lan-pair-request";

class FakeWebSocket {
	static OPEN = 1;
	static last: FakeWebSocket | null = null;
	url: string;
	readyState = 0;
	sent: string[] = [];
	closed = false;
	onopen: (() => void) | null = null;
	onmessage: ((ev: { data: string }) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: (() => void) | null = null;

	constructor(url: string) {
		this.url = url;
		FakeWebSocket.last = this;
	}
	send(data: string): void {
		this.sent.push(data);
	}
	close(): void {
		this.closed = true;
		this.readyState = 3;
	}
	triggerOpen(): void {
		this.readyState = 1;
		this.onopen?.();
	}
	triggerMessage(payload: unknown): void {
		this.onmessage?.({ data: JSON.stringify(payload) });
	}
}

describe("lan-pair-request", () => {
	test("normalizes host inputs to host:port", () => {
		expect(normalizeLanPairOrigin("192.168.1.9")).toBe("192.168.1.9:8301");
		expect(normalizeLanPairOrigin("http://192.168.1.9:18321/foo")).toBe("192.168.1.9:18321");
		expect(normalizeLanPairOrigin("")).toBeNull();
	});

	test("handles pending -> approved lifecycle", () => {
		let pendingCode = "";
		let approvedLink = "";
		startLanPairRequest({
			host: "192.168.1.20:8301",
			deviceName: "Pixel 9",
			platform: "android",
			WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
			onPending: info => {
				pendingCode = info.verifyCode;
			},
			onApproved: link => {
				approvedLink = link;
			},
			onRejected: () => {},
			onExpired: () => {},
			onUnsupported: () => {},
			onError: () => {},
		});
		const ws = FakeWebSocket.last!;
		ws.triggerOpen();
		expect(JSON.parse(ws.sent[0]!)).toEqual({
			method: "pair.request",
			params: { deviceName: "Pixel 9", platform: "android" },
		});
		ws.triggerMessage({
			result: {
				status: "pending",
				requestId: "req-1",
				verifyCode: "482917",
				expiresAt: Date.now() + 60_000,
				hostName: "Office-PC",
			},
		});
		expect(pendingCode).toBe("482917");
		ws.triggerMessage({
			event: "pair.decision",
			requestId: "req-1",
			status: "approved",
			webLink: "ws://192.168.1.20:8300/r/room123",
		});
		expect(approvedLink).toBe("ws://192.168.1.20:8300/r/room123");
		expect(ws.closed).toBe(true);
	});

	test("maps unsupported method to graceful fallback", () => {
		let unsupported = false;
		startLanPairRequest({
			host: "192.168.1.20",
			deviceName: "Web",
			platform: "web",
			WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
			onPending: () => {},
			onApproved: () => {},
			onRejected: () => {},
			onExpired: () => {},
			onUnsupported: () => {
				unsupported = true;
			},
			onError: () => {},
		});
		const ws = FakeWebSocket.last!;
		ws.triggerOpen();
		ws.triggerMessage({ error: { message: "unsupported method" } });
		expect(unsupported).toBe(true);
	});

	test("cancel sends pair.cancel with requestId and closes socket", () => {
		const handle = startLanPairRequest({
			host: "192.168.1.20",
			deviceName: "Mate",
			platform: "harmonyos",
			WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
			onPending: () => {},
			onApproved: () => {},
			onRejected: () => {},
			onExpired: () => {},
			onUnsupported: () => {},
			onError: () => {},
		});
		const ws = FakeWebSocket.last!;
		ws.triggerOpen();
		ws.triggerMessage({
			result: { status: "pending", requestId: "req-cancel", verifyCode: "112233", expiresAt: Date.now() + 60_000 },
		});
		handle.cancel();
		expect(JSON.parse(ws.sent[1]!)).toEqual({ method: "pair.cancel", params: { requestId: "req-cancel" } });
		expect(ws.closed).toBe(true);
	});
});
