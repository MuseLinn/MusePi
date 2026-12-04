/**
 * Row-height estimates for the transcript virtualizer.
 *
 * A virtualized list positions every row from a height, but only the mounted
 * ones have a real one — the rest are priced by a guess. The guess matters more
 * than it looks: every row whose guess gets replaced by a measurement shifts the
 * content below it, so on the first pass through a long transcript a flat guess
 * produces one correction per row.
 *
 * KiroCrew measured exactly this (`HeightCache.averageHeight`): pricing
 * unmeasured rows from the RUNNING MEAN of what has been measured beat a flat
 * per-kind constant — the flat guess was ~5x too small on their transcripts, so
 * the accumulating correction dwarfed a mean that ran ~17% high. The same
 * reasoning applies here, where a 33px summary row sits next to a reply
 * hundreds of px tall: one constant cannot describe both, but their mean is a
 * reasonable bet for a row nobody has looked at yet.
 *
 * So: per-kind guesses stay as the cold-start value and as a lower bound on
 * nonsense, and once real measurements exist they take over. The kind guess
 * still wins for rows whose kind is reliably small (boundaries, dividers), where
 * the mean would be wildly wrong in the other direction.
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
	/** Set once the warm-up completes; from then on the price never moves. */
	private frozen: number | null = null;

	/** Record a measured height. Re-measuring the same row replaces its
	 *  contribution instead of adding a second one. */
	set(key: string, height: number): void {
		if (!Number.isFinite(height) || height < 0) return;
		const previous = this.heights.get(key);
		if (previous !== undefined) this.sum -= previous;
		else this.count += 1;
		this.heights.set(key, height);
		this.sum += height;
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
		localStorage.setItem(`${HEIGHT_STORAGE_PREFIX}${sessionKey}`, JSON.stringify(Object.fromEntries(capped)));
	} catch {
		// Storage full or blocked: the in-memory mean still drives this render.
	}
}

/**
 * Estimate for a row that has no measurement yet.
 *
 * `mean` is consulted first for content rows, because it reflects THIS
 * transcript; the per-kind constant is the cold-start value, i.e. what the mean
 * falls back to before anything has been measured.
 */
export function estimateRowHeight(kind: string, kindFallback: number, mean: RowHeightMean): number {
	const structural = STRUCTURAL[kind];
	if (structural !== undefined) return structural;
	return mean.average(kindFallback);
}
