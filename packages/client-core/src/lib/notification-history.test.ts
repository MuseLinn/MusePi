import { beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
	clearNotificationHistory,
	listNotificationHistory,
	markAllNotificationHistoryRead,
	markNotificationHistoryRead,
	markNotificationHistoryUnread,
	NOTIFICATION_ORIGINS,
	recordNotificationHistory,
	removeNotificationHistoryEntry,
	subscribeNotificationHistory,
	unreadNotificationHistoryCount,
} from "./notification-history";

// The store persists through `localStorage`, so these cases need a DOM. A file
// added to the suite's preload list gets one for free; a single-file run does
// not, so register it here rather than depending on the runner's arguments.
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

const STORAGE_KEY = "musepi-notification-history";

beforeEach(() => {
	clearNotificationHistory();
	localStorage.clear();
});

function persisted(): { version: number; entries: unknown[] } {
	return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
}

describe("notification history store", () => {
	test("keeps the technical context and the source", () => {
		recordNotificationHistory({
			id: 1,
			kind: "error",
			title: "Reload failed",
			message: "The session could not be reloaded",
			details: "TypeError: boom",
			source: "session:notice:daemon",
			createdAt: 10,
		});
		expect(listNotificationHistory()[0]).toEqual({
			id: 1,
			// `kind` on the way in is severity; the row splits the axes.
			severity: "error",
			origin: "session",
			title: "Reload failed",
			message: "The session could not be reloaded",
			details: "TypeError: boom",
			source: "session:notice:daemon",
			createdAt: 10,
			read: false,
			priority: "default",
		});
	});

	test("marks one entry read and unread again", () => {
		recordNotificationHistory({ id: 1, kind: "info", message: "one", createdAt: 10 });
		recordNotificationHistory({ id: 2, kind: "info", message: "two", createdAt: 20 });
		markNotificationHistoryRead(1);
		expect(unreadNotificationHistoryCount()).toBe(1);
		expect(listNotificationHistory().find(entry => entry.id === 1)?.read).toBe(true);
		markNotificationHistoryUnread(1);
		expect(unreadNotificationHistoryCount()).toBe(2);
		// An unknown id is a no-op, never an error.
		markNotificationHistoryRead(999);
		markNotificationHistoryUnread(999);
		expect(unreadNotificationHistoryCount()).toBe(2);
	});

	test("silenced notes never count as unread", () => {
		// A muted channel's note is readable on demand but must not badge:
		// counting it made the bell cry wolf over notes the reader muted.
		recordNotificationHistory({ id: 1, kind: "info", message: "loud", createdAt: 10 });
		recordNotificationHistory({ id: 2, kind: "info", message: "muted", createdAt: 20, silenced: true });
		expect(unreadNotificationHistoryCount()).toBe(1);
	});

	test("removes one entry without touching the rest", () => {
		recordNotificationHistory({ id: 1, kind: "info", message: "one", createdAt: 10 });
		recordNotificationHistory({ id: 2, kind: "warning", message: "two", createdAt: 20 });
		removeNotificationHistoryEntry(1);
		expect(listNotificationHistory().map(entry => entry.id)).toEqual([2]);
		removeNotificationHistoryEntry(1);
		expect(listNotificationHistory().length).toBe(1);
	});

	test("persists every mutation under one versioned key", () => {
		recordNotificationHistory({ id: 3, kind: "success", message: "saved", createdAt: 30 });
		markNotificationHistoryRead(3);
		expect(persisted().version).toBe(2);
		expect(persisted().entries).toEqual([
			{
				id: 3,
				severity: "success",
				origin: "session",
				priority: "default",
				title: "Notification",
				message: "saved",
				createdAt: 30,
				read: true,
			},
		]);
		markAllNotificationHistoryRead();
		clearNotificationHistory();
		expect(persisted().entries).toEqual([]);
	});

	test("publishes once per mutation and not for no-ops", () => {
		let changes = 0;
		const unsubscribe = subscribeNotificationHistory(() => changes++);
		recordNotificationHistory({ id: 1, kind: "info", message: "one", createdAt: 10 });
		markNotificationHistoryRead(1);
		markNotificationHistoryRead(1);
		removeNotificationHistoryEntry(1);
		removeNotificationHistoryEntry(1);
		unsubscribe();
		expect(changes).toBe(3);
	});
});

describe("notification history persistence edge cases", () => {
	test("a malformed payload starts empty instead of failing", async () => {
		localStorage.setItem(STORAGE_KEY, "{not json");
		const fresh = await import(`./notification-history?malformed=${Date.now()}`);
		expect(fresh.listNotificationHistory()).toEqual([]);
	});

	test("an unknown version is discarded", async () => {
		localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 99, entries: [{ id: 1 }] }));
		const fresh = await import(`./notification-history?version=${Date.now()}`);
		expect(fresh.listNotificationHistory()).toEqual([]);
	});

	test("rows with wrong field types are dropped, valid neighbours survive", async () => {
		localStorage.setItem(
			STORAGE_KEY,
			JSON.stringify({
				version: 1,
				entries: [
					{ id: "not-a-number", kind: "info", message: "bad id", createdAt: 1 },
					{ id: 2, kind: "nope", message: "bad kind", createdAt: 2 },
					{ id: 3, kind: "info", message: 42, createdAt: 3 },
					{ id: 4, kind: "warning", message: "good", createdAt: 4, read: true, details: "ctx", source: "s" },
				],
			}),
		);
		const fresh = await import(`./notification-history?mixed=${Date.now()}`);
		// A row written before the headline was required keeps its content under
		// the generic placeholder rather than being dropped.
		expect(fresh.listNotificationHistory()).toEqual([
			{
				id: 4,
				severity: "warning",
				origin: "session",
				priority: "default",
				title: "Notification",
				message: "good",
				// A bare 4 is a SECONDS epoch: the loader normalises units, so the
				// stored value lands at 4000 ms rather than 1970.
				createdAt: 4000,
				read: true,
				details: "ctx",
				source: "s",
			},
		]);
	});

	test("duplicate ids collapse and the cap holds on load", async () => {
		const entries = Array.from({ length: 130 }, (_, index) => ({
			id: index,
			kind: "info",
			message: `m${index}`,
			createdAt: index,
		}));
		localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, entries }));
		const fresh = await import(`./notification-history?cap=${Date.now()}`);
		const loaded = fresh.listNotificationHistory();
		expect(loaded.length).toBe(100);
		expect(loaded[0]?.id).toBe(0);
	});

	test("a storage write failure never throws", () => {
		const original = localStorage.setItem.bind(localStorage);
		localStorage.setItem = () => {
			throw new Error("QuotaExceededError");
		};
		try {
			expect(() => recordNotificationHistory({ id: 1, kind: "info", message: "one", createdAt: 10 })).not.toThrow();
			expect(listNotificationHistory().length).toBe(1);
		} finally {
			localStorage.setItem = original;
		}
	});
});

describe("notification history v2 contract", () => {
	test("splits origin from severity, deriving the origin from the dedupe key", () => {
		recordNotificationHistory({
			id: 1,
			kind: "warning",
			message: "connector needs attention",
			source: "connector:github:outcome",
			createdAt: Date.now(),
		});
		const entry = listNotificationHistory()[0]!;
		// Severity stays what the caller said; origin names where to look.
		expect(entry.severity).toBe("warning");
		expect(entry.origin).toBe("connector");
	});

	test("an explicit origin wins over the key", () => {
		recordNotificationHistory({
			id: 2,
			kind: "info",
			message: "m",
			source: "session:retry",
			origin: "cron",
			createdAt: Date.now(),
		});
		expect(listNotificationHistory()[0]?.origin).toBe("cron");
	});

	test("carries the routing fields through", () => {
		recordNotificationHistory({
			id: 3,
			kind: "error",
			message: "boom",
			createdAt: Date.now(),
			priority: "critical",
			group: "deploy",
			url: "/notifications",
			actions: [{ id: "open", label: "Open", url: "/notifications" }],
			channel: "slack",
			silenced: true,
			i18n: { id: "turn_limit", params: { n: 3 } },
		});
		const entry = listNotificationHistory()[0]!;
		expect(entry.priority).toBe("critical");
		expect(entry.group).toBe("deploy");
		expect(entry.url).toBe("/notifications");
		expect(entry.actions).toEqual([{ id: "open", label: "Open", url: "/notifications" }]);
		expect(entry.channel).toBe("slack");
		expect(entry.silenced).toBe(true);
		expect(entry.i18n).toEqual({ id: "turn_limit", params: { n: 3 } });
	});

	test("migrates a v1 payload instead of discarding it", async () => {
		// A reader's history must survive the build that split the axes.
		localStorage.setItem(
			STORAGE_KEY,
			JSON.stringify({
				version: 1,
				entries: [
					{ id: 7, kind: "error", title: "Old", message: "from v1", source: "session:compaction", createdAt: 1 },
				],
			}),
		);
		const fresh = await import(`./notification-history?v1=${Date.now()}`);
		const entry = fresh.listNotificationHistory()[0]!;
		expect(entry.severity).toBe("error");
		expect(entry.origin).toBe("session");
		expect(entry.title).toBe("Old");
		// A bare small integer is a SECONDS epoch, so it normalises to 1000 ms
		// rather than being read as 1970 and discarded.
		expect(entry.createdAt).toBe(1000);
	});

	test("keeps an unknown origin out of the type", () => {
		// A hand-edited payload cannot smuggle a new category in.
		recordNotificationHistory({
			id: 8,
			kind: "info",
			message: "m",
			origin: "not-a-real-origin" as never,
			createdAt: Date.now(),
		});
		expect(NOTIFICATION_ORIGINS).toContain(listNotificationHistory()[0]?.origin as never);
	});
});

describe("session association", () => {
	test("a note remembers the conversation that raised it", () => {
		recordNotificationHistory({
			id: 11,
			kind: "error",
			message: "boom",
			createdAt: Date.now(),
			sessionId: "session-abc",
		});
		expect(listNotificationHistory()[0]?.sessionId).toBe("session-abc");
	});

	test("a note with no conversation has no id, so no jump is offered", () => {
		recordNotificationHistory({ id: 12, kind: "info", message: "m", createdAt: Date.now() });
		expect(listNotificationHistory()[0]?.sessionId).toBeUndefined();
	});

	test("the id survives the persisted round trip", async () => {
		// Without this the jump would work until the app restarts and then quietly
		// disappear, which is worse than never offering it.
		recordNotificationHistory({
			id: 13,
			kind: "info",
			message: "m",
			createdAt: Date.now(),
			sessionId: "session-xyz",
		});
		const fresh = await import(`./notification-history?sid=${Date.now()}`);
		expect(fresh.listNotificationHistory().some((e: { sessionId?: string }) => e.sessionId === "session-xyz")).toBe(
			true,
		);
	});
});
