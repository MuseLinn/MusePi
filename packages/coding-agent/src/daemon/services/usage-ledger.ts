/**
 * UsageLedger — the daemon's token ledger (backend for the usage
 * page's trends/leaderboards/heatmap; the quota reports pool in
 * `usage-service.ts` is a separate surface and stays untouched).
 *
 * Storage grain (#W360 item 3): new writes land in `usage_slots` —
 * quarter-hour buckets keyed (slot, owner, provider, model, kind), the DS
 * `call_slots` shape. The legacy `usage_hourly` table is read alongside
 * (provider derived from the model prefix) so pre-upgrade history stays
 * on every surface; `rows()` collapses slots back to hour rows, which is
 * the shape every aggregation below already consumes.
 *
 * Seam:
 * - Input: one record per settled model call, written live by the
 *   session host's entry-appended hook (`usageRowForEntry` classifies the
 *   journal entry; the host supplies the bot/group owner it already
 *   resolves for part switching).
 * - Output: hourly rows aggregated daemon-side (`summarizeRows`,
 *   `groupRows`, `heatmapRows`) behind the `usage.*` RPCs. Aggregation
 *   ports ds-bot's `shared/usage-data.js` semantics at f45bf59c9
 *   (RANGES/spanRange/spanBuckets/bucketsOf, Monday weeks, hour keys
 *   read as UTC so calendar steps stay exact in any zone).
 * - Lifecycle: one process-lifetime SQLite file (`usage.db` in the
 *   agent dir, WAL). Rows only ever accumulate. Retention: rows are kept
 *   for at least 12 months — no pruning runs in v1; a future GC may drop
 *   rows older than 12 months, never younger.
 *
 * History before this ledger shipped is NOT backfilled (ds-bot scans
 * session logs; this writer is live-only by design — the stats.db sync
 * pipeline remains the historical record).
 */

import { Database, type Statement } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir, logger } from "@musepi/pi-utils";

/** One settled call's tokens, already sanitized to non-negative ints. */
export interface UsageTokens {
	input: number;
	cacheRead: number;
	cacheWrite: number;
	output: number;
}

export type UsageOwnerKind = "bot" | "workbench" | "room";

/** What the writer hands the ledger: a single settled call. */
export interface UsageLedgerRecord extends UsageTokens {
	timeMs: number;
	owner: string;
	ownerKind: UsageOwnerKind;
	/** Provider id (the `provider` half of `provider/model-id`, now its own
	 *  dimension — #W360 item 3). Empty on legacy-shaped inputs; the writer
	 *  derives it from the model prefix as a fallback. */
	provider?: string;
	/** `provider/model-id` — the model identity convention everywhere else. */
	model: string;
	/** `turn` for transcript calls, the model-usage purpose base otherwise. */
	kind: string;
}

/** One stored hourly row (the aggregation input shape). */
export interface UsageLedgerRow extends UsageTokens {
	hour: string;
	owner: string;
	ownerKind: UsageOwnerKind | string;
	/** Provider dimension; derived from the model prefix on legacy rows. */
	provider: string;
	model: string;
	kind: string;
	calls: number;
}

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
/** Quarter-hour storage grain (#W360 item 3, DS `call_slots` parity): every
 *  time-zone offset divides 15 minutes, so slot keys stay exact in any zone. */
export const SLOT_MS = 15 * 60_000;

/** Quarter-hour slot keys are `YYYY-MM-DD HH:MM` in UTC, minutes floored to
 *  00/15/30/45. */
export function slotKeyOf(ms: number): string {
	const floored = ms - (ms % SLOT_MS);
	return new Date(floored).toISOString().slice(0, 16).replace("T", " ");
}

/** Provider half of a `provider/model-id` ledger key ("" when unprefixed). */
export function providerOfModel(model: string): string {
	const at = model.indexOf("/");
	return at > 0 ? model.slice(0, at) : "";
}

/** Hour keys are `YYYY-MM-DD HH` in UTC (ds-bot convention: reading them
 *  back as UTC keeps every calendar step exact in any local zone). */
export function hourKeyOf(ms: number): string {
	return new Date(ms).toISOString().slice(0, 13).replace("T", " ");
}

export function hourMs(key: string): number {
	return Date.UTC(
		Number(key.slice(0, 4)),
		Number(key.slice(5, 7)) - 1,
		Number(key.slice(8, 10)),
		Number(key.slice(11, 13)) || 0,
	);
}

export function dayKeyOf(ms: number): string {
	return new Date(ms).toISOString().slice(0, 10);
}

/** Weeks start on Monday (ds-bot convention). */
export function mondayOf(ms: number): number {
	return ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS;
}

function toCount(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function tokensOf(usage: Record<string, unknown> | undefined): UsageTokens | null {
	if (!usage || typeof usage !== "object") return null;
	return {
		input: toCount(usage.input),
		cacheRead: toCount(usage.cacheRead),
		cacheWrite: toCount(usage.cacheWrite),
		output: toCount(usage.output),
	};
}

/**
 * Classify one journal entry into a ledger record. Assistant transcript
 * entries settle as kind `turn`; off-transcript `model_usage` entries
 * settle under their purpose base (`compaction:remote` → `compaction`).
 * Task tool-result usage is deliberately skipped: the subagent session
 * settles its own entries when it runs live, and counting the parent's
 * retrospective total here would double-count. Anything else is not a
 * settlement and returns null.
 */
export function usageRowForEntry(
	entry: unknown,
	owner: { kind: "bot" | "group"; id: string } | null,
): UsageLedgerRecord | null {
	if (!entry || typeof entry !== "object") return null;
	const e = entry as Record<string, any>;
	const timeMs = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
	if (!Number.isFinite(timeMs)) return null;
	const ownerPart =
		owner?.kind === "bot"
			? { owner: owner.id, ownerKind: "bot" as const }
			: owner?.kind === "group"
				? { owner: owner.id, ownerKind: "room" as const }
				: { owner: "workbench", ownerKind: "workbench" as const };
	if (e.type === "message" && e.message?.role === "assistant") {
		const tokens = tokensOf(e.message.usage as Record<string, unknown> | undefined);
		if (!tokens) return null;
		const provider = typeof e.message.provider === "string" ? e.message.provider : "";
		const model = typeof e.message.model === "string" ? e.message.model : "";
		if (!provider || !model) return null;
		return { timeMs, ...ownerPart, provider, model: `${provider}/${model}`, kind: "turn", ...tokens };
	}
	if (e.type === "model_usage") {
		const tokens = tokensOf(e.usage as Record<string, unknown> | undefined);
		if (!tokens) return null;
		const provider = typeof e.provider === "string" ? e.provider : "";
		const model = typeof e.model === "string" ? e.model : "";
		if (!provider || !model) return null;
		const purpose = typeof e.purpose === "string" && e.purpose ? e.purpose : "model";
		return {
			timeMs,
			...ownerPart,
			provider,
			model: `${provider}/${model}`,
			kind: purpose.split(":")[0] || purpose,
			...tokens,
		};
	}
	return null;
}

export class UsageLedger {
	readonly #db: Database;
	/** Write failures swallowed so far (#W364-4): the append path must never
	 *  break on ledger trouble, but silent loss is not acceptable either —
	 *  the count + throttled warn make a wedged DB visible in logs. */
	#failedWrites = 0;
	/** Resident slot insert, prepared once: record() is the hot append path. */
	readonly #recordSlotStmt: Statement;

	get failedWrites(): number {
		return this.#failedWrites;
	}

	constructor(dbPath: string) {
		mkdirSync(dirname(dbPath), { recursive: true });
		this.#db = new Database(dbPath);
		this.#db.run("PRAGMA busy_timeout = 5000");
		this.#db.run("PRAGMA journal_mode = WAL");
		this.#db.run("PRAGMA synchronous = NORMAL");
		this.#db.run(`
			CREATE TABLE IF NOT EXISTS usage_hourly (
				hour TEXT NOT NULL,
				owner TEXT NOT NULL,
				owner_kind TEXT NOT NULL,
				model TEXT NOT NULL,
				kind TEXT NOT NULL,
				input INTEGER NOT NULL DEFAULT 0,
				cache_read INTEGER NOT NULL DEFAULT 0,
				cache_write INTEGER NOT NULL DEFAULT 0,
				output INTEGER NOT NULL DEFAULT 0,
				calls INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (hour, owner, model, kind)
			)`);
		// Quarter-hour slots with an explicit provider dimension (#W360 item
		// 3). The hourly table above is legacy: rows() still reads it (provider
		// derived from the model prefix), but new writes go to slots only.
		this.#db.run(`
			CREATE TABLE IF NOT EXISTS usage_slots (
				slot TEXT NOT NULL,
				owner TEXT NOT NULL,
				owner_kind TEXT NOT NULL,
				provider TEXT NOT NULL,
				model TEXT NOT NULL,
				kind TEXT NOT NULL,
				input INTEGER NOT NULL DEFAULT 0,
				cache_read INTEGER NOT NULL DEFAULT 0,
				cache_write INTEGER NOT NULL DEFAULT 0,
				output INTEGER NOT NULL DEFAULT 0,
				calls INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (slot, owner, provider, model, kind)
			)`);
		this.#db.run(`
			CREATE TABLE IF NOT EXISTS usage_meta (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL
			)`);
		this.#recordSlotStmt = this.#db.prepare(
			`INSERT INTO usage_slots (slot, owner, owner_kind, provider, model, kind, input, cache_read, cache_write, output, calls)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
			 ON CONFLICT (slot, owner, provider, model, kind) DO UPDATE SET
			   input = input + excluded.input,
			   cache_read = cache_read + excluded.cache_read,
			   cache_write = cache_write + excluded.cache_write,
			   output = output + excluded.output,
			   calls = calls + 1`,
		);
	}

	/** Accumulate one settled call into its quarter-hour slot row.
	 *  Never throws: a failed write is counted (and throttled-logged) so the
	 *  loss is observable without breaking the caller's append path. */
	record(row: UsageLedgerRecord): void {
		const provider = row.provider || providerOfModel(row.model);
		try {
			this.#recordSlotStmt.run(
				slotKeyOf(row.timeMs),
				row.owner,
				row.ownerKind,
				provider,
				row.model,
				row.kind,
				row.input,
				row.cacheRead,
				row.cacheWrite,
				row.output,
			);
		} catch (error) {
			this.#failedWrites++;
			if (this.#failedWrites === 1 || this.#failedWrites % 100 === 0) {
				logger.warn("usage ledger write failed", {
					failedWrites: this.#failedWrites,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	hasMeta(key: string): boolean {
		const row = this.#db.query("SELECT 1 AS ok FROM usage_meta WHERE key = ?").get(key) as { ok: number } | null;
		return row !== null;
	}

	/**
	 * Idempotent one-time backfill for bot/room sessions whose turns were
	 * previously misattributed to `workbench` (when `#cachePartOwner` missed
	 * store-only `owner` headers) or predated live owner attribution.
	 *
	 * Runs inside a single transaction guarded by `usage_meta[metaKey]`:
	 * inserts each owned record into `usage_slots` and deducts any matching
	 * misattributed `workbench` slot counts so cross-owner totals stay exact.
	 */
	backfillOwnedUsage(metaKey: string, records: readonly UsageLedgerRecord[]): number {
		if (this.hasMeta(metaKey)) return 0;
		const deductStmt = this.#db.prepare(
			`UPDATE usage_slots
			 SET input = MAX(0, input - ?),
			     cache_read = MAX(0, cache_read - ?),
			     cache_write = MAX(0, cache_write - ?),
			     output = MAX(0, output - ?),
			     calls = MAX(0, calls - 1)
			 WHERE slot = ? AND owner = 'workbench' AND owner_kind = 'workbench'
			   AND provider = ? AND model = ? AND kind = ?`,
		);
		const pruneStmt = this.#db.prepare(
			`DELETE FROM usage_slots
			 WHERE slot = ? AND owner = 'workbench' AND owner_kind = 'workbench'
			   AND provider = ? AND model = ? AND kind = ? AND calls <= 0`,
		);
		const markStmt = this.#db.prepare("INSERT OR REPLACE INTO usage_meta (key, value) VALUES (?, '1')");
		const tx = this.#db.transaction((rows: readonly UsageLedgerRecord[]) => {
			if (this.hasMeta(metaKey)) return 0;
			let written = 0;
			for (const row of rows) {
				if (row.ownerKind !== "bot" && row.ownerKind !== "room") continue;
				const slot = slotKeyOf(row.timeMs);
				const provider = row.provider || providerOfModel(row.model);
				this.#recordSlotStmt.run(
					slot,
					row.owner,
					row.ownerKind,
					provider,
					row.model,
					row.kind,
					row.input,
					row.cacheRead,
					row.cacheWrite,
					row.output,
				);
				deductStmt.run(row.input, row.cacheRead, row.cacheWrite, row.output, slot, provider, row.model, row.kind);
				pruneStmt.run(slot, provider, row.model, row.kind);
				written++;
			}
			markStmt.run(metaKey);
			return written;
		});
		try {
			return tx(records);
		} finally {
			deductStmt.finalize();
			pruneStmt.finalize();
			markStmt.finalize();
		}
	}

	/**
	 * Stored rows with `fromHour <= hour <= toHour` (hour keys, inclusive),
	 * in the aggregation input shape: quarter-hour slots collapse to their
	 * hour, and legacy hourly rows read alongside (provider derived from the
	 * model prefix). A daemon upgrading mid-flight sees both generations.
	 */
	rows(fromHour: string, toHour: string): UsageLedgerRow[] {
		const fromSlot = `${fromHour}:00`;
		const toSlotExclusive = slotKeyOf(hourMs(toHour) + HOUR_MS);
		const slotRows = this.#db
			.query(
				`SELECT substr(slot, 1, 13) AS hour, owner, owner_kind AS ownerKind, provider, model, kind,
				        SUM(input) AS input, SUM(cache_read) AS cacheRead,
				        SUM(cache_write) AS cacheWrite, SUM(output) AS output, SUM(calls) AS calls
				 FROM usage_slots WHERE slot >= ? AND slot < ?
				 GROUP BY hour, owner, owner_kind, provider, model, kind ORDER BY hour`,
			)
			.all(fromSlot, toSlotExclusive) as UsageLedgerRow[];
		const legacy = this.#db
			.query(
				`SELECT hour, owner, owner_kind AS ownerKind, model, kind, input, cache_read AS cacheRead,
				        cache_write AS cacheWrite, output, calls
				 FROM usage_hourly WHERE hour >= ? AND hour <= ? ORDER BY hour`,
			)
			.all(fromHour, toHour) as Omit<UsageLedgerRow, "provider">[];
		return [...slotRows, ...legacy.map(row => ({ ...row, provider: providerOfModel(row.model) }))].sort((a, b) =>
			a.hour.localeCompare(b.hour),
		);
	}

	close(): void {
		this.#recordSlotStmt.finalize();
		this.#db.close();
	}
}

export function defaultUsageDbPath(): string {
	return join(getAgentDir(), "usage.db");
}

const instances = new Map<string, UsageLedger>();

/** Process-lifetime ledger per path (writer and RPC service share one). */
export function usageLedgerFor(dbPath: string = defaultUsageDbPath()): UsageLedger {
	const existing = instances.get(dbPath);
	if (existing) return existing;
	const ledger = new UsageLedger(dbPath);
	instances.set(dbPath, ledger);
	return ledger;
}

export function closeUsageLedger(dbPath: string = defaultUsageDbPath()): void {
	const existing = instances.get(dbPath);
	if (!existing) return;
	instances.delete(dbPath);
	existing.close();
}

// ── Aggregation (ds-bot usage-data semantics, server-side) ──────────────────

export interface UsageRange {
	id: string;
	unit: "hour" | "day" | "week" | "month";
	count: number;
	stride: number;
	from?: string;
	to?: string;
	days?: number;
}

/** The five preset ranges (`stride`: label every how many buckets, from now). */
export const USAGE_RANGES: readonly UsageRange[] = [
	{ id: "24h", unit: "hour", count: 24, stride: 6 },
	{ id: "7d", unit: "day", count: 7, stride: 1 },
	{ id: "30d", unit: "day", count: 30, stride: 5 },
	{ id: "12w", unit: "week", count: 12, stride: 2 },
	{ id: "12m", unit: "month", count: 12, stride: 1 },
];

export function presetRange(id: string): UsageRange | undefined {
	return USAGE_RANGES.find(range => range.id === id);
}

/**
 * A custom span of whole days (`from`..`to` inclusive, day keys). The unit
 * auto-selects so the bars stay between about 7 and 60 buckets; the stride
 * follows ds-bot (hour → 6, else the first step keeping labels ≤ 12).
 */
export function spanRange(from: string, to: string): UsageRange {
	if (to < from) [from, to] = [to, from];
	const days = Math.round((hourMs(to) - hourMs(from)) / DAY_MS) + 1;
	const unit: UsageRange["unit"] = days <= 2 ? "hour" : days <= 62 ? "day" : days <= 182 ? "week" : "month";
	const range: UsageRange = { id: "custom", unit, from, to, days, count: 0, stride: 1 };
	const count = spanBuckets(range).length;
	const stride =
		unit === "hour" ? 6 : ([1, 2, 3, 5, 7, 10, 14].find(step => count / step <= 12) ?? Math.ceil(count / 12));
	return { ...range, count, stride };
}

interface UsageBucket {
	start: number;
	end?: number;
	key: string;
}

/** A picked span's buckets; first/last week or month are cut to the span. */
function spanBuckets(range: UsageRange): UsageBucket[] {
	const first = hourMs(range.from!);
	const end = hourMs(range.to!) + DAY_MS;
	const buckets: UsageBucket[] = [];
	if (range.unit === "hour" || range.unit === "day") {
		const step = range.unit === "hour" ? HOUR_MS : DAY_MS;
		for (let start = first; start < end; start += step) {
			buckets.push({
				start,
				end: start + step,
				key: range.unit === "hour" ? hourKeyOf(start) : dayKeyOf(start),
			});
		}
	} else if (range.unit === "week") {
		for (let monday = mondayOf(first); monday < end; monday += 7 * DAY_MS) {
			buckets.push({
				start: Math.max(monday, first),
				end: Math.min(monday + 7 * DAY_MS, end),
				key: dayKeyOf(monday),
			});
		}
	} else {
		const year = new Date(first).getUTCFullYear();
		for (let month = new Date(first).getUTCMonth(); Date.UTC(year, month, 1) < end; month += 1) {
			const start = Date.UTC(year, month, 1);
			buckets.push({
				start: Math.max(start, first),
				end: Math.min(Date.UTC(year, month + 1, 1), end),
				key: dayKeyOf(start).slice(0, 7),
			});
		}
	}
	return buckets;
}

function bucketsOf(range: UsageRange, now: number): UsageBucket[] {
	const end = hourMs(hourKeyOf(now));
	const today = end - (end % DAY_MS);
	const buckets: UsageBucket[] = [];
	for (let back = range.count * 2 - 1; back >= 0; back -= 1) {
		let start: number;
		if (range.unit === "hour") start = end - back * HOUR_MS;
		else if (range.unit === "day") start = today - back * DAY_MS;
		else if (range.unit === "week") start = mondayOf(today) - back * 7 * DAY_MS;
		else start = Date.UTC(new Date(end).getUTCFullYear(), new Date(end).getUTCMonth() - back, 1);
		buckets.push({
			start,
			key:
				range.unit === "hour"
					? hourKeyOf(start)
					: range.unit === "month"
						? dayKeyOf(start).slice(0, 7)
						: dayKeyOf(start),
		});
	}
	return buckets;
}

export interface UsageSpan {
	buckets: UsageBucket[];
	from: string;
	to: string;
	before: string;
}

/** The range's current buckets plus the hour bounds: `from`/`to` for the
 *  range itself, `before` for the same span just before it (comparison). */
export function spanOf(range: UsageRange, now: number): UsageSpan {
	if (range.from && range.to) {
		return {
			buckets: spanBuckets(range),
			from: `${range.from} 00`,
			to: `${range.to} 23`,
			before: hourKeyOf(hourMs(range.from) - range.days! * DAY_MS),
		};
	}
	const buckets = bucketsOf(range, now);
	return {
		buckets: buckets.slice(range.count),
		from: hourKeyOf(buckets[range.count]!.start),
		to: hourKeyOf(now),
		before: hourKeyOf(buckets[0]!.start),
	};
}

export interface UsageSums extends UsageTokens {
	calls: number;
	total: number;
}

function blankSums(): UsageSums {
	return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0, total: 0 };
}

function addRow(sum: UsageSums, row: UsageLedgerRow): UsageSums {
	sum.input += row.input;
	sum.cacheRead += row.cacheRead;
	sum.cacheWrite += row.cacheWrite;
	sum.output += row.output;
	sum.calls += row.calls;
	sum.total += row.input + row.cacheRead + row.cacheWrite + row.output;
	return sum;
}

export interface UsageBucketSum extends UsageBucket {
	input: number;
	cacheRead: number;
	cacheWrite: number;
	output: number;
	calls: number;
	total: number;
}

/**
 * The ONE bucket-assignment logic every aggregation shares: hour → bucket
 * index for a span's buckets (hour/day/week-Monday/month keys). Both
 * `summarizeRows` and `groupRows` route through here so per-owner series
 * can never drift from the overview buckets (#W206).
 */
function bucketIndexer(range: UsageRange, buckets: readonly UsageBucket[]): (hour: string) => number | undefined {
	const index = new Map(buckets.map((bucket, at) => [bucket.key, at]));
	const weeks = new Map<string, string>();
	const keyOf = (hour: string): string => {
		if (range.unit === "hour") return hour;
		if (range.unit === "day") return hour.slice(0, 10);
		if (range.unit === "month") return hour.slice(0, 7);
		const day = hour.slice(0, 10);
		let week = weeks.get(day);
		if (week === undefined) {
			week = dayKeyOf(mondayOf(hourMs(day)));
			weeks.set(day, week);
		}
		return week;
	};
	return hour => index.get(keyOf(hour));
}

/** One range summed into buckets + total + previous-span token total.
 *  `rows` must cover [before, to] (the ledger query bounds); out-of-span
 *  rows are ignored, pre-span rows only feed `previous`. */
export function summarizeRows(
	rows: readonly UsageLedgerRow[],
	range: UsageRange,
	now: number,
): { range: UsageRange; buckets: UsageBucketSum[]; total: UsageSums; previous: number } {
	const { buckets, from, to, before } = spanOf(range, now);
	const at = bucketIndexer(range, buckets);
	const current: UsageBucketSum[] = buckets.map(bucket => ({ ...bucket, ...blankSums() }));
	const total = blankSums();
	let previous = 0;
	for (const row of rows) {
		const hour = row.hour;
		if (hour < before || hour > to) continue;
		if (hour < from) {
			previous += row.input + row.cacheRead + row.cacheWrite + row.output;
			continue;
		}
		const bucketAt = at(hour);
		if (bucketAt === undefined) continue;
		addRow(current[bucketAt]!, row);
		addRow(total, row);
	}
	return { range, buckets: current, total, previous };
}

export interface UsageGroupRow extends UsageSums {
	key: string;
	ownerKind?: string;
	/** Per-bucket sums aligned with the span's buckets (same assignment as
	 *  the overview — additive field for the per-owner trend series). */
	buckets: UsageBucketSum[];
}

/** Group the current span's rows by owner, model, or provider (#W360 item
 *  3), largest total first.
 *  Each group also carries its per-bucket series (zero-filled alignment
 *  with the span buckets) so a caller can trend one owner/model without
 *  re-bucketing. */
export function groupRows(
	rows: readonly UsageLedgerRow[],
	range: UsageRange,
	now: number,
	by: "owner" | "model" | "provider",
): UsageGroupRow[] {
	const span = spanOf(range, now);
	const at = bucketIndexer(range, span.buckets);
	const groups = new Map<string, UsageGroupRow>();
	for (const row of rows) {
		if (row.hour < span.from || row.hour > span.to) continue;
		const key =
			by === "owner" ? row.owner : by === "provider" ? row.provider || providerOfModel(row.model) : row.model;
		const groupKey = by === "owner" ? `${row.ownerKind}\n${row.owner}` : key;
		const group =
			groups.get(groupKey) ??
			((): UsageGroupRow => {
				const created: UsageGroupRow = {
					key,
					...(by === "owner" ? { ownerKind: String(row.ownerKind) } : {}),
					...blankSums(),
					buckets: span.buckets.map(bucket => ({ ...bucket, ...blankSums() })),
				};
				groups.set(groupKey, created);
				return created;
			})();
		addRow(group, row);
		const bucketAt = at(row.hour);
		if (bucketAt !== undefined) addRow(group.buckets[bucketAt]!, row);
	}
	return [...groups.values()].sort((a, b) => b.total - a.total);
}

/** 53 Monday-weeks of daily totals ending at `now`'s week (heatmap grid). */
export function heatmapRows(
	rows: readonly UsageLedgerRow[],
	now: number,
): Array<{ start: string; days: Array<{ date: string } & UsageSums> }> {
	const thisMonday = mondayOf(hourMs(hourKeyOf(now)));
	const firstMonday = thisMonday - 52 * 7 * DAY_MS;
	const daySums = new Map<string, UsageSums>();
	for (const row of rows)
		daySums.set(row.hour.slice(0, 10), addRow(daySums.get(row.hour.slice(0, 10)) ?? blankSums(), row));
	const weeks: Array<{ start: string; days: Array<{ date: string } & UsageSums> }> = [];
	for (let w = 0; w < 53; w++) {
		const monday = firstMonday + w * 7 * DAY_MS;
		const days: Array<{ date: string } & UsageSums> = [];
		for (let d = 0; d < 7; d++) {
			const date = dayKeyOf(monday + d * DAY_MS);
			days.push({ date, ...(daySums.get(date) ?? blankSums()) });
		}
		weeks.push({ start: dayKeyOf(monday), days });
	}
	return weeks;
}
