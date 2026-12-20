import { t } from "@musepi/client-core";
import { type FormEvent, type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { SlotComponentProps } from "../../lib/slot-host";

interface SideQuestionEntry {
	readonly id: string;
	readonly question: string;
	readonly answer?: string;
	readonly error?: string;
	readonly pending: boolean;
}

interface SlashCommandResponse {
	readonly consumed?: boolean;
	readonly reason?: string;
	readonly outputs?: readonly string[];
}

/**
 * Right-panel side question tab (`panel.tab.side-question`).
 * Dispatches `/btw <question>` through `session.slashCommand` without
 * polluting the main conversation timeline.
 */
export default function SideQuestionPanelPage({ rpc, sessionId }: SlotComponentProps): ReactNode {
	const [entries, setEntries] = useState<readonly SideQuestionEntry[]>([]);
	const [draft, setDraft] = useState("");
	const [sending, setSending] = useState(false);
	const listEndRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		listEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
	}, [entries.length]);

	// Reset local scratch thread when switching sessions.
	useEffect(() => {
		setEntries([]);
		setDraft("");
		setSending(false);
	}, [sessionId]);

	const submitQuestion = useCallback(async () => {
		const question = draft.trim();
		if (!question || !rpc || !sessionId || sending) return;
		const id = `sq-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
		setDraft("");
		setSending(true);
		setEntries(prev => [...prev, { id, question, pending: true }]);

		try {
			const btwCommand = `/btw ${question}`;
			const res = await rpc.request<SlashCommandResponse>("session.slashCommand", {
				sessionId,
				text: btwCommand,
			});
			const output = (res?.outputs ?? []).filter(Boolean).join("\n").trim();
			if (!res?.consumed) {
				setEntries(prev =>
					prev.map(item =>
						item.id === id
							? {
									...item,
									pending: false,
									error:
										res?.reason === "tui-only"
											? t("transcript.sideQuestionPanelUnsupported")
											: t("transcript.sideQuestionNotHandled"),
								}
							: item,
					),
				);
			} else {
				setEntries(prev =>
					prev.map(item =>
						item.id === id
							? { ...item, pending: false, answer: output || t("transcript.sideQuestionSubmitted") }
							: item,
					),
				);
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			setEntries(prev => prev.map(item => (item.id === id ? { ...item, pending: false, error: message } : item)));
		} finally {
			setSending(false);
		}
	}, [draft, rpc, sessionId, sending]);

	const handleSubmit = useCallback(
		(event: FormEvent) => {
			event.preventDefault();
			void submitQuestion();
		},
		[submitQuestion],
	);

	const handleKeyDown = useCallback(
		(event: KeyboardEvent<HTMLTextAreaElement>) => {
			if (event.key === "Enter" && !event.shiftKey) {
				event.preventDefault();
				void submitQuestion();
			}
		},
		[submitQuestion],
	);

	const disabled = !rpc || !sessionId;

	return (
		<div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, gap: "10px" }}>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: "8px",
					paddingBottom: "6px",
					borderBottom: "1px solid var(--color-border, rgba(128, 128, 128, 0.2))",
					fontSize: "12px",
				}}
			>
				<span style={{ fontWeight: 500, color: "var(--color-text, inherit)" }}>
					{t("transcript.sideQuestionPanelTitle")}
				</span>
				{entries.length > 0 ? (
					<button
						type="button"
						onClick={() => setEntries([])}
						style={{
							background: "transparent",
							border: "none",
							color: "var(--color-text-muted, inherit)",
							cursor: "pointer",
							fontSize: "12px",
							padding: "2px 6px",
						}}
					>
						{t("transcript.sideQuestionPanelClear")}
					</button>
				) : null}
			</div>

			<div
				style={{
					flex: 1,
					minHeight: 0,
					overflowY: "auto",
					display: "flex",
					flexDirection: "column",
					gap: "10px",
				}}
			>
				{entries.length === 0 ? (
					<div
						style={{
							flex: 1,
							display: "flex",
							alignItems: "center",
							justifyContent: "center",
							textAlign: "center",
							padding: "24px 16px",
							fontSize: "12px",
							lineHeight: "18px",
							color: "var(--color-text-muted, inherit)",
						}}
					>
						{disabled ? t("transcript.sideQuestionNeedSession") : t("transcript.sideQuestionEmptyHint")}
					</div>
				) : (
					entries.map(entry => (
						<div key={entry.id} style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
							<div
								style={{
									alignSelf: "flex-end",
									maxWidth: "90%",
									padding: "6px 10px",
									borderRadius: "10px",
									border: "1px solid var(--color-border, rgba(128, 128, 128, 0.28))",
									fontSize: "12px",
									lineHeight: "18px",
									whiteSpace: "pre-wrap",
									color: "var(--color-text, inherit)",
								}}
							>
								{entry.question}
							</div>
							{entry.pending ? (
								<div style={{ fontSize: "12px", color: "var(--color-text-muted, inherit)" }}>
									{t("transcript.sideQuestionThinking")}
								</div>
							) : entry.error ? (
								<div
									style={{
										padding: "6px 10px",
										borderRadius: "8px",
										border: "1px solid var(--color-border, rgba(128, 128, 128, 0.24))",
										fontSize: "12px",
										lineHeight: "18px",
										color: "var(--color-danger, inherit)",
									}}
								>
									{entry.error}
								</div>
							) : (
								<div
									style={{
										fontSize: "12px",
										lineHeight: "19px",
										whiteSpace: "pre-wrap",
										color: "var(--color-text, inherit)",
									}}
								>
									{entry.answer}
								</div>
							)}
						</div>
					))
				)}
				<div ref={listEndRef} />
			</div>

			<form
				onSubmit={handleSubmit}
				style={{
					display: "flex",
					alignItems: "flex-end",
					gap: "6px",
					padding: "6px 8px",
					borderRadius: "10px",
					border: "1px solid var(--color-border, rgba(128, 128, 128, 0.28))",
					background: "transparent",
				}}
			>
				<textarea
					value={draft}
					disabled={disabled || sending}
					rows={1}
					placeholder={disabled ? t("transcript.sideQuestionNoSession") : t("transcript.sideQuestionPlaceholder")}
					onChange={event => setDraft(event.target.value)}
					onKeyDown={handleKeyDown}
					style={{
						flex: 1,
						resize: "none",
						border: "none",
						outline: "none",
						background: "transparent",
						color: "var(--color-text, inherit)",
						fontSize: "12px",
						lineHeight: "18px",
						fontFamily: "inherit",
						maxHeight: "96px",
					}}
				/>
				<button
					type="submit"
					disabled={disabled || sending || draft.trim().length === 0}
					aria-label={t("transcript.sideQuestionSendAria")}
					style={{
						background: "transparent",
						border: "1px solid var(--color-border, rgba(128, 128, 128, 0.28))",
						borderRadius: "6px",
						padding: "3px 8px",
						fontSize: "12px",
						color: "var(--color-text, inherit)",
						cursor: disabled || sending || draft.trim().length === 0 ? "default" : "pointer",
						opacity: disabled || sending || draft.trim().length === 0 ? 0.5 : 1,
					}}
				>
					{t("settings.send")}
				</button>
			</form>
		</div>
	);
}
