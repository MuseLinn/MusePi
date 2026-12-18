/** Operate the host desktop through screenshots, input and the accessibility tree. */
import { activateCapability } from "@musepi/pi-coding-agent/extensibility/capability-activation";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { ComputerTool } from "@musepi/pi-coding-agent/tools/computer";
import { registerToolProvider } from "@musepi/pi-coding-agent/tools/tool-ownership";
import computerUseSkill from "./computer-use.md" with { type: "text" };

export { Config } from "./config";
export const name = "musepi-computer";
export const inject = ["skills"] as const;

/** The computer package provides `computer` and its safety skill. */
export function apply(ctx: PluginAPI): void {
	ctx.effect!(() => activateCapability("tool", "computer"), "tool:computer");
	ctx.effect!(() => registerToolProvider("computer", session => new ComputerTool(session)), "computer:provide");
	ctx.skills.register({
		name: "computer-use",
		description:
			"MUST read and follow this entire skill before any computer tool call, including capability queries, screenshots, accessibility reads, app launches, and input actions. Defines least-disruption rules, consent, failure handling, privacy, and held-input cleanup. If this skill cannot be read, stop before using computer.",
		content: computerUseSkill.trim(),
	});
}
