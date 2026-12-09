/**
 * Peer messaging, named the way dsh names it.
 *
 * dsh has three tools here, one per verb: `send_message` (send), `list_agents` (discover
 * peers) and `wait_agent` (block for input). A single tool used to bundle all of that behind one
 * `op` switch next to process supervision, so `hub send` and `hub start` were the same
 * tool doing unrelated things — and `task.md` had to teach the model to call `hub send`
 * to reach a subagent.
 *
 * This file is `send_message` only: one verb, one schema, no mode flags. The earlier
 * version folded `inbox` and `list` in as boolean fields, which re-created the exact
 * problem the split exists to remove — a tool whose name describes one of its three
 * jobs. Discovery is `list_agents`; reading the mailbox is `check_inbox`.
 *
 * **Why `check_inbox` is not dsh's shape.** dsh has no drain-without-blocking call at
 * all, and for good reason: peer messages are injected automatically at each step
 * boundary, and stranded ones wake a turn on their own, so an agent never has to ask.
 * MusePi keeps one thing dsh lacks — `peek`, reading the mailbox WITHOUT consuming it —
 * which is genuinely useful when a message should stay queued for the normal injection
 * path. That is a real difference, so it gets a real tool rather than a flag on send.
 */

import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { prompt } from "@musepi/pi-utils";
import sendDescription from "../../prompts/tools/send-message.md" with { type: "text" };
import type { AgentRegistry } from "../../registry/agent-registry";
import type { ToolSession } from "../contract";
import { executeSend } from "./messaging";
import type { CoordinationDetails } from "./types";

const sendMessageSchema = type({
	to: type("string").describe('recipient agent id, or "all" to broadcast'),
	message: type("string").describe("message body"),
	"replyTo?": type("string").describe("message id being answered"),
	"await?": type("boolean").describe('wait for the recipient\'s reply (invalid with to:"all")'),
	"timeoutMs?": type("number").describe("await: reply timeout in milliseconds"),
});

type SendMessageParams = typeof sendMessageSchema.infer;

/** Messaging deps shared by the peer-facing tools; null when this session has no peers. */
export interface MessagingDeps {
	registry: AgentRegistry;
	senderId: string;
	settings: ToolSession["settings"];
}

/** The session's peer surface, or null when it cannot address peers. */
export function messagingDepsOf(session: ToolSession): MessagingDeps | null {
	const registry = session.agentRegistry;
	const senderId = session.getAgentId?.() ?? null;
	if (!registry || !senderId) return null;
	return { registry, senderId, settings: session.settings };
}

/** Shared refusal for every peer tool when the session cannot address peers. */
export function noPeerMessagingResult(op: CoordinationDetails["op"]): AgentToolResult<CoordinationDetails> {
	return {
		content: [{ type: "text", text: "Peer messaging is unavailable in this session." }],
		details: { op },
		isError: true,
	};
}

/** `send_message` — deliver a message to one peer or broadcast to all. */
export class SendMessageTool implements AgentTool<typeof sendMessageSchema, CoordinationDetails> {
	readonly name = "send_message";
	readonly label = "Send message";
	readonly summary = "Message a peer agent.";
	readonly description: string;
	readonly parameters = sendMessageSchema;
	readonly strict = true;
	/** Peer DMs are read-tier: they reach another agent's context, not the filesystem. */
	readonly approval = "read" as const;
	readonly loadMode = "essential";

	constructor(private readonly session: ToolSession) {
		this.description = prompt.render(sendDescription);
	}

	async execute(
		_toolCallId: string,
		params: SendMessageParams,
		signal?: AbortSignal,
	): Promise<AgentToolResult<CoordinationDetails>> {
		const deps = messagingDepsOf(this.session);
		if (!deps) return noPeerMessagingResult("send");
		return executeSend(deps, params, signal);
	}
}
