import { t } from "@musepi/client-core";
import { Check, Mail, Send, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

/** One parked mail send, as the daemon pushes it on the session stream. */
export interface MailSendRequest {
	requestId: string;
	accountKind: "user" | "bot";
	from: string;
	to: string[];
	subject: string;
	text: string;
	tag?: string;
	attachmentNames: string[];
	botId?: string;
}

export type MailSendDecision = "send" | "decline";

/** How long a settled line stays before the host clears it. */
const SETTLED_LINGER_MS = 1600;

/**
 * Inline card for a `mail_send` confirmation.
 *
 * The card carries the whole draft (from/to/subject/body, attachment
 * names) — sending is irreversible, so the person approves the exact text
 * that leaves, from this chat or from the notification centre (same
 * decision channel, `mail.sendAnswer`). Placement is the session
 * container's (the pending-interaction slot above the composer, shared
 * with approval/ask/secret/connector).
 */
export function MailSendCard({
	request,
	onAnswer,
	onSettled,
}: {
	request: MailSendRequest;
	/** Resolves after the daemon accepts the answer; rejects with a message shown verbatim. */
	onAnswer(decision: MailSendDecision): Promise<void>;
	/** Called once the outcome line has been shown — the host clears it. */
	onSettled?(requestId: string): void;
}): ReactNode {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [settled, setSettled] = useState<MailSendDecision | null>(null);
	const onSettledRef = useRef(onSettled);
	onSettledRef.current = onSettled;
	const busyRef = useRef(busy);
	busyRef.current = busy;

	useEffect(() => {
		setBusy(false);
		setError("");
		setSettled(null);
	}, [request.requestId]);

	useEffect(() => {
		if (!settled) return;
		const timer = window.setTimeout(() => onSettledRef.current?.(request.requestId), SETTLED_LINGER_MS);
		return () => window.clearTimeout(timer);
	}, [settled, request.requestId]);

	const submit = async (decision: MailSendDecision): Promise<void> => {
		if (busyRef.current) return;
		busyRef.current = true;
		setBusy(true);
		setError("");
		try {
			await onAnswer(decision);
			setSettled(decision);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			busyRef.current = false;
			setBusy(false);
		}
	};

	if (settled) {
		return (
			<div className="gui-mcp-auth gui-mcp-auth--ok" role="status">
				<div className="gui-mcp-auth-head">
					<Check size={14} className="gui-mcp-auth-icon" />
					<div className="gui-mcp-auth-body">
						<span className="gui-mcp-auth-title">
							<span className="gui-mcp-auth-server">{request.subject}</span>
						</span>
						<span className="gui-mcp-auth-desc">
							{settled === "send" ? t("mailSend.sent") : t("mailSend.declined")}
						</span>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="gui-mcp-auth" role="dialog" aria-label={t("mailSend.title")}>
			<div className="gui-mcp-auth-head">
				<Mail size={14} className="gui-mcp-auth-icon" />
				<div className="gui-mcp-auth-body">
					<span className="gui-mcp-auth-title">
						<span className="gui-mcp-auth-server">{request.subject}</span>
						<span className="gui-mcp-auth-kind">{t("mailSend.title")}</span>
					</span>
					<span className="gui-mcp-auth-desc">
						{request.from} → {request.to.join(", ")}
					</span>
					<span className="gui-mcp-auth-desc" style={{ whiteSpace: "pre-wrap" }}>
						{request.text.slice(0, 600)}
						{request.text.length > 600 ? "…" : ""}
					</span>
					{request.attachmentNames.length > 0 && (
						<span className="gui-mcp-auth-desc">
							{t("mailSend.attachments", { count: String(request.attachmentNames.length) })}:{" "}
							{request.attachmentNames.join(", ")}
						</span>
					)}
				</div>
			</div>
			{error && <div className="gui-mcp-auth-error">{error}</div>}
			<div className="gui-mcp-auth-actions">
				<button
					type="button"
					className="gui-btn gui-btn-primary"
					disabled={busy}
					onClick={() => void submit("send")}
				>
					<Send size={13} aria-hidden="true" />
					{t("mailSend.send")}
				</button>
				<button type="button" className="gui-btn" disabled={busy} onClick={() => void submit("decline")}>
					<X size={13} aria-hidden="true" />
					{t("mailSend.decline")}
				</button>
			</div>
		</div>
	);
}
