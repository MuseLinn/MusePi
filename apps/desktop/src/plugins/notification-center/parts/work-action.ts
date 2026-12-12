import type { RpcClient } from "@musepi/client-core";
import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import { type IslandWorkView, workViewFor } from "../../../lib/notification-works";

/**
 * Acting on a delegation from a notification surface (the centre's detail
 * panel) — the twin of the island works pod's closing moves. The identity
 * rides on the note (`workId` in meta, stamped by the team watcher) and
 * every action goes over the same `bot.works*` RPCs the island pod uses:
 * cancel/resume/abandon settle the work, nudge carries the person's answer
 * to a blocked worker's question into the delegator's session. Unlike a
 * learning decision the row STAYS: a cancelled work's note is the record
 * that it ended, and the watcher will raise its own terminal note beside
 * it only for done/failed/abandoned — cancelling here dispatches nothing.
 */

export type NotificationWorkAction =
	| { type: "cancel" }
	| { type: "resume" }
	| { type: "abandon" }
	| { type: "nudge"; text: string };

export type NotificationWorkDecision = { ok: true } | { ok: false; reason: string };

export type NotificationWorkHandler = (
	entry: NotificationHistoryEntry,
	action: NotificationWorkAction,
) => Promise<NotificationWorkDecision>;

/** The live work a note names, or null when the note is not a work note
 *  with its payload still on record. */
export function workOf(entry: NotificationHistoryEntry): IslandWorkView | null {
	const workId = entry.meta?.workId;
	if (!workId) return null;
	return workViewFor(workId) ?? null;
}

/** Settled/unknown elsewhere reads as done here (same mapping as the
 *  approval/ask twins): the daemon refuses a work id it no longer holds,
 *  which means the record moved on without this surface. */
const SETTLED_ELSEWHERE = /unknown|not found/i;

const METHOD: Record<NotificationWorkAction["type"], string> = {
	cancel: "bot.workCancel",
	resume: "bot.workResume",
	abandon: "bot.workAbandon",
	nudge: "bot.workNudge",
};

export async function actOnNotificationWork(
	rpc: RpcClient | null | undefined,
	entry: NotificationHistoryEntry,
	action: NotificationWorkAction,
): Promise<NotificationWorkDecision> {
	const target = workOf(entry);
	if (!rpc || !target) return { ok: false, reason: "unavailable" };
	try {
		await rpc.request(METHOD[action.type], {
			workId: target.id,
			...(action.type === "nudge" ? { text: action.text } : {}),
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error ?? "");
		if (!SETTLED_ELSEWHERE.test(message)) {
			return { ok: false, reason: message || "failed" };
		}
	}
	return { ok: true };
}
