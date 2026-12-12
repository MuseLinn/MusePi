import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { listMemoryEntries } from "@musepi/pi-coding-agent/memories/entries";
import { getMemoryRoot, readTopicLessons, saveTopicLesson, tidyLearnedLessons } from "@musepi/pi-coding-agent/memories";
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
		const earlier = await Bun.file(path.join(path.dirname(learnedFile), "memory", "earlier.md")).text();
		expect(earlier).toContain("- Lesson 100");
	});

	it("saves topic lessons to their topic file, listed and recallable but not resident", async () => {
		const result = await saveTopicLesson(agentDir, projCwd, "deploy-notes", { content: "Friday deploys stay banned" });
		expect(result.stored).toBe(1);
		const topicFile = path.join(path.dirname(learnedFile), "memory", "deploy-notes.md");
		expect(await Bun.file(topicFile).text()).toContain("- Friday deploys stay banned");
		// Not in the resident file.
		expect(await Bun.file(learnedFile).exists()).toBe(false);
		// Recall reads topics; the listing surfaces them with their source.
		expect(await readTopicLessons(getMemoryRoot(agentDir, projCwd))).toContain("Friday deploys");
		const entries = await listMemoryEntries(getMemoryRoot(agentDir, projCwd));
		expect(entries.find(e => e.text.includes("Friday deploys"))?.source).toBe("memory/deploy-notes.md");
	});

	it("is a no-op on a clean file", async () => {
		await seed(["- One", "- Two"]);
		const result = await tidyLearnedLessons(agentDir, projCwd);
		expect(result).toEqual({ removed: 0, archived: 0 });
		expect(await readLearned()).toBe("- One\n- Two\n");
	});
});
