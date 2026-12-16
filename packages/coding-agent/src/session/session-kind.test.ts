import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBot } from "../bots/store";
import { writeGroup } from "../groups/store";
import { botAgentFacts, groupAgentFacts, sessionKindOf, sessionOwnerOf } from "./session-kind";

describe("sessionKindOf", () => {
	it("falls back to coding when the header predates the field", () => {
		expect(sessionKindOf(undefined)).toBe("coding");
		expect(sessionKindOf(null)).toBe("coding");
		expect(sessionKindOf({})).toBe("coding");
	});

	it("reads the recorded kind", () => {
		expect(sessionKindOf({ kind: "coding" })).toBe("coding");
		expect(sessionKindOf({ kind: "bot" })).toBe("bot");
	});
});

describe("sessionOwnerOf", () => {
	it("falls back to the project that owns the cwd", () => {
		expect(sessionOwnerOf(undefined, "/work/api")).toEqual({ kind: "project", id: "/work/api" });
		expect(sessionOwnerOf({}, "/work/api")).toEqual({ kind: "project", id: "/work/api" });
	});

	it("reads a recorded bot owner", () => {
		expect(sessionOwnerOf({ owner: { kind: "bot", id: "marvin" } }, "/work/api")).toEqual({
			kind: "bot",
			id: "marvin",
		});
	});

	it("never turns an empty project id into a bot owner", () => {
		expect(sessionOwnerOf({}, "")).toEqual({ kind: "project", id: "" });
	});

	it("treats a null owner (a row with no recorded owner) as the project", () => {
		expect(sessionOwnerOf({ owner: null }, "/work/api")).toEqual({ kind: "project", id: "/work/api" });
	});
});

describe("botAgentFacts", () => {
	// The listing path reads the name from disk, so each case points at a temp
	// agent dir instead of the developer's real `bots/`.
	const agentDir = mkdtempSync(join(tmpdir(), "session-kind-"));

	it("carries the bot's name for a bot row with a bot owner", () => {
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		// The id travels with the name: a surface that acts on the bot needs an
		// address, and the name is not one.
		expect(botAgentFacts({ kind: "bot", owner: { kind: "bot", id: "marvin" } }, agentDir)).toEqual({
			bot: true,
			botName: "Marvin",
			ownerId: "marvin",
		});
	});

	it("still reports the lane when the owner's identity cannot be read", () => {
		// The lane still reports; only the name is dropped, and the id stays so a
		// row can still be acted on.
		expect(botAgentFacts({ kind: "bot", owner: { kind: "bot", id: "nobody" } }, agentDir)).toEqual({
			bot: true,
			ownerId: "nobody",
		});
	});

	it("does not guess when the row has no owner", () => {
		expect(botAgentFacts({ kind: "bot", owner: null }, agentDir)).toBeNull();
		expect(botAgentFacts({ kind: "bot" }, agentDir)).toBeNull();
	});

	it("leaves a non-bot row alone", () => {
		expect(botAgentFacts({ kind: "coding", owner: { kind: "project", id: "/work/api" } }, agentDir)).toBeNull();
		expect(botAgentFacts({ owner: { kind: "bot", id: "marvin" } }, agentDir)).toBeNull();
		expect(botAgentFacts(undefined, agentDir)).toBeNull();
	});

	it("degrades an unreadable owner id to a nameless bot row instead of throwing", () => {
		// A hand-edited transcript can carry an id the store refuses (it would
		// escape `bots/`); one such row must not reject the whole listing.
		expect(botAgentFacts({ kind: "bot", owner: { kind: "bot", id: "../escape" } }, agentDir)).toEqual({
			bot: true,
			ownerId: "../escape",
		});
	});
});

describe("groupAgentFacts", () => {
	const agentDir = mkdtempSync(join(tmpdir(), "session-kind-group-"));

	it("reads the room's name, owner and dm flag from the group store (W447)", () => {
		writeGroup({ id: "dm-a-b", name: "A ↔ B", memberIds: ["a", "b"], dm: true }, agentDir);
		writeGroup({ id: "design", name: "设计组", memberIds: ["a", "b", "c"] }, agentDir);
		expect(groupAgentFacts({ kind: "group", owner: { kind: "group", id: "dm-a-b" } }, agentDir)).toEqual({
			group: true,
			groupName: "A ↔ B",
			ownerId: "dm-a-b",
			groupDm: true,
		});
		expect(groupAgentFacts({ kind: "group", owner: { kind: "group", id: "design" } }, agentDir)).toEqual({
			group: true,
			groupName: "设计组",
			ownerId: "design",
		});
	});
});
