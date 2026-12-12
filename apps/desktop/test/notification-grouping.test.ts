import { describe, expect, test } from "bun:test";
import {
	filterNotificationHistory,
	fullNotificationStamp,
	notificationRelativeTime,
} from "@musepi/client-core/src/lib/notification-text";
import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import { groupNotificationHistory, notificationDayGroup } from "../src/lib/notification-grouping";

/** A Wednesday, so "this week" has days before it inside the same week. */
const NOW = new Date(2026, 10, 25, 15, 0, 0).getTime();
const DAY = 86_400_000;

function at(offsetDays: number, hour = 12): number {
	return new Date(2026, 10, 25 + offsetDays, hour, 0, 0).getTime();
}

function entry(
	id: number,
	createdAt: number,
	overrides: Partial<NotificationHistoryEntry> = {},
): NotificationHistoryEntry {
	return { id, kind: "info", message: `message ${id}`, createdAt, read: false, ...overrides };
}

describe("notificationDayGroup", () => {
	test("today starts at midnight, not 24 hours ago", () => {
		expect(notificationDayGroup(at(0, 0), NOW)).toBe("today");
		expect(notificationDayGroup(at(-1, 23), NOW)).toBe("yesterday");
	});

	test("yesterday is the previous calendar day only", () => {
		expect(notificationDayGroup(at(-1, 0), NOW)).toBe("yesterday");
		expect(notificationDayGroup(at(-2, 12), NOW)).toBe("week");
	});

	test("this week runs from Monday, so Sunday is not 'this week'", () => {
		// 2026-11-25 is a Wednesday: Monday is the 23rd.
		expect(notificationDayGroup(at(-2, 12), NOW)).toBe("week");
		expect(notificationDayGroup(at(-3, 12), NOW)).toBe("earlier");
	});

	test("an unparseable timestamp falls into the oldest bucket", () => {
		expect(notificationDayGroup(Number.NaN, NOW)).toBe("earlier");
	});
});

describe("groupNotificationHistory", () => {
	test("buckets in display order and omits empty groups", () => {
		const groups = groupNotificationHistory([entry(1, at(0)), entry(2, at(-1)), entry(3, at(-20))], NOW);
		expect(groups.map(group => group.group)).toEqual(["today", "yesterday", "earlier"]);
		expect(groups.flatMap(group => group.entries.map(row => row.id))).toEqual([1, 2, 3]);
	});

	test("keeps input order inside a bucket", () => {
		const groups = groupNotificationHistory([entry(9, at(0, 14)), entry(8, at(0, 9))], NOW);
		expect(groups[0]?.entries.map(row => row.id)).toEqual([9, 8]);
	});
});

describe("filterNotificationHistory", () => {
	test("matches title, message and details, case-insensitively", () => {
		const rows = [
			entry(1, NOW, { title: "Compaction" }),
			entry(2, NOW, { message: "Retry failed" }),
			entry(3, NOW, { details: "CONTEXT window exceeded" }),
		];
		expect(filterNotificationHistory(rows, "compact").map(row => row.id)).toEqual([1]);
		expect(filterNotificationHistory(rows, "retry").map(row => row.id)).toEqual([2]);
		expect(filterNotificationHistory(rows, "context").map(row => row.id)).toEqual([3]);
	});

	test("an empty or whitespace query returns every row", () => {
		const rows = [entry(1, NOW), entry(2, NOW)];
		expect(filterNotificationHistory(rows, "")).toBe(rows);
		expect(filterNotificationHistory(rows, "   ")).toBe(rows);
	});
});

describe("notificationRelativeTime", () => {
	test("reads in minutes, hours and days", () => {
		expect(notificationRelativeTime(NOW - 30_000, NOW, "en-US")).toBe("now");
		expect(notificationRelativeTime(NOW - 5 * 60_000, NOW, "en-US")).toBe("5 minutes ago");
		expect(notificationRelativeTime(NOW - 3 * 3_600_000, NOW, "en-US")).toBe("3 hours ago");
		expect(notificationRelativeTime(NOW - 2 * DAY, NOW, "en-US")).toBe("2 days ago");
	});
});

describe("fullNotificationStamp", () => {
	test("prints a fixed 24-hour stamp and tolerates a bad timestamp", () => {
		expect(fullNotificationStamp(new Date(2026, 10, 29, 12, 45, 8).getTime(), "en-US")).toContain("12:45:08");
		expect(fullNotificationStamp(Number.NaN, "en-US")).toBe("");
	});
});
