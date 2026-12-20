/**
 * `message_bot` — how one bot talks to another.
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

const messageBotSchema = type({
	to: type("string").describe(
		"Target bot: its id, or its display name when that name is unambiguous among this team's bots.",
	),
	mode: type
		.enumerated("ask", "tell", "note")
		.describe(
			"ask sends and waits for the reply; tell sends and does not wait (the receiver is woken and acts); note leaves a silent message the receiver reads next time it works, without being woken and without starting a turn.",
		),
	"when?": type
		.enumerated("now", "queue")
		.describe(
			"Busy-receiver lane (ask/tell only): now = steer into the receiver's current turn at the next step boundary (may redirect its work; an ask reply is then marked steered and read back from after the injection); queue = wait for its own turn after the current one (ask then waits for that new turn — the default when the receiver is busy). Idle receivers start a turn immediately either way. note ignores this.",
		),
	message: type("string").describe("What to say. Self-contained: the receiver does not see this conversation."),
	"context?": type("string").describe(
		"Optional one-line label for why this was sent (a task name, a decision id), kept with the message.",
	),
});

export type BotMessageParams = typeof messageBotSchema.infer;

/** What the daemon injects: the team roster the tool resolves against. */
export interface MessageBotHandle {
	/** This session's bot, or null when the session is not a bot's own. */
	sender(): string | null;
	/** Resolve a recipient by id or unambiguous display name. */
	resolve(target: string): { botId: string; name: string } | { error: string };
	send(input: {
		botId: string;
		mode: "ask" | "tell" | "note";
		message: string;
		context?: string;
		/** Busy-lane choice (W340): now=steer current turn, queue=own turn after. */
		when?: "now" | "queue";
		/** Idempotency key derived from this tool call (W340): a repeat
		 *  delivery with the same key returns the first result. */
		requestIdentity?: string;
	}): Promise<{ delivered: true; reply?: string; woke: boolean; steered?: boolean }>;
}

function textResult(value: unknown): AgentToolResult<unknown, unknown> {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export function createMessageBotTool(handle: MessageBotHandle): CustomTool<typeof messageBotSchema> {
	return {
		name: "message_bot",
		label: "Message a bot",
		loadMode: "essential",
		description:
			"Message another bot on this team. mode=ask when you need an answer to continue; mode=tell to hand on finished work (the receiver is woken); mode=note to leave a silent note the receiver reads next time it works — a note never wakes it and never starts a turn. When the receiver is busy, ask defaults to queue (its own turn after the current one; the reply is that new turn's answer) and tell defaults to queue too (no mid-turn redirect); pass when=now only to deliberately steer its current turn mid-flight (an ask then returns steered:true with the reply read from after the injection). The receiver does not see this conversation, so the message must stand alone. Note: the receiver's normal written reply stays in the bot-to-bot channel and is hidden from its 1v1 chat with the user; if you want the receiver to send a visible message directly to the user in its own 1v1 chat, ask it to call message_user (not send_notification, which only posts to the top-right notification bell).",
		parameters: messageBotSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(
			toolCallId: string,
			params: BotMessageParams,
			_onUpdate?: unknown,
			_ctx?: unknown,
			signal?: AbortSignal,
		): Promise<AgentToolResult<unknown, unknown>> {
			if (signal?.aborted) {
				return textResult({ ok: false, error: "cancelled by user" });
			}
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

			const sendPromise = handle.send({
				botId: target.botId,
				mode: params.mode,
				message,
				...(params.context ? { context: params.context } : {}),
				...(params.when ? { when: params.when } : {}),
				// Idempotency (W340): the tool-call id names this delivery;
				// a retried tool call with the same id dedupes receiver-side.
				requestIdentity: toolCallId,
			});
			let onAbort: (() => void) | undefined;
			const sent = signal
				? await Promise.race([
						sendPromise,
						new Promise<null>(resolve => {
							if (signal.aborted) {
								resolve(null);
								return;
							}
							onAbort = () => resolve(null);
							signal.addEventListener("abort", onAbort, { once: true });
						}),
					]).finally(() => {
						if (onAbort) signal.removeEventListener("abort", onAbort);
					})
				: await sendPromise;
			if (!sent) {
				return textResult({ ok: false, error: "cancelled by user" });
			}
			return textResult({
				ok: true,
				to: target,
				mode: params.mode,
				woke: sent.woke,
				...(sent.steered ? { steered: true } : {}),
				// Only `ask` has an answer to return; saying so explicitly keeps a
				// missing reply from reading as a failed one.
				...(sent.reply !== undefined ? { reply: sent.reply } : {}),
			});
		},
	};
}
