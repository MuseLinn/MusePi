import { describe, expect, it } from "bun:test";
import { pickBotSession, pickBotSessions } from "./session-lookup";

const rows = [
	{ sessionId: "s-coding", owner: { kind: "project" as const, id: "/w" } },
	{ sessionId: "s-marvin", owner: { kind: "bot" as const, id: "marvin" } },
	{ sessionId: "s-legacy", owner: null },
];

describe("pickBotSession", () => {
	it("finds the bot's own session", () => {
		expect(pickBotSession(rows, "marvin")).toBe("s-marvin");
	});

	it("returns null when the bot has no session yet", () => {
		expect(pickBotSession(rows, "trillian")).toBeNull();
	});

	it("never reuses a project session, even one in the same directory", () => {
		expect(
			pickBotSession([{ sessionId: "s-coding", owner: { kind: "project", id: "marvin" } }], "marvin"),
		).toBeNull();
	});

	it("never reuses a row that predates owners", () => {
		expect(pickBotSession([{ sessionId: "s-legacy", owner: null }], "marvin")).toBeNull();
	});
});

describe("pickBotSessions", () => {
	it("returns every session the bot owns, branches included, and no one else's", () => {
		const owned = [
			...rows,
			{ sessionId: "s-branch", owner: { kind: "bot" as const, id: "marvin" } },
			{ sessionId: "s-other", owner: { kind: "bot" as const, id: "trillian" } },
			{ sessionId: "s-room", owner: { kind: "group" as const, id: "marvin" } },
		];
		expect(pickBotSessions(owned, "marvin")).toEqual(["s-marvin", "s-branch"]);
		expect(pickBotSessions(owned, "nobody")).toEqual([]);
	});
});
