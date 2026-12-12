import { t } from "@musepi/client-core";
import { Check, Hand, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

/** One parked computer hand-off, as the daemon pushes it on the session stream. */
export interface ComputerHandoffRequest {
	requestId: string;
	reason: string;
	botId?: string;
}

export type ComputerHandoffDecision = "done" | "decline";

/** How long a settled line stays before the host clears it. */
const SETTLED_LINGER_MS = 1600;

/**
 * Inline card for `computer_handoff`: the bot parked its run on a step only
 * the person can finish. The card carries the bot's reason in its own
 * words; the person acts in the computer pane, then hands back (or passes
 * the step back untouched). Same decision channel as the mail card —
 * `computer.handoffAnswer`, decidable from the notification centre too.
 */
export function ComputerHandoffCard({
	request,
	onAnswer,
	onSettled,
}: {
	request: ComputerHandoffRequest;
	onAnswer(decision: ComputerHandoffDecision): Promise<void>;
	onSettled?(requestId: string): void;
}): ReactNode {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [settled, setSettled] = useState<ComputerHandoffDecision | null>(null);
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

	const submit = async (decision: ComputerHandoffDecision): Promise<void> => {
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
						<span className="gui-mcp-auth-desc">
							{settled === "done" ? t("computerHandoff.doneSettled") : t("computerHandoff.declinedSettled")}
						</span>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="gui-mcp-auth" role="dialog" aria-label={t("computerHandoff.title")}>
			<div className="gui-mcp-auth-head">
				<Hand size={14} className="gui-mcp-auth-icon" />
				<div className="gui-mcp-auth-body">
					<span className="gui-mcp-auth-title">
						<span className="gui-mcp-auth-kind">{t("computerHandoff.title")}</span>
					</span>
					<span className="gui-mcp-auth-desc" style={{ whiteSpace: "pre-wrap" }}>
						{request.reason}
					</span>
				</div>
			</div>
			{error && <div className="gui-mcp-auth-error">{error}</div>}
			<div className="gui-mcp-auth-actions">
				<button
					type="button"
					className="gui-btn gui-btn-primary"
					disabled={busy}
					onClick={() => void submit("done")}
				>
					<Check size={13} aria-hidden="true" />
					{t("computerHandoff.done")}
				</button>
				<button type="button" className="gui-btn" disabled={busy} onClick={() => void submit("decline")}>
					<X size={13} aria-hidden="true" />
					{t("computerHandoff.decline")}
				</button>
			</div>
		</div>
	);
}
