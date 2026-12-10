import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { registerDelegationPrompts } from "./prompts";

export const name = "musepi-delegation";
export const inject = ["systemPrompt"] as const;
export const provide = [] as const;

export function apply(ctx: PluginAPI): void {
	// Prompt contributions are session-scoped (dsh: register when the agent
	// exists), so a shared instance can serve several sessions.
	ctx.on("session_start", () => {
		if (ctx.systemPrompt.host) registerDelegationPrompts(ctx.systemPrompt.host);
	});
}
