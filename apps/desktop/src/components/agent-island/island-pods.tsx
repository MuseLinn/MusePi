import type { AsyncJobItem } from "@musepi/client-core";
import { fmtDuration, jobStartMs, jobTypeLabel } from "@musepi/client-core";
import { ChevronRight, ListChecks, Pause, Play, ShieldAlert, Target, Terminal, X } from "lucide-react";
import { t } from "../../i18n/index.js";
import { type GoalDetail, GoalDetailCard } from "../composer/goal-detail-card";
import type { TodoPhaseView } from "../composer/todo-panel";
import { TodoPanel } from "../composer/todo-panel";
import type { IslandPodModel } from "./island-deck";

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
	appendText,
	onAppendChange,
	onOp,
}: {
	phases: TodoPhaseView[];
	total: number;
	done: number;
	hasActive: boolean;
	current: string;
	appendText: string;
	onAppendChange(value: string): void;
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
				<TodoPanel phases={phases} onOp={onOp} appendText={appendText} onAppendChange={onAppendChange} />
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
	onSetStatus,
}: {
	goal: { objective: string; status: "active" | "paused" | "done"; byBotId?: string } | undefined;
	onSetStatus(status: "active" | "paused" | "done"): void;
}): IslandPodModel | null {
	if (!goal || goal.status === "done") return null;
	const statusLabel = goal.status === "paused" ? t("general.goalStatusPaused") : t("general.goalStatusActive");
	return {
		id: "group-goal",
		icon: <Target size={14} />,
		label: goal.objective,
		meta: statusLabel,
		panelLabel: t("agents.groupsGoal"),
		panel: (
			<div className="gui-island-goal">
				<div className="gui-island-goal-objective">{goal.objective}</div>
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
		panel: <GoalDetailCard rpc={rpc} sessionId={sessionId} onClose={onClose} onChanged={onChanged} />,
	};
}

/**
 * A pending approval is a JUMP, not a second decision surface: the decision
 * stays on the docked approval card above the composer, and the row brings it
 * into view. Same rule as the Agent tab's approvals row.
 */
export function approvalsIslandPod({ count, onJump }: { count: number; onJump(): void }): IslandPodModel | null {
	if (count <= 0) return null;
	return {
		id: "approvals",
		dotTone: "warn",
		icon: <ShieldAlert size={14} />,
		label: t("shell.approvalNeeded"),
		count: String(count),
		tone: "warn",
		panelLabel: t("shell.approvalNeeded"),
		onJump,
	};
}
