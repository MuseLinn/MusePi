/**
 * Headless optimistic pending-write overlay for sidebar session rows.
 *
 * Framework-agnostic (zero React/DOM imports). Modeled after Orca's
 * `SidebarPendingLayer`: local renames, pin/archive toggles, and read-state
 * flips render immediately while RPC writes are in flight, never flicker back
 * on stale polls, and auto-expire after a bounded TTL if a remote/server feed
 * never confirms them.
 */

export const SIDEBAR_PENDING_TTL_MS = 10_000;

export interface SidebarPendingRowPatch {
	readonly label?: string;
	readonly pinned?: boolean;
	readonly archived?: boolean;
	readonly unread?: boolean;
	readonly failed?: boolean;
}

interface PendingEntry {
	readonly opId: number;
	readonly sessionId: string;
	readonly patch: SidebarPendingRowPatch;
	readonly createdAt: number;
}

let nextOpId = 1;
let entries: PendingEntry[] = [];
let version = 0;
let sweepTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
	version += 1;
	for (const listener of listeners) listener();
}

function clearSweepTimer(): void {
	if (sweepTimer !== null) {
		clearTimeout(sweepTimer);
		sweepTimer = null;
	}
}

function scheduleSweep(): void {
	clearSweepTimer();
	if (entries.length === 0) return;
	const now = Date.now();
	let soonestExpiry = Infinity;
	for (const entry of entries) {
		soonestExpiry = Math.min(soonestExpiry, entry.createdAt + SIDEBAR_PENDING_TTL_MS);
	}
	const delay = Math.max(50, soonestExpiry - now);
	sweepTimer = setTimeout(() => {
		sweepTimer = null;
		pruneExpired(Date.now());
	}, delay);
	sweepTimer.unref?.();
}

function pruneExpired(now = Date.now()): void {
	const cutoff = now - SIDEBAR_PENDING_TTL_MS;
	const kept = entries.filter(entry => entry.createdAt > cutoff);
	if (kept.length !== entries.length) {
		entries = kept;
		notify();
	}
	scheduleSweep();
}

/** Subscribe (`useSyncExternalStore`-compatible) to pending-layer revisions. */
export function subscribeSidebarPendingLayer(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Monotonic snapshot revision for `useSyncExternalStore`. */
export function getSidebarPendingLayerVersion(): number {
	return version;
}

/** Record an optimistic row patch; returns its unique `opId` for settlement/rollback. */
export function beginSidebarPendingWrite(sessionId: string, patch: SidebarPendingRowPatch, now = Date.now()): number {
	const opId = nextOpId++;
	entries = [...entries, { opId, sessionId, patch, createdAt: now }];
	scheduleSweep();
	notify();
	return opId;
}

/** Settle (or roll back) one pending write by `opId`. */
export function settleSidebarPendingWrite(opId: number): void {
	const kept = entries.filter(entry => entry.opId !== opId);
	if (kept.length === entries.length) return;
	entries = kept;
	scheduleSweep();
	notify();
}

/** Clear all pending writes for one session (or the whole layer when omitted). */
export function clearSidebarPendingWrites(sessionId?: string): void {
	const kept = sessionId ? entries.filter(entry => entry.sessionId !== sessionId) : [];
	if (kept.length === entries.length) return;
	entries = kept;
	scheduleSweep();
	notify();
}

/**
 * Settle pending label writes whose optimistic value is now confirmed by the
 * authoritative session tree. Never drops unrelated pending fields.
 */
export function reconcileSidebarPendingLabels(rows: ReadonlyArray<{ id: string; label: string }>): void {
	if (entries.length === 0) return;
	const serverLabels = new Map(rows.map(row => [row.id, row.label]));
	let changed = false;
	const next: PendingEntry[] = [];
	for (const entry of entries) {
		if (entry.patch.label !== undefined && serverLabels.get(entry.sessionId) === entry.patch.label) {
			changed = true;
			const { label: _settled, ...rest } = entry.patch;
			if (Object.keys(rest).length > 0) {
				next.push({ ...entry, patch: rest });
			}
			continue;
		}
		next.push(entry);
	}
	if (!changed) return;
	entries = next;
	scheduleSweep();
	notify();
}

/** Resolve the merged active patch for one session (later writes win per field). */
export function getSidebarPendingPatch(sessionId: string, now = Date.now()): SidebarPendingRowPatch | null {
	if (entries.length === 0) return null;
	const cutoff = now - SIDEBAR_PENDING_TTL_MS;
	let merged: Record<string, unknown> | null = null;
	for (const entry of entries) {
		if (entry.sessionId !== sessionId || entry.createdAt <= cutoff) continue;
		merged ??= {};
		for (const [key, value] of Object.entries(entry.patch)) {
			if (value !== undefined) merged[key] = value;
		}
	}
	return merged as SidebarPendingRowPatch | null;
}

/** Apply active pending fields onto a base row object without mutating it. */
export function applySidebarPendingOverlay<T extends SidebarPendingRowPatch>(
	sessionId: string,
	row: T,
	now = Date.now(),
): T {
	const patch = getSidebarPendingPatch(sessionId, now);
	if (!patch) return row;
	return { ...row, ...patch };
}
