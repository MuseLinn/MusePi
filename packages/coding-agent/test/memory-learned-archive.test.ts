import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getMemoryRoot, saveLearnedLesson } from "@musepi/pi-coding-agent/memories";
import { TempDir } from "@musepi/pi-utils";

/**
 * Lessons that fall off the cap are ARCHIVED, not dropped.
 *
 * The live `learned.md` loads every turn, so it has to stay bounded. Dropping
 * the oldest entries would make a lesson that is still true unfindable the
 * moment the file filled up; archiving keeps it on disk, out of the prompt.
 */

const temps: TempDir[] = [];
afterEach(async () => {
	for (const dir of temps.splice(0)) await dir.remove();
});

async function fixture() {
	const dir = await TempDir.create("@learned-archive-");
	temps.push(dir);
	const agentDir = dir.path();
	const cwd = path.join(agentDir, "project");
	return { agentDir, cwd, root: getMemoryRoot(agentDir, cwd) };
}

describe("the lessons cap", () => {
	it("moves the oldest lessons into archive.md instead of deleting them", async () => {
		const { agentDir, cwd, root } = await fixture();
		// 101 lessons: exactly one must fall off the 100-entry cap.
		for (let index = 0; index < 101; index += 1) {
			await saveLearnedLesson(agentDir, cwd, { content: `lesson number ${index}` });
		}

		const live = await Bun.file(path.join(root, "learned.md")).text();
		expect(live).toContain("lesson number 100");
		// The first one is gone from the live file…
		expect(live).not.toContain("lesson number 0");

		// …and present in the archive.
		const archived = await fs.readFile(path.join(root, "archive.md"), "utf8");
		expect(archived).toContain("lesson number 0");
		expect(archived).toContain("archived");
	});

	it("keeps the archive out of what loads", async () => {
		const { agentDir, cwd, root } = await fixture();
		for (let index = 0; index < 101; index += 1) {
			await saveLearnedLesson(agentDir, cwd, { content: `lesson number ${index}` });
		}
		// The prompt build reads `learned.md` only; the archive sits beside it.
		const archived = await Bun.file(path.join(root, "archive.md")).text();
		expect(archived.length).toBeGreaterThan(0);
		const live = await Bun.file(path.join(root, "learned.md")).text();
		expect(live).not.toContain("_(archived");
	});
});
