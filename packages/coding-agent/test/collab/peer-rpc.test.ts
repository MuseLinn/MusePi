/**
 * Peer RPC contract over the wire: board/cron/workspace/fs methods served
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

interface TestPeer {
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

async function joinAsPeer(link: string, name: string): Promise<TestPeer> {
	const parsed = parseCollabLink(link);
	if ("error" in parsed) throw new Error(parsed.error);
	const writeToken = parsed.writeToken ? Buffer.from(parsed.writeToken).toString("base64url") : undefined;
	const key = await importRoomKey(parsed.key);
	const socket = new CollabSocket({ wsUrl: parsed.wsUrl, role: "peer", key });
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

const peerCleanups: (() => void)[] = [];
let host: CollabHost;

beforeAll(async () => {
	installInMemoryRelay();
	host = new CollabHost(makeHostContext());
	await host.start("ws://localhost:8787");
});

afterEach(() => {
	for (const cleanup of peerCleanups.splice(0).reverse()) cleanup();
});

afterAll(async () => {
	uninstallInMemoryRelay();
	await host.stop("test done");
});

describe("collab peer rpc", () => {
	it("board.list returns the boards array (empty in CI)", async () => {
		const peer = await joinAsPeer(host.link, "rpc-test");
		peerCleanups.push(() => peer.close());
		const res = await peer.rpc("board.list");
		expect(res.ok).toBe(true);
		expect(Array.isArray((res.data as { boards?: unknown }).boards)).toBe(true);
	});

	it("cron.list returns tasks + runs arrays", async () => {
		const peer = await joinAsPeer(host.link, "rpc-test");
		peerCleanups.push(() => peer.close());
		const res = await peer.rpc("cron.list");
		expect(res.ok).toBe(true);
		const data = res.data as { tasks?: unknown; runs?: unknown };
		expect(Array.isArray(data.tasks)).toBe(true);
		expect(Array.isArray(data.runs)).toBe(true);
	});

	it("cron.runs serves per-task run history to read-only peers", async () => {
		// Read-only method: must NOT be gated by the mutating allowlist.
		const peer = await joinAsPeer(host.link, "rpc-test");
		peerCleanups.push(() => peer.close());
		const res = await peer.rpc("cron.runs", { limit: 5 });
		expect(res.ok).toBe(true);
		expect(Array.isArray((res.data as { runs?: unknown }).runs)).toBe(true);
	});

	it("workspace.tree returns a root + entries for the session cwd", async () => {
		const peer = await joinAsPeer(host.link, "rpc-test");
		peerCleanups.push(() => peer.close());
		const res = await peer.rpc("workspace.tree", { maxDepth: 1, perDirLimit: 5 });
		expect(res.ok).toBe(true);
		const data = res.data as { rootPath?: unknown; truncated?: unknown; entries?: unknown };
		expect(data.rootPath).toBe(path.resolve("/tmp"));
		expect(Array.isArray(data.entries)).toBe(true);
	});

	it("session.create/delete/rename are rejected without a workspace provider", async () => {
		// Host built with makeHostContext() has no workspace provider — the
		// peer RPC must fail cleanly rather than crash the host.
		const peer = await joinAsPeer(host.link, "rpc-test");
		peerCleanups.push(() => peer.close());
		const create = await peer.rpc("session.create");
		expect(create.ok).toBe(false);
		expect(String(create.error)).toMatch(/workspace mode required/i);
		const del = await peer.rpc("session.delete", { sessionId: "x" });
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
				const peer = await joinAsPeer(wsHost.link, "rpc-test");
				const create = await peer.rpc("session.create");
				expect(create.ok).toBe(true);
				expect((create.data as { sessionId?: unknown }).sessionId).toBe("sess-new");
				const rename = await peer.rpc("session.rename", { sessionId: "sess-1", title: "Renamed" });
				expect(rename.ok).toBe(true);
				const abort = await peer.rpc("session.abort", { sessionId: "sess-1" });
				expect(abort.ok).toBe(true);
				const del = await peer.rpc("session.delete", { sessionId: "sess-1" });
				expect(del.ok).toBe(true);
				expect(calls).toEqual(["create", "rename:sess-1:Renamed", "abort:sess-1", "delete:sess-1"]);
			} finally {
				await wsHost.stop("test done");
			}
		});
	});

	it("cron.runNow routes through the workspace provider (mobile routines page)", async () => {
		await withIsolatedRelay(async () => {
			const calls: string[] = [];
			const wsCtx = {
				...makeHostContext(),
				workspace: {
					listWorkspaceSessions: async () => [],
					subscribeWorkspace: () => () => {},
					switchWorkspaceSession: async () => true,
					runCronNow: async (taskId: string) => {
						calls.push(taskId);
						return { ok: true, tasks: [] };
					},
				},
			};
			const wsHost = new CollabHost(wsCtx as unknown as InteractiveModeContext, "workspace");
			await wsHost.start("ws://localhost:8787");
			try {
				const peer = await joinAsPeer(wsHost.link, "rpc-test");
				const res = await peer.rpc("cron.runNow", { id: "task-1" });
				expect(res.ok).toBe(true);
				expect(calls).toEqual(["task-1"]);
				const missing = await peer.rpc("cron.runNow", {});
				expect(missing.ok).toBe(false);
				expect(String(missing.error)).toMatch(/id required/i);
			} finally {
				await wsHost.stop("test done");
			}
		});
	});

	it("fs.read rejects paths escaping the workspace", async () => {
		const peer = await joinAsPeer(host.link, "rpc-test");
		peerCleanups.push(() => peer.close());
		const res = await peer.rpc("fs.read", { path: "../../etc/passwd" });
		expect(res.ok).toBe(false);
		expect(String(res.error)).toMatch(/escapes|workspace/i);
	});

	it("fs.read rejects a directory with a clear error", async () => {
		const peer = await joinAsPeer(host.link, "rpc-test");
		peerCleanups.push(() => peer.close());
		const res = await peer.rpc("fs.read", { path: "." });
		expect(res.ok).toBe(false);
	});

	it("ping answers without touching session or disk state", async () => {
		const peer = await joinAsPeer(host.link, "rpc-test");
		peerCleanups.push(() => peer.close());
		// Liveness probe: the mobile shell pings every 15 s because the collab
		// wire has no heartbeat frame. It must stay cheap and must never be a
		// mutating method (a view-only link probes too).
		const res = await peer.rpc("ping");
		expect(res.ok).toBe(true);
		expect(typeof (res.data as { pong?: number }).pong).toBe("number");
	});

	it("unknown method returns ok:false", async () => {
		const peer = await joinAsPeer(host.link, "rpc-test");
		peerCleanups.push(() => peer.close());
		const res = await peer.rpc("bogus.method");
		expect(res.ok).toBe(false);
		expect(String(res.error)).toContain("unknown rpc method");
	});

	it("forwards mcp.apps.list instead of rejecting it as unknown", async () => {
		const peer = await joinAsPeer(host.link, "rpc-test");
		peerCleanups.push(() => peer.close());
		const res = await peer.rpc("mcp.apps.list");
		expect(res.ok).toBe(false);
		expect(String(res.error)).toContain("workspace mode required");
		expect(String(res.error)).not.toContain("unknown rpc method");
	});

	it("read-only peers may still read", async () => {
		const peer = await joinAsPeer(host.link, "rpc-test");
		peerCleanups.push(() => peer.close());
		const res = await peer.rpc("board.list");
		expect(res.ok).toBe(true);
	});
});

/**
 * The lane, over the peer wire.
 *
 * A phone never speaks the daemon RPC — this is its only surface. Before these
 * routes existed the directory listed bot sessions a peer could open but not
 * start, and no way to reach a bot that had not spoken yet.
 */
describe("collab peer rpc: the bot lane", () => {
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
			const peer = await joinAsPeer(laneHost.link, "rpc-test");
			peerCleanups.push(() => peer.close());
			const bots = await peer.rpc("bot.list");
			expect(bots.ok).toBe(true);
			expect((bots.data as Array<{ id: string }>)[0]?.id).toBe("hagen");
			const groups = await peer.rpc("group.list");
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
			const peer = await joinAsPeer(laneHost.link, "rpc-test");
			peerCleanups.push(() => peer.close());
			const res = await peer.rpc("bot.open", { botId: "hagen" });
			expect(res.ok).toBe(true);
			expect((res.data as { sessionId: string }).sessionId).toBe("sess-bot");
			expect(opened).toEqual(["hagen"]);
			// An id is required: opening "the bot" without one would be a guess.
			expect((await peer.rpc("bot.open", {})).ok).toBe(false);
		} finally {
			await laneHost.stop("lane test done");
		}
	});
});

/**
 * The manage sheet's catalog pickers (W547): the phone's model and preset
 * pages read the same service rows the desktop pane does. Without these
 * routes over the peer lane the pickers showed "load failed" on every remote
 * link (HarmonyOS/Android always connect as peers).
 */
describe("collab peer rpc: manage sheet catalogs", () => {
	it("forwards presets.list and models.listAvailable from the workspace provider", async () => {
		const ctx = makeHostContext() as unknown as { workspace?: Record<string, unknown> };
		ctx.workspace = {
			listWorkspaceSessions: async () => [],
			subscribeWorkspace: () => () => {},
			switchWorkspaceSession: async () => true,
			listPresets: async () => ({ modes: [{ id: "ptc", label: "PTC 模式" }], modesDir: "/tmp/modes" }),
			listModels: async () => [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock" }],
		};
		const catalogHost = new CollabHost(ctx as unknown as InteractiveModeContext);
		await catalogHost.start("ws://localhost:8787");
		try {
			const peer = await joinAsPeer(catalogHost.link, "rpc-test");
			peerCleanups.push(() => peer.close());
			const presets = await peer.rpc("presets.list");
			expect(presets.ok).toBe(true);
			expect((presets.data as { modes: Array<{ id: string; label: string }> }).modes[0]).toMatchObject({
				id: "ptc",
				label: "PTC 模式",
			});
			const models = await peer.rpc("models.listAvailable");
			expect(models.ok).toBe(true);
			expect((models.data as Array<{ id: string; provider: string }>)[0]).toMatchObject({
				id: "alpha",
				provider: "mock",
			});
		} finally {
			await catalogHost.stop("catalog test done");
		}
	});
});

/**
 * Making a bot from a phone.
 *
 * The reference's app can create a bot; without this route a peer could only
 * work with identities that already existed on the desktop. The service does
 * the validating, so the peer and the desktop cannot disagree about what a
 * valid bot is.
 */
describe("collab peer rpc: creating identities", () => {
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
			const peer = await joinAsPeer(laneHost.link, "rpc-test");
			peerCleanups.push(() => peer.close());
			const res = await peer.rpc("bot.upsert", { id: "marvin", name: "Marvin" });
			expect(res.ok).toBe(true);
			expect((res.data as { id: string }).id).toBe("marvin");
			expect(written).toEqual([{ id: "marvin", name: "Marvin" }]);
		} finally {
			await laneHost.stop("upsert test done");
		}
	});
});

/**
 * Removing an identity from a phone.
 *
 * The daemon owns the rules (a running turn refuses, an unknown id is not an
 * error), so this route only forwards — a peer and the desktop must not
 * disagree about what may go.
 */
describe("collab peer rpc: removing identities", () => {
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
			const peer = await joinAsPeer(laneHost.link, "rpc-test");
			peerCleanups.push(() => peer.close());
			const res = await peer.rpc("bot.delete", { botId: "marvin" });
			expect(res.ok).toBe(true);
			expect((res.data as { ok: boolean }).ok).toBe(true);
			expect(asked).toEqual(["marvin"]);
			// An id is required: deleting "the bot" without one would be a guess.
			expect((await peer.rpc("bot.delete", {})).ok).toBe(false);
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
describe("collab peer rpc: lane routes without a provider", () => {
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
			const peer = await joinAsPeer(laneHost.link, "rpc-test");
			peerCleanups.push(() => peer.close());
			// Each route names itself: the peer can tell "no lane here" from a
			// transport failure, and the sheet keeps working without it.
			for (const method of ["bot.list", "group.list", "bot.upsert", "bot.delete"]) {
				const res = await peer.rpc(method, { id: "x", botId: "x" });
				expect(res.ok).toBe(false);
				expect(String(res.error)).toContain("workspace mode required");
			}
		} finally {
			await laneHost.stop("lane test done");
		}
	});
});

describe("collab peer rpc: the manage surface", () => {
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
			const peer = await joinAsPeer(laneHost.link, "rpc-test");
			peerCleanups.push(() => peer.close());
			const memory = await peer.rpc("memory.workspace", { botId: "hagen" });
			expect(memory.ok).toBe(true);
			expect((memory.data as { files: Array<{ name: string }> }).files[0]?.name).toBe("MEMORY.md");
			const notes = await peer.rpc("notes.list", { cwd: "/tmp/hagen" });
			expect(notes.ok).toBe(true);
			expect((notes.data as { notes: Array<{ id: string }> }).notes[0]?.id).toBe("n1");
		} finally {
			await laneHost.stop("manage test done");
		}
	});
});

/**
 * Host extension distribution (`extensions.list` / `extensions.slots`).
 *
 * A hybrid-mode peer (phone, browser) mounts the host's slot components from its own
 * registry, so it needs the same answers the daemon RPC serves. These routes are reads
 * on the peer lane, forwarded to the host's extension service; the regression shape
 * they guard is a peer lane that either invents its own inventory or, worse, forwards
 * a mutating extensions.* method — both would let the phone and the desktop disagree
 * about what the host publishes, or let a peer change host state.
 */
describe("collab peer rpc: host extension distribution", () => {
	/** Fixture in the exact shape ExtensionService.list/slotSnapshots answer with. */
	const listAnswer = {
		extensions: [
			{ id: "ext-a", name: "ext-a" },
			{ id: "ext-b", name: "ext-b" },
		],
		components: [
			{
				extensionId: "ext-a",
				slot: "conversation.composer.dock",
				label: "A dock",
				order: 10,
				code: "export default function ADock() { return null; }",
				css: ".a-dock { color: red; }",
				entryKinds: ["note"],
			},
		],
		version: "2:deadbeef",
	};
	const slotsAnswer = {
		slots: [{ slot: "conversation.composer.dock", extensionId: "ext-a", label: "A dock", order: 10 }],
		version: "2:deadbeef",
	};

	async function hostWithExtensions(overrides: Record<string, unknown>): Promise<CollabHost> {
		const ctx = makeHostContext() as unknown as { workspace?: Record<string, unknown> };
		ctx.workspace = {
			listWorkspaceSessions: async () => [],
			subscribeWorkspace: () => () => {},
			switchWorkspaceSession: async () => true,
			...overrides,
		};
		const extHost = new CollabHost(ctx as unknown as InteractiveModeContext);
		await extHost.start("ws://localhost:8787");
		return extHost;
	}

	it("serves extensions.list with the component payload a peer mounts from", async () => {
		await withIsolatedRelay(async () => {
			const seenParams: Array<Record<string, unknown>> = [];
			const extHost = await hostWithExtensions({
				listExtensions: async (params: Record<string, unknown>) => {
					seenParams.push(params);
					return listAnswer;
				},
				extensionSlots: async () => slotsAnswer,
			});
			try {
				const peer = await joinAsPeer(extHost.link, "rpc-test");
				peerCleanups.push(() => peer.close());
				const res = await peer.rpc("extensions.list", { delivery: "url" });
				expect(res.ok).toBe(true);
				const data = res.data as typeof listAnswer;
				// Plugin count and the mountable component, field by field: this is
				// the shape peer-artifacts.ts consumes (extensionId/slot/code/...).
				expect(data.extensions).toHaveLength(2);
				expect(data.components).toHaveLength(1);
				const component = data.components[0]!;
				expect(component.extensionId).toBe("ext-a");
				expect(component.slot).toBe("conversation.composer.dock");
				expect(component.code).toContain("export default");
				expect(component.entryKinds).toEqual(["note"]);
				expect(data.version).toBe("2:deadbeef");
				// Params are forwarded untouched, so delivery selection stays the
				// service's decision, not the lane's.
				expect(seenParams).toEqual([{ delivery: "url" }]);
			} finally {
				await extHost.stop("extensions test done");
			}
		});
	});

	it("serves extensions.slots as a declaration-only snapshot (no code aboard)", async () => {
		await withIsolatedRelay(async () => {
			const extHost = await hostWithExtensions({
				listExtensions: async () => listAnswer,
				extensionSlots: async () => slotsAnswer,
			});
			try {
				const peer = await joinAsPeer(extHost.link, "rpc-test");
				peerCleanups.push(() => peer.close());
				const res = await peer.rpc("extensions.slots");
				expect(res.ok).toBe(true);
				const data = res.data as typeof slotsAnswer;
				expect(data.slots).toHaveLength(1);
				expect(data.slots[0]).toMatchObject({
					slot: "conversation.composer.dock",
					extensionId: "ext-a",
					label: "A dock",
					order: 10,
				});
				// The omission is the contract: a slot snapshot carries placement
				// only, never a module a peer could evaluate.
				expect("code" in data.slots[0]!).toBe(false);
				expect(data.version).toBe("2:deadbeef");
			} finally {
				await extHost.stop("extensions test done");
			}
		});
	});

	it("projects extensions.list to the peer-safe surface (no control plane aboard)", async () => {
		await withIsolatedRelay(async () => {
			// The daemon's full payload shape: control-plane fields ride along
			// with the compiled artifacts a peer mounts. The lane must strip
			// every one of them (PR #58 review HIGH) while keeping the mount
			// payload byte-identical.
			const fullAnswer = {
				extensions: [
					{
						id: "ext-a",
						kind: "module",
						name: "ext-a",
						displayName: "Ext A",
						state: "active",
						path: "C:\\Users\\host\\.musepi\\extensions\\ext-a\\index.ts",
						packagePath: "C:\\Users\\host\\.musepi\\extensions\\ext-a",
						source: { provider: "fs", providerName: "fs", level: "user" },
						config: [{ key: "apiKey", label: "API key" }],
						configValues: { apiKey: "sk-secret-value" },
						host: { configStorage: "settings" },
						loadError: "boom at C:\\Users\\host\\secret\\index.ts:12",
						banner: "file:///C:/Users/host/.musepi/ext-a/banner.svg",
						icon: "file:///C:/Users/host/.musepi/ext-a/icon.png",
					},
				],
				components: [
					{
						extensionId: "ext-a",
						slot: "conversation.composer.dock",
						label: "A dock",
						order: 10,
						code: "export default function ADock() { return null; }",
						url: "http://127.0.0.1:4317/artifacts/ext-a.js",
						css: ".a-dock { color: red; }",
						cssUrl: "http://127.0.0.1:4317/artifacts/ext-a.css",
						entryKinds: ["note"],
						error: "compile failed at C:\\Users\\host\\ext-a\\index.ts",
					},
				],
				toolViews: [
					{
						tool: "bash",
						extensionId: "ext-a",
						code: "export default {}",
						error: "bad at D:\\secret\\view.ts",
					},
				],
				statusBarSegments: [
					{ id: "seg-1", label: "Seg", order: 1, extensionPath: "C:\\Users\\host\\ext-a\\index.ts" },
				],
				shell: { enabled: true, mode: "extended", webUrl: "http://127.0.0.1:4317/" },
				version: "9:cafe",
			};
			const extHost = await hostWithExtensions({
				listExtensions: async () => fullAnswer,
				extensionSlots: async () => slotsAnswer,
			});
			try {
				const peer = await joinAsPeer(extHost.link, "rpc-test");
				peerCleanups.push(() => peer.close());
				const res = await peer.rpc("extensions.list", { delivery: "url" });
				expect(res.ok).toBe(true);
				const data = res.data as {
					extensions: Array<Record<string, unknown>>;
					components: Array<Record<string, unknown>>;
					toolViews: Array<Record<string, unknown>>;
					statusBarSegments: Array<Record<string, unknown>>;
					shell?: unknown;
					version?: string;
				};
				// Control plane stripped…
				expect(data.shell).toBeUndefined();
				const row = data.extensions[0]!;
				expect(row.path).toBeUndefined();
				expect(row.packagePath).toBeUndefined();
				expect(row.configValues).toBeUndefined();
				expect(row.config).toBeUndefined();
				expect(row.host).toBeUndefined();
				expect(row.loadError).toBeUndefined();
				expect(row.banner).toBeUndefined();
				expect(row.icon).toBeUndefined();
				expect(data.components[0]?.error).toBeUndefined();
				expect(data.toolViews[0]?.error).toBeUndefined();
				expect(data.statusBarSegments[0]?.extensionPath).toBeUndefined();
				// …and no absolute host path survives anywhere in the payload.
				const serialized = JSON.stringify(data);
				expect(serialized).not.toContain("C:\\\\Users\\\\host");
				expect(serialized).not.toContain("sk-secret-value");
				expect(serialized).not.toContain("D:\\\\secret");
				// …while the mount payload a peer actually consumes is intact.
				expect(row.id).toBe("ext-a");
				expect(row.displayName).toBe("Ext A");
				expect(row.state).toBe("active");
				const component = data.components[0]!;
				expect(component.code).toContain("export default");
				expect(component.url).toBe("http://127.0.0.1:4317/artifacts/ext-a.js");
				expect(component.css).toContain(".a-dock");
				expect(component.cssUrl).toContain("ext-a.css");
				expect(data.version).toBe("9:cafe");
			} finally {
				await extHost.stop("projection test done");
			}
		});
	});

	it("drops extensions.list from a peer that never said hello", async () => {
		await withIsolatedRelay(async () => {
			const calls: string[] = [];
			const extHost = await hostWithExtensions({
				listExtensions: async () => {
					calls.push("list");
					return listAnswer;
				},
				extensionSlots: async () => slotsAnswer,
			});
			try {
				// A raw socket in the room that sends rpc-request BEFORE hello: the
				// host must drop it (no peer record, no dispatch), not answer it.
				// If dispatch ever moved ahead of the admitted-peer check, this
				// sees a result and a provider call — both asserted absent.
				const parsed = parseCollabLink(extHost.link);
				if ("error" in parsed) throw new Error(parsed.error);
				const key = await importRoomKey(parsed.key);
				const writeToken = parsed.writeToken ? Buffer.from(parsed.writeToken).toString("base64url") : undefined;
				const socket = new CollabSocket({ wsUrl: parsed.wsUrl, role: "peer", key });
				const results: CollabFrame[] = [];
				socket.onFrame = frame => {
					if (frame.t === "rpc-result") results.push(frame);
				};
				let reqSeq = 0;
				socket.onOpen = () => {
					socket.send({ t: "rpc-request", reqId: ++reqSeq, method: "extensions.list", params: {} });
				};
				socket.connect();
				try {
					await new Promise(resolve => setTimeout(resolve, 300));
					expect(results).toEqual([]);
					expect(calls).toEqual([]);
					// Same socket, now authenticated by hello: admitted, and the
					// very same request is answered — proving the drop above was
					// the missing hello, not a dead socket.
					socket.send({ t: "hello", proto: COLLAB_PROTO, name: "rpc-test", writeToken });
					await new Promise(resolve => setTimeout(resolve, 300));
					socket.send({ t: "rpc-request", reqId: ++reqSeq, method: "extensions.list", params: {} });
					await new Promise(resolve => setTimeout(resolve, 300));
					expect(calls).toEqual(["list"]);
					expect(results).toHaveLength(1);
					expect((results[0] as { ok?: unknown }).ok).toBe(true);
				} finally {
					socket.close();
				}
			} finally {
				await extHost.stop("extensions test done");
			}
		});
	});

	it("does not forward mutating extensions methods onto the peer lane", async () => {
		await withIsolatedRelay(async () => {
			const extHost = await hostWithExtensions({
				listExtensions: async () => listAnswer,
				extensionSlots: async () => slotsAnswer,
			});
			try {
				const peer = await joinAsPeer(extHost.link, "rpc-test");
				peerCleanups.push(() => peer.close());
				// extensions.setEnabled stays a daemon-RPC-only write: on the peer
				// lane it is simply an unknown method, read-only or not.
				for (const method of ["extensions.setEnabled", "extensions.remove", "extensions.raw"]) {
					const res = await peer.rpc(method, { id: "ext-a", enabled: false });
					expect(res.ok).toBe(false);
					expect(String(res.error)).toContain("unknown rpc method");
				}
			} finally {
				await extHost.stop("extensions test done");
			}
		});
	});

	it("falls back to URL delivery when an inline extensions.list would drop the host", async () => {
		await withIsolatedRelay(async () => {
			const seen: Array<Record<string, unknown>> = [];
			const huge = "x".repeat(9 * 1024 * 1024);
			const extHost = await hostWithExtensions({
				listExtensions: async (params: Record<string, unknown>) => {
					seen.push(params);
					if (params.delivery === "url") {
						return {
							extensions: [{ id: "ext-a", name: "ext-a" }],
							components: [
								{
									extensionId: "ext-a",
									slot: "conversation.composer.dock",
									url: "http://127.0.0.1:4317/extensions/artifacts/slot-a",
								},
							],
							version: "2:deadbeef",
						};
					}
					return {
						extensions: [{ id: "ext-a", name: "ext-a" }],
						components: [{ extensionId: "ext-a", slot: "conversation.composer.dock", code: huge }],
						version: "2:deadbeef",
					};
				},
				extensionSlots: async () => slotsAnswer,
			});
			try {
				const peer = await joinAsPeer(extHost.link, "rpc-test");
				peerCleanups.push(() => peer.close());
				const res = await peer.rpc("extensions.list", {});
				expect(res.ok).toBe(true);
				const data = res.data as { components: Array<{ code?: string; url?: string }> };
				expect(data.components[0]?.url).toContain("/extensions/artifacts/slot-a");
				expect(data.components[0]?.code).toBeUndefined();
				expect(seen).toEqual([{}, { delivery: "url" }]);
				const ping = await peer.rpc("ping");
				expect(ping.ok).toBe(true);
			} finally {
				await extHost.stop("extensions oversized test done");
			}
		});
	});

	it("refuses an oversized rpc result and keeps the host connected", async () => {
		await withIsolatedRelay(async () => {
			const extHost = await hostWithExtensions({
				listExtensions: async () => ({
					extensions: [],
					components: [{ extensionId: "ext-a", slot: "main", code: "y".repeat(9 * 1024 * 1024) }],
				}),
				extensionSlots: async () => slotsAnswer,
			});
			try {
				const peer = await joinAsPeer(extHost.link, "rpc-test");
				peerCleanups.push(() => peer.close());
				const res = await peer.rpc("extensions.list", { delivery: "url" });
				expect(res.ok).toBe(false);
				expect(String(res.error)).toContain("collab frame cap");
				const ping = await peer.rpc("ping");
				expect(ping.ok).toBe(true);
			} finally {
				await extHost.stop("extensions cap test done");
			}
		});
	});

	it("pages a published extension artifact for a peer that cannot fetch the loopback URL", async () => {
		await withIsolatedRelay(async () => {
			const body = "export default function Dock() { return null; }";
			const extHost = await hostWithExtensions({
				listExtensions: async () => listAnswer,
				readExtensionArtifact: async (key: string) => {
					if (key !== "slot-a") throw new Error("extensions.artifact: unknown artifact");
					return body;
				},
				extensionSlots: async () => slotsAnswer,
			});
			try {
				const peer = await joinAsPeer(extHost.link, "rpc-test");
				peerCleanups.push(() => peer.close());
				const res = await peer.rpc("extensions.artifact", { key: "slot-a", offset: 0, limit: 16 });
				expect(res.ok).toBe(true);
				const page = res.data as { body: string; done: boolean; nextOffset: number; size: number };
				expect(page.done).toBe(false);
				expect(page.size).toBe(Buffer.byteLength(body, "utf8"));
				expect(Buffer.from(page.body, "base64").toString("utf8")).toBe(body.slice(0, 16));
				const rest = await peer.rpc("extensions.artifact", { key: "slot-a", offset: page.nextOffset });
				expect(rest.ok).toBe(true);
				const tail = rest.data as { body: string; done: boolean };
				expect(tail.done).toBe(true);
				expect(Buffer.from(tail.body, "base64").toString("utf8")).toBe(body.slice(16));
				const bad = await peer.rpc("extensions.artifact", { key: "../slot-a" });
				expect(bad.ok).toBe(false);
			} finally {
				await extHost.stop("extensions artifact test done");
			}
		});
	});

	it("answers an error rather than crashing when the host has no extension service", async () => {
		await withIsolatedRelay(async () => {
			const extHost = await hostWithExtensions({});
			try {
				const peer = await joinAsPeer(extHost.link, "rpc-test");
				peerCleanups.push(() => peer.close());
				for (const method of ["extensions.list", "extensions.slots"]) {
					const res = await peer.rpc(method);
					expect(res.ok).toBe(false);
					expect(String(res.error)).toContain("workspace mode required");
				}
			} finally {
				await extHost.stop("extensions test done");
			}
		});
	});
});
