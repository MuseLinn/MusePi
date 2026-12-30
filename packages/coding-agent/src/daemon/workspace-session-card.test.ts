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
import { writeBot } from "../bots/store";
import { writeGroup } from "../groups/store";
import type { DaemonSessionHost as DaemonHost } from "./session-host";

// session-host freezes JOURNAL_DIR at import, so the daemon dir is settled
// before the dynamic import below. The helper shares one dir across the
// process; `hostForTest` re-asserts that session-host actually froze to it.
const daemon = isolateDaemonDirForTest("workspace-kind-daemon-", import.meta.dir, "workspace card tests");
const { DaemonSessionHost, JOURNAL_DIR } = await import("./session-host");
const { daemonDir } = daemon;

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
		// Bot ids are unique to this suite on purpose: every `it` here and every
		// sibling daemon suite shares one view store, and `createSession` returns
		// the bot's ONE continuous session. Reusing an id another file already
		// persisted would adopt that row and hand back a session this test never
		// created.
		writeBot({ id: "sully", name: "Sully" }, agentDir);
		const bot = await host.createSession({ botId: "sully", modelPattern: "mock/mock-model" });
		const plain = await host.createSession({ modelPattern: "mock/mock-model" });

		const cards = await host.listWorkspaceSessions();
		expect(cards.find(c => c.id === bot.sessionId)).toMatchObject({
			kind: "bot",
			owner: { kind: "bot", id: "sully" },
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

	it("survives JSON, the way the peer actually receives it", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "boo", name: "Boo" }, agentDir);
		const bot = await host.createSession({ botId: "boo", modelPattern: "mock/mock-model" });
		const plain = await host.createSession({ modelPattern: "mock/mock-model" });

		const cards = JSON.parse(JSON.stringify(await host.listWorkspaceSessions())) as Array<{
			id: string;
			kind?: string;
			owner?: { kind: string; id: string };
		}>;
		expect(cards.find(c => c.id === bot.sessionId)).toMatchObject({
			kind: "bot",
			owner: { kind: "bot", id: "boo" },
		});
		// The legacy row keeps two absent keys rather than two nulls, so an older
		// host and a newer one differ only by the fields' presence. Assert on the
		// id this test created: every `it` shares one view store, so selecting by
		// exclusion could land on a row an earlier case left behind.
		const legacy = cards.find(c => c.id === plain.sessionId)!;
		expect(Object.hasOwn(legacy, "owner")).toBe(false);
	}, 30000);

	it("marks a direct room's card dm and a plain group's absent", async () => {
		const { host, agentDir } = await hostForTest();
		writeBot({ id: "kim", name: "Kim" }, agentDir);
		writeBot({ id: "lee", name: "Lee" }, agentDir);
		writeGroup({ id: "dm-kim-lee", name: "Kim ↔ Lee", memberIds: ["kim", "lee"], dm: true }, agentDir);
		writeGroup({ id: "trio-room", name: "Trio", memberIds: ["kim", "lee", "sully"] }, agentDir);
		const dm = await host.createSession({ groupId: "dm-kim-lee", modelPattern: "mock/mock-model" });
		const plain = await host.createSession({ groupId: "trio-room", modelPattern: "mock/mock-model" });

		const cards = JSON.parse(JSON.stringify(await host.listWorkspaceSessions())) as Array<{
			id: string;
			kind?: string;
			dm?: boolean;
		}>;
		expect(cards.find(c => c.id === dm.sessionId)).toMatchObject({ kind: "group", dm: true });
		expect(
			Object.hasOwn(
				cards.find(c => c.id === plain.sessionId)!,
				"dm",
			),
		).toBe(false);
	}, 30000);
});
