import { parseJsonWithRepair } from "@musepi/pi-utils";
import type { ToolCall } from "../types";

/** Longest raw argument text kept in the parse-error diagnostic. */
const INVALID_ARGUMENTS_RAW_LIMIT = 512;

/**
 * Parses a completed tool call's argument JSON into executable arguments. When the
 * JSON cannot be repaired, returns the diagnostic object the agent loop recognizes
 * (`__parseError`/`__rawJson`), which Gemini replays drop instead of treating it as
 * a real call.
 */
export function parseToolCallArguments(json: string | undefined): ToolCall["arguments"] {
	if (!json?.trim()) return {};
	try {
		return parseJsonWithRepair<ToolCall["arguments"]>(json);
	} catch (error) {
		const raw =
			json.length <= INVALID_ARGUMENTS_RAW_LIMIT
				? json
				: `${json.slice(0, INVALID_ARGUMENTS_RAW_LIMIT)}… [truncated ${json.length - INVALID_ARGUMENTS_RAW_LIMIT} chars]`;
		return {
			__parseError: error instanceof Error ? error.message : String(error),
			__rawJson: raw,
		};
	}
}
