/**
 * Dictation history store: one JSONL file in the agent dir, appended per
 * finished run and pruned on write by retention (`stt.historyRetentionDays`,
 * 0 = keep until cleared), entry count, and file size. Audio is never
 * stored — only the raw transcript, the final text that landed, and the
 * pipeline bookkeeping needed to explain the difference.
 *
 * Writes are serialized through a module-level queue: appends arrive from
 * the composer RPC and the global-dictation main process through the same
 * daemon, and interleaved read-modify-write cycles must not lose entries.
 * Reads tolerate corrupt lines (a crashed append never blocks history).
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getAgentDir, isEnoent } from "@musepi/pi-utils";
import type { SttHistoryEntry } from "@musepi/pi-wire";

export type SttHistoryDraft = Omit<SttHistoryEntry, "id" | "ts">;

const MAX_ENTRIES = 10_000;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TEXT_CHARS = 48_000;
const DAY_MS = 86_400_000;

let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(work: () => Promise<T>): Promise<T> {
	const run = queue.then(work, work);
	queue = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

export function sttHistoryFilePath(agentDir: string = getAgentDir()): string {
	return path.join(agentDir, "stt-history.jsonl");
}

function isEntry(value: unknown): value is SttHistoryEntry {
	if (typeof value !== "object" || value === null) return false;
	const e = value as Record<string, unknown>;
	return (
		typeof e.id === "string" &&
		typeof e.ts === "number" &&
		typeof e.rawText === "string" &&
		typeof e.finalText === "string"
	);
}

function toEntry(value: SttHistoryEntry): SttHistoryEntry {
	return {
		id: value.id,
		ts: value.ts,
		rawText: value.rawText.slice(0, MAX_TEXT_CHARS),
		finalText: value.finalText.slice(0, MAX_TEXT_CHARS),
		replacedCount: typeof value.replacedCount === "number" ? value.replacedCount : 0,
		cleaned: value.cleaned === true,
		enhanced: value.enhanced === true,
		processingMs: typeof value.processingMs === "number" ? value.processingMs : 0,
		audioSeconds: typeof value.audioSeconds === "number" ? value.audioSeconds : 0,
		modelKey: typeof value.modelKey === "string" ? value.modelKey : "",
		source: typeof value.source === "string" ? value.source : "",
	};
}

async function readAll(filePath: string): Promise<SttHistoryEntry[]> {
	let text: string;
	try {
		text = await fs.readFile(filePath, "utf8");
	} catch (err) {
		if (isEnoent(err)) return [];
		throw err;
	}
	const entries: SttHistoryEntry[] = [];
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim()) continue;
		try {
			const parsed: unknown = JSON.parse(line);
			if (isEntry(parsed)) entries.push(toEntry(parsed));
		} catch {
			// Corrupt line from a crashed append: skip it, keep the rest.
		}
	}
	return entries;
}

function prune(entries: SttHistoryEntry[], retentionDays: number, now: number): SttHistoryEntry[] {
	const cutoff = retentionDays > 0 ? now - retentionDays * DAY_MS : null;
	const kept = cutoff === null ? entries : entries.filter(entry => entry.ts >= cutoff);
	return kept.length > MAX_ENTRIES ? kept.slice(kept.length - MAX_ENTRIES) : kept;
}

async function writeAll(filePath: string, entries: SttHistoryEntry[]): Promise<void> {
	const body = entries.length ? `${entries.map(entry => JSON.stringify(entry)).join("\n")}\n` : "";
	await fs.writeFile(filePath, body, "utf8");
}

/**
 * Append one finished run and prune by retention/count/size. Returns the
 * stored entry (with id/ts assigned), or null when the draft carries no
 * final text. The fast path is a plain append; a rewrite happens only
 * when pruning actually dropped something.
 */
export function appendSttHistoryEntry(
	filePath: string,
	draft: SttHistoryDraft,
	retentionDays: number,
	now: number = Date.now(),
): Promise<SttHistoryEntry | null> {
	if (!draft.finalText?.trim()) return Promise.resolve(null);
	return serialize(async () => {
		const entry: SttHistoryEntry = { ...toEntry({ ...draft, id: "", ts: now }), id: crypto.randomUUID(), ts: now };
		const existing = await readAll(filePath);
		const pruned = prune(existing, retentionDays, now);
		if (pruned.length < existing.length) {
			await writeAll(filePath, [...pruned, entry]);
		} else {
			await fs.mkdir(path.dirname(filePath), { recursive: true });
			await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, "utf8");
		}
		const stat = await fs.stat(filePath).catch(() => null);
		if (stat && stat.size > MAX_FILE_BYTES) {
			const all = await readAll(filePath);
			await writeAll(filePath, prune(all, retentionDays, now).slice(-MAX_ENTRIES));
		}
		return entry;
	});
}

/** Newest-first entries within retention, optionally substring-filtered. */
export async function listSttHistoryEntries(
	filePath: string,
	options: { query?: string; limit?: number; retentionDays: number; now?: number },
): Promise<SttHistoryEntry[]> {
	const now = options.now ?? Date.now();
	const entries = prune(await readAll(filePath), options.retentionDays, now);
	const query = options.query?.trim().toLowerCase();
	const filtered = query
		? entries.filter(entry => `${entry.rawText}\n${entry.finalText}`.toLowerCase().includes(query))
		: entries;
	const limit = Math.min(Math.max(options.limit ?? 200, 1), 1000);
	return filtered.toReversed().slice(0, limit);
}

export function deleteSttHistoryEntry(filePath: string, id: string): Promise<boolean> {
	return serialize(async () => {
		const entries = await readAll(filePath);
		const kept = entries.filter(entry => entry.id !== id);
		if (kept.length === entries.length) return false;
		await writeAll(filePath, kept);
		return true;
	});
}

export function clearSttHistory(filePath: string): Promise<void> {
	return serialize(async () => {
		await fs.mkdir(path.dirname(filePath), { recursive: true });
		await writeAll(filePath, []);
	});
}
