import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";

/** Minute-aligned relative time, in the active locale. */
export function notificationRelativeTime(createdAt: number, now: number, locale: string): string {
	const minutes = Math.max(0, Math.floor((now - createdAt) / 60_000));
	const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	if (minutes < 1) return formatter.format(0, "second");
	if (minutes < 60) return formatter.format(-minutes, "minute");
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return formatter.format(-hours, "hour");
	return formatter.format(-Math.floor(hours / 24), "day");
}

/** Filter rows by a case-insensitive substring of title, message or details. */
export function filterNotificationHistory(
	entries: readonly NotificationHistoryEntry[],
	query: string,
): readonly NotificationHistoryEntry[] {
	const needle = query.trim().toLowerCase();
	if (!needle) return entries;
	return entries.filter(entry =>
		`${entry.title ?? ""}\n${entry.message}\n${entry.details ?? ""}`.toLowerCase().includes(needle),
	);
}

/** `2026-11-29 12:45:08` — a fixed, sortable stamp for the detail meta row. */
export function fullNotificationStamp(createdAt: number, locale: string): string {
	const date = new Date(createdAt);
	if (Number.isNaN(date.getTime())) return "";
	return new Intl.DateTimeFormat(locale, {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hour12: false,
	}).format(date);
}

/**
 * A note rendered as a prompt the reader can hand to an agent.
 *
 * Everything the reader can see is in it — the headline, the body, the
 * technical details and the source — because the chat the note lands in has no
 * access to the bell it came from.
 */
export function notificationPrompt(entry: {
	kind: string;
	title?: string;
	message: string;
	details?: string;
	source?: string;
	createdAt: number;
}): string {
	const when = new Date(entry.createdAt);
	const lines = [
		"```notification",
		`- Title: ${entry.title || entry.kind}`,
		`- Kind: ${entry.kind}`,
		`- Time: ${Number.isNaN(when.getTime()) ? "unknown" : when.toISOString()}`,
		...(entry.source ? [`- Source: ${entry.source}`] : []),
		"",
		entry.message,
		...(entry.details ? ["", entry.details] : []),
		"```",
		"",
		"请查看并提出解决此问题的后续步骤。",
	];
	return lines.join("\n");
}
