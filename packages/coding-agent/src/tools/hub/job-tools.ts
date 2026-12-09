/**
 * `job_list` and `job_kill`, split out of `hub` and named the way dsh names them.
 *
 * `hub` bundled three unrelated things behind one `op` switch — peer messaging, background
 * jobs, and long-running process supervision — and the name said none of them. The cost was
 * visible in `task.md`, whose description had to teach the model to call `hub jobs`.
 *
 * These two are the low-risk half of the split: both are thin wrappers over functions that
 * already existed and were already exported (`executeJobsSnapshot`, `executeCancel`), so what
 * moves is dispatch and schema, not behaviour.
 *
 * **`job_output` is deliberately not here yet.** Its wait settles on either a finished job or
 * an incoming message, and that logic is entangled with the messaging and poll-window code
 * inside `ProcessTool`. Pulling it out is a separate step with its own regression surface; doing it
 * in the same commit as these two would mix a rename with a rewrite.
 */

import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { type } from "@musepi/musepi-type";
import type { ToolSession } from "../contract";
import { executeCancel, executeJobsSnapshot } from "./jobs";
import type { CoordinationDetails } from "./types";

const listSchema = type({});

const killSchema = type({
	ids: type("string[]").describe("Job ids to kill."),
});

/** The owner scope a job tool applies: the calling agent, when the host has one. */
function ownerIdOf(session: ToolSession): string | undefined {
	return session.getAgentId?.() ?? undefined;
}

/** What a job tool returns when the host has no asynchronous job manager. */
function noJobsAvailable(): AgentToolResult<CoordinationDetails> {
	return {
		content: [{ type: "text" as const, text: "Background jobs are not available in this session." }],
		details: {} as CoordinationDetails,
	};
}

/** `job_list` — a status snapshot of every job this agent owns, without waiting. */
export class JobListTool implements AgentTool<typeof listSchema, CoordinationDetails> {
	readonly name = "job_list";
	readonly label = "Jobs";
	readonly summary = "Status snapshot of every background job without waiting.";
	readonly description =
		"Status snapshot of every background job this agent owns. Does not wait: a settled row consumes its auto-delivery, so finished jobs are collected without polling.";
	readonly parameters = listSchema;
	readonly strict = true;
	/** A snapshot reads process state and changes nothing. */
	readonly approval = "read" as const;
	readonly loadMode = "essential";

	constructor(private readonly session: ToolSession) {}

	async execute(): Promise<AgentToolResult<CoordinationDetails>> {
		const manager = this.session.asyncJobManager;
		if (!manager) return noJobsAvailable();
		return executeJobsSnapshot(this.session, manager, ownerIdOf(this.session));
	}
}

/** `job_kill` — stop jobs by id. */
export class JobKillTool implements AgentTool<typeof killSchema, CoordinationDetails> {
	readonly name = "job_kill";
	readonly label = "Kill jobs";
	readonly summary = "Kill background jobs by id.";
	readonly description =
		"Kill background jobs by id when they have hung, stalled, or are no longer needed. Returns immediately.";
	readonly parameters = killSchema;
	readonly strict = true;
	/** Killing a process changes what is running, so it takes the exec tier. */
	readonly approval = "exec" as const;
	readonly loadMode = "essential";

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		params: { ids: string[] },
	): Promise<AgentToolResult<CoordinationDetails>> {
		const manager = this.session.asyncJobManager;
		if (!manager) return noJobsAvailable();
		return executeCancel(this.session, manager, ownerIdOf(this.session), params.ids);
	}
}
