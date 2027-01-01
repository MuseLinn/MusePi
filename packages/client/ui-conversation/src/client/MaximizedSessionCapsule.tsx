/**
 * Floating status capsule + expandable session drawer shown at the bottom of
 * a maximized right panel.
 *
 * Combines GrokBot's collapsible in-place chat drawer (click the status strip
 * to peek/scroll the live conversation without leaving the maximized surface)
 * with Antigravity's one-click restore button (exit maximize straight back to
 * split view). Portaled to `document.body` above `.gui-pane-right--maximized`
 * (z-860 > z-850) and anchored to the maximized panel's measured rect.
 */
import { Markdown } from "@musepi/client-core";
import { finalAssistantText } from "@musepi/client-core/src/lib/session-markdown";
import type { SessionEntry } from "@musepi/pi-wire";
import { ChevronDown, ChevronUp, Minimize2, SendHorizontal, ShieldAlert, Square } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

const SIDE_QUESTION_SURFACE = "ext:panel.tab.side-question";
const EXIT_ANIMATION_MS = 270;
const SETTLE_MEASURE_MS = 320;
const GEOMETRY_TRANSITION_PROPS = new Set(["left", "top", "width", "height", "transform"]);

interface DrawerMessage {
	id: string;
	role: "user" | "assistant";
	text: string;
}

function hasSideQuestionSurface(panel: HTMLElement): boolean {
	const raw = panel.getAttribute("data-active-panel-surfaces");
	if (raw !== null) {
		return raw.split(/\s+/).includes(SIDE_QUESTION_SURFACE);
	}
	return panel.querySelector("[data-btw-panel]") !== null;
}

function measurePanelBox(panel: HTMLElement): { left: number; width: number; bottom: number } | null {
	if (panel.classList.contains("gui-pane-right--morphing")) {
		const left = Number.parseFloat(panel.style.getPropertyValue("--pane-max-left"));
		const top = Number.parseFloat(panel.style.getPropertyValue("--pane-max-top"));
		const width = Number.parseFloat(panel.style.getPropertyValue("--pane-max-width"));
		const height = Number.parseFloat(panel.style.getPropertyValue("--pane-max-height"));
		if (
			Number.isFinite(left) &&
			Number.isFinite(top) &&
			Number.isFinite(width) &&
			Number.isFinite(height) &&
			width > 0 &&
			height > 0
		) {
			return { left, width, bottom: top + height };
		}
	}
	const rect = panel.getBoundingClientRect();
	if (rect.width <= 0 || rect.height <= 0) return null;
	return { left: rect.left, width: rect.width, bottom: rect.bottom };
}

function stripInternalGuidance(text: string): string {
	return text.replace(/<bot_message_guidance>[\s\S]*?<\/bot_message_guidance>/gi, "").trim();
}

function extractEntryText(content: unknown): string {
	if (typeof content === "string") return stripInternalGuidance(content);
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const text = (block as { text?: unknown }).text;
		if (typeof text === "string") {
			const cleaned = stripInternalGuidance(text);
			if (cleaned) parts.push(cleaned);
		}
	}
	return parts.join("\n").trim();
}

function recentDrawerMessages(entries: readonly SessionEntry[], limit = 24): DrawerMessage[] {
	const out: DrawerMessage[] = [];
	for (let i = entries.length - 1; i >= 0 && out.length < limit; i--) {
		const entry = entries[i];
		if (entry?.type !== "message") continue;
		const msg = entry.message as { role?: string; content?: unknown } | undefined;
		if (!msg || (msg.role !== "user" && msg.role !== "assistant")) continue;
		const text = extractEntryText(msg.content);
		if (!text) continue;
		out.push({
			id: entry.id ?? `m-${i}`,
			role: msg.role,
			text,
		});
	}
	return out.reverse();
}

function oneLineSummary(text: string): string {
	return text
		.replace(/```[\s\S]*?```/g, " [代码] ")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/[#>*_~]+/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

export interface MaximizedSessionCapsuleProps {
	/** Controls smooth enter/exit presence synced with maximize/restore/collapse. */
	open?: boolean;
	/** Fired after the exit transition settles so the caller can unmount. */
	onExited?: () => void;
	displayName: string;
	statusLabel: string;
	statusKind: "idle" | "working" | "waiting";
	working: boolean;
	pendingApprovals: number;
	entries: readonly SessionEntry[];
	streamingText?: string;
	avatar?: ReactNode;
	/** Full primary-session `<Transcript>` node (same filtering & rendering as the main chat). */
	transcriptNode?: ReactNode;
	/** Full-featured `<SessionComposer />` node (legacy external slot). */
	composerNode?: ReactNode;
	/** Render `<SessionComposer />` with the status strip / drawer embedded
	 *  directly inside its `.gui-composer-shell-head` (eliminating a 3rd outer
	 *  border while keeping pixel companions perched cleanly on top). */
	renderComposer?: (shellHeader: ReactNode) => ReactNode;
	onSend(text: string): void;
	onStop(): void;
	onRestore(): void;
}

export function MaximizedSessionCapsule({
	open = true,
	onExited,
	displayName,
	statusLabel,
	statusKind,
	working,
	pendingApprovals,
	entries,
	streamingText = "",
	avatar,
	transcriptNode,
	composerNode,
	renderComposer,
	onSend,
	onStop,
	onRestore,
}: MaximizedSessionCapsuleProps): ReactNode {
	const [expanded, setExpanded] = useState(false);
	const [drawerMounted, setDrawerMounted] = useState(false);
	const [entered, setEntered] = useState(false);
	const [suppressed, setSuppressed] = useState(false);
	const [portalMounted, setPortalMounted] = useState(false);
	const [draft, setDraft] = useState("");
	const [anchorRect, setAnchorRect] = useState<{ left: number; width: number; bottom: number } | null>(null);
	const composingRef = useRef(false);
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const hostRef = useRef<HTMLDivElement | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const panelRef = useRef<HTMLElement | null>(null);
	const portalMountedRef = useRef(false);
	const capsuleBottomOffsetRef = useRef(0);
	const lastClearanceRef = useRef<{ panel: HTMLElement | null; value: number | null }>({ panel: null, value: null });
	const onExitedRef = useRef(onExited);
	onExitedRef.current = onExited;

	const writeClearance = useCallback(
		(panel: HTMLElement | null, value: number | null, preserveIfCollapsing = false): void => {
			const prev = lastClearanceRef.current;
			if (prev.panel && prev.panel !== panel) {
				if (!preserveIfCollapsing || !prev.panel.classList.contains("gui-pane-right--collapsing-max")) {
					prev.panel.style.removeProperty("--gui-max-capsule-clearance");
				}
				lastClearanceRef.current = { panel: null, value: null };
			}
			if (!panel) return;
			const normalized = value !== null && value > 0 ? Math.round(value) : null;
			if (lastClearanceRef.current.panel === panel && lastClearanceRef.current.value === normalized) return;
			if (normalized !== null) {
				panel.style.setProperty("--gui-max-capsule-clearance", `${normalized}px`);
				lastClearanceRef.current = { panel, value: normalized };
				return;
			}
			if (!preserveIfCollapsing || !panel.classList.contains("gui-pane-right--collapsing-max")) {
				panel.style.removeProperty("--gui-max-capsule-clearance");
				lastClearanceRef.current = { panel, value: null };
			} else {
				lastClearanceRef.current = { panel: null, value: null };
			}
		},
		[],
	);

	// Keep the drawer DOM alive briefly while collapsing so the CSS grid row
	// morph animates smoothly all the way back to 0fr before unmounting.
	useEffect(() => {
		if (expanded) {
			setDrawerMounted(true);
			return;
		}
		const timer = window.setTimeout(() => setDrawerMounted(false), 300);
		return () => window.clearTimeout(timer);
	}, [expanded]);

	// Drive smooth enter/exit transitions on maximize, restore, panel collapse,
	// and side-question tab suppression.
	const hasAnchor = anchorRect !== null;
	const effectiveOpen = open && !suppressed;
	useEffect(() => {
		if (!effectiveOpen) {
			setExpanded(false);
			setEntered(false);
			if (!portalMountedRef.current) {
				if (!open) onExitedRef.current?.();
				return;
			}
			const timer = window.setTimeout(() => {
				portalMountedRef.current = false;
				setPortalMounted(false);
				if (!open) onExitedRef.current?.();
			}, EXIT_ANIMATION_MS);
			return () => window.clearTimeout(timer);
		}
		if (!hasAnchor) return;
		portalMountedRef.current = true;
		setPortalMounted(true);
		const raf = requestAnimationFrame(() => setEntered(true));
		return () => cancelAnimationFrame(raf);
	}, [effectiveOpen, hasAnchor, open]);

	// Track the maximized right panel's bounding box and active surface attribute
	// so the capsule stays anchored across resizes and hides cleanly when the
	// side-question composer owns the bottom edge (single or split column).
	useEffect(() => {
		// Freeze the last valid anchor box while the exit transition runs.
		if (!open) return;
		let resizeRaf = 0;
		let observedPanel: HTMLElement | null = null;
		const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => scheduleMeasure()) : null;
		const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(() => scheduleMeasure()) : null;
		const onTransitionEnd = (e: TransitionEvent): void => {
			if (e.target !== observedPanel || !GEOMETRY_TRANSITION_PROPS.has(e.propertyName)) return;
			scheduleMeasure();
		};
		const syncObserved = (panel: HTMLElement | null, preserveIfCollapsing = false): void => {
			if (observedPanel === panel) return;
			if (observedPanel) {
				ro?.unobserve(observedPanel);
				mo?.disconnect();
				observedPanel.removeEventListener("transitionend", onTransitionEnd);
				writeClearance(null, null, preserveIfCollapsing);
			}
			observedPanel = panel;
			panelRef.current = panel;
			if (panel) {
				ro?.observe(panel);
				mo?.observe(panel, { attributes: true, attributeFilter: ["class", "data-active-panel-surfaces"] });
				panel.addEventListener("transitionend", onTransitionEnd);
			}
		};
		const measure = (): void => {
			const panel = document.querySelector<HTMLElement>(".gui-pane-right--maximized");
			syncObserved(panel);
			if (!panel || panel.classList.contains("gui-pane-right--inner--closed")) {
				writeClearance(panel, null);
				portalMountedRef.current = false;
				setPortalMounted(false);
				setAnchorRect(prev => (prev === null ? prev : null));
				return;
			}
			if (hasSideQuestionSurface(panel)) {
				writeClearance(panel, null);
				setSuppressed(prev => (prev ? prev : true));
				return;
			}
			const box = measurePanelBox(panel);
			if (!box) {
				writeClearance(panel, null);
				portalMountedRef.current = false;
				setPortalMounted(false);
				setAnchorRect(prev => (prev === null ? prev : null));
				return;
			}
			const panelBottomGap = Math.max(0, Math.round(window.innerHeight - box.bottom));
			const bottom = Math.max(12, Math.round(window.innerHeight - box.bottom + 14));
			const next = {
				left: Math.round(box.left),
				width: Math.round(box.width),
				bottom,
			};
			capsuleBottomOffsetRef.current = bottom - panelBottomGap;
			setSuppressed(prev => (prev ? false : prev));
			setAnchorRect(prev =>
				prev && prev.left === next.left && prev.width === next.width && prev.bottom === next.bottom ? prev : next,
			);
			portalMountedRef.current = true;
			setPortalMounted(prev => (prev ? prev : true));
			// Publish the floating capsule's untransformed layout height from the
			// panel's bottom edge so maximized viewers (SketchPad / image dock) clear it.
			const capsuleHeight = hostRef.current?.offsetHeight ?? 0;
			writeClearance(panel, capsuleHeight > 0 ? capsuleHeight + capsuleBottomOffsetRef.current : null);
		};
		const scheduleMeasure = (): void => {
			if (resizeRaf) return;
			resizeRaf = requestAnimationFrame(() => {
				resizeRaf = 0;
				measure();
			});
		};
		measure();
		// Re-check after panel-maximize.ts's 300ms fallback so the capsule locks
		// onto the final maximized surface rect.
		const settleTimer = window.setTimeout(scheduleMeasure, SETTLE_MEASURE_MS);
		window.addEventListener("resize", scheduleMeasure);
		return () => {
			if (resizeRaf) cancelAnimationFrame(resizeRaf);
			window.clearTimeout(settleTimer);
			syncObserved(null, true);
			ro?.disconnect();
			mo?.disconnect();
			window.removeEventListener("resize", scheduleMeasure);
		};
	}, [open, writeClearance]);

	// Observe the capsule host once it mounts (hostRef is null before anchorRect
	// resolves) so expanding the drawer or growing the composer updates clearance.
	useEffect(() => {
		if (!open || !portalMounted || !hasAnchor || suppressed) return;
		const hostEl = hostRef.current;
		if (!hostEl) return;
		const syncHostClearance = (): void => {
			const panel = panelRef.current;
			if (!panel || !panel.classList.contains("gui-pane-right--maximized")) return;
			const capsuleHeight = hostEl.offsetHeight;
			writeClearance(panel, capsuleHeight > 0 ? capsuleHeight + capsuleBottomOffsetRef.current : null);
		};
		syncHostClearance();
		if (typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(syncHostClearance);
		ro.observe(hostEl);
		return () => ro.disconnect();
	}, [open, portalMounted, hasAnchor, suppressed, writeClearance]);

	// Escape collapses the floating drawer back into the compact capsule.
	useEffect(() => {
		if (!expanded) return;
		const onKey = (e: globalThis.KeyboardEvent): void => {
			if (e.key === "Escape" && !e.defaultPrevented) {
				e.preventDefault();
				setExpanded(false);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [expanded]);

	const needsFallbackMessages = !transcriptNode && (expanded || drawerMounted);
	const messages = useMemo(
		() => (needsFallbackMessages ? recentDrawerMessages(entries) : []),
		[needsFallbackMessages, entries],
	);
	const needsLatestSummary = (effectiveOpen || portalMounted) && pendingApprovals === 0 && !working;
	const latestSummary = useMemo(() => {
		if (!needsLatestSummary) return "";
		const raw = finalAssistantText(entries);
		return raw ? oneLineSummary(raw) : "";
	}, [needsLatestSummary, entries]);

	useEffect(() => {
		if (!expanded) return;
		const el = bodyRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [expanded, messages.length, streamingText]);

	const statusSummary =
		pendingApprovals > 0
			? `等待批准 (${pendingApprovals}) · 点击查看或还原分栏`
			: working
				? statusLabel
				: latestSummary || statusLabel || displayName;

	const canSend = draft.trim().length > 0;

	const submit = (): void => {
		const text = draft.trim();
		if (!text) return;
		setDraft("");
		onSend(text);
	};

	const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
		if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			submit();
		}
	};

	if (!anchorRect || !portalMounted) return null;

	const hostStyle = {
		left: `${anchorRect.left}px`,
		width: `${anchorRect.width}px`,
		bottom: `${anchorRect.bottom}px`,
	};

	const drawerNode = (
		<div className="gui-max-capsule__drawer" role="dialog" aria-label={displayName}>
			<div className="gui-max-capsule__drawer-head">
				<div className="gui-max-capsule__identity">
					{avatar && <span className="gui-max-capsule__avatar">{avatar}</span>}
					<span className="gui-max-capsule__name">{displayName}</span>
					<span className="gui-max-capsule__pill" data-status={statusKind}>
						<span className="gui-max-capsule__dot" aria-hidden="true" />
						<span>{statusLabel}</span>
					</span>
				</div>
				<div className="gui-max-capsule__actions">
					<button
						type="button"
						className="gui-max-capsule__icon-btn"
						onClick={onRestore}
						title="还原分栏"
						aria-label="还原分栏"
					>
						<Minimize2 size={14} />
					</button>
					<button
						type="button"
						className="gui-max-capsule__icon-btn"
						onClick={() => setExpanded(false)}
						title="收起会话"
						aria-label="收起会话"
					>
						<ChevronDown size={15} />
					</button>
				</div>
			</div>
			{pendingApprovals > 0 && (
				<div className="gui-max-capsule__approval-bar">
					<ShieldAlert size={14} />
					<span>当前有 {pendingApprovals} 项待批准操作</span>
					<button type="button" className="gui-max-capsule__approval-btn" onClick={onRestore}>
						还原处理
					</button>
				</div>
			)}
			{transcriptNode ? (
				<div className="gui-max-capsule__messages gui-max-capsule__messages--transcript">{transcriptNode}</div>
			) : (
				<div ref={bodyRef} className="gui-max-capsule__messages">
					{messages.length === 0 && !streamingText ? (
						<div className="gui-max-capsule__empty">当前会话暂无消息</div>
					) : (
						<>
							{messages.map(m => (
								<div key={m.id} className={`gui-max-capsule__msg gui-max-capsule__msg--${m.role}`}>
									{m.role === "assistant" ? (
										<div className="gui-max-capsule__md">
											<Markdown text={m.text} />
										</div>
									) : (
										<span>{m.text}</span>
									)}
								</div>
							))}
							{streamingText.trim() && (
								<div className="gui-max-capsule__msg gui-max-capsule__msg--assistant gui-max-capsule__msg--streaming">
									<div className="gui-max-capsule__md">
										<Markdown text={streamingText} />
									</div>
								</div>
							)}
						</>
					)}
				</div>
			)}
		</div>
	);

	const statusNode = (
		<div
			className="gui-max-capsule__status"
			role="button"
			tabIndex={0}
			aria-expanded={expanded}
			onClick={() => setExpanded(true)}
			onKeyDown={e => {
				if (e.target !== e.currentTarget) return;
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					setExpanded(true);
				}
			}}
			title="点击展开当前会话内容"
		>
			<div className="gui-max-capsule__status-main">
				{avatar ? (
					<span className="gui-max-capsule__avatar">{avatar}</span>
				) : (
					<span className="gui-max-capsule__dot" aria-hidden="true" />
				)}
				<span className="gui-max-capsule__status-text">{statusSummary}</span>
			</div>
			<div className="gui-max-capsule__actions">
				<button
					type="button"
					className="gui-max-capsule__icon-btn"
					onClick={e => {
						e.stopPropagation();
						onRestore();
					}}
					title="还原分栏"
					aria-label="还原分栏"
				>
					<Minimize2 size={13} />
				</button>
				<span className="gui-max-capsule__chevron" aria-hidden="true">
					<ChevronUp size={14} />
				</span>
			</div>
		</div>
	);

	const integrated = Boolean(renderComposer);
	const presenceState = !effectiveOpen ? "closing" : entered ? "open" : "entering";
	const headerNode = (
		<div className={`gui-max-capsule__morph${expanded ? " gui-max-capsule__morph--expanded" : ""}`}>
			<div className="gui-max-capsule__drawer-wrap" aria-hidden={!expanded}>
				<div className="gui-max-capsule__drawer-inner">{expanded || drawerMounted ? drawerNode : null}</div>
			</div>
			<div className="gui-max-capsule__status-wrap" aria-hidden={expanded}>
				<div className="gui-max-capsule__status-inner">{statusNode}</div>
			</div>
		</div>
	);

	const node = (
		<div
			ref={hostRef}
			className={`gui-max-capsule-host${expanded ? " gui-max-capsule-host--expanded" : ""}`}
			style={hostStyle}
			data-status={statusKind}
			data-state={presenceState}
		>
			{integrated ? (
				<div
					className={`gui-max-capsule gui-max-capsule--integrated${expanded ? " gui-max-capsule--expanded" : ""}`}
				>
					<div className="gui-max-capsule__composer-slot">{renderComposer?.(headerNode)}</div>
				</div>
			) : (
				<div
					className={`gui-max-capsule gui-liquid-glass gui-edge-glow${expanded ? " gui-max-capsule--expanded" : ""}`}
				>
					{headerNode}
					{composerNode ? (
						<div className="gui-max-capsule__composer-slot">{composerNode}</div>
					) : (
						<div className="gui-max-capsule__composer gui-edge-glow">
							<input
								ref={inputRef}
								type="text"
								className="gui-max-capsule__input"
								value={draft}
								placeholder={`给 ${displayName} 发消息…`}
								onChange={e => setDraft(e.target.value)}
								onInput={e => setDraft(e.currentTarget.value)}
								onCompositionStart={() => {
									composingRef.current = true;
								}}
								onCompositionEnd={() => {
									composingRef.current = false;
								}}
								onKeyDown={onInputKeyDown}
							/>
							{working ? (
								<div className="gui-max-capsule__composer-btns">
									{canSend && (
										<button
											type="button"
											className="gui-composer-send"
											onClick={submit}
											title="发送消息"
											aria-label="发送消息"
										>
											<SendHorizontal size={13} />
										</button>
									)}
									<button
										type="button"
										className="gui-max-capsule__stop-btn"
										onClick={onStop}
										title="停止生成"
										aria-label="停止生成"
									>
										<Square size={11} fill="currentColor" />
									</button>
								</div>
							) : (
								<button
									type="button"
									className="gui-composer-send"
									onClick={submit}
									disabled={!canSend}
									title="发送消息"
									aria-label="发送消息"
								>
									<SendHorizontal size={13} />
								</button>
							)}
						</div>
					)}
				</div>
			)}
		</div>
	);

	return createPortal(node, document.body);
}
