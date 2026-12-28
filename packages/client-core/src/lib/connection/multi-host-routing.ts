import type { StreamEvent } from "../rpc";

/** Resolve which RpcClient owns a session in a multi-host workspace:
 *  remote sessions route directly to their host's open pooled client so
 *  Windows and WSL/SSH sessions can sit side-by-side in split view. */
export function resolveSessionOwnerRpc<TRpc>(params: {
	sessionId: string | null;
	activeTargetId: string | null;
	sessionHostMap: Readonly<Record<string, string>>;
	poolStates: Readonly<Record<string, string>>;
	getPooledClient: (hostId: string) => TRpc | null;
	fallbackRpc: TRpc | null;
}): TRpc | null {
	if (!params.sessionId) return params.fallbackRpc;
	const ownedHostId = params.sessionHostMap[params.sessionId];
	if (!ownedHostId || ownedHostId === params.activeTargetId) return params.fallbackRpc;
	if (params.poolStates[ownedHostId] !== "open") return null;
	return params.getPooledClient(ownedHostId);
}

const SECONDARY_HOST_EVENT_KINDS = new Set<string>([
	"title",
	"session.created",
	"session.updated",
	"session.deleted",
	"sessions.changed",
	"workspace.changed",
]);

const SECONDARY_HOST_PAYLOAD_TYPES = new Set<string>(["agent_start", "agent_end", "turn_end"]);

/** Return true when a stream event from a background pooled host warrants a
 *  debounced sidebar refresh (new/updated sessions, titles, or agent working/done
 *  transitions), while ignoring high-frequency token deltas. */
export function shouldRefreshSecondaryHostOnEvent(event: StreamEvent): boolean {
	if (SECONDARY_HOST_EVENT_KINDS.has(event.kind)) return true;
	const payloadType =
		event.payload && typeof event.payload === "object" ? (event.payload as { type?: unknown }).type : undefined;
	return typeof payloadType === "string" && SECONDARY_HOST_PAYLOAD_TYPES.has(payloadType);
}
