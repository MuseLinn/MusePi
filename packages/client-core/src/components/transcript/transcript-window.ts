/**
 * Which rows of the transcript are mounted, as a sliding window over an index
 * range.
 *
 * The transcript used to virtualize: every row was measured and only the ones
 * intersecting the viewport (plus a handful of rows of overscan) were mounted. That
 * is the right tool for a table of uniform rows, and the wrong one here, for two
 * reasons that both show up as the same symptom.
 *
 * - **Rows are wildly different heights.** A one-line status is 33px; an advisor
 *   card with a long reply is over 1600px. Any row-count overscan is too small for
 *   the tall ones and wasteful for the short ones, so new rows entered the viewport
 *   before they were mounted. Measured on this transcript: 5 rows mounted and
 *   unmounted per frame, 312 swaps across one screen of scrolling.
 * - **Measuring is the expensive part.** Every freshly mounted row has to be
 *   measured before its real height is known, and a correction that lands after
 *   the frame displaces everything below it.
 *
 * A window over the index range has neither problem. Rows keep their natural
 * height, nothing is measured, and the window slides ahead of the reader — the
 * rows they are about to reach are already mounted before they get there.
 *
 * The reference client this follows uses 120 rows as the resting window, 240 as
 * the hard cap, and 20 rows per slide step, with the next step taken a viewport
 * and a half before it is needed. Those numbers are adopted here.
 */

/** Rows drawn at rest, anchored to the newest row. */
export const TRANSCRIPT_WINDOW_SIZE = 120;

/**
 * Rows mounted on the very first frame of a fresh transcript mount. Cold
 * opens paint a 120-row window synchronously (DOM + markdown + highlight),
 * which is the single biggest first-frame cost now that data arrives as a
 * tail page; starting at 40 rows and expanding to the resting window a
 * couple of frames later (Transcript's mount effect, only while still
 * following the tail) cuts that first paint sharply while keeping the
 * resting window identical.
 */
export const TRANSCRIPT_FIRST_FRAME_ROWS = 40;

/** The most rows mounted at once; past this, rows leave from the far edge. */
export const TRANSCRIPT_WINDOW_MAX = 2 * TRANSCRIPT_WINDOW_SIZE;

/** Rows added per scroll step: small enough to mount without a long frame. */
export const TRANSCRIPT_WINDOW_STEP = 20;

/**
 * How far ahead of the reader the next step is taken, in viewports.
 *
 * This is what makes the window invisible: the rows are mounted well before they
 * can be seen. At 1.5 a reader scrolling at any normal speed never meets an
 * unmounted row; a fast fling is covered by `getVirtualWindow`'s own clamp.
 */
export const TRANSCRIPT_WINDOW_AHEAD_VIEWPORTS = 1.5;

/**
 * Floor for the step-ahead distance.
 *
 * A short pane would otherwise step ahead by only a few dozen pixels, which is less
 * than one row of this transcript (a single long reply is over 1000px). The
 * reference client keeps the same floor — `Math.max(250, ...)` — for exactly this
 * reason.
 */
export const TRANSCRIPT_WINDOW_MIN_AHEAD_PX = 250;

/** An index range; a null `end` reaches the newest row and grows with it. */
export interface TranscriptWindowBounds {
	start: number;
	end: number | null;
}

/** The window's rows plus what is outside it, for the counts the header reads. */
export interface TranscriptWindow<T> {
	visible: T[];
	/** Rows above the window. */
	earlierCount: number;
	/** Rows below the window. */
	laterCount: number;
	startIndex: number;
	endIndex: number;
}

/** Start index of a window anchored to the newest row. */
export function tailWindowStart(total: number, size: number = TRANSCRIPT_WINDOW_SIZE): number {
	return Math.max(0, total - size);
}

/**
 * Hold a window to `TRANSCRIPT_WINDOW_MAX` by dropping rows at its bottom.
 *
 * An end at the newest row stays null rather than a number, so a window that is
 * following new rows keeps following them instead of freezing at the count it
 * happened to have.
 */
export function capWindowEnd({ start, end }: TranscriptWindowBounds, total: number): TranscriptWindowBounds {
	const last = Math.min(total, end ?? total);
	if (last - start > TRANSCRIPT_WINDOW_MAX) return { start, end: start + TRANSCRIPT_WINDOW_MAX };
	return { start, end: last >= total ? null : last };
}

/** One step up: older rows join and, past the cap, rows at the bottom leave. */
export function windowEarlier(window: TranscriptWindowBounds, total: number): TranscriptWindowBounds {
	return capWindowEnd({ start: Math.max(0, window.start - TRANSCRIPT_WINDOW_STEP), end: window.end }, total);
}

/** One step down: newer rows join and, past the cap, rows at the top leave. */
export function windowLater({ start, end }: TranscriptWindowBounds, total: number): TranscriptWindowBounds {
	if (end === null) return { start, end };
	const nextEnd = Math.min(total, end + TRANSCRIPT_WINDOW_STEP);
	return { start: Math.max(start, nextEnd - TRANSCRIPT_WINDOW_MAX), end: nextEnd >= total ? null : nextEnd };
}

/**
 * The window after `added` older rows were put in front of the transcript.
 *
 * Loading history is exactly the case this exists for: the indices of every row
 * the reader is looking at shift by `added`, and a window that kept its numbers
 * would silently jump to different rows.
 */
export function windowAfterPrepend(
	{ start, end }: TranscriptWindowBounds,
	added: number,
	total: number,
): TranscriptWindowBounds {
	if (added <= 0) return capWindowEnd({ start, end }, total);
	const moved = {
		start: start === 0 ? Math.max(0, added - TRANSCRIPT_WINDOW_STEP) : start + added,
		end: end === null ? null : end + added,
	};
	return capWindowEnd(moved, total);
}

/** A window centred on `target`, for a jump to a specific row. */
export function windowAround(
	target: number,
	total: number,
	size: number = TRANSCRIPT_WINDOW_SIZE,
): TranscriptWindowBounds {
	const safeTotal = Math.max(0, total);
	const safeSize = Math.max(1, size);
	const index = Math.max(0, Math.min(target, Math.max(0, safeTotal - 1)));
	const start = Math.max(0, Math.min(index - Math.floor(safeSize / 2), Math.max(0, safeTotal - safeSize)));
	return capWindowEnd({ start, end: Math.min(safeTotal, start + safeSize) }, safeTotal);
}

/**
 * Resolve a bounds pair into rows, tolerating a bounds that no longer fits.
 *
 * A finite `end` at or below `start` is not a window: it happens when the row
 * count shrinks under it (a fold, a compaction) and the honest answer is the tail,
 * not an empty screen.
 */
export function resolveTranscriptWindow<T>(
	rows: readonly T[],
	bounds: TranscriptWindowBounds,
	size: number = TRANSCRIPT_WINDOW_SIZE,
): TranscriptWindow<T> {
	const total = rows.length;
	const requestedEnd = bounds.end === null ? total : Math.max(0, Math.min(total, bounds.end));
	const invalid = bounds.end !== null && bounds.start >= requestedEnd;
	const start = bounds.start >= total || invalid ? tailWindowStart(total, size) : Math.max(0, bounds.start);
	const end = invalid ? total : Math.max(start, requestedEnd);
	return {
		visible: rows.slice(start, end),
		earlierCount: start,
		laterCount: total - end,
		startIndex: start,
		endIndex: end,
	};
}
