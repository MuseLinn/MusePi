import { playStampThud, t } from "@musepi/client-core";
import { FoldHead } from "@musepi/client-core/src/components/DockFold";
import { HoldConfirmButton } from "@musepi/client-core/src/components/shell/HoldConfirmButton";
import type { ApprovalRunOrigin } from "@musepi/client-core/src/lib/approval-request";
import { isHighRiskApproval } from "@musepi/client-core/src/lib/approval-risk";
import { haptic } from "@musepi/client-core/src/lib/haptic";
import { sfxFor } from "@musepi/client-core/src/lib/sfx";
import { Clock, ShieldAlert } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";

/**
 * The approval prompt, split into what it actually carries.
 *
 * `formatApprovalPrompt` emits labelled lines in the daemon's interface
 * language, so the labels are read through `t()` rather than matched as English
 * text: a translated prompt would otherwise fall through to the raw block. The
 * tool name is the card's heading and never appears here; the rest is a reason,
 * an optional origin, and the tool's own detail lines (`Command:`, `File:`, …),
 * which stay verbatim because their label says what the value is.
 */
interface ApprovalDetail {
	/** Why the agent is asking, as a sentence. */
	reason?: string;
	/** Where the tool comes from, when it is not this host ("MCP server tool"). */
	origin?: string;
	/** The tool's own labelled detail lines, kept verbatim in a monospace well. */
	details?: string;
}

function splitPrompt(prompt: string | undefined): ApprovalDetail {
	if (!prompt) return {};
	const lines = prompt
		.split("\n")
		.slice(1)
		.filter(line => line.trim().length > 0);
	const reasonLabel = t("Reason");
	// The origin line is a whole localized sentence, not a `label: value` pair.
	const originLine = t("Origin: MCP server tool");
	let reason: string | undefined;
	let origin: string | undefined;
	const details: string[] = [];
	for (const line of lines) {
		if (line.startsWith(`${reasonLabel}: `)) {
			reason = line.slice(reasonLabel.length + 2);
			continue;
		}
		if (line === originLine) {
			origin = line;
			continue;
		}
		details.push(line);
	}
	return {
		...(reason ? { reason } : {}),
		...(origin ? { origin } : {}),
		...(details.length > 0 ? { details: details.join("\n") } : {}),
	};
}

/**
 * Inline approval card — an L2 float (docs/gui/design.md). It is an alert: the
 * only surface where one click widens what the agent may do, so it carries the
 * glass material, not a painted tint of its own.
 *
 * Reading order is the decision order: what is being asked (identity), why and
 * what it would run (evidence), then the actions. Anything decorative — a
 * second title, a repeated tool name — is dropped rather than stacked.
 *
 * It belongs to the ask-card family: same shell and header row, so the dock's
 * waiting cards read as one set. It can fold to its header like the ask card —
 * several approvals can wait at once, and only the one being answered needs to
 * stay open.
 */

/** The ask-card shell's dock inset would narrow the alert; it spans the dock
 *  column like the secret card it sits beside. */
const CARD_STYLE: CSSProperties = { width: "100%", maxWidth: 460, marginLeft: 0 };

const URGENT_EXPIRY_MS = 5 * 60_000;

function formatCountdown(remainingMs: number): string {
	const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (minutes > 0) {
		return t("voiceCall.durationMinSec", { m: minutes, s: String(seconds).padStart(2, "0") });
	}
	return t("voiceCall.durationSec", { s: seconds });
}

function runOriginLabel(origin: ApprovalRunOrigin | undefined): string | null {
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

export function ApprovalCard({
	requestId,
	tool,
	prompt,
	onDecide,
	onAllowForSession,
	onAlwaysAllow,
	alwaysAllow,
	review,
	runOrigin,
	expiresAt,
	onceOnly = false,
	collapsed = false,
	onToggleCollapsed,
	badge,
	embedded = false,
}: {
	requestId: string;
	tool: string;
	/** Full approval prompt body (Allow tool / Reason / command+args). */
	prompt?: string;
	onDecide(requestId: string, approved: boolean, note?: string): void;
	/** Approve now and stop asking about this tool for the rest of the session.
	 *  Omitted when the caller cannot scope an allowance to a session. */
	onAllowForSession?(requestId: string, tool: string, note?: string): void;
	/** Approve now and persist a folder grant for future sessions (#W360
	 *  item 1). Rendered only when the request carries an alwaysAllow offer
	 *  AND the caller can persist it. */
	onAlwaysAllow?(requestId: string): void;
	/** The daemon's folder-grant offer for this request, when one applies. */
	alwaysAllow?: { dirs: string[]; scope: "bot" | "group"; roomId?: string };
	/** Optional automatic-review diagnostic displayed when review escalated or suggested rejection. */
	review?: {
		decision: "manual" | "reject";
		reasonCode: string;
		reason: string;
		riskLevel?: "low" | "medium" | "high" | "critical" | null;
		model?: string;
	};
	/** Run origin that triggered this approval (interactive vs unattended). */
	runOrigin?: ApprovalRunOrigin;
	/** Epoch ms when an unattended approval automatically expires. */
	expiresAt?: number;
	/** Safety ceiling: hides session/always-allow actions and requires one-time approval. */
	onceOnly?: boolean;
	/** Fold the body behind the one-line header. Pending cards start open. */
	collapsed?: boolean;
	/** Present when the header is clickable to fold/unfold. */
	onToggleCollapsed?(): void;
	/** Optional queue marker ("2 / 3") shown beside the title. */
	badge?: string;
	/** Embedded inside an Agent Island pod: omit outer card frame and duplicate "Approval required" heading. */
	embedded?: boolean;
}): ReactNode {
	// Notify once per pending card (browser blocks audio before a gesture).
	// requestId is the per-card identity — the effect must re-run when the
	// card swaps even though the body doesn't read it.
	useEffect(() => {
		sfxFor("approval");
	}, [requestId]);
	// Note is per-card: a fresh approval starts with an empty field.
	const [note, setNote] = useState("");
	const [detailsOpen, setDetailsOpen] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (expiresAt === undefined) return;
		setNow(Date.now());
		const timer = setInterval(() => {
			setNow(Date.now());
		}, 1000);
		return () => clearInterval(timer);
	}, [expiresAt, requestId]);
	const remainingMs = expiresAt !== undefined ? Math.max(0, expiresAt - now) : null;
	const countdownLabel =
		remainingMs === null
			? null
			: remainingMs === 0
				? t("settings.approvalExpired")
				: t("settings.approvalExpiresIn", { time: formatCountdown(remainingMs) });
	const unattendedOriginText = runOriginLabel(runOrigin);
	const { reason, origin, details } = splitPrompt(prompt);
	const decide = (approved: boolean, target?: HTMLElement | null): void => {
		if (target) {
			playStampThud(target, {
				color: approved ? "var(--success, #22c55e)" : "var(--danger, #ef4444)",
				durationMs: 280,
			});
		}
		sfxFor(approved ? "approval-ok" : "approval-deny");
		haptic(approved ? 1 : 2);
		onDecide(requestId, approved, note);
	};
	const body = collapsed ? null : (
		<>
			{review ? (
				<div
					className="gui-approval-review"
					role="status"
					data-review-decision={review.decision}
					data-review-risk={review.riskLevel ?? undefined}
				>
					<div className="gui-approval-review-head">
						{review.decision === "reject" ? (
							<span className="gui-approval-review-badge gui-approval-review-badge--deny">
								{t("settings.approvalReviewSuggestedDeny")}
							</span>
						) : null}
						{review.riskLevel === "low" ? (
							<span className="gui-approval-review-badge">{t("settings.approvalRiskLow")}</span>
						) : review.riskLevel === "medium" ? (
							<span className="gui-approval-review-badge">{t("settings.approvalRiskMedium")}</span>
						) : review.riskLevel === "high" ? (
							<span className="gui-approval-review-badge gui-approval-review-badge--warn">
								{t("settings.approvalRiskHigh")}
							</span>
						) : review.riskLevel === "critical" ? (
							<span className="gui-approval-review-badge gui-approval-review-badge--deny">
								{t("settings.approvalRiskCritical")}
							</span>
						) : null}
						{review.model ? <span className="gui-approval-review-model">{review.model}</span> : null}
					</div>
					{review.reason ? <p className="gui-approval-review-reason">{review.reason}</p> : null}
				</div>
			) : null}
			{reason && <p className="gui-approval-reason">{reason}</p>}
			{details ? (
				<>
					<pre className={`gui-approval-prompt${detailsOpen ? " gui-approval-prompt--open" : ""}`}>{details}</pre>
					{details.split("\n").length > 4 || details.length > 180 ? (
						<button
							type="button"
							className="gui-approval-expand"
							aria-expanded={detailsOpen}
							onClick={() => setDetailsOpen(open => !open)}
						>
							{detailsOpen ? t("tools.approvalHideFullCommand") : t("tools.approvalShowFullCommand")}
						</button>
					) : null}
				</>
			) : null}
			<textarea
				className="gui-approval-note"
				value={note}
				rows={1}
				placeholder={t("general.addNote")}
				onChange={e => setNote(e.target.value)}
				onKeyDown={e => {
					if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
						e.preventDefault();
						decide(
							true,
							e.currentTarget.closest(".gui-approval-card, .gui-approval-card--embedded") as HTMLElement | null,
						);
					}
				}}
				spellCheck={false}
			/>
			{onceOnly ? (
				<p className="gui-approval-once-only" data-approval-once-only="">
					{t("settings.approvalOnceOnlyNotice")}
				</p>
			) : null}
			<div className="gui-approval-actions">
				<HoldConfirmButton
					requireHold={isHighRiskApproval({ review })}
					className="gui-btn gui-btn-approve"
					label={isHighRiskApproval({ review }) ? t("tools.approvalHoldHint") : t("settings.approve")}
					onConfirm={() => decide(true)}
				/>
				{!onceOnly && onAllowForSession ? (
					// A quieter control than Approve: it is the same decision
					// extended in time, not a bigger one, and its scope is what
					// the title says — this session, this tool.
					<button
						type="button"
						className="gui-btn gui-btn-quiet"
						title={t("settings.approveForSessionHint")}
						onClick={e => {
							playStampThud(e.currentTarget, { color: "var(--success, #22c55e)", durationMs: 280 });
							sfxFor("approval-ok");
							haptic(1);
							onAllowForSession(requestId, tool, note);
						}}
					>
						{t("settings.approveForSession")}
					</button>
				) : null}
				{!onceOnly && onAlwaysAllow && alwaysAllow ? (
					// Persistent extension of Approve, folder-scoped: the title
					// names the folders so the widening is never implicit.
					<button
						type="button"
						className="gui-btn gui-btn-quiet"
						title={`${t("settings.approveAlwaysHint")}: ${alwaysAllow.dirs.join(", ")}`}
						onClick={e => {
							playStampThud(e.currentTarget, { color: "var(--success, #22c55e)", durationMs: 280 });
							sfxFor("approval-ok");
							haptic(1);
							onAlwaysAllow(requestId);
						}}
					>
						{t("settings.approveAlways")}
					</button>
				) : null}
				<button type="button" className="gui-btn gui-btn-stop" onClick={e => decide(false, e.currentTarget)}>
					{t("settings.deny")}
				</button>
			</div>
		</>
	);
	const countdownPill = countdownLabel ? (
		<span
			className="gui-approval-countdown"
			data-approval-countdown=""
			data-urgent={remainingMs !== null && remainingMs <= URGENT_EXPIRY_MS ? "true" : undefined}
		>
			<Clock size={11} aria-hidden />
			<span>{countdownLabel}</span>
		</span>
	) : null;
	if (embedded) {
		return (
			<div className="gui-approval-card--embedded" role="alert">
				<div className="gui-approval-embedded-head">
					<span className="gui-approval-tool">{tool}</span>
					{unattendedOriginText && (
						<span className="gui-approval-origin" data-approval-origin={runOrigin}>
							{unattendedOriginText}
						</span>
					)}
					{origin && <span className="gui-approval-origin">{origin}</span>}
					{countdownPill}
					{badge && <span className="gui-approval-origin">{badge}</span>}
				</div>
				{body}
			</div>
		);
	}
	return (
		<div className="gui-approval-wrap">
			<div
				className="gui-ask-card gui-liquid-glass gui-ask-card--entered gui-approval-card"
				style={CARD_STYLE}
				role="alert"
			>
				<FoldHead
					collapsed={collapsed}
					onToggleCollapsed={onToggleCollapsed}
					badge={badge}
					leading={<ShieldAlert size={14} className="gui-approval-icon" aria-hidden />}
				>
					<span className="gui-approval-id">
						<span className="gui-approval-title">{t("settings.approvalRequired")}</span>
						<span className="gui-approval-tool">{tool}</span>
						{unattendedOriginText && (
							<span className="gui-approval-origin" data-approval-origin={runOrigin}>
								{unattendedOriginText}
							</span>
						)}
						{origin && <span className="gui-approval-origin">{origin}</span>}
						{countdownPill}
					</span>
				</FoldHead>
				{body}
			</div>
		</div>
	);
}
