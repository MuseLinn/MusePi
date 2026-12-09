/** Long-running process supervision. */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { ProcessTool } from "@musepi/pi-coding-agent/tools/coordination";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";
export const name = "musepi-tool-process";
export const inject = [] as const;


/** Provides `process`. */
export function apply(ctx: PluginAPI): void {
	ctx.effect!(() => (activateCapability("tool", "process")), "tool-process:process");
	ctx.effect!(() => (
		registerToolProvider("process", session => new ProcessTool(session))),
		"tool-process:provide",
	);
}
