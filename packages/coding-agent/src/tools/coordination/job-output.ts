/**
 * `job_output` — wait for background jobs and settle on the first result.
 *
 * dsh's `job_output` waits for a job's output. Ours must also stay able to wait
 * on a peer message at the same time: the previous `hub wait` settled on
 * whichever came first, and callers rely on not having to know in advance which
 * it will be. Rather than drop that, the tool keeps one opt-in field,
 * `awaitMessages`, that adds the message leg — off by default, so the plain
 * shape is dsh's.
 *
 * The race itself lives in `wait.ts` and is shared with `process`' `wait` op,
 * which still serves the peer-only and process cases.
 */

import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult, AgentToolUpdateCallback } from "@musepi/pi-agent-core";
import type { Settings } from "../../config/settings";
import type { AgentRegistry } from "../../registry/agent-registry";
import type { ToolSession } from "../contract";
import type { CoordinationDetails } from "./types";
import { executeWait, type WaitMessagingDeps } from "./wait";

const jobOutputSchema = type({
	"ids?": type("string[]").describe("Job ids to wait for; omit to watch every running job you own"),
	"from?": type("string").describe("Only accept a message from this agent id (requires awaitMessages)"),
	"awaitMessages?": type("boolean").describe(
		"Also settle on an incoming peer message, whichever arrives first; default false",
	),
	"timeoutMs?": type("number").describe("Wait window in milliseconds (0 waits indefinitely)"),
});

type JobOutputParams = typeof jobOutputSchema.infer;

/** The session's peer surface, or null when this session cannot address peers. */
function messagingOf(session: ToolSession): WaitMessagingDeps | null {
	const registry: AgentRegistry | undefined = session.agentRegistry;
	const senderId = session.getAgentId?.() ?? null;
	if (!registry || !senderId) return null;
	return { registry, senderId, settings: session.settings as Settings };
}

/** `job_output` — block for job output, optionally racing an incoming message. */
export class JobOutputTool implements AgentTool<typeof jobOutputSchema, CoordinationDetails> {
	readonly name = "job_output";
	readonly label = "Job output";
	readonly summary = "Wait for background job output.";
	readonly description =
		"Wait until a watched job settles, the window elapses, or (with awaitMessages) a peer message arrives — whichever comes FIRST, not when every job finishes; call again to keep waiting. A settled snapshot consumes that job's auto-delivery. With no running jobs and no messages it returns immediately instead of blocking.";
	readonly parameters = jobOutputSchema;
	readonly strict = true;
	/** Waiting reads job state; it starts and stops nothing. */
	readonly approval = "read" as const;
	readonly loadMode = "essential";
	readonly interruptible = true;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		params: JobOutputParams,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<CoordinationDetails>,
	): Promise<AgentToolResult<CoordinationDetails>> {
		// `from` filters the message leg; without that leg it would silently do
		// nothing, so say so rather than ignore it.
		if (params.from?.trim() && !params.awaitMessages) {
			return {
				content: [{ type: "text", text: "`from` filters messages and needs `awaitMessages: true`." }],
				details: { op: "wait", jobs: [] },
				isError: true,
			};
		}
		return executeWait(
			this.session,
			{
				messaging: params.awaitMessages ? messagingOf(this.session) : null,
				ownerId: this.session.getAgentId?.() ?? undefined,
				manager: this.session.asyncJobManager,
			},
			{ ids: params.ids, from: params.from, timeoutMs: params.timeoutMs },
			signal,
			onUpdate,
		);
	}
}
