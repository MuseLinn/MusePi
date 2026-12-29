import type { RpcClient } from "@musepi/client-core";
import { Segmented, SlidingNumber, t, useLocale } from "@musepi/client-core";
import { ModelBrandIcon } from "@musepi/client-core/src/components/model-brand-icon";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { isPhotoAvatar, useBotPhotos } from "@musepi/client-core/src/lib/bot-photo";
import { tintFromText } from "@musepi/client-core/src/lib/bot-tints";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { workspaceKeyLabels } from "@musepi/client-core/src/lib/project-label";
import {
	billableTokensOf,
	formatTokenBookEquivalent,
	readUsageMetricMode,
	setUsageMetricMode,
	tokensForMode,
	USAGE_METRIC_MODE_CHANGED_EVENT,
	type UsageMetricMode,
} from "@musepi/client-core/src/lib/usage-insights";
import {
	getUsageQuotaController,
	type UsageQuotaSnapshot,
	type UsageReportView,
} from "@musepi/client-core/src/lib/usage-quota-store";
import { BarChart, LineChart } from "@musepi/client-ui-charts/client";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { QuotaSummaryGrid } from "@musepi/client-ui-composer/src/composer/QuotaDisplay";
import { LoaderCircle as LoaderCircleIconData, RefreshCw as RefreshCwIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { UsageDateRangePicker } from "./date-range-picker";

const BOT_FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

interface BotRosterMeta {
	id: string;
	name: string;
	avatar?: string;
	color?: string;
	mascotFaceColor?: unknown;
	material?: unknown;
}

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
}

import { Button, HeightMorph, Icon } from "@musepi/client-ui-primitives";

/* ============ 数据与统计: 使用统计 / 索引库 / 钩子 ============ */

/** Compact number formatting (K/M/B — always en-US per user preference). */
export function fmtCompact(n: number): string {
	if (!Number.isFinite(n)) return "—";
	const abs = Math.abs(n);
	if (abs >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
	if (abs >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
	if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
	return String(Math.round(n));
}

export function fmtCost(n: number): string {
	if (n < 0.01) return `$${n.toFixed(4)}`;
	if (n < 1) return `$${n.toFixed(3)}`;
	return `$${n.toFixed(2)}`;
}

export function fmtMs(n: number | null): string {
	return n == null ? "—" : `${Math.round(n)}ms`;
}

function fmtLatency(ms: number | null): string | null {
	if (ms == null || !Number.isFinite(ms) || ms <= 0) return null;
	if (ms >= 1000) return `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)}s`;
	return `${Math.round(ms)}ms`;
}

function fmtSharePct(value: number, total: number): string {
	if (total <= 0 || value <= 0) return "0%";
	const pct = (value / total) * 100;
	if (pct < 1) return "<1%";
	return `${Math.round(pct)}%`;
}

/** Stats wire shapes (subset of @musepi/musepi-stats shared-types). */
interface UsageAggregated {
	totalRequests: number;
	successfulRequests: number;
	failedRequests: number;
	errorRate: number;
	totalInputTokens: number;
	totalOutputTokens: number;
	totalCacheReadTokens: number;
	totalCacheWriteTokens: number;
	totalCost: number;
	avgDuration: number | null;
	avgTtft: number | null;
	avgTokensPerSecond: number | null;
	firstTimestamp: number;
	lastTimestamp: number;
}
interface UsageModel extends UsageAggregated {
	model: string;
	provider: string;
}
interface UsageFolder extends UsageAggregated {
	folder: string;
}
interface UsageAgentType {
	/** "main" | "subagent" | "advisor" */
	agentType: string;
	totalRequests: number;
	totalInputTokens: number;
	totalOutputTokens: number;
	totalCacheReadTokens: number;
	totalCacheWriteTokens: number;
	totalCost: number;
}
interface UsagePoint {
	timestamp: number;
	requests: number;
	errors: number;
	tokens: number;
	cost: number;
}
interface ModelUsagePoint {
	timestamp: number;
	model: string;
	provider: string;
	requests: number;
	tokens: number;
}
/** Per-bot aggregate — backend aggregation in flight (补漏单); the field is
 *  OPTIONAL until that RPC lands, and every Bot-dimension surface hides
 *  itself while it is absent (skeleton, not a second data face). */
interface UsageBotRow extends UsageAggregated {
	botId: string;
	name?: string;
}
/** Per-bot daily series point (same skeleton contract as {@link UsageBotRow}). */
interface BotUsagePoint {
	timestamp: number;
	botId: string;
	requests: number;
	tokens: number;
}
interface UsageDashboard {
	overall: UsageAggregated;
	byModel: UsageModel[];
	byFolder: UsageFolder[];
	byAgentType: UsageAgentType[];
	timeSeries: UsagePoint[];
	modelSeries: ModelUsagePoint[];
	sessionCount: number;
	/** Backend-in-flight extensions (absent today): per-bot breakdown/series
	 *  and the previous equal-length window for the overview delta. */
	byBot?: UsageBotRow[];
	botSeries?: BotUsagePoint[];
	previousOverall?: UsageAggregated;
	/** Previous equal-length span's total tokens, straight from the hourly
	 *  ledger overview (`usage.overview.previous`) — preferred over the
	 *  `previousOverall` field sum when both are present (#W206). */
	previousTotalTokens?: number;
}

/** Wire shapes of the hourly-ledger endpoints (`usage.overview` /
 *  `usage.byOwner`, daemon usage-ledger). Only the fields this page maps
 *  are declared; the rest rides along untouched. */
interface LedgerOverviewShape {
	previous?: number;
}
interface LedgerOwnerShape {
	key: string;
	ownerKind?: string;
	input: number;
	cacheRead: number;
	cacheWrite: number;
	output: number;
	calls: number;
	total: number;
	buckets?: Array<{ start: number; calls: number; total: number }>;
}
interface LedgerByOwnerShape {
	owners?: LedgerOwnerShape[];
}
/** Wire shape of `usage.modelDetail` (one model's buckets + total + owners). */
interface LedgerModelBucketShape {
	start: number;
	key: string;
	input: number;
	cacheRead: number;
	cacheWrite: number;
	output: number;
	calls: number;
	total: number;
}
interface LedgerModelDetailShape {
	model?: string;
	total?: { input: number; cacheRead: number; cacheWrite: number; output: number; calls: number; total: number };
	buckets?: LedgerModelBucketShape[];
	owners?: LedgerOwnerShape[];
}

/** Resolve a UI model reference to the ledger `provider/model-id` key the
 *  detail endpoint filters by. Dashboard rows carry provider + bare model,
 *  trend series carry the bare id (or the full key on ledger-fed faces) —
 *  exact full-key wins, then the bare-id row, then the ref as given. */
export function resolveLedgerModelKey(models: readonly { provider?: string; model: string }[], ref: string): string {
	if (models.some(m => m.provider && `${m.provider}/${m.model}` === ref)) return ref;
	const bare = models.find(m => m.model === ref);
	if (bare?.provider) return `${bare.provider}/${bare.model}`;
	return ref;
}

export interface ModelDetailOwnerRow {
	key: string;
	ownerKind: string;
	label: string;
	total: number;
	calls: number;
	sharePct: number;
}

/** Shape a modelDetail response for the drill-down view: owners sorted by
 *  total with their share of the model's span total, buckets as sent. */
export function mapModelDetail(
	detail: LedgerModelDetailShape,
	labelForOwner: (owner: LedgerOwnerShape) => string,
): { total: LedgerModelDetailShape["total"]; buckets: LedgerModelBucketShape[]; owners: ModelDetailOwnerRow[] } {
	const total = detail.total ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0, total: 0 };
	const owners = [...(detail.owners ?? [])]
		.map(owner => ({
			key: owner.key,
			ownerKind: owner.ownerKind ?? "",
			label: labelForOwner(owner),
			total: owner.total,
			calls: owner.calls,
			sharePct: total.total > 0 ? Math.round((owner.total / total.total) * 1000) / 10 : 0,
		}))
		.sort((a, b) => b.total - a.total);
	return { total, buckets: detail.buckets ?? [], owners };
}

/** Range params for the ledger endpoints: presets ride their own ids
 *  (the ledger's range ids match the page's), a custom span passes
 *  from/to through. `stats.dashboard` takes preset ids only, so on the
 *  custom path the dashboard keeps its nearest preset (backendRangeFor)
 *  while the ledger faces use the exact span — noted in the UI. */
export interface LedgerParams {
	range?: string;
	from?: string;
	to?: string;
}

const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** A custom span is sendable only as two day keys with from <= to. The
 *  backend would silently swap a reversed span (`spanRange`), which is
 *  exactly the mistranslation this surface must not make: an invalid
 *  span blocks the ledger fetch and the control says why, instead of
 *  quietly querying the swapped window. No day-count cap is invented:
 *  the backend auto-selects its bucket unit (hour/day/week/month) for
 *  any span length, so the page's only range rules are the day-key
 *  shape and the order. */
export function isValidCustomSpan(
	span: { from: string; to: string } | null | undefined,
): span is { from: string; to: string } {
	return span != null && DAY_KEY_PATTERN.test(span.from) && DAY_KEY_PATTERN.test(span.to) && span.from <= span.to;
}

/** Local calendar day key (YYYY-MM-DD) for a date-input value. */
export function dayKeyOfLocal(date: Date): string {
	const pad = (n: number): string => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Default custom window: the trailing 30 local days, today included. */
export function defaultCustomSpan(now: Date = new Date()): { from: string; to: string } {
	const from = new Date(now);
	from.setDate(from.getDate() - 29);
	return { from: dayKeyOfLocal(from), to: dayKeyOfLocal(now) };
}

export function ledgerParamsFor(range: UsageRange, customSpan?: { from: string; to: string } | null): LedgerParams {
	switch (range) {
		case "24h":
		case "7d":
		case "30d":
		case "12w":
		case "12m":
			return { range };
		case "custom":
			if (!isValidCustomSpan(customSpan)) {
				throw new Error("usage custom range: from/to must be YYYY-MM-DD day keys with from <= to");
			}
			return { from: customSpan.from, to: customSpan.to };
		default:
			// An unrecognised range must surface, never fall back to a
			// default window the user did not pick.
			throw new Error(`unknown usage range "${String(range)}"`);
	}
}

/**
 * Map the ledger responses onto the page's skeleton extension fields.
 * Pure + exported for tests: bot owners become leaderboard rows (every
 * UsageAggregated field filled from the ledger sums; cost/timing have no
 * ledger dimension and stay 0/null), their per-owner buckets become the
 * trend series, and the overview's previous-span total feeds the delta
 * directly (never folded into a fake previous overall).
 */
export function mapLedgerToBotExtension(
	overview: LedgerOverviewShape | null | undefined,
	byOwner: LedgerByOwnerShape | null | undefined,
	botNames: ReadonlyMap<string, string>,
	rosterKnown = true,
): Pick<UsageDashboard, "byBot" | "botSeries" | "previousTotalTokens"> {
	const botOwners = (byOwner?.owners ?? []).filter(owner => owner.ownerKind === "bot");
	const byBot: UsageBotRow[] = botOwners.map(owner => ({
		botId: owner.key,
		// An owner missing from the roster is a deleted bot (its ledger rows
		// stay by design): label it as such with a short id instead of
		// letting the bare id pose as a live bot. When the roster itself
		// failed to load, keep the bare id — not every bot is deleted.
		name:
			botNames.get(owner.key) ??
			(rosterKnown ? `${t("settings.usageDeletedBot")} · ${owner.key.slice(0, 8)}` : owner.key),
		totalRequests: owner.calls,
		successfulRequests: owner.calls,
		failedRequests: 0,
		errorRate: 0,
		totalInputTokens: owner.input,
		totalOutputTokens: owner.output,
		totalCacheReadTokens: owner.cacheRead,
		totalCacheWriteTokens: owner.cacheWrite,
		totalCost: 0,
		avgDuration: null,
		avgTtft: null,
		avgTokensPerSecond: null,
		firstTimestamp: 0,
		lastTimestamp: 0,
	}));
	const botSeries: BotUsagePoint[] = botOwners.flatMap(owner =>
		(owner.buckets ?? []).map(bucket => ({
			timestamp: bucket.start,
			botId: owner.key,
			requests: bucket.calls,
			tokens: bucket.total,
		})),
	);
	return {
		...(byBot.length > 0 ? { byBot } : {}),
		...(botSeries.length > 0 ? { botSeries } : {}),
		...(typeof overview?.previous === "number" ? { previousTotalTokens: overview.previous } : {}),
	};
}

/** UI ranges; 12w/12m ride the backend's nearest trailing buckets (90d/1y).
 *  Custom rides the ledger endpoints' from/to span; the dashboard faces
 *  keep their nearest-preset behaviour (see the note under the inputs). */
export type UsageRange = "24h" | "7d" | "30d" | "12w" | "12m" | "custom";

export function backendRangeFor(range: UsageRange): string {
	switch (range) {
		case "24h":
			return "24h";
		case "7d":
			return "7d";
		case "30d":
			return "30d";
		case "12w":
			return "90d";
		case "12m":
			return "1y";
		case "custom":
			return "custom";
		default:
			// Same rule as the ledger params: an unknown range is an
			// explicit error, never a silently-substituted window.
			throw new Error(`unknown usage range "${String(range)}"`);
	}
}

/** Cache-hit rate: cache reads over prompt input (input + cache reads). */
export function cacheHitRatePct(overall: UsageAggregated | null | undefined): number | null {
	if (!overall) return null;
	const denom = overall.totalInputTokens + overall.totalCacheReadTokens;
	return denom > 0 ? Math.round((overall.totalCacheReadTokens / denom) * 1000) / 10 : null;
}

export const TOP_SERIES = 7;

export interface TrendPoint {
	timestamp: number;
	key: string;
	tokens: number;
}

/** Fold a per-key daily series to the top N keys plus one aggregated rest
 *  series (dsbot TOP_SERIES parity). Buckets keep caller order (ascending). */
export function buildTrendSeries(
	points: readonly TrendPoint[],
	buckets: readonly number[],
	topN = TOP_SERIES,
	otherLabel = "Other",
): Array<{ key: string; name: string; data: number[] }> {
	const totals = new Map<string, number>();
	for (const p of points) totals.set(p.key, (totals.get(p.key) ?? 0) + p.tokens);
	const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([key]) => key);
	const top = ranked.slice(0, topN);
	const rest = new Set(ranked.slice(topN));
	const byBucket = new Map<number, Map<string, number>>();
	for (const p of points) {
		let day = byBucket.get(p.timestamp);
		if (!day) {
			day = new Map();
			byBucket.set(p.timestamp, day);
		}
		day.set(p.key, (day.get(p.key) ?? 0) + p.tokens);
	}
	const series = top.map(key => ({
		key,
		name: key,
		data: buckets.map(b => byBucket.get(b)?.get(key) ?? 0),
	}));
	if (rest.size > 0) {
		series.push({
			key: "__other",
			name: otherLabel,
			data: buckets.map(b => {
				let sum = 0;
				for (const [key, value] of byBucket.get(b) ?? []) if (rest.has(key)) sum += value;
				return sum;
			}),
		});
	}
	return series;
}

/** Number tween for the overview total (dsbot useTween parity): ease-out
 *  450ms toward the target, snap under reduced motion. */
function useTweenNumber(target: number): number {
	const [value, setValue] = useState(target);
	const currentRef = useRef(target);
	useEffect(() => {
		const from = currentRef.current;
		if (from === target || !Number.isFinite(target)) return;
		if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
			currentRef.current = target;
			setValue(target);
			return;
		}
		let raf = 0;
		const t0 = performance.now();
		const step = (now: number): void => {
			const p = Math.min(1, (now - t0) / 450);
			const eased = 1 - (1 - p) ** 3;
			const next = from + (target - from) * eased;
			currentRef.current = next;
			setValue(next);
			if (p < 1) raf = requestAnimationFrame(step);
		};
		raf = requestAnimationFrame(step);
		return () => cancelAnimationFrame(raf);
	}, [target]);
	return value;
}

/** localStorage key for the persisted compact usage snapshot (v2 stores
 *  yearly heatSeries once instead of duplicating full yearly payloads across
 *  every range, preventing silent QuotaExceededError drops). */
export const USAGE_SNAPSHOT_CACHE_KEY = "musepi-gui-usage-stats.v2";
/** Legacy localStorage key retained as a read-only migration fallback. */
const LEGACY_DASHBOARD_CACHE_KEY = "musepi-gui-usage-stats";

/** localStorage key for the 7d/30d range preference (survives restarts). */
const RANGE_PREF_KEY = "musepi-gui-usage-range";

/** localStorage key for the custom span ({from,to} day keys, #W314): the
 *  range preference alone said "custom" but forgot WHICH span, so every
 *  revisit re-seeded the trailing 30 days. */
const CUSTOM_SPAN_PREF_KEY = "musepi-gui-usage-range-custom";

/** localStorage key for the trend chart dimension ("model" | "bot"). */
const TREND_BY_PREF_KEY = "musepi-gui-usage-trend-by";

/** A restored custom window older than this is stale: its `to` sits beyond
 *  the widest preset's trailing window (12m ≈ 365d), so restoring it would
 *  open on a year-dead span the user almost certainly no longer means. */
const CUSTOM_SPAN_MAX_STALE_DAYS = 370;

/**
 * Validate a stored custom span for restore (pure; `now` injectable for
 * tests). Rules, in order:
 *  - must parse as {from,to} day keys passing isValidCustomSpan;
 *  - future dates clamp to today (the calendar's own cap: future cells are
 *    disabled there) — a span entirely in the future falls through to null;
 *  - a window whose `to` is more than CUSTOM_SPAN_MAX_STALE_DAYS in the
 *    past is stale and restores as null (caller falls back).
 * Span LENGTH is otherwise uncapped, matching the backend's auto-unit span.
 */
export function restoreCustomSpan(raw: string | null, now: Date = new Date()): { from: string; to: string } | null {
	if (!raw) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object") return null;
	const { from, to } = parsed as { from?: unknown; to?: unknown };
	if (typeof from !== "string" || typeof to !== "string" || !isValidCustomSpan({ from, to })) return null;
	const today = dayKeyOfLocal(now);
	const clampedTo = to > today ? today : to;
	if (from > clampedTo) return null;
	const staleBefore = dayKeyOfLocal(new Date(now.getTime() - CUSTOM_SPAN_MAX_STALE_DAYS * 86400000));
	if (clampedTo < staleBefore) return null;
	return { from, to: clampedTo };
}

const USAGE_RANGES: readonly UsageRange[] = ["24h", "7d", "30d", "12w", "12m", "custom"];

/** Seed range + span from the persisted preferences in one consistent
 *  read: a stored "custom" only restores when its span validates (#W314
 *  rules above); anything unrecognised falls back to the 7d preset with
 *  the trailing-30-days seed span. */
function loadPersistedRangeState(): { range: UsageRange; customSpan: { from: string; to: string } } {
	let storedRange: string | null = null;
	let storedSpan: string | null = null;
	try {
		storedRange = localStorage.getItem(RANGE_PREF_KEY);
		storedSpan = localStorage.getItem(CUSTOM_SPAN_PREF_KEY);
	} catch {
		// private mode — session defaults below
	}
	const span = restoreCustomSpan(storedSpan) ?? defaultCustomSpan();
	if (storedRange === "custom") {
		return restoreCustomSpan(storedSpan) ? { range: "custom", customSpan: span } : { range: "7d", customSpan: span };
	}
	return {
		range:
			storedRange && (USAGE_RANGES as readonly string[]).includes(storedRange) ? (storedRange as UsageRange) : "7d",
		customSpan: span,
	};
}

/** Persist the range preference. Failure is silent — the pref only saves a
 * click after restart; the session keeps the in-memory value. */
function persistRange(range: UsageRange): void {
	try {
		localStorage.setItem(RANGE_PREF_KEY, range);
	} catch {
		// localStorage unavailable — keep the session-local value
	}
}

/** Persist the custom span (only valid spans; the picker already emits
 *  ordered pairs, this gate keeps a half-edited pair out of storage). */
function persistCustomSpan(span: { from: string; to: string }): void {
	if (!isValidCustomSpan(span)) return;
	try {
		localStorage.setItem(CUSTOM_SPAN_PREF_KEY, JSON.stringify(span));
	} catch {
		// localStorage unavailable — keep the session-local value
	}
}

function loadPersistedTrendBy(): "model" | "bot" {
	try {
		return localStorage.getItem(TREND_BY_PREF_KEY) === "bot" ? "bot" : "model";
	} catch {
		return "model";
	}
}

function persistTrendBy(value: "model" | "bot"): void {
	try {
		localStorage.setItem(TREND_BY_PREF_KEY, value);
	} catch {
		// localStorage unavailable — keep the session-local value
	}
}

function usageCacheKeyFor(range: UsageRange, customSpan?: { from: string; to: string } | null): string {
	if (range === "custom" && isValidCustomSpan(customSpan)) {
		return `custom:${customSpan.from}:${customSpan.to}`;
	}
	return range;
}

interface CompactUsageSnapshot {
	byRange: Partial<Record<string, UsageDashboard>>;
	heatSeries: UsagePoint[];
	quotaReports: UsageReportView[];
	updatedAt: number;
}

/** Restore the persisted compact snapshot from localStorage (migrating from
 *  the legacy v1 cache if present) so page revisits and full GUI restarts
 *  render immediately instead of blanking while stats.sync + RPCs run. */
function readPersistedUsageSnapshot(): CompactUsageSnapshot {
	try {
		const raw = localStorage.getItem(USAGE_SNAPSHOT_CACHE_KEY);
		if (raw) {
			const parsed = JSON.parse(raw) as Partial<CompactUsageSnapshot>;
			if (parsed && typeof parsed === "object") {
				return {
					byRange: parsed.byRange && typeof parsed.byRange === "object" ? parsed.byRange : {},
					heatSeries: Array.isArray(parsed.heatSeries) ? parsed.heatSeries : [],
					quotaReports: Array.isArray(parsed.quotaReports) ? parsed.quotaReports : [],
					updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
				};
			}
		}
		const legacyRaw = localStorage.getItem(LEGACY_DASHBOARD_CACHE_KEY);
		if (legacyRaw) {
			const legacy = JSON.parse(legacyRaw) as Partial<
				Record<UsageRange, { main?: UsageDashboard; yearly?: UsageDashboard }>
			>;
			if (legacy && typeof legacy === "object") {
				const byRange: Partial<Record<string, UsageDashboard>> = {};
				let heatSeries: UsagePoint[] = [];
				for (const [k, entry] of Object.entries(legacy)) {
					if (entry?.main) byRange[k] = entry.main;
					if (heatSeries.length === 0 && Array.isArray(entry?.yearly?.timeSeries)) {
						heatSeries = entry.yearly.timeSeries;
					}
				}
				return { byRange, heatSeries, quotaReports: [], updatedAt: Date.now() };
			}
		}
	} catch {
		// corrupt or unavailable storage
	}
	return { byRange: {}, heatSeries: [], quotaReports: [], updatedAt: 0 };
}

/** Persist the compact snapshot. On quota overflow, automatically trims to the
 *  active range + heatSeries + quotaReports so restarts never lose data. */
function writePersistedUsageSnapshot(snapshot: CompactUsageSnapshot, activeKey?: string): void {
	const serialize = (data: CompactUsageSnapshot): string => JSON.stringify(data);
	try {
		localStorage.setItem(USAGE_SNAPSHOT_CACHE_KEY, serialize(snapshot));
		return;
	} catch {
		// Likely QuotaExceededError when many ranges accumulated — retry with
		// only the active range kept so the current view always survives restart.
	}
	if (!activeKey || !snapshot.byRange[activeKey]) return;
	try {
		const trimmed: CompactUsageSnapshot = {
			byRange: { [activeKey]: snapshot.byRange[activeKey] },
			heatSeries: snapshot.heatSeries,
			quotaReports: snapshot.quotaReports,
			updatedAt: snapshot.updatedAt,
		};
		localStorage.setItem(USAGE_SNAPSHOT_CACHE_KEY, serialize(trimmed));
	} catch {
		// localStorage unavailable (private mode) — session still works in memory
	}
}

/** Settings → 数据与统计 → 使用统计: daemon stats.dashboard (packages/stats
 * aggregation over every session file) + stats.sync (incremental rescan).
 * The CLI `omp stats` dashboard is the parity reference; here the same
 * numbers render natively in the settings surface. */

export default function UsageSettingsPage({ rpc }: SlotProps): ReactNode {
	const locale = useLocale();
	const isZh = locale.toLowerCase().startsWith("zh");
	const [metricMode, setMetricModeState] = useState<UsageMetricMode>(readUsageMetricMode);
	const bookSeedRef = useRef(0.37);
	useEffect(() => {
		const syncMetric = (): void => setMetricModeState(readUsageMetricMode());
		window.addEventListener(USAGE_METRIC_MODE_CHANGED_EVENT, syncMetric);
		return () => window.removeEventListener(USAGE_METRIC_MODE_CHANGED_EVENT, syncMetric);
	}, []);
	// Range + custom span + cached snapshot seed synchronously from ONE
	// persisted read on mount so revisiting Usage or restarting the app paints
	// immediately with zero blank flash, then smoothly refreshes in background.
	const [persisted] = useState(() => {
		const rangeState = loadPersistedRangeState();
		const snapshot = readPersistedUsageSnapshot();
		const cacheKey = usageCacheKeyFor(rangeState.range, rangeState.customSpan);
		return {
			...rangeState,
			initialStats: snapshot.byRange[cacheKey] ?? null,
			initialHeat: snapshot.heatSeries,
			initialQuotas: snapshot.quotaReports,
			initialTrendBy: loadPersistedTrendBy(),
		};
	});
	const [stats, setStats] = useState<UsageDashboard | null>(persisted.initialStats);
	const [heatSeries, setHeatSeries] = useState<UsageDashboard["timeSeries"]>(persisted.initialHeat);
	const [range, setRange] = useState<UsageRange>(persisted.range);
	// Custom day span for the ledger endpoints, seeded to the trailing 30
	// days (or the restored span). The date inputs edit it directly; every
	// change re-runs the load effect (ledgerParamsFor validates before
	// anything is sent) and persists the new span.
	const [customSpan, setCustomSpan] = useState<{ from: string; to: string }>(persisted.customSpan);
	const [trendBy, setTrendBy] = useState<"model" | "bot">(persisted.initialTrendBy);
	// Legend-hover cross-highlight for the two trend charts (host-owned:
	// hovering a legend entry keeps that series at full strength).
	const [lineHighlight, setLineHighlight] = useState<string | null>(null);
	const [trendHighlight, setTrendHighlight] = useState<string | null>(null);
	const [trendKey, setTrendKey] = useState<string | null>(null);
	// Model drill-down (#W296): the full ledger key (`provider/model-id`) of
	// the model whose detail replaces the home body. Range/trend state is
	// untouched by the round-trip — returning lands on the same view.
	const [drillModel, setDrillModel] = useState<string | null>(null);
	const [modelDetail, setModelDetail] = useState<LedgerModelDetailShape | null>(null);
	const [modelDetailError, setModelDetailError] = useState<string | null>(null);
	const [botRoster, setBotRoster] = useState<ReadonlyMap<string, BotRosterMeta>>(() => new Map());
	const photoBotIds = useMemo(
		() => [...botRoster.values()].filter(row => isPhotoAvatar(row.avatar)).map(row => row.id),
		[botRoster],
	);
	const botPhotos = useBotPhotos(rpc ?? null, photoBotIds);
	const quotaController = rpc ? getUsageQuotaController(rpc) : null;
	const subscribeQuota = useCallback(
		(listener: () => void) => (quotaController ? quotaController.subscribe(listener) : () => {}),
		[quotaController],
	);
	const emptyQuotaSnap: UsageQuotaSnapshot = {
		data: null,
		routeQuotas: {},
		routeLoading: {},
		loading: false,
		refreshing: false,
		error: null,
		fromPersistence: false,
	};
	const getQuotaSnap = useCallback(
		() => (quotaController ? quotaController.getSnapshot() : emptyQuotaSnap),
		[quotaController],
	);
	const quotaSnap = useSyncExternalStore(subscribeQuota, getQuotaSnap, getQuotaSnap);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// Unified subscription quota pool (builtin OAuth + local CLI): auto-fetch
	// on mount, then keep warm while visible with single-flight dedup.
	const loadQuota = useCallback(
		async (refresh = false): Promise<void> => {
			if (!quotaController) return;
			const next = await quotaController.load({ refresh });
			if (next?.reports) {
				const snapshot = readPersistedUsageSnapshot();
				snapshot.quotaReports = next.reports;
				snapshot.updatedAt = Date.now();
				writePersistedUsageSnapshot(snapshot);
			}
		},
		[quotaController],
	);
	useEffect(() => {
		void loadQuota(false);
		const tick = window.setInterval(() => {
			if (document.visibilityState === "visible") {
				void loadQuota(false);
			}
		}, 60_000);
		const onVisible = (): void => {
			if (document.visibilityState === "visible") {
				void loadQuota(false);
			}
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			window.clearInterval(tick);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [loadQuota]);
	const quotaData =
		quotaSnap.data ??
		(persisted.initialQuotas.length > 0
			? {
					reports: persisted.initialQuotas,
					activeAccount: null,
					unreportedAccounts: [],
					disabledCredentials: [],
					reloginDeadlines: [],
					fetchedAt: Date.now(),
				}
			: null);
	const load = useCallback(
		async (doSync: boolean, rng: UsageRange, manual = false): Promise<void> => {
			const cacheKey = usageCacheKeyFor(rng, customSpan);
			const snapshot = readPersistedUsageSnapshot();
			const cached = snapshot.byRange[cacheKey] ?? null;
			// Serve the cached dashboard immediately (even if rpc is temporarily
			// disconnected or warming up), then refresh cleanly in place.
			if (cached) {
				setStats(cached);
				if (snapshot.heatSeries.length > 0) setHeatSeries(snapshot.heatSeries);
				setError(null);
			}
			if (!rpc) return;
			// A manual refresh always shows the spinner (explicit user action
			// expects feedback); the auto re-entry path only spins when there
			// is no cache to show (first-ever visit).
			if (manual || !cached) setBusy(true);
			try {
				if (doSync) await rpc.request("stats.sync");
				const [main, yearly] = await Promise.all([
					rpc.request<UsageDashboard>("stats.dashboard", { range: backendRangeFor(rng) }),
					// Yearly view for the contribution-graph heatmap — the range
					// toggle only refocuses which days are highlighted.
					rpc.request<UsageDashboard>("stats.dashboard", { range: "1y" }),
				]);
				// Hourly-ledger faces (per-bot leaderboard/trend + previous-span
				// delta): fetched in the same load, but best-effort — a ledger
				// failure leaves the dashboard faces exactly as they were
				// (skeleton fields absent, surfaces hidden), never a broken page.
				let extension: Pick<UsageDashboard, "byBot" | "botSeries" | "previousTotalTokens"> = {};
				try {
					const ledgerParams = ledgerParamsFor(rng, customSpan);
					let rosterKnown = true;
					const [ledgerOverview, ledgerByOwner, botList] = await Promise.all([
						rpc.request<LedgerOverviewShape>("usage.overview", ledgerParams),
						rpc.request<LedgerByOwnerShape>("usage.byOwner", ledgerParams),
						rpc.request<BotRosterMeta[]>("bot.list", {}).catch(() => {
							rosterKnown = false;
							return [] as BotRosterMeta[];
						}),
					]);
					const rosterRows = Array.isArray(botList) ? botList : [];
					if (rosterKnown) {
						setBotRoster(new Map(rosterRows.map(bot => [bot.id, bot] as const)));
					}
					const botNames = new Map(rosterRows.map(bot => [bot.id, bot.name] as const));
					extension = mapLedgerToBotExtension(ledgerOverview, ledgerByOwner, botNames, rosterKnown);
				} catch {
					extension = {};
				}
				const merged: UsageDashboard = { ...main, ...extension };
				const nextHeat = yearly.timeSeries ?? [];
				setStats(merged);
				setHeatSeries(nextHeat);
				const nextSnapshot = readPersistedUsageSnapshot();
				nextSnapshot.byRange[cacheKey] = merged;
				if (nextHeat.length > 0) nextSnapshot.heatSeries = nextHeat;
				nextSnapshot.updatedAt = Date.now();
				writePersistedUsageSnapshot(nextSnapshot, cacheKey);
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
				if (!cached) setStats(null);
			} finally {
				setBusy(false);
			}
		},
		[rpc, customSpan],
	);
	useEffect(() => {
		void load(true, range);
	}, [load, range]);
	// Detail fetch rides the same range state (presets + custom span via
	// ledgerParamsFor); a stale response for a model the user already left
	// is dropped by the alive flag.
	useEffect(() => {
		if (!drillModel || !rpc) {
			setModelDetail(null);
			setModelDetailError(null);
			return;
		}
		let alive = true;
		setModelDetail(null);
		setModelDetailError(null);
		let params: LedgerParams & { model: string };
		try {
			params = { ...ledgerParamsFor(range, customSpan), model: drillModel };
		} catch (err) {
			setModelDetailError(err instanceof Error ? err.message : String(err));
			return;
		}
		void rpc
			.request<LedgerModelDetailShape>("usage.modelDetail", params)
			.then(res => {
				if (!alive) return;
				setModelDetail(res ?? null);
				if (!res) setModelDetailError(t("settings.usageModelDetailLoadFailed"));
			})
			.catch(err => {
				if (alive) setModelDetailError(err instanceof Error ? err.message : String(err));
			});
		return () => {
			alive = false;
		};
	}, [rpc, drillModel, range, customSpan]);
	const overall = stats?.overall;
	const series = stats?.timeSeries ?? [];
	const modelSeries = stats?.modelSeries ?? [];
	// ── Summary cards (user-facing metrics) ─────────────────────────────
	const tokensTotal = overall
		? overall.totalInputTokens +
			overall.totalOutputTokens +
			overall.totalCacheReadTokens +
			overall.totalCacheWriteTokens
		: 0;
	const displayTokens = overall
		? metricMode === "billable"
			? billableTokensOf({
					input: overall.totalInputTokens,
					output: overall.totalOutputTokens,
					cacheRead: overall.totalCacheReadTokens,
					cacheWrite: overall.totalCacheWriteTokens,
				})
			: tokensTotal
		: 0;
	const bookEquivalent = formatTokenBookEquivalent(displayTokens, locale, {
		seed: bookSeedRef.current,
		billable: metricMode === "billable",
	});
	const msgTotal = series.reduce((a, p) => a + p.requests, 0);
	const activeDays = series.filter(p => p.requests > 0).length;
	let streak = 0;
	for (let i = series.length - 1; i >= 0; i--) {
		if (series[i].requests > 0) streak++;
		else break;
	}
	const byRequests = [...(stats?.byModel ?? [])].sort((a, b) => b.totalRequests - a.totalRequests);
	// The stats DB keys a project by its encoded session-directory name
	// (`/D-Projects-demo/`), never a real path — label those folder names and
	// keep the recorded key on the row's title.
	const folderLabels = workspaceKeyLabels((stats?.byFolder ?? []).map(f => f.folder));
	const topModel = byRequests[0];
	const topShare =
		topModel && overall?.totalRequests ? Math.round((topModel.totalRequests / overall.totalRequests) * 100) : 0;
	const successRatePct =
		overall && overall.totalRequests > 0
			? Math.round((overall.successfulRequests / overall.totalRequests) * 1000) / 10
			: null;
	const cacheTokensTotal = overall ? overall.totalCacheReadTokens + overall.totalCacheWriteTokens : 0;
	// ── By-agent token share (main / subagent / advisor) ─────────────────
	// Fixed display order; agents absent from the range still show as 0%.
	const AGENT_META: Record<string, { label: string; color: string }> = {
		main: { label: t("settings.mainAgent"), color: "#ed4abf" },
		subagent: { label: t("settings.subagent"), color: "#9b4dff" },
		advisor: { label: t("general.advisor"), color: "#5ad8e6" },
	};
	const agentTokens = (stats?.byAgentType ?? []).map(a => {
		const tok = a.totalInputTokens + a.totalOutputTokens + a.totalCacheReadTokens + a.totalCacheWriteTokens;
		return { key: a.agentType, tokens: tok };
	});
	const agentTotalTokens = agentTokens.reduce((s, a) => s + a.tokens, 0);
	// ── Shared calendar window ──────────────────────────────────────────
	// Fixed 7/30 calendar days (zero-value days kept) so the heatmap grid
	// and trend bars follow real dates. `series`/`modelSeries` are day
	// buckets that only contain days with activity; they are mapped onto
	// the calendar window rather than compressed.
	const DAY_MS = 86400000;
	const rangeDays = range === "24h" ? 1 : range === "30d" ? 30 : range === "12w" ? 84 : range === "12m" ? 365 : 7;
	const keyOf = (ts: number): string => new Date(ts).toDateString();
	const dayIndex = new Map<string, (typeof series)[number]>();
	for (const p of series) {
		const k = keyOf(p.timestamp);
		if (!dayIndex.has(k)) dayIndex.set(k, p);
	}
	const todayStart = (() => {
		const d = new Date();
		d.setHours(0, 0, 0, 0);
		return d.getTime();
	})();
	const windowStart = todayStart - (rangeDays - 1) * DAY_MS;
	const windowDays: number[] = Array.from({ length: rangeDays }, (_, i) => windowStart + i * DAY_MS);
	const inWindow = (ts: number): boolean => ts >= windowStart && ts <= todayStart;
	// ── Heatmap: full-year contribution graph (GitHub parity) ───────────
	// One cell per calendar day over the last 365 days; columns are
	// calendar weeks (Mon..Sun, Monday top), today bottom-right. The
	// 7d/30d range toggle does NOT resize the graph — it refocuses which
	// days are highlighted (full color) versus dimmed history, so the
	// switch reads as a color morph over a stable grid.
	const heatMax = Math.max(1, ...heatSeries.map(p => p.tokens));
	const heatIndex = new Map<string, (typeof heatSeries)[number]>();
	for (const p of heatSeries) {
		const k = keyOf(p.timestamp);
		if (!heatIndex.has(k)) heatIndex.set(k, p);
	}
	const yearStart = todayStart - 364 * DAY_MS;
	const gridStart = yearStart - ((new Date(yearStart).getDay() + 6) % 7) * DAY_MS; // Monday of the year's first week
	const totalSlots = Math.floor((todayStart - gridStart) / DAY_MS) + 1; // ≤ 371 → ≤ 53 columns
	const heatCols = Math.ceil(totalSlots / 7);
	const heatGrid: ((typeof heatSeries)[number] | null | undefined)[][] = Array.from({ length: heatCols }, () =>
		Array(7).fill(undefined),
	);
	for (let i = 0; i < totalSlots; i++) {
		const ts = gridStart + i * DAY_MS;
		heatGrid[Math.floor(i / 7)][i % 7] = heatIndex.get(keyOf(ts)) ?? null;
	}
	const heatRowLabels = ["一", "三", "五"];
	const fmtDay = (ts: number): string =>
		new Date(ts).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
	// ── Token trend (stacked bars): by model today, by bot when the backend
	// aggregation lands. Top-7 keys stay individual; the rest fold into one
	// "Other" series (dsbot TOP_SERIES parity). ────────────────────────────
	const MODEL_COLORS = ["#4c8dff", "#34b97c", "#9b7bff", "#f5a742", "#e0688a", "#3ec6c8", "#8a9db5"];
	const days = windowDays;
	const trendPoints: TrendPoint[] =
		trendBy === "model"
			? modelSeries.map(point => ({ timestamp: point.timestamp, key: point.model, tokens: point.tokens }))
			: (stats?.botSeries ?? []).map(point => ({
					timestamp: point.timestamp,
					key: point.botId,
					tokens: point.tokens,
				}));
	const trendBuckets = [...new Set(trendPoints.map(point => point.timestamp))]
		.sort((a, b) => a - b)
		.filter(ts => (range === "24h" ? ts >= Date.now() - 86400000 : inWindow(ts)));
	const botNameOf = new Map((stats?.byBot ?? []).map(row => [row.botId, row.name ?? row.botId]));
	const foldedTrend = buildTrendSeries(
		trendPoints.filter(point => trendBuckets.includes(point.timestamp)),
		trendBuckets,
		TOP_SERIES,
		t("settings.usageOther"),
	);
	const trendSeriesAll = foldedTrend.map((serie, i) => ({
		key: serie.key,
		name:
			trendBy === "bot"
				? serie.key === "__other"
					? serie.name
					: (botNameOf.get(serie.key) ?? serie.name)
				: serie.name,
		color: serie.key === "__other" ? "#6b7280" : MODEL_COLORS[i % MODEL_COLORS.length],
		data: serie.data,
	}));
	const trendSeries = trendKey
		? trendSeriesAll.filter(serie => serie.key === trendKey || serie.name === trendKey)
		: trendSeriesAll;
	const trendLabels =
		range === "24h"
			? trendBuckets.map(ts => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))
			: trendBuckets.map(d => fmtDay(d));
	const trendColorByKey = new Map<string, string>();
	for (const serie of trendSeriesAll) {
		if (serie.key !== "__other") {
			trendColorByKey.set(serie.key, serie.color);
			trendColorByKey.set(serie.name, serie.color);
		}
	}
	const rowTokensOf = (row: UsageAggregated): number =>
		tokensForMode(
			{
				input: row.totalInputTokens,
				output: row.totalOutputTokens,
				cacheRead: row.totalCacheReadTokens,
				cacheWrite: row.totalCacheWriteTokens,
			},
			metricMode,
		);
	const rankedModels = [...(stats?.byModel ?? [])]
		.map(model => ({ model, tokens: rowTokensOf(model) }))
		.sort((a, b) => b.tokens - a.tokens || b.model.totalRequests - a.model.totalRequests);
	const modelTokensSum = rankedModels.reduce((acc, entry) => acc + entry.tokens, 0);
	const rankedBots = [...(stats?.byBot ?? [])]
		.map(bot => ({ bot, tokens: rowTokensOf(bot) }))
		.sort((a, b) => b.tokens - a.tokens || b.bot.totalRequests - a.bot.totalRequests);
	const botTokensSum = rankedBots.reduce((acc, entry) => acc + entry.tokens, 0);
	const rankedFolders = [...(stats?.byFolder ?? [])]
		.map(folder => ({ folder, tokens: rowTokensOf(folder) }))
		.sort((a, b) => b.tokens - a.tokens || b.folder.totalRequests - a.folder.totalRequests);
	const folderTokensSum = rankedFolders.reduce((acc, entry) => acc + entry.tokens, 0);
	const rawHeroBarValues =
		range === "24h"
			? series.slice(-24).map(point => point.tokens ?? 0)
			: days.map(d => dayIndex.get(keyOf(d))?.tokens ?? 0);
	const heroBarValues = (() => {
		const maxBars = 30;
		if (rawHeroBarValues.length <= maxBars) return rawHeroBarValues;
		const buckets: number[] = [];
		for (let i = 0; i < maxBars; i++) {
			const start = Math.floor((i * rawHeroBarValues.length) / maxBars);
			const end = Math.floor(((i + 1) * rawHeroBarValues.length) / maxBars);
			let sum = 0;
			for (let j = start; j < end; j++) sum += rawHeroBarValues[j] ?? 0;
			buckets.push(sum);
		}
		return buckets;
	})();
	const heroBarMax = Math.max(1, ...heroBarValues);
	const rangeLabelKey =
		range === "24h"
			? "settings.usageRange24h"
			: range === "30d"
				? "settings.last30Days"
				: range === "12w"
					? "settings.usageRange12w"
					: range === "12m"
						? "settings.usageRange12m"
						: "settings.last7Days";
	const tweenedTotal = useTweenNumber(displayTokens);
	const prevTokensTotal =
		stats?.previousTotalTokens ??
		(stats?.previousOverall
			? stats.previousOverall.totalInputTokens +
				stats.previousOverall.totalOutputTokens +
				stats.previousOverall.totalCacheReadTokens +
				stats.previousOverall.totalCacheWriteTokens
			: null);
	const totalDeltaPct =
		prevTokensTotal && prevTokensTotal > 0
			? Math.round(((tokensTotal - prevTokensTotal) / prevTokensTotal) * 100)
			: null;
	const cacheHitPct = cacheHitRatePct(overall);
	// Hero strip (dsbot usage-card parity): today's tokens and the per-day
	// average behind the range total, from the same day buckets the bars use.
	const todayTokens = series
		.filter(p => keyOf(p.timestamp) === keyOf(todayStart))
		.reduce((a, p) => a + (p.tokens ?? 0), 0);
	const avgDayTokens = tokensTotal / rangeDays;
	// Token composition (input / output / cache): the stacked share bar under
	// the summary cards, same legend pattern as the by-agent split below.
	const composition = overall
		? [
				{ label: t("settings.inputTokens"), value: overall.totalInputTokens, color: "#4c8dff" },
				{ label: t("settings.outputTokens"), value: overall.totalOutputTokens, color: "#34b97c" },
				{ label: t("settings.cacheTokens"), value: cacheTokensTotal, color: "#9b7bff" },
			]
		: [];
	// ── Model drill-down derived faces ────────────────────────────────────
	const openModelDetail = useCallback(
		(ref: string): void => {
			setDrillModel(resolveLedgerModelKey(stats?.byModel ?? [], ref));
		},
		[stats],
	);
	const detailView = modelDetail
		? mapModelDetail(modelDetail, owner => {
				if (owner.ownerKind === "bot") return botNameOf.get(owner.key) ?? owner.key;
				if (owner.ownerKind === "room") return `${t("settings.usageRoomOwner")} · ${owner.key.slice(0, 8)}`;
				if (owner.ownerKind === "workbench") return t("settings.usageWorkbenchOwner");
				return owner.key;
			})
		: null;
	const drillProvider = drillModel ? modelDetail?.model?.split("/")[0] : undefined;
	const drillBareModel = drillModel
		? (modelDetail?.model ?? drillModel).split("/").slice(1).join("/") || drillModel
		: "";
	// Bucket keys ride the span unit (hour "… 14" / day / week Monday /
	// month "YYYY-MM"): render the short calendar label for chart + table.
	const fmtBucketKey = (key: string): string => {
		if (key.includes(" ")) return `${key.slice(11)}:00`;
		const parts = key.split("-");
		if (parts.length === 2) return `${Number(parts[1])}月`;
		return parts.length === 3 ? `${Number(parts[1])}/${Number(parts[2])}` : key;
	};
	return (
		<div className="gui-usage-page">
			<p className="gui-settings-page-desc" title={t("settings.usageDaemonFaceNote")}>
				{t("settings.usageStatisticsDescription")}
			</p>
			<div className="gui-usage-toolbar">
				<Segmented<UsageRange>
					className="gui-seg--compact gui-usage-range-seg"
					ariaLabel={t("settings.usageStatistics")}
					value={range}
					options={[
						{ value: "24h", label: isZh ? "24小时" : "24h" },
						{ value: "7d", label: isZh ? "7天" : "7d" },
						{ value: "30d", label: isZh ? "30天" : "30d" },
						{ value: "12w", label: isZh ? "12周" : "12w" },
						{ value: "12m", label: isZh ? "12个月" : "12m" },
						{ value: "custom", label: t("settings.usageRangeCustom") },
					]}
					onChange={r => {
						setRange(r);
						persistRange(r);
						if (r === "custom") persistCustomSpan(customSpan);
					}}
				/>
				<div className="gui-usage-toolbar-right">
					<Segmented<UsageMetricMode>
						className="gui-seg--compact"
						ariaLabel={isZh ? "统计口径" : "Token scope"}
						value={metricMode}
						options={[
							{ value: "all", label: isZh ? "总计" : "Total" },
							{ value: "billable", label: isZh ? "计费" : "Billable" },
						]}
						onChange={next => {
							setMetricModeState(next);
							setUsageMetricMode(next);
						}}
					/>
					<Button
						className="min-w-[84px]"
						disabled={busy || !rpc}
						leadingIcon={
							<MorphIcon
								icon={busy ? LoaderCircleIconData : RefreshCwIconData}
								size={14}
								spring="snappy"
								className={busy ? "gui-spin" : undefined}
							/>
						}
						onClick={() => {
							tapFeedback();
							void load(true, range, true);
						}}
					>
						{t("settings.refresh")}
					</Button>
				</div>
			</div>
			<HeightMorph morphKey={range === "custom" ? "custom" : "closed"}>
				{range === "custom" ? (
					<div className="gui-usage-custom-range">
						<UsageDateRangePicker
							from={customSpan.from}
							to={customSpan.to}
							disabled={false}
							onChange={(from, to) => {
								const span = { from, to };
								setCustomSpan(span);
								persistCustomSpan(span);
							}}
						/>
						<span
							className="gui-usage-custom-note"
							style={!isValidCustomSpan(customSpan) ? { color: "var(--color-error)" } : undefined}
						>
							{isValidCustomSpan(customSpan)
								? t("settings.usageCustomDashboardNote")
								: t("settings.usageCustomInvalidRange")}
						</span>
					</div>
				) : null}
			</HeightMorph>
			<HeightMorph morphKey={drillModel ?? "__home"}>
				{drillModel ? (
					<div className="gui-usage-model-detail" data-usage-model-detail={drillModel}>
						<div className="gui-usage-drill-row">
							<Button
								size="xs"
								leadingIcon="arrow-left-s"
								aria-label={t("settings.usageBackToOverview")}
								onClick={() => setDrillModel(null)}
							>
								{t("settings.usageBackToOverview")}
							</Button>
							<span className="gui-usage-crumb">
								{t("settings.usageStatistics")} /{" "}
								<span className="gui-usage-crumb-model">{drillBareModel}</span>
							</span>
						</div>
						<div className="gui-usage-detail-head">
							<ModelBrandIcon provider={drillProvider ?? ""} modelId={drillBareModel} size={20} />
							<div className="min-w-0">
								<div className="truncate text-[15px] font-semibold" title={drillModel}>
									{drillBareModel}
								</div>
								<div className="truncate text-[12px] text-[var(--color-text-muted)]">
									{t("settings.usageModelDetail")}
									{drillProvider ? ` · ${drillProvider}` : ""}
								</div>
							</div>
						</div>
						{modelDetailError ? (
							<div className="gui-settings-row text-[13px] text-[var(--color-error)]">{modelDetailError}</div>
						) : !detailView?.total ? (
							<div className="gui-settings-row text-[13px] text-[var(--color-text-faint)]">…</div>
						) : detailView.total.total <= 0 && detailView.buckets.length === 0 ? (
							<div className="gui-settings-row text-[13px] text-[var(--color-text-faint)]">
								{t("settings.usageModelNoData")}
							</div>
						) : (
							<>
								<div className="gui-usage-metrics gui-settings-group-card gui-settings-group-card--spliced">
									<div className="gui-stats-card">
										<div className="font-mono text-[20px] font-semibold tabular-nums">
											{fmtCompact(detailView.total.total)}
										</div>
										<div className="text-[11px] text-[var(--color-text-faint)]">Token</div>
									</div>
									<div className="gui-stats-card">
										<div className="font-mono text-[20px] font-semibold tabular-nums">
											{fmtCompact(detailView.total.calls)}
										</div>
										<div className="text-[11px] text-[var(--color-text-faint)]">
											{t("settings.usageCalls")}
										</div>
									</div>
									<div className="gui-stats-card">
										<div className="font-mono text-[20px] font-semibold tabular-nums">
											{fmtCompact(detailView.total.cacheRead)}
										</div>
										<div className="text-[11px] text-[var(--color-text-faint)]">
											{t("settings.usageCacheRead")}
										</div>
									</div>
									<div className="gui-stats-card">
										<div className="font-mono text-[20px] font-semibold tabular-nums">
											{fmtCompact(detailView.total.output)}
										</div>
										<div className="text-[11px] text-[var(--color-text-faint)]">
											{t("settings.usageOutput")}
										</div>
									</div>
								</div>
								{detailView.buckets.length > 0 && (
									<div className="gui-settings-section gui-usage-panel">
										<div className="gui-settings-section-title">{t("settings.dailyTokenTrend")}</div>
										<BarChart
											className="mt-2"
											height={140}
											hover
											formatTipValue={n => fmtCompact(n)}
											tipTotalLabel={total => `${Math.round(total).toLocaleString("en-US")} tok`}
											series={[
												{
													name: drillBareModel,
													color: "#4c8dff",
													data: detailView.buckets.map(b => b.total),
												},
											]}
											labels={detailView.buckets.map(b => fmtBucketKey(b.key))}
											formatY={n => fmtCompact(n)}
										/>
									</div>
								)}
								{detailView.owners.length > 0 && (
									<div className="gui-settings-section gui-usage-panel">
										<div className="gui-settings-section-title">{t("settings.usageModelByBotShare")}</div>
										<div className="gui-settings-group-card">
											{detailView.owners.map(owner => (
												<div
													key={`${owner.ownerKind}:${owner.key}`}
													className="gui-settings-row"
													data-usage-detail-owner={owner.key}
												>
													<div className="min-w-0 flex-1">
														<div className="truncate text-[13px] font-medium">{owner.label}</div>
														<div className="gui-usage-share" aria-hidden="true">
															<span style={{ width: `${Math.max(2, owner.sharePct)}%` }} />
														</div>
													</div>
													<div className="flex items-center gap-3 whitespace-nowrap text-[12px]">
														<span className="text-[var(--color-text-muted)]">
															{fmtCompact(owner.calls)} {t("settings.usageCalls")}
														</span>
														<span className="text-[var(--color-text-muted)]">
															{fmtCompact(owner.total)} {t("settings.tokensUnit")}
														</span>
														<span className="font-mono font-semibold tabular-nums">
															{owner.sharePct}%
														</span>
													</div>
												</div>
											))}
										</div>
									</div>
								)}
								{detailView.buckets.length > 0 && (
									<div className="gui-settings-section gui-usage-panel">
										<div className="gui-settings-section-title">{t("settings.usageModelDailyDetail")}</div>
										<div className="gui-settings-group-card gui-usage-detail-table" data-usage-detail-table>
											<div className="gui-usage-detail-row gui-usage-detail-row--head" aria-hidden="true">
												<span>{t("settings.date")}</span>
												<span>{t("settings.inputTokens")}</span>
												<span>{t("settings.usageCacheRead")}</span>
												<span>{t("settings.outputTokens")}</span>
												<span>{t("settings.usageCalls")}</span>
											</div>
											{detailView.buckets.map(bucket => (
												<div key={bucket.key} className="gui-usage-detail-row">
													<span className="tabular-nums">{fmtBucketKey(bucket.key)}</span>
													<span>{fmtCompact(bucket.input)}</span>
													<span>{fmtCompact(bucket.cacheRead)}</span>
													<span>{fmtCompact(bucket.output)}</span>
													<span>{fmtCompact(bucket.calls)}</span>
												</div>
											))}
										</div>
									</div>
								)}
							</>
						)}
					</div>
				) : (
					<>
						{quotaData &&
						(quotaData.reports.length > 0 ||
							quotaData.disabledCredentials.length > 0 ||
							quotaData.reloginDeadlines.length > 0) ? (
							<div className="gui-usage-panel gui-usage-quota-panel">
								<QuotaSummaryGrid
									data={quotaData}
									loading={quotaSnap.loading}
									refreshing={quotaSnap.refreshing}
									onRefresh={() => void loadQuota(true)}
									onFixCredentials={() =>
										window.dispatchEvent(
											new CustomEvent("musepi-gui-open-settings-section", { detail: "model" }),
										)
									}
								/>
							</div>
						) : null}
						{error ? (
							<div className="gui-settings-row text-[13px] text-[var(--color-error)]">{error}</div>
						) : !stats || !overall ? (
							<div className="gui-usage-skeleton" role="status" aria-busy="true" data-usage-skeleton="">
								<div className="gui-usage-skel-head" aria-hidden="true">
									<span className="gui-git-skel-line gui-usage-skel-pill" />
									<span className="gui-git-skel-line gui-usage-skel-cost" />
								</div>
								<div className="gui-usage-skel-total" aria-hidden="true" />
								<div className="gui-usage-skel-kpis" aria-hidden="true">
									<span className="gui-usage-skel-tile" />
									<span className="gui-usage-skel-tile" />
									<span className="gui-usage-skel-tile" />
									<span className="gui-usage-skel-tile" />
								</div>
								<span className="sr-only">{t("settings.loading")}</span>
							</div>
						) : (
							<>
								{/* Hero: liquid-glass pointer-lit headline card — range total +
								 * delta badge + sparkline + spliced core KPI footer (zero duplication). */}
								<div className="gui-usage-hero gui-edge-glow">
									<div className="gui-usage-hero-head">
										<span className="gui-usage-hero-label">
											<Icon name="bar-chart-box" className="h-3.5 w-3.5" />
											<span>{t(rangeLabelKey as never)}</span>
										</span>
										<span className="gui-usage-hero-cost tabular-nums" title={t("settings.cost")}>
											<SlidingNumber value={overall.totalCost} format={fmtCost} />
										</span>
									</div>
									<div className="gui-usage-hero-body">
										<div className="gui-usage-hero-main">
											<div className="gui-usage-hero-total">
												<span className="font-mono text-[32px] font-semibold leading-none tracking-tight tabular-nums">
													<SlidingNumber value={displayTokens} format={fmtCompact} />
												</span>
												<span className="text-[12px] font-medium text-[var(--color-text-muted)]">
													{metricMode === "billable" ? (isZh ? "计费 Token" : "Billable") : "Token"}
												</span>
												{totalDeltaPct != null ? (
													<span
														className="gui-usage-delta gui-usage-delta--pill"
														data-up={totalDeltaPct >= 0 ? "true" : "false"}
														title={t("settings.usageComparePrev")}
													>
														{totalDeltaPct >= 0 ? "↑" : "↓"} {Math.abs(totalDeltaPct)}%
													</span>
												) : null}
											</div>
											<div className="gui-usage-hero-meta">
												<span>
													{t("settings.overviewCardTodayTokens", { value: fmtCompact(todayTokens) })}
												</span>
												<span className="gui-usage-hero-dot" aria-hidden="true" />
												<span>{t("settings.usageDailyAvg", { value: fmtCompact(avgDayTokens) })}</span>
											</div>
											{bookEquivalent ? (
												<div className="gui-usage-book-note">{bookEquivalent.text}</div>
											) : null}
										</div>
										<div className="gui-usage-hero-bars" aria-hidden="true">
											{heroBarValues.map((v, i) => (
												<span
													key={i}
													className={`gui-usage-hero-bar${v <= 0 ? " gui-usage-hero-bar--zero" : ""}`}
													style={{
														height: v > 0 ? `${Math.max(14, (v / heroBarMax) * 100)}%` : undefined,
													}}
													title={fmtCompact(v)}
												/>
											))}
										</div>
									</div>
									<div className="gui-usage-hero-kpis">
										<div className="gui-usage-hero-kpi">
											<span className="gui-usage-hero-kpi-val tabular-nums">
												{cacheHitPct == null ? (
													"—"
												) : (
													<>
														<SlidingNumber value={cacheHitPct} />%
													</>
												)}
											</span>
											<span className="gui-usage-hero-kpi-label">{t("settings.usageCacheHitRate")}</span>
										</div>
										<div className="gui-usage-hero-kpi">
											<span className="gui-usage-hero-kpi-val tabular-nums">
												<SlidingNumber value={overall.totalOutputTokens} format={fmtCompact} />
											</span>
											<span className="gui-usage-hero-kpi-label">{t("settings.usageOutput")}</span>
										</div>
										<div className="gui-usage-hero-kpi">
											<span className="gui-usage-hero-kpi-val tabular-nums">
												<SlidingNumber value={overall.totalRequests} format={n => n.toLocaleString()} />
											</span>
											<span className="gui-usage-hero-kpi-label">{t("settings.usageCalls")}</span>
										</div>
										<div className="gui-usage-hero-kpi">
											<span className="gui-usage-hero-kpi-val tabular-nums">
												<SlidingNumber value={stats.sessionCount ?? 0} />
											</span>
											<span className="gui-usage-hero-kpi-label">{t("settings.sessionCount")}</span>
										</div>
									</div>
								</div>
								<div className="gui-usage-telemetry-grid">
									{[
										{
											icon: "equalizer-2",
											label: t("settings.mostUsedModel"),
											value: topModel ? topModel.model : "—",
											sub: topModel ? `${t("settings.usageShare")} ${topShare}%` : null,
										},
										{
											icon: "database-2",
											label: t("settings.cacheTokens"),
											value: fmtCompact(cacheTokensTotal),
											sub: null,
										},
										{
											icon: "calendar-schedule",
											label: t("settings.activeDays"),
											value: String(activeDays),
											sub: streak > 0 ? `${t("settings.currentStreak")} ${streak}` : null,
										},
										{
											icon: "chat-4",
											label: t("settings.messageCount"),
											value: fmtCompact(msgTotal),
											sub: null,
										},
										{
											icon: "shield-check",
											label: t("settings.successRate"),
											value: successRatePct == null ? "—" : `${successRatePct}%`,
											sub: overall
												? `${fmtCompact(overall.failedRequests)} ${t("settings.failedRequests")}`
												: null,
										},
										{
											icon: "timer",
											label: t("settings.avgTtft"),
											value: fmtMs(overall?.avgTtft ?? null),
											sub: null,
										},
										{
											icon: "pulse",
											label: t("settings.tokensPerSecond"),
											value:
												overall?.avgTokensPerSecond == null
													? "—"
													: `${fmtCompact(overall.avgTokensPerSecond)} tok/s`,
											sub: null,
										},
									].map(card => (
										<div key={card.label} className="gui-stats-card gui-edge-glow">
											<div
												className="truncate font-mono text-[17px] font-semibold leading-none tabular-nums"
												title={
													typeof card.value === "string" && card.value.length > 18 ? card.value : undefined
												}
											>
												{card.value}
											</div>
											<div className="flex items-center justify-between gap-1.5 text-[11px] text-[var(--color-text-faint)]">
												<span className="flex min-w-0 items-center gap-1.5">
													<Icon name={card.icon as never} className="h-3 w-3 shrink-0" />
													<span className="truncate">{card.label}</span>
												</span>
												{card.sub && (
													<span className="shrink-0 text-[var(--color-text-muted)]">{card.sub}</span>
												)}
											</div>
										</div>
									))}
								</div>
								{/* Token composition: input / output / cache share of the range. */}
								{tokensTotal > 0 && (
									<div className="gui-settings-section gui-usage-panel">
										<div className="gui-settings-section-title">{t("settings.usageCompositionTitle")}</div>
										<div
											className="mt-3 flex h-3 w-full overflow-hidden rounded-full"
											style={{ background: "var(--border)" }}
										>
											{composition.map(seg => {
												const share = tokensTotal > 0 ? seg.value / tokensTotal : 0;
												if (share <= 0) return null;
												return (
													<div
														key={seg.label}
														className="h-full"
														style={{ width: `${share * 100}%`, background: seg.color }}
														title={`${seg.label}: ${fmtCompact(seg.value)}`}
													/>
												);
											})}
										</div>
										<div className="mt-2.5 space-y-1.5">
											{composition.map(seg => (
												<div
													key={seg.label}
													className="flex items-center justify-between gap-3 text-[12px]"
												>
													<div className="flex min-w-0 items-center gap-2">
														<span
															className="h-2.5 w-2.5 shrink-0 rounded-full"
															style={{ background: seg.color }}
														/>
														<span className="truncate text-[var(--color-text-primary)]">{seg.label}</span>
													</div>
													<div className="flex items-center gap-3 whitespace-nowrap">
														<span className="text-[var(--color-text-muted)]">
															{fmtCompact(seg.value)} {t("settings.tokensUnit")}
														</span>
														<span className="font-mono font-semibold tabular-nums text-[var(--color-text-primary)]">
															{Math.round((seg.value / tokensTotal) * 100)}%
														</span>
													</div>
												</div>
											))}
										</div>
									</div>
								)}
								{/* Active heatmap: one cell per day, depth = tokens */}
								<div className="gui-settings-section gui-usage-panel">
									<div className="flex items-center justify-between">
										<div className="gui-settings-section-title">{t("settings.activeHeatmap")}</div>
										<div className="flex items-center gap-1 text-[10.5px] text-[var(--color-text-muted)]">
											<span>{t("settings.lessActivity")}</span>
											<span className="flex gap-0.5">
												{[0.08, 0.2, 0.4, 0.65, 1].map(a => (
													<span
														key={a}
														className="h-2.5 w-2.5 rounded-[3px]"
														style={{
															background: `color-mix(in oklab, var(--color-accent) ${a * 100}%, transparent)`,
														}}
													/>
												))}
											</span>
											<span>{t("settings.moreActivity")}</span>
										</div>
									</div>
									<div className="mt-2">
										{/* Fluid graph (user callout: the fixed 11px grid left the
										 * wide settings pane mostly empty): the graph is a centered
										 * column capped at ~920px (53 cols × 15px + labels); below
										 * the cap columns share the free width (`flex-1`), cells
										 * track their column via aspect-square, so the grid fills
										 * narrow panes and centers wide ones. Month + weekday
										 * labels mirror the column geometry to stay aligned. */}
										<div className="flex justify-center">
											<div className="flex min-w-0 w-full max-w-[920px] flex-col">
												{/* Month labels: shown when a column's data first rolls
												 * into a new month (GitHub contribution-graph style). */}
												<div className="flex gap-[2px]">
													<div className="w-[13px] shrink-0" />
													{heatGrid.map((_col, ci) => {
														// GitHub rule: the column containing the 1st of a month
														// shows that month — independent of data, so all 12
														// months label the year view.
														const firstOfMonth = Array.from(
															{ length: 7 },
															(_, r) => gridStart + (ci * 7 + r) * DAY_MS,
														).find(ts => new Date(ts).getDate() === 1);
														const label = firstOfMonth
															? `${new Date(firstOfMonth).getMonth() + 1}月`
															: "";
														return (
															<div
																key={ci}
																className="min-w-0 max-w-[15px] flex-1 overflow-visible whitespace-nowrap text-center text-[8.5px] leading-[11px] text-[var(--color-text-faint)]"
															>
																{label}
															</div>
														);
													})}
												</div>
												<div className="mt-[2px] flex gap-[2px]">
													{/* Weekday row labels: Mon / Wed / Fri (GitHub parity).
													 * 1fr rows stretch with the fluid columns above. */}
													<div
														className="grid w-[13px] shrink-0 self-stretch pr-[4px] text-[8.5px] leading-none text-[var(--color-text-faint)]"
														style={{ gridTemplateRows: "repeat(7, 1fr)", gap: "2px" }}
													>
														<span className="flex items-center">{heatRowLabels[0]}</span>
														<span />
														<span className="flex items-center">{heatRowLabels[1]}</span>
														<span />
														<span className="flex items-center">{heatRowLabels[2]}</span>
													</div>
													{heatGrid.map((col, ci) => (
														<div key={ci} className="flex min-w-0 max-w-[15px] flex-1 flex-col gap-[2px]">
															{col.map((d, ri) =>
																d === undefined ? (
																	// Future day (beyond today) — no cell at all.
																	<div key={ri} className="aspect-square w-full" />
																) : (
																	<div
																		key={ri}
																		title={
																			d
																				? t("settings.usageDayTitle", {
																						date: fmtDay(d.timestamp),
																						tokens: fmtCompact(d.tokens),
																						requests: String(d.requests),
																					})
																				: undefined
																		}
																		className="aspect-square w-full rounded-[2px] hover:scale-110"
																		style={{
																			background: d
																				? d.requests > 0
																					? `color-mix(in oklab, var(--color-accent) ${Math.max(12, (d.tokens / heatMax) * 100)}%, transparent)`
																					: "color-mix(in oklab, var(--color-text) 6%, transparent)"
																				: "color-mix(in oklab, var(--color-text) 3%, transparent)",
																			// Selected range (last 7/30 days) stays full color; older
																			// history dims — the 7d↔30d switch morphs which days are lit.
																			opacity: d && !inWindow(d.timestamp) ? 0.35 : 1,
																			transition:
																				"background 200ms ease, opacity 200ms ease, transform 100ms ease",
																		}}
																	/>
																),
															)}
														</div>
													))}
												</div>
											</div>
										</div>
									</div>
								</div>
								{/* Token usage by agent (main / subagent / advisor) — CLI parity */}
								{agentTotalTokens > 0 && (
									<div className="gui-settings-section gui-usage-panel">
										<div className="gui-settings-section-title">{t("settings.byAgent")}</div>
										<div
											className="mt-2 flex h-3 w-full overflow-hidden rounded-full"
											style={{ background: "var(--border)" }}
										>
											{Object.keys(AGENT_META).map(k => {
												const seg = agentTokens.find(a => a.key === k);
												const share = seg ? seg.tokens / agentTotalTokens : 0;
												if (share <= 0) return null;
												return (
													<div
														key={k}
														className="h-full"
														style={{ width: `${share * 100}%`, background: AGENT_META[k].color }}
														title={`${AGENT_META[k].label}: ${Math.round(share * 100)}%`}
													/>
												);
											})}
										</div>
										<div className="mt-2 space-y-1.5">
											{Object.keys(AGENT_META).map(k => {
												const seg = agentTokens.find(a => a.key === k);
												const tokens = seg?.tokens ?? 0;
												const share = agentTotalTokens > 0 ? tokens / agentTotalTokens : 0;
												return (
													<div key={k} className="flex items-center justify-between gap-3 text-[12px]">
														<div className="flex min-w-0 items-center gap-2">
															<span
																className="h-2.5 w-2.5 shrink-0 rounded-full"
																style={{ background: AGENT_META[k].color }}
															/>
															<span className="truncate text-[var(--color-text-primary)]">
																{AGENT_META[k].label}
															</span>
														</div>
														<div className="flex items-center gap-3 whitespace-nowrap">
															<span className="text-[var(--color-text-muted)]">
																{fmtCompact(tokens)} {t("settings.tokensUnit")}
															</span>
															<span className="font-mono font-semibold tabular-nums text-[var(--color-text-primary)]">
																{Math.round(share * 100)}%
															</span>
														</div>
													</div>
												);
											})}
										</div>
									</div>
								)}
								{/* Requests & errors over time — now rendered by the shared
								 * zero-dependency <LineChart> (responsive pixel-coordinate
								 * SVG, no preserveAspectRatio stretch, CSS-var theme). */}
								{series.length > 0 && (
									<div className="gui-settings-section gui-usage-panel">
										<div className="gui-settings-section-title">{t("settings.requestsErrors")}</div>
										<LineChart
											className="mt-2"
											height={120}
											hover
											highlight={lineHighlight}
											formatTipValue={n => fmtCompact(n)}
											tipTotalLabel={total => `${Math.round(total).toLocaleString("en-US")} tok`}
											yMax={Math.max(1, ...series.map(p => Math.max(p.requests, p.errors)))}
											series={[
												{
													name: t("settings.requests"),
													color: "#5ad8e6",
													data: series.map(p => p.requests),
												},
												{ name: t("settings.errors"), color: "#ff6b7d", data: series.map(p => p.errors) },
											]}
											labels={series.map(p => fmtDay(p.timestamp))}
											formatY={n => fmtCompact(n)}
										/>
										<div className="mt-1.5 flex items-center gap-4 text-[10.5px] text-[var(--color-text-muted)]">
											<span
												className="flex items-center gap-1.5"
												onMouseEnter={() => setLineHighlight(t("settings.requests"))}
												onMouseLeave={() => setLineHighlight(null)}
											>
												<span className="h-2 w-2 rounded-full" style={{ background: "#5ad8e6" }} />
												{t("settings.requests")}
											</span>
											<span
												className="flex items-center gap-1.5"
												onMouseEnter={() => setLineHighlight(t("settings.errors"))}
												onMouseLeave={() => setLineHighlight(null)}
											>
												<span className="h-2 w-2 rounded-full" style={{ background: "#ff6b7d" }} />
												{t("settings.errors")}
											</span>
										</div>
									</div>
								)}
								{/* Token trend, stacked — shared <BarChart>. The By-bot dimension rides
					    the backend botSeries when it lands; until then that mode shows its
					    pending note instead of an empty chart. Top-7 + folded rest. */}
								{trendBuckets.length > 0 || trendBy === "bot" ? (
									<div className="gui-settings-section gui-usage-panel">
										<div className="gui-usage-trend-head">
											<div className="gui-settings-section-title">{t("settings.dailyTokenTrend")}</div>
											<Segmented<"model" | "bot">
												className="gui-seg--compact"
												ariaLabel={t("settings.dailyTokenTrend")}
												value={trendBy}
												options={[
													{ value: "model", label: t("settings.usageByModel") },
													{ value: "bot", label: t("settings.usageByBot") },
												]}
												onChange={next => {
													setTrendBy(next);
													persistTrendBy(next);
													setTrendKey(null);
												}}
											/>
										</div>
										{trendBy === "bot" && !stats.botSeries?.length ? (
											<div className="gui-usage-trend-pending">{t("settings.usageByBotPending")}</div>
										) : (
											<>
												{trendKey ? (
													<div className="gui-usage-drill-row">
														<span className="gui-usage-drill-chip">{trendKey}</span>
														{trendBy === "model" ? (
															<Button size="xs" onClick={() => openModelDetail(trendKey)}>
																{t("settings.usageModelOpenDetail")}
															</Button>
														) : null}
														<Button size="xs" onClick={() => setTrendKey(null)}>
															{t("settings.usageShowAll")}
														</Button>
													</div>
												) : null}
												<BarChart
													className="mt-2"
													height={140}
													hover
													highlight={trendHighlight}
													formatTipValue={n => fmtCompact(n)}
													tipTotalLabel={total => `${Math.round(total).toLocaleString("en-US")} tok`}
													series={trendSeries}
													labels={trendLabels}
													formatY={n => fmtCompact(n)}
												/>
												{trendSeries.length > 1 && (
													<div
														className="mt-2 flex flex-wrap gap-x-3 gap-y-1"
														onMouseLeave={() => setTrendHighlight(null)}
													>
														{trendSeries.map(serie => {
															const drillable = trendBy === "model" && serie.key !== "__other";
															return (
																<span
																	key={serie.key}
																	className="flex items-center gap-1 text-[11px] text-[var(--color-text-muted)]"
																	data-usage-legend-model={drillable ? serie.key : undefined}
																	title={drillable ? t("settings.usageModelOpenDetail") : undefined}
																	style={{
																		...(trendHighlight && trendHighlight !== serie.name
																			? { opacity: 0.45 }
																			: {}),
																		...(drillable ? { cursor: "pointer" } : {}),
																	}}
																	onMouseEnter={() => setTrendHighlight(serie.name)}
																	onClick={
																		drillable
																			? () =>
																					setTrendKey(prev =>
																						prev === serie.key ? null : serie.key,
																					)
																			: undefined
																	}
																>
																	<span
																		className="h-2 w-2 rounded-full"
																		style={{ background: serie.color }}
																	/>
																	<span className="max-w-[140px] truncate">{serie.name}</span>
																</span>
															);
														})}
													</div>
												)}
											</>
										)}
									</div>
								) : null}
								{/* Dual leaderboards (By Model + Bot Leaderboard) + By Project panel. */}
								{rankedModels.length > 0 || rankedBots.length > 0 ? (
									<div
										className="gui-usage-leaderboards"
										data-single={rankedModels.length > 0 && rankedBots.length > 0 ? undefined : "true"}
									>
										{rankedModels.length > 0 ? (
											<section className="gui-settings-section gui-usage-panel gui-usage-board">
												<div className="gui-usage-panel-head">
													<span className="gui-usage-board-head-left">
														<span className="gui-usage-panel-title">{t("settings.byModel")}</span>
														<span className="gui-usage-panel-badge tabular-nums">
															{rankedModels.length}
														</span>
													</span>
													<span className="gui-usage-board-total tabular-nums">
														{fmtCompact(modelTokensSum)} Token
													</span>
												</div>
												<div className="gui-usage-rank-list">
													{rankedModels.map(({ model: m, tokens: rowTokens }, idx) => {
														const ledgerKey = resolveLedgerModelKey(stats.byModel ?? [], m.model);
														const selected = drillModel === ledgerKey;
														const barPct =
															modelTokensSum > 0 && rowTokens > 0
																? Math.max(2, (rowTokens / modelTokensSum) * 100)
																: 0;
														const barColor =
															(trendBy === "model"
																? (trendColorByKey.get(m.model) ??
																	trendColorByKey.get(`${m.provider}/${m.model}`))
																: undefined) ?? MODEL_COLORS[idx % MODEL_COLORS.length];
														const latency = fmtLatency(m.avgDuration);
														const tps =
															m.avgTokensPerSecond != null &&
															Number.isFinite(m.avgTokensPerSecond) &&
															m.avgTokensPerSecond > 0
																? `${fmtCompact(m.avgTokensPerSecond)} tok/s`
																: null;
														return (
															<div
																key={`${m.provider}:${m.model}`}
																className={`gui-usage-rank-row gui-usage-row${selected ? " gui-usage-row--active" : ""}`}
																role="button"
																tabIndex={0}
																aria-pressed={selected}
																aria-label={`${t("settings.usageModelOpenDetail")}: ${m.model}`}
																title={t("settings.usageModelOpenDetail")}
																data-usage-model-row={m.model}
																onMouseEnter={() => {
																	if (trendBy === "model") setTrendHighlight(m.model);
																}}
																onMouseLeave={() => setTrendHighlight(null)}
																onClick={() => {
																	setTrendBy("model");
																	openModelDetail(m.model);
																}}
																onKeyDown={event => {
																	if (event.key === "Enter" || event.key === " ") {
																		event.preventDefault();
																		setTrendBy("model");
																		openModelDetail(m.model);
																	}
																}}
															>
																<span
																	className="gui-usage-rank-pos tabular-nums"
																	data-rank={idx < 3 ? String(idx + 1) : undefined}
																>
																	{idx + 1}
																</span>
																<span className="gui-usage-rank-avatar" aria-hidden="true">
																	<ModelBrandIcon provider={m.provider} modelId={m.model} size={17} />
																</span>
																<div className="gui-usage-rank-main">
																	<div className="gui-usage-rank-head">
																		<span className="gui-usage-rank-name" title={m.model}>
																			{m.model}
																		</span>
																		<span className="gui-usage-rank-tag" title={m.provider}>
																			{m.provider}
																		</span>
																	</div>
																	<div className="gui-usage-share" aria-hidden="true">
																		<span style={{ width: `${barPct}%`, background: barColor }} />
																	</div>
																	<div className="gui-usage-rank-meta">
																		{fmtCompact(m.totalRequests)} {t("settings.requests")} ·{" "}
																		{fmtCost(m.totalCost)}
																		{latency ? ` · ${latency}` : ""}
																		{tps ? ` · ${tps}` : ""}
																	</div>
																</div>
																<div className="gui-usage-rank-stat tabular-nums">
																	<span className="gui-usage-rank-val">{fmtCompact(rowTokens)}</span>
																	<span className="gui-usage-rank-pct">
																		{fmtSharePct(rowTokens, modelTokensSum)}
																	</span>
																</div>
																<span className="gui-usage-rank-chevron" aria-hidden="true">
																	<Icon name="arrow-right-s" className="h-3.5 w-3.5" />
																</span>
															</div>
														);
													})}
												</div>
											</section>
										) : null}
										{rankedBots.length > 0 ? (
											<section className="gui-settings-section gui-usage-panel gui-usage-board">
												<div className="gui-usage-panel-head">
													<span className="gui-usage-board-head-left">
														<span className="gui-usage-panel-title">
															{t("settings.usageLeaderboardBots")}
														</span>
														<span className="gui-usage-panel-badge tabular-nums">
															{rankedBots.length}
														</span>
													</span>
													<span className="gui-usage-board-total tabular-nums">
														{fmtCompact(botTokensSum)} Token
													</span>
												</div>
												<div className="gui-usage-rank-list">
													{rankedBots.map(({ bot: row, tokens: rowTokens }, idx) => {
														const selected = trendBy === "bot" && trendKey === row.botId;
														const displayName = row.name ?? row.botId;
														const rosterEntry = botRoster.get(row.botId);
														const face = rosterEntry ? botFace(rosterEntry, BOT_FACE_IDS) : null;
														const botColor =
															rosterEntry?.color?.trim() ||
															(trendBy === "bot" ? trendColorByKey.get(row.botId) : undefined) ||
															tintFromText(displayName);
														const barPct =
															botTokensSum > 0 && rowTokens > 0
																? Math.max(2, (rowTokens / botTokensSum) * 100)
																: 0;
														return (
															<div
																key={row.botId}
																className={`gui-usage-rank-row gui-usage-row${selected ? " gui-usage-row--active" : ""}`}
																role="button"
																tabIndex={0}
																aria-pressed={selected}
																data-usage-bot-row={row.botId}
																onMouseEnter={() => {
																	if (trendBy === "bot") setTrendHighlight(displayName);
																}}
																onMouseLeave={() => setTrendHighlight(null)}
																onClick={() => {
																	setTrendBy("bot");
																	setTrendKey(selected ? null : row.botId);
																}}
																onKeyDown={event => {
																	if (event.key === "Enter" || event.key === " ") {
																		event.preventDefault();
																		setTrendBy("bot");
																		setTrendKey(selected ? null : row.botId);
																	}
																}}
															>
																<span
																	className="gui-usage-rank-pos tabular-nums"
																	data-rank={idx < 3 ? String(idx + 1) : undefined}
																>
																	{idx + 1}
																</span>
																<span
																	className="gui-usage-rank-avatar gui-usage-rank-avatar--bot"
																	aria-hidden="true"
																>
																	{rosterEntry && face ? (
																		<AgentAvatar
																			state="listening"
																			size={32}
																			preset={face.preset}
																			seed={face.seed}
																			style={face.style}
																			ink={face.faceColor}
																			material={face.material}
																			tint={rosterEntry.color}
																			photoSrc={botPhotos[row.botId]}
																			still
																		/>
																	) : (
																		<span
																			className="gui-usage-rank-initial"
																			style={{ background: botColor }}
																		>
																			{displayName.slice(0, 1).toUpperCase()}
																		</span>
																	)}
																</span>
																<div className="gui-usage-rank-main">
																	<div className="gui-usage-rank-head">
																		<span className="gui-usage-rank-name" title={displayName}>
																			{displayName}
																		</span>
																	</div>
																	<div className="gui-usage-share" aria-hidden="true">
																		<span style={{ width: `${barPct}%`, background: botColor }} />
																	</div>
																	<div className="gui-usage-rank-meta">
																		{/* No cost figure: the ledger has no cost dimension, so the
																		    mapped totalCost is a fabricated $0.0000. Requests, tokens
																		    and the share bar are the row's honest facts. */}
																		{fmtCompact(row.totalRequests)} {t("settings.requests")}
																	</div>
																</div>
																<div className="gui-usage-rank-stat tabular-nums">
																	<span className="gui-usage-rank-val">{fmtCompact(rowTokens)}</span>
																	<span className="gui-usage-rank-pct">
																		{fmtSharePct(rowTokens, botTokensSum)}
																	</span>
																</div>
															</div>
														);
													})}
												</div>
											</section>
										) : null}
									</div>
								) : null}
								{rankedFolders.length > 0 && (
									<section className="gui-settings-section gui-usage-panel gui-usage-board">
										<div className="gui-usage-panel-head">
											<span className="gui-usage-board-head-left">
												<span className="gui-usage-panel-title">{t("settings.byFolder")}</span>
												<span className="gui-usage-panel-badge tabular-nums">{rankedFolders.length}</span>
											</span>
											<span className="gui-usage-board-total tabular-nums">
												{fmtCompact(folderTokensSum)} Token
											</span>
										</div>
										<div className="gui-usage-rank-list">
											{rankedFolders.map(({ folder: f, tokens: rowTokens }, idx) => {
												const label = folderLabels.get(f.folder) ?? f.folder;
												const trimmedKey = f.folder.replace(/^-+|-+$/g, "");
												const showPathHint = trimmedKey !== "" && trimmedKey !== label;
												const barPct =
													folderTokensSum > 0 && rowTokens > 0
														? Math.max(2, (rowTokens / folderTokensSum) * 100)
														: 0;
												const barColor = MODEL_COLORS[idx % MODEL_COLORS.length];
												return (
													<div key={f.folder} className="gui-usage-rank-row gui-usage-rank-row--static">
														<span
															className="gui-usage-rank-pos tabular-nums"
															data-rank={idx < 3 ? String(idx + 1) : undefined}
														>
															{idx + 1}
														</span>
														<span className="gui-usage-rank-avatar" aria-hidden="true">
															<Icon name="folder-3" className="h-4 w-4" />
														</span>
														<div className="gui-usage-rank-main">
															<div className="gui-usage-rank-head">
																<span className="gui-usage-rank-name" title={f.folder}>
																	{label}
																</span>
																{showPathHint ? (
																	<span className="gui-usage-rank-path" title={f.folder}>
																		{trimmedKey}
																	</span>
																) : null}
															</div>
															<div className="gui-usage-rank-bar" aria-hidden="true">
																<span style={{ width: `${barPct}%`, background: barColor }} />
															</div>
															<div className="gui-usage-rank-meta">
																{fmtCompact(f.totalRequests)} {t("settings.requests")} ·{" "}
																{fmtCost(f.totalCost)}
															</div>
														</div>
														<div className="gui-usage-rank-stat tabular-nums">
															<span className="gui-usage-rank-val">{fmtCompact(rowTokens)}</span>
															<span className="gui-usage-rank-pct">
																{fmtSharePct(rowTokens, folderTokensSum)}
															</span>
														</div>
													</div>
												);
											})}
										</div>
									</section>
								)}
							</>
						)}
					</>
				)}
			</HeightMorph>
		</div>
	);
}
