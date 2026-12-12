import type { RpcClient } from "@musepi/client-core";
import {
	type NotificationHistoryEntry,
	removeNotificationHistoryEntry,
} from "@musepi/client-core/src/lib/notification-history";
import { type MailSendRequest, mailSendRequests } from "@musepi/client-core/src/lib/notification-requests";

/**
 * Confirming a parked mail send from a notification surface (the centre's
 * detail panel) — the twin of the chat card's Send / Not now. The identity
 * rides on the note (`mailSendRequestId` in meta, stamped when the daemon
 * pushed the request); the decision goes over the same `mail.sendAnswer`
 * RPC the chat card uses, and the SMTP send itself happens daemon-side
 * only after a "send" settles the wait: one gate, two surfaces.
 */

export type NotificationMailSendDecision = { ok: true } | { ok: false; reason: string };

export type NotificationMailSendHandler = (
	entry: NotificationHistoryEntry,
	decision: "send" | "decline",
) => Promise<NotificationMailSendDecision>;

/** The parked draft a note offers to decide, or null when it is not a live
 *  mail-send note with its payload still on record. */
export function mailSendOf(entry: NotificationHistoryEntry): (MailSendRequest & { sessionId?: string }) | null {
	const requestId = entry.meta?.mailSendRequestId;
	if (!requestId) return null;
	return mailSendRequests.forKey(requestId) ?? null;
}

/** Settled elsewhere reads the same as settled here: the daemon refuses an
 *  unknown request id, which means the draft was already decided (chat
 *  card, timeout) and the row's work is done. */
const SETTLED_ELSEWHERE = /unknown/i;

export async function actOnNotificationMailSend(
	rpc: RpcClient | null | undefined,
	entry: NotificationHistoryEntry,
	decision: "send" | "decline",
): Promise<NotificationMailSendDecision> {
	const target = mailSendOf(entry);
	if (!rpc || !target) return { ok: false, reason: "unavailable" };
	try {
		await rpc.request("mail.sendAnswer", {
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
	mailSendRequests.unregister(target.requestId);
	removeNotificationHistoryEntry(entry.id);
	return { ok: true };
}
