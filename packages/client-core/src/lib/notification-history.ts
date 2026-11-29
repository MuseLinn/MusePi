import type { ActionToastKind } from "./action-toast";

export interface NotificationHistoryEntry {
	id: number;
	kind: ActionToastKind;
	/**
	 * The headline. Required, as in the reference centre's payload schema: a
	 * note without one renders as a bare line of body with nothing to scan, and
	 * every surface then has to invent a placeholder of its own.
	 */
	title: string;
	message: string;
	/** Technical context the toast carried but could not show in full. */
	details?: string;
	/** The toast's dedupe key: which source raised the note. */
	source?: string;
	createdAt: number;
	read: boolean;
}

export const MAX_NOTIFICATION_HISTORY = 100;

/** Storage key. Renderer-local, like the other GUI preferences. */
const STORAGE_KEY = "musepi-notification-history";
const STORAGE_VERSION = 1;

const KINDS: ReadonlySet<string> = new Set(["info", "success", "warning", "error"]);

/** Headline for a note that arrived without one. A constant, not a catalog
 *  key: the store is i18n-free, and a view may translate this exact string. */
export const UNTITLED_NOTE_TITLE = "Notification";

let entries: readonly NotificationHistoryEntry[] = load();
const listeners = new Set<() => void>();

function emit(): void {
	for (const listener of listeners) listener();
}

function storage(): Storage | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		// Access itself throws when storage is blocked by policy.
		return null;
	}
}

/**
 * One persisted row, or null when it cannot be trusted.
 *
 * A history file outlives the build that wrote it, so every field is checked
 * rather than asserted: a row with a wrong type is dropped and the rest of the
 * history still loads.
 */
function reviveEntry(value: unknown): NotificationHistoryEntry | null {
	if (typeof value !== "object" || value === null) return null;
	const row = value as Record<string, unknown>;
	const { id, kind, message, createdAt } = row;
	if (typeof id !== "number" || !Number.isFinite(id)) return null;
	if (typeof kind !== "string" || !KINDS.has(kind)) return null;
	if (typeof message !== "string") return null;
	if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return null;
	// A headline is required, so a row written before it was (or by a producer
	// that omitted it) gets the generic placeholder rather than being dropped:
	// losing a reader's notification is worse than a dull heading, which is the
	// same trade the reference centre makes when it repairs a blank title.
	const title =
		typeof row.title === "string" && row.title.trim().length > 0 ? row.title : UNTITLED_NOTE_TITLE;
	const entry: NotificationHistoryEntry = {
		id,
		kind: kind as ActionToastKind,
		title,
		message,
		createdAt,
		read: row.read === true,
	};
	if (typeof row.details === "string" && row.details.length > 0) entry.details = row.details;
	if (typeof row.source === "string" && row.source.length > 0) entry.source = row.source;
	return entry;
}

function load(): readonly NotificationHistoryEntry[] {
	const store = storage();
	if (!store) return [];
	try {
		const raw = store.getItem(STORAGE_KEY);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null) return [];
		const payload = parsed as { version?: unknown; entries?: unknown };
		if (payload.version !== STORAGE_VERSION || !Array.isArray(payload.entries)) return [];
		const revived: NotificationHistoryEntry[] = [];
		const seen = new Set<number>();
		for (const value of payload.entries) {
			const entry = reviveEntry(value);
			if (!entry || seen.has(entry.id)) continue;
			seen.add(entry.id);
			revived.push(entry);
			if (revived.length >= MAX_NOTIFICATION_HISTORY) break;
		}
		return revived;
	} catch {
		// Malformed payload: start empty rather than failing the app's boot.
		return [];
	}
}

function persist(): void {
	const store = storage();
	if (!store) return;
	try {
		store.setItem(STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, entries }));
	} catch {
		// Quota or a blocked write must never break the toast that caused it.
	}
}

export function listNotificationHistory(): readonly NotificationHistoryEntry[] {
	return entries;
}

export function unreadNotificationHistoryCount(): number {
	return entries.reduce((count, entry) => count + (entry.read ? 0 : 1), 0);
}

export function recordNotificationHistory(input: Omit<NotificationHistoryEntry, "read">): void {
	if (entries.some(entry => entry.id === input.id)) return;
	entries = [{ ...input, read: false }, ...entries].slice(0, MAX_NOTIFICATION_HISTORY);
	persist();
	emit();
}

/** Mark one entry read; an unknown id or an already-read row is a no-op. */
export function markNotificationHistoryRead(id: number): void {
	if (!entries.some(entry => entry.id === id && !entry.read)) return;
	entries = entries.map(entry => (entry.id === id && !entry.read ? { ...entry, read: true } : entry));
	persist();
	emit();
}

/** Mark one entry unread; an unknown id or an unread row is a no-op. */
export function markNotificationHistoryUnread(id: number): void {
	if (!entries.some(entry => entry.id === id && entry.read)) return;
	entries = entries.map(entry => (entry.id === id && entry.read ? { ...entry, read: false } : entry));
	persist();
	emit();
}

/** Drop one entry; an unknown id is a no-op. */
export function removeNotificationHistoryEntry(id: number): void {
	if (!entries.some(entry => entry.id === id)) return;
	entries = entries.filter(entry => entry.id !== id);
	persist();
	emit();
}

export function markAllNotificationHistoryRead(): void {
	if (!entries.some(entry => !entry.read)) return;
	entries = entries.map(entry => (entry.read ? entry : { ...entry, read: true }));
	persist();
	emit();
}

export function clearNotificationHistory(): void {
	if (entries.length === 0) return;
	entries = [];
	persist();
	emit();
}

export function subscribeNotificationHistory(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
