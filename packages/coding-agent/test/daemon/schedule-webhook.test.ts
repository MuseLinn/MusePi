/**
 * Inbound webhook/git delivery (#W282): verified deliveries fire the bot's
 * matching routines through the same occurrence path as a due schedule —
 * owned-only, narrowed before the INBOUND_ROUTINE_MAX cap, note + prompt
 * excerpt carried into the run.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	type ScheduleLiveSession,
	ScheduleService,
	type ScheduleServiceDeps,
} from "../../src/daemon/services/schedule-service";
import type { AgentSessionEvent } from "../../src/session/agent-session-events";
import { isolateConfigRootForTest, restoreConfigRootForTest } from "../helpers/isolate-agent-dir";

let isolated: string;
beforeAll(async () => {
	isolated = await isolateConfigRootForTest("schedule-webhook-");
});
afterAll(async () => {
	await restoreConfigRootForTest(isolated);
});

type Listener = (event: AgentSessionEvent) => void;

function liveSession(): ScheduleLiveSession & { prompts: string[] } {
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
				const event = {
					type: "agent_end",
					messages: [{ role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" }],
				} as unknown as AgentSessionEvent;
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

async function settled(service: ScheduleService, taskId: string) {
	for (let attempt = 0; attempt < 200; attempt++) {
		const [run] = service.runs({ id: taskId, limit: 1 }).runs;
		if (run && run.status !== "running") return run;
		await Bun.sleep(5);
	}
	throw new Error("the run never settled");
}

function addTask(service: ScheduleService, id: string, task: Record<string, unknown>): void {
	service.upsert({
		task: {
			id,
			name: id,
			enabled: true,
			prompt: `handle ${id}`,
			cwd: "/tmp",
			state: { createdAt: Date.now() },
			...task,
		},
	} as never);
}

describe("ScheduleService inbound delivery", () => {
	test("fires only the target bot's matching routines, with prompt excerpt + webhook note", async () => {
		const live = liveSession();
		const service = new ScheduleService(depsFor(live));
		service.start();
		try {
			addTask(service, "wh-match", {
				botId: "hagen",
				triggers: [{ kind: "webhook", contains: ["deploy"] }],
			});
			addTask(service, "wh-other-bot", {
				botId: "leo",
				triggers: [{ kind: "webhook", contains: ["deploy"] }],
			});
			addTask(service, "gh-match", {
				botId: "hagen",
				triggers: [{ kind: "git", where: { result: ["success"] } }],
			});
			const fired = service.deliverInbound({
				botId: "hagen",
				kind: "webhook",
				event: { text: "deploy finished", field: () => undefined },
				note: "webhook: deploy finished",
				promptExtra: "Inbound webhook payload:\ndeploy finished",
			});
			expect(fired).toEqual(["wh-match"]);
			const run = await settled(service, "wh-match");
			expect(run).toMatchObject({ trigger: "webhook", note: "webhook: deploy finished" });
			expect(live.prompts[0]).toContain("Inbound webhook payload:");
			expect(live.prompts[0]).toContain("handle wh-match");

			const firedGit = service.deliverInbound({
				botId: "hagen",
				kind: "git",
				event: {
					text: "workflow completed",
					field: name => (name === "result" ? "success" : undefined),
				},
				note: "github workflow_run: ok",
				promptExtra: "Inbound GitHub event (workflow_run):\n{}",
			});
			expect(firedGit).toEqual(["gh-match"]);
			const gitRun = await settled(service, "gh-match");
			expect(gitRun.trigger).toBe("git");
		} finally {
			service.stop();
		}
	});

	test("caps fired routines at INBOUND_ROUTINE_MAX after narrowing", async () => {
		const live = liveSession();
		const service = new ScheduleService(depsFor(live));
		service.start();
		try {
			for (let i = 0; i < 7; i++) {
				addTask(service, `cap-${i}`, {
					botId: "capbot",
					triggers: [{ kind: "webhook", contains: ["capmark"] }],
				});
			}
			const fired = service.deliverInbound({
				botId: "capbot",
				kind: "webhook",
				event: { text: "capmark hit", field: () => undefined },
				note: "webhook: capmark",
				promptExtra: "Inbound webhook payload:\ncapmark",
			});
			expect(fired).toHaveLength(5);
		} finally {
			service.stop();
		}
	});

	test("routes workbench deliveries (botId omitted) only to non-bot tasks and queues overlapping runs FIFO", async () => {
		const listeners = new Set<Listener>();
		const prompts: string[] = [];
		let releaseFirst: (() => void) | null = null;
		let callCount = 0;
		const slowLive: ScheduleLiveSession = {
			agentSession: {
				subscribe(listener: Listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				async sendUserMessage(text: string) {
					prompts.push(text);
					callCount++;
					if (callCount === 1) {
						await new Promise<void>(resolve => {
							releaseFirst = resolve;
						});
					}
					const event = {
						type: "agent_end",
						messages: [
							{ role: "assistant", content: [{ type: "text", text: `done-${callCount}` }], stopReason: "stop" },
						],
					} as unknown as AgentSessionEvent;
					for (const listener of [...listeners]) listener(event);
				},
			},
		};
		const service = new ScheduleService(depsFor(slowLive));
		service.start();
		try {
			addTask(service, "wb-task", {
				triggers: [{ kind: "git", contains: ["@musepi"], where: { event: ["issue_comment"], label: ["ready"] } }],
			});
			addTask(service, "bot-task", {
				botId: "hagen",
				triggers: [{ kind: "git", contains: ["@musepi"] }],
			});
			const makeEvent = (n: number) => ({
				kind: "git" as const,
				event: {
					text: `@musepi task ${n}`,
					field: (name: string) => (name === "event" ? "issue_comment" : name === "label" ? ["ready"] : undefined),
				},
				note: `github issue_comment: #${n}`,
				promptExtra: `Issue #${n}`,
				eventPayload: { number: n },
			});
			const f1 = service.deliverInbound(makeEvent(1));
			expect(f1).toEqual(["wb-task"]);
			// Second event arrives while first is still running — must enqueue, not drop.
			const f2 = service.deliverInbound(makeEvent(2));
			expect(f2).toEqual(["wb-task"]);
			for (let i = 0; i < 100 && prompts.length < 1; i++) await Bun.sleep(2);
			expect(prompts).toHaveLength(1);
			releaseFirst!();
			for (let i = 0; i < 200 && prompts.length < 2; i++) await Bun.sleep(5);
			expect(prompts).toHaveLength(2);
			expect(prompts[0]).toContain("Issue #1");
			expect(prompts[1]).toContain("Issue #2");
			const last = await settled(service, "wb-task");
			expect(last.status).toBe("success");
			expect(last.summary).toBe("done-2");
		} finally {
			service.stop();
		}
	});

	test("zero-token preflight supports gate skip, gate wake with persisted state, and shell-only mode", async () => {
		const live = liveSession();
		const seenInputs: Array<{ stdin: string; command: string }> = [];
		let step = 0;
		const service = new ScheduleService({
			...depsFor(live),
			preflightExec: async ({ command, stdin }) => {
				seenInputs.push({ command, stdin });
				step++;
				if (step === 1) {
					return {
						exitCode: 0,
						stdout: JSON.stringify({ wake: false, state: { count: 1 }, summary: "nothing new" }),
						stderr: "",
					};
				}
				if (step === 2) {
					return {
						exitCode: 0,
						stdout: JSON.stringify({ wake: true, state: { count: 2 }, promptExtra: "CI failed on job lint" }),
						stderr: "",
					};
				}
				return {
					exitCode: 0,
					stdout: JSON.stringify({ summary: "cleaned 3 files", state: { cleaned: 3 } }),
					stderr: "",
				};
			},
		});
		service.start();
		try {
			addTask(service, "pf-gate", {
				triggers: [{ kind: "webhook", contains: ["ci"] }],
				preflight: { command: "check-ci.sh", mode: "gate", timeoutMs: 5000 },
			});
			addTask(service, "pf-only", {
				prompt: "",
				triggers: [{ kind: "webhook", contains: ["cleanup"] }],
				preflight: { command: "cleanup.sh", mode: "only" },
			});

			// 1. Gate returns wake:false -> skipped, 0 model calls, state persisted
			service.deliverInbound({
				kind: "webhook",
				event: { text: "ci ping 1", field: () => undefined },
				note: "ci-1",
				promptExtra: "payload-1",
				eventPayload: { build: 1 },
			});
			const run1 = await settled(service, "pf-gate");
			expect(run1.status).toBe("skipped");
			expect(run1.summary).toBe("nothing new");
			expect(live.prompts).toHaveLength(0);

			// 2. Gate receives persisted state { count: 1 } and wakes model with promptExtra
			service.deliverInbound({
				kind: "webhook",
				event: { text: "ci ping 2", field: () => undefined },
				note: "ci-2",
				promptExtra: "payload-2",
				eventPayload: { build: 2 },
			});
			const run2 = await settled(service, "pf-gate");
			expect(run2.status).toBe("success");
			expect(live.prompts).toHaveLength(1);
			expect(live.prompts[0]).toContain("CI failed on job lint");
			const secondStdin = JSON.parse(seenInputs[1]!.stdin);
			expect(secondStdin.state).toEqual({ count: 1 });
			expect(secondStdin.event).toEqual({ build: 2 });

			// 3. Shell-only mode succeeds without waking model
			service.deliverInbound({
				kind: "webhook",
				event: { text: "cleanup now", field: () => undefined },
				note: "cleanup",
				promptExtra: "",
			});
			const run3 = await settled(service, "pf-only");
			expect(run3.status).toBe("success");
			expect(run3.summary).toBe("cleaned 3 files");
			expect(live.prompts).toHaveLength(1);
		} finally {
			service.stop();
		}
	});
});
