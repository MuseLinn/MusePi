import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { importRoomKey } from "@musepi/pi-coding-agent/collab/crypto";
import { CollabDeviceDirectory, CollabDeviceRevokedError } from "@musepi/pi-coding-agent/collab/device-directory";
import { CollabHost } from "@musepi/pi-coding-agent/collab/host";
import { COLLAB_PROTO, type CollabFrame, parseCollabLink } from "@musepi/pi-coding-agent/collab/protocol";
import { CollabSocket } from "@musepi/pi-coding-agent/collab/relay-client";
import { RemoteAccessGrantStore } from "@musepi/pi-coding-agent/daemon/access-grants";
import { BotService } from "@musepi/pi-coding-agent/daemon/services/bot-service";
import { GroupService } from "@musepi/pi-coding-agent/daemon/services/group-service";
import { TerminalService } from "@musepi/pi-coding-agent/daemon/services/terminal-service";
import { isAllowedLanPairOrigin } from "@musepi/pi-coding-agent/daemon/ws-transport";
import type { InteractiveModeContext } from "@musepi/pi-coding-agent/modes/types";
import type { ToolApprovalRequest } from "@musepi/pi-wire";
import { installInMemoryRelay, uninstallInMemoryRelay, withIsolatedRelay } from "./helpers/in-memory-relay";

const tempDirs: string[] = [];
afterEach(() => {
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

const FILTERED: Record<string, true> = {
	state: true,
	agents: true,
	entry: true,
	event: true,
	bus: true,
	"snapshot-chunk": true,
	workspace: true,
};

async function joinPeer(
	link: string,
	write: boolean,
): Promise<{
	socket: CollabSocket;
	rpc(method: string, params?: unknown): Promise<CollabFrame & { t: "rpc-result" }>;
	nextFrame(): Promise<CollabFrame>;
}> {
	const parsed = parseCollabLink(link);
	if ("error" in parsed) throw new Error(parsed.error);
	const key = await importRoomKey(parsed.key);
	const writeToken = write && parsed.writeToken ? Buffer.from(parsed.writeToken).toString("base64url") : undefined;
	const socket = new CollabSocket({ wsUrl: parsed.wsUrl, role: "peer", key });
	const queue: CollabFrame[] = [];
	const waiters: ((frame: CollabFrame) => void)[] = [];
	socket.onFrame = frame => {
		if (FILTERED[frame.t]) return;
		const waiter = waiters.shift();
		if (waiter) waiter(frame);
		else queue.push(frame);
	};
	socket.onOpen = () =>
		socket.send({ t: "hello", proto: COLLAB_PROTO, name: write ? "writer" : "reader", writeToken });
	socket.connect();
	const nextFrame = (): Promise<CollabFrame> => {
		const queued = queue.shift();
		if (queued) return Promise.resolve(queued);
		const { promise, resolve } = Promise.withResolvers<CollabFrame>();
		waiters.push(resolve);
		return promise;
	};
	let seq = 0;
	const rpc = async (method: string, params?: unknown): Promise<CollabFrame & { t: "rpc-result" }> => {
		const reqId = ++seq;
		socket.send({ t: "rpc-request", reqId, method, params });
		let frame = await nextFrame();
		while (frame.t !== "rpc-result") frame = await nextFrame();
		return frame as CollabFrame & { t: "rpc-result" };
	};
	return { socket, rpc, nextFrame };
}

function makeCtx(cwd: string, workspace?: Record<string, unknown>): InteractiveModeContext {
	return {
		settings: { get: () => "" },
		sessionManager: {
			getSessionId: () => "sess-1",
			getCwd: () => cwd,
			snapshotForReplication: () => ({
				header: { type: "session", id: "sess-1", timestamp: new Date().toISOString(), cwd },
				entries: [],
			}),
			onEntryAppended: undefined,
		},
		session: {
			isStreaming: false,
			queuedMessageCount: 0,
			sessionName: "wave1",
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
		workspace,
	} as unknown as InteractiveModeContext;
}

describe("Wave 1 collab security & persistence contracts", () => {
	it("isAllowedLanPairOrigin admits native/loopback origins and rejects cross-origin web pages", () => {
		expect(isAllowedLanPairOrigin(undefined)).toBe(true);
		expect(isAllowedLanPairOrigin("")).toBe(true);
		expect(isAllowedLanPairOrigin("https://localhost")).toBe(true);
		expect(isAllowedLanPairOrigin("http://127.0.0.1:5173")).toBe(true);
		expect(isAllowedLanPairOrigin("capacitor://localhost")).toBe(true);
		expect(isAllowedLanPairOrigin("https://evil.example")).toBe(false);
		expect(isAllowedLanPairOrigin("null")).toBe(false);
		expect(isAllowedLanPairOrigin("capacitor://evil.example")).toBe(false);
	});

	it("persists CollabDeviceDirectory revocation digests and token digests without raw secrets", () => {
		const file = path.join(makeTempDir("collab-dev-"), "collab-devices.json");
		const dir1 = new CollabDeviceDirectory(() => 1000, file);
		dir1.bind(1, { id: "secret-phone-1234" }, "Phone", true);
		const token = dir1.issueDeviceToken(1);
		expect(dir1.revoke("secret-phone-1234")).toEqual([1]);

		const raw = fs.readFileSync(file, "utf8");
		expect(raw).not.toContain("secret-phone-1234");
		expect(raw).not.toContain(token);

		const dir2 = new CollabDeviceDirectory(() => 2000, file);
		expect(dir2.isRevoked("secret-phone-1234")).toBe(true);
		expect(() => dir2.bind(2, { id: "secret-phone-1234" }, "Phone", true)).toThrow(CollabDeviceRevokedError);
		expect(() => dir2.bind(3, { id: "brand-new-9999", token }, "Spoof", true)).toThrow(CollabDeviceRevokedError);
	});

	it("persists RemoteAccessGrantStore grants as hashed digests plus cookie key", () => {
		const file = path.join(makeTempDir("grants-persist-"), "remote-access-grants.json");
		const store1 = new RemoteAccessGrantStore(() => 1000, file);
		const cookieKey1 = store1.getOrCreateCookieKey();
		const { grant, token } = store1.createGrant({ name: "Tablet", scope: "viewer" });

		const raw = fs.readFileSync(file, "utf8");
		expect(raw).not.toContain(token);

		const store2 = new RemoteAccessGrantStore(() => 2000, file);
		expect(store2.getOrCreateCookieKey().equals(cookieKey1)).toBe(true);
		expect(store2.authenticateToken(token)).toEqual({ id: grant.id, scope: "viewer" });

		store2.revoke(grant.id);
		const store3 = new RemoteAccessGrantStore(() => 3000, file);
		expect(store3.authenticateToken(token)).toBeNull();
		expect(store3.isGrantActive(grant.id)).toBeNull();
	});
});

describe("Wave 1 unified RPC, group routing & approval/ask/handoff contracts", () => {
	it("registers bot.open and group.open on daemon services idempotently", async () => {
		const dir = makeTempDir("bot-group-open-");
		const bots = new BotService(dir, {
			botSession: () => null,
			deleteSession: async () => {},
			ensureBotSession: async botId => `bot-sess:${botId}`,
		});
		expect(await bots.open({ botId: "alpha" })).toEqual({ sessionId: "bot-sess:alpha" });
		expect(await bots.open({ id: "alpha" })).toEqual({ sessionId: "bot-sess:alpha" });

		const groups = new GroupService(dir, {
			groupSession: () => null,
			deleteSession: async () => {},
			roomSession: async groupId => `grp-sess:${groupId}`,
		});
		expect(await groups.open({ groupId: "design" })).toEqual({ sessionId: "grp-sess:design" });
		expect(await groups.open({ id: "design" })).toEqual({ sessionId: "grp-sess:design" });
	});

	it("accepts botId/id and groupId/id, routes group.send & group prompts, and enforces read-only gating", async () => {
		installInMemoryRelay();
		try {
			await withIsolatedRelay(async () => {
				const cwd = makeTempDir("collab-rpc-");
				const calls: string[] = [];
				const host = new CollabHost(
					makeCtx(cwd, {
						listWorkspaceSessions: async () => [],
						subscribeWorkspace: () => () => {},
						switchWorkspaceSession: async () => true,
						deleteBot: async (id: string) => {
							calls.push(`bot.delete:${id}`);
							return true;
						},
						deleteGroup: async (id: string) => {
							calls.push(`group.delete:${id}`);
							return true;
						},
						sendGroup: async (params: Record<string, unknown>) => {
							calls.push(`group.send:${params.id}:${params.text}`);
							return { ok: true };
						},
						getFocusedSessionOwner: () => ({ kind: "group", id: "room-a" }),
						invokeRpc: async (method: string, params: Record<string, unknown>) => {
							calls.push(`rpc:${method}:${JSON.stringify(params)}`);
							return { method, ok: true };
						},
					}),
				);
				await host.start("ws://localhost:8787");
				try {
					const writer = await joinPeer(host.link, true);
					const reader = await joinPeer(host.link, false);
					try {
						const ping = await writer.rpc("ping");
						expect(ping.ok).toBe(true);
						expect((ping.data as { ok?: boolean; ts?: number }).ok).toBe(true);
						expect(typeof (ping.data as { ts?: number }).ts).toBe("number");

						expect((await writer.rpc("bot.delete", { botId: "b1" })).ok).toBe(true);
						expect((await writer.rpc("bot.delete", { id: "b2" })).ok).toBe(true);
						expect((await writer.rpc("group.delete", { groupId: "g1" })).ok).toBe(true);
						expect((await writer.rpc("group.delete", { id: "g2" })).ok).toBe(true);
						expect((await writer.rpc("group.send", { groupId: "room-a", text: "hi team" })).ok).toBe(true);

						writer.socket.send({ t: "prompt", text: "via prompt" });
						await new Promise(resolve => setTimeout(resolve, 60));

						expect((await reader.rpc("git.status")).ok).toBe(true);
						expect((await reader.rpc("git.stage", { files: ["a.ts"] })).ok).toBe(false);
						expect((await reader.rpc("group.send", { id: "room-a", text: "no" })).ok).toBe(false);
						expect(
							(await writer.rpc("session.reactions.toggle", { sessionId: "s1", entryId: "e1", emoji: "👍" })).ok,
						).toBe(true);
						expect((await writer.rpc("workspace.tree", { cwd: path.join(cwd, "..") })).ok).toBe(false);

						expect(calls).toContain("bot.delete:b1");
						expect(calls).toContain("bot.delete:b2");
						expect(calls).toContain("group.delete:g1");
						expect(calls).toContain("group.delete:g2");
						expect(calls).toContain("group.send:room-a:hi team");
						expect(calls).toContain("group.send:room-a:via prompt");
						expect(calls).toContain("rpc:git.status:{}");
						expect(calls.some(c => c.startsWith("rpc:session.reactions.toggle:"))).toBe(true);
					} finally {
						writer.socket.close();
						reader.socket.close();
					}
				} finally {
					await host.stop("done");
				}
			});
		} finally {
			uninstallInMemoryRelay();
		}
	});

	it("forwards approval scope/note, ask-response, and handoff-response for writable peers", async () => {
		installInMemoryRelay();
		try {
			await withIsolatedRelay(async () => {
				const cwd = makeTempDir("collab-approvals-");
				const pending = new Map<string, ToolApprovalRequest>();
				const listeners = new Set<() => void>();
				const seen: string[] = [];
				const host = new CollabHost(
					makeCtx(cwd, {
						listWorkspaceSessions: async () => [],
						subscribeWorkspace: () => () => {},
						switchWorkspaceSession: async () => true,
						resolveApproval: async (
							requestId: string,
							approved: boolean,
							options?: { scope?: string; note?: string },
						) => {
							seen.push(`approval:${requestId}:${approved}:${options?.scope ?? ""}:${options?.note ?? ""}`);
							pending.delete(requestId);
							for (const fn of listeners) fn();
							return true;
						},
						resolveAsk: (requestId: string, answer: unknown) => {
							seen.push(`ask:${requestId}:${String(answer)}`);
							return true;
						},
						resolveHandoff: (requestId: string, decision: string) => {
							seen.push(`handoff:${requestId}:${decision}`);
							return true;
						},
					}),
					"session",
					{
						list: () => [...pending.values()],
						resolve: () => false,
						subscribe: listener => {
							listeners.add(listener);
							return () => listeners.delete(listener);
						},
					},
				);
				await host.start("ws://localhost:8787");
				try {
					const peer = await joinPeer(host.link, true);
					try {
						expect((await peer.nextFrame()).t).toBe("welcome");
						pending.set("req-1", { requestId: "req-1", tool: "bash", args: {}, prompt: "run ls" });
						for (const fn of listeners) fn();
						expect((await peer.nextFrame()).t).toBe("approval-request");

						peer.socket.send({
							t: "approval-response",
							requestId: "req-1",
							approved: true,
							scope: "session",
							note: "trusted",
						} as unknown as CollabFrame);
						peer.socket.send({
							t: "ask-response",
							requestId: "ask-1",
							answer: "Yes",
						} as unknown as CollabFrame);
						peer.socket.send({
							t: "handoff-response",
							requestId: "ho-1",
							decision: "done",
						} as unknown as CollabFrame);
						await new Promise(resolve => setTimeout(resolve, 60));

						expect(seen).toEqual(["approval:req-1:true:session:trusted", "ask:ask-1:Yes", "handoff:ho-1:done"]);
					} finally {
						peer.socket.close();
					}
				} finally {
					await host.stop("done");
				}
			});
		} finally {
			uninstallInMemoryRelay();
		}
	});

	it("forwards a pending dialog ask to a writable peer and resolves the peer answer", async () => {
		installInMemoryRelay();
		try {
			await withIsolatedRelay(async () => {
				const cwd = makeTempDir("collab-asks-");
				const pending = new Map<
					string,
					{ requestId: string; title: string; mode: "dialog"; questions: unknown[] }
				>();
				const listeners = new Set<() => void>();
				const seen: string[] = [];
				const host = new CollabHost(
					makeCtx(cwd, {
						listWorkspaceSessions: async () => [],
						subscribeWorkspace: () => () => {},
						switchWorkspaceSession: async () => true,
						resolveAsk: (requestId: string, answer: unknown) => {
							seen.push(`ask:${requestId}:${JSON.stringify(answer)}`);
							pending.delete(requestId);
							for (const fn of listeners) fn();
							return true;
						},
					}),
					"session",
					undefined,
					{
						list: () => [...pending.values()],
						subscribe: listener => {
							listeners.add(listener);
							return () => listeners.delete(listener);
						},
					},
				);
				await host.start("ws://localhost:8787");
				try {
					const peer = await joinPeer(host.link, true);
					try {
						expect((await peer.nextFrame()).t).toBe("welcome");
						pending.set("ask-1", {
							requestId: "ask-1",
							title: "Layout",
							mode: "dialog",
							questions: [{ id: "layout", question: "Keep?", options: [{ label: "Yes" }] }],
						});
						for (const fn of listeners) fn();
						const frame = await peer.nextFrame();
						expect(frame.t).toBe("ask-request");
						peer.socket.send({
							t: "ask-response",
							requestId: "ask-1",
							answer: { kind: "submit", results: [] },
						} as unknown as CollabFrame);
						await new Promise(resolve => setTimeout(resolve, 60));
						expect(seen).toEqual(['ask:ask-1:{"kind":"submit","results":[]}']);
						expect((await peer.nextFrame()).t).toBe("ask-request-end");
					} finally {
						peer.socket.close();
					}
				} finally {
					await host.stop("done");
				}
			});
		} finally {
			uninstallInMemoryRelay();
		}
	});

	it("supports terminal.read tail slicing, forwards terminal-event frames, and cleans up on disconnect", async () => {
		const fakeCore = {
			get: (id: string) =>
				id === "term-1"
					? {
							id: "term-1",
							sessionId: "sess-1",
							origin: "user" as const,
							control: "user" as const,
							title: "Shell",
							cwd: "/tmp",
							cols: 80,
							rows: 24,
							state: "running" as const,
							createdAt: 1,
							agentReleased: false,
						}
					: undefined,
			rawTail: (id: string) => (id === "term-1" ? "0123456789abcdef" : ""),
		};
		const termService = new TerminalService(
			{ nextSeq: () => 1, emit: () => {}, settings: async () => null },
			{ sessionTerminals: fakeCore as never },
		);
		const snap = await termService.read({ id: "term-1", maxChars: 6 });
		expect(snap).toEqual({
			id: "term-1",
			data: "abcdef",
			state: "running",
			control: "user",
			origin: "user",
			agentReleased: false,
			title: "Shell",
			sessionId: "sess-1",
		});
		await expect(termService.read({ id: "missing" })).rejects.toThrow(/Unknown terminal/);

		installInMemoryRelay();
		try {
			await withIsolatedRelay(async () => {
				const cwd = makeTempDir("collab-term-");
				const seenPeers: Array<number | undefined> = [];
				const disconnected: number[] = [];
				const host = new CollabHost(
					makeCtx(cwd, {
						listWorkspaceSessions: async () => [],
						subscribeWorkspace: () => () => {},
						switchWorkspaceSession: async () => true,
						invokeRpc: async (method: string, params: Record<string, unknown>, fromPeer?: number) => {
							seenPeers.push(fromPeer);
							if (method === "terminal.read") {
								return await termService.read(params as { id?: string; maxChars?: number });
							}
							return { ok: true };
						},
						onPeerDisconnected: (peerId: number) => {
							disconnected.push(peerId);
						},
					}),
				);
				await host.start("ws://localhost:8787");
				try {
					const reader = await joinPeer(host.link, false);
					expect((await reader.nextFrame()).t).toBe("welcome");
					const res = await reader.rpc("terminal.read", { id: "term-1", maxChars: 4 });
					expect(res.ok).toBe(true);
					expect((res.data as { data?: string }).data).toBe("cdef");
					expect(seenPeers[0]).toBe(1);

					host.sendFrameToPeer(1, {
						t: "terminal-event",
						kind: "terminal-output",
						seq: 7,
						payload: { id: "term-1", data: "hi\n" },
					} as unknown as CollabFrame);
					const pushed = (await reader.nextFrame()) as unknown as {
						t: string;
						kind: string;
						seq: number;
						payload: { id: string; data: string };
					};
					expect(pushed).toEqual({
						t: "terminal-event",
						kind: "terminal-output",
						seq: 7,
						payload: { id: "term-1", data: "hi\n" },
					});
					reader.socket.close();
				} finally {
					await host.stop("done");
				}
				expect(disconnected).toContain(1);
			});
		} finally {
			uninstallInMemoryRelay();
		}
	});
});
