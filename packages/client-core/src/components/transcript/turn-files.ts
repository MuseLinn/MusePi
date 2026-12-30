/**
 * Turn "本轮修改文件" aggregation: the files a turn wrote and how much each
 * one changed.
 *
 * The file SET comes from `finalArtifacts` (the turn's write-class tool calls,
 * last write wins), so this card and the artifact chips never disagree about
 * which files the turn produced. Line counts come from the edit/apply_patch
 * result details — a plain `write` carries no diff, and the card says so
 * instead of inventing numbers.
 */
import type { SessionEntry } from "@musepi/pi-wire";
import { diffStats } from "../../tool-render/tools/edit.js";
import { isRecord, str } from "../../tool-render/util.js";
import { artifactPaths, finalArtifacts } from "./file-artifacts.js";

export interface TurnFileChange {
	path: string;
	added: number;
	removed: number;
	/** The tool result carried a per-file diff; false → no line-by-line view. */
	hasDiff: boolean;
	/** Every write-class attempt on this path failed (#W380): the file never
	 *  landed, so the card marks it failed instead of dropping it silently.
	 *  A later success on the same path clears the mark (last-write wins). */
	failed?: boolean;
	/** Each edit operation's unified diff text, in execution order. Absent
	 *  when no operation carried one (plain writes) — the review surface
	 *  falls back to the working-tree diff for those. */
	diffs?: string[];
}

export type TurnFileBlocks = readonly { type: string; id?: string; name?: string; arguments?: unknown }[];

const DIFF_TOOLS = new Set(["edit", "apply_patch"]);
const WRITE_STATUS_TOOLS = new Set(["write", "edit", "apply_patch", "generate_image"]);

interface DiffRow {
	path: string;
	added: number;
	removed: number;
	diff: string;
}

/** Per-file diff rows of one edit/apply_patch result: `details.perFileResults[]`
 *  for multi-file results, `details.path` + `details.diff` for single-file ones.
 *  Error results and erroring per-file entries contribute nothing. */
function diffRows(details: unknown): DiffRow[] {
	if (!isRecord(details)) return [];
	const perFile = Array.isArray(details.perFileResults) ? details.perFileResults : null;
	if (perFile !== null && perFile.length > 0) {
		const rows: DiffRow[] = [];
		for (const file of perFile) {
			if (!isRecord(file) || file.isError === true) continue;
			const diff = str(file.diff);
			if (diff === null) continue;
			const path = str(file.path) ?? "?";
			rows.push({ path, diff, ...diffStats(diff) });
		}
		return rows;
	}
	const diff = str(details.diff);
	if (diff === null) return [];
	return [{ path: str(details.path) ?? "?", diff, ...diffStats(diff) }];
}

function statusEventWritePaths(event: Record<string, unknown>): string[] {
	const paths: string[] = [];
	const push = (value: unknown): void => {
		const p = str(value);
		if (p && !paths.includes(p)) paths.push(p);
	};
	if (Array.isArray(event.paths)) {
		for (const raw of event.paths) push(raw);
	}
	push(event.path);
	return paths;
}

function statusEventFileDiffs(event: Record<string, unknown>): DiffRow[] {
	const raw = Array.isArray(event.fileDiffs) ? event.fileDiffs : [];
	const rows: DiffRow[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const diff = str(item.diff);
		const p = str(item.path);
		if (!diff || !p) continue;
		rows.push({ path: p, diff, ...diffStats(diff) });
	}
	return rows;
}

export function collectTurnFiles(
	blocks: TurnFileBlocks,
	resultOf: (toolCallId: string) => { isError?: boolean; details?: unknown } | undefined,
): TurnFileChange[] {
	const stats = new Map<string, DiffRow & { diffs: string[] }>();
	const syntheticBlocks: { type: "toolCall"; id: string; name: string; arguments: unknown }[] = [];
	const syntheticStatus = new Map<string, boolean>();
	let syntheticIdx = 0;

	const addDiffRow = (row: DiffRow): void => {
		const seen = stats.get(row.path);
		if (seen === undefined) {
			stats.set(row.path, { ...row, diffs: [row.diff] });
			return;
		}
		seen.added += row.added;
		seen.removed += row.removed;
		seen.diffs.push(row.diff);
	};

	for (const block of blocks) {
		if (block.type !== "toolCall" || block.name === undefined) continue;
		const id = block.id ?? "";
		if (!id) continue;
		const result = resultOf(id);
		if (block.name === "run_code" || block.name === "wait_for_script") {
			const details = isRecord(result?.details) ? result.details : undefined;
			const events = Array.isArray(details?.statusEvents) ? details.statusEvents : [];
			for (const rawEvent of events) {
				if (!isRecord(rawEvent)) continue;
				const tool = str(rawEvent.tool) ?? str(rawEvent.op) ?? "";
				if (!WRITE_STATUS_TOOLS.has(tool)) continue;
				const ok = !(
					rawEvent.ok === false ||
					rawEvent.hasError === true ||
					rawEvent.isError === true ||
					str(rawEvent.status) === "error"
				);
				if (ok && DIFF_TOOLS.has(tool)) {
					for (const row of statusEventFileDiffs(rawEvent)) addDiffRow(row);
				}
				const writePaths = statusEventWritePaths(rawEvent);
				for (const p of writePaths) {
					const synId = `${id}#rc-${syntheticIdx++}`;
					syntheticBlocks.push({
						type: "toolCall",
						id: synId,
						name: tool === "apply_patch" ? "write" : tool,
						arguments: { path: p },
					});
					syntheticStatus.set(synId, ok);
				}
			}
			continue;
		}
		syntheticBlocks.push({ type: "toolCall", id, name: block.name, arguments: block.arguments });
		if (!DIFF_TOOLS.has(block.name)) continue;
		if (result === undefined || result.isError === true) continue;
		for (const row of diffRows(result.details)) addDiffRow(row);
	}

	const isSuccess = (id: string): boolean => {
		if (syntheticStatus.has(id)) return syntheticStatus.get(id) === true;
		const result = resultOf(id);
		return result !== undefined && result.isError !== true;
	};
	const isFailure = (id: string): boolean => {
		if (syntheticStatus.has(id)) return syntheticStatus.get(id) === false;
		const result = resultOf(id);
		return result !== undefined && result.isError === true;
	};

	const artifacts = finalArtifacts(syntheticBlocks, isSuccess);
	const files: TurnFileChange[] = artifacts.map(artifact => {
		const row = stats.get(artifact.path);
		return {
			path: artifact.path,
			added: row?.added ?? 0,
			removed: row?.removed ?? 0,
			hasDiff: row !== undefined,
			...(row ? { diffs: row.diffs } : {}),
		};
	});
	// Failed writes (#W380): a write-class call that errored and whose path
	// never landed a success this turn still gets a row (marked failed),
	// appended after the successes in encounter order. Paths come from the
	// same artifactPaths reading as the success set — no invented data.
	const succeeded = new Set(files.map(file => file.path));
	const failedSeen = new Set<string>();
	for (const block of syntheticBlocks) {
		if (!isFailure(block.id)) continue;
		for (const path of artifactPaths(block.name, block.arguments)) {
			if (succeeded.has(path) || failedSeen.has(path)) continue;
			failedSeen.add(path);
			files.push({ path, added: 0, removed: 0, hasDiff: false, failed: true });
		}
	}
	return files;
}

/** One turn's changed files for the review surface, oldest first. */
export interface TurnReview {
	/** Epoch ms of the turn's first assistant message, when recorded. */
	startedAt: number | null;
	files: TurnFileChange[];
}

/**
 * Per-turn file changes over a whole journal, for the review surface.
 * Turn boundaries mirror the transcript's own: a user message flushes the
 * accumulated assistant messages. Only turns that touched files appear.
 * Pure read over entries the transcript already holds — no daemon snapshot
 * (an edit result's carried diff IS that operation's turn-local diff; a
 * plain write's file falls back to the working-tree diff at render time).
 */
export function collectTurnReviews(entries: readonly SessionEntry[]): TurnReview[] {
	const results = new Map<string, { isError?: boolean; details?: unknown }>();
	for (const entry of entries) {
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role === "toolResult") {
			results.set(message.toolCallId, { isError: message.isError === true, details: message.details });
		}
	}
	const resultOf = (id: string) => results.get(id);
	const reviews: TurnReview[] = [];
	let blocks: TurnFileBlocks = [];
	let startedAt: number | null = null;
	const flush = (): void => {
		if (blocks.length === 0) return;
		const files = collectTurnFiles(blocks, resultOf);
		if (files.length > 0) reviews.push({ startedAt, files });
		blocks = [];
		startedAt = null;
	};
	for (const entry of entries) {
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role === "user") {
			flush();
		} else if (message.role === "assistant") {
			if (startedAt === null && typeof message.timestamp === "number") startedAt = message.timestamp;
			blocks = [...blocks, ...message.content];
		}
	}
	flush();
	return reviews;
}

/** Turn-wide `+A −R` totals over the files that reported a diff. */
export function turnFileTotals(files: readonly TurnFileChange[]): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const file of files) {
		if (!file.hasDiff) continue;
		added += file.added;
		removed += file.removed;
	}
	return { added, removed };
}

/** `src/foo.tsx` → `foo.tsx`; the row keeps the full path in its title. */
export function fileBaseName(path: string): string {
	const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	return index >= 0 ? path.slice(index + 1) : path;
}
