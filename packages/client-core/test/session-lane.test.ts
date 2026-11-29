/**
 * The bot lane on a workspace card. The phone, the browser and the HarmonyOS
 * shell all read the same `workspace` frame, so this decision lives once.
 */
import { describe, expect, it } from "bun:test";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import { laneOf, partitionByLane } from "../src/components/shell/session-lane";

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
		const { project, bot } = partitionByLane([session({ id: "only" })]);
		expect(project.map(s => s.id)).toEqual(["only"]);
		expect(bot).toEqual([]);
	});
});
