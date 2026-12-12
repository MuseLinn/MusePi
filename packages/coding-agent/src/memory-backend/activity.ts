/**
 * What the memory system just did, as a signal a surface can show.
 *
 * MusePi's memory had no event surface at all: writes happened, the prompt
 * changed on the next rebuild, and nothing told anybody in between. That is fine
 * for a system prompt and wrong for a person — "the agent just remembered
 * something" is exactly the kind of quiet fact worth a two-second glance.
 *
 * This is the seam. It is deliberately process-wide and callback-based rather
 * than threaded through the backend interface: every backend (musemem, mnemopi,
 * hindsight) records through a different shape, and adding a callback parameter
 * to `save` would mean touching all of them and every caller for a display
 * concern. A module-level subscription point lets the write sites report with one
 * call and costs the backends nothing they do not already have.
 *
 * It is NOT an event bus: no ordering guarantee, no replay, no buffering for a
 * listener that joins late. A notice that nobody was listening for when it
 * happened is a notice about a moment that has passed.
 */
import type { MemoryBackendId } from "./types";

/** What kind of memory activity happened. */
export type MemoryActivityKind =
	/** A lesson or note was written to the store. */
	| "learned"
	/** A thread note was appended to this conversation's own notes. */
	| "noted"
	/** The store was consolidated, summarised or pruned. */
	| "consolidated"
	/** Something was removed (`memory.clear`). */
	| "cleared";

export interface MemoryActivity {
	readonly kind: MemoryActivityKind;
	/** Which backend did it, for the tooltip and for diagnostics. */
	readonly backend: MemoryBackendId;
	/** Where it landed: project, this thread, the cross-project store, or a
	 *  bot identity's own store. */
	readonly scope: "project" | "thread" | "global" | "bot" | "group";
	/** How many entries the write affected. Absent for activities where a count
	 *  is meaningless (a consolidation pass covers an unknown number). */
	readonly count?: number;
	/** The owning session, when the write came from one, so a surface showing a
	 *  per-session identity can ignore another session's activity. */
	readonly sessionId?: string;
	readonly at: number;
}

type Listener = (activity: MemoryActivity) => void;

const listeners = new Set<Listener>();

/**
 * Subscribe to memory activity.
 *
 * Returns an unsubscribe function; callers must call it on teardown or the
 * listener set retains a dead component for the process lifetime.
 */
export function onMemoryActivity(listener: Listener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/**
 * Report one memory activity.
 *
 * Best-effort by construction: a listener that throws must not fail the write
 * that reported it, because the write already happened and the report is only a
 * surface's convenience.
 */
export function reportMemoryActivity(activity: Omit<MemoryActivity, "at">): void {
	const complete: MemoryActivity = { ...activity, at: Date.now() };
	for (const listener of listeners) {
		try {
			listener(complete);
		} catch {
			// A broken listener is not the memory system's problem.
		}
	}
}

/** Test-only: drop every listener so one test cannot observe another's writes. */
export function clearMemoryActivityListenersForTests(): void {
	listeners.clear();
}
