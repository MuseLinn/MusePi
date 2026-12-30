/**
 * Chat-trigger firing (#W249): a matching bot-to-bot room message runs the
 * task through the same occurrence path as a due schedule; the run's own
 * output never re-fires it (running guard + target-bot window).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	type ScheduleLiveSession,
	ScheduleService,
	type ScheduleServiceDeps,
} from "../../src/daemon/services/schedule-service";
import type { AgentSessionEvent } from "../../src/session/agent-session-events";
import { isolateConfigRootForTest, restoreConfigRootForTest } from "../helpers/isolate-agent-dir";

let isolated: string;
beforeEach(async () => {
	isolated = await isolateConfigRootForTest("schedule-chat-");
});
afterEach(async () => {
	await restoreConfigRootForTest(isolated);
});

type Listener = (event: AgentSessionEvent) => void;

function liveSession(holdTurn = false): ScheduleLiveSession & { prompts: string[]; finishHeldTurn: () => void } {
	const listeners = new Set<Listener>();
	const prompts: string[] = [];
	let releaseHeld: (() => void) | undefined;
	const emitEnd = () => {
		const event = {
			type: "agent_end",
			messages: [{ role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" }],
		} as unknown as AgentSessionEvent;
		for (const listener of [...listeners]) listener(event);
	};
	return {
		prompts,
		finishHeldTurn() {
			releaseHeld?.();
			releaseHeld = undefined;
		},
		agentSession: {
			subscribe(listener: Listener) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			async sendUserMessage(text: string) {
				prompts.push(text);
				if (holdTurn) {
					await new Promise<void>(resolve => {
						releaseHeld = resolve;
					});
				}
				emitEnd();
			},
		},
	};
}

function depsFor(live: ScheduleLiveSession | undefined): ScheduleServiceDeps {
	return {
		createSession: async () => ({ sessionId: "session-1" }),
		get: () => live,
		deleteSession: async () => {},
		onCronsChanged: () => {},
	};
}

async function flush(turns = 20): Promise<void> {
	for (let i = 0; i < turns; i++) await Bun.sleep(5);
}

/** Wait until the task's latest run settles (mirrors schedule-run-note). */
async function settled(service: ScheduleService, taskId: string) {
	for (let attempt = 0; attempt < 200; attempt++) {
		const [run] = service.runs({ id: taskId, limit: 1 }).runs;
		if (run && run.status !== "running") return run;
		await Bun.sleep(5);
	}
	throw new Error("the run never settled");
}

function addChatTask(service: ScheduleService, id: string, extra: { botId?: string; triggers?: unknown[] } = {}): void {
	service.upsert({
		task: {
			id,
			name: id,
			enabled: true,
			triggers: extra.triggers ?? [{ kind: "chat", contains: ["invoice"] }],
			...(extra.botId ? { botId: extra.botId } : {}),
			prompt: "handle the invoice",
			cwd: "/tmp",
			state: { createdAt: Date.now() },
		},
	} as never);
}

const chatEvent = (over: Partial<Parameters<ScheduleService["noteChatMessage"]>[0]> = {}) => ({
	fromBotId: "hagen",
	speakerName: "Hagen",
	channelId: "dm-hagen-leo",
	channelName: "Hagen ↔ Leo",
	text: "Ship the invoice draft please",
	...over,
});

describe("ScheduleService chat triggers", () => {
	test("a matching room message fires the task once with a chat note; non-matches stay quiet", async () => {
		const live = liveSession();
		const service = new ScheduleService(depsFor(live));
		service.start();
		try {
			addChatTask(service, "invoices", {
				triggers: [{ kind: "chat", fromBotId: "hagen", contains: ["invoice"] }],
			});
			service.noteChatMessage(chatEvent({ text: "unrelated chatter" }));
			await flush();
			expect(live.prompts).toEqual([]);
			service.noteChatMessage(chatEvent({}));
			const run = await settled(service, "invoices");
			expect(live.prompts.length).toBe(1);
			expect(run).toMatchObject({
				trigger: "chat",
				note: expect.stringContaining("chat from Hagen in Hagen ↔ Leo: Ship the invoice draft please"),
			});
			expect(service.runs({ id: "invoices", limit: 5 }).runs.length).toBe(1);
		} finally {
			service.stop();
		}
	});

	test("a second matching message while the run is in flight queues instead of overlapping", async () => {
		const live = liveSession(true);
		const service = new ScheduleService(depsFor(live));
		service.start();
		try {
			addChatTask(service, "held", { triggers: [{ kind: "chat", contains: ["heldspark"] }] });
			service.noteChatMessage(chatEvent({ text: "heldspark please" }));
			await flush();
			expect(live.prompts.length).toBe(1);
			service.noteChatMessage(chatEvent({ text: "heldspark again" }));
			await flush();
			expect(live.prompts.length).toBe(1);
			live.finishHeldTurn();
			await flush();
			expect(live.prompts.length).toBe(2);
			live.finishHeldTurn();
			await settled(service, "held");
		} finally {
			live.finishHeldTurn();
			service.stop();
		}
	});

	test("the target bot's own posts inside the window after a chat fire never re-fire its routine", async () => {
		const live = liveSession();
		const service = new ScheduleService(depsFor(live));
		service.start();
		try {
			// Target = Leo's own conversation (legacy botId): Leo is both the
			// routine's bot and a watched speaker — his replies must not loop.
			addChatTask(service, "leo-watches", {
				botId: "leo",
				triggers: [{ kind: "chat", contains: ["leospark"] }],
			});
			const at = Date.now();
			service.noteChatMessage(chatEvent({ text: "leospark draft", at }));
			await settled(service, "leo-watches");
			expect(live.prompts.length).toBe(1);
			// Leo's own follow-up inside the window: suppressed.
			service.noteChatMessage(
				chatEvent({ fromBotId: "leo", speakerName: "Leo", text: "leospark handled", at: at + 60_000 }),
			);
			await flush();
			expect(live.prompts.length).toBe(1);
			// Another bot's matching post inside the window still fires.
			service.noteChatMessage(chatEvent({ text: "leospark again", at: at + 120_000 }));
			await settled(service, "leo-watches");
			expect(live.prompts.length).toBe(2);
			// Leo again after the window from the LAST fire (+2m): fires.
			service.noteChatMessage(
				chatEvent({ fromBotId: "leo", speakerName: "Leo", text: "leospark once more", at: at + 13 * 60_000 }),
			);
			await flush();
			expect(live.prompts.length).toBe(3);
		} finally {
			service.stop();
		}
	});
});
