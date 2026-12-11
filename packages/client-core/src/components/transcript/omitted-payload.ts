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
