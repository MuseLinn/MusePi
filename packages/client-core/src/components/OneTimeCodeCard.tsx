import { t } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";
import type { KeyboardEvent, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";
import {
	CREDENTIAL_CARD_SETTLED_LINGER_MS,
	CREDENTIAL_CARD_STYLE,
	credentialOriginHost,
	isValidOneTimeCode,
	normalizeOneTimeCode,
} from "./credential-card-shared";

/**
 * One-time code request contract (W505): the daemon pushes `code-request`,
 * the card answers with `code.answer` ({ action: "save", value } | cancel).
 * The code is short-lived and one-way: it exists only in the input until the
 * answer is sent, is never echoed into the transcript, and the settled line
 * deliberately says the code was received — not that it was filled in.
 */
export interface OneTimeCodeRequest {
	requestId: string;
	purpose: string;
	origin: string;
}

export type OneTimeCodeAnswer = { action: "save"; value: string } | { action: "cancel" };

/**
 * One-time-code card in the credential-card family: a tinted tile, a 15.5px
 * title, the origin host on its own mono line, the purpose as 13px body copy,
 * one code field (autocomplete="one-time-code") with quiet Cancel and the one
 * primary action, then a single lock note. Success collapses to one line and
 * calls onSettled after a short linger; Cancel clears at once.
 */
export function OneTimeCodeCard({
	request,
	onAnswer,
	onSettled,
}: {
	request: OneTimeCodeRequest;
	/** Resolves after the daemon accepts the answer; rejects with an Error
	 *  whose message is shown verbatim. */
	onAnswer(answer: OneTimeCodeAnswer): Promise<void>;
	/** Called after the received line has lingered, or at once on cancel. */
	onSettled?(requestId: string): void;
}): ReactNode {
	const [value, setValue] = useState("");
	const [busy, setBusy] = useState<"save" | "cancel" | null>(null);
	const [error, setError] = useState("");
	const [settled, setSettled] = useState<"received" | "cancelled" | null>(null);
	const busyRef = useRef(false);
	const onSettledRef = useRef(onSettled);
	onSettledRef.current = onSettled;
	const inputRef = useRef<HTMLInputElement | null>(null);
	const errorId = useId();

	// A fresh request starts clean — never carry a previous code over.
	useEffect(() => {
		busyRef.current = false;
		setValue("");
		setBusy(null);
		setError("");
		setSettled(null);
	}, [request.requestId]);

	// Input comes first: focus it as soon as the pending card is on screen.
	useEffect(() => {
		if (settled !== null) return;
		inputRef.current?.focus();
	}, [request.requestId, settled]);

	// The received line shows briefly before the host is told to clear it.
	useEffect(() => {
		if (settled !== "received") return;
		const timer = window.setTimeout(
			() => onSettledRef.current?.(request.requestId),
			CREDENTIAL_CARD_SETTLED_LINGER_MS,
		);
		return () => window.clearTimeout(timer);
	}, [settled, request.requestId]);

	const host = credentialOriginHost(request.origin) || request.origin.trim();
	const valid = isValidOneTimeCode(value);
	const formatInvalid = value.trim().length > 0 && !valid;
	const alert = formatInvalid ? t("tools.codeFormatError") : error;
	const canSubmit = valid && busy === null;

	const change = (next: string): void => {
		setValue(next);
		if (error) setError("");
	};

	const submit = async (): Promise<void> => {
		if (busyRef.current || !isValidOneTimeCode(value)) return;
		busyRef.current = true;
		setBusy("save");
		setError("");
		// Spaces and hyphens are formatting only; the daemon gets the clean code.
		const code = normalizeOneTimeCode(value);
		try {
			await onAnswer({ action: "save", value: code });
			// Drop the code from component state as soon as the daemon has it.
			setValue("");
			setSettled("received");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			busyRef.current = false;
			setBusy(null);
		}
	};

	const cancel = async (): Promise<void> => {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy("cancel");
		setError("");
		try {
			await onAnswer({ action: "cancel" });
			setValue("");
			setSettled("cancelled");
			// Nothing was kept, so there is no line to linger on.
			onSettledRef.current?.(request.requestId);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			busyRef.current = false;
			setBusy(null);
		}
	};

	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			void cancel();
			return;
		}
		if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
			e.preventDefault();
			if (valid) void submit();
		}
	};

	if (settled === "cancelled") return null;

	if (settled === "received") {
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
					<span className="gui-cred-status-text">{t("tools.codeReceivedLine", { host })}</span>
				</div>
			</div>
		);
	}

	return (
		<div className="gui-approval-wrap gui-cred-wrap">
			<div
				className="gui-ask-card gui-liquid-glass gui-ask-card--entered gui-cred-card gui-cred-card--code"
				style={CREDENTIAL_CARD_STYLE}
				role="group"
				aria-label={t("tools.codeTitle")}
				aria-busy={busy !== null || undefined}
			>
				<div className="gui-cred-head">
					<span className="gui-cred-tile" aria-hidden="true">
						<Icon name="shield" className="h-4 w-4" />
					</span>
					<span className="gui-cred-heading">
						<span className="gui-cred-title">{t("tools.codeTitle")}</span>
						{host ? <span className="gui-cred-identity">{host}</span> : null}
					</span>
				</div>
				<div className="gui-cred-body">
					<p className="gui-cred-purpose">{request.purpose}</p>
					<div className="gui-cred-inputrow">
						<input
							ref={inputRef}
							className="gui-input gui-cred-code-input"
							type="text"
							value={value}
							placeholder={t("tools.codePlaceholder")}
							aria-label={t("tools.codeInputLabel")}
							aria-invalid={formatInvalid || undefined}
							aria-describedby={alert ? errorId : undefined}
							autoComplete="one-time-code"
							inputMode="text"
							autoCorrect="off"
							autoCapitalize="off"
							spellCheck={false}
							disabled={busy !== null}
							onChange={e => change(e.target.value)}
							onKeyDown={onKeyDown}
						/>
						<div className="gui-cred-inputactions">
							<button
								type="button"
								className="gui-btn gui-btn-quiet gui-cred-cancel"
								disabled={busy !== null}
								onClick={() => void cancel()}
							>
								{t("settings.cancel")}
							</button>
							<button
								type="button"
								className="gui-btn gui-btn-primary gui-cred-primary"
								disabled={!canSubmit}
								onClick={() => void submit()}
							>
								{busy === "save" ? t("tools.codeSubmitting") : t("tools.codeSubmit")}
							</button>
						</div>
					</div>
					{alert ? (
						<p id={errorId} className="gui-error gui-cred-error" role="alert">
							{alert}
						</p>
					) : null}
					<p className="gui-cred-note">
						<Icon name="lock" className="h-3 w-3 flex-none" aria-hidden="true" />
						<span>{t("tools.codePrivacyNote")}</span>
					</p>
				</div>
			</div>
		</div>
	);
}
