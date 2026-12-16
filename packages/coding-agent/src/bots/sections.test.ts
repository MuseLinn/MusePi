import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nextBotSectionId, placeBotInSection, readBotSections, writeBotSections } from "./sections";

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

describe("placeBotInSection", () => {
	const base = () => [
		{ id: "design", name: "Design", botIds: ["alice"] },
		{ id: "ops", name: "Ops", botIds: [] },
	];

	test("moves a bot into an existing section by name or id and keeps it in at most one section", () => {
		const moved = placeBotInSection(base(), "bob", "design");
		expect(moved).toMatchObject({
			ok: true,
			sectionId: "design",
			sectionName: "Design",
			created: false,
			changed: true,
		});
		if (!moved.ok) throw new Error(moved.error);
		expect(moved.sections).toEqual([
			{ id: "design", name: "Design", botIds: ["alice", "bob"] },
			{ id: "ops", name: "Ops", botIds: [] },
		]);
		// Moving alice out of Design into Ops appends her to Ops and leaves the
		// already-moved bob behind in Design. id lookup is exact; name lookup
		// ignores case.
		const toOps = placeBotInSection(moved.sections, "alice", "OPS");
		if (!toOps.ok) throw new Error(toOps.error);
		expect(toOps.sectionId).toBe("ops");
		expect(toOps.sections).toEqual([
			{ id: "design", name: "Design", botIds: ["bob"] },
			{ id: "ops", name: "Ops", botIds: ["alice"] },
		]);
	});

	test("a new name creates a section at the end and an empty string removes the bot while keeping empty sections", () => {
		const created = placeBotInSection(base(), "bob", "  Content  ");
		if (!created.ok) throw new Error(created.error);
		expect(created).toMatchObject({
			ok: true,
			created: true,
			changed: true,
			sectionId: "content",
			sectionName: "Content",
		});
		expect(created.sections).toEqual([
			{ id: "design", name: "Design", botIds: ["alice"] },
			{ id: "ops", name: "Ops", botIds: [] },
			{ id: "content", name: "Content", botIds: ["bob"] },
		]);
		const removed = placeBotInSection(created.sections, "alice", "");
		if (!removed.ok) throw new Error(removed.error);
		expect(removed).toMatchObject({ sectionId: null, sectionName: null, created: false, changed: true });
		expect(removed.sections).toEqual([
			{ id: "design", name: "Design", botIds: [] },
			{ id: "ops", name: "Ops", botIds: [] },
			{ id: "content", name: "Content", botIds: ["bob"] },
		]);
	});

	test("placing a bot where it already is is a no-op that preserves member order", () => {
		const sections = [{ id: "design", name: "Design", botIds: ["alice", "bob"] }];
		const same = placeBotInSection(sections, "alice", "Design");
		if (!same.ok) throw new Error(same.error);
		expect(same.changed).toBe(false);
		expect(same.sections[0]?.botIds).toEqual(["alice", "bob"]);
		const absent = placeBotInSection(sections, "carol", "");
		if (!absent.ok) throw new Error(absent.error);
		expect(absent.changed).toBe(false);
		expect(absent.sections[0]?.botIds).toEqual(["alice", "bob"]);
	});

	test("ambiguous duplicate names are refused instead of guessing; ids still work", () => {
		const sections = [
			{ id: "a", name: "Team", botIds: [] },
			{ id: "b", name: "team", botIds: [] },
		];
		const ambiguous = placeBotInSection(sections, "alice", "Team");
		expect(ambiguous.ok).toBe(false);
		if (!ambiguous.ok) expect(ambiguous.error).toContain("several sections are named");
		const byId = placeBotInSection(sections, "alice", "b");
		expect(byId.ok).toBe(true);
		if (byId.ok) expect(byId.sectionId).toBe("b");
	});

	test("new section ids are slugged, suffixed on collision, and capped names collapse whitespace", () => {
		const taken = new Set(["team", "section"]);
		expect(nextBotSectionId("Team", taken)).toBe("team-2");
		expect(nextBotSectionId("设计组", taken)).toBe("section-2");
		const long = "x".repeat(60);
		const placed = placeBotInSection([{ id: "team", name: "Squad", botIds: [] }], "bob", long);
		if (!placed.ok) throw new Error(placed.error);
		expect(placed.sectionName?.length).toBe(40);
		expect(placed.sectionId).toBe("x".repeat(40));
		const collapsed = placeBotInSection([], "bob", "  My   Team  ");
		if (!collapsed.ok) throw new Error(collapsed.error);
		expect(collapsed.sectionName).toBe("My Team");
	});
});
