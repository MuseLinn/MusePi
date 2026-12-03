import { describe, expect, it } from "bun:test";
import { projectOnlySessions } from "./session-list-kind";

const rows = [
	{ id: "a", kind: "coding" as const, owner: { kind: "project" as const, id: "/w" }, cwd: "/w" },
	{ id: "b", kind: "bot" as const, owner: { kind: "bot" as const, id: "marvin" }, cwd: "/w" },
	{ id: "c", kind: "coding" as const, owner: null, cwd: "/w" },
];

describe("project grouping", () => {
	it("excludes bot sessions from project grouping", () => {
		expect(projectOnlySessions(rows).map(r => r.id)).toEqual(["a", "c"]);
	});

	it("keeps rows with no recorded owner in the project lane", () => {
		expect(projectOnlySessions(rows).some(r => r.id === "c")).toBe(true);
	});
});

describe("the tree excludes the bot lane", () => {
	it("drops bot rows so a bot workspace cannot appear inside a project", () => {
		// The sidebar buckets the tree by cwd; a bot whose workspace IS a project
		// folder must still not join that project's block.
		const rows = [
			{ id: "a", owner: { kind: "project", id: "/w" } },
			{ id: "b", owner: { kind: "bot", id: "marvin" } },
		];
		expect(projectOnlySessions(rows).map(r => r.id)).toEqual(["a"]);
	});
});
