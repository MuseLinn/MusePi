/**
 * Guidance owned by the notification tools, registered as a `registerTool`
 * contribution so it exists exactly while the tools do.
 */
import type { PromptHostSurface } from "@musepi/pi-coding-agent/prompts/host";
import { PROMPT_ORDERS } from "@musepi/pi-coding-agent/prompts/orders";
import { prompt } from "@musepi/pi-utils";

export const NOTIFICATION_PROMPT_OWNER = "bundled:notification-tools";

/** The tool's own description: what it is for, in one paragraph. */
export const TOOL_DESCRIPTION =
	"Publish a durable notification to the user's notification center. Survives the turn, unlike notify_user's progress row. Give it a key when the condition it reports can end.";

const GUIDANCE = `Use \`send_notification\` for a signal the user must still find later: a long job finishing, a
condition that needs their attention after this turn. It publishes to the notification bell and survives the
turn. Use \`notify_user\` for progress the reader follows while watching the transcript — that one is part of
the conversation and leaves with it. Never use both for the same fact.

Give a note a \`key\` when the condition it reports can end, then retract it with \`dismiss_notification\` once it
does — a failure that recovered must not keep blinking.`;

/** Rendered lazily so a language switch reaches the next turn. */
export function renderNotificationToolGuidance(): string {
	return prompt.render(GUIDANCE);
}

export function registerNotificationToolPrompts(host: PromptHostSurface): () => void {
	host.removeByOwner(NOTIFICATION_PROMPT_OWNER);
	return host.registerTool({
		tool: "send_notification",
		order: PROMPT_ORDERS.tool,
		text: renderNotificationToolGuidance,
		owner: NOTIFICATION_PROMPT_OWNER,
	});
}
