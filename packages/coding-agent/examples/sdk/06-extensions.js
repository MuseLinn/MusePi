/**
 * Extension / plugin configuration
 *
 * Extensions and plugins intercept agent events and can register tools,
 * commands and UI. A **MusePi plugin is a named Cordis entry**:
 *
 *   export const name = "my-plugin";
 *   export const inject = [];
 *   export function apply(ctx) { ... }
 *
 * Files are discovered from:
 * - ~/.musepi/agent/extensions/
 * - <cwd>/.musepi/extensions/
 * - Paths specified in settings.json "extensions" array
 * - Paths passed via --extension CLI flag
 *
 * A legacy `export default function (pi)` extension still loads (Track B
 * compatibility); new code uses the shape above.
 */
import { createAgentSession, SessionManager } from "@musepi/pi-coding-agent";

// Entries are loaded from disk, not passed inline to createAgentSession.
// Use the discovery mechanism:
//   1. Place entry files in ~/.musepi/agent/extensions/ or .musepi/extensions/
//   2. Add paths to settings.json: { "extensions": ["./my-plugin.ts"] }
//   3. Use --extension flag: musepi --extension ./my-plugin.ts

// To add additional paths beyond discovery:
const { session } = await createAgentSession({
    additionalExtensionPaths: ["./my-logging-plugin.ts", "./my-safety-plugin.ts"],
    sessionManager: SessionManager.inMemory(),
});

session.subscribe(event => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        process.stdout.write(event.assistantMessageEvent.delta);
    }
});

await session.prompt("List files in the current directory.");
console.log();

// Example plugin file (./my-logging-plugin.ts):
/*
import { z } from "@musepi/pi-coding-agent";

export const name = "my-logging-plugin";
export const inject = [];

export function apply(ctx) {
    ctx.on("agent_start", async () => {
        console.log("[Plugin] Agent starting");
    });

    ctx.on("tool_call", async (event) => {
        console.log(`[Plugin] Tool: ${event.toolName}`);
        // Return { block: true, reason: "..." } to block execution
        return undefined;
    });

    ctx.on("agent_end", async (event) => {
        console.log(`[Plugin] Done, ${event.messages.length} messages`);
    });

    // Register a custom tool
    ctx.tools.register({
        name: "my_tool",
        label: "My Tool",
        description: "Does something useful",
        parameters: z.object({
            input: z.string(),
        }),
        execute: async (_toolCallId, params, _onUpdate, _handler, _signal) => ({
            content: [{ type: "text", text: `Processed: ${params.input}` }],
            details: {},
        }),
    });

    // Register a command
    ctx.commands.register("mycommand", {
        description: "Do something",
        handler: async (args, handler) => {
            handler.ui.notify(`Command executed with: ${args}`);
        },
    });
}
*/
