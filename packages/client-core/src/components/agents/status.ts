import type { AgentProgress, AgentSnapshot, SubagentLifecyclePayload, SubagentProgressPayload } from "@musepi/pi-wire";
import { t, type TranslationKey } from "../../i18n/index.js";
import { fmtDuration } from "../../lib/format";

/** Active views in the 4-Tab Swarm Collaboration Hub. */
export type SwarmHubTab = "overview" | "board" | "members" | "graph";

/** High-level goal displayed in the Swarm Hub header. */
export interface SwarmGoal {
	title: string;
	subtitle?: string;
}

/** Semantic phase for an agent or thread item in the Swarm Hub. */
export type SwarmAgentPhase = "working" | "reviewing" | "waiting" | "done" | "error";

/** Append-only board entry shown in the Board tab and replayed in Graph. */
export interface SwarmBoardMessage {
	/** Monotonic 1-based sequence number (#1, #2, ...). */
	seq: number;
	/** Author agent id or handle (e.g. "coordinator", "verifier", or AgentSnapshot.id). */
	agent: string;
	/** Optional display name override when distinct from handle. */
	agentName?: string;
	/** Message body; `@member`, `@all`, and `#<seq>` citations are parsed inline. */
	text: string;
	/** Epoch ms or pre-formatted timestamp label. */
	timestamp?: number | string;
	/** Optional semantic tag rendered as a compact pill. */
	kind?: "update" | "done" | "review" | "alert" | "handoff";
}

export type SwarmThreadStatus = "active" | "reviewing" | "completed" | "attention";

export interface SwarmThreadItem {
	id: string;
	title: string;
	subtitle?: string;
	agentId?: string;
	agentLabel?: string;
	status: SwarmAgentPhase;
	stalled?: boolean;
	awaitingApproval?: boolean;
}

export interface SwarmThread {
	id: string;
	title: string;
	status: SwarmThreadStatus;
	items: readonly SwarmThreadItem[];
}

export interface SwarmSummary {
	total: number;
	completed: number;
	working: number;
	reviewing: number;
	waiting: number;
	errored: number;
	stalled: number;
	attentionAgents: readonly AgentSnapshot[];
	liveState: "live" | "attention" | "done" | "standby";
}

export type BoardTextToken =
	| { kind: "text"; value: string }
	| { kind: "mention"; handle: string; isAll: boolean }
	| { kind: "citation"; seq: number; raw: string };

/** Running agent without an active tool and silent longer than this is flagged as stalled. */
export const SWARM_STALL_THRESHOLD_MS = 120_000;

const REVIEW_ROLE_RE = /\b(review(?:er|ing)?|verif(?:y|ier|ying)|audit(?:or|ing)?|check(?:er)?)\b|评审|审查|验收/i;
const BOARD_TOKEN_RE = /(@[A-Za-z0-9][A-Za-z0-9_-]*)|(#\d+)\b/g;

/** Localized label key for an agent's lifecycle state. One mapping for the
 *  rail row and the detail header, so neither can drift back to the raw
 *  wire word. */
export function agentStatusKey(status: AgentSnapshot["status"]): TranslationKey {
	switch (status) {
		case "running":
			return "agents.agentStatusRunning";
		case "parked":
			return "agents.agentStatusParked";
		case "aborted":
			return "agents.agentStatusAborted";
		case "idle":
			return "agents.agentStatusIdle";
	}
}

/**
 * Best-effort start timestamp for the in-flight tool. The host serializes the
 * full AgentProgress (which carries `currentToolStartMs`); the wire mirror
 * omits it, so read it tolerantly and fall back to the last tool's end time.
 */
export function toolStartMs(p: AgentProgress): number | null {
	const start = (p as { currentToolStartMs?: unknown }).currentToolStartMs;
	if (typeof start === "number") return start;
	const lastEnd = p.recentTools[0]?.endMs;
	return typeof lastEnd === "number" ? lastEnd : null;
}

/**
 * Live activity summary line for an agent row or card.
 * Order matters: active tool > stated intent > lifecycle status > persisted gist.
 */
export function formatAgentActivity(
	agent: AgentSnapshot,
	p: AgentProgress | undefined,
	lc: SubagentLifecyclePayload | undefined,
	now: number,
): string {
	if (p?.currentTool) {
		const args = p.currentToolArgs ? ` ${p.currentToolArgs}` : "";
		const start = toolStartMs(p);
		if (start !== null) return `${p.currentTool}${args} · ${fmtDuration(Math.max(0, now - start))}`;
		return `${p.currentTool}${args}`;
	}
	if (p?.lastIntent) return p.lastIntent;
	if (lc) return lc.status;
	return agent.activity ?? t(agentStatusKey(agent.status));
}

/** Classify an agent into a collaboration phase for Overview, Threads, and Graph. */
export function classifyAgentPhase(
	agent: AgentSnapshot,
	payload: SubagentProgressPayload | undefined,
	lifecycle: SubagentLifecyclePayload | undefined,
): SwarmAgentPhase {
	const p = payload?.progress;
	if (
		agent.status === "aborted" ||
		p?.status === "failed" ||
		p?.status === "aborted" ||
		lifecycle?.status === "failed" ||
		lifecycle?.status === "aborted"
	) {
		return "error";
	}
	if (p?.awaitingApproval === true || agent.status === "parked") {
		return "waiting";
	}
	if (agent.status === "running" || p?.status === "running") {
		const hint = [agent.agentName, agent.displayName, p?.lastIntent, p?.description].filter(Boolean).join(" ");
		if (REVIEW_ROLE_RE.test(hint)) return "reviewing";
		return "working";
	}
	return "done";
}

/** Whether a running agent appears stalled (no in-flight tool and quiet past threshold). */
export function isAgentStalled(
	agent: AgentSnapshot,
	payload: SubagentProgressPayload | undefined,
	now: number,
	thresholdMs: number = SWARM_STALL_THRESHOLD_MS,
): boolean {
	if (agent.status !== "running") return false;
	const p = payload?.progress;
	if (p?.awaitingApproval) return false;
	if (p?.currentTool) return false;
	if (!Number.isFinite(agent.lastActivity) || agent.lastActivity <= 0) return false;
	return now - agent.lastActivity >= thresholdMs;
}

/** Compact handle used for `@mention` matching and chip labels. */
export function agentHandle(agent: AgentSnapshot): string {
	return agent.agentName?.trim() || agent.displayName.trim() || agent.id;
}

/** Compute aggregate counts and attention state for the Swarm Overview header. */
export function deriveSwarmSummary(
	agents: readonly AgentSnapshot[],
	progress: ReadonlyMap<string, SubagentProgressPayload>,
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>,
	threads: readonly SwarmThread[] | undefined,
	now: number,
): SwarmSummary {
	const hasSubagents = agents.some(a => a.kind !== "main");
	const workAgents = hasSubagents ? agents.filter(a => a.kind !== "main") : agents;

	let working = 0;
	let reviewing = 0;
	let waiting = 0;
	let completed = 0;
	let errored = 0;
	let stalled = 0;
	const attentionAgents: AgentSnapshot[] = [];

	for (const agent of agents) {
		const payload = progress.get(agent.id);
		const lc = lifecycle.get(agent.id);
		const phase = classifyAgentPhase(agent, payload, lc);
		const agentStalled = isAgentStalled(agent, payload, now);
		if (phase === "error" || agentStalled || payload?.progress.awaitingApproval) {
			attentionAgents.push(agent);
		}
		if (agentStalled) stalled++;
	}

	if (threads && threads.length > 0) {
		let totalItems = 0;
		for (const thread of threads) {
			for (const item of thread.items) {
				totalItems++;
				switch (item.status) {
					case "working":
						working++;
						break;
					case "reviewing":
						reviewing++;
						break;
					case "waiting":
						waiting++;
						break;
					case "done":
						completed++;
						break;
					case "error":
						errored++;
						break;
				}
			}
		}
		const liveState =
			errored > 0 || stalled > 0 || attentionAgents.length > 0
				? "attention"
				: working > 0 || reviewing > 0
					? "live"
					: totalItems > 0 && completed === totalItems
						? "done"
						: "standby";
		return {
			total: totalItems,
			completed,
			working,
			reviewing,
			waiting,
			errored,
			stalled,
			attentionAgents,
			liveState,
		};
	}

	for (const agent of workAgents) {
		const payload = progress.get(agent.id);
		const lc = lifecycle.get(agent.id);
		const phase = classifyAgentPhase(agent, payload, lc);
		switch (phase) {
			case "working":
				working++;
				break;
			case "reviewing":
				reviewing++;
				break;
			case "waiting":
				waiting++;
				break;
			case "done":
				completed++;
				break;
			case "error":
				errored++;
				break;
		}
	}

	const total = workAgents.length;
	const liveState =
		errored > 0 || stalled > 0 || attentionAgents.length > 0
			? "attention"
			: working > 0 || reviewing > 0
				? "live"
				: total > 0 && completed === total
					? "done"
					: "standby";

	return {
		total,
		completed,
		working,
		reviewing,
		waiting,
		errored,
		stalled,
		attentionAgents,
		liveState,
	};
}

/**
 * Derive outcome-grouped threads from `AgentSnapshot[]` when explicit `swarmThreads`
 * are not supplied by the host. Groups preserve input order (already parent/active ordered).
 */
export function deriveSwarmThreads(
	orderedAgents: readonly AgentSnapshot[],
	progress: ReadonlyMap<string, SubagentProgressPayload>,
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>,
	now: number,
): SwarmThread[] {
	const attention: SwarmThreadItem[] = [];
	const active: SwarmThreadItem[] = [];
	const completed: SwarmThreadItem[] = [];

	for (const agent of orderedAgents) {
		const payload = progress.get(agent.id);
		const lc = lifecycle.get(agent.id);
		const phase = classifyAgentPhase(agent, payload, lc);
		const stalled = isAgentStalled(agent, payload, now);
		const p = payload?.progress;
		const item: SwarmThreadItem = {
			id: agent.id,
			title: p?.description ?? payload?.assignment ?? agent.displayName,
			subtitle: formatAgentActivity(agent, p, lc, now),
			agentId: agent.id,
			agentLabel: agent.agentName ?? t(agent.kind === "main" ? "agents.main" : "agents.sub"),
			status: phase,
			stalled,
			awaitingApproval: p?.awaitingApproval === true,
		};

		if (phase === "error" || phase === "waiting" || stalled) {
			attention.push(item);
		} else if (phase === "working" || phase === "reviewing") {
			active.push(item);
		} else {
			completed.push(item);
		}
	}

	const threads: SwarmThread[] = [];
	if (attention.length > 0) {
		threads.push({
			id: "derived-attention",
			title: t("agents.swarmThreadAttention"),
			status: "attention",
			items: attention,
		});
	}
	if (active.length > 0) {
		const anyReviewing = active.some(item => item.status === "reviewing");
		const allReviewing = active.every(item => item.status === "reviewing");
		threads.push({
			id: "derived-active",
			title: allReviewing ? t("agents.swarmThreadReviewing") : t("agents.swarmThreadActive"),
			status: allReviewing ? "reviewing" : anyReviewing ? "active" : "active",
			items: active,
		});
	}
	if (completed.length > 0) {
		threads.push({
			id: "derived-completed",
			title: t("agents.swarmThreadCompleted"),
			status: "completed",
			items: completed,
		});
	}
	return threads;
}

/**
 * Derive an append-only collaboration board timeline directly from `agents`, `progress`,
 * and `lifecycle` when explicit `swarmBoard` data is not supplied.
 */
export function deriveSwarmBoard(
	agents: readonly AgentSnapshot[],
	progress: ReadonlyMap<string, SubagentProgressPayload>,
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>,
): SwarmBoardMessage[] {
	if (agents.length === 0) return [];
	const byId = new Map(agents.map(a => [a.id, a]));
	const mainAgent = agents.find(a => a.kind === "main");

	type RawEvent = {
		ts: number;
		order: number;
		agent: string;
		agentName: string;
		text: string;
		kind: NonNullable<SwarmBoardMessage["kind"]>;
		spawnKey?: string;
		citeSpawnKey?: string;
	};

	const raw: RawEvent[] = [];
	let seqOrder = 0;

	for (const agent of agents) {
		const payload = progress.get(agent.id);
		const lc = lifecycle.get(agent.id);
		const p = payload?.progress;
		const handle = agentHandle(agent);
		const parent = agent.parentId ? byId.get(agent.parentId) : agent.kind === "sub" ? mainAgent : undefined;
		const parentHandle = parent ? agentHandle(parent) : undefined;
		const taskText = payload?.assignment ?? p?.description ?? p?.task ?? agent.activity ?? agent.displayName;

		// 1. Assignment / spawn post from parent to child.
		if (agent.kind !== "main" || agent.activity) {
			const sender = parent ? parent.id : agent.id;
			const senderName = parent ? parent.displayName : agent.displayName;
			const mentionPrefix = parent ? `@${handle} ` : "";
			raw.push({
				ts: agent.createdAt || agent.lastActivity || 0,
				order: seqOrder++,
				agent: sender,
				agentName: senderName,
				text: `${mentionPrefix}${taskText}`,
				kind: parent ? "handoff" : "update",
				spawnKey: agent.id,
			});
		}

		// 2. Recent tool milestones (up to 2 most recent).
		if (p?.recentTools && p.recentTools.length > 0) {
			const recent = p.recentTools.slice(-2);
			for (const tool of recent) {
				const args = tool.args ? ` ${tool.args}` : "";
				raw.push({
					ts: tool.endMs || agent.lastActivity || agent.createdAt || 0,
					order: seqOrder++,
					agent: agent.id,
					agentName: agent.displayName,
					text: `${tool.tool}${args}`,
					kind: "update",
					citeSpawnKey: agent.id,
				});
			}
		}

		// 3. Live tool or latest intent / output when distinct from spawn task.
		const liveDetail = p?.currentTool
			? `${p.currentTool}${p.currentToolArgs ? ` ${p.currentToolArgs}` : ""}`
			: p?.lastIntent || p?.recentOutput[p.recentOutput.length - 1];
		if (liveDetail && liveDetail !== taskText) {
			raw.push({
				ts: agent.lastActivity || agent.createdAt || 0,
				order: seqOrder++,
				agent: agent.id,
				agentName: agent.displayName,
				text: liveDetail,
				kind: REVIEW_ROLE_RE.test(handle) ? "review" : "update",
				citeSpawnKey: agent.id,
			});
		}

		// 4. Terminal lifecycle post (completed / failed / aborted) reporting back to parent.
		const phase = classifyAgentPhase(agent, payload, lc);
		if (phase === "error") {
			const target = parentHandle ? `@${parentHandle} ` : "";
			raw.push({
				ts: (agent.lastActivity || agent.createdAt || 0) + 1,
				order: seqOrder++,
				agent: agent.id,
				agentName: agent.displayName,
				text: `${target}${lc?.status ?? agent.status}: ${agent.displayName}`,
				kind: "alert",
				citeSpawnKey: agent.id,
			});
		} else if (lc?.status === "completed" || p?.status === "completed") {
			const target = parentHandle ? `@${parentHandle} ` : "";
			raw.push({
				ts: (agent.lastActivity || agent.createdAt || 0) + 1,
				order: seqOrder++,
				agent: agent.id,
				agentName: agent.displayName,
				text: `${target}[done] ${p?.description ?? agent.displayName}`,
				kind: "done",
				citeSpawnKey: agent.id,
			});
		}
	}

	raw.sort((a, b) => a.ts - b.ts || a.order - b.order);

	const spawnSeqByAgent = new Map<string, number>();
	return raw.map((ev, idx) => {
		const seq = idx + 1;
		if (ev.spawnKey && !spawnSeqByAgent.has(ev.spawnKey)) {
			spawnSeqByAgent.set(ev.spawnKey, seq);
		}
		let text = ev.text;
		if (ev.citeSpawnKey) {
			const originSeq = spawnSeqByAgent.get(ev.citeSpawnKey);
			if (originSeq !== undefined && originSeq !== seq && !text.includes(`#${originSeq}`)) {
				text = `${text} (#${originSeq})`;
			}
		}
		return {
			seq,
			agent: ev.agent,
			agentName: ev.agentName,
			text,
			timestamp: ev.ts > 0 ? ev.ts : undefined,
			kind: ev.kind,
		};
	});
}

/**
 * Split a board post's body into plain text, `@mention` pills (`@all` or `@member`),
 * and `#<seq>` citation tokens so the UI renders interactive links without HTML injection.
 */
export function tokenizeBoardText(text: string): BoardTextToken[] {
	const tokens: BoardTextToken[] = [];
	let lastIndex = 0;
	BOARD_TOKEN_RE.lastIndex = 0;

	for (const match of text.matchAll(BOARD_TOKEN_RE)) {
		const index = match.index ?? 0;
		const full = match[0];
		// Avoid matching email addresses like user@domain (preceded by word char).
		if (full.startsWith("@") && index > 0 && /[A-Za-z0-9_.]/.test(text[index - 1] ?? "")) {
			continue;
		}
		if (index > lastIndex) {
			tokens.push({ kind: "text", value: text.slice(lastIndex, index) });
		}
		if (match[1]) {
			const handle = match[1].slice(1);
			tokens.push({
				kind: "mention",
				handle,
				isAll: handle.toLowerCase() === "all",
			});
		} else if (match[2]) {
			const seq = Number.parseInt(match[2].slice(1), 10);
			if (Number.isFinite(seq) && seq > 0) {
				tokens.push({ kind: "citation", seq, raw: match[2] });
			} else {
				tokens.push({ kind: "text", value: full });
			}
		}
		lastIndex = index + full.length;
	}

	if (lastIndex < text.length) {
		tokens.push({ kind: "text", value: text.slice(lastIndex) });
	}
	return tokens;
}

/** Extract unique `@mention` handles referenced in a board message. */
export function extractBoardMentions(text: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const tok of tokenizeBoardText(text)) {
		if (tok.kind === "mention") {
			const key = tok.handle.toLowerCase();
			if (!seen.has(key)) {
				seen.add(key);
				out.push(tok.handle);
			}
		}
	}
	return out;
}
