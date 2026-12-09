import { z } from "@musepi/pi-coding-agent";

export const name = "api-demo";
export const inject = [];

export function apply(ctx) {
    // Access the logger for debugging
    ctx.logger.debug("API demo plugin loaded");
    ctx.tools.register({
        name: "api_demo",
        label: "API Demo",
        description: "Demonstrates the native plugin surface: logger, schema validation, and host services",
        parameters: z.object({
            message: z.string().describe("Test message"),
            logLevel: z.enum(["error", "warn", "debug"]).default("debug").describe("Log level to use"),
        }),
        async execute(_toolCallId, params, _onUpdate, handler, _signal) {
            const { message, logLevel } = params;
            // Use logger at specified level
            ctx.logger[logLevel]("API demo tool executed", { message, logLevel });
            // Get session information
            const sessionInfo = `Session: ${handler.sessionManager.getSessionFile()}`;
            const modelInfo = handler.model ? `Model: ${handler.model.id}` : "Model: none";
            return {
                content: [
                    {
                        type: "text",
                        text: [
                            `API Demo Tool executed successfully!`,
                            ``,
                            `Message: ${message}`,
                            `Log Level: ${logLevel}`,
                            ``,
                            `Features demonstrated:`,
                            `1. ✓ Logger access via ctx.logger`,
                            `2. ✓ Schema builder imported from the package`,
                            `3. ✓ Real services on the Cordis context`,
                            ``,
                            `Context:`,
                            `- ${sessionInfo}`,
                            `- ${modelInfo}`,
                            `- CWD: ${handler.cwd}`,
                        ].join("\n"),
                    },
                ],
                details: {
                    message,
                    logLevel,
                    sessionFile: handler.sessionManager.getSessionFile(),
                    modelId: handler.model?.id,
                },
            };
        },
    });
    // Demonstrate event handling with logger
    ctx.on("session_start", async () => {
        ctx.logger.debug("Session started", { plugin: "api-demo" });
    });
    ctx.on("agent_start", async () => {
        ctx.logger.debug("Agent started", { plugin: "api-demo" });
    });
}
