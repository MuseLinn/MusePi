import { Markdown, t } from "@musepi/client-core";
import {
	askBtwTurn,
	type BtwTurn,
	buildBtwSnippet,
	clearBtwTurns,
	createBtwThread,
	deleteBtwThread,
	dispatchInsertSideQuestionRef,
	dispatchJumpToTurn,
	formatBtwThinkingDuration,
	popOutBtwToFloating,
	promoteBtwToSession,
	renameBtwThread,
	setBtwModelOverride,
	setBtwQuote,
	stopBtwTurn,
	useBtwSessionState,
} from "@musepi/client-core/src/lib/btw-store";
import { COMPOSER_LINE_PX, COMPOSER_PAD_Y, writeComposerFormProbe } from "@musepi/client-core/src/lib/composer-form";
import { ComposerFrame, type ComposerFrameAttachment } from "@musepi/client-core/src/lib/composer-frame";
import { GuiSelect } from "@musepi/client-ui-primitives";
import {
	ArrowUpRight,
	Check,
	ChevronRight,
	Copy,
	CornerDownRight,
	CornerUpLeft,
	ExternalLink,
	Folder,
	GitBranch,
	Plus,
	SendHorizontal,
	Sparkles,
	Square,
	Trash2,
	X,
} from "lucide-react";
import {
	type FormEvent,
	type KeyboardEvent,
	memo,
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { SlotComponentProps } from "../../lib/slot-host";

interface ModelRow {
	provider: string;
	id: string;
	name?: string;
}

const EMPTY_ATTACHMENTS: ComposerFrameAttachment[] = [];
const NOOP = (): void => {};
const MAX_TEXTAREA_HEIGHT = 8 * COMPOSER_LINE_PX + COMPOSER_PAD_Y;

interface TextareaMetrics {
	lineHeight: number;
	paddingY: number;
	borderBoxDelta: number;
}

const textareaMetricsCache = new WeakMap<HTMLTextAreaElement, TextareaMetrics>();

function getTextareaMetrics(el: HTMLTextAreaElement): TextareaMetrics {
	const cached = textareaMetricsCache.get(el);
	if (cached) return cached;
	const computed = getComputedStyle(el);
	const measuredLine = Number.parseFloat(computed.lineHeight);
	const measuredPadY = Number.parseFloat(computed.paddingTop) + Number.parseFloat(computed.paddingBottom);
	const borderY =
		(Number.parseFloat(computed.borderTopWidth) || 0) + (Number.parseFloat(computed.borderBottomWidth) || 0);
	const metrics: TextareaMetrics = {
		lineHeight: Number.isFinite(measuredLine) && measuredLine > 0 ? measuredLine : COMPOSER_LINE_PX,
		paddingY: Number.isFinite(measuredPadY) && measuredPadY > 0 ? measuredPadY : COMPOSER_PAD_Y,
		borderBoxDelta: computed.boxSizing === "border-box" && Number.isFinite(borderY) && borderY > 0 ? borderY : 0,
	};
	textareaMetricsCache.set(el, metrics);
	return metrics;
}

function autosizeSideTextarea(el: HTMLTextAreaElement | null): void {
	if (!el) return;
	const metrics = getTextareaMetrics(el);
	const minHeight = COMPOSER_LINE_PX + COMPOSER_PAD_Y;
	if (el.value.length === 0) {
		writeComposerFormProbe(el, {
			contentHeight: minHeight,
			lineHeight: metrics.lineHeight,
			paddingY: metrics.paddingY,
		});
		el.style.height = `${minHeight + metrics.borderBoxDelta}px`;
		el.style.overflowY = "hidden";
		return;
	}
	el.style.transition = "none";
	el.style.height = "0px";
	const contentHeight = el.scrollHeight;
	writeComposerFormProbe(el, {
		contentHeight,
		lineHeight: metrics.lineHeight,
		paddingY: metrics.paddingY,
	});
	const target = Math.max(minHeight, Math.min(contentHeight, MAX_TEXTAREA_HEIGHT));
	el.style.height = `${target + metrics.borderBoxDelta}px`;
	el.style.overflowY = contentHeight > MAX_TEXTAREA_HEIGHT + 4 ? "auto" : "hidden";
	el.style.transition = "";
}

function BtwLiveThinkingStatus({ startedAt }: { startedAt: number | null }): ReactNode {
	const [elapsedMs, setElapsedMs] = useState(() => Math.max(0, Date.now() - (startedAt ?? Date.now())));

	useEffect(() => {
		const origin = startedAt ?? Date.now();
		setElapsedMs(Math.max(0, Date.now() - origin));
		const interval = window.setInterval(() => {
			setElapsedMs(Math.max(0, Date.now() - origin));
		}, 250);
		return () => window.clearInterval(interval);
	}, [startedAt]);

	return (
		<div className="gui-btw-loading" data-btw-thinking-live="">
			<span className="gui-btw-spinner" aria-hidden="true" />
			<span>
				{elapsedMs > 0
					? t("transcript.btwThinkingFor", {
							duration: formatBtwThinkingDuration(elapsedMs),
						})
					: t("settings.thinking")}
			</span>
		</div>
	);
}

interface SideQuestionTurnRowProps {
	turn: BtwTurn;
	index: number;
	isStreamingTurn: boolean;
	askingStartedAt: number | null;
	thinkingOpen: boolean;
	copied: boolean;
	inserted: boolean;
	onToggleThinking: (index: number) => void;
	onCopy: (turn: BtwTurn, index: number) => void;
	onInsert: (turn: BtwTurn, index: number) => void;
	onBranch: (question: string, replyText: string) => Promise<void>;
}

const SideQuestionTurnRow = memo(function SideQuestionTurnRow({
	turn,
	index,
	isStreamingTurn,
	askingStartedAt,
	thinkingOpen,
	copied,
	inserted,
	onToggleThinking,
	onCopy,
	onInsert,
	onBranch,
}: SideQuestionTurnRowProps): ReactNode {
	const isCompleted = !turn.error && turn.answer.length > 0 && !isStreamingTurn;
	const hasThinking = typeof turn.thinkingMs === "number" && !isStreamingTurn;
	const durationText = hasThinking ? formatBtwThinkingDuration(turn.thinkingMs ?? 0) : "";

	return (
		<div className="gui-btw-turn" data-btw-turn="">
			<div className="gui-btw-q">{turn.question}</div>
			{turn.error ? (
				<div className="gui-btw-error">{turn.error}</div>
			) : isStreamingTurn ? (
				<>
					<BtwLiveThinkingStatus startedAt={askingStartedAt} />
					{turn.answer.length > 0 && (
						<div className="gui-btw-a">
							<Markdown text={turn.answer} />
						</div>
					)}
				</>
			) : (
				<>
					{hasThinking && (
						<div className="gui-btw-thinking-wrap">
							<button
								type="button"
								className={`gui-btw-thinking-btn${thinkingOpen ? " gui-btw-thinking-btn--open" : ""}`}
								aria-expanded={thinkingOpen}
								data-btw-thinking-toggle=""
								onClick={() => onToggleThinking(index)}
							>
								<span>{t("transcript.btwThoughtFor", { duration: durationText })}</span>
								<ChevronRight size={12} className="gui-btw-thinking-chevron" aria-hidden="true" />
							</button>
							{thinkingOpen && (
								<div className="gui-btw-thinking-summary">
									{turn.thinkingSummary || t("transcript.btwThinkingMeta", { duration: durationText })}
								</div>
							)}
						</div>
					)}
					<div className="gui-btw-a">
						<Markdown text={turn.answer || "…"} />
					</div>
				</>
			)}
			{isCompleted && (
				<div className="gui-btw-actions" data-btw-turn-actions="">
					<button
						type="button"
						className="gui-btw-action-btn"
						data-btw-action="copy"
						title={t("transcript.btwCopyAnswer")}
						aria-label={t("transcript.btwCopyAnswer")}
						onClick={() => onCopy(turn, index)}
					>
						{copied ? <Check size={12} /> : <Copy size={12} />}
						<span>{copied ? t("transcript.btwCopied") : t("transcript.btwCopyAnswer")}</span>
					</button>
					<button
						type="button"
						className="gui-btw-action-btn gui-btw-action-btn--primary"
						data-btw-action="insert-main"
						title={t("transcript.btwInsertToMain")}
						onClick={() => onInsert(turn, index)}
					>
						{inserted ? <Check size={12} /> : <CornerUpLeft size={12} />}
						<span>{inserted ? t("transcript.btwInsertedToMain") : t("transcript.btwInsertToMain")}</span>
					</button>
					<button
						type="button"
						className="gui-btw-branch"
						data-btw-action="branch"
						title={t("transcript.branchAnswer")}
						onClick={() => void onBranch(turn.question, turn.answer)}
					>
						<GitBranch size={12} />
						<span>{t("settings.branch")}</span>
					</button>
				</div>
			)}
		</div>
	);
});

/**
 * Right-panel side question tab (`panel.tab.side-question`).
 * Shares live multi-thread state via `btw-store` with `BtwFloatingCard` and
 * `RightPanelEmptyHome`, rendering origin anchors, thinking duration readouts,
 * per-reply Copy / Insert-to-main / Branch actions, and promote-to-session.
 */
export default function SideQuestionPanelPage({ rpc, sessionId }: SlotComponentProps): ReactNode {
	const btw = useBtwSessionState(sessionId);
	const [draft, setDraft] = useState("");
	const [models, setModels] = useState<Array<{ value: string; label: string }>>([]);
	const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
	const [insertedIdx, setInsertedIdx] = useState<number | null>(null);
	const [expandedThinking, setExpandedThinking] = useState<Record<number, boolean>>({});
	const [editingTitle, setEditingTitle] = useState(false);
	const [titleDraft, setTitleDraft] = useState("");
	const [promoteMenuOpen, setPromoteMenuOpen] = useState(false);
	const [promoting, setPromoting] = useState(false);
	const taRef = useRef<HTMLTextAreaElement | null>(null);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const titleInputRef = useRef<HTMLInputElement | null>(null);
	const composingRef = useRef(false);
	const feedbackTimersRef = useRef<number[]>([]);

	const activeThread = useMemo(
		() => btw.threads.find(item => item.id === btw.activeThreadId) ?? btw.threads[0] ?? null,
		[btw.threads, btw.activeThreadId],
	);

	useEffect(() => {
		return () => {
			for (const timer of feedbackTimersRef.current) window.clearTimeout(timer);
			feedbackTimersRef.current = [];
		};
	}, []);

	useEffect(() => {
		autosizeSideTextarea(taRef.current);
	}, [draft]);

	useEffect(() => {
		const el = taRef.current;
		if (!el) return;
		let lastWidth = -1;
		const invalidateAndAutosize = (): void => {
			textareaMetricsCache.delete(el);
			autosizeSideTextarea(el);
		};
		const ro =
			typeof ResizeObserver === "function"
				? new ResizeObserver(entries => {
						const nextWidth = entries[0]?.contentRect.width ?? -1;
						if (lastWidth >= 0 && Math.abs(nextWidth - lastWidth) > 0.5) {
							lastWidth = nextWidth;
							invalidateAndAutosize();
						} else {
							lastWidth = nextWidth;
						}
					})
				: null;
		ro?.observe(el);
		window.addEventListener("resize", invalidateAndAutosize);
		return () => {
			ro?.disconnect();
			window.removeEventListener("resize", invalidateAndAutosize);
		};
	}, []);

	useEffect(() => {
		if (editingTitle) titleInputRef.current?.focus();
	}, [editingTitle]);

	// Reset expanded-thinking map when switching threads.
	useEffect(() => {
		setExpandedThinking({});
		setEditingTitle(false);
	}, [activeThread?.id]);

	useEffect(() => {
		const el = bodyRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [btw.turns.length, btw.asking]);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<ModelRow[]>("models.listAvailable", {})
			.then(rows => {
				if (!alive || !Array.isArray(rows)) return;
				setModels(
					rows
						.filter(r => r && typeof r.provider === "string" && typeof r.id === "string")
						.map(r => {
							const key = `${r.provider}/${r.id}`;
							return { value: key, label: r.name ? `${r.name} (${r.provider})` : key };
						}),
				);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);

	const submitQuestion = useCallback(async () => {
		const question = draft.trim();
		if (!question || !rpc || !sessionId || btw.asking) return;
		setDraft("");
		await askBtwTurn(
			rpc,
			sessionId,
			question,
			t("transcript.btwUnavailableNoActive"),
			t("transcript.btwFailedCheckDaemon"),
		);
	}, [draft, rpc, sessionId, btw.asking]);

	const handleSubmit = useCallback(
		(event: FormEvent) => {
			event.preventDefault();
			void submitQuestion();
		},
		[submitQuestion],
	);

	const handleKeyDown = useCallback(
		(event: KeyboardEvent<HTMLTextAreaElement>) => {
			if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
			if (event.key === "Enter" && !event.shiftKey) {
				event.preventDefault();
				void submitQuestion();
			}
		},
		[submitQuestion],
	);

	const handleBranch = useCallback(
		async (question: string, replyText: string) => {
			if (!rpc || !sessionId) return;
			try {
				await rpc.request<{ ok?: boolean } | null>("session.btwBranch", {
					sessionId,
					question,
					replyText,
				});
			} catch {
				// Keep the docked panel open if daemon rejects.
			}
		},
		[rpc, sessionId],
	);

	const handlePromote = useCallback(
		async (mode: "current" | "worktree" = "current") => {
			if (!rpc || !sessionId || btw.asking || promoting) return;
			setPromoteMenuOpen(false);
			setPromoting(true);
			try {
				const res = await promoteBtwToSession(rpc, sessionId, activeThread?.id, { mode });
				if (res.ok && res.sessionId) {
					if (mode === "worktree") {
						window.dispatchEvent(new CustomEvent("musepi-gui-projects-changed"));
					}
					window.dispatchEvent(
						new CustomEvent("musepi-gui-open-session", {
							detail: { sessionId: res.sessionId, refresh: true },
						}),
					);
				} else if (res.error || res.errorCode) {
					window.dispatchEvent(
						new CustomEvent("musepi-gui-toast", {
							detail: {
								kind: "error",
								title: t("transcript.btwPromoteFailed"),
								message:
									res.errorCode === "multi-folder"
										? t("sessions.forkWorktreeMultiFolder")
										: res.errorCode === "not-git"
											? t("sessions.forkWorktreeNotGit")
											: res.error || t("transcript.btwPromoteFailed"),
							},
						}),
					);
				}
			} finally {
				setPromoting(false);
			}
		},
		[rpc, sessionId, btw.asking, promoting, activeThread?.id],
	);

	const handleToggleThinking = useCallback((idx: number): void => {
		setExpandedThinking(prev => ({ ...prev, [idx]: !prev[idx] }));
	}, []);

	const handleCopyTurn = useCallback((turn: BtwTurn, idx: number): void => {
		void navigator.clipboard?.writeText(turn.answer).catch(() => {});
		setCopiedIdx(idx);
		const timer = window.setTimeout(() => {
			setCopiedIdx(prev => (prev === idx ? null : prev));
		}, 1500);
		feedbackTimersRef.current.push(timer);
	}, []);

	const handleInsertTurn = useCallback(
		(turn: BtwTurn, idx: number): void => {
			if (!sessionId) return;
			dispatchInsertSideQuestionRef({
				sessionId,
				threadId: activeThread?.id ?? "btw-panel",
				title: activeThread?.title ?? t("transcript.btwTabPrefix"),
				question: turn.question,
				answerSnippet: buildBtwSnippet(turn.answer, 84),
				fullAnswer: turn.answer,
			});
			setInsertedIdx(idx);
			const timer = window.setTimeout(() => {
				setInsertedIdx(prev => (prev === idx ? null : prev));
			}, 1500);
			feedbackTimersRef.current.push(timer);
		},
		[sessionId, activeThread?.id, activeThread?.title],
	);

	const handleJumpOrigin = (): void => {
		if (!sessionId || !btw.originAnchor) return;
		dispatchJumpToTurn({
			sessionId,
			turnId: btw.originAnchor.turnId,
			quoteText: btw.originAnchor.quoteText,
		});
	};

	const commitTitleEdit = (): void => {
		if (sessionId && activeThread && titleDraft.trim()) {
			renameBtwThread(sessionId, activeThread.id, titleDraft);
		}
		setEditingTitle(false);
	};

	const disabled = !rpc || !sessionId;
	const selectOptions = [{ value: "__default__", label: t("transcript.btwDefaultModel") }, ...models];
	const hasCompletedTurn = btw.turns.some(turn => !turn.error && turn.answer.trim().length > 0);
	const canSend = !disabled && !btw.asking && draft.trim().length > 0;
	const headerTitle = activeThread?.title
		? `${t("transcript.btwTabPrefix")}: ${activeThread.title}`
		: t("transcript.btwTabPrefix");

	const quoteRow =
		btw.quote && sessionId ? (
			<div className="gui-btw-quote">
				<span className="gui-btw-quote-text" title={btw.quote.text}>
					{btw.quote.text}
				</span>
				<button
					type="button"
					className="gui-btw-quote-x"
					aria-label="移除引用"
					title="移除引用"
					onClick={() => setBtwQuote(sessionId, null)}
				>
					<X size={12} />
				</button>
			</div>
		) : null;

	const footerRight =
		btw.asking && sessionId ? (
			<button
				type="button"
				className="gui-composer-send gui-composer-send--stop"
				onClick={() => stopBtwTurn(sessionId)}
				title={t("settings.stop")}
				aria-label={t("settings.stop")}
			>
				<Square size={11} fill="currentColor" />
			</button>
		) : (
			<button
				type="submit"
				className="gui-composer-send"
				disabled={!canSend}
				aria-label={t("settings.ask")}
				title={t("settings.ask")}
			>
				<SendHorizontal size={13} />
			</button>
		);

	return (
		<div className="gui-btw-panel" data-btw-panel="">
			<div className="gui-btw-head gui-btw-head--panel">
				<span className="gui-btw-icon" aria-hidden="true">
					<Sparkles size={13} />
				</span>
				{editingTitle && activeThread ? (
					<input
						ref={titleInputRef}
						className="gui-btw-title-input"
						value={titleDraft}
						aria-label={t("transcript.btwRenameThread")}
						onChange={e => setTitleDraft(e.target.value)}
						onBlur={commitTitleEdit}
						onKeyDown={e => {
							if (e.key === "Enter") {
								e.preventDefault();
								commitTitleEdit();
							} else if (e.key === "Escape") {
								e.preventDefault();
								setEditingTitle(false);
							}
						}}
					/>
				) : (
					<button
						type="button"
						className="gui-btw-title gui-btw-title-btn"
						title={activeThread ? `${headerTitle} — ${t("transcript.btwRenameThread")}` : headerTitle}
						data-btw-panel-title=""
						disabled={!activeThread}
						onClick={() => {
							if (!activeThread) return;
							setTitleDraft(activeThread.title);
							setEditingTitle(true);
						}}
					>
						{headerTitle}
					</button>
				)}
				<div className="gui-btw-model">
					<GuiSelect<string>
						ariaLabel="旁路提问模型"
						value={btw.modelOverride ?? "__default__"}
						options={selectOptions}
						onChange={next => setBtwModelOverride(sessionId, next === "__default__" ? null : next)}
					/>
				</div>
				{sessionId && (
					<div className="gui-btw-promote-wrap">
						<button
							type="button"
							className="gui-btw-x"
							data-btw-promote=""
							disabled={!hasCompletedTurn || btw.asking || promoting || !rpc}
							title={t("transcript.btwPromoteToSession")}
							aria-label={t("transcript.btwPromoteToSession")}
							aria-haspopup="menu"
							aria-expanded={promoteMenuOpen}
							onClick={() => setPromoteMenuOpen(open => !open)}
						>
							<ArrowUpRight size={14} />
						</button>
						{promoteMenuOpen && (
							<div className="gui-btw-promote-menu" role="menu" aria-label={t("transcript.btwPromoteToSession")}>
								<button
									type="button"
									className="gui-btw-promote-item"
									role="menuitem"
									data-btw-promote-mode="current"
									onClick={() => void handlePromote("current")}
								>
									<Folder size={13} aria-hidden="true" />
									<span>{t("transcript.btwPromoteContinueCurrent")}</span>
								</button>
								<button
									type="button"
									className="gui-btw-promote-item"
									role="menuitem"
									data-btw-promote-mode="worktree"
									onClick={() => void handlePromote("worktree")}
								>
									<GitBranch size={13} aria-hidden="true" />
									<span>{t("transcript.btwPromoteContinueWorktree")}</span>
								</button>
							</div>
						)}
					</div>
				)}
				{sessionId && (
					<button
						type="button"
						className="gui-btw-x"
						data-btw-new-thread=""
						title={t("transcript.btwNewThread")}
						aria-label={t("transcript.btwNewThread")}
						onClick={() => {
							createBtwThread(sessionId);
							taRef.current?.focus();
						}}
					>
						<Plus size={14} />
					</button>
				)}
				{sessionId && (
					<button
						type="button"
						className="gui-btw-x"
						title="弹出为独立浮窗"
						aria-label="弹出为浮窗"
						onClick={() => popOutBtwToFloating(sessionId)}
					>
						<ExternalLink size={13} />
					</button>
				)}
				{sessionId && (activeThread || btw.turns.length > 0) && (
					<button
						type="button"
						className="gui-btw-x"
						data-btw-delete-thread=""
						title={t("transcript.btwDeleteThread")}
						aria-label={t("transcript.btwDeleteThread")}
						onClick={() => {
							if (activeThread) deleteBtwThread(sessionId, activeThread.id);
							else clearBtwTurns(sessionId);
						}}
					>
						<Trash2 size={13} />
					</button>
				)}
			</div>

			{btw.originAnchor && (
				<div className="gui-btw-origin" data-btw-origin="">
					<div className="gui-btw-origin-head">
						<span className="gui-btw-origin-label" title={btw.originAnchor.promptPreview}>
							<CornerDownRight size={12} aria-hidden="true" />
							<span className="gui-btw-origin-text">
								{t("transcript.btwStartedFrom", { prompt: btw.originAnchor.promptPreview })}
							</span>
						</span>
						<button
							type="button"
							className="gui-btw-origin-view"
							data-btw-origin-view=""
							onClick={handleJumpOrigin}
						>
							{t("transcript.btwOriginView")}
						</button>
					</div>
					{btw.originAnchor.quoteText && (
						<blockquote className="gui-btw-origin-quote">{btw.originAnchor.quoteText}</blockquote>
					)}
				</div>
			)}

			<div className="gui-btw-body gui-btw-body--panel" ref={bodyRef}>
				{btw.turns.length === 0 ? (
					<div className="gui-btw-empty gui-btw-empty--panel">
						{disabled
							? t("transcript.sideQuestionNeedSession")
							: "在不打断主对话的情况下随时追问；与旁路浮窗实时同步，默认复用当前会话缓存。"}
					</div>
				) : (
					btw.turns.map((turn, i) => {
						const isStreamingTurn = btw.asking && i === btw.turns.length - 1;
						return (
							<SideQuestionTurnRow
								key={turn.id ?? i}
								turn={turn}
								index={i}
								isStreamingTurn={isStreamingTurn}
								askingStartedAt={isStreamingTurn ? (btw.askingStartedAt ?? null) : null}
								thinkingOpen={Boolean(expandedThinking[i])}
								copied={copiedIdx === i}
								inserted={insertedIdx === i}
								onToggleThinking={handleToggleThinking}
								onCopy={handleCopyTurn}
								onInsert={handleInsertTurn}
								onBranch={handleBranch}
							/>
						);
					})
				)}
			</div>

			<form onSubmit={handleSubmit} className="gui-btw-composer-dock">
				<ComposerFrame
					className="gui-btw-composer-frame"
					attachments={EMPTY_ATTACHMENTS}
					onRemoveAttachment={NOOP}
					onEditSketch={NOOP}
					aboveRow={quoteRow}
					footerLeft={null}
					footerRight={footerRight}
					chatInput={true}
					snow={false}
					pet={null}
					petStage={null}
					textLength={draft.length}
				>
					<div className="gui-ta-stack">
						<textarea
							ref={taRef}
							className="gui-ta"
							rows={1}
							value={draft}
							disabled={disabled || btw.asking}
							placeholder={
								disabled
									? t("transcript.sideQuestionNoSession")
									: btw.quote
										? "针对选中内容提问…"
										: t("transcript.sideQuestionPlaceholder")
							}
							onChange={event => setDraft(event.target.value)}
							onCompositionStart={() => {
								composingRef.current = true;
							}}
							onCompositionEnd={() => {
								composingRef.current = false;
							}}
							onKeyDown={handleKeyDown}
						/>
					</div>
				</ComposerFrame>
			</form>
		</div>
	);
}
