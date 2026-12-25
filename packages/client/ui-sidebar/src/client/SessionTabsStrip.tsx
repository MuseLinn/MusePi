import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	type DragStartEvent,
	MouseSensor,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import { horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS as DndCSS } from "@dnd-kit/utilities";
import { t } from "@musepi/client-core";
import { animateFlip, captureRectsByKey, type FlipPoint } from "@musepi/client-core/src/lib/flip";
import { SESSION_TAB_EDGE_FADE_PX, sessionTabRevealDelta } from "@musepi/client-core/src/lib/session-tab-reveal";
import { SessionTabsWorkbenchContext, type TabSplitDragPayload } from "@musepi/client-core/src/lib/session-tabs";
import { ContextMenu, type ContextMenuItem } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { Icon } from "@musepi/client-ui-primitives";
import { restrictToXAxis } from "@musepi/client-ui-settings-form";
import type { ReactNode } from "react";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

/** Firefox reports wheel deltas in lines rather than pixels. */
const WHEEL_LINE_PIXELS = 16;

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
}

function tabMenuItems(
	tab: SessionTabRow,
	isPreview: boolean,
	isPinned: boolean,
	actions: SessionTabActions,
	botLane = false,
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
		...(actions.onSplitRight
			? [
					{
						label: t("sessions.splitRight"),
						icon: "layout-right",
						divider: true,
						onSelect: () => actions.onSplitRight?.(tab.id),
					},
				]
			: []),
		...(actions.onSplitDown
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

function SessionTabItem({
	tab,
	isActive,
	isPreview,
	isPinned,
	menuOpen,
	onOpenMenu,
	actions,
}: {
	tab: SessionTabRow;
	isActive: boolean;
	isPreview: boolean;
	isPinned: boolean;
	menuOpen: boolean;
	onOpenMenu(id: string, x: number, y: number): void;
	actions: SessionTabActions;
}): ReactNode {
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: tab.id });
	const showDot = tab.working || (tab.unread && !isActive);
	// Italic ONLY when truly an unpinned preview tab — never make normal bot
	// tabs or regular drafts look broken/italic.
	const italicPreview = isPreview && !isPinned && !tab.bot;
	const select = (): void => {
		if (isPreview) actions.onKeepOpen(tab.id);
		if (!isActive) actions.onSelect(tab.id);
	};
	return (
		<div
			ref={setNodeRef}
			data-session-tab-id={tab.id}
			data-pinned={isPinned ? "true" : undefined}
			style={{ transform: DndCSS.Translate.toString(transform), transition }}
			className={`gui-session-tab-slot${isPinned ? " gui-session-tab-slot--pinned" : ""}${
				isDragging ? " gui-session-tab-slot--dragging" : ""
			}`}
			{...attributes}
			{...listeners}
			/* dnd-kit defaults this wrapper to a button. The inner element owns the
			 * tab semantics, so exposing both roles creates invalid nested controls. */
			role={undefined}
			tabIndex={undefined}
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
				style={tab.bot ? ({ "--tab-tint": tab.bot.tint } as React.CSSProperties) : undefined}
				className={`gui-session-tab group/session-tab${isActive ? " gui-session-tab--active" : ""}${
					isPinned ? " gui-session-tab--pinned" : ""
				}`}
				onClick={select}
				onDoubleClick={() => {
					if (isPreview) actions.onKeepOpen(tab.id);
				}}
				onKeyDown={event => {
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
					{isPinned ? (
						<Icon name="pushpin-2-fill" className="gui-session-tab-pin-icon" aria-hidden="true" />
					) : null}
					{tab.bot ? (
						<span className="gui-session-tab-face" aria-hidden="true">
							{tab.bot.face}
							<span className="gui-session-tab-bot-dot" />
						</span>
					) : null}
					<span
						className={`gui-session-tab-label${italicPreview ? " gui-session-tab-label--preview" : ""}`}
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
		}),
		[props, workbench],
	);

	const sensors = useSensors(
		useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
		useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
	);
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

	// Drag-to-Split hand-off: while dragging a tab in dnd-kit, moving the
	// pointer downward past the strip hands off to the viewport split overlay.
	const [splitDragging, setSplitDragging] = useState(false);
	const dragMetaRef = useRef<{
		tabId: string;
		label: string;
		stripBottom: number;
		inSplitMode: boolean;
		lastX: number;
		lastY: number;
		cleanup: () => void;
	} | null>(null);

	const teardownSplitDrag = useCallback(
		(commit: boolean): boolean => {
			const meta = dragMetaRef.current;
			if (!meta) return false;
			meta.cleanup();
			dragMetaRef.current = null;
			setSplitDragging(false);
			if (meta.inSplitMode) {
				resolvedActions.onTabDragSplitEnd?.({
					tabId: meta.tabId,
					label: meta.label,
					clientX: meta.lastX,
					clientY: meta.lastY,
					cancelled: !commit,
				});
				return true;
			}
			return false;
		},
		[resolvedActions],
	);

	useEffect(() => {
		return () => {
			dragMetaRef.current?.cleanup();
			dragMetaRef.current = null;
		};
	}, []);

	const handleDragStart = useCallback(
		(event: DragStartEvent): void => {
			if (!resolvedActions.onTabDragSplitMove && !resolvedActions.onTabDragSplitEnd) return;
			const tabId = String(event.active.id);
			const row = tabs.find(item => item.id === tabId);
			if (!row) return;
			const stripBottom = scrollRef.current?.getBoundingClientRect().bottom ?? 48;
			const onPointerMove = (pe: PointerEvent): void => {
				const meta = dragMetaRef.current;
				if (!meta) return;
				meta.lastX = pe.clientX;
				meta.lastY = pe.clientY;
				if (pe.clientY > meta.stripBottom + DRAG_SPLIT_EXIT_PX) {
					if (!meta.inSplitMode) {
						meta.inSplitMode = true;
						setSplitDragging(true);
					}
					resolvedActions.onTabDragSplitMove?.({
						tabId: meta.tabId,
						label: meta.label,
						clientX: pe.clientX,
						clientY: pe.clientY,
					});
				} else if (meta.inSplitMode && pe.clientY <= meta.stripBottom + 8) {
					meta.inSplitMode = false;
					setSplitDragging(false);
					resolvedActions.onTabDragSplitEnd?.({
						tabId: meta.tabId,
						label: meta.label,
						clientX: pe.clientX,
						clientY: pe.clientY,
						cancelled: true,
					});
				}
			};
			const onKeyDown = (ke: KeyboardEvent): void => {
				if (ke.key === "Escape") teardownSplitDrag(false);
			};
			window.addEventListener("pointermove", onPointerMove, { passive: true });
			window.addEventListener("keydown", onKeyDown);
			dragMetaRef.current = {
				tabId,
				label: row.label,
				stripBottom,
				inSplitMode: false,
				lastX: 0,
				lastY: 0,
				cleanup: () => {
					window.removeEventListener("pointermove", onPointerMove);
					window.removeEventListener("keydown", onKeyDown);
				},
			};
		},
		[resolvedActions, tabs, teardownSplitDrag],
	);

	const handleDragEnd = useCallback(
		(event: DragEndEvent): void => {
			const handledSplit = teardownSplitDrag(true);
			if (handledSplit) return;
			const { active, over } = event;
			if (over && active.id !== over.id) onReorder(String(active.id), String(over.id));
		},
		[onReorder, teardownSplitDrag],
	);

	const handleDragCancel = useCallback((): void => {
		teardownSplitDrag(false);
	}, [teardownSplitDrag]);

	const maskImage =
		edges.left && edges.right
			? `linear-gradient(to right, transparent, black ${SESSION_TAB_EDGE_FADE_PX}px, black calc(100% - ${SESSION_TAB_EDGE_FADE_PX}px), transparent)`
			: edges.left
				? `linear-gradient(to right, transparent, black ${SESSION_TAB_EDGE_FADE_PX}px)`
				: edges.right
					? `linear-gradient(to right, black calc(100% - ${SESSION_TAB_EDGE_FADE_PX}px), transparent)`
					: undefined;

	const showQuickActions = Boolean(
		resolvedActions.onNewSession || (activeId && (resolvedActions.onSplitRight || resolvedActions.onSplitDown)),
	);

	return (
		<div
			className={`gui-session-tabs gui-session-tabs--workbench${props.botLane ? " gui-session-tabs--bot" : ""}`}
			data-split-dragging={splitDragging ? "true" : undefined}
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
				<DndContext
					sensors={sensors}
					collisionDetection={closestCenter}
					modifiers={[restrictToXAxis]}
					onDragStart={handleDragStart}
					onDragEnd={handleDragEnd}
					onDragCancel={handleDragCancel}
				>
					<SortableContext items={tabs.map(tab => tab.id)} strategy={horizontalListSortingStrategy}>
						{tabs.map(tab => (
							<SessionTabItem
								key={tab.id}
								tab={tab}
								isActive={tab.id === activeId}
								isPreview={tab.id === previewTabId}
								isPinned={Boolean(tab.pinned) || pinnedSet.has(tab.id)}
								menuOpen={menu?.id === tab.id}
								onOpenMenu={openMenu}
								actions={resolvedActions}
							/>
						))}
					</SortableContext>
				</DndContext>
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
							title={t("sessions.splitRight")}
							aria-label={t("sessions.splitRight")}
							onClick={() => resolvedActions.onSplitRight?.(activeId)}
						>
							<SplitColumnsGlyph />
						</button>
					) : null}
					{activeId && resolvedActions.onSplitDown ? (
						<button
							type="button"
							className="gui-session-tabs-action-btn"
							title={t("sessions.splitDown")}
							aria-label={t("sessions.splitDown")}
							onClick={() => resolvedActions.onSplitDown?.(activeId)}
						>
							<SplitRowsGlyph />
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
							)
						: []
				}
				onClose={() => setMenu(null)}
			/>
		</div>
	);
}
