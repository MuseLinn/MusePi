import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "../../test/helpers/isolate-agent-dir";
import { DaemonSessionHost, JOURNAL_DIR } from "../daemon/session-host";
import { ViewStore, viewStorePath } from "../daemon/view-store";
import { botWorkspaceDir, writeBot } from "./store";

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

async function hostForTest(): Promise<{ host: DaemonSessionHost; agentDir: string }> {
	const agentDir = await isolateAgentDirForTest("bot-session-");
	await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);
	const host = new DaemonSessionHost();
	cleanups.push(async () => {
		host.dispose();
		await restoreAgentDirForTest(agentDir);
	});
	return { host, agentDir };
}

describe("bot session create", () => {
	it("returns the bot's one session, with the lane persisted in header and row", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);

		const first = await host.createSession({ botId: "marvin", modelPattern: "mock/mock-model" });
		const second = await host.createSession({ botId: "marvin" });
		expect(second.sessionId).toBe(first.sessionId);

		// No cwd given: the bot works in its own folder, created for the default path.
		const workspace = botWorkspaceDir("marvin", agentDir);
		expect(fs.existsSync(workspace)).toBe(true);
		expect(host.get(first.sessionId)?.cwd).toBe(workspace);

		// The create path's persistHeaderPatch must land the lane in the stored
		// HEADER as well as the column; a later streaming persist replays a
		// header without kind/owner and re-injects them from the column.
		const store = new ViewStore(viewStorePath(JOURNAL_DIR));
		cleanups.push(() => store.close());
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
		expect([...host.sessions()].length).toBe(0);
		expect(fs.existsSync(botWorkspaceDir("trillian", agentDir))).toBe(false);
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
			`Bot workspace does not exist: ${missing}`,
		);
		expect(fs.existsSync(missing)).toBe(false);
		expect([...host.sessions()].length).toBe(0);
	});
});
