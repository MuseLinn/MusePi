/**
 * Transcript row classification — the shared vocabulary of the M1 projection.
 *
 * Owned in its own module (not inside render-units.ts) because BOTH the turn
 * projection (render-units.ts) and the completed-round fold (round-collapse.ts)
 * classify rows — a cycle would form if either imported the other. Keeping the
 * predicate here means the fold's "what stays visible" exemptions and the
 * render unit buckets can never drift apart.
 *
 * Semantics follow the M1 transcript projection contract (§A/§C).
 */
import { isTurnStartEntry, type SessionEntry } from "@musepi/pi-wire";

/** Row classes the M1 projection distinguishes (design doc §A/§C). */
export type TranscriptRowKind =
	/** Turn-start user prompt (or a displayed advisor note acting as one). */
	| "user"
	/** Assistant message carrying at least one non-empty text block — the
	 *  turn's visible reply body. Never folded. */
	| "assistantText"
	/** Process rows: toolCall-only / thinking-only assistant messages,
	 *  toolResult and bashExecution entries — the foldable working span. */
	| "work"
	/** Turn accompaniment that never folds: retry_failure / async-result
	 *  custom messages (design doc §C tail rows). */
	| "tail"
	/** Hook invocation rows (customType `hook` / `hook:*`) — turn-local audit
	 *  info, never folded, mono presentation. Producer: coding-agent's hooks
	 *  engine (see render-units module header); prefix convention enforced in
	 *  M2. */
	| "hook"
	/** Timeline boundaries: compaction / branch_summary / model_change /
	 *  thinking_level_change. */
	| "boundary"
	/** Any other displayed custom_message (advisor, ttsr, irc…). */
	| "custom";

/** customTypes rendered as turn tail rows (design doc §C). */
export const TAIL_CUSTOM_TYPES = new Set(["retry_failure", "async-result"]);

/** customType naming convention for hook invocation rows — matches the hook
 *  capability's `hook:<type>:<tool>:<name>` extension-id namespace. */
export function isHookCustomType(customType: string): boolean {
	return customType === "hook" || customType.startsWith("hook:");
}

/** True when the assistant message carries at least one non-empty text block. */
export function hasTextBlock(content: unknown): boolean {
	if (!Array.isArray(content)) return false;
	return content.some(
		b =>
			typeof b === "object" &&
			b !== null &&
			(b as { type?: string }).type === "text" &&
			typeof (b as { text?: string }).text === "string" &&
			(b as { text?: string }).text!.trim().length > 0,
	);
}

/** Tool that posts a user-visible progress update mid-turn. */
export const PROGRESS_UPDATE_TOOL_NAME = "notify_user";

/**
 * A progress update is turn CONTENT, not process noise: the round fold keeps
 * the carrier row visible, and tool runs break around it so it never collapses
 * into a "读取了 N 个文件" summary. The assistant carrier owns the card; its
 * toolResult row carries no body and folds with the rest.
 */
export function isProgressUpdateRow(entry: SessionEntry): boolean {
	if (entry.type !== "message") return false;
	const message = entry.message;
	if (message.role === "assistant") {
		return (
			Array.isArray(message.content) &&
			message.content.some(block => block?.type === "toolCall" && block.name === PROGRESS_UPDATE_TOOL_NAME)
		);
	}
	return message.role === "toolResult" && message.toolName === PROGRESS_UPDATE_TOOL_NAME;
}

/**
 * Display-grouping rule for advisor notes (transcript folds + trajectory/map
 * turn groups share it): an advisor note starts a NEW turn only when the
 * previous turn already produced a terminal assistant reply (or there is no
 * previous turn). An advisor note that lands MID-turn — steering the work
 * the user asked for — belongs to that user turn: splitting there put the
 * turn's actual reply under an advisor-headed fold/card and left the user's
 * own card showing zero replies. The wire predicate (`isTurnStartEntry`)
 * stays unchanged — it also anchors daemon round durations, where an
 * advisor-initiated round with no preceding user message must still count.
 */
/** The shared core of the rule (streaming consumers like the trajectory
 *  deriver maintain the same two flags incrementally instead of scanning). */
export function advisorTurnStartDecision(state: { seenTurnStart: boolean; terminalSinceStart: boolean }): boolean {
	return !state.seenTurnStart || state.terminalSinceStart;
}

export function advisorStartsTurnAt(entries: readonly SessionEntry[], index: number): boolean {
	const e = entries[index];
	if (e?.type !== "custom_message" || e.customType !== "advisor" || e.display !== true) return false;
	let lastStart = -1;
	for (let i = index - 1; i >= 0; i--) {
		if (isTurnStartEntry(entries[i])) {
			lastStart = i;
			break;
		}
	}
	if (lastStart < 0) return advisorTurnStartDecision({ seenTurnStart: false, terminalSinceStart: false });
	// Terminal assistant reply since the last turn-start = previous turn is
	// done; the advisor opens (or continues its own) next turn.
	let terminal = false;
	for (let i = lastStart + 1; i < index; i++) {
		const m = entries[i];
		if (m?.type !== "message" || m.message.role !== "assistant") continue;
		const stop = (m.message as { stopReason?: string }).stopReason;
		if (stop !== undefined && stop !== "toolUse") terminal = true;
	}
	return advisorTurnStartDecision({ seenTurnStart: true, terminalSinceStart: terminal });
}

/**
 * THE turn-start predicate for every transcript projection (round folds,
 * render units, the cached incremental derive, trajectory grouping):
 * advisor notes follow `advisorStartsTurnAt`, everything else the wire
 * predicate. One home — a second copy of this branch is how the cached
 * derive and the fold builders came to disagree on advisor turns.
 */
export function transcriptTurnStartsAt(entries: readonly SessionEntry[], index: number): boolean {
	const e = entries[index];
	if (e?.type === "custom_message" && e.customType === "advisor" && e.display === true) {
		return advisorStartsTurnAt(entries, index);
	}
	return isTurnStartEntry(e);
}

/** Deterministic row classification for one transcript entry. */
export function classifyTranscriptRow(entry: SessionEntry): TranscriptRowKind {
	if (entry.type === "message") {
		const m = entry.message;
		if (m.role === "user") return "user";
		if (m.role === "assistant") return hasTextBlock((m as { content?: unknown }).content) ? "assistantText" : "work";
		// toolResult / bashExecution (and any future work-role message)
		return "work";
	}
	if (entry.type === "custom_message") {
		if (TAIL_CUSTOM_TYPES.has(entry.customType)) return "tail";
		if (isHookCustomType(entry.customType)) return "hook";
		return "custom";
	}
	// Payload-only `custom` journal entries (e.g. durable-intent
	// tool_execution_start markers) land here as "boundary" alongside
	// compaction/model changes: they render no row, and grouping consumers
	// must skip them explicitly (buildToolRuns does) rather than treating
	// them as work — classifying them "work" would invent invisible rows
	// in the render projection.
	return "boundary";
}
