import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

/** Full goal record from session.goal show (TUI /goal show parity). */
export interface GoalDetail {
	enabled: boolean;
	objective: string;
	status: string;
	tokensUsed?: number;
	tokenBudget?: number;
	timeUsedSeconds?: number;
	createdAt?: number;
	updatedAt?: number;
}

function statusLabel(status: string): string {
	switch (status) {
		case "active":
			return t("general.goalStatusActive");
		case "paused":
			return t("general.goalStatusPaused");
		case "complete":
			return t("general.goalStatusComplete");
		case "budget-limited":
			return t("general.goalStatusBudgetLimited");
		case "dropped":
			return t("general.goalStatusDropped");
		default:
			return status;
	}
}

/**
 * Floating goal card (TUI /goal menu + show parity): opens from the goal
 * chip and shows the full objective, usage/budget, and the lifecycle
 * actions (pause/resume/drop + inline budget edit) that the terminal
 * reaches via /goal subcommands. Self-fetches session.goal show and
 * re-polls after every action.
 */
export function GoalDetailCard({
	rpc,
	sessionId,
	onClose,
	onChanged,
	embedded = false,
	initialDetail = null,
}: {
	rpc: RpcClient | null;
	sessionId: string;
	onClose(): void;
	/** Called after any mutation so the composer's mode chips refresh. */
	onChanged(): void;
	/** Embedded inside an Agent Island pod: the pod header already renders the
	 *  icon, objective, status, and collapse chevron, so omit duplicate chrome. */
	embedded?: boolean;
	/** Optional preloaded goal snapshot so embedded pods paint without an async flash. */
	initialDetail?: GoalDetail | null;
}): ReactNode {
	const [detail, setDetail] = useState<GoalDetail | null>(initialDetail);
	const [loading, setLoading] = useState(initialDetail === null);
	const [budgetEditing, setBudgetEditing] = useState(false);
	const [budgetValue, setBudgetValue] = useState(
		initialDetail?.tokenBudget != null ? String(initialDetail.tokenBudget) : "",
	);
	const [error, setError] = useState<string | null>(null);
	const budgetRef = useRef<HTMLInputElement | null>(null);

	const fetchDetail = (): void => {
		if (!rpc) return;
		if (!initialDetail) setLoading(true);
		void rpc
			.request<GoalDetail>("session.goal", { sessionId, op: "show" })
			.then(d => {
				setDetail(d);
				setBudgetValue(d?.tokenBudget != null ? String(d.tokenBudget) : "");
			})
			.catch(() => {})
			.finally(() => setLoading(false));
	};
	useEffect(fetchDetail, [rpc, sessionId]);

	const act = (op: "pause" | "resume" | "drop"): void => {
		if (!rpc) return;
		setError(null);
		void rpc
			.request("session.goal", { sessionId, op })
			.then(() => {
				fetchDetail();
				onChanged();
			})
			.catch(e => setError(e?.message ?? String(e)));
	};

	const saveBudget = (): void => {
		if (!rpc) return;
		setError(null);
		const value = budgetValue.trim();
		if (value !== "off" && !/^[1-9]\d*$/.test(value)) {
			setError(t("general.goalBudgetInvalid"));
			return;
		}
		void rpc
			.request("session.goal", { sessionId, op: "budget", budget: value })
			.then(() => {
				setBudgetEditing(false);
				fetchDetail();
				onChanged();
			})
			.catch(e => setError(e?.message ?? String(e)));
	};

	const status = detail?.status ?? "";
	const isActive = status === "active";
	const isPaused = status === "paused";

	const budgetPct =
		detail?.tokenBudget != null && detail.tokenBudget > 0
			? Math.min(100, Math.round(((detail.tokensUsed ?? 0) / detail.tokenBudget) * 100))
			: null;

	return (
		<div
			className={`gui-goal-panel${embedded ? " gui-goal-panel--embedded" : ""}`}
			role={embedded ? undefined : "dialog"}
			aria-label={embedded ? undefined : t("general.goalMode")}
		>
			{!embedded && (
				<>
					<button type="button" className="gui-quota-close" onClick={onClose} aria-label={t("settings.close")}>
						<Icon name="close" className="h-3.5 w-3.5" />
					</button>
					<div className="gui-quota-title">
						<Icon name="target" className="h-3.5 w-3.5" />
						{t("general.goalMode")}
						{detail && (
							<span className={`gui-goal-status gui-goal-status--${status}`}>{statusLabel(status)}</span>
						)}
					</div>
				</>
			)}
			{loading ? (
				<div className="gui-quota-note">…</div>
			) : detail ? (
				<div className="gui-goal-body">
					{!embedded && <div className="gui-goal-objective">{detail.objective}</div>}
					{(detail.tokensUsed != null || detail.tokenBudget != null) && (
						<div className="gui-goal-usage">
							<div className="gui-goal-meta">
								<span>
									{t("general.goalTokensUsed")}: {(detail.tokensUsed ?? 0).toLocaleString()}
									{detail.tokenBudget != null ? ` / ${detail.tokenBudget.toLocaleString()}` : ""}
								</span>
								{budgetPct !== null && <span className="gui-goal-pct">{budgetPct}%</span>}
							</div>
							{budgetPct !== null && (
								<div className="gui-goal-bar" aria-hidden="true">
									<div className="gui-goal-bar-fill" style={{ width: `${budgetPct}%` }} />
								</div>
							)}
						</div>
					)}
					{error && <div className="gui-goal-error">{error}</div>}
					<div className="gui-goal-actions">
						{isActive && (
							<button type="button" className="gui-goal-btn" onClick={() => act("pause")}>
								<Icon name="pause" className="h-3.5 w-3.5" />
								{t("general.goalPause")}
							</button>
						)}
						{isPaused && (
							<button type="button" className="gui-goal-btn gui-goal-btn--primary" onClick={() => act("resume")}>
								<Icon name="play" className="h-3.5 w-3.5" />
								{t("general.goalResume")}
							</button>
						)}
						{(isActive || isPaused) && (
							<button
								type="button"
								className="gui-goal-btn"
								onClick={() => {
									setBudgetEditing(v => !v);
									window.setTimeout(() => budgetRef.current?.focus(), 0);
								}}
							>
								<Icon name="timer" className="h-3.5 w-3.5" />
								{t("general.goalAdjustBudget")}
							</button>
						)}
						{(isActive || isPaused) && (
							<button type="button" className="gui-goal-btn gui-goal-btn--danger" onClick={() => act("drop")}>
								<Icon name="delete-bin" className="h-3.5 w-3.5" />
								{t("general.goalDrop")}
							</button>
						)}
					</div>
					{budgetEditing && (
						<div className="gui-goal-budget">
							<input
								ref={budgetRef}
								value={budgetValue}
								placeholder={t("general.goalBudgetPlaceholder")}
								onChange={e => setBudgetValue(e.target.value)}
								onKeyDown={e => {
									if (e.key === "Enter") saveBudget();
									if (e.key === "Escape") setBudgetEditing(false);
								}}
							/>
							<button type="button" className="gui-goal-btn gui-goal-btn--primary" onClick={saveBudget}>
								{t("general.goalBudgetSave")}
							</button>
						</div>
					)}
				</div>
			) : (
				<div className="gui-quota-note">{t("general.noGoal")}</div>
			)}
		</div>
	);
}
