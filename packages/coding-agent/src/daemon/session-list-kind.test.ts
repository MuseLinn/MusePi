import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { listSessions } from "../session/session-listing";
import { SessionManager } from "../session/session-manager";
import { FileSessionStorage } from "../session/session-storage";
import { inferSessionOwnership, isImplicitBotOrGroupWorkspace, projectOnlySessions } from "./session-list-kind";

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

	it("drops ownerless sessions whose cwd is an implicit bot or group workspace", () => {
		const mixed = [
			{ id: "proj", kind: "coding", owner: null, cwd: "D:/Projects/MusePi" },
			{
				id: "bot-disk",
				kind: "coding",
				owner: null,
				cwd: "C:\\Users\\demo\\.musepi\\agent\\workspace\\bot-01a29d5b-f2a9",
			},
			{
				id: "group-disk",
				kind: "coding",
				owner: null,
				cwd: "/home/demo/.musepi/agent/workspace/group-room-1",
			},
		];
		expect(projectOnlySessions(mixed).map(r => r.id)).toEqual(["proj"]);
		expect(isImplicitBotOrGroupWorkspace("C:\\Users\\demo\\.musepi\\agent\\workspace\\bot-abc")).toBe(true);
		expect(isImplicitBotOrGroupWorkspace("/home/demo/.musepi/agent/workspace/group-xyz")).toBe(true);
		expect(isImplicitBotOrGroupWorkspace("D:/Projects/MusePi")).toBe(false);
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

describe("inferSessionOwnership", () => {
	const context = {
		bots: [
			{
				id: "bot-123",
				currentSessionId: "sess-bot",
				parts: ["sess-bot-old"],
				defaultWorkspace: "C:\\Users\\demo\\.musepi\\agent\\workspace\\bot-123",
			},
		],
		groups: [
			{
				id: "group-456",
				currentSessionId: "sess-group",
				defaultWorkspace: "/home/demo/.musepi/agent/workspace/group-456",
			},
		],
	};

	it("preserves explicit header owner", () => {
		expect(
			inferSessionOwnership(
				{ id: "x", cwd: "D:/proj", kind: "bot", owner: { kind: "bot", id: "bot-custom" } },
				context,
			),
		).toEqual({ kind: "bot", owner: { kind: "bot", id: "bot-custom" } });
	});

	it("recovers legacy bot and group sessions via pointers, workspaces, or path fallback", () => {
		expect(inferSessionOwnership({ id: "sess-bot-old", cwd: "D:/custom" }, context)).toEqual({
			kind: "bot",
			owner: { kind: "bot", id: "bot-123" },
		});
		expect(
			inferSessionOwnership({ id: "other", cwd: "c:\\users\\demo\\.musepi\\agent\\workspace\\bot-123" }, context),
		).toEqual({
			kind: "bot",
			owner: { kind: "bot", id: "bot-123" },
		});
		expect(
			inferSessionOwnership({ id: "orphan", cwd: "/tmp/.musepi/agent/workspace/bot-deleted-id" }, context),
		).toEqual({
			kind: "bot",
			owner: { kind: "bot", id: "bot-deleted-id" },
		});
		expect(inferSessionOwnership({ id: "plain", cwd: "D:/Projects/MusePi" }, context)).toEqual({
			kind: "coding",
			owner: null,
		});
	});
});

describe("durable session header ownership", () => {
	it("persists kind and owner in the JSONL header and reads them back on disk scan", async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-owner-hdr-"));
		try {
			const cwd = path.join(tmp, "work");
			const sessionDir = path.join(tmp, "sessions");
			fs.mkdirSync(cwd, { recursive: true });
			fs.mkdirSync(sessionDir, { recursive: true });
			const manager = SessionManager.create(cwd, sessionDir);
			manager.setSessionOwnership("bot", { kind: "bot", id: "bot-hdr-test" });
			await manager.ensureOnDisk();
			const listed = await listSessions(sessionDir, new FileSessionStorage());
			expect(listed.length).toBe(1);
			expect(listed[0]?.kind).toBe("bot");
			expect(listed[0]?.owner).toEqual({ kind: "bot", id: "bot-hdr-test" });
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
