import type { RpcClient } from "@musepi/client-core";
import {
	type NotificationHistoryEntry,
	removeNotificationHistoryEntry,
} from "@musepi/client-core/src/lib/notification-history";
import { type MailConnectRequest, mailConnectRequests } from "@musepi/client-core/src/lib/notification-requests";
import { openExternalUrl } from "../../../lib/electron";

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

export type NotificationMailConnectDecision = { ok: true } | { ok: false; reason: string };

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

/** Settled elsewhere reads the same as settled here: the daemon refuses an
 *  unknown request id, which means the connect already settled (chat card,
 *  timeout) and the row's work is done. */
const SETTLED_ELSEWHERE = /unknown/i;

export async function actOnNotificationMailConnect(
	rpc: RpcClient | null | undefined,
	entry: NotificationHistoryEntry,
	action: NotificationMailConnectAction,
): Promise<NotificationMailConnectDecision> {
	const target = mailConnectOf(entry);
	if (!rpc || !target) return { ok: false, reason: "unavailable" };
	try {
		if (action.type === "begin") {
			const begun = await rpc.request<{ flowId: string; authUrl: string }>("mail.oauthBegin", {
				provider: target.provider ?? "google",
				...(target.clientId ? { clientId: target.clientId } : {}),
			});
			await openExternalUrl(begun.authUrl).catch(() => {});
			mailConnectRequests.register({ ...target, flowId: begun.flowId });
			return { ok: true };
		}
		if (action.type === "finish") {
			if (!target.flowId) return { ok: false, reason: "waiting" };
			const result = await rpc.request<{ status: string; address?: string; error?: string }>("mail.oauthResult", {
				flowId: target.flowId,
			});
			if (result.status === "pending") return { ok: false, reason: "waiting" };
			if (result.status === "error") return { ok: false, reason: result.error ?? "sign-in failed" };
			const view = await rpc.request<{ id: string; address: string }>("mail.connectOAuth", {
				flowId: target.flowId,
				kind: action.kind,
			});
			await rpc.request("mail.connectResolve", {
				requestId: target.requestId,
				status: "connected",
				accountId: view.id,
				address: view.address,
				...(target.sessionId ? { sessionId: target.sessionId } : {}),
			});
		} else if (action.type === "password") {
			await rpc.request("mail.connectPassword", {
				requestId: target.requestId,
				kind: action.kind,
				address: action.address,
				password: action.password,
				...(action.smtpPassword ? { smtpPassword: action.smtpPassword } : {}),
				...(target.sessionId ? { sessionId: target.sessionId } : {}),
			});
		} else {
			await rpc.request("mail.connectResolve", {
				requestId: target.requestId,
				status: "cancelled",
				...(target.sessionId ? { sessionId: target.sessionId } : {}),
			});
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error ?? "");
		if (!SETTLED_ELSEWHERE.test(message)) {
			return { ok: false, reason: message || "failed" };
		}
	}
	mailConnectRequests.unregister(target.requestId);
	removeNotificationHistoryEntry(entry.id);
	return { ok: true };
}
