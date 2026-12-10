/**
 * Example plugin that uses a 3rd party dependency (chalk).
 *
 * Tests that the loader can resolve npm modules from the entry's own package.
 * A plugin is a named Cordis entry; bus events arrive through `ctx.on`.
 */

import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import chalk from "@musepi/pi-utils/chalk";

export const name = "chalk-logger";
export const inject = [] as const;

export function apply(ctx: PluginAPI): void {
	// Log with colors using chalk
	console.log(`${chalk.green("✓")} ${chalk.bold("chalk-logger plugin loaded")}`);

	ctx.on("agent_start", async () => {
		console.log(`${chalk.blue("[chalk-logger]")} Agent starting`);
	});

	ctx.on("tool_call", async event => {
		console.log(`${chalk.yellow("[chalk-logger]")} Tool: ${chalk.cyan(event.toolName)}`);
		return undefined;
	});

	ctx.on("agent_end", async event => {
		const count = event.messages.length;
		console.log(`${chalk.green("[chalk-logger]")} Done with ${chalk.bold(String(count))} messages`);
	});
}
