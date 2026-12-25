import type { AgentSnapshot, SubagentLifecyclePayload, SubagentProgressPayload } from "@musepi/pi-wire";
import { ChevronDown as ChevronDownIconData, ChevronRight as ChevronRightIconData } from "lucide";
import { AlertTriangle, CheckCircle2, Clock, Users } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { t } from "../../i18n/index.js";
import { ProgressMeter, type ProgressSegment, ProgressSegments } from "../progress/ProgressMeter";
import {
	agentHandle,
	classifyAgentPhase,
	formatAgentActivity,
	isAgentStalled,
	type SwarmAgentPhase,
	type SwarmSummary,
	type SwarmThread,
	type SwarmThreadItem,
	toolStartMs,
} from "./status";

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

/** Deterministic monogram when the host does not supply a custom avatar renderer. */
function agentInitials(agent: AgentSnapshot): string {
	const raw = (agent.displayName || agent.agentName || agent.id).trim();
	const parts = raw.split(/[\s_-]+/).filter(Boolean);
	if (parts.length >= 2) {
		return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
	}
	return raw.slice(0, 2).toUpperCase() || "AG";
}

function phaseGlyph(phase: SwarmAgentPhase, stalled?: boolean): ReactNode {
	if (phase === "error" || stalled) {
		return <AlertTriangle size={13} className="ag-phase-icon ag-phase-icon--err" aria-hidden />;
	}
	if (phase === "waiting") {
		return <Clock size={13} className="ag-phase-icon ag-phase-icon--warn" aria-hidden />;
	}
	if (phase === "done") {
		return <CheckCircle2 size={13} className="ag-phase-icon ag-phase-icon--ok" aria-hidden />;
	}
	return <span className="ag-spin" aria-hidden />;
}

/**
 * Live in-progress task row. Owns its own 1s/60s timer so elapsed tool duration ticks
 * without forcing sibling cards or idle roster avatars to re-render.
 */
const LiveTaskRow = memo(function LiveTaskRowView(props: {
	agent: AgentSnapshot;
	payload: SubagentProgressPayload | undefined;
	lifecycle: SubagentLifecyclePayload | undefined;
	selected: boolean;
	onSelect(id: string | null): void;
}): ReactNode {
	const { agent, payload, lifecycle, selected, onSelect } = props;
	const p = payload?.progress;
	const liveTool = p?.currentTool ? toolStartMs(p) : null;
	const now = useNow(liveTool !== null ? LIVE_TICK_MS : IDLE_TICK_MS);
	const phase = classifyAgentPhase(agent, payload, lifecycle);
	const stalled = isAgentStalled(agent, payload, now);
	const activity = formatAgentActivity(agent, p, lifecycle, now);
	const typeChip = agent.agentName ?? t(agent.kind === "main" ? "agents.main" : "agents.sub");
	const waiting = p?.awaitingApproval === true;
	const title = p?.description ?? payload?.assignment ?? agent.displayName;
	const showDisplayName = title !== agent.displayName;

	return (
		<button
			type="button"
			className={selected ? "ag-row ag-ov-row ag-row--selected" : "ag-row ag-ov-row"}
			onClick={() => onSelect(selected ? null : agent.id)}
		>
			<span className="ag-ov-row-top">
				{phaseGlyph(phase, stalled)}
				<span className="ag-ov-row-title" title={title}>
					{title}
				</span>
				<span className="ag-ov-row-badges">
					{waiting ? <span className="ag-chip ag-chip--waiting">{t("agents.awaitingApproval")}</span> : null}
					{stalled ? <span className="ag-chip ag-chip--aborted">{t("agents.swarmStalled")}</span> : null}
					{phase === "reviewing" ? (
						<span className="ag-chip ag-chip--reviewing">{t("agents.swarmReviewing")}</span>
					) : null}
					<span className="ag-chip">{typeChip}</span>
				</span>
			</span>
			{activity && activity !== title ? (
				<span className="ag-ov-row-sub" title={activity}>
					{showDisplayName ? `${agent.displayName} · ${activity}` : activity}
				</span>
			) : showDisplayName ? (
				<span className="ag-ov-row-sub" title={agent.displayName}>
					{agent.displayName}
				</span>
			) : null}
		</button>
	);
});

/**
 * Single avatar tile in the bottom Team Roster bar.
 *
 * Keeps the exact 1s/60s split-tick contract (`panel-clock.test.tsx`): an idle member's
 * `renderAvatar` only ticks once a minute, while an agent executing a live tool refreshes
 * once a second.
 */
const RosterAvatarTile = memo(function RosterAvatarTileView(props: {
	agent: AgentSnapshot;
	payload: SubagentProgressPayload | undefined;
	lifecycle: SubagentLifecyclePayload | undefined;
	active: boolean;
	selected: boolean;
	renderAvatar?: (agent: AgentSnapshot, payload: SubagentProgressPayload | undefined, now: number) => ReactNode;
	onPick(agentId: string): void;
}): ReactNode {
	const { agent, payload, lifecycle, active, selected, renderAvatar, onPick } = props;
	const p = payload?.progress;
	const liveTool = p?.currentTool ? toolStartMs(p) : null;
	const now = useNow(liveTool !== null ? LIVE_TICK_MS : IDLE_TICK_MS);
	const avatar = renderAvatar?.(agent, payload, now);
	const waiting = p?.awaitingApproval === true;
	const phase = classifyAgentPhase(agent, payload, lifecycle);
	const dotClass = waiting
		? "ag-dot ag-dot--waiting"
		: phase === "error"
			? "ag-dot ag-dot--aborted"
			: phase === "working" || phase === "reviewing"
				? "ag-dot ag-dot--running"
				: agent.status === "parked"
					? "ag-dot ag-dot--parked"
					: "ag-dot";
	const handle = agentHandle(agent);

	return (
		<button
			type="button"
			className={`ag-roster-tile${active ? " ag-roster-tile--active" : ""}${selected ? " ag-roster-tile--selected" : ""}`}
			title={`${agent.displayName} (${handle})`}
			aria-pressed={active}
			onClick={() => onPick(agent.id)}
		>
			<span className="ag-roster-avatar-box">
				{avatar ? (
					<span className="ag-roster-avatar-media">{avatar}</span>
				) : (
					<span className="ag-roster-monogram" aria-hidden>
						{agentInitials(agent)}
					</span>
				)}
				<span className={`ag-roster-dot ${dotClass}`} aria-hidden />
			</span>
			<span className="ag-roster-label">@{handle}</span>
		</button>
	);
});

function ThreadCard(props: {
	thread: SwarmThread;
	agentById: ReadonlyMap<string, AgentSnapshot>;
	selectedId: string | null;
	onSelect(id: string | null): void;
}): ReactNode {
	const { thread, agentById, selectedId, onSelect } = props;
	const [open, setOpen] = useState(true);

	const counts = useMemo(() => {
		let done = 0;
		let working = 0;
		let waiting = 0;
		let error = 0;
		for (const item of thread.items) {
			if (item.status === "done") done++;
			else if (item.status === "working" || item.status === "reviewing") working++;
			else if (item.status === "waiting") waiting++;
			else if (item.status === "error") error++;
		}
		return { done, working, waiting, error, total: thread.items.length };
	}, [thread.items]);

	const segments: ProgressSegment[] = useMemo(
		() => [
			{ value: counts.done, tone: "ok" },
			{ value: counts.working, tone: "accent" },
			{ value: counts.waiting, tone: "warn" },
			{ value: counts.error, tone: "err" },
		],
		[counts],
	);

	const dotTone =
		thread.status === "attention"
			? "ag-dot--aborted"
			: thread.status === "completed"
				? "ag-dot--unviewed"
				: "ag-dot--running";

	return (
		<section className="ag-thread-card" data-thread-id={thread.id}>
			<button type="button" className="ag-thread-head" aria-expanded={open} onClick={() => setOpen(prev => !prev)}>
				<span className={`ag-dot ${dotTone}`} aria-hidden />
				<span className="ag-thread-title">{thread.title}</span>
				<span className="ag-thread-head-right">
					<span className="ag-thread-mini-bar">
						<ProgressSegments segments={segments} />
					</span>
					<span className="ag-thread-ratio">
						{counts.done}/{counts.total}
					</span>
					<MorphIcon
						icon={open ? ChevronDownIconData : ChevronRightIconData}
						size={13}
						spring="snappy"
						reducedMotion="user"
					/>
				</span>
			</button>
			{open ? (
				<div className="ag-thread-items">
					{thread.items.map(item => (
						<ThreadItemRow
							key={item.id}
							item={item}
							agent={item.agentId ? agentById.get(item.agentId) : undefined}
							selected={item.agentId !== undefined && selectedId === item.agentId}
							onSelect={onSelect}
						/>
					))}
				</div>
			) : null}
		</section>
	);
}

function ThreadItemRow(props: {
	item: SwarmThreadItem;
	agent: AgentSnapshot | undefined;
	selected: boolean;
	onSelect(id: string | null): void;
}): ReactNode {
	const { item, agent, selected, onSelect } = props;
	const targetId = item.agentId ?? null;
	const displayLabel = item.agentLabel ?? agent?.agentName ?? agent?.displayName;
	const showInstanceName = agent !== undefined && item.title !== agent.displayName;

	return (
		<button
			type="button"
			className={selected ? "ag-row ag-thread-row ag-row--selected" : "ag-row ag-thread-row"}
			disabled={targetId === null}
			onClick={() => {
				if (targetId !== null) onSelect(selected ? null : targetId);
			}}
		>
			<span className="ag-ov-row-top">
				{phaseGlyph(item.status, item.stalled)}
				<span className="ag-ov-row-title" title={item.title}>
					{item.title}
				</span>
				<span className="ag-ov-row-badges">
					{item.awaitingApproval ? (
						<span className="ag-chip ag-chip--waiting">{t("agents.awaitingApproval")}</span>
					) : null}
					{item.stalled ? <span className="ag-chip ag-chip--aborted">{t("agents.swarmStalled")}</span> : null}
					{item.status === "reviewing" ? (
						<span className="ag-chip ag-chip--reviewing">{t("agents.swarmReviewing")}</span>
					) : null}
					{displayLabel ? <span className="ag-chip">{displayLabel}</span> : null}
				</span>
			</span>
			{item.subtitle && item.subtitle !== item.title ? (
				<span className="ag-ov-row-sub" title={item.subtitle}>
					{showInstanceName && agent ? `${agent.displayName} · ${item.subtitle}` : item.subtitle}
				</span>
			) : showInstanceName && agent ? (
				<span className="ag-ov-row-sub" title={agent.displayName}>
					{agent.displayName}
				</span>
			) : null}
		</button>
	);
}

export interface SwarmOverviewTabProps {
	agents: readonly AgentSnapshot[];
	orderedAgents: readonly AgentSnapshot[];
	progress: ReadonlyMap<string, SubagentProgressPayload>;
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>;
	selectedId: string | null;
	summary: SwarmSummary;
	threads: readonly SwarmThread[];
	renderAvatar?: (agent: AgentSnapshot, payload: SubagentProgressPayload | undefined, now: number) => ReactNode;
	onSelect(id: string | null): void;
}

export function SwarmOverviewTab(props: SwarmOverviewTabProps): ReactNode {
	const { agents, orderedAgents, progress, lifecycle, selectedId, summary, threads, renderAvatar, onSelect } = props;
	const [rosterFilterId, setRosterFilterId] = useState<string | null>(null);

	const agentById = useMemo(() => new Map(agents.map(a => [a.id, a])), [agents]);

	// Clear roster filter if that agent leaves the roster.
	const activeFilterId = rosterFilterId !== null && agentById.has(rosterFilterId) ? rosterFilterId : null;
	const focusedAgent = activeFilterId !== null ? (agentById.get(activeFilterId) ?? null) : null;

	const inProgressAgents = useMemo(() => {
		return orderedAgents.filter(agent => {
			if (activeFilterId !== null && agent.id !== activeFilterId) return false;
			const phase = classifyAgentPhase(agent, progress.get(agent.id), lifecycle.get(agent.id));
			return phase === "working" || phase === "reviewing" || phase === "waiting";
		});
	}, [orderedAgents, progress, lifecycle, activeFilterId]);

	const filteredThreads = useMemo(() => {
		if (activeFilterId === null) return threads;
		const filteredAgent = agentById.get(activeFilterId);
		const filterHandle = filteredAgent ? agentHandle(filteredAgent).toLowerCase() : "";
		return threads
			.map(thread => ({
				...thread,
				items: thread.items.filter(item => {
					if (item.agentId === activeFilterId) return true;
					if (item.agentLabel && filterHandle && item.agentLabel.toLowerCase() === filterHandle) return true;
					return false;
				}),
			}))
			.filter(thread => thread.items.length > 0);
	}, [threads, activeFilterId, agentById]);

	const completionPct = summary.total > 0 ? Math.floor((summary.completed / summary.total) * 100) : 0;
	const activeThreadCount = useMemo(
		() =>
			threads.filter(th => th.status === "active" || th.status === "reviewing" || th.status === "attention").length,
		[threads],
	);

	const summarySegments: ProgressSegment[] = useMemo(
		() => [
			{ value: summary.completed, tone: "ok" },
			{ value: summary.working + summary.reviewing, tone: "accent" },
			{ value: summary.waiting, tone: "warn" },
			{ value: summary.errored, tone: "err" },
		],
		[summary.completed, summary.working, summary.reviewing, summary.waiting, summary.errored],
	);

	const handleRosterPick = (id: string) => {
		if (activeFilterId === id) {
			// Second click on the already-focused member drills straight into its drawer/tab.
			onSelect(id);
			return;
		}
		setRosterFilterId(id);
	};

	const subCount = useMemo(() => agents.filter(a => a.kind !== "main").length, [agents]);

	return (
		<div className="ag-ov">
			{/* Stall / Error attention banner */}
			{summary.attentionAgents.length > 0 ? (
				<div className="ag-attention" role="alert">
					<div className="ag-attention-head">
						<AlertTriangle size={14} className="ag-attention-icon" aria-hidden />
						<span>{t("agents.swarmAttentionBanner", { count: summary.attentionAgents.length })}</span>
					</div>
					<div className="ag-attention-chips">
						{summary.attentionAgents.map(agent => (
							<button
								key={agent.id}
								type="button"
								className="ag-attention-chip"
								onClick={() => onSelect(agent.id)}
							>
								<span className="ag-dot ag-dot--aborted" aria-hidden />
								<span>{agent.displayName}</span>
							</button>
						))}
					</div>
				</div>
			) : null}

			{/* In-Progress live card */}
			{inProgressAgents.length > 0 ? (
				<section className="ag-ov-card" aria-label={t("agents.swarmInProgress")}>
					<div className="ag-ov-card-head">
						<span className="ag-dot ag-dot--running" aria-hidden />
						<span className="ag-ov-card-title">{t("agents.swarmInProgress")}</span>
						<span className="ag-ov-card-count">{inProgressAgents.length}</span>
					</div>
					<div className="ag-ov-card-list">
						{inProgressAgents.map(agent => (
							<LiveTaskRow
								key={agent.id}
								agent={agent}
								payload={progress.get(agent.id)}
								lifecycle={lifecycle.get(agent.id)}
								selected={selectedId === agent.id}
								onSelect={onSelect}
							/>
						))}
					</div>
				</section>
			) : null}

			{/* Progress summary bar */}
			{summary.total > 0 ? (
				<section
					className="ag-ov-progress"
					aria-label={t("agents.swarmTasksCompleted", { done: summary.completed, total: summary.total })}
				>
					<div className="ag-ov-progress-top">
						<span className="ag-ov-progress-label">
							{t("agents.swarmTasksCompleted", { done: summary.completed, total: summary.total })}
						</span>
						<span className="ag-ov-progress-counters">
							{summary.working > 0 ? (
								<span className="ag-ov-counter ag-ov-counter--working">
									{t("agents.swarmWorkingCount", { count: summary.working })}
								</span>
							) : null}
							{summary.reviewing > 0 ? (
								<span className="ag-ov-counter ag-ov-counter--reviewing">
									{t("agents.swarmReviewingCount", { count: summary.reviewing })}
								</span>
							) : null}
							{summary.waiting > 0 ? (
								<span className="ag-ov-counter ag-ov-counter--waiting">
									{t("agents.swarmWaitingCount", { count: summary.waiting })}
								</span>
							) : null}
							{activeThreadCount > 0 ? (
								<span className="ag-ov-counter">
									{t("agents.swarmActiveThreads", { count: activeThreadCount })}
								</span>
							) : null}
						</span>
					</div>
					{summarySegments.some(s => s.value > 0) ? (
						<ProgressSegments
							segments={summarySegments}
							label={t("agents.swarmTasksCompleted", { done: summary.completed, total: summary.total })}
						/>
					) : (
						<ProgressMeter
							value={completionPct}
							tone={summary.errored > 0 ? "err" : "ok"}
							label={t("agents.swarmTasksCompleted", { done: summary.completed, total: summary.total })}
						/>
					)}
				</section>
			) : null}

			{/* Outcome-grouped collapsible Threads */}
			{filteredThreads.length > 0 ? (
				<div className="ag-threads">
					<div className="ag-section-label">{t("agents.swarmThreadsHeading")}</div>
					{filteredThreads.map(thread => (
						<ThreadCard
							key={thread.id}
							thread={thread}
							agentById={agentById}
							selectedId={selectedId}
							onSelect={onSelect}
						/>
					))}
				</div>
			) : subCount === 0 && agents.length === 0 ? (
				<div className="ag-empty">{t("agents.noSubagents")}</div>
			) : null}

			{/* Bottom Team Roster horizontal avatar bar */}
			{agents.length > 0 ? (
				<section className="ag-roster" aria-label={t("agents.swarmRosterHeading")}>
					<div className="ag-section-label">{t("agents.swarmRosterHeading")}</div>
					{focusedAgent ? (
						<div className="ag-roster-focus">
							<div className="ag-roster-focus-text">
								<span className="ag-roster-focus-name">{focusedAgent.displayName}</span>
								<span className="ag-roster-focus-act">
									{formatAgentActivity(
										focusedAgent,
										progress.get(focusedAgent.id)?.progress,
										lifecycle.get(focusedAgent.id),
										Date.now(),
									)}
								</span>
							</div>
							<button type="button" className="ag-btn" onClick={() => onSelect(focusedAgent.id)}>
								{t("agents.swarmRosterInspect")}
							</button>
						</div>
					) : null}
					<div className="ag-roster-bar" role="group" aria-label={t("agents.swarmRosterHeading")}>
						<button
							type="button"
							className={`ag-roster-tile${activeFilterId === null ? " ag-roster-tile--active" : ""}`}
							aria-pressed={activeFilterId === null}
							onClick={() => setRosterFilterId(null)}
						>
							<span className="ag-roster-avatar-box ag-roster-avatar-box--all">
								<Users size={15} aria-hidden />
							</span>
							<span className="ag-roster-label">{t("agents.swarmRosterAll")}</span>
						</button>
						{agents.map(agent => (
							<RosterAvatarTile
								key={agent.id}
								agent={agent}
								payload={progress.get(agent.id)}
								lifecycle={lifecycle.get(agent.id)}
								active={activeFilterId === agent.id}
								selected={selectedId === agent.id}
								renderAvatar={renderAvatar}
								onPick={handleRosterPick}
							/>
						))}
					</div>
				</section>
			) : null}
		</div>
	);
}
