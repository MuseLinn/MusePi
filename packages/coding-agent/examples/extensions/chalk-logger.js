import chalk from "chalk";

export const name = "chalk-logger";
export const inject = [];

export function apply(ctx) {
    // Log with colors using chalk
    console.log(`${chalk.green("✓")} ${chalk.bold("chalk-logger plugin loaded")}`);
    ctx.on("agent_start", async () => {
        console.log(`${chalk.blue("[chalk-logger]")} Agent starting`);
    });
    ctx.on("tool_call", async (event) => {
        console.log(`${chalk.yellow("[chalk-logger]")} Tool: ${chalk.cyan(event.toolName)}`);
        return undefined;
    });
    ctx.on("agent_end", async (event) => {
        const count = event.messages.length;
        console.log(`${chalk.green("[chalk-logger]")} Done with ${chalk.bold(String(count))} messages`);
    });
}
