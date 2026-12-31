import { t } from "@musepi/client-core/src/i18n/index.js";
import type { ActionToastInput } from "@musepi/client-core/src/lib/action-toast";
import { NOTIFICATION_ORIGINS, type NotificationOrigin } from "@musepi/client-core/src/lib/notification-origin";

/** The agent events that should surface as in-app notices. */
export type SessionNoticeEvent =
	| {
			type: "notice";
			level: "info" | "warning" | "error";
			message: string;
			source?: string;
			/** One-line headline a producer (or the notification tools) supplies. */
			title?: string;
			/** Technical context the card cannot show in full. */
			details?: string;
			/** Stable identity a producer can retract with `notice_dismiss`. */
			key?: string;
			/** WHO raised it, when the producer said. A note the agent publishes
			 *  names itself; omitting it lets the key decide. */
			origin?: string;
			/** Urgency tier, independent of the level. */
			priority?: "critical" | "default" | "passive";
			/** In-app deep link the note offers. */
			url?: string;
			/** Inline buttons the note offers. */
			actions?: { id: string; label: string; url?: string }[];
	  }
	| { type: "notice_dismiss"; key: string }
	| { type: "auto_retry_start"; attempt: number; maxAttempts: number; errorMessage: string }
	| { type: "auto_retry_end"; success: boolean; finalError?: string }
	| { type: "auto_compaction_start"; reason: string }
	| { type: "auto_compaction_end"; aborted: boolean; errorMessage?: string; skipped?: boolean };

/** One toast to show, or a source key whose toast has recovered. */
export type SessionNoticeAction = { toast: ActionToastInput } | { dismiss: string };

const RETRY_KEY = "session:retry";
const COMPACTION_KEY = "session:compaction";

/** Scope a session-owned notice key so two live sessions cannot replace each other. */
export function sessionScopedNoticeKey(base: string, sessionId?: string): string {
	return sessionId ? `${base}:${sessionId}` : base;
}

/**
 * Map one agent event onto the shared toast stack.
 *
 * Retry and compaction are long-lived states, not one-shot messages: every
 * update reuses its source key so the stack shows the latest step instead of
 * piling up "retrying…" rows.
 */
export function sessionNoticeForEvent(
	event: SessionNoticeEvent,
	sessionId?: string,
	/** The sending identity the store resolved for this session (a bot lane
	 *  chat). Stamped on the notice case only: retry/compaction notes are
	 *  session state, not someone speaking. */
	senderMeta?: Readonly<Record<string, string>>,
): SessionNoticeAction | null {
	switch (event.type) {
		case "notice":
			// Internal virtual-device mount inventory (`xd://: mounted N devices`) is
			// operational telemetry, not a user-facing notification; suppress info-level
			// xdev notices so they do not flood the notification center on every session.
			if (event.source === "xdev" && event.level === "info") return null;
			return {
				toast: {
					kind: event.level,
					title: event.title,
					message: event.message,
					details: event.details,
					// A producer-supplied key wins: it is what `notice_dismiss`
					// retracts. Otherwise the source stays the dedupe identity.
					dedupeKey: event.key
						? `notice:${event.key}`
						: sessionScopedNoticeKey(`session:notice:${event.source ?? "daemon"}`, sessionId),
					// Validated, not cast: the event payload crosses a process boundary,
					// so a category this build does not know must fall through to the
					// key's own inference rather than reach the store as an icon-less
					// string.
					origin: NOTIFICATION_ORIGINS.includes(event.origin as NotificationOrigin)
						? (event.origin as NotificationOrigin)
						: undefined,
					priority: event.priority,
					url: event.url,
					actions: event.actions,
					// The store that received this event IS the session's store, so the
					// id needs no new field on the wire — a note can say which
					// conversation raised it, which is what makes "go to chat" possible.
					sessionId,
					meta: senderMeta,
				},
			};
		case "notice_dismiss":
			return { dismiss: `notice:${event.key}` };
		case "auto_retry_start":
			return {
				toast: {
					kind: "info",
					message: t("sessions.retryWithAttemptWithMaxWithReason", {
						attempt: String(event.attempt),
						max: String(event.maxAttempts),
						reason: event.errorMessage,
					}),
					dedupeKey: sessionScopedNoticeKey(RETRY_KEY, sessionId),
					...(sessionId ? { sessionId } : {}),
				},
			};
		case "auto_retry_end":
			if (event.success) return { dismiss: sessionScopedNoticeKey(RETRY_KEY, sessionId) };
			return {
				toast: {
					kind: "error",
					message: event.finalError ?? t("sessions.retryFailed"),
					dedupeKey: sessionScopedNoticeKey(RETRY_KEY, sessionId),
					...(sessionId ? { sessionId } : {}),
				},
			};
		case "auto_compaction_start":
			return {
				toast: {
					kind: "info",
					message: t("sessions.compactingContextWithReason", { reason: event.reason }),
					dedupeKey: sessionScopedNoticeKey(COMPACTION_KEY, sessionId),
					...(sessionId ? { sessionId } : {}),
				},
			};
		case "auto_compaction_end":
			if (event.skipped) return { dismiss: sessionScopedNoticeKey(COMPACTION_KEY, sessionId) };
			if (event.aborted) {
				return {
					toast: {
						kind: "info",
						message: t("sessions.compactionAborted"),
						dedupeKey: sessionScopedNoticeKey(COMPACTION_KEY, sessionId),
						...(sessionId ? { sessionId } : {}),
					},
				};
			}
			if (event.errorMessage) {
				return {
					toast: {
						kind: "error",
						message: t("sessions.compactionFailedWithReason", { reason: event.errorMessage }),
						dedupeKey: sessionScopedNoticeKey(COMPACTION_KEY, sessionId),
						...(sessionId ? { sessionId } : {}),
					},
				};
			}
			return {
				toast: {
					kind: "info",
					message: t("sessions.contextCompacted"),
					dedupeKey: sessionScopedNoticeKey(COMPACTION_KEY, sessionId),
					...(sessionId ? { sessionId } : {}),
				},
			};
		default:
			return null;
	}
}
