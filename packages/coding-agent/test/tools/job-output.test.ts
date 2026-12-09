/**
 * `job_output` — the wait half of the old `hub` job family.
 *
 * Two things need pinning here, and they pull in opposite directions:
 *
 * 1. The plain tool must behave like dsh's `job_output`: wait for job output,
 *    settle on the first finished job, never on "all of them".
 * 2. The wait that `hub` has always offered raced a job against a peer message.
 *    Splitting the tool must not quietly drop that, so `awaitMessages` keeps it
 *    and these tests prove it still races rather than serializes.
 *
 * The extraction into `wait.ts` is also a pure move: the cases here mirror
 * `hub-wait.test.ts` through the new entry point, so a behaviour change in the
 * move shows up as a diff between the two suites.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AsyncJobManager } from "@musepi/pi-coding-agent/async/job-manager";
import { IrcBus } from "@musepi/pi-coding-agent/irc/bus";
import { AgentRegistry } from "@musepi/pi-coding-agent/registry/agent-registry";
import type { ToolSession } from "@musepi/pi-coding-agent/tools";
import { JobOutputTool } from "@musepi/pi-coding-agent/tools/coordination/job-output";
import type { CoordinationDetails } from "@musepi/pi-coding-agent/tools/coordination/types";

const SELF_ID = "Main";

function makeSession(manager: AsyncJobManager | undefined): ToolSession {
	const stub = {
		cwd: process.cwd(),
		settings: {
			get(key: string): unknown {
				if (key === "async.pollWaitDuration") return "5m";
				if (key === "irc.timeoutMs") return 120_000;
				return undefined;
			},
		},
		agentRegistry: AgentRegistry.global(),
		asyncJobManager: manager,
		getAgentId: () => SELF_ID,
	};
	return stub as unknown as ToolSession;
}

function registerHangingJob(manager: AsyncJobManager, label: string): { id: string; finish: (text: string) => void } {
	const { promise, resolve } = Promise.withResolvers<string>();
	const id = manager.register("bash", label, async () => promise, { ownerId: SELF_ID });
	return { id, finish: resolve };
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content.find(part => part.type === "text")?.text ?? "";
}

describe("job_output", () => {
	beforeEach(() => {
		AgentRegistry.resetGlobalForTests();
		IrcBus.resetGlobalForTests();
	});
	afterEach(() => {
		AgentRegistry.resetGlobalForTests();
		IrcBus.resetGlobalForTests();
	});

	test("a settling job returns its output snapshot", async () => {
		AgentRegistry.global().register({ id: SELF_ID, displayName: "main", kind: "main", session: null });

		const manager = new AsyncJobManager({ onJobComplete: () => {} });
		const job = registerHangingJob(manager, "build");
		const tool = new JobOutputTool(makeSession(manager));

		const pending = tool.execute("call_1", { ids: [job.id] });
		job.finish("built cleanly");

		const result = await pending;
		const details = result.details as CoordinationDetails;
		expect(details.op).toBe("wait");
		expect(details.jobs?.map(j => j.status)).toEqual(["completed"]);
		expect(details.jobs?.[0]?.resultText).toBe("built cleanly");
		expect(textOf(result)).toContain("## Completed (1)");
	});

	test("returns on the FIRST settled job, not when every job finishes", async () => {
		// The old `hub wait` contract: a settled snapshot is the delivery, and the
		// model re-issues to keep waiting. Waiting for all jobs would stall the
		// turn on the slowest one.
		AgentRegistry.global().register({ id: SELF_ID, displayName: "main", kind: "main", session: null });

		const manager = new AsyncJobManager({ onJobComplete: () => {} });
		const fast = registerHangingJob(manager, "fast");
		const slow = registerHangingJob(manager, "slow");
		const tool = new JobOutputTool(makeSession(manager));

		const pending = tool.execute("call_2", { ids: [fast.id, slow.id] });
		fast.finish("fast done");

		const result = await pending;
		const statuses = (result.details as CoordinationDetails).jobs?.map(j => `${j.id}:${j.status}`);
		expect(statuses).toContain(`${fast.id}:completed`);
		// `slow` is still running and must not have been waited on.
		expect(manager.getJob(slow.id)?.status).toBe("running");

		manager.cancel(slow.id);
	});

	test("a job that already settled returns immediately", async () => {
		AgentRegistry.global().register({ id: SELF_ID, displayName: "main", kind: "main", session: null });

		const manager = new AsyncJobManager({ onJobComplete: () => {} });
		const job = registerHangingJob(manager, "already done");
		job.finish("finished earlier");
		await manager.waitForAll();

		// No hanging promise left: a regression to "block until it settles"
		// fails via the test timeout rather than an assertion.
		const result = await new JobOutputTool(makeSession(manager)).execute("call_3", { ids: [job.id] });

		expect((result.details as CoordinationDetails).jobs?.map(j => j.status)).toEqual(["completed"]);
	});

	test("no running jobs and no messages returns immediately instead of blocking", async () => {
		AgentRegistry.global().register({ id: SELF_ID, displayName: "main", kind: "main", session: null });
		AgentRegistry.global().register({
			id: "Sleeper",
			displayName: "task",
			kind: "sub",
			session: null,
			status: "idle",
		});

		const manager = new AsyncJobManager({ onJobComplete: () => {} });
		const result = await new JobOutputTool(makeSession(manager)).execute("call_4", { awaitMessages: true });

		expect(textOf(result)).toContain("No running background jobs to wait for.");
		expect(result.useless).toBe(true);
	});

	test("an unknown job id corrects the caller instead of hanging", async () => {
		AgentRegistry.global().register({ id: SELF_ID, displayName: "main", kind: "main", session: null });

		const manager = new AsyncJobManager({ onJobComplete: () => {} });
		const result = await new JobOutputTool(makeSession(manager)).execute("call_5", { ids: ["no-such-job"] });

		expect(textOf(result)).toContain("No matching jobs found");
	});

	describe("awaitMessages keeps the race the old `hub wait` had", () => {
		test("a peer message settles the wait while watched jobs keep running", async () => {
			const registry = AgentRegistry.global();
			registry.register({ id: SELF_ID, displayName: "main", kind: "main", session: null });
			registry.register({ id: "Peer", displayName: "task", kind: "sub", parentId: SELF_ID, session: null });

			const manager = new AsyncJobManager({ onJobComplete: () => {} });
			const job = registerHangingJob(manager, "long build");
			const tool = new JobOutputTool(makeSession(manager));

			const pending = tool.execute("call_6", { ids: [job.id], awaitMessages: true });
			await IrcBus.global().send({ from: "Peer", to: SELF_ID, body: "lock is free" });

			const result = await pending;
			const details = result.details as CoordinationDetails;
			expect(details.waited?.from).toBe("Peer");
			expect(details.waited?.body).toBe("lock is free");
			// The message won; the job is untouched and still delivering itself.
			expect(manager.getJob(job.id)?.status).toBe("running");

			manager.cancel(job.id);
		});

		test("without awaitMessages a peer message does not settle the wait", async () => {
			// The opt-in must actually gate the leg, otherwise a plain job wait
			// could be cut short by unrelated chatter.
			const registry = AgentRegistry.global();
			// A recipient whose live hand-off throws is the only way a message
			// reaches the mailbox (`IrcBus.send` buffers solely from that catch),
			// so this is what makes "still queued" observable below.
			registry.register({
				id: SELF_ID,
				displayName: "main",
				kind: "main",
				session: { deliverIrcMessage: () => Promise.reject(new Error("session disposed")) },
			} as unknown as Parameters<AgentRegistry["register"]>[0]);
			registry.register({ id: "Peer", displayName: "task", kind: "sub", parentId: SELF_ID, session: null });

			const manager = new AsyncJobManager({ onJobComplete: () => {} });
			const job = registerHangingJob(manager, "long build");
			const tool = new JobOutputTool(makeSession(manager));

			const pending = tool.execute("call_7", { ids: [job.id], timeoutMs: 50 });
			const receipt = await IrcBus.global().send({ from: "Peer", to: SELF_ID, body: "just chatter" });
			expect(receipt.outcome).toBe("failed");
			expect(IrcBus.global().unreadCount(SELF_ID)).toBe(1);

			const result = await pending;
			const details = result.details as CoordinationDetails;
			expect(details.waited).toBeUndefined();
			expect(details.jobs?.map(j => j.status)).toEqual(["running"]);
			// The message is still queued for the model to collect deliberately.
			expect(IrcBus.global().unreadCount(SELF_ID)).toBe(1);

			manager.cancel(job.id);
		});
	});

	test("rejects `from` without awaitMessages rather than silently ignoring it", async () => {
		// `from` filters the message leg. Without that leg it would do nothing at
		// all, and a silently ignored filter is worse than a refusal.
		AgentRegistry.global().register({ id: SELF_ID, displayName: "main", kind: "main", session: null });

		const manager = new AsyncJobManager({ onJobComplete: () => {} });
		const result = await new JobOutputTool(makeSession(manager)).execute("call_8", { from: "Peer" });

		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("awaitMessages");
	});
});
