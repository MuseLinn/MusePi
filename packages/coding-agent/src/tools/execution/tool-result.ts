/**
 * Coerce a tool's return into the standard result shape.
 *
 * A tool handler — first-party or contributed — may return a bare string, `null`,
 * or an object without a `content` array. The agent loop would report that as
 * "invalid result" and lose whatever the handler was trying to say, so the
 * coercion runs first and the message reaches the model.
 *
 * This lived inside the extension tool wrapper, which meant a first-party tool
 * depended on the compatibility layer for its result handling. The coercion is
 * general tool-pipeline behaviour: it applies to every tool the registry runs.
 */

import type { AgentToolResult } from "@musepi/pi-agent-core";

/**
 * Normalize one tool return.
 *
 * Only the three shapes the pipeline tolerates are handled; anything else is
 * passed through so a genuinely malformed result still fails where it is reported
 * rather than being silently rewritten into something plausible.
 */
export function normalizeToolResult<TDetails = unknown, TParameters = unknown>(
	raw: unknown,
): AgentToolResult<TDetails, TParameters> {
	if (typeof raw === "string") {
		return { content: [{ type: "text", text: raw }], details: undefined as unknown as TDetails };
	}
	if (raw === null || typeof raw !== "object" || !Array.isArray((raw as { content?: unknown }).content)) {
		return {
			content: [{ type: "text", text: raw == null ? "" : String(raw) }],
			details: undefined as unknown as TDetails,
		};
	}
	return raw as AgentToolResult<TDetails, TParameters>;
}
