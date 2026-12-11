import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBotSections, writeBotSections } from "./sections";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "bot-sections-"));
}

describe("bot sections store", () => {
	test("round-trips the arrangement in order", () => {
		const dir = tempDir();
		const saved = writeBotSections(
			[
				{ id: "work", name: "Work", botIds: ["a", "b"] },
				{ id: "home", name: "Home", botIds: ["c"] },
			],
			dir,
		);
		expect(saved.map(section => section.id)).toEqual(["work", "home"]);
		expect(readBotSections(dir)).toEqual(saved);
	});

	test("a bot claimed twice stays in the first section only", () => {
		const dir = tempDir();
		const saved = writeBotSections(
			[
				{ id: "one", name: "One", botIds: ["a", "b", "a"] },
				{ id: "two", name: "Two", botIds: ["b", "c"] },
			],
			dir,
		);
		expect(saved[0]?.botIds).toEqual(["a", "b"]);
		expect(saved[1]?.botIds).toEqual(["c"]);
	});

	test("missing or corrupt documents read as no sections", () => {
		const dir = tempDir();
		expect(readBotSections(dir)).toEqual([]);
		writeFileSync(join(dir, "bot-sections.json"), "{not json", "utf8");
		expect(readBotSections(dir)).toEqual([]);
		writeFileSync(
			join(dir, "bot-sections.json"),
			JSON.stringify({
				sections: [{ id: "ok", name: "Ok", botIds: ["a"] }, { junk: true }, { id: "ok", name: "Dup" }],
			}),
			"utf8",
		);
		expect(readBotSections(dir)).toEqual([{ id: "ok", name: "Ok", botIds: ["a"] }]);
	});
});
