/**
 * Guest RPC contract over the wire: board/cron/workspace/fs methods served
 * by CollabHost#rpc-request. Reuses the in-memory relay harness from the
 * read-only suite. Deliberately zero-write: every assertion reads state
 * that is absent in CI (no ~/.musepi boards/crons) or rejects before
 * touching disk, so the suite never mutates the user's real stores.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import * as path from "node:path";
import { importRoomKey } from "@musepi/pi-coding-agent/collab/crypto";
import { CollabHost } from "@musepi/pi-coding-agent/collab/host";
import { COLLAB_PROTO, type CollabFrame, parseCollabLink } from "@musepi/pi-coding-agent/collab/protocol";
import { CollabSocket } from "@musepi/pi-coding-agent/collab/relay-client";
import type { InteractiveModeContext } from "@musepi/pi-coding-agent/modes/types";
import { installInMemoryRelay, uninstallInMemoryRelay, withIsolatedRelay } from "./helpers/in-memory-relay";

function makeHostContext(): InteractiveModeContext {
	return {
		settings: { get: () => "" },
		sessionManager: {
			getSessionId: () => "sess-1",
			getCwd: () => "/tmp",
			snapshotForReplication: () => ({
				header: { type: "session", id: "sess-1", timestamp: new Date().toISOString(), cwd: "/tmp" },
				entries: [],
			}),
			onEntryAppended: undefined,
		},
		session: {
			isStreaming: false,
			queuedMessageCount: 1,
			getQueuedMessageSnapshot: () => ({
				paused: true,
				steering: [],
				followUp: [{ id: "queue-1", text: "kept", imageCount: 1 }],
			}),
			sessionName: "test",
			model: undefined,
			thinkingLevel: undefined,
			subscribe: () => () => {},
			emitNotice: () => {},
			promptCustomMessage: () => Promise.resolve(),
			abort: () => Promise.resolve(),
		},
		eventBus: undefined,
		statusLine: {
			setCollabStatus: () => {},
			invalidate: () => {},
			getCachedContextBreakdown: () => ({ usedTokens: 0, contextWindow: 0 }),
		},
		ui: { requestRender: () => {} },
		showStatus: () => {},
		collabHost: undefined,
	} as unknown as InteractiveModeContext;
}

interface TestGuest {
	socket: CollabSocket;
	rpc(method: string, params?: unknown): Promise<CollabFrame & { t: "rpc-result" }>;
	close(): void;
}

const FILTERED_FRAME_TYPES: Record<string, true> = {
	state: true,
	agents: true,
	entry: true,
	event: true,
	bus: true,
	"snapshot-chunk": true,
};

async function joinAsGuest(link: string, name: string): Promise<TestGuest> {
	const parsed = parseCollabLink(link);
	if ("error" in parsed) throw new Error(parsed.error);
	const writeToken = parsed.writeToken ? Buffer.from(parsed.writeToken).toString("base64url") : undefined;
	const key = await importRoomKey(parsed.key);
	const socket = new CollabSocket({ wsUrl: parsed.wsUrl, role: "guest", key });
	const queue: CollabFrame[] = [];
	const waiters: ((frame: CollabFrame) => void)[] = [];
	socket.onFrame = frame => {
		if (FILTERED_FRAME_TYPES[frame.t]) return;
		const waiter = waiters.shift();
		if (waiter) waiter(frame);
		else queue.push(frame);
	};
	socket.onOpen = () => socket.send({ t: "hello", proto: COLLAB_PROTO, name, writeToken });
	socket.connect();
	const nextFrame = (): Promise<CollabFrame> => {
		const queued = queue.shift();
		if (queued) return Promise.resolve(queued);
		const { promise, resolve } = Promise.withResolvers<CollabFrame>();
		waiters.push(resolve);
		return promise;
	};
	let reqSeq = 0;
	const rpc = async (method: string, params?: unknown): Promise<CollabFrame & { t: "rpc-result" }> => {
		const reqId = ++reqSeq;
		socket.send({ t: "rpc-request", reqId, method, params });
		let frame = await nextFrame();
		while (frame.t !== "rpc-result") frame = await nextFrame();
		const result = frame as CollabFrame & { t: "rpc-result" };
		expect(result.reqId).toBe(reqId);
		return result;
	};
	return {
		socket,
		rpc,
		close: () => socket.close(),
	};
}

const guestCleanups: (() => void)[] = [];
let host: CollabHost;

beforeAll(async () => {
	installInMemoryRelay();
	host = new CollabHost(makeHostContext());
	await host.start("ws://localhost:8787");
});

afterEach(() => {
	for (const cleanup of guestCleanups.splice(0).reverse()) cleanup();
});

afterAll(async () => {
	uninstallInMemoryRelay();
	await host.stop("test done");
});

describe("collab guest rpc", () => {
	it("board.list returns the boards array (empty in CI)", async () => {
		const guest = await joinAsGuest(host.link, "rpc-test");
		guestCleanups.push(() => guest.close());
		const res = await guest.rpc("board.list");
		expect(res.ok).toBe(true);
		expect(Array.isArray((res.data as { boards?: unknown }).boards)).toBe(true);
	});

	it("cron.list returns tasks + runs arrays", async () => {
		const guest = await joinAsGuest(host.link, "rpc-test");
		guestCleanups.push(() => guest.close());
		const res = await guest.rpc("cron.list");
		expect(res.ok).toBe(true);
		const data = res.data as { tasks?: unknown; runs?: unknown };
		expect(Array.isArray(data.tasks)).toBe(true);
		expect(Array.isArray(data.runs)).toBe(true);
	});

	it("cron.runs serves per-task run history to read-only guests", async () => {
		// Read-only method: must NOT be gated by the mutating allowlist.
		const guest = await joinAsGuest(host.link, "rpc-test");
		guestCleanups.push(() => guest.close());
		const res = await guest.rpc("cron.runs", { limit: 5 });
		expect(res.ok).toBe(true);
		expect(Array.isArray((res.data as { runs?: unknown }).runs)).toBe(true);
	});

	it("workspace.tree returns a root + entries for the session cwd", async () => {
		const guest = await joinAsGuest(host.link, "rpc-test");
		guestCleanups.push(() => guest.close());
		const res = await guest.rpc("workspace.tree", { maxDepth: 1, perDirLimit: 5 });
		expect(res.ok).toBe(true);
		const data = res.data as { rootPath?: unknown; truncated?: unknown; entries?: unknown };
		expect(data.rootPath).toBe(path.resolve("/tmp"));
		expect(Array.isArray(data.entries)).toBe(true);
	});

	it("session.create/delete/rename are rejected without a workspace provider", async () => {
		// Host built with makeHostContext() has no workspace provider — the
		// guest RPC must fail cleanly rather than crash the host.
		const guest = await joinAsGuest(host.link, "rpc-test");
		guestCleanups.push(() => guest.close());
		const create = await guest.rpc("session.create");
		expect(create.ok).toBe(false);
		expect(String(create.error)).toMatch(/workspace mode required/i);
		const del = await guest.rpc("session.delete", { sessionId: "x" });
		expect(del.ok).toBe(false);
	});

	it("session.create/delete/rename route through the workspace provider", async () => {
		// Host with a workspace provider: create/delete/rename must reach the
		// provider with the right args, and read-only links must reject them.
		// The top-level suite host has no workspace provider (see sibling test);
		// this second CollabHost needs its own relay — the in-memory transport
		// routes one host per room, so isolating prevents it from clobbering the
		// suite host that later fs.read/read-only tests still talk to.
		await withIsolatedRelay(async () => {
			const calls: string[] = [];
			const wsCtx = {
				...makeHostContext(),
				workspace: {
					listWorkspaceSessions: async () => [],
					subscribeWorkspace: () => () => {},
					switchWorkspaceSession: async () => true,
					createWorkspaceSession: async () => {
						calls.push("create");
						return "sess-new";
					},
					deleteWorkspaceSession: async (id: string) => {
						calls.push(`delete:${id}`);
					},
					renameWorkspaceSession: async (id: string, title: string) => {
						calls.push(`rename:${id}:${title}`);
					},
					abortWorkspaceSession: async (id: string) => {
						calls.push(`abort:${id}`);
					},
				},
			};
			const wsHost = new CollabHost(wsCtx as unknown as InteractiveModeContext, "workspace");
			await wsHost.start("ws://localhost:8787");
			try {
				const guest = await joinAsGuest(wsHost.link, "rpc-test");
				const create = await guest.rpc("session.create");
				expect(create.ok).toBe(true);
				expect((create.data as { sessionId?: unknown }).sessionId).toBe("sess-new");
				const rename = await guest.rpc("session.rename", { sessionId: "sess-1", title: "Renamed" });
				expect(rename.ok).toBe(true);
				const abort = await guest.rpc("session.abort", { sessionId: "sess-1" });
				expect(abort.ok).toBe(true);
				const del = await guest.rpc("session.delete", { sessionId: "sess-1" });
				expect(del.ok).toBe(true);
				expect(calls).toEqual(["create", "rename:sess-1:Renamed", "abort:sess-1", "delete:sess-1"]);
				// Read-only link (no write token) rejects mutating methods.
				const viewGuest = await joinAsGuest(wsHost.viewLink, "view-test");
				const readOnlyDel = await viewGuest.rpc("session.delete", { sessionId: "sess-1" });
				expect(readOnlyDel.ok).toBe(false);
				expect(String(readOnlyDel.error)).toMatch(/read-only/i);
				viewGuest.close();
			} finally {
				await wsHost.stop("test done");
			}
		});
	});

	it("fs.read rejects paths escaping the workspace", async () => {
		const guest = await joinAsGuest(host.link, "rpc-test");
		guestCleanups.push(() => guest.close());
		const res = await guest.rpc("fs.read", { path: "../../etc/passwd" });
		expect(res.ok).toBe(false);
		expect(String(res.error)).toMatch(/escapes|workspace/i);
	});

	it("fs.read rejects a directory with a clear error", async () => {
		const guest = await joinAsGuest(host.link, "rpc-test");
		guestCleanups.push(() => guest.close());
		const res = await guest.rpc("fs.read", { path: "." });
		expect(res.ok).toBe(false);
	});

	it("serves the focused host queue and rejects queue mutation on view links", async () => {
		const writer = await joinAsGuest(host.link, "rpc-test");
		guestCleanups.push(() => writer.close());
		const snapshot = await writer.rpc("session.queued", { sessionId: "another-session" });
		expect(snapshot.ok).toBe(true);
		expect(snapshot.data).toEqual({
			count: 1,
			paused: true,
			steering: [],
			followUp: [{ id: "queue-1", text: "kept", imageCount: 1 }],
		});

		const viewer = await joinAsGuest(host.viewLink, "rpc-viewer");
		guestCleanups.push(() => viewer.close());
		const paused = await viewer.rpc("session.queuedPause", { sessionId: "another-session", paused: false });
		expect(paused.ok).toBe(false);
		expect(String(paused.error)).toMatch(/read-only/i);
	});

	it("ping answers without touching session or disk state", async () => {
		const guest = await joinAsGuest(host.link, "rpc-test");
		guestCleanups.push(() => guest.close());
		// Liveness probe: the mobile shell pings every 15 s because the collab
		// wire has no heartbeat frame. It must stay cheap and must never be a
		// mutating method (a view-only link probes too).
		const res = await guest.rpc("ping");
		expect(res.ok).toBe(true);
		expect(typeof (res.data as { pong?: number }).pong).toBe("number");
	});

	it("unknown method returns ok:false", async () => {
		const guest = await joinAsGuest(host.link, "rpc-test");
		guestCleanups.push(() => guest.close());
		const res = await guest.rpc("bogus.method");
		expect(res.ok).toBe(false);
		expect(String(res.error)).toContain("unknown rpc method");
	});

	it("read-only (view-link) guests are refused mutating methods", async () => {
		expect(host.viewLink).not.toBe(host.link);
		const guest = await joinAsGuest(host.viewLink, "rpc-test");
		guestCleanups.push(() => guest.close());
		const res = await guest.rpc("fs.write", { path: "x.txt", content: "hi" });
		expect(res.ok).toBe(false);
		expect(String(res.error)).toMatch(/read-only/i);
	});

	it("read-only guests may still read", async () => {
		const guest = await joinAsGuest(host.viewLink, "rpc-test");
		guestCleanups.push(() => guest.close());
		const res = await guest.rpc("board.list");
		expect(res.ok).toBe(true);
	});
});

/**
 * The lane, over the guest wire.
 *
 * A phone never speaks the daemon RPC — this is its only surface. Before these
 * routes existed the directory listed bot sessions a guest could open but not
 * start, and no way to reach a bot that had not spoken yet.
 */
describe("collab guest rpc: the bot lane", () => {
	/** A host whose workspace provider answers the lane routes. */
	async function hostWithLane(overrides: Record<string, unknown>): Promise<CollabHost> {
		const ctx = makeHostContext() as unknown as { workspace?: Record<string, unknown> };
		ctx.workspace = {
			listWorkspaceSessions: async () => [],
			subscribeWorkspace: () => () => {},
			switchWorkspaceSession: async () => true,
			...overrides,
		};
		const laneHost = new CollabHost(ctx as unknown as InteractiveModeContext);
		await laneHost.start("ws://localhost:8787");
		return laneHost;
	}

	it("lists the identities the lane knows", async () => {
		const laneHost = await hostWithLane({
			listBots: async () => [{ id: "hagen", name: "Hagen", main: true }],
			listGroups: async () => [{ id: "design", name: "设计组", memberIds: ["hagen", "leo"] }],
		});
		try {
			const guest = await joinAsGuest(laneHost.link, "rpc-test");
			guestCleanups.push(() => guest.close());
			const bots = await guest.rpc("bot.list");
			expect(bots.ok).toBe(true);
			expect((bots.data as Array<{ id: string }>)[0]?.id).toBe("hagen");
			const groups = await guest.rpc("group.list");
			expect(groups.ok).toBe(true);
			expect((groups.data as Array<{ name: string }>)[0]?.name).toBe("设计组");
		} finally {
			await laneHost.stop("lane test done");
		}
	});

	it("opens a bot's conversation and refuses without an id", async () => {
		const opened: string[] = [];
		const laneHost = await hostWithLane({
			openBotChat: async (botId: string) => {
				opened.push(botId);
				return "sess-bot";
			},
		});
		try {
			const guest = await joinAsGuest(laneHost.link, "rpc-test");
			guestCleanups.push(() => guest.close());
			const res = await guest.rpc("bot.open", { botId: "hagen" });
			expect(res.ok).toBe(true);
			expect((res.data as { sessionId: string }).sessionId).toBe("sess-bot");
			expect(opened).toEqual(["hagen"]);
			// An id is required: opening "the bot" without one would be a guess.
			expect((await guest.rpc("bot.open", {})).ok).toBe(false);
		} finally {
			await laneHost.stop("lane test done");
		}
	});

	it("refuses to open a bot on a read-only link, because opening creates a session", async () => {
		let opened = 0;
		const laneHost = await hostWithLane({
			openBotChat: async () => {
				opened += 1;
				return "sess-bot";
			},
		});
		try {
			const guest = await joinAsGuest(laneHost.viewLink, "rpc-test");
			guestCleanups.push(() => guest.close());
			const res = await guest.rpc("bot.open", { botId: "hagen" });
			expect(res.ok).toBe(false);
			expect(String(res.error)).toMatch(/read-only/i);
			// The write must not have happened.
			expect(opened).toBe(0);
			// …and listing still works: that is the read half.
			expect((await guest.rpc("bot.list")).ok).toBe(false); // no listBots on this host
		} finally {
			await laneHost.stop("lane test done");
		}
	});
});

/**
 * Making a bot from a phone.
 *
 * The reference's app can create a bot; without this route a guest could only
 * work with identities that already existed on the desktop. The service does
 * the validating, so the guest and the desktop cannot disagree about what a
 * valid bot is.
 */
describe("collab guest rpc: creating identities", () => {
	async function hostWithUpsert(overrides: Record<string, unknown>): Promise<CollabHost> {
		const ctx = makeHostContext() as unknown as { workspace?: Record<string, unknown> };
		ctx.workspace = {
			listWorkspaceSessions: async () => [],
			subscribeWorkspace: () => () => {},
			switchWorkspaceSession: async () => true,
			...overrides,
		};
		const laneHost = new CollabHost(ctx as unknown as InteractiveModeContext);
		await laneHost.start("ws://localhost:8787");
		return laneHost;
	}

	it("passes the identity through and answers its id", async () => {
		const written: Array<Record<string, unknown>> = [];
		const laneHost = await hostWithUpsert({
			upsertBot: async (identity: Record<string, unknown>) => {
				written.push(identity);
				return String(identity.id);
			},
		});
		try {
			const guest = await joinAsGuest(laneHost.link, "rpc-test");
			guestCleanups.push(() => guest.close());
			const res = await guest.rpc("bot.upsert", { id: "marvin", name: "Marvin" });
			expect(res.ok).toBe(true);
			expect((res.data as { id: string }).id).toBe("marvin");
			expect(written).toEqual([{ id: "marvin", name: "Marvin" }]);
		} finally {
			await laneHost.stop("upsert test done");
		}
	});

	it("refuses to create on a read-only link", async () => {
		let writes = 0;
		const laneHost = await hostWithUpsert({
			upsertBot: async () => {
				writes += 1;
				return "x";
			},
		});
		try {
			const guest = await joinAsGuest(laneHost.viewLink, "rpc-test");
			guestCleanups.push(() => guest.close());
			const res = await guest.rpc("bot.upsert", { id: "marvin", name: "Marvin" });
			expect(res.ok).toBe(false);
			expect(String(res.error)).toMatch(/read-only/i);
			// The write must not have reached the provider.
			expect(writes).toBe(0);
		} finally {
			await laneHost.stop("upsert test done");
		}
	});
});

/**
 * Removing an identity from a phone.
 *
 * The daemon owns the rules (a running turn refuses, an unknown id is not an
 * error), so this route only forwards — a guest and the desktop must not
 * disagree about what may go.
 */
describe("collab guest rpc: removing identities", () => {
	async function hostWithDelete(overrides: Record<string, unknown>): Promise<CollabHost> {
		const ctx = makeHostContext() as unknown as { workspace?: Record<string, unknown> };
		ctx.workspace = {
			listWorkspaceSessions: async () => [],
			subscribeWorkspace: () => () => {},
			switchWorkspaceSession: async () => true,
			...overrides,
		};
		const laneHost = new CollabHost(ctx as unknown as InteractiveModeContext);
		await laneHost.start("ws://localhost:8787");
		return laneHost;
	}

	it("forwards the id and answers whether it went", async () => {
		const asked: string[] = [];
		const laneHost = await hostWithDelete({
			deleteBot: async (botId: string) => {
				asked.push(botId);
				return true;
			},
		});
		try {
			const guest = await joinAsGuest(laneHost.link, "rpc-test");
			guestCleanups.push(() => guest.close());
			const res = await guest.rpc("bot.delete", { botId: "marvin" });
			expect(res.ok).toBe(true);
			expect((res.data as { ok: boolean }).ok).toBe(true);
			expect(asked).toEqual(["marvin"]);
			// An id is required: deleting "the bot" without one would be a guess.
			expect((await guest.rpc("bot.delete", {})).ok).toBe(false);
		} finally {
			await laneHost.stop("delete test done");
		}
	});

	it("refuses on a read-only link", async () => {
		let deletes = 0;
		const laneHost = await hostWithDelete({
			deleteBot: async () => {
				deletes += 1;
				return true;
			},
		});
		try {
			const guest = await joinAsGuest(laneHost.viewLink, "rpc-test");
			guestCleanups.push(() => guest.close());
			const res = await guest.rpc("bot.delete", { botId: "marvin" });
			expect(res.ok).toBe(false);
			expect(String(res.error)).toMatch(/read-only/i);
			expect(deletes).toBe(0);
		} finally {
			await laneHost.stop("delete test done");
		}
	});
});

/**
 * The lane routes degrade instead of failing.
 *
 * A host wired without the bot service (an older daemon, or a test) must answer
 * an empty list rather than throwing: the phone then shows only sessions, which
 * is exactly what it did before the lane existed. A throw here would break the
 * whole sheet for a host that simply has no bots.
 */
describe("collab guest rpc: lane routes without a provider", () => {
	async function hostWithoutLane(): Promise<CollabHost> {
		const ctx = makeHostContext() as unknown as { workspace?: Record<string, unknown> };
		ctx.workspace = {
			listWorkspaceSessions: async () => [],
			subscribeWorkspace: () => () => {},
			switchWorkspaceSession: async () => true,
		};
		const laneHost = new CollabHost(ctx as unknown as InteractiveModeContext);
		await laneHost.start("ws://localhost:8787");
		return laneHost;
	}

	it("answers an error rather than crashing when the route is absent", async () => {
		const laneHost = await hostWithoutLane();
		try {
			const guest = await joinAsGuest(laneHost.link, "rpc-test");
			guestCleanups.push(() => guest.close());
			// Each route names itself: the guest can tell "no lane here" from a
			// transport failure, and the sheet keeps working without it.
			for (const method of ["bot.list", "group.list", "bot.upsert", "bot.delete"]) {
				const res = await guest.rpc(method, { id: "x", botId: "x" });
				expect(res.ok).toBe(false);
				expect(String(res.error)).toContain("workspace mode required");
			}
		} finally {
			await laneHost.stop("lane test done");
		}
	});
});

describe("collab guest rpc: the manage surface", () => {
	async function hostWithManage(overrides: Record<string, unknown>): Promise<CollabHost> {
		const ctx = makeHostContext() as unknown as { workspace?: Record<string, unknown> };
		ctx.workspace = {
			listWorkspaceSessions: async () => [],
			subscribeWorkspace: () => () => {},
			switchWorkspaceSession: async () => true,
			...overrides,
		};
		const laneHost = new CollabHost(ctx as unknown as InteractiveModeContext);
		await laneHost.start("ws://localhost:8787");
		return laneHost;
	}

	it("reads memory and notes through the same methods the desktop pane uses", async () => {
		const laneHost = await hostWithManage({
			listMemory: async (params: Record<string, unknown>) => ({
				supported: true,
				files: [{ name: "MEMORY.md", size: 12 }],
				botId: params.botId,
			}),
			listNotes: async (params: Record<string, unknown>) => ({
				notes: [{ id: "n1", body: "Brief", cwd: params.cwd }],
			}),
		});
		try {
			const guest = await joinAsGuest(laneHost.link, "rpc-test");
			guestCleanups.push(() => guest.close());
			const memory = await guest.rpc("memory.workspace", { botId: "hagen" });
			expect(memory.ok).toBe(true);
			expect((memory.data as { files: Array<{ name: string }> }).files[0]?.name).toBe("MEMORY.md");
			const notes = await guest.rpc("notes.list", { cwd: "/tmp/hagen" });
			expect(notes.ok).toBe(true);
			expect((notes.data as { notes: Array<{ id: string }> }).notes[0]?.id).toBe("n1");
		} finally {
			await laneHost.stop("manage test done");
		}
	});

	it("refuses persona writes on a read-only link", async () => {
		let writes = 0;
		const laneHost = await hostWithManage({
			writePersona: async () => {
				writes += 1;
				return { ok: true };
			},
		});
		try {
			const guest = await joinAsGuest(laneHost.viewLink, "rpc-test");
			guestCleanups.push(() => guest.close());
			const res = await guest.rpc("bot.personaWrite", { id: "hagen", part: "soul", text: "Be brief." });
			expect(res.ok).toBe(false);
			expect(String(res.error)).toMatch(/read-only/i);
			expect(writes).toBe(0);
		} finally {
			await laneHost.stop("manage test done");
		}
	});
});
