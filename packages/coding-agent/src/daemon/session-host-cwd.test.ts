import { afterEach, describe, expect, it } from "bun:test";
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
import { botWorkspaceDir, writeBot } from "../bots/store";
import { AppendJournal } from "./journal";
import type { DaemonSessionHost as DaemonHost } from "./session-host";
import { ViewStore, viewStorePath } from "./view-store";

const daemon = isolateDaemonDirForTest("session-host-cwd-daemon-", import.meta.dir, "session host cwd recovery tests");
const { DaemonSessionHost, JOURNAL_DIR } = await import("./session-host");
const { daemonDir } = daemon;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function hostForTest(): Promise<{ host: DaemonHost; agentDir: string }> {
	if (!pathIsWithin(daemonDir, JOURNAL_DIR)) {
		throw new Error(`session-host froze JOURNAL_DIR at ${JOURNAL_DIR}, outside isolated ${daemonDir}`);
	}
	const configRoot = await isolateConfigRootForTest("session-host-cwd-config-");
	const agentDir = await isolateAgentDirForTest("session-host-cwd-agent-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	expect(getAgentDir()).toBe(agentDir);
	await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);
	const host = new DaemonSessionHost();
	cleanups.push(() => host.dispose());
	return { host, agentDir };
}

function openStore(): ViewStore {
	const store = new ViewStore(viewStorePath(JOURNAL_DIR));
	cleanups.push(() => store.close());
	return store;
}

describe("DaemonSessionHost history snapshot cwd recovery", () => {
	it("recovers bot default workspace cwd when persisted snapshot and row lose cwd", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "xiaozi", name: "Xiaozi" }, agentDir);
		const created = await host.createSession({ botId: "xiaozi", modelPattern: "mock/mock-model" });
		const expectedWorkspace = botWorkspaceDir("xiaozi", agentDir);

		// Dispose live session so snapshot() takes the history paths.
		await host.dispose();

		const store = openStore();
		const persisted = store.load(created.sessionId)!;
		persisted.header = { ...persisted.header, cwd: "" };
		persisted.state = { ...persisted.state, cwd: "" };
		if (persisted.entries.length === 0) {
			persisted.entries = [
				{
					type: "message",
					id: "user-1",
					parentId: null,
					timestamp: new Date().toISOString(),
					message: { role: "user", timestamp: Date.now(), content: [{ type: "text", text: "hi" }] },
				} as never,
			];
		}
		store.upsert(created.sessionId, persisted, null, { force: true });

		const historyHost = new DaemonSessionHost();
		cleanups.push(() => historyHost.dispose());

		const fullSnap = (await historyHost.snapshot(created.sessionId)) as {
			header: { cwd?: string };
			state: { cwd?: string };
		};
		expect(fullSnap.header.cwd).toBe(expectedWorkspace);
		expect(fullSnap.state.cwd).toBe(expectedWorkspace);

		const tailSnap = (await historyHost.snapshot(created.sessionId, { tailEntries: 10 })) as {
			header: { cwd?: string };
			state: { cwd?: string };
		};
		expect(tailSnap.header.cwd).toBe(expectedWorkspace);
		expect(tailSnap.state.cwd).toBe(expectedWorkspace);
	}, 30_000);

	it("recovers bot workspace cwd during journal replay fallback", async () => {
		const { host, agentDir } = await hostForTest();
		const botId = "replay-bot";
		const sessionId = "replay-bot-session-1";
		const expectedWorkspace = botWorkspaceDir(botId, agentDir);
		writeBot({ id: botId, name: "ReplayBot", currentSessionId: sessionId }, agentDir);

		const journal = new AppendJournal(JOURNAL_DIR, sessionId);
		await journal.open();
		journal.append({
			type: "message_end",
			message: { role: "user", timestamp: 1000, content: [{ type: "text", text: "hello" }] },
		});
		await journal.flush();
		await journal.close();

		const snap = (await host.snapshot(sessionId)) as {
			header: { cwd?: string };
			state: { cwd?: string };
		};
		expect(snap.header.cwd).toBe(expectedWorkspace);
		expect(snap.state.cwd).toBe(expectedWorkspace);
	});
});
