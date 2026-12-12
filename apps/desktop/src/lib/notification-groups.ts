/**
 * Live room snapshots by group id, for notification surfaces that are not
 * the room's own chat (the centre's detail panel). The island goal/hold
 * pods read the same `group.list` rows in the room; this registry is the
 * team-wide mirror the centre reads, fed by the team activity watcher
 * (`team-notifications.ts`) on the same poll that raises the stamped
 * goal/hold notes — so a note opened earlier shows the goal's current
 * status, run progress and hold state, and its actions stay live.
 */
export interface GroupSnapshot {
	id: string;
	name: string;
	goal?: { objective: string; status: "active" | "paused" | "done"; byBotId?: string; updatedAt?: number };
	goalRun?: {
		status: "working" | "paused" | "done" | "limit" | "failed";
		coordinatorBotId: string;
		turnCount: number;
		maxTurns: number;
	};
	hold?: boolean;
	sessionId?: string;
}

const groups = new Map<string, GroupSnapshot>();
const listeners = new Set<() => void>();

function emit(): void {
	for (const listener of listeners) listener();
}

export function registerGroupSnapshot(group: GroupSnapshot): void {
	groups.set(group.id, group);
	emit();
}

export function unregisterGroupSnapshot(groupId: string): void {
	if (groups.delete(groupId)) emit();
}

export function groupSnapshotFor(groupId: string): GroupSnapshot | undefined {
	return groups.get(groupId);
}

export function subscribeGroupSnapshots(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
