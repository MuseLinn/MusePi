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
	emitEvent: (target: DaemonConnection, event: unknown) => {
		target.send?.(event as never);
	},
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

	test("push-to-approve broadcasts pending event and delivers webLink on approval", async () => {
		const startedForEndpoint = (await server.handle("collab.start", { mode: "workspace" }, conn)) as {
			webLink?: string;
		};
		expect(startedForEndpoint.webLink).toBeTruthy();
		await server.handle("collab.pair.generate", {}, conn);

		const events: Array<{
			type?: string;
			action?: string;
			request?: { requestId?: string };
			requestId?: string;
			status?: string;
		}> = [];
		const eventConn = {
			id: "desktop-pair-events",
			send: (frame: { kind?: string; payload?: Record<string, unknown> }) => {
				if (frame.kind === "global-event" && frame.payload?.type === "pair.request.changed") {
					events.push(
						frame.payload as {
							type?: string;
							action?: string;
							request?: { requestId?: string };
							requestId?: string;
							status?: string;
						},
					);
				}
			},
		} as unknown as DaemonConnection;
		await server.handle("events.subscribe", {}, eventConn);

		const ws = new WebSocket(`ws://127.0.0.1:${PAIR_PORT}`);
		let pendingId = "";
		let verifyCode = "";
		const decisionPromise = new Promise<{ event?: string; status?: string; webLink?: string }>((resolve, reject) => {
			const timer = setTimeout(() => {
				ws.close();
				reject(new Error("timed out waiting for pair decision"));
			}, 10_000);
			ws.onopen = () =>
				ws.send(
					JSON.stringify({ method: "pair.request", params: { deviceName: "Test Phone", platform: "harmonyos" } }),
				);
			ws.onmessage = event => {
				const msg = JSON.parse(String(event.data)) as {
					result?: { status?: string; requestId?: string; verifyCode?: string };
					event?: string;
					status?: string;
					webLink?: string;
					error?: { message?: string };
				};
				if (msg.error) {
					clearTimeout(timer);
					ws.close();
					reject(new Error(msg.error.message ?? "pair request failed"));
					return;
				}
				if (msg.result?.status === "pending" && msg.result.requestId && msg.result.verifyCode) {
					pendingId = msg.result.requestId;
					verifyCode = msg.result.verifyCode;
				}
				if (msg.event === "pair.decision") {
					clearTimeout(timer);
					ws.close();
					resolve(msg);
				}
			};
			ws.onerror = () => {
				clearTimeout(timer);
				reject(new Error("ws error"));
			};
		});

		const deadline = Date.now() + 5_000;
		while (!pendingId && Date.now() < deadline) {
			await new Promise(r => setTimeout(r, 25));
		}
		expect(pendingId).toBeTruthy();
		expect(verifyCode).toMatch(/^\d{6}$/);

		const pendingList = (await server.handle("remote-access.pair.pending", {}, conn)) as {
			requests: Array<{ requestId: string; deviceName: string; platform: string; verifyCode: string }>;
		};
		expect(pendingList.requests.some(r => r.requestId === pendingId && r.verifyCode === verifyCode)).toBe(true);

		const decided = (await server.handle(
			"remote-access.pair.decide",
			{ requestId: pendingId, approve: true },
			conn,
		)) as { ok: boolean; status: string; webLink?: string };
		expect(decided.ok).toBe(true);
		expect(decided.status).toBe("approved");
		expect(decided.webLink).toBeTruthy();

		const pushed = await decisionPromise;
		expect(pushed.event).toBe("pair.decision");
		expect(pushed.status).toBe("approved");
		expect(pushed.webLink).toBe(decided.webLink);
		expect(events.some(ev => ev.action === "pending" && ev.request?.requestId === pendingId)).toBe(true);
		expect(
			events.some(ev => ev.action === "resolved" && ev.requestId === pendingId && ev.status === "approved"),
		).toBe(true);
	}, 20_000);

	test("declining a push request rejects the phone and socket close cancels pending request", async () => {
		await server.handle("collab.start", { mode: "workspace" }, conn);
		await server.handle("collab.pair.generate", {}, conn);

		// Case 1: Desktop declines
		const ws1 = new WebSocket(`ws://127.0.0.1:${PAIR_PORT}`);
		let reqId1 = "";
		const dec1 = new Promise<{ status?: string }>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("decline timeout")), 8_000);
			ws1.onopen = () =>
				ws1.send(
					JSON.stringify({ method: "pair.request", params: { deviceName: "Guest Phone", platform: "android" } }),
				);
			ws1.onmessage = event => {
				const msg = JSON.parse(String(event.data)) as {
					result?: { status?: string; requestId?: string };
					event?: string;
					status?: string;
				};
				if (msg.result?.status === "pending" && msg.result.requestId) reqId1 = msg.result.requestId;
				if (msg.event === "pair.decision") {
					clearTimeout(timer);
					ws1.close();
					resolve(msg);
				}
			};
		});
		const d1 = Date.now() + 5_000;
		while (!reqId1 && Date.now() < d1) await new Promise(r => setTimeout(r, 25));
		expect(reqId1).toBeTruthy();

		const rejectRes = (await server.handle(
			"remote-access.pair.decide",
			{ requestId: reqId1, approve: false },
			conn,
		)) as { ok: boolean; status: string };
		expect(rejectRes).toEqual({ ok: true, status: "rejected" });
		expect((await dec1).status).toBe("rejected");

		// Case 2: Phone closes socket while pending -> automatically removed
		const ws2 = new WebSocket(`ws://127.0.0.1:${PAIR_PORT}`);
		let reqId2 = "";
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("pending2 timeout")), 8_000);
			ws2.onopen = () =>
				ws2.send(
					JSON.stringify({ method: "pair.request", params: { deviceName: "Leaving Phone", platform: "web" } }),
				);
			ws2.onmessage = event => {
				const msg = JSON.parse(String(event.data)) as { result?: { status?: string; requestId?: string } };
				if (msg.result?.status === "pending" && msg.result.requestId) {
					reqId2 = msg.result.requestId;
					clearTimeout(timer);
					resolve();
				}
			};
		});
		ws2.close();
		const d2 = Date.now() + 5_000;
		while (Date.now() < d2) {
			const list = (await server.handle("remote-access.pair.pending", {}, conn)) as {
				requests: Array<{ requestId: string }>;
			};
			if (!list.requests.some(r => r.requestId === reqId2)) break;
			await new Promise(r => setTimeout(r, 25));
		}
		const afterClose = (await server.handle("remote-access.pair.pending", {}, conn)) as {
			requests: Array<{ requestId: string }>;
		};
		expect(afterClose.requests.some(r => r.requestId === reqId2)).toBe(false);
	}, 20_000);

	test("approving when no share is active auto-starts LAN workspace share", async () => {
		await server.handle("collab.stop", {}, conn).catch(() => {});
		const before = (await server.handle("collab.status", {}, conn)) as { hosting: boolean };
		expect(before.hosting).toBe(false);

		await server.handle("remote-access.pair.pending", { ensureEndpoint: true }, conn);
		const ws = new WebSocket(`ws://127.0.0.1:${PAIR_PORT}`);
		let pendingId = "";
		const decisionPromise = new Promise<{ status?: string; webLink?: string }>((resolve, reject) => {
			const timer = setTimeout(() => {
				ws.close();
				reject(new Error("auto-start decision timeout"));
			}, 10_000);
			ws.onopen = () =>
				ws.send(
					JSON.stringify({
						method: "pair.request",
						params: { deviceName: "ZeroShare Phone", platform: "android" },
					}),
				);
			ws.onmessage = event => {
				const msg = JSON.parse(String(event.data)) as {
					result?: { status?: string; requestId?: string };
					event?: string;
					status?: string;
					webLink?: string;
				};
				if (msg.result?.status === "pending" && msg.result.requestId) pendingId = msg.result.requestId;
				if (msg.event === "pair.decision") {
					clearTimeout(timer);
					ws.close();
					resolve(msg);
				}
			};
		});
		const deadline = Date.now() + 5_000;
		while (!pendingId && Date.now() < deadline) await new Promise(r => setTimeout(r, 25));
		expect(pendingId).toBeTruthy();

		const decided = (await server.handle(
			"remote-access.pair.decide",
			{ requestId: pendingId, approve: true },
			conn,
		)) as { ok: boolean; status: string; webLink?: string };
		expect(decided.ok).toBe(true);
		expect(decided.status).toBe("approved");
		expect(decided.webLink).toBeTruthy();

		const after = (await server.handle("collab.status", {}, conn)) as { hosting: boolean; webLink?: string };
		expect(after.hosting).toBe(true);
		const pushed = await decisionPromise;
		expect(pushed.status).toBe("approved");
		expect(pushed.webLink).toBe(decided.webLink);
	}, 20_000);
});
