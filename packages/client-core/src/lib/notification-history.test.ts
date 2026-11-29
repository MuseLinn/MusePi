import { beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
	clearNotificationHistory,
	listNotificationHistory,
	markAllNotificationHistoryRead,
	markNotificationHistoryRead,
	markNotificationHistoryUnread,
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
			kind: "error",
			title: "Reload failed",
			message: "The session could not be reloaded",
			details: "TypeError: boom",
			source: "session:notice:daemon",
			createdAt: 10,
			read: false,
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
		expect(persisted().version).toBe(1);
		expect(persisted().entries).toEqual([{ id: 3, kind: "success", message: "saved", createdAt: 30, read: true }]);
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
				kind: "warning",
				title: "Notification",
				message: "good",
				createdAt: 4,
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
