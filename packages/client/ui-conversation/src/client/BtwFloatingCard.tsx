/**
 * /btw floating side-question card (TUI parity + AGY-grade side-question UX).
 *
 * Driven by the shared per-session `btw-store` so docking into the right-panel
 * `panel.tab.side-question` tab (or popping back out) preserves every turn on
 * the same `session.ephemeralAsk` channel and optional `provider/id` model
 * override.
 *
 * Portaled to `document.body` so ancestor transform/filter animations never
 * hijack `position: fixed`. Zero rAF.
 */
import { Markdown, t } from "@musepi/client-core";
import {
	type BtwOriginAnchor,
	type BtwQuoteContext,
	type BtwTurn,
	buildBtwSnippet,
	deriveBtwThreadTitle,
	dispatchInsertSideQuestionRef,
	dispatchJumpToTurn,
	formatBtwThinkingDuration,
	getActiveFloatingBtwContext,
} from "@musepi/client-core/src/lib/btw-store";
import { GuiSelect } from "@musepi/client-ui-primitives";
import {
	Check,
	ChevronRight,
	Copy,
	CornerDownRight,
	CornerUpLeft,
	GitBranch,
	PanelRightOpen,
	Pin,
	PinOff,
	SendHorizontal,
	Sparkles,
	StopCircle,
	X,
} from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface BtwModelOption {
	value: string;
	label: string;
}

const PINNED_STORAGE_KEY = "musepi-gui-btw-pinned";
const CARD_WIDTH = 440;
const CARD_ESTIMATED_HEIGHT = 360;
const VIEWPORT_MARGIN = 14;

function readPinnedPref(): boolean {
	if (typeof localStorage === "undefined") return false;
	try {
		return localStorage.getItem(PINNED_STORAGE_KEY) === "1";
	} catch {
		return false;
	}
}

function writePinnedPref(pinned: boolean): void {
	if (typeof localStorage === "undefined") return;
	try {
		localStorage.setItem(PINNED_STORAGE_KEY, pinned ? "1" : "0");
	} catch {
		// Ignore quota / unavailable storage.
	}
}

/**
 * Compute an initial position centered over the main chat column (right above
 * the composer dock) so the floating card never collides with the right panel.
 */
function computeInitialPosition(cardWidth: number, cardHeight: number): { x: number; y: number } {
	const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
	const vh = typeof window !== "undefined" ? window.innerHeight : 800;
	const w = Math.min(cardWidth, vw - VIEWPORT_MARGIN * 2);
	const h = Math.min(cardHeight, vh - VIEWPORT_MARGIN * 2);

	let x = Math.round((vw - w) / 2);
	let y = Math.round(vh - h - 104);

	if (typeof document !== "undefined") {
		const composer =
			document.querySelector<HTMLElement>(".gui-composer-dock") ??
			document.querySelector<HTMLElement>(".gui-composer-card");
		const chatCol =
			document.querySelector<HTMLElement>(".gui-chat-col") ??
			document.querySelector<HTMLElement>(".gui-transcript-wrap");
		if (composer) {
			const rect = composer.getBoundingClientRect();
			if (rect.width > 120) {
				x = Math.round(rect.left + (rect.width - w) / 2);
				y = Math.round(rect.top - h - 16);
			}
		} else if (chatCol) {
			const rect = chatCol.getBoundingClientRect();
			if (rect.width > 120) {
				x = Math.round(rect.left + (rect.width - w) / 2);
				y = Math.round(rect.bottom - h - 104);
			}
		}
	}

	return {
		x: Math.max(VIEWPORT_MARGIN, Math.min(x, vw - w - VIEWPORT_MARGIN)),
		y: Math.max(VIEWPORT_MARGIN + 36, Math.min(y, vh - h - VIEWPORT_MARGIN)),
	};
}

export function BtwFloatingCard({
	sessionId,
	threadId,
	threadTitle,
	originAnchor,
	askingStartedAt,
	turns,
	asking,
	modelOverride,
	modelOptions = [],
	quote = null,
	onClearQuote,
	onModelChange,
	onAsk,
	onStop,
	onBranch,
	onJumpToOrigin,
	onInsertToMain,
	onDockToPanel,
	onClose,
}: {
	sessionId?: string | null;
	threadId?: string | null;
	threadTitle?: string | null;
	originAnchor?: BtwOriginAnchor | null;
	askingStartedAt?: number | null;
	turns: readonly BtwTurn[];
	asking: boolean;
	modelOverride: string | null;
	modelOptions?: readonly BtwModelOption[];
	quote?: BtwQuoteContext | null;
	onClearQuote?(): void;
	onModelChange?(model: string | null): void;
	onAsk(question: string): Promise<void> | void;
	onStop(): void;
	onBranch?: (question: string, replyText: string) => Promise<boolean>;
	onJumpToOrigin?: (anchor: BtwOriginAnchor) => void;
	onInsertToMain?: (turn: BtwTurn) => void;
	onDockToPanel?: () => void;
	onClose(): void;
}): React.ReactNode {
	const storeFallback = getActiveFloatingBtwContext();
	const effectiveSessionId = sessionId ?? storeFallback?.sessionId ?? "";
	const effectiveThreadId = threadId ?? storeFallback?.threadId ?? "btw-floating";
	const effectiveTitle =
		threadTitle ??
		storeFallback?.title ??
		deriveBtwThreadTitle(turns[0]?.question ?? quote?.text, t("transcript.btwTabPrefix"));
	const effectiveOriginAnchor = originAnchor !== undefined ? originAnchor : (storeFallback?.originAnchor ?? null);
	const effectiveAskingStart = askingStartedAt ?? storeFallback?.askingStartedAt ?? null;

	const [input, setInput] = useState("");
	const [inputFocused, setInputFocused] = useState(false);
	const [pinned, setPinned] = useState<boolean>(() => readPinnedPref());
	const [dragging, setDragging] = useState(false);
	const [entered, setEntered] = useState(false);
	const [closing, setClosing] = useState(false);
	const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
	const [insertedIdx, setInsertedIdx] = useState<number | null>(null);
	const [expandedThinking, setExpandedThinking] = useState<Record<number, boolean>>({});
	const [elapsedMs, setElapsedMs] = useState(0);
	const [pos, setPos] = useState<{ x: number; y: number }>(() =>
		computeInitialPosition(CARD_WIDTH, CARD_ESTIMATED_HEIGHT),
	);
	const cardRef = useRef<HTMLDivElement | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const dragRef = useRef<{ pointerId: number; startX: number; startY: number; origX: number; origY: number } | null>(
		null,
	);
	const closingRef = useRef(false);
	const closeTimerRef = useRef<number | null>(null);
	const feedbackTimersRef = useRef<number[]>([]);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;

	const clampPosition = useCallback((nextX: number, nextY: number): { x: number; y: number } => {
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const rect = cardRef.current?.getBoundingClientRect();
		const w = rect?.width || Math.min(CARD_WIDTH, vw - VIEWPORT_MARGIN * 2);
		const h = rect?.height || CARD_ESTIMATED_HEIGHT;
		return {
			x: Math.max(VIEWPORT_MARGIN, Math.min(nextX, vw - w - VIEWPORT_MARGIN)),
			y: Math.max(VIEWPORT_MARGIN, Math.min(nextY, vh - h - VIEWPORT_MARGIN)),
		};
	}, []);

	const requestClose = useCallback((): void => {
		if (closingRef.current) return;
		closingRef.current = true;
		const motionOff =
			typeof document !== "undefined" &&
			(document.documentElement.classList.contains("gui-motion-off") ||
				(typeof window !== "undefined" &&
					typeof window.matchMedia === "function" &&
					window.matchMedia("(prefers-reduced-motion: reduce)").matches));
		if (motionOff) {
			onCloseRef.current();
			return;
		}
		setClosing(true);
		closeTimerRef.current = window.setTimeout(() => {
			closeTimerRef.current = null;
			onCloseRef.current();
		}, 155);
	}, []);

	useEffect(() => {
		return () => {
			if (closeTimerRef.current !== null) {
				window.clearTimeout(closeTimerRef.current);
				closeTimerRef.current = null;
			}
			for (const timer of feedbackTimersRef.current) window.clearTimeout(timer);
			feedbackTimersRef.current = [];
		};
	}, []);

	// Live thinking timer only while a turn is in flight (zero rAF).
	useEffect(() => {
		if (!asking) {
			setElapsedMs(0);
			return;
		}
		const startedAt = effectiveAskingStart ?? Date.now();
		setElapsedMs(Math.max(0, Date.now() - startedAt));
		const interval = window.setInterval(() => {
			setElapsedMs(Math.max(0, Date.now() - startedAt));
		}, 250);
		return () => window.clearInterval(interval);
	}, [asking, effectiveAskingStart]);

	// Enter transition + re-clamp after initial paint and on window resize (zero rAF).
	useEffect(() => {
		const timer = window.setTimeout(() => {
			setPos(prev => clampPosition(prev.x, prev.y));
			setEntered(true);
		}, 0);
		const onResize = (): void => setPos(prev => clampPosition(prev.x, prev.y));
		window.addEventListener("resize", onResize);
		return () => {
			window.clearTimeout(timer);
			window.removeEventListener("resize", onResize);
		};
	}, [clampPosition]);

	// Focus input when opened empty or with a fresh quote snippet.
	useEffect(() => {
		if (turns.length === 0 || quote) inputRef.current?.focus();
	}, [turns.length, quote]);

	useEffect(() => {
		const el = bodyRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [turns.length, asking]);

	// Unpinned mode: dismiss on outside click (ignoring portaled model-select popups).
	useEffect(() => {
		if (pinned) return;
		const onPointerDown = (e: PointerEvent): void => {
			const target = e.target as HTMLElement | null;
			if (!target) return;
			if (cardRef.current?.contains(target)) return;
			if (target.closest(".gui-select-menu, [role='listbox'], [role='option'], .gui-select-pop")) return;
			requestClose();
		};
		const timer = window.setTimeout(() => {
			window.addEventListener("pointerdown", onPointerDown, true);
		}, 0);
		return () => {
			window.clearTimeout(timer);
			window.removeEventListener("pointerdown", onPointerDown, true);
		};
	}, [pinned, requestClose]);

	// Track window-level pointer events while dragging so movement never drops.
	useEffect(() => {
		if (!dragging) return;
		const onMove = (e: PointerEvent): void => {
			const d = dragRef.current;
			if (!d || d.pointerId !== e.pointerId) return;
			setPos(clampPosition(d.origX + (e.clientX - d.startX), d.origY + (e.clientY - d.startY)));
		};
		const onEnd = (e: PointerEvent): void => {
			const d = dragRef.current;
			if (!d || d.pointerId !== e.pointerId) return;
			dragRef.current = null;
			setDragging(false);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onEnd);
		window.addEventListener("pointercancel", onEnd);
		return () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onEnd);
			window.removeEventListener("pointercancel", onEnd);
		};
	}, [dragging, clampPosition]);

	const togglePin = (): void => {
		setPinned(prev => {
			const next = !prev;
			writePinnedPref(next);
			return next;
		});
	};

	const onHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
		if (e.button !== 0) return;
		const target = e.target as HTMLElement | null;
		if (target?.closest("button, input, select, .gui-select-trigger, [role='listbox'], [role='combobox']")) return;
		e.preventDefault();
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// Window listeners in the dragging effect still track the drag.
		}
		dragRef.current = {
			pointerId: e.pointerId,
			startX: e.clientX,
			startY: e.clientY,
			origX: pos.x,
			origY: pos.y,
		};
		setDragging(true);
	};

	const onHeaderPointerEnd = (e: ReactPointerEvent<HTMLDivElement>): void => {
		const d = dragRef.current;
		if (!d || d.pointerId !== e.pointerId) return;
		dragRef.current = null;
		setDragging(false);
		try {
			e.currentTarget.releasePointerCapture(e.pointerId);
		} catch {
			// Ignore if capture was already lost.
		}
	};

	const submitFollowUp = (): void => {
		const q = input.trim();
		if (!q || asking) return;
		setInput("");
		void onAsk(q);
	};

	const handleCopyTurn = (turn: BtwTurn, idx: number): void => {
		void navigator.clipboard?.writeText(turn.answer).catch(() => {});
		setCopiedIdx(idx);
		const timer = window.setTimeout(() => {
			setCopiedIdx(prev => (prev === idx ? null : prev));
		}, 1500);
		feedbackTimersRef.current.push(timer);
	};

	const handleInsertTurn = (turn: BtwTurn, idx: number): void => {
		dispatchInsertSideQuestionRef({
			sessionId: effectiveSessionId,
			threadId: effectiveThreadId,
			title: effectiveTitle,
			question: turn.question,
			answerSnippet: buildBtwSnippet(turn.answer, 84),
			fullAnswer: turn.answer,
		});
		onInsertToMain?.(turn);
		setInsertedIdx(idx);
		const timer = window.setTimeout(() => {
			setInsertedIdx(prev => (prev === idx ? null : prev));
		}, 1500);
		feedbackTimersRef.current.push(timer);
	};

	const handleJumpOrigin = (): void => {
		if (!effectiveOriginAnchor) return;
		dispatchJumpToTurn({
			sessionId: effectiveSessionId,
			turnId: effectiveOriginAnchor.turnId,
			quoteText: effectiveOriginAnchor.quoteText,
		});
		onJumpToOrigin?.(effectiveOriginAnchor);
	};

	const selectOptions = [{ value: "__default__", label: t("transcript.btwDefaultModel") }, ...modelOptions];

	const cardClass = [
		"gui-btw-card gui-liquid-glass gui-pane-thick gui-edge-glow",
		entered ? "gui-btw-card--entered" : "",
		closing ? "gui-btw-card--closing" : "",
		dragging ? "gui-btw-card--dragging" : "",
	]
		.filter(Boolean)
		.join(" ");

	return createPortal(
		<div
			ref={cardRef}
			className={cardClass}
			role="dialog"
			aria-label="旁路提问"
			onKeyDown={e => {
				if (e.key === "Escape") requestClose();
			}}
			style={{
				position: "fixed",
				left: pos.x,
				top: pos.y,
				zIndex: 2900,
				width: CARD_WIDTH,
				maxWidth: "calc(100vw - 28px)",
				maxHeight: "calc(100dvh - 80px)",
			}}
		>
			<div
				className="gui-btw-head gui-btw-head--draggable"
				onPointerDown={onHeaderPointerDown}
				onPointerUp={onHeaderPointerEnd}
				onPointerCancel={onHeaderPointerEnd}
			>
				<span className="gui-btw-icon" aria-hidden="true">
					<Sparkles size={13} />
				</span>
				<span className="gui-btw-title">旁路提问</span>
				{onModelChange && (
					<div className="gui-btw-model">
						<GuiSelect<string>
							ariaLabel="旁路提问模型"
							value={modelOverride ?? "__default__"}
							options={selectOptions}
							onChange={next => onModelChange(next === "__default__" ? null : next)}
						/>
					</div>
				)}
				<button
					type="button"
					className={`gui-btw-x${pinned ? " gui-btw-x--pinned" : ""}`}
					aria-pressed={pinned}
					title={pinned ? "已固定（失焦保持显示，点击取消固定）" : "固定浮窗（未固定时点击外部自动收起）"}
					aria-label={pinned ? "取消固定" : "固定浮窗"}
					onClick={togglePin}
				>
					{pinned ? <Pin size={13} /> : <PinOff size={13} />}
				</button>
				{onDockToPanel && (
					<button
						type="button"
						className="gui-btw-x"
						title="停靠到右侧栏"
						aria-label="停靠到右侧栏"
						onClick={onDockToPanel}
					>
						<PanelRightOpen size={14} />
					</button>
				)}
				<button type="button" className="gui-btw-x" aria-label={t("settings.close")} onClick={requestClose}>
					<X size={14} />
				</button>
			</div>

			{effectiveOriginAnchor && (
				<div className="gui-btw-origin" data-btw-origin="">
					<div className="gui-btw-origin-head">
						<span className="gui-btw-origin-label" title={effectiveOriginAnchor.promptPreview}>
							<CornerDownRight size={12} aria-hidden="true" />
							<span className="gui-btw-origin-text">
								{t("transcript.btwStartedFrom", { prompt: effectiveOriginAnchor.promptPreview })}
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
					{effectiveOriginAnchor.quoteText && (
						<blockquote className="gui-btw-origin-quote">{effectiveOriginAnchor.quoteText}</blockquote>
					)}
				</div>
			)}

			<div className="gui-btw-body" ref={bodyRef}>
				{turns.length === 0 ? (
					<div className="gui-btw-empty">
						在不打断主对话的情况下随时追问；默认复用当前会话缓存，也可在右上角切换模型或拖动标题栏移动位置。
					</div>
				) : (
					turns.map((turn, i) => {
						const isStreamingTurn = asking && i === turns.length - 1;
						const isCompleted = !turn.error && turn.answer.length > 0 && !isStreamingTurn;
						const hasThinking = typeof turn.thinkingMs === "number" && !isStreamingTurn;
						const thinkingOpen = Boolean(expandedThinking[i]);
						const durationText = hasThinking ? formatBtwThinkingDuration(turn.thinkingMs ?? 0) : "";

						return (
							<div className="gui-btw-turn" key={turn.id ?? i} data-btw-turn="">
								<div className="gui-btw-q">{turn.question}</div>
								{turn.error ? (
									<div className="gui-btw-error">{turn.error}</div>
								) : isStreamingTurn ? (
									<>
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
													onClick={() => setExpandedThinking(prev => ({ ...prev, [i]: !prev[i] }))}
												>
													<span>{t("transcript.btwThoughtFor", { duration: durationText })}</span>
													<ChevronRight
														size={12}
														className="gui-btw-thinking-chevron"
														aria-hidden="true"
													/>
												</button>
												{thinkingOpen && (
													<div className="gui-btw-thinking-summary">
														{turn.thinkingSummary ||
															t("transcript.btwThinkingMeta", { duration: durationText })}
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
											onClick={() => handleCopyTurn(turn, i)}
										>
											{copiedIdx === i ? <Check size={12} /> : <Copy size={12} />}
											<span>
												{copiedIdx === i ? t("transcript.btwCopied") : t("transcript.btwCopyAnswer")}
											</span>
										</button>
										<button
											type="button"
											className="gui-btw-action-btn gui-btw-action-btn--primary"
											data-btw-action="insert-main"
											title={t("transcript.btwInsertToMain")}
											onClick={() => handleInsertTurn(turn, i)}
										>
											{insertedIdx === i ? <Check size={12} /> : <CornerUpLeft size={12} />}
											<span>
												{insertedIdx === i
													? t("transcript.btwInsertedToMain")
													: t("transcript.btwInsertToMain")}
											</span>
										</button>
										{onBranch && (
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
										)}
									</div>
								)}
							</div>
						);
					})
				)}
			</div>
			<div className="gui-btw-foot">
				{quote && (
					<div className="gui-btw-quote">
						<span className="gui-btw-quote-text" title={quote.text}>
							{quote.text}
						</span>
						{onClearQuote && (
							<button
								type="button"
								className="gui-btw-quote-x"
								aria-label="移除引用"
								title="移除引用"
								onClick={onClearQuote}
							>
								<X size={12} />
							</button>
						)}
					</div>
				)}
				<div className="gui-btw-composer gui-edge-glow">
					{asking && (
						<button type="button" className="gui-btw-stop" onClick={onStop} title={t("settings.stop")}>
							<StopCircle size={13} />
							<span>{t("settings.stop")}</span>
						</button>
					)}
					<input
						ref={inputRef}
						className="gui-btw-input"
						value={input}
						placeholder={quote ? "针对选中内容提问…" : t("transcript.followUp")}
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
						aria-label={t("settings.ask")}
						title={t("settings.ask")}
						onClick={submitFollowUp}
					>
						<SendHorizontal size={13} />
					</button>
				</div>
			</div>
			{inputFocused && <div className="gui-btw-hint">{t("transcript.enterAskEscCloses")}</div>}
		</div>,
		document.body,
	);
}
