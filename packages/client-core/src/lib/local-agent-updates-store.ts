/**
 * Shared client store for local-agent CLI update checks & background updates.
 *
 * WeakMap-scoped per `RpcClient`, matching `usage-quota-store.ts`:
 * - Non-blocking startup check 15s after first subscribe.
 * - Periodic refresh every 30m while the document is visible.
 * - Fast 2s polling while any row is `waiting` or `updating`.
 * - Per-key dismissed versions persisted under `musepi-cli-update-dismissed`.
 * - Automatically refreshes `getLocalAgentsController(rpc)` when any job lands
 *   in `updated` so version numbers update everywhere immediately.
 */

import { getLocalAgentsController } from "./local-agents-store";
import type { RpcClient } from "./rpc";

export type CliUpdateState = "available" | "waiting" | "updating" | "updated" | "failed";
export type CliUpdatePhase = "waiting_turn" | "draining" | "running" | "verifying";

export interface CliUpdateRowView {
	key: string;
	engineId: string;
	name: string;
	current: string;
	latest: string;
	state: CliUpdateState;
	phase?: CliUpdatePhase;
	startedAt?: number;
	lastLine?: string;
	outputTail?: readonly string[];
	waitingFor?: string;
	command: string;
	manual?: boolean;
	installKind: "managed" | "self" | "npm" | "brew-cask" | "manual";
	version?: string;
	reason?: string;
}

export interface LocalAgentUpdatesSnapshot {
	rows: CliUpdateRowView[];
	loaded: boolean;
	checking: boolean;
	error: string | null;
	dismissed: Record<string, string>;
	/** Session-only hidden scope per key so active/done/failed toasts can be closed without blocking state transitions. */
	hidden: Record<string, string>;
}

export interface LocalAgentUpdatesController {
	subscribe(listener: () => void): () => void;
	getSnapshot(): LocalAgentUpdatesSnapshot;
	load(opts?: { fresh?: boolean }): Promise<CliUpdateRowView[]>;
	start(key: string): Promise<{ status: "started" | "manual" | "unavailable"; row?: CliUpdateRowView }>;
	startAll(): Promise<CliUpdateRowView[]>;
	dismiss(key: string, latest: string): void;
	hideRows(rows: readonly CliUpdateRowView[]): void;
	undismiss(key: string): void;
	ensureBackgroundPolling(): () => void;
}

const DISMISSED_STORAGE_KEY = "musepi-cli-update-dismissed";
const STARTUP_DELAY_MS = 15_000;
const PERIODIC_POLL_MS = 30 * 60_000;
const ACTIVE_POLL_MS = 1_000;

function readDismissed(): Record<string, string> {
	try {
		if (typeof localStorage === "undefined") return {};
		const raw = localStorage.getItem(DISMISSED_STORAGE_KEY);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof v === "string" && v) out[k] = v;
		}
		return out;
	} catch {
		return {};
	}
}

function writeDismissed(map: Record<string, string>): void {
	try {
		if (typeof localStorage === "undefined") return;
		localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(map));
	} catch {
		// ignore storage errors
	}
}

export function cliUpdateHideScope(row: CliUpdateRowView): string {
	if (row.state === "waiting" || row.state === "updating") return `active:${row.latest}`;
	if (row.state === "updated") return `updated:${row.version ?? row.latest}`;
	if (row.state === "failed") return `failed:${row.latest}:${row.reason ?? ""}`;
	return `available:${row.latest}`;
}

function isRowVisible(
	row: CliUpdateRowView,
	dismissed: Record<string, string>,
	hidden: Record<string, string>,
): boolean {
	if (hidden[row.key] === cliUpdateHideScope(row)) return false;
	if (row.state === "available") return dismissed[row.key] !== row.latest;
	return true;
}

export function visibleCliUpdateRows(snapshot: LocalAgentUpdatesSnapshot): CliUpdateRowView[] {
	return snapshot.rows.filter(row => isRowVisible(row, snapshot.dismissed, snapshot.hidden ?? {}));
}

const controllers = new WeakMap<RpcClient, LocalAgentUpdatesController>();

function createLocalAgentUpdatesController(rpc: RpcClient): LocalAgentUpdatesController {
	let snapshot: LocalAgentUpdatesSnapshot = {
		rows: [],
		loaded: false,
		checking: false,
		error: null,
		dismissed: readDismissed(),
		hidden: {},
	};
	const listeners = new Set<() => void>();
	const seenUpdated = new Set<string>();
	let inflight: Promise<CliUpdateRowView[]> | null = null;
	let loadSeq = 0;
	let inflightSeq = 0;
	let pollConsumers = 0;
	let startupTimer: ReturnType<typeof setTimeout> | null = null;
	let periodicTimer: ReturnType<typeof setInterval> | null = null;
	let activeTimer: ReturnType<typeof setInterval> | null = null;

	const emit = (next: LocalAgentUpdatesSnapshot): void => {
		snapshot = next;
		for (const listener of listeners) listener();
	};

	const syncActivePoll = (rows: CliUpdateRowView[]): void => {
		const hasActive = rows.some(r => r.state === "waiting" || r.state === "updating");
		if (hasActive && activeTimer === null) {
			activeTimer = setInterval(() => {
				void load({ fresh: false });
			}, ACTIVE_POLL_MS);
		} else if (!hasActive && activeTimer !== null) {
			clearInterval(activeTimer);
			activeTimer = null;
		}
	};

	const applyRows = (rows: CliUpdateRowView[]): void => {
		let refreshedAny = false;
		for (const row of rows) {
			const token = `${row.key}@${row.version ?? row.latest}`;
			if (row.state === "updated" && !seenUpdated.has(token)) {
				seenUpdated.add(token);
				refreshedAny = true;
			}
		}
		emit({ ...snapshot, rows, loaded: true, checking: false, error: null });
		syncActivePoll(rows);
		if (refreshedAny) {
			void getLocalAgentsController(rpc)
				.load({ refresh: true })
				.catch(() => {});
		}
	};

	const load = async (opts: { fresh?: boolean } = {}): Promise<CliUpdateRowView[]> => {
		const fresh = opts.fresh === true;
		if (!fresh && inflight) return inflight;
		const mySeq = ++loadSeq;
		emit({ ...snapshot, checking: true, error: null });
		const run = (async (): Promise<CliUpdateRowView[]> => {
			try {
				const res = await rpc.request<{ rows?: CliUpdateRowView[] }>(
					"localAgents.updatesList",
					fresh ? { fresh: true } : {},
				);
				const rows = Array.isArray(res?.rows) ? res.rows : [];
				applyRows(rows);
				return rows;
			} catch (err) {
				emit({
					...snapshot,
					checking: false,
					error: err instanceof Error ? err.message : String(err),
				});
				return snapshot.rows;
			} finally {
				if (inflightSeq === mySeq) {
					inflight = null;
					inflightSeq = 0;
				}
			}
		})();
		if (!fresh) {
			inflight = run;
			inflightSeq = mySeq;
		}
		return run;
	};

	const start = async (
		key: string,
	): Promise<{ status: "started" | "manual" | "unavailable"; row?: CliUpdateRowView }> => {
		try {
			const res = await rpc.request<{
				status?: "started" | "manual" | "unavailable";
				row?: CliUpdateRowView;
			}>("localAgents.updateStart", { key });
			const status = res?.status ?? "unavailable";
			if (status === "started" && res?.row) {
				const nextHidden = { ...snapshot.hidden };
				delete nextHidden[res.row.key];
				snapshot = { ...snapshot, hidden: nextHidden };
				const nextRows = snapshot.rows.some(r => r.key === res.row!.key)
					? snapshot.rows.map(r => (r.key === res.row!.key ? res.row! : r))
					: [...snapshot.rows, res.row!];
				applyRows(nextRows);
			}
			return { status, ...(res?.row ? { row: res.row } : {}) };
		} catch (err) {
			emit({ ...snapshot, error: err instanceof Error ? err.message : String(err) });
			return { status: "unavailable" };
		}
	};

	const startAll = async (): Promise<CliUpdateRowView[]> => {
		try {
			const res = await rpc.request<{ rows?: CliUpdateRowView[] }>("localAgents.updateAll", {});
			const started = Array.isArray(res?.rows) ? res.rows : [];
			if (started.length > 0) {
				const nextHidden = { ...snapshot.hidden };
				for (const r of started) delete nextHidden[r.key];
				snapshot = { ...snapshot, hidden: nextHidden };
				const byKey = new Map(started.map(r => [r.key, r]));
				const nextRows = snapshot.rows.map(r => byKey.get(r.key) ?? r);
				for (const r of started) {
					if (!nextRows.some(existing => existing.key === r.key)) nextRows.push(r);
				}
				applyRows(nextRows);
			}
			return started;
		} catch (err) {
			emit({ ...snapshot, error: err instanceof Error ? err.message : String(err) });
			return [];
		}
	};

	const dismiss = (key: string, latest: string): void => {
		const next = { ...snapshot.dismissed, [key]: latest };
		writeDismissed(next);
		emit({ ...snapshot, dismissed: next });
	};

	const hideRows = (rowsToHide: readonly CliUpdateRowView[]): void => {
		if (rowsToHide.length === 0) return;
		const nextHidden = { ...snapshot.hidden };
		for (const row of rowsToHide) nextHidden[row.key] = cliUpdateHideScope(row);
		emit({ ...snapshot, hidden: nextHidden });
	};

	const undismiss = (key: string): void => {
		if (!(key in snapshot.dismissed)) return;
		const next = { ...snapshot.dismissed };
		delete next[key];
		writeDismissed(next);
		emit({ ...snapshot, dismissed: next });
	};

	const ensureBackgroundPolling = (): (() => void) => {
		pollConsumers += 1;
		if (pollConsumers === 1) {
			startupTimer = setTimeout(() => {
				startupTimer = null;
				if (typeof document === "undefined" || document.visibilityState !== "hidden") {
					void load({ fresh: false });
				}
			}, STARTUP_DELAY_MS);
			periodicTimer = setInterval(() => {
				if (typeof document === "undefined" || document.visibilityState !== "hidden") {
					void load({ fresh: false });
				}
			}, PERIODIC_POLL_MS);
		}
		return () => {
			pollConsumers = Math.max(0, pollConsumers - 1);
			if (pollConsumers === 0) {
				if (startupTimer !== null) {
					clearTimeout(startupTimer);
					startupTimer = null;
				}
				if (periodicTimer !== null) {
					clearInterval(periodicTimer);
					periodicTimer = null;
				}
				if (activeTimer !== null) {
					clearInterval(activeTimer);
					activeTimer = null;
				}
			}
		};
	};

	return {
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		getSnapshot: () => snapshot,
		load,
		start,
		startAll,
		dismiss,
		hideRows,
		undismiss,
		ensureBackgroundPolling,
	};
}

export function getLocalAgentUpdatesController(rpc: RpcClient): LocalAgentUpdatesController {
	let controller = controllers.get(rpc);
	if (!controller) {
		controller = createLocalAgentUpdatesController(rpc);
		controllers.set(rpc, controller);
	}
	return controller;
}
