/**
 * Timeline bottom-anchor state machine (ZCode `timelineScrollAnchor` parity,
 * ported 2026-09-21 as M1.3). Pure functions, no DOM/React.
 *
 * Semantics: `following` expresses the user's scrolling intent, not a
 * transient geometry snapshot. Only genuine user scroll input may flip it;
 * programmatic stick-to-bottom writes and layout-driven scroll events only
 * update the geometry ledger. While following, any content growth (new rows,
 * streaming deltas, deferred measurements like images/highlight) re-pins the
 * tail; once released, growth must NEVER pull the reading position back.
 *
 * Ported (2026-09-28, activity-fold scroll fix): the virtualizer measure
 * compensation GATE (`shouldAdjustVirtualizerForItemSizeChange`) — the
 * decision of WHEN a measured size change may write the height delta back
 * into scrollTop. A blanket disable breaks anchoring for folds animating
 * above the viewport (the reading position is pushed away frame by frame);
 * a blanket enable double-compensates prepends (the caller's key-based
 * anchor restore owns that window). The gate below is the conditional
 * compromise. NOT ported: `prependScrollAdjustment` — prepends are owned by
 * the caller's key-based anchor restore plus a short suppression window
 * (see Transcript.tsx), not by scrollTop arithmetic here.
 */

/** Bottom tolerance: nearer than this counts as "at the bottom". Covers
 *  sub-pixel scroll positions and the last row's padding. */
export const BOTTOM_ANCHOR_EPSILON_PX = 48;

/**
 * ONE answer to "is the reader at the tail?", for every affordance that shows
 * it — the back-to-bottom button, the follow state, and the turn navigator's
 * highlight. Each used to carry its own number (48 here, 32 in the navigator),
 * so between them the navigator said "you are on the last turn" while the
 * button said "you have scrolled away".
 *
 * The band grows with the viewport (openchamber `scrollSpy` parity:
 * `max(48, viewport × 0.1)`): on a tall pane 48px is a hair's width, and the
 * reader is still reading the last turn while the mark has already moved.
 */
export function nearBottomTolerancePx(viewportHeight: number): number {
	return Math.max(BOTTOM_ANCHOR_EPSILON_PX, Math.round(viewportHeight * 0.1));
}

export interface TimelineScrollMetrics {
	/** Scroller scrollTop. */
	scrollTop: number;
	/** Scroller clientHeight. */
	viewportHeight: number;
	/** Content scrollHeight. */
	contentHeight: number;
}

/** Remaining scrollable distance to the bottom (0 when content < one pane). */
export function distanceToBottom(metrics: TimelineScrollMetrics): number {
	return Math.max(0, metrics.contentHeight - metrics.viewportHeight - metrics.scrollTop);
}

/** At the tail, by the shared viewport-aware band. Pass the scroller's own
 *  clientHeight so every affordance answers with the same number. */
export function isAtBottom(
	metrics: TimelineScrollMetrics,
	epsilonPx: number = nearBottomTolerancePx(metrics.viewportHeight),
): boolean {
	return distanceToBottom(metrics) <= epsilonPx;
}

function nextFollowingAfterScroll(
	metrics: TimelineScrollMetrics,
	epsilonPx: number = nearBottomTolerancePx(metrics.viewportHeight),
): boolean {
	return isAtBottom(metrics, epsilonPx);
}

export type TimelineScrollEventSource = "user" | "programmatic" | "layout";

/**
 * Scroll-event adjudication: layout/programmatic scrolls must not change
 * user intent; only user input follows the landing position.
 */
export function resolveFollowingAfterScroll(input: {
	following: boolean;
	metrics: TimelineScrollMetrics;
	source: TimelineScrollEventSource;
	epsilonPx?: number;
}): boolean {
	if (input.source !== "user") return input.following;
	return nextFollowingAfterScroll(input.metrics, input.epsilonPx);
}

/** After any content change: following → stick; released → hold (never pull). */
export function anchorActionAfterContentChange(
	following: boolean,
	contentWidthChanging: boolean = false,
): "stickToBottom" | "hold" {
	return following && !contentWidthChanging ? "stickToBottom" : "hold";
}

/** A scrollTop regression smaller than this is sub-pixel jitter, not an
 *  unobserved user upscroll. */
const UNOBSERVED_SCROLL_EPSILON_PX = 2;

export type TimelineUserScrollIntent = "none" | "awayFromBottom" | "towardBottom" | "unknown";

/** Wheel deltaY aligns with scrollTop: negative reads earlier content. */
export function timelineWheelScrollIntent(deltaY: number): TimelineUserScrollIntent {
	if (deltaY < 0) return "awayFromBottom";
	if (deltaY > 0) return "towardBottom";
	return "none";
}

/** Touch finger motion is inverse to scrollTop: finger down reads earlier. */
export function timelineTouchScrollIntent(previousClientY: number, nextClientY: number): TimelineUserScrollIntent {
	if (nextClientY > previousClientY) return "awayFromBottom";
	if (nextClientY < previousClientY) return "towardBottom";
	return "none";
}

/** Keyboard scroll intent; cursor keys inside an editable target don't count. */
export function timelineKeyboardScrollIntent(input: {
	key: string;
	shiftKey: boolean;
	editableTarget: boolean;
}): TimelineUserScrollIntent {
	if (input.editableTarget) return "none";
	if (input.key === "ArrowUp" || input.key === "PageUp" || input.key === "Home") {
		return "awayFromBottom";
	}
	if (input.key === "ArrowDown" || input.key === "PageDown" || input.key === "End") {
		return "towardBottom";
	}
	if (input.key === " ") {
		return input.shiftKey ? "awayFromBottom" : "towardBottom";
	}
	return "none";
}

/**
 * Reconcile user intent against a content commit BEFORE any stick-to-bottom
 * action. The scroll event for a user upscroll fires a frame after the
 * wheel/keydown; a streaming/measurement commit landing in between would
 * otherwise see a stale `following=true` and yank the viewport back to the
 * bottom, swallowing the scroll. Runs with live metrics captured at commit
 * time:
 * 1. explicit away-from-bottom intent → unfollow immediately;
 * 2. no user input → keep `following` (virtualizer/fold scrollTop
 *    regressions are not upscrolls);
 * 3. toward/unknown → at bottom resumes following, a clear scrollTop
 *    regression releases it, otherwise keep.
 */
export function reconcileFollowingForContentAnchor(input: {
	following: boolean;
	metrics: TimelineScrollMetrics;
	/** Last accounted scrollTop (scroll-event read or post-write readback). */
	lastObservedScrollTop: number;
	userScrollIntent?: TimelineUserScrollIntent;
	bottomEpsilonPx?: number;
	scrollEpsilonPx?: number;
}): boolean {
	const userScrollIntent = input.userScrollIntent ?? "unknown";
	if (userScrollIntent === "awayFromBottom") return false;
	if (userScrollIntent === "none") return input.following;
	if (
		input.bottomEpsilonPx === undefined ? isAtBottom(input.metrics) : isAtBottom(input.metrics, input.bottomEpsilonPx)
	) {
		return true;
	}
	const unobservedUpscroll =
		input.metrics.scrollTop < input.lastObservedScrollTop - (input.scrollEpsilonPx ?? UNOBSERVED_SCROLL_EPSILON_PX);
	if (unobservedUpscroll) return false;
	return input.following;
}

/** "Back to bottom" affordance visibility (exported so the state and its
 *  consumer stay in lockstep).
 *
 *  `following` alone is INTENT, not geometry: a wheel-up over a pane whose
 *  content already fits releases intent synchronously without any scroll
 *  event ever re-adjudicating it, and a fold collapse can afterwards shrink
 *  the content below the viewport — either way the button would linger over
 *  a pane that cannot scroll (user: 折叠后按钮仍显示). The caller therefore
 *  ALSO passes live geometry: the pane must actually be scrolled away from
 *  the bottom (which is only possible when the content overflows). */
export function shouldShowBackToBottom(following: boolean, rowCount: number, scrolledAwayFromBottom: boolean): boolean {
	return !following && rowCount > 0 && scrolledAwayFromBottom;
}

/** Session switch / first bind: start following (land on the latest). */
export function initialFollowing(): boolean {
	return true;
}

/**
 * Viewport-coverage watchdog.
 *
 * Every source of self-motion in this transcript is SUPPOSED to leave the
 * viewport inside a mounted row: the bottom pin, the hold's corrections, the
 * prepend anchor restore, the window recompute on scroll. A displacement with no
 * follow-up event — the reader sits still, nothing scrolls, no row resizes — has
 * nobody responsible for re-covering the viewport, and the reader is left
 * looking at bare spacer. KiroCrew observed exactly this live as "3+ seconds of
 * bare spacer mid-stream" and treats the watchdog as the backstop, not the
 * mechanism.
 */
export const VIEWPORT_COVERAGE_TICK_MS = 500;

/** The watchdog YIELDS while an event-driven recompute ran this recently. During
 *  a streaming turn the virtualizer's pricing legitimately trails the DOM
 *  (measurements land in ResizeObserver batches), so comparing its pixels
 *  against live scrollTop reads as "uncovered" on every tick — and each forced
 *  recompute then remounts rows against the stale prices, a visible bounce
 *  exactly while streaming. A recent recompute proves the event paths are
 *  awake; the watchdog exists solely for the dead-air case. */
export const VIEWPORT_COVERAGE_YIELD_MS = 1200;

/** Sub-pixel rounding and the chrome that shares the scroller with the rows
 *  (the paging bar, the tail spacer) must not count as uncovered pixels. */
export const VIEWPORT_COVERAGE_SLACK_PX = 8;

/**
 * Whether the mounted window fails to cover the viewport.
 *
 * A side the window has already reached the list's end on is covered by
 * construction — there is no row left to mount there. Without this, a reader
 * parked at either end has the paging bar (above) or the tail spacer (below)
 * inside the viewport, which reads as uncovered pixels and makes the watchdog
 * fire on every tick.
 */
export function viewportUncovered(input: {
	/** Scroll position of the pane's top edge in list coordinates. */
	viewTop: number;
	/** The pane's height. */
	viewportHeight: number;
	/** Mounted window: first index, and one past the last. */
	start: number;
	end: number;
	/** Total row count. */
	count: number;
	/** Pixel offset of a row's top edge, in list coordinates. */
	offsetOf(index: number): number;
	/** Resolved height of a row. */
	heightOf(index: number): number;
}): boolean {
	if (input.count <= 0) return false;
	const top = Math.max(0, input.viewTop);
	const bottom = top + Math.max(0, input.viewportHeight);
	// The mounted window's pixel span in list coordinates.
	const spanTop = input.offsetOf(input.start);
	const spanBottom = input.end > input.start ? input.offsetOf(input.end - 1) + input.heightOf(input.end - 1) : spanTop;
	const uncoveredAbove = input.start > 0 && top < spanTop - VIEWPORT_COVERAGE_SLACK_PX;
	const uncoveredBelow = input.end < input.count && bottom > spanBottom + VIEWPORT_COVERAGE_SLACK_PX;
	return uncoveredAbove || uncoveredBelow;
}

/**
 * Virtualizer measure-compensation gate (ZCode `timelineScrollAnchor`
 * parity). Decides whether a measured size change of ONE item may be
 * compensated by writing the height delta back into scrollTop.
 *
 * Rules, in order:
 * - suppressed (prepend window): the caller's key-based anchor restore owns
 *   anchoring — a second compensation source would shift the landing twice;
 * - following: the stick-to-bottom pin owns the tail — compensating would
 *   fight it (and mid-animation scrollTop regressions must not read as
 *   upscrolls);
 * - content width changing: batched re-measure jitter — settle first;
 * - otherwise compensate ONLY when the changed item ends at or above the
 *   current scrollTop, i.e. the entire change happened off-viewport above
 *   the reading position. A partially visible item is never compensated:
 *   the user is looking at it.
 */
export function shouldAdjustVirtualizerForItemSizeChange(input: {
	/** Prepend/restore compensation window is active. */
	suppressAdjustment: boolean;
	following: boolean;
	contentWidthChanging: boolean;
	/** Bottom edge (start + size) of the changed item. */
	itemEnd: number;
	/** Current scroller scrollTop. */
	scrollTop: number;
}): boolean {
	if (input.suppressAdjustment) return false;
	if (input.following) return false;
	if (input.contentWidthChanging) return false;
	return input.itemEnd <= input.scrollTop;
}

/** Minimal slice of the virtualizer item the gate closure needs. */
export interface SizeChangeItem {
	end: number;
}

/**
 * Live-deps closure wiring the gate into the virtualizer
 * (`shouldAdjustScrollPositionOnItemSizeChange`). The deps are read at
 * CALL time — measurements arrive per frame via ResizeObserver, long after
 * the render that created the closure.
 */
export function createShouldAdjustForItemSizeChange(deps: {
	isFollowing: () => boolean;
	isSuppressed: () => boolean;
	getScrollTop: () => number;
}): (item: SizeChangeItem) => boolean {
	return item =>
		shouldAdjustVirtualizerForItemSizeChange({
			suppressAdjustment: deps.isSuppressed(),
			following: deps.isFollowing(),
			contentWidthChanging: false,
			itemEnd: item.end,
			scrollTop: deps.getScrollTop(),
		});
}
