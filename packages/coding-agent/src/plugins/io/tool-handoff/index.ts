/** Interactive user handoff for computer and browser sessions (`computer_handoff`, `browser_handoff`). */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { BrowserHandoffTool } from "@musepi/pi-coding-agent/tools/browser-handoff";
import { ComputerHandoffTool } from "@musepi/pi-coding-agent/tools/computer-handoff";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";

export const name = "musepi-tool-handoff";
export const inject = [] as const;

/** Provides `computer_handoff` and `browser_handoff`. */
export function apply(ctx: PluginAPI): void {
	ctx.effect(() => activateCapability("tool", "computer_handoff"), "tool-handoff:computer_handoff");
	ctx.effect(
		() =>
			registerToolProvider("computer_handoff", session => new ComputerHandoffTool(session), {
				packageName: name,
			}),
		"tool-handoff:provide:computer_handoff",
	);

	ctx.effect(() => activateCapability("tool", "browser_handoff"), "tool-handoff:browser_handoff");
	ctx.effect(
		() =>
			registerToolProvider("browser_handoff", session => new BrowserHandoffTool(session), {
				packageName: name,
			}),
		"tool-handoff:provide:browser_handoff",
	);
}
