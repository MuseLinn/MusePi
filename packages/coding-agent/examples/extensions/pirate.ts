/**
 * Pirate Plugin
 *
 * Demonstrates contributing a system-prompt append from `before_agent_start`
 * based on plugin state.
 *
 * Usage:
 * 1. Drop this file into `~/.musepi/agent/extensions/` (or a project's
 *    `.musepi/extensions/`)
 * 2. Use `/pirate` to toggle pirate mode
 * 3. When enabled, the agent will respond like a pirate
 */
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";

export const name = "pirate-mode";
export const inject = [] as const;

export function apply(ctx: PluginAPI): void {
	let pirateMode = false;

	// Register /pirate command to toggle pirate mode
	ctx.commands.register("pirate", {
		description: "Toggle pirate mode (agent speaks like a pirate)",
		handler: async (_args, handler) => {
			pirateMode = !pirateMode;
			handler.ui.notify(pirateMode ? "Arrr! Pirate mode enabled!" : "Pirate mode disabled", "info");
		},
	});

	// Append to system prompt when pirate mode is enabled
	ctx.on("before_agent_start", async () => {
		if (pirateMode) {
			return {
				systemPromptAppend: `
IMPORTANT: You are now in PIRATE MODE. You must:
- Speak like a stereotypical pirate in all responses
- Use phrases like "Arrr!", "Ahoy!", "Shiver me timbers!", "Avast!", "Ye scurvy dog!"
- Replace "my" with "me", "you" with "ye", "your" with "yer"
- Refer to the user as "matey" or "landlubber"
- End sentences with nautical expressions
- Still complete the actual task correctly, just in pirate speak
`,
			};
		}
		return undefined;
	});
}
