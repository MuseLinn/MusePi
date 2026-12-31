/**
 * Pure usage-insight helpers: book token equivalents, billable-token
 * accounting, linear quota-depletion forecasts, welcome-stats preference,
 * and safe cached dashboard reads. Clean-room Apache-2.0 implementation.
 */

export type UsageMetricMode = "all" | "billable";
export type WelcomeStatsMode = "compact" | "expanded" | "hidden";
export type QuotaPaceStatus = "idle" | "ok" | "tight" | "exhaust";
export type QuotaPaceTrend = "fast" | "on_track" | "slow" | "idle";

export const DASHBOARD_CACHE_KEY = "musepi-gui-usage-stats";
export const WELCOME_STATS_MODE_KEY = "musepi-gui-welcome-stats";
export const WELCOME_STATS_MINI_MODE_KEY = "musepi-gui-welcome-stats-mini";
export const WELCOME_STATS_CHANGED_EVENT = "musepi-welcome-stats-changed";
export const USAGE_METRIC_MODE_KEY = "musepi-gui-usage-metric-mode";
export const USAGE_METRIC_MODE_CHANGED_EVENT = "musepi-usage-metric-mode-changed";

export interface ClassicBook {
	readonly key: string;
	readonly tokens: number;
	readonly zh: string;
	readonly en: string;
}

/**
 * Curated literature catalog for intuitive token comparisons.
 * Counts are rough prose-length estimates (not exact tokenizer counts).
 */
export const CLASSIC_BOOKS: readonly ClassicBook[] = [
	{ key: "tao", tokens: 7600, zh: "《道德经》", en: "Tao Te Ching" },
	{ key: "prince-little", tokens: 19500, zh: "《小王子》", en: "The Little Prince" },
	{ key: "metamorphosis", tokens: 27600, zh: "《变形记》", en: "Metamorphosis" },
	{ key: "alice", tokens: 37200, zh: "《爱丽丝漫游奇境》", en: "Alice's Adventures in Wonderland" },
	{ key: "animal-farm", tokens: 39000, zh: "《动物农场》", en: "Animal Farm" },
	{ key: "old-man-sea", tokens: 40000, zh: "《老人与海》", en: "The Old Man and the Sea" },
	{ key: "gatsby", tokens: 65800, zh: "《了不起的盖茨比》", en: "The Great Gatsby" },
	{ key: "prince", tokens: 66700, zh: "《君主论》", en: "The Prince" },
	{ key: "meditations", tokens: 97000, zh: "《沉思录》", en: "Meditations" },
	{ key: "frankenstein", tokens: 97900, zh: "《弗兰肯斯坦》", en: "Frankenstein" },
	{ key: "to-live", tokens: 115000, zh: "《活着》", en: "To Live" },
	{ key: "hobbit", tokens: 123000, zh: "《霍比特人》", en: "The Hobbit" },
	{ key: "1984", tokens: 136300, zh: "《一九八四》", en: "Nineteen Eighty-Four" },
	{ key: "walden", tokens: 152700, zh: "《瓦尔登湖》", en: "Walden" },
	{ key: "pride", tokens: 171700, zh: "《傲慢与偏见》", en: "Pride and Prejudice" },
	{ key: "solitude", tokens: 190000, zh: "《百年孤独》", en: "One Hundred Years of Solitude" },
	{ key: "three-body", tokens: 202000, zh: "《三体》", en: "The Three-Body Problem" },
	{ key: "jane-eyre", tokens: 256200, zh: "《简·爱》", en: "Jane Eyre" },
	{ key: "crime", tokens: 285000, zh: "《罪与罚》", en: "Crime and Punishment" },
	{ key: "moby-dick", tokens: 306500, zh: "《白鲸》", en: "Moby-Dick" },
	{ key: "dark-forest", tokens: 307000, zh: "《三体Ⅱ·黑暗森林》", en: "The Dark Forest" },
	{ key: "deaths-end", tokens: 336000, zh: "《三体Ⅲ·死神永生》", en: "Death's End" },
	{ key: "karamazov", tokens: 487600, zh: "《卡拉马佐夫兄弟》", en: "The Brothers Karamazov" },
	{ key: "don-quixote", tokens: 574200, zh: "《堂吉诃德》", en: "Don Quixote" },
	{ key: "lotr", tokens: 625000, zh: "《魔戒》", en: "The Lord of the Rings" },
	{ key: "three-kingdoms", tokens: 638000, zh: "《三国演义》", en: "Romance of the Three Kingdoms" },
	{ key: "monte-cristo", tokens: 651100, zh: "《基督山伯爵》", en: "The Count of Monte Cristo" },
	{ key: "war-peace", tokens: 769000, zh: "《战争与和平》", en: "War and Peace" },
	{ key: "journey-west", tokens: 783200, zh: "《西游记》", en: "Journey to the West" },
	{ key: "miserables", tokens: 801800, zh: "《悲惨世界》", en: "Les Misérables" },
	{ key: "red-chamber", tokens: 904000, zh: "《红楼梦》", en: "Dream of the Red Chamber" },
	{ key: "water-margin", tokens: 958200, zh: "《水浒传》", en: "Water Margin" },
	{ key: "ordinary-world", tokens: 998000, zh: "《平凡的世界》", en: "Ordinary World" },
	{ key: "lost-time", tokens: 1647000, zh: "《追忆似水年华》", en: "In Search of Lost Time" },
];

export interface TokenBuckets {
	input: number;
	output: number;
	cacheRead?: number;
	cacheWrite?: number;
	totalTokens?: number;
}

export function billableTokensOf(buckets: TokenBuckets): number {
	const input = Number.isFinite(buckets.input) ? Math.max(0, buckets.input) : 0;
	const output = Number.isFinite(buckets.output) ? Math.max(0, buckets.output) : 0;
	const cacheWrite = Number.isFinite(buckets.cacheWrite ?? 0) ? Math.max(0, buckets.cacheWrite ?? 0) : 0;
	return input + cacheWrite + output;
}

export function totalTokensOf(buckets: TokenBuckets): number {
	if (typeof buckets.totalTokens === "number" && Number.isFinite(buckets.totalTokens) && buckets.totalTokens >= 0) {
		return buckets.totalTokens;
	}
	const cacheRead = Number.isFinite(buckets.cacheRead ?? 0) ? Math.max(0, buckets.cacheRead ?? 0) : 0;
	return billableTokensOf(buckets) + cacheRead;
}

export function tokensForMode(buckets: TokenBuckets, mode: UsageMetricMode): number {
	return mode === "billable" ? billableTokensOf(buckets) : totalTokensOf(buckets);
}

export interface BookEquivalentResult {
	book: ClassicBook;
	copies: number;
	text: string;
}

export function formatTokenBookEquivalent(
	tokens: number,
	locale: string,
	options?: { seed?: number; billable?: boolean },
): BookEquivalentResult | null {
	if (!Number.isFinite(tokens) || tokens <= 0) return null;
	const seedRaw = options?.seed ?? 0.37;
	const seed = Number.isFinite(seedRaw) ? Math.max(0, Math.min(0.999999, seedRaw)) : 0.37;

	let idx = Math.min(CLASSIC_BOOKS.length - 1, Math.floor(seed * CLASSIC_BOOKS.length));
	while (idx >= 0 && tokens < CLASSIC_BOOKS[idx].tokens) {
		idx -= 1;
	}
	if (idx < 0) return null;

	const book = CLASSIC_BOOKS[idx];
	const copies = Math.max(1, Math.round(tokens / book.tokens));
	const countLabel = copies.toLocaleString("en-US");
	const isZh = locale.toLowerCase().startsWith("zh");
	const text = isZh
		? options?.billable
			? `计费 Token 用量相当于 ${countLabel} 本${book.zh}。`
			: `你的 Token 用量相当于 ${countLabel} 本${book.zh}。`
		: options?.billable
			? `Your billable usage equals ~${countLabel}× ${book.en}.`
			: `You've used ~${countLabel}× the tokens in ${book.en}.`;
	return { book, copies, text };
}

export interface QuotaForecast {
	remainingFraction: number;
	endRemainingFraction: number;
	expectedUsedFraction: number | null;
	expectedRemainingFraction: number | null;
	willExhaust: boolean;
	exhaustInMs: number | null;
	paceRatio: number;
	paceTrend: QuotaPaceTrend;
	status: QuotaPaceStatus;
	resetInMs: number;
}

export interface InferQuotaWindowOptions {
	durationMs?: number | null;
	windowId?: string | null;
	resetsAtMs?: number | null;
	nowMs?: number;
}

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;
const WEEKLY_GUARD_MIN_MS = 6 * 60 * 60 * 1000;

export function inferQuotaWindowMs(labelOrId: string | null | undefined, options?: InferQuotaWindowOptions): number {
	const durationMs = options?.durationMs;
	if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0) {
		return durationMs;
	}
	const combined = [options?.windowId, labelOrId].filter(Boolean).join(" ").toLowerCase();
	if (/month|月|30d|30\s*day/.test(combined)) return MONTH_MS;
	if (/week|周|7d|7\s*day/.test(combined)) return WEEK_MS;
	if (/day|daily|日|天|24h/.test(combined)) return DAY_MS;
	if (/1h|hour|小时/.test(combined) && !/5h|5\s*h|5\s*小/.test(combined)) return 60 * 60 * 1000;
	// Guard ambiguous labels whose remaining reset horizon clearly exceeds a 5h rolling pool.
	const resetsAtMs = options?.resetsAtMs;
	const nowMs = options?.nowMs ?? Date.now();
	if (typeof resetsAtMs === "number" && Number.isFinite(resetsAtMs) && resetsAtMs - nowMs > WEEKLY_GUARD_MIN_MS) {
		return resetsAtMs - nowMs > 2 * DAY_MS ? WEEK_MS : DAY_MS;
	}
	return FIVE_HOURS_MS;
}

function clamp01(value: number): number {
	return Math.max(0, Math.min(1, value));
}

function resolvePaceTrend(used: number, expectedUsed: number, spanMs: number): QuotaPaceTrend {
	if (used < 0.005 && expectedUsed < 0.05) return "idle";
	const tolerance = spanMs >= WEEK_MS ? 0.1 : 0.06;
	const delta = used - expectedUsed;
	if (delta > tolerance) return "fast";
	if (delta < -tolerance) return "slow";
	return "on_track";
}

export function forecastQuotaLimit(
	usedFraction: number,
	resetsAtMs: number | null | undefined,
	windowSpanMs: number,
	nowMs = Date.now(),
): QuotaForecast {
	const used = Number.isFinite(usedFraction) ? clamp01(usedFraction) : 0;
	const remaining = clamp01(1 - used);
	const span = Number.isFinite(windowSpanMs) && windowSpanMs > 0 ? windowSpanMs : FIVE_HOURS_MS;

	if (typeof resetsAtMs !== "number" || !Number.isFinite(resetsAtMs) || resetsAtMs <= nowMs) {
		return {
			remainingFraction: remaining,
			endRemainingFraction: remaining,
			expectedUsedFraction: null,
			expectedRemainingFraction: null,
			willExhaust: remaining <= 0.005,
			exhaustInMs: remaining <= 0.005 ? 0 : null,
			paceRatio: 0,
			paceTrend: "idle",
			status: remaining <= 0.005 ? "exhaust" : used < 0.01 ? "idle" : "ok",
			resetInMs: 0,
		};
	}

	const leftMs = Math.max(0, Math.min(span, resetsAtMs - nowMs));
	const elapsedMs = Math.max(0, span - leftMs);
	const expectedUsed = clamp01(elapsedMs / span);
	const expectedRemaining = clamp01(1 - expectedUsed);

	if (used < 0.005 || elapsedMs < 3 * 60 * 1000) {
		return {
			remainingFraction: remaining,
			endRemainingFraction: remaining,
			expectedUsedFraction: expectedUsed,
			expectedRemainingFraction: expectedRemaining,
			willExhaust: remaining <= 0.005,
			exhaustInMs: remaining <= 0.005 ? 0 : null,
			paceRatio: 0,
			paceTrend: remaining <= 0.005 ? "fast" : "idle",
			status: remaining <= 0.005 ? "exhaust" : "idle",
			resetInMs: leftMs,
		};
	}

	const isWeekly = span >= WEEK_MS;
	const minElapsed = isWeekly ? 6 * 60 * 60 * 1000 : 15 * 60 * 1000;
	const burnPerMs = used / Math.max(elapsedMs, minElapsed);
	const endRemaining = clamp01(remaining - burnPerMs * leftMs);
	const paceRatio = Number((used / Math.max(expectedUsed, 0.02)).toFixed(2));
	const toZeroMs = burnPerMs > 0 ? remaining / burnPerMs : Number.POSITIVE_INFINITY;
	const earlyWeeklyCalm = isWeekly && elapsedMs < 6 * 60 * 60 * 1000 && remaining > 0.72;
	const willExhaust = remaining <= 0.01 || (!earlyWeeklyCalm && toZeroMs < leftMs * 0.95 && used >= 0.06);
	const paceTrend = resolvePaceTrend(used, expectedUsed, span);

	return {
		remainingFraction: remaining,
		endRemainingFraction: endRemaining,
		expectedUsedFraction: expectedUsed,
		expectedRemainingFraction: expectedRemaining,
		willExhaust,
		exhaustInMs: willExhaust && Number.isFinite(toZeroMs) ? Math.max(0, Math.round(toZeroMs)) : null,
		paceRatio,
		paceTrend,
		status: willExhaust ? "exhaust" : paceRatio > 1.18 && used >= 0.05 ? "tight" : used < 0.01 ? "idle" : "ok",
		resetInMs: leftMs,
	};
}

// ── Passive in-memory sliding-window quota pace tracker ─────────────────────

interface PaceSample {
	ts: number;
	remaining: number;
	resetMs: number | null;
}

interface PacePoolEntry {
	samples: PaceSample[];
}

const PACE_MAX_SAMPLES = 24;
const PACE_RESET_REM_RISE = 0.01;
const PACE_RESET_JUMP_MS = 5 * 60 * 1000;
const PACE_SHORT_MIN_SPAN_MS = 10 * 60 * 1000;
const PACE_SHORT_MAX_SPAN_MS = 90 * 60 * 1000;
const PACE_SHORT_EXTREME_SPAN_MS = 3 * 60 * 1000;
const PACE_WEEKLY_MIN_SPAN_MS = 30 * 60 * 1000;
const PACE_WEEKLY_EXTREME_SPAN_MS = 15 * 60 * 1000;
const PACE_WEEKLY_DUTY_FULL_MS = 6 * 60 * 60 * 1000;
const PACE_NORMAL_DROP_MIN = 0.02;
const PACE_EXTREME_DROP_MIN = 0.08;
const PACE_DEPLETING_SOON_MS = 2 * 60 * 60 * 1000;
const PACE_IDLE_LOOKBACK_MS = 30 * 60 * 1000;
const PACE_IDLE_DROP_EPS = 0.001;

/**
 * Passive in-memory sliding-window burn-rate tracker (zero timers, zero disk
 * writes, zero extra RPCs). Smooths short bursts on both 5h and weekly pools,
 * resets cleanly when a cycle rolls over, and decays back to idle after 30 min
 * without active consumption.
 */
export class QuotaPaceTracker {
	readonly #pools = new Map<string, PacePoolEntry>();

	reset(): void {
		this.#pools.clear();
	}

	observe(
		poolKey: string,
		usedFraction: number,
		resetsAtMs: number | null | undefined,
		windowSpanMs: number,
		nowMs = Date.now(),
	): QuotaForecast {
		const baseline = forecastQuotaLimit(usedFraction, resetsAtMs, windowSpanMs, nowMs);
		const used = Number.isFinite(usedFraction) ? clamp01(usedFraction) : 0;
		const remaining = clamp01(1 - used);
		const finiteReset = typeof resetsAtMs === "number" && Number.isFinite(resetsAtMs) ? resetsAtMs : null;
		const span = Number.isFinite(windowSpanMs) && windowSpanMs > 0 ? windowSpanMs : FIVE_HOURS_MS;
		const isWeekly = span >= WEEK_MS;

		const entry = this.#record(poolKey, remaining, finiteReset, nowMs);
		const samples = entry.samples;
		const latest = samples[samples.length - 1];
		if (!latest || baseline.resetInMs <= 0) return baseline;

		// High-remaining guard: avoid false-alarm depletion badges when plenty of quota remains.
		if (remaining <= 0.005) {
			return { ...baseline, willExhaust: true, exhaustInMs: 0, status: "exhaust", paceTrend: "fast" };
		}

		// Idle decay: if consumption barely moved over the recent lookback window, calm the badge down.
		const idleCutoff = nowMs - PACE_IDLE_LOOKBACK_MS;
		const idleAnchor =
			[...samples].reverse().find(s => s.ts <= idleCutoff) ?? (samples.length >= 2 ? samples[0] : null);
		if (
			idleAnchor &&
			nowMs - idleAnchor.ts >= PACE_IDLE_LOOKBACK_MS &&
			idleAnchor.remaining - remaining < PACE_IDLE_DROP_EPS
		) {
			return {
				...baseline,
				willExhaust: false,
				exhaustInMs: null,
				status: baseline.paceTrend === "fast" && remaining < 0.25 ? "tight" : "ok",
			};
		}

		// Choose bounded lookback window differentiated between 5h and weekly pools.
		const minSpan = isWeekly ? PACE_WEEKLY_MIN_SPAN_MS : PACE_SHORT_MIN_SPAN_MS;
		const maxSpan = isWeekly ? PACE_WEEKLY_DUTY_FULL_MS : PACE_SHORT_MAX_SPAN_MS;
		const extremeMinSpan = isWeekly ? PACE_WEEKLY_EXTREME_SPAN_MS : PACE_SHORT_EXTREME_SPAN_MS;

		let anchor: PaceSample | null = null;
		for (let i = samples.length - 2; i >= 0; i -= 1) {
			const s = samples[i]!;
			const dt = nowMs - s.ts;
			if (dt > maxSpan && anchor) break;
			anchor = s;
			if (dt >= minSpan) {
				if (!isWeekly || dt >= maxSpan) break;
			}
		}
		if (!anchor || anchor === latest) return baseline;

		const dtMs = nowMs - anchor.ts;
		const drop = anchor.remaining - remaining;
		if (drop <= 0) return baseline;

		const hasEnoughNormal = dtMs >= minSpan && drop >= PACE_NORMAL_DROP_MIN;
		const hasEnoughExtreme = dtMs >= extremeMinSpan && drop >= PACE_EXTREME_DROP_MIN;
		if (!hasEnoughNormal && !hasEnoughExtreme) return baseline;

		let burnPerMs = drop / dtMs;
		// Weekly duty-cycle damping so a single busy hour does not extrapolate 24x7 saturation.
		if (isWeekly && dtMs < PACE_WEEKLY_DUTY_FULL_MS) {
			const dutyFactor = Math.max(0.35, Math.min(1, dtMs / PACE_WEEKLY_DUTY_FULL_MS));
			burnPerMs *= dutyFactor;
		}
		if (burnPerMs <= 0) return baseline;

		const etaMs = remaining / burnPerMs;
		const willExhaust = etaMs < baseline.resetInMs * 0.95 && !(isWeekly && remaining > 0.72 && !hasEnoughExtreme);
		const tightSoon = etaMs <= Math.min(baseline.resetInMs, PACE_DEPLETING_SOON_MS);
		const endRemaining = clamp01(remaining - burnPerMs * baseline.resetInMs);
		const status: QuotaPaceStatus = willExhaust
			? "exhaust"
			: tightSoon || baseline.paceTrend === "fast"
				? "tight"
				: "ok";

		return {
			...baseline,
			endRemainingFraction: endRemaining,
			willExhaust,
			exhaustInMs: willExhaust ? Math.max(0, Math.round(etaMs)) : null,
			status,
		};
	}

	#record(poolKey: string, remaining: number, resetMs: number | null, nowMs: number): PacePoolEntry {
		let entry = this.#pools.get(poolKey);
		if (!entry) {
			entry = { samples: [{ ts: nowMs, remaining, resetMs }] };
			this.#pools.set(poolKey, entry);
			return entry;
		}
		const prev = entry.samples[entry.samples.length - 1];
		const remRose = prev !== undefined && remaining - prev.remaining > PACE_RESET_REM_RISE;
		const resetJumped =
			prev !== undefined &&
			prev.resetMs !== null &&
			resetMs !== null &&
			Math.abs(resetMs - prev.resetMs) > PACE_RESET_JUMP_MS;
		if (remRose || resetJumped) {
			entry.samples = [{ ts: nowMs, remaining, resetMs }];
			return entry;
		}
		// Deduplicate re-renders at identical values within 15s so the 24-sample window spans real time.
		if (prev !== undefined && Math.abs(prev.remaining - remaining) < 0.0005 && nowMs - prev.ts < 15_000) {
			return entry;
		}
		entry.samples.push({ ts: nowMs, remaining, resetMs });
		if (entry.samples.length > PACE_MAX_SAMPLES) {
			entry.samples.splice(0, entry.samples.length - PACE_MAX_SAMPLES);
		}
		return entry;
	}
}

export function formatShortEta(ms: number, locale: string): string {
	const totalSec = Math.max(0, Math.round(ms / 1000));
	const days = Math.floor(totalSec / 86400);
	const hours = Math.floor((totalSec % 86400) / 3600);
	const mins = Math.max(1, Math.floor((totalSec % 3600) / 60));
	const isZh = locale.toLowerCase().startsWith("zh");
	if (days > 0) return isZh ? `${days}天${hours}小时` : `${days}d ${hours}h`;
	if (hours > 0) return isZh ? `${hours}小时${mins}分` : `${hours}h ${mins}m`;
	return isZh ? `${mins}分钟` : `${mins}m`;
}

function isMiniWindowContext(): boolean {
	try {
		return typeof location !== "undefined" && new URLSearchParams(location.search).get("mini") === "1";
	} catch {
		return false;
	}
}

export function welcomeStatsModeKey(): string {
	return isMiniWindowContext() ? WELCOME_STATS_MINI_MODE_KEY : WELCOME_STATS_MODE_KEY;
}

export function readWelcomeStatsMode(): WelcomeStatsMode {
	try {
		const raw = localStorage.getItem(welcomeStatsModeKey());
		if (raw === "compact" || raw === "expanded" || raw === "hidden") return raw;
	} catch {
		// localStorage unavailable
	}
	return "compact";
}

export function setWelcomeStatsMode(mode: WelcomeStatsMode): void {
	try {
		localStorage.setItem(welcomeStatsModeKey(), mode);
	} catch {
		// localStorage unavailable
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(WELCOME_STATS_CHANGED_EVENT, { detail: { mode } }));
	}
}

export function readUsageMetricMode(): UsageMetricMode {
	try {
		return localStorage.getItem(USAGE_METRIC_MODE_KEY) === "billable" ? "billable" : "all";
	} catch {
		return "all";
	}
}

export function setUsageMetricMode(mode: UsageMetricMode): void {
	try {
		localStorage.setItem(USAGE_METRIC_MODE_KEY, mode);
	} catch {
		// localStorage unavailable
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(USAGE_METRIC_MODE_CHANGED_EVENT, { detail: { mode } }));
	}
}

export interface CachedUsageAggregated {
	totalRequests: number;
	totalInputTokens: number;
	totalOutputTokens: number;
	totalCacheReadTokens: number;
	totalCacheWriteTokens: number;
	totalCost: number;
}

export interface CachedUsageModel extends CachedUsageAggregated {
	model: string;
	provider: string;
}

export interface CachedUsagePoint {
	timestamp: number;
	requests: number;
	tokens: number;
}

export interface CachedUsageBot extends CachedUsageAggregated {
	botId: string;
	name: string;
}

export interface CachedUsageBotPoint {
	timestamp: number;
	botId: string;
	requests: number;
	tokens: number;
}

export interface CachedUsageDashboard {
	overall: CachedUsageAggregated;
	byModel: CachedUsageModel[];
	timeSeries: CachedUsagePoint[];
	sessionCount: number;
	byBot?: CachedUsageBot[];
	botSeries?: CachedUsageBotPoint[];
}

export interface CachedUsageEntry {
	main: CachedUsageDashboard;
	yearly?: CachedUsageDashboard;
}

export type CachedUsageMap = Partial<Record<"24h" | "7d" | "30d" | "12w" | "12m", CachedUsageEntry>>;

export function readCachedUsageMap(): CachedUsageMap {
	try {
		const raw = localStorage.getItem(DASHBOARD_CACHE_KEY);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return parsed as CachedUsageMap;
	} catch {
		return {};
	}
}

export function cacheHitRateFromBuckets(buckets: TokenBuckets | null | undefined): number | null {
	if (!buckets) return null;
	const cacheRead = Number.isFinite(buckets.cacheRead ?? 0) ? Math.max(0, buckets.cacheRead ?? 0) : 0;
	const input = Number.isFinite(buckets.input) ? Math.max(0, buckets.input) : 0;
	const cacheWrite = Number.isFinite(buckets.cacheWrite ?? 0) ? Math.max(0, buckets.cacheWrite ?? 0) : 0;
	const denom = input + cacheRead + cacheWrite;
	if (denom <= 0) return null;
	return cacheRead / denom;
}

export function formatCompactCount(value: number): string {
	if (!Number.isFinite(value)) return "—";
	const abs = Math.abs(value);
	if (abs >= 1e9) return `${(value / 1e9).toFixed(1)}B`;
	if (abs >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
	if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
	return String(Math.round(value));
}

// ── Base-model family grouping (effort-tier rollups) ────────────────────────

export interface ModelBreakdownInput {
	id: string;
	label: string;
	calls: number;
	tokens: number;
	color?: string;
}

export interface ModelBreakdownVariant extends ModelBreakdownInput {
	/** Short suffix extracted from the base family (e.g. "High", "XHigh", "Thinking"). */
	variantLabel: string;
}

export interface ModelFamilyGroup {
	key: string;
	label: string;
	calls: number;
	tokens: number;
	color?: string;
	variants: ModelBreakdownVariant[];
}

const EFFORT_SUFFIX_PAREN_RE = /\s*\((minimal|low|medium|med|high|xhigh|max|ultra|auto|off|none|thinking|fast)\)\s*$/i;
const EFFORT_SUFFIX_DELIM_RE = /(?:[-_:\s]+)(minimal|low|medium|high|xhigh|thinking)(?:\s*)$|\s+(max|ultra|fast)$/i;
const EFFORT_ORDER: Readonly<Record<string, number>> = {
	ultra: 0,
	max: 1,
	xhigh: 2,
	high: 3,
	medium: 4,
	med: 4,
	low: 5,
	minimal: 6,
	thinking: 7,
	fast: 8,
	auto: 9,
	off: 10,
	none: 10,
};

function formatVariantTier(raw: string): string {
	const low = raw.trim().toLowerCase();
	if (low === "xhigh") return "XHigh";
	if (low === "med") return "Medium";
	return low ? `${low[0]!.toUpperCase()}${low.slice(1)}` : raw;
}

/**
 * Split a model display name into its base family and optional effort/thinking
 * suffix so multi-tier entries roll up under one collapsible row.
 */
export function splitModelBaseAndVariant(rawLabel: string): { base: string; variant: string | null } {
	const trimmed = rawLabel.trim();
	if (!trimmed) return { base: rawLabel, variant: null };
	const parenMatch = trimmed.match(EFFORT_SUFFIX_PAREN_RE);
	if (parenMatch && parenMatch.index !== undefined && parenMatch.index > 0) {
		return {
			base: trimmed.slice(0, parenMatch.index).trim(),
			variant: formatVariantTier(parenMatch[1]!),
		};
	}
	const delimMatch = trimmed.match(EFFORT_SUFFIX_DELIM_RE);
	if (delimMatch && delimMatch.index !== undefined && delimMatch.index > 0) {
		const rawTier = delimMatch[1] ?? delimMatch[2] ?? "";
		return {
			base: trimmed.slice(0, delimMatch.index).trim(),
			variant: rawTier ? formatVariantTier(rawTier) : null,
		};
	}
	return { base: trimmed, variant: null };
}

/** Group model breakdown rows by base family, sorted by descending token volume. */
export function groupModelsByBaseFamily(rows: readonly ModelBreakdownInput[]): ModelFamilyGroup[] {
	const buckets = new Map<string, ModelFamilyGroup>();
	for (const row of rows) {
		const { base, variant } = splitModelBaseAndVariant(row.label);
		const key = base.toLowerCase();
		let group = buckets.get(key);
		if (!group) {
			group = {
				key,
				label: base,
				calls: 0,
				tokens: 0,
				color: row.color,
				variants: [],
			};
			buckets.set(key, group);
		}
		group.calls += row.calls;
		group.tokens += row.tokens;
		if (!group.color && row.color) group.color = row.color;
		group.variants.push({
			...row,
			variantLabel: variant ?? row.label,
		});
	}

	const groups = [...buckets.values()];
	for (const group of groups) {
		group.variants.sort((a, b) => {
			const oa = EFFORT_ORDER[a.variantLabel.toLowerCase()] ?? 99;
			const ob = EFFORT_ORDER[b.variantLabel.toLowerCase()] ?? 99;
			if (oa !== ob) return oa - ob;
			return b.tokens - a.tokens;
		});
	}
	return groups.sort((a, b) => b.tokens - a.tokens);
}
