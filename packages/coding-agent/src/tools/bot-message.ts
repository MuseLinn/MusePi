/**
 * `bot_message` — how one bot talks to another.
 *
 * Three modes, because they answer three different needs and collapsing them
 * would lose the distinction that matters to the receiver:
 *
 * - **ask** — send, wait for the reply, return it. The caller needs an answer.
 * - **tell** — send and do not wait. The receiver is woken and acts; the caller
 *   has handed on finished work and does not need a reply.
 * - **note** — leave a SILENT message. The receiver is not woken, no turn is
 *   queued, and it reads the note the next time it works. This mode exists
 *   because a bot with nothing to act on now should still be told something — a
 *   finished hand-off, a status fact, a correction for next time. Waking a bot
 *   for that is a turn nobody asked for and noise in its context.
 *
 * The mode is delivery metadata, not storage: a `note` reaches the target marked
 * as a silent note, so the receiver can tell "this arrived while I was idle"
 * from "this woke me".
 *
 * Offered only where a roster exists (a bot's own session or a room). A
 * workbench session has no peers, so the tool is not registered there at all
 * rather than registered and failing.
 */
import { type } from "@musepi/musepi-type";
import type { AgentToolResult, CustomTool } from "../extensibility/custom-tools/types";

const botMessageSchema = type({
	to: type("string").describe(
		"Target bot: its id, or its display name when that name is unambiguous among this team's bots.",
	),
	mode: type
		.enumerated("ask", "tell", "note")
		.describe(
			"ask sends and waits for the reply; tell sends and does not wait (the receiver is woken and acts); note leaves a silent message the receiver reads next time it works, without being woken and without starting a turn.",
		),
	message: type("string").describe(
		"What to say. Self-contained: the receiver does not see this conversation.",
	),
	"context?": type("string").describe(
		"Optional one-line label for why this was sent (a task name, a decision id), kept with the message.",
	),
});

export type BotMessageParams = typeof botMessageSchema.infer;

/** What the daemon injects: the team roster the tool resolves against. */
export interface BotMessageHandle {
	/** This session's bot, or null when the session is not a bot's own. */
	sender(): string | null;
	/** Resolve a recipient by id or unambiguous display name. */
	resolve(target: string): { botId: string; name: string } | { error: string };
	send(input: {
		botId: string;
		mode: "ask" | "tell" | "note";
		message: string;
		context?: string;
	}): Promise<{ delivered: true; reply?: string; woke: boolean }>;
}

function textResult(value: unknown): AgentToolResult<unknown, unknown> {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export function createBotMessageTool(handle: BotMessageHandle): CustomTool<typeof botMessageSchema> {
	return {
		name: "bot_message",
		label: "Message a bot",
		loadMode: "essential",
		description:
			"Message another bot on this team. mode=ask when you need an answer to continue; mode=tell to hand on finished work (the receiver is woken); mode=note to leave a silent note the receiver reads next time it works — a note never wakes it and never starts a turn. The receiver does not see this conversation, so the message must stand alone.",
		parameters: botMessageSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: BotMessageParams): Promise<AgentToolResult<unknown, unknown>> {
			const sender = handle.sender();
			if (!sender) {
				return textResult({
					ok: false,
					error: "this session is not a bot conversation, so it has no peers to message",
				});
			}
			const message = params.message.trim();
			if (!message) return textResult({ ok: false, error: "message must not be empty" });

			const target = handle.resolve(params.to.trim());
			if ("error" in target) return textResult({ ok: false, error: target.error });
			// Messaging yourself would wake this session inside its own turn.
			if (target.botId === sender) {
				return textResult({ ok: false, error: "this session belongs to that bot; message another one" });
			}

			const sent = await handle.send({
				botId: target.botId,
				mode: params.mode,
				message,
				...(params.context ? { context: params.context } : {}),
			});
			return textResult({
				ok: true,
				to: target,
				mode: params.mode,
				woke: sent.woke,
				// Only `ask` has an answer to return; saying so explicitly keeps a
				// missing reply from reading as a failed one.
				...(sent.reply !== undefined ? { reply: sent.reply } : {}),
			});
		},
	};
}
