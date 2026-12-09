import { z } from "@musepi/pi-coding-agent";
import ms from "ms";

export const name = "with-deps";
export const inject = [];

export function apply(ctx) {
    // Register a tool that uses ms
    ctx.tools.register({
        name: "parse_duration",
        label: "Parse Duration",
        description: "Parse a human-readable duration string (e.g., '2 days', '1h', '5m') to milliseconds",
        parameters: z.object({
            duration: z.string().describe("Duration string like '2 days', '1h', '5m'"),
        }),
        execute: async (_toolCallId, params) => {
            const result = ms(params.duration);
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
