/**
 * The memory change log.
 *
 * What is worth testing here is not "a row comes back" — that would pass for a
 * JSON array too. It is the two properties the format was chosen for: a crash can
 * only damage the last line, and the before/after pair is enough to read the
 * change without any other state.
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { appendJournalRow, JOURNAL_MAX_BYTES, journalPath, journalRow, readJournal } from "../../src/memories/journal";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-journal-"));
	try {
		return await fn(dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

describe("memory journal", () => {
	test("an absent log reads as empty, not as an error", async () => {
		await withTempDir(async root => {
			expect(await readJournal(root)).toEqual({ rows: [], torn: false });
		});
	});

	test("records the line before and after", async () => {
		await withTempDir(async root => {
			await appendJournalRow(
				root,
				journalRow({ op: "remove", file: "learned.md", before: "- old wording", after: "- new wording" }),
			);
			const { rows } = await readJournal(root);
			expect(rows).toHaveLength(1);
			// The pair is the whole point: with both sides, the change reads as a
			// diff and can be undone from the log alone.
			expect(rows[0]?.before).toBe("- old wording");
			expect(rows[0]?.after).toBe("- new wording");
		});
	});

	test("appends do not rewrite earlier rows", async () => {
		await withTempDir(async root => {
			await appendJournalRow(root, journalRow({ op: "add", file: "learned.md", after: "- one" }));
			await appendJournalRow(root, journalRow({ op: "add", file: "learned.md", after: "- two" }));
			const { rows } = await readJournal(root);
			expect(rows.map(row => row.after)).toEqual(["- one", "- two"]);
		});
	});

	test("a torn last line is skipped and reported, earlier rows survive", async () => {
		await withTempDir(async root => {
			const good = JSON.stringify(journalRow({ op: "add", file: "learned.md", after: "- kept" }));
			// Exactly what a crash mid-append leaves: a complete row, then half a row
			// with no trailing newline.
			await fs.writeFile(journalPath(root), `${good}\n{"id":"half","op":"add","fi`, "utf8");

			const { rows, torn } = await readJournal(root);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.after).toBe("- kept");
			// Reported rather than silently swallowed: a half row is evidence, but
			// it must never be read as a change that happened.
			expect(torn).toBe(true);
		});
	});

	test("a complete row whose newline was never written is still a change", async () => {
		await withTempDir(async root => {
			const row = JSON.stringify(journalRow({ op: "add", file: "learned.md", after: "- fine" }));
			// A crash can land after the JSON bytes but before the terminator. The
			// row parses, so it provably happened and must not be discarded — the
			// earlier reader dropped it and lost a real change.
			await fs.writeFile(journalPath(root), row, "utf8");
			const { rows, torn } = await readJournal(root);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.after).toBe("- fine");
			// Not torn: the tail is a whole record, only its newline is missing.
			expect(torn).toBe(false);
		});
	});

	test("an unreadable row is skipped, the rest of the log still reads", async () => {
		await withTempDir(async root => {
			const good = JSON.stringify(journalRow({ op: "add", file: "learned.md", after: "- good" }));
			await fs.writeFile(journalPath(root), `${good}\nnot json at all\n${good}\n`, "utf8");
			const { rows } = await readJournal(root);
			expect(rows).toHaveLength(2);
			for (const row of rows) expect(row.after).toBe("- good");
		});
	});

	test("rotates once past the cap and keeps the previous generation", async () => {
		await withTempDir(async root => {
			// A log at the cap, then one more row.
			await fs.mkdir(root, { recursive: true });
			await fs.writeFile(journalPath(root), "x".repeat(JOURNAL_MAX_BYTES), "utf8");
			await appendJournalRow(root, journalRow({ op: "add", file: "learned.md", after: "- over the cap" }));

			// The live file starts fresh; the previous generation is beside it, not
			// deleted — history should not evaporate because it got long.
			const rotated = await fs.readFile(`${journalPath(root)}.1`, "utf8");
			expect(rotated.length).toBe(JOURNAL_MAX_BYTES);
			const { rows } = await readJournal(root);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.after).toBe("- over the cap");
		});
	});

	test("each row carries its own id", async () => {
		await withTempDir(async root => {
			await appendJournalRow(root, journalRow({ op: "add", file: "a.md", after: "one" }));
			await appendJournalRow(root, journalRow({ op: "add", file: "a.md", after: "one" }));
			const { rows } = await readJournal(root);
			// Same content, different rows: the id is what lets a replay recognise
			// a change it already logged.
			expect(rows).toHaveLength(2);
			expect(rows[0]?.id).not.toBe(rows[1]?.id);
		});
	});
});
