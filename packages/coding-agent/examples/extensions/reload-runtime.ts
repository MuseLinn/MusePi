/**
 * Reload Runtime Plugin
 *
 * Demonstrates `ctx.reload()` from the command handler context and an
 * LLM-callable tool that queues a follow-up command to trigger the reload.
 */
import { z } from "@musepi/pi-coding-agent";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";

export const name = "reload-runtime";
export const inject = [] as const;

export function apply(ctx: PluginAPI): void {
	// Command entrypoint for reload.
	// Treat reload as terminal for this handler.
	ctx.commands.register("reload-runtime", {
		description: "Reload extensions, skills, prompts, and themes",
		handler: async (_args, handler) => {
			await handler.reload();
			return;
		},
	});

	// LLM-callable tool. Tools get the handler context, so they cannot call
	// `reload()` directly; queue a follow-up user command that runs the command above.
	ctx.tools.register({
		name: "reload_runtime",
		label: "Reload Runtime",
		description: "Reload extensions, skills, prompts, and themes",
		parameters: z.object({}),
		async execute() {
			ctx.sessionActions.sendUserMessage("/reload-runtime", { deliverAs: "followUp" });
			return {
				content: [{ type: "text", text: "Queued /reload-runtime as a follow-up command." }],
				details: {},
			};
		},
	});
}
