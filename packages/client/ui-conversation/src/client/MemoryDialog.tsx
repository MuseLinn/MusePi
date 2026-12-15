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

import type { RpcClient } from "@musepi/client-core";
import { Markdown, t } from "@musepi/client-core";
import { morphSurfaceBack, morphSurfaceFrom } from "@musepi/client-core/src/lib/view-transition";
import { DialogFrame, Icon } from "@musepi/client-ui-primitives";
import { Pin, PinOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** Shared-surface name pairing the trigger element with `.gui-mem`. */
export const MEMORY_SUMMARY_VT_NAME = "memory-summary-dialog";

/** Open the memory dialog morphing out of its trigger (island notice, panel
 *  memory row); falls back to a plain open where morphs are unavailable. */
export function openMemorySummaryDialog(origin: HTMLElement | null | undefined, open: () => void): void {
	if (origin?.isConnected) morphSurfaceFrom(origin, MEMORY_SUMMARY_VT_NAME, open, { surfaceOnly: true });
	else open();
}

/** Close back into the trigger the dialog morph­ed from, when it is still
 *  on screen; otherwise a plain close. */
export function closeMemorySummaryDialog(origin: HTMLElement | null | undefined, close: () => void): void {
	const dialog = typeof document !== "undefined" ? document.querySelector<HTMLElement>(".gui-mem") : null;
	if (origin?.isConnected && dialog) {
		morphSurfaceBack(dialog, origin, MEMORY_SUMMARY_VT_NAME, close, { surfaceOnly: true });
	} else {
		close();
	}
}

interface MemoryEntryView {
	id: string;
	text: string;
	pinned?: boolean;
	// "bot"/"group" are real scopes (an identity root's own store) — leaving
	// them out of the union silently dropped those entries from the groups
	// below, which is how a bot's dialog showed a count over an empty body.
	scope: "project" | "thread" | "global" | "bot" | "group";
	source?: string;
	added?: string;
}

interface JournalBatchView {
	batch: string;
	at: number;
	removed: number;
	added: number;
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
	const [menuOpen, setMenuOpen] = useState(false);
	const [entriesOpen, setEntriesOpen] = useState(false);
	const [view, setView] = useState<"summary" | "journal">("summary");
	const [journal, setJournal] = useState<JournalBatchView[] | null>(null);
	const [journalBusy, setJournalBusy] = useState<string | null>(null);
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
		setMenuOpen(false);
		setEntriesOpen(false);
		setView("summary");
		setJournal(null);
		void load();
	}, [open, load]);

	const loadJournal = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const result = await rpc.request<{ batches?: JournalBatchView[] }>("memory.journal", {
				...(sessionId ? { sessionId } : {}),
				...(botId ? { botId } : {}),
			});
			setJournal(result.batches ?? []);
		} catch {
			setJournal([]);
		}
	}, [rpc, sessionId, botId]);

	const undoBatch = useCallback(
		async (batch: string): Promise<void> => {
			if (!rpc || journalBusy) return;
			setJournalBusy(batch);
			try {
				await rpc.request("memory.undoBatch", {
					batch,
					...(sessionId ? { sessionId } : {}),
					...(botId ? { botId } : {}),
				});
				await loadJournal();
				await load();
			} catch (failure) {
				setError(failure instanceof Error ? failure.message : String(failure));
			} finally {
				setJournalBusy(null);
			}
		},
		[rpc, sessionId, botId, journalBusy, loadJournal, load],
	);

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

	const togglePin = useCallback(
		async (entry: MemoryEntryView): Promise<void> => {
			if (!rpc) return;
			setBusyId(entry.id);
			try {
				await rpc.request("memory.entryEdit", {
					op: entry.pinned ? "unpin" : "pin",
					id: entry.id,
					...(sessionId ? { sessionId } : {}),
				});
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
		// The identity's own facts first (bot/group scopes), then project facts
		// the agent carries into every conversation in this workspace. Thread
		// notes are visible only here, so they read better last.
		const order: Array<MemoryEntryView["scope"]> = ["bot", "group", "project", "global", "thread"];
		return order
			.map(scope => ({ scope, rows: entries.filter(entry => entry.scope === scope) }))
			.filter(group => group.rows.length > 0);
	}, [entries]);

	// With no summary file the entries ARE the content — hiding them behind
	// the ⋯ toggle left an empty dialog over a non-empty memory.
	const showEntries = entriesOpen || !summary.trim();

	const label = t("agents.memoryDialogTitle", { name: name ?? "" });

	return (
		<DialogFrame open={open} onClose={onClose} label={label} className="gui-memory-dialog">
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
						aria-haspopup="menu"
						aria-expanded={menuOpen}
						onClick={() => setMenuOpen(value => !value)}
					>
						<Icon name="more" className="h-4 w-4" />
					</button>
					{menuOpen ? (
						<div className="gui-mem-menu" role="menu">
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									setView("summary");
									setEntriesOpen(true);
									setMenuOpen(false);
								}}
							>
								<span>{t("agents.memoryDialogEntryList")}</span>
								<span className="gui-mem-menu-count">{entries.length}</span>
							</button>
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									setView("journal");
									setMenuOpen(false);
									void loadJournal();
								}}
							>
								<span>{t("agents.memoryJournalTitle")}</span>
							</button>
						</div>
					) : null}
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
					) : view === "journal" ? (
						<div className="gui-mem-journal" role="list">
							{journal === null ? (
								<p className="gui-mem-note">{t("agents.botsMemoryLoading")}</p>
							) : journal.length === 0 ? (
								<p className="gui-mem-note">{t("agents.memoryJournalEmpty")}</p>
							) : (
								journal.map(batch => (
									<div key={batch.batch} className="gui-mem-journal-row" role="listitem">
										<span className="gui-mem-journal-when">{new Date(batch.at).toLocaleString()}</span>
										<span className="gui-mem-journal-counts">
											{t("agents.memoryBatchSummary", {
												removed: String(batch.removed),
												added: String(batch.added),
											})}
										</span>
										<button
											type="button"
											className="gui-btn gui-btn--sm"
											disabled={journalBusy !== null}
											onClick={() => void undoBatch(batch.batch)}
										>
											{t("agents.memoryUndoBatch")}
										</button>
									</div>
								))
							)}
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

							{showEntries && grouped.length > 0 ? (
								<div className="gui-mem-entries" role="list">
									{grouped.map(group => (
										<div key={group.scope} className="gui-mem-group">
											<div className="gui-mem-group-title">
												{group.scope === "bot"
													? t("agents.memoryScopeBot")
													: group.scope === "group"
														? t("agents.memoryScopeGroup")
														: group.scope === "thread"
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
														aria-label={
															entry.pinned ? t("agents.memoryUnpinEntry") : t("agents.memoryPinEntry")
														}
														aria-pressed={entry.pinned === true}
														disabled={busyId === entry.id}
														onClick={() => void togglePin(entry)}
													>
														{entry.pinned ? (
															<PinOff size={13} aria-hidden />
														) : (
															<Pin size={13} aria-hidden />
														)}
													</button>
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
		</DialogFrame>
	);
}
