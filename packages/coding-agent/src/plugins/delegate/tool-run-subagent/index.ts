/** Experimental background helpers for bot private chats (`run_subagent`). */
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { RunSubagentTool } from "@musepi/pi-coding-agent/tools/run-subagent";
export const name = "musepi-tool-run-subagent";
export const inject = ["tools"] as const;

/** Provides `run_subagent`; the tool's own enablement gate keeps it off
 *  unless `bots.experimentalHelper` is on in a bot private chat. */
export function apply(ctx: PluginAPI): void {
	ctx.tools.register(new RunSubagentTool());
}
