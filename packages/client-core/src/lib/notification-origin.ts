/**
 * A notification's identity: WHO raised it. Severity is a separate axis
 * (`NotificationSeverity`) because the two answer different questions — the
 * origin says where to look for the cause, the severity says whether it can
 * wait.
 *
 * This is deliberately not the reference centre's `kind`: there, one field
 * carries the origin (`cron`, `hook`, `agent`, …) and urgency is a separate
 * `priority`. Merging them here would force "a warning from a connector" to
 * choose which half of itself to lose.
 */
export const NOTIFICATION_ORIGINS = [
	"session",
	"agent",
	"cron",
	"hook",
	"task",
	"approval",
	"connector",
	"artifact",
	"file",
	"voice",
	"app",
	"update",
] as const;

export type NotificationOrigin = (typeof NOTIFICATION_ORIGINS)[number];

/** How much attention a note is owed, independent of where it came from. */
export const NOTIFICATION_SEVERITIES = ["info", "success", "warning", "error"] as const;

export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

const ORIGIN_SET: ReadonlySet<string> = new Set(NOTIFICATION_ORIGINS);
const SEVERITY_SET: ReadonlySet<string> = new Set(NOTIFICATION_SEVERITIES);

export function isNotificationOrigin(value: unknown): value is NotificationOrigin {
	return typeof value === "string" && ORIGIN_SET.has(value);
}

export function isNotificationSeverity(value: unknown): value is NotificationSeverity {
	return typeof value === "string" && SEVERITY_SET.has(value);
}

/**
 * Recover the origin from the dedupe prefix every producer already writes.
 *
 * Most call sites never passed an origin, but their keys already carry it
 * (`session:retry`, `connector:<id>:outcome`). Reading the prefix is what lets
 * one migration cover them instead of editing every call site and still
 * missing the ones that pass no key at all.
 *
 * A prefix that names an INTERNAL channel is not an origin. `pet:` is the
 * companion's file-upload dedupe key; the note it raises is an ordinary
 * app-level failure, and the companion shows its own activity cards in its own
 * window — surfacing "desktop pet" as a notification source would invent a
 * category no reader asked a question about.
 *
 * A key that carries no origin (`message:<body>`, a bare session id, a caller's
 * own opaque tag) falls back to `session`: a note the app raises about its own
 * work is raised from a session, and saying so is more useful than a category
 * that means "unknown".
 */
export function originFromKey(key: string | undefined, fallback: NotificationOrigin = "session"): NotificationOrigin {
	if (!key) return fallback;
	const head = key.split(":", 1)[0]?.trim().toLowerCase();
	if (!head) return fallback;
	if (ORIGIN_SET.has(head)) return head as NotificationOrigin;
	// Prefixes that name a feature rather than an origin still belong to one.
	switch (head) {
		case "notice":
		case "notify":
		case "notification":
			return "app";
		case "capability-center":
		case "extensions":
		case "plugin":
			return "app";
		case "dictation":
		case "voice":
			return "voice";
		// `pet:` keys the companion's own upload failure, not a notification
		// source; the companion has its own bubble window for its activity.
		case "pet":
			return "app";
		case "archive":
			return "session";
		case "mcp":
			return "connector";
		default:
			return fallback;
	}
}
