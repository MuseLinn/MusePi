import type { AskRequest } from "@musepi/client-core/src/components/AskCard";

/**
 * Live ask payloads by request id, for surfaces that are not the owning
 * chat (the notification centre's detail panel). The app shell owns the
 * pending-ask queue (`pendingAsks` in app.tsx) and mirrors every upsert /
 * removal here, so a stamped notification note can render the real
 * AskCard — questions, options, modes — instead of a dead summary. The
 * registry holds payloads only while the ask is pending; the daemon's
 * ask-request-end is the removal path.
 */
export interface PendingAskEntry extends AskRequest {
	sessionId?: string;
}

const pending = new Map<string, PendingAskEntry>();
const listeners = new Set<() => void>();

function emit(): void {
	for (const listener of listeners) listener();
}

export function registerPendingAsk(ask: PendingAskEntry): void {
	pending.set(ask.requestId, ask);
	emit();
}

export function unregisterPendingAsk(requestId: string): void {
	if (pending.delete(requestId)) emit();
}

export function pendingAskFor(requestId: string): PendingAskEntry | undefined {
	return pending.get(requestId);
}

export function subscribePendingAsks(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
