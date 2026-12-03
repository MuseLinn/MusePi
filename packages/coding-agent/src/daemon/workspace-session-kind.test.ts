import { describe, expect, it } from "bun:test";
import { ownerDisplayName, workspaceKindOf } from "./workspace-session-kind";

describe("workspace session card kind", () => {
	it("carries the recorded kind", () => {
		expect(workspaceKindOf({ kind: "bot", owner: { kind: "bot", id: "marvin" } })).toEqual({
			kind: "bot",
			owner: { kind: "bot", id: "marvin" },
		});
	});

	it("leaves a legacy row without an owner", () => {
		expect(workspaceKindOf({ kind: "coding", owner: null })).toEqual({ kind: "coding", owner: undefined });
	});
});

describe("workspace session card owner name", () => {
	const lookups = {
		botName: (id: string) => (id === "marvin" ? "Marvin" : null),
		groupName: (id: string) => (id === "design" ? "设计组" : null),
	};

	it("names the bot or room the card belongs to", () => {
		expect(ownerDisplayName({ kind: "bot", id: "marvin" }, lookups)).toBe("Marvin");
		expect(ownerDisplayName({ kind: "group", id: "design" }, lookups)).toBe("设计组");
	});

	it("stays absent for a project card, a deleted bot and a blank name", () => {
		// A phone has no bot.list: a project row must keep its own title, and a
		// deleted identity must not leave an empty name slot where the title was.
		expect(ownerDisplayName({ kind: "project", id: "/work" }, lookups)).toBeUndefined();
		expect(ownerDisplayName({ kind: "bot", id: "gone" }, lookups)).toBeUndefined();
		expect(ownerDisplayName(null, lookups)).toBeUndefined();
		expect(ownerDisplayName({ kind: "bot", id: "blank" }, { ...lookups, botName: () => "   " })).toBeUndefined();
	});
});
