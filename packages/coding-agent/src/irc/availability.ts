/**
 * Shared IRC availability predicate used by both L1 `task/` subagent policy
 * resolution and L3 `tools/coordination` messaging tools.
 */
import type { Settings } from "../config/settings";
import { canSpawnAtDepth } from "../task/types";

/**
 * Messaging availability: there must be someone to chat with. True for every
 * subagent (it always has a parent, and possibly siblings) and for any
 * session that can still spawn subagents through the task tool. Only a
 * top-level session with task spawning unavailable has no peers.
 */
export function isIrcEnabled(settings: Settings, taskDepth: number): boolean {
	if (taskDepth > 0) return true;
	const maxDepth = settings.get("task.maxRecursionDepth") ?? 2;
	return canSpawnAtDepth(maxDepth, taskDepth);
}
