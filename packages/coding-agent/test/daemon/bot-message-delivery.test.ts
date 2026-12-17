/**
 * Bot-to-bot delivery lanes (W340): busy ask/tell default to the queue
 * lane (followUp, own turn), explicit now steers; deliveries dedupe by
 * requestIdentity; hop counts chain sender→receiver and refuse past 100.
 *
 * The host's session creation/activation are stubbed with recording
 * fakes — lane choice, dedupe, and hop bookkeeping are the host's own
 * logic; the receiver turn machinery itself is covered by the
 * agent-session suites. The view store stays the real isolated one
 * (empty): readbacks therefore return no reply text here.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../helpers/isolate-agent-dir";

// session-host freezes JOURNAL_DIR at import (see bot-session.test.ts).
const daemon = isolateDaemonDirForTest("bot-delivery-daemon-", import.meta.dir, "bot message delivery tests");
const { DaemonSessionHost, BOT_MESSAGE_MAX_HOPS } = await import("../../src/daemon/session-host");
void daemon;

interface SentCall {
	text: string;
	options?: Record<string, unknown>;
}

function fakeLive(
	streaming: boolean,
	entries: Array<Record<string, unknown>> = [],
	approvals?: Record<string, unknown>,
) {
	const userMessages: SentCall[] = [];
	const customMessages: Array<{ msg: Record<string, unknown>; opts?: unknown }> = [];
	return {
		userMessages,
		customMessages,
		live: {
			agentSession: {
				isStreaming: streaming,
				sessionManager: { getEntries: () => entries },
				sendUserMessage: async (text: string, options?: Record<string, unknown>) => {
					userMessages.push({ text, options });
				},
				sendCustomMessage: async (msg: Record<string, unknown>, opts?: unknown) => {
					customMessages.push({ msg, opts });
				},
				appendContextMessage: (msg: Record<string, unknown>) => {
					customMessages.push({ msg, opts: undefined });
					return true;
				},
			},
			...(approvals ? { approvals } : {}),
		},
	};
}

function fakeApprovals(pendingAsks: Array<Record<string, unknown>>, handoffs: Array<Record<string, unknown>> = []) {
	const askCalls: Array<[string, unknown]> = [];
	const handoffCalls: Array<[string, string]> = [];
	return {
		askCalls,
		handoffCalls,
		approvals: {
			pendingAsks: new Map(pendingAsks.map(ask => [ask.requestId as string, ask])),
			pendingComputerHandoffs: new Map(handoffs.map(h => [h.requestId as string, h])),
			resolveAsk: (requestId: string, answer: unknown) => {
				askCalls.push([requestId, answer]);
				return true;
			},
			resolveComputerHandoff: (requestId: string, decision: string) => {
				handoffCalls.push([requestId, decision]);
				return true;
			},
		},
	};
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function hostWithFakes(
	streaming: boolean,
	reactionEntries: Array<Record<string, unknown>> = [],
	bobApprovals?: Record<string, unknown>,
) {
	const configRoot = await isolateConfigRootForTest("bot-delivery-config-");
	const agentDir = await isolateAgentDirForTest("bot-delivery-");
	const host = new DaemonSessionHost({ botQueuedReplyTimeoutMs: 300 });
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	const sessions: Record<string, string> = { alice: "sess-a", bob: "sess-b" };
	const fakeA = fakeLive(streaming);
	const fakeB = fakeLive(streaming, reactionEntries, bobApprovals);
	const lives: Record<string, unknown> = { "sess-a": fakeA.live, "sess-b": fakeB.live };
	const stub = host as unknown as Record<string, unknown>;
	stub.createSession = async ({ botId }: { botId: string }) => ({ sessionId: sessions[botId] });
	stub.get = (id: string) => lives[id];
	stub.activate = async (id: string) => lives[id];
	stub.findBotSession = (botId: string) => sessions[botId];
	return { host, fakeA, fakeB };
}

describe("sendBotMessage lanes (W340 D1)", () => {
	it("busy tell defaults to the queue lane (followUp, no mid-turn redirect)", async () => {
		const { host, fakeB } = await hostWithFakes(true);
		const result = await host.sendBotMessage({
			fromBotId: "alice",
			botId: "bob",
			mode: "tell",
			message: "heads up",
		});
		expect(result).toMatchObject({ delivered: true, woke: true });
		expect(fakeB.userMessages).toHaveLength(1);
		expect(fakeB.userMessages[0].options?.deliverAs).toBe("followUp");
		const ctx = fakeB.userMessages[0].options?.displayContext as { kind?: string; hop?: number };
		expect(ctx.kind).toBe("bot-message");
		expect(ctx.hop).toBe(1);
	});

	it("busy tell with when=now steers explicitly", async () => {
		const { host, fakeB } = await hostWithFakes(true);
		await host.sendBotMessage({
			fromBotId: "alice",
			botId: "bob",
			mode: "tell",
			message: "redirect",
			when: "now",
		});
		expect(fakeB.userMessages[0].options?.deliverAs).toBe("steer");
	});

	it("busy ask with when=now is marked steered", async () => {
		const { host, fakeB } = await hostWithFakes(true);
		const result = await host.sendBotMessage({
			fromBotId: "alice",
			botId: "bob",
			mode: "ask",
			message: "change of plans?",
			when: "now",
		});
		expect(fakeB.userMessages[0].options?.deliverAs).toBeUndefined();
		expect(result.steered).toBe(true);
	});

	it("busy ask defaults to queue and returns after the wait budget when no turn lands", async () => {
		const { host, fakeB } = await hostWithFakes(true);
		const started = Date.now();
		const result = await host.sendBotMessage({
			fromBotId: "alice",
			botId: "bob",
			mode: "ask",
			message: "status?",
		});
		expect(fakeB.userMessages[0].options?.deliverAs).toBe("followUp");
		expect(result.delivered).toBe(true);
		expect(Date.now() - started).toBeLessThan(5_000);
	});

	it("idle ask starts a turn immediately (no deliverAs)", async () => {
		const { host, fakeB } = await hostWithFakes(false);
		const result = await host.sendBotMessage({
			fromBotId: "alice",
			botId: "bob",
			mode: "ask",
			message: "status?",
		});
		expect(fakeB.userMessages[0].options?.deliverAs).toBeUndefined();
		expect(result).toMatchObject({ delivered: true, woke: true });
	});
});

describe("sendBotMessage idempotency + hops (W340 D2/D3)", () => {
	it("a repeated requestIdentity returns the first result without re-enqueueing", async () => {
		const { host, fakeB } = await hostWithFakes(true);
		const input = {
			fromBotId: "alice",
			botId: "bob",
			mode: "tell" as const,
			message: "once",
			requestIdentity: "call-42",
		};
		const first = await host.sendBotMessage(input);
		const second = await host.sendBotMessage(input);
		expect(second).toEqual(first);
		expect(fakeB.userMessages).toHaveLength(1);
	});

	it("hop chains across direction changes and refuses past the cap", async () => {
		const { host, fakeA, fakeB } = await hostWithFakes(false);
		const note = (from: string, to: string) =>
			host.sendBotMessage({ fromBotId: from, botId: to, mode: "note", message: "relay" });
		await note("alice", "bob");
		await note("bob", "alice");
		await note("alice", "bob");
		const hops = [
			(fakeB.customMessages[0].msg.details as { hop: number }).hop,
			(fakeA.customMessages[0].msg.details as { hop: number }).hop,
			(fakeB.customMessages[1].msg.details as { hop: number }).hop,
		];
		expect(hops).toEqual([1, 2, 3]);

		// Drive the chain to the cap: each note flips direction, hop +1.
		let from = "bob";
		let to = "alice";
		for (let hop = 4; hop <= BOT_MESSAGE_MAX_HOPS; hop++) {
			await note(from, to);
			[from, to] = [to, from];
		}
		await expect(note(from, to)).rejects.toThrow(/hop limit \(100\) reached/);
	});
});

const reactionEntries = [
	{ type: "message", id: "u1", message: { role: "user", content: "first thing" } },
	{ type: "message", id: "a1", message: { role: "assistant", content: "working on it" } },
	{ type: "message", id: "u2", message: { role: "user", content: "newest ask here" } },
];

describe("message reactions wiring (W372)", () => {
	it("bot react defaults to the newest user message and is idempotent", async () => {
		const { host } = await hostWithFakes(false, reactionEntries);
		const first = await host.reactAsBot("bob", { emoji: "👍🏽", on: true });
		expect(first).toMatchObject({ ok: true, entryId: "u2", changed: true, ownEmoji: "👍" });
		const again = await host.reactAsBot("bob", { emoji: "👍", on: true });
		expect(again).toMatchObject({ ok: true, changed: false });
		const removed = await host.reactAsBot("bob", { emoji: "👍", on: false });
		expect(removed).toMatchObject({ ok: true, changed: true });
		expect(removed.ok && removed.ownEmoji).toBeUndefined();
	});

	it("bot react by explicit id, unknown id and bad emoji refuse explicitly", async () => {
		const { host } = await hostWithFakes(false, reactionEntries);
		expect(await host.reactAsBot("bob", { messageId: "a1", emoji: "❤️", on: true })).toMatchObject({
			ok: true,
			entryId: "a1",
		});
		expect(await host.reactAsBot("bob", { messageId: "ghost", emoji: "👍", on: true })).toMatchObject({
			ok: false,
		});
		expect(await host.reactAsBot("bob", { emoji: "ab", on: true })).toMatchObject({ ok: false });
	});

	it("user toggle stores the pick and appends one quiet context entry (no turn)", async () => {
		const { host, fakeB } = await hostWithFakes(false, reactionEntries);
		const res = await host.toggleUserReaction({ sessionId: "sess-b", entryId: "a1", emoji: "❤️" });
		expect(res.reactions).toEqual([{ emoji: "❤️", by: "user", at: expect.any(Number) }]);
		expect(fakeB.customMessages).toHaveLength(1);
		expect(fakeB.customMessages[0].msg.customType).toBe("bot-reaction");
		// Appended directly to context (no steer/followUp/triggerTurn queue).
		expect(fakeB.customMessages[0].opts).toBeUndefined();
		expect(String(fakeB.customMessages[0].msg.content)).toContain("reacted ❤️");
		expect(String(fakeB.customMessages[0].msg.content)).toContain("working on it");
		// Second tap clears: store empties and the removal is also noted.
		const cleared = await host.toggleUserReaction({ sessionId: "sess-b", entryId: "a1", emoji: "❤️" });
		expect(cleared.reactions).toEqual([]);
		expect(fakeB.customMessages).toHaveLength(2);
		expect(host.reactionsForSession("sess-b")).toEqual({});
	});
});

describe("reaction answer settlement (W374)", () => {
	it("👍/👎 on the newest assistant message settles a pending select ask by label match, with no note", async () => {
		const yes = fakeApprovals([
			{ requestId: "ask-1", mode: "select", options: ["Yes, proceed", "No, stop"], multi: false },
		]);
		const { host, fakeB } = await hostWithFakes(false, reactionEntries, yes.approvals);
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: "a1", emoji: "👍" });
		expect(yes.askCalls).toEqual([["ask-1", "Yes, proceed"]]);
		expect(fakeB.customMessages).toHaveLength(0);

		const no = fakeApprovals([{ requestId: "ask-2", mode: "select", options: ["Go ahead", "Cancel"], multi: false }]);
		const second = await hostWithFakes(false, reactionEntries, no.approvals);
		await second.host.toggleUserReaction({ sessionId: "sess-b", entryId: "a1", emoji: "👎" });
		expect(no.askCalls).toEqual([["ask-2", "Cancel"]]);
		expect(second.fakeB.customMessages).toHaveLength(0);
	});

	it("input-mode ask settles with Yes/No text; unmatched select never settles", async () => {
		const input = fakeApprovals([{ requestId: "ask-3", mode: "input", options: null, multi: false }]);
		const a = await hostWithFakes(false, reactionEntries, input.approvals);
		await a.host.toggleUserReaction({ sessionId: "sess-b", entryId: "a1", emoji: "👎" });
		expect(input.askCalls).toEqual([["ask-3", "No"]]);

		const unmatched = fakeApprovals([
			{ requestId: "ask-4", mode: "select", options: ["Option A", "Option B"], multi: false },
		]);
		const b = await hostWithFakes(false, reactionEntries, unmatched.approvals);
		await b.host.toggleUserReaction({ sessionId: "sess-b", entryId: "a1", emoji: "👍" });
		expect(unmatched.askCalls).toEqual([]);
		expect(b.fakeB.customMessages).toHaveLength(1);
	});

	it("dialog single question settles with custom input fallback; multi-question never settles", async () => {
		const single = fakeApprovals([
			{
				requestId: "ask-5",
				mode: "dialog",
				multi: false,
				questions: [{ id: "q1", question: "Proceed?", options: [{ label: "Alpha" }, { label: "Beta" }] }],
			},
		]);
		const a = await hostWithFakes(false, reactionEntries, single.approvals);
		await a.host.toggleUserReaction({ sessionId: "sess-b", entryId: "a1", emoji: "👍" });
		expect(single.askCalls).toEqual([
			[
				"ask-5",
				{
					kind: "submit",
					results: [
						{
							id: "q1",
							question: "Proceed?",
							options: ["Alpha", "Beta"],
							multi: false,
							selectedOptions: [],
							customInput: "Yes",
						},
					],
				},
			],
		]);

		const multi = fakeApprovals([
			{
				requestId: "ask-6",
				mode: "dialog",
				multi: false,
				questions: [
					{ id: "q1", question: "One?", options: [{ label: "Yes" }] },
					{ id: "q2", question: "Two?", options: [{ label: "Yes" }] },
				],
			},
		]);
		const b = await hostWithFakes(false, reactionEntries, multi.approvals);
		await b.host.toggleUserReaction({ sessionId: "sess-b", entryId: "a1", emoji: "👍" });
		expect(multi.askCalls).toEqual([]);
		expect(b.fakeB.customMessages).toHaveLength(1);
	});

	it("non-latest target and already-resolved ask never settle twice", async () => {
		const pending = fakeApprovals([{ requestId: "ask-7", mode: "select", options: ["Yes", "No"], multi: false }]);
		const { host, fakeB } = await hostWithFakes(false, reactionEntries, pending.approvals);
		// Reacting to the older user entry (not the newest assistant) only notes.
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: "u1", emoji: "👍" });
		expect(pending.askCalls).toEqual([]);
		expect(fakeB.customMessages).toHaveLength(1);
		// Settle once, then resolveAsk reports false (gone): later toggles only note.
		pending.approvals.resolveAsk = () => false;
		await host.toggleUserReaction({ sessionId: "sess-b", entryId: "a1", emoji: "👍" });
		expect(fakeB.customMessages).toHaveLength(2);
	});

	it("👍 settles a parked computer handoff as done; 👎 does not", async () => {
		const done = fakeApprovals([], [{ requestId: "hand-1" }]);
		const a = await hostWithFakes(false, reactionEntries, done.approvals);
		await a.host.toggleUserReaction({ sessionId: "sess-b", entryId: "a1", emoji: "👍" });
		expect(done.handoffCalls).toEqual([["hand-1", "done"]]);
		expect(a.fakeB.customMessages).toHaveLength(0);

		const declined = fakeApprovals([], [{ requestId: "hand-2" }]);
		const b = await hostWithFakes(false, reactionEntries, declined.approvals);
		await b.host.toggleUserReaction({ sessionId: "sess-b", entryId: "a1", emoji: "👎" });
		expect(declined.handoffCalls).toEqual([]);
		expect(b.fakeB.customMessages).toHaveLength(1);
	});
});
