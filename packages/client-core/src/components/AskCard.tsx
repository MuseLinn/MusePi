import { Markdown, t } from "@musepi/client-core";
import { useTwoPhaseEnter } from "@musepi/client-core/src/lib/use-two-phase-enter";
import { Icon } from "@musepi/client-ui-primitives";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { FoldHead } from "./DockFold";

/** Enter-submit guard for the ask textareas (ZCode absorption #3): IME
 *  composition must never submit (peer Composer's shouldSubmitOnEnter
 *  parity), and Shift+Enter always means newline. */
function shouldSubmitAskEnter(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
	return e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing;
}

const ASK_TEXTAREA_MAX_LINES = 5;

/** Auto-growing textarea for ask answers: grows with the text up to
 *  ASK_TEXTAREA_MAX_LINES, then scrolls internally — the card is never
 *  pushed past its 5-line cap. Replaces the four single-line <input>s
 *  (ZCode absorption #3: 问答卡换行输入). */
function AskTextarea(props: {
	value: string;
	onChange: (value: string) => void;
	onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
	placeholder: string;
	textareaRef?: RefObject<HTMLTextAreaElement | null>;
}): ReactNode {
	const localRef = useRef<HTMLTextAreaElement | null>(null);
	const setRefs = (el: HTMLTextAreaElement | null): void => {
		localRef.current = el;
		if (props.textareaRef) props.textareaRef.current = el;
	};
	// Autogrow: re-measure from 0 so shrink-on-delete actually shrinks;
	// the CSS max-height + overflow-y:auto cap the box at 5 lines.
	useEffect(() => {
		const el = localRef.current;
		if (!el) return;
		const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight) || 20;
		const max = lineHeight * ASK_TEXTAREA_MAX_LINES;
		el.style.height = "0px";
		el.style.height = `${Math.min(el.scrollHeight, max)}px`;
	}, [props.value]);
	return (
		<textarea
			ref={setRefs}
			rows={1}
			className="gui-input gui-ask-textarea w-full"
			value={props.value}
			placeholder={props.placeholder}
			spellCheck={false}
			onChange={e => props.onChange(e.target.value)}
			onKeyDown={props.onKeyDown}
		/>
	);
}

/** One option inside a multi-question dialog question. */
export interface AskDialogOption {
	label: string;
	description?: string;
	preview?: string;
}

/** One question inside a multi-question ask dialog (mode "dialog"). */
export interface AskDialogQuestion {
	id: string;
	question: string;
	header?: string;
	options: AskDialogOption[];
	multi?: boolean;
	recommended?: number;
}

/** Per-question answer submitted back to session.askAnswer (dialog mode). */
export interface AskDialogResultItem {
	id: string;
	question: string;
	options: string[];
	multi: boolean;
	selectedOptions: string[];
	customInput?: string;
	note?: string;
	timedOut?: boolean;
}

/** Ask dialog answer: submit carries per-question results, chat hands off
 *  to the chat loop, null cancels. */
export type AskDialogAnswer = { kind: "submit"; results: AskDialogResultItem[] } | { kind: "chat" };

/** One pending ask question pushed by the daemon (TUI ask parity). */
export interface AskRequest {
	requestId: string;
	title: string;
	options: string[] | null;
	multi: boolean;
	mode: "select" | "input" | "dialog";
	/** Multi-question dialog payload (mode === "dialog"). */
	questions: AskDialogQuestion[] | null;
	/** Caller-requested UI timeout (dialogOptions.timeout): the card counts
	 *  down and submits fallback answers at expiry (TUI dialog parity). */
	timeoutMs?: number;
	/** Select-mode initial cursor: also the timeout fallback choice. */
	initialIndex?: number;
	/** Caller footer hint (dialogOptions.helpText), shown muted under the title. */
	helpText?: string;
	/** Select-mode option indices that cannot be selected (dimmed, skipped
	 *  by the timeout fallback). */
	disabledIndices?: readonly number[];
}

/** Answer shape routed to session.askAnswer: a label/text for select/input,
 *  the full AskDialogAnswer for dialog mode, null cancels. */
export type AskAnswer = string | AskDialogAnswer | null;

/** Multi-question dialog answer sent to session.askAnswer. */
export interface AskDialogSubmit {
	kind: "submit";
	results: AskDialogResultItem[];
}

/** One compact keyboard hint strip (single source for keycaps so the card
 *  never duplicates Enter / Esc markup across modes). */
function AskKbdHint({ items }: { items: ReadonlyArray<{ key: string; label: string }> }): ReactNode {
	return (
		<span className="gui-ask-kbd-hint" aria-hidden>
			{items.map(item => (
				<span className="gui-ask-kbd-pair" key={`${item.key}:${item.label}`}>
					<kbd>{item.key}</kbd>
					{item.label}
				</span>
			))}
		</span>
	);
}

function AskFooter({
	hints,
	leading,
	actions,
}: {
	hints: ReadonlyArray<{ key: string; label: string }>;
	leading?: ReactNode;
	actions?: ReactNode;
}): ReactNode {
	return (
		<div className="gui-ask-footer">
			<div className="gui-ask-footer-meta">
				{leading}
				<AskKbdHint items={hints} />
			</div>
			{actions && <div className="gui-ask-footer-actions">{actions}</div>}
		</div>
	);
}

function askHints(showTabNav: boolean, submitLabel: string): Array<{ key: string; label: string }> {
	const base = [
		{ key: "Enter", label: submitLabel },
		{ key: "Esc", label: t("settings.cancel") },
	];
	return showTabNav ? [{ key: "← →", label: t("settings.switchQuestion") }, ...base] : base;
}

/** localStorage key for in-flight multi-question draft answers — survives
 *  session switches/relaunches until the ask resolves (openchamber
 *  QuestionCard parity: re-opening the same card restores selections). */
const draftKey = (requestId: string): string => `musepi-gui-ask-draft:${requestId}`;

interface AnswerState {
	selected: string[];
	custom: string;
	otherMode: boolean;
	/** Row-bound note (TUI ask-dialog parity): free text anchored to one
	 *  option row (`option:<index>`) or the Other row ("other"); travels as
	 *  AskDialogResultItem.note only while its anchor row stays selected. */
	note: string;
	/** Note editor open (toggled by the row note button / `n` key). */
	noteOpen: boolean;
	/** Row the note is anchored to; null until a note editor opens. */
	noteRowKey: string | null;
}

function initialAnswers(questions: AskDialogQuestion[]): AnswerState[] {
	return questions.map(q => ({
		selected:
			q.recommended !== undefined && q.recommended >= 0 && q.recommended < q.options.length
				? [q.options[q.recommended]?.label ?? ""].filter(Boolean)
				: [],
		custom: "",
		otherMode: false,
		note: "",
		noteOpen: false,
		noteRowKey: null,
	}));
}

function loadDraft(requestId: string): AnswerState[] | null {
	try {
		const raw = localStorage.getItem(draftKey(requestId));
		if (!raw) return null;
		const parsed = JSON.parse(raw) as AnswerState[];
		if (!Array.isArray(parsed)) return null;
		// Drafts written before row-bound notes lack noteRowKey — normalize.
		return parsed.map(a => ({ ...a, noteRowKey: a.noteRowKey ?? null }));
	} catch {
		return null;
	}
}

function saveDraft(requestId: string, answers: AnswerState[]): void {
	try {
		localStorage.setItem(draftKey(requestId), JSON.stringify(answers));
	} catch {
		// storage full/denied — draft persistence is best-effort
	}
}

function clearDraft(requestId: string): void {
	try {
		localStorage.removeItem(draftKey(requestId));
	} catch {
		// ignore
	}
}

/**
 * Ask card (TUI ask parity): the agent asks a question mid-run. Two shapes:
 * - select/input (single): option rows or free-text input.
 * - dialog (multi-question): each question is a tab plus a Submit tab
 *   (openchamber QuestionCard parity) — per-question option/multi/Other
 *   selection, summary review, one submit for the whole set.
 *
 * Rendered as a floating card INSIDE the composer wrap (openchamber
 * QuestionCard / proma AskUserBanner parity) — above the input, never a
 * centered modal: no backdrop, no focus trap, Escape cancels.
 */
export function AskCard({
	ask,
	onAnswer,
	collapsed = false,
	onToggleCollapsed,
	badge,
}: {
	ask: AskRequest;
	onAnswer(answer: AskAnswer): void;
	/** Fold the body behind a one-line header (a docked card the person is not
	 *  answering yet must not cover the transcript). Pending cards start open. */
	collapsed?: boolean;
	/** Present when the header is clickable to fold/unfold. */
	onToggleCollapsed?(): void;
	/** Optional queue marker ("2 / 3") shown beside the title. */
	badge?: string;
}): ReactNode {
	const [custom, setCustom] = useState("");
	const [otherMode, setOtherMode] = useState(false);
	const inputRef = useRef<HTMLTextAreaElement | null>(null);
	const noteInputRef = useRef<HTMLTextAreaElement | null>(null);
	const [answers, setAnswers] = useState<AnswerState[]>(() => {
		if (ask.mode !== "dialog") return [];
		// Restore an in-flight draft (session switch / relaunch) when the
		// question set still matches; otherwise start fresh.
		const draft = loadDraft(ask.requestId);
		const questions = ask.questions ?? [];
		if (draft && Array.isArray(draft) && draft.length === questions.length) return draft;
		return initialAnswers(questions);
	});
	const [activeTab, setActiveTab] = useState(0);
	// Exit animation: answering/cancelling first plays the card's closing
	// animation, then calls onAnswer (the parent unmounts on that call). The
	// ref guards double-fires (Escape while a closing is in flight).
	const [closing, setClosing] = useState(false);
	const closingRef = useRef(false);
	// Two-phase enter (frost composites before the fade — useTwoPhaseEnter
	// contract). The host conditionally mounts on ask arrival; the answer
	// resolves the daemon promise and unmounts immediately.
	const enteredCls = useTwoPhaseEnter(true);
	// onAnswer identity changes every parent render; keep the listener bound
	// once via ref so Escape never goes stale.
	const onAnswerRef = useRef(onAnswer);
	onAnswerRef.current = onAnswer;
	const askRef = useRef(ask);
	askRef.current = ask;
	closingRef.current = closing;

	const isDialog = ask.mode === "dialog";
	const questions = ask.questions ?? [];
	const isSubmitTabRef = useRef(false);

	useEffect(() => {
		setCustom("");
		setOtherMode(false);
		setActiveTab(0);
		if (isDialog) {
			const draft = loadDraft(ask.requestId);
			if (draft && Array.isArray(draft) && draft.length === questions.length) setAnswers(draft);
			else setAnswers(initialAnswers(questions));
		} else {
			setAnswers([]);
		}
	}, [ask.requestId, isDialog]); // eslint-disable-line react-hooks/exhaustive-deps

	// Persist dialog answers as a draft — the card may unmount on session
	// switch and remount later with the same requestId.
	useEffect(() => {
		if (!isDialog) return;
		if (answers.length === 0) return;
		saveDraft(ask.requestId, answers);
	}, [isDialog, answers, ask.requestId]);

	useEffect(() => {
		if (otherMode || ask.mode === "input") inputRef.current?.focus();
	}, [otherMode, ask.mode, ask.requestId]);

	// Keyboard navigation (non-modal: only Escape always cancels; ←/→ and
	// Enter apply to the dialog card and never fire while typing in an input).
	const activeTabRef = useRef(activeTab);
	activeTabRef.current = activeTab;
	const answersRef = useRef(answers);
	answersRef.current = answers;
	const questionsRef = useRef(questions);
	questionsRef.current = questions;
	// submitDialog is defined later in the component body — assign after it.
	const submitDialogRef = useRef<() => void>(() => {});
	// Timeout fallback handler — assigned after submitDialog below; the
	// countdown effect calls through this ref so it always sees fresh state.
	const timeoutHandlerRef = useRef<() => void>(() => {});
	// Toggle the current question's note editor (`n` key). Assigned after
	// toggleNote is defined.
	const toggleNoteRef = useRef<(qIndex: number, rowKey: string) => void>(() => {});

	useEffect(() => {
		const onKey = (e: globalThis.KeyboardEvent): void => {
			if (e.key === "Escape") {
				// Claim the key (lib/escape-stop): unclaimed Escape interrupts
				// the running turn.
				e.preventDefault();
				if (!closingRef.current) closeRef.current(null);
				return;
			}
			// Typing in an input/textarea owns its keys.
			const target = e.target as HTMLElement | null;
			if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
			const mode = askRef.current.mode;
			if (mode !== "dialog") return;
			const qs = questionsRef.current;
			const tab = activeTabRef.current;
			const total = qs.length + 1;
			if (e.key === "ArrowLeft") {
				// No tab bar on single-question — arrow keys have nothing to
				// move between.
				if (qs.length <= 1) return;
				e.preventDefault();
				setActiveTab(Math.max(0, tab - 1));
			} else if (e.key === "ArrowRight") {
				if (qs.length <= 1) return;
				e.preventDefault();
				setActiveTab(Math.min(total - 1, tab + 1));
			} else if (e.key === "Enter") {
				// Single question (no tab bar): Enter submits directly when
				// answered. Multi-question: only on the Submit tab.
				const onSubmitTab = tab === qs.length;
				if (qs.length > 1 && !onSubmitTab) return;
				e.preventDefault();
				const allAnswered = qs.every((_, i) => {
					const a = answersRef.current[i];
					if (!a) return false;
					return a.otherMode ? a.custom.trim().length > 0 : a.selected.length > 0;
				});
				if (allAnswered) submitDialogRef.current();
			} else if (e.key.toLowerCase() === "n" && !isSubmitTabRef.current) {
				// `n` toggles the note editor anchored to the selected row
				// (first selected), else Other, else the first option (TUI
				// cursor-row parity approximated without a cursor).
				e.preventDefault();
				const a = answersRef.current[tab];
				let rowKey = "other";
				if (a && !a.otherMode) {
					const selIdx = a.selected.length > 0 ? qs[tab]?.options.findIndex(o => o.label === a.selected[0]) : 0;
					rowKey = `option:${Math.max(0, selIdx ?? 0)}`;
				}
				toggleNoteRef.current(tab, rowKey);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	// Caller-requested timeout countdown (TUI dialog parity): the GUI owns
	// the deadline — at expiry it submits fallback answers (dialog: fill
	// unanswered questions from their recommended option, marked timedOut;
	// select: the initialIndex option; input: cancel). The daemon bridge
	// only backstops at timeout + grace if this surface is gone.
	const [remainingMs, setRemainingMs] = useState<number | null>(null);
	useEffect(() => {
		const timeoutMs = ask.timeoutMs;
		if (!timeoutMs || timeoutMs <= 0) {
			setRemainingMs(null);
			return;
		}
		const deadline = Date.now() + timeoutMs;
		setRemainingMs(timeoutMs);
		const iv = window.setInterval(() => {
			const left = deadline - Date.now();
			if (left <= 0) {
				window.clearInterval(iv);
				setRemainingMs(0);
				timeoutHandlerRef.current();
			} else {
				setRemainingMs(left);
			}
		}, 250);
		return () => window.clearInterval(iv);
	}, [ask.requestId, ask.timeoutMs]);

	const isOther = (label: string): boolean => /^other\b/i.test(label.trim());

	// ── Dialog (multi-question) ──────────────────────────────────────────
	const totalTabs = questions.length + 1; // questions + Submit
	const isSubmitTab = isDialog && activeTab === questions.length;
	isSubmitTabRef.current = isSubmitTab;
	const currentQuestion = isDialog && !isSubmitTab ? questions[activeTab] : null;
	const currentAnswer = isDialog && !isSubmitTab ? answers[activeTab] : null;

	const setAnswerAt = (index: number, patch: Partial<AnswerState>): void => {
		setAnswers(prev => {
			const next = prev.slice();
			next[index] = { ...next[index]!, ...patch };
			return next;
		});
	};

	const toggleOption = (qIndex: number, label: string): void => {
		const q = questions[qIndex];
		const a = answers[qIndex];
		if (!q || !a) return;
		const rowKey = `option:${q.options.findIndex(o => o.label === label)}`;
		const patch: Partial<AnswerState> = { otherMode: false };
		if (q.multi) {
			const deselecting = a.selected.includes(label);
			patch.selected = deselecting ? a.selected.filter(x => x !== label) : [...a.selected, label];
			// TUI clearNoteIfRow: deselecting the anchored row drops its note.
			if (deselecting && a.noteRowKey === rowKey) {
				Object.assign(patch, { note: "", noteRowKey: null, noteOpen: false });
			}
		} else {
			patch.selected = [label];
			// TUI clearNoteUnlessRow: choosing another row drops an elsewhere note.
			if (a.noteRowKey && a.noteRowKey !== rowKey) {
				Object.assign(patch, { note: "", noteRowKey: null, noteOpen: false });
			}
		}
		setAnswerAt(qIndex, patch);
	};

	const enterOther = (qIndex: number): void => {
		const a = answers[qIndex];
		setAnswerAt(qIndex, {
			otherMode: true,
			selected: [],
			...(a?.noteRowKey && a.noteRowKey !== "other" ? { note: "", noteRowKey: null, noteOpen: false } : {}),
		});
		setActiveTab(qIndex);
		requestAnimationFrame(() => inputRef.current?.focus());
	};

	const setOtherText = (qIndex: number, value: string): void => {
		setAnswerAt(qIndex, { custom: value });
	};

	const hasAnswer = (i: number): boolean => {
		const a = answers[i];
		if (!a) return false;
		return a.otherMode ? a.custom.trim().length > 0 : a.selected.length > 0;
	};

	// Uniform close: play the card's exit animation, then deliver the answer
	// (the parent unmounts on that call). Double-fires are ignored while the
	// closing animation is in flight.
	const closeRef = useRef<(answer: AskAnswer) => void>(() => {});
	closeRef.current = (answer: AskAnswer): void => {
		if (closingRef.current) return;
		closingRef.current = true;
		setClosing(true);
		// 140ms exit animation (gui-ask-pop-out), then resolve.
		window.setTimeout(() => onAnswerRef.current(answer), 150);
	};

	// Shared result builder: `fillTimedOut` marks unanswered questions with
	// their recommended-option fallback (timeout expiry path, TUI parity).
	// A row-bound note serializes only while its anchor row is part of the
	// final answer (TUI noteRowKey semantics): selected option, or Other
	// with a non-empty custom answer.
	const effectiveNote = (
		a: AnswerState | undefined,
		q: AskDialogQuestion,
		selectedLabels: string[],
		otherActive: boolean,
	): string | undefined => {
		if (!a?.note.trim() || !a.noteRowKey) return undefined;
		if (a.noteRowKey === "other") return otherActive ? a.note.trim() : undefined;
		const match = /^option:(\d+)$/.exec(a.noteRowKey);
		const label = match ? q.options[Number(match[1])]?.label : undefined;
		return label && selectedLabels.includes(label) ? a.note.trim() : undefined;
	};

	const buildResults = (fillTimedOut: boolean): AskDialogResultItem[] =>
		questions.map((q, i) => {
			const a = answers[i];
			const answered = a ? (a.otherMode ? a.custom.trim().length > 0 : a.selected.length > 0) : false;
			const base = {
				id: q.id,
				question: q.question,
				options: q.options.map(o => o.label),
				multi: q.multi ?? false,
			};
			if (!answered && fillTimedOut && q.options.length > 0) {
				const fbIndex = Math.min(Math.max(q.recommended ?? 0, 0), q.options.length - 1);
				const selectedOptions = [q.options[fbIndex]!.label];
				const note = effectiveNote(a, q, selectedOptions, false);
				return {
					...base,
					selectedOptions,
					...(note ? { note } : {}),
					timedOut: true,
				};
			}
			const selectedOptions = a?.otherMode ? [] : (a?.selected ?? []);
			const note = effectiveNote(a, q, selectedOptions, !!a?.otherMode && a.custom.trim().length > 0);
			return {
				...base,
				selectedOptions,
				...(a?.otherMode && a.custom.trim() ? { customInput: a.custom.trim() } : {}),
				...(note ? { note } : {}),
			};
		});

	const submitDialog = (): void => {
		if (closingRef.current) return;
		clearDraft(ask.requestId);
		closeRef.current({ kind: "submit", results: buildResults(false) } satisfies AskDialogSubmit);
	};
	submitDialogRef.current = submitDialog;

	// Timeout expiry (assigned every render, sees fresh answers): dialog
	// submits with timed-out fallback fills; select auto-answers its
	// initialIndex option; input cancels. The daemon backstop at
	// timeout + grace only fires when this surface is gone.
	timeoutHandlerRef.current = () => {
		if (closingRef.current) return;
		if (isDialog) {
			clearDraft(ask.requestId);
			closeRef.current({ kind: "submit", results: buildResults(true) } satisfies AskDialogSubmit);
		} else if (ask.mode === "select") {
			const opts = ask.options ?? [];
			const disabled = new Set(ask.disabledIndices ?? []);
			let idx = Math.min(Math.max(ask.initialIndex ?? 0, 0), Math.max(0, opts.length - 1));
			if (disabled.has(idx)) idx = opts.findIndex((_, i) => !disabled.has(i));
			if (idx < 0) {
				answerAndClear(null);
				return;
			}
			answerAndClear(opts[idx]!);
		} else {
			answerAndClear(null);
		}
	};

	// Toggle the note editor anchored to one row (TUI row-bound note parity):
	// re-clicking the anchored row closes; anchoring elsewhere starts fresh.
	const toggleNote = (qIndex: number, rowKey: string): void => {
		const a = answers[qIndex];
		if (!a) return;
		if (a.noteOpen && a.noteRowKey === rowKey) {
			setAnswerAt(qIndex, { noteOpen: false });
			return;
		}
		setAnswerAt(qIndex, { noteOpen: true, noteRowKey: rowKey, note: a.noteRowKey === rowKey ? a.note : "" });
		requestAnimationFrame(() => noteInputRef.current?.focus());
	};
	toggleNoteRef.current = toggleNote;

	// Answer with a wrapped callback: dialog submit clears the draft; cancel
	// (null) clears it too — a resolved ask never restores stale selections.
	const answerAndClear = (answer: AskAnswer): void => {
		if (isDialog) clearDraft(ask.requestId);
		closeRef.current(answer);
	};

	// ── Single (select/input) ────────────────────────────────────────────
	const renderSingle = (): ReactNode => {
		if (ask.mode === "input") {
			return (
				<>
					<AskTextarea
						textareaRef={inputRef}
						value={custom}
						placeholder={t("settings.askInputPlaceholder")}
						onChange={v => setCustom(v)}
						onKeyDown={e => {
							if (shouldSubmitAskEnter(e) && custom.trim()) answerAndClear(custom.trim());
						}}
					/>
					<div className="flex justify-end gap-2">
						<button type="button" className="gui-btn" onClick={() => answerAndClear(null)}>
							{t("settings.cancel")}
						</button>
						<button
							type="button"
							className="gui-btn gui-btn-primary"
							disabled={!custom.trim()}
							onClick={() => answerAndClear(custom.trim())}
						>
							{t("settings.confirm")}
						</button>
					</div>
				</>
			);
		}
		if (otherMode) {
			return (
				<>
					<div className="gui-ask-reveal">
						<AskTextarea
							textareaRef={inputRef}
							value={custom}
							placeholder={t("settings.askInputPlaceholder")}
							onChange={v => setCustom(v)}
							onKeyDown={e => {
								if (shouldSubmitAskEnter(e) && custom.trim()) answerAndClear(custom.trim());
							}}
						/>
					</div>
					<div className="flex justify-end gap-2">
						<button type="button" className="gui-btn" onClick={() => setOtherMode(false)}>
							{t("settings.back")}
						</button>
						<button
							type="button"
							className="gui-btn gui-btn-primary"
							disabled={!custom.trim()}
							onClick={() => answerAndClear(custom.trim())}
						>
							{t("settings.confirm")}
						</button>
					</div>
				</>
			);
		}
		return (
			<>
				<div className="gui-ask-opts">
					{(ask.options ?? []).map((label, i) => {
						const disabled = ask.disabledIndices?.includes(i) === true;
						const other = isOther(label);
						return (
							<button
								key={label}
								type="button"
								className={`gui-ask-opt${disabled ? " gui-ask-opt--disabled" : ""}`}
								disabled={disabled}
								onClick={() => {
									if (other) setOtherMode(true);
									else answerAndClear(label);
								}}
							>
								<span className="gui-ask-opt-check" aria-hidden="true">
									{other ? (
										<Icon name="pencil" className="h-3 w-3 opacity-75" />
									) : (
										<span className="gui-ask-opt-ring" />
									)}
								</span>
								<span className="gui-ask-opt-content">
									<span className="gui-ask-opt-label">
										<span>{other ? t("settings.askOtherOption") : label}</span>
									</span>
								</span>
							</button>
						);
					})}
				</div>
				<AskFooter
					hints={[{ key: "Esc", label: t("settings.cancel") }]}
					actions={
						<button type="button" className="gui-btn" onClick={() => answerAndClear(null)}>
							{t("settings.cancel")}
						</button>
					}
				/>
			</>
		);
	};

	// ── Dialog body ──────────────────────────────────────────────────────
	const renderDialogBody = (): ReactNode => {
		if (isSubmitTab) {
			return (
				<div className="gui-ask-summary">
					{questions.map((q, i) => (
						<button
							key={q.id}
							type="button"
							className={`gui-ask-summary-row${hasAnswer(i) ? "" : " gui-ask-summary-row--empty"}`}
							onClick={() => setActiveTab(i)}
						>
							<span className="gui-ask-summary-q">{q.header?.trim() || q.question}</span>
							<span className="gui-ask-summary-a">
								{hasAnswer(i)
									? answers[i]?.otherMode
										? answers[i]?.custom.trim()
										: answers[i]?.selected.join(", ")
									: t("settings.noAnswer")}
							</span>
						</button>
					))}
					<AskFooter
						hints={askHints(true, t("settings.submit2"))}
						actions={
							<>
								<button type="button" className="gui-btn" onClick={() => answerAndClear(null)}>
									{t("settings.cancel")}
								</button>
								<button
									type="button"
									className="gui-btn gui-btn-primary"
									disabled={questions.some((_, i) => !hasAnswer(i))}
									onClick={submitDialog}
								>
									{t("settings.submit2")}
								</button>
							</>
						}
					/>
				</div>
			);
		}
		const q = currentQuestion;
		const a = currentAnswer;
		if (!q || !a) return null;
		// Preview pane (harness ask parity): when any option carries a
		// markdown preview, the question renders left options + right preview.
		// Shows the selected option's preview, falling back to the
		// recommended option, then the first preview-bearing option.
		const previewOption =
			q.options.find(o => a.selected.includes(o.label) && o.preview?.trim()) ??
			(q.recommended !== undefined && q.recommended >= 0 ? q.options[q.recommended] : undefined) ??
			q.options.find(o => o.preview?.trim());
		const hasPreview = q.options.some(o => o.preview?.trim());
		const previewText = previewOption?.preview?.trim() ?? "";
		const qIndex = questions.indexOf(q);
		const optionsCol = (
			<>
				{q.multi && <div className="gui-ask-multi-hint">{t("settings.selectMultiple")}</div>}
				<div className={`gui-ask-opts${hasPreview ? " gui-ask-opts--preview" : ""}`}>
					{q.options.map((opt, optIndex) => {
						const selected = a.selected.includes(opt.label);
						const recommended = q.recommended === optIndex;
						const hasOptPreview = !!opt.preview?.trim();
						const rowKey = `option:${optIndex}`;
						const noteAnchored = a.noteRowKey === rowKey;
						const noteOpenHere = a.noteOpen && noteAnchored;
						return (
							<div className="gui-ask-opt-wrap" key={opt.label}>
								<div className="gui-ask-opt-main">
									<button
										type="button"
										aria-pressed={selected}
										className={`gui-ask-opt${selected ? " gui-ask-opt--selected" : ""}${
											hasPreview && hasOptPreview && previewOption === opt ? " gui-ask-opt--previewed" : ""
										}${recommended ? " gui-ask-opt--rec" : ""}`}
										onClick={() => toggleOption(qIndex, opt.label)}
									>
										<span
											className={`gui-ask-opt-check${selected ? " gui-ask-opt-check--on" : ""}${
												q.multi ? " gui-ask-opt-check--multi" : ""
											}`}
											aria-hidden="true"
										>
											{q.multi ? (
												selected ? (
													<Icon name="checkbox-multiple" className="h-3.5 w-3.5" />
												) : (
													<span className="gui-ask-opt-box" />
												)
											) : selected ? (
												<Icon name="checkbox-circle" className="h-3.5 w-3.5" />
											) : (
												<span className="gui-ask-opt-ring" />
											)}
										</span>
										<span className="gui-ask-opt-content">
											<span className="gui-ask-opt-label">
												<span>{opt.label}</span>
												{recommended && (
													<span className="gui-ask-opt-rec-pill">{t("composer.recommended")}</span>
												)}
												{hasOptPreview && !hasPreview && (
													<span className="gui-ask-opt-preview-tag" title={opt.preview}>
														<Icon name="eye" className="h-3 w-3" />
													</span>
												)}
											</span>
											{opt.description && <span className="gui-ask-opt-desc">{opt.description}</span>}
										</span>
									</button>
									<button
										type="button"
										className={`gui-ask-row-note-btn${noteAnchored && a.note.trim() ? " gui-ask-row-note-btn--filled" : ""}${
											noteOpenHere ? " gui-ask-row-note-btn--open" : ""
										}`}
										aria-label={t("settings.addNote")}
										title={`${t("settings.addNote")} (N)`}
										onClick={() => toggleNote(qIndex, rowKey)}
									>
										<Icon name="sticky-note" className="h-3.5 w-3.5" />
									</button>
								</div>
								{noteOpenHere && (
									<div className="gui-ask-note-editor">
										<AskTextarea
											textareaRef={noteInputRef}
											value={a.note}
											placeholder={t("settings.notePlaceholder")}
											onChange={value => setAnswerAt(qIndex, { note: value })}
											onKeyDown={e => {
												if (shouldSubmitAskEnter(e)) toggleNote(qIndex, rowKey);
											}}
										/>
									</div>
								)}
								{!noteOpenHere && noteAnchored && a.note.trim() && (
									<div className="gui-ask-note-line">
										<Icon name="sticky-note" className="h-3 w-3 flex-none" />
										<span>{a.note}</span>
									</div>
								)}
							</div>
						);
					})}
					<div className="gui-ask-opt-wrap">
						<div className="gui-ask-opt-main">
							<button
								type="button"
								aria-pressed={a.otherMode}
								className={`gui-ask-opt gui-ask-opt--other${a.otherMode ? " gui-ask-opt--selected" : ""}`}
								onClick={() => enterOther(qIndex)}
							>
								<span
									className={`gui-ask-opt-check${a.otherMode ? " gui-ask-opt-check--on" : ""}`}
									aria-hidden="true"
								>
									<Icon name="pencil" className="h-3 w-3" />
								</span>
								<span className="gui-ask-opt-content">
									<span className="gui-ask-opt-label">
										<span>{t("settings.askOtherOption")}</span>
									</span>
								</span>
							</button>
							<button
								type="button"
								className={`gui-ask-row-note-btn${a.noteRowKey === "other" && a.note.trim() ? " gui-ask-row-note-btn--filled" : ""}${
									a.noteOpen && a.noteRowKey === "other" ? " gui-ask-row-note-btn--open" : ""
								}`}
								aria-label={t("settings.addNote")}
								title={`${t("settings.addNote")} (N)`}
								onClick={() => toggleNote(qIndex, "other")}
							>
								<Icon name="sticky-note" className="h-3.5 w-3.5" />
							</button>
						</div>
						{a.otherMode && (
							<div className="gui-ask-reveal">
								<AskTextarea
									textareaRef={inputRef}
									value={a.custom}
									placeholder={t("settings.askInputPlaceholder")}
									onChange={value => setOtherText(qIndex, value)}
									onKeyDown={e => {
										if (!shouldSubmitAskEnter(e)) return;
										e.preventDefault();
										if (questions.length === 1) {
											if (a.custom.trim()) submitDialog();
										} else if (a.custom.trim()) {
											setActiveTab(qIndex + 1);
										}
									}}
								/>
							</div>
						)}
						{a.noteOpen && a.noteRowKey === "other" && (
							<div className="gui-ask-note-editor">
								<AskTextarea
									textareaRef={noteInputRef}
									value={a.note}
									placeholder={t("settings.notePlaceholder")}
									onChange={value => setAnswerAt(qIndex, { note: value })}
									onKeyDown={e => {
										if (shouldSubmitAskEnter(e)) toggleNote(qIndex, "other");
									}}
								/>
							</div>
						)}
						{!(a.noteOpen && a.noteRowKey === "other") && a.noteRowKey === "other" && a.note.trim() && (
							<div className="gui-ask-note-line">
								<Icon name="sticky-note" className="h-3 w-3 flex-none" />
								<span>{a.note}</span>
							</div>
						)}
					</div>
				</div>
				{/* Footer lives outside .gui-ask-opts so Submit / Cancel / Chat
				 * about this never scroll out of reach behind long descriptions. */}
				<AskFooter
					leading={
						<button
							type="button"
							className="gui-ask-chat-btn"
							onClick={() => answerAndClear({ kind: "chat" })}
							title={t("settings.chatAbout")}
						>
							<Icon name="chat-1" className="h-3 w-3" />
							<span>{t("settings.chatAbout")}</span>
						</button>
					}
					hints={
						totalTabs > 2 ? askHints(true, t("settings.submitSummary")) : askHints(false, t("settings.submit2"))
					}
					actions={
						<>
							<button type="button" className="gui-btn" onClick={() => answerAndClear(null)}>
								{t("settings.cancel")}
							</button>
							{questions.length === 1 ? (
								<button
									type="button"
									className="gui-btn gui-btn-primary"
									disabled={!hasAnswer(qIndex)}
									onClick={submitDialog}
								>
									{t("settings.submit2")}
								</button>
							) : questions.every((_, i) => hasAnswer(i)) ? (
								<button
									type="button"
									className="gui-btn gui-btn-primary"
									onClick={() => setActiveTab(questions.length)}
								>
									{t("settings.submit2")}
								</button>
							) : (
								<button
									type="button"
									className="gui-btn gui-btn-primary"
									disabled={!hasAnswer(qIndex)}
									onClick={() => setActiveTab(Math.min(qIndex + 1, questions.length))}
								>
									{t("settings.next")}
								</button>
							)}
						</>
					}
				/>
			</>
		);
		if (!hasPreview) return optionsCol;
		return (
			<div className="gui-ask-dialog-preview">
				<div className="gui-ask-dialog-preview-left">{optionsCol}</div>
				<div className="gui-ask-dialog-preview-pane">
					{previewText ? (
						<Markdown text={previewText} />
					) : (
						<span className="gui-ask-dialog-preview-empty">{t("settings.previewEmpty")}</span>
					)}
				</div>
			</div>
		);
	};

	const totalSeconds = remainingMs === null ? null : Math.max(0, Math.ceil(remainingMs / 1000));
	const countdownText =
		totalSeconds === null ? null : `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;

	return (
		<div
			className={`gui-ask-card gui-liquid-glass gui-ask-card--question${enteredCls ? " gui-ask-card--entered" : ""}${
				closing ? " gui-ask-card--closing" : ""
			}${
				isDialog && !isSubmitTab && (currentQuestion?.options.some(o => o.preview?.trim()) ?? false)
					? " gui-ask-card--preview"
					: ""
			}`}
			role="dialog"
			aria-label={ask.title}
		>
			<FoldHead
				collapsed={collapsed}
				onToggleCollapsed={onToggleCollapsed}
				badge={badge}
				leading={<Icon name="chat-1" className="h-3.5 w-3.5 flex-none opacity-70" />}
				trailing={
					<>
						{countdownText !== null && (
							<span
								className={`gui-ask-countdown${(remainingMs ?? 0) < 10_000 ? " gui-ask-countdown--urgent" : ""}`}
								aria-label={t("settings.askAutoSubmitIn", { time: countdownText })}
								title={t("settings.askAutoSubmitIn", { time: countdownText })}
							>
								{countdownText}
							</span>
						)}
						<button
							type="button"
							className="gui-ask-card-x"
							aria-label={t("settings.cancel")}
							title={t("settings.cancel")}
							onClick={() => answerAndClear(null)}
						>
							<Icon name="close" className="h-3 w-3" />
						</button>
					</>
				}
			>
				<span className="gui-ask-card-title">
					{isDialog && !isSubmitTab ? (questions[activeTab]?.question ?? ask.title) : ask.title}
				</span>
			</FoldHead>
			{!collapsed && ask.helpText && <div className="gui-ask-help">{ask.helpText}</div>}
			{collapsed ? null : isDialog ? (
				<>
					{totalTabs > 2 && (
						<div className="gui-ask-tabs" role="tablist" aria-label={t("settings.questions")}>
							{questions.map((q, i) => (
								<button
									key={q.id}
									type="button"
									role="tab"
									aria-selected={activeTab === i}
									className={`gui-ask-tab${activeTab === i ? " gui-ask-tab--active" : ""}${
										hasAnswer(i) ? " gui-ask-tab--done" : ""
									}`}
									onClick={() => setActiveTab(i)}
								>
									{q.header?.trim() || `Q${i + 1}`}
								</button>
							))}
							<button
								type="button"
								role="tab"
								aria-selected={isSubmitTab}
								className={`gui-ask-tab gui-ask-tab--submit${isSubmitTab ? " gui-ask-tab--active" : ""}`}
								onClick={() => setActiveTab(questions.length)}
							>
								<Icon name="list-check-2" className="h-3 w-3" />
								{t("settings.submit2")}
							</button>
							<span className="gui-ask-progress" aria-live="polite">
								{t("settings.answeredOfWithCountWithTotal", {
									count: String(questions.filter((_, i) => hasAnswer(i)).length),
									total: String(questions.length),
								})}
							</span>
						</div>
					)}
					{/* Keyed by the active tab so switching re-mounts the body and
					 * plays the slide/fade-in (gui-ask-body-in). */}
					<div key={activeTab} className="gui-ask-body">
						{renderDialogBody()}
					</div>
				</>
			) : (
				renderSingle()
			)}
		</div>
	);
}
