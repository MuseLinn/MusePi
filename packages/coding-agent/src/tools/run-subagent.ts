/**
 * `run_subagent` — experimental background helper tool for a bot's private
 * chat (W514).
 *
 * Registered by the bundled `tool-run-subagent` plugin (experimental, default
 * off). The `enabled` gate keeps it out of every session slate unless the
 * `bots.experimentalHelper` setting is on AND the session is a bot private
 * chat that is not itself a helper: coding sessions and group rooms never see
 * it. Execution resolves the daemon host handle registered for the calling
 * session and delegates lifecycle/persistence/cap/results to it; no host means
 * this is not a bot chat with a live daemon.
 */
import { type as arktype } from "@musepi/musepi-type";
import { BOT_HELPER_MAX_ACTIVE, RUN_SUBAGENT_TOOL_NAME } from "@musepi/pi-wire";
import { helperStartedNote } from "../bots/helpers/prompt";
import { getBotHelperParentHost, type HelperStartToolResult } from "../bots/helpers/runtime";
import type { ExtensionContext, ToolEnablementContext } from "../extensibility/extensions/types";
import runSubagentDescription from "../prompts/tools/run_subagent.md" with { type: "text" };
import { ToolError } from "./tool-errors";

const runSubagentSchema = arktype({
	name: arktype("string").describe("Short helper label, at most 80 characters."),
	task: arktype("string").describe("Self-contained task; the helper cannot see this conversation."),
	"instructions?": arktype("string").describe("Optional extra instructions from the bot."),
});

export type RunSubagentParams = typeof runSubagentSchema.infer;

export class RunSubagentTool {
	readonly name = RUN_SUBAGENT_TOOL_NAME;
	readonly label = "Run background helper";
	readonly description = runSubagentDescription.trim();
	readonly parameters = runSubagentSchema;
	readonly loadMode = "essential" as const;
	readonly approval = "write" as const;

	/** Bot-only and default-off: the setting, the bot private chat identity and
	 *  "not a helper itself" are all required. */
	enabled(context: ToolEnablementContext): boolean {
		return (
			context.settings.get("bots.experimentalHelper") === true &&
			context.botLane === true &&
			typeof context.botId === "string" &&
			context.botId.length > 0 &&
			context.helperSession !== true
		);
	}

	async execute(
		toolCallId: string,
		params: RunSubagentParams,
		_signal: AbortSignal | undefined,
		_onUpdate: unknown,
		ctx: ExtensionContext,
	): Promise<{ content: Array<{ type: "text"; text: string }>; details: HelperStartToolResult }> {
		const name = typeof params.name === "string" ? params.name.trim() : "";
		if (!name) throw new ToolError("run_subagent needs a non-empty name");
		if (name.length > 80) throw new ToolError("run_subagent name must be at most 80 characters");
		const task = typeof params.task === "string" ? params.task.trim() : "";
		if (!task) throw new ToolError("run_subagent needs a non-empty self-contained task");
		const instructions =
			typeof params.instructions === "string" && params.instructions.trim() ? params.instructions.trim() : undefined;
		if (ctx.settings.get("bots.experimentalHelper") !== true) {
			throw new ToolError(
				"Background helpers are disabled. Enable 'Background helpers for bots (experimental)' in Settings → Model → Bots first.",
			);
		}
		const sessionId = ctx.sessionManager.getSessionId();
		const host = getBotHelperParentHost(sessionId);
		if (!host) {
			throw new ToolError("run_subagent is only available in a bot's private chat on the desktop app.");
		}
		const result = await host.start({ callId: toolCallId, name, task, instructions });
		if (result.ok) {
			// The host provides the authoritative note; keep the fallback in one place.
			result.note ||= helperStartedNote(name);
		} else if (result.code === "cap") {
			result.error = `${BOT_HELPER_MAX_ACTIVE} background helpers are already running for this bot. Wait for a result or stop one before starting another.`;
		}
		return {
			content: [{ type: "text", text: JSON.stringify(result) }],
			details: result,
		};
	}
}
