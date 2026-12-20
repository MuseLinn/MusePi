/**
 * Task-center two-tier state bridge (2026-11-08).
 *
 * The destination's LEFT PANEL lives in the app's sidebar slot (the same
 * place the home session list uses), while ScheduledTasksPage owns the main
 * surface. They are separate React subtrees, so they share one snapshot and
 * one action channel here — no second `cron.list` poll, no duplicated
 * selection state.
 *
 * The snapshot is deliberately a small projection (id/name/enabled/cwd/
 * lastStatus): the page keeps its full CronTask objects and run history.
 */
import type { TaskCenterView } from "./scheduled-task-types";

interface TaskNavItem {
	id: string;
	name: string;
	enabled: boolean;
	cwd: string;
	lastStatus?: string;
	/** The bot this task belongs to, if any. Carried so the panel can group by
	 *  OWNER rather than by folder: a bot's routines are the bot's, and it uses
	 *  one folder no matter where it works. */
	botId?: string;
	/** Epoch ms end bound; the panel marks the row ended once it passes. */
	endsAt?: number;
}

export interface TaskNavSession {
	id: string;
	label: string;
	cwd?: string;
	working: boolean;
	needsYou: boolean;
	failed: boolean;
}

export type TaskTemplateKey = "nightly" | "errors" | "standup" | "deploy";

export interface TaskNavSnapshot {
	tasks: readonly TaskNavItem[];
	/** Active live sessions (running / needs-you / failed) surfaced in the
	 *  task center's left panel so it stays useful even with zero cron tasks. */
	activeSessions?: readonly TaskNavSession[];
	/** Bot id → name, for the panel's headings. Published by the page because
	 *  it already holds the RPC connection: the panel is a projection, not a
	 *  second fetch site. */
	botNames: Readonly<Record<string, string>>;
	selectedId: string | null;
	view: TaskCenterView;
	busy: boolean;
}

export type TaskNavAction =
	| { type: "select"; id: string }
	| { type: "new" }
	| { type: "newTemplate"; key: TaskTemplateKey }
	| { type: "openSession"; id: string }
	| { type: "view"; view: TaskCenterView }
	| { type: "refresh" };

const EMPTY: TaskNavSnapshot = {
	tasks: [],
	activeSessions: [],
	botNames: {},
	selectedId: null,
	view: "board",
	busy: false,
};
let snapshot: TaskNavSnapshot = EMPTY;
const stateListeners = new Set<() => void>();
const actionListeners = new Set<(action: TaskNavAction) => void>();
/**
 * An action emitted while the page is not mounted. Hover-peek renders the
 * panel beside a different destination, and the destination swap mounts the
 * page ~150ms later; retaining the last action lets the row click that
 * committed the swap still open the task it named. Last write wins.
 */
let pendingAction: TaskNavAction | null = null;

export function publishTaskNav(next: TaskNavSnapshot): void {
	snapshot = next;
	for (const listener of stateListeners) listener();
}

export function readTaskNav(): TaskNavSnapshot {
	return snapshot;
}

export function subscribeTaskNav(listener: () => void): () => void {
	stateListeners.add(listener);
	return () => stateListeners.delete(listener);
}

export function emitTaskNavAction(action: TaskNavAction): void {
	if (actionListeners.size === 0) {
		pendingAction = action;
		return;
	}
	pendingAction = null;
	for (const listener of actionListeners) listener(action);
}

export function subscribeTaskNavAction(listener: (action: TaskNavAction) => void): () => void {
	actionListeners.add(listener);
	const pending = pendingAction;
	if (pending) {
		pendingAction = null;
		listener(pending);
	}
	return () => actionListeners.delete(listener);
}

/** Reset on unmount so a later visit cannot flash the previous session's
 *  task list before the page publishes its first snapshot. */
export function clearTaskNav(): void {
	publishTaskNav(EMPTY);
}

/** The shell's window event for "show the task center on this task".
 *  `app.tsx` owns the destination; a note, a card or a menu only names the
 *  task, which is why this is an event rather than a callback threaded down. */
const OPEN_SCHEDULED_TASK_EVENT = "musepi-open-scheduled-task";

export function openScheduledTask(id: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(OPEN_SCHEDULED_TASK_EVENT, { detail: { id } }));
}

/** Same event, creation flavor: show the task center with a fresh editor
 *  whose destination bot is already chosen (a bot surface's "new routine"
 *  jump). The nonce lets a repeat click on the same bot reopen the editor. */
export function openScheduledTaskNewForBot(botId: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(OPEN_SCHEDULED_TASK_EVENT, { detail: { newBotId: botId, nonce: Date.now() } }));
}
