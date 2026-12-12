import { t } from "@musepi/client-core";
import { Check, Mail, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

/** One parked conversational mail connect, as the daemon pushes it. */
export interface MailConnectRequest {
	requestId: string;
	mode: "oauth" | "password";
	provider?: "google" | "microsoft";
	kind?: "user" | "bot";
	botId?: string;
	clientId?: string;
	sessionId?: string;
	/** Set by the chat card once the browser sign-in lands (centre reads it). */
	flowId?: string;
	address?: string;
}

export interface MailConnectPasswordInput {
	kind: "user" | "bot";
	address: string;
	password: string;
	smtpPassword?: string;
}

export type MailConnectOAuthOutcome =
	| { status: "pending" }
	| { status: "done"; flowId: string; address: string }
	| { status: "error"; error: string };

/** How long a settled line stays before the host clears it. */
const SETTLED_LINGER_MS = 1600;
const OAUTH_POLL_MS = 2000;
const OAUTH_MAX_POLLS = 150;

/**
 * Inline card for `mail_connect`: the bot parked its call here so the
 * person connects a mailbox without leaving the chat. OAuth mode opens the
 * provider sign-in in the browser and polls the daemon-side flow; password
 * mode collects address + app password in the card (the value travels
 * chat → daemon RPC only, never through the tool or transcript). Either
 * way the account write happens daemon-side and this card only settles
 * the wait — the same decision is reachable from the notification centre.
 */
export function MailConnectCard({
	request,
	onBeginOAuth,
	onPollOAuth,
	onCompleteOAuth,
	onConnectPassword,
	onCancel,
	onSettled,
}: {
	request: MailConnectRequest;
	/** Start the browser flow; resolves with the daemon flow id once the browser is open. */
	onBeginOAuth(): Promise<{ flowId: string }>;
	/** One poll of the OAuth flow state. */
	onPollOAuth(flowId: string, request: MailConnectRequest): Promise<MailConnectOAuthOutcome>;
	/** Finish: daemon stores the account from the flow, then settles the wait. */
	onCompleteOAuth(input: { flowId: string; kind: "user" | "bot" }): Promise<void>;
	/** Password mode submit: daemon connects and settles the wait. */
	onConnectPassword(input: MailConnectPasswordInput): Promise<void>;
	/** Cancel the parked connect (settles the bot's wait as cancelled). */
	onCancel(): Promise<void>;
	onSettled?(requestId: string): void;
}): ReactNode {
	const [kind, setKind] = useState<"user" | "bot">(request.kind ?? "user");
	const [address, setAddress] = useState("");
	const [password, setPassword] = useState("");
	const [smtpPassword, setSmtpPassword] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [waiting, setWaiting] = useState(false);
	const [flowId, setFlowId] = useState<string | null>(null);
	const [signedInAddress, setSignedInAddress] = useState<string | null>(null);
	const [settled, setSettled] = useState<"connected" | "cancelled" | null>(null);
	const onSettledRef = useRef(onSettled);
	onSettledRef.current = onSettled;
	const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

	useEffect(() => {
		setBusy(false);
		setError("");
		setSettled(null);
		setFlowId(null);
		setSignedInAddress(null);
		setWaiting(false);
		setKind(request.kind ?? "user");
	}, [request.requestId]);

	useEffect(() => {
		if (!settled) return;
		const timer = window.setTimeout(() => onSettledRef.current?.(request.requestId), SETTLED_LINGER_MS);
		return () => window.clearTimeout(timer);
	}, [settled, request.requestId]);

	useEffect(
		() => () => {
			if (pollRef.current) clearInterval(pollRef.current);
		},
		[],
	);

	const stopPolling = (): void => {
		if (pollRef.current) {
			clearInterval(pollRef.current);
			pollRef.current = null;
		}
		setWaiting(false);
	};

	const begin = async (): Promise<void> => {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			const begun = await onBeginOAuth();
			setFlowId(begun.flowId);
			setWaiting(true);
			let polls = 0;
			pollRef.current = setInterval(() => {
				polls += 1;
				void (async (): Promise<void> => {
					try {
						const outcome = await onPollOAuth(begun.flowId, request);
						if (outcome.status === "done") {
							stopPolling();
							setSignedInAddress(outcome.address);
							setAddress(outcome.address);
							setBusy(false);
						} else if (outcome.status === "error") {
							stopPolling();
							setError(outcome.error);
							setBusy(false);
						} else if (polls > OAUTH_MAX_POLLS) {
							stopPolling();
							setError(t("mailConnect.timeout"));
							setBusy(false);
						}
					} catch (err) {
						stopPolling();
						setError(err instanceof Error ? err.message : String(err));
						setBusy(false);
					}
				})();
			}, OAUTH_POLL_MS);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			setBusy(false);
		}
	};

	const finishOAuth = async (): Promise<void> => {
		if (!flowId || busy) return;
		setBusy(true);
		setError("");
		try {
			await onCompleteOAuth({ flowId, kind });
			setSettled("connected");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const submitPassword = async (): Promise<void> => {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			await onConnectPassword({
				kind,
				address: address.trim(),
				password,
				...(smtpPassword.trim() ? { smtpPassword: smtpPassword.trim() } : {}),
			});
			setSettled("connected");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const cancel = async (): Promise<void> => {
		if (busy) return;
		stopPolling();
		setBusy(true);
		setError("");
		try {
			await onCancel();
			setSettled("cancelled");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	if (settled) {
		return (
			<div className="gui-mcp-auth gui-mcp-auth--ok" role="status">
				<div className="gui-mcp-auth-head">
					<Check size={14} className="gui-mcp-auth-icon" />
					<div className="gui-mcp-auth-body">
						<span className="gui-mcp-auth-desc">
							{settled === "connected" ? t("mailConnect.connected") : t("mailConnect.cancelled")}
						</span>
					</div>
				</div>
			</div>
		);
	}

	const kindChips = (
		<div className="flex items-center gap-1.5" role="radiogroup" aria-label={t("mailConnect.title")}>
			{(
				[
					{ value: "user", labelKey: "settings.mailKindUser" },
					{ value: "bot", labelKey: "settings.mailKindBot" },
				] as const
			).map(option => (
				<button
					key={option.value}
					type="button"
					role="radio"
					aria-checked={kind === option.value}
					className={`gui-skill-market-chip${kind === option.value ? " gui-skill-market-chip--on" : ""}`}
					onClick={() => setKind(option.value)}
				>
					{t(option.labelKey)}
				</button>
			))}
		</div>
	);

	return (
		<div className="gui-mcp-auth" role="dialog" aria-label={t("mailConnect.title")}>
			<div className="gui-mcp-auth-head">
				<Mail size={14} className="gui-mcp-auth-icon" />
				<div className="gui-mcp-auth-body">
					<span className="gui-mcp-auth-title">
						<span className="gui-mcp-auth-kind">{t("mailConnect.title")}</span>
					</span>
				</div>
			</div>
			{kindChips}
			{request.mode === "oauth" ? (
				<div className="flex flex-col gap-2">
					{!signedInAddress ? (
						<button
							type="button"
							className="gui-btn gui-btn-primary"
							disabled={busy || waiting}
							onClick={() => void begin()}
						>
							{t("mailConnect.begin")}
						</button>
					) : (
						<>
							<span className="gui-mcp-auth-desc">
								{t("mailConnect.signedIn", { address: signedInAddress })}
							</span>
							<button
								type="button"
								className="gui-btn gui-btn-primary"
								disabled={busy}
								onClick={() => void finishOAuth()}
							>
								{t("mailConnect.finish")}
							</button>
						</>
					)}
					{waiting && <span className="gui-mcp-auth-desc">{t("mailConnect.waiting")}</span>}
				</div>
			) : (
				<div className="flex flex-col gap-2">
					<input
						className="gui-input w-full"
						type="text"
						value={address}
						placeholder="you@example.com"
						aria-label={t("settings.mailAddress")}
						onChange={event => setAddress(event.target.value)}
					/>
					<input
						className="gui-input w-full"
						type="password"
						value={password}
						placeholder={t("settings.mailPassword")}
						aria-label={t("settings.mailPassword")}
						autoComplete="current-password"
						onChange={event => setPassword(event.target.value)}
					/>
					<input
						className="gui-input w-full"
						type="password"
						value={smtpPassword}
						placeholder={t("settings.mailSmtpPassword")}
						aria-label={t("settings.mailSmtpPassword")}
						autoComplete="current-password"
						onChange={event => setSmtpPassword(event.target.value)}
					/>
					<button
						type="button"
						className="gui-btn gui-btn-primary"
						disabled={busy || !address.trim() || !password}
						onClick={() => void submitPassword()}
					>
						{t("mailConnect.connect")}
					</button>
				</div>
			)}
			{error && <div className="gui-mcp-auth-error">{error}</div>}
			<div className="gui-mcp-auth-actions">
				<button type="button" className="gui-btn" disabled={busy} onClick={() => void cancel()}>
					<X size={13} aria-hidden="true" />
					{t("mailConnect.cancel")}
				</button>
			</div>
		</div>
	);
}
