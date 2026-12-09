import { useScrollShadow } from "@musepi/client-ui-primitives/client";
import type { AgentProgress, AgentSnapshot, SubagentLifecyclePayload, SubagentProgressPayload } from "@musepi/pi-wire";
import { memo, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { fmtCost, fmtDuration, fmtTokens, relTime } from "../../lib/format";
import { buildAgentRail } from "./rail-tree";
import { agentStatusKey } from "./status";
import "./agents.css";

/**
 * Re-render tick for a value that ages while the row sits still.
 *
 * Two resolutions, because two different things age here. A running tool's elapsed time
 * needs seconds; the "3m ago" label needs nothing finer than a minute. Ticking the whole
 * panel at the faster rate made every row re-render once a second — measured at 24 rows and
 * 24 avatar renders per tick with every agent idle — so the tick lives in the row and picks
 * its own rate.
 */
const LIVE_TICK_MS = 1000;
const IDLE_TICK_MS = 60_000;

function useNow(intervalMs: number): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), intervalMs);
		return () => clearInterval(timer);
	}, [intervalMs]);
	return now;
}

/**
 * Best-effort start timestamp for the in-flight tool. The host serializes the
 * full AgentProgress (which carries `currentToolStartMs`); the wire mirror
 * omits it, so read it tolerantly and fall back to the last tool's end time.
 */
function toolStartMs(p: AgentProgress): number | null {
	const start = (p as { currentToolStartMs?: unknown }).currentToolStartMs;
	if (typeof start === "number") return start;
	const lastEnd = p.recentTools[0]?.endMs;
	return typeof lastEnd === "number" ? lastEnd : null;
}

/**
 * The row's second line: what this agent is doing *right now*.
 *
 * The TUI hub shows the current tool with its args and elapsed time; the rail used to
 * show only the tool name, so two agents running the same tool were indistinguishable.
 * Order matters — a live tool beats a stated intent, which beats the lifecycle word,
 * which beats the persisted summary.
 */
function activityLine(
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
	// Persisted roster rows carry the child session's own summary once no
	// live frame is left; without it a restart-surviving row would only read
	// its state and never say what the subagent was asked to do.
	return agent.activity ?? t(agentStatusKey(agent.status));
}

/**
 * The model's short name: everything after the provider slash.
 *
 * A row is ~340px wide and the rail already shows cost, tokens and age on the same
 * line, so `deepseek/deepseek-chat` would push the numbers onto a second line while
 * repeating the provider. The provider is still in the drawer's full chip.
 */
function shortModel(model: string): string {
	const slash = model.indexOf("/");
	return slash >= 0 ? model.slice(slash + 1) : model;
}

function AgentRowView(props: {
	agent: AgentSnapshot;
	payload: SubagentProgressPayload | undefined;
	lifecycle: SubagentLifecyclePayload | undefined;
	selected: boolean;
	depth: number;
	lastSibling: boolean;
	continuations: readonly boolean[];
	renderAvatar?: (agent: AgentSnapshot, payload: SubagentProgressPayload | undefined, now: number) => ReactNode;
	onSelect(id: string | null): void;
}): ReactNode {
	const { agent, payload, lifecycle, selected, depth, lastSibling, continuations, renderAvatar, onSelect } = props;
	const p = payload?.progress;
	// A live tool is the only thing whose label changes within a second; everything else
	// waits for the minute. A row that needs neither still ticks, but 60× less often.
	const liveTool = p?.currentTool ? toolStartMs(p) : null;
	const now = useNow(liveTool !== null ? LIVE_TICK_MS : IDLE_TICK_MS);
	const activity = activityLine(agent, p, lifecycle, now);
	const avatar = renderAvatar?.(agent, payload, now);
	// The type is a label, never the title: same-definition spawns share it.
	const typeChip = agent.agentName ?? t(agent.kind === "main" ? "agents.main" : "agents.sub");
	// A parked agent is blocked on the user, and that is the one thing the rail must
	// never bury under a tool name: it is the only row state that needs the person.
	const waiting = p?.awaitingApproval === true;
	return (
		<button
			type="button"
			className={selected ? "ag-row ag-row--selected" : "ag-row"}
			style={depth > 0 ? { paddingLeft: 9 + depth * 14 } : undefined}
			onClick={() => onSelect(selected ? null : agent.id)}
		>
			{depth > 0 ? (
				<span className="ag-row-indent" aria-hidden>
					{continuations.slice(1).map((continues, i) => (
						<span key={i} className={continues ? "ag-branch ag-branch--through" : "ag-branch"} />
					))}
					<span className={lastSibling ? "ag-branch ag-branch--elbow" : "ag-branch ag-branch--tee"} />
				</span>
			) : null}
			<span className="ag-row-head">
				{avatar ? <span className="ag-row-avatar">{avatar}</span> : null}
				<span className={`ag-dot ag-dot--${waiting ? "waiting" : agent.status}`} />
				<span className="ag-row-name" title={agent.displayName}>
					{agent.displayName}
				</span>
				{waiting ? <span className="ag-chip ag-chip--waiting">{t("agents.awaitingApproval")}</span> : null}
				<span className="ag-chip">{typeChip}</span>
			</span>
			{activity && activity !== agent.displayName ? (
				<span className="ag-row-activity" title={activity}>
					{activity}
				</span>
			) : null}
			<span className="ag-row-meta">
				{p?.resolvedModel ? (
					<span className="ag-row-model" title={p.resolvedModel}>
						{shortModel(p.resolvedModel)}
					</span>
				) : null}
				{p ? <span className="ag-row-num">{t("agents.tokWithCount", { count: fmtTokens(p.tokens) })}</span> : null}
				{p ? <span className="ag-row-num">{fmtCost(p.cost)}</span> : null}
				<span className="ag-row-meta-when">{relTime(agent.lastActivity)}</span>
			</span>
		</button>
	);
}

/**
 * `memo` so a panel-level re-render (selection, a new agent in the roster) does not re-render
 * every other row: each row's clock is its own, so a row whose inputs did not change has
 * nothing to redraw.
 */
const AgentRow = memo(AgentRowView);

export function AgentsPanel(props: {
	agents: readonly AgentSnapshot[];
	progress: ReadonlyMap<string, SubagentProgressPayload>;
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>;
	selectedId: string | null;
	/** Optional per-agent avatar renderer; hosts that own the character kit
	 *  supply it, peers fall back to the status dot only. */
	renderAvatar?: (agent: AgentSnapshot, payload: SubagentProgressPayload | undefined, now: number) => ReactNode;
	onSelect(id: string | null): void;
}): ReactNode {
	const { agents, progress, lifecycle, selectedId, renderAvatar, onSelect } = props;
	// 纵向边缘羽化:agent 列表溢出时上下羽化。
	const panelRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(panelRef);

	// One tree, ordered parent-before-child: a sub-subagent must not sit at the same
	// indent as its parent, and a subtree must stay together.
	const rows = useMemo(() => buildAgentRail(agents), [agents]);
	const subCount = useMemo(() => agents.filter(agent => agent.kind !== "main").length, [agents]);

	return (
		<div ref={panelRef} className="ag-panel">
			<div className="ag-panel-head">
				<span>{t("general.agents")}</span>
				<small>{agents.length}</small>
			</div>
			{rows.map(({ agent, depth, lastSibling, continuations }) => (
				<AgentRow
					key={agent.id}
					agent={agent}
					payload={progress.get(agent.id)}
					lifecycle={lifecycle.get(agent.id)}
					selected={selectedId === agent.id}
					depth={depth}
					lastSibling={lastSibling}
					continuations={continuations}
					renderAvatar={renderAvatar}
					onSelect={onSelect}
				/>
			))}
			{subCount === 0 ? <div className="ag-empty">{t("agents.noSubagents")}</div> : null}
		</div>
	);
}
