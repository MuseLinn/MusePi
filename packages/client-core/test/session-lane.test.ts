/**
 * The bot lane on a workspace card. The phone, the browser and the HarmonyOS
 * shell all read the same `workspace` frame, so this decision lives once.
 */
import { describe, expect, it } from "bun:test";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import { laneOf, laneOfHeader, partitionByLane, showsCompactionMarks } from "../src/components/shell/session-lane";

function session(overrides: Partial<WorkspaceSessionInfo>): WorkspaceSessionInfo {
	return {
		id: "s1",
		title: null,
		cwd: null,
		messageCount: 0,
		working: false,
		paused: false,
		live: false,
		updatedAt: 0,
		...overrides,
	};
}

const cards = [
	session({ id: "a", kind: "coding", owner: { kind: "project", id: "/work/api" } }),
	session({ id: "b", kind: "bot", owner: { kind: "bot", id: "marvin" }, cwd: "/work/api" }),
	session({ id: "c" }),
	session({ id: "d", kind: "bot" }),
];

describe("laneOf", () => {
	it("reads the recorded kind", () => {
		expect(laneOf(cards[0]!)).toBe("project");
		expect(laneOf(cards[1]!)).toBe("bot");
	});

	it("treats a card that predates the lanes as a project session", () => {
		expect(laneOf(cards[2]!)).toBe("project");
	});

	it("still recognises a bot whose kind is missing but whose owner is not", () => {
		expect(laneOf({ owner: { kind: "bot", id: "marvin" } })).toBe("bot");
	});

	it("never reads the directory", () => {
		// b's workspace is a project folder; the owner decides, not the path.
		expect(laneOf(session({ cwd: "/work/api", kind: "bot" }))).toBe("bot");
		expect(laneOf(session({ cwd: "/work/api" }))).toBe("project");
	});
});

describe("partitionByLane", () => {
	it("keeps the host order inside each lane", () => {
		const { project, bot } = partitionByLane(cards);
		expect(project.map(s => s.id)).toEqual(["a", "c"]);
		expect(bot.map(s => s.id)).toEqual(["b", "d"]);
	});

	it("returns an empty lane rather than omitting it", () => {
		const { project, bot, group } = partitionByLane([session({ id: "only" })]);
		expect(project.map(s => s.id)).toEqual(["only"]);
		expect(bot).toEqual([]);
		expect(group).toEqual([]);
	});
});

describe("the group lane", () => {
	it("reads a room from either marker a card can carry", () => {
		// A room belongs to several bots at once, so it must not be filed under
		// one of them — that would hide it from the others' lanes.
		expect(laneOf(session({ kind: "group" }))).toBe("group");
		expect(laneOf(session({ owner: { kind: "group", id: "design" } }))).toBe("group");
		expect(laneOf(session({ kind: "bot", owner: { kind: "bot", id: "x" } }))).toBe("bot");
	});

	it("keeps rooms in their own list, in the host's order", () => {
		const { project, bot, group } = partitionByLane([
			session({ id: "p" }),
			session({ id: "r1", kind: "group" }),
			session({ id: "b", kind: "bot" }),
			session({ id: "r2", kind: "group" }),
		]);
		expect(project.map(s => s.id)).toEqual(["p"]);
		expect(bot.map(s => s.id)).toEqual(["b"]);
		expect(group.map(s => s.id)).toEqual(["r1", "r2"]);
	});
});

describe("compaction marks", () => {
	it("withholds them from the identity lanes and keeps them on the workbench", () => {
		// A bot conversation reads as one continuous exchange: a "compacting
		// context" toast or status line there is process leaking into a chat.
		expect(showsCompactionMarks("bot")).toBe(false);
		expect(showsCompactionMarks("group")).toBe(false);
		expect(showsCompactionMarks("project")).toBe(true);
	});
});

describe("laneOfHeader", () => {
	it("answers the same lane as laneOf from either recorded marker", () => {
		// A caller that holds a session header before any list row (the chat
		// opened straight from a resume) needs the same answer, including for an
		// older header that carries only one marker.
		expect(laneOfHeader({ kind: "bot", owner: { kind: "bot" } })).toBe("bot");
		expect(laneOfHeader({ owner: { kind: "bot" } })).toBe("bot");
		expect(laneOfHeader({ kind: "group" })).toBe("group");
		expect(laneOfHeader({ kind: "coding", owner: { kind: "project" } })).toBe("project");
		expect(laneOfHeader(null)).toBe("project");
		expect(laneOfHeader({})).toBe("project");
	});
});
