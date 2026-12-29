import { describe, expect, test } from "bun:test";
import {
	normalizePairPlatform,
	PAIR_REQUEST_MAX_PENDING,
	PairRequestLimiter,
	PairRequests,
	sanitizePairDeviceName,
} from "@musepi/pi-coding-agent/collab/pair-requests";

describe("PairRequests", () => {
	test("creates sanitized requests with 6-digit verify codes", () => {
		const queue = new PairRequests({ ttlMs: 30_000 });
		const { request } = queue.create({
			deviceName: "  Mate\u0007 70   Pro\n",
			platform: "HarmonyOS",
			peerAddress: "192.168.1.42",
			now: 1_000,
		});
		expect(request.requestId.length).toBe(24);
		expect(request.deviceName).toBe("Mate 70 Pro");
		expect(request.platform).toBe("harmonyos");
		expect(request.peerAddress).toBe("192.168.1.42");
		expect(request.verifyCode).toMatch(/^\d{6}$/);
		expect(request.expiresAt).toBe(31_000);
		expect(queue.listPending(1_000)).toHaveLength(1);
		queue.clear();
	});

	test("sanitizes empty/long names and normalizes platforms", () => {
		expect(sanitizePairDeviceName("")).toBe("Nearby device");
		expect(sanitizePairDeviceName(null)).toBe("Nearby device");
		expect(sanitizePairDeviceName("x".repeat(80)).length).toBe(48);
		expect(normalizePairPlatform("ohos")).toBe("harmonyos");
		expect(normalizePairPlatform("ANDROID")).toBe("android");
		expect(normalizePairPlatform("toaster")).toBe("unknown");
	});

	test("resolves single-use approved/rejected/cancelled outcomes", async () => {
		const queue = new PairRequests({ ttlMs: 30_000 });
		const a = queue.create({ deviceName: "Phone A", platform: "android" });
		const b = queue.create({ deviceName: "Phone B", platform: "ios" });
		const c = queue.create({ deviceName: "Phone C", platform: "web" });

		expect(
			queue.resolve(a.request.requestId, { status: "approved", webLink: "ws://192.168.1.2:8300/r/abc" }),
		).not.toBeNull();
		expect(queue.resolve(a.request.requestId, { status: "rejected" })).toBeNull();
		expect(await a.wait).toEqual({ status: "approved", webLink: "ws://192.168.1.2:8300/r/abc" });

		queue.resolve(b.request.requestId, { status: "rejected", reason: "declined" });
		expect(await b.wait).toEqual({ status: "rejected", reason: "declined" });

		queue.cancel(c.request.requestId);
		expect(await c.wait).toEqual({ status: "cancelled" });
		expect(queue.size).toBe(0);
	});

	test("enforces max pending cap and prunes expired requests with callback", async () => {
		const expiredIds: string[] = [];
		const queue = new PairRequests({
			ttlMs: 2_000,
			maxPending: PAIR_REQUEST_MAX_PENDING,
			onExpired: req => expiredIds.push(req.requestId),
		});
		const created = Array.from({ length: PAIR_REQUEST_MAX_PENDING }, (_, idx) =>
			queue.create({ deviceName: `Device ${idx}`, now: 1_000 }),
		);
		expect(() => queue.create({ deviceName: "Overflow", now: 1_500 })).toThrow(/too many pending/i);

		expect(queue.listPending(3_000)).toEqual([]);
		expect(expiredIds.length).toBe(PAIR_REQUEST_MAX_PENDING);
		for (const item of created) {
			expect(await item.wait).toEqual({ status: "expired" });
		}
	});

	test("rate-limits per IP within sliding window", () => {
		const limiter = new PairRequestLimiter(10_000, 2, 2);
		expect(limiter.allowed("192.168.1.10", 0)).toBe(true);
		expect(limiter.allowed("192.168.1.10", 1_000)).toBe(true);
		expect(limiter.allowed("192.168.1.10", 2_000)).toBe(false);
		expect(limiter.allowed("192.168.1.11", 2_000)).toBe(true);
		expect(limiter.allowed("192.168.1.10", 11_000)).toBe(true);
	});
});
