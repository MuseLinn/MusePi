/**
 * Incremental turn derivation (0.5.0 P0② — transcript virtualization
 * companion). Replaces the per-frame full-list `buildRoundFolds` +
 * `buildTurnRenderUnits` recomputation, which was the dominant streaming
 * cost on long sessions (mem-bench: ~200ms/frame at 42k entries).
 *
 * Exploits the store's append-mostly immutability (client.ts keeps
 * `this.#entries` append-only — new entry objects, never in-place
 * mutation): a round's FOLD/UNIT content depends only on its own span, so
 * per-round results are cached keyed by the span's endpoint ids + length
 * and verified by endpoint object identity. Streaming appends only
 * recompute the in-flight round; history prepends shift absolute indexes
 * but hit the same cache keys.
 *
 * Structural sharing: when a call finds every round unchanged (same
 * segmentation signature, all cache hits), the PREVIOUS result arrays are
 * returned by reference — downstream memos keyed on them stay valid.
 */

import type { SessionEntry } from "@musepi/pi-wire";
import { DEFAULT_PRESENTATION_POLICY, type TranscriptPresentationPolicy } from "./presentation-policy.js";
import { buildTurnRenderUnits, type TurnRenderUnit, turnUnitSpan } from "./render-units.js";
import {
	buildRoundFolds,
	buildToolRuns,
	foldSpan,
	materializeToolRunSpan,
	type RoundFold,
	type RoundScansState,
	roundFoldFromSpan,
	roundScansIncremental,
	type ToolRunSpan,
	type ToolRunSummary,
	toolRunSpansInRange,
} from "./round-collapse.js";
import { transcriptTurnStartsAt } from "./row-kinds.js";

export interface TurnDeriveResult {
	folds: RoundFold[];
	units: TurnRenderUnit[];
	/** 工具调用汇总 runs — computed in the same structural pass as the folds so
	 *  the transcript does not scan `entries` a third time per streamed frame. */
	runs: ToolRunSummary[];
}

interface SpanCacheEntry {
	/** Identity guards against in-place mutation of the endpoint entries
	 *  (store is append-only today; if that ever changes we recompute
	 *  instead of serving stale span data). */
	startObj: unknown;
	endObj: unknown;
	fold: ReturnType<typeof foldSpan>;
	unit: ReturnType<typeof turnUnitSpan>;
	runs: ToolRunSpan[];
}

export interface TurnDeriveCache {
	spans: Map<string, SpanCacheEntry>;
	scansState: RoundScansState | null;
	/** Last call's structural signature → enables reference-stable results. */
	lastSig: string | null;
	lastResult: TurnDeriveResult | null;
	/** First/last entry object identity guards the signature short-circuit
	 *  against in-place tail mutation (the store is append-only today; this
	 *  catches a hypothetical mutating store serving stale derives). */
	firstObj: unknown;
	lastObj: unknown;
}

export function createTurnDeriveCache(): TurnDeriveCache {
	return { spans: new Map(), scansState: null, lastSig: null, lastResult: null, firstObj: null, lastObj: null };
}

/**
 * Bounded per-session cache registry: a transcript remounts on every
 * session switch (`key={sessionId}` at the host), and resetting the derive
 * cache there threw away the per-round spans the previous visit had paid
 * for — with a retained session store the entry OBJECTS are the same, so
 * the identity-guarded spans hit again and a warm return skips the full
 * re-derive. Safety does not depend on the retention: spans verify their
 * endpoint objects and the signature short-circuit verifies first/last
 * identity, so rebuilt entries simply miss and prune. LRU-capped so the
 * registry cannot pin every session the GUI ever opened — the cap is
 * sized for a multi-bot lane's round-robin (#W408): four slots evicted
 * the first session of any six-session rotation back to a cold derive.
 */
export const MAX_SESSION_DERIVE_CACHES = 32;
const sessionDeriveCaches = new Map<string, TurnDeriveCache>();

export function sessionDeriveCache(sessionKey: string): TurnDeriveCache {
	const hit = sessionDeriveCaches.get(sessionKey);
	if (hit) {
		sessionDeriveCaches.delete(sessionKey);
		sessionDeriveCaches.set(sessionKey, hit);
		return hit;
	}
	const cache = createTurnDeriveCache();
	sessionDeriveCaches.set(sessionKey, cache);
	while (sessionDeriveCaches.size > MAX_SESSION_DERIVE_CACHES) {
		const oldest = sessionDeriveCaches.keys().next().value as string | undefined;
		if (oldest === undefined) break;
		sessionDeriveCaches.delete(oldest);
	}
	return cache;
}

/** Drop every retained cache (tests; a fresh GUI lifetime). */
export function resetSessionDeriveCaches(): void {
	sessionDeriveCaches.clear();
}

function entryId(e: SessionEntry | undefined, posFallback: number): string {
	const id = (e as { id?: unknown } | undefined)?.id;
	return typeof id === "string" && id.length > 0 ? id : `pos:${posFallback}`;
}

function entryUserId(e: SessionEntry): string | null {
	return e.type === "message" ? (e.id ?? null) : null;
}

/**
 * Derive the completed-round folds and turn render units for a transcript,
 * reusing cached per-round spans wherever the round's content is unchanged.
 * Output shape is identical to `buildRoundFolds` + `buildTurnRenderUnits`.
 *
 * The presentation policy only decides which rounds MATERIALIZE a fold; the
 * per-round span itself is cached by content, so switching mode, timing, or
 * folded replies never recomputes a round's counts.
 */
export function deriveTurns(
	entries: readonly SessionEntry[],
	working: boolean,
	cache?: TurnDeriveCache,
	policy: TranscriptPresentationPolicy = DEFAULT_PRESENTATION_POLICY,
): TurnDeriveResult {
	const c = cache ?? createTurnDeriveCache();

	// Structural signature — when nothing changed since the last call the
	// previous result is returned BY REFERENCE (downstream memos stay valid).
	// The policy belongs to the signature: a preference change must rebuild the
	// materialized fold list even when the entries are identical.
	const firstEntry = entries[0];
	const lastEntry = entries[entries.length - 1];
	const sig = `${entries.length}:${entryId(firstEntry, 0)}:${entryId(lastEntry, entries.length - 1)}:${
		working ? 1 : 0
	}:${policy.mode}:${policy.collapseTiming}:${policy.foldedReplies}`;
	if (
		c.lastResult !== null &&
		c.lastSig === sig &&
		c.firstObj === firstEntry &&
		c.lastObj === lastEntry &&
		firstEntry !== undefined
	) {
		return c.lastResult;
	}

	// ── Round segmentation: one cheap predicate scan ─────────────────────
	// (transcriptTurnStartsAt — the shared predicate the fold builders use,
	// advisor refinement included; using the raw wire predicate here made
	// the cached derive split advisor turns the builders merged.)
	const starts: number[] = [];
	for (let i = 0; i < entries.length; i++) {
		if (transcriptTurnStartsAt(entries, i)) starts.push(i);
	}

	// Incremental artifact/failure scans over the sealed append-only prefix.
	const { state: nextScansState, scans } = roundScansIncremental(entries, c.scansState);
	c.scansState = nextScansState;

	// ── Per-round spans, cache-first ─────────────────────────────────────
	const seenKeys = new Set<string>();
	const folds: RoundFold[] = [];
	const units: TurnRenderUnit[] = [];
	const runs: ToolRunSummary[] = [];
	const groupsLatestRound = policy.stepGrouping === "collapsed";

	// Headless leading span: when the daemon's initial tail window slices a
	// long turn so its opening user message sits in older history, entries
	// `[0 .. headlessEnd]` still need a fold from frame 1 (parity with
	// `buildRoundFolds`). `units` stays turn-start-only by design.
	if (entries.length > 0 && (starts.length === 0 || starts[0]! > 0)) {
		const headlessEnd = (starts.length > 0 ? starts[0]! : entries.length) - 1;
		const headlessIsLast = starts.length === 0;
		const headStartEntry = entries[0]!;
		const headEndEntry = entries[headlessEnd]!;
		const headKey = `headless:${entryId(headStartEntry, 0)}→${entryId(headEndEntry, headlessEnd)}#${headlessEnd + 1}:${policy.foldedReplies}`;
		seenKeys.add(headKey);
		let headSpan = c.spans.get(headKey);
		if (headSpan === undefined || headSpan.startObj !== headStartEntry || headSpan.endObj !== headEndEntry) {
			const fold = foldSpan(entries, -1, null, headlessEnd, policy.foldedReplies, scans);
			headSpan = {
				startObj: headStartEntry,
				endObj: headEndEntry,
				fold,
				unit: { replyRel: -1, workRel: [], tailRel: [], hookRel: [] },
				runs: toolRunSpansInRange(entries, 0, headlessEnd, scans.artifactRows),
			};
			c.spans.set(headKey, headSpan);
		}
		for (const r of headSpan.runs) runs.push(materializeToolRunSpan(r, 0));
		const foldable =
			policy.foldCompletedTurns &&
			policy.stepGrouping !== "none" &&
			(!headlessIsLast || groupsLatestRound || (!policy.deferTrailingFold && !working));
		const deferred = headlessIsLast && !working && policy.deferTrailingFold;
		const fold = foldable ? headSpan.fold : null;
		if (fold !== null) {
			folds.push(roundFoldFromSpan(fold, -1, headlessEnd, null, deferred));
		}
	}

	for (let t = 0; t < starts.length; t++) {
		const startIdx = starts[t]!;
		const endIdx = (t + 1 < starts.length ? starts[t + 1]! : entries.length) - 1;
		const isLastTurn = t === starts.length - 1;
		const startEntry = entries[startIdx]!;
		const endEntry = entries[endIdx]!;
		const startId = entryId(startEntry, startIdx);
		const key = `${startId}→${entryId(endEntry, endIdx)}#${endIdx - startIdx + 1}:${policy.foldedReplies}`;
		seenKeys.add(key);
		let span = c.spans.get(key);
		if (span === undefined || span.startObj !== startEntry || span.endObj !== endEntry) {
			// The span body is computed identically whether or not the round
			// is in flight — the policy gate is applied at MATERIALIZATION
			// (below), so a working→idle flip reuses the cached span.
			const fold = foldSpan(entries, startIdx, entryUserId(startEntry), endIdx, policy.foldedReplies, scans);
			const unit = turnUnitSpan(entries, startIdx, endIdx);
			const spanRuns = toolRunSpansInRange(entries, startIdx, endIdx, scans.artifactRows);
			span = { startObj: startEntry, endObj: endEntry, fold, unit, runs: spanRuns };
			c.spans.set(key, span);
		}
		for (const r of span.runs) runs.push(materializeToolRunSpan(r, startIdx));
		// Whether this round materializes its fold is the policy's decision:
		// historical rounds always fold; grouping modes keep a header on the
		// latest round too (open while running and while deferred), and
		// history mode folds the trailing round only when the timing says so.
		const foldable =
			policy.foldCompletedTurns &&
			policy.stepGrouping !== "none" &&
			(!isLastTurn || groupsLatestRound || (!policy.deferTrailingFold && !working));
		// next-input keeps the latest COMPLETED round open until the next
		// prompt; `RoundFold.deferred` carries that decision to the renderer.
		const deferred = isLastTurn && !working && policy.deferTrailingFold;
		const fold = foldable ? span.fold : null;
		if (fold !== null) {
			folds.push(roundFoldFromSpan(fold, startIdx, endIdx, entryUserId(startEntry), deferred));
		}
		units.push({
			key: startId.startsWith("pos:") ? `turn-${t}` : startId,
			turnIndex: t,
			startIdx,
			endIdx,
			replyIdx: span.unit.replyRel < 0 ? -1 : startIdx + span.unit.replyRel,
			workIdxs: span.unit.workRel.map(r => r + startIdx),
			tailIdxs: span.unit.tailRel.map(r => r + startIdx),
			hookIdxs: span.unit.hookRel.map(r => r + startIdx),
			isLastTurn,
			isRunning: working && isLastTurn,
		});
	}

	if (working && runs.length > 0 && runs[runs.length - 1]!.idxs.at(-1) === entries.length - 1) {
		runs.pop();
	}

	// Prune spans from rounds that no longer exist (truncation / session
	// switch reuses the cache object only within one transcript).
	for (const key of c.spans.keys()) {
		if (!seenKeys.has(key)) c.spans.delete(key);
	}

	const result: TurnDeriveResult = { folds, units, runs };
	c.lastSig = sig;
	c.lastResult = result;
	c.firstObj = firstEntry;
	c.lastObj = lastEntry;
	return result;
}

/**
 * Parity baseline for tests and diagnostics: the uncached full-list
 * derivation (existing builders, kept as the ground truth).
 */
export function deriveTurnsUncached(
	entries: readonly SessionEntry[],
	working: boolean,
	policy: TranscriptPresentationPolicy = DEFAULT_PRESENTATION_POLICY,
): TurnDeriveResult {
	return {
		folds: buildRoundFolds(entries, working, policy),
		units: buildTurnRenderUnits(entries, working),
		runs: buildToolRuns(entries, working),
	};
}
