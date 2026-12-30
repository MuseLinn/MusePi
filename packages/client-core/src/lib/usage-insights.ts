/**
 * Pure usage-insight helpers: book token equivalents, billable-token
 * accounting, linear quota-depletion forecasts, welcome-stats preference,
 * and safe cached dashboard reads. Clean-room Apache-2.0 implementation.
 */

export type UsageMetricMode = "all" | "billable";
export type WelcomeStatsMode = "compact" | "expanded" | "hidden";
export type QuotaPaceStatus = "idle" | "ok" | "tight" | "exhaust";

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
	willExhaust: boolean;
	exhaustInMs: number | null;
	paceRatio: number;
	status: QuotaPaceStatus;
	resetInMs: number;
}

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;

export function inferQuotaWindowMs(labelOrId: string | null | undefined): number {
	const raw = String(labelOrId ?? "").toLowerCase();
	if (/month|月|30d/.test(raw)) return MONTH_MS;
	if (/week|周|7d/.test(raw)) return WEEK_MS;
	if (/day|daily|日|天|24h/.test(raw)) return DAY_MS;
	if (/1h|hour|小时/.test(raw) && !/5h|5\s*h|5\s*小/.test(raw)) return 60 * 60 * 1000;
	return FIVE_HOURS_MS;
}

export function forecastQuotaLimit(
	usedFraction: number,
	resetsAtMs: number | null | undefined,
	windowSpanMs: number,
	nowMs = Date.now(),
): QuotaForecast {
	const used = Number.isFinite(usedFraction) ? Math.max(0, Math.min(1, usedFraction)) : 0;
	const remaining = Math.max(0, Math.min(1, 1 - used));
	const span = Number.isFinite(windowSpanMs) && windowSpanMs > 0 ? windowSpanMs : FIVE_HOURS_MS;

	if (typeof resetsAtMs !== "number" || !Number.isFinite(resetsAtMs) || resetsAtMs <= nowMs) {
		return {
			remainingFraction: remaining,
			endRemainingFraction: remaining,
			willExhaust: remaining <= 0.005,
			exhaustInMs: remaining <= 0.005 ? 0 : null,
			paceRatio: 0,
			status: remaining <= 0.005 ? "exhaust" : used < 0.01 ? "idle" : "ok",
			resetInMs: 0,
		};
	}

	const leftMs = Math.max(0, Math.min(span, resetsAtMs - nowMs));
	const elapsedMs = Math.max(0, span - leftMs);

	if (used < 0.005 || elapsedMs < 3 * 60 * 1000) {
		return {
			remainingFraction: remaining,
			endRemainingFraction: remaining,
			willExhaust: remaining <= 0.005,
			exhaustInMs: remaining <= 0.005 ? 0 : null,
			paceRatio: 0,
			status: remaining <= 0.005 ? "exhaust" : "idle",
			resetInMs: leftMs,
		};
	}

	const minElapsed = span >= WEEK_MS ? 2 * 60 * 60 * 1000 : 15 * 60 * 1000;
	const burnPerMs = used / Math.max(elapsedMs, minElapsed);
	const endRemaining = Math.max(0, Math.min(remaining, remaining - burnPerMs * leftMs));
	const idealFraction = span > 0 ? elapsedMs / span : 0;
	const paceRatio = Number((used / Math.max(idealFraction, 0.02)).toFixed(2));
	const toZeroMs = burnPerMs > 0 ? remaining / burnPerMs : Number.POSITIVE_INFINITY;
	const willExhaust = remaining <= 0.01 || (toZeroMs < leftMs * 0.95 && used >= 0.06);

	return {
		remainingFraction: remaining,
		endRemainingFraction: endRemaining,
		willExhaust,
		exhaustInMs: willExhaust && Number.isFinite(toZeroMs) ? Math.max(0, Math.round(toZeroMs)) : null,
		paceRatio,
		status: willExhaust ? "exhaust" : paceRatio > 1.18 && used >= 0.05 ? "tight" : used < 0.01 ? "idle" : "ok",
		resetInMs: leftMs,
	};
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
