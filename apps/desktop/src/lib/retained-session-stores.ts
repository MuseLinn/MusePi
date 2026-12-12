import type { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { registerSideSessionStore, unregisterSideSessionStore } from "@musepi/client-core/src/lib/side-session-stores";

/**
 * Warm-retention pool for inactive main-chat session stores.
 *
 * Switching sessions used to dispose the outgoing store, so every return
 * paid a full `session.resume` round-trip (the daemon reactivates history
 * sessions on demand — seconds cold) and lost whatever older history the
 * person had paged in. A retained store instead stays registered with the
 * app event pump (the side-session registry routes by sessionId), keeps
 * applying its session's envelopes while parked, and paints instantly on
 * return; {@link GuiSessionStore.requestCatchupReplay} reconciles any
 * journal delta it missed, escalating to a fresh open when the watermark
 * has diverged.
 *
 * Bounds (opencode keeps tabs + the 3 most recent; openchamber keeps 20
 * per directory for 5 idle minutes): at most four inactive stores by
 * default, idle entries expire after five minutes, and eviction is always
 * whole-session — a partially trimmed history would desync the page cursor
 * and fold identities. Working sessions, pending approvals and in-flight
 * history reads are protected and may overflow the cap rather than be
 * dropped; kept sessions (pinned/open tab) are likewise exempt from expiry
 * and last to be evicted, bounded by the user's own working set.
 * A store whose resync guard already fired is spent (it only answers
 * skips) and is disposed, never retained.
 */
export const MAX_RETAINED_INACTIVE_SESSIONS = 4;
export const RETAINED_SESSION_IDLE_TTL_MS = 5 * 60 * 1000;

interface RetainedEntry {
	store: GuiSessionStore;
	touchedAt: number;
	timer: ReturnType<typeof setTimeout> | null;
}

export interface RetainedSessionStoresOptions {
	maxInactive?: number;
	idleTtlMs?: number;
	now?: () => number;
	/** Pump registration hooks; defaults route through the side-session
	 *  registry so parked stores keep receiving their envelopes. */
	onRetain?: (store: GuiSessionStore) => void;
	onRelease?: (store: GuiSessionStore) => void;
	/** The person's explicit keep-close set: sidebar-pinned (置顶) sessions
	 *  plus every session whose header TAB is open — opencode's retention
	 *  `keep` (open tabs + recent) translated to our two affordances. Kept
	 *  stores are exempt from idle expiry and are the LAST eviction
	 *  candidates under cap pressure, so a working set the person laid out
	 *  stays warm; the set is bounded by the tab cap (10) plus pins. This
	 *  only governs GUI-side store memory — keeping a store never opens or
	 *  activates a daemon session by itself. */
	isKept?: (sessionId: string) => boolean;
}

export class RetainedSessionStores {
	readonly #entries = new Map<string, RetainedEntry>();
	readonly #maxInactive: number;
	readonly #idleTtlMs: number;
	readonly #now: () => number;
	readonly #onRetain: (store: GuiSessionStore) => void;
	readonly #onRelease: (store: GuiSessionStore) => void;
	readonly #isKept: ((sessionId: string) => boolean) | undefined;

	constructor(options: RetainedSessionStoresOptions = {}) {
		this.#maxInactive = options.maxInactive ?? MAX_RETAINED_INACTIVE_SESSIONS;
		this.#idleTtlMs = options.idleTtlMs ?? RETAINED_SESSION_IDLE_TTL_MS;
		this.#now = options.now ?? Date.now;
		this.#onRetain = options.onRetain ?? ((store: GuiSessionStore) => registerSideSessionStore(store));
		this.#onRelease = options.onRelease ?? ((store: GuiSessionStore) => unregisterSideSessionStore(store.sessionId));
		this.#isKept = options.isKept;
	}

	get size(): number {
		return this.#entries.size;
	}

	has(sessionId: string): boolean {
		return this.#entries.has(sessionId);
	}

	/**
	 * Park an inactive store. Returns false (and disposes the store) when
	 * it is spent — a resync-triggered store must never be reused.
	 */
	retain(store: GuiSessionStore): boolean {
		if (store.resyncTriggered) {
			store.dispose();
			return false;
		}
		const previous = this.#entries.get(store.sessionId);
		if (previous) this.#evict(previous);
		const entry: RetainedEntry = { store, touchedAt: this.#now(), timer: null };
		this.#entries.set(store.sessionId, entry);
		this.#onRetain(store);
		this.#scheduleIdleCheck(entry, this.#idleTtlMs);
		this.sweepIdle();
		this.#enforceCap();
		return true;
	}

	/** Remove a store for foreground use without disposing it. */
	take(sessionId: string): GuiSessionStore | undefined {
		const entry = this.#entries.get(sessionId);
		if (!entry) return undefined;
		this.#detach(entry);
		return entry.store;
	}

	/** Remove and dispose a pooled store (session deleted/abandoned). */
	drop(sessionId: string): void {
		const entry = this.#entries.get(sessionId);
		if (entry) this.#evict(entry);
	}

	/** Evict every entry idle past the TTL (also driven by per-entry timers).
	 *  Protected (working/pending) and kept (pinned/open tab) entries are
	 *  exempt while their condition holds. */
	sweepIdle(): void {
		const now = this.#now();
		for (const entry of [...this.#entries.values()]) {
			if (
				now - entry.touchedAt >= this.#idleTtlMs &&
				!this.#isProtected(entry.store) &&
				!this.#isKept?.(entry.store.sessionId)
			) {
				this.#evict(entry);
			}
		}
	}

	disposeAll(): void {
		for (const entry of [...this.#entries.values()]) this.#evict(entry);
	}

	#isProtected(store: GuiSessionStore): boolean {
		try {
			const snapshot = store.getSnapshot();
			return snapshot.working === true || snapshot.approvals.length > 0 || snapshot.historyLoading === true;
		} catch {
			return false;
		}
	}

	#enforceCap(): void {
		while (this.#entries.size > this.#maxInactive) {
			// Oldest unprotected first (Map order is retain order), pinned
			// sessions last among the unprotected; when everything left is
			// protected the pool overflows instead of dropping live work.
			let victim: RetainedEntry | undefined;
			let keptVictim: RetainedEntry | undefined;
			for (const entry of this.#entries.values()) {
				if (this.#isProtected(entry.store)) continue;
				if (this.#isKept?.(entry.store.sessionId)) {
					keptVictim ??= entry;
				} else {
					victim = entry;
					break;
				}
			}
			victim ??= keptVictim;
			if (!victim) return;
			this.#evict(victim);
		}
	}

	#scheduleIdleCheck(entry: RetainedEntry, delayMs: number): void {
		if (entry.timer !== null) clearTimeout(entry.timer);
		const timer = setTimeout(() => {
			entry.timer = null;
			if (!this.#entries.has(entry.store.sessionId)) return;
			const idleFor = this.#now() - entry.touchedAt;
			if (idleFor < this.#idleTtlMs) {
				this.#scheduleIdleCheck(entry, this.#idleTtlMs - idleFor);
			} else if (this.#isProtected(entry.store) || this.#isKept?.(entry.store.sessionId)) {
				// Protection/keep ending restarts the idle grace from then.
				this.#scheduleIdleCheck(entry, 30_000);
			} else {
				this.#evict(entry);
			}
		}, delayMs);
		entry.timer = timer;
		(timer as { unref?: () => void }).unref?.();
	}

	#detach(entry: RetainedEntry): void {
		if (entry.timer !== null) {
			clearTimeout(entry.timer);
			entry.timer = null;
		}
		this.#entries.delete(entry.store.sessionId);
		this.#onRelease(entry.store);
	}

	#evict(entry: RetainedEntry): void {
		this.#detach(entry);
		entry.store.dispose();
	}
}
