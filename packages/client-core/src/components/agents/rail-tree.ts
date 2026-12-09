import type { AgentSnapshot } from "@musepi/pi-wire";

/**
 * Parent-before-child ordering for the agents rail.
 *
 * The TUI hub draws the roster as a tree; the rail used to flatten it into one
 * mains-then-subs list, so a sub-subagent appeared at the same indent as its parent
 * and a fleet of five read as five unrelated rows. The roster is the same data, so
 * this mirrors `projectAgentTree` (coding-agent/src/modes/components/agent-hub-projection.ts)
 * without its metrics bookkeeping.
 *
 * Siblings keep the roster's own order (running first, then most recently active);
 * a parent always precedes its children, and a subtree stays contiguous so the rail
 * can draw it as one block.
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

function siblingRank(agent: AgentSnapshot): number {
	return agent.status === "running" ? 0 : 1;
}

/**
 * Build the rail's rows.
 *
 * An agent whose `parentId` names no visible agent becomes a root: a persisted row
 * can outlive the parent that spawned it, and dropping it would hide a live agent
 * entirely. A cycle in persisted lineage likewise surfaces as a root instead of
 * vanishing.
 */
export function buildAgentRail(agents: readonly AgentSnapshot[]): AgentRailRow[] {
	const byId = new Map<string, AgentSnapshot>();
	for (const agent of agents) byId.set(agent.id, agent);

	const children = new Map<string, AgentSnapshot[]>();
	const roots: AgentSnapshot[] = [];
	for (const agent of agents) {
		const parentId = agent.parentId;
		if (parentId && parentId !== agent.id && byId.has(parentId)) {
			const siblings = children.get(parentId);
			if (siblings) siblings.push(agent);
			else children.set(parentId, [agent]);
		} else {
			roots.push(agent);
		}
	}

	const order = (list: readonly AgentSnapshot[]): AgentSnapshot[] =>
		[...list].sort(
			(a, b) => siblingRank(a) - siblingRank(b) || b.lastActivity - a.lastActivity || a.createdAt - b.createdAt,
		);

	const rows: AgentRailRow[] = [];
	const visited = new Set<string>();
	const walk = (agent: AgentSnapshot, depth: number, lastSibling: boolean, continuations: boolean[]): void => {
		// A persisted cycle would otherwise recurse forever.
		if (visited.has(agent.id)) return;
		visited.add(agent.id);
		rows.push({ agent, depth, lastSibling, continuations: [...continuations] });
		const kids = order(children.get(agent.id) ?? []);
		for (let i = 0; i < kids.length; i++) {
			walk(kids[i], depth + 1, i === kids.length - 1, [...continuations, !lastSibling]);
		}
	};
	for (const root of order(roots)) walk(root, 0, true, []);
	// Anything unreachable through a cycle still gets a row rather than disappearing.
	for (const agent of order(agents)) {
		if (!visited.has(agent.id)) walk(agent, 0, true, []);
	}
	return rows;
}
