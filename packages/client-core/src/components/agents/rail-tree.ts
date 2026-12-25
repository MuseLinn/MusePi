import type { AgentSnapshot, SubagentLifecyclePayload, SubagentProgressPayload } from "@musepi/pi-wire";
import { lineageContinuations, projectAgentTree } from "@musepi/pi-wire";
import {
	agentHandle,
	classifyAgentPhase,
	extractBoardMentions,
	type SwarmAgentPhase,
	type SwarmBoardMessage,
} from "./status";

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

// ── Swarm Collaboration Graph Projection ──────────────────────────────────

export interface SwarmGraphNode {
	id: string;
	label: string;
	handle: string;
	kind: "main" | "sub" | "external";
	phase: SwarmAgentPhase;
	/** Hierarchy tier (0 = root/coordinator, 1 = workers, 2 = sub-workers...). */
	tier: number;
	/** Deterministic SVG coordinates inside viewBox [0..width] × [0..height]. */
	x: number;
	y: number;
	/** Number of board messages authored or received up to the active step. */
	messageCount: number;
	/** Whether this node is part of the currently focused timeline step. */
	activeAtStep: boolean;
}

export interface SwarmGraphEdge {
	id: string;
	from: string;
	to: string;
	kind: "hierarchy" | "mention";
	/** Message volume along this directed edge up to the current replay step. */
	weight: number;
	/** All message sequence numbers contributing to this edge. */
	seqs: readonly number[];
	/** Whether the current replay step directly traverses this edge. */
	activeAtStep: boolean;
}

export interface SwarmGraphLayout {
	width: number;
	height: number;
	nodes: readonly SwarmGraphNode[];
	edges: readonly SwarmGraphEdge[];
	activeStepMessage: SwarmBoardMessage | null;
}

const GRAPH_WIDTH = 360;
const GRAPH_PAD_X = 48;
const GRAPH_PAD_Y = 44;
const GRAPH_TIER_GAP = 78;

/**
 * Build a deterministic, layered directed graph of the swarm:
 * - Hierarchy edges from `parentId` → `id` (always present for structural context)
 * - Communication edges from `@mention` / `@all` board traffic up to `stepIndex`
 *   (when `stepIndex` is provided, replays `#1..#stepIndex` step by step).
 */
export function buildSwarmGraph(input: {
	agents: readonly AgentSnapshot[];
	progress: ReadonlyMap<string, SubagentProgressPayload>;
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>;
	messages: readonly SwarmBoardMessage[];
	/** 1-based replay step into `messages`; omit to show the full timeline. */
	replayStep?: number | null;
}): SwarmGraphLayout {
	const { agents, progress, lifecycle, messages, replayStep } = input;
	const rail = buildAgentRail(agents);

	// Lookup table mapping canonical id, displayName, and handle (lowercase) -> node id.
	const aliasToId = new Map<string, string>();
	const nodeMeta = new Map<
		string,
		{
			id: string;
			label: string;
			handle: string;
			kind: "main" | "sub" | "external";
			phase: SwarmAgentPhase;
			tier: number;
		}
	>();

	for (const row of rail) {
		const a = row.agent;
		const handle = agentHandle(a);
		const phase = classifyAgentPhase(a, progress.get(a.id), lifecycle.get(a.id));
		nodeMeta.set(a.id, {
			id: a.id,
			label: a.displayName,
			handle,
			kind: a.kind,
			phase,
			tier: row.depth,
		});
		aliasToId.set(a.id.toLowerCase(), a.id);
		aliasToId.set(a.displayName.toLowerCase(), a.id);
		aliasToId.set(handle.toLowerCase(), a.id);
	}

	const ensureNode = (rawId: string, label?: string, fallbackTier = 1): string => {
		const key = rawId.toLowerCase();
		const existing = aliasToId.get(key);
		if (existing) return existing;
		const clean = rawId.trim();
		const isCoord = clean.toLowerCase() === "coordinator" || clean.toLowerCase() === "main";
		const tier = isCoord ? 0 : fallbackTier;
		nodeMeta.set(clean, {
			id: clean,
			label: label?.trim() || clean,
			handle: clean,
			kind: isCoord ? "main" : "external",
			phase: "done",
			tier,
		});
		aliasToId.set(key, clean);
		return clean;
	};

	// Register all participants across the full board so node positions stay stable while scrubbing!
	for (const msg of messages) {
		const senderId = ensureNode(msg.agent, msg.agentName, 0);
		for (const mention of extractBoardMentions(msg.text)) {
			if (mention.toLowerCase() === "all") continue;
			ensureNode(mention, undefined, nodeMeta.get(senderId)?.tier === 0 ? 1 : 1);
		}
	}

	// Determine active slice for timeline replay.
	const clampedStep =
		messages.length === 0
			? 0
			: replayStep === undefined || replayStep === null
				? messages.length
				: Math.max(1, Math.min(messages.length, Math.floor(replayStep)));
	const visibleMessages = clampedStep > 0 ? messages.slice(0, clampedStep) : [];
	const activeStepMessage = clampedStep > 0 ? (messages[clampedStep - 1] ?? null) : null;

	// Build edges.
	const edgeMap = new Map<
		string,
		{
			from: string;
			to: string;
			kind: "hierarchy" | "mention";
			weight: number;
			seqs: number[];
			activeAtStep: boolean;
		}
	>();
	const msgCounts = new Map<string, number>();
	const activeNodes = new Set<string>();

	const bumpCount = (id: string) => {
		msgCounts.set(id, (msgCounts.get(id) ?? 0) + 1);
	};

	for (const a of agents) {
		if (a.parentId && nodeMeta.has(a.parentId) && a.parentId !== a.id) {
			const edgeId = `h:${a.parentId}->${a.id}`;
			edgeMap.set(edgeId, {
				from: a.parentId,
				to: a.id,
				kind: "hierarchy",
				weight: 1,
				seqs: [],
				activeAtStep: false,
			});
		}
	}

	const allNodeIds = [...nodeMeta.keys()];
	for (const msg of visibleMessages) {
		const isCurrent = activeStepMessage !== null && msg.seq === activeStepMessage.seq;
		const fromId = aliasToId.get(msg.agent.toLowerCase()) ?? msg.agent;
		if (!nodeMeta.has(fromId)) continue;
		bumpCount(fromId);
		if (isCurrent) activeNodes.add(fromId);

		const mentions = extractBoardMentions(msg.text);
		const targets = new Set<string>();
		for (const mention of mentions) {
			if (mention.toLowerCase() === "all") {
				for (const candidate of allNodeIds) {
					if (candidate !== fromId) targets.add(candidate);
				}
			} else {
				const targetId = aliasToId.get(mention.toLowerCase());
				if (targetId && targetId !== fromId) targets.add(targetId);
			}
		}

		for (const toId of targets) {
			bumpCount(toId);
			if (isCurrent) activeNodes.add(toId);
			const edgeId = `m:${fromId}->${toId}`;
			const prev = edgeMap.get(edgeId);
			if (prev) {
				prev.weight += 1;
				prev.seqs.push(msg.seq);
				if (isCurrent) prev.activeAtStep = true;
			} else {
				edgeMap.set(edgeId, {
					from: fromId,
					to: toId,
					kind: "mention",
					weight: 1,
					seqs: [msg.seq],
					activeAtStep: isCurrent,
				});
			}
		}
	}

	// Group nodes into horizontal tiers for deterministic SVG placement.
	const tiers = new Map<number, string[]>();
	for (const meta of nodeMeta.values()) {
		const bucket = tiers.get(meta.tier);
		if (bucket) bucket.push(meta.id);
		else tiers.set(meta.tier, [meta.id]);
	}
	const sortedTierKeys = [...tiers.keys()].sort((a, b) => a - b);
	const tierCount = Math.max(1, sortedTierKeys.length);
	const height = Math.max(210, GRAPH_PAD_Y * 2 + (tierCount - 1) * GRAPH_TIER_GAP + 24);

	const nodes: SwarmGraphNode[] = [];
	const usableWidth = GRAPH_WIDTH - GRAPH_PAD_X * 2;
	sortedTierKeys.forEach((tierKey, tierIndex) => {
		const ids = tiers.get(tierKey) ?? [];
		const y =
			tierCount === 1
				? Math.round(height / 2)
				: GRAPH_PAD_Y + Math.round((tierIndex * (height - GRAPH_PAD_Y * 2)) / (tierCount - 1));
		ids.forEach((id, idx) => {
			const meta = nodeMeta.get(id)!;
			const x =
				ids.length === 1
					? Math.round(GRAPH_WIDTH / 2)
					: GRAPH_PAD_X + Math.round((idx * usableWidth) / (ids.length - 1));
			nodes.push({
				id: meta.id,
				label: meta.label,
				handle: meta.handle,
				kind: meta.kind,
				phase: meta.phase,
				tier: tierIndex,
				x,
				y,
				messageCount: msgCounts.get(id) ?? 0,
				activeAtStep: activeNodes.has(id),
			});
		});
	});

	const edges: SwarmGraphEdge[] = [...edgeMap.entries()].map(([id, edge]) => ({
		id,
		from: edge.from,
		to: edge.to,
		kind: edge.kind,
		weight: edge.weight,
		seqs: edge.seqs,
		activeAtStep: edge.activeAtStep,
	}));

	return {
		width: GRAPH_WIDTH,
		height,
		nodes,
		edges,
		activeStepMessage,
	};
}
