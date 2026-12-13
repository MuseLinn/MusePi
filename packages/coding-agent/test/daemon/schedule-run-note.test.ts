/**
 * A run's own outcome, as the task record keeps it.
 *
 * Two contracts, both of which failed silently before this suite existed:
 *
 *  1. **A run reaches its session at all.** The session the daemon creates is
 *     re-read by id before the prompt is sent; a version of this file sent the
 *     prompt through a session handle that was never assigned, so every run
 *     ended as `error: "session not adopted"` — no turn, no result, and the
 *     only trace was a run row saying the schedule failed.
 *  2. **What the run said survives.** The notification's body is the run's
 *     last words; without them the note reads "something finished" and the
 *     reader has to open the conversation to learn what happened.
 */
import { afterAll, beforeAll, describe, expect, test, vi } from "bun:test";
import type { ScheduleLiveSession, ScheduleServiceDeps } from "../../src/daemon/services/schedule-service";
import { ScheduleService } from "../../src/daemon/services/schedule-service";
import type { AgentSessionEvent } from "../../src/session/agent-session-events";
import { isolateConfigRootForTest, restoreConfigRootForTest } from "../helpers/isolate-agent-dir";

let isolated: string;
beforeAll(async () => {
	isolated = await isolateConfigRootForTest("schedule-run-");
});
afterAll(async () => {
	await restoreConfigRootForTest(isolated);
});

type Listener = (event: AgentSessionEvent) => void;

/** One live session whose turn ends however the test says it does. */
function liveSession(end: () => AgentSessionEvent): ScheduleLiveSession & { prompts: string[] } {
	const listeners = new Set<Listener>();
	const prompts: string[] = [];
	return {
		prompts,
		agentSession: {
			subscribe(listener: Listener) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			async sendUserMessage(text: string) {
				prompts.push(text);
				const event = end();
				for (const listener of [...listeners]) listener(event);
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

const assistantSaid = (text: string): AgentSessionEvent =>
	({
		type: "agent_end",
		messages: [{ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }],
	}) as unknown as AgentSessionEvent;

const assistantFailed = (error: string, said?: string): AgentSessionEvent =>
	({
		type: "agent_end",
		messages: [
			{
				role: "assistant",
				content: said ? [{ type: "text", text: said }] : [],
				stopReason: "error",
				errorMessage: error,
			},
		],
	}) as unknown as AgentSessionEvent;

/** `runNow` is fire-and-forget; wait for the run row to settle. */
async function settled(service: ScheduleService, taskId: string) {
	for (let attempt = 0; attempt < 200; attempt++) {
		const [run] = service.runs({ id: taskId, limit: 1 }).runs;
		if (run && run.status !== "running") return run;
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	throw new Error("the run never settled");
}

function addTask(service: ScheduleService, id: string): void {
	service.upsert({
		task: {
			id,
			name: id,
			enabled: true,
			schedule: { kind: "daily", time: "09:00" },
			prompt: "check the queue",
			cwd: process.cwd(),
			state: { createdAt: Date.now() },
		},
	});
}

describe("a scheduled run records what it did", () => {
	test("a successful run reaches its session and keeps what it said", async () => {
		const live = liveSession(() => assistantSaid("queue is empty"));
		const service = new ScheduleService(depsFor(live));
		addTask(service, "morning-check");

		service.runNow({ id: "morning-check" });
		const run = await settled(service, "morning-check");

		// The regression: a run that never reached its session reported "session
		// not adopted" and never sent the prompt.
		expect(run.status).toBe("success");
		expect(live.prompts).toEqual(["check the queue"]);
		expect(run.summary).toBe("queue is empty");

		const [task] = service.list().tasks;
		expect(task?.state.lastStatus).toBe("success");
		expect(task?.state.lastResult).toBe("queue is empty");
		expect(task?.state.lastSessionId).toBe("session-1");
	});

	test("a failed run keeps the error and what it had said", async () => {
		const live = liveSession(() => assistantFailed("model refused", "still checking"));
		const service = new ScheduleService(depsFor(live));
		addTask(service, "doomed");

		service.runNow({ id: "doomed" });
		const run = await settled(service, "doomed");

		expect(run.status).toBe("error");
		expect(run.error).toBe("model refused");
		expect(run.summary).toBe("still checking");

		const [task] = service.list().tasks;
		expect(task?.state.lastError).toBe("model refused");
		expect(task?.state.lastResult).toBe("still checking");
	});

	test("a run that says nothing keeps no stale answer from the run before", async () => {
		// A turn that ends on a tool call has no text. The previous run's answer
		// must not survive as if it were this one's.
		let call = 0;
		const live = liveSession(() => (call++ === 0 ? assistantSaid("first answer") : assistantFailed("boom")));
		const service = new ScheduleService(depsFor(live));
		addTask(service, "twice");

		service.runNow({ id: "twice" });
		await settled(service, "twice");
		service.runNow({ id: "twice" });
		await settled(service, "twice");

		const [task] = service.list().tasks;
		expect(task?.state.lastStatus).toBe("error");
		expect(task?.state.lastResult).toBeUndefined();
	});
});

describe("the read whitelist", () => {
	test("a restart keeps the last result instead of dropping it", async () => {
		// `sanitizeCronTask` is what a reload reads through; a field missing from
		// it survives in the file and vanishes on the next launch, which is the
		// silent half of every whitelist omission.
		const { loadCronTasks, saveCronTasks } = await import("../../src/daemon/crons");
		saveCronTasks([
			{
				id: "kept",
				name: "kept",
				enabled: true,
				triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
				prompt: "check the queue",
				cwd: process.cwd(),
				state: {
					createdAt: Date.now(),
					lastStatus: "success",
					lastResult: "queue is empty",
				},
			},
		]);
		const [task] = loadCronTasks();
		expect(task?.state.lastResult).toBe("queue is empty");
	});
});

describe("the silent flag", () => {
	test("survives a restart", async () => {
		const { loadCronTasks, saveCronTasks } = await import("../../src/daemon/crons");
		saveCronTasks([
			{
				id: "quiet",
				name: "quiet",
				enabled: true,
				triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
				prompt: "check the queue",
				cwd: process.cwd(),
				silent: true,
				state: { createdAt: Date.now() },
			},
		]);
		const [task] = loadCronTasks();
		expect(task?.silent).toBe(true);
	});
});

describe("a long answer", () => {
	test("is kept whole up to the record cap, not cut at the note's excerpt", async () => {
		const report = "line of the report\n".repeat(400); // ~7.6k
		const live = liveSession(() => assistantSaid(report));
		const service = new ScheduleService(depsFor(live));
		addTask(service, "verbose");
		service.runNow({ id: "verbose" });
		const run = await settled(service, "verbose");
		expect(run.summary?.length).toBeGreaterThan(4_000);
		expect(run.summary?.length).toBeLessThanOrEqual(8_000);
	});
});

describe("the tool handle: botId destination, toggle, manual run", () => {
	test("botId lands on create.botId for new/new_once targets", async () => {
		const service = new ScheduleService(depsFor(undefined));
		const handle = service.taskHandle(process.cwd());
		const task = await handle.upsert({
			name: "dest",
			prompt: "p",
			schedule: { kind: "daily", time: "09:00" },
			target: "new",
			botId: "target-bot",
		});
		expect(task.create?.botId).toBe("target-bot");
	});

	test("botId beside this_chat is ignored (this_chat owns the destination)", async () => {
		const service = new ScheduleService(depsFor(undefined));
		const handle = service.taskHandle(process.cwd(), undefined, () => "calling-session");
		const task = await handle.upsert({
			name: "here",
			prompt: "p",
			schedule: { kind: "daily", time: "09:00" },
			target: "this_chat",
			botId: "target-bot",
		});
		expect(task.create?.botId).toBeUndefined();
		expect(task.target).toEqual({ kind: "session", sessionId: "calling-session" });
	});

	test("toggle flips state and runNow stamps the manual source label", async () => {
		const live = liveSession(() => assistantSaid("done"));
		const service = new ScheduleService(depsFor(live));
		addTask(service, "manual-one");
		const handle = service.taskHandle(process.cwd());
		const off = await handle.toggle("manual-one");
		expect(off.enabled).toBe(false);
		expect(off.state.nextRunAt).toBeUndefined();
		const on = await handle.toggle("manual-one", true);
		expect(on.enabled).toBe(true);
		await handle.runNow("manual-one");
		const run = await settled(service, "manual-one");
		expect(run.trigger).toBe("manual");
		expect(run.status).toBe("success");
	});
});

describe("legacy trigger migration on load", () => {
	test("a bare-schedule record wraps on read; write-back drops the old field", async () => {
		const { cronStoragePath: storagePath, loadCronTasks, saveCronTasks } = await import("../../src/daemon/crons");
		const { readFileSync, writeFileSync } = await import("node:fs");
		writeFileSync(
			storagePath(),
			JSON.stringify({
				tasks: [
					{
						id: "legacy",
						name: "legacy",
						enabled: true,
						schedule: { kind: "daily", time: "09:00" },
						prompt: "check the queue",
						cwd: process.cwd(),
						state: { createdAt: 1 },
					},
				],
			}),
		);
		const [task] = loadCronTasks();
		expect(task?.triggers).toEqual([{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }]);
		saveCronTasks(loadCronTasks());
		const persisted = JSON.parse(readFileSync(storagePath(), "utf8")) as {
			tasks: Array<Record<string, unknown>>;
		};
		expect(persisted.tasks[0]?.schedule).toBeUndefined();
		expect(persisted.tasks[0]?.triggers).toEqual([{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }]);
	});

	test("an unknown trigger kind drops the whole task with a warning", async () => {
		const { cronStoragePath: storagePath, loadCronTasks } = await import("../../src/daemon/crons");
		const { writeFileSync } = await import("node:fs");
		const warnings: string[] = [];
		const originalWarn = console.warn;
		console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
		try {
			writeFileSync(
				storagePath(),
				JSON.stringify({
					tasks: [
						{
							id: "future-kind",
							name: "future",
							enabled: true,
							triggers: [{ kind: "webhook", url: "https://x.test/hook" }],
							prompt: "p",
							cwd: process.cwd(),
							state: { createdAt: 1 },
						},
						{
							id: "kept",
							name: "kept",
							enabled: true,
							triggers: [{ kind: "schedule", schedule: { kind: "daily", time: "09:00" } }],
							prompt: "p",
							cwd: process.cwd(),
							state: { createdAt: 1 },
						},
					],
				}),
			);
			const tasks = loadCronTasks();
			expect(tasks.map(t => t.id)).toEqual(["kept"]);
			expect(warnings.some(w => w.includes("future-kind"))).toBe(true);
		} finally {
			console.warn = originalWarn;
		}
	});
});

describe("once tasks fire exactly once", () => {
	/** Drain the microtask queue so a scan-triggered run settles (all fakes
	 *  resolve immediately; fake timers never gate microtasks). */
	async function flushMicrotasks(): Promise<void> {
		for (let i = 0; i < 30; i++) await Promise.resolve();
	}

	/** A once trigger dated yesterday 08:00 local — already past, so
	 *  computeNextRun is null and the persisted nextRunAt is absent. */
	function pastOnce(): { date: string; atMs: number } {
		const at = new Date(Date.now() - 86_400_000);
		at.setHours(8, 0, 0, 0);
		const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
		return { date, atMs: at.getTime() };
	}

	async function seedOnce(id: string, executed: boolean): Promise<void> {
		const { saveCronTasks } = await import("../../src/daemon/crons");
		const { date, atMs } = pastOnce();
		saveCronTasks([
			{
				id,
				name: id,
				enabled: true,
				triggers: [{ kind: "schedule", schedule: { kind: "once", date, time: "08:00" } }],
				prompt: "check the queue",
				cwd: process.cwd(),
				state: {
					createdAt: atMs - 3_600_000,
					...(executed ? { lastRunAt: atMs, lastStatus: "success" as const } : {}),
				},
			},
		]);
	}

	/** Start the scanner under fake timers and tick it `ticks` times. */
	async function scanTicks(service: ScheduleService, ticks: number): Promise<void> {
		vi.useFakeTimers();
		try {
			service.start();
			for (let tick = 0; tick < ticks; tick++) {
				vi.advanceTimersByTime(30_000);
				await flushMicrotasks();
			}
		} finally {
			service.stop();
			vi.useRealTimers();
		}
	}

	test("an executed once task never fires again on later scans", async () => {
		await seedOnce("once-done", true);
		const live = liveSession(() => assistantSaid("done"));
		const service = new ScheduleService(depsFor(live));
		await scanTicks(service, 3);
		// nextRunAt is absent after the run (computeNextRun is null for a past
		// once) — the scan must not read that absence as "due" forever.
		expect(live.prompts).toEqual([]);
		expect(service.runs({ id: "once-done", limit: 5 }).runs).toEqual([]);
	});

	test("a never-run past once task catches up exactly once, then stops", async () => {
		await seedOnce("once-new", false);
		const live = liveSession(() => assistantSaid("done"));
		const service = new ScheduleService(depsFor(live));
		await scanTicks(service, 3);
		expect(live.prompts).toEqual(["check the queue"]);
	});
});
