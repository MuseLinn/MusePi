/**
 * Pure session-settings resolvers for streaming output column and head-byte
 * budgets. Shared by L1 `eval/` executors and L3 `tools/output-meta.ts` so
 * lower layers never need to import the full tool output wrapper.
 */
import { getDefault, type Settings } from "../config/settings";

/**
 * Resolve the OutputSink `headBytes` budget from session settings.
 * Exposed so streaming executors (bash/python/ssh/eval) can opt into
 * middle elision with the same per-user configuration.
 */
export function resolveOutputSinkHeadBytes(s: Settings | undefined): number {
	return (s?.get("tools.artifactHeadBytes") ?? getDefault("tools.artifactHeadBytes")) * 1024;
}

/**
 * Resolve the per-line column cap from session settings. Shared by streaming
 * executors (bash/python/ssh/eval via OutputSink) and the `read` tool's
 * line-buffer post-processing, so one setting controls both surfaces.
 */
export function resolveOutputMaxColumns(s: Settings | undefined): number {
	return s?.get("tools.outputMaxColumns") ?? getDefault("tools.outputMaxColumns");
}
