/**
 * The record of what each memory change replaced.
 *
 * MusePi rewrites its memory files in place. `learned.md` takes a new lesson at
 * the top and drops the oldest past the cap; `MEMORY.md` and `memory_summary.md`
 * are replaced whole by each consolidation. Nothing kept the previous content, so
 * an edit that went wrong could not be undone and could not even be seen: the
 * file simply looked different, with no way to ask what it said before.
 *
 * The reference implementation's answer is the one adopted here — files change in
 * place and a journal keeps what each change replaced, so history needs no git.
 * Each row holds the line before and the line after, which makes a diff readable
 * straight out of the log and an undo possible without any other state.
 *
 * Three properties, each from a way this goes wrong:
 *
 * - **Append-only, one JSON object per line.** A partially written last line is
 *   the only damage a crash can do, and it is recoverable by ignoring that line —
 *   a JSON array rewritten whole would lose everything.
 * - **A torn last line is not read as a change.** It is reported separately, so a
 *   reader never acts on half a record.
 * - **Bounded.** The log is rotated by size, not by date: a busy workspace should
 *   not grow a file without limit, and the point of the log is recent history.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";

/** The journal's name inside a memory root. */
export const JOURNAL_FILE = "journal.jsonl";

/** Rotated file suffix; the previous generation is kept beside the live one. */
const ROTATED_SUFFIX = ".1";

/**
 * How large the log may grow before it is rotated.
 *
 * A memory change is one line of a few hundred bytes, so 2 MB is several thousand
 * changes — far more history than anyone scrolls through, and small enough that a
 * synchronous-looking read of the tail stays cheap.
 */
export const JOURNAL_MAX_BYTES = 2 * 1024 * 1024;

/** What one change did. */
export type JournalOp =
	/** A lesson or note was added. */
	| "add"
	/** A lesson was replaced or removed. */
	| "remove"
	/** A whole file was rewritten by a consolidation pass. */
	| "rewrite"
	/** Memory was cleared. */
	| "clear";

/** One change: what it touched, and the text on either side. */
export interface JournalRow {
	/** Stable per row, so a replay after an interruption does not add a second. */
	id: string;
	/** Epoch milliseconds. */
	at: number;
	op: JournalOp;
	/** File path relative to the memory root, with forward slashes so the log
	 *  survives a move to another platform. */
	file: string;
	/** The line (or the whole replacement, for a `rewrite`) that was there
	 *  before. Absent when the change added something new. */
	before?: string;
	/** What is there now. Absent when the change removed something. */
	after?: string;
	/** Which backend performed it, for diagnostics. */
	backend?: string;
	/** Batch this row belongs to (one tidy/contradiction pass), so the whole
	 *  pass can be undone together. Absent on ordinary single writes. */
	batch?: string;
}

export function journalPath(memoryRoot: string): string {
	return path.join(memoryRoot, JOURNAL_FILE);
}

/**
 * Read every whole row. A torn final line is reported but never returned.
 *
 * A crash can land in three places during an append, and they differ:
 *
 * - **Before the write** — nothing was added. The log is clean.
 * - **After the JSON, before the newline** — the row is COMPLETE, it just has no
 *   terminator. It parses, so it is a real change and is returned. Dropping it
 *   would lose a change that provably happened.
 * - **Mid-JSON** — an unparseable remainder. It is reported as torn and skipped:
 *   it is evidence, but acting on half a record is worse than ignoring it.
 *
 * So "torn" is decided by whether the tail parses, not by whether it ends in a
 * newline. The earlier version conflated the two and silently discarded complete
 * changes that were merely missing their terminator.
 */
export async function readJournal(memoryRoot: string): Promise<{ rows: JournalRow[]; torn: boolean }> {
	let raw: string;
	try {
		raw = await fs.readFile(journalPath(memoryRoot), "utf8");
	} catch {
		return { rows: [], torn: false };
	}
	if (!raw) return { rows: [], torn: false };
	const rows: JournalRow[] = [];
	const segments = raw.split("\n");
	// A terminated file leaves a trailing empty segment; anything else is the
	// unterminated tail.
	if (raw.endsWith("\n")) segments.pop();
	let torn = false;
	for (const [index, line] of segments.entries()) {
		if (!line.trim()) continue;
		try {
			rows.push(JSON.parse(line) as JournalRow);
		} catch {
			// Only the final segment can be a genuine partial write. Anything
			// earlier is a corrupt row in the middle of the log, which is skipped
			// as well but does not mean the log is torn at its end.
			if (index === segments.length - 1) torn = true;
		}
	}
	return { rows, torn };
}

/**
 * Append one row.
 *
 * The rotation check runs before the append so the live file never exceeds the
 * cap by more than this one row. Failure to rotate does not fail the append: a
 * missing bit of history beats losing the record of the change being made.
 */
export async function appendJournalRow(memoryRoot: string, row: JournalRow): Promise<void> {
	const target = journalPath(memoryRoot);
	await fs.mkdir(memoryRoot, { recursive: true });
	try {
		const size = (await fs.stat(target)).size;
		if (size >= JOURNAL_MAX_BYTES) {
			// Rename rather than truncate: the previous generation survives for
			// anyone reading back through it.
			await fs.rename(target, target + ROTATED_SUFFIX);
		}
	} catch {
		// No journal yet, or it could not be rotated. Either way the append below
		// is still the right next step.
	}
	await fs.appendFile(target, `${JSON.stringify(row)}\n`, "utf8");
}

/**
 * Build a row with a fresh id.
 *
 * The id exists so a change finished twice (after an interruption) does not get
 * a second row: a caller can check `readJournal` for it before appending.
 */
export function journalRow(input: Omit<JournalRow, "id" | "at"> & { at?: number }): JournalRow {
	return {
		id: `${input.at ?? Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
		at: input.at ?? Date.now(),
		op: input.op,
		file: input.file,
		...(input.before !== undefined ? { before: input.before } : {}),
		...(input.after !== undefined ? { after: input.after } : {}),
		...(input.backend !== undefined ? { backend: input.backend } : {}),
		...(input.batch !== undefined ? { batch: input.batch } : {}),
	};
}
