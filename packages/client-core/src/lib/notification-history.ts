import type { ActionToastKind } from "./action-toast";
import { parseTimestamp } from "./notification-format";
import { isNotificationOrigin, type NotificationOrigin, originFromKey } from "./notification-origin";

export type { NotificationOrigin } from "./notification-origin";
export { NOTIFICATION_ORIGINS, originFromKey } from "./notification-origin";

/** One inline action a note offers. `url` links inside the app; `action` runs
 *  nothing here — the store is data, so a caller that needs behaviour resolves
 *  it by `id` on the surface it came from. */
export interface NotificationAction {
	id: string;
	label: string;
	/** In-app route. Validated on read; an unsafe value is dropped, not thrown. */
	url?: string;
}

/** Server-authored copy: the producer sends an id and its parameters, and the
 *  reader's own locale renders it. Present only on notes the app itself writes,
 *  so a note can read in the dashboard's language while its stored English
 *  stays as the fallback for any locale missing the entry. */
export interface NotificationI18nRef {
	id: string;
	params?: Record<string, string | number>;
}

export interface NotificationHistoryEntry {
	id: number;
	/**
	 * WHO raised it. The severity axis is separate (`severity`) because the two
	 * answer different questions: where to look for the cause, and whether it
	 * can wait.
	 */
	origin: NotificationOrigin;
	/** How much attention it is owed: info / success / warning / error. */
	severity: ActionToastKind;
	/**
	 * The headline. Required, as in the reference centre's payload schema: a
	 * note without one renders as a bare line of body with nothing to scan, and
	 * every surface then has to invent a placeholder of its own.
	 */
	title: string;
	message: string;
	/** Technical context the toast carried but could not show in full. */
	details?: string;
	/** The toast's dedupe key: the identity a producer replaces and retracts by. */
	source?: string;
	/** Epoch ms, normalised on read from whatever unit the producer sent. */
	createdAt: number;
	read: boolean;
	/** Urgency tier, independent of severity: a critical note from any origin
	 *  is pinned and announced, a passive one dims. */
	priority: NotificationPriority;
	/** Notes sharing a group collapse together regardless of source. */
	group?: string;
	/** In-app deep link the note offers. Only ever a route (see safeInternalUrl). */
	url?: string;
	/** Inline buttons, in the order the producer gave them. */
	actions?: readonly NotificationAction[];
	/** The publishing channel (a chat, a webhook, a schedule). */
	channel?: string;
	/** Suppressed by its channel's mute setting: still readable, never announced. */
	silenced?: boolean;
	/** This note replaced an earlier one under the same source and key; the row
	 *  says so, so a reader who saw the old one is not misled. */
	replaced?: boolean;
	/** Locale-resolved copy for a note the app itself wrote. */
	i18n?: NotificationI18nRef;
	/** The conversation that raised it. A "go to chat" jump needs it; a note
	 *  raised outside any conversation has none, and then there is nowhere to go. */
	sessionId?: string;
	/** Producer-specific identifiers the reader's surface can act on — a
	 *  schedule's task id, a job id. Bounded and string-only on read: a row is
	 *  untrusted, and a view that resolves one of these must not be handed a
	 *  nested object it would have to defend against. */
	meta?: Readonly<Record<string, string>>;
}

export const NOTIFICATION_PRIORITIES = ["critical", "default", "passive"] as const;
export type NotificationPriority = (typeof NOTIFICATION_PRIORITIES)[number];

export const MAX_NOTIFICATION_HISTORY = 100;

/** Storage key. Renderer-local, like the other GUI preferences. */
const STORAGE_KEY = "musepi-notification-history";
/** Bumped when the stored SHAPE changes. v1 rows carried `kind` for severity and
 *  no origin; v2 splits the axes and adds the routing fields. */
const STORAGE_VERSION = 2;

const KINDS: ReadonlySet<string> = new Set(["info", "success", "warning", "error"]);

/** Headline for a note that arrived without one. A constant, not a catalog
 *  key: the store is i18n-free, and a view may translate this exact string. */
export const UNTITLED_NOTE_TITLE = "Notification";

let entries: readonly NotificationHistoryEntry[] = load();

/**
 * The id the next toast/history row takes.
 *
 * It is PERSISTED-derived, not a process counter: history survives a restart,
 * so a counter that starts at 0 again hands the new session's first note id 1 —
 * which an existing row already owns. `recordNotificationHistory` refuses a
 * duplicate id, so that note was dropped in silence: it painted as a toast and
 * never reached the bell. Seeding from the stored maximum is what makes "the
 * first notification after a restart" survive at all.
 *
 * Kept above every live id as well: a row recorded while the app runs must not
 * collide with a toast that is still on screen.
 */
let lastId = entries.reduce((max, entry) => Math.max(max, entry.id), 0);

/** Allocate the next id. The only allocator: a second counter elsewhere is how
 *  the two surfaces started disagreeing about what a note is. */
export function nextNotificationHistoryId(): number {
	lastId += 1;
	return lastId;
}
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

function text(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function priority(value: unknown): NotificationPriority {
	return value === "critical" || value === "passive" ? value : "default";
}

/** Actions survive only when they carry an id and a label; a malformed entry is
 *  dropped rather than rendered as a nameless button. */
function reviveActions(value: unknown): NotificationAction[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out: NotificationAction[] = [];
	for (const raw of value) {
		if (typeof raw !== "object" || raw === null) continue;
		const row = raw as Record<string, unknown>;
		const id = text(row.id);
		const label = text(row.label);
		if (!id || !label) continue;
		const action: NotificationAction = { id, label };
		const url = text(row.url);
		if (url) action.url = url;
		out.push(action);
	}
	return out.length > 0 ? out : undefined;
}

/** Producer-specific ids a surface can act on. Strings only, bounded: a row is
 *  untrusted, and a view resolving one of these must not be handed a nested
 *  object to defend against. */
const MAX_META_KEYS = 8;
const MAX_META_VALUE = 512;

function reviveMeta(value: unknown): Readonly<Record<string, string>> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	const out: Record<string, string> = {};
	for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
		if (Object.keys(out).length >= MAX_META_KEYS) break;
		if (!key || key.length > 64) continue;
		if (typeof raw !== "string" || !raw || raw.length > MAX_META_VALUE) continue;
		out[key] = raw;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

function reviveI18n(value: unknown): NotificationI18nRef | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const row = value as Record<string, unknown>;
	const id = text(row.id);
	if (!id) return undefined;
	const raw = row.params;
	const params =
		typeof raw === "object" && raw !== null && !Array.isArray(raw)
			? Object.fromEntries(
					Object.entries(raw as Record<string, unknown>).filter(
						(entry): entry is [string, string | number] =>
							typeof entry[1] === "string" || typeof entry[1] === "number",
					),
				)
			: undefined;
	return params && Object.keys(params).length > 0 ? { id, params } : { id };
}

/**
 * One persisted row, or null when it cannot be trusted.
 *
 * A history file outlives the build that wrote it, so every field is checked
 * rather than asserted: a row with a wrong type is dropped and the rest of the
 * history still loads.
 *
 * This also performs the v1 → v2 migration for a row read from an older
 * payload: `kind` used to carry severity, so it becomes `severity`, and the
 * origin is recovered from the dedupe key — which every producer already wrote.
 */
function reviveEntry(value: unknown): NotificationHistoryEntry | null {
	if (typeof value !== "object" || value === null) return null;
	const row = value as Record<string, unknown>;
	const { id, message } = row;
	if (typeof id !== "number" || !Number.isFinite(id)) return null;
	if (typeof message !== "string") return null;

	// v1 wrote `kind`; v2 writes `severity`. Accept both so an upgrade does not
	// read as "all history lost".
	const severityRaw = text(row.severity) ?? (typeof row.kind === "string" ? row.kind : undefined);
	if (!severityRaw || !KINDS.has(severityRaw)) return null;

	// Timestamps are normalised through the same reader a live payload uses, so
	// a row written with a seconds epoch still lands on the right day. The
	// lower bound is relaxed for STORAGE: a test fixture or an imported history
	// file may legitimately carry a small epoch, and refusing it would silently
	// drop the row rather than fix its unit.
	const at = parseTimestamp(row.createdAt, { minTime: 0 }) ?? parseTimestamp(row.at, { minTime: 0 });
	if (!at) return null;

	const source = text(row.source) ?? text(row.dedupeKey);
	const origin = isNotificationOrigin(row.origin) ? row.origin : originFromKey(source);

	// A headline is required, so a row written before it was (or by a producer
	// that omitted it) gets the generic placeholder rather than being dropped:
	// losing a reader's notification is worse than a dull heading, which is the
	// same trade the reference centre makes when it repairs a blank title.
	const entry: NotificationHistoryEntry = {
		id,
		origin,
		severity: severityRaw as ActionToastKind,
		title: text(row.title) ?? UNTITLED_NOTE_TITLE,
		message,
		createdAt: at.getTime(),
		read: row.read === true,
		priority: priority(row.priority),
	};
	const details = text(row.details);
	if (details) entry.details = details;
	if (source) entry.source = source;
	const group = text(row.group) ?? text(row.group_key);
	if (group) entry.group = group;
	const url = text(row.url);
	if (url) entry.url = url;
	const actions = reviveActions(row.actions);
	if (actions) entry.actions = actions;
	const channel = text(row.channel);
	if (channel) entry.channel = channel;
	if (row.silenced === true) entry.silenced = true;
	if (row.replaced === true) entry.replaced = true;
	const i18n = reviveI18n(row.i18n);
	if (i18n) entry.i18n = i18n;
	const sessionId = text(row.sessionId);
	if (sessionId) entry.sessionId = sessionId;
	const meta = reviveMeta(row.meta);
	if (meta) entry.meta = meta;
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
		// v1 payloads are migrated row by row: refusing them would discard a
		// reader's whole history on the build that introduced the split.
		if (payload.version !== STORAGE_VERSION && payload.version !== 1) return [];
		if (!Array.isArray(payload.entries)) return [];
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
	// Silenced (muted-channel) notes are readable on demand but never badge:
	// counting them made the bell cry wolf over notes the reader muted.
	return entries.reduce((count, entry) => count + (!entry.read && !entry.silenced ? 1 : 0), 0);
}

/** A note to record; the fields that carry a default are optional here. */
export type NotificationHistoryInput = Omit<
	NotificationHistoryEntry,
	"read" | "priority" | "origin" | "severity" | "title"
> &
	Partial<Pick<NotificationHistoryEntry, "priority" | "origin" | "read" | "replaced">> & {
		/** Severity, under the name callers already use for a toast. */
		kind: ActionToastKind;
		/** Omitted by producers that have no headline; repaired to the placeholder. */
		title?: string;
	};

export function recordNotificationHistory(input: NotificationHistoryInput): void {
	if (entries.some(entry => entry.id === input.id)) return;
	// A row written by a caller that allocated its own id still advances the
	// allocator, so the next one cannot land on top of it.
	if (input.id > lastId) lastId = input.id;
	const source = input.source;
	const { kind, title, read, replaced, ...rest } = input;
	// An origin from a caller is trusted only when it names a real category: the
	// type says so at compile time, but a plugin or a hand-edited payload is not
	// compiled against it, and an invented category would render as no icon at
	// all.
	const declared = isNotificationOrigin(input.origin) ? input.origin : undefined;
	const entry: NotificationHistoryEntry = {
		...rest,
		origin: declared ?? originFromKey(source),
		severity: kind,
		title: title?.trim() ? title : UNTITLED_NOTE_TITLE,
		createdAt: input.createdAt,
		read: read === true,
		priority: input.priority ?? "default",
	};
	if (replaced === true) entry.replaced = true;
	// Re-checked on the way in as well as out: a plugin is not compiled against
	// this type, and a nested value here would reach a view as an object.
	const meta = reviveMeta(input.meta);
	if (meta) entry.meta = meta;
	else delete entry.meta;
	entries = [entry, ...entries].slice(0, MAX_NOTIFICATION_HISTORY);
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

/** The live row for one producer identity (an approval's request), if any.
 *  A producer that re-raises the same ask — a session reopen re-seeding its
 *  pending approvals — asks here first, so one pending thing stays one row. */
export function findNotificationHistoryBySource(source: string): NotificationHistoryEntry | undefined {
	return entries.find(entry => entry.source === source);
}

/** Drop the row for one producer identity; reports whether one was there.
 *  The approval end-of-life: decided in the chat, on another device, or timed
 *  out, its centre row leaves with the request it named — a settled approval
 *  must not sit in the feed offering a decision that no longer exists. */
export function removeNotificationHistoryBySource(source: string): boolean {
	if (!entries.some(entry => entry.source === source)) return false;
	entries = entries.filter(entry => entry.source !== source);
	persist();
	emit();
	return true;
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
