/**
 * The memory dialog: what the agent remembers, and one line to change it.
 *
 * Modelled on the reference implementation's memory panel, which is modelled on
 * ChatGPT's: a summary written from the saved entries, the entries themselves
 * behind the ⋯ menu, and "Ask or update" as a single input that either answers a
 * question or changes what is stored.
 *
 * Three pieces of design worth stating, because they are what makes it usable
 * rather than just present:
 *
 * - **The summary is derived, and says so.** It is written by a model from the
 *   entries, never edited directly. A person who reads it and wants it changed
 *   edits an entry; the summary follows. Editing derived text and having it
 *   silently overwritten on the next pass is the failure this avoids.
 * - **Each entry is one row with its own remove.** "That one is wrong" is the
 *   common case, and it should not require the model to understand a correction.
 *   Removing is the only inline action: correcting is rarer, and the input at the
 *   bottom is the better place for it.
 * - **Ask and update are one field.** Splitting them would ask the person to
 *   classify their own sentence before typing it. The model decides, and answers
 *   in prose either way, so the input never has a wrong mode.
 */

import { Markdown, t } from "@musepi/client-core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RpcClient } from "@musepi/client-core";
import { Icon } from "@musepi/client-ui-primitives";

interface MemoryEntryView {
	id: string;
	text: string;
	scope: "project" | "thread" | "global";
	source?: string;
	added?: string;
}

interface MemoryDialogProps {
	open: boolean;
	onClose(): void;
	rpc: RpcClient | null;
	/** Whose memory. */
	botId?: string;
	sessionId?: string;
	name?: string;
}

/** What the summary area is doing. */
type Phase = "loading" | "ready" | "unsupported" | "failed";

export function MemoryDialog({ open, onClose, rpc, botId, sessionId, name }: MemoryDialogProps) {
	const [phase, setPhase] = useState<Phase>("loading");
	const [entries, setEntries] = useState<MemoryEntryView[]>([]);
	const [summary, setSummary] = useState<string>("");
	const [error, setError] = useState<string | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);
	const [helpOpen, setHelpOpen] = useState(false);
	const [draft, setDraft] = useState("");
	const [asking, setAsking] = useState(false);
	const [answer, setAnswer] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const dialogRef = useRef<HTMLDivElement | null>(null);

	// Escape closes. Captured at the document so it works wherever focus is, and
	// stopped here so a stacked surface underneath does not also close.
	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			onClose();
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [open, onClose]);
	const load = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		setError(null);
		try {
			const result = await rpc.request<{ supported: boolean; entries: MemoryEntryView[] }>("memory.entries", {
				...(sessionId ? { sessionId } : {}),
			});
			if (!result.supported) {
				setPhase("unsupported");
				return;
			}
			setEntries(result.entries ?? []);
			// The summary text is the memory the prompt actually carries, read from
			// the same file the agent reads. Showing a separately generated blurb
			// here would mean two descriptions of one thing.
			try {
				const file = await rpc.request<{ content: string }>("memory.workspaceRead", {
					name: "memory_summary.md",
					...(botId ? { botId } : {}),
				});
				setSummary(file.content ?? "");
			} catch {
				// No summary file is normal on a fresh memory; the entries are still
				// the answer, so this is not an error state.
				setSummary("");
			}
			setPhase("ready");
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure));
			setPhase("failed");
		}
	}, [rpc, sessionId, botId]);

	useEffect(() => {
		if (!open) return;
		setPhase("loading");
		void load();
	}, [open, load]);

	// Focus the input on open: this dialog's job is a sentence from the person.
	useEffect(() => {
		if (!open) return;
		const id = requestAnimationFrame(() => inputRef.current?.focus());
		return () => cancelAnimationFrame(id);
	}, [open]);

	const remove = useCallback(
		async (entry: MemoryEntryView): Promise<void> => {
			if (!rpc) return;
			setBusyId(entry.id);
			try {
				const result = await rpc.request<{ ok: boolean; error?: string }>("memory.entryEdit", {
					op: "forget",
					id: entry.id,
					...(sessionId ? { sessionId } : {}),
				});
				if (!result.ok) setError(result.error ?? t("agents.memoryEditFailed"));
				// Reload rather than splice locally: the backend is the authority on
				// what is left, and an id that no longer exists must not linger in
				// the list where the next action would fail.
				await load();
			} catch (failure) {
				setError(failure instanceof Error ? failure.message : String(failure));
			} finally {
				setBusyId(null);
			}
		},
		[rpc, sessionId, load],
	);

	const ask = useCallback(async (): Promise<void> => {
		const text = draft.trim();
		if (!text || !rpc || asking) return;
		setAsking(true);
		setAnswer(null);
		setDraft("");
		try {
			const result = await rpc.request<{ reply?: string; error?: string }>("memory.ask", {
				text,
				...(sessionId ? { sessionId } : {}),
				...(botId ? { botId } : {}),
			});
			setAnswer(result.reply ?? result.error ?? "");
			await load();
		} catch (failure) {
			setAnswer(failure instanceof Error ? failure.message : String(failure));
		} finally {
			setAsking(false);
			inputRef.current?.focus();
		}
	}, [draft, rpc, asking, sessionId, botId, load]);

	const grouped = useMemo(() => {
		// Project facts first: they are what the agent carries into every
		// conversation in this workspace. Thread notes are visible only here, so
		// they read better last, under their own heading.
		const order: Array<MemoryEntryView["scope"]> = ["project", "global", "thread"];
		return order
			.map(scope => ({ scope, rows: entries.filter(entry => entry.scope === scope) }))
			.filter(group => group.rows.length > 0);
	}, [entries]);

	if (!open) return null;

	const label = t("agents.memoryDialogTitle", { name: name ?? "" });

	return (
		<div
			className="gui-mem-backdrop"
			onMouseDown={event => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<div ref={dialogRef} className="gui-mem" role="dialog" aria-modal="true" aria-label={label}>
				<header className="gui-mem-head">
					<h2 className="gui-mem-title">{t("agents.memoryDialogHeading")}</h2>
					<span className="gui-mem-subject">{name}</span>
					<span className="gui-mem-status">
						{phase === "loading"
							? t("agents.botsMemoryLoading")
							: entries.length === 0
								? t("agents.memoryDialogEmptyShort")
								: t("agents.memoryDialogCount", { count: String(entries.length) })}
					</span>
					<span className="gui-mem-head-gap" />
					<button
						type="button"
						className="gui-icon-btn"
						aria-label={t("agents.memoryDialogEntryList")}
						aria-expanded={helpOpen}
						onClick={() => setHelpOpen(value => !value)}
					>
						<Icon name="more" className="h-4 w-4" />
					</button>
					<button
						type="button"
						className="gui-icon-btn"
						aria-label={t("agents.memoryDialogClose")}
						onClick={onClose}
					>
						<Icon name="close" className="h-4 w-4" />
					</button>
				</header>

				<div className="gui-mem-body">
					{phase === "loading" ? (
						<div className="gui-mem-skeleton" aria-busy="true">
							<span />
							<span />
							<span style={{ width: "62%" }} />
						</div>
					) : phase === "unsupported" ? (
						<p className="gui-mem-note">{t("agents.botsMemoryUnsupported")}</p>
					) : phase === "failed" ? (
						<div className="gui-mem-note" role="alert">
							{error}
						</div>
					) : (
						<>
							{summary ? (
								// Rendered as Markdown, not as pre-wrapped text: the summary is
								// written with `## ` section headings, and showing them
								// literally leaves `##` sitting in the middle of a sentence.
								// It is the same renderer the transcript uses, so headings and
								// paragraphs look like they do everywhere else.
								<div className="gui-mem-summary">
									<Markdown text={summary} />
								</div>
							) : entries.length === 0 ? (
								<div className="gui-mem-empty">
									<Icon name="brain" className="gui-mem-empty-mark" />
									<p className="gui-mem-empty-title">
										{t("agents.memoryDialogEmptyTitle", { name: name ?? "" })}
									</p>
									<p className="gui-mem-empty-text">{t("agents.memoryDialogEmptyText")}</p>
								</div>
							) : null}

							{helpOpen && grouped.length > 0 ? (
								<div className="gui-mem-entries" role="list">
									{grouped.map(group => (
										<div key={group.scope} className="gui-mem-group">
											<div className="gui-mem-group-title">
												{group.scope === "thread"
													? t("agents.memoryScopeThread")
													: group.scope === "global"
														? t("agents.memoryScopeGlobal")
														: t("agents.memoryScopeProject")}
											</div>
											{group.rows.map(entry => (
												<div key={entry.id} className="gui-mem-entry" role="listitem">
													<span className="gui-mem-entry-text">{entry.text}</span>
													<button
														type="button"
														className="gui-mem-entry-remove"
														aria-label={t("agents.memoryForgetEntry")}
														disabled={busyId === entry.id}
														onClick={() => void remove(entry)}
													>
														<Icon name="delete-bin" className="h-3.5 w-3.5" />
													</button>
												</div>
											))}
										</div>
									))}
								</div>
							) : null}

							{error ? (
								<p className="gui-mem-note" role="alert">
									{error}
								</p>
							) : null}
						</>
					)}
				</div>

				<footer className="gui-mem-foot">
					{answer ? (
						<div className="gui-mem-answer" role="status">
							{answer}
							<button
								type="button"
								className="gui-mem-answer-dismiss"
								aria-label={t("agents.memoryDialogClose")}
								onClick={() => setAnswer(null)}
							>
								<Icon name="close" className="h-3 w-3" />
							</button>
						</div>
					) : null}
					<form
						className="gui-mem-ask"
						onSubmit={event => {
							event.preventDefault();
							void ask();
						}}
					>
						<input
							ref={inputRef}
							className="gui-mem-input"
							value={draft}
							maxLength={2000}
							disabled={phase === "loading"}
							placeholder={t("agents.memoryAskPlaceholder")}
							aria-label={t("agents.memoryAskLabel", { name: name ?? "" })}
							onChange={event => setDraft(event.target.value)}
						/>
						<button
							type="submit"
							className="gui-mem-send"
							disabled={asking || draft.trim() === ""}
							aria-label={t("agents.memoryDialogSend")}
						>
							{asking ? (
								<span className="gui-mem-spin" aria-hidden="true" />
							) : (
								<Icon name="arrow-up" className="h-4 w-4" />
							)}
						</button>
					</form>
				</footer>
			</div>
		</div>
	);
}
