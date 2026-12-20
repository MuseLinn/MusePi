/**
 * /btw floating side-question card (TUI parity for the desktop GUI).
 *
 * TUI /btw runs an ephemeral turn that answers a side question WITHOUT
 * touching the session transcript; the GUI equivalent intercepts the slash
 * command in Composer and drives the same runEphemeralTurn path via the
 * daemon's session.ephemeralAsk RPC. This card floats above the chat
 * surface (bottom-right, above the composer), streams the answer state
 * (asking → done/error), and supports follow-up questions in the same
 * context plus a stop action for in-flight turns.
 *
 * State machine: idle → asking(question) → done(answer) | error(message)
 * → (follow-up) asking(next) → …  Close dismisses the whole card; stop
 * abandons the current request (the daemon side channel keeps running but
 * its result is discarded — runEphemeralTurn has no cross-request cancel).
 *
 * The card is portaled to document.body: ChatView's surface chain carries
 * transform/filter during (and on throttled windows, frozen INSIDE) the
 * scene enter animations, and any such ancestor hijacks `position: fixed`
 * — the card then resolves bottom/right against the wrong box and floats
 * mid-transcript, covering messages (user report 2026-09-27). SessionHoverCard
 * documents the same trap. The portal plus a viewport max-height cap keeps
 * the card anchored bottom-right above the composer in every state.
 */
import { Markdown, t } from "@musepi/client-core";
import { GitBranch, Sparkles, StopCircle, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface BtwQuestion {
	question: string;
}

interface BtwTurn {
	question: string;
	answer: string;
	error?: string;
}

/**
 * Floating /btw card. `onAsk` is the daemon call (kept in the parent so the
 * card stays a pure view; ChatView wires rpc + sessionId). When `onAsk`
 * returns null the caller signals "no session / cannot run" and the card
 * shows a friendly error.
 */
export function BtwFloatingCard({
	initialQuestion,
	onAsk,
	onBranch,
	onClose,
}: {
	initialQuestion: string;
	onAsk(question: string, history: BtwTurn[]): Promise<{ replyText: string } | null>;
	/** Promote (TUI `b` key / openchamber promote parity): turn the last
	 *  answered question into its own branched session. */
	onBranch?: (question: string, replyText: string) => Promise<boolean>;
	onClose(): void;
}): React.ReactNode {
	const [turns, setTurns] = useState<BtwTurn[]>([]);
	const [input, setInput] = useState("");
	const [asking, setAsking] = useState(false);
	const [inputFocused, setInputFocused] = useState(false);
	const historyRef = useRef<BtwTurn[]>([]);
	const inputRef = useRef<HTMLInputElement | null>(null);
	// Stop abandons the in-flight request: the daemon side channel keeps
	// running but its result must NOT paint into the card (no wire cancel).
	const cancelledRef = useRef(false);

	const ask = useCallback(
		async (question: string): Promise<void> => {
			cancelledRef.current = false;
			const history = [...historyRef.current];
			const turn: BtwTurn = { question, answer: "" };
			setTurns([...history, turn]);
			setAsking(true);
			try {
				const res = await onAsk(question, history);
				if (cancelledRef.current) return;
				if (res === null) {
					const failed = { ...turn, error: t("transcript.btwUnavailableNoActive") };
					historyRef.current = [...history, failed];
					setTurns(historyRef.current);
					return;
				}
				const done = { ...turn, answer: res.replyText };
				historyRef.current = [...history, done];
				setTurns(historyRef.current);
			} catch {
				if (cancelledRef.current) return;
				const failed = { ...turn, error: t("transcript.btwFailedCheckDaemon") };
				historyRef.current = [...history, failed];
				setTurns(historyRef.current);
			} finally {
				setAsking(false);
			}
		},
		[onAsk],
	);

	// Keep the latest ask behind a stable ref so the mount/initial-question
	// effect never re-fires on parent re-renders. A direct
	// `[initialQuestion, ask]` dep is a bug: ChatView's onAsk is an inline
	// arrow (new identity per render), so ask would change every render and
	// the effect would re-ask endlessly, stacking duplicate turns.
	const askRef = useRef(ask);
	askRef.current = ask;
	useEffect(() => {
		if (!initialQuestion.trim()) {
			inputRef.current?.focus();
			return;
		}
		void askRef.current(initialQuestion);
	}, [initialQuestion, askRef]);

	const submitFollowUp = (): void => {
		const q = input.trim();
		if (!q || asking) return;
		setInput("");
		void ask(q);
	};

	const stop = (): void => {
		cancelledRef.current = true;
		setAsking(false);
	};

	return createPortal(
		<div
			className="gui-btw-card"
			role="dialog"
			aria-label={t("transcript.sideQuestion")}
			onKeyDown={e => {
				if (e.key === "Escape") onClose();
			}}
			style={{
				position: "fixed",
				bottom: 96,
				right: 24,
				zIndex: 2900,
				width: 380,
				maxWidth: "calc(100vw - 48px)",
				// 视口夹取:窗口极矮时也不越过顶栏(内部 .gui-btw-body 滚动)。
				maxHeight: "calc(100dvh - 120px)",
			}}
		>
			<div className="gui-btw-head">
				<Sparkles size={13} />
				<span className="gui-btw-title">{t("transcript.sideQuestion")}</span>
				<button type="button" className="gui-btw-x" aria-label={t("settings.close")} onClick={onClose}>
					<X size={14} />
				</button>
			</div>
			<div className="gui-btw-body">
				{turns.map((turn, i) => (
					<div className="gui-btw-turn" key={i}>
						<div className="gui-btw-q">{turn.question}</div>
						{turn.error ? (
							<div className="gui-btw-error">{turn.error}</div>
						) : asking && i === turns.length - 1 && turn.answer === "" ? (
							<div className="gui-btw-loading">
								<span className="gui-btw-spinner" aria-hidden />
								{t("settings.thinking")}
							</div>
						) : (
							<div className="gui-btw-a">
								<Markdown text={turn.answer || "…"} />
							</div>
						)}
						{!turn.error && turn.answer && !asking && i === turns.length - 1 && onBranch && (
							<button
								type="button"
								className="gui-btw-branch"
								title={t("transcript.branchAnswer")}
								onClick={() => void onBranch(turn.question, turn.answer)}
							>
								<GitBranch size={12} />
								<span>{t("settings.branch")}</span>
							</button>
						)}
					</div>
				))}
			</div>
			<div className="gui-btw-foot">
				{asking && (
					<button type="button" className="gui-btw-stop" onClick={stop} title={t("settings.stop")}>
						<StopCircle size={13} />
						<span>{t("settings.stop")}</span>
					</button>
				)}
				<input
					ref={inputRef}
					className="gui-btw-input"
					value={input}
					placeholder={t("transcript.followUp")}
					disabled={asking}
					onChange={e => setInput(e.target.value)}
					onFocus={() => setInputFocused(true)}
					onBlur={() => setInputFocused(false)}
					onKeyDown={e => {
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							submitFollowUp();
						}
					}}
				/>
				<button
					type="button"
					className="gui-btw-send"
					disabled={asking || input.trim().length === 0}
					onClick={submitFollowUp}
				>
					{t("settings.ask")}
				</button>
			</div>
			{inputFocused && <div className="gui-btw-hint">{t("transcript.enterAskEscCloses")}</div>}
		</div>,
		document.body,
	);
}
