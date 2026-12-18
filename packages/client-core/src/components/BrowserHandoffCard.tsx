import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import {
	CREDENTIAL_CARD_SETTLED_LINGER_MS,
	CREDENTIAL_CARD_STYLE,
	credentialOriginHost,
} from "./credential-card-shared";

/**
 * Browser handoff contract (W505): the daemon pushes `browser-handoff`, the
 * card first asks the reader to take the managed browser over, then lets them
 * hand control back ("done") or skip the step ("decline"). Taking over is a
 * real action of the host (`onTakeOver`); this card only reflects its outcome.
 */
export interface BrowserHandoffRequest {
	requestId: string;
	reason: string;
	origin?: string;
	botId?: string;
}

export type BrowserHandoffDecision = "done" | "decline";

/**
 * Browser handoff card in the credential-card family. Three visual states:
 * - 待接管: tile + origin host + the agent's reason, with quiet Skip and one
 *   primary "Take over" button. A failed onTakeOver keeps this state, shows
 *   the error in role="alert" and lets the reader retry.
 * - 已接管: title and state chip switch, one instruction names the browser
 *   panel, and the actions become quiet "Skip this time" and primary
 *   "Done, hand back".
 * - settled: one compact status line, lingering briefly before onSettled.
 */
export function BrowserHandoffCard({
	request,
	onTakeOver,
	onAnswer,
	onSettled,
}: {
	request: BrowserHandoffRequest;
	/** Hands the managed tab to the reader and opens the browser panel. */
	onTakeOver(): Promise<void>;
	/** Resolves after the daemon accepts the decision; rejects with an Error
	 *  whose message is shown verbatim. */
	onAnswer(decision: BrowserHandoffDecision): Promise<void>;
	/** Called after the settled line has lingered. */
	onSettled?(requestId: string): void;
}): ReactNode {
	const [phase, setPhase] = useState<"pending" | "takenOver" | "settled">("pending");
	const [busy, setBusy] = useState<"takeover" | "done" | "decline" | null>(null);
	const [error, setError] = useState("");
	const [decision, setDecision] = useState<BrowserHandoffDecision | null>(null);
	const busyRef = useRef(false);
	const onSettledRef = useRef(onSettled);
	onSettledRef.current = onSettled;

	// A fresh request always begins waiting for the reader to take over.
	useEffect(() => {
		busyRef.current = false;
		setPhase("pending");
		setBusy(null);
		setError("");
		setDecision(null);
	}, [request.requestId]);

	// The settled line shows briefly before the host is told to clear it.
	useEffect(() => {
		if (phase !== "settled") return;
		const timer = window.setTimeout(
			() => onSettledRef.current?.(request.requestId),
			CREDENTIAL_CARD_SETTLED_LINGER_MS,
		);
		return () => window.clearTimeout(timer);
	}, [phase, request.requestId]);

	const takeOver = async (): Promise<void> => {
		if (busyRef.current || phase !== "pending") return;
		busyRef.current = true;
		setBusy("takeover");
		setError("");
		try {
			await onTakeOver();
			setPhase("takenOver");
		} catch (err) {
			// Stay in the pending state so the primary action can be retried.
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			busyRef.current = false;
			setBusy(null);
		}
	};

	const decide = async (next: BrowserHandoffDecision): Promise<void> => {
		if (busyRef.current || phase === "settled") return;
		busyRef.current = true;
		setBusy(next);
		setError("");
		try {
			await onAnswer(next);
			setDecision(next);
			setPhase("settled");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			busyRef.current = false;
			setBusy(null);
		}
	};

	if (phase === "settled" && decision) {
		return (
			<div className="gui-approval-wrap gui-cred-wrap">
				<div
					className="gui-ask-card gui-liquid-glass gui-ask-card--entered gui-cred-card gui-cred-card--settled"
					style={CREDENTIAL_CARD_STYLE}
					role="status"
					aria-live="polite"
				>
					<span className="gui-cred-status-icon" aria-hidden="true">
						<Icon name="check" className="h-3.5 w-3.5" />
					</span>
					<span className="gui-cred-status-text">
						{decision === "done" ? t("tools.handoffSettledDone") : t("tools.handoffSettledSkip")}
					</span>
				</div>
			</div>
		);
	}

	const takenOver = phase === "takenOver";
	const host = credentialOriginHost(request.origin);
	const title = takenOver ? t("tools.handoffTakenTitle") : t("tools.handoffTitle");

	return (
		<div className="gui-approval-wrap gui-cred-wrap">
			<div
				className="gui-ask-card gui-liquid-glass gui-ask-card--entered gui-cred-card gui-cred-card--handoff"
				style={CREDENTIAL_CARD_STYLE}
				role="group"
				aria-label={title}
				aria-busy={busy !== null || undefined}
			>
				<div className="gui-cred-head">
					<span className="gui-cred-tile" aria-hidden="true">
						<Icon name="window" className="h-4 w-4" />
					</span>
					<span className="gui-cred-heading">
						<span className="gui-cred-title">{title}</span>
						{host ? <span className="gui-cred-identity">{host}</span> : null}
					</span>
					<span className={`gui-cred-chip${takenOver ? " gui-cred-chip--active" : ""}`} aria-live="polite">
						{takenOver ? t("tools.handoffStateTaken") : t("tools.handoffStateWaiting")}
					</span>
				</div>
				<div className="gui-cred-body">
					<p className="gui-cred-purpose">{request.reason}</p>
					{takenOver ? (
						<p className="gui-cred-instruction" role="note">
							<Icon name="cursor" className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
							<span>{t("tools.handoffTakenNote")}</span>
						</p>
					) : null}
					{error ? (
						<p className="gui-error gui-cred-error" role="alert">
							{error}
						</p>
					) : null}
					<p className="gui-cred-note">
						<Icon name="lock" className="h-3 w-3 flex-none" aria-hidden="true" />
						<span>{takenOver ? t("tools.handoffReturnNote") : t("tools.handoffPendingNote")}</span>
					</p>
					<div className="gui-cred-actions">
						<button
							type="button"
							className="gui-btn gui-btn-quiet gui-cred-cancel gui-cred-skip"
							disabled={busy !== null}
							onClick={() => void decide("decline")}
						>
							{busy === "decline"
								? t("tools.handoffDeclining")
								: takenOver
									? t("tools.handoffSkipThis")
									: t("tools.handoffSkip")}
						</button>
						{takenOver ? (
							<button
								type="button"
								className="gui-btn gui-btn-primary"
								disabled={busy !== null}
								onClick={() => void decide("done")}
							>
								{busy === "done" ? t("tools.handoffReturning") : t("tools.handoffDone")}
							</button>
						) : (
							<button
								type="button"
								className="gui-btn gui-btn-primary"
								disabled={busy !== null}
								onClick={() => void takeOver()}
							>
								{busy === "takeover" ? t("tools.handoffTakingOver") : t("tools.handoffTakeOver")}
							</button>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
