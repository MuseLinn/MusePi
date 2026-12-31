/**
 * Desktop notification prefs + dispatch (Settings → 通知与音效).
 *
 * openchamber parity: a delivery switch (master + focused mode), four
 * event toggles (completion / subtask / error / question) and per-event
 * title/message templates with {variable} substitution. All prefs are
 * renderer-local (localStorage), matching the sound/motion prefs.
 * The store (session-store.ts) is the single dispatch site: every
 * stream event that maps to a notification fires here.
 */

import { type ActionToastKind, pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { inQuietHours, type SfxEvent, sfxFor, soundEnabled } from "@musepi/client-core/src/lib/sfx";
import { incrementBadge, isHarmonyShell, isNativeShell, notificationLink } from "./capacitor";
import type { ScheduledRunNote } from "./scheduled-note";

/**
 * Notification events (Settings → 通知与音效).
 *
 * `cron` is a switch of its own rather than riding `completion`/`error`: a
 * routine firing every hour is a different promise from a chat turn finishing,
 * and the reference centre gives a scheduled job its own channel for exactly
 * that reason. Its copy is the run's own text, so it has no template fields —
 * the settings page lists the switch and leaves it out of the template grid.
 */
const EVENTS = ["completion", "subtask", "error", "question", "cron"] as const;
export type NotifyEvent = (typeof EVENTS)[number];
/** The events that carry editable copy. `cron` is excluded by construction. */
export type TemplatedEvent = Exclude<NotifyEvent, "cron">;
export const NOTIFY_EVENTS: readonly NotifyEvent[] = EVENTS;
export const TEMPLATED_EVENTS: readonly TemplatedEvent[] = ["completion", "subtask", "error", "question"];

export interface NotifyTemplate {
	title: string;
	message: string;
}
/** Every event has an entry so `renderNotification` can index by event; the
 *  cron one is never rendered from a template, and the settings grid skips it. */
export type NotifyTemplates = Record<NotifyEvent, NotifyTemplate>;

const NOTIFY_KEY = "musepi-gui-notify";
const FOCUSED_KEY = "musepi-gui-notify-focused";
const SOUND_KEY = "musepi-gui-notify-sound";
const TOAST_KEY = "musepi-gui-notify-toast";
const EVENTS_KEY = "musepi-gui-notify-events";
const TEMPLATES_KEY = "musepi-gui-notify-templates";

/** Default templates — openchamber's defaults, localized (zh-CN is the
 *  primary locale; English mirrors the openchamber originals). */
const DEFAULT_EN: NotifyTemplates = {
	completion: { title: "{agent_name} is ready", message: "{model_name} completed the task" },
	subtask: { title: "{agent_name} is ready", message: "{model_name} completed the task" },
	error: { title: "Tool error", message: "{last_message}" },
	question: { title: "Input needed", message: "{last_message}" },
	// Never rendered: a routine's note carries the run's own text. Present so the
	// record stays total and a future template cannot land on a missing key.
	cron: { title: "", message: "" },
};
const DEFAULT_ZH: NotifyTemplates = {
	completion: { title: "{agent_name} 已完成", message: "{model_name} 已完成任务" },
	subtask: { title: "{agent_name} 已完成", message: "{model_name} 已完成任务" },
	error: { title: "工具错误", message: "{last_message}" },
	question: { title: "需要输入", message: "{last_message}" },
	cron: { title: "", message: "" },
};

function isZh(): boolean {
	try {
		return document.documentElement.lang.startsWith("zh");
	} catch {
		return true;
	}
}

/** Placeholder text for an event/field that has no user override. */
export function defaultTemplate(event: NotifyEvent, field: keyof NotifyTemplate): string {
	return (isZh() ? DEFAULT_ZH : DEFAULT_EN)[event][field];
}

export function notifyEnabled(): boolean {
	try {
		return localStorage.getItem(NOTIFY_KEY) !== "0";
	} catch {
		return true;
	}
}

/** true = also notify while the window is focused (openchamber "always"). */
export function notifyWhileFocused(): boolean {
	try {
		return localStorage.getItem(FOCUSED_KEY) === "1";
	} catch {
		return false;
	}
}

/** true = the OS plays the notification sound; false (default) = the in-app
 *  palette cue plays instead, so an event is never heard twice. */
export function notifySoundEnabled(): boolean {
	try {
		return localStorage.getItem(SOUND_KEY) === "1";
	} catch {
		return false;
	}
}

export function setNotifySoundEnabled(enabled: boolean): void {
	try {
		localStorage.setItem(SOUND_KEY, enabled ? "1" : "0");
	} catch {
		// storage unavailable
	}
}

/** In-app bottom-right toast, on by default. It mirrors a delivered
 *  notification event even when the system notification is suppressed by
 *  focus, so the result is still visible inside the window. */
export function inAppToastEnabled(): boolean {
	try {
		return localStorage.getItem(TOAST_KEY) !== "0";
	} catch {
		return true;
	}
}

export function setInAppToastEnabled(enabled: boolean): void {
	try {
		localStorage.setItem(TOAST_KEY, enabled ? "1" : "0");
	} catch {
		// storage unavailable
	}
}

/** Toast tint per notification event. */
const TOAST_KIND: Record<NotifyEvent, ActionToastKind> = {
	completion: "success",
	subtask: "success",
	error: "error",
	question: "warning",
	// Only reached if a cron note ever went through this path; a scheduled run
	// sets its own kind from its outcome.
	cron: "info",
};

/** Notification events reuse the shared sound palette. */
const NOTIFY_SFX: Record<NotifyEvent, SfxEvent> = {
	completion: "complete",
	subtask: "subtask",
	error: "error",
	question: "question",
	cron: "complete",
};

/** The palette event a desktop notification uses. */
export function notifySfxEvent(event: NotifyEvent): SfxEvent {
	return NOTIFY_SFX[event];
}

export function eventEnabled(event: NotifyEvent): boolean {
	try {
		const raw = localStorage.getItem(EVENTS_KEY);
		if (!raw) return true;
		const parsed = JSON.parse(raw) as Partial<Record<NotifyEvent, boolean>>;
		return parsed[event] !== false;
	} catch {
		return true;
	}
}

export function saveEventPrefs(prefs: Record<NotifyEvent, boolean>): void {
	try {
		localStorage.setItem(EVENTS_KEY, JSON.stringify(prefs));
	} catch {
		// storage unavailable
	}
}

/** User overrides — empty fields fall back to defaultTemplate at render. */
export function loadNotifyTemplates(): NotifyTemplates {
	const out: NotifyTemplates = {
		completion: { title: "", message: "" },
		subtask: { title: "", message: "" },
		error: { title: "", message: "" },
		question: { title: "", message: "" },
		cron: { title: "", message: "" },
	};
	try {
		const raw = localStorage.getItem(TEMPLATES_KEY);
		if (!raw) return out;
		const parsed = JSON.parse(raw) as Partial<NotifyTemplates>;
		for (const ev of EVENTS) {
			const tpl = parsed[ev];
			if (tpl && typeof tpl === "object") {
				if (typeof tpl.title === "string") out[ev].title = tpl.title;
				if (typeof tpl.message === "string") out[ev].message = tpl.message;
			}
		}
	} catch {
		// fall back to empty (defaults render)
	}
	return out;
}

export function saveNotifyTemplates(templates: NotifyTemplates): void {
	try {
		localStorage.setItem(TEMPLATES_KEY, JSON.stringify(templates));
	} catch {
		// storage unavailable
	}
}

/** Template variables — openchamber parity. Unresolvable variables
 *  (worktree, branch) render empty: the GUI has no git context source. */
export interface NotifyContext {
	projectName?: string;
	worktree?: string;
	branch?: string;
	sessionName?: string;
	agentName?: string;
	modelName?: string;
	lastMessage?: string;
}

/** Template variable name → context field (openchamber snake_case names). */
const VAR_MAP: Record<string, keyof NotifyContext> = {
	project_name: "projectName",
	worktree: "worktree",
	branch: "branch",
	session_name: "sessionName",
	agent_name: "agentName",
	model_name: "modelName",
	last_message: "lastMessage",
};

export function renderTemplate(template: string, ctx: NotifyContext): string {
	return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
		const key = VAR_MAP[name];
		if (!key) return "";
		const value = ctx[key];
		return typeof value === "string" && value.length > 0 ? value : "";
	});
}

/** Minimal document surface the focus gate reads (SSR / test friendly). */
export interface FocusReport {
	hidden?: boolean;
	hasFocus?: () => boolean;
}

/**
 * Whether the window no longer has the user's attention — i.e. whether a
 * toast can still surprise them.
 *
 * `hidden` covers minimized / another virtual desktop / background tab.
 * `hasFocus` covers the far more common case the old gate missed (issue #14):
 * the window is VISIBLE but the user clicked away to a browser or editor.
 * `visibilityState !== "hidden"` treated that as "the user is right here" and
 * suppressed the notification, so "enable notifications" produced no desktop
 * toast for exactly the sessions the user walked away from.
 */
export function documentUnfocused(doc: FocusReport | undefined): boolean {
	if (!doc) return true;
	if (doc.hidden) return true;
	return typeof doc.hasFocus !== "function" || !doc.hasFocus();
}

/** Event gating: master switch + event toggle + focus mode. */
export function shouldNotify(event: NotifyEvent, doc?: FocusReport): boolean {
	if (!notifyEnabled() || !eventEnabled(event)) return false;
	// Suppress only when the window really holds focus (issue #14) — a
	// visible-but-unfocused window still delivers.
	if (!notifyWhileFocused() && !documentUnfocused(doc ?? ambientDocument())) return false;
	return true;
}

function ambientDocument(): FocusReport | undefined {
	if (typeof document === "undefined") return undefined;
	return document as unknown as FocusReport;
}

/** Session the reader currently has open. Null when no conversation is in view. */
let viewedNotifySessionId: string | null = null;

/** Tell the dispatcher which conversation is on screen, so a note about that
 *  same session can stay quiet while the transcript is already visible. */
export function setViewedNotifySession(sessionId: string | null): void {
	viewedNotifySessionId = sessionId;
}

/** True when the window holds focus and the named session is the one on screen. */
export function viewingNotifySession(sessionId: string | undefined, doc?: FocusReport): boolean {
	if (!sessionId || viewedNotifySessionId !== sessionId) return false;
	return !documentUnfocused(doc ?? ambientDocument());
}

/** Live-stack identity for a dispatcher event, scoped to its session when known. */
export function notifyDedupeKey(event: NotifyEvent, sessionId?: string): string {
	return sessionId ? `notify:${event}:${sessionId}` : `notify:${event}`;
}

/** OS replacement tag: same event+session replaces, different sessions coexist. */
export function notifyOsTag(event: NotifyEvent, sessionId?: string): string {
	return sessionId ? `omp-${event}-${sessionId}` : `omp-${event}`;
}

/** Render the title/body for an event without applying delivery gates. */
export function renderNotification(event: NotifyEvent, ctx: NotifyContext): { title: string; body: string } {
	const tpl = loadNotifyTemplates()[event];
	const title = renderTemplate(tpl.title || defaultTemplate(event, "title"), ctx);
	const body = renderTemplate(tpl.message || defaultTemplate(event, "message"), ctx);
	return { title, body };
}

/** Build the title/body for an event, or null when gated out. */
export function buildNotification(
	event: NotifyEvent,
	ctx: NotifyContext,
	doc?: FocusReport,
): { title: string; body: string } | null {
	if (!shouldNotify(event, doc)) return null;
	return renderNotification(event, ctx);
}

/** Electron preload bridge (present inside the desktop shell). */
interface ElectronNotifier {
	showNotification?: (
		title: string,
		body: string,
		options?: { silent?: boolean; tag?: string; sessionId?: string },
	) => Promise<{ ok?: boolean; reason?: string } | undefined>;
	onNotificationFailed?: (cb: (detail: { title: string; body: string; reason: string }) => void) => () => void;
	onNotificationActivated?: (cb: (detail: { sessionId?: string }) => void) => () => void;
}

function electronNotifier(): ElectronNotifier | undefined {
	if (typeof window === "undefined") return undefined;
	return (window as unknown as { electronAPI?: ElectronNotifier }).electronAPI;
}

/** Dispatch one notification (session-store calls this on stream events).
 *  Inside the desktop shell the renderer's HTML5 Notification API does not
 *  surface on macOS, so notifications route through the main process
 *  (preload → ipcMain). Plain browsers fall back to the Web API.
 *
 *  The same content mirrors into the bottom-right in-app toast stack whenever
 *  notifications for that event are enabled — including while the window is
 *  focused, where the system notification is deliberately suppressed.
 *
 *  One sound per event: when the system notification sound is enabled the OS
 *  plays it and the in-app cue stays silent; otherwise the mapped palette cue
 *  plays (even when desktop notifications are off, so completion is still
 *  audible). Pass `{ silent: true }` only when the caller already played a
 *  cue and wants no second sound. */
export function dispatchNotification(
	event: NotifyEvent,
	ctx: NotifyContext,
	options?: {
		silent?: boolean;
		/** The conversation this note came from. Without it the centre row
		 *  cannot offer its "go to chat" jump or act on the session. */
		sessionId?: string;
		/** Producer-specific ids a surface can act on (an approval's request
		 *  id, the sender's bot identity). Bounded by the history store. */
		meta?: Readonly<Record<string, string>>;
		/** Technical context under the body (an approval's full prompt). */
		details?: string;
		/** Stable identity replacing the shared per-event key, for notes that
		 *  are one specific ask rather than the latest of their kind. */
		dedupeKey?: string;
	},
): void {
	const content = renderNotification(event, ctx);
	const unfocused = documentUnfocused(ambientDocument());
	const viewing = viewingNotifySession(options?.sessionId);
	const quiet = inQuietHours();
	const dedupeKey = options?.dedupeKey ?? notifyDedupeKey(event, options?.sessionId);
	// Watching the conversation that raised the note: the transcript is the
	// notice. Keep a read history row so the bell does not badge, and skip
	// the live card, the OS banner, and the cue unless the reader opted into
	// focused notifications.
	if (viewing && !notifyWhileFocused()) {
		if (notifyEnabled() && eventEnabled(event)) {
			pushActionToast({
				kind: TOAST_KIND[event],
				title: content.title,
				message: content.body,
				details: options?.details,
				sessionId: options?.sessionId,
				meta: options?.meta,
				dedupeKey,
				historyOnly: true,
				read: true,
			});
		}
		return;
	}
	if (notifyEnabled() && eventEnabled(event) && inAppToastEnabled()) {
		pushActionToast({
			kind: TOAST_KIND[event],
			title: content.title,
			message: content.body,
			details: options?.details,
			sessionId: options?.sessionId,
			meta: options?.meta,
			dedupeKey,
			// Unfocused notifications stay until the user returns to the window;
			// focused ones follow the normal transient lifetime.
			ttlMs: unfocused ? Number.POSITIVE_INFINITY : undefined,
		});
	}
	const systemSound = notifySoundEnabled() && notifyEnabled() && soundEnabled() && !quiet;
	const callerSilent = options?.silent === true;
	if (!callerSilent && !systemSound && !quiet && shouldPlayNotifyCue(event, options?.sessionId)) {
		sfxFor(NOTIFY_SFX[event]);
	}
	if (quiet) return;
	deliverDesktopNotification(event, content, callerSilent || !systemSound, options?.sessionId);
}

/** Coalesce bursty per-event notification sounds (e.g. parallel subtasks or
 *  repeated tool errors) within a 2.5s window per session so long sessions
 *  never spam overlapping audio cues. */
const SFX_COALESCE_MS = 2500;
const lastCuePlayedAt = new Map<string, number>();

function shouldPlayNotifyCue(event: NotifyEvent, sessionId?: string): boolean {
	const key = `${event}:${sessionId ?? "global"}`;
	const now = Date.now();
	const prev = lastCuePlayedAt.get(key) ?? 0;
	if (now - prev < SFX_COALESCE_MS) return false;
	lastCuePlayedAt.set(key, now);
	return true;
}

/**
 * One finished scheduled run, as its own note.
 *
 * Deliberately not `dispatchNotification("completion", …)`: that path stamps
 * a completion key shared by every session in the app, so
 * a routine's result replaced the previous one in the center and its origin
 * read as "app". The note built by `scheduled-note.ts` carries the task's name,
 * what the run said, and the conversation it landed in, and groups by task.
 *
 * It has its own switch (Settings → 通知与音效 → 例行任务) because a routine
 * firing every hour is a different promise from a chat turn finishing. The
 * switch gates the note; the sound follows the outcome.
 */
export function dispatchScheduledRun(note: ScheduledRunNote): void {
	// One switch for every routine, not the chat completion/error ones: a
	// schedule firing hourly is its own promise, and a reader who silences it
	// does not mean "silence my chats too".
	const event: NotifyEvent = "cron";
	const content = { title: note.title, body: note.message };
	const unfocused = documentUnfocused(ambientDocument());
	const viewing = viewingNotifySession(note.sessionId);
	if (viewing && !notifyWhileFocused()) {
		if (notifyEnabled() && eventEnabled(event)) {
			pushActionToast({
				kind: note.kind,
				title: note.title,
				message: note.message,
				details: note.details,
				dedupeKey: note.dedupeKey,
				origin: note.origin,
				channel: note.channel,
				group: note.group,
				sessionId: note.sessionId,
				meta: note.meta,
				historyOnly: true,
				read: true,
			});
		}
		return;
	}
	if (inQuietHours()) {
		if (notifyEnabled() && eventEnabled(event) && inAppToastEnabled()) {
			pushActionToast({
				kind: note.kind,
				title: note.title,
				message: note.message,
				details: note.details,
				dedupeKey: note.dedupeKey,
				origin: note.origin,
				channel: note.channel,
				group: note.group,
				sessionId: note.sessionId,
				meta: note.meta,
				ttlMs: unfocused ? Number.POSITIVE_INFINITY : undefined,
			});
		}
		return;
	}
	if (notifyEnabled() && eventEnabled(event) && inAppToastEnabled()) {
		pushActionToast({
			kind: note.kind,
			title: note.title,
			message: note.message,
			details: note.details,
			dedupeKey: note.dedupeKey,
			origin: note.origin,
			channel: note.channel,
			group: note.group,
			sessionId: note.sessionId,
			meta: note.meta,
			ttlMs: unfocused ? Number.POSITIVE_INFINITY : undefined,
		});
	}
	// The cue follows the outcome, not the switch: one toggle, two sounds.
	const cue: SfxEvent = note.kind === "error" ? "error" : "complete";
	const systemSound = notifySoundEnabled() && notifyEnabled() && soundEnabled() && !inQuietHours();
	if (!systemSound) sfxFor(cue);
	deliverDesktopNotification(event, content, !systemSound, note.sessionId);
}

/** The system-notification half, shared by every dispatch site above. */
function deliverDesktopNotification(
	event: NotifyEvent,
	content: { title: string; body: string },
	silent: boolean,
	sessionId?: string,
): void {
	if (typeof window === "undefined") return;
	const built = shouldNotify(event) ? content : null;
	if (!built) return;
	// Capacitor shells have no Electron bridge and the Web Notification API
	// does not surface on Android WebViews — without this branch every
	// approval/error/completion note silently vanished on mobile while the
	// permission prompt (MobileSettings) and tap routing (capacitor.ts)
	// implied otherwise. Native ids are per-event (see
	// NATIVE_NOTIFICATION_IDS), mirroring the desktop tag `omp-${event}`:
	// same source replaces, different sources coexist — a completion must
	// never overwrite a still-waiting approval card.
	if (isHarmonyShell()) {
		try {
			const uri = sessionId ? `musepi://session/${sessionId}` : (notificationLink() ?? "musepi://chat");
			const id = nativeNotificationId(event, sessionId);
			window.harmonyNative?.notify?.(built.title, built.body, uri, id);
			if (!postedNativeIds.has(id)) {
				postedNativeIds.add(id);
				void incrementBadge();
			}
		} catch {
			// notifications denied — in-app toast already surfaced while focused
		}
		return;
	}
	if (isNativeShell()) {
		void deliverCapacitorNotification(built, event, sessionId);
		return;
	}
	const notifier = electronNotifier();
	if (notifier?.showNotification) {
		void notifier
			.showNotification(built.title, built.body, {
				silent,
				tag: notifyOsTag(event, sessionId),
				sessionId,
			})
			.then(result => {
				if (result?.ok === false) {
					console.warn("[notify] notification disabled:", result.reason);
				}
			})
			.catch(() => {});
		return;
	}
	// Read the constructor off window, not the bare global: DOM shims can
	// leave a window.Notification key whose value is undefined, and probing
	// `in` while dereferencing the global crashes the caller's flush.
	const Notifier = window.Notification;
	if (Notifier?.permission !== "granted") return;
	try {
		new Notifier(built.title, { body: built.body, tag: notifyOsTag(event, sessionId), silent });
	} catch {
		// permission revoked mid-flight
	}
}

/**
 * Stable native notification id per dispatcher event — the Android
 * counterpart of the desktop Web Notification tag (`omp-${event}`) and the
 * toast dedupe key (`notify:${event}`): re-posting the same event replaces
 * its card, different events coexist. Id 1 belongs to the settled-reply
 * watcher in app.tsx (MOBILE_NOTIFICATION_ID), so the map starts at 2.
 */
const NATIVE_NOTIFICATION_IDS: Record<NotifyEvent, number> = {
	completion: 2,
	subtask: 3,
	error: 4,
	question: 5,
	cron: 6,
};

/** Stable native id for one event, mixed with the session when the note names one. */
export function nativeNotificationId(event: NotifyEvent, sessionId?: string): number {
	const base = NATIVE_NOTIFICATION_IDS[event];
	if (!sessionId) return base;
	let hash = base * 1_000_003;
	for (let i = 0; i < sessionId.length; i++) {
		hash = (hash * 33 + sessionId.charCodeAt(i)) | 0;
	}
	const id = Math.abs(hash);
	if (id < 2 || id === base) return id + 10_000;
	return id;
}

const postedNativeIds = new Set<number>();

/** Test-only: drop viewed-session, cue, and native-id state between cases. */
export function resetNotifyRuntimeForTest(): void {
	viewedNotifySessionId = null;
	lastCuePlayedAt.clear();
	postedNativeIds.clear();
}

/**
 * Post one note through the Capacitor shell (Android/iOS WebView). The
 * plugin module is imported lazily so desktop/web bundles never pull it.
 * The tap payload routes through the same DEEP_LINK_EVENT as musepi://
 * links: a session-scoped note carries `musepi://session/<id>` (the app
 * listener lands on the chat surface), a session-less one falls back to
 * the connect link the shell registered.
 */
async function deliverCapacitorNotification(
	content: { title: string; body: string },
	event: NotifyEvent,
	sessionId?: string,
): Promise<void> {
	try {
		// Registry first (the badgeBridge pattern in capacitor.ts): once the
		// plugin module has been imported anywhere in the shell it registers
		// itself here, and the registry object is the same plugin instance.
		// The dynamic import remains the cold-start path.
		const { LocalNotifications } = await import("@capacitor/local-notifications");
		const registered = (
			window.Capacitor as unknown as
				| {
						Plugins?: { LocalNotifications?: typeof LocalNotifications };
				  }
				| undefined
		)?.Plugins?.LocalNotifications;
		const plugin = registered ?? LocalNotifications;
		const link = sessionId ? `musepi://session/${sessionId}` : notificationLink();
		const id = nativeNotificationId(event, sessionId);
		await plugin.schedule({
			notifications: [
				{
					id,
					title: content.title,
					body: content.body,
					smallIcon: "ic_stat_musepi",
					// Must match `SESSION_CHANNEL_ID` in the Android
					// MainActivity (same channel the settled-reply watcher uses).
					channelId: "musepi-session",
					extra: link ? { link } : undefined,
				},
			],
		});
		if (!postedNativeIds.has(id)) {
			postedNativeIds.add(id);
			void incrementBadge();
		}
	} catch {
		// permission revoked / plugin unavailable — the in-app toast already
		// carried this note while focused; background loss stays silent.
	}
}

/** Sequence for test sends: each press is its own note (see below). */
let testNotificationSeq = 0;

/** Settings → 通知与音效 → 发送测试通知. Resolves with delivery outcome so
 *  the settings UI can surface success/failure instead of staying silent. */
export function sendTestNotification(): Promise<{ ok: boolean; reason?: string }> {
	if (typeof window === "undefined") return Promise.resolve({ ok: false, reason: "unsupported" });
	const title = isZh() ? "测试通知" : "Test notification";
	const body = isZh() ? "通知设置已生效" : "Notifications are working";
	// The test exercises both surfaces the notification pipeline can use:
	// the system notification below and the bottom-right in-app toast.
	// Every press gets its OWN dedupe key (under one shared group): a single
	// shared key replaced the previous card on each press, so clicking
	// repeatedly never showed the deck stack the button exists to demonstrate.
	if (inAppToastEnabled()) {
		testNotificationSeq += 1;
		pushActionToast({
			kind: "info",
			title,
			message: body,
			dedupeKey: `notify:test:${testNotificationSeq}`,
			group: "notify:test",
		});
	}
	const silent = !notifySoundEnabled();
	if (isHarmonyShell()) {
		if (typeof window.harmonyNative?.notify !== "function") {
			return Promise.resolve({ ok: false, reason: "unsupported" });
		}
		try {
			window.harmonyNative.notify(title, body, "musepi://chat", 1);
			return Promise.resolve({ ok: true });
		} catch (err) {
			return Promise.resolve({ ok: false, reason: err instanceof Error ? err.message : String(err) });
		}
	}
	if (isNativeShell()) {
		return deliverCapacitorNotification({ title, body }, "completion").then(
			() => ({ ok: true }),
			err => ({ ok: false, reason: err instanceof Error ? err.message : String(err) }),
		);
	}
	const notifier = electronNotifier();
	if (notifier?.showNotification) {
		const { promise, resolve } = Promise.withResolvers<{ ok: boolean; reason?: string }>();
		let settled = false;
		const finish = (ok: boolean, reason?: string) => {
			if (settled) return;
			settled = true;
			unsubscribe?.();
			resolve({ ok, reason });
		};
		// Main-process delivery can fail asynchronously (macOS unsigned
		// apps → 'failed' event); surface that reason here.
		const unsubscribe = notifier.onNotificationFailed?.(detail => {
			if (detail.title === title && detail.body === body) finish(false, detail.reason);
		});
		void notifier
			.showNotification(title, body, { silent })
			.then((result: unknown) => {
				const r = result as { ok?: boolean; reason?: string } | undefined;
				if (r && r.ok === false) finish(false, r.reason ?? "unauthorized");
				else finish(true);
			})
			.catch(() => finish(false, "ipc-error"));
		// 'failed' fires async after a successful invoke; give it a window
		// before declaring success.
		setTimeout(() => finish(true), 3000);
		return promise;
	}
	const Notifier = window.Notification;
	if (!Notifier) return Promise.resolve({ ok: false, reason: "unsupported" });
	const request =
		Notifier.permission === "default" ? Notifier.requestPermission() : Promise.resolve(Notifier.permission);
	return request.then(permission => {
		if (permission !== "granted") return { ok: false, reason: permission };
		try {
			new Notifier(title, { body, tag: "omp-test", silent });
			return { ok: true };
		} catch (err) {
			return { ok: false, reason: err instanceof Error ? err.message : String(err) };
		}
	});
}
