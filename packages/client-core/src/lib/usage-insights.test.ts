import { describe, expect, test } from "bun:test";
import {
	billableTokensOf,
	cacheHitRateFromBuckets,
	CLASSIC_BOOKS,
	forecastQuotaLimit,
	formatTokenBookEquivalent,
	groupModelsByBaseFamily,
	inferQuotaWindowMs,
	QuotaPaceTracker,
	readCachedUsageMap,
	splitModelBaseAndVariant,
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

	test("infers window spans, protects weekly <6h anchors, and survives malformed cache", () => {
		const now = 1_700_000_000_000;
		const weekMs = 7 * 24 * 60 * 60 * 1000;
		expect(inferQuotaWindowMs("Weekly limit")).toBe(weekMs);
		expect(inferQuotaWindowMs("5h rolling")).toBe(5 * 60 * 60 * 1000);
		expect(inferQuotaWindowMs("Daily")).toBe(24 * 60 * 60 * 1000);
		// Explicit weekly durationMs or windowId wins even when reset is < 6h away.
		expect(
			inferQuotaWindowMs("Limit", {
				durationMs: weekMs,
				resetsAtMs: now + 3 * 3_600_000,
				nowMs: now,
			}),
		).toBe(weekMs);
		expect(
			inferQuotaWindowMs("Limit", {
				windowId: "weekly",
				resetsAtMs: now + 2 * 3_600_000,
				nowMs: now,
			}),
		).toBe(weekMs);
		// Ambiguous label with >6h remaining reset does not collapse to 5h.
		expect(
			inferQuotaWindowMs("Pool A", {
				resetsAtMs: now + 3 * 24 * 3_600_000,
				nowMs: now,
			}),
		).toBe(weekMs);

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

	test("exposes expected pace fractions and smooths bursts with QuotaPaceTracker", () => {
		const t0 = 1_700_000_000_000;
		const fiveH = 5 * 3_600_000;
		const weekMs = 7 * 24 * 3_600_000;
		const tracker = new QuotaPaceTracker();

		// Cold start at halfway through a 5h window gives exact 50% linear mark.
		const cold = tracker.observe("codex:5h", 0.62, t0 + fiveH / 2, fiveH, t0);
		expect(cold.expectedUsedFraction).toBeCloseTo(0.5, 3);
		expect(cold.expectedRemainingFraction).toBeCloseTo(0.5, 3);
		expect(cold.paceTrend).toBe("fast");

		// Active burst drops remaining fast -> exhaust detected (keep absolute resetsAtMs fixed).
		const fiveHReset = t0 + fiveH / 2;
		const burst = tracker.observe("codex:5h", 0.72, fiveHReset, fiveH, t0 + 20 * 60_000);
		expect(burst.willExhaust).toBe(true);
		expect(burst.status).toBe("exhaust");

		// Idle for 35 min decays false depletion back down.
		const decayed = tracker.observe("codex:5h", 0.72, fiveHReset, fiveH, t0 + 55 * 60_000);
		expect(decayed.willExhaust).toBe(false);

		// Reset jump clears old history cleanly.
		const afterReset = tracker.observe("codex:5h", 0.01, t0 + fiveH + 55 * 60_000, fiveH, t0 + 56 * 60_000);
		expect(afterReset.willExhaust).toBe(false);
		expect(afterReset.status).toBe("idle");

		// Weekly pool high-remaining guard avoids over-eager exhaustion alert on small drop.
		const weeklyReset = t0 + weekMs - 3_600_000;
		const w0 = tracker.observe("claude:weekly", 0.05, weeklyReset, weekMs, t0);
		expect(w0.status).not.toBe("exhaust");
		const w1 = tracker.observe("claude:weekly", 0.08, weeklyReset, weekMs, t0 + 40 * 60_000);
		expect(w1.willExhaust).toBe(false);
	});

	test("splits effort suffixes and groups models by base family", () => {
		expect(splitModelBaseAndVariant("Gemini Helium (High)")).toEqual({
			base: "Gemini Helium",
			variant: "High",
		});
		expect(splitModelBaseAndVariant("claude-opus-4-6-xhigh")).toEqual({
			base: "claude-opus-4-6",
			variant: "XHigh",
		});
		expect(splitModelBaseAndVariant("claude-sonnet-4-5")).toEqual({
			base: "claude-sonnet-4-5",
			variant: null,
		});

		const groups = groupModelsByBaseFamily([
			{ id: "a", label: "Gemini Helium (Low)", calls: 3, tokens: 300 },
			{ id: "b", label: "Gemini Helium (High)", calls: 5, tokens: 900 },
			{ id: "c", label: "claude-sonnet-4-5", calls: 4, tokens: 700 },
		]);
		expect(groups.length).toBe(2);
		expect(groups[0]?.label).toBe("Gemini Helium");
		expect(groups[0]?.tokens).toBe(1200);
		expect(groups[0]?.calls).toBe(8);
		expect(groups[0]?.variants.map(v => v.variantLabel)).toEqual(["High", "Low"]);
		expect(groups[1]?.label).toBe("claude-sonnet-4-5");
		expect(groups[1]?.variants.length).toBe(1);
	});
});
