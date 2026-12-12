import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botSkillsDir, parkPendingLearning, readPendingLearnings, removePendingLearning } from "./learnings";
import { writeBot } from "./store";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "bot-learnings-"));
}

const proposal = { action: "create" as const, name: "poster-flow", description: "画海报的流程", body: "# 步骤" };

describe("pending learnings", () => {
	test("parks, reads back in order, and removes by id", () => {
		const dir = tempDir();
		const first = parkPendingLearning("chief", proposal, dir, 1_000);
		const second = parkPendingLearning("chief", { ...proposal, name: "second-skill" }, dir, 2_000);
		expect(readPendingLearnings("chief", dir).map(entry => entry.id)).toEqual([first.id, second.id]);
		expect(readPendingLearnings("writer", dir)).toEqual([]);
		expect(removePendingLearning("chief", first.id, dir)?.name).toBe("poster-flow");
		expect(readPendingLearnings("chief", dir).map(entry => entry.id)).toEqual([second.id]);
		expect(removePendingLearning("chief", first.id, dir)).toBeNull();
	});

	test("refuses an invalid skill name at park time", () => {
		const dir = tempDir();
		expect(() => parkPendingLearning("chief", { ...proposal, name: "../Escape" }, dir)).toThrow(/Invalid skill name/);
		expect(readPendingLearnings("chief", dir)).toEqual([]);
	});

	test("botSkillsDir lands in the bot workspace's project skills", () => {
		const dir = tempDir();
		const workspace = join(dir, "workspace", "chief");
		mkdirSync(workspace, { recursive: true });
		writeBot({ id: "chief", name: "Chief", workspace }, dir);
		expect(botSkillsDir("chief", dir)).toBe(join(workspace, ".musepi", "skills"));
		expect(botSkillsDir("ghost", dir)).toBeNull();
	});
});
