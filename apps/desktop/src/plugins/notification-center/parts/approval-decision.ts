import type { RpcClient } from "@musepi/client-core";
import {
	type NotificationHistoryEntry,
	removeNotificationHistoryEntry,
} from "@musepi/client-core/src/lib/notification-history";

/**
 * Deciding an approval from a notification surface (feed row, detail panel).
 *
 * The identity rides on the note itself: the session-store stamps the
 * request id and tool into `meta` when the ask arrives (see
 * `approvalSourceKey` there), so a row rendered from plain history data can
 * name exactly the request it offers to decide. The answer goes over the
 * same `tool.approve` / `tool.deny` RPC the chat card and the needs-me
 * hover card use — one decision channel, three surfaces (the reference
 * centre's feed rows decide through its coordinator the same way).
 */

/** What one press came to: landed (the row leaves), or failed with the
 *  reason shown on the row so the reader can retry or open the chat. */
export type NotificationApprovalDecision = { ok: true } | { ok: false; reason: string };

export type NotificationApprovalHandler = (
	entry: NotificationHistoryEntry,
	approved: boolean,
) => Promise<NotificationApprovalDecision>;

/** The request a note offers to decide, or null when the note is not a live
 *  approval with a reachable session. Both halves are required: a request
 *  id without its session names nothing the daemon can be asked about. */
export function approvalRequestOf(entry: NotificationHistoryEntry): { sessionId: string; requestId: string } | null {
	const requestId = entry.meta?.approvalRequestId;
	if (!requestId || !entry.sessionId) return null;
	return { sessionId: entry.sessionId, requestId };
}

/** Settled elsewhere reads the same as settled here: the daemon refuses an
 *  unknown/expired request, which means the ask is already answered (chat,
 *  another device, timeout) and the row's work is done. Mirrors the
 *  needs-me hover card's outcome mapping. */
const SETTLED_ELSEWHERE = /unknown|not found|expired/i;

export async function decideNotificationApproval(
	rpc: RpcClient | null | undefined,
	entry: NotificationHistoryEntry,
	approved: boolean,
): Promise<NotificationApprovalDecision> {
	const target = approvalRequestOf(entry);
	if (!rpc || !target) {
		return { ok: false, reason: "unavailable" };
	}
	try {
		await rpc.request(approved ? "tool.approve" : "tool.deny", {
			sessionId: target.sessionId,
			requestId: target.requestId,
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error ?? "");
		if (!SETTLED_ELSEWHERE.test(message)) {
			return { ok: false, reason: message || "failed" };
		}
	}
	// Landed (or already settled): the row leaves the feed, as a chat-card
	// decision removes it in the reference centre. The approval-request-end
	// broadcast will find nothing left to clean on this surface.
	removeNotificationHistoryEntry(entry.id);
	return { ok: true };
}
