import { describe, expect, it } from "bun:test";
import { projectOnlySessions } from "./session-list-kind";

describe("project grouping excludes the bot and group lanes", () => {
	it("drops group-owned rows the same way as bot-owned rows", () => {
		const rows = [
			{ id: "coding", owner: { kind: "project" }, cwd: "/w" },
			{ id: "bot", owner: { kind: "bot" }, cwd: "/w" },
			{ id: "group", owner: { kind: "group" }, cwd: "/w" },
			{ id: "unowned", owner: null, cwd: "/w" },
		];
		expect(projectOnlySessions(rows).map(r => r.id)).toEqual(["coding", "unowned"]);
	});

	it("falls back to the row kind when a legacy row carries no owner", () => {
		const rows = [
			{ id: "coding", kind: "project", owner: null },
			{ id: "legacy-bot", kind: "bot", owner: null },
			{ id: "legacy-group", kind: "group", owner: null },
		];
		expect(projectOnlySessions(rows).map(r => r.id)).toEqual(["coding"]);
	});
});
