/**
 * A bot lane must survive the trip to the workspace directory, not only to
 * `session.list`: the mobile and web clients never call `session.list` — they
 * render the host-pushed `{ t: "workspace", sessions }` cards, so the lane
 * has to arrive on `WorkspaceSessionInfo` or it is invisible on every client
 * that matters.
 *
 * `workspaceKindOf` is unit-tested next to its source; this file proves the
 * producer actually feeds it real rows, and that a client which never saw a
 * kind still gets `coding`.
 */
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
import { writeBot } from "../bots/store";
import type { DaemonSessionHost as DaemonHost } from "./session-host";

// session-host freezes JOURNAL_DIR at import, so the daemon dir is isolated
// before it loads (same shape as bots/bot-session.test.ts).
const previousDaemonDir = process.env.MUSEPI_DAEMON_DIR || undefined;
if (previousDaemonDir !== undefined) {
	const throwawayRoots = [os.tmpdir(), path.resolve(import.meta.dir, "../../../..", ".tmp")];
	const sharedDaemonDir = path.resolve(path.join(os.tmpdir(), "musepi-daemon"));
	const isThrowaway = throwawayRoots.some(root => pathIsWithin(root, previousDaemonDir));
	if (!isThrowaway || path.resolve(previousDaemonDir) === sharedDaemonDir) {
		throw new Error(
			`MUSEPI_DAEMON_DIR is ${previousDaemonDir}, not a throwaway test dir; refusing to run workspace card tests against it.`,
		);
	}
}
const ownDaemonDir =
	previousDaemonDir === undefined ? fs.mkdtempSync(path.join(os.tmpdir(), "workspace-kind-daemon-")) : undefined;
const daemonDir = ownDaemonDir ?? previousDaemonDir!;
process.env.MUSEPI_DAEMON_DIR = daemonDir;
const { DaemonSessionHost, JOURNAL_DIR } = await import("./session-host");

if (ownDaemonDir) {
	process.on("exit", () => {
		try {
			fs.rmSync(ownDaemonDir, { recursive: true, force: true });
		} catch {
			// Windows may still hold SQLite/socket handles.
		}
	});
}

afterAll(() => {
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

async function hostForTest(): Promise<{ host: DaemonHost; agentDir: string; cwd: string }> {
	if (!pathIsWithin(daemonDir, JOURNAL_DIR)) {
		throw new Error(
			`session-host froze JOURNAL_DIR at ${JOURNAL_DIR}, outside the isolated daemon dir ${daemonDir}. Run this suite from packages/coding-agent (its bunfig preload) or with MUSEPI_DAEMON_DIR set.`,
		);
	}
	const configRoot = await isolateConfigRootForTest("workspace-kind-config-");
	const agentDir = await isolateAgentDirForTest("workspace-kind-agent-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	expect(getAgentDir()).toBe(agentDir);
	await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);
	const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), "workspace-kind-cwd-"));
	cleanups.push(() => fs.promises.rm(cwd, { recursive: true, force: true }));
	// The bot create resolves its own workspace from the agent dir; the cwd only
	// anchors a plain session.
	const host = new DaemonSessionHost({ cwd });
	cleanups.push(() => host.dispose());
	return { host, agentDir, cwd };
}

describe("workspace cards carry the lane", () => {
	it("projects a bot session's kind and owner onto its card", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);
		const bot = await host.createSession({ botId: "marvin", modelPattern: "mock/mock-model" });
		const plain = await host.createSession({ modelPattern: "mock/mock-model" });

		const cards = await host.listWorkspaceSessions();
		expect(cards.find(c => c.id === bot.sessionId)).toMatchObject({
			kind: "bot",
			owner: { kind: "bot", id: "marvin" },
		});
		// A plain session records no owner row, so the card must leave `owner`
		// absent (not null) — the client's fallback is "missing → project by cwd".
		// On the wire that absence is literal (JSON drops undefined); in memory
		// the spread leaves the key present with `undefined`, which every read
		// path treats the same way.
		const plainCard = cards.find(c => c.id === plain.sessionId)!;
		expect(plainCard.kind).toBe("coding");
		expect(plainCard.owner).toBeUndefined();
	}, 30000);

	it("survives JSON, the way the guest actually receives it", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "connie", name: "Connie" }, agentDir);
		const bot = await host.createSession({ botId: "connie", modelPattern: "mock/mock-model" });
		await host.createSession({ modelPattern: "mock/mock-model" });

		const cards = JSON.parse(JSON.stringify(await host.listWorkspaceSessions())) as Array<{
			id: string;
			kind?: string;
			owner?: { kind: string; id: string };
		}>;
		expect(cards.find(c => c.id === bot.sessionId)).toMatchObject({
			kind: "bot",
			owner: { kind: "bot", id: "connie" },
		});
		// The legacy row keeps two absent keys rather than two nulls, so an older
		// host and a newer one differ only by the fields' presence.
		const legacy = cards.find(c => c.id !== bot.sessionId)!;
		expect(Object.hasOwn(legacy, "owner")).toBe(false);
	}, 30000);
});
