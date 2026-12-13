import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
	getMemoryRoot,
	listMemoryBatches,
	moveLearnedLinesToTopics,
	readTopicLessons,
	removeLearnedLines,
	replaceLearnedLine,
	saveTopicLesson,
	tidyLearnedLessons,
	undoMemoryBatch,
} from "@musepi/pi-coding-agent/memories";
import { listMemoryEntries } from "@musepi/pi-coding-agent/memories/entries";
import {
	parseContradictionVerdict,
	parseMergeVerdict,
	parsePromotionVerdict,
} from "@musepi/pi-coding-agent/memory-backend/musemem-backend";
import { removeWithRetries } from "@musepi/pi-utils";

/**
 * Learned-lessons hygiene (the idle tidy): semantic dedupe, `until:`
 * expiry into the archive, and cap eviction that never touches pinned
 * rows. Seeded files are written newest-first, exactly as the store writes.
 */

describe("parseContradictionVerdict", () => {
	it("validates indexes, dedupes, and caps drops at 20% oldest-first", () => {
		expect(parseContradictionVerdict('{"drop":[3,1,1,99,-2]}', 10)).toEqual([3, 1]);
		expect(parseContradictionVerdict('{"drop":[0,1,2,3,4,5,6,7,8,9]}', 10)).toEqual([9, 8]);
		expect(parseContradictionVerdict("no json here", 10)).toEqual([]);
		expect(parseContradictionVerdict('{"drop":"x"}', 5)).toEqual([]);
	});
});

describe("parseMergeVerdict", () => {
	it("validates groups, disjointness, and the 20% touch cap", () => {
		const text = JSON.stringify({
			merges: [
				{ keep: 0, drop: [2], merged: "Deploy on Fridays is banned" },
				{ keep: 1, drop: [1], merged: "self-drop is invalid" },
				{ keep: 3, drop: [0], merged: "overlaps first group" },
				{ keep: 99, drop: [4], merged: "out of range" },
			],
		});
		expect(parseMergeVerdict(text, 10)).toEqual([{ keep: 0, drop: [2], merged: "Deploy on Fridays is banned" }]);
		expect(parseMergeVerdict("no json", 10)).toEqual([]);
	});
});

describe("parsePromotionVerdict", () => {
	it("validates topics, excludes pinned rows, and caps at 20%", () => {
		const text = JSON.stringify({
			promote: [
				{ index: 1, topic: "Deploy Notes" },
				{ index: 2, topic: "ok-topic" },
				{ index: 3, topic: "pinned-one" },
				{ index: 99, topic: "nope" },
			],
		});
		const moves = parsePromotionVerdict(text, 10, i => i === 3);
		// "Deploy Notes" has a space → invalid topic dropped; pinned index 3 skipped.
		expect(moves).toEqual([{ index: 2, topic: "ok-topic" }]);
	});
});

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
		const result = await saveTopicLesson(agentDir, projCwd, "deploy-notes", {
			content: "Friday deploys stay banned",
		});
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

	it("journals tidy removals under one batch and undoes the batch whole", async () => {
		await seed(["- Deploy on Fridays.", "- deploy on fridays", "- Keep this one"]);
		await tidyLearnedLessons(agentDir, projCwd);
		expect(await readLearned()).not.toContain("deploy on fridays");

		const batches = await listMemoryBatches(agentDir, projCwd);
		expect(batches).toHaveLength(1);
		expect(batches[0]?.batch.startsWith("tidy-")).toBe(true);
		expect(batches[0]?.removed).toBe(1);

		const result = await undoMemoryBatch(agentDir, projCwd, batches[0]!.batch);
		expect(result.undone).toBe(1);
		const restored = await readLearned();
		expect(restored).toContain("- deploy on fridays");
		expect(restored).toContain("- Keep this one");
	});

	it("replaceLearnedLine rewrites the keeper under the merge batch and undo restores it", async () => {
		await seed(["- Deploy on Fridays. _(context: rollout)_", "- Other lesson"]);
		const replaced = await replaceLearnedLine(
			agentDir,
			projCwd,
			"- Deploy on Fridays. _(context: rollout)_",
			"- Never deploy on Fridays",
			"merge-test",
		);
		expect(replaced).toBe(true);
		expect(await readLearned()).toContain("- Never deploy on Fridays");
		const batches = await listMemoryBatches(agentDir, projCwd);
		expect(batches.map(b => b.batch)).toContain("merge-test");
		// Rewrite rows undo by restoring the before text.
		const undo = await undoMemoryBatch(agentDir, projCwd, "merge-test");
		expect(undo.undone).toBe(1);
		expect(undo.skipped).toBe(0);
		expect(await readLearned()).toContain("- Deploy on Fridays. _(context: rollout)_");
		await removeLearnedLines(agentDir, projCwd, ["- Other lesson"], "merge-test-2");
		expect(await readLearned()).not.toContain("- Other lesson");
	});

	it("moves lines to a topic file under one batch and undoes the move whole", async () => {
		await seed(["- Deploy Friday mornings only", "- Long runbook detail for deploys", "- Keep this resident"]);
		const result = await moveLearnedLinesToTopics(
			agentDir,
			projCwd,
			[{ line: "- Long runbook detail for deploys", topic: "deploy" }],
			"promote-test",
		);
		expect(result.moved).toBe(1);
		expect(await readLearned()).not.toContain("Long runbook detail");
		const topicText = await Bun.file(path.join(path.dirname(learnedFile), "memory", "deploy.md")).text();
		expect(topicText).toContain("- Long runbook detail for deploys");

		const undo = await undoMemoryBatch(agentDir, projCwd, "promote-test");
		expect(undo.undone).toBe(2);
		expect(await readLearned()).toContain("- Long runbook detail for deploys");
		expect(await Bun.file(path.join(path.dirname(learnedFile), "memory", "deploy.md")).text()).not.toContain(
			"Long runbook detail",
		);
	});

	it("is a no-op on a clean file", async () => {
		await seed(["- One", "- Two"]);
		const result = await tidyLearnedLessons(agentDir, projCwd);
		expect(result).toEqual({ removed: 0, archived: 0 });
		expect(await readLearned()).toBe("- One\n- Two\n");
	});
});
