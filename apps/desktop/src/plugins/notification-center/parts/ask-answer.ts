import type { RpcClient } from "@musepi/client-core";
import {
	type NotificationHistoryEntry,
	removeNotificationHistoryEntry,
} from "@musepi/client-core/src/lib/notification-history";
import type { AskAnswer } from "@musepi/client-core/src/components/AskCard";
import { type PendingAskEntry, pendingAskFor } from "../../../lib/notification-asks";

/**
 * Answering a questionnaire ask from a notification surface (the centre's
 * detail panel). The identity rides on the note exactly like an approval's:
 * the shell stamps `askRequestId` into meta when the ask arrives (see
 * upsertPendingAsk in app.tsx), and the live payload — questions, options,
 * mode — sits in the pending-ask registry the shell mirrors. The answer
 * goes over the same `session.askAnswer` RPC the chat card uses: one answer
 * channel, three surfaces (chat dock, island pod jump, centre detail).
 */

export type NotificationAskDecision = { ok: true } | { ok: false; reason: string };

export type NotificationAskHandler = (
	entry: NotificationHistoryEntry,
	answer: AskAnswer,
) => Promise<NotificationAskDecision>;

/** The pending ask a note offers to answer, or null when the note is not a
 *  live ask with a reachable session and a payload still on record. */
export function askRequestOf(entry: NotificationHistoryEntry): PendingAskEntry | null {
	const requestId = entry.meta?.askRequestId;
	if (!requestId || !entry.sessionId) return null;
	const pending = pendingAskFor(requestId);
	if (!pending || pending.sessionId !== entry.sessionId) return null;
	return pending;
}

/** Settled elsewhere reads the same as settled here (mirrors the approval
 *  twin): the daemon refuses an unknown/expired ask, which means the ask is
 *  already answered (chat, another device, timeout) and the row's work is
 *  done. */
const SETTLED_ELSEWHERE = /unknown|not found|expired/i;

export async function answerNotificationAsk(
	rpc: RpcClient | null | undefined,
	entry: NotificationHistoryEntry,
	answer: AskAnswer,
): Promise<NotificationAskDecision> {
	const target = askRequestOf(entry);
	if (!rpc || !target) return { ok: false, reason: "unavailable" };
	try {
		await rpc.request("session.askAnswer", {
			sessionId: entry.sessionId,
			requestId: target.requestId,
			answer,
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error ?? "");
		if (!SETTLED_ELSEWHERE.test(message)) {
			return { ok: false, reason: message || "failed" };
		}
	}
	removeNotificationHistoryEntry(entry.id);
	return { ok: true };
}
