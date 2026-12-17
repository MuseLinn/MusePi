/**
 * Memory-aware live-session budget for the daemon.
 *
 * The daemon keeps an `AgentSession` (agent loop, MCP clients, materialized
 * view, journal) alive per open conversation. Historically that set was
 * bounded by a fixed LRU cap (`MAX_LIVE_SESSIONS = 8`): a session-switching
 * GUI accumulated runtimes until the cap evicted the oldest idle ones.
 *
 * This module turns that cap into a budget that follows the process's actual
 * memory footprint:
 *
 * - The cap starts at {@link LIVE_BUDGET_BASE} (the old 8, also the fallback
 *   when no memory reading is available at all).
 * - Ample memory raises the cap one step per scan up to
 *   {@link LIVE_BUDGET_CEILING}, so a roomy machine keeps more conversations
 *   warm without forcing a fixed magic number on every user.
 * - Sustained memory pressure ({@link LIVE_BUDGET_CONTRACT_CONFIRMATIONS}
 *   consecutive scans at/above the high threshold) contracts the cap to
 *   {@link LIVE_BUDGET_FLOOR}. A single spike is ignored so GC / one large
 *   turn cannot evict every other idle conversation.
 * - The wide dead band between the low and high thresholds (hysteresis) holds
 *   the current budget, so readings drifting around a threshold do not flap.
 *
 * Pressure is the larger of:
 * - `heapUsed / heapLimit` (JS heap pressure; `heapLimit` comes from
 *   `node:v8.getHeapStatistics().heap_size_limit` when available), and
 * - `rss / rssBudget`, where `rssBudget` is a bounded share of total system
 *   memory (`clamp(systemTotal * 25%, 512 MiB, 4 GiB)`).
 *
 * Every metric is optional and every read is guarded: if the runtime/system
 * refuses a reading the pressure is `null` and the budget holds its previous
 * value (initial `8`), never throwing and never shrinking on garbage data.
 * System free memory is captured for diagnostics only — Linux `os.freemem()`
 * excludes reclaimable page cache, so treating it as a pressure input would
 * pin Linux daemons to the floor permanently.
 */

import * as os from "node:os";
import { getHeapStatistics } from "node:v8";

/** Conservative lower bound: two conversations stay warm even under pressure. */
export const LIVE_BUDGET_FLOOR = 2;
/** The historical fixed cap; startup/neutral/fallback budget. */
export const LIVE_BUDGET_BASE = 8;
/** Ceiling for genuinely roomy memory; expansion walks toward it in steps. */
export const LIVE_BUDGET_CEILING = 24;
/** At or below this pressure the budget may grow one step per scan. */
export const LIVE_BUDGET_LOW_PRESSURE = 0.55;
/** At or above this pressure the budget contracts after confirmation scans. */
export const LIVE_BUDGET_HIGH_PRESSURE = 0.8;
/** How much the budget grows per low-pressure scan. */
export const LIVE_BUDGET_EXPAND_STEP = 4;
/** Consecutive high-pressure scans required before contracting to the floor. */
export const LIVE_BUDGET_CONTRACT_CONFIRMATIONS = 2;
/** Share of system RAM the daemon process may use before RSS pressure is 1.0. */
export const LIVE_BUDGET_RSS_SHARE = 0.25;
/** RSS budget floor/ceiling for small and very large machines. */
export const LIVE_BUDGET_MIN_RSS_BUDGET = 512 * 1024 * 1024;
export const LIVE_BUDGET_MAX_RSS_BUDGET = 4 * 1024 * 1024 * 1024;

export interface LiveBudgetPolicy {
	floor: number;
	base: number;
	ceiling: number;
	lowPressure: number;
	highPressure: number;
	expandStep: number;
	contractConfirmations: number;
	rssShareOfSystem: number;
	minRssBudgetBytes: number;
	maxRssBudgetBytes: number;
}

export const LIVE_BUDGET_POLICY: LiveBudgetPolicy = {
	floor: LIVE_BUDGET_FLOOR,
	base: LIVE_BUDGET_BASE,
	ceiling: LIVE_BUDGET_CEILING,
	lowPressure: LIVE_BUDGET_LOW_PRESSURE,
	highPressure: LIVE_BUDGET_HIGH_PRESSURE,
	expandStep: LIVE_BUDGET_EXPAND_STEP,
	contractConfirmations: LIVE_BUDGET_CONTRACT_CONFIRMATIONS,
	rssShareOfSystem: LIVE_BUDGET_RSS_SHARE,
	minRssBudgetBytes: LIVE_BUDGET_MIN_RSS_BUDGET,
	maxRssBudgetBytes: LIVE_BUDGET_MAX_RSS_BUDGET,
};

/** All fields optional: a runtime/system read that is missing is simply ignored. */
export interface LiveBudgetMemorySample {
	rss?: number | null;
	heapUsed?: number | null;
	external?: number | null;
	arrayBuffers?: number | null;
	heapLimit?: number | null;
	systemTotal?: number | null;
	systemFree?: number | null;
}

export interface LiveBudgetPressureReading {
	/** max(heapPressure, rssPressure); null when neither input is available. */
	pressure: number | null;
	heapPressure: number | null;
	rssPressure: number | null;
	rssBudgetBytes: number | null;
}

export interface LiveBudgetState {
	budget: number;
	highPressureStreak: number;
}

export type LiveBudgetAction = "fallback" | "hold" | "expand" | "contract";

export interface LiveBudgetTransition {
	state: LiveBudgetState;
	reading: LiveBudgetPressureReading;
	action: LiveBudgetAction;
}

export type LiveDisposalReason = "idle-timeout" | "live-budget";

export interface LiveBudgetEvictionRecord {
	sessionId: string;
	reason: LiveDisposalReason;
	at: number;
	idleMs: number;
	liveCount: number;
	budget: number;
	pressure: number | null;
}

export interface LiveBudgetMemoryMetrics {
	rss: number | null;
	heapUsed: number | null;
	external: number | null;
	arrayBuffers: number | null;
	heapLimit: number | null;
	systemTotal: number | null;
	systemFree: number | null;
	rssBudgetBytes: number | null;
}

export interface LiveBudgetDiagnostics {
	liveCount: number;
	budget: number;
	/** null before the first scan has applied a policy decision. */
	action: LiveBudgetAction | null;
	pressure: number | null;
	pressureDetail: LiveBudgetPressureReading | null;
	memory: LiveBudgetMemoryMetrics | null;
	highPressureStreak: number;
	policy: LiveBudgetPolicy;
	limits: { idleTimeoutMs: number; scanIntervalMs: number };
	lastSampleAt: number | null;
	/** Newest first, bounded; scanner/timer evictions only. */
	recentEvictions: LiveBudgetEvictionRecord[];
}

function nonNegativeFinite(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function positiveFinite(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function finiteOr(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Sanitize overrides so an internal tuning value can never invert the policy. */
export function normalizeLiveBudgetPolicy(overrides: Partial<LiveBudgetPolicy> = {}): LiveBudgetPolicy {
	const merged = { ...LIVE_BUDGET_POLICY, ...overrides };
	const floor = Math.max(1, Math.floor(finiteOr(merged.floor, LIVE_BUDGET_POLICY.floor)));
	const ceiling = Math.max(floor, Math.floor(finiteOr(merged.ceiling, LIVE_BUDGET_POLICY.ceiling)));
	const base = Math.min(ceiling, Math.max(floor, Math.floor(finiteOr(merged.base, LIVE_BUDGET_POLICY.base))));
	let lowPressure = finiteOr(merged.lowPressure, LIVE_BUDGET_POLICY.lowPressure);
	let highPressure = finiteOr(merged.highPressure, LIVE_BUDGET_POLICY.highPressure);
	if (!(lowPressure > 0 && lowPressure < 1)) lowPressure = LIVE_BUDGET_POLICY.lowPressure;
	if (!(highPressure > lowPressure)) {
		highPressure = Math.min(0.99, Math.max(lowPressure + 0.05, LIVE_BUDGET_POLICY.highPressure));
	}
	const rssShareOfSystem =
		typeof merged.rssShareOfSystem === "number" &&
		Number.isFinite(merged.rssShareOfSystem) &&
		merged.rssShareOfSystem > 0 &&
		merged.rssShareOfSystem <= 1
			? merged.rssShareOfSystem
			: LIVE_BUDGET_POLICY.rssShareOfSystem;
	const minRssBudgetBytes = Math.max(1, finiteOr(merged.minRssBudgetBytes, LIVE_BUDGET_POLICY.minRssBudgetBytes));
	const maxRssBudgetBytes = Math.max(
		minRssBudgetBytes,
		finiteOr(merged.maxRssBudgetBytes, LIVE_BUDGET_POLICY.maxRssBudgetBytes),
	);
	return {
		floor,
		base,
		ceiling,
		lowPressure,
		highPressure,
		expandStep: Math.max(1, Math.floor(finiteOr(merged.expandStep, LIVE_BUDGET_POLICY.expandStep))),
		contractConfirmations: Math.max(
			1,
			Math.floor(finiteOr(merged.contractConfirmations, LIVE_BUDGET_POLICY.contractConfirmations)),
		),
		rssShareOfSystem,
		minRssBudgetBytes,
		maxRssBudgetBytes,
	};
}

function clampBudget(value: number, policy: LiveBudgetPolicy): number {
	const rounded = Math.round(finiteOr(value, policy.base));
	return Math.min(policy.ceiling, Math.max(policy.floor, rounded));
}

export function liveBudgetPressure(
	sample: LiveBudgetMemorySample | null | undefined,
	policy: LiveBudgetPolicy = LIVE_BUDGET_POLICY,
): LiveBudgetPressureReading {
	if (!sample) return { pressure: null, heapPressure: null, rssPressure: null, rssBudgetBytes: null };
	const rss = nonNegativeFinite(sample.rss);
	const heapUsed = nonNegativeFinite(sample.heapUsed);
	const heapLimit = positiveFinite(sample.heapLimit);
	const systemTotal = positiveFinite(sample.systemTotal);
	const rssBudgetBytes =
		systemTotal !== null
			? Math.min(policy.maxRssBudgetBytes, Math.max(policy.minRssBudgetBytes, systemTotal * policy.rssShareOfSystem))
			: null;
	const rssPressure = rss !== null && rssBudgetBytes !== null ? rss / rssBudgetBytes : null;
	const heapPressure = heapUsed !== null && heapLimit !== null ? heapUsed / heapLimit : null;
	const pressures = [rssPressure, heapPressure].filter((value): value is number => value !== null);
	return {
		pressure: pressures.length > 0 ? Math.max(...pressures) : null,
		heapPressure,
		rssPressure,
		rssBudgetBytes,
	};
}

/**
 * Apply one scanner tick to the budget state. Pure: callers pass the sampled
 * memory and previous state; the returned state is what the host persists.
 */
export function nextLiveBudgetState(
	previous: LiveBudgetState | undefined,
	sample: LiveBudgetMemorySample | null | undefined,
	policy: LiveBudgetPolicy = LIVE_BUDGET_POLICY,
): LiveBudgetTransition {
	const previousBudget = clampBudget(previous?.budget ?? policy.base, policy);
	const previousStreak =
		typeof previous?.highPressureStreak === "number" &&
		Number.isFinite(previous.highPressureStreak) &&
		previous.highPressureStreak > 0
			? Math.floor(previous.highPressureStreak)
			: 0;
	const reading = liveBudgetPressure(sample, policy);
	if (reading.pressure === null) {
		// No usable reading (unavailable sampler / malformed metrics): hold.
		return { state: { budget: previousBudget, highPressureStreak: 0 }, reading, action: "fallback" };
	}
	if (reading.pressure >= policy.highPressure) {
		const streak = previousStreak + 1;
		if (streak >= policy.contractConfirmations) {
			const budget = policy.floor;
			return {
				state: { budget, highPressureStreak: policy.contractConfirmations },
				reading,
				action: budget < previousBudget ? "contract" : "hold",
			};
		}
		return { state: { budget: previousBudget, highPressureStreak: streak }, reading, action: "hold" };
	}
	if (reading.pressure <= policy.lowPressure) {
		const budget = clampBudget(Math.min(policy.ceiling, previousBudget + policy.expandStep), policy);
		return { state: { budget, highPressureStreak: 0 }, reading, action: budget > previousBudget ? "expand" : "hold" };
	}
	return { state: { budget: previousBudget, highPressureStreak: 0 }, reading, action: "hold" };
}

export function liveBudgetMemoryMetrics(
	sample: LiveBudgetMemorySample | null | undefined,
	reading: LiveBudgetPressureReading | null | undefined,
): LiveBudgetMemoryMetrics | null {
	if (!sample) return null;
	return {
		rss: nonNegativeFinite(sample.rss),
		heapUsed: nonNegativeFinite(sample.heapUsed),
		external: nonNegativeFinite(sample.external),
		arrayBuffers: nonNegativeFinite(sample.arrayBuffers),
		heapLimit: positiveFinite(sample.heapLimit),
		systemTotal: positiveFinite(sample.systemTotal),
		systemFree: nonNegativeFinite(sample.systemFree),
		rssBudgetBytes: reading?.rssBudgetBytes ?? null,
	};
}

function readHeapLimitBytes(): number | null {
	try {
		const limit = getHeapStatistics().heap_size_limit;
		return positiveFinite(limit);
	} catch {
		return null;
	}
}

/**
 * Cross-platform runtime memory read. `process.memoryUsage()` exists in Node,
 * Bun and Electron's main process; heap limit and OS totals are best-effort
 * extras. Any failure degrades to null (the budget then falls back/holds).
 */
export function sampleLiveBudgetMemory(): LiveBudgetMemorySample | null {
	try {
		const usage = process.memoryUsage();
		const sample: LiveBudgetMemorySample = {
			rss: nonNegativeFinite(usage.rss),
			heapUsed: nonNegativeFinite(usage.heapUsed),
			external: nonNegativeFinite(usage.external),
			arrayBuffers: nonNegativeFinite(usage.arrayBuffers),
			heapLimit: readHeapLimitBytes(),
		};
		try {
			sample.systemTotal = positiveFinite(os.totalmem());
			sample.systemFree = nonNegativeFinite(os.freemem());
		} catch {
			// Process-only metrics still drive pressure.
		}
		return sample;
	} catch {
		return null;
	}
}
