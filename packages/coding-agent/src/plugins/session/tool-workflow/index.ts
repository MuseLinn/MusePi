/** Discover and run sandboxed multi-agent workflows (`list_workflows`, `run_workflow`). */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";
import { ListWorkflowsTool, RunWorkflowTool } from "@musepi/pi-coding-agent/tools/workflow";

export const name = "musepi-tool-workflow";
export const inject = [] as const;

/** Provides `list_workflows` and `run_workflow`. */
export function apply(ctx: PluginAPI): void {
	ctx.effect(() => activateCapability("tool", "list_workflows"), "tool-workflow:list_workflows");
	ctx.effect(
		() =>
			registerToolProvider("list_workflows", session => new ListWorkflowsTool(session), {
				packageName: name,
			}),
		"tool-workflow:provide:list_workflows",
	);

	ctx.effect(() => activateCapability("tool", "run_workflow"), "tool-workflow:run_workflow");
	ctx.effect(
		() =>
			registerToolProvider("run_workflow", session => new RunWorkflowTool(session), {
				packageName: name,
			}),
		"tool-workflow:provide:run_workflow",
	);
}
