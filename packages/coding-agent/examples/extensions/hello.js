import { z } from "@musepi/pi-coding-agent";

export const name = "hello-tool";
export const inject = [];

export function apply(ctx) {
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
