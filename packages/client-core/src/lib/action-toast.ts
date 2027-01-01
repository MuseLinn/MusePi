import type {
	NotificationAction,
	NotificationI18nRef,
	NotificationOrigin,
	NotificationPriority,
} from "./notification-history";
import {
	listNotificationHistory,
	nextNotificationHistoryId,
	recordNotificationHistory,
	removeNotificationHistoryEntry,
	subscribeNotificationHistory,
	UNTITLED_NOTE_TITLE,
} from "./notification-history";

/**
 * In-app toast stack: every transient notice the app raises — undo offers,
 * action feedback (branch moved, annotation attached), session-level daemon
 * notices, and error reports routed from `musepi-gui-toast` — lands in ONE
 * floating surface with an icon, the message, and one optional action button.
 *
 * Shared by the desktop shell and the peer/mobile shell: the store lives
 * here so both views read the same list and the extension host module keeps
 * one identity across compiled plugins.
 *
 * Plain module state + listener set — no React, no i18n (mirrors
 * `update-ux.ts`). Components subscribe via `useSyncExternalStore` and
 * re-read `getToasts()`; the toast's view owns its dismissal timer.
 */

/** Visual kind: drives the leading icon and the tint. */
export type ActionToastKind = "info" | "success" | "warning" | "error";

export interface ActionToast {
	id: number;
	/** Visual kind; "info" is a neutral notice. */
	kind: ActionToastKind;
	/** Localized body copy, e.g. "已归档会话". */
	message: string;
	/** Optional concise heading above the body copy. */
	title?: string;
	/** Technical context that can wrap independently of the body copy. */
	details?: string;
	/** Stable source identity; replaces earlier content from that source. */
	dedupeKey?: string;
	/** Localized button copy. Omitted → a plain notice with no button. */
	actionLabel?: string;
	/** Runs on click, then the toast dismisses itself. */
	onAction?(): void;
	/** Optional secondary button; runs before the toast dismisses. */
	cancelLabel?: string;
	onCancel?(): void;
	/** Epoch ms; Infinity while paused or for persistent errors. */
	expiresAt: number;
	/** WHO raised it. Defaults to the dedupe key's prefix, then to `session`. */
	origin?: NotificationOrigin;
	/** Urgency tier, independent of `kind` (which is severity). */
	priority?: NotificationPriority;
	/** Notes sharing this collapse together in the feed regardless of source. */
	group?: string;
	/** In-app deep link the note offers. */
	url?: string;
	/** Inline buttons the note offers. */
	actions?: readonly NotificationAction[];
	/** The publishing channel (a chat, a webhook, a schedule). */
	channel?: string;
	/** Suppressed by its channel's mute setting: readable, never announced. */
	silenced?: boolean;
	/** Locale-resolved copy for a note the app itself wrote. */
	i18n?: NotificationI18nRef;
	/** The conversation that raised it, when the note came from one. This is what
	 *  a "go to chat" jump needs; a note raised outside a conversation has none. */
	sessionId?: string;
	/** Producer-specific ids a surface can act on (a schedule's task id). */
	meta?: Readonly<Record<string, string>>;
}

/** Long enough to read and click, short enough not to stack up. */
export const ACTION_TOAST_TTL_MS = 6000;
/** Warnings get extra reading time because they name a condition to fix. */
export const WARNING_TOAST_TTL_MS = 8000;
/** Bound the visible corner; persistent errors do not crowd out newer errors. */
export const MAX_ACTION_TOASTS = 3;

/**
 * Lifetime for one toast.
 *
 * Severity decides the ordinary case; urgency overrides it in both directions,
 * which is what the two axes are for. A `critical` note is the structured
 * needs-the-user signal, so it does not count down at all — the reference keeps
 * it out of its auto-hide sweep for exactly this reason; a `passive` one is a
 * note that landed in the list and needs no attention, so it takes the plain
 * lifetime even when its severity would have earned a warning's extra time.
 *
 * `error` still stays until dismissed, and a `critical` error is the same card:
 * both are "do not take this away from me".
 */
export function ttlFor(kind: ActionToastKind, priority: NotificationPriority = "default"): number {
	if (priority === "critical") return Number.POSITIVE_INFINITY;
	if (kind === "error") return Number.POSITIVE_INFINITY;
	if (priority === "passive") return ACTION_TOAST_TTL_MS;
	return kind === "warning" ? WARNING_TOAST_TTL_MS : ACTION_TOAST_TTL_MS;
}

let toasts: readonly ActionToast[] = [];

const listeners = new Set<() => void>();
const pausedRemaining = new Map<number, number>();
/** Live toast ids backed by a Notification Center history row (non-ephemeral). */
const historyBackedIds = new Set<number>();

// Keep live corner toasts in sync with Notification Center mutations: if a
// user deletes, clears, or marks a notification read inside the sheet while
// its banner countdown was still running, retire its live toast immediately
// so it never resurfaces when the sheet closes.
subscribeNotificationHistory(() => {
	if (historyBackedIds.size === 0 || toasts.length === 0) return;
	const unreadById = new Map(listNotificationHistory().map(entry => [entry.id, !entry.read]));
	dismissActionToastWhere(toast => {
		if (!historyBackedIds.has(toast.id)) return false;
		return unreadById.get(toast.id) !== true;
	});
});

function emit(): void {
	for (const listener of listeners) listener();
}

export function getToasts(): readonly ActionToast[] {
	return toasts;
}

export type ActionToastInput = Omit<ActionToast, "id" | "expiresAt" | "kind"> & {
	kind?: ActionToastKind;
	/** Override the kind-derived lifetime (Infinity keeps it until dismissed). */
	ttlMs?: number;
	/** Record the bell row without placing a live card. */
	historyOnly?: boolean;
	/** Show the live corner toast without writing a permanent Notification Center history row. */
	ephemeral?: boolean;
	/** Initial read state for the history row. */
	read?: boolean;
};

/** Show a toast. Repeated sources replace their earlier content. */
export function pushActionToast(toast: ActionToastInput): number {
	// The id is the HISTORY's, not a counter owned here: the note it becomes
	// keeps this id, and a counter that restarts at 0 hands the first note after
	// a restart an id the stored history already owns — which the store refuses
	// as a duplicate, so the note never reached the bell.
	const id = nextNotificationHistoryId();
	const kind = toast.kind ?? "info";
	const dedupeKey = toast.dedupeKey ?? `message:${toast.message}`;
	const { ttlMs, historyOnly, ephemeral, read, ...rest } = toast;
	const createdAt = Date.now();
	const next: ActionToast = {
		...rest,
		kind,
		id,
		expiresAt: createdAt + (ttlMs ?? ttlFor(kind, toast.priority ?? "default")),
	};
	const previousLive = historyOnly
		? undefined
		: toasts.find(previous => (previous.dedupeKey ?? `message:${previous.message}`) === dedupeKey);
	if (!historyOnly) {
		const retained = toasts.filter(previous => {
			const previousKey = previous.dedupeKey ?? `message:${previous.message}`;
			if (previousKey !== dedupeKey) return true;
			pausedRemaining.delete(previous.id);
			historyBackedIds.delete(previous.id);
			return false;
		});
		retained.push(next);
		while (retained.length > MAX_ACTION_TOASTS) {
			const transient = retained.findIndex(previous => previous.kind !== "error");
			const [evicted] = retained.splice(transient >= 0 ? transient : 0, 1);
			if (evicted) {
				pausedRemaining.delete(evicted.id);
				historyBackedIds.delete(evicted.id);
			}
		}
		toasts = retained;
	}
	if (!ephemeral || historyOnly) {
		if (!historyOnly && !read) historyBackedIds.add(id);
		recordNotificationHistory({
			id,
			kind,
			origin: next.origin,
			priority: next.priority,
			group: next.group,
			url: next.url,
			actions: next.actions,
			channel: next.channel,
			silenced: next.silenced,
			i18n: next.i18n,
			sessionId: next.sessionId,
			meta: next.meta,
			// History requires a headline even when the toast was message-only; the
			// views translate this placeholder, so a reader sees their language.
			title: next.title ?? UNTITLED_NOTE_TITLE,
			message: next.message,
			details: next.details,
			source: dedupeKey,
			createdAt,
			read,
			replaced: previousLive?.kind === kind,
		});
		// A live progress card replacing itself is the same unread news. Drop the
		// previous unread row so retry ticks do not pile up in the bell; a later
		// severity change (retrying → failed) still keeps both rows.
		if (previousLive && previousLive.kind === kind) {
			removeNotificationHistoryEntry(previousLive.id);
		}
	}
	if (!historyOnly) emit();
	return id;
}

/** Freeze the remaining lifetime and publish an infinite deadline so the view drops its timer. */
export function pauseActionToast(id: number): void {
	const toast = toasts.find(t => t.id === id);
	if (!toast || pausedRemaining.has(id) || !Number.isFinite(toast.expiresAt)) return;
	pausedRemaining.set(id, Math.max(0, toast.expiresAt - Date.now()));
	toasts = toasts.map(t => (t.id === id ? { ...t, expiresAt: Number.POSITIVE_INFINITY } : t));
	emit();
}

/** Resume from the frozen remainder; unknown or unpaused ids are no-ops. */
export function resumeActionToast(id: number): void {
	const remaining = pausedRemaining.get(id);
	if (remaining === undefined) return;
	pausedRemaining.delete(id);
	toasts = toasts.map(t => (t.id === id ? { ...t, expiresAt: Date.now() + remaining } : t));
	emit();
}

/** Give a toast a new lifetime from now (e.g. when the window regains focus). */
export function setActionToastTtl(id: number, ttlMs: number): void {
	if (!toasts.some(t => t.id === id)) return;
	toasts = toasts.map(t => (t.id === id ? { ...t, expiresAt: Date.now() + ttlMs } : t));
	emit();
}

/** Drop one by id (the toast's own timer fired, or it was clicked). */
export function dismissActionToast(id: number): void {
	pausedRemaining.delete(id);
	historyBackedIds.delete(id);
	if (!toasts.some(t => t.id === id)) return;
	toasts = toasts.filter(t => t.id !== id);
	emit();
}

/** Clear a recovered source without disturbing unrelated persistent errors. */
export function dismissActionToastSource(dedupeKey: string): void {
	dismissActionToastWhere(toast => toast.dedupeKey === dedupeKey);
}

/** Clear every live toast matching a predicate (single pass over `toasts`). */
export function dismissActionToastWhere(predicate: (toast: ActionToast) => boolean): void {
	let kept: ActionToast[] | null = null;
	for (let i = 0; i < toasts.length; i++) {
		const toast = toasts[i]!;
		if (predicate(toast)) {
			if (!kept) kept = toasts.slice(0, i);
			pausedRemaining.delete(toast.id);
			historyBackedIds.delete(toast.id);
		} else if (kept) {
			kept.push(toast);
		}
	}
	if (!kept) return;
	toasts = kept;
	emit();
}

/** Clear any stale turn-completion toast for a session that just resumed work
 *  or opened a waiting question. */
export function dismissSessionCompletionToast(sessionId: string): void {
	dismissActionToastWhere(
		toast =>
			toast.sessionId === sessionId &&
			(toast.dedupeKey === "notify:completion" || toast.dedupeKey === `notify:completion:${sessionId}`),
	);
}

export function subscribeActionToasts(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
