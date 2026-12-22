import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { canOpenFileInPanel, openFileInPanel } from "@musepi/client-core/src/lib/open-file-panel";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

/** Plan file record from session.plan show (TUI plan-approval parity). */
export interface PlanShowResult {
	enabled: boolean;
	planFilePath: string | null;
	resolvedPath?: string | null;
	content: string | null;
	title: string | null;
}

/**
 * Plan review panel (TUI plan-approval overlay parity, AskCard desktop
 * styling): opens from the plan chip and shows the plan file + title with
 * the approval actions — Approve and execute, Refine (feedback fed back
 * into the planning conversation), or exit plan mode. The terminal's
 * in-overlay section edits/annotations are chat-side in the GUI: the plan
 * file is read-only here, and refinement is a text prompt.
 */
export function PlanPanel({
	rpc,
	sessionId,
	onClose,
	onChanged,
}: {
	rpc: RpcClient | null;
	sessionId: string;
	onClose(): void;
	/** Called after any mutation so the composer's mode chips refresh. */
	onChanged(): void;
}): ReactNode {
	const [plan, setPlan] = useState<PlanShowResult | null>(null);
	const [loading, setLoading] = useState(true);
	const [refineText, setRefineText] = useState("");
	const [planText, setPlanText] = useState<string | null>(null);
	const [busy, setBusy] = useState<"refine" | "approve" | "exit" | "save" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const refineRef = useRef<HTMLTextAreaElement | null>(null);

	const fetchPlan = (): void => {
		if (!rpc) return;
		setLoading(true);
		setError(null);
		void rpc
			.request<PlanShowResult>("session.plan", { sessionId, op: "show" })
			.then(p => {
				setPlan(p);
				// Seed the edit buffer on load; keep user edits when a refresh
				// (e.g. after refine) returns identical content.
				setPlanText(prev => (prev === null ? p.content : prev));
			})
			.catch(e => setError(e?.message ?? String(e)))
			.finally(() => setLoading(false));
	};
	useEffect(fetchPlan, [rpc, sessionId]);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			onClose();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [onClose]);

	const run = (op: "refine" | "approve" | "exit" | "save", params: Record<string, unknown> = {}): void => {
		if (!rpc || busy) return;
		setBusy(op);
		setError(null);
		void rpc
			.request("session.plan", { sessionId, op, ...params })
			.then(() => {
				if (op === "approve" || op === "exit") {
					onChanged();
					onClose();
					return;
				}
				setRefineText("");
				fetchPlan();
				onChanged();
			})
			.catch(e => setError(e?.message ?? String(e)))
			.finally(() => setBusy(null));
	};

	return (
		<div className="gui-plan-panel" role="dialog" aria-label={t("general.planMode")}>
			<button type="button" className="gui-quota-close" onClick={onClose} aria-label={t("settings.close")}>
				<Icon name="close" className="h-3.5 w-3.5" />
			</button>
			<div className="gui-quota-title">
				<Icon name="compass-3" className="h-3.5 w-3.5" />
				{t("general.planMode")}
				{plan?.title ? <span className="gui-plan-title">{plan.title}</span> : null}
			</div>
			{loading ? (
				<div className="gui-quota-note">…</div>
			) : plan?.content ? (
				<div className="gui-plan-body">
					{plan.planFilePath && (
						<div
							className="gui-plan-path"
							style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
						>
							<span>{plan.planFilePath}</span>
							{plan.resolvedPath && canOpenFileInPanel() && (
								<button
									type="button"
									className="gui-goal-btn"
									onClick={() => void openFileInPanel(plan.resolvedPath!, { pin: true })}
								>
									<Icon name="file-text" className="h-3 w-3" />
									{t("general.previewRightPanel")}
								</button>
							)}
						</div>
					)}
					<textarea
						className="gui-plan-content gui-plan-content--edit"
						value={planText ?? plan.content}
						rows={12}
						spellCheck={false}
						aria-label={t("settings.planContent")}
						onChange={e => setPlanText(e.target.value)}
					/>
					{error && <div className="gui-goal-error">{error}</div>}
					<div className="gui-goal-actions">
						<button
							type="button"
							className="gui-goal-btn"
							disabled={busy !== null || planText === null || planText === plan.content}
							onClick={() => run("save", { content: planText })}
						>
							<Icon name="check" className="h-3.5 w-3.5" />
							{t("settings.planSave")}
						</button>
						<button
							type="button"
							className="gui-goal-btn gui-goal-btn--primary"
							disabled={busy !== null}
							onClick={() => run("approve", { fresh: true })}
						>
							<Icon name="check" className="h-3.5 w-3.5" />
							{t("general.planApproveExecute")}
						</button>
						<button
							type="button"
							className="gui-goal-btn"
							disabled={busy !== null}
							title={t("general.planApproveKeepHint")}
							onClick={() => run("approve")}
						>
							<Icon name="pushpin" className="h-3.5 w-3.5" />
							{t("general.planApproveKeep")}
						</button>
						<button
							type="button"
							className="gui-goal-btn"
							disabled={busy !== null}
							title={t("general.planApproveCompactHint")}
							onClick={() => run("approve", { compact: true })}
						>
							<Icon name="stack" className="h-3.5 w-3.5" />
							{t("general.planApproveCompact")}
						</button>
						<button type="button" className="gui-goal-btn" disabled={busy !== null} onClick={() => run("exit")}>
							<Icon name="close" className="h-3.5 w-3.5" />
							{t("general.planExit")}
						</button>
					</div>
					<div className="gui-plan-refine">
						<textarea
							ref={refineRef}
							value={refineText}
							placeholder={t("general.planRefinePlaceholder")}
							rows={2}
							onChange={e => setRefineText(e.target.value)}
							onKeyDown={e => {
								if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && refineText.trim()) {
									run("refine", { feedback: refineText });
								}
							}}
						/>
						<button
							type="button"
							className="gui-goal-btn"
							disabled={busy !== null || !refineText.trim()}
							onClick={() => run("refine", { feedback: refineText })}
						>
							<Icon name="refresh" className="h-3.5 w-3.5" />
							{t("general.planRefine")}
						</button>
					</div>
				</div>
			) : error ? (
				<div className="gui-goal-error">{error}</div>
			) : (
				<div className="gui-quota-note">
					{plan?.enabled ? t("general.planNotWrittenYet") : t("general.planModeOff")}
				</div>
			)}
		</div>
	);
}
