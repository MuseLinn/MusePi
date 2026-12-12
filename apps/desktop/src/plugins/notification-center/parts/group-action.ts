import type { RpcClient } from "@musepi/client-core";
import type { NotificationHistoryEntry } from "@musepi/client-core/src/lib/notification-history";
import { type GroupSnapshot, groupSnapshotFor } from "../../../lib/notification-groups";

/**
 * Acting on a room goal/hold from a notification surface (the centre's
 * detail panel) — the twin of the island goal/hold pods. Identity rides on
 * the note (`groupId` in meta, stamped by the team watcher); writes go
 * through the same read-modify-write whole-identity upsert the room
 * settings pane and island pods use (`group.get` → mutate goal/hold →
 * `group.upsert`), so goalRun stays daemon-owned: the server carries the
 * stored run over and reconciles it with the goal this write sets.
 */

export type NotificationGroupAction =
	| { type: "goalStatus"; status: "active" | "paused" | "done" }
	| { type: "hold"; held: boolean };

export type NotificationGroupDecision = { ok: true } | { ok: false; reason: string };

export type NotificationGroupHandler = (
	entry: NotificationHistoryEntry,
	action: NotificationGroupAction,
) => Promise<NotificationGroupDecision>;

/** The live room snapshot a note names, or null when the note is not a
 *  group note with its payload still on record. */
export function groupOf(entry: NotificationHistoryEntry): GroupSnapshot | null {
	const groupId = entry.meta?.groupId;
	if (!groupId) return null;
	return groupSnapshotFor(groupId) ?? null;
}

const SETTLED_ELSEWHERE = /unknown|not found|no room/i;

export async function actOnNotificationGroup(
	rpc: RpcClient | null | undefined,
	entry: NotificationHistoryEntry,
	action: NotificationGroupAction,
): Promise<NotificationGroupDecision> {
	const target = groupOf(entry);
	if (!rpc || !target) return { ok: false, reason: "unavailable" };
	try {
		const current = await rpc.request<Record<string, unknown> | null>("group.get", { id: target.id });
		if (!current) return { ok: true };
		const next: Record<string, unknown> = { ...current };
		if (action.type === "goalStatus") {
			const goal = (current.goal as { objective?: unknown } | undefined) ?? {};
			next.goal = { ...goal, status: action.status, updatedAt: Date.now() };
		} else {
			next.hold = action.held || undefined;
		}
		await rpc.request("group.upsert", next);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error ?? "");
		if (!SETTLED_ELSEWHERE.test(message)) {
			return { ok: false, reason: message || "failed" };
		}
	}
	return { ok: true };
}
