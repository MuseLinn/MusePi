import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import { type MailConnectRequest, mailConnectRequests } from "@musepi/client-core/src/lib/notification-requests";

/**
 * Connecting a mailbox from a notification surface (the centre's detail
 * panel) — the twin of the chat card the bot parked on `mail_connect`.
 * The identity rides on the note (`mailConnectRequestId` in meta); the
 * account write itself happens daemon-side (`mail.connectOAuth` /
 * `mail.connectPassword`), and settling wakes the parked bot tool over
 * `mail.connectResolve`. Passwords travel renderer → daemon RPC only.
 */

export type NotificationMailConnectAction =
	| { type: "begin" }
	| { type: "finish"; kind: "user" | "bot" }
	| { type: "password"; kind: "user" | "bot"; address: string; password: string; smtpPassword?: string }
	| { type: "cancel" };

type NotificationMailConnectDecision = { ok: true } | { ok: false; reason: string };

export type NotificationMailConnectHandler = (
	entry: NotificationHistoryEntry,
	action: NotificationMailConnectAction,
) => Promise<NotificationMailConnectDecision>;

/** The parked connect a note names, or null when it is not a live
 *  mail-connect note with its payload still on record. */
export function mailConnectOf(entry: NotificationHistoryEntry): (MailConnectRequest & { sessionId?: string }) | null {
	const requestId = entry.meta?.mailConnectRequestId;
	if (!requestId) return null;
	return mailConnectRequests.forKey(requestId) ?? null;
}
