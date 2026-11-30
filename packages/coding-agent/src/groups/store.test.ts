import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GroupIdentity, groupWorkspaceDir, listGroups, readGroup, responderOf, writeGroup } from "./store";

function tempAgentDir(): string {
	return mkdtempSync(join(tmpdir(), "groups-"));
}

const room = (overrides: Partial<GroupIdentity> = {}): GroupIdentity => ({
	id: "design",
	name: "Design",
	memberIds: ["hagen", "ruanqing"],
	...overrides,
});

describe("group store", () => {
	it("round-trips a room through its own directory", () => {
		const agentDir = tempAgentDir();
		writeGroup(room({ bulletin: "只在工作日回", pinned: true, hidden: true }), agentDir);
		// Display fields survive the write; `picked` only keeps real values, so a
		// missing field reads back absent rather than as a default.
		expect(readGroup("design", agentDir)).toEqual({
			id: "design",
			name: "Design",
			memberIds: ["hagen", "ruanqing"],
			bulletin: "只在工作日回",
			pinned: true,
			hidden: true,
		});
	});

	it("refuses a room without members, and one whose id could escape its directory", () => {
		const agentDir = tempAgentDir();
		// A room is a set of bots: zero members is not an empty room, it is a
		// broken one — `responderOf` would have nobody to fall back to.
		writeGroup({ id: "empty", name: "Empty", memberIds: [] }, agentDir);
		expect(readGroup("empty", agentDir)).toBeNull();
		expect(() => writeGroup({ id: "../escape", name: "Escape", memberIds: ["a"] }, agentDir)).toThrow(
			/Invalid group id/,
		);
	});

	it("lists only readable rooms, skipping loose files", () => {
		const agentDir = tempAgentDir();
		writeGroup(room({ id: "b", name: "B" }), agentDir);
		writeGroup(room({ id: "a", name: "A" }), agentDir);
		expect(listGroups(agentDir).map(group => group.id)).toEqual(["a", "b"]);
	});

	it("gives a room its own workspace outside any member's folder", () => {
		const agentDir = tempAgentDir();
		// The shared timeline must not live inside one member's identity, which
		// is what a `bots/<id>` path would do.
		const dir = groupWorkspaceDir("design", agentDir);
		expect(dir).toBe(join(agentDir, "workspace", "design"));
	});
});

describe("responderOf", () => {
	it("falls back to the first member when nothing was chosen", () => {
		expect(responderOf(room())).toEqual({ kind: "member", botId: "hagen" });
	});

	it("keeps a responder that points at a member", () => {
		expect(responderOf(room({ responder: { kind: "member", botId: "ruanqing" } }))).toEqual({
			kind: "member",
			botId: "ruanqing",
		});
	});

	it("repairs a responder that points outside the room", () => {
		// A member removed after the room was written would otherwise leave a
		// responder nobody answers, so the pointer is re-resolved on read.
		expect(responderOf(room({ responder: { kind: "member", botId: "gone" } }))).toEqual({
			kind: "member",
			botId: "hagen",
		});
		expect(responderOf(room({ responder: { kind: "auto", fallbackBotId: "gone" } }))).toEqual({
			kind: "auto",
			fallbackBotId: "hagen",
		});
	});

	it("leaves the kind alone when it has no target", () => {
		expect(responderOf(room({ responder: { kind: "everyone" } }))).toEqual({ kind: "everyone" });
		expect(responderOf(room({ responder: { kind: "mentions" } }))).toEqual({ kind: "mentions" });
	});
});
