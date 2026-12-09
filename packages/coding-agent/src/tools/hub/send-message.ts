/**
 * Peer messaging, split out of `hub` and named the way dsh names it.
 *
 * dsh splits agent messaging into `send_message` (send), `list_agents` (discover peers) and
 * `wait_agent` (block for input). `hub` bundled all of that behind one `op` switch next to
 * process supervision, so `hub send` and `hub start` were the same tool doing unrelated
 * things — and `task.md` had to teach the model to call `hub send` to reach a subagent.
 *
 * This file owns send, inbox and list. The wait stays in `hub`'s `wait` op for now: it is
 * the peer half of the same race `job_output` uses, and moving it needs its own step.
 *
 * `inbox` and `list` have no separate dsh tools (dsh folds discovery into `list_agents` and
 * has no drain-without-blocking call at all), so they ride here as fields rather than
 * becoming tools of their own — inventing `list_agents` and `drain_inbox` for them would
 * add names dsh does not have while splitting one coherent surface three ways.
 */

import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { type } from "@musepi/musepi-type";
import { prompt } from "@musepi/pi-utils";
import type { AgentRegistry } from "../../registry/agent-registry";
import sendDescription from "../../prompts/tools/send-message.md" with { type: "text" };
import type { ToolSession } from "../contract";
import { executeInbox, executeList, executeSend } from "./messaging";
import type { CoordinationDetails } from "./types";

const sendMessageSchema = type({
	"to?": type("string").describe('recipient agent id, or "all" to broadcast'),
	"message?": type("string").describe("message body"),
	"replyTo?": type("string").describe("message id being answered"),
	"await?": type("boolean").describe('wait for the recipient\'s reply (invalid with to:"all")'),
	"timeoutMs?": type("number").describe("await: reply timeout in milliseconds"),
	"inbox?": type("boolean").describe("drain queued messages without blocking, instead of sending"),
	"peek?": type("boolean").describe("with inbox: list messages without consuming them"),
	"list?": type("boolean").describe("list visible peers and what they are doing, instead of sending"),
});

type SendMessageParams = typeof sendMessageSchema.infer;

interface MessagingDeps {
	registry: AgentRegistry;
	senderId: string;
	settings: ToolSession["settings"];
}

/** `send_message` — message a peer, or read the mailbox / roster. */
export class SendMessageTool implements AgentTool<typeof sendMessageSchema, CoordinationDetails> {
	readonly name = "send_message";
	readonly label = "Send message";
	readonly summary = "Message a peer agent, or read your inbox and roster.";
	readonly description: string;
	readonly parameters = sendMessageSchema;
	readonly strict = true;
	/** Peer DMs are read-tier: they reach another agent's context, not the filesystem. */
	readonly approval = "read" as const;
	readonly loadMode = "essential";

	constructor(private readonly session: ToolSession) {
		this.description = prompt.render(sendDescription);
	}

	/** Messaging deps when this session can address peers; null otherwise. */
	#deps(): MessagingDeps | null {
		const registry = this.session.agentRegistry;
		const senderId = this.session.getAgentId?.() ?? null;
		if (!registry || !senderId) return null;
		return { registry, senderId, settings: this.session.settings };
	}

	async execute(
		_toolCallId: string,
		params: SendMessageParams,
		signal?: AbortSignal,
	): Promise<AgentToolResult<CoordinationDetails>> {
		const deps = this.#deps();
		if (!deps) {
			return {
				content: [{ type: "text", text: "Peer messaging is unavailable in this session." }],
				details: { op: "list" },
				isError: true,
			};
		}
		// The three surfaces are mutually exclusive; saying so beats picking one
		// silently and leaving the caller to wonder which it got.
		const modes = [params.list === true, params.inbox === true, !!params.to?.trim()].filter(Boolean).length;
		if (modes > 1) {
			return {
				content: [
					{
						type: "text",
						text: "`list`, `inbox` and `to` are mutually exclusive: pick one of list peers, drain inbox, or send.",
					},
				],
				details: { op: "list" },
				isError: true,
			};
		}

		if (params.list === true) return executeList(deps.registry, deps.senderId);
		if (params.inbox === true) return executeInbox(deps.registry, deps.senderId, params.peek);
		return executeSend(deps, params, signal);
	}
}
