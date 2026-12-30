import { afterEach, describe, expect, it } from "bun:test";
import { isolateConfigRootForTest, restoreConfigRootForTest } from "../../../test/helpers/isolate-agent-dir";
import type { AgentSessionEvent } from "../../session/agent-session-events";
import { type CronTask, loadCronTasks, saveCronTasks } from "../crons";
import { type MailMessageSummary, type ScheduleLiveSession, ScheduleService } from "./schedule-service";

/**
 * Event-driven routine fires through the daemon's shared occurrence path:
 * an inbound channel message and a newly-arrived mail each wake their task
 * exactly once. The guards under test are the loop/replay protections:
 * adapter-marked self messages never fire, a claimed message id never
 * re-fires (even across a restart, via the persisted seen store), a
 * message older than the task never fires, and an unchanged inbox — or one
 * whose only new mail does not match — never wakes the model.
 */

const isolated: string[] = [];
afterEach(async () => {
	while (isolated.length > 0) await restoreConfigRootForTest(isolated.pop()!);
});

async function freshConfigRoot(): Promise<void> {
	isolated.push(await isolateConfigRootForTest("schedule-events-"));
}

/** A live-session stub whose turn ends successfully as soon as it is prompted. */
function fakeRun(sent: string[]): {
	createSession: () => Promise<{ sessionId: string }>;
	get: () => ScheduleLiveSession;
} {
	let listener: ((e: AgentSessionEvent) => void) | undefined;
	const live: ScheduleLiveSession = {
		agentSession: {
			subscribe: l => {
				listener = l;
				return () => {
					listener = undefined;
				};
			},
			sendUserMessage: async text => {
				sent.push(text);
				listener?.({
					type: "agent_end",
					messages: [{ role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" }],
				} as unknown as AgentSessionEvent);
			},
		},
	};
	return {
		createSession: async () => ({ sessionId: "run-session" }),
		get: () => live,
	};
}

/** Drain the fire-and-forget run chain (session create → prompt → agent_end
 *  are already-resolved promises in the stub, so microtask rounds — not
 *  wall-clock time — are the deterministic wait). */
async function flush(): Promise<void> {
	for (let i = 0; i < 50; i++) await Promise.resolve();
}

function eventService(deps: {
	sent: string[];
	mailRecent?: (q: { account?: string; mailbox?: string; limit?: number }) => Promise<MailMessageSummary[]>;
}): ScheduleService {
	const run = fakeRun(deps.sent);
	return new ScheduleService({
		createSession: run.createSession,
		get: run.get,
		deleteSession: async () => {},
		onCronsChanged: () => {},
		...(deps.mailRecent ? { mailRecent: deps.mailRecent } : {}),
	});
}

const channelTask = (overrides: Partial<CronTask> = {}): CronTask => ({
	id: "chan-1",
	name: "Invoice watcher",
	enabled: true,
	triggers: [{ kind: "channel", channel: "telegram", contains: ["invoice"] }],
	prompt: "handle the invoice",
	cwd: "/tmp/elsewhere",
	state: { createdAt: 1_000 },
	...overrides,
});

describe("channel-triggered routines", () => {
	it("fires once on a matching message; replay, self, history and misses never fire", async () => {
		await freshConfigRoot();
		saveCronTasks([channelTask()]);
		const sent: string[] = [];
		const service = eventService({ sent });
		service.start();
		try {
			const message = {
				channel: "telegram",
				chatId: "-1001",
				sender: "u42",
				text: "please pay invoice 81",
				messageId: "m1",
				at: 2_000,
			};
			expect(service.noteChannelMessage(message)).toEqual(["chan-1"]);
			await flush();
			expect(sent.length).toBe(1);
			expect(sent[0]).toContain("invoice 81");

			// Replay: the same platform message id is claimed, not re-fired.
			expect(service.noteChannelMessage(message)).toEqual([]);
			// Self-trigger: the bot's own message never fires.
			expect(service.noteChannelMessage({ ...message, messageId: "m2", fromSelf: true })).toEqual([]);
			// History: a message predating the task is not a new event.
			expect(service.noteChannelMessage({ ...message, messageId: "m3", at: 500 })).toEqual([]);
			// A non-matching message does not fire either.
			expect(service.noteChannelMessage({ ...message, messageId: "m4", text: "lunch?" })).toEqual([]);
			await flush();
			expect(sent.length).toBe(1);

			// Restart: the persisted seen store still suppresses the replay.
			service.stop();
			service.start();
			expect(service.noteChannelMessage(message)).toEqual([]);
			await flush();
			expect(sent.length).toBe(1);
		} finally {
			service.stop();
		}
	});
});

describe("mail-triggered routines", () => {
	const mailTask = (overrides: Partial<CronTask> = {}): CronTask => ({
		id: "mail-1",
		name: "Billing mail",
		enabled: true,
		triggers: [{ kind: "mail", from: "billing", everyMinutes: 15 }],
		prompt: "handle the billing mail",
		cwd: "/tmp/elsewhere",
		state: { createdAt: 1 },
		...overrides,
	});

	/** Backdate the persisted check clock and reload, so the next scan runs
	 *  a full incremental pass instead of being throttled by the cadence. */
	function backdateAndReload(service: ScheduleService): void {
		const tasks = loadCronTasks();
		for (const task of tasks) {
			const mail = task.state.mail;
			if (!mail) continue;
			for (const key of Object.keys(mail)) {
				const entry = mail[key];
				if (entry) entry.lastCheckedAt = 0;
			}
		}
		saveCronTasks(tasks);
		service.stop();
		service.start();
	}

	it("seeds existing mail silently, fires only for new matching mail, and stays quiet when unchanged", async () => {
		await freshConfigRoot();
		saveCronTasks([mailTask()]);
		const sent: string[] = [];
		let box: MailMessageSummary[] = [
			{ account: "acct-1", mailbox: "INBOX", uid: 5, from: "Billing <billing@x.test>", subject: "Invoice 5" },
		];
		const service = eventService({ sent, mailRecent: async () => box });
		service.start();
		try {
			// First check only seeds the high-water mark: existing mail must
			// not wake the model.
			await service.scanMailTriggers();
			await flush();
			expect(sent.length).toBe(0);
			const [seeded] = loadCronTasks();
			const seededState = seeded ? Object.values(seeded.state.mail ?? {})[0] : undefined;
			expect(seededState?.seen?.["acct-1:INBOX"]).toBe(5);

			// Unchanged inbox: a full pass over the same box starts no run.
			backdateAndReload(service);
			await service.scanMailTriggers();
			await flush();
			expect(sent.length).toBe(0);

			// New mail that does not match the filter still does not fire.
			box = [...box, { account: "acct-1", mailbox: "INBOX", uid: 6, from: "newsletter@x.test", subject: "News" }];
			backdateAndReload(service);
			await service.scanMailTriggers();
			await flush();
			expect(sent.length).toBe(0);

			// New matching mail fires exactly once, with the mail in the prompt.
			box = [
				...box,
				{
					account: "acct-1",
					mailbox: "INBOX",
					uid: 7,
					from: "Billing <billing@x.test>",
					subject: "Invoice 7 overdue",
				},
			];
			backdateAndReload(service);
			await service.scanMailTriggers();
			await flush();
			expect(sent.length).toBe(1);
			expect(sent[0]).toContain("Invoice 7 overdue");

			// And the same box again stays quiet.
			backdateAndReload(service);
			await service.scanMailTriggers();
			await flush();
			expect(sent.length).toBe(1);
		} finally {
			service.stop();
		}
	});
});

describe("routine reliability", () => {
	it("does not fake-fire an event-only routine as a schedule", async () => {
		await freshConfigRoot();
		saveCronTasks([channelTask()]);
		const sent: string[] = [];
		const service = eventService({ sent });
		service.start();
		try {
			await flush();
			expect(sent.length).toBe(0);
			expect(loadCronTasks()[0]?.state.lastStatus).toBeUndefined();
		} finally {
			service.stop();
		}
	});

	it("repairs a stuck running status after restart so inbound events can fire again", async () => {
		await freshConfigRoot();
		saveCronTasks([channelTask({ state: { createdAt: 1_000, lastStatus: "running" } })]);
		const sent: string[] = [];
		const service = eventService({ sent });
		service.start();
		try {
			expect(loadCronTasks()[0]?.state.lastStatus).toBe("error");
			expect(loadCronTasks()[0]?.state.lastError).toContain("restart");
			expect(
				service.noteChannelMessage({
					channel: "telegram",
					chatId: "-1001",
					sender: "u42",
					text: "please pay invoice 81",
					messageId: "m-restart",
					at: 2_000,
				}),
			).toEqual(["chan-1"]);
			await flush();
			expect(sent.length).toBe(1);
		} finally {
			service.stop();
		}
	});

	it("queues a matching channel message that arrives while the routine is running", async () => {
		await freshConfigRoot();
		saveCronTasks([channelTask()]);
		const sent: string[] = [];
		let release: (() => void) | undefined;
		const live: ScheduleLiveSession = {
			agentSession: {
				subscribe: l => {
					release = () =>
						l({
							type: "agent_end",
							messages: [{ role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" }],
						} as unknown as AgentSessionEvent);
					return () => {};
				},
				sendUserMessage: async text => {
					sent.push(text);
				},
			},
		};
		const service = new ScheduleService({
			createSession: async () => ({ sessionId: "run-session" }),
			get: () => live,
			deleteSession: async () => {},
			onCronsChanged: () => {},
		});
		service.start();
		try {
			expect(
				service.noteChannelMessage({
					channel: "telegram",
					chatId: "-1001",
					text: "invoice one",
					messageId: "q1",
					at: 2_000,
				}),
			).toEqual(["chan-1"]);
			await flush();
			expect(sent.length).toBe(1);
			expect(
				service.noteChannelMessage({
					channel: "telegram",
					chatId: "-1001",
					text: "invoice two",
					messageId: "q2",
					at: 3_000,
				}),
			).toEqual(["chan-1"]);
			expect(sent.length).toBe(1);
			release?.();
			await flush();
			expect(sent.length).toBe(2);
			expect(sent[1]).toContain("invoice two");
		} finally {
			service.stop();
		}
	});
});
