/**
 * The coordination surface's tool names, as data.
 *
 * This module deliberately imports nothing: the consumers include `task/read-only-policy`,
 * `task/executor`, `tools/coordination`, and the ACP mapper. Keeping it in L1 `irc/`
 * breaks the reverse dependency from `task/` into `tools/`.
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
 * start/stop/restart/send, and `job_kill` is `exec` outright.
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
