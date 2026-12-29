/**
 * Tool-approval card for the host view — renders a pending
 * `approval-request` with the action's prompt and approve/deny buttons. The
 * collab peer never sees approvals (host-side only), so this lives in the
 * host-mode render path.
 */
import type { ReactNode } from "react";
import { t } from "../../i18n/index.js";
import { isHighRiskApproval } from "../../lib/approval-risk";
import { type SessionClient, usePeerSelector } from "../../lib/use-peer";
import { HoldConfirmButton } from "./HoldConfirmButton";

/** Renders the pending approval card, or null when none. */
export function ApprovalCard({ client }: { client: SessionClient }): ReactNode {
	const approval = usePeerSelector(client, s => s.approvalRequest);
	if (!approval) return null;
	const highRisk = isHighRiskApproval(approval);

	return (
		<div
			className="sh-approval"
			role="alertdialog"
			aria-label={t("shell.approvalNeeded")}
			data-risk-high={highRisk ? "true" : undefined}
		>
			<div className="sh-approval-title">{t("shell.approvalNeeded")}</div>
			<div className="sh-approval-tool">{approval.tool}</div>
			{approval.review ? (
				<div
					className="sh-approval-review"
					role="status"
					data-review-decision={approval.review.decision}
					data-review-risk={approval.review.riskLevel ?? undefined}
					style={{
						borderLeft: `2px solid ${approval.review.decision === "reject" ? "var(--color-danger, #c44)" : "var(--color-text-faint)"}`,
						paddingLeft: 8,
						margin: "4px 0 6px",
						fontSize: 12,
						opacity: 0.92,
					}}
				>
					{[
						approval.review.decision === "reject" ? t("settings.approvalReviewSuggestedDeny") : null,
						approval.review.model,
						approval.review.riskLevel === "low"
							? t("settings.approvalRiskLow")
							: approval.review.riskLevel === "medium"
								? t("settings.approvalRiskMedium")
								: approval.review.riskLevel === "high"
									? t("settings.approvalRiskHigh")
									: approval.review.riskLevel === "critical"
										? t("settings.approvalRiskCritical")
										: null,
						approval.review.reason,
					]
						.filter(Boolean)
						.join(" · ")}
				</div>
			) : null}
			{approval.prompt && <pre className="sh-approval-prompt">{approval.prompt}</pre>}
			<div className="sh-approval-actions">
				<button
					type="button"
					className="sh-btn sh-btn-deny"
					onClick={() => client.respondApproval(approval.requestId, false)}
				>
					{t("shell.denyTool")}
				</button>
				<HoldConfirmButton
					requireHold={highRisk}
					className="sh-btn sh-btn-approve"
					label={t("shell.approveTool")}
					onConfirm={() => client.respondApproval(approval.requestId, true)}
				/>
			</div>
			{/* Design doc §B2: while the card blocks the run it owns the wait
			 * feedback — a thin accent shuttle replaces the (now hidden)
			 * chat-level working pill, so "waiting on you" reads once. */}
			<div className="sh-approval-wait" aria-hidden="true">
				<span className="sh-approval-wait-label">{t("shell.waitingYourDecision")}</span>
				<span className="sh-approval-wait-track">
					<span className="sh-approval-wait-bar" />
				</span>
			</div>
		</div>
	);
}
