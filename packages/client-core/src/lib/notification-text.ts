import { t } from "@musepi/client-core/src/i18n/index.js";
import { stripMarkdown } from "@musepi/client-core/src/lib/notification-format";
import type { NotificationHistoryEntry, NotificationOrigin } from "@musepi/client-core/src/lib/notification-history";
import type { IconName } from "@musepi/client-ui-primitives";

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
 * Display vocabulary for the two axes, in one place so the sheet, the live card
 * and the inbox cannot disagree about what a note is.
 *
 * Severity names how much attention a note needs; origin names where to look
 * for its cause. A surface shows both — the glyph is tinted by severity, the
 * detail names the origin — because either alone answers only half the
 * question a reader has ("is this urgent?" and "what raised it?").
 */

const SEVERITY_LABEL: Record<NotificationHistoryEntry["severity"], () => string> = {
	info: () => t("shell.notificationKindInfo"),
	success: () => t("shell.notificationKindSuccess"),
	warning: () => t("shell.notificationKindWarning"),
	error: () => t("shell.notificationKindError"),
};

const ORIGIN_LABEL: Record<NotificationOrigin, () => string> = {
	session: () => t("shell.notificationOriginSession"),
	agent: () => t("shell.notificationOriginAgent"),
	cron: () => t("shell.notificationOriginCron"),
	hook: () => t("shell.notificationOriginHook"),
	task: () => t("shell.notificationOriginTask"),
	approval: () => t("shell.notificationOriginApproval"),
	connector: () => t("shell.notificationOriginConnector"),
	artifact: () => t("shell.notificationOriginArtifact"),
	file: () => t("shell.notificationOriginFile"),
	voice: () => t("shell.notificationOriginVoice"),
	app: () => t("shell.notificationOriginApp"),
	update: () => t("shell.notificationOriginUpdate"),
};

/** The reader-facing name of a severity. */
export function severityLabel(severity: NotificationHistoryEntry["severity"]): string {
	return (SEVERITY_LABEL[severity] ?? SEVERITY_LABEL.info)();
}

/** The reader-facing name of an origin. */
export function originLabel(origin: NotificationOrigin): string {
	return (ORIGIN_LABEL[origin] ?? ORIGIN_LABEL.session)();
}

/** An origin's leading glyph, from the icon set the app already ships. */
export function originIcon(origin: NotificationOrigin): IconName {
	switch (origin) {
		case "cron":
			return "timer";
		case "hook":
			return "plug-2";
		case "task":
			return "list-check-2";
		case "approval":
			return "shield-check";
		case "connector":
			return "plug";
		case "artifact":
			return "file-text";
		case "file":
			return "file-text";
		case "voice":
			return "mic";
		case "update":
			return "download";
		case "app":
			return "apps-2-ai";
		case "agent":
			return "robot";
		default:
			return "notification-3";
	}
}

/** How much of a body the one-line preview shows. A routine's answer can be a
 *  whole report; the row is a line, and the detail renders the original in
 *  full, so the excerpt is capped here rather than by clipping a long text node. */
const PREVIEW_MAX = 240;

/** The one-line preview of a body: Markdown stripped, whitespace collapsed,
 *  capped. */
export function notificationPreview(message: string): string {
	const flat = stripMarkdown(message);
	if (flat.length <= PREVIEW_MAX) return flat;
	return `${flat.slice(0, PREVIEW_MAX).trimEnd()}…`;
}
