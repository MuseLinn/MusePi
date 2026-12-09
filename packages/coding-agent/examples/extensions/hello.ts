/**
 * Hello Tool - Minimal plugin example
 *
 * A MusePi plugin is a **named Cordis entry**: `export const name` / `inject` /
 * `apply(ctx)`. The context it receives is the real Cordis `Context`, so tools
 * come from the `tools` service and the schema builder is imported from the
 * package the plugin already depends on.
 */
import { z } from "@musepi/pi-coding-agent";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";

export const name = "hello-tool";
export const inject = [] as const;

export function apply(ctx: PluginAPI): void {
	ctx.tools.register({
		name: "hello",
		label: "Hello",
		description: "A simple greeting tool",
		parameters: z.object({
			name: z.string().describe("Name to greet"),
		}),

		async execute(_toolCallId, params, _onUpdate, _ctx, _signal) {
			const { name } = params;

			// Use the host logger for debugging
			ctx.logger.debug("Hello tool executed", { name });

			return {
				content: [{ type: "text", text: `Hello, ${name}!` }],
				details: { greeted: name },
			};
		},
	});
}
