/**
 * SnapCompact archive span resolution for `history://current/archive`.
 *
 * Locates the archived stretch of the caller's live session branch: entries
 * after the latest `/clear` reset boundary and strictly before the active
 * SnapCompact compaction's `firstKeptEntryId`.
 */
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@musepi/pi-ai";
import * as snapcompact from "@musepi/snapcompact";
import type { CompactionEntry, SessionEntry } from "../session/session-entries";
import type { ToolSession } from "../tools/contract";

export interface SnapcompactArchiveSpan {
	readonly branch: readonly SessionEntry[];
	/** Inclusive start index (after latest reset_boundary, or 0). */
	readonly start: number;
	/** Exclusive end index (index of `compaction.firstKeptEntryId`). */
	readonly end: number;
	readonly compaction: CompactionEntry;
}

export type SnapcompactArchiveItem =
	| { readonly entryId: string; readonly call: ToolCall; readonly result?: never }
	| { readonly entryId: string; readonly result: ToolResultMessage; readonly call?: never };

/**
 * Resolve the active SnapCompact archive span on a live branch.
 *
 * Returns `undefined` when:
 * - no branch is available,
 * - there is no compaction entry on the branch,
 * - a `/clear` `reset_boundary` occurred after the latest compaction,
 * - the latest compaction does not carry a preserved SnapCompact archive, or
 * - `compaction.firstKeptEntryId` cannot be located between the reset boundary
 *   and the compaction entry.
 */
export function snapcompactArchiveSpanFromBranch(
	branch: readonly SessionEntry[] | undefined,
): SnapcompactArchiveSpan | undefined {
	if (!branch || branch.length === 0) return undefined;

	let compactionIndex = -1;
	let compaction: CompactionEntry | undefined;
	let resetBoundaryIndex = -1;

	for (let i = 0; i < branch.length; i++) {
		const entry = branch[i];
		if (entry.type === "compaction") {
			compactionIndex = i;
			compaction = entry;
		} else if (entry.type === "reset_boundary") {
			resetBoundaryIndex = i;
		}
	}

	if (!compaction || compactionIndex < 0) return undefined;
	if (resetBoundaryIndex > compactionIndex) return undefined;
	if (!snapcompact.getPreservedArchive(compaction.preserveData)) return undefined;

	const start = resetBoundaryIndex + 1;
	let end = -1;
	for (let i = compactionIndex - 1; i >= start; i--) {
		if (branch[i]?.id === compaction.firstKeptEntryId) {
			end = i;
			break;
		}
	}
	if (end < start) return undefined;

	return { branch, start, end, compaction };
}

/**
 * Resolve the active SnapCompact archive span from a tool session's live
 * `sessionManager`.
 */
export function snapcompactArchiveSpan(
	session: Pick<ToolSession, "sessionManager">,
): SnapcompactArchiveSpan | undefined {
	return snapcompactArchiveSpanFromBranch(session.sessionManager?.getBranch());
}

/**
 * Yield archived tool calls and tool results across `[span.start, span.end)`,
 * oldest first. Skips retried assistant attempts (`retryRecovery`).
 */
export function* snapcompactArchiveItems(span: SnapcompactArchiveSpan): IterableIterator<SnapcompactArchiveItem> {
	for (let i = span.start; i < span.end; i++) {
		const entry = span.branch[i];
		if (entry?.type !== "message") continue;
		const message = entry.message;
		if (message.role === "assistant") {
			const assistantMessage = message as AssistantMessage;
			if (assistantMessage.retryRecovery) continue;
			for (const block of assistantMessage.content) {
				if (block.type === "toolCall") {
					yield { entryId: entry.id, call: block };
				}
			}
		} else if (message.role === "toolResult") {
			yield { entryId: entry.id, result: message };
		}
	}
}
