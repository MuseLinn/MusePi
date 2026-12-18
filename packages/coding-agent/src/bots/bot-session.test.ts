import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentDir, pathIsWithin } from "@musepi/pi-utils";
import { isolateDaemonDirForTest } from "../../test/helpers/daemon-dir";
import { MODELS_YML } from "../../test/helpers/daemon-models";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../../test/helpers/isolate-agent-dir";
import type { DaemonSessionHost as DaemonHost } from "../daemon/session-host";
import { ViewStore, viewStorePath } from "../daemon/view-store";
import { readGroup, writeGroup } from "../groups/store";
import { isBotHeader } from "../session/session-kind";
import { botsDir, botWorkspaceDir, readBot, setBotCurrentPart, writeBot } from "./store";

// session-host freezes JOURNAL_DIR/SOCKET_DIR at import, so the daemon dir has
// to be isolated before it loads. The package bunfig preload, dev-smoke
// (<repo>/.tmp/musepi-smoke-*/daemon) and CI all provide one; a bare repo-root
// `bun test` provides none, and this file creates one rather than falling back
// to the shared %TEMP%/musepi-daemon — the running daemon's own store, where a
// leftover bot row would make createSession return a dead session. The helper
// freezes ONE dir per process and other suites reuse it; `hostForTest`
// re-asserts that session-host froze to it.
const daemon = isolateDaemonDirForTest("bot-session-daemon-", import.meta.dir, "bot session tests");
const { DaemonSessionHost, JOURNAL_DIR } = await import("../daemon/session-host");
const { daemonDir } = daemon;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function hostForTest(): Promise<{ host: DaemonHost; agentDir: string }> {
	if (!pathIsWithin(daemonDir, JOURNAL_DIR)) {
		throw new Error(
			`session-host froze JOURNAL_DIR at ${JOURNAL_DIR}, outside the isolated daemon dir ${daemonDir}. Run this suite from packages/coding-agent (its bunfig preload) or with MUSEPI_DAEMON_DIR set.`,
		);
	}
	// Config root first: the agent dir is set explicitly afterwards, and preset
	// resolution must not write mode templates into the developer's real config.
	const configRoot = await isolateConfigRootForTest("bot-config-");
	const agentDir = await isolateAgentDirForTest("bot-session-");
	// Registered before the assertions: a failure below must still put both
	// roots back for the rest of the file.
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	// createSession calls readBot/resolveBotWorkspace without an agent dir, so it
	// must resolve to the isolated one — otherwise a create would materialize a
	// workspace in the developer's real agent dir before any assertion could
	// catch it.
	expect(getAgentDir()).toBe(agentDir);
	expect(pathIsWithin(os.tmpdir(), agentDir)).toBe(true);
	await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);
	const host = new DaemonSessionHost();
	// afterEach drains in reverse, so the host disposes before the restore above.
	cleanups.push(() => host.dispose());
	return { host, agentDir };
}

function botRows(): ViewStore {
	const store = new ViewStore(viewStorePath(JOURNAL_DIR));
	cleanups.push(() => store.close());
	return store;
}

describe("bot session create", () => {
	it("returns the bot's one session, with the lane persisted in header and row", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);

		const first = await host.createSession({ botId: "marvin", modelPattern: "mock/mock-model" });
		const second = await host.createSession({ botId: "marvin" });
		expect(second.sessionId).toBe(first.sessionId);

		// No cwd given: the bot works in the folder its own resolver computes
		// (the isolated agent dir), created for the default path.
		const workspace = botWorkspaceDir("marvin", getAgentDir());
		expect(fs.existsSync(workspace)).toBe(true);
		expect(host.get(first.sessionId)?.cwd).toBe(workspace);

		// The session's memory is the BOT's, not the folder's: two bots whose
		// workspaces happen to be the same directory must not answer from one
		// store. The scope rides the session, and the memory backend reads it
		// when it derives the bank.
		expect(host.get(first.sessionId)?.agentSession.getMemoryScope()).toBe("bot:marvin");

		// The create path's persistHeaderPatch must land the lane in the stored
		// HEADER as well as the column; a later streaming persist replays a
		// header without kind/owner and re-injects them from the column.
		const store = botRows();
		const persisted = store.load(first.sessionId);
		expect(persisted?.header.kind).toBe("bot");
		expect(persisted?.header.owner).toEqual({ kind: "bot", id: "marvin" });
		expect(store.list().find(r => r.sessionId === first.sessionId)?.kind).toBe("bot");

		// Simulate that streaming persist: same snapshot, key-less header.
		const keyless = store.load(first.sessionId)!;
		delete (keyless.header as unknown as Record<string, unknown>).kind;
		delete (keyless.header as unknown as Record<string, unknown>).owner;
		store.upsert(first.sessionId, keyless, null, { force: true });
		const afterStreaming = store.load(first.sessionId);
		expect(afterStreaming?.header.kind).toBe("bot");
		expect(afterStreaming?.header.owner).toEqual({ kind: "bot", id: "marvin" });
	});

	it("mints one session for two concurrent creates of the same bot", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "connie", name: "Connie" }, agentDir);

		const [a, b] = await Promise.all([
			host.createSession({ botId: "connie", modelPattern: "mock/mock-model" }),
			host.createSession({ botId: "connie", modelPattern: "mock/mock-model" }),
		]);
		expect(b.sessionId).toBe(a.sessionId);
		expect([...host.sessions()]).toHaveLength(1);

		const store = botRows();
		const rows = store.list().filter(r => r.owner?.kind === "bot" && r.owner.id === "connie");
		expect(rows).toHaveLength(1);

		// One journal per session id — a second session would have its own file.
		const journals = fs.readdirSync(JOURNAL_DIR).filter(f => f.startsWith(a.sessionId));
		expect(journals).toHaveLength(1);
	});

	it("reuses the persisted session in a fresh host", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "ford", name: "Ford" }, agentDir);
		const first = await host.createSession({ botId: "ford", modelPattern: "mock/mock-model" });

		const restarted = new DaemonSessionHost();
		cleanups.push(() => restarted.dispose());
		const second = await restarted.createSession({ botId: "ford" });
		expect(second.sessionId).toBe(first.sessionId);
	});

	it("refuses an unknown bot before creating a session", async () => {
		const { host, agentDir } = await hostForTest();

		await expect(host.createSession({ botId: "trillian", modelPattern: "mock/mock-model" })).rejects.toThrow(
			"Unknown bot: trillian",
		);
		expect([...host.sessions()]).toHaveLength(0);
		expect(fs.existsSync(botWorkspaceDir("trillian", getAgentDir()))).toBe(false);
	});

	it("refuses a caller-supplied cwd instead of bypassing the bot workspace", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);

		await expect(host.createSession({ botId: "marvin", cwd: path.join(agentDir, "bots", "marvin") })).rejects.toThrow(
			"Bot marvin works in its own workspace; do not pass cwd",
		);
		expect([...host.sessions()]).toHaveLength(0);
	});

	it("refuses a caller preset that disagrees with the bot's", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "marvin", name: "Marvin", preset: "work" }, agentDir);

		await expect(
			host.createSession({ botId: "marvin", agentPreset: "chat", modelPattern: "mock/mock-model" }),
		).rejects.toThrow('Bot marvin uses preset "work", not "chat"');
		expect([...host.sessions()]).toHaveLength(0);
	});

	it("applies the bot's own model over the caller's pattern", async () => {
		const { host, agentDir } = await hostForTest();
		// The identity names a model: that is what makes two bots comparable, so
		// it must win over whatever a caller passed — and reach the agent, not
		// just the identity file.
		// Its own id: `findBotSession` is keyed on the owner, and reusing a bot
		// an earlier case already created would return that session instead of
		// exercising this create path at all.
		writeBot({ id: "model-bot", name: "Model Bot", model: "mock/mock-model" }, agentDir);

		const { sessionId } = await host.createSession({ botId: "model-bot", modelPattern: "mock/other-model" });
		// Read the persisted HEADER, not the materialized `model` column: that
		// column prefers the last assistant message's model, and a session that
		// has not run a turn has none yet.
		const store = botRows();
		expect(store.load(sessionId)?.header.model).toBe("mock/mock-model");
	});

	it("applies an identity model change to the already-open bot session on next reuse", async () => {
		const { host, agentDir } = await hostForTest();
		// Two resolvable models before the first create: the registry reads
		// models.yml at session creation.
		await Bun.write(
			path.join(agentDir, "models.yml"),
			`providers:\n  mock:\n    baseUrl: http://127.0.0.1\n    apiKey: test-key\n    api: openai-completions\n    models:\n      - id: mock-model\n        name: Mock Model\n        reasoning: false\n        input: [text]\n        supportsTools: true\n        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }\n        contextWindow: 128000\n        maxTokens: 4096\n      - id: mock-model-2\n        name: Mock Model 2\n        reasoning: true\n        input: [text]\n        supportsTools: true\n        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }\n        contextWindow: 128000\n        maxTokens: 4096\n`,
		);
		writeBot({ id: "switcher", name: "Switcher", model: "mock/mock-model" }, agentDir);
		const { sessionId } = await host.createSession({ botId: "switcher" });
		const live = host.get(sessionId);
		expect(live?.agentSession.model?.id).toBe("mock-model");

		// The panel writes the identity model; reopening the bot's one
		// conversation (createSession reuse) must apply it to the live
		// session — model AND level suffix — not keep the create-time pin.
		writeBot({ id: "switcher", name: "Switcher", model: "mock/mock-model-2:high" }, agentDir);
		const again = await host.createSession({ botId: "switcher" });
		expect(again.sessionId).toBe(sessionId);
		expect(live?.agentSession.model?.id).toBe("mock-model-2");
		expect(String(live?.agentSession.thinkingLevel)).toBe("high");
		const store = botRows();
		expect(store.load(sessionId)?.header.model).toBe("mock/mock-model-2:high");

		// Level-only change applies the same way.
		writeBot({ id: "switcher", name: "Switcher", model: "mock/mock-model-2:low" }, agentDir);
		await host.createSession({ botId: "switcher" });
		expect(live?.agentSession.model?.id).toBe("mock-model-2");
		expect(String(live?.agentSession.thinkingLevel)).toBe("low");
	});

	it("keeps the caller's model when the bot names none", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "marvin", name: "Marvin", model: "" }, agentDir);
		// An empty string is "no model", so it must not shadow the caller's.
		const { sessionId } = await host.createSession({ botId: "marvin", modelPattern: "mock/mock-model" });
		expect(sessionId).toBeTruthy();
	});

	it("treats an empty bot preset as absent and keeps the caller's", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "eddie", name: "Eddie", preset: "" }, agentDir);

		const { sessionId } = await host.createSession({
			botId: "eddie",
			agentPreset: "work",
			modelPattern: "mock/mock-model",
		});
		expect(host.get(sessionId)?.agentPreset).toBe("work");
	});

	it("accepts an explicit workspace that already exists, creating nothing", async () => {
		const { host, agentDir } = await hostForTest();
		const parent = fs.mkdtempSync(path.join(os.tmpdir(), "bot-workspace-"));
		cleanups.push(() => fs.rmSync(parent, { recursive: true, force: true }));
		const workspace = path.join(parent, "notes");
		fs.mkdirSync(workspace);
		const before = fs.readdirSync(parent).sort();
		writeBot({ id: "arwen", name: "Arwen", workspace }, agentDir);

		const { sessionId } = await host.createSession({ botId: "arwen", modelPattern: "mock/mock-model" });
		expect(host.get(sessionId)?.cwd).toBe(workspace);
		// Nothing new beside it, and nothing materialized inside it.
		expect(fs.readdirSync(parent).sort()).toEqual(before);
		expect(fs.readdirSync(workspace)).toHaveLength(0);
	});

	it("refuses a workspace the user named but never created", async () => {
		const { host, agentDir } = await hostForTest();
		// Outside the agent dir: a path inside it is refused for a different
		// reason (agent data), which would mask the missing-folder contract.
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "bot-workspace-"));
		cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
		const missing = path.join(root, "notes");
		writeBot({ id: "zaphod", name: "Zaphod", workspace: missing }, agentDir);

		await expect(host.createSession({ botId: "zaphod", modelPattern: "mock/mock-model" })).rejects.toThrow(
			`The bot workspace ${missing} does not exist`,
		);
		expect(fs.existsSync(missing)).toBe(false);
		expect([...host.sessions()]).toHaveLength(0);
	});
});

describe("bot session delete", () => {
	it("finds the bot's session by owner and tears it down through the host", async () => {
		const { host, agentDir } = await hostForTest();
		// A fresh id: the per-process journal store outlives each test, and a
		// reused bot id would resolve the previous test's persisted session.
		writeBot({ id: "slartibartfast", name: "Slartibartfast" }, agentDir);
		const { sessionId } = await host.createSession({
			botId: "slartibartfast",
			modelPattern: "mock/mock-model",
		});
		const workspace = botWorkspaceDir("slartibartfast", agentDir);
		expect(fs.existsSync(workspace)).toBe(true);

		// `bot.delete` relies on this lookup: it is the one owner of "which
		// session belongs to this bot", and the service passes its answer to
		// deleteSession instead of re-deriving the rule.
		expect(host.findBotSession("slartibartfast")).toBe(sessionId);
		expect(host.findBotSession("trillian")).toBeNull();

		await host.deleteSession(sessionId);
		expect(host.get(sessionId)).toBeUndefined();
		expect(host.findBotSession("slartibartfast")).toBeNull();
		// The workspace outlives the session: deleting a bot's conversation must
		// not delete the folder its files were kept in.
		expect(fs.existsSync(workspace)).toBe(true);
	});

	it("repairs a dangling current-session pointer on create (#W419)", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "dangler-419", name: "Dangler" }, agentDir);
		// The pointer names a session that no longer exists (its store row
		// was ghost-pruned or the session was deleted): entry must mint
		// once and REPAIR the pointer, not leave it dangling forever.
		setBotCurrentPart("dangler-419", null, "ghost-session-419", agentDir);
		expect(readBot("dangler-419", agentDir)?.currentSessionId).toBe("ghost-session-419");

		const { sessionId } = await host.createSession({ botId: "dangler-419", modelPattern: "mock/mock-model" });
		expect(sessionId).not.toBe("ghost-session-419");
		expect(readBot("dangler-419", agentDir)?.currentSessionId).toBe(sessionId);

		// Second entry reuses the repaired conversation instead of minting again.
		const again = await host.createSession({ botId: "dangler-419" });
		expect(again.sessionId).toBe(sessionId);
	});
});

describe("bot delete scrubs group references", () => {
	it("clears the deleted bot from goal, goalRun, and the task board (#W258 G1)", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "victim-258", name: "Victim" }, agentDir);
		writeBot({ id: "survivor-258", name: "Survivor" }, agentDir);
		writeGroup(
			{
				id: "group-258",
				name: "G",
				memberIds: ["victim-258", "survivor-258"],
				goal: { objective: "ship", status: "active", byBotId: "victim-258", updatedAt: 1 },
				goalRun: {
					status: "working",
					coordinatorBotId: "victim-258",
					objective: "ship",
					turnCount: 2,
					maxTurns: 20,
					updatedAt: 1,
				},
				tasks: [
					{ id: "t-doing", title: "doing", botId: "victim-258", status: "doing", createdAt: 1, updatedAt: 1 },
					{ id: "t-open", title: "open", botId: "victim-258", status: "open", createdAt: 1, updatedAt: 1 },
					{ id: "t-done", title: "done", botId: "victim-258", status: "done", createdAt: 1, updatedAt: 1 },
					{
						id: "t-mine",
						title: "mine",
						botId: "survivor-258",
						byBotId: "victim-258",
						status: "open",
						createdAt: 1,
						updatedAt: 1,
					},
					{ id: "t-kept", title: "kept", botId: "survivor-258", status: "done", createdAt: 1, updatedAt: 1 },
				],
				todos: [{ id: "todo-1", text: "x", done: true, createdAt: 1 }],
			},
			agentDir,
		);

		await host.deleteBotEverywhere("victim-258");

		const group = readGroup("group-258", agentDir);
		expect(group?.memberIds).toEqual(["survivor-258"]);
		expect(group?.goal?.byBotId).toBeUndefined();
		// Coordinator passes to the surviving admin/first member; run keeps working.
		expect(group?.goalRun?.coordinatorBotId).toBe("survivor-258");
		expect(group?.goalRun?.status).toBe("working");
		// doing → open + unassigned; open keeps the row unassigned; done-owned
		// rows leave the board; creator refs clear on kept rows.
		expect(group?.tasks?.map(task => task.id)).toEqual(["t-doing", "t-open", "t-mine", "t-kept"]);
		const doing = group?.tasks?.find(task => task.id === "t-doing");
		expect(doing?.botId).toBeUndefined();
		expect(doing?.status).toBe("open");
		expect(group?.tasks?.find(task => task.id === "t-mine")?.byBotId).toBeUndefined();
		expect(readBot("victim-258", agentDir)).toBeNull();
	});
});

describe("bot delete keeps a DM room for its survivor (#W260)", () => {
	it("deleting one side of a DM pair keeps the room and its timeline session", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "dmdead260", name: "Dead" }, agentDir);
		writeBot({ id: "dmlive260", name: "Live" }, agentDir);
		writeGroup(
			{
				id: "dm-dmdead260-dmlive260",
				name: "我 ↔ Live",
				dm: true,
				memberIds: ["dmdead260", "dmlive260"],
			},
			agentDir,
		);
		const { sessionId } = await host.createSession({
			groupId: "dm-dmdead260-dmlive260",
			modelPattern: "mock/mock-model",
		});

		await host.deleteBotEverywhere("dmdead260");

		// The room and its shared timeline session survive for the survivor:
		// only the deleted bot is摘除 from the member list.
		const group = readGroup("dm-dmdead260-dmlive260", agentDir);
		expect(group?.memberIds).toEqual(["dmlive260"]);
		expect(group?.dm).toBe(true);
		expect(host.findGroupSession("dm-dmdead260-dmlive260")).toBe(sessionId);
		expect(host.get(sessionId)).toBeDefined();
		expect(readBot("dmdead260", agentDir)).toBeNull();
	}, 30000);
});

describe("group delete whole footprint (#W270)", () => {
	it("deletes every part session, disables routines into them, notifies, and removes the record", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "grpdel-a270", name: "A" }, agentDir);
		writeBot({ id: "grpdel-b270", name: "B" }, agentDir);
		writeGroup({ id: "grpdel-room270", name: "Room270", memberIds: ["grpdel-a270", "grpdel-b270"] }, agentDir);
		const first = await host.createSession({ groupId: "grpdel-room270", modelPattern: "mock/mock-model" });
		const part = await host.startNewGroupPart("grpdel-room270", "manual");
		expect(part.ok).toBe(true);
		if (!part.ok) throw new Error("group part did not start");
		const disabledCalls: string[][] = [];
		host.setGroupRoutineDisabler(sessionIds => {
			disabledCalls.push([...sessionIds]);
			return 0;
		});
		let notified = 0;
		host.setOnBotsChanged(() => {
			notified += 1;
		});

		await host.deleteGroupEverywhere("grpdel-room270");

		expect(readGroup("grpdel-room270", agentDir)).toBeNull();
		// BOTH the archived part and the current part sessions are gone —
		// the singular finder alone would orphan the archived part.
		expect(host.get(first.sessionId)).toBeUndefined();
		expect(host.get(part.sessionId)).toBeUndefined();
		expect(host.findGroupSession("grpdel-room270")).toBeNull();
		expect(new Set(disabledCalls.flat())).toEqual(new Set([first.sessionId, part.sessionId]));
		expect(notified).toBe(1);
	}, 30000);
});

describe("bot session resume", () => {
	it("keeps the bot persona on the prompt after a fresh host reactivates the session", async () => {
		const { host, agentDir } = await hostForTest();
		// A fresh id: the per-process journal store outlives each test.
		writeBot({ id: "persona-resume", name: "Resumer" }, agentDir);
		const dir = path.join(botsDir(agentDir), "persona-resume");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "SOUL.md"), "Dry and precise unique marker 7f3c.");

		const { sessionId } = await host.createSession({
			botId: "persona-resume",
			modelPattern: "mock/mock-model",
		});
		const created = host.get(sessionId)?.agentSession.systemPrompt.join("\n") ?? "";
		expect(created).toContain("Dry and precise unique marker 7f3c.");

		const restarted = new DaemonSessionHost();
		cleanups.push(() => restarted.dispose());
		const live = await restarted.activate(sessionId);
		expect(live.agentSession.systemPrompt.join("\n")).toContain("Dry and precise unique marker 7f3c.");
	});
});

describe("a bot cannot be forked", () => {
	it("recognises the lane from either marker the header can carry", () => {
		// `session.forkAt` copies the parent header verbatim, so a bot's owner
		// marking would ride onto a second session — and `findBotSession` keys on
		// that marking alone. The guard reads both spellings, because a header
		// may carry the lane as `kind` or (older rows) only as the owner.
		expect(isBotHeader({ kind: "bot" })).toBe(true);
		expect(isBotHeader({ owner: { kind: "bot", id: "marvin" } })).toBe(true);
		expect(isBotHeader({ kind: "coding", owner: { kind: "project", id: "/w" } })).toBe(false);
		expect(isBotHeader({})).toBe(false);
	});
});

describe("bot lane policy", () => {
	/** A plain (workbench) session to compare a bot session against. */
	async function workbench(host: DaemonHost, cwd: string) {
		const { sessionId } = await host.createSession({ cwd, modelPattern: "mock/mock-model" });
		const live = host.get(sessionId);
		if (!live) throw new Error("workbench session did not boot");
		return live;
	}

	it("keeps the advisor off and cannot be switched on, while the workbench keeps it", async () => {
		const { host, agentDir } = await hostForTest();
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lane-workbench-"));
		cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
		writeBot({ id: "advisorless", name: "Advisorless" }, agentDir);
		// The global setting is ON before either session boots: the lane must
		// overrule it rather than merely inherit a default. Config is read from
		// the isolated agent dir, so a workbench session sees the same true.
		fs.writeFileSync(path.join(agentDir, "config.yml"), "advisor:\n  enabled: true\n");

		const bot = host.get(
			(await host.createSession({ botId: "advisorless", modelPattern: "mock/mock-model" })).sessionId,
		);
		if (!bot) throw new Error("bot session did not boot");
		expect(bot.agentSession.settings.get("advisor.enabled")).toBe(false);
		expect(bot.agentSession.isAdvisorEnabled()).toBe(false);
		// The RPC path and `/advisor on` both funnel here: the lock answers false
		// and leaves the runtime off rather than starting it.
		expect(bot.agentSession.setAdvisorEnabled(true)).toBe(false);
		expect(bot.agentSession.isAdvisorEnabled()).toBe(false);
		expect(bot.agentSession.isAdvisorActive()).toBe(false);

		const bench = await workbench(host, root);
		expect(bench.agentSession.settings.get("advisor.enabled")).toBe(true);
		expect(bench.agentSession.isAdvisorEnabled()).toBe(true);
	}, 30000);

	it("strips the coding-only tools and keeps the bot's own surface", async () => {
		const { host, agentDir } = await hostForTest();
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lane-tools-"));
		cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
		writeBot({ id: "stripped", name: "Stripped" }, agentDir);

		const bot =
			host.get((await host.createSession({ botId: "stripped", modelPattern: "mock/mock-model" })).sessionId) ??
			(() => {
				throw new Error("bot session did not boot");
			})();
		const botTools = new Set(bot.agentSession.getEnabledToolNames());
		for (const name of ["goal", "task"]) {
			expect(botTools.has(name)).toBe(false);
		}
		// The workbench peer verbs describe subagents inside this conversation;
		// a bot spawns none, and their empty roster read as "no teammates" when
		// a bot asked about its team. The bot's own peer surface replaces them.
		for (const name of ["send_message", "list_agents", "check_inbox"]) {
			expect(botTools.has(name)).toBe(false);
		}
		// Identity and everyday working tools are NOT part of the denylist: a bot
		// edits its files, remembers its person, runs scheduled work — and asks
		// its person through the same questionnaire card the workbench renders.
		for (const name of [
			"read",
			"write",
			"edit",
			"ask",
			"manage_bot_profile",
			"message_bot",
			"list_bots",
			"create_bot",
			"create_group",
			"update_group",
			"delete_bot",
			"delete_group",
			"leave_group",
			"list_bot_templates",
			"post_to_group",
			"list_bot_models",
			"update_bot",
			"delegate_bot",
			"check_work",
			"cancel_work",
			"ask_delegator",
			"knowledge",
			"todo",
		]) {
			expect(botTools.has(name)).toBe(true);
		}

		const bench = await workbench(host, root);
		const benchTools = new Set(bench.agentSession.getEnabledToolNames());
		for (const name of ["ask", "task"]) {
			expect(benchTools.has(name)).toBe(true);
		}
	}, 30000);

	it("the lane denylist applies at every code-mode tier (W349: tier is call shape only)", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "codemode", name: "Codemode", codeMode: "hybrid" }, agentDir);
		writeBot({ id: "codeonly", name: "CodeOnly", codeMode: "code-only" }, agentDir);
		writeBot({ id: "plain", name: "Plain" }, agentDir);

		const bootTools = async (id: string) => {
			const live =
				host.get((await host.createSession({ botId: id, modelPattern: "mock/mock-model" })).sessionId) ??
				(() => {
					throw new Error(`${id} session did not boot`);
				})();
			return new Set(live.agentSession.getEnabledToolNames());
		};

		for (const id of ["codemode", "codeonly", "plain"]) {
			const tools = await bootTools(id);
			for (const name of ["task", "send_message", "list_agents", "check_inbox"]) {
				expect(tools.has(name)).toBe(false);
			}
			expect(tools.has("delegate_bot")).toBe(true);
		}
		// Call-shape tier still assembles run_code for non-off tiers.
		expect((await bootTools("codeonly")).has("run_code")).toBe(true);
	}, 30000);

	it("wiring: every tier hides workbench slash commands in the bot prompt (W349)", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "prompt-off", name: "PromptOff" }, agentDir);
		writeBot({ id: "prompt-hybrid", name: "PromptHybrid", codeMode: "hybrid" }, agentDir);
		writeBot({ id: "prompt-codeonly", name: "PromptCodeOnly", codeMode: "code-only" }, agentDir);

		const bootPrompt = async (id: string) => {
			const live =
				host.get((await host.createSession({ botId: id, modelPattern: "mock/mock-model" })).sessionId) ??
				(() => {
					throw new Error(`${id} session did not boot`);
				})();
			return live.agentSession.systemPrompt.join("\n");
		};

		const offPrompt = await bootPrompt("prompt-off");
		expect(offPrompt).not.toContain("`/goal`");
		expect(offPrompt).not.toContain("`/vibe`");
		expect(offPrompt).not.toContain("`/tan`");
		expect(offPrompt).toContain("`/plan`");

		// Every tier: lane policy is unconditional (W349) — no tier
		// surfaces the workbench commands.
		const hybridPrompt = await bootPrompt("prompt-hybrid");
		expect(hybridPrompt).not.toContain("`/goal`");
		expect(hybridPrompt).toContain("代码模式（hybrid）");

		const codeOnlyPrompt = await bootPrompt("prompt-codeonly");
		expect(codeOnlyPrompt).not.toContain("`/goal`");
		expect(codeOnlyPrompt).not.toContain("`/vibe`");
		expect(codeOnlyPrompt).not.toContain("`/tan`");

		// Workbench comparison: ordinary session keeps the full list.
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lane-workbench-prompt-"));
		cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
		const bench = await workbench(host, root);
		expect(bench.agentSession.systemPrompt.join("\n")).toContain("`/goal`");
	}, 30000);

	it("gives a bot identity memory and keeps it on after a fresh host resume", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "remembering", name: "Remembering" }, agentDir);
		const { sessionId } = await host.createSession({ botId: "remembering", modelPattern: "mock/mock-model" });
		const created = host.get(sessionId);
		if (!created) throw new Error("bot session did not boot");

		// A bot without a configured backend gets the local identity bank; the
		// memory scope is already the bot's, so the two agree about whose memory
		// this is. The lane forces the MuseMem file store (W0c546b27), whose
		// memory tools are `learn` (+ `manage_skill` via autolearn) — `retain`,
		// `recall`, `reflect` and `memory_edit` exist only for the
		// hindsight/mnemopi backends and are deliberately absent here.
		expect(created.agentSession.settings.get("memory.backend")).toBe("musemem");
		expect(created.agentSession.getMemoryScope()).toBe("bot:remembering");
		const tools = new Set(created.agentSession.getEnabledToolNames());
		expect(tools.has("learn")).toBe(true);
		expect(tools.has("manage_skill")).toBe(true);
		expect(tools.has("retain")).toBe(false);
		expect(tools.has("recall")).toBe(false);
		expect(tools.has("reflect")).toBe(false);
		expect(tools.has("memory_edit")).toBe(false);
		expect(created.agentSession.settings.get("autolearn.enabled")).toBe(true);

		// The armed tool really writes identity memory: `learn` lands the lesson
		// in the bot's own scope root, not the bot workspace's project store.
		const learn = created.agentSession.getToolByName("learn");
		if (!learn) throw new Error("learn tool is not registered");
		const learned = await learn.execute("learn-call-1", {
			memory: "Remember that the user prefers concise status updates.",
		});
		expect(learned.isError === true).toBe(false);
		const { getMemoryRoot } = await import("../memories");
		const { memoryDirectoryFor } = await import("../memory-backend/memory-directory");
		const botMemoryRoot = getMemoryRoot(agentDir, memoryDirectoryFor(created.cwd, "bot:remembering"));
		const botLearned = path.join(botMemoryRoot, "learned.md");
		expect(await Bun.file(botLearned).exists()).toBe(true);
		expect(await Bun.file(botLearned).text()).toContain("concise status updates");
		expect(await Bun.file(path.join(getMemoryRoot(agentDir, created.cwd), "learned.md")).exists()).toBe(false);

		// Resume builds a fresh AgentSession from the persisted owner; the lane's
		// rules have to be re-applied there too.
		const restarted = new DaemonSessionHost();
		cleanups.push(() => restarted.dispose());
		const resumed = await restarted.activate(sessionId);
		expect(resumed.agentSession.settings.get("memory.backend")).toBe("musemem");
		expect(resumed.agentSession.getMemoryScope()).toBe("bot:remembering");
		expect(resumed.agentSession.isAdvisorEnabled()).toBe(false);
		const resumedTools = new Set(resumed.agentSession.getEnabledToolNames());
		expect(resumedTools.has("learn")).toBe(true);
		expect(resumedTools.has("retain")).toBe(false);
		expect(resumedTools.has("recall")).toBe(false);
		expect(resumedTools.has("task")).toBe(false);
		// The identity memory survives the fresh host: the lesson is still in the
		// bot's own store (and not in the workspace's project memory).
		expect(await Bun.file(botLearned).text()).toContain("concise status updates");
		expect(await Bun.file(path.join(getMemoryRoot(agentDir, created.cwd), "learned.md")).exists()).toBe(false);
	}, 30000);
});
