/**
 * Per-turn file-change snapshots for the review surface (dsh
 * `workspace/changes` parity): the daemon host records, per agent run, the
 * pre-image of every file a mutating tool is about to touch (captured
 * synchronously at `tool_execution_start`, before the tool runs) and the
 * post-image at `agent_end`. The review panel then shows an exact
 * turn-start → turn-end comparison per file instead of reconstructing it
 * from tool-call arguments.
 *
 * Bounded by construction: at most 64 files and 1MB per file per turn, the
 * last 20 turns per session. Oversized or binary files are recorded as
 * such (no texts kept); a capture failure degrades to "no snapshot" and
 * the panel falls back to entry-derived diffs — recording must never fail
 * a turn.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { runGitRead } from "./git-runner";

export interface TurnFileSnapshot {
	path: string;
	/** Display path (workspace-relative when inside the turn cwd). */
	display: string;
	added: number;
	deleted: number;
	binary: boolean;
	oversized: boolean;
	original: string | null;
	modified: string | null;
}

export interface TurnSnapshot {
	seq: number;
	startedAt: number;
	endedAt: number;
	cwd: string;
	files: TurnFileSnapshot[];
}

export interface TurnFileSummary {
	path: string;
	display: string;
	added: number;
	deleted: number;
	binary: boolean;
	oversized: boolean;
}

export interface TurnSummary {
	seq: number;
	startedAt: number;
	endedAt: number;
	cwd: string;
	files: TurnFileSummary[];
}

const MAX_FILES_PER_TURN = 64;
const MAX_FILE_BYTES = 1_000_000;
const MAX_TURNS = 20;
const BINARY_SNIFF_BYTES = 8192;

function isBinaryText(text: string | null): boolean {
	if (text === null) return false;
	return text.slice(0, BINARY_SNIFF_BYTES).includes("\0");
}

/** Parse `git diff --numstat` output (tab-separated; `-` counts = binary). */
export function parseNumstat(output: string): Map<string, { added: number; deleted: number; binary: boolean }> {
	const out = new Map<string, { added: number; deleted: number; binary: boolean }>();
	for (const line of output.split("\n")) {
		if (!line.trim()) continue;
		const [addedRaw, deletedRaw, ...rest] = line.split("\t");
		const filePath = rest.join("\t").trim();
		if (!filePath) continue;
		const binary = addedRaw === "-" || deletedRaw === "-";
		out.set(filePath, {
			added: binary ? 0 : Number.parseInt(addedRaw ?? "0", 10) || 0,
			deleted: binary ? 0 : Number.parseInt(deletedRaw ?? "0", 10) || 0,
			binary,
		});
	}
	return out;
}

type NumstatFn = (
	files: { display: string; original: string | null; modified: string | null }[],
) => Promise<Map<string, { added: number; deleted: number; binary: boolean }>>;

/** Exact line counts via `git diff --no-index` over temp pre/post trees.
 *  One invocation per finalized turn; temp files are always cleaned up. */
const gitNumstat: NumstatFn = async files => {
	const usable = files.filter(f => f.original !== null || f.modified !== null);
	if (usable.length === 0) return new Map();
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-turndiff-"));
	try {
		const writeSide = async (side: "pre" | "post", filePath: string, content: string | null): Promise<void> => {
			const target = path.join(dir, side, filePath);
			await fs.mkdir(path.dirname(target), { recursive: true });
			await fs.writeFile(target, content ?? "", "utf8");
		};
		await Promise.all(
			usable.flatMap(f => [writeSide("pre", f.display, f.original), writeSide("post", f.display, f.modified)]),
		);
		const res = await runGitRead(dir, ["diff", "--no-index", "--numstat", "pre", "post"], 15_000);
		const counts = parseNumstat(res.stdout);
		// `--no-index` reports paths as `pre/<path>` / `post/<path>` pairs in
		// rename form or a single side's prefix; normalize back to display.
		const normalized = new Map<string, { added: number; deleted: number; binary: boolean }>();
		for (const [filePath, value] of counts) {
			const display = filePath.replace(/^(?:pre|post)\//, "");
			normalized.set(display, value);
		}
		return normalized;
	} finally {
		await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
	}
};

/** Multiset line-diff fallback when git is unavailable: moved lines count as
 *  one removal + one addition (monotonic, never negative). */
function multisetCounts(original: string | null, modified: string | null): { added: number; deleted: number } {
	const countLines = (text: string | null): string[] => (text === null || text === "" ? [] : text.split("\n"));
	const before = countLines(original);
	const after = countLines(modified);
	const remaining = new Map<string, number>();
	for (const line of before) remaining.set(line, (remaining.get(line) ?? 0) + 1);
	let added = 0;
	for (const line of after) {
		const left = remaining.get(line) ?? 0;
		if (left > 0) remaining.set(line, left - 1);
		else added += 1;
	}
	let deleted = 0;
	for (const left of remaining.values()) deleted += left;
	return { added, deleted };
}

interface PendingTurn {
	seq: number;
	startedAt: number;
	cwd: string;
	/** Absolute path → pre-image text (null = absent or oversized; oversized tracked separately). */
	pre: Map<string, string | null>;
	oversized: Set<string>;
}

export class TurnChangeRecorder {
	#pending: PendingTurn | null = null;
	#turns: TurnSnapshot[] = [];
	#nextSeq = 1;

	constructor(private readonly numstat: NumstatFn = gitNumstat) {}

	/** Open a turn at agent_start. An abandoned pending turn (previous run
	 *  never ended cleanly in this process) is dropped. */
	begin(cwd: string): void {
		this.#pending = { seq: this.#nextSeq++, startedAt: Date.now(), cwd, pre: new Map(), oversized: new Set() };
	}

	/** Whether a pre-image (or oversized mark) already exists for this path. */
	hasPreImage(absPath: string): boolean {
		return this.#pending !== null && (this.#pending.pre.has(absPath) || this.#pending.oversized.has(absPath));
	}

	/** Record one file's pre-image. First touch wins — later touches in the
	 *  same turn keep the turn-start image. */
	notePreImage(absPath: string, content: string | null, oversized = false): void {
		const pending = this.#pending;
		if (!pending || this.hasPreImage(absPath)) return;
		if (pending.pre.size + pending.oversized.size >= MAX_FILES_PER_TURN) return;
		if (oversized) pending.oversized.add(absPath);
		else pending.pre.set(absPath, content);
	}

	/** Close the turn at agent_end: read post-images, compute exact counts,
	 *  keep the snapshot. Returns null when nothing was touched. */
	async finalize(postReader: (absPath: string) => Promise<string | null>): Promise<TurnSnapshot | null> {
		const pending = this.#pending;
		this.#pending = null;
		if (!pending || (pending.pre.size === 0 && pending.oversized.size === 0)) return null;

		const displayOf = (absPath: string): string => {
			const rel = path.relative(pending.cwd, absPath);
			return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : absPath;
		};

		const entries: { absPath: string; display: string; original: string | null; modified: string | null }[] = [];
		for (const [absPath, original] of pending.pre) {
			entries.push({ absPath, display: displayOf(absPath), original, modified: await postReader(absPath) });
		}
		for (const absPath of pending.oversized) {
			entries.push({
				absPath,
				display: displayOf(absPath),
				original: "oversized",
				modified: await postReader(absPath),
			});
		}

		const changed = entries.filter(e => e.original !== e.modified);
		if (changed.length === 0) return null;

		let counts: Map<string, { added: number; deleted: number; binary: boolean }>;
		try {
			counts = await this.numstat(
				changed.map(e => ({
					display: e.display,
					original: e.original === "oversized" ? null : e.original,
					modified: e.modified,
				})),
			);
		} catch {
			counts = new Map();
		}

		const files: TurnFileSnapshot[] = changed.map(entry => {
			const oversized =
				pending.oversized.has(entry.absPath) ||
				(entry.modified !== null && Buffer.byteLength(entry.modified, "utf8") > MAX_FILE_BYTES);
			const binary = !oversized && (isBinaryText(entry.original) || isBinaryText(entry.modified));
			const stat = counts.get(entry.display);
			const fallback = stat
				? { added: stat.added, deleted: stat.deleted }
				: multisetCounts(entry.original === "oversized" ? null : entry.original, entry.modified);
			return {
				path: entry.absPath,
				display: entry.display,
				added: binary ? 0 : fallback.added,
				deleted: binary ? 0 : fallback.deleted,
				binary,
				oversized,
				original: oversized || binary ? null : entry.original === "oversized" ? null : entry.original,
				modified: oversized || binary ? null : entry.modified,
			};
		});

		const snapshot: TurnSnapshot = {
			seq: pending.seq,
			startedAt: pending.startedAt,
			endedAt: Date.now(),
			cwd: pending.cwd,
			files,
		};
		this.#turns = [...this.#turns, snapshot].slice(-MAX_TURNS);
		return snapshot;
	}

	/** Summaries oldest-first, texts stripped (the diff RPC serves those). */
	summaries(): TurnSummary[] {
		return this.#turns.map(turn => ({
			seq: turn.seq,
			startedAt: turn.startedAt,
			endedAt: turn.endedAt,
			cwd: turn.cwd,
			files: turn.files.map(f => ({
				path: f.path,
				display: f.display,
				added: f.added,
				deleted: f.deleted,
				binary: f.binary,
				oversized: f.oversized,
			})),
		}));
	}

	getFile(seq: number, displayOrAbs: string): TurnFileSnapshot | null {
		const turn = this.#turns.find(t => t.seq === seq);
		if (!turn) return null;
		return turn.files.find(f => f.display === displayOrAbs || f.path === displayOrAbs) ?? null;
	}

	discard(): void {
		this.#pending = null;
		this.#turns = [];
	}
}

/** Cap for the recorder's per-file capture (shared with the host's sync
 *  pre-image read so both sides agree on what "oversized" means). */
export const TURN_SNAPSHOT_MAX_FILE_BYTES = MAX_FILE_BYTES;
