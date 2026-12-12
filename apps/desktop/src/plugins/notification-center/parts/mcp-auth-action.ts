import type { RpcClient } from "@musepi/client-core";
import {
	type NotificationHistoryEntry,
	removeNotificationHistoryEntry,
} from "@musepi/client-core/src/lib/notification-history";
import { type McpAuthRequest, mcpAuthRequests } from "@musepi/client-core/src/lib/notification-requests";
import { openExternalUrl } from "../../../lib/electron";

/**
 * Acting on a parked MCP browser grant from a notification surface (the
 * centre's detail panel) — the twin of the chat card's buttons. The
 * identity rides on the note (`mcpAuthRequestId` in meta, stamped when the
 * daemon pushed the request); authorize opens the server's grant page in
 * the browser (the same `openExternalUrl` the card uses), cancel abandons
 * the flow over `mcp.oauth.cancel` and drops the row, exactly as a landed
 * approval decision does.
 */

export type NotificationMcpAuthAction = { type: "authorize" } | { type: "cancel" };

export type NotificationMcpAuthDecision = { ok: true } | { ok: false; reason: string };

export type NotificationMcpAuthHandler = (
	entry: NotificationHistoryEntry,
	action: NotificationMcpAuthAction,
) => Promise<NotificationMcpAuthDecision>;

/** The parked grant a note names, or null when it is not a live MCP auth
 *  note with its payload still on record. */
export function mcpAuthOf(entry: NotificationHistoryEntry): (McpAuthRequest & { sessionId?: string }) | null {
	const requestId = entry.meta?.mcpAuthRequestId;
	if (!requestId) return null;
	return mcpAuthRequests.forKey(requestId) ?? null;
}

const SETTLED_ELSEWHERE = /unknown|not found/i;

export async function actOnNotificationMcpAuth(
	rpc: RpcClient | null | undefined,
	entry: NotificationHistoryEntry,
	action: NotificationMcpAuthAction,
): Promise<NotificationMcpAuthDecision> {
	const target = mcpAuthOf(entry);
	if (!target) return { ok: false, reason: "unavailable" };
	if (action.type === "authorize") {
		try {
			await openExternalUrl(target.authorizationUrl);
		} catch {
			return { ok: false, reason: "failed" };
		}
		return { ok: true };
	}
	if (!rpc) return { ok: false, reason: "unavailable" };
	try {
		await rpc.request("mcp.oauth.cancel", { flowId: target.flowId });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error ?? "");
		if (!SETTLED_ELSEWHERE.test(message)) {
			return { ok: false, reason: message || "failed" };
		}
	}
	mcpAuthRequests.unregister(target.requestId);
	removeNotificationHistoryEntry(entry.id);
	return { ok: true };
}
