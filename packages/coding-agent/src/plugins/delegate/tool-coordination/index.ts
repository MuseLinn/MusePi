/** Agent-to-agent messaging and async background job coordination. */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { JobOutputTool } from "@musepi/pi-coding-agent/tools/coordination/job-output";
import { JobKillTool, JobListTool } from "@musepi/pi-coding-agent/tools/coordination/job-tools";
import { CheckInboxTool, ListAgentsTool } from "@musepi/pi-coding-agent/tools/coordination/peer-tools";
import { SendMessageTool } from "@musepi/pi-coding-agent/tools/coordination/send-message";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";

export const name = "musepi-tool-coordination";
export const inject = [] as const;

/** Provides `send_message`, `list_agents`, `check_inbox`, `job_list`, `job_kill`, and `job_output`. */
export function apply(ctx: PluginAPI): void {
	ctx.effect(() => activateCapability("tool", "send_message"), "tool-coordination:send_message");
	ctx.effect(
		() =>
			registerToolProvider("send_message", session => new SendMessageTool(session), {
				packageName: name,
			}),
		"tool-coordination:provide:send_message",
	);

	ctx.effect(() => activateCapability("tool", "list_agents"), "tool-coordination:list_agents");
	ctx.effect(
		() =>
			registerToolProvider("list_agents", session => new ListAgentsTool(session), {
				packageName: name,
			}),
		"tool-coordination:provide:list_agents",
	);

	ctx.effect(() => activateCapability("tool", "check_inbox"), "tool-coordination:check_inbox");
	ctx.effect(
		() =>
			registerToolProvider("check_inbox", session => new CheckInboxTool(session), {
				packageName: name,
			}),
		"tool-coordination:provide:check_inbox",
	);

	ctx.effect(() => activateCapability("tool", "job_list"), "tool-coordination:job_list");
	ctx.effect(
		() =>
			registerToolProvider("job_list", session => new JobListTool(session), {
				packageName: name,
			}),
		"tool-coordination:provide:job_list",
	);

	ctx.effect(() => activateCapability("tool", "job_kill"), "tool-coordination:job_kill");
	ctx.effect(
		() =>
			registerToolProvider("job_kill", session => new JobKillTool(session), {
				packageName: name,
			}),
		"tool-coordination:provide:job_kill",
	);

	ctx.effect(() => activateCapability("tool", "job_output"), "tool-coordination:job_output");
	ctx.effect(
		() =>
			registerToolProvider("job_output", session => new JobOutputTool(session), {
				packageName: name,
			}),
		"tool-coordination:provide:job_output",
	);
}
