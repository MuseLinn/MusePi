/**
 * `sessionActions` as a Cordis service — the session's write side (send, append).
 *
 * `runner.initialize` copies the host's actions into the shared runtime; the façade exposed them
 * as `ctx.sessionActions.*` and simply forwarded. The service keeps the same call shape but
 * resolves the LIVE session through `currentSessionScope()`, so one service instance answers for
 * whichever session the calling handler belongs to — the same rule `systemPrompt.host` and
 * `workingDirectory` already follow.
 *
 * Outside a session there is nothing to send to, so reading it throws with a message that names
 * the mistake instead of silently dropping the message. A plugin wires these calls in a
 * `session_start` handler or a tool's `execute`, where the session is live.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { ImageContent, TextContent } from "@musepi/pi-ai";
import type { CustomMessagePayload } from "../../../session/messages";
import { currentSessionScope } from "../../extensions/session-dispatch";
import type { ExtensionActions } from "../../extensions/types";

/** Resolve the live session's actions, or say why there are none. */
function actionsOf(ctx: Context): ExtensionActions {
	const actions = currentSessionScope()?.actions;
	if (!actions) {
		throw new Error("ctx.sessionActions is only available inside a session (session_start or a tool call)");
	}
	return actions;
}

/** The `sessionActions` service a plugin resolves. */
export class SessionActionsService extends Service {
	constructor(ctx: Context) {
		super(ctx, "sessionActions");
	}

	appendEntry<T = unknown>(customType: string, data?: T): void {
		actionsOf(this.ctx).appendEntry(customType, data);
	}

	sendMessage<T = unknown>(
		message: CustomMessagePayload<T>,
		options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
	): void {
		actionsOf(this.ctx).sendMessage(message, options);
	}

	sendUserMessage(
		content: string | (TextContent | ImageContent)[],
		options?: { deliverAs?: "steer" | "followUp" },
	): void {
		actionsOf(this.ctx).sendUserMessage(content, options);
	}
}
