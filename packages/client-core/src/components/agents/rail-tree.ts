import type { AgentSnapshot } from "@musepi/pi-wire";
import { lineageContinuations, projectAgentTree } from "@musepi/pi-wire";

/**
 * The agents rail's rows.
 *
 * The projection itself lives in `@musepi/pi-wire` (`projectAgentTree`) because the TUI
 * hub draws the same roster and the two had drifted: different sibling order, and a
 * different notion of what a subtree looks like. This module is only the rail's view of
 * that projection — one row per agent with the depth and branch state its renderer needs.
 */
export interface AgentRailRow {
	agent: AgentSnapshot;
	/** 0 for a top-level agent, +1 per generation below it. */
	depth: number;
	/** Whether this row is the last child of its parent, for the elbow glyph. */
	lastSibling: boolean;
	/** Ancestor generations: true where that ancestor still has a following sibling. */
	continuations: readonly boolean[];
}

/**
 * Build the rail's rows.
 *
 * Ordering is the shared default (running first, then most recently active), which is
 * what the rail showed before the projection moved out; only the tree structure changed.
 */
export function buildAgentRail(agents: readonly AgentSnapshot[]): AgentRailRow[] {
	const tree = projectAgentTree(agents);
	return tree.rows.map(agent => ({
		agent,
		depth: tree.depthById.get(agent.id) ?? 0,
		lastSibling: tree.lastSiblingById.get(agent.id) ?? true,
		continuations: lineageContinuations(agent.id, tree.parentById, tree.lastSiblingById),
	}));
}
