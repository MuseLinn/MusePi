/**
 * Cold-start session restore: the destination painted before any RPC answers,
 * and the proof loop that decides whether the persisted session still exists.
 *
 * Two facts used to keep the first frames on the workbench:
 *
 *  - The active session id lived alone in localStorage, so the shell could not
 *    know its interface until `session.list` + the extension registry had both
 *    landed. A bot chat restored in that window sat in the Sessions destination
 *    with the workbench title seat (the bot's face and name as if it were a
 *    coder session) until the lane registration arrived and the destination
 *    sync caught up.
 *  - The restore decision polled every 500 ms and only started reading
 *    `bot.list` / `group.list` once the workbench meta table was non-empty, so a
 *    lane session that is not in that table waited for a tick, a roster round
 *    trip, and another tick before opening.
 *
 * Persisting the lane role beside the active session id lets the first shell
 * frame open directly on the bot destination; the driver below starts both
 * roster reads immediately and re-evaluates as soon as any source lands.
 */
import type { RpcClient } from "@musepi/client-core";
import {
	type BootRestoreAction,
	bootRestoreAction,
	botOwnerOfSession,
	groupOwnerOfSession,
	isLaneRoleId,
	type SelectionLaneRole,
} from "./bot-lane-open";

export const ACTIVE_SESSION_KEY = "musepi-gui-active-session";
/** The lane role of the persisted active session (bot/group only). */
export const ACTIVE_SESSION_LANE_KEY = "musepi-gui-active-lane";

type ReadStorage = Pick<Storage, "getItem">;
type WriteStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type RpcRequest = Pick<RpcClient, "request">;

function normalizeLaneRole(raw: unknown): SelectionLaneRole | null {
	if (!raw || typeof raw !== "object") return null;
	const { id, name, ownerId, dm } = raw as {
		id?: unknown;
		name?: unknown;
		ownerId?: unknown;
		dm?: unknown;
	};
	if (typeof id !== "string" || !isLaneRoleId(id)) return null;
	return {
		id,
		...(typeof name === "string" && name.trim() ? { name: name.trim() } : {}),
		...(typeof ownerId === "string" && ownerId.trim() ? { ownerId: ownerId.trim() } : {}),
		...(dm === true ? { dm: true } : {}),
	};
}

/** Parse the persisted lane role. Non-lane roles / garbage read as null. */
export function parsePersistedLaneRole(raw: string | null | undefined): SelectionLaneRole | null {
	if (!raw) return null;
	try {
		return normalizeLaneRole(JSON.parse(raw));
	} catch {
		return null;
	}
}

/** Serialize a lane role for persistence; null for non-lane roles. */
export function serializePersistedLaneRole(role: SelectionLaneRole | null | undefined): string | null {
	const normalized = normalizeLaneRole(role);
	return normalized ? JSON.stringify(normalized) : null;
}

/** The persisted active session together with its lane role, when both exist. */
export function readPersistedActiveLane(
	storage: ReadStorage | null | undefined,
): { sessionId: string; role: SelectionLaneRole } | null {
	if (!storage) return null;
	try {
		const sessionId = storage.getItem(ACTIVE_SESSION_KEY)?.trim();
		if (!sessionId) return null;
		const role = parsePersistedLaneRole(storage.getItem(ACTIVE_SESSION_LANE_KEY));
		return role ? { sessionId, role } : null;
	} catch {
		return null;
	}
}

/** The destination a cold start can paint before any RPC answers. */
export function initialDestinationForPersistedLane(storage: ReadStorage | null | undefined): "bot" | null {
	return readPersistedActiveLane(storage) ? "bot" : null;
}

/**
 * Persist (or clear) the lane role beside the persisted active session.
 * A coder selection clears it so a later bot-lane stay cannot leak across a
 * restart after the person last had a coder chat open.
 */
export function writePersistedLaneRole(
	role: SelectionLaneRole | null | undefined,
	storage: WriteStorage | null | undefined,
): void {
	if (!storage) return;
	try {
		const raw = serializePersistedLaneRole(role);
		if (raw) storage.setItem(ACTIVE_SESSION_LANE_KEY, raw);
		else storage.removeItem(ACTIVE_SESSION_LANE_KEY);
	} catch {
		// storage unavailable — boot restore falls back to its RPC proof
	}
}

export function clearPersistedActiveSession(storage: WriteStorage | null | undefined): void {
	if (!storage) return;
	try {
		storage.removeItem(ACTIVE_SESSION_KEY);
		storage.removeItem(ACTIVE_SESSION_LANE_KEY);
	} catch {
		// storage unavailable
	}
}

interface BootRestoreMeta {
	/** The workbench meta table (`session.list`). */
	rows: ReadonlyMap<string, unknown>;
	/** True once a `session.list` read has succeeded (even if empty). */
	loaded: boolean;
}

export interface DriveBootRestoreOptions {
	rpc: RpcRequest;
	persisted: string;
	meta: () => BootRestoreMeta;
	/** Terminal decision (never `"wait"`). `ownerId` is set for lane restores. */
	onAction: (action: Exclude<BootRestoreAction, "wait">, ownerId: string | null) => void;
	isCancelled?: () => boolean;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
	/** Decision poll cadence while waiting for a source (default 25 ms). */
	pollMs?: number;
	/** Overall budget for proving the session (default 30 s). */
	timeoutMs?: number;
	/** Retry cadence for a failed roster read (default 500 ms). */
	retryMs?: number;
}

interface RosterReadState {
	loaded: boolean;
	ownerId: string | null;
	inFlight: boolean;
	lastAttemptAt: number;
}

/**
 * Prove the persisted session alive with the least waiting possible.
 *
 * Both roster reads start immediately — they do not wait for the meta table,
 * because a lane session is proven by its bot/group owner and the meta table
 * may be empty. The pure {@link bootRestoreAction} still owns the branch order
 * (pinned by spec/BootRestore.tla); this driver merely feeds it fresh sources
 * as soon as each read lands instead of once per 500 ms tick.
 */
export async function driveBootRestore(options: DriveBootRestoreOptions): Promise<void> {
	const { rpc, persisted } = options;
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
	const now = options.now ?? (() => Date.now());
	const pollMs = options.pollMs ?? 25;
	const timeoutMs = options.timeoutMs ?? 30_000;
	const retryMs = options.retryMs ?? 500;
	const cancelled = options.isCancelled ?? (() => false);

	const bot: RosterReadState = { loaded: false, ownerId: null, inFlight: false, lastAttemptAt: -Infinity };
	const group: RosterReadState = { loaded: false, ownerId: null, inFlight: false, lastAttemptAt: -Infinity };

	const readBot = (): void => {
		if (bot.loaded || bot.inFlight || now() - bot.lastAttemptAt < retryMs) return;
		bot.inFlight = true;
		bot.lastAttemptAt = now();
		void rpc
			.request<Array<{ id: string; currentSessionId?: string; parts?: string[] }>>("bot.list", {})
			.then(list => {
				bot.inFlight = false;
				bot.loaded = true;
				bot.ownerId = botOwnerOfSession(Array.isArray(list) ? list : [], persisted);
			})
			.catch(() => {
				bot.inFlight = false;
			});
	};
	const readGroup = (): void => {
		if (group.loaded || group.inFlight || now() - group.lastAttemptAt < retryMs) return;
		group.inFlight = true;
		group.lastAttemptAt = now();
		void rpc
			.request<Array<{ id: string; sessionId?: string | null; currentSessionId?: string; parts?: string[] }>>(
				"group.list",
				{},
			)
			.then(list => {
				group.inFlight = false;
				group.loaded = true;
				group.ownerId = groupOwnerOfSession(Array.isArray(list) ? list : [], persisted);
			})
			.catch(() => {
				group.inFlight = false;
			});
	};

	const startedAt = now();
	while (!cancelled()) {
		readBot();
		readGroup();
		const meta = options.meta();
		const action = bootRestoreAction({
			inMeta: meta.rows.has(persisted),
			metaLoaded: meta.loaded,
			botOwnerId: bot.ownerId,
			botListLoaded: bot.loaded,
			groupOwnerId: group.ownerId,
			groupListLoaded: group.loaded,
		});
		if (action !== "wait") {
			const ownerId = action === "restore-bot" ? bot.ownerId : action === "restore-group" ? group.ownerId : null;
			options.onAction(action, ownerId);
			return;
		}
		if (now() - startedAt >= timeoutMs) return;
		await sleep(pollMs);
	}
}
