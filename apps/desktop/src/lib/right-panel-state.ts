/**
 * Per-session right-panel collapse persistence (dsh `ui-sidebar-right` parity).
 *
 * Each session remembers its own collapsed/open state in a bounded LRU map;
 * sessions that have never toggled inherit the latest manual default stored
 * under `musepi-gui-right` ("0" = collapsed, "1" = open) so existing installs
 * migrate seamlessly without losing their starting preference.
 */

export const RIGHT_PANEL_DEFAULT_KEY = "musepi-gui-right";
export const RIGHT_PANEL_BY_SESSION_KEY = "musepi-gui-right-by-session";
export const MAX_RIGHT_PANEL_SESSIONS = 200;

export interface RightPanelStorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

interface CachedSessionMap {
	raw: string | null;
	entries: Map<string, boolean>;
}

const sessionMapCache = new WeakMap<RightPanelStorageLike, CachedSessionMap>();

function defaultStorage(): RightPanelStorageLike | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		return null;
	}
}

function readSessionMap(storage: RightPanelStorageLike): CachedSessionMap {
	let raw: string | null = null;
	try {
		raw = storage.getItem(RIGHT_PANEL_BY_SESSION_KEY);
	} catch {
		return { raw: null, entries: new Map() };
	}
	const cached = sessionMapCache.get(storage);
	if (cached && cached.raw === raw) return cached;
	const entries = new Map<string, boolean>();
	if (raw) {
		try {
			const parsed: unknown = JSON.parse(raw);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
					if (key && typeof value === "boolean") entries.set(key, value);
				}
			}
		} catch {
			// Corrupted persisted JSON — fall back to an empty map.
		}
	}
	const next: CachedSessionMap = { raw, entries };
	sessionMapCache.set(storage, next);
	return next;
}

/** Read the fallback default collapse state when a session has no entry yet. */
export function readRightPanelDefaultCollapsed(storage: RightPanelStorageLike | null = defaultStorage()): boolean {
	if (!storage) return false;
	try {
		return storage.getItem(RIGHT_PANEL_DEFAULT_KEY) === "0";
	} catch {
		return false;
	}
}

/** Read one session's right-panel collapse state, falling back to the global default. */
export function readRightPanelSessionCollapsed(
	sessionId: string | null | undefined,
	storage: RightPanelStorageLike | null = defaultStorage(),
): boolean {
	if (!storage) return false;
	if (sessionId) {
		const { entries } = readSessionMap(storage);
		if (entries.has(sessionId)) return entries.get(sessionId) === true;
	}
	return readRightPanelDefaultCollapsed(storage);
}

/** Persist a manual or action-driven collapse change for one session and update
 *  the fallback default inherited by future never-toggled sessions. */
export function writeRightPanelCollapsed(
	sessionId: string | null | undefined,
	collapsed: boolean,
	storage: RightPanelStorageLike | null = defaultStorage(),
): void {
	if (!storage) return;
	try {
		storage.setItem(RIGHT_PANEL_DEFAULT_KEY, collapsed ? "0" : "1");
		if (!sessionId) return;
		const cached = readSessionMap(storage);
		const { entries } = cached;
		// Delete-then-reinsert refreshes recency for Map insertion-order LRU eviction.
		entries.delete(sessionId);
		entries.set(sessionId, collapsed);
		while (entries.size > MAX_RIGHT_PANEL_SESSIONS) {
			const oldest = entries.keys().next().value;
			if (oldest === undefined) break;
			entries.delete(oldest);
		}
		const serialized = JSON.stringify(Object.fromEntries(entries));
		storage.setItem(RIGHT_PANEL_BY_SESSION_KEY, serialized);
		cached.raw = serialized;
	} catch {
		// Storage full / unavailable — collapse state remains live in memory.
	}
}
