import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parkPendingLearning, readPendingLearnings } from "../../bots/learnings";
import { renderBotPersona } from "../../bots/persona";
import {
	botHasAvatarPhoto,
	botsDir,
	duplicateBot,
	readBot,
	readBotAvatarPhoto,
	readBotPersona,
	writeBot,
	writeBotPersonaPart,
} from "../../bots/store";
import { createBotWork, updateBotWork } from "../../bots/work";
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

describe("BotService works", () => {
	it("aggregates bot activity via bot.activity.list and rejects invalid bot ids", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "chief", name: "Chief" });
		service.upsert({ id: "writer", name: "Writer" });
		const w = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "Write changelog" }, agentDir, 2_000);
		updateBotWork(w.id, { status: "done", reply: "Ready" }, agentDir, 3_000);

		const result = service.activityList({ botId: "chief" });
		expect(result.running).toHaveLength(0);
		expect(result.items).toHaveLength(1);
		expect(result.items[0]).toMatchObject({
			id: `work:${w.id}`,
			kind: "work",
			status: "completed",
			routeLabel: "Chief → Writer",
		});
		expect(() => service.activityList({ botId: "../escape" })).toThrow(/^bot\.activity\.list:/);
	});

	it("lists delegations involving a bot, with names resolved, newest first", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "chief", name: "Chief" });
		service.upsert({ id: "writer", name: "Writer" });
		const first = createBotWork({ fromBotId: "chief", toBotId: "writer", task: "一" }, agentDir, 1_000);
		const other = createBotWork({ fromBotId: "writer", toBotId: "chief", task: "二" }, agentDir, 2_000);
		createBotWork({ fromBotId: "ghost-a", toBotId: "ghost-b", task: "无关" }, agentDir, 3_000);
		updateBotWork(first.id, { status: "done", reply: "好了" }, agentDir, 4_000);

		const chiefWorks = service.works({ id: "chief" });
		expect(chiefWorks.map(work => work.id)).toEqual([other.id, first.id]);
		expect(chiefWorks[0]).toMatchObject({ fromName: "Writer", toName: "Chief", task: "二" });
		expect(chiefWorks[1]).toMatchObject({ status: "done", reply: "好了" });
		// No id = the whole ledger, capped.
		expect(service.works({})).toHaveLength(3);
		expect(() => service.works({ id: "../escape" })).toThrow(/^bot\.works:/);
	});

	it("forwards person actions to the host deps and refuses without one", async () => {
		const agentDir = tempAgentDir();
		const calls: string[] = [];
		const deps: BotServiceDeps = {
			botSession: () => null,
			deleteSession: async () => {},
			cancelBotWork: async workId => {
				calls.push(`cancel:${workId}`);
				return { workId, status: "cancelled" };
			},
			resumeBotWork: async workId => ({ error: `delegation "${workId}" is done` }),
			nudgeBotWork: async (workId, text) => {
				calls.push(`nudge:${workId}:${text}`);
				return { ok: true };
			},
		};
		const service = new BotService(agentDir, deps);
		await expect(service.workCancel({ workId: "w1-aa" })).resolves.toEqual({ workId: "w1-aa", status: "cancelled" });
		await expect(service.workResume({ workId: "w1-bb" })).rejects.toThrow(
			'bot.workResume: delegation "w1-bb" is done',
		);
		await expect(service.workNudge({ workId: "w1-cc", text: " 加油 " })).resolves.toEqual({ ok: true });
		expect(calls).toEqual(["cancel:w1-aa", "nudge:w1-cc:加油"]);
		await expect(service.workAbandon({ workId: "w1-dd" })).rejects.toThrow(/no host/);
		await expect(service.workNudge({ workId: "bad id!", text: "x" })).rejects.toThrow(/^bot\.workNudge:/);
	});
});

describe("BotService learnings", () => {
	it("approving writes the skill into the bot's own skills dir; rejecting drops it", async () => {
		const agentDir = tempAgentDir();
		const workspace = join(agentDir, "workspace", "chief");
		mkdirSync(workspace, { recursive: true });
		const service = new BotService(agentDir);
		service.upsert({ id: "chief", name: "Chief", workspace });
		const keep = parkPendingLearning(
			"chief",
			{ action: "create", name: "poster-flow", description: "画海报的流程", body: "# 步骤一" },
			agentDir,
			1_000,
		);
		const drop = parkPendingLearning(
			"chief",
			{ action: "create", name: "junk-skill", description: "没用的", body: "x" },
			agentDir,
			2_000,
		);

		expect(service.learnings({ id: "chief" }).map(entry => entry.id)).toEqual([keep.id, drop.id]);
		await expect(service.learningDecide({ id: "chief", learningId: drop.id, approve: false })).resolves.toMatchObject(
			{
				approved: false,
			},
		);
		await expect(service.learningDecide({ id: "chief", learningId: keep.id, approve: true })).resolves.toMatchObject({
			approved: true,
		});
		expect(readPendingLearnings("chief", agentDir)).toEqual([]);
		expect(service.skills({ id: "chief" })).toEqual({ approved: ["poster-flow"], pending: [] });
		const written = await Bun.file(join(workspace, ".musepi", "skills", "poster-flow", "SKILL.md")).text();
		expect(written).toContain("画海报的流程");
		expect(written).toContain("# 步骤一");
		// The global managed dir stays clean of bot learnings.
		expect(existsSync(join(agentDir, "managed-skills", "poster-flow"))).toBe(false);
	});

	it("refuses an unknown learning and a bad bot id", async () => {
		const service = new BotService(tempAgentDir());
		await expect(service.learningDecide({ id: "chief", learningId: "learn-nope", approve: true })).rejects.toThrow(
			/no pending learning/,
		);
		expect(() => service.learnings({ id: "../escape" })).toThrow(/^bot\.learnings:/);
	});
});

describe("BotService exportPackage / importSkills", () => {
	it("exports identity, persona texts, approved skill bodies, and owned routine definitions only", async () => {
		const agentDir = tempAgentDir();
		const workspace = join(agentDir, "workspace", "chief2");
		mkdirSync(workspace, { recursive: true });
		const routine = {
			id: "cron-1",
			name: "nightly",
			enabled: true,
			triggers: [{ kind: "daily", time: "22:00" }],
			prompt: "Run checks",
			cwd: workspace,
			botId: "chief2",
			state: { createdAt: 1, lastRunAt: 999, lastSessionId: "sess-old" },
		};
		const other = { ...routine, id: "cron-2", botId: "someone-else" };
		const service = new BotService(agentDir, {
			botSession: () => null,
			deleteSession: async () => {},
			listAllRoutines: () => [routine, other] as never,
		});
		service.upsert({ id: "chief2", name: "Chief2", workspace, title: "Lead" });
		service.personaWrite({ id: "chief2", part: "identity", text: "I lead" });
		const queued = parkPendingLearning(
			"chief2",
			{ action: "create", name: "poster-flow", description: "画海报的流程", body: "# 步骤一" },
			agentDir,
			1_000,
		);
		await service.learningDecide({ id: "chief2", learningId: queued.id, approve: true });

		const packed = service.exportPackage({ id: "chief2" });
		expect(packed.identity).toMatchObject({ id: "chief2", name: "Chief2", title: "Lead" });
		expect(packed.persona.identity).toBe("I lead");
		expect(packed.skills).toEqual([{ name: "poster-flow", description: "画海报的流程", instructions: "# 步骤一" }]);
		expect(packed.routines).toHaveLength(1);
		expect(packed.routines[0]).toMatchObject({ name: "nightly", prompt: "Run checks" });
		expect(packed.routines[0]).not.toHaveProperty("state");
		expect(() => service.exportPackage({ id: "nobody" })).toThrow(/unknown bot/);
	});

	it("importSkills parks rows for review (create vs update) and reports invalid rows without writing them active", async () => {
		const agentDir = tempAgentDir();
		const workspace = join(agentDir, "workspace", "chief3");
		mkdirSync(workspace, { recursive: true });
		const service = new BotService(agentDir);
		service.upsert({ id: "chief3", name: "Chief3", workspace });
		const result = service.importSkills({
			id: "chief3",
			skills: [
				{ name: "new-skill", description: "New", instructions: "Do it" },
				{ name: "no-body" },
				{ name: "poster-flow", instructions: "Updated body" },
			],
		});
		expect(result.parked).toEqual(["new-skill", "poster-flow"]);
		expect(result.skipped).toEqual([{ name: "no-body", reason: "skill needs a name and instructions" }]);
		const pending = readPendingLearnings("chief3", agentDir);
		expect(pending.map(entry => [entry.name, entry.action])).toEqual([
			["new-skill", "create"],
			["poster-flow", "create"],
		]);
		// Parked is not active: nothing on disk in the bot's skills dir yet.
		expect(service.skills({ id: "chief3" }).approved).toEqual([]);
		expect(() => service.importSkills({ id: "chief3", skills: "nope" })).toThrow(/must be an array/);
		expect(() => service.importSkills({ id: "nobody", skills: [] })).toThrow(/unknown bot/);
	});
});

describe("BotService MCP token", () => {
	it("issues, reads, rotates and revokes the per-bot bearer token", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir, {
			botSession: () => null,
			deleteSession: async () => {},
			mcpEndpoint: () => "http://127.0.0.1:9/mcp",
		});
		service.upsert({ id: "marvin", name: "Marvin" });
		expect(service.mcpToken({ id: "marvin" })).toEqual({ token: null });
		const first = service.mcpTokenRotate({ id: "marvin" }).token;
		expect(first).toMatch(/^mp_/);
		expect(service.mcpToken({ id: "marvin" })).toEqual({ token: first });
		const second = service.mcpTokenRotate({ id: "marvin" }).token;
		expect(second).not.toBe(first);
		expect(service.mcpToken({ id: "marvin" })).toEqual({ token: second });
		// The token is a sidecar file, never an identity field.
		expect(service.get({ id: "marvin" })).not.toHaveProperty("mcpToken");
		expect(service.mcpTokenRevoke({ id: "marvin" })).toEqual({ ok: true });
		expect(service.mcpToken({ id: "marvin" })).toEqual({ token: null });
		expect(service.mcpEndpoint()).toEqual({ url: "http://127.0.0.1:9/mcp" });
		expect(() => service.mcpToken({ id: "nobody" })).toThrow(/unknown bot/);
	});
});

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
		service.upsert({ id: "marvin", name: "Marvin", preset: "chat", workspace: tmpdir() });
		// The first created bot also becomes the main bot, pinned by default
		// (bot.upsert invariant; main and pin stay independent facts after).
		expect(readBot("marvin", agentDir)).toEqual({
			id: "marvin",
			name: "Marvin",
			preset: "chat",
			workspace: tmpdir(),
			main: true,
			pinned: true,
		});
	});

	it("refuses an id the store would refuse, naming the route and touching no disk", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		// The store's sentence, prefixed with the route: one wording, one hint.
		expect(() => service.upsert({ id: "../escape", name: "Escape" })).toThrow(
			'bot.upsert: Invalid bot id "../escape": use letters, digits, dot, dash and underscore, and do not start with a dot.',
		);
		expect(() => service.get({ id: "." })).toThrow(/^bot\.get: Invalid bot id "\."/);
		expect(existsSync(botsDir(agentDir))).toBe(false);
	});

	it("refuses an unknown defaultMood instead of dropping the pin on read", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		expect(() => service.upsert({ id: "marvin", name: "Marvin", defaultMood: "ecstatic" })).toThrow(
			"bot.upsert: defaultMood must be one of working, searching, solving, listening, composing, shaping, waiting",
		);
		expect(() => service.upsert({ id: "marvin", name: "Marvin", defaultMood: 42 })).toThrow(
			"bot.upsert: defaultMood must be a string",
		);
		expect(existsSync(botsDir(agentDir))).toBe(false);
		service.upsert({ id: "marvin", name: "Marvin", defaultMood: "waiting" });
		expect(readBot("marvin", agentDir)?.defaultMood).toBe("waiting");
		// An omitted pin clears on the next whole-identity upsert (replace).
		service.upsert({ id: "marvin", name: "Marvin" });
		expect(readBot("marvin", agentDir)?.defaultMood).toBeUndefined();
	});

	it("refuses an upsert with no name instead of writing a half identity", () => {
		const service = new BotService(tempAgentDir());
		expect(() => service.upsert({ id: "marvin" })).toThrow(/name required/);
	});

	it("refuses a whitespace-only name the same way as a missing one", () => {
		// `writeBot` would persist `"   "`; the store's reader accepts it as a
		// string, so the bot would list with a blank, unclickable label.
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		expect(() => service.upsert({ id: "marvin", name: "   " })).toThrow(/name required/);
		expect(existsSync(botsDir(agentDir))).toBe(false);
	});

	it("trims the name it stores", () => {
		const agentDir = tempAgentDir();
		new BotService(agentDir).upsert({ id: "marvin", name: "  Marvin  " });
		expect(readBot("marvin", agentDir)?.name).toBe("Marvin");
	});

	it("upsert replaces the whole identity: an omitted field is cleared", () => {
		// Pinned, not accidental: `writeBot` persists exactly the fields it is
		// handed. A panel that only wants to rename must read the identity first
		// (bot.get) and send it back whole.
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin", preset: "chat", model: "mock/mock-model", workspace: tmpdir() });
		expect(readBot("marvin", agentDir)).toEqual({
			id: "marvin",
			name: "Marvin",
			preset: "chat",
			model: "mock/mock-model",
			workspace: tmpdir(),
			main: true,
			pinned: true,
		});

		service.upsert({ id: "marvin", name: "Marvin Prime" });
		// The main mark is carried over like the other flags, never cleared by
		// an identity write that does not mention it.
		expect(readBot("marvin", agentDir)).toEqual({ id: "marvin", name: "Marvin Prime", main: true, pinned: true });
	});

	it("refuses an optional field that is not a string instead of dropping it on read", () => {
		// `preset: 42` would land in bot.json and reappear as "no preset".
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		expect(() => service.upsert({ id: "marvin", name: "Marvin", preset: 42 })).toThrow(
			"bot.upsert: preset must be a string",
		);
		expect(existsSync(botsDir(agentDir))).toBe(false);
	});

	it("refuses a workspace the create path would reject", () => {
		// A bot minted with a bad folder can never start a session; there is no
		// repair path, so the write is the place to stop.
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		expect(() => service.upsert({ id: "marvin", name: "Marvin", workspace: "relative/proj" })).toThrow(
			/^bot\.upsert: Give the full path of the folder, not relative\/proj$/,
		);
		const missing = join(tmpdir(), `botsvc-missing-${Date.now()}`);
		expect(() => service.upsert({ id: "marvin", name: "Marvin", workspace: missing })).toThrow(
			`bot.upsert: The bot workspace ${missing} does not exist`,
		);
		// Validated against THIS service's agent dir: `presets/` is agent data and
		// must be refused, while the bot workspace root under it is fine. A check
		// against the process default would judge a different directory.
		mkdirSync(join(agentDir, "presets"), { recursive: true });
		expect(() => service.upsert({ id: "marvin", name: "Marvin", workspace: join(agentDir, "presets") })).toThrow(
			/holds MusePi agent data/,
		);
		expect(existsSync(botsDir(agentDir))).toBe(false);
	});

	it("returns null for a bot that does not exist", () => {
		expect(new BotService(tempAgentDir()).get({ id: "nobody" })).toBeNull();
	});

	it("deletes the identity directory", async () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		// The first created bot is the main bot and cannot be deleted; hand
		// the mark to a second bot so marvin is deletable.
		service.upsert({ id: "chief", name: "Chief" });
		service.flags({ id: "chief", main: true });
		expect(await service.delete({ id: "marvin" })).toEqual({ ok: true });
		expect(service.list().map(bot => bot.id)).toEqual(["chief"]);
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

	it("routes deletion through the host's whole-footprint scrub when supplied", async () => {
		const agentDir = tempAgentDir();
		const scrubbed: string[] = [];
		const service = new BotService(agentDir, {
			...fakeHost().deps,
			deleteBotEverywhere: async botId => {
				scrubbed.push(botId);
			},
		});
		service.upsert({ id: "chief", name: "Chief" });
		service.upsert({ id: "marvin", name: "Marvin" });
		expect(await service.delete({ id: "marvin" })).toEqual({ ok: true });
		expect(scrubbed).toEqual(["marvin"]);
		// The service-level deleteBot did not run: the dep owns the identity too.
		expect(readBot("marvin", agentDir)).not.toBeNull();
	});

	it("identity-only fallback (no deleteBotEverywhere dep) tears down via the session seams", async () => {
		// #W258 G2: the fallback branch is for embedded/test hosts only —
		// the product wiring always supplies deleteBotEverywhere. This pins
		// the fallback's observable contract so it cannot silently become
		// the product path (or silently stop tearing sessions down).
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		const tornDown: string[] = [];
		const service = new BotService(agentDir, {
			botSession: () => "s-fallback",
			deleteSession: async sessionId => {
				tornDown.push(sessionId);
			},
		});
		expect(await service.delete({ id: "marvin" })).toEqual({ ok: true });
		expect(tornDown).toEqual(["s-fallback"]);
		expect(readBot("marvin", agentDir)).toBeNull();
	});

	it("deletes a bot that never had a session", async () => {
		const agentDir = tempAgentDir();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		const { deps, deleted } = fakeHost();
		expect(await new BotService(agentDir, deps).delete({ id: "marvin" })).toEqual({ ok: true });
		expect(deleted).toEqual([]);
		expect(readBot("marvin", agentDir)).toBeNull();
	});
});

describe("BotService flags", () => {
	it("pins and unpins without touching the rest of the identity", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin", preset: "chat" });
		// Sole created bot: auto-main, and pinning does not move that mark.
		expect(service.flags({ id: "marvin", pinned: true })).toMatchObject({ ok: true, pinned: true, main: true });
		const pinned = service.get({ id: "marvin" });
		expect(pinned?.pinned).toBe(true);
		// The rename gesture must not silently unpin: the flag survives a write
		// that does not mention it, because `bot.flags` is its own route.
		expect(pinned?.preset).toBe("chat");
		expect(service.flags({ id: "marvin", pinned: false }).pinned).toBe(false);
		expect(service.get({ id: "marvin" })?.pinned).toBeUndefined();
		expect(service.get({ id: "marvin" })?.preset).toBe("chat");
	});

	it("the person's upsert still round-trips a preset change", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin", preset: "chat" });
		expect(service.get({ id: "marvin" })?.preset).toBe("chat");
		// The user settings face writes through this same route; only the
		// model-facing update_bot tool loses its preset key.
		service.upsert({ id: "marvin", name: "Marvin", preset: "work" });
		expect(service.get({ id: "marvin" })?.preset).toBe("work");
		expect(readBot("marvin", agentDir)?.preset).toBe("work");
	});

	it("keeps a put-away bot out of the list across an identity write", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "chief", name: "Chief" });
		service.upsert({ id: "shy", name: "Shy", preset: "chat" });
		service.flags({ id: "shy", hidden: true });

		// Renaming and re-modelling are whole-identity writes. `hidden` is a
		// third flag in the same file, so it has to be carried over like the
		// others — otherwise editing a description silently un-hides the bot and
		// puts it back in a list the person had deliberately shortened.
		const current = service.get({ id: "shy" })!;
		service.upsert({ ...current, name: "Shy Renamed", model: "mock/mock-model" });

		const after = service.get({ id: "shy" });
		expect(after?.name).toBe("Shy Renamed");
		expect(after?.model).toBe("mock/mock-model");
		expect(after?.hidden).toBe(true);
	});

	it("marks a bot private, refuses it for the main bot, and carries it across upserts", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "chief", name: "Chief" });
		service.upsert({ id: "vault", name: "Vault", preset: "chat" });
		expect(service.flags({ id: "vault", private: true })).toMatchObject({ private: true });
		// A whole-identity write that never mentions privacy must not quietly
		// make the bot reachable again.
		const current = service.get({ id: "vault" })!;
		service.upsert({ ...current, name: "Vault Renamed" });
		expect(service.get({ id: "vault" })?.private).toBe(true);
		// The main bot is everyone's broker; it cannot hide behind privacy.
		service.flags({ id: "vault", main: true });
		expect(service.get({ id: "vault" })?.private).toBeUndefined();
		expect(() => service.flags({ id: "vault", private: true })).toThrow(/cannot be private/);
	});

	it("refuses a non-boolean and an unknown bot", () => {
		const service = new BotService(mkdtempSync(join(tmpdir(), "botsvc-")));
		service.upsert({ id: "marvin", name: "Marvin" });
		expect(() => service.flags({ id: "marvin", pinned: "yes" })).toThrow(/boolean/);
		expect(() => service.flags({ id: "nobody", pinned: true })).toThrow(/unknown bot/);
	});
});

describe("BotService hidden flag", () => {
	it("hides and unhides without touching the rest of the identity", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "chief", name: "Chief" });
		service.upsert({ id: "marvin", name: "Marvin", preset: "chat" });
		expect(service.flags({ id: "marvin", hidden: true })).toMatchObject({ ok: true, hidden: true });
		// Hidden is not deleted: the list keeps returning it, which is what lets
		// the search find it and its session still open.
		expect(service.list().map(bot => bot.id)).toContain("marvin");
		expect(readBot("marvin", agentDir)).toMatchObject({ hidden: true, preset: "chat" });
		expect(service.flags({ id: "marvin", hidden: false }).hidden).toBe(false);
		expect(readBot("marvin", agentDir)?.hidden).toBeUndefined();
	});

	it("refuses to hide the main bot, and unhides a bot it promotes", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		// Trillian is created first, so she is the auto-main; marvin is the
		// hideable one.
		service.upsert({ id: "trillian", name: "Trillian" });
		service.upsert({ id: "marvin", name: "Marvin" });
		service.flags({ id: "marvin", hidden: true });
		// Hiding the one the lane opens on would leave it opening on nothing.
		expect(() => service.flags({ id: "trillian", main: true, hidden: true })).toThrow(/cannot be hidden/);
		service.flags({ id: "trillian", main: true });
		expect(() => service.flags({ id: "trillian", hidden: true })).toThrow(/cannot be hidden/);
		// Promoting a hidden bot brings it back in the same write: the two facts
		// contradict each other, so the daemon resolves it rather than storing both.
		service.flags({ id: "marvin", main: true });
		expect(readBot("marvin", agentDir)).toMatchObject({ main: true });
		expect(readBot("marvin", agentDir)?.hidden).toBeUndefined();
	});

	it("writes one mark without clearing the others", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "chief", name: "Chief" });
		service.upsert({ id: "marvin", name: "Marvin" });
		service.flags({ id: "marvin", pinned: true });
		service.flags({ id: "marvin", hidden: true });
		// Three fields of one file: a per-flag route would have each read the
		// others' older value and overwrite it.
		expect(readBot("marvin", agentDir)).toMatchObject({ pinned: true, hidden: true });
	});
});

describe("BotService main bot", () => {
	it("marks one bot main and clears any other, so the lane always has a single default", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		service.upsert({ id: "trillian", name: "Trillian" });
		service.flags({ id: "marvin", main: true });
		expect(readBot("marvin", agentDir)?.main).toBe(true);
		// A second promotion replaces the first in the SAME write: the panel
		// reads one list, so two mains would show as two tiles claiming to be first.
		service.flags({ id: "trillian", main: true });
		expect(readBot("marvin", agentDir)?.main).toBeUndefined();
		expect(readBot("trillian", agentDir)?.main).toBe(true);
	});

	it("leaves the pin flag alone when the main mark moves", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		service.flags({ id: "marvin", pinned: true });
		service.flags({ id: "marvin", main: true });
		// Two independent facts: the main bot may also be pinned, and clearing
		// one must not silently clear the other. The mark moves by promotion
		// first — the only main bot cannot be unset outright.
		expect(readBot("marvin", agentDir)).toMatchObject({ main: true, pinned: true });
		service.upsert({ id: "trillian", name: "Trillian" });
		service.flags({ id: "trillian", main: true });
		service.flags({ id: "marvin", main: false });
		expect(readBot("marvin", agentDir)?.main).toBeUndefined();
		expect(readBot("marvin", agentDir)?.pinned).toBe(true);
		expect(readBot("trillian", agentDir)?.main).toBe(true);
	});

	it("keeps both flags across an upsert that only renames", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		service.flags({ id: "marvin", pinned: true });
		service.flags({ id: "marvin", main: true });
		// The rename path sends the whole identity it read; the service still
		// carries the stored flags, so a client that projected it cannot lose them.
		service.upsert({ id: "marvin", name: "Marvin 2" });
		expect(readBot("marvin", agentDir)).toEqual({ id: "marvin", name: "Marvin 2", pinned: true, main: true });
	});

	it("refuses a non-boolean and an unknown bot it is asked to promote", () => {
		const service = new BotService(mkdtempSync(join(tmpdir(), "botsvc-")));
		service.upsert({ id: "marvin", name: "Marvin" });
		expect(() => service.flags({ id: "marvin", main: "yes" })).toThrow(/boolean/);
		expect(() => service.flags({ id: "nobody", main: true })).toThrow(/bot\.flags: unknown bot/);
		// Clearing an unknown bot is not an error: a panel may clear a mark
		// another window already dropped.
		expect(service.flags({ id: "nobody", main: false })).toMatchObject({ ok: true, main: false });
	});
});

describe("BotService persona", () => {
	it("reads and writes one note at a time, leaving the others alone", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });

		// A bot nobody has written for reads as three empty notes, not an error.
		expect(service.persona({ id: "marvin" })).toEqual({ identity: "", soul: "", user: "" });

		service.personaWrite({ id: "marvin", part: "soul", text: "先确认再动手。" });
		service.personaWrite({ id: "marvin", part: "identity", text: "统筹。" });
		// Writing `soul` twice must not clear `identity`: the three notes answer
		// three questions, and one edit is one file.
		service.personaWrite({ id: "marvin", part: "soul", text: "改了。" });
		expect(service.persona({ id: "marvin" })).toEqual({ identity: "统筹。", soul: "改了。", user: "" });
	});

	it("feeds the prompt renderer, which is the whole reason the files exist", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		service.personaWrite({ id: "marvin", part: "soul", text: "简短。" });
		// The renderer reads the store directly; asserting through it proves the
		// written bytes reach the prompt, not just the file.
		expect(renderBotPersona("marvin", agentDir)).toContain("简短。");
	});

	it("refuses a bad part, a non-string and an unknown bot", () => {
		const service = new BotService(mkdtempSync(join(tmpdir(), "botsvc-")));
		service.upsert({ id: "marvin", name: "Marvin" });
		expect(() => service.personaWrite({ id: "marvin", part: "notes", text: "x" })).toThrow(/part must be/);
		expect(() => service.personaWrite({ id: "marvin", part: "soul", text: 42 })).toThrow(/text must be a string/);
		expect(() => service.persona({ id: "nobody" })).toThrow(/unknown bot/);
	});
});

describe("BotService model write notification", () => {
	it("notifies only when the stored model actually changes", () => {
		const notified: string[] = [];
		const service = new BotService(tempAgentDir(), {
			...fakeHost().deps,
			onBotModelWritten: botId => {
				notified.push(botId);
			},
		});
		service.upsert({ id: "marvin", name: "Marvin", model: "mock/one" });
		expect(notified).toEqual(["marvin"]);
		// Same model resent by a rename-shaped upsert: no notification.
		service.upsert({ id: "marvin", name: "Marvin II", model: "mock/one" });
		expect(notified).toEqual(["marvin"]);
		// Level-only change is a model change.
		service.upsert({ id: "marvin", name: "Marvin II", model: "mock/one:high" });
		expect(notified).toEqual(["marvin", "marvin"]);
	});
});

describe("BotService codeMode persistence & notification", () => {
	it("persists, updates, clears, validates codeMode and notifies on change", () => {
		const notified: string[] = [];
		const service = new BotService(tempAgentDir(), {
			...fakeHost().deps,
			onBotCodeModeWritten: botId => {
				notified.push(botId);
			},
		});
		service.upsert({ id: "marvin", name: "Marvin", codeMode: "code-only" });
		expect(service.get({ id: "marvin" })?.codeMode).toBe("code-only");
		expect(notified).toEqual(["marvin"]);

		// Same codeMode resent by a rename-shaped upsert: no notification.
		service.upsert({ id: "marvin", name: "Marvin II", codeMode: "code-only" });
		expect(service.get({ id: "marvin" })?.codeMode).toBe("code-only");
		expect(notified).toEqual(["marvin"]);

		// Switching to hybrid persists and notifies.
		service.upsert({ id: "marvin", name: "Marvin II", codeMode: "hybrid" });
		expect(service.get({ id: "marvin" })?.codeMode).toBe("hybrid");
		expect(notified).toEqual(["marvin", "marvin"]);

		// Omitting codeMode clears back to inherit-default and notifies.
		service.upsert({ id: "marvin", name: "Marvin II" });
		expect(service.get({ id: "marvin" })?.codeMode).toBeUndefined();
		expect(notified).toEqual(["marvin", "marvin", "marvin"]);

		// Legacy booleans normalize via parseBotCodeMode.
		service.upsert({ id: "marvin", name: "Marvin II", codeMode: true });
		expect(service.get({ id: "marvin" })?.codeMode).toBe("hybrid");

		// Invalid values are refused rather than silently dropped.
		expect(() => service.upsert({ id: "marvin", name: "Marvin II", codeMode: "bogus" })).toThrow(
			/codeMode must be one of/,
		);
	});
});

describe("BotService permission write notification", () => {
	it("notifies only when the stored permission changes", () => {
		const notified: string[] = [];
		const service = new BotService(tempAgentDir(), {
			...fakeHost().deps,
			onBotPermissionWritten: botId => {
				notified.push(botId);
			},
		});
		service.upsert({ id: "marvin", name: "Marvin", permission: "review" });
		expect(notified).toEqual(["marvin"]);
		service.upsert({ id: "marvin", name: "Marvin II", permission: "review" });
		expect(notified).toEqual(["marvin"]);
		service.upsert({ id: "marvin", name: "Marvin II", permission: "yolo" });
		expect(notified).toEqual(["marvin", "marvin"]);
	});
});

describe("BotService duplicate", () => {
	it("copies the identity and persona but no marks and no workspace", async () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin", preset: "chat", model: "mock/one" });
		writeBotPersonaPart("marvin", "identity", "负责发布说明", agentDir);
		writeBotPersonaPart("marvin", "soul", "先确认再动手", agentDir);
		service.flags({ id: "marvin", pinned: true });
		// A pinned bot also carries a pinOrder; the copy must clear both.
		writeBot({ ...readBot("marvin", agentDir)!, pinOrder: 3, workspace: "/tmp/project" }, agentDir);
		service.sectionsSave({ sections: [{ id: "sec-ops", name: "Ops", botIds: ["marvin"] }] });

		const copy = await service.duplicate({ id: "marvin" });
		expect(copy.id).not.toBe("marvin");
		expect(copy.name).toBe("Marvin 2");
		expect(copy.preset).toBe("chat");
		expect(copy.model).toBe("mock/one");
		// Marks belong to the original: a copy that arrived pinned or hidden
		// would be a bot the person never placed.
		expect(copy.pinned).toBeUndefined();
		expect(copy.pinOrder).toBeUndefined();
		expect(copy.hidden).toBeUndefined();
		expect(copy.workspace).toBeUndefined();
		// Section membership travels with the copy so it lands beside its source.
		expect(service.sections()).toEqual([{ id: "sec-ops", name: "Ops", botIds: ["marvin", copy.id] }]);
		// The persona travels: that IS what makes the copy the same kind of bot.
		expect(readBotPersona(copy.id, agentDir)).toEqual({
			identity: "负责发布说明",
			soul: "先确认再动手",
			user: "",
		});
		// And the original is untouched.
		expect(readBot("marvin", agentDir)).toMatchObject({ pinned: true, pinOrder: 3, workspace: "/tmp/project" });
	});

	it("gives the copy a free id instead of overwriting", async () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		const first = await service.duplicate({ id: "marvin" });
		const second = await service.duplicate({ id: "marvin" });
		expect(new Set([first.id, second.id]).size).toBe(2);
		// Three bots, and the original still there.
		expect(
			service
				.list()
				.map(bot => bot.id)
				.sort(),
		).toEqual([first.id, "marvin", second.id].sort());
	});

	it("refuses an unknown source", async () => {
		const service = new BotService(mkdtempSync(join(tmpdir(), "botsvc-")));
		await expect(service.duplicate({ id: "nobody" })).rejects.toThrow(/unknown bot/);
	});

	it("refuses to copy a private bot at the service and the store", async () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "chief", name: "Chief" });
		service.upsert({ id: "vault", name: "Vault" });
		service.flags({ id: "vault", private: true });
		await expect(service.duplicate({ id: "vault" })).rejects.toThrow(/private.*cannot be copied/);
		expect(() => duplicateBot("vault", "vault-copy", "Vault copy", agentDir)).toThrow(/private.*cannot be copied/);
		// No partial copy is left behind by either refusal.
		expect(service.list().map(bot => bot.id)).toEqual(["chief", "vault"]);
	});

	it("freshens the copy name on collision without stacking copy suffixes", async () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		const first = await service.duplicate({ id: "marvin" });
		expect(first.name).toBe("Marvin 2");
		const second = await service.duplicate({ id: "marvin" });
		expect(second.name).toBe("Marvin 3");
		// Duplicating a copy increments cleanly instead of stacking "copy copy".
		expect((await service.duplicate({ id: first.id })).name).toBe("Marvin 4");
		// An explicit unused name is respected verbatim (trimmed).
		expect((await service.duplicate({ id: "marvin", name: "  Marvin Lab  " })).name).toBe("Marvin Lab");
		// A colliding explicit name increments cleanly without failing.
		expect((await service.duplicate({ id: "marvin", name: "Marvin Lab" })).name).toBe("Marvin Lab 2");
	});

	it("clones bot-owned routines only when copyRoutines is explicitly enabled", async () => {
		const agentDir = tempAgentDir();
		const createdTasks: Array<Record<string, unknown>> = [];
		const ownedTask = {
			id: "cron-src-1",
			name: "Daily digest",
			enabled: true,
			triggers: [{ kind: "cron", expr: "0 9 * * *" }],
			prompt: "Summarize updates",
			cwd: "/tmp/old",
			botId: "marvin",
			target: { kind: "session", sessionId: "bot:marvin" },
			state: { lastRunAt: 12345, lastSessionId: "sess-old" },
		};
		const otherTask = {
			id: "cron-other-1",
			name: "Other bot routine",
			enabled: true,
			triggers: [{ kind: "cron", expr: "0 10 * * *" }],
			prompt: "Other",
			cwd: "/tmp/other",
			botId: "ford",
			target: { kind: "session", sessionId: "bot:ford" },
			state: {},
		};
		const service = new BotService(agentDir, {
			...fakeHost().deps,
			listAllRoutines: () => [ownedTask, otherTask] as never,
			upsertRoutine: task => {
				createdTasks.push(task as unknown as Record<string, unknown>);
				return task;
			},
		});
		service.upsert({ id: "marvin", name: "Marvin" });

		// Default: copyRoutines is false, nothing cloned.
		await service.duplicate({ id: "marvin" });
		expect(createdTasks.length).toBe(0);

		// Explicit opt-in: only marvin's routine is cloned, rebound to the copy with fresh state.
		const copy = await service.duplicate({ id: "marvin", copyRoutines: true });
		expect(createdTasks.length).toBe(1);
		const cloned = createdTasks[0]!;
		expect(cloned.id).not.toBe("cron-src-1");
		expect(cloned.botId).toBe(copy.id);
		expect(cloned.target).toEqual({ kind: "session", sessionId: `bot:${copy.id}` });
		expect(cloned.state).toEqual({ createdAt: expect.any(Number) });
		expect(cloned.name).toBe("Daily digest");
	});

	it("falls back from a stale served model, keeps served and custom models", async () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "stale", name: "Stale", model: "deepseek/deepseek-v9-ultra:high" });
		const staleCopy = await service.duplicate({ id: "stale" });
		// Not in the current catalog: cleared (the session resolves the
		// default at start), effort suffix dropped with it.
		expect(staleCopy.model).toBeUndefined();

		service.upsert({ id: "fresh", name: "Fresh", model: "deepseek/deepseek-v4-pro:high" });
		expect((await service.duplicate({ id: "fresh" })).model).toBe("deepseek/deepseek-v4-pro:high");

		// A provider the bundled catalog does not know (custom gateway) is
		// left untouched — the bundle cannot judge it.
		service.upsert({ id: "custom", name: "Custom", model: "mock/one" });
		expect((await service.duplicate({ id: "custom" })).model).toBe("mock/one");
	});

	it("notifies after a successful identity write", () => {
		const agentDir = tempAgentDir();
		let calls = 0;
		const service = new BotService(agentDir, { ...fakeHost().deps, onChanged: () => calls++ });
		service.upsert({ id: "marvin", name: "Marvin" });
		expect(calls).toBe(1);
		service.personaWrite({ id: "marvin", part: "soul", text: "hi" });
		expect(calls).toBe(2);
	});
});

describe("BotService avatar photo", () => {
	const pngUrl = `data:image/png;base64,${Buffer.from("fake png bytes").toString("base64")}`;
	const jpgUrl = `data:image/jpeg;base64,${Buffer.from("fake jpeg bytes").toString("base64")}`;

	it("writes before the identity exists, reads back, and lets the upsert name it", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		// The create-dialog order: the draft id has no bot.json yet.
		const written = service.avatarWrite({ id: "marvin", dataUrl: pngUrl });
		expect(written.token).toBe("photo");
		expect(service.avatarRead({ id: "marvin" }).dataUrl).toBe(pngUrl);
		expect(botHasAvatarPhoto("marvin", agentDir)).toBe(true);
		service.upsert({ id: "marvin", name: "Marvin", avatar: "photo" });
		expect(readBot("marvin", agentDir)?.avatar).toBe("photo");
	});

	it("refuses a photo token with no image on disk", () => {
		const service = new BotService(tempAgentDir());
		expect(() => service.upsert({ id: "marvin", name: "Marvin", avatar: "photo" })).toThrow(
			/avatar is "photo" but no photo has been uploaded/,
		);
	});

	it("replaces the previous photo, whatever its extension was", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.avatarWrite({ id: "marvin", dataUrl: pngUrl });
		service.avatarWrite({ id: "marvin", dataUrl: jpgUrl });
		// One image beside the identity: the png is gone, the jpeg is the face.
		expect(readBotAvatarPhoto("marvin", agentDir)?.mime).toBe("image/jpeg");
		expect(service.avatarRead({ id: "marvin" }).dataUrl).toBe(jpgUrl);
	});

	it("refuses a non-image, an svg, and an oversize image", () => {
		const service = new BotService(tempAgentDir());
		expect(() => service.avatarWrite({ id: "marvin", dataUrl: "data:text/plain;base64,aGk=" })).toThrow(
			/png, jpeg, webp or gif/,
		);
		expect(() =>
			service.avatarWrite({ id: "marvin", dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" }),
		).toThrow(/png, jpeg, webp or gif/);
		const huge = `data:image/png;base64,${Buffer.alloc(300 * 1024).toString("base64")}`;
		expect(() => service.avatarWrite({ id: "marvin", dataUrl: huge })).toThrow(/too large/);
	});

	it("removes the photo, and refuses to remove one for an unknown bot", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		expect(() => service.avatarRemove({ id: "nobody" })).toThrow(/unknown bot/);
		service.upsert({ id: "marvin", name: "Marvin" });
		service.avatarWrite({ id: "marvin", dataUrl: pngUrl });
		service.avatarRemove({ id: "marvin" });
		expect(botHasAvatarPhoto("marvin", agentDir)).toBe(false);
		expect(service.avatarRead({ id: "marvin" }).dataUrl).toBeNull();
	});

	it("duplicate carries the photo to the copy", async () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		service.avatarWrite({ id: "marvin", dataUrl: pngUrl });
		service.upsert({ id: "marvin", name: "Marvin", avatar: "photo" });
		const copy = await service.duplicate({ id: "marvin" });
		expect(service.avatarRead({ id: copy.id }).dataUrl).toBe(pngUrl);
		expect(copy.photoDropped).toBeUndefined();
	});

	it("a photo that cannot be copied drops the token observably instead of dangling", async () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		service.avatarWrite({ id: "marvin", dataUrl: pngUrl });
		service.upsert({ id: "marvin", name: "Marvin", avatar: "photo" });
		// Replace the source avatar file with a directory so copying it fails cleanly
		// regardless of the minted copy id.
		const sourcePhoto = join(botsDir(agentDir), "marvin", "avatar.png");
		rmSync(sourcePhoto, { force: true });
		mkdirSync(sourcePhoto, { recursive: true });
		const copy = await service.duplicate({ id: "marvin" });
		expect(copy.photoDropped).toBe(true);
		expect(readBot(copy.id, agentDir)?.avatar).toBeUndefined();
	});
});

describe("BotService avatar library", () => {
	const pngUrl = `data:image/png;base64,${Buffer.from("fake png bytes").toString("base64")}`;
	const jpgUrl = `data:image/jpeg;base64,${Buffer.from("fake jpeg bytes").toString("base64")}`;

	it("adds a batch (bad items reported by index), lists newest-first with paging, and reads back", () => {
		const service = new BotService(tempAgentDir());
		service.upsert({ id: "marvin", name: "Marvin" });
		const added = service.avatarLibraryAdd({
			id: "marvin",
			dataUrls: [pngUrl, "data:text/plain;base64,aGk=", jpgUrl],
		});
		expect(added.entries.length).toBe(2);
		expect(added.errors).toEqual([{ index: 1, message: expect.stringMatching(/png, jpeg, webp or gif/) }]);
		const page = service.avatarLibraryList({ id: "marvin", offset: 0, limit: 1 });
		expect(page.total).toBe(2);
		expect(page.entries.length).toBe(1);
		const rest = service.avatarLibraryList({ id: "marvin", offset: 1, limit: 24 });
		expect(rest.entries.length).toBe(1);
		expect(rest.entries[0]?.name).not.toBe(page.entries[0]?.name);
		const read = service.avatarLibraryRead({ id: "marvin", name: page.entries[0]!.name });
		expect(read.dataUrl).toMatch(/^data:image\/(png|jpeg);base64,/);
	});

	it("setCurrent copies the entry into the photo slot", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		const { entries } = service.avatarLibraryAdd({ id: "marvin", dataUrls: [jpgUrl] });
		const applied = service.avatarLibrarySetCurrent({ id: "marvin", name: entries[0]!.name });
		expect(applied.token).toBe("photo");
		expect(applied.dataUrl).toBe(jpgUrl);
		expect(service.avatarRead({ id: "marvin" }).dataUrl).toBe(jpgUrl);
	});

	it("removes an entry without touching the photo slot, and refuses unknown bots/entries", () => {
		const service = new BotService(tempAgentDir());
		service.upsert({ id: "marvin", name: "Marvin" });
		const { entries } = service.avatarLibraryAdd({ id: "marvin", dataUrls: [pngUrl] });
		service.avatarLibrarySetCurrent({ id: "marvin", name: entries[0]!.name });
		service.avatarLibraryRemove({ id: "marvin", name: entries[0]!.name });
		expect(service.avatarLibraryList({ id: "marvin" }).total).toBe(0);
		// The slot copy survives: deleting a library entry never strands the face.
		expect(service.avatarRead({ id: "marvin" }).dataUrl).toBe(pngUrl);
		expect(service.avatarLibraryRead({ id: "marvin", name: entries[0]!.name }).dataUrl).toBeNull();
		expect(() => service.avatarLibraryRemove({ id: "marvin", name: "../avatar.png" })).toThrow(
			/unknown library entry/,
		);
		expect(() => service.avatarLibraryList({ id: "nobody" })).toThrow(/unknown bot/);
		expect(() => service.avatarLibraryAdd({ id: "nobody", dataUrls: [pngUrl] })).toThrow(/unknown bot/);
		expect(() => service.avatarLibraryRead({ id: "nobody", name: entries[0]!.name })).toThrow(/unknown bot/);
	});

	it("duplicate does not carry the library to the copy", async () => {
		const service = new BotService(tempAgentDir());
		service.upsert({ id: "marvin", name: "Marvin" });
		service.avatarLibraryAdd({ id: "marvin", dataUrls: [pngUrl, jpgUrl] });
		const copy = await service.duplicate({ id: "marvin" });
		expect(service.avatarLibraryList({ id: copy.id }).total).toBe(0);
		expect(service.avatarLibraryList({ id: "marvin" }).total).toBe(2);
	});

	it("generate goes through the host seam, clamps the count, and surfaces failures explicitly", async () => {
		const seen: Array<{ botId: string; prompt: string; count: number }> = [];
		const service = new BotService(tempAgentDir(), {
			botSession: () => null,
			deleteSession: async () => {},
			generateAvatarImage: async (botId, prompt, count) => {
				seen.push({ botId, prompt, count });
				return { dataUrls: [pngUrl], failures: ["one provider down"] };
			},
		});
		service.upsert({ id: "marvin", name: "Marvin" });
		const generated = await service.avatarGenerate({ id: "marvin", prompt: "a fox", count: 99 });
		expect(generated.candidates).toEqual([pngUrl]);
		expect(generated.failures).toEqual(["one provider down"]);
		expect(seen).toEqual([{ botId: "marvin", prompt: "a fox", count: 4 }]);

		const absent = new BotService(tempAgentDir());
		absent.upsert({ id: "marvin", name: "Marvin" });
		await expect(absent.avatarGenerate({ id: "marvin", prompt: "a fox" })).rejects.toThrow(/unavailable/);

		const dry = new BotService(tempAgentDir(), {
			botSession: () => null,
			deleteSession: async () => {},
			generateAvatarImage: async () => ({ dataUrls: [], failures: ["no credentials"] }),
		});
		dry.upsert({ id: "marvin", name: "Marvin" });
		await expect(dry.avatarGenerate({ id: "marvin", prompt: "a fox" })).rejects.toThrow(
			/generation failed: no credentials/,
		);
		// Existence gate (#W364-3): an unknown/draft id is refused BEFORE the
		// host seam runs — the seam would otherwise mint a ghost session for
		// a bot that does not exist. Same owner check as the library routes.
		let seamCalls = 0;
		const gated = new BotService(tempAgentDir(), {
			botSession: () => null,
			deleteSession: async () => {},
			generateAvatarImage: async () => {
				seamCalls++;
				return { dataUrls: [pngUrl], failures: [] };
			},
		});
		await expect(gated.avatarGenerate({ id: "nobody", prompt: "a fox" })).rejects.toThrow(
			/bot\.avatarGenerate: unknown bot "nobody"/,
		);
		expect(seamCalls).toBe(0);
	});
});

describe("BotService chat background", () => {
	const pngUrl = `data:image/png;base64,${Buffer.from("fake png bytes").toString("base64")}`;

	it("round-trips a color and a gradient background, and none clears it", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin", background: { kind: "color", value: "#112233" } });
		expect(readBot("marvin", agentDir)?.background).toEqual({ kind: "color", value: "#112233" });
		service.upsert({
			id: "marvin",
			name: "Marvin",
			background: { kind: "gradient", value: "linear-gradient(135deg, #111111, #222222)" },
		});
		expect(readBot("marvin", agentDir)?.background).toEqual({
			kind: "gradient",
			value: "linear-gradient(135deg, #111111, #222222)",
		});
		service.upsert({ id: "marvin", name: "Marvin", background: { kind: "none" } });
		expect(readBot("marvin", agentDir)?.background).toEqual({ kind: "none" });
	});

	it("round-trips mascotFaceColor and material, refuses illegal values, null clears", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin", mascotFaceColor: "black", material: "metallic" });
		expect(readBot("marvin", agentDir)?.mascotFaceColor).toBe("black");
		expect(readBot("marvin", agentDir)?.material).toBe("metallic");
		expect(() => service.upsert({ id: "marvin", name: "Marvin", mascotFaceColor: "blue" })).toThrow(
			/mascotFaceColor/,
		);
		expect(() => service.upsert({ id: "marvin", name: "Marvin", mascotFaceColor: 42 })).toThrow(/mascotFaceColor/);
		expect(() => service.upsert({ id: "marvin", name: "Marvin", material: "shiny" })).toThrow(/material/);
		service.upsert({ id: "marvin", name: "Marvin", mascotFaceColor: null, material: null });
		expect(readBot("marvin", agentDir)?.mascotFaceColor).toBeUndefined();
		expect(readBot("marvin", agentDir)?.material).toBeUndefined();
	});

	it("refuses malformed color and gradient values instead of dropping them", () => {
		const service = new BotService(tempAgentDir());
		service.upsert({ id: "marvin", name: "Marvin" });
		expect(() =>
			service.upsert({ id: "marvin", name: "Marvin", background: { kind: "color", value: "not a color!!" } }),
		).toThrow(/background/);
		expect(() =>
			service.upsert({ id: "marvin", name: "Marvin", background: { kind: "gradient", value: "red" } }),
		).toThrow(/background/);
		expect(() =>
			service.upsert({
				id: "marvin",
				name: "Marvin",
				background: { kind: "gradient", value: `linear-gradient(${"x".repeat(600)})` },
			}),
		).toThrow(/background/);
		expect(() => service.upsert({ id: "marvin", name: "Marvin", background: { kind: "photo", value: "x" } })).toThrow(
			/background/,
		);
	});

	it("refuses an image background naming a missing asset, accepts the uploaded one", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		expect(() =>
			service.upsert({ id: "marvin", name: "Marvin", background: { kind: "image", value: "background.png" } }),
		).toThrow(/background/);
		// The avatar upload surface with the background slot: same validation,
		// separate asset — the face slot stays empty.
		const written = service.avatarWrite({ id: "marvin", dataUrl: pngUrl, slot: "background" });
		expect(written.token).toBe("background.png");
		expect(service.avatarRead({ id: "marvin", slot: "background" }).dataUrl).toBe(pngUrl);
		expect(service.avatarRead({ id: "marvin" }).dataUrl).toBeNull();
		service.upsert({ id: "marvin", name: "Marvin", background: { kind: "image", value: written.token } });
		expect(readBot("marvin", agentDir)?.background).toEqual({ kind: "image", value: "background.png" });
		// An asset id for another bot's file does not satisfy this bot.
		service.upsert({ id: "other", name: "Other" });
		expect(() =>
			service.upsert({ id: "other", name: "Other", background: { kind: "image", value: "background.png" } }),
		).toThrow(/background/);
	});
});

describe("BotService templates", () => {
	it("answers the built-in catalog and a user override through the route surface", () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		const names = service.templates().map(t => t.name);
		expect(names).toContain("Researcher");
		expect(names).toContain("Coder");
		mkdirSync(join(agentDir, "bot-templates"), { recursive: true });
		writeFileSync(
			join(agentDir, "bot-templates", "coder.json"),
			JSON.stringify({ name: "我的程序员", persona: { soul: "先跑测试。" } }),
			"utf8",
		);
		const coder = service.templates().find(t => t.id === "coder");
		expect(coder?.name).toBe("我的程序员");
		expect(coder?.persona?.soul).toBe("先跑测试。");
	});
});

describe("BotService listing a bot's purpose", () => {
	it("carries the first line of the identity note, and nothing when blank", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "hagen", name: "Hagen" });
		service.upsert({ id: "leo", name: "Leo" });
		writeBotPersonaPart(
			"hagen",
			"identity",
			`
  keep the release notes current  
second line`,
			agentDir,
		);
		// A row's second line: the first non-empty line, trimmed, so a note that
		// starts with a blank line still yields a sentence.
		expect(service.list().find(bot => bot.id === "hagen")?.purpose).toBe("keep the release notes current");
		// No note is "no purpose", not an empty string: the client falls back to
		// its own placeholder only when the field is absent.
		expect(service.list().find(bot => bot.id === "leo")?.purpose).toBeUndefined();
	});

	it("prefers the description field over the identity note's first line", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "hagen", name: "Hagen", description: "keeps the release notes current" });
		writeBotPersonaPart("hagen", "identity", "an older prose claim about this bot", agentDir);
		// description is the row's职能句; IDENTITY.md's first line only
		// survives as the fallback for identities written before it existed.
		expect(service.list().find(bot => bot.id === "hagen")?.purpose).toBe("keeps the release notes current");
	});

	it("caps a long line so a row stays one line", () => {
		const agentDir = mkdtempSync(join(tmpdir(), "botsvc-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "hagen", name: "Hagen" });
		writeBotPersonaPart("hagen", "identity", "x".repeat(200), agentDir);
		const purpose = service.list()[0]?.purpose ?? "";
		expect(purpose.length).toBe(120);
		expect(purpose.endsWith("…")).toBe(true);
	});

	it("notifies after a successful identity write", () => {
		const agentDir = tempAgentDir();
		let calls = 0;
		const service = new BotService(agentDir, { ...fakeHost().deps, onChanged: () => calls++ });
		service.upsert({ id: "marvin", name: "Marvin" });
		expect(calls).toBe(1);
		service.personaWrite({ id: "marvin", part: "soul", text: "hi" });
		expect(calls).toBe(2);
	});
});

describe("BotService opening", () => {
	it("is a no-op without host prompt deps", async () => {
		const agentDir = tempAgentDir();
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin" });
		// `unsupported` rather than a bare false: a caller needs to tell "this
		// host cannot greet" from "this chat already has content", or it shows a
		// warning for the ordinary revisit case.
		await expect(service.opening({ id: "marvin" })).resolves.toEqual({
			ok: true,
			started: false,
			reason: "unsupported",
		});
	});

	it("sends a synthetic kickoff on a fresh session once", async () => {
		const agentDir = tempAgentDir();
		new BotService(agentDir).upsert({ id: "marvin", name: "Marvin" });
		const prompted: { sessionId: string; text: string }[] = [];
		let fresh = true;
		const service = new BotService(agentDir, {
			botSession: () => "session-m",
			deleteSession: async () => {},
			ensureBotSession: async () => "session-m",
			sessionIsFresh: () => fresh,
			promptOpening: async (sessionId, text) => {
				prompted.push({ sessionId, text });
				fresh = false;
			},
		});
		const first = await service.opening({ id: "marvin" });
		expect(first).toEqual({ ok: true, started: true, sessionId: "session-m" });
		expect(prompted).toHaveLength(1);
		expect(prompted[0]?.text).toContain("Marvin");
		// A chat that already has content answers `not-empty`, which is not a
		// failure — the UI must not warn about it.
		const second = await service.opening({ id: "marvin" });
		expect(second).toEqual({ ok: true, started: false, reason: "not-empty", sessionId: "session-m" });
		expect(prompted).toHaveLength(1);
	});

	it("refuses an unknown bot", async () => {
		const service = new BotService(tempAgentDir(), {
			botSession: () => null,
			deleteSession: async () => {},
			ensureBotSession: async () => "x",
			sessionIsFresh: () => true,
			promptOpening: async () => {},
		});
		await expect(service.opening({ id: "nobody" })).rejects.toThrow(/unknown bot/);
	});
});

describe("BotService extraWorkspaces", () => {
	it("round-trips primary + extra folders and clears extras with an empty array", () => {
		const agentDir = tempAgentDir();
		const primary = mkdtempSync(join(tmpdir(), "botsvc-primary-"));
		const extraA = mkdtempSync(join(tmpdir(), "botsvc-extra-a-"));
		const extraB = mkdtempSync(join(tmpdir(), "botsvc-extra-b-"));
		const service = new BotService(agentDir);
		service.upsert({
			id: "marvin",
			name: "Marvin",
			workspace: primary,
			extraWorkspaces: [extraA, extraB, extraA],
		});
		const read = service.get({ id: "marvin" });
		expect(read?.workspace).toBe(primary);
		expect(read?.extraWorkspaces).toEqual([extraA, extraB]);
		// The primary remains the session cwd resolver's answer.
		expect(service.list().find(bot => bot.id === "marvin")?.extraWorkspaces).toEqual([extraA, extraB]);

		service.upsert({ ...read!, extraWorkspaces: [] });
		expect(service.get({ id: "marvin" })?.extraWorkspaces).toBeUndefined();
	});

	it("keeps old single-folder bot.json readable without migration", () => {
		const agentDir = tempAgentDir();
		const primary = mkdtempSync(join(tmpdir(), "botsvc-old-"));
		writeBot({ id: "ford", name: "Ford", workspace: primary }, agentDir);
		const service = new BotService(agentDir);
		expect(service.get({ id: "ford" })).toEqual({ id: "ford", name: "Ford", workspace: primary });
	});

	it("refuses relative, missing, agent-data, and non-string extra folders", () => {
		const agentDir = tempAgentDir();
		const forbidden = join(agentDir, "presets");
		mkdirSync(forbidden);
		const missing = join(mkdtempSync(join(tmpdir(), "botsvc-missing-")), "nope");
		const service = new BotService(agentDir);
		expect(() => service.upsert({ id: "a", name: "A", extraWorkspaces: ["relative"] })).toThrow(/full path/);
		expect(() => service.upsert({ id: "a", name: "A", extraWorkspaces: [missing] })).toThrow(/does not exist/);
		expect(() => service.upsert({ id: "a", name: "A", extraWorkspaces: [forbidden] })).toThrow(/agent data/);
		expect(() => service.upsert({ id: "a", name: "A", extraWorkspaces: "not-an-array" })).toThrow(/array/);
		expect(() => service.upsert({ id: "a", name: "A", extraWorkspaces: [42] })).toThrow(/strings/);
		expect(service.get({ id: "a" })).toBeNull();
	});

	it("duplicating a bot clears both the primary and extra folders", async () => {
		const agentDir = tempAgentDir();
		const primary = mkdtempSync(join(tmpdir(), "botsvc-copy-primary-"));
		const extra = mkdtempSync(join(tmpdir(), "botsvc-copy-extra-"));
		const service = new BotService(agentDir);
		service.upsert({ id: "marvin", name: "Marvin", workspace: primary, extraWorkspaces: [extra] });
		const copy = await service.duplicate({ id: "marvin" });
		expect(copy.workspace).toBeUndefined();
		expect(copy.extraWorkspaces).toBeUndefined();
	});
});
