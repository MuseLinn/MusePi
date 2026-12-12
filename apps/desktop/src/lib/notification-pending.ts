import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import {
	computerHandoffs,
	connectorRequests,
	mailSendRequests,
	mcpAuthRequests,
	secretRequests,
} from "@musepi/client-core/src/lib/notification-requests";
import { pendingAskFor } from "./notification-asks";
import { groupSnapshotFor } from "./notification-groups";
import { pendingLearningFor } from "./notification-learnings";
import { workViewFor } from "./notification-works";

/**
 * Is this history entry still waiting on the person? The centre's Waiting
 * tab is a derived view, not a stored flag: every actionable kind stamps
 * its identity into `meta` at raise time and mirrors a live payload into a
 * registry, so "waiting" = the stamp names something still on record.
 * Settling anywhere (chat card, island, centre, timeout) unregisters the
 * payload and the row drops out of Waiting while staying in All as history.
 *
 * Approvals keep their original semantics (the row leaves on decision, so
 * the stamp alone is the liveness signal). Works rows persist as records,
 * so liveness reads the work's current status: blocked on a question or
 * abandoned waits; settled works are history.
 */
export function isWaitingEntry(entry: NotificationHistoryEntry): boolean {
	const meta = entry.meta;
	if (!meta) return false;
	if (meta.approvalRequestId) return true;
	if (meta.askRequestId) return pendingAskFor(meta.askRequestId) !== undefined;
	if (meta.learningId && meta.botId) return pendingLearningFor(meta.botId, meta.learningId) !== undefined;
	if (meta.mailSendRequestId) return mailSendRequests.forKey(meta.mailSendRequestId) !== undefined;
	if (meta.mcpAuthRequestId) return mcpAuthRequests.forKey(meta.mcpAuthRequestId) !== undefined;
	if (meta.secretRequestId) return secretRequests.forKey(meta.secretRequestId) !== undefined;
	if (meta.connectorRequestId) return connectorRequests.forKey(meta.connectorRequestId) !== undefined;
	if (meta.computerHandoffRequestId) return computerHandoffs.forKey(meta.computerHandoffRequestId) !== undefined;
	if (meta.workId) {
		const work = workViewFor(meta.workId);
		if (!work) return false;
		if (work.status === "abandoned") return true;
		return work.status === "running" && Boolean(work.question) && !work.questionAnswer;
	}
	if (meta.groupId) {
		const group = groupSnapshotFor(meta.groupId);
		if (!group) return false;
		if (group.hold === true) return true;
		const run = group.goalRun?.status;
		return run === "limit" || run === "failed";
	}
	return false;
}
