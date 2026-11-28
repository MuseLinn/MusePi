import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";

export type NotificationDayGroup = "today" | "yesterday" | "week" | "earlier";

/** Monday index, so a Sunday sits at the end of the week like the task center's calendar. */
function mondayIndex(date: Date): number {
	return (date.getDay() + 6) % 7;
}

/**
 * Which day bucket an entry falls into.
 *
 * Buckets are calendar-relative, not elapsed-time: 00:05 today is "today" even
 * though it is four minutes ago, and 23:55 yesterday is "yesterday" even though
 * it is two minutes old. "This week" starts at the most recent Monday and stops
 * at yesterday, so the three buckets never overlap.
 */
export function notificationDayGroup(createdAt: number, now: number): NotificationDayGroup {
	const created = new Date(createdAt);
	const current = new Date(now);
	if (Number.isNaN(created.getTime())) return "earlier";
	const startOfToday = new Date(current.getFullYear(), current.getMonth(), current.getDate()).getTime();
	if (createdAt >= startOfToday) return "today";
	const startOfYesterday = startOfToday - 86_400_000;
	if (createdAt >= startOfYesterday) return "yesterday";
	// Monday of the current week, counted back from today (not yesterday: on a
	// Monday that would name the Sunday before it, and yesterday's bucket has
	// already claimed that day).
	const startOfWeek = startOfToday - mondayIndex(current) * 86_400_000;
	if (createdAt >= startOfWeek) return "week";
	return "earlier";
}

/** Entries newest first, bucketed in display order. Empty buckets are omitted. */
export function groupNotificationHistory(
	entries: readonly NotificationHistoryEntry[],
	now: number,
): ReadonlyArray<{ group: NotificationDayGroup; entries: NotificationHistoryEntry[] }> {
	const order: readonly NotificationDayGroup[] = ["today", "yesterday", "week", "earlier"];
	const buckets = new Map<NotificationDayGroup, NotificationHistoryEntry[]>();
	for (const entry of entries) {
		const group = notificationDayGroup(entry.createdAt, now);
		const bucket = buckets.get(group);
		if (bucket) bucket.push(entry);
		else buckets.set(group, [entry]);
	}
	return order.flatMap(group => {
		const bucket = buckets.get(group);
		return bucket ? [{ group, entries: bucket }] : [];
	});
}
