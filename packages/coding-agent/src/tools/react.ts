/**
 * `react` — the bot's own quiet emoji reaction to a message in its
 * session (W372, OMB `agents-reaction-tool` caliber).
 *
 * One verb, explicit switch: `on:true` records this bot's reaction,
 * `on:false` removes it; repeating the same state is safe and reports
 * itself unchanged. A reaction is quiet feedback only: it never starts
 * a turn, never answers an approval/question card, and never wakes
 * anyone. Targeting is explicit: `messageId` when you mean a specific
 * message (ids come from the transcript/thinking), otherwise the newest
 * user message in this session.
 */
import { type } from "@musepi/musepi-type";
import { normalizeReaction, REACTION_EMOJI } from "../bots/reactions";
import type { AgentToolResult, CustomTool } from "../extensibility/custom-tools/types";

const reactSchema = type({
	emoji: type("string").describe(
		`Exactly one emoji (any single emoji is accepted; quick picks: ${REACTION_EMOJI.join(" ")}). Skin tones and presentation suffixes normalize to the base emoji.`,
	),
	on: type("boolean").describe("true adds this bot's reaction; false removes it. Repeating the same state is safe."),
	"messageId?": type("string").describe("Target entry id in this session. Omit to react to the newest user message."),
});

export type ReactParams = typeof reactSchema.infer;

/** What the daemon injects: the host's bot-reaction seam. */
export interface ReactHandle {
	react(input: {
		messageId?: string;
		emoji: string;
		on: boolean;
	}): Promise<{ ok: true; entryId: string; changed: boolean; ownEmoji?: string } | { ok: false; error: string }>;
}

function textResult(value: unknown): AgentToolResult<unknown, unknown> {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export function createReactTool(handle: ReactHandle): CustomTool<typeof reactSchema> {
	return {
		name: "react",
		label: "React",
		loadMode: "essential",
		description:
			"React quietly to a message in this conversation with one emoji. Use it for a light acknowledgement or a feeling that does not deserve a turn (a 👍 welcomes, ❤️/😂/😮/😢/🙏 respond) — not as a substitute for answering, and never on approval or question cards (those need a real answer). A reaction starts no turn and is not an approval. Prefer the newest user message unless you name a messageId. Note the reverse direction: the person's 👍/👎 on your newest message while your question is still pending settles it (👍 = the yes-like option or “Yes”, 👎 = no-like or “No”); a 👍 likewise settles a parked computer handoff as done.",
		parameters: reactSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: ReactParams): Promise<AgentToolResult<unknown, unknown>> {
			const emoji = normalizeReaction(params.emoji);
			if (!emoji) {
				return textResult({
					ok: false,
					error: `unsupported reaction emoji ${JSON.stringify(params.emoji)} — use exactly one emoji (quick picks: ${REACTION_EMOJI.join(" ")})`,
				});
			}
			const result = await handle.react({
				emoji,
				on: params.on === true,
				...(params.messageId ? { messageId: params.messageId } : {}),
			});
			if (!result.ok) return textResult({ ok: false, error: result.error });
			const current = result.ownEmoji ? ` Your ${result.ownEmoji} reaction remains.` : "";
			const action = result.changed
				? params.on
					? "Reaction recorded."
					: "Reaction removed."
				: params.on
					? "Reaction already recorded."
					: `Reaction unchanged: no reaction was removed.${current}`;
			return textResult({
				ok: true,
				entryId: result.entryId,
				changed: result.changed,
				...(result.ownEmoji ? { ownEmoji: result.ownEmoji } : {}),
				note: `${action} It is quiet feedback, not an approval, and no turn was started.`,
			});
		},
	};
}
