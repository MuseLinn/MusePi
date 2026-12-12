import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getMemoryRoot, tidyLearnedLessons } from "@musepi/pi-coding-agent/memories";
import { removeWithRetries } from "@musepi/pi-utils";

/**
 * Learned-lessons hygiene (the idle tidy): semantic dedupe, `until:`
 * expiry into the archive, and cap eviction that never touches pinned
 * rows. Seeded files are written newest-first, exactly as the store writes.
 */

describe("tidyLearnedLessons", () => {
	let tmp: string;
	let agentDir: string;
	let projCwd: string;
	let learnedFile: string;

	beforeEach(async () => {
		tmp = await fs.mkdtemp(path.join(os.tmpdir(), "omp-tidy-"));
		agentDir = path.join(tmp, "agent");
		projCwd = path.join(tmp, "proj");
		learnedFile = path.join(getMemoryRoot(agentDir, projCwd), "learned.md");
	});
	afterEach(async () => {
		await removeWithRetries(tmp);
	});

	async function seed(lines: string[]): Promise<void> {
		await fs.mkdir(path.dirname(learnedFile), { recursive: true });
		await fs.writeFile(learnedFile, `${lines.join("\n")}\n`, "utf8");
	}

	async function readLearned(): Promise<string> {
		return Bun.file(learnedFile).text();
	}

	it("collapses semantic duplicates (case, provenance, punctuation) keeping the newest", async () => {
		await seed([
			"- Deploy on Fridays. _(context: rollout-7)_",
			"- deploy on fridays _(from proj, 2026-01-01)_",
			"- Something else entirely",
		]);
		const result = await tidyLearnedLessons(agentDir, projCwd);
		expect(result.removed).toBe(1);
		const text = await readLearned();
		expect(text).toContain("- Deploy on Fridays.");
		expect(text).not.toContain("deploy on fridays");
		expect(text).toContain("- Something else entirely");
	});

	it("a pinned copy wins the dedupe group over a plain newer one", async () => {
		await seed(["- Fact without marker", "- Fact without marker _(pinned)_"]);
		await tidyLearnedLessons(agentDir, projCwd);
		const text = await readLearned();
		expect(text).toContain("_(pinned)_");
		expect(text.trim().split("\n")).toHaveLength(1);
	});

	it("moves expired lessons to the archive and out of the live file", async () => {
		await seed(["- Still true", "- Stale fact _(until: 2000-01-01)_"]);
		const result = await tidyLearnedLessons(agentDir, projCwd);
		expect(result.archived).toBe(1);
		expect(await readLearned()).not.toContain("Stale fact");
		const archive = await Bun.file(path.join(path.dirname(learnedFile), "archive.md")).text();
		expect(archive).toContain("Stale fact");
		expect(archive).toContain("_(archived");
	});

	it("cap eviction skips pinned rows (oldest pinned survives, oldest plain goes)", async () => {
		const lines = Array.from({ length: 102 }, (_, i) => `- Lesson ${i}`);
		lines[101] = "- Lesson 101 _(pinned)_";
		await seed(lines);
		await tidyLearnedLessons(agentDir, projCwd);
		const text = await readLearned();
		const kept = text.trim().split("\n");
		expect(kept).toHaveLength(100);
		expect(text).toContain("- Lesson 101 _(pinned)_");
		expect(text).not.toContain("- Lesson 100\n");
		const archive = await Bun.file(path.join(path.dirname(learnedFile), "archive.md")).text();
		expect(archive).toContain("- Lesson 100");
	});

	it("is a no-op on a clean file", async () => {
		await seed(["- One", "- Two"]);
		const result = await tidyLearnedLessons(agentDir, projCwd);
		expect(result).toEqual({ removed: 0, archived: 0 });
		expect(await readLearned()).toBe("- One\n- Two\n");
	});
});
