import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import type { KeyboardEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import {
	CREDENTIAL_CARD_SETTLED_LINGER_MS,
	CREDENTIAL_CARD_STYLE,
	credentialOriginHost,
} from "./credential-card-shared";

/**
 * Per-use confirmation contract (W508): the daemon pushes a credential-use
 * request before filling a saved payment card or contact into the managed
 * browser, and the card answers with a single allow / deny for this use only.
 * There is deliberately no "always allow" choice and no Enter-to-submit: each
 * card fill or contact fill asks again.
 */
export interface CredentialUseRequest {
	requestId: string;
	kind: "card" | "contact";
	/** The saved entry's name, e.g. VISA_PERSONAL / HOME_ADDRESS. */
	name: string;
	/** The page origin the values would be typed into (https://host[:port]). */
	origin: string;
	/** Non-sensitive summary: "Visa •••• 4242 · 12/2028" or "联系人 · 李雷". */
	summary: string;
	/** Labels of the fields that will be typed (never their values). */
	fields: string[];
}

export type CredentialUseDecision = "allow" | "deny";

/**
 * Confirmation card for one card or contact fill, in the credential-card
 * family: a 36px tile (wallet-like glyph for a card, person glyph for a
 * contact), a 15.5px question title, the origin host on its mono identity
 * line, the entry name as a small mono pill and the supplied summary, then a
 * "Will fill in:" label list and one lock note. Quiet "Not now" and the only
 * primary "Allow this use" are the two answers.
 *
 * While an answer is in flight both buttons are disabled and the chosen one
 * reads "Working…"; a failure keeps the whole card with the daemon error in
 * role="alert" so it can be retried. Allow or deny collapses the card into a
 * 42px role="status" line that lingers briefly before onSettled. Escape
 * inside the card declines (never while busy); Enter is not bound to any
 * decision.
 */
export function CredentialUseCard({
	request,
	onAnswer,
	onSettled,
}: {
	request: CredentialUseRequest;
	/** Resolves after the daemon accepts the decision; rejects with an Error
	 *  whose message is shown verbatim. */
	onAnswer(decision: CredentialUseDecision): Promise<void>;
	/** Called after the settled line has lingered for this request. */
	onSettled?(requestId: string): void;
}): ReactNode {
	const [busy, setBusy] = useState<CredentialUseDecision | null>(null);
	const [error, setError] = useState("");
	const [settled, setSettled] = useState<CredentialUseDecision | null>(null);
	const busyRef = useRef(false);
	const onSettledRef = useRef(onSettled);
	onSettledRef.current = onSettled;

	// A fresh request starts clean — never carry a decision or error over.
	useEffect(() => {
		busyRef.current = false;
		setBusy(null);
		setError("");
		setSettled(null);
	}, [request.requestId]);

	// The settled line shows briefly before the host is told to clear it.
	useEffect(() => {
		if (!settled) return;
		const timer = window.setTimeout(
			() => onSettledRef.current?.(request.requestId),
			CREDENTIAL_CARD_SETTLED_LINGER_MS,
		);
		return () => window.clearTimeout(timer);
	}, [settled, request.requestId]);

	const decide = async (decision: CredentialUseDecision): Promise<void> => {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy(decision);
		setError("");
		try {
			await onAnswer(decision);
			setSettled(decision);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			busyRef.current = false;
			setBusy(null);
		}
	};

	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
		// Escape declines only from focus inside this card and never while an
		// answer is already on its way. Enter is deliberately unbound.
		if (e.key !== "Escape" || busyRef.current) return;
		e.preventDefault();
		e.stopPropagation();
		void decide("deny");
	};

	if (settled) {
		const allowed = settled === "allow";
		return (
			<div className="gui-approval-wrap gui-cred-wrap">
				<div
					className="gui-ask-card gui-liquid-glass gui-ask-card--entered gui-cred-card gui-cred-card--settled"
					style={CREDENTIAL_CARD_STYLE}
					role="status"
					aria-live="polite"
				>
					<span className="gui-cred-status-icon" aria-hidden="true">
						<Icon name={allowed ? "check" : "close"} className="h-3.5 w-3.5" />
					</span>
					<span className="gui-cred-status-text">
						{allowed ? t("tools.credUseAllowedLine") : t("tools.credUseDeniedLine")}
					</span>
				</div>
			</div>
		);
	}

	const isCard = request.kind === "card";
	const title = t(isCard ? "tools.credUseCardTitle" : "tools.credUseContactTitle");
	const host = credentialOriginHost(request.origin);
	const fieldsText = request.fields
		.map(label => label.trim())
		.filter(Boolean)
		.join(" · ");

	return (
		<div className="gui-approval-wrap gui-cred-wrap">
			<div
				className="gui-ask-card gui-liquid-glass gui-ask-card--entered gui-cred-card gui-cred-card--use"
				style={CREDENTIAL_CARD_STYLE}
				role="group"
				aria-label={title}
				aria-busy={busy !== null || undefined}
				onKeyDown={onKeyDown}
			>
				<div className="gui-cred-head">
					<span className="gui-cred-tile" aria-hidden="true">
						<Icon name={isCard ? "briefcase" : "user"} className="h-4 w-4" />
					</span>
					<span className="gui-cred-heading">
						<span className="gui-cred-title">{title}</span>
						{host ? <span className="gui-cred-identity">{host}</span> : null}
					</span>
				</div>
				<div className="gui-cred-body">
					<div className="gui-cred-use-entry">
						<span className="gui-cred-use-name">{request.name}</span>
						<p className="gui-cred-use-summary">{request.summary}</p>
					</div>
					{fieldsText ? (
						<p className="gui-cred-use-fields">
							<span className="gui-cred-use-fields-label">{t("tools.credUseFieldsLabel")}</span>
							<span>{fieldsText}</span>
						</p>
					) : null}
					{error ? (
						<p className="gui-error gui-cred-error" role="alert">
							{error}
						</p>
					) : null}
					<p className="gui-cred-note">
						<Icon name="lock" className="h-3 w-3 flex-none" aria-hidden="true" />
						<span>{t(isCard ? "tools.credUseNote" : "tools.credUseNoteContact")}</span>
					</p>
					<div className="gui-cred-actions">
						<button
							type="button"
							className="gui-btn gui-btn-quiet gui-cred-cancel gui-cred-skip"
							disabled={busy !== null}
							onClick={() => void decide("deny")}
						>
							{busy === "deny" ? t("tools.credUseWorking") : t("tools.credUseDeny")}
						</button>
						<button
							type="button"
							className="gui-btn gui-btn-primary"
							disabled={busy !== null}
							onClick={() => void decide("allow")}
						>
							{busy === "allow" ? t("tools.credUseWorking") : t("tools.credUseAllow")}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
