import { afterAll, afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentDir, pathIsWithin } from "@musepi/pi-utils";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../../test/helpers/isolate-agent-dir";
import type { DaemonSessionHost as DaemonHost } from "../daemon/session-host";
import { ViewStore, viewStorePath } from "../daemon/view-store";
import { botWorkspaceDir, writeBot } from "./store";

// session-host freezes JOURNAL_DIR/SOCKET_DIR at import, so the daemon dir has
// to be isolated before it loads. The package bunfig preload, dev-smoke
// (<repo>/.tmp/musepi-smoke-*/daemon) and CI all provide one; a bare repo-root
// `bun test` provides none, so create one here rather than falling back to the
// shared %TEMP%/musepi-daemon — the running daemon's own store, where a
// leftover bot row would make createSession return a dead session.
// An inherited dir is accepted only when it is a throwaway (under os.tmpdir()
// or the repo's .tmp/); the shared daemon dir is refused even though it sits
// under os.tmpdir(). `||` matches session-host: an empty value means unset.
const previousDaemonDir = process.env.MUSEPI_DAEMON_DIR || undefined;
if (previousDaemonDir !== undefined) {
	const throwawayRoots = [os.tmpdir(), path.resolve(import.meta.dir, "../../../..", ".tmp")];
	const sharedDaemonDir = path.resolve(path.join(os.tmpdir(), "musepi-daemon"));
	const isThrowaway = throwawayRoots.some(root => pathIsWithin(root, previousDaemonDir));
	if (!isThrowaway || path.resolve(previousDaemonDir) === sharedDaemonDir) {
		throw new Error(
			`MUSEPI_DAEMON_DIR is ${previousDaemonDir}, not a throwaway test dir; refusing to run bot session tests against it.`,
		);
	}
}
const ownDaemonDir =
	previousDaemonDir === undefined ? fs.mkdtempSync(path.join(os.tmpdir(), "bot-session-daemon-")) : undefined;
const daemonDir = ownDaemonDir ?? previousDaemonDir!;
process.env.MUSEPI_DAEMON_DIR = daemonDir;
const { DaemonSessionHost, JOURNAL_DIR } = await import("../daemon/session-host");

if (ownDaemonDir) {
	// session-host has frozen JOURNAL_DIR to this dir, so later suites in the
	// same Bun process still need it to exist; reclaim it at exit rather than in
	// afterAll, where deleting it would hand them a dead path.
	process.on("exit", () => {
		try {
			fs.rmSync(ownDaemonDir, { recursive: true, force: true });
		} catch {
			// Windows may still hold SQLite/socket handles; the OS temp cleaner
			// reclaims the rest.
		}
	});
}

afterAll(() => {
	// Hand the process env back exactly as we found it: a later suite must not
	// inherit a path this file owns.
	if (previousDaemonDir === undefined) delete process.env.MUSEPI_DAEMON_DIR;
	else process.env.MUSEPI_DAEMON_DIR = previousDaemonDir;
});

/** Same shape as `test/daemon/session-write-paths.test.ts` — a create needs a resolvable model. */
const MODELS_YML = `providers:
  mock:
    baseUrl: http://127.0.0.1
    apiKey: test-key
    api: openai-completions
    models:
      - id: mock-model
        name: Mock Model
        reasoning: false
        input: [text]
        supportsTools: true
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
        contextWindow: 128000
        maxTokens: 4096
`;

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
