/**
 * Tool-approval card for the mobile/peer shell — renders the pending approval
 * queue with risk-graded hold-to-confirm for high-risk actions, scoped allow
 * buttons (once / session / always), deny with optional note, expiry countdown,
 * runOrigin badge, onceOnly indicator, and a queue pager (`1/N`).
 */
import { ChevronLeft, ChevronRight, Clock, ShieldAlert } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { t } from "../../i18n/index.js";
import { isHighRiskApproval } from "../../lib/approval-risk";
import type { ExtendedApprovalRequest, SessionClient } from "../../lib/client";
import { usePeerSelector } from "../../lib/use-peer";
import { HoldConfirmButton } from "./HoldConfirmButton";

function formatExpiryCountdown(remainingMs: number): string {
	const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (minutes > 0) {
		return t("voiceCall.durationMinSec", { m: minutes, s: String(seconds).padStart(2, "0") });
	}
	return t("voiceCall.durationSec", { s: seconds });
}

function originLabel(origin: ExtendedApprovalRequest["origin"]): string | null {
	switch (origin) {
		case "routine":
			return t("settings.approvalOriginRoutine");
		case "webhook":
			return t("settings.approvalOriginWebhook");
		case "delegation":
			return t("settings.approvalOriginDelegation");
		case "channel":
			return t("settings.approvalOriginChannel");
		default:
			return null;
	}
}

/** Renders the pending approval queue card, or null when none. */
export function ApprovalCard({ client }: { client: SessionClient }): ReactNode {
	const queue = usePeerSelector(client, s => s.approvals);
	const single = usePeerSelector(client, s => s.approvalRequest);
	const items: readonly ExtendedApprovalRequest[] =
		queue && queue.length > 0 ? queue : single ? [single as ExtendedApprovalRequest] : [];

	const [queueIndex, setQueueIndex] = useState(0);
	const [denyNote, setDenyNote] = useState("");
	const [showNote, setShowNote] = useState(false);
	const [now, setNow] = useState(() => Date.now());

	const safeIndex = items.length > 0 ? Math.min(queueIndex, items.length - 1) : 0;
	const approval = items[safeIndex] ?? null;
	const approvalId = approval?.requestId ?? null;
	const expiresAt = approval?.expiresAt;

	useEffect(() => {
		setDenyNote("");
		setShowNote(false);
	}, [approvalId]);

	useEffect(() => {
		if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [expiresAt]);

	if (!approval) return null;
	const highRisk = isHighRiskApproval(approval);
	const onceOnly = approval.onceOnly === true;
	const canSessionAllow = !onceOnly;
	const canAlwaysAllow = !onceOnly && Boolean(approval.alwaysAllow);
	const runOriginBadge = originLabel(approval.origin);
	const remainingMs = typeof expiresAt === "number" ? expiresAt - now : null;
	const expired = remainingMs !== null && remainingMs <= 0;
	const trimmedNote = denyNote.trim();

	return (
		<div
			className="sh-approval"
			role="alertdialog"
			aria-label={t("shell.approvalNeeded")}
			data-risk-high={highRisk ? "true" : undefined}
			data-once-only={onceOnly ? "true" : undefined}
			data-request-id={approval.requestId}
		>
			<div
				className="sh-approval-head"
				style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
			>
				<div
					className="sh-approval-title"
					style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}
				>
					<span>{t("shell.approvalNeeded")}</span>
					{runOriginBadge ? (
						<span className="sh-approval-origin" data-approval-origin={approval.origin}>
							{runOriginBadge}
						</span>
					) : null}
					{remainingMs !== null ? (
						<span
							className="sh-approval-expiry"
							data-approval-expired={expired ? "true" : undefined}
							style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 11, opacity: 0.85 }}
						>
							<Clock size={11} aria-hidden />
							<span>
								{expired
									? t("settings.approvalExpired")
									: t("settings.approvalExpiresIn", { time: formatExpiryCountdown(remainingMs) })}
							</span>
						</span>
					) : null}
				</div>
				{items.length > 1 ? (
					<div
						className="sh-approval-pager"
						data-approval-pager=""
						style={{ display: "inline-flex", alignItems: "center", gap: 2, flexShrink: 0 }}
					>
						<button
							type="button"
							className="sh-btn-icon"
							style={{ minWidth: 32, minHeight: 32 }}
							disabled={safeIndex <= 0}
							aria-label={t("tools.approvalQueuePrev")}
							onClick={() => setQueueIndex(i => Math.max(0, i - 1))}
						>
							<ChevronLeft size={14} aria-hidden />
						</button>
						<span style={{ fontSize: 11, fontVariantNumeric: "tabular-nums" }}>
							{t("tools.approvalQueuePos", { index: safeIndex + 1, total: items.length })}
						</span>
						<button
							type="button"
							className="sh-btn-icon"
							style={{ minWidth: 32, minHeight: 32 }}
							disabled={safeIndex >= items.length - 1}
							aria-label={t("tools.approvalQueueNext")}
							onClick={() => setQueueIndex(i => Math.min(items.length - 1, i + 1))}
						>
							<ChevronRight size={14} aria-hidden />
						</button>
					</div>
				) : null}
			</div>
			<div className="sh-approval-tool">{approval.tool}</div>
			{onceOnly ? (
				<div
					className="sh-approval-once-only"
					role="note"
					style={{
						display: "flex",
						alignItems: "center",
						gap: 6,
						fontSize: 11.5,
						opacity: 0.9,
						margin: "2px 0 4px",
					}}
				>
					<ShieldAlert size={13} aria-hidden />
					<span>{t("settings.approvalOnceOnlyNotice")}</span>
				</div>
			) : null}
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
			{showNote ? (
				<div style={{ margin: "6px 0" }}>
					<input
						type="text"
						className="sh-input"
						data-approval-deny-note=""
						value={denyNote}
						placeholder={t("general.addNote")}
						aria-label={t("general.addNote")}
						onChange={event => setDenyNote(event.target.value)}
						onKeyDown={event => {
							if (event.key === "Enter") {
								client.respondApproval(
									approval.requestId,
									false,
									trimmedNote ? { note: trimmedNote } : undefined,
								);
							} else if (event.key === "Escape") {
								setShowNote(false);
								setDenyNote("");
							}
						}}
						style={{ width: "100%", fontSize: 14 }}
					/>
				</div>
			) : null}
			<div className="sh-approval-actions" style={{ flexWrap: "wrap" }}>
				<button
					type="button"
					className="sh-btn sh-btn-deny"
					data-approval-action="deny"
					onClick={() => {
						if (showNote || trimmedNote) {
							client.respondApproval(approval.requestId, false, trimmedNote ? { note: trimmedNote } : undefined);
						} else {
							client.respondApproval(approval.requestId, false);
						}
					}}
				>
					{showNote && trimmedNote ? t("tools.approvalDenyWithNote") : t("shell.denyTool")}
				</button>
				{!showNote ? (
					<button
						type="button"
						className="sh-btn"
						data-approval-action="deny-note-toggle"
						onClick={() => setShowNote(true)}
					>
						{t("tools.approvalDenyWithNote")}
					</button>
				) : null}
				{canSessionAllow ? (
					<button
						type="button"
						className="sh-btn"
						data-approval-action="allow-session"
						title={t("settings.approveForSessionHint")}
						onClick={() => client.respondApproval(approval.requestId, true, { scope: "session" })}
					>
						{t("settings.approveForSession")}
					</button>
				) : null}
				{canAlwaysAllow ? (
					<button
						type="button"
						className="sh-btn"
						data-approval-action="allow-always"
						title={t("settings.approveAlwaysHint")}
						onClick={() => client.respondApproval(approval.requestId, true, { scope: "always" })}
					>
						{t("settings.approveAlways")}
					</button>
				) : null}
				<HoldConfirmButton
					requireHold={highRisk}
					className="sh-btn sh-btn-approve"
					label={highRisk ? t("tools.approvalHoldHint") : t("settings.allowOnce")}
					onConfirm={() => client.respondApproval(approval.requestId, true, { scope: "once" })}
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
