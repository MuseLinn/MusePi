import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { registerBrowserPrompts } from "./prompts";

export { Config } from "./config";

export const name = "musepi-browser";
export const inject = ["systemPrompt"] as const;
export const provide = [] as const;

export function apply(ctx: PluginAPI): void {
	browser(ctx);
	// Prompt contributions are session-scoped (dsh: register when the agent
	// exists), so a shared instance can serve several sessions.
	ctx.on("session_start", () => {
		if (ctx.systemPrompt.host) registerBrowserPrompts(ctx.systemPrompt.host);
	});
}

function browser(ctx: PluginAPI): void {}
