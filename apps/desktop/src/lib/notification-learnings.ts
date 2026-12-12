/**
 * Live per-bot learning payloads, for surfaces that are not the owning bot
 * chat (the notification centre's detail panel). The island learning pod
 * reads the same `bot.learnings` rows in the bot's own chat; this registry
 * is the team-wide mirror the centre reads, fed by the team activity
 * watcher (`team-notifications.ts`) on the same poll that raises the
 * stamped centre note. A payload lives only while the proposal is pending
 * — approval/rejection (here, on the island, or anywhere else) unregisters
 * it and the centre's controls fold away.
 *
 * Keyed by `botId:learningId`: learning ids are minted per bot
 * (`learn-<3 random bytes>` in that bot's own queue file), so the id alone
 * is not a team-wide identity.
 */
export interface PendingLearningEntry {
	botId: string;
	learningId: string;
	action: "create" | "update";
	name: string;
	description: string;
}

const pending = new Map<string, PendingLearningEntry>();
const listeners = new Set<() => void>();

function emit(): void {
	for (const listener of listeners) listener();
}

function keyOf(botId: string, learningId: string): string {
	return `${botId}:${learningId}`;
}

export function registerPendingLearning(entry: PendingLearningEntry): void {
	pending.set(keyOf(entry.botId, entry.learningId), entry);
	emit();
}

export function unregisterPendingLearning(botId: string, learningId: string): void {
	if (pending.delete(keyOf(botId, learningId))) emit();
}

export function pendingLearningFor(botId: string, learningId: string): PendingLearningEntry | undefined {
	return pending.get(keyOf(botId, learningId));
}

export function subscribePendingLearnings(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
