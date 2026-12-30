import type { SessionEntry } from "@musepi/pi-wire";

/**
 * Payload omission markers (daemon `omitHeavyEntryPayloads` parity with
 * opencode's omitToolFileData): heavy text/image blocks in shipped
 * snapshots arrive as empty shells carrying `omitted: {entryId, bytes}`;
 * string-carried entries (bashExecution/custom_message) carry an
 * entry-level `omittedPayload` instead. Rows carrying a marker restore
 * their full entry on first display through ToolRenderHost.restoreEntryPayload.
 */
export function entryHasOmittedPayload(entry: SessionEntry): boolean {
	const raw = entry as unknown as Record<string, unknown>;
	if (raw.omittedPayload && typeof raw.omittedPayload === "object") return true;
	const message = raw.message as { content?: unknown } | undefined;
	if (!Array.isArray(message?.content)) return false;
	return message.content.some(
		block => block !== null && typeof block === "object" && "omitted" in (block as Record<string, unknown>),
	);
}

/**
 * Entry ids that must be restored for one rendered row: the entry itself plus
 * any paired `toolResult` entries carrying omission markers (paired results
 * are skipped as standalone render rows and only surface inside their parent
 * assistant `toolCall` row).
 */
export function omittedEntryIdsForRow(
	entry: SessionEntry,
	omittedResultEntryIdsByCallId: ReadonlyMap<string, string>,
): string[] {
	const ids: string[] = [];
	if (entryHasOmittedPayload(entry)) ids.push(entry.id);
	if (
		omittedResultEntryIdsByCallId.size > 0 &&
		entry.type === "message" &&
		entry.message.role === "assistant" &&
		Array.isArray(entry.message.content)
	) {
		for (const block of entry.message.content) {
			if (block?.type !== "toolCall") continue;
			const resultEntryId = omittedResultEntryIdsByCallId.get(block.id);
			if (resultEntryId !== undefined && !ids.includes(resultEntryId)) ids.push(resultEntryId);
		}
	}
	return ids;
}
