import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resetSettingsForTest, Settings } from "@musepi/pi-coding-agent/config/settings";
import { type DaemonConnection, DaemonServer, type DaemonSessionHost } from "../../src/daemon/server";
import { PAIR_PORT } from "../../src/daemon/session-host";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "../helpers/isolate-agent-dir";

/**
 * Pairing a phone by its six digits, over a real socket.
 *
 * The digits are the whole flow: the desktop shows them, the phone dials the
 * daemon's LAN pair endpoint on a fixed port and trades them for the share's
 * web link. Three things only a socket can show are pinned here —
 *
 * - the endpoint actually binds and answers on `PAIR_PORT`, not merely that a
 *   code exists in a map;
 * - the link that comes back is the share's own, so the phone lands where the
 *   desktop is hosting rather than on a guessed URL;
 * - a resolved code cannot be resolved twice, by anyone.
 *
 * The phone's half is the same code `ConnectScreen.resolvePairCodeOnLan` runs:
 * open `ws://<host>:<port>`, send `{method:"pair.resolve",params:{code}}`,
 * read `result.webLink`.
 */

interface PairReply {
	code: string;
	expiresInSeconds: number;
	lanPort: number;
	lanHost: string | null;
}

const sessionSubscribers: Array<(event: unknown) => void> = [];

const fakeSession = {
	sessionId: "sess-pair",
	approvals: { pending: new Map<string, never>(), subscribe: () => () => {}, resolve: () => false },
	agentSession: {
		isStreaming: false,
		isAborting: false,
		queuedMessageCount: 0,
		sessionName: "pair",
		model: undefined,
		thinkingLevel: undefined,
		sessionManager: {
			getSessionId: () => "sess-pair",
			getCwd: () => "/tmp",
			snapshotForReplication: () => ({ header: { type: "session", id: "sess-pair" }, entries: [] }),
			onEntryAppended: undefined,
		},
		subscribe: (cb: (event: unknown) => void) => {
			sessionSubscribers.push(cb);
			return () => {
				const index = sessionSubscribers.indexOf(cb);
				if (index >= 0) sessionSubscribers.splice(index, 1);
			};
		},
		emitNotice: () => {},
		abort: async () => {},
		promptCustomMessage: async () => {},
	},
	cwd: "/tmp",
};

const host = {
	cwd: () => process.cwd(),
	get: (sessionId: string) => (sessionId === "sess-pair" ? fakeSession : undefined),
	activate: async (sessionId: string) => (sessionId === "sess-pair" ? fakeSession : undefined),
	listWorkspaceSessions: async () => [],
	subscribeWorkspaceChanges: () => () => {},
	subscribe: async () => ({ seq: 0 }),
	touch: () => {},
	setCollabToolProvider: () => {},
	setScheduledTaskProvider: () => {},
	setOnExtensionNotification: () => {},
	setPluginManagementProvider: () => {},
	setOnBotsChanged: () => {},
	setMcpAuthFlow: () => {},
	setConnectorConnectPort: () => {},
} as unknown as DaemonSessionHost;

const conn = { id: "pair-test" } as unknown as DaemonConnection;

/** The phone: dial the pair endpoint and trade digits for a link. */
function resolveAsPhone(port: number, code: string): Promise<{ webLink?: string; error?: string }> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}`);
		const timer = setTimeout(() => {
			ws.close();
			reject(new Error("pair endpoint did not answer in time"));
		}, 6_000);
		ws.onopen = () => ws.send(JSON.stringify({ method: "pair.resolve", params: { code } }));
		ws.onmessage = event => {
			clearTimeout(timer);
			ws.close();
			try {
				const message = JSON.parse(String(event.data)) as {
					result?: { webLink?: string };
					error?: { message?: string };
				};
				resolve({ webLink: message.result?.webLink, error: message.error?.message });
			} catch (error) {
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		};
		ws.onerror = () => {
			clearTimeout(timer);
			reject(new Error("pair endpoint refused the connection"));
		};
	});
}

let server: DaemonServer;
let isolatedAgentDir: string;

beforeAll(async () => {
	isolatedAgentDir = await isolateAgentDirForTest("pair-flow-");
	await Settings.init({ inMemory: true });
	server = new DaemonServer(host);
}, 30_000);

afterAll(async () => {
	await server.handle("collab.stop", {}, conn).catch(() => {});
	resetSettingsForTest();
	await restoreAgentDirForTest(isolatedAgentDir);
}, 30_000);

describe("phone pairing over the LAN pair endpoint", () => {
	test("the digits a running share hands out resolve to that same share", async () => {
		const started = (await server.handle("collab.start", { mode: "workspace" }, conn)) as {
			link?: string;
			webLink?: string;
		};
		expect(started.webLink).toBeTruthy();

		const pair = (await server.handle("collab.pair.generate", {}, conn)) as PairReply;
		// Six digits: the dialog displays them, a human types them.
		expect(pair.code).toMatch(/^\d{6}$/);
		expect(pair.expiresInSeconds).toBeGreaterThan(0);
		expect(pair.lanPort).toBe(PAIR_PORT);

		const answer = await resolveAsPhone(PAIR_PORT, pair.code);
		// The phone must land on the share the desktop is hosting. A different
		// link here would connect the phone to nothing, and the failure would
		// only surface as "cannot connect" on the phone.
		expect(answer.error).toBeUndefined();
		expect(answer.webLink).toBe(started.webLink);
	}, 20_000);

	test("a resolved code is spent — a second phone gets nothing", async () => {
		await server.handle("collab.start", { mode: "workspace" }, conn);
		const pair = (await server.handle("collab.pair.generate", {}, conn)) as PairReply;

		expect((await resolveAsPhone(PAIR_PORT, pair.code)).webLink).toBeTruthy();
		const replay = await resolveAsPhone(PAIR_PORT, pair.code);
		expect(replay.webLink).toBeUndefined();
		expect(replay.error).toContain("invalid or expired");
	}, 20_000);

	test("an unknown code is refused, and the endpoint says why", async () => {
		await server.handle("collab.start", { mode: "workspace" }, conn);
		// Minting first is what starts the endpoint; the digits themselves are
		// not what this test is about.
		await server.handle("collab.pair.generate", {}, conn);

		const answer = await resolveAsPhone(PAIR_PORT, "000000");
		expect(answer.webLink).toBeUndefined();
		expect(answer.error).toContain("invalid or expired");
	}, 20_000);

	test("the pair endpoint carries no other RPC — it is not a second daemon", async () => {
		await server.handle("collab.start", { mode: "workspace" }, conn);
		const pair = (await server.handle("collab.pair.generate", {}, conn)) as PairReply;

		// A phone that could call arbitrary methods here would bypass the share
		// key entirely, so the endpoint answers exactly one method.
		const answer = await new Promise<{ error?: { message?: string } }>((resolve, reject) => {
			const ws = new WebSocket(`ws://127.0.0.1:${PAIR_PORT}`);
			const timer = setTimeout(() => {
				ws.close();
				reject(new Error("pair endpoint did not answer in time"));
			}, 6_000);
			ws.onopen = () => ws.send(JSON.stringify({ method: "session.prompt", params: { code: pair.code } }));
			ws.onmessage = event => {
				clearTimeout(timer);
				ws.close();
				resolve(JSON.parse(String(event.data)) as { error?: { message?: string } });
			};
			ws.onerror = () => {
				clearTimeout(timer);
				reject(new Error("pair endpoint refused the connection"));
			};
		});

		expect(answer.error?.message).toBe("unsupported method");
	}, 20_000);
});
