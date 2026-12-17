import { describe, expect, test } from "bun:test";
import {
	LIVE_BUDGET_BASE,
	LIVE_BUDGET_CEILING,
	LIVE_BUDGET_FLOOR,
	LIVE_BUDGET_POLICY,
	type LiveBudgetMemorySample,
	type LiveBudgetState,
	liveBudgetMemoryMetrics,
	liveBudgetPressure,
	nextLiveBudgetState,
	normalizeLiveBudgetPolicy,
} from "../../src/daemon/live-budget";
import { type IdleCandidate, planIdleDisposal } from "../../src/daemon/server";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const TIMEOUT = 30 * 60 * 1000;
const NOW = 1_000_000;

/** 16 GiB system total => default rss budget = 4 GiB. */
function sampleAt(rssRatio: number, extra: Partial<LiveBudgetMemorySample> = {}): LiveBudgetMemorySample {
	return {
		rss: 4 * GiB * rssRatio,
		heapUsed: 64 * MiB,
		external: 16 * MiB,
		arrayBuffers: 4 * MiB,
		heapLimit: 2 * GiB,
		systemTotal: 16 * GiB,
		systemFree: 8 * GiB,
		...extra,
	};
}

const AMPLE = sampleAt(0.0625);
const MID = sampleAt(0.65);
const HIGH = sampleAt(0.85);
const LOW = sampleAt(0.25);

function idle(ageMs: number, extra: Partial<IdleCandidate> = {}): IdleCandidate {
	return { lastActivity: NOW - ageMs, ...extra };
}

describe("live-budget policy constants", () => {
	test("keeps the historical 8 as base/fallback, with a bounded floor and ceiling", () => {
		expect(LIVE_BUDGET_POLICY.base).toBe(LIVE_BUDGET_BASE);
		expect(LIVE_BUDGET_BASE).toBe(8);
		expect(LIVE_BUDGET_POLICY.floor).toBe(LIVE_BUDGET_FLOOR);
		expect(LIVE_BUDGET_FLOOR).toBe(2);
		expect(LIVE_BUDGET_POLICY.ceiling).toBe(LIVE_BUDGET_CEILING);
		expect(LIVE_BUDGET_CEILING).toBeGreaterThan(LIVE_BUDGET_BASE);
		expect(LIVE_BUDGET_POLICY.lowPressure).toBeLessThan(LIVE_BUDGET_POLICY.highPressure);
	});

	test("normalizes invalid overrides instead of inverting thresholds or bounds", () => {
		const policy = normalizeLiveBudgetPolicy({
			floor: 0,
			base: -5,
			ceiling: 0,
			lowPressure: 1.5,
			highPressure: 0.1,
			expandStep: 0,
			contractConfirmations: 0,
			rssShareOfSystem: 2,
			minRssBudgetBytes: -1,
			maxRssBudgetBytes: 0,
		});
		expect(policy.floor).toBe(1);
		expect(policy.base).toBe(1);
		expect(policy.ceiling).toBeGreaterThanOrEqual(policy.base);
		expect(policy.lowPressure).toBeGreaterThan(0);
		expect(policy.lowPressure).toBeLessThan(1);
		expect(policy.highPressure).toBeGreaterThan(policy.lowPressure);
		expect(policy.expandStep).toBeGreaterThanOrEqual(1);
		expect(policy.contractConfirmations).toBeGreaterThanOrEqual(1);
		expect(policy.rssShareOfSystem).toBe(LIVE_BUDGET_POLICY.rssShareOfSystem);
		expect(policy.minRssBudgetBytes).toBeGreaterThan(0);
		expect(policy.maxRssBudgetBytes).toBeGreaterThanOrEqual(policy.minRssBudgetBytes);
	});
});

describe("liveBudgetPressure", () => {
	test("uses the larger of RSS-vs-system share and heap-used-vs-heap-limit", () => {
		const reading = liveBudgetPressure(AMPLE);
		expect(reading.rssBudgetBytes).toBe(4 * GiB);
		expect(reading.rssPressure).toBeCloseTo(0.0625);
		expect(reading.heapPressure).toBeCloseTo(64 / 2048);
		expect(reading.pressure).toBeCloseTo(0.0625);
	});

	test("clamps the RSS budget between 512 MiB and 4 GiB", () => {
		expect(liveBudgetPressure({ rss: 0, systemTotal: 1 * GiB }).rssBudgetBytes).toBe(512 * MiB);
		expect(liveBudgetPressure({ rss: 0, systemTotal: 64 * GiB }).rssBudgetBytes).toBe(4 * GiB);
	});

	test("falls back to heap pressure when system total is unavailable, and to null when nothing is usable", () => {
		const heapOnly = liveBudgetPressure({ heapUsed: 0.9 * GiB, heapLimit: 1 * GiB });
		expect(heapOnly.rssPressure).toBeNull();
		expect(heapOnly.heapPressure).toBeCloseTo(0.9);
		expect(heapOnly.pressure).toBeCloseTo(0.9);

		for (const sample of [null, {}, { rss: Number.NaN, heapUsed: -1 }, { rss: 100, systemTotal: 0 }]) {
			expect(liveBudgetPressure(sample).pressure).toBeNull();
		}
	});

	test("maps raw counters (including external/arrayBuffers) into diagnostics metrics", () => {
		const reading = liveBudgetPressure(AMPLE);
		expect(liveBudgetMemoryMetrics(AMPLE, reading)).toEqual({
			rss: 4 * GiB * 0.0625,
			heapUsed: 64 * MiB,
			external: 16 * MiB,
			arrayBuffers: 4 * MiB,
			heapLimit: 2 * GiB,
			systemTotal: 16 * GiB,
			systemFree: 8 * GiB,
			rssBudgetBytes: 4 * GiB,
		});
		expect(liveBudgetMemoryMetrics(null, reading)).toBeNull();
	});
});

describe("nextLiveBudgetState", () => {
	test("ample memory expands one step per scan from the old 8 to the ceiling, then holds", () => {
		let state: LiveBudgetState | undefined;
		const trace: Array<[number, string]> = [];
		for (let i = 0; i < 5; i++) {
			const transition = nextLiveBudgetState(state, AMPLE);
			state = transition.state;
			trace.push([state.budget, transition.action]);
		}
		expect(trace).toEqual([
			[12, "expand"],
			[16, "expand"],
			[20, "expand"],
			[24, "expand"],
			[24, "hold"],
		]);
		expect(state?.budget).toBe(LIVE_BUDGET_CEILING);
	});

	test("sustained high RSS pressure contracts to the floor; a single spike only records a streak", () => {
		const first = nextLiveBudgetState(undefined, HIGH);
		expect(first.reading.pressure).toBeCloseTo(0.85);
		expect(first.state).toEqual({ budget: 8, highPressureStreak: 1 });
		expect(first.action).toBe("hold");

		const second = nextLiveBudgetState(first.state, HIGH);
		expect(second.state.budget).toBe(2);
		expect(second.action).toBe("contract");

		const third = nextLiveBudgetState(second.state, HIGH);
		expect(third.state.budget).toBe(2);
		expect(third.action).toBe("hold");
	});

	test("heap pressure alone contracts when the system total is missing", () => {
		const heapHigh = { heapUsed: 900 * MiB, heapLimit: 1 * GiB };
		const first = nextLiveBudgetState(undefined, heapHigh);
		expect(first.action).toBe("hold");
		const second = nextLiveBudgetState(first.state, heapHigh);
		expect(second.state.budget).toBe(LIVE_BUDGET_FLOOR);
		expect(second.action).toBe("contract");
	});

	test("dead band holds the budget and a mid reading resets a pending high-pressure streak", () => {
		const state: LiveBudgetState = { budget: 16, highPressureStreak: 0 };

		const mid = nextLiveBudgetState(state, MID);
		expect(mid.state.budget).toBe(16);
		expect(mid.action).toBe("hold");
		expect(mid.state.highPressureStreak).toBe(0);

		const highOnce = nextLiveBudgetState(state, HIGH);
		expect(highOnce.state.budget).toBe(16);
		expect(highOnce.state.highPressureStreak).toBe(1);
		expect(highOnce.action).toBe("hold");

		const recovered = nextLiveBudgetState(highOnce.state, MID);
		expect(recovered.state.budget).toBe(16);
		expect(recovered.state.highPressureStreak).toBe(0);

		const highAgain = nextLiveBudgetState(recovered.state, HIGH);
		expect(highAgain.state.budget).toBe(16);
		expect(highAgain.state.highPressureStreak).toBe(1);
		expect(highAgain.action).toBe("hold");

		const low = nextLiveBudgetState(state, LOW);
		expect(low.state.budget).toBe(20);
		expect(low.action).toBe("expand");
		expect(low.state.highPressureStreak).toBe(0);
	});

	test("unknown or malformed readings fall back to 8 initially and hold a previous budget afterwards", () => {
		for (const sample of [null, {}, { rss: Number.NaN, heapUsed: -1 }, { rss: 100, systemTotal: 0 }]) {
			const initial = nextLiveBudgetState(undefined, sample);
			expect(initial.state).toEqual({ budget: 8, highPressureStreak: 0 });
			expect(initial.action).toBe("fallback");
			expect(initial.reading.pressure).toBeNull();

			const held = nextLiveBudgetState({ budget: 14, highPressureStreak: 1 }, sample);
			expect(held.state).toEqual({ budget: 14, highPressureStreak: 0 });
			expect(held.action).toBe("fallback");
		}
	});

	test("honors custom thresholds and a single confirmation when configured internally", () => {
		const custom = normalizeLiveBudgetPolicy({
			floor: 3,
			base: 9,
			ceiling: 12,
			lowPressure: 0.4,
			highPressure: 0.7,
			expandStep: 2,
			contractConfirmations: 1,
		});
		const contracted = nextLiveBudgetState(undefined, HIGH, custom);
		expect(contracted.state.budget).toBe(3);
		expect(contracted.action).toBe("contract");

		const expanded = nextLiveBudgetState(undefined, sampleAt(0.2), custom);
		expect(expanded.state.budget).toBe(11);
		expect(expanded.action).toBe("expand");
	});
});

describe("memory budget + idle disposal plan", () => {
	test("a tight budget evicts the oldest idle sessions only; working sessions are never evicted", () => {
		const sessions: [string, IdleCandidate][] = [];
		for (let i = 0; i < 10; i++) sessions.push([`idle-${i}`, idle((i + 1) * 1_000)]);
		sessions.push(["busy-stream", idle(999_000, { agentSession: { isStreaming: true } })]);
		sessions.push(["busy-tool", idle(998_000, { activeToolCalls: { size: 1 } })]);

		// Roomy memory: budget 8 -> 12, exactly the live count, so nothing is evicted.
		const expanded = nextLiveBudgetState(undefined, AMPLE);
		expect(expanded.state.budget).toBe(12);
		expect(planIdleDisposal(sessions, NOW, TIMEOUT, expanded.state.budget)).toEqual([]);

		// High pressure from the base budget: the first scan only records the
		// streak (budget still 8), yet 12 > 8 already trims the 4 oldest idle.
		let transition = nextLiveBudgetState(undefined, HIGH);
		expect(transition.state.budget).toBe(8);
		let decisions = planIdleDisposal(sessions, NOW, TIMEOUT, transition.state.budget);
		expect(decisions.map(decision => decision.sessionId)).toEqual(["idle-9", "idle-8", "idle-7", "idle-6"]);
		expect(decisions.every(decision => decision.reason === "live-budget")).toBe(true);

		// Second high scan contracts to the floor (2): the remaining idle
		// sessions go oldest first; the busy sessions stay even though they are older.
		const afterFirstScan = sessions.filter(([id]) => !decisions.some(decision => decision.sessionId === id));
		transition = nextLiveBudgetState(transition.state, HIGH);
		expect(transition.state.budget).toBe(2);
		decisions = planIdleDisposal(afterFirstScan, NOW, TIMEOUT, transition.state.budget);
		expect(decisions.map(decision => decision.sessionId)).toEqual([
			"idle-5",
			"idle-4",
			"idle-3",
			"idle-2",
			"idle-1",
			"idle-0",
		]);
		expect(decisions.every(decision => decision.reason === "live-budget")).toBe(true);
		expect(decisions.some(decision => decision.sessionId.startsWith("busy"))).toBe(false);
	});

	test("working sessions alone exceeding the budget are all preserved", () => {
		const sessions: [string, IdleCandidate][] = [
			["busy-1", idle(50_000, { agentSession: { isStreaming: true } })],
			["busy-2", idle(40_000, { activeToolCalls: { size: 1 } })],
			["busy-3", idle(30_000, { goalController: { continuationPending: true } })],
			["busy-4", idle(20_000, { agentSession: { isCompacting: true } })],
		];
		expect(planIdleDisposal(sessions, NOW, TIMEOUT, LIVE_BUDGET_FLOOR)).toEqual([]);
	});
});
