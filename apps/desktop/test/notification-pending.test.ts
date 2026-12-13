import { describe, expect, test } from "bun:test";
import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import { mailSendRequests } from "@musepi/client-core/src/lib/notification-requests";
import { registerPendingAsk, unregisterPendingAsk } from "../src/lib/notification-asks";
import { registerGroupSnapshot, unregisterGroupSnapshot } from "../src/lib/notification-groups";
import {
	pendingLearningFor,
	registerPendingLearning,
	unregisterPendingLearning,
} from "../src/lib/notification-learnings";
import { isWaitingEntry } from "../src/lib/notification-pending";
import { registerWorkView, unregisterWorkView } from "../src/lib/notification-works";

/**
 * The Waiting tab is derived, not stored: a note waits exactly while its
 * stamped payload still lives in a registry (or, for approvals, while its
 * row stands). Settling anywhere unregisters the payload and the row drops
 * out of Waiting into All-as-history.
 */

function entry(meta: Record<string, string>): NotificationHistoryEntry {
	return { meta } as unknown as NotificationHistoryEntry;
}

describe("isWaitingEntry", () => {
	test("approvals wait on the stamp alone; plain notes never wait", () => {
		expect(isWaitingEntry(entry({ approvalRequestId: "a1" }))).toBe(true);
		expect(isWaitingEntry(entry({}))).toBe(false);
		expect(isWaitingEntry({} as NotificationHistoryEntry)).toBe(false);
	});

	test("asks, learnings and mail sends wait while their payload is registered", () => {
		registerPendingAsk({ requestId: "ask-1", title: "t" } as never);
		expect(isWaitingEntry(entry({ askRequestId: "ask-1" }))).toBe(true);
		unregisterPendingAsk("ask-1");
		expect(isWaitingEntry(entry({ askRequestId: "ask-1" }))).toBe(false);

		registerPendingLearning({
			botId: "writer",
			learningId: "learn-1",
			action: "create",
			name: "s",
			description: "d",
		});
		expect(pendingLearningFor("writer", "learn-1") === undefined).toBe(false);
		expect(isWaitingEntry(entry({ botId: "writer", learningId: "learn-1" }))).toBe(true);
		unregisterPendingLearning("writer", "learn-1");
		expect(isWaitingEntry(entry({ botId: "writer", learningId: "learn-1" }))).toBe(false);

		mailSendRequests.register({
			requestId: "mail-1",
			accountKind: "user",
			from: "me@x.io",
			to: ["a@x.io"],
			subject: "s",
			text: "t",
			attachmentNames: [],
		});
		expect(isWaitingEntry(entry({ mailSendRequestId: "mail-1" }))).toBe(true);
		mailSendRequests.unregister("mail-1");
		expect(isWaitingEntry(entry({ mailSendRequestId: "mail-1" }))).toBe(false);
	});

	test("works wait only while blocked or abandoned", () => {
		const base = {
			id: "w1",
			fromBotId: "chief",
			toBotId: "writer",
			task: "t",
			createdAt: 1,
			updatedAt: 2,
		};
		registerWorkView({ ...base, status: "running", question: "尺寸？" });
		expect(isWaitingEntry(entry({ workId: "w1" }))).toBe(true);
		registerWorkView({ ...base, status: "running" });
		expect(isWaitingEntry(entry({ workId: "w1" }))).toBe(false);
		registerWorkView({ ...base, status: "done" });
		expect(isWaitingEntry(entry({ workId: "w1" }))).toBe(false);
		registerWorkView({ ...base, status: "abandoned" });
		expect(isWaitingEntry(entry({ workId: "w1" }))).toBe(true);
		unregisterWorkView("w1");
		expect(isWaitingEntry(entry({ workId: "w1" }))).toBe(false);
	});

	test("groups wait while held or their run spent/failed", () => {
		const base = {
			id: "room-1",
			name: "海报组",
			goal: { objective: "做完海报", status: "active" as const },
			goalRun: { status: "working" as const, coordinatorBotId: "chief", turnCount: 1, maxTurns: 20 },
		};
		registerGroupSnapshot(base);
		expect(isWaitingEntry(entry({ groupId: "room-1" }))).toBe(false);
		registerGroupSnapshot({ ...base, hold: true });
		expect(isWaitingEntry(entry({ groupId: "room-1" }))).toBe(true);
		registerGroupSnapshot({ ...base, goalRun: { ...base.goalRun, status: "limit", turnCount: 20 } });
		expect(isWaitingEntry(entry({ groupId: "room-1" }))).toBe(true);
		registerGroupSnapshot({ ...base, goalRun: { ...base.goalRun, status: "done" } });
		expect(isWaitingEntry(entry({ groupId: "room-1" }))).toBe(false);
		unregisterGroupSnapshot("room-1");
		expect(isWaitingEntry(entry({ groupId: "room-1" }))).toBe(false);
	});
});
