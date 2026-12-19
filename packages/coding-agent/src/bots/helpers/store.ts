/**
 * Persisted background-helper records: one JSON file per helper under
 * `<agentDir>/helpers/<id>.json`, mirroring the bot-work store.
 *
 * The record outlives the daemon so a restart can settle terminal helpers and
 * report orphaned running ones instead of leaving a ghost "running" card. The
 * helper's own transcript lives under `<agentDir>/helpers/sessions/` — never
 * under the normal sessions root — so it can never appear in the sidebar,
 * session list or restore picker.
 *
 * Cap reservation and the returned-at claim are synchronous read-modify-write
 * steps in one JS turn (the daemon is one process): two concurrent tool calls
 * cannot both observe a free slot, and a helper's result can be claimed
 * exactly once. The idempotency key is the tool call id, so a replayed call
 * returns the first helper rather than starting a second one.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, isEnoent } from "@musepi/pi-utils";
import {
	BOT_HELPER_MAX_ACTIVE,
	BOT_HELPER_RESULT_LIMIT,
	type HelperCardPayload,
	type HelperStatus,
} from "@musepi/pi-wire";

/** Bounded automatic restart retries per helper (prevents crash-loop storms). */
export const BOT_HELPER_MAX_RESTART_RETRIES = 2;

export interface BotHelperRecord {
	id: string;
	/** Tool call id that started this helper, for idempotent replay. */
	callId?: string;
	name: string;
	task: string;
	instructions?: string;
	botId: string;
	/** Parent bot chat session that owns the card and receives the result. */
	parentSessionId: string;
	/** Hidden helper session identity (absent until the runner boots it). */
	helperSessionId?: string;
	/** Hidden helper transcript path, for cleanup. */
	helperSessionFile?: string;
	status: HelperStatus;
	progress?: string;
	result?: string;
	/** Number of times this helper has been auto-retried after a daemon restart. */
	retryCount?: number;
	createdAt: number;
	updatedAt: number;
	completedAt?: number;
	/** Atomic claim stamp: when the result was taken for parent injection. */
	returnedAt?: number;
}

const HELPER_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

export function isValidHelperId(id: string): boolean {
	return HELPER_ID_PATTERN.test(id) && !id.startsWith(".");
}

export function helpersDir(agentDir: string = getAgentDir()): string {
	return join(agentDir, "helpers");
}

export function helperSessionsDir(agentDir: string = getAgentDir()): string {
	return join(helpersDir(agentDir), "sessions");
}

function helperPath(id: string, agentDir: string): string {
	if (!isValidHelperId(id)) throw new Error(`Invalid helper id "${id}"`);
	return join(helpersDir(agentDir), `${id}.json`);
}

/** Cap the stored/injected result to the shared limit, preserving the end marker. */
export function truncateHelperResult(text: string): string {
	if (text.length <= BOT_HELPER_RESULT_LIMIT) return text;
	const marker = "\n…[truncated]";
	return `${text.slice(0, Math.max(0, BOT_HELPER_RESULT_LIMIT - marker.length))}${marker}`;
}

function mintHelperId(agentDir: string): string {
	let max = 0;
	try {
		for (const entry of readdirSync(helpersDir(agentDir))) {
			const match = /^h(\d+)/i.exec(entry);
			if (match) max = Math.max(max, Number(match[1]));
		}
	} catch (error) {
		if (!isEnoent(error)) throw error;
	}
	return `h${max + 1}-${randomBytes(2).toString("hex")}`;
}

function parseRecord(raw: string): BotHelperRecord | null {
	try {
		const parsed = JSON.parse(raw) as Partial<BotHelperRecord>;
		if (
			typeof parsed.id !== "string" ||
			typeof parsed.botId !== "string" ||
			typeof parsed.parentSessionId !== "string" ||
			typeof parsed.name !== "string" ||
			typeof parsed.task !== "string" ||
			(parsed.status !== "running" &&
				parsed.status !== "completed" &&
				parsed.status !== "failed" &&
				parsed.status !== "stopped")
		) {
			return null;
		}
		return parsed as BotHelperRecord;
	} catch {
		return null;
	}
}

function writeRecord(record: BotHelperRecord, agentDir: string): void {
	mkdirSync(helpersDir(agentDir), { recursive: true });
	writeFileSync(helperPath(record.id, agentDir), `${JSON.stringify(record, null, 2)}\n`, "utf8");
}

export function readBotHelper(id: string, agentDir: string = getAgentDir()): BotHelperRecord | null {
	if (!isValidHelperId(id)) return null;
	let raw: string;
	try {
		raw = readFileSync(helperPath(id, agentDir), "utf8");
	} catch (error) {
		if (isEnoent(error)) return null;
		throw error;
	}
	return parseRecord(raw);
}

/** Every helper record, oldest first; a corrupt file is skipped. */
export function listBotHelpers(agentDir: string = getAgentDir()): BotHelperRecord[] {
	let entries: string[];
	try {
		entries = readdirSync(helpersDir(agentDir));
	} catch (error) {
		if (isEnoent(error)) return [];
		throw error;
	}
	const records: BotHelperRecord[] = [];
	for (const entry of entries) {
		if (!entry.endsWith(".json")) continue;
		const record = readBotHelper(entry.slice(0, -5), agentDir);
		if (record) records.push(record);
	}
	return records.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export function helpersForParent(parentSessionId: string, agentDir: string = getAgentDir()): BotHelperRecord[] {
	return listBotHelpers(agentDir).filter(record => record.parentSessionId === parentSessionId);
}

export function helpersForBot(botId: string, agentDir: string = getAgentDir()): BotHelperRecord[] {
	return listBotHelpers(agentDir).filter(record => record.botId === botId);
}

export function activeHelperCount(botId: string, agentDir: string = getAgentDir()): number {
	return listBotHelpers(agentDir).filter(record => record.botId === botId && record.status === "running").length;
}

export type ReserveHelperResult =
	| { ok: true; record: BotHelperRecord; created: boolean }
	| { ok: false; reason: "full"; active: number };

/**
 * Check the per-bot active cap and reserve a slot in one synchronous step.
 * A replay of the same tool call id returns the existing record (created:
 * false) without counting against the cap a second time.
 */
export function reserveHelper(
	input: {
		callId: string;
		name: string;
		task: string;
		instructions?: string;
		botId: string;
		parentSessionId: string;
	},
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): ReserveHelperResult {
	const existing = listBotHelpers(agentDir);
	const replay = existing.find(record => record.botId === input.botId && record.callId === input.callId);
	if (replay) return { ok: true, record: replay, created: false };
	const active = existing.filter(record => record.botId === input.botId && record.status === "running").length;
	if (active >= BOT_HELPER_MAX_ACTIVE) return { ok: false, reason: "full", active };
	const record: BotHelperRecord = {
		id: mintHelperId(agentDir),
		callId: input.callId,
		name: input.name.trim().slice(0, 80),
		task: input.task,
		...(input.instructions?.trim() ? { instructions: input.instructions } : {}),
		botId: input.botId,
		parentSessionId: input.parentSessionId,
		status: "running",
		createdAt: now,
		updatedAt: now,
	};
	writeRecord(record, agentDir);
	return { ok: true, record, created: true };
}

export function attachHelperSession(
	id: string,
	session: { sessionId?: string; sessionFile?: string | null },
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): BotHelperRecord | null {
	const record = readBotHelper(id, agentDir);
	if (record?.status !== "running") return null;
	if (session.sessionId) record.helperSessionId = session.sessionId;
	if (session.sessionFile) record.helperSessionFile = session.sessionFile;
	record.updatedAt = now;
	writeRecord(record, agentDir);
	return record;
}

export function updateHelperProgress(
	id: string,
	progress: string,
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): BotHelperRecord | null {
	const record = readBotHelper(id, agentDir);
	if (record?.status !== "running") return null;
	const next = progress.trim().slice(0, 240);
	if (!next || record.progress === next) return record;
	record.progress = next;
	record.updatedAt = now;
	writeRecord(record, agentDir);
	return record;
}

/**
 * Reserve one automatic restart retry for an orphaned running helper.
 * Returns null once retryCount reaches BOT_HELPER_MAX_RESTART_RETRIES or if
 * the helper is no longer running (stopped/completed/failed).
 */
export function prepareHelperRetry(
	id: string,
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): BotHelperRecord | null {
	const record = readBotHelper(id, agentDir);
	if (record?.status !== "running") return null;
	const attempts = record.retryCount ?? 0;
	if (attempts >= BOT_HELPER_MAX_RESTART_RETRIES) return null;
	record.retryCount = attempts + 1;
	delete record.helperSessionId;
	delete record.helperSessionFile;
	record.progress = `Retrying after daemon restart (${record.retryCount}/${BOT_HELPER_MAX_RESTART_RETRIES})`;
	record.updatedAt = now;
	writeRecord(record, agentDir);
	return record;
}

/** Move a running helper to a terminal state; a late finish never overrides stop. */
export function finishHelper(
	id: string,
	status: "completed" | "failed",
	result: string,
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): BotHelperRecord | null {
	const record = readBotHelper(id, agentDir);
	if (record?.status !== "running") return null;
	record.status = status;
	record.result = truncateHelperResult(result);
	record.completedAt = now;
	record.updatedAt = now;
	writeRecord(record, agentDir);
	return record;
}

/** Atomically claim a terminal helper for parent result injection (once). */
export function claimHelperResult(
	id: string,
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): BotHelperRecord | null {
	const record = readBotHelper(id, agentDir);
	if (!record) return null;
	if (record.status !== "completed" && record.status !== "failed") return null;
	if (record.returnedAt !== undefined) return null;
	record.returnedAt = now;
	record.updatedAt = now;
	writeRecord(record, agentDir);
	return record;
}

/** Undo an unclaimed delivery failure so the next reconcile can retry it. */
export function releaseHelperClaim(id: string, agentDir: string = getAgentDir()): void {
	const record = readBotHelper(id, agentDir);
	if (!record || record.returnedAt === undefined) return;
	delete record.returnedAt;
	record.updatedAt = Date.now();
	writeRecord(record, agentDir);
}

export function removeBotHelper(id: string, agentDir: string = getAgentDir()): BotHelperRecord | null {
	const record = readBotHelper(id, agentDir);
	if (!record) return null;
	try {
		rmSync(helperPath(id, agentDir), { force: true });
	} catch {
		// best-effort cleanup; the caller already has the record
	}
	return record;
}

/** Stop a running helper's record; stopping an already-terminal one is a no-op. */
export function stopBotHelper(
	id: string,
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): BotHelperRecord | null {
	const record = readBotHelper(id, agentDir);
	if (!record) return null;
	if (record.status !== "running") return record;
	record.status = "stopped";
	record.completedAt = now;
	record.updatedAt = now;
	writeRecord(record, agentDir);
	return record;
}

/** Stable card payload shared by events, snapshots and replay. */
export function helperCardPayload(record: BotHelperRecord): HelperCardPayload {
	return {
		helperId: record.id,
		name: record.name,
		task: record.task,
		status: record.status,
		...(record.progress ? { progress: record.progress } : {}),
		...(record.result !== undefined ? { result: record.result } : {}),
	};
}
