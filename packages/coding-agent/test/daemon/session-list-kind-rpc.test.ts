/**
 * `session.create` / `session.list` must tell the truth about the lane, and a
 * bot's identity directory must never leak into the project catalog.
 *
 * - `session.create {botId}` forwards the id and returns one continuous session
 *   per bot.
 * - `session.list` reports `kind: "bot"` and owner `{kind:"bot",id}`, while a
 *   plain session stays `coding` with its cwd as the project owner.
 * - the same row carries `agentRole: {id:"bot", name}` (the name read
 *   daemon-side, refreshed after the short listing cache expires), and a plain
 *   row carries `{id:"coder"}`. A row whose owner id cannot be read still
 *   lists, with the lane and no name.
 * - `workspace.list` backfills a plain session's cwd as an implicit project but
 *   never the bot's identity directory (I1).
 * - A bot create does not inherit project directories registered for the
 *   daemon's own cwd (I2); a plain create still does.
 *
 * Each case uses its own bot id: `session-host` freezes `JOURNAL_DIR` at import,
 * so every case shares one view store, and a bot already created by an earlier
 * case would come back as an idle (non-live) session.
 */

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentDir, pathIsWithin } from "@musepi/pi-utils";
import { botWorkspaceDir, writeBot } from "../../src/bots/store";
import { viewStorePath } from "../../src/daemon/view-store";
import { groupWorkspaceDir } from "../../src/groups/store";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";
import { MODELS_YML } from "../helpers/daemon-models";
import { daemonWsUrl } from "../helpers/daemon-ws";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../helpers/isolate-agent-dir";

// session-host freezes JOURNAL_DIR/SOCKET_DIR at import, so the daemon dir has
// to be isolated before it loads (same shape as src/bots/bot-session.test.ts).
// The shared helper freezes one dir per process and refuses a production store;
// `daemonRpc` re-asserts that session-host froze to it.
const daemon = isolateDaemonDirForTest("session-kind-daemon-", import.meta.dir, "session lane RPC tests");
const { startDaemon } = await import("../../src/daemon/server");
const { JOURNAL_DIR } = await import("../../src/daemon/session-host");
const { daemonDir } = daemon;

function makeRpc(ws: WebSocket): (method: string, params?: unknown) => Promise<any> {
	let nextId = 1;
	const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
	ws.addEventListener("message", ev => {
		const msg = JSON.parse((ev as MessageEvent).data as string);
		if (msg.id !== undefined && pending.has(msg.id)) {
			const { resolve, reject } = pending.get(msg.id)!;
			pending.delete(msg.id);
			if (msg.error) reject(new Error(msg.error.message));
			else resolve(msg.result);
		}
	});
	return (method, params) =>
		new Promise((resolve, reject) => {
			const id = nextId++;
			pending.set(id, { resolve, reject });
			ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
		});
}

interface RpcFixture {
	call: (method: string, params?: unknown) => Promise<any>;
	agentDir: string;
	tmp: string;
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function daemonRpc(): Promise<RpcFixture> {
	expect(pathIsWithin(daemonDir, JOURNAL_DIR)).toBe(true);
	// Config root first: the workspace registry (`projects.json`) and presets
	// must never touch the developer's real tree.
	const configRoot = await isolateConfigRootForTest("session-kind-config-");
	const agentDir = await isolateAgentDirForTest("session-kind-agent-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	expect(getAgentDir()).toBe(agentDir);
	await Bun.write(path.join(agentDir, "models.yml"), MODELS_YML);

	const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), "session-kind-cwd-"));
	const daemon = await startDaemon({ socketPath: path.join(tmp, "d.sock"), wsPort: 0, cwd: tmp });
	cleanups.push(async () => {
		await daemon.close();
		await fs.promises.rm(tmp, { recursive: true, force: true });
	});
	const ws = new WebSocket(daemonWsUrl(daemon));
	await new Promise((resolve, reject) => {
		ws.addEventListener("open", resolve, { once: true });
		ws.addEventListener("error", reject, { once: true });
	});
	cleanups.push(() => ws.close());
	return { call: makeRpc(ws), agentDir, tmp };
}

async function sessionRoots(call: RpcFixture["call"]): Promise<string[]> {
	const list = (await call("workspace.list", {})) as { workspaces: Array<{ root: string }> };
	return list.workspaces.map(w => path.resolve(w.root));
}

describe("session lane over RPC", () => {
	it("forwards botId and reports the real kind and owner in the listing", async () => {
		const { call, agentDir, tmp } = await daemonRpc();
		writeBot({ id: "marvin", name: "Marvin" }, agentDir);

		const created = await call("session.create", { botId: "marvin", modelPattern: "mock/mock-model" });
		const again = await call("session.create", { botId: "marvin" });
		expect(again.sessionId).toBe(created.sessionId);

		const plain = await call("session.create", { modelPattern: "mock/mock-model" });
		expect(plain.sessionId).toBeTruthy();

		const list = (await call("session.list", {})) as Array<{
			id: string;
			kind: string;
			owner: { kind: string; id: string };
			agentRole: { id: string; name?: string; ownerId?: string };
		}>;
		expect(list.find(r => r.id === created.sessionId)).toMatchObject({
			kind: "bot",
			owner: { kind: "bot", id: "marvin" },
		});
		expect(list.find(r => r.id === plain.sessionId)).toMatchObject({
			kind: "coding",
			owner: { kind: "project", id: tmp },
		});

		// The bot's readable name is resolved daemon-side into the row, so a
		// polling client never fetches it per session. Its id travels with the
		// name: a surface acting on the bot needs an address, not a label.
		expect(list.find(r => r.id === created.sessionId)?.agentRole).toEqual({
			id: "bot",
			name: "Marvin",
			ownerId: "marvin",
		});
		expect(list.find(r => r.id === plain.sessionId)?.agentRole).toEqual({ id: "coder" });
	}, 30000);

	it("keeps a bot row usable when its owner id cannot be read", async () => {
		const { call, agentDir } = await daemonRpc();
		// Its own bot id: this daemon's store is shared with the earlier case,
		// and reusing `marvin` would return that (non-live) session, which the
		// listing prunes as a ghost before any role is read.
		writeBot({ id: "arthur", name: "Arthur" }, agentDir);
		const good = await call("session.create", { botId: "arthur", modelPattern: "mock/mock-model" });
		const plain = await call("session.create", { modelPattern: "mock/mock-model" });

		// A hand-edited transcript can carry an owner id the bot store refuses
		// (this one would escape `bots/`) while the lane still says `bot`.
		// Corrupt the persisted row the way a damaged store would arrive, then
		// read the list back: the bad row loses its name, not the listing.
		const db = new Database(viewStorePath(JOURNAL_DIR));
		try {
			db.run("UPDATE sessions SET owner = ? WHERE session_id = ?", [
				JSON.stringify({ kind: "bot", id: "../escape" }),
				good.sessionId,
			]);
		} finally {
			db.close();
		}

		const list = (await call("session.list", {})) as Array<{
			id: string;
			kind: string;
			agentRole: { id: string; name?: string; ownerId?: string };
		}>;
		expect(list.find(r => r.id === good.sessionId)?.kind).toBe("bot");
		// The lane and the address survive; only the readable name is dropped.
		expect(list.find(r => r.id === good.sessionId)?.agentRole).toEqual({ id: "bot", ownerId: "../escape" });
		// The rest of the listing is untouched.
		expect(list.find(r => r.id === plain.sessionId)?.agentRole).toEqual({ id: "coder" });
	}, 30000);

	it("follows a bot rename in the listing as soon as the identity is written", async () => {
		const { call, agentDir } = await daemonRpc();
		writeBot({ id: "zaphod", name: "Zaphod" }, agentDir);
		const created = await call("session.create", { botId: "zaphod", modelPattern: "mock/mock-model" });

		const roleOf = async () => {
			const rows = (await call("session.list", { sessionId: created.sessionId })) as Array<{
				agentRole: { id: string; name?: string; ownerId?: string };
			}>;
			return rows[0]?.agentRole;
		};
		expect(await roleOf()).toEqual({ id: "bot", name: "Zaphod", ownerId: "zaphod" });

		writeBot({ id: "zaphod", name: "Zaphod Beeblebrox" }, agentDir);
		// `writeBot` drops the listing cache for that id, so the rename shows on
		// the very next list instead of waiting out the 3 s window — the caller
		// owns the write here, and a rename it just persisted must not read stale.
		expect(await roleOf()).toEqual({ id: "bot", name: "Zaphod Beeblebrox", ownerId: "zaphod" });
	}, 30000);

	it("does not backfill a bot's identity directory as an implicit project", async () => {
		const { call, agentDir, tmp } = await daemonRpc();
		writeBot({ id: "connie", name: "Connie" }, agentDir);
		await call("session.create", { botId: "connie", modelPattern: "mock/mock-model" });
		// Control: a plain session's cwd still becomes an implicit project, so a
		// missing bot root is the owner filter and not a dead backfill.
		await call("session.create", { modelPattern: "mock/mock-model" });

		const botDir = botWorkspaceDir("connie", agentDir);
		const roots = await sessionRoots(call);
		expect(roots).toContain(path.resolve(tmp));
		expect(roots).not.toContain(path.resolve(botDir));
	}, 30000);

	it("keeps project directories out of a bot create but not a plain one", async () => {
		const { call, agentDir, tmp } = await daemonRpc();
		writeBot({ id: "ford", name: "Ford" }, agentDir);
		const extra = path.join(tmp, "extra");
		await fs.promises.mkdir(extra, { recursive: true });
		await call("workspace.create", { root: tmp, name: "proj", additionalDirs: [extra] });

		const bot = await call("session.create", { botId: "ford", modelPattern: "mock/mock-model" });
		const botDirs = (await call("session.directories.list", { sessionId: bot.sessionId })) as {
			directories: Array<{ path: string }>;
		};
		expect(botDirs.directories.map(d => path.resolve(d.path))).toEqual([
			path.resolve(botWorkspaceDir("ford", agentDir)),
		]);

		// Control: the same registered project directory still reaches a plain
		// session rooted at the daemon cwd — the bot short-circuit is selective.
		const plain = await call("session.create", { modelPattern: "mock/mock-model" });
		const plainDirs = (await call("session.directories.list", { sessionId: plain.sessionId })) as {
			directories: Array<{ path: string }>;
		};
		expect(plainDirs.directories.map(d => path.resolve(d.path))).toEqual([path.resolve(tmp), path.resolve(extra)]);
	}, 30000);

	it("refuses additionalDirectories on a bot create instead of discarding them", async () => {
		const { call, agentDir, tmp } = await daemonRpc();
		writeBot({ id: "eddie", name: "Eddie" }, agentDir);
		const extra = path.join(tmp, "extra");
		await fs.promises.mkdir(extra, { recursive: true });

		let rejected: string | null = null;
		try {
			await call("session.create", {
				botId: "eddie",
				modelPattern: "mock/mock-model",
				additionalDirectories: [extra],
			});
		} catch (err) {
			rejected = err instanceof Error ? err.message : String(err);
		}
		expect(rejected).toBe("Bot eddie owns its workspace; do not pass additionalDirectories");
	}, 30000);

	it("does not backfill a group workspace as an implicit project", async () => {
		const { call, agentDir, tmp } = await daemonRpc();
		writeBot({ id: "roomer", name: "Roomer" }, agentDir);
		await call("group.upsert", { id: "studio", name: "Studio", memberIds: ["roomer"], adminIds: [] });
		await call("session.create", { groupId: "studio", modelPattern: "mock/mock-model" });
		// Control: a plain session's cwd still becomes an implicit project, so
		// the missing group root is the owner filter and not a dead backfill.
		await call("session.create", { modelPattern: "mock/mock-model" });

		const groupDir = groupWorkspaceDir("studio", agentDir);
		const roots = await sessionRoots(call);
		expect(roots).toContain(path.resolve(tmp));
		expect(roots).not.toContain(path.resolve(groupDir));
	}, 60000);
});
