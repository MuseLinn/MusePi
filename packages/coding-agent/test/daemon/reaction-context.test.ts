import { afterEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../helpers/isolate-agent-dir";

const daemon = isolateDaemonDirForTest("reaction-context-daemon-", import.meta.dir, "reaction context tests");
void daemon;
const { DaemonSessionHost } = await import("../../src/daemon/session-host");

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setupHarness(
	options: { holdFirstStream?: boolean; holdCallIndexes?: readonly number[]; fileBacked?: boolean } = {},
) {
	const { registerCustomApi, clearCustomApis } = await import("@musepi/pi-ai");
	const { AssistantMessageEventStream } = await import("@musepi/pi-ai/utils/event-stream");
	const { buildModel } = await import("@musepi/pi-catalog/build");
	const { ModelRegistry } = await import("@musepi/pi-coding-agent/config/model-registry");
	const { Settings } = await import("@musepi/pi-coding-agent/config/settings");
	const { createAgentSession } = await import("@musepi/pi-coding-agent/sdk");
	const { AuthStorage } = await import("@musepi/pi-coding-agent/session/auth-storage");
	const { SessionManager } = await import("@musepi/pi-coding-agent/session/session-manager");
	const { createAssistantMessage } = await import("../helpers/agent-session-setup");

	const configRoot = await isolateConfigRootForTest("reaction-ctx-config-");
	const agentDir = await isolateAgentDirForTest("reaction-ctx-agent-");
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reaction-context-"));
	cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
	const api = `reaction-ctx-${Math.random().toString(36).slice(2)}`;
	const contexts: Array<{ messages: unknown[] }> = [];
	let streamStarted: (() => void) | null = null;
	const startedPromise = new Promise<void>(resolve => {
		streamStarted = resolve;
	});
	let releaseStream: (() => void) | null = null;
	let callIndex = 0;
	const holdIndexes = options.holdCallIndexes ?? (options.holdFirstStream ? [1] : []);
	registerCustomApi(api, (_model, context) => {
		callIndex += 1;
		contexts.push(context);
		const stream = new AssistantMessageEventStream();
		const reply = createAssistantMessage("working on it");
		if (holdIndexes.includes(callIndex)) {
			queueMicrotask(() => {
				stream.push({ type: "text_delta", contentIndex: 0, delta: "working on it", partial: reply });
				streamStarted?.();
			});
			releaseStream = () => {
				stream.push({ type: "done", reason: "stop", message: reply });
			};
		} else {
			queueMicrotask(() => {
				stream.push({ type: "text_delta", contentIndex: 0, delta: "working on it", partial: reply });
				stream.push({ type: "done", reason: "stop", message: reply });
			});
		}
		return stream;
	});
	const model = buildModel({
		id: "reaction-ctx",
		name: "Reaction context",
		api,
		provider: "managed-primary",
		baseUrl: "http://127.0.0.1:8080/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 4096,
		maxTokens: 1024,
	} as never) as never;
	const authStorage = await AuthStorage.create(path.join(dir, "auth.db"));
	authStorage.setRuntimeApiKey("managed-primary", "test-key");
	const modelRegistry = new ModelRegistry(authStorage, path.join(dir, "models.yml"));
	const settings = Settings.isolated({ "compaction.enabled": false });
	const sessionManager = options.fileBacked ? SessionManager.create(dir) : SessionManager.inMemory(dir);
	let session = await createAgentSession({
		cwd: dir,
		agentDir,
		sessionManager,
		authStorage,
		modelRegistry,
		settings,
		model,
		disableExtensionDiscovery: true,
		skills: [],
		contextFiles: [],
		promptTemplates: [],
		slashCommands: [],
		enableMCP: false,
		enableLsp: false,
		skipPythonPreflight: true,
		taskDepth: 1,
		agentId: "SubAgent",
	}).then(result => result.session);
	let disposed = false;
	const dispose = async () => {
		if (disposed) return;
		disposed = true;
		await session.dispose();
	};
	cleanups.push(async () => {
		await dispose();
		authStorage.close();
		clearCustomApis();
	});
	const spawn = async (manager: unknown) => {
		const created = await createAgentSession({
			cwd: dir,
			agentDir,
			sessionManager: manager as never,
			authStorage,
			modelRegistry,
			settings,
			model,
			disableExtensionDiscovery: true,
			skills: [],
			contextFiles: [],
			promptTemplates: [],
			slashCommands: [],
			enableMCP: false,
			enableLsp: false,
			skipPythonPreflight: true,
			taskDepth: 1,
			agentId: "SubAgent",
		});
		return created.session;
	};
	return {
		dir,
		agentDir,
		session,
		getSession: () => session,
		contexts,
		sessionId: session.sessionId,
		startedPromise,
		release: () => releaseStream?.(),
		dispose,
		spawn,
		setSession: (next: unknown) => {
			session = next as typeof session;
			disposed = false;
		},
	};
}

function textOf(message: unknown): string {
	const m = message as { role?: string; content?: unknown };
	if (typeof m?.content === "string") return m.content;
	if (Array.isArray(m?.content)) {
		return m.content
			.map(part =>
				part && typeof part === "object" && "text" in part ? String((part as { text: unknown }).text) : "",
			)
			.join("");
	}
	return "";
}

function makeHost(session: unknown, cwd?: string) {
	const host = new DaemonSessionHost({ ...(cwd ? { cwd } : {}) });
	const lives: Record<string, unknown> = session === undefined ? {} : { "sess-b": { agentSession: session } };
	(host as unknown as Record<string, unknown>).get = (id: string) => lives[id];
	(host as unknown as Record<string, unknown>).activate = async (id: string) => lives[id];
	(host as unknown as Record<string, unknown>).findBotSession = () => "sess-b";
	return { host, lives };
}

async function latestAssistant(session: {
	sessionManager: { getEntries(): unknown[] };
}): Promise<{ id: string; viewId: string; timestamp: number }> {
	const { messageKey } = await import("@musepi/sdk");
	const entries = session.sessionManager.getEntries() as Array<{
		id: string;
		type: string;
		message?: { role?: string; timestamp?: number; content?: unknown };
	}>;
	const assistant = [...entries]
		.reverse()
		.find(entry => entry.type === "message" && entry.message?.role === "assistant");
	if (!assistant?.message) throw new Error("no assistant entry");
	return {
		id: assistant.id,
		viewId: messageKey(assistant.message as never),
		timestamp: assistant.message.timestamp ?? 0,
	};
}

async function waitForContextCount(
	contexts: Array<{ messages: unknown[] }>,
	expected: number,
	timeoutMs = 8000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (contexts.length < expected && Date.now() < deadline) await Bun.sleep(10);
	expect(contexts.length).toBe(expected);
}

async function waitForIdle(session: { isStreaming?: boolean }): Promise<void> {
	const deadline = Date.now() + 8000;
	while (session.isStreaming === true && Date.now() < deadline) await Bun.sleep(10);
	expect(session.isStreaming).not.toBe(true);
}

describe("user reaction context", () => {
	it("live idle toggle: next prompt sees exactly one note with the quoted message (view-space entry id)", async () => {
		const { session, contexts } = await setupHarness();
		await session.sendUserMessage("hello");
		const assistant = await latestAssistant(session);
		const { host } = makeHost(session);
		// The GUI addresses messages by the transcript view key, not the SDK hex id.
		expect(assistant.viewId).toBe(`assistant:${assistant.timestamp}`);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: assistant.viewId, emoji: "❤️" });
		// One context copy, one persisted entry (no duplicate injection).
		expect(
			session.messages.filter(
				message => message.role === "custom" && (message as { customType?: string }).customType === "bot-reaction",
			),
		).toHaveLength(1);
		expect(
			session.sessionManager
				.getEntries()
				.filter(entry => entry.type === "custom_message" && entry.customType === "bot-reaction"),
		).toHaveLength(1);
		await session.sendUserMessage("do you know I reacted?");
		const messages = contexts[1]?.messages ?? [];
		const notes = messages.filter(message => textOf(message).includes("reacted ❤️"));
		expect(notes).toHaveLength(1);
		expect(textOf(notes[0])).toBe("(The user reacted ❤️ to your message “working on it”.)");
		expect((notes[0] as { role?: string }).role).toBe("developer");
		expect(textOf(messages.at(-1))).toBe("do you know I reacted?");
	}, 30_000);

	it("accumulates add/change/remove across prompts without duplicates", async () => {
		const { session, contexts } = await setupHarness();
		await session.sendUserMessage("hello");
		const assistant = await latestAssistant(session);
		const { host } = makeHost(session);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: assistant.viewId, emoji: "❤️" });
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: assistant.viewId, emoji: "😂" });
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: assistant.viewId, emoji: "😂" });
		await session.sendUserMessage("summary?");
		const messages = contexts[1]?.messages ?? [];
		const texts = messages.map(textOf).filter(text => text.includes("reacted") || text.includes("removed"));
		expect(texts).toEqual([
			"(The user reacted ❤️ to your message “working on it”.)",
			"(The user reacted 😂 to your message “working on it”.)",
			"(The user removed their reaction from your message “working on it”.)",
		]);
	}, 30_000);

	it("non-live toggle: durable outbox carries the note and its excerpt into the resumed session", async () => {
		const { session, contexts, sessionId, dispose, spawn, agentDir, dir } = await setupHarness({ fileBacked: true });
		await session.sendUserMessage("hello");
		const assistant = await latestAssistant(session);
		const sessionFile = session.sessionManager.getSessionFile();
		if (!sessionFile) throw new Error("file-backed session has no file");
		await dispose();
		// Host has no live entry (idle-closed / LRU-evicted / daemon restarted).
		const { host } = makeHost(undefined, dir);
		await host.toggleUserReaction({ sessionId, entryId: assistant.viewId, emoji: "❤️" });
		const { ReactionNotesStore, appendPendingReactionNotesToManager } = await import("../../src/bots/reactions");
		const notesFile = path.join(agentDir, "reaction-notes.json");
		const outbox = new ReactionNotesStore(() => notesFile);
		const pending = outbox.forSession(sessionId);
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({
			entryId: assistant.viewId,
			emoji: "❤️",
			removed: false,
			excerpt: "working on it",
			content: "(The user reacted ❤️ to your message “working on it”.)",
		});
		// Activation: open the persisted transcript and flush the outbox into it
		// BEFORE building the resumed agent session (the same call #doActivate makes).
		const { SessionManager } = await import("@musepi/pi-coding-agent/session/session-manager");
		const manager = await SessionManager.open(sessionFile, undefined, undefined, { suppressBreadcrumb: true });
		expect(appendPendingReactionNotesToManager(outbox, sessionId, manager)).toEqual([pending[0]!.id]);
		expect(outbox.forSession(sessionId)).toEqual([]);
		const resumed = await spawn(manager);
		await resumed.sendUserMessage("do you know I reacted?");
		const messages = contexts[1]?.messages ?? [];
		const notes = messages.filter(message => textOf(message).includes("reacted ❤️"));
		expect(notes).toHaveLength(1);
		expect(textOf(notes[0])).toBe("(The user reacted ❤️ to your message “working on it”.)");
		expect(textOf(messages.at(-1))).toBe("do you know I reacted?");
		await resumed.dispose();
	}, 30_000);

	it("toggle while streaming: no extra turn, note reaches the next prompt once", async () => {
		const { session, contexts, startedPromise, release } = await setupHarness({ holdFirstStream: true });
		const prompt = session.sendUserMessage("hello");
		await startedPromise;
		const entries = session.sessionManager.getEntries() as Array<{
			id: string;
			type: string;
			message?: { role?: string; timestamp?: number };
		}>;
		const userEntry = entries.find(entry => entry.type === "message" && entry.message?.role === "user");
		if (!userEntry?.message) throw new Error("no user entry");
		const { messageKey } = await import("@musepi/sdk");
		const userViewId = messageKey(userEntry.message as never);
		const { host } = makeHost(session);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: userViewId, emoji: "❤️" });
		release();
		await prompt;
		await Bun.sleep(50);
		// Reaction must not wake/steer the bot into another model turn by itself.
		expect(contexts).toHaveLength(1);
		await session.sendUserMessage("do you know I reacted?");
		expect(contexts).toHaveLength(2);
		const last = contexts[1]?.messages ?? [];
		const notes = last.filter(message => textOf(message).includes("reacted ❤️"));
		expect(notes).toHaveLength(1);
		await Bun.sleep(0);
	}, 30_000);

	it("streaming toggle followed by a queued user question includes the note in that answer's request", async () => {
		const { session, contexts, startedPromise, release } = await setupHarness({ holdFirstStream: true });
		const prompt = session.sendUserMessage("hello");
		await startedPromise;
		const entries = session.sessionManager.getEntries() as Array<{
			id: string;
			type: string;
			message?: { role?: string; timestamp?: number };
		}>;
		const userEntry = entries.find(entry => entry.type === "message" && entry.message?.role === "user");
		if (!userEntry?.message) throw new Error("no user entry");
		const { messageKey } = await import("@musepi/sdk");
		const userViewId = messageKey(userEntry.message as never);
		const { host } = makeHost(session);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: userViewId, emoji: "❤️" });
		// User asks while the bot is still streaming (queued as steer).
		const followUp = session.sendUserMessage("do you know I reacted?");
		release();
		await prompt;
		await followUp;
		const requestWithQuestion = contexts.find(ctx =>
			(ctx.messages as unknown[]).some(message => textOf(message).includes("do you know I reacted?")),
		);
		expect(requestWithQuestion).toBeDefined();
		const messages = requestWithQuestion?.messages ?? [];
		expect(messages.filter(message => textOf(message).includes("reacted ❤️"))).toHaveLength(1);
	}, 30_000);

	it("👍 settles a pending ask when addressed by the transcript view id, with no note", async () => {
		const { session, agentDir } = await setupHarness();
		await session.sendUserMessage("hello");
		const assistant = await latestAssistant(session);
		const calls: Array<[string, unknown]> = [];
		const approvals = {
			pendingAsks: new Map([
				["ask-1", { requestId: "ask-1", mode: "select", options: ["Yes, proceed", "No, stop"], multi: false }],
			]),
			pendingComputerHandoffs: new Map(),
			resolveAsk: (requestId: string, answer: unknown) => {
				calls.push([requestId, answer]);
				return true;
			},
			resolveComputerHandoff: () => false,
		};
		const host = new DaemonSessionHost({});
		const live = { agentSession: session, approvals };
		(host as unknown as Record<string, unknown>).get = (id: string) => (id === "sess-b" ? live : undefined);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: assistant.viewId, emoji: "👍" });
		expect(calls).toEqual([["ask-1", "Yes, proceed"]]);
		expect(
			session.sessionManager
				.getEntries()
				.filter(entry => entry.type === "custom_message" && entry.customType === "bot-reaction"),
		).toHaveLength(0);
		const { ReactionNotesStore } = await import("../../src/bots/reactions");
		expect(new ReactionNotesStore(() => path.join(agentDir, "reaction-notes.json")).forSession("sess-b")).toEqual([]);
	}, 30_000);

	it("👍 on the newest assistant message wakes one turn when idle, quiet note kept", async () => {
		const { session, contexts } = await setupHarness();
		await session.sendUserMessage("hello");
		const assistant = await latestAssistant(session);
		const { host } = makeHost(session);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: assistant.viewId, emoji: "👍" });
		await waitForContextCount(contexts, 2);
		await waitForIdle(session);
		const messages = contexts[1]?.messages ?? [];
		const wake = messages.filter(message => textOf(message).includes("tapped 👍"));
		expect(wake).toHaveLength(1);
		expect(textOf(wake[0])).toContain("“working on it”");
		expect(textOf(wake[0])).toContain("go ahead");
		// The quiet note still lands exactly once alongside the wake.
		expect(messages.filter(message => textOf(message).includes("reacted 👍"))).toHaveLength(1);
		// The wake must not forge an ordinary user message carrying its text.
		expect(
			messages.filter(
				message => (message as { role?: string }).role === "user" && textOf(message).includes("tapped 👍"),
			),
		).toHaveLength(0);
	}, 30_000);

	it("👍 while streaming starts no extra turn; the same tap wakes once idle", async () => {
		const { session, contexts, startedPromise, release } = await setupHarness({ holdCallIndexes: [2] });
		await session.sendUserMessage("hello");
		const first = await latestAssistant(session);
		const secondTurn = session.sendUserMessage("again");
		await startedPromise;
		const { host } = makeHost(session);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: first.viewId, emoji: "👍" });
		release();
		await secondTurn;
		await waitForIdle(session);
		await Bun.sleep(120);
		expect(contexts).toHaveLength(2);
		const latest = await latestAssistant(session);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: latest.viewId, emoji: "👍" });
		await waitForContextCount(contexts, 3);
	}, 30_000);

	it("👍 inside the 30s cooldown does not wake again, even after remove + re-add", async () => {
		const { session, contexts } = await setupHarness();
		await session.sendUserMessage("hello");
		const first = await latestAssistant(session);
		const { host } = makeHost(session);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: first.viewId, emoji: "👍" });
		await waitForContextCount(contexts, 2);
		await waitForIdle(session);
		const latest = await latestAssistant(session);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: latest.viewId, emoji: "👍" });
		await Bun.sleep(150);
		expect(contexts).toHaveLength(2);
		// Withdraw, then re-add inside the same cooldown window: still quiet.
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: latest.viewId, emoji: "👍" });
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: latest.viewId, emoji: "👍" });
		await Bun.sleep(150);
		expect(contexts).toHaveLength(2);
	}, 30_000);

	it("👍 on an older assistant message does not wake a turn", async () => {
		const { session, contexts } = await setupHarness();
		await session.sendUserMessage("hello");
		const first = await latestAssistant(session);
		await session.sendUserMessage("again");
		const { host } = makeHost(session);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: first.viewId, emoji: "👍" });
		await Bun.sleep(150);
		expect(contexts).toHaveLength(2);
	}, 30_000);

	it("withdrawing 👍 does not wake a turn", async () => {
		const { session, contexts } = await setupHarness();
		await session.sendUserMessage("hello");
		const assistant = await latestAssistant(session);
		const { host } = makeHost(session);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: assistant.viewId, emoji: "👍" });
		await waitForContextCount(contexts, 2);
		await waitForIdle(session);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: assistant.viewId, emoji: "👍" });
		await Bun.sleep(150);
		expect(contexts).toHaveLength(2);
	}, 30_000);

	it("👍 with a pending user card stays quiet (no wake)", async () => {
		const { session, contexts } = await setupHarness();
		await session.sendUserMessage("hello");
		const assistant = await latestAssistant(session);
		const approvals = {
			pending: new Map([["approval-1", {}]]),
			pendingAsks: new Map(),
			pendingSecrets: new Map(),
			pendingProxyApprovals: new Map(),
			pendingConnectors: new Map(),
			pendingMailSends: new Map(),
			pendingComputerHandoffs: new Map(),
			pendingMailConnects: new Map(),
			pendingOneTimeCodes: new Map(),
			pendingBrowserHandoffs: new Map(),
			resolveAsk: () => false,
			resolveComputerHandoff: () => false,
		};
		const host = new DaemonSessionHost({});
		const live = { agentSession: session, approvals, pendingMcpAuth: new Map() };
		(host as unknown as Record<string, unknown>).get = (id: string) => (id === "sess-b" ? live : undefined);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: assistant.viewId, emoji: "👍" });
		await Bun.sleep(150);
		expect(contexts).toHaveLength(1);
		expect(
			session.sessionManager
				.getEntries()
				.filter(entry => entry.type === "custom_message" && entry.customType === "bot-reaction"),
		).toHaveLength(1);
	}, 30_000);

	it("👍 wake failure is swallowed: toggle still resolves and the quiet note is kept", async () => {
		const { session, contexts } = await setupHarness();
		await session.sendUserMessage("hello");
		const assistant = await latestAssistant(session);
		const send = vi.spyOn(session, "sendCustomMessage").mockRejectedValue(new Error("simulated wake failure"));
		try {
			const { host } = makeHost(session);
			await host.toggleUserReaction({ sessionId: "sess-b", entryId: assistant.viewId, emoji: "👍" });
		} finally {
			send.mockRestore();
		}
		await Bun.sleep(50);
		expect(contexts).toHaveLength(1);
		expect(
			session.sessionManager
				.getEntries()
				.filter(entry => entry.type === "custom_message" && entry.customType === "bot-reaction"),
		).toHaveLength(1);
	}, 30_000);

	it("👍 on a closed session never activates it (outbox only)", async () => {
		const { contexts, sessionId, dispose, agentDir, dir, session } = await setupHarness({ fileBacked: true });
		await session.sendUserMessage("hello");
		const assistant = await latestAssistant(session);
		await dispose();
		const { host } = makeHost(undefined, dir);
		await host.toggleUserReaction({ sessionId, entryId: assistant.viewId, emoji: "👍" });
		await Bun.sleep(50);
		expect(contexts).toHaveLength(1);
		const { ReactionNotesStore } = await import("../../src/bots/reactions");
		const pending = new ReactionNotesStore(() => path.join(agentDir, "reaction-notes.json")).forSession(sessionId);
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({ emoji: "👍", removed: false });
	}, 30_000);

	it("live delivery failure is logged and the note stays queued for an idempotent retry", async () => {
		const { session, agentDir } = await setupHarness();
		await session.sendUserMessage("hello");
		const assistant = await latestAssistant(session);
		const { logger } = await import("@musepi/pi-utils");
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
		const append = vi.spyOn(session, "appendContextMessage").mockImplementation(() => {
			throw new Error("simulated delivery failure");
		});
		try {
			const { host } = makeHost(session);
			await host.toggleUserReaction({ sessionId: "sess-b", entryId: assistant.viewId, emoji: "❤️" });
			expect(warn.mock.calls.some(call => String(call[0]).includes("reaction note: live delivery failed"))).toBe(
				true,
			);
		} finally {
			append.mockRestore();
			warn.mockRestore();
		}
		const { ReactionNotesStore, appendPendingReactionNotesToManager } = await import("../../src/bots/reactions");
		const outbox = new ReactionNotesStore(() => path.join(agentDir, "reaction-notes.json"));
		const pending = outbox.forSession("sess-b");
		expect(pending).toHaveLength(1);
		const manager = session.sessionManager;
		expect(appendPendingReactionNotesToManager(outbox, "sess-b", manager)).toEqual([pending[0]!.id]);
		// A crash after append but before outbox clear replays without a second entry.
		outbox.append(pending[0]!);
		expect(appendPendingReactionNotesToManager(outbox, "sess-b", manager)).toEqual([pending[0]!.id]);
		expect(
			manager.getEntries().filter(entry => entry.type === "custom_message" && entry.customType === "bot-reaction"),
		).toHaveLength(1);
		expect(outbox.forSession("sess-b")).toEqual([]);
	}, 30_000);
});
