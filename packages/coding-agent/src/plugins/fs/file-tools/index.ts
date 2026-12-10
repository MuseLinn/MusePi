import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import { registerFileToolPrompts } from "./prompts";

export const name = "musepi-file-tools";
export const inject = ["systemPrompt"] as const;
export const provide = [] as const;

export function apply(ctx: PluginAPI): void {
	fileTools(ctx);
	// The session prompt host is optional in the extension API type (external
	// callers may omit it), so guard before registering the tool sections.
	// Prompt contributions are session-scoped (dsh: register when the agent
	// exists), so a shared instance can serve several sessions.
	ctx.on("session_start", () => {
		if (ctx.systemPrompt.host) registerFileToolPrompts(ctx.systemPrompt.host);
	});
}

function fileTools(ctx: PluginAPI): void {}
