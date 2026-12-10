/**
 * Example plugin with its own npm dependencies.
 *
 * Tests that the loader resolves modules from the plugin package's own
 * node_modules. A plugin is a named Cordis entry; tools come from `ctx.tools`.
 *
 * Requires: npm install in this directory
 */
import { z } from "@musepi/pi-coding-agent";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";
import ms from "ms";

export const name = "with-deps";
export const inject = [] as const;

export function apply(ctx: PluginAPI): void {
	// Register a tool that uses ms
	ctx.tools.register({
		name: "parse_duration",
		label: "Parse Duration",
		description: "Parse a human-readable duration string (e.g., '2 days', '1h', '5m') to milliseconds",
		parameters: z.object({
			duration: z.string().describe("Duration string like '2 days', '1h', '5m'"),
		}),
		execute: async (_toolCallId, params) => {
			const result = ms(params.duration as ms.StringValue);
			if (result === undefined) {
				return {
					content: [{ type: "text", text: `Invalid duration: "${params.duration}"` }],
					isError: true,
					details: {},
				};
			}
			return {
				content: [{ type: "text", text: `${params.duration} = ${result} milliseconds` }],
				details: {},
			};
		},
	});
}
