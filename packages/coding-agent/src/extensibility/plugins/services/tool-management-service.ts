/**
 * `toolManagement` as a Cordis service — which tools the live session offers.
 *
 * Tools are session-scoped: the same plugin instance serves several sessions, and activating a
 * tool for one must not change another. `runner.initialize` copies the host's handlers into the
 * shared runtime, and the service resolves the live session through `currentSessionScope()`, so
 * `ctx.toolManagement.setActiveTools(…)` acts on the calling session's slate.
 *
 * Outside a session there is no slate; reading it throws instead of returning an empty list that
 * a caller could mistake for "the session has no tools".
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { currentSessionScope } from "../../extensions/session-dispatch";
import type { ExtensionActions, ToolInfo } from "../../extensions/types";
import type { SlashCommandInfo } from "../../slash-commands";

/** Resolve the live session's actions, or say why there are none. */
function actionsOf(ctx: Context): ExtensionActions {
	const actions = currentSessionScope()?.actions;
	if (!actions) {
		throw new Error("ctx.toolManagement is only available inside a session (session_start or a tool call)");
	}
	return actions;
}

/** The `toolManagement` service a plugin resolves. */
export class ToolManagementService extends Service {
	constructor(ctx: Context) {
		super(ctx, "toolManagement");
	}

	getActiveTools(): string[] {
		return actionsOf(this.ctx).getActiveTools();
	}

	setActiveTools(toolNames: string[]): Promise<void> {
		return actionsOf(this.ctx).setActiveTools(toolNames);
	}

	getAllTools(): ToolInfo[] {
		return actionsOf(this.ctx).getAllTools();
	}

	getCommands(): SlashCommandInfo[] {
		return actionsOf(this.ctx).getCommands();
	}
}
