import { t } from "@musepi/client-core";
import { animateFlip, captureRectsByKey, type FlipPoint } from "@musepi/client-core/src/lib/flip";
import { SESSION_TAB_EDGE_FADE_PX, sessionTabRevealDelta } from "@musepi/client-core/src/lib/session-tab-reveal";
import {
	type ChatReadingWidth,
	computeTabDropInsertIndex,
	SessionTabsWorkbenchContext,
	tabDropInsertToOverId,
	type TabSlotGeometry,
	type TabSplitDragPayload,
} from "@musepi/client-core/src/lib/session-tabs";
import { ContextMenu, type ContextMenuItem } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { Icon } from "@musepi/client-ui-primitives";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

/** Firefox reports wheel deltas in lines rather than pixels. */
const WHEEL_LINE_PIXELS = 16;

/** Horizontal/vertical pointer travel before a tab press becomes a drag. */
const TAB_DRAG_ACTIVATION_PX = 8;

/** Downward vertical exit threshold (px below the strip's bottom edge) that
 *  hands off an in-strip tab drag to viewport Drag-to-Split. */
const DRAG_SPLIT_EXIT_PX = 18;

/**
 * Mouse wheels scroll vertically, so the strip maps vertical wheel movement
 * to horizontal scrolling. Native horizontal gestures (trackpad swipes,
 * Shift+wheel) pass through, and Ctrl/Cmd+wheel stays with zoom.
 */
const scrollTabsWithWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
	if (event.shiftKey || event.ctrlKey || event.metaKey) return;
	if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
	const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * WHEEL_LINE_PIXELS : event.deltaY;
	event.currentTarget.scrollLeft += delta;
};

/** Crisp 14px Split Right (Columns2) glyph matching Lucide geometry. */
function SplitColumnsGlyph(): ReactNode {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<rect width="18" height="18" x="3" y="3" rx="2" />
			<path d="M12 3v18" />
		</svg>
	);
}

/** Crisp 14px Split Down (Rows2) glyph matching Lucide geometry. */
function SplitRowsGlyph(): ReactNode {
	return (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<rect width="18" height="18" x="3" y="3" rx="2" />
			<path d="M3 12h18" />
		</svg>
	);
}

/** Crisp 14px Reading Width glyph switching between centered column and full width. */
function ReadingWidthGlyph({ mode }: { readonly mode: ChatReadingWidth }): ReactNode {
	return mode === "centered" ? (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M4 5v14" />
			<path d="M20 5v14" />
			<rect x="8" y="6" width="8" height="12" rx="1.5" />
		</svg>
	) : (
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<rect x="3" y="5" width="18" height="14" rx="2" />
			<path d="M7 12h10" />
			<path d="m14 9 3 3-3 3" />
			<path d="m10 9-3 3 3 3" />
		</svg>
	);
}

export interface SessionTabRow {
	id: string;
	/** Display title — already resolved from session metadata/tree. */
	label: string;
	/** Live session with a running agent turn (kimi 进行中 parity). */
	working: boolean;
	/** Completed-but-unread (sidebar unread set parity). */
	unread: boolean;
	/** Fresh draft (no messages yet). */
	draft?: boolean;
	/** Pinned compact mode: anchored to the leading edge of the strip. */
	pinned?: boolean;
	cwd?: string;
	/** Owning daemon host id for session-level multi-host routing (Phase 2). */
	hostId?: string | null;
	/** Bot-lane identity (#W341): the bot's configured face node + its tint
	 *  (bot color, else name-hash). Present only on bot-lane rows; active bot
	 *  tabs display a crisp bot-color accent hairline & indicator dot instead
	 *  of washing out the entire tab surface. */
	bot?: { face: ReactNode; tint: string };
}

interface SessionTabActions {
	onSelect(id: string): void;
	onKeepOpen(id: string): void;
	onRename(id: string): void;
	onCopyId(id: string): void;
	onExport(id: string): void;
	onOpenMiniChat(id: string): void;
	onMoveToWorktree(id: string): void;
	onArchive(id: string): void;
	onDelete(id: string): void;
	onCloseOthers(id: string): void;
	onClose(id: string): void;
	onTogglePin?(id: string): void;
	onCloseToRight?(id: string): void;
	onNewSession?(): void;
	onSplitRight?(id: string): void;
	onSplitDown?(id: string): void;
	onTabDragSplitMove?(payload: TabSplitDragPayload): void;
	onTabDragSplitEnd?(payload: TabSplitDragPayload & { readonly cancelled: boolean }): void;
	chatWidth?: ChatReadingWidth;
	onToggleChatWidth?(): void;
}

function tabMenuItems(
	tab: SessionTabRow,
	isPreview: boolean,
	isPinned: boolean,
	actions: SessionTabActions,
	botLane = false,
	canSplit = true,
): ContextMenuItem[] {
	// Bot lane (#W341): rename/copy-id/worktree/archive/delete are workbench
	// session ops — hidden here exactly as in the header title menu. Export,
	// mini-chat, split, pin, and tab lifecycle ops stay.
	return [
		...(actions.onTogglePin
			? [
					{
						label: isPinned ? t("sessions.unpinTab") : t("sessions.pinTab"),
						icon: isPinned ? "unpin" : "pushpin",
						onSelect: () => actions.onTogglePin?.(tab.id),
					},
				]
			: []),
		...(isPreview && !isPinned
			? [{ label: t("keep tab open"), icon: "pushpin", onSelect: () => actions.onKeepOpen(tab.id) }]
			: []),
		...(botLane
			? []
			: [{ label: t("settings.renameSession"), icon: "pencil", onSelect: () => actions.onRename(tab.id) }]),
		...(botLane
			? []
			: [
					{
						label: t("transcript.copySessionId"),
						icon: "clipboard",
						onSelect: () => actions.onCopyId(tab.id),
					},
				]),
		{ label: t("general.exportMarkdown"), icon: "download", onSelect: () => actions.onExport(tab.id) },
		{ label: t("general.openMiniChat"), icon: "chat-1", onSelect: () => actions.onOpenMiniChat(tab.id) },
		...(actions.onSplitRight && canSplit
			? [
					{
						label: t("sessions.splitRight"),
						icon: "layout-right",
						divider: true,
						onSelect: () => actions.onSplitRight?.(tab.id),
					},
				]
			: []),
		...(actions.onSplitDown && canSplit
			? [
					{
						label: t("sessions.splitDown"),
						icon: "layout-column",
						onSelect: () => actions.onSplitDown?.(tab.id),
					},
				]
			: []),
		...(botLane
			? []
			: [
					{
						label: t("general.moveNewWorktree"),
						icon: "folder-shared",
						onSelect: () => actions.onMoveToWorktree(tab.id),
					},
				]),
		...(botLane
			? []
			: [{ label: t("settings.archiveTask"), icon: "archive", onSelect: () => actions.onArchive(tab.id) }]),
		...(botLane
			? []
			: [
					{
						label: t("general.deleteSession"),
						icon: "delete-bin",
						danger: true,
						onSelect: () => actions.onDelete(tab.id),
					},
				]),
		{
			label: t("close other tabs"),
			icon: "subtract",
			divider: true,
			onSelect: () => actions.onCloseOthers(tab.id),
		},
		...(actions.onCloseToRight
			? [
					{
						label: t("sessions.closeTabsToRight"),
						icon: "arrow-right",
						onSelect: () => actions.onCloseToRight?.(tab.id),
					},
				]
			: []),
		{ label: t("close tab"), icon: "close", onSelect: () => actions.onClose(tab.id) },
	];
}

/** Extract the trailing project directory name from a POSIX or Windows cwd. */
function projectSegmentFromCwd(cwd?: string): string | null {
	if (!cwd) return null;
	const trimmed = cwd.trim().replace(/[\\/]+$/, "");
	if (!trimmed) return null;
	const parts = trimmed.split(/[\\/]/).filter(Boolean);
	return parts.at(-1) ?? null;
}

function SessionTabItem({
	tab,
	isActive,
	isPreview,
	isPinned,
	isDragging,
	singleBreadcrumb,
	menuOpen,
	onOpenMenu,
	onPointerDownSlot,
	shouldSuppressClick,
	actions,
}: {
	tab: SessionTabRow;
	isActive: boolean;
	isPreview: boolean;
	isPinned: boolean;
	isDragging: boolean;
	singleBreadcrumb: boolean;
	menuOpen: boolean;
	onOpenMenu(id: string, x: number, y: number): void;
	onPointerDownSlot(event: ReactPointerEvent<HTMLDivElement>, tab: SessionTabRow): void;
	shouldSuppressClick(): boolean;
	actions: SessionTabActions;
}): ReactNode {
	const showDot = tab.working || (tab.unread && !isActive);
	// Italic ONLY when truly an unpinned preview tab — never make normal bot
	// tabs or regular drafts look broken/italic.
	const italicPreview = isPreview && !isPinned && !tab.bot && !singleBreadcrumb;
	const projectSegment = singleBreadcrumb && !tab.bot ? projectSegmentFromCwd(tab.cwd) : null;
	const showBreadcrumbProject = Boolean(projectSegment && projectSegment !== tab.label.trim());
	const select = (): void => {
		if (shouldSuppressClick()) return;
		if (isPreview) actions.onKeepOpen(tab.id);
		if (!isActive) actions.onSelect(tab.id);
	};
	return (
		<div
			data-session-tab-id={tab.id}
			data-pinned={isPinned ? "true" : undefined}
			data-dragging={isDragging ? "true" : undefined}
			className={`gui-session-tab-slot${isPinned ? " gui-session-tab-slot--pinned" : ""}${
				isDragging ? " gui-session-tab-slot--dragging" : ""
			}${singleBreadcrumb ? " gui-session-tab-slot--breadcrumb" : ""}`}
			onPointerDown={singleBreadcrumb ? undefined : event => onPointerDownSlot(event, tab)}
		>
			<div
				role="tab"
				id={`session-tab-${tab.id}`}
				aria-controls={`session-panel-${tab.id}`}
				aria-selected={isActive}
				tabIndex={isActive ? 0 : -1}
				data-active-session-tab={isActive ? true : undefined}
				data-bot-tab={tab.bot ? "" : undefined}
				data-pinned-tab={isPinned ? "true" : undefined}
				data-breadcrumb-tab={singleBreadcrumb ? "true" : undefined}
				style={tab.bot ? ({ "--tab-tint": tab.bot.tint } as React.CSSProperties) : undefined}
				className={`gui-session-tab group/session-tab${isActive ? " gui-session-tab--active" : ""}${
					isPinned ? " gui-session-tab--pinned" : ""
				}${singleBreadcrumb ? " gui-session-breadcrumb" : ""}`}
				onClick={select}
				onDoubleClick={() => {
					if (isPreview) actions.onKeepOpen(tab.id);
				}}
				onKeyDown={event => {
					if (event.target !== event.currentTarget) return;
					if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
						event.preventDefault();
						const list = event.currentTarget.closest('[role="tablist"]');
						const all = Array.from(list?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
						const current = all.indexOf(event.currentTarget);
						if (current < 0 || all.length === 0) return;
						const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
						const next =
							event.key === "Home"
								? 0
								: event.key === "End"
									? all.length - 1
									: (current + (forward ? 1 : -1) + all.length) % all.length;
						all[next]?.focus();
						return;
					}
					if (event.key === "Enter" || event.key === " ") {
						event.preventDefault();
						select();
					}
				}}
				onContextMenu={event => {
					event.preventDefault();
					event.stopPropagation();
					onOpenMenu(tab.id, event.clientX, event.clientY);
				}}
				onMouseDown={event => {
					// Prevent middle-click autoscroll cursor on Windows/Linux.
					if (event.button === 1) event.preventDefault();
				}}
				onAuxClick={event => {
					if (event.button === 1) {
						event.preventDefault();
						actions.onClose(tab.id);
					}
				}}
			>
				<span className="gui-session-tab-main">
					{isPinned && !singleBreadcrumb ? (
						<Icon name="pushpin-2-fill" className="gui-session-tab-pin-icon" aria-hidden="true" />
					) : null}
					{tab.bot ? (
						<span className="gui-session-tab-face" aria-hidden="true">
							{tab.bot.face}
							<span className="gui-session-tab-bot-dot" />
						</span>
					) : null}
					{showBreadcrumbProject ? (
						<>
							<span className="gui-session-breadcrumb-project" dir="auto" title={tab.cwd}>
								{projectSegment}
							</span>
							<span className="gui-session-breadcrumb-sep" aria-hidden="true">
								/
							</span>
						</>
					) : null}
					<span
						className={`gui-session-tab-label${italicPreview ? " gui-session-tab-label--preview" : ""}${
							singleBreadcrumb ? " gui-session-breadcrumb-title" : ""
						}`}
						dir="auto"
						title={tab.label}
					>
						{tab.label}
					</span>
					{showDot ? (
						tab.working ? (
							<span className="gui-session-tab-working" role="img" aria-label={t("session tab working")} />
						) : (
							<span className="gui-session-tab-unread" role="img" aria-label={t("session tab unread")} />
						)
					) : null}
				</span>
				<span className="gui-session-tab-controls" data-open={menuOpen ? "true" : undefined}>
					<button
						type="button"
						aria-label={t("tab menu")}
						aria-haspopup="menu"
						aria-expanded={menuOpen}
						className="gui-session-tab-ctl"
						onClick={event => {
							event.stopPropagation();
							const rect = event.currentTarget.getBoundingClientRect();
							onOpenMenu(tab.id, rect.right, rect.bottom);
						}}
						onPointerDown={event => event.stopPropagation()}
					>
						<Icon name="more" className="h-3 w-3" />
					</button>
					{!isPinned ? (
						<button
							type="button"
							aria-label={t("close tab")}
							className="gui-session-tab-ctl"
							onClick={event => {
								event.stopPropagation();
								actions.onClose(tab.id);
							}}
							onPointerDown={event => event.stopPropagation()}
						>
							<Icon name="close" className="h-3 w-3" />
						</button>
					) : null}
				</span>
			</div>
		</div>
	);
}

/**
 * The header's horizontal working set of sessions. Every session the user
 * opens joins the strip once; closing a tab only removes it from the strip.
 * Supports adaptive fluid sizing, pinned compact tabs, middle-click close,
 * context menu split/pin actions, trailing quick actions, in-strip drag
 * reorder, and downward drag-to-split hand-off onto the workbench viewport.
 */
export interface SessionTabsStripProps extends SessionTabActions {
	tabs: SessionTabRow[];
	activeId: string | null;
	previewTabId: string | null;
	pinnedIds?: readonly string[];
	onReorder(activeId: string, overId: string): void;
	/** Bot lane (#W341): tab menus drop workbench session ops. */
	botLane?: boolean;
}

export function SessionTabsStrip(props: SessionTabsStripProps): ReactNode {
	const { tabs, activeId, previewTabId, onReorder } = props;
	const workbench = useContext(SessionTabsWorkbenchContext);

	const pinnedSet = useMemo(() => {
		const ids = props.pinnedIds ?? workbench?.pinnedIds ?? [];
		return new Set(ids);
	}, [props.pinnedIds, workbench?.pinnedIds]);

	const resolvedActions: SessionTabActions = useMemo(
		() => ({
			...props,
			onTogglePin: props.onTogglePin ?? workbench?.onTogglePin,
			onCloseToRight: props.onCloseToRight ?? workbench?.onCloseToRight,
			onNewSession: props.onNewSession ?? workbench?.onNewSession,
			onSplitRight: props.onSplitRight ?? workbench?.onSplitRight,
			onSplitDown: props.onSplitDown ?? workbench?.onSplitDown,
			onTabDragSplitMove: props.onTabDragSplitMove ?? workbench?.onTabDragSplitMove,
			onTabDragSplitEnd: props.onTabDragSplitEnd ?? workbench?.onTabDragSplitEnd,
			chatWidth: props.chatWidth ?? workbench?.chatWidth,
			onToggleChatWidth: props.onToggleChatWidth ?? workbench?.onToggleChatWidth,
		}),
		[props, workbench],
	);

	// Forbid splitting a single session against itself when only 1 tab is open.
	const canSplitTabs = tabs.length > 1;
	const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
	const openMenu = useCallback((id: string, x: number, y: number): void => setMenu({ id, x, y }), []);
	const menuTab = menu ? tabs.find(tab => tab.id === menu.id) : undefined;

	// Soft fade at the edges while more tabs hide behind them.
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const [edges, setEdges] = useState({ left: false, right: false });
	const updateEdges = useCallback((): void => {
		const node = scrollRef.current;
		if (!node) return;
		const max = node.scrollWidth - node.clientWidth;
		const left = node.scrollLeft > 2;
		const right = node.scrollLeft < max - 2;
		setEdges(prev => (prev.left === left && prev.right === right ? prev : { left, right }));
	}, []);
	useEffect(() => {
		updateEdges();
		const node = scrollRef.current;
		if (!node || !globalThis.ResizeObserver) return;
		const observer = new ResizeObserver(updateEdges);
		observer.observe(node);
		return () => observer.disconnect();
	}, [updateEdges, tabs.length]);

	// Keep the active tab in view when it changes, stopping short of the edge
	// fades so the tab's own controls stay readable.
	useEffect(() => {
		const node = scrollRef.current;
		const tab = node?.querySelector<HTMLElement>("[data-active-session-tab]");
		if (!node || !tab) return;
		const delta = sessionTabRevealDelta(node.getBoundingClientRect(), tab.getBoundingClientRect());
		if (delta === 0) return;
		const reducedMotion = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
		node.scrollTo({ left: node.scrollLeft + delta, behavior: reducedMotion ? "auto" : "smooth" });
		updateEdges();
	}, [activeId, updateEdges]);

	// Snap on reorder/close: tabs whose slot moved animate from where they were.
	const flipPrevRef = useRef<Map<string, FlipPoint> | null>(null);
	useLayoutEffect(() => {
		const root = scrollRef.current;
		if (!root) return;
		const prev = flipPrevRef.current;
		flipPrevRef.current = captureRectsByKey(root, "[data-session-tab-id]", "data-session-tab-id");
		if (prev) animateFlip(root, "[data-session-tab-id]", "data-session-tab-id", prev);
	}, [tabs]);

	// Anti-flicker pointer drag:
	// - Horizontal drag NEVER mutates tab order or transforms neighbors during
	//   pointermove; it snapshots slot geometry once, tracks `dropInsertIndex`
	//   with midpoint hysteresis, renders one vertical accent drop line, and
	//   commits `onReorder` ONCE on pointerup.
	// - Downward exit past `stripBottom + DRAG_SPLIT_EXIT_PX` hands off cleanly
	//   to the viewport Drag-to-Split overlay (blocked when only 1 tab exists
	//   and dragged onto itself by the viewport resolver).
	const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
	const [dropIndicator, setDropIndicator] = useState<{ index: number; left: number } | null>(null);
	const [splitDragging, setSplitDragging] = useState(false);
	const suppressClickRef = useRef(false);
	const tabsRef = useRef(tabs);
	tabsRef.current = tabs;
	const actionsRef = useRef(resolvedActions);
	actionsRef.current = resolvedActions;
	const onReorderRef = useRef(onReorder);
	onReorderRef.current = onReorder;

	const dragMetaRef = useRef<{
		tabId: string;
		label: string;
		isBot: boolean;
		pointerId: number;
		startX: number;
		startY: number;
		activated: boolean;
		stripBottom: number;
		slots: TabSlotGeometry[];
		scrollRectLeft: number;
		scrollLeftAtStart: number;
		inSplitMode: boolean;
		dropInsertIndex: number | null;
		lastX: number;
		lastY: number;
		cleanup: () => void;
	} | null>(null);

	const computeDropLineLeft = (
		insertIndex: number,
		slots: readonly TabSlotGeometry[],
		scrollRectLeft: number,
		scrollLeft: number,
	): number => {
		if (slots.length === 0) return 4;
		if (insertIndex <= 0) {
			return Math.max(2, slots[0]!.left - scrollRectLeft + scrollLeft - 1);
		}
		if (insertIndex >= slots.length) {
			return Math.max(2, slots[slots.length - 1]!.right - scrollRectLeft + scrollLeft + 1);
		}
		const prevRight = slots[insertIndex - 1]!.right;
		const nextLeft = slots[insertIndex]!.left;
		return Math.max(2, (prevRight + nextLeft) / 2 - scrollRectLeft + scrollLeft);
	};

	const teardownPointerDrag = useCallback((commit: boolean): void => {
		const meta = dragMetaRef.current;
		if (!meta) return;
		meta.cleanup();
		dragMetaRef.current = null;
		setDraggingTabId(null);
		setDropIndicator(null);
		setSplitDragging(false);
		if (!meta.activated) return;
		suppressClickRef.current = true;
		setTimeout(() => {
			suppressClickRef.current = false;
		}, 0);
		if (meta.inSplitMode) {
			actionsRef.current.onTabDragSplitEnd?.({
				tabId: meta.tabId,
				label: meta.label,
				isBot: meta.isBot,
				clientX: meta.lastX,
				clientY: meta.lastY,
				cancelled: !commit,
			});
			return;
		}
		if (commit && meta.dropInsertIndex !== null) {
			const ids = tabsRef.current.map(item => item.id);
			const overId = tabDropInsertToOverId(ids, meta.tabId, meta.dropInsertIndex);
			if (overId && overId !== meta.tabId) {
				onReorderRef.current(meta.tabId, overId);
			}
		}
	}, []);

	useEffect(() => {
		return () => {
			dragMetaRef.current?.cleanup();
			dragMetaRef.current = null;
		};
	}, []);

	const handlePointerDownSlot = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>, tab: SessionTabRow): void => {
			if (event.button !== 0) return;
			const target = event.target as HTMLElement | null;
			if (target?.closest(".gui-session-tab-ctl")) return;
			teardownPointerDrag(false);

			const scrollEl = scrollRef.current;
			const stripRect = scrollEl?.getBoundingClientRect();
			const stripBottom = stripRect?.bottom ?? 48;

			const snapshotSlots = (): { slots: TabSlotGeometry[]; scrollRectLeft: number; scrollLeft: number } => {
				const node = scrollRef.current;
				if (!node) return { slots: [], scrollRectLeft: 0, scrollLeft: 0 };
				const rect = node.getBoundingClientRect();
				const slotEls = Array.from(node.querySelectorAll<HTMLElement>("[data-session-tab-id]"));
				const slots: TabSlotGeometry[] = [];
				for (const el of slotEls) {
					const id = el.getAttribute("data-session-tab-id");
					if (!id) continue;
					const r = el.getBoundingClientRect();
					slots.push({ id, left: r.left, right: r.right });
				}
				return { slots, scrollRectLeft: rect.left, scrollLeft: node.scrollLeft };
			};

			const onPointerMove = (pe: PointerEvent): void => {
				const meta = dragMetaRef.current;
				if (!meta || (pe.pointerId !== 0 && meta.pointerId !== 0 && pe.pointerId !== meta.pointerId)) return;
				meta.lastX = pe.clientX;
				meta.lastY = pe.clientY;
				if (!meta.activated) {
					const dx = pe.clientX - meta.startX;
					const dy = pe.clientY - meta.startY;
					if (Math.hypot(dx, dy) < TAB_DRAG_ACTIVATION_PX) return;
					meta.activated = true;
					const snap = snapshotSlots();
					meta.slots = snap.slots;
					meta.scrollRectLeft = snap.scrollRectLeft;
					meta.scrollLeftAtStart = snap.scrollLeft;
					setDraggingTabId(meta.tabId);
				}

				const splitHooksAvailable = Boolean(
					actionsRef.current.onTabDragSplitMove || actionsRef.current.onTabDragSplitEnd,
				);
				if (splitHooksAvailable && pe.clientY > meta.stripBottom + DRAG_SPLIT_EXIT_PX) {
					if (!meta.inSplitMode) {
						meta.inSplitMode = true;
						meta.dropInsertIndex = null;
						setDropIndicator(null);
						setSplitDragging(true);
					}
					actionsRef.current.onTabDragSplitMove?.({
						tabId: meta.tabId,
						label: meta.label,
						isBot: meta.isBot,
						clientX: pe.clientX,
						clientY: pe.clientY,
					});
					return;
				}

				if (meta.inSplitMode && pe.clientY <= meta.stripBottom + 8) {
					meta.inSplitMode = false;
					setSplitDragging(false);
					actionsRef.current.onTabDragSplitEnd?.({
						tabId: meta.tabId,
						label: meta.label,
						isBot: meta.isBot,
						clientX: pe.clientX,
						clientY: pe.clientY,
						cancelled: true,
					});
				}

				if (meta.inSplitMode || meta.slots.length < 2) return;
				const nextIndex = computeTabDropInsertIndex(pe.clientX, meta.slots, meta.dropInsertIndex);
				const ids = meta.slots.map(s => s.id);
				const overId = tabDropInsertToOverId(ids, meta.tabId, nextIndex);
				if (!overId) {
					if (meta.dropInsertIndex !== null) {
						meta.dropInsertIndex = null;
						setDropIndicator(null);
					}
					return;
				}
				if (meta.dropInsertIndex !== nextIndex) {
					meta.dropInsertIndex = nextIndex;
					const left = computeDropLineLeft(nextIndex, meta.slots, meta.scrollRectLeft, meta.scrollLeftAtStart);
					setDropIndicator({ index: nextIndex, left });
				}
			};

			const onPointerUp = (pe: PointerEvent): void => {
				const meta = dragMetaRef.current;
				if (!meta || (pe.pointerId !== 0 && meta.pointerId !== 0 && pe.pointerId !== meta.pointerId)) return;
				meta.lastX = pe.clientX;
				meta.lastY = pe.clientY;
				teardownPointerDrag(true);
			};

			const onPointerCancel = (): void => {
				teardownPointerDrag(false);
			};

			const onKeyDown = (ke: KeyboardEvent): void => {
				if (ke.key === "Escape") teardownPointerDrag(false);
			};

			window.addEventListener("pointermove", onPointerMove, { passive: true });
			window.addEventListener("pointerup", onPointerUp);
			window.addEventListener("pointercancel", onPointerCancel);
			window.addEventListener("keydown", onKeyDown);

			dragMetaRef.current = {
				tabId: tab.id,
				label: tab.label,
				isBot: Boolean(tab.bot),
				pointerId: event.pointerId,
				startX: event.clientX,
				startY: event.clientY,
				activated: false,
				stripBottom,
				slots: [],
				scrollRectLeft: stripRect?.left ?? 0,
				scrollLeftAtStart: scrollEl?.scrollLeft ?? 0,
				inSplitMode: false,
				dropInsertIndex: null,
				lastX: event.clientX,
				lastY: event.clientY,
				cleanup: () => {
					window.removeEventListener("pointermove", onPointerMove);
					window.removeEventListener("pointerup", onPointerUp);
					window.removeEventListener("pointercancel", onPointerCancel);
					window.removeEventListener("keydown", onKeyDown);
				},
			};
		},
		[teardownPointerDrag],
	);

	const shouldSuppressClick = useCallback((): boolean => suppressClickRef.current, []);

	const maskImage =
		edges.left && edges.right
			? `linear-gradient(to right, transparent, black ${SESSION_TAB_EDGE_FADE_PX}px, black calc(100% - ${SESSION_TAB_EDGE_FADE_PX}px), transparent)`
			: edges.left
				? `linear-gradient(to right, transparent, black ${SESSION_TAB_EDGE_FADE_PX}px)`
				: edges.right
					? `linear-gradient(to right, black calc(100% - ${SESSION_TAB_EDGE_FADE_PX}px), transparent)`
					: undefined;

	const readingWidth: ChatReadingWidth = resolvedActions.chatWidth ?? "centered";
	const isSingleBreadcrumb = tabs.length === 1 && activeId === tabs[0]?.id;
	const showQuickActions = Boolean(
		resolvedActions.onNewSession ||
		resolvedActions.onToggleChatWidth ||
		(activeId && (resolvedActions.onSplitRight || resolvedActions.onSplitDown)),
	);

	return (
		<div
			className={`gui-session-tabs gui-session-tabs--workbench${props.botLane ? " gui-session-tabs--bot" : ""}${
				isSingleBreadcrumb ? " gui-session-tabs--single" : ""
			}`}
			data-tabs-mode={isSingleBreadcrumb ? "breadcrumb" : "strip"}
			data-split-dragging={splitDragging ? "true" : undefined}
			data-tab-dragging={draggingTabId ? "true" : undefined}
			role="tablist"
			aria-label={t("session tabs")}
		>
			<div
				ref={scrollRef}
				onScroll={updateEdges}
				onWheel={scrollTabsWithWheel}
				className="gui-session-tabs-scroll"
				style={maskImage ? { maskImage, WebkitMaskImage: maskImage } : undefined}
			>
				{tabs.map(tab => (
					<SessionTabItem
						key={tab.id}
						tab={tab}
						isActive={tab.id === activeId}
						isPreview={tab.id === previewTabId}
						isPinned={Boolean(tab.pinned) || pinnedSet.has(tab.id)}
						isDragging={draggingTabId === tab.id}
						singleBreadcrumb={isSingleBreadcrumb}
						menuOpen={menu?.id === tab.id}
						onOpenMenu={openMenu}
						onPointerDownSlot={handlePointerDownSlot}
						shouldSuppressClick={shouldSuppressClick}
						actions={resolvedActions}
					/>
				))}
				{dropIndicator ? (
					<span
						className="gui-session-tab-drop-line"
						data-drop-insert-index={dropIndicator.index}
						style={{ left: `${dropIndicator.left}px` }}
						aria-hidden="true"
					/>
				) : null}
			</div>
			{showQuickActions ? (
				<div className="gui-session-tabs-actions" data-gui-window-drag="off">
					{resolvedActions.onNewSession ? (
						<button
							type="button"
							className="gui-session-tabs-action-btn"
							title={t("sessions.newSessionTab")}
							aria-label={t("sessions.newSessionTab")}
							onClick={() => resolvedActions.onNewSession?.()}
						>
							<Icon name="add" className="h-3.5 w-3.5" />
						</button>
					) : null}
					{activeId && resolvedActions.onSplitRight ? (
						<button
							type="button"
							className="gui-session-tabs-action-btn"
							title={canSplitTabs ? t("sessions.splitRight") : t("sessions.selfSplitBlocked")}
							aria-label={t("sessions.splitRight")}
							disabled={!canSplitTabs}
							onClick={() => resolvedActions.onSplitRight?.(activeId)}
						>
							<SplitColumnsGlyph />
						</button>
					) : null}
					{activeId && resolvedActions.onSplitDown ? (
						<button
							type="button"
							className="gui-session-tabs-action-btn"
							title={canSplitTabs ? t("sessions.splitDown") : t("sessions.selfSplitBlocked")}
							aria-label={t("sessions.splitDown")}
							disabled={!canSplitTabs}
							onClick={() => resolvedActions.onSplitDown?.(activeId)}
						>
							<SplitRowsGlyph />
						</button>
					) : null}
					{resolvedActions.onToggleChatWidth ? (
						<button
							type="button"
							className="gui-session-tabs-action-btn"
							data-reading-width-toggle=""
							data-chat-width={readingWidth}
							aria-pressed={readingWidth === "full"}
							title={`${t("sessions.toggleReadingWidth")} · ${
								readingWidth === "centered"
									? t("sessions.readingWidthCentered")
									: t("sessions.readingWidthFull")
							}`}
							aria-label={t("sessions.toggleReadingWidth")}
							onClick={() => resolvedActions.onToggleChatWidth?.()}
						>
							<ReadingWidthGlyph mode={readingWidth} />
						</button>
					) : null}
				</div>
			) : null}
			<ContextMenu
				open={menuTab !== undefined}
				x={menu?.x ?? 0}
				y={menu?.y ?? 0}
				items={
					menuTab
						? tabMenuItems(
								menuTab,
								menuTab.id === previewTabId,
								Boolean(menuTab.pinned) || pinnedSet.has(menuTab.id),
								resolvedActions,
								props.botLane ?? false,
								canSplitTabs,
							)
						: []
				}
				onClose={() => setMenu(null)}
			/>
		</div>
	);
}
