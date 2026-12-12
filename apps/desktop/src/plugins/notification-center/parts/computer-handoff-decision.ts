import type { RpcClient } from "@musepi/client-core";
import {
	type NotificationHistoryEntry,
	removeNotificationHistoryEntry,
} from "@musepi/client-core/src/lib/notification-history";
import { type ComputerHandoffRequest, computerHandoffs } from "@musepi/client-core/src/lib/notification-requests";

/**
 * Handing control back from a notification surface (the centre's detail
 * panel) — the twin of the chat card's buttons. The identity rides on the
 * note (`computerHandoffRequestId` in meta, stamped when the bot parked);
 * the decision goes over the same `computer.handoffAnswer` RPC the chat
 * card uses: done resumes the parked bot run, decline tells it the step
 * was not done for it.
 */

export type NotificationComputerHandoffDecision = { ok: true } | { ok: false; reason: string };

export type NotificationComputerHandoffHandler = (
	entry: NotificationHistoryEntry,
	decision: "done" | "decline",
) => Promise<NotificationComputerHandoffDecision>;

/** The parked hand-off a note names, or null when it is not a live
 *  hand-off note with its payload still on record. */
export function computerHandoffOf(
	entry: NotificationHistoryEntry,
): (ComputerHandoffRequest & { sessionId?: string }) | null {
	const requestId = entry.meta?.computerHandoffRequestId;
	if (!requestId) return null;
	return computerHandoffs.forKey(requestId) ?? null;
}

/** Settled elsewhere reads the same as settled here: the daemon refuses an
 *  unknown request id, which means the hand-off already settled (chat
 *  card, timeout) and the row's work is done. */
const SETTLED_ELSEWHERE = /unknown/i;

export async function actOnNotificationComputerHandoff(
	rpc: RpcClient | null | undefined,
	entry: NotificationHistoryEntry,
	decision: "done" | "decline",
): Promise<NotificationComputerHandoffDecision> {
	const target = computerHandoffOf(entry);
	if (!rpc || !target) return { ok: false, reason: "unavailable" };
	try {
		await rpc.request("computer.handoffAnswer", {
			requestId: target.requestId,
			decision,
			...(target.sessionId ? { sessionId: target.sessionId } : {}),
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error ?? "");
		if (!SETTLED_ELSEWHERE.test(message)) {
			return { ok: false, reason: message || "failed" };
		}
	}
	computerHandoffs.unregister(target.requestId);
	removeNotificationHistoryEntry(entry.id);
	return { ok: true };
}
