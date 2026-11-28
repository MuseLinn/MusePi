import { beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botsDir, botWorkspaceRoot, listBots, readBot, readBotPersona, resolveBotWorkspace, writeBot } from "./store";

function tempAgentDir(): string {
	return mkdtempSync(join(tmpdir(), "bots-"));
}

describe("bots store", () => {
	it("writes and reads one bot", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin", preset: "chat" }, agentDir);
		expect(readBot("marvin", agentDir)).toEqual({ id: "marvin", name: "Marvin", preset: "chat" });
	});

	it("returns null for an unknown id", () => {
		expect(readBot("nobody", tempAgentDir())).toBeNull();
	});

	it("lists every bot directory, ignoring non-directories", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		writeBot({ id: "trillian", name: "Trillian" }, agentDir);
		writeFileSync(join(botsDir(agentDir), "notes.txt"), "x");
		expect(
			listBots(agentDir)
				.map(b => b.id)
				.sort(),
		).toEqual(["marvin", "trillian"]);
	});

	it("reads persona markdown and treats a missing file as empty", () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		mkdirSync(join(botsDir(agentDir), "marvin"), { recursive: true });
		writeFileSync(join(botsDir(agentDir), "marvin", "SOUL.md"), "dry and precise");
		expect(readBotPersona("marvin", agentDir)).toEqual({ identity: "", soul: "dry and precise", user: "" });
	});

	it("refuses an id that would escape the bots directory", () => {
		const agentDir = tempAgentDir();
		expect(() => writeBot({ id: "../escape", name: "x" }, agentDir)).toThrow(/invalid bot id/i);
	});
});

describe("bot workspace", () => {
	// `MUSEPI_BOT_WORKSPACE` would move the root out from under the temp agent
	// dir; clear it for this block so the default-resolution assertions hold.
	beforeEach(() => {
		delete process.env.MUSEPI_BOT_WORKSPACE;
	});

	it("defaults to a directory under the agent workspace root, never the identity dir", () => {
		const agentDir = tempAgentDir();
		const resolved = resolveBotWorkspace({ id: "marvin" }, agentDir);
		expect(resolved).toEqual({ path: join(botWorkspaceRoot(agentDir), "marvin") });
		// The identity directory holds bot.json and the persona; a bot that could
		// work there could rewrite its own permissions.
		expect(resolved).not.toEqual({ path: join(botsDir(agentDir), "marvin") });
	});

	it("honours an explicit workspace outside the agent dir", () => {
		const agentDir = tempAgentDir();
		const project = mkdtempSync(join(tmpdir(), "proj-"));
		expect(resolveBotWorkspace({ id: "marvin", workspace: project }, agentDir)).toEqual({ path: project });
	});

	it("refuses an explicit workspace inside the agent dir but outside the bot root", () => {
		const agentDir = tempAgentDir();
		const forbidden = join(agentDir, "presets");
		expect(resolveBotWorkspace({ id: "marvin", workspace: forbidden }, agentDir)).toEqual({
			error: expect.stringContaining(forbidden),
		});
	});

	it("refuses a relative workspace", () => {
		expect(resolveBotWorkspace({ id: "marvin", workspace: "proj" }, tempAgentDir())).toEqual({
			error: expect.any(String),
		});
	});
});
