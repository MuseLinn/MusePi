import type { RpcClient } from "@musepi/client-core";
import {
	type NotificationHistoryEntry,
	removeNotificationHistoryEntry,
} from "@musepi/client-core/src/lib/notification-history";
import {
	type PendingLearningEntry,
	pendingLearningFor,
	unregisterPendingLearning,
} from "../../../lib/notification-learnings";

/**
 * Deciding a per-bot learning proposal from a notification surface (the
 * centre's detail panel) — the twin of the island learning pod's
 * approve/reject. The identity rides on the note (`botId` + `learningId`
 * in meta, stamped by the team watcher), and the decision goes over the
 * same `bot.learningDecide` RPC the island pod uses: one gate, two
 * surfaces. No session is needed — the queue is the bot's, not a chat's.
 */

export type NotificationLearningDecision = { ok: true } | { ok: false; reason: string };

export type NotificationLearningHandler = (
	entry: NotificationHistoryEntry,
	approve: boolean,
) => Promise<NotificationLearningDecision>;

/** The pending proposal a note offers to decide, or null when it is not a
 *  live learning note with its payload still on record. */
export function learningOf(entry: NotificationHistoryEntry): PendingLearningEntry | null {
	const botId = entry.meta?.botId;
	const learningId = entry.meta?.learningId;
	if (!botId || !learningId) return null;
	return pendingLearningFor(botId, learningId) ?? null;
}

/** Settled elsewhere reads the same as settled here: the daemon refuses
 *  an unknown queue entry, which means the proposal was already decided
 *  (island pod, another device) and the row's work is done. */
const SETTLED_ELSEWHERE = /no pending learning/i;

export async function decideNotificationLearning(
	rpc: RpcClient | null | undefined,
	entry: NotificationHistoryEntry,
	approve: boolean,
): Promise<NotificationLearningDecision> {
	const target = learningOf(entry);
	if (!rpc || !target) return { ok: false, reason: "unavailable" };
	try {
		await rpc.request("bot.learningDecide", {
			id: target.botId,
			learningId: target.learningId,
			approve,
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error ?? "");
		if (!SETTLED_ELSEWHERE.test(message)) {
			return { ok: false, reason: message || "failed" };
		}
	}
	unregisterPendingLearning(target.botId, target.learningId);
	removeNotificationHistoryEntry(entry.id);
	return { ok: true };
}
