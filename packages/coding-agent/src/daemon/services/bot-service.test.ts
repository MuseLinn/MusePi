import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botsDir, readBot, writeBot } from "../../bots/store";
import { BotService, type BotServiceDeps } from "./bot-service";

/** A temp agent dir; `MUSEPI_BOT_WORKSPACE` is cleared so the default
 *  workspace stays under it and no case reads the real agent dir. */
function tempAgentDir(): string {
	delete process.env.MUSEPI_BOT_WORKSPACE;
	return mkdtempSync(join(tmpdir(), "botsvc-"));
}

/** Host stub: the bot→session answer plus a delete recorder. `refuse` models the
 *  host's own streaming refusal, which throws before removing anything. */
function fakeHost(botSessions: Record<string, string> = {}, refuse: string[] = []) {
	const deleted: string[] = [];
	const refusing = new Set(refuse);
	const deps: BotServiceDeps = {
		botSession: botId => botSessions[botId] ?? null,
		deleteSession: async sessionId => {
			if (refusing.has(sessionId)) throw new Error("Cannot delete the session while streaming.");
			deleted.push(sessionId);
		},
	};
	return { deps, deleted };
}

describe("BotService", () => {
	it("lists, upserts and gets through the store", () => {
		const service = new BotService(tempAgentDir());
		expect(service.upsert({ id: "marvin", name: "Marvin" })).toEqual({ ok: true });
		expect(service.list().map(b => b.id)).toEqual(["marvin"]);
		expect(service.get({ id: "marvin" })?.name).toBe("Marvin");
	});

	it("keeps the machine fields it is given and drops nothing the store accepts", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin", preset: "chat", workspace: "/tmp/x" });
		expect(readBot("marvin", agentDir)).toEqual({
			id: "marvin",
			name: "Marvin",
			preset: "chat",
			workspace: "/tmp/x",
		});
	});

	it("refuses an id the store would refuse, naming the route and touching no disk", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		expect(() => service.upsert({ id: "../escape", name: "Escape" })).toThrow(/bot\.upsert: invalid bot id/);
		expect(() => service.get({ id: "." })).toThrow(/bot\.get: invalid bot id/);
		expect(existsSync(botsDir(agentDir))).toBe(false);
	});

	it("refuses an upsert with no name instead of writing a half identity", () => {
		const service = new BotService(tempAgentDir());
		expect(() => service.upsert({ id: "marvin" })).toThrow(/name required/);
	});

	it("returns null for a bot that does not exist", () => {
		expect(new BotService(tempAgentDir()).get({ id: "nobody" })).toBeNull();
	});

	it("deletes the identity directory", async () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		expect(await service.delete({ id: "marvin" })).toEqual({ ok: true });
		expect(service.list()).toEqual([]);
		expect(existsSync(join(botsDir(agentDir), "marvin"))).toBe(false);
	});

	it("reports ok:false for an unknown bot instead of throwing", async () => {
		expect(await new BotService(tempAgentDir()).delete({ id: "nobody" })).toEqual({ ok: false });
	});

	it("deletes the bot's own session and leaves the workspace", async () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		const workspace = join(agentDir, "workspace", "marvin");
		mkdirSync(workspace, { recursive: true });
		writeFileSync(join(workspace, "notes.md"), "keep me");

		const { deps, deleted } = fakeHost({ marvin: "s-bot" });
		expect(await new BotService(agentDir, deps).delete({ id: "marvin" })).toEqual({ ok: true });
		// The bot's session is gone through the host's own teardown…
		expect(deleted).toEqual(["s-bot"]);
		// …while the workspace survives: it holds the person's files.
		expect(existsSync(join(workspace, "notes.md"))).toBe(true);
	});

	it("keeps the identity when the host refuses to tear the session down", async () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		// The host refuses a streaming session; the identity must survive so the
		// user can stop the turn and delete again, not lose a bot with a live run.
		const { deps } = fakeHost({ marvin: "s-bot" }, ["s-bot"]);
		await expect(new BotService(agentDir, deps).delete({ id: "marvin" })).rejects.toThrow(/while streaming/i);
		expect(readBot("marvin", agentDir)?.name).toBe("Marvin");
	});

	it("deletes a bot that never had a session", async () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		const { deps, deleted } = fakeHost();
		expect(await new BotService(agentDir, deps).delete({ id: "marvin" })).toEqual({ ok: true });
		expect(deleted).toEqual([]);
		expect(readBot("marvin", agentDir)).toBeNull();
	});

	it("registers the routes it answers", () => {
		expect(new BotService(tempAgentDir()).routes).toEqual({
			"bot.list": "list",
			"bot.get": "get",
			"bot.upsert": "upsert",
			"bot.delete": "delete",
		});
	});
});
