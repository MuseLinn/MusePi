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
});
