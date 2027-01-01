/**
 * Surface-scoped multi-instance tab strip.
 *
 * Scope note (architecture boundary):
 * the RightRail is the single navigation axis — a panel-header tab row that
 * duplicates that role was architecturally vetoed. What this component
 * provides is the *other* tab shape: multiple live instances INSIDE one
 * surface (openchamber file/chat/browser tabs, WorkBuddy doc tabs), switching
 * content within the surface the same way GitPanel's sub-tabs do, plus
 * multi-instance + drag reorder + close.
 *
 * Deliberately NOT here: docking, pop-out, cross-panel drag, or any notion of
 * "which surface is active" — that stays in ChatView's activeView state.
 */

import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	PointerSensor,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import { arrayMove, horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { t } from "@musepi/client-core";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import { useTabMotion } from "@musepi/client-core/src/lib/use-tab-motion";
import { FillWipeIcon } from "@musepi/client-ui-primitives/src/client/FillWipeIcon";
import { restrictToXAxis } from "@musepi/client-ui-settings-form";
import type { LucideIcon } from "lucide-react";
import { Volume2, VolumeX } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

/** One open instance inside a surface. Content lives elsewhere; the strip
 *  only tracks tab metadata, so serialization stays trivial. */
export interface SurfaceTab {
	/** Stable identity (e.g. file path, doc id). Never an array index. */
	readonly id: string;
	title: string;
	/** Decorative built-in, favicon, or fallback visual. */
	icon?: ReactNode;
	/** Built-in surface glyph; fills on selection via FillWipeIcon. */
	glyph?: LucideIcon;
	/** Agent activity on this instance, including background tabs. */
	agentActive?: boolean;
	/** Unsaved-changes dot. */
	dirty?: boolean;
	/** Replaceable file preview, shown in italics and pinned by double click. */
	preview?: boolean;
	/** Ephemeral inspector/helper tab visually separated from workspace tabs. */
	inspector?: boolean;
	/** Optional per-tab audio indicator & mute toggle (managed browser tabs). */
	audio?: {
		audible: boolean;
		muted: boolean;
		onToggleMute(): void;
		muteLabel: string;
		unmuteLabel: string;
	};
}

export interface SurfaceTabState {
	tabs: SurfaceTab[];
	activeId: string | null;
}

/* ------------------------------------------------------------------ */
/* Pure state helpers (exported for bun:test — no React involved).     */
/* ------------------------------------------------------------------ */

/** Move `fromId` before/after `toId` preserving everything else. No-op when
 *  either id is unknown or both are equal (reference-stable return). */
export function reorderSurfaceTabs(tabs: SurfaceTab[], fromId: string, toId: string): SurfaceTab[] {
	const from = tabs.findIndex(t => t.id === fromId);
	const to = tabs.findIndex(t => t.id === toId);
	if (from === -1 || to === -1 || from === to) return tabs;
	return arrayMove(tabs, from, to);
}

/** Close by id and pick the next active tab: right neighbour first, then
 *  left, then null. Returning the pair keeps the "who becomes active" rule
 *  in one testable place instead of smearing it across components. */
export function closeSurfaceTab(state: SurfaceTabState, id: string): SurfaceTabState {
	const idx = state.tabs.findIndex(t => t.id === id);
	if (idx === -1) return state;
	const tabs = state.tabs.filter(t => t.id !== id);
	if (state.activeId !== id) return { tabs, activeId: state.activeId };
	const next = tabs[Math.min(idx, tabs.length - 1)];
	return { tabs, activeId: next?.id ?? null };
}

const SURFACE_TABS_SCHEMA_VERSION = 1;

interface SerializedSurfaceTabs {
	v: number;
	tabs: Array<{ id: string; title: string }>;
	activeId: string | null;
}

/** Persist labels only — content belongs to each surface's own store (docs →
 *  its store, terminal → its pty, board → its model). Keeping them decoupled
 *  means a tab layout restore can never resurrect stale content. */
export function serializeSurfaceTabs(state: SurfaceTabState): SerializedSurfaceTabs {
	return {
		v: SURFACE_TABS_SCHEMA_VERSION,
		tabs: state.tabs.map(({ id, title }) => ({ id, title })),
		activeId: state.activeId,
	};
}

/** Unknown versions are dropped, not best-effort migrated: restoring a
 *  misread layout loses a reopen click, restoring a broken one loses trust. */
export function restoreSurfaceTabs(raw: unknown): SurfaceTabState {
	if (typeof raw !== "object" || raw === null) return { tabs: [], activeId: null };
	const r = raw as Partial<SerializedSurfaceTabs>;
	if (r.v !== SURFACE_TABS_SCHEMA_VERSION) return { tabs: [], activeId: null };
	const tabs = (r.tabs ?? [])
		.filter((t): t is { id: string; title: string } => typeof t?.id === "string" && typeof t?.title === "string")
		.map(({ id, title }) => ({ id, title }));
	const activeId = typeof r.activeId === "string" && tabs.some(t => t.id === r.activeId) ? r.activeId : null;
	return { tabs, activeId: activeId ?? tabs[0]?.id ?? null };
}

/* ------------------------------------------------------------------ */
/* Hook                                                                */
/* ------------------------------------------------------------------ */

export interface UseSurfaceTabsResult extends SurfaceTabState {
	open(id: string, title: string): void;
	close(id: string): void;
	activate(id: string): void;
	reorder(fromId: string, toId: string): void;
	rename(id: string, title: string): void;
	setDirty(id: string, dirty: boolean): void;
}

const SURFACE_TABS_KEEP_MOUNTED_LIMIT = 8;

/**
 * @param storageKey e.g. `musepi-gui-doc-tabs-${cwd}` — compose with cwd when
 *   the set of instances is per-project (terminal-tabs precedent).
 * @param onWarn keep-mounted pressure report; wire to your toast/logger.
 */
export function useSurfaceTabs(storageKey: string, onWarn?: (message: string) => void): UseSurfaceTabsResult {
	const [state, setState] = useState<SurfaceTabState>(() => {
		try {
			const raw = localStorage.getItem(storageKey);
			return raw ? restoreSurfaceTabs(JSON.parse(raw)) : { tabs: [], activeId: null };
		} catch {
			return { tabs: [], activeId: null };
		}
	});

	// Persist on every change. Labels are tiny; no debounce needed.
	useEffect(() => {
		try {
			localStorage.setItem(storageKey, JSON.stringify(serializeSurfaceTabs(state)));
		} catch {
			// Storage full / disabled — tab layout is cosmetic, never fatal.
		}
	}, [storageKey, state]);

	// All mutators are useCallback-stable: callers put them in dependency
	// arrays of their own callbacks/effects (e.g. an openPreview that an
	// artifact-open effect depends on), so an unstable identity here would
	// re-run those effects on every render.
	const open = useCallback(
		(id: string, title: string): void => {
			setState(s => {
				if (s.tabs.some(t => t.id === id)) return { ...s, activeId: id };
				const keepMounted = s.tabs.length + 1;
				if (keepMounted > SURFACE_TABS_KEEP_MOUNTED_LIMIT) {
					onWarn?.(`surface tabs over keep-mounted limit (${SURFACE_TABS_KEEP_MOUNTED_LIMIT})`);
				}
				return { tabs: [...s.tabs, { id, title }], activeId: id };
			});
		},
		[onWarn],
	);

	const close = useCallback((id: string): void => setState(s => closeSurfaceTab(s, id)), []);
	const activate = useCallback(
		(id: string): void => setState(s => (s.activeId === id ? s : { ...s, activeId: id })),
		[],
	);
	const reorder = useCallback(
		(fromId: string, toId: string): void =>
			setState(s => {
				const tabs = reorderSurfaceTabs(s.tabs, fromId, toId);
				return tabs === s.tabs ? s : { ...s, tabs };
			}),
		[],
	);
	const rename = useCallback(
		(id: string, title: string): void =>
			setState(s => ({ ...s, tabs: s.tabs.map(t => (t.id === id ? { ...t, title } : t)) })),
		[],
	);
	const setDirty = useCallback(
		(id: string, dirty: boolean): void =>
			setState(s => ({ ...s, tabs: s.tabs.map(t => (t.id === id ? { ...t, dirty } : t)) })),
		[],
	);

	return { ...state, open, close, activate, reorder, rename, setDirty };
}

/* ------------------------------------------------------------------ */
/* Strip                                                               */
/* ------------------------------------------------------------------ */

export interface SurfaceTabStripProps {
	tabs: readonly SurfaceTab[];
	activeId: string | null;
	onActivate(id: string): void;
	onClose(id: string): void;
	onPin?(id: string): void;
	onReorder(fromId: string, toId: string): void;
	/** Right-click on a tab (viewport coords). The host owns the menu — the
	 *  strip stays a pure tab widget. */
	onTabContextMenu?(id: string, x: number, y: number): void;
	/** Localized "close" verb for the close button's aria-label. */
	closeLabel?: string;
	ariaLabel?: string;
}

/** Horizontal, drag-reorderable, closable tab strip (WorkBuddy doc-tabs /
 *  openchamber SortableTabsStrip parity). Scrollable when crowded; tabs flex
 *  to fill and clamp between min/max width before the scrollbar appears.
 *
 *  Renders its OWN DndContext — for cross-container drag (panel split columns)
 *  use {@link SurfaceTabStripSortable} inside a parent-owned DndContext. */
export function SurfaceTabStrip({
	tabs,
	activeId,
	onActivate,
	onClose,
	onPin,
	onReorder,
	onTabContextMenu,
	closeLabel = "close",
	ariaLabel,
}: SurfaceTabStripProps): ReactNode {
	// Same sensor tuning as RightRail's rail reorder (distance 8 keeps clicks
	// click-y; touch needs the long-press delay so scrolling still scrolls).
	// Desktop drags arm on mousedown; touch keeps the long-press gate so a
	// swipe still scrolls the strip. This avoids the pointer activator's
	// isPrimary/button preconditions on Electron.
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
		useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
	);

	const onDragEnd = (e: DragEndEvent): void => {
		const active = String(e.active.id);
		const over = e.over ? String(e.over.id) : null;
		if (!over || active === over) return;
		onReorder(active, over);
	};

	return (
		<DndContext
			sensors={sensors}
			collisionDetection={closestCenter}
			modifiers={[restrictToXAxis]}
			onDragEnd={onDragEnd}
		>
			<SurfaceTabStripSortable
				tabs={tabs}
				activeId={activeId}
				onActivate={onActivate}
				onClose={onClose}
				onPin={onPin}
				onReorder={onReorder}
				onTabContextMenu={onTabContextMenu}
				closeLabel={closeLabel}
				ariaLabel={ariaLabel}
			/>
		</DndContext>
	);
}

/** The sortable strip content WITHOUT a DndContext — for embedding inside a
 *  parent-owned context (panel split columns share one context so a tab can
 *  drag across columns; the parent decides reorder-vs-move from the over id). */
function SurfaceTabStripContent({
	tabs,
	activeId,
	onActivate,
	onClose,
	onPin,
	onReorder,
	onTabContextMenu,
	closeLabel = "close",
	ariaLabel,
}: SurfaceTabStripProps): ReactNode {
	// 横向边缘羽化:实例 tab 条横向滚动时左右羽化(只在溢出时出现)。
	const stripRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(stripRef);
	const motion = useTabMotion(tabs);

	// Exclude tabs scrolled completely outside the horizontal strip viewport via
	// `data-tab-offscreen="true"` (`visibility: hidden`) so Chromium's Electron
	// DraggableRegions collector cannot project stale `no-drag` boxes over
	// neighbouring topbar drag bands or window controls.
	useLayoutEffect(() => {
		const el = stripRef.current;
		if (!el) return;
		const syncOffscreenTabs = (): void => {
			const sr = el.getBoundingClientRect();
			const children = el.querySelectorAll<HTMLElement>(":scope > .gui-surface-tab");
			if (sr.width <= 0 || el.scrollWidth <= el.clientWidth + 1) {
				for (const child of children) {
					if (child.dataset.tabOffscreen !== undefined) delete child.dataset.tabOffscreen;
				}
				return;
			}
			for (const child of children) {
				if (child.classList.contains("gui-surface-tab--dragging")) {
					if (child.dataset.tabOffscreen !== undefined) delete child.dataset.tabOffscreen;
					continue;
				}
				const cr = child.getBoundingClientRect();
				const off = cr.width > 0 && (cr.right <= sr.left + 1 || cr.left >= sr.right - 1);
				if (off) {
					if (child.dataset.tabOffscreen !== "true") child.dataset.tabOffscreen = "true";
				} else if (child.dataset.tabOffscreen !== undefined) {
					delete child.dataset.tabOffscreen;
				}
			}
		};
		syncOffscreenTabs();
		el.addEventListener("scroll", syncOffscreenTabs, { passive: true });
		const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncOffscreenTabs) : null;
		observer?.observe(el);
		return () => {
			el.removeEventListener("scroll", syncOffscreenTabs);
			observer?.disconnect();
		};
	}, [tabs, activeId, motion.tabs]);

	return (
		<div
			ref={stripRef}
			className="gui-surface-tabs"
			role="tablist"
			aria-label={ariaLabel}
			aria-orientation="horizontal"
		>
			<SortableContext items={tabs.map(t => t.id)} strategy={horizontalListSortingStrategy}>
				{motion.tabs.map(tab => {
					if (motion.closingIds.has(tab.id)) {
						return (
							<div
								key={tab.id}
								className="gui-surface-tab gui-surface-tab--closing"
								data-motion="closing"
								aria-hidden="true"
								inert
							>
								{tab.glyph ? (
									<span className="gui-surface-tab-icon" aria-hidden="true">
										<FillWipeIcon icon={tab.glyph} size={14} />
									</span>
								) : tab.icon ? (
									<span className="gui-surface-tab-icon" aria-hidden="true">
										{tab.icon}
									</span>
								) : null}
								<span className="gui-surface-tab-title">{tab.title}</span>
								{tab.agentActive ? (
									<span className="gui-surface-tab-agent">
										<span aria-hidden="true">{t("tools.agentCreatedTab")}</span>
										<span className="sr-only">{t("general.agentRunning")}</span>
									</span>
								) : null}
							</div>
						);
					}
					return (
						<SurfaceTabButton
							key={tab.id}
							tab={tab}
							active={tab.id === activeId}
							entering={motion.enteringIds.has(tab.id)}
							closeLabel={closeLabel}
							onActivate={onActivate}
							onClose={onClose}
							onPin={onPin}
							onTabContextMenu={onTabContextMenu}
						/>
					);
				})}
			</SortableContext>
		</div>
	);
}

/**
 * Strip content for a parent-owned DndContext (panel split columns).
 *
 * The parent owns the drag so a tab can cross columns, and it decides
 * reorder-versus-move from the resolved over id. Wrapping another context here
 * would trap the gesture in this strip: the parent's drag start never fires,
 * so its drop zones stay unarmed. Every host supplies a context —
 * `SurfaceTabStrip` for a standalone strip, the panel for its own strips.
 */
export function SurfaceTabStripSortable(props: SurfaceTabStripProps): ReactNode {
	return <SurfaceTabStripContent {...props} />;
}

function SurfaceTabButton({
	tab,
	active,
	entering,
	closeLabel,
	onActivate,
	onClose,
	onPin,
	onTabContextMenu,
}: {
	tab: SurfaceTab;
	active: boolean;
	entering: boolean;
	closeLabel: string;
	onActivate(id: string): void;
	onClose(id: string): void;
	onPin?(id: string): void;
	onTabContextMenu?(id: string, x: number, y: number): void;
}): ReactNode {
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: tab.id });
	const ref = useRef<HTMLButtonElement | null>(null);

	// Keep the active tab visible when the strip overflows (12 open docs must
	// not hide the current one behind the scroll edge).
	useEffect(() => {
		if (!active || !ref.current) return;
		if (ref.current.dataset.tabOffscreen !== undefined) delete ref.current.dataset.tabOffscreen;
		ref.current.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [active]);

	return (
		<button
			ref={node => {
				setNodeRef(node);
				ref.current = node;
			}}
			type="button"
			// dnd-kit's injected attributes (role="button", tabIndex, aria-*)
			// must come FIRST: everything below re-asserts tab semantics on top
			// of them, otherwise every tab becomes a focusable "button" and the
			// roving-tabindex contract is lost.
			{...attributes}
			role="tab"
			aria-selected={active}
			tabIndex={active ? 0 : -1}
			className={`gui-surface-tab${active ? " gui-surface-tab--active" : ""}${tab.preview ? " gui-surface-tab--preview" : ""}${tab.inspector ? " gui-surface-tab--inspector" : ""}${tab.dirty ? " gui-surface-tab--dirty" : ""}${isDragging ? " gui-surface-tab--dragging" : ""}${entering ? " gui-surface-tab--entering" : ""}`}
			data-inspector={tab.inspector ? "true" : undefined}
			data-motion={entering ? "entering" : undefined}
			style={{ transform: CSS.Transform.toString(transform), transition }}
			onClick={() => onActivate(tab.id)}
			onDoubleClick={() => {
				if (tab.preview) onPin?.(tab.id);
			}}
			onContextMenu={e => {
				if (!onTabContextMenu) return;
				e.preventDefault();
				onTabContextMenu(tab.id, e.clientX, e.clientY);
			}}
			// Middle-click closes (browser default would start autoscroll).
			onAuxClick={e => {
				if (e.button === 1) {
					e.preventDefault();
					onClose(tab.id);
				}
			}}
			// Activator listeners go LAST: no explicit prop above may shadow
			// onMouseDown/onPointerDown and leave the tab with no drag handler.
			{...listeners}
		>
			{tab.glyph ? (
				<span className="gui-surface-tab-icon" aria-hidden="true">
					<FillWipeIcon icon={tab.glyph} active={active} size={14} />
				</span>
			) : tab.icon ? (
				<span className="gui-surface-tab-icon" aria-hidden="true">
					{tab.icon}
				</span>
			) : null}
			<span className="gui-surface-tab-title">{tab.title}</span>
			{tab.agentActive ? (
				<span className="gui-surface-tab-agent">
					<span aria-hidden="true">{t("tools.agentCreatedTab")}</span>
					<span className="sr-only">{t("general.agentRunning")}</span>
				</span>
			) : null}
			{tab.audio && (tab.audio.audible || tab.audio.muted) ? (
				<span
					className={`gui-surface-tab-audio${tab.audio.muted ? " gui-surface-tab-audio--muted" : " gui-surface-tab-audio--audible"}`}
					role="button"
					tabIndex={-1}
					title={tab.audio.muted ? tab.audio.unmuteLabel : tab.audio.muteLabel}
					aria-label={`${tab.audio.muted ? tab.audio.unmuteLabel : tab.audio.muteLabel} ${tab.title}`}
					aria-pressed={tab.audio.muted}
					data-tab-audio={tab.audio.muted ? "muted" : "audible"}
					onPointerDown={e => e.stopPropagation()}
					onMouseDown={e => e.stopPropagation()}
					onClick={e => {
						e.stopPropagation();
						tab.audio?.onToggleMute();
					}}
					onKeyDown={e => {
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault();
							e.stopPropagation();
							tab.audio?.onToggleMute();
						}
					}}
				>
					{tab.audio.muted ? (
						<VolumeX className="h-3 w-3" aria-hidden="true" />
					) : (
						<Volume2 className="h-3 w-3" aria-hidden="true" />
					)}
				</span>
			) : null}
			{/* One 18px slot owns both affordances: the unsaved dot sits in the
			 *  close button's place, and hovering the tab swaps it back to ×
			 *  (VS Code's change-indicator behavior). Rendering both at once
			 *  made a dirty active tab read as "dot AND close". */}
			<span className="gui-surface-tab-action">
				{tab.dirty ? <span className="gui-surface-tab-dirty" aria-hidden="true" /> : null}
				<span
					className="gui-surface-tab-close"
					role="button"
					tabIndex={-1}
					aria-label={`${closeLabel} ${tab.title}`}
					onPointerDown={e => e.stopPropagation()}
					onMouseDown={e => e.stopPropagation()}
					onClick={e => {
						// Without this the click activates the tab before closing it.
						e.stopPropagation();
						onClose(tab.id);
					}}
					onKeyDown={e => {
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault();
							e.stopPropagation();
							onClose(tab.id);
						}
					}}
				>
					×
				</span>
			</span>
		</button>
	);
}

/**
 * Panel body for a keep-mounted tab strip: instances stay in the DOM hidden
 * with `display:none` (cursor / scroll / iframe state survive), while
 * `unmount` kinds are dropped when inactive. Default is keep-mounted because
 * every current candidate surface (docs, canvas, terminal) loses state on
 * unmount; pass `unmountIds` for the cheap-to-rebuild ones.
 */
export function SurfaceTabPanels({
	tabs,
	activeId,
	unmountIds,
	render,
}: {
	tabs: readonly SurfaceTab[];
	activeId: string | null;
	unmountIds?: ReadonlySet<string>;
	render(tab: SurfaceTab): ReactNode;
}): ReactNode {
	const unmount = useMemo(() => unmountIds ?? new Set<string>(), [unmountIds]);
	return (
		<>
			{tabs.map(tab => {
				const active = tab.id === activeId;
				if (!active && unmount.has(tab.id)) return null;
				return (
					<div
						key={tab.id}
						role="tabpanel"
						hidden={!active}
						style={{ display: active ? undefined : "none" }}
						className="gui-surface-tabpanel"
					>
						{render(tab)}
					</div>
				);
			})}
		</>
	);
}
