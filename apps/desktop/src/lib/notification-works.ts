import type { IslandWorkView } from "@musepi/client-ui-agents/src/client/island-pods";

/**
 * Live delegation payloads by work id, for surfaces that are not the
 * delegating bot's chat (the notification centre's detail panel). The
 * island works pod reads the same `bot.works` rows in the owning chat; this
 * registry is the team-wide mirror the centre reads, fed by the team
 * activity watcher (`team-notifications.ts`) on the same poll that raises
 * and updates the stamped centre notes. Payloads track the newest poll, so
 * a note opened earlier shows the work's current status/question/reply.
 */
export type { IslandWorkView };

const works = new Map<string, IslandWorkView>();
const listeners = new Set<() => void>();

function emit(): void {
	for (const listener of listeners) listener();
}

export function registerWorkView(work: IslandWorkView): void {
	works.set(work.id, work);
	emit();
}

export function unregisterWorkView(workId: string): void {
	if (works.delete(workId)) emit();
}

export function workViewFor(workId: string): IslandWorkView | undefined {
	return works.get(workId);
}

export function subscribeWorkViews(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
