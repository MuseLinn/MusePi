/**
 * The two surfaces a failed turn can reach, split by who owns the failure.
 *
 * Both come from the same fact, so both had to be reconciled with the rule the
 * reference implementations use: one failure, one owning surface.
 *
 *  - {@link TurnErrorBody} is the message-level surface. The turn failed while
 *    (or before) producing its reply, so its reason stands in for the reply, in
 *    the message column, in ordinary body typography. It stays in history,
 *    because scrolling back to read why a turn stopped is a legitimate thing to
 *    want, and it takes no alarm colours: severity here is carried by the words
 *    and a small mark, not by painting a paragraph red.
 *  - {@link SessionErrorBanner} is the session-level surface. The runtime gave
 *    up on the round rather than reporting it into a message, so it docks above
 *    the composer instead of joining the flow, and it shows only while that round
 *    is the current one — sending again supersedes it. There is no close button
 *    on purpose: the next prompt is the dismissal.
 *
 * The banner is the liquid-glass treatment the rest of the docked composer
 * surfaces use, tinted with the error hue rather than the accent.
 *
 * Long provider bodies: the session banner folds through {@link LongErrorText};
 * the turn body keeps the full original inside the technical-details fold's
 * bounded scroll box. The threshold belongs to the whole text, not a line width,
 * because a provider error is typically one enormous line and a width-based cut
 * would hide the provider's own message at the tail.
 */
import { Disclosure } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n/index.js";
import { copyToClipboard } from "../../lib/electron.js";
import { LongErrorText } from "./long-error-text.js";

/** Which way the turn ended, so the body can say so in words. */
export type TurnErrorKind = "error" | "aborted";

/**
 * Stable technical code carried into the details fold and copied text.
 *
 * The wire `AssistantMessage` currently has no structured error code, so the
 * stop reason is the only stable signal to derive one from. Do not invent a
 * provider-specific code here; the original errorMessage travels beside it.
 */
export function turnErrorCode(kind: TurnErrorKind): "INTERRUPTED" | "ERROR" {
	return kind === "aborted" ? "INTERRUPTED" : "ERROR";
}

/** Clipboard payload for the technical details fold: code and original in the same order and labels as the UI. */
export function formatTurnErrorDetails(kind: TurnErrorKind, raw?: string): string {
	const text = (raw ?? "").trim();
	return [
		`${t("general.errorCodeLabel")}: ${turnErrorCode(kind)}`,
		`${t("general.errorOriginalLabel")}: ${text || t("general.errorNoTechnicalInfo")}`,
	].join("\n");
}

function ErrorTechnicalDetails({ kind, raw, code }: { kind: TurnErrorKind; raw: string; code: string }): ReactNode {
	const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
	const timerRef = useRef<number | null>(null);
	const requestRef = useRef(0);

	useEffect(() => {
		requestRef.current += 1;
		setCopyState("idle");
		if (timerRef.current !== null) {
			window.clearTimeout(timerRef.current);
			timerRef.current = null;
		}
		return () => {
			requestRef.current += 1;
			if (timerRef.current !== null) {
				window.clearTimeout(timerRef.current);
				timerRef.current = null;
			}
		};
	}, [kind, raw]);

	const onCopy = async (): Promise<void> => {
		requestRef.current += 1;
		const request = requestRef.current;
		const copied = await copyToClipboard(formatTurnErrorDetails(kind, raw));
		if (requestRef.current !== request) return;
		setCopyState(copied ? "copied" : "failed");
		if (timerRef.current !== null) window.clearTimeout(timerRef.current);
		timerRef.current = window.setTimeout(() => {
			timerRef.current = null;
			if (requestRef.current === request) setCopyState("idle");
		}, 1800);
	};

	return (
		<Disclosure
			className="tr-error-details"
			summaryClassName="tr-error-details-summary"
			summary={t("settings.technicalDetails")}
		>
			<div className="tr-error-details-body">
				<div className="tr-error-details-field">
					<span className="tr-error-details-label">{t("general.errorCodeLabel")}</span>
					<code className="tr-error-details-code">{code}</code>
				</div>
				<div className="tr-error-details-field">
					<span className="tr-error-details-label">{t("general.errorOriginalLabel")}</span>
					{raw ? (
						<pre className="tr-error-details-original" tabIndex={0}>
							{raw}
						</pre>
					) : (
						<span className="tr-error-details-empty">{t("general.errorNoTechnicalInfo")}</span>
					)}
				</div>
				<div className="tr-error-details-actions">
					<button
						type="button"
						className="tr-error-details-copy"
						title={t("general.copyTechnicalDetails")}
						aria-label={t("general.copyTechnicalDetails")}
						onClick={() => void onCopy()}
					>
						{t("settings.copy")}
					</button>
					<span className="tr-error-details-status" role="status" aria-live="polite" data-state={copyState}>
						{copyState === "copied"
							? t("settings.copied")
							: copyState === "failed"
								? t("settings.copyFailed")
								: ""}
					</span>
				</div>
			</div>
		</Disclosure>
	);
}

export interface TurnErrorBodyProps {
	kind: TurnErrorKind;
	/** The provider's original text; empty still renders the humanized message and code. */
	raw?: string | undefined;
	/**
	 * Attempt count, merged in from a co-located `retry_failure` row. The body is
	 * the surface that owns the reason, so the count belongs to it too rather
	 * than to a second row repeating a failure the reader has already passed.
	 */
	attempt?: number | undefined;
}

/**
 * A failed turn, rendered as that turn's own text.
 *
 * No live region: this sits inside the transcript, which announces its own
 * messages, and a second region describing the same fact makes a screen reader
 * say it twice. The main line stays humanized and calm; the provider's original
 * wording lives behind the shared Disclosure with its stable code and a copy
 * action, so an empty errorMessage no longer hides the failure completely.
 */
export function TurnErrorBody({ kind, raw, attempt }: TurnErrorBodyProps): ReactNode {
	const text = (raw ?? "").trim();
	const code = turnErrorCode(kind);
	const message = t(kind === "aborted" ? "general.turnInterruptedMessage" : "general.turnFailedMessage");

	return (
		<div className="tr-error-body" data-error-kind={kind} data-error-code={code}>
			<div className="tr-error-body-head">
				<span className="tr-error-body-mark" aria-hidden="true" />
				<div className="tr-error-body-copy">
					<span className="tr-error-body-message">{message}</span>
					{attempt !== undefined ? (
						<span className="tr-error-body-meta">
							{t("general.retryAttemptWithCount", { count: String(attempt) })}
						</span>
					) : null}
				</div>
			</div>
			<ErrorTechnicalDetails kind={kind} raw={text} code={code} />
		</div>
	);
}

export interface SessionErrorBannerProps {
	title: string;
	/** The provider's text. When empty, only the title and `action` render. */
	raw?: string | undefined;
	/** Trailing metadata, e.g. how many attempts were spent. */
	meta?: ReactNode;
	/** Offered when there is no text to show, e.g. a link to the runtime status. */
	action?: ReactNode;
}

/**
 * A round the runtime stopped without reporting into any message.
 *
 * `role="status"` rather than `alert`: this is a standing fact about the current
 * round, not something that just happened at the moment it appeared, and an
 * assertive region would interrupt whatever the transcript was saying.
 */
export function SessionErrorBanner({ title, raw, meta, action }: SessionErrorBannerProps): ReactNode {
	const text = (raw ?? "").trim();
	return (
		<div className="tr-error-banner" role="status" data-error-kind="session">
			<div className="tr-error-banner-head">
				<span className="tr-error-banner-mark" aria-hidden="true" />
				<span className="tr-error-banner-title">{title}</span>
				{meta !== undefined && meta !== null ? <span className="tr-error-banner-meta">{meta}</span> : null}
			</div>
			{text ? (
				<LongErrorText text={text}>
					{visible => <div className="tr-error-banner-text">{visible}</div>}
				</LongErrorText>
			) : null}
			{!text && action !== undefined && action !== null ? (
				<div className="tr-error-banner-action">{action}</div>
			) : null}
		</div>
	);
}
