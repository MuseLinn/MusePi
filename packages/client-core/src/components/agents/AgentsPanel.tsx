import { useScrollShadow } from "@musepi/client-ui-primitives/client";
import type { AgentSnapshot, SubagentLifecyclePayload, SubagentProgressPayload } from "@musepi/pi-wire";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { fmtCost, fmtTokens, relTime } from "../../lib/format";
import { buildAgentRail } from "./rail-tree";
import {
	deriveSwarmBoard,
	deriveSwarmSummary,
	deriveSwarmThreads,
	formatAgentActivity,
	type SwarmBoardMessage,
	type SwarmGoal,
	type SwarmHubTab,
	type SwarmThread,
	type SwarmThreadItem,
	type SwarmThreadStatus,
	toolStartMs,
} from "./status";
import { SwarmBoardTab } from "./SwarmBoardTab";
import { SwarmGraphTab } from "./SwarmGraphTab";
import { SwarmOverviewTab } from "./SwarmOverviewTab";
import "./agents.css";

export type { SwarmBoardMessage, SwarmGoal, SwarmHubTab, SwarmThread, SwarmThreadItem, SwarmThreadStatus };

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
	const activity = formatAgentActivity(agent, p, lifecycle, now);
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

export interface AgentsPanelProps {
	agents: readonly AgentSnapshot[];
	progress: ReadonlyMap<string, SubagentProgressPayload>;
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>;
	selectedId: string | null;
	/** Optional per-agent avatar renderer; hosts that own the character kit
	 *  supply it, peers fall back to the status dot / monogram. */
	renderAvatar?: (agent: AgentSnapshot, payload: SubagentProgressPayload | undefined, now: number) => ReactNode;
	onSelect(id: string | null): void;
	/** Optional Swarm Hub goal header (gracefully derived when omitted). */
	swarmGoal?: SwarmGoal;
	/** Optional explicit append-only collaboration board messages (derived when omitted). */
	swarmBoard?: readonly SwarmBoardMessage[];
	/** Optional explicit outcome-grouped threads (derived when omitted). */
	swarmThreads?: readonly SwarmThread[];
	/** Initial active tab (defaults to "overview"). */
	defaultTab?: SwarmHubTab;
}

const HUB_TABS: readonly SwarmHubTab[] = ["overview", "board", "members", "graph"];

function liveBadgeMeta(liveState: "live" | "attention" | "done" | "standby"): { label: string; dotClass: string } {
	switch (liveState) {
		case "live":
			return { label: t("agents.swarmStatusLive"), dotClass: "ag-dot ag-dot--running" };
		case "attention":
			return { label: t("agents.swarmStatusAttention"), dotClass: "ag-dot ag-dot--aborted" };
		case "done":
			return { label: t("agents.swarmStatusDone"), dotClass: "ag-dot ag-dot--unviewed" };
		case "standby":
			return { label: t("agents.swarmStatusStandby"), dotClass: "ag-dot" };
	}
}

export function AgentsPanel(props: AgentsPanelProps): ReactNode {
	const {
		agents,
		progress,
		lifecycle,
		selectedId,
		renderAvatar,
		onSelect,
		swarmGoal,
		swarmBoard,
		swarmThreads,
		defaultTab = "overview",
	} = props;

	const [activeTab, setActiveTab] = useState<SwarmHubTab>(defaultTab);
	const [boardJumpSeq, setBoardJumpSeq] = useState<number | null>(null);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	useScrollShadow(bodyRef);

	// One tree, ordered parent-before-child: a sub-subagent must not sit at the same
	// indent as its parent, and a subtree must stay together.
	const rows = useMemo(() => buildAgentRail(agents), [agents]);
	const orderedAgents = useMemo(() => rows.map(row => row.agent), [rows]);
	const subCount = useMemo(() => agents.filter(agent => agent.kind !== "main").length, [agents]);

	// Snapshot timestamp for derived overview/stall metrics (ticks only at minute cadence,
	// never 1 Hz, so idle rows and avatars never re-render on the second).
	const summaryNow = useNow(IDLE_TICK_MS);

	const effectiveThreads = useMemo(
		() => swarmThreads ?? deriveSwarmThreads(orderedAgents, progress, lifecycle, summaryNow),
		[swarmThreads, orderedAgents, progress, lifecycle, summaryNow],
	);

	const summary = useMemo(
		() => deriveSwarmSummary(agents, progress, lifecycle, swarmThreads, summaryNow),
		[agents, progress, lifecycle, swarmThreads, summaryNow],
	);

	const isDerivedBoard = swarmBoard === undefined;
	const effectiveBoard = useMemo(
		() => swarmBoard ?? deriveSwarmBoard(orderedAgents, progress, lifecycle),
		[swarmBoard, orderedAgents, progress, lifecycle],
	);

	const mainAgent = useMemo(() => agents.find(a => a.kind === "main"), [agents]);
	const headerTitle = swarmGoal?.title ?? mainAgent?.activity ?? t("agents.swarmHubTitle");
	const headerSubtitle = swarmGoal?.subtitle;
	const badge = liveBadgeMeta(summary.liveState);

	const handleOpenBoardSeq = useCallback((seq: number) => {
		setBoardJumpSeq(seq);
		setActiveTab("board");
	}, []);

	const clearBoardJumpSeq = useCallback(() => {
		setBoardJumpSeq(null);
	}, []);

	const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
		let nextIndex = -1;
		if (event.key === "ArrowRight") nextIndex = (index + 1) % HUB_TABS.length;
		else if (event.key === "ArrowLeft") nextIndex = (index - 1 + HUB_TABS.length) % HUB_TABS.length;
		else if (event.key === "Home") nextIndex = 0;
		else if (event.key === "End") nextIndex = HUB_TABS.length - 1;
		if (nextIndex < 0) return;
		event.preventDefault();
		const nextTab = HUB_TABS[nextIndex];
		if (!nextTab) return;
		setActiveTab(nextTab);
		tabRefs.current[nextIndex]?.focus();
	};

	const tabItems: readonly { id: SwarmHubTab; label: string; count?: number }[] = [
		{ id: "overview", label: t("agents.swarmTabOverview") },
		{ id: "board", label: t("agents.swarmTabBoard"), count: effectiveBoard.length || undefined },
		{ id: "members", label: t("agents.swarmTabMembers"), count: agents.length },
		{ id: "graph", label: t("agents.swarmTabGraph") },
	];

	return (
		<div className="ag-panel ag-hub">
			<header className="ag-hub-head">
				<div className="ag-hub-title-row">
					<div className="ag-hub-title-group">
						<span className="ag-hub-title" title={headerTitle}>
							{headerTitle}
						</span>
						{headerSubtitle ? (
							<span className="ag-hub-subtitle" title={headerSubtitle}>
								{headerSubtitle}
							</span>
						) : null}
					</div>
					<span className={`ag-hub-live ag-hub-live--${summary.liveState}`}>
						<span className={badge.dotClass} aria-hidden />
						<span>{badge.label}</span>
					</span>
				</div>
				<div className="ag-hub-tabs" role="tablist" aria-label={t("agents.swarmTabsLabel")}>
					{tabItems.map((tab, index) => {
						const active = activeTab === tab.id;
						return (
							<button
								key={tab.id}
								ref={el => {
									tabRefs.current[index] = el;
								}}
								type="button"
								role="tab"
								id={`ag-hub-tab-${tab.id}`}
								aria-selected={active}
								aria-controls={`ag-hub-panel-${tab.id}`}
								tabIndex={active ? 0 : -1}
								className={active ? "ag-hub-tab ag-hub-tab--active" : "ag-hub-tab"}
								data-swarm-tab={tab.id}
								onClick={() => setActiveTab(tab.id)}
								onKeyDown={event => onTabKeyDown(event, index)}
							>
								<span>{tab.label}</span>
								{tab.count !== undefined ? <span className="ag-hub-tab-count">{tab.count}</span> : null}
							</button>
						);
					})}
				</div>
			</header>

			<div
				ref={bodyRef}
				id={`ag-hub-panel-${activeTab}`}
				role="tabpanel"
				aria-labelledby={`ag-hub-tab-${activeTab}`}
				className="ag-hub-body"
			>
				{activeTab === "overview" ? (
					<SwarmOverviewTab
						agents={agents}
						orderedAgents={orderedAgents}
						progress={progress}
						lifecycle={lifecycle}
						selectedId={selectedId}
						summary={summary}
						threads={effectiveThreads}
						renderAvatar={renderAvatar}
						onSelect={onSelect}
					/>
				) : activeTab === "board" ? (
					<SwarmBoardTab
						messages={effectiveBoard}
						isDerived={isDerivedBoard}
						agents={agents}
						jumpSeq={boardJumpSeq}
						onClearJumpSeq={clearBoardJumpSeq}
						onSelectAgent={id => onSelect(id)}
					/>
				) : activeTab === "members" ? (
					<div className="ag-members-list">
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
				) : (
					<SwarmGraphTab
						agents={agents}
						progress={progress}
						lifecycle={lifecycle}
						messages={effectiveBoard}
						selectedId={selectedId}
						onSelectAgent={onSelect}
						onOpenBoardSeq={handleOpenBoardSeq}
					/>
				)}
			</div>
		</div>
	);
}
