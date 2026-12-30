import type { AsyncJobItem } from "@musepi/client-core";
import { fmtDuration, jobStartMs, jobTypeLabel } from "@musepi/client-core";
import { ApprovalCard } from "@musepi/client-core/src/components/ApprovalCard";
import type { HelperCardData } from "@musepi/client-core/src/components/HelperCard";
import { t } from "@musepi/client-core/src/i18n/index.js";
import type { ApprovalRequest } from "@musepi/client-core/src/lib/approval-request";
import type { IslandPodModel } from "@musepi/client-ui-agents/src/client/island-deck";
import { type GoalDetail, GoalDetailCard } from "@musepi/client-ui-composer/src/composer/goal-detail-card";
import type { TodoPhaseView } from "@musepi/client-ui-composer/src/composer/todo-panel";
import { TodoPanel } from "@musepi/client-ui-composer/src/composer/todo-panel";
import { BOT_HELPER_MAX_ACTIVE } from "@musepi/pi-wire";
import {
	ArrowRightLeft,
	Brain,
	ChevronRight,
	ListChecks,
	MessageCircle,
	Pause,
	Play,
	RotateCcw,
	ShieldAlert,
	Sparkles,
	Square,
	Target,
	Terminal,
	WifiOff,
	X,
} from "lucide-react";
import { type ReactNode, useState } from "react";

/**
 * The island's pods, one per piece of session status.
 *
 * Each builder returns null when it has nothing to say, so the deck shrinks to
 * what is true right now — an idle session shows no pods at all.
 */

/** Session todos: current open task + done/total, expanding into the board. */
export function todoIslandPod({
	phases,
	total,
	done,
	hasActive,
	current,
	onOp,
}: {
	phases: TodoPhaseView[];
	total: number;
	done: number;
	hasActive: boolean;
	current: string;
	onOp(op: "append" | "start" | "done" | "drop" | "rm", content?: string, phase?: string): void;
}): IslandPodModel | null {
	if (total === 0 || !hasActive) return null;
	return {
		id: "todo",
		icon: <ListChecks size={14} />,
		label: current || t("general.tasks"),
		count: `${done}/${total}`,
		panelLabel: t("transcript.todoList"),
		panel: (
			<div className="gui-island-todo">
				<TodoPanel phases={phases} onOp={onOp} />
			</div>
		),
	};
}

/** Background jobs: running count/elapsed, expanding into the live job list. */
export function jobsIslandPod({
	running,
	now,
	onCancel,
	onDetails,
}: {
	running: readonly AsyncJobItem[];
	now: number;
	onCancel(jobId: string): void;
	onDetails(jobId: string): void;
}): IslandPodModel | null {
	if (running.length === 0) return null;
	const first = running[0]!;
	const primary = jobTypeLabel(first.type);
	const label =
		running.length === 1
			? first.label || primary
			: t("general.backgroundJobsRunning", { type: primary, count: String(running.length) });
	return {
		id: "jobs",
		icon: <Terminal size={14} />,
		label,
		meta: running.length === 1 ? fmtDuration(now - jobStartMs(first)) : undefined,
		count: running.length > 1 ? String(running.length) : undefined,
		panelLabel: t("general.backgroundJobs"),
		panel: (
			<ul className="gui-island-jobs" role="list">
				{running.map(job => (
					<li key={job.id} className="gui-island-job" data-status={job.status}>
						<span className="gui-island-job-dot" data-status={job.status} aria-hidden="true" />
						<span className="gui-island-job-label" title={job.label || job.id}>
							{job.label || job.id}
						</span>
						<span className="gui-island-job-time">{fmtDuration(now - jobStartMs(job))}</span>
						<button
							type="button"
							className="gui-island-job-act"
							title={t("tools.jobsCancel")}
							aria-label={`${t("tools.jobsCancel")}: ${job.label || job.id}`}
							onClick={() => onCancel(job.id)}
						>
							<X size={13} />
						</button>
						<button
							type="button"
							className="gui-island-job-act"
							title={t("general.backgroundJobsDetails")}
							aria-label={`${t("general.backgroundJobsDetails")}: ${job.label || job.id}`}
							onClick={() => onDetails(job.id)}
						>
							<ChevronRight size={13} />
						</button>
					</li>
				))}
			</ul>
		),
	};
}

/** A room's shared goal: the objective as the label, status as meta, expanding
 *  into the objective with lifecycle actions (the person administers here;
 *  bots change it through update_group). Done goals stay readable but the
 *  pod only promises them while active/paused — a finished goal is history
 *  the room settings pane keeps. */
export function groupGoalIslandPod({
	goal,
	goalRun,
	onSetStatus,
}: {
	goal: { objective: string; status: "active" | "paused" | "done"; byBotId?: string } | undefined;
	goalRun?: { status: string; turnCount: number; maxTurns: number } | undefined;
	onSetStatus(status: "active" | "paused" | "done"): void;
}): IslandPodModel | null {
	if (!goal || goal.status === "done") return null;
	const statusLabel = goal.status === "paused" ? t("general.goalStatusPaused") : t("general.goalStatusActive");
	const runMeta =
		goalRun && goalRun.status === "working"
			? `${goalRun.turnCount}/${goalRun.maxTurns}`
			: goalRun?.status === "limit"
				? t("agents.goalRunLimit")
				: undefined;
	return {
		id: "group-goal",
		icon: <Target size={14} />,
		label: goal.objective,
		meta: runMeta ?? statusLabel,
		panelLabel: t("agents.groupsGoal"),
		panel: (
			<div className="gui-island-goal">
				<div className="gui-island-goal-objective">{goal.objective}</div>
				{goalRun ? (
					<div className="gui-room-settings-hint">
						{t("agents.goalRunProgress", {
							status:
								goalRun.status === "working"
									? t("agents.workStatusRunning")
									: goalRun.status === "done"
										? t("agents.workStatusDone")
										: goalRun.status === "failed"
											? t("agents.workStatusFailed")
											: goalRun.status === "limit"
												? t("agents.goalRunLimit")
												: t("general.goalStatusPaused"),
							turn: String(goalRun.turnCount),
							max: String(goalRun.maxTurns),
						})}
					</div>
				) : null}
				<div className="gui-goal-actions">
					{goal.status === "active" ? (
						<button type="button" className="gui-goal-btn" onClick={() => onSetStatus("paused")}>
							<Pause size={13} /> {t("general.goalPause")}
						</button>
					) : (
						<button
							type="button"
							className="gui-goal-btn gui-goal-btn--primary"
							onClick={() => onSetStatus("active")}
						>
							<Play size={13} /> {t("general.goalResume")}
						</button>
					)}
					<button type="button" className="gui-goal-btn" onClick={() => onSetStatus("done")}>
						{t("general.goalStatusComplete")}
					</button>
				</div>
			</div>
		),
	};
}

/** A held room: nobody can post until it resumes. The pod says so where the
 *  person already looks, and resumes it in place. */
export function groupHoldIslandPod({ held, onResume }: { held: boolean; onResume(): void }): IslandPodModel | null {
	if (!held) return null;
	return {
		id: "group-hold",
		icon: <Pause size={14} />,
		label: t("agents.groupsHeld"),
		panelLabel: t("agents.groupsHeld"),
		panel: (
			<div className="gui-island-goal">
				<div className="gui-island-goal-objective">{t("agents.groupsHoldHint")}</div>
				<div className="gui-goal-actions">
					<button type="button" className="gui-goal-btn gui-goal-btn--primary" onClick={onResume}>
						<Play size={13} /> {t("agents.groupsResume")}
					</button>
				</div>
			</div>
		),
	};
}

/** One pending learning as the island pod reads it (`bot.learnings` rows). */
export interface IslandPendingLearning {
	id: string;
	action: "create" | "update";
	name: string;
	description: string;
	body: string;
	at: number;
}

/**
 * Pending learnings: managed skills this bot proposed that have not landed
 * anywhere yet. Approve writes the skill into the bot's own skills dir
 * (its workspace project skills — only its sessions discover them);
 * reject drops the proposal. This is the reference island's learning pod:
 * the bot's own learning, gated by the person, in the island.
 */
export function learningIslandPod({
	items,
	onDecide,
}: {
	items: readonly IslandPendingLearning[];
	onDecide(learningId: string, approve: boolean): void;
}): IslandPodModel | null {
	if (items.length === 0) return null;
	return {
		id: "learning",
		icon: <Brain size={14} />,
		dotTone: "warn",
		label: t("agents.learningPodLabel", { count: String(items.length) }),
		meta: items[0]?.name,
		count: items.length > 1 ? String(items.length) : undefined,
		panelLabel: t("agents.learningPodLabel", { count: String(items.length) }),
		panel: (
			<div className="gui-island-works">
				{items.slice(0, 8).map(item => (
					<div key={item.id} className="gui-island-work">
						<div className="gui-island-work-head">
							<span className="gui-island-work-route">{item.name}</span>
							<span className="gui-island-work-status">
								{item.action === "create" ? t("agents.learningNew") : t("agents.learningUpdate")}
							</span>
						</div>
						<div className="gui-island-work-task" title={item.body}>
							{item.description}
						</div>
						<div className="gui-island-work-actions">
							<button
								type="button"
								className="gui-goal-btn gui-goal-btn--primary"
								onClick={() => onDecide(item.id, true)}
							>
								{t("agents.learningApprove")}
							</button>
							<button type="button" className="gui-goal-btn" onClick={() => onDecide(item.id, false)}>
								{t("agents.learningReject")}
							</button>
						</div>
					</div>
				))}
				{items.length > 8 ? (
					<div className="gui-island-work-more">{t("agents.worksMore", { count: String(items.length - 8) })}</div>
				) : null}
			</div>
		),
	};
}

/** One pending memory review as the island pod reads it (`memory.reviews`). */
export interface IslandMemoryReview {
	id: string;
	at: number;
	suggestions: Array<{ action: "keep" | "change" | "remove"; entryText: string; newText?: string; reason?: string }>;
}

/**
 * Pending memory reviews (#W360 item 2): the idle review's keep/change/
 * remove suggestions, parked until the person decides. Approve applies
 * them through the memory backend; reject drops the whole review. Nothing
 * here ever wrote to memory on its own.
 */
export function memoryReviewIslandPod({
	items,
	onDecide,
}: {
	items: readonly IslandMemoryReview[];
	onDecide(reviewId: string, approve: boolean): void;
}): IslandPodModel | null {
	if (items.length === 0) return null;
	const actionLabel = (action: string): string =>
		action === "change"
			? t("agents.memoryReviewChange")
			: action === "remove"
				? t("agents.memoryReviewRemove")
				: t("agents.memoryReviewKeep");
	return {
		id: "memory-review",
		icon: <Sparkles size={14} />,
		dotTone: "warn",
		label: t("agents.memoryReviewPodLabel", { count: String(items.length) }),
		count: items.length > 1 ? String(items.length) : undefined,
		panelLabel: t("agents.memoryReviewPodLabel", { count: String(items.length) }),
		panel: (
			<div className="gui-island-works">
				{items.slice(0, 4).map(item => (
					<div key={item.id} className="gui-island-work">
						{item.suggestions.slice(0, 6).map((suggestion, at) => (
							<div key={`${item.id}-${at}`}>
								<div className="gui-island-work-head">
									<span className="gui-island-work-route">{actionLabel(suggestion.action)}</span>
								</div>
								<div className="gui-island-work-task" title={suggestion.reason ?? ""}>
									{suggestion.entryText}
									{suggestion.action === "change" && suggestion.newText ? ` → ${suggestion.newText}` : ""}
								</div>
							</div>
						))}
						<div className="gui-island-work-actions">
							<button
								type="button"
								className="gui-goal-btn gui-goal-btn--primary"
								onClick={() => onDecide(item.id, true)}
							>
								{t("agents.learningApprove")}
							</button>
							<button type="button" className="gui-goal-btn" onClick={() => onDecide(item.id, false)}>
								{t("agents.learningReject")}
							</button>
						</div>
					</div>
				))}
			</div>
		),
	};
}

/** A workbench session goal on the island (the opt-in surface): the full
 *  GoalDetailCard — objective, budget, lifecycle actions — rides as the pod
 *  panel instead of the composer popover. */
export function sessionGoalIslandPod({
	detail,
	rpc,
	sessionId,
	onChanged,
	onClose,
}: {
	detail: GoalDetail | null;
	rpc: import("@musepi/client-core").RpcClient | null;
	sessionId: string;
	onChanged(): void;
	onClose(): void;
}): IslandPodModel | null {
	if (!detail?.enabled || (detail.status !== "active" && detail.status !== "paused")) return null;
	return {
		id: "session-goal",
		icon: <Target size={14} />,
		label: detail.objective,
		meta: detail.status === "paused" ? t("general.goalStatusPaused") : t("general.goalStatusActive"),
		panelLabel: t("general.goalMode"),
		panel: (
			<GoalDetailCard
				rpc={rpc}
				sessionId={sessionId}
				onClose={onClose}
				onChanged={onChanged}
				embedded
				initialDetail={detail}
			/>
		),
	};
}

/** One delegation as the island pod reads it (`bot.works` rows). */
export interface IslandWorkView {
	id: string;
	fromBotId: string;
	toBotId: string;
	fromName?: string;
	toName?: string;
	task: string;
	status: string;
	reply?: string;
	question?: string;
	questionAnswer?: string;
	createdAt: number;
	updatedAt: number;
}

function workStatusLabel(status: string): string {
	switch (status) {
		case "running":
			return t("agents.workStatusRunning");
		case "done":
			return t("agents.workStatusDone");
		case "failed":
			return t("agents.workStatusFailed");
		case "cancelled":
			return t("agents.workStatusCancelled");
		case "abandoned":
			return t("agents.workStatusAbandoned");
		default:
			return status;
	}
}

function firstHelperLine(text: string): string {
	return text.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

function HelpersIslandPanel({
	helpers,
	readOnly,
	onStop,
	onOpenActivity,
}: {
	helpers: readonly HelperCardData[];
	readOnly: boolean;
	onStop?(helperId: string): Promise<void>;
	onOpenActivity?(): void;
}): ReactNode {
	const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(new Set());
	const [error, setError] = useState<string | null>(null);

	const handleStop = async (helperId: string): Promise<void> => {
		if (!onStop || stoppingIds.has(helperId)) return;
		setError(null);
		setStoppingIds(prev => {
			const next = new Set(prev);
			next.add(helperId);
			return next;
		});
		try {
			await onStop(helperId);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setStoppingIds(prev => {
				const next = new Set(prev);
				next.delete(helperId);
				return next;
			});
		}
	};

	return (
		<div className="gui-island-helpers" role="region" aria-label={t("tools.helperRegionLabel")}>
			<div className="gui-island-helpers-head">
				<span className="gui-island-helpers-title">{t("tools.helperRegionLabel")}</span>
				<span className="gui-island-helpers-cap">
					{helpers.length}/{BOT_HELPER_MAX_ACTIVE}
				</span>
			</div>
			<div className="gui-island-helpers-list">
				{helpers.map(helper => {
					const stopping = stoppingIds.has(helper.helperId);
					const subtitle = helper.progress?.trim() || firstHelperLine(helper.task);
					return (
						<div key={helper.helperId} className="gui-island-helper" data-helper-id={helper.helperId}>
							<span className="gui-island-helper-dot" aria-hidden="true" />
							<div className="gui-island-helper-main">
								<div className="gui-island-helper-name">{helper.name}</div>
								{subtitle ? (
									<div className="gui-island-helper-progress" title={subtitle}>
										{subtitle}
									</div>
								) : null}
							</div>
							{!readOnly && onStop ? (
								<button
									type="button"
									className="gui-island-helper-stop"
									disabled={stopping}
									onClick={() => void handleStop(helper.helperId)}
								>
									<Square size={10} aria-hidden="true" />{" "}
									{stopping ? t("tools.helperStopping") : t("agents.botActivityStop")}
								</button>
							) : null}
						</div>
					);
				})}
			</div>
			{error ? <div className="gui-island-helper-error">{error}</div> : null}
			<div className="gui-island-helpers-foot">
				<span className="gui-island-helpers-hint">{t("agents.helpersIslandFooterHint")}</span>
				{onOpenActivity ? (
					<button type="button" className="gui-island-helpers-link" onClick={onOpenActivity}>
						{t("agents.helpersIslandOpenActivity")}
					</button>
				) : null}
			</div>
		</div>
	);
}

/**
 * Running bot background helpers (`run_subagent`, max 4 active) converged onto
 * the top Agent Island instead of stacking cards above the composer.
 */
export function helpersIslandPod({
	helpers,
	readOnly = false,
	onStop,
	onOpenActivity,
}: {
	helpers: readonly HelperCardData[];
	readOnly?: boolean;
	onStop?(helperId: string): Promise<void>;
	onOpenActivity?(): void;
}): IslandPodModel | null {
	const running = helpers.filter(helper => helper.status === "running").slice(0, BOT_HELPER_MAX_ACTIVE);
	if (running.length === 0) return null;
	return {
		id: "helpers",
		icon: <Sparkles size={14} />,
		dotTone: "accent",
		label: t("agents.helpersIslandRunning", {
			count: String(running.length),
			max: String(BOT_HELPER_MAX_ACTIVE),
		}),
		panelLabel: t("tools.helperRegionLabel"),
		panel: (
			<HelpersIslandPanel helpers={running} readOnly={readOnly} onStop={onStop} onOpenActivity={onOpenActivity} />
		),
	};
}

/**
 * Delegated work between bots, person-visible at last: who handed what to
 * whom, whether it is still running, what came back — and the same closing
 * moves the bots have (cancel / abandon / resume / nudge), because a delegation
 * the person can see but not touch is only half a surface. The panel lists the
 * newest eight; the full record stays with `check_work` on the bot side.
 */
export function worksIslandPod({
	works,
	nudges,
	onNudgeChange,
	onCancel,
	onResume,
	onAbandon,
	onNudge,
	onOpenBotChat,
}: {
	works: readonly IslandWorkView[];
	nudges: Readonly<Record<string, string>>;
	onNudgeChange(workId: string, text: string): void;
	onCancel(workId: string): void;
	onResume(workId: string): void;
	onAbandon(workId: string): void;
	onNudge(workId: string): void;
	onOpenBotChat(botId: string): void;
}): IslandPodModel | null {
	if (works.length === 0) return null;
	const running = works.filter(work => work.status === "running");
	const waitingAnswer = works.filter(work => work.status === "running" && work.question && !work.questionAnswer);
	return {
		id: "works",
		icon: <ArrowRightLeft size={14} />,
		dotTone: waitingAnswer.length > 0 ? "warn" : running.length > 0 ? "accent" : undefined,
		label:
			running.length > 0
				? t("agents.worksRunningLabel", { count: String(running.length) })
				: (works[0]?.task ?? t("agents.worksTitle")),
		meta: waitingAnswer.length > 0 ? t("agents.worksWaitingAnswer") : undefined,
		count: running.length > 1 ? String(running.length) : undefined,
		panelLabel: t("agents.worksTitle"),
		panel: (
			<div className="gui-island-works">
				{works.slice(0, 8).map(work => {
					const pendingQuestion = work.status === "running" && Boolean(work.question) && !work.questionAnswer;
					return (
						<div key={work.id} className="gui-island-work" data-status={work.status}>
							<div className="gui-island-work-head">
								<span className="gui-island-work-route">
									{work.fromName ?? work.fromBotId} →{" "}
									<button
										type="button"
										className="gui-island-work-open"
										title={t("agents.worksOpenChat")}
										onClick={() => onOpenBotChat(work.toBotId)}
									>
										{work.toName ?? work.toBotId}
									</button>
								</span>
								<span className="gui-island-work-status">{workStatusLabel(work.status)}</span>
							</div>
							<div className="gui-island-work-task" title={work.task}>
								{work.task}
							</div>
							{pendingQuestion ? (
								<div className="gui-island-work-question">
									{t("agents.worksWaitingAnswer")}: {work.question}
								</div>
							) : null}
							{work.reply ? <div className="gui-island-work-reply">{work.reply}</div> : null}
							<div className="gui-island-work-actions">
								{work.status === "running" ? (
									<>
										<input
											className="gui-island-work-nudge"
											value={nudges[work.id] ?? ""}
											placeholder={t("agents.worksNudgePlaceholder")}
											aria-label={t("agents.worksNudgePlaceholder")}
											onChange={event => onNudgeChange(work.id, event.target.value)}
											onKeyDown={event => {
												if (event.key === "Enter" && (nudges[work.id] ?? "").trim()) onNudge(work.id);
											}}
										/>
										<button
											type="button"
											className="gui-goal-btn"
											disabled={!(nudges[work.id] ?? "").trim()}
											onClick={() => onNudge(work.id)}
										>
											{t("agents.worksNudgeSend")}
										</button>
										<button type="button" className="gui-goal-btn" onClick={() => onCancel(work.id)}>
											<X size={12} /> {t("agents.worksCancel")}
										</button>
										<button type="button" className="gui-goal-btn" onClick={() => onAbandon(work.id)}>
											{t("agents.worksAbandon")}
										</button>
									</>
								) : work.status === "abandoned" || work.status === "failed" ? (
									<button type="button" className="gui-goal-btn" onClick={() => onResume(work.id)}>
										<RotateCcw size={12} /> {t("agents.worksResume")}
									</button>
								) : null}
							</div>
						</div>
					);
				})}
				{works.length > 8 ? (
					<div className="gui-island-work-more">{t("agents.worksMore", { count: String(works.length - 8) })}</div>
				) : null}
			</div>
		),
	};
}

/** A pending questionnaire ask is a JUMP too: the card itself (options,
 *  multi-select, custom text) stays docked above the composer where the
 *  person answers it; the row brings it into view. A bot's background ask
 *  reaches the person the same way — the turn is not parked, but the
 *  question is never silent. */
export function asksIslandPod({
	count,
	preview,
	onJump,
}: {
	count: number;
	/** First waiting question text so the jump row adds information instead of
	 *  repeating the island pill's "等你回答" status line right above it. */
	preview?: string;
	onJump(): void;
}): IslandPodModel | null {
	if (count <= 0) return null;
	const label = preview?.trim() || t("agents.asksWaiting");
	return {
		id: "asks",
		dotTone: "warn",
		icon: <MessageCircle size={14} />,
		label,
		count: count > 1 ? String(count) : undefined,
		tone: "warn",
		panelLabel: t("agents.asksWaiting"),
		onJump,
	};
}

/**
 * Memory, at a glance: how much this identity has kept, opening the memory
 * dialog where every fact can be read and removed. The notice already says
 * "something was just learned"; this pod is the standing answer to "what
 * does it know" — review lives in the dialog, not in a second surface here.
 */
export function memoryIslandPod({ count, onOpen }: { count: number; onOpen(): void }): IslandPodModel | null {
	if (count <= 0) return null;
	return {
		id: "memory",
		icon: <Brain size={14} />,
		label: t("agents.memoryPodLabel", { count: String(count) }),
		panelLabel: t("agents.memoryPodLabel", { count: String(count) }),
		panel: (
			<div className="gui-island-goal">
				<div className="gui-island-goal-objective">{t("agents.memoryPodHint")}</div>
				<div className="gui-goal-actions">
					<button type="button" className="gui-goal-btn gui-goal-btn--primary" onClick={onOpen}>
						{t("agents.memoryPodOpen")}
					</button>
				</div>
			</div>
		),
	};
}

/**
 * Daemon connection, only while it is not open: the island is the one piece
 * of chrome that stays readable through a drop, so the state lives here
 * with its remedy instead of only in the header pill.
 */
export function connectionIslandPod({
	state,
	onReconnect,
}: {
	state: "idle" | "connecting" | "open" | "closed" | undefined;
	onReconnect(): void;
}): IslandPodModel | null {
	if (!state || state === "open") return null;
	const lost = state !== "connecting";
	return {
		id: "connection",
		icon: <WifiOff size={14} />,
		dotTone: "danger",
		label: lost ? t("agents.connectionLost") : t("shell.reconnecting"),
		tone: "danger",
		panelLabel: t("agents.connectionPodLabel"),
		panel: (
			<div className="gui-island-goal">
				<div className="gui-island-goal-objective">{t("agents.connectionPodHint")}</div>
				<div className="gui-goal-actions">
					<button type="button" className="gui-goal-btn gui-goal-btn--primary" onClick={onReconnect}>
						<RotateCcw size={13} /> {t("general.reconnect")}
					</button>
				</div>
			</div>
		),
	};
}

/**
 * Pending tool approvals on the agent island.
 *
 * When `approvals` and `onDecide` are provided, expanding the pod renders the
 * shared `ApprovalCard` right inside the island so the user can act without
 * scrolling back to the composer dock (both surfaces share the same
 * `requestId` settlement state). Callers that only pass `{ count, onJump }`
 * keep the jump behavior.
 */
export function approvalsIslandPod({
	count,
	approvals,
	onJump,
	onDecide,
	onAllowForSession,
	onAlwaysAllow,
}: {
	count: number;
	approvals?: readonly ApprovalRequest[];
	onJump(): void;
	onDecide?(requestId: string, approved: boolean, note?: string): void;
	onAllowForSession?(requestId: string, tool: string, note?: string): void;
	onAlwaysAllow?(requestId: string): void;
}): IslandPodModel | null {
	const items = approvals ?? [];
	const total = count > 0 ? count : items.length;
	if (total <= 0) return null;
	const hasReject = items.some(item => item.review?.decision === "reject");
	const tone = hasReject ? "danger" : "warn";
	const meta = hasReject
		? t("settings.approvalReviewSuggestedDeny")
		: items[0]?.review?.riskLevel === "low"
			? t("settings.approvalRiskLow")
			: items[0]?.review?.riskLevel === "medium"
				? t("settings.approvalRiskMedium")
				: items[0]?.review?.riskLevel === "high"
					? t("settings.approvalRiskHigh")
					: items[0]?.review?.riskLevel === "critical"
						? t("settings.approvalRiskCritical")
						: items[0]?.tool;
	const canInline = items.length > 0 && typeof onDecide === "function";
	return {
		id: "approvals",
		dotTone: tone,
		icon: <ShieldAlert size={14} />,
		label: t("shell.approvalNeeded"),
		...(meta ? { meta } : {}),
		count: String(total),
		tone,
		panelLabel: t("shell.approvalNeeded"),
		...(canInline
			? {
					panel: (
						<div className="gui-island-approvals">
							{items.slice(0, 6).map(approval => (
								<ApprovalCard
									key={approval.requestId}
									requestId={approval.requestId}
									tool={approval.tool}
									prompt={approval.prompt}
									alwaysAllow={approval.alwaysAllow}
									review={approval.review}
									runOrigin={approval.origin}
									expiresAt={approval.expiresAt}
									onceOnly={approval.onceOnly}
									onDecide={onDecide}
									onAllowForSession={onAllowForSession}
									onAlwaysAllow={onAlwaysAllow}
									embedded
								/>
							))}
							{items.length > 6 ? (
								<button type="button" className="gui-btn gui-btn-quiet" onClick={onJump}>
									{t("tools.islandApprovalsMore", { count: String(items.length - 6) })}
								</button>
							) : null}
						</div>
					),
				}
			: { onJump }),
	};
}
