/**
 * The coordination surface's tool names, as data.
 *
 * These used to be one `hub`, so callers that had to name the collaboration tools
 * ("always available to a subagent", "read-tier, so a read-only agent may declare it")
 * wrote a single string. After the split each caller names a subset, and a caller that
 * keeps writing `"hub"` silently matches nothing — `isToolActive("hub")` is false
 * forever. One list, one place to update on the next split.
 *
 * This module deliberately imports nothing: the consumers include `task/read-only-policy`
 * and the ACP mapper, and pulling `tools/coordination` in from either closes an import
 * cycle through the task package.
 */

/** Every tool name this surface owns. */
export const COORDINATION_TOOL_NAMES = [
	"process",
	"send_message",
	"list_agents",
	"check_inbox",
	"job_list",
	"job_kill",
	"job_output",
] as const;

/**
 * The coordination tools whose approval tier is `read`.
 *
 * `process` and `job_kill` are deliberately absent: `process` is `exec` for
 * start/stop/restart/send, and `job_kill` is `exec` outright. A read-only agent must not
 * gain either by declaring them — the whole `hub` was listed here before, which is how a
 * "read-only" agent could still call `hub start`.
 */
export const COORDINATION_READ_TOOL_NAMES = [
	"send_message",
	"list_agents",
	"check_inbox",
	"job_list",
	"job_output",
] as const;

/** Sentinel helper for membership tests without widening the literal types. */
export function isCoordinationTool(name: string): boolean {
	return (COORDINATION_TOOL_NAMES as readonly string[]).includes(name);
}
