/**
 * Row-height estimates for the transcript virtualizer.
 *
 * A virtualized list positions every row from a height, but only the mounted
 * ones have a real one — the rest are priced by a guess. The guess matters more
 * than it looks: every row whose guess gets replaced by a measurement shifts the
 * content below it, so on the first pass through a long transcript a flat guess
 * produces one correction per row.
 *
 * A single running mean (as in the 参考实现 HeightCache.averageHeight) beat a
 * flat per-kind constant when every row was roughly the same shape. Here a 33px
 * summary sits next to a reply hundreds of px tall: a mean frozen from the tall
 * tail then overprices every short tool row on the first pass (virt-cost measured
 * tr-entry median error ~112px). So: per-kind means price unmeasured siblings,
 * structural kinds keep their own constant, and a row we have measured before is
 * always priced by its real height.
 */

/** Kinds whose height is structural, not content-driven: a divider is a
 *  divider. These keep their own constant even once measurements exist. */
const STRUCTURAL: Record<string, number> = {
	compaction: 36,
	model_change: 24,
};

/** Where a session's measured heights persist. Revisiting a transcript then
 *  starts warm: the rows the reader already looked at are priced from their real
 *  height instead of the cold-start guess, which is what kept a reopened long
 *  session jumping while its window walked through unmeasured territory. */
const HEIGHT_STORAGE_PREFIX = "musepi-transcript-heights:";
/** Cap on persisted entries per session: the map is a pricing aid, not a
 *  record, and an unbounded blob is how localStorage gets exhausted. */
export const HEIGHT_MAX_KEYS = 2000;

/** Bounds on the running mean, so one pathological row (a giant widget) cannot
 *  inflate every unmeasured row's price. Measured means on real transcripts sit
 *  in the low hundreds. */
const MIN_MEAN_PX = 24;
/** Measurements taken before the price freezes — see `average`. Enough to
 *  describe the tail the reader starts at, small enough that a session sees a
 *  stable estimate almost immediately. */
const WARMUP_SAMPLES = 12;
const MAX_MEAN_PX = 4000;

interface KindBucket {
	sum: number;
	count: number;
	frozen: number | null;
	/** Heights by key inside this kind, so a re-measure can replace cleanly. */
	heights: Map<string, number>;
}

/**
 * The running mean of measured heights, maintained incrementally.
 *
 * O(1) per update: the sum and count are adjusted on every write rather than
 * recomputed, because measurements arrive in ResizeObserver batches while the
 * reader scrolls.
 */
export class RowHeightMean {
	private sum = 0;
	private count = 0;
	private readonly heights = new Map<string, number>();
	/** Set once the warm-up completes; from then on the global price never moves. */
	private frozen: number | null = null;
	private readonly kindBuckets = new Map<string, KindBucket>();
	private readonly keyKind = new Map<string, string>();

	/** Record a measured height. Re-measuring the same row replaces its
	 *  contribution instead of adding a second one. Pass `kind` when known so
	 *  unmeasured siblings of that kind get a local price. */
	set(key: string, height: number, kind?: string): void {
		if (!Number.isFinite(height) || height < 0) return;
		const previous = this.heights.get(key);
		if (previous !== undefined) this.sum -= previous;
		else this.count += 1;
		this.heights.set(key, height);
		this.sum += height;

		if (kind !== undefined && kind !== "") {
			const prevKind = this.keyKind.get(key);
			if (prevKind !== undefined && prevKind !== kind) this.removeFromKind(prevKind, key);
			this.writeKind(kind, key, height);
			this.keyKind.set(key, kind);
		}
	}

	private removeFromKind(kind: string, key: string): void {
		const bucket = this.kindBuckets.get(kind);
		if (bucket === undefined) return;
		const old = bucket.heights.get(key);
		if (old === undefined) return;
		bucket.sum -= old;
		bucket.count -= 1;
		bucket.heights.delete(key);
		bucket.frozen = null;
		if (bucket.count <= 0) this.kindBuckets.delete(kind);
	}

	private writeKind(kind: string, key: string, height: number): void {
		let bucket = this.kindBuckets.get(kind);
		if (bucket === undefined) {
			bucket = { sum: 0, count: 0, frozen: null, heights: new Map() };
			this.kindBuckets.set(kind, bucket);
		}
		const previous = bucket.heights.get(key);
		if (previous !== undefined) bucket.sum -= previous;
		else bucket.count += 1;
		bucket.heights.set(key, height);
		bucket.sum += height;
		// A replacement during warm-up must recompute the freeze candidate.
		if (bucket.count < WARMUP_SAMPLES) bucket.frozen = null;
	}

	/** Mark a row as no longer describing its siblings: it stays measurable
	 *  (scrolling back reuses its real height) but stops pricing OTHERS. A
	 *  collapsed fold is the case — its 33px is correct for itself and useless
	 *  as a guess for the reply below it. */
	retire(key: string): void {
		const height = this.heights.get(key);
		if (height === undefined) return;
		this.sum -= height;
		this.count -= 1;
		this.heights.delete(key);
		const kind = this.keyKind.get(key);
		if (kind !== undefined) {
			this.removeFromKind(kind, key);
			this.keyKind.delete(key);
		}
	}

	/**
	 * The guess for a row nobody has measured, or `fallback` before anything has
	 * been measured at all.
	 *
	 * FROZEN after a warm-up: the virtualizer assumes an unmeasured row's price is
	 * stable, so every row whose price changes is re-priced and the content below
	 * it shifts. A mean that drifts a pixel per measurement turns every frame into
	 * a re-price — measured as a 141px one-frame jump in the upscroll-jitter
	 * suite. Taking the first `WARMUP_SAMPLES` measurements (which all come from
	 * the tail the reader starts at) and then freezing gives an adaptive price
	 * that stops moving once the reader scrolls away from it.
	 */
	average(fallback: number): number {
		const settled = this.settledAverage;
		if (settled !== null) return settled;
		if (this.count <= 0) return fallback;
		return Math.min(Math.max(this.sum / this.count, MIN_MEAN_PX), MAX_MEAN_PX);
	}

	/**
	 * Kind-local guess for an unmeasured content row. Falls back to the global
	 * mean (then the kind constant) when this kind has no samples yet — a warm
	 * revisit still helps before the first measurement of that kind lands.
	 */
	averageFor(kind: string, fallback: number): number {
		const bucket = this.kindBuckets.get(kind);
		if (bucket !== undefined && bucket.count > 0) {
			if (bucket.frozen !== null) return bucket.frozen;
			const avg = Math.min(Math.max(bucket.sum / bucket.count, MIN_MEAN_PX), MAX_MEAN_PX);
			if (bucket.count >= WARMUP_SAMPLES) {
				bucket.frozen = avg;
				return avg;
			}
			return avg;
		}
		return this.average(fallback);
	}

	/** The frozen price, once enough measurements exist to trust it. */
	private get settledAverage(): number | null {
		if (this.frozen !== null) return this.frozen;
		if (this.count < WARMUP_SAMPLES) return null;
		this.frozen = Math.min(Math.max(this.sum / this.count, MIN_MEAN_PX), MAX_MEAN_PX);
		return this.frozen;
	}

	/** Rows currently contributing to the mean (diagnostics, tests). */
	get size(): number {
		return this.count;
	}

	/**
	 * A row's REAL measured height, or `undefined` when it has never been
	 * measured. This is what makes a revisit warm: the persisted map is read back
	 * per row, not merely averaged into a guess.
	 */
	get(key: string): number | undefined {
		return this.heights.get(key);
	}

	/** Every measured height, newest last — the persistable payload. */
	snapshot(): [string, number][] {
		return [...this.heights];
	}

	/** Seed from a previously persisted payload. Invalid entries are skipped
	 *  rather than failing the load: a partially corrupt blob must still warm
	 *  whatever it can. */
	seed(entries: readonly (readonly [string, number])[]): void {
		for (const [key, height] of entries) this.set(key, height);
	}
}

/**
 * Load a session's persisted heights. Always returns a usable mean: storage
 * being unavailable (private mode, blocked, corrupt) degrades to the cold-start
 * behaviour rather than breaking the transcript.
 */
export function readRowHeights(sessionKey: string): RowHeightMean {
	const mean = new RowHeightMean();
	if (sessionKey === "") return mean;
	try {
		const raw = localStorage.getItem(`${HEIGHT_STORAGE_PREFIX}${sessionKey}`);
		if (raw === null) return mean;
		const parsed = JSON.parse(raw) as unknown;
		if (parsed === null || typeof parsed !== "object") return mean;
		const entries: [string, number][] = [];
		for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (typeof value === "number" && Number.isFinite(value) && value >= 0) entries.push([key, value]);
		}
		mean.seed(entries);
	} catch {
		// Unavailable or corrupt: start cold.
	}
	return mean;
}

/** Persist a session's heights, capped so the blob stays bounded. */
export function writeRowHeights(sessionKey: string, mean: RowHeightMean): void {
	if (sessionKey === "") return;
	try {
		const entries = mean.snapshot();
		if (entries.length === 0) {
			localStorage.removeItem(`${HEIGHT_STORAGE_PREFIX}${sessionKey}`);
			return;
		}
		// Keep the NEWEST measurements: they describe the rows the reader last
		// looked at, which are the ones a reopen lands near.
		const capped = entries.slice(-HEIGHT_MAX_KEYS);
		localStorage.setItem(
			`${HEIGHT_STORAGE_PREFIX}${sessionKey}`,
			JSON.stringify(Object.fromEntries(capped)),
		);
	} catch {
		// Storage full or blocked: the in-memory mean still drives this render.
	}
}

/**
 * Estimate for a row that has no measurement yet.
 *
 * `mean` is consulted per-kind for content rows, because a single global mean
 * from the tall tail cannot describe short tool rows; the per-kind constant is
 * the cold-start value when neither that kind nor the global mean has samples.
 */
export function estimateRowHeight(kind: string, kindFallback: number, mean: RowHeightMean): number {
	const structural = STRUCTURAL[kind];
	if (structural !== undefined) return structural;
	return mean.averageFor(kind, kindFallback);
}
