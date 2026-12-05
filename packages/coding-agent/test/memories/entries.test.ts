/**
 * Listing and editing saved facts, for the memory dialog.
 *
 * The interesting failures here are not "did the text change" — a plain rewrite
 * does that. They are: does an id survive a reload, and can a stale id hit the
 * wrong entry? A dialog that removes the wrong fact when someone says "that one"
 * is worse than one that cannot remove at all.
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { editMemoryEntry, listMemoryEntries } from "../../src/memories/entries";

async function withRoot<T>(fn: (root: string) => Promise<T>): Promise<T> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-entries-"));
	try {
		return await fn(dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

async function seed(root: string, body: string): Promise<void> {
	await fs.writeFile(path.join(root, "learned.md"), body, "utf8");
}

describe("memory entries", () => {
	test("lists bullets as facts, newest first as written", async () => {
		await withRoot(async root => {
			await seed(root, "# Lessons\n\n- The user writes Go\n- The project uses Bun\n");
			const entries = await listMemoryEntries(root);
			expect(entries.map(entry => entry.text)).toEqual(["The user writes Go", "The project uses Bun"]);
			for (const entry of entries) expect(entry.scope).toBe("project");
		});
	});

	test("non-bullet prose is not an entry", async () => {
		await withRoot(async root => {
			// Headings and paragraphs are the person's own writing; only bullets are
			// facts the agent saved.
			await seed(root, "# Heading\n\nSome prose.\n\n- A real fact\n");
			const entries = await listMemoryEntries(root);
			expect(entries).toHaveLength(1);
			expect(entries[0]?.text).toBe("A real fact");
		});
	});

	test("an id survives a reload — the dialog lists twice and must agree", async () => {
		await withRoot(async root => {
			await seed(root, "- A fact\n");
			const first = await listMemoryEntries(root);
			const second = await listMemoryEntries(root);
			expect(first[0]?.id).toBe(second[0]?.id);
		});
	});

	test("ids differ per fact", async () => {
		await withRoot(async root => {
			await seed(root, "- One\n- Two\n");
			const entries = await listMemoryEntries(root);
			expect(entries[0]?.id).not.toBe(entries[1]?.id);
		});
	});

	test("update replaces the one bullet and leaves everything else byte-identical", async () => {
		await withRoot(async root => {
			const original = "# Lessons\n\nKeep this prose.\n\n- First fact\n- Second fact\n";
			await seed(root, original);
			const entries = await listMemoryEntries(root);
			const target = entries.find(entry => entry.text === "First fact");
			expect(target).toBeDefined();

			const result = await editMemoryEntry(root, { op: "update", id: target!.id, text: "First fact, corrected" });
			expect(result.ok).toBe(true);

			const after = await fs.readFile(path.join(root, "learned.md"), "utf8");
			// The prose and the other bullet must survive untouched: this writer
			// edits one line, it does not reformat the file.
			expect(after).toBe("# Lessons\n\nKeep this prose.\n\n- First fact, corrected\n- Second fact\n");
		});
	});

	test("forget removes the whole line, marker included", async () => {
		await withRoot(async root => {
			await seed(root, "- Keep\n- Remove me\n");
			const entries = await listMemoryEntries(root);
			const target = entries.find(entry => entry.text === "Remove me");
			const result = await editMemoryEntry(root, { op: "forget", id: target!.id });
			expect(result.ok).toBe(true);
			expect(await fs.readFile(path.join(root, "learned.md"), "utf8")).toBe("- Keep\n");
		});
	});

	test("a stale id fails instead of hitting a neighbour", async () => {
		await withRoot(async root => {
			await seed(root, "- One\n- Two\n");
			const entries = await listMemoryEntries(root);
			const staleId = entries[0]!.id;
			// Change it, which changes its id, then reuse the old one.
			await editMemoryEntry(root, { op: "update", id: staleId, text: "One, edited" });
			const again = await editMemoryEntry(root, { op: "forget", id: staleId });
			// Refused, not silently applied to whatever now sits in that position.
			expect(again.ok).toBe(false);
			expect(again.error).toContain("no longer there");
			// Both facts are still there — the wrong one was not removed.
			const remaining = await listMemoryEntries(root);
			expect(remaining.map(entry => entry.text)).toEqual(["One, edited", "Two"]);
		});
	});

	test("an empty replacement is refused", async () => {
		await withRoot(async root => {
			await seed(root, "- Something\n");
			const entries = await listMemoryEntries(root);
			const result = await editMemoryEntry(root, { op: "update", id: entries[0]!.id, text: "   " });
			// Blanking an entry would leave a bullet marker with no fact in it.
			expect(result.ok).toBe(false);
			expect(await fs.readFile(path.join(root, "learned.md"), "utf8")).toBe("- Something\n");
		});
	});

	test("a missing file is reported, not created", async () => {
		await withRoot(async root => {
			const result = await editMemoryEntry(root, { op: "forget", id: "learned.md:deadbeefdeadbeef" });
			expect(result.ok).toBe(false);
			// No file appears where there was none.
			await expect(fs.stat(path.join(root, "learned.md"))).rejects.toBeDefined();
		});
	});

	test("a trailing-newline-less file is not given one", async () => {
		await withRoot(async root => {
			await fs.writeFile(path.join(root, "learned.md"), "- One\n- Two", "utf8");
			const entries = await listMemoryEntries(root);
			const target = entries.find(entry => entry.text === "One");
			await editMemoryEntry(root, { op: "update", id: target!.id, text: "One edited" });
			// The writer edits a line; it does not decide the file should end with a
			// newline it never had.
			expect(await fs.readFile(path.join(root, "learned.md"), "utf8")).toBe("- One edited\n- Two");
		});
	});
});
