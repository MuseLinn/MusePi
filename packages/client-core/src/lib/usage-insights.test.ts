import { describe, expect, test } from "bun:test";
import {
	billableTokensOf,
	CLASSIC_BOOKS,
	cacheHitRateFromBuckets,
	forecastQuotaLimit,
	formatTokenBookEquivalent,
	inferQuotaWindowMs,
	readCachedUsageMap,
	totalTokensOf,
} from "./usage-insights";

describe("usage-insights", () => {
	test("excludes cacheRead when computing billable tokens", () => {
		const buckets = { input: 1000, output: 500, cacheRead: 9000, cacheWrite: 200 };
		expect(billableTokensOf(buckets)).toBe(1700);
		expect(totalTokensOf(buckets)).toBe(10700);
		expect(cacheHitRateFromBuckets(buckets)).toBeCloseTo(9000 / 10200, 6);
		expect(cacheHitRateFromBuckets({ input: 0, output: 0 })).toBeNull();
	});

	test("picks a fitting classic book and distinguishes billable copy", () => {
		expect(formatTokenBookEquivalent(0, "zh-CN")).toBeNull();
		expect(formatTokenBookEquivalent(500, "zh-CN")).toBeNull();

		const large = formatTokenBookEquivalent(1_200_000_000, "zh-CN", { seed: 0.99 });
		expect(large?.book.key).toBe(CLASSIC_BOOKS.at(-1)?.key);
		expect(large?.text).toContain("你的 Token 用量相当于");

		const billable = formatTokenBookEquivalent(400_000, "en-US", { seed: 0.1, billable: true });
		expect(billable?.text).toContain("billable usage equals");
	});

	test("forecasts quota exhaustion pace across idle, ok, tight, and exhaust states", () => {
		const now = 1_700_000_000_000;
		const fiveH = 5 * 60 * 60 * 1000;

		const idle = forecastQuotaLimit(0.002, now + fiveH - 60_000, fiveH, now);
		expect(idle.status).toBe("idle");
		expect(idle.willExhaust).toBe(false);

		const tight = forecastQuotaLimit(0.55, now + fiveH * 0.6, fiveH, now);
		expect(tight.status).toBe("exhaust");
		expect(tight.willExhaust).toBe(true);
		expect(typeof tight.exhaustInMs).toBe("number");

		const healthy = forecastQuotaLimit(0.2, now + fiveH * 0.5, fiveH, now);
		expect(healthy.status).toBe("ok");
		expect(healthy.willExhaust).toBe(false);

		const expired = forecastQuotaLimit(0.1, now - 1000, fiveH, now);
		expect(expired.resetInMs).toBe(0);
	});

	test("infers window spans and survives malformed localStorage cache", () => {
		expect(inferQuotaWindowMs("Weekly limit")).toBe(7 * 24 * 60 * 60 * 1000);
		expect(inferQuotaWindowMs("5h rolling")).toBe(5 * 60 * 60 * 1000);
		expect(inferQuotaWindowMs("Daily")).toBe(24 * 60 * 60 * 1000);

		const prev = globalThis.localStorage;
		try {
			Object.defineProperty(globalThis, "localStorage", {
				configurable: true,
				value: { getItem: () => "{not-valid-json" },
			});
			expect(readCachedUsageMap()).toEqual({});
		} finally {
			Object.defineProperty(globalThis, "localStorage", { configurable: true, value: prev });
		}
	});
});
