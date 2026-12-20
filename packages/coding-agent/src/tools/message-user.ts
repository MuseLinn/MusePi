/**
 * `message_user` — post a direct message visible to the user in this bot's
 * 1v1 chat during a bot-to-bot or background turn.
 *
 * When a bot is woken by `message_bot`, its normal written reply is routed
 * back to the calling bot (and recorded in the two-bot DM overlay) while being
 * hidden from the bot's 1v1 chat with the user. Calling `message_user` posts
 * a first-class chat message directly into the bot's 1v1 transcript with the
 * user (and updates its sidebar preview), distinct from:
 * - `notify_user` (mid-turn progress update card), and
 * - `send_notification` (durable alert in the top-right notification bell).
 */
import { type } from "@musepi/musepi-type";
import type { AgentToolResult, CustomTool } from "../extensibility/custom-tools/types";

const messageUserSchema = type({
	message: type("string").describe("The message to send directly to the user in your 1v1 chat with them."),
});

export type MessageUserParams = typeof messageUserSchema.infer;

export interface MessageUserDetails {
	message: string;
}

export function createMessageUserTool(): CustomTool<typeof messageUserSchema, MessageUserDetails> {
	return {
		name: "message_user",
		label: "Message user",
		loadMode: "essential",
		description:
			"Send a direct message visible to the user in your 1v1 chat with them. Use this during a bot-to-bot turn (when woken by message_bot) or background/scheduled turn when you want the user to directly see a greeting, message, or result in your 1v1 conversation — normal written replies in a bot-to-bot turn are routed back to the calling bot and hidden from your 1v1 chat with the user. Do not use this during a normal turn started by the user (just reply in plain text), and do not use send_notification for 1v1 chat messages (send_notification is only for durable alerts in the top-right notification bell).",
		parameters: messageUserSchema,
		approval: () => ({ tier: "write", policy: "allow" }),
		async execute(_toolCallId: string, params: MessageUserParams): Promise<AgentToolResult<MessageUserDetails>> {
			const message = params.message.trim();
			if (!message) {
				return {
					content: [{ type: "text", text: JSON.stringify({ ok: false, error: "message cannot be empty" }) }],
					details: { message: "" },
				};
			}
			return {
				content: [
					{
						type: "text",
						text: JSON.stringify({
							ok: true,
							delivered: true,
							note: "Message posted directly to your 1v1 chat with the user.",
						}),
					},
				],
				details: { message },
			};
		},
	};
}
