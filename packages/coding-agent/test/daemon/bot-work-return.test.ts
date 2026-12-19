/**
 * W516: a settled delegation automatically returns its result to the
 * delegator's own session once — waking an idle bot, queuing as a follow-up
 * for a busy or card-waiting bot, skipping cancelled/archived/deleted
 * delegators, and returning failures (including unreachable, empty and long
 * replies). The host's session plumbing is stubbed with recording fakes while
 * the work records and view store stay real and isolated.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { isolateDaemonDirForTest } from "../helpers/daemon-dir";
import {
	isolateAgentDirForTest,
	isolateConfigRootForTest,
	restoreAgentDirForTest,
	restoreConfigRootForTest,
} from "../helpers/isolate-agent-dir";

const daemon = isolateDaemonDirForTest("bot-work-return-daemon-", import.meta.dir, "bot work return tests");
void daemon;
const { DaemonSessionHost } = await import("../../src/daemon/session-host");
const { createBotWork, readBotWork } = await import("../../src/bots/work");
const { readBot, writeBot } = await import("../../src/bots/store");

interface SentCall {
	text: string;
	options?: Record<string, unknown>;
}

function emptyApprovals() {
	return {
		pending: new Map(),
		pendingAsks: new Map(),
		pendingSecrets: new Map(),
		pendingProxyApprovals: new Map(),
		pendingConnectors: new Map(),
		pendingMailSends: new Map(),
		pendingComputerHandoffs: new Map(),
		pendingMailConnects: new Map(),
		pendingOneTimeCodes: new Map(),
		pendingBrowserHandoffs: new Map(),
	};
}

function fakeLive(sessionId: string) {
	const userMessages: SentCall[] = [];
	const live = {
		sessionId,
		agentSession: {
			isStreaming: false,
			abort: async (): Promise<void> => {},
			sendUserMessage: async (text: string, options?: Record<string, unknown>) => {
				userMessages.push({ text, options });
			},
		},
		approvals: emptyApprovals(),
		pendingMcpAuth: new Map(),
	};
	return { live, userMessages };
}

function snapshot(sessionId: string, messages: Array<{ role: string; content: string; timestamp: number }>) {
	return {
		header: { type: "session", id: sessionId, timestamp: new Date(0).toISOString(), cwd: "/tmp/w516" },
		entries: messages.map((message, index) => ({
			type: "message" as const,
			id: `${sessionId}-m${index}`,
			parentId: null,
			timestamp: new Date(message.timestamp).toISOString(),
			message,
		})),
		state: { isStreaming: false, queuedMessageCount: 0, cwd: "/tmp/w516", participants: [] },
		agents: [],
		cursor: messages.length,
	} as never;
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

let seq = 0;

async function setup(options: { receiverBot?: boolean; senderBot?: boolean } = {}) {
	seq += 1;
	const configRoot = await isolateConfigRootForTest("w516-config-");
	const agentDir = await isolateAgentDirForTest("w516-agent-");
	const host = new DaemonSessionHost({ botQueuedReplyTimeoutMs: 80 });
	cleanups.push(async () => {
		await restoreAgentDirForTest(agentDir);
		await restoreConfigRootForTest(configRoot);
	});
	cleanups.push(() => host.dispose());

	const senderId = `chief-${seq}`;
	const receiverId = `writer-${seq}`;
	const senderSessionId = `sess-chief-${seq}`;
	const receiverSessionId = `sess-writer-${seq}`;
	if (options.senderBot !== false) writeBot({ id: senderId, name: "Chief" }, agentDir);
	if (options.receiverBot !== false) writeBot({ id: receiverId, name: "Writer" }, agentDir);

	const sender = fakeLive(senderSessionId);
	const receiver = fakeLive(receiverSessionId);
	const sessions: Record<string, string> = { [senderId]: senderSessionId, [receiverId]: receiverSessionId };
	const lives: Record<string, unknown> = { [senderSessionId]: sender.live, [receiverSessionId]: receiver.live };
	const stub = host as unknown as Record<string, unknown>;
	stub.createSession = async ({ botId }: { botId: string }) => {
		const sessionId = sessions[botId];
		if (!sessionId) throw new Error(`Unknown bot: ${botId}`);
		return { sessionId };
	};
	stub.get = (id: string) => lives[id];
	stub.activate = async (id: string) => lives[id];
	stub.findBotSession = (botId: string) => sessions[botId] ?? null;

	const work = createBotWork(
		{ fromBotId: senderId, fromSessionId: senderSessionId, toBotId: receiverId, task: "do the thing" },
		agentDir,
		1_000,
	);

	/** Simulate the receiver's completed turn appearing in the view store. */
	const receiverReplies = (reply: string | null) => {
		receiver.live.agentSession.sendUserMessage = async (text: string, callOptions?: Record<string, unknown>) => {
			receiver.userMessages.push({ text, options: callOptions });
			if (reply === null) return;
			host.viewStore.upsert(
				receiverSessionId,
				snapshot(receiverSessionId, [
					{ role: "user", content: text, timestamp: 1 },
					{ role: "assistant", content: reply, timestamp: 2 },
				]),
				null,
				{ force: true },
			);
		};
	};

	return {
		host,
		agentDir,
		senderId,
		receiverId,
		senderSessionId,
		receiverSessionId,
		sender,
		receiver,
		work,
		receiverReplies,
	};
}

describe("delegated work auto-return (W516)", () => {
	it("wakes an idle delegator with the completed result, not as a user message", async () => {
		const h = await setup();
		h.receiverReplies("final answer from writer");
		await h.host.runBotWork(h.work.id);

		const saved = readBotWork(h.work.id, h.agentDir);
		expect(saved).toMatchObject({
			status: "done",
			reply: "final answer from writer",
			fromSessionId: h.senderSessionId,
		});
		expect(saved?.resultDeliveredAt).toBeGreaterThan(0);
		expect(h.sender.userMessages).toHaveLength(1);
		const call = h.sender.userMessages[0]!;
		expect(call.options?.deliverAs).toBeUndefined();
		expect(call.options?.displayContext).toMatchObject({
			kind: "bot-message",
			fromBotId: h.receiverId,
			fromName: "Writer",
		});
		expect(call.text).toContain(`work ${h.work.id} delegated to Writer`);
		expect(call.text).toContain("not a user message");
		expect(call.text).toContain("Status: done");
		expect(call.text).toContain("final answer from writer");
		expect(call.text).toContain("do not poll or wait");
		expect(call.text).toContain("check_work");
		expect(readBotWork(h.work.id, h.agentDir)?.reply).toBe("final answer from writer");
	});

	it("queues as followUp for a busy delegator and for one waiting on a user card; when=queue still starts the receiver's own turn", async () => {
		// Busy delegator.
		const busy = await setup();
		busy.receiverReplies("done busy");
		busy.sender.live.agentSession.isStreaming = true;
		await busy.host.runBotWork(busy.work.id);
		expect(busy.sender.userMessages).toHaveLength(1);
		expect(busy.sender.userMessages[0]?.options?.deliverAs).toBe("followUp");

		// Delegator waiting on a user card while idle.
		const card = await setup();
		card.receiverReplies("done card");
		card.sender.live.approvals.pendingAsks.set("ask-1", { requestId: "ask-1" } as never);
		await card.host.runBotWork(card.work.id);
		expect(card.sender.userMessages).toHaveLength(1);
		expect(card.sender.userMessages[0]?.options?.deliverAs).toBe("followUp");

		// when:"queue" keeps its receiver busy-lane meaning, and the result still returns.
		const queued = await setup();
		queued.receiverReplies("done queued");
		await queued.host.runBotWork(queued.work.id, { when: "queue" });
		expect(queued.receiver.userMessages[0]?.options?.deliverAs).toBe("followUp");
		expect(queued.sender.userMessages).toHaveLength(1);
		expect(queued.sender.userMessages[0]?.text).toContain("done queued");
	});

	it("delivers once even when runBotWork is called twice, sequentially or concurrently", async () => {
		const h = await setup();
		h.receiverReplies("only once");
		await Promise.all([h.host.runBotWork(h.work.id), h.host.runBotWork(h.work.id)]);
		await h.host.runBotWork(h.work.id);
		expect(h.sender.userMessages).toHaveLength(1);
		expect(readBotWork(h.work.id, h.agentDir)?.resultDeliveredAt).toBeGreaterThan(0);
	});

	it("does not return a result after cancel_work", async () => {
		const h = await setup();
		let started!: () => void;
		const startedPromise = new Promise<void>(resolve => {
			started = resolve;
		});
		let release!: () => void;
		const releasePromise = new Promise<void>(resolve => {
			release = resolve;
		});
		h.receiver.live.agentSession.sendUserMessage = async () => {
			started();
			await releasePromise;
		};
		const running = h.host.runBotWork(h.work.id);
		await startedPromise;
		expect(await h.host.cancelBotWork({ workId: h.work.id, fromBotId: h.senderId })).toMatchObject({
			status: "cancelled",
		});
		release();
		await running;
		expect(h.sender.userMessages).toHaveLength(0);
		expect(readBotWork(h.work.id, h.agentDir)).toMatchObject({ status: "cancelled" });
	});

	it("returns an abandoned receiver as a failure and never twice", async () => {
		const h = await setup();
		let started!: () => void;
		const startedPromise = new Promise<void>(resolve => {
			started = resolve;
		});
		let release!: () => void;
		const releasePromise = new Promise<void>(resolve => {
			release = resolve;
		});
		h.receiver.live.agentSession.sendUserMessage = async () => {
			started();
			await releasePromise;
		};
		const running = h.host.runBotWork(h.work.id);
		await startedPromise;
		await h.host.abandonBotWork({ workId: h.work.id, fromBotId: h.receiverId });
		release();
		await running;
		expect(h.sender.userMessages).toHaveLength(1);
		expect(h.sender.userMessages[0]?.text).toContain("Status: abandoned");
		expect(h.sender.userMessages[0]?.text).toContain("abandoned");
	});

	it("reports receiver failure and empty reply to the delegator", async () => {
		const failed = await setup();
		const stub = failed.host as unknown as Record<string, unknown>;
		stub.createSession = async ({ botId }: { botId: string }) => {
			if (botId === failed.receiverId) throw new Error("receiver is unreachable");
			return { sessionId: failed.senderSessionId };
		};
		await failed.host.runBotWork(failed.work.id);
		expect(failed.sender.userMessages).toHaveLength(1);
		expect(failed.sender.userMessages[0]?.text).toContain("Status: failed");
		expect(failed.sender.userMessages[0]?.text).toContain("receiver is unreachable");
		expect(readBotWork(failed.work.id, failed.agentDir)).toMatchObject({
			status: "failed",
			error: "receiver is unreachable",
		});

		const empty = await setup();
		empty.receiverReplies(null);
		await empty.host.runBotWork(empty.work.id);
		expect(empty.sender.userMessages).toHaveLength(1);
		expect(empty.sender.userMessages[0]?.text).toContain("Status: failed");
		expect(empty.sender.userMessages[0]?.text).toContain("without a reply");
		expect(readBotWork(empty.work.id, empty.agentDir)?.status).toBe("failed");
		expect(readBotWork(empty.work.id, empty.agentDir)?.resultDeliveredAt).toBeGreaterThan(0);
	});

	it("reports a queued work timeout to the delegator instead of leaving it waiting", async () => {
		const h = await setup();
		h.receiver.live.agentSession.sendUserMessage = async (text: string, options?: Record<string, unknown>) => {
			h.receiver.userMessages.push({ text, options });
		};
		await h.host.runBotWork(h.work.id, { when: "queue" });
		expect(h.sender.userMessages).toHaveLength(1);
		expect(h.sender.userMessages[0]?.text).toContain("Status: failed");
		expect(h.sender.userMessages[0]?.text).toContain("timed out");
		expect(readBotWork(h.work.id, h.agentDir)?.status).toBe("failed");
	});

	it("handles a deleted delegator bot, a missing session and an archived session without crashing", async () => {
		const missingSession = await setup();
		missingSession.receiverReplies("done but no sender session");
		const stubMissing = missingSession.host as unknown as Record<string, unknown>;
		stubMissing.findBotSession = (botId: string) =>
			botId === missingSession.receiverId ? missingSession.receiverSessionId : null;
		await missingSession.host.runBotWork(missingSession.work.id);
		expect(missingSession.sender.userMessages).toHaveLength(0);
		expect(readBotWork(missingSession.work.id, missingSession.agentDir)?.resultDeliveryError).toContain(
			"no longer exists",
		);

		const deletedBot = await setup({ senderBot: false });
		deletedBot.receiverReplies("done but sender deleted");
		await deletedBot.host.runBotWork(deletedBot.work.id);
		expect(deletedBot.sender.userMessages).toHaveLength(0);
		expect(readBotWork(deletedBot.work.id, deletedBot.agentDir)?.resultDeliveryError).toContain("deleted");

		const archived = await setup();
		archived.receiverReplies("done but archived");
		const senderIdentity = readBot(archived.senderId, archived.agentDir)!;
		writeBot(
			{ ...senderIdentity, currentSessionId: "sess-new-part", parts: [archived.senderSessionId] },
			archived.agentDir,
		);
		await archived.host.runBotWork(archived.work.id);
		expect(archived.sender.userMessages).toHaveLength(0);
		expect(readBotWork(archived.work.id, archived.agentDir)?.resultDeliveryError).toContain("archived");
	});

	it("truncates the returned turn at 12000 chars while storing the full reply", async () => {
		const h = await setup();
		const longReply = `HEAD-${"z".repeat(13_000)}-TAIL`;
		h.receiverReplies(longReply);
		await h.host.runBotWork(h.work.id);
		const saved = readBotWork(h.work.id, h.agentDir);
		expect(saved?.reply).toBe(longReply);
		expect(h.sender.userMessages).toHaveLength(1);
		const text = h.sender.userMessages[0]!.text;
		expect(text).not.toContain("-TAIL");
		expect(text).toContain("HEAD-");
		expect(text).toContain("[Result truncated to 12000 characters.");
		expect(text).toContain(`check_work with workId "${h.work.id}"`);
	});
});
