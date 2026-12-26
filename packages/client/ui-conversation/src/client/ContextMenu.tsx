import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { Icon, useFloatingMenu } from "@musepi/client-ui-primitives";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface ContextMenuItem {
	label?: string;
	/** Secondary line under the label — explains what the action does
	 *  (right-click menus carry terse verbs; the description disambiguates). */
	description?: string;
	icon?: string;
	/** Optional custom icon element (e.g. a Lucide glyph shared with the rail). */
	iconNode?: ReactNode;
	/** Omitted on divider-only items (no label / no icon / no action). */
	onSelect?(): void;
	/** Shortcut hint shown right-aligned (⌘N style). */
	hint?: string;
	/** Renders a divider before this item. An item with `divider` and no
	 *  `label`/`onSelect`/`icon` is a standalone separator — it renders the
	 *  line only, never an empty menu row. */
	divider?: boolean;
	danger?: boolean;
	/** Disabled item (grayed, not clickable). */
	disabled?: boolean;
	/** Accent color name for the leading dot (group color picker). */
	color?: string;
	/** Optional nested cascading submenu items (hover, click, or ArrowRight opens it). */
	submenu?: ContextMenuItem[];
}

/**
 * A `divider` item carrying no label / description / icon / action is a
 * standalone separator — it must render the line alone. Rendering it as a row
 * too produced the blank clickable menu item between "copy path" and "remove
 * project" (issue #13): the project menu passes a bare `{ divider: true }`
 * while the group menus hang `divider` on the following real item.
 */
export function isDividerOnly(item: ContextMenuItem): boolean {
	return item.divider === true && !item.label && !item.description && !item.onSelect && !item.icon && !item.submenu;
}

const SUBMENU_MIN_W = 216;
const SUBMENU_EDGE_PAD = 8;

interface OpenSubmenuState {
	index: number;
	top: number;
	left: number;
	side: "right" | "left";
}

function computeSubmenuPosition(trigger: HTMLElement): { top: number; left: number; side: "right" | "left" } {
	const rect = trigger.getBoundingClientRect();
	const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
	const vh = typeof window !== "undefined" ? window.innerHeight : 768;
	const fitsRight = rect.right + 4 + SUBMENU_MIN_W <= vw - SUBMENU_EDGE_PAD;
	const side: "right" | "left" = fitsRight ? "right" : "left";
	const rawLeft = side === "right" ? rect.right + 4 : rect.left - SUBMENU_MIN_W - 4;
	const left = Math.max(SUBMENU_EDGE_PAD, Math.min(rawLeft, vw - SUBMENU_MIN_W - SUBMENU_EDGE_PAD));
	const top = Math.max(SUBMENU_EDGE_PAD, Math.min(rect.top - 4, vh - 140));
	return { top, left, side };
}

/**
 * Right-click menu (ZCode task context menu). Thin adapter over
 * {@link useFloatingMenu} — the single floating-menu implementation:
 * portal into the React root, viewport-fixed positioning at the pointer
 * (point anchor, opens upward when there is more room above), two-phase
 * transform-only enter, outside-click / Escape close, and the global
 * menu mutex (opening any other menu closes this one).
 */
export function ContextMenu({
	x,
	y,
	items,
	quickActions,
	quotePreview,
	footerHint,
	onClose,
	open,
}: {
	x: number;
	y: number;
	items: ContextMenuItem[];
	/** Optional compact icon-grid row rendered above the menu list. */
	quickActions?: ContextMenuItem[];
	/** Optional truncated excerpt of selected text shown at the menu top. */
	quotePreview?: string;
	/** Optional muted shortcut hint rendered at the bottom (e.g. `Shift+右键：原生菜单`). */
	footerHint?: string;
	onClose(): void;
	open: boolean;
}): ReactNode {
	const { renderMenu } = useFloatingMenu(open, onClose, {
		className: "gui-context-menu",
		anchor: open ? { x, y } : null,
	});
	const [openSub, setOpenSub] = useState<OpenSubmenuState | null>(null);
	const subCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const submenuElRef = useRef<HTMLDivElement | null>(null);
	const triggerRefs = useRef(new Map<number, HTMLButtonElement>());

	const cancelSubClose = (): void => {
		if (subCloseTimerRef.current !== null) {
			clearTimeout(subCloseTimerRef.current);
			subCloseTimerRef.current = null;
		}
	};

	const scheduleSubClose = (): void => {
		cancelSubClose();
		subCloseTimerRef.current = setTimeout(() => {
			subCloseTimerRef.current = null;
			setOpenSub(null);
		}, 140);
	};

	useEffect(() => {
		if (!open) {
			cancelSubClose();
			setOpenSub(null);
		}
		return () => cancelSubClose();
	}, [open]);

	const openSubmenuAt = (index: number, trigger: HTMLElement): void => {
		cancelSubClose();
		const pos = computeSubmenuPosition(trigger);
		setOpenSub({ index, ...pos });
	};

	const activeSubItem = open && openSub !== null ? items[openSub.index] : undefined;
	const activeSubItems = activeSubItem?.submenu;

	return (
		<>
			{renderMenu(
				<div
					role="menu"
					aria-orientation="vertical"
					onKeyDown={e => {
						// Keyboard menu navigation: ↑/↓ cycle enabled items, Home/End
						// jump, ArrowRight opens submenu, Enter/Space activate. Esc handled by the floating menu.
						const buttons = Array.from(
							e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)"),
						);
						if (buttons.length === 0) return;
						const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
						if (e.key === "ArrowDown") {
							e.preventDefault();
							buttons[(idx + 1) % buttons.length]!.focus();
						} else if (e.key === "ArrowUp") {
							e.preventDefault();
							buttons[(idx - 1 + buttons.length) % buttons.length]!.focus();
						} else if (e.key === "Home") {
							e.preventDefault();
							buttons[0]!.focus();
						} else if (e.key === "End") {
							e.preventDefault();
							buttons[buttons.length - 1]!.focus();
						} else if (e.key === "ArrowRight") {
							const active = document.activeElement as HTMLButtonElement | null;
							const subIdxRaw = active?.dataset.submenuIndex;
							if (active && subIdxRaw !== undefined) {
								e.preventDefault();
								openSubmenuAt(Number(subIdxRaw), active);
								setTimeout(() => {
									submenuElRef.current
										?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")
										?.focus();
								}, 0);
							}
						} else if (e.key === "Enter" || e.key === " ") {
							const active = document.activeElement as HTMLButtonElement | null;
							if (active?.getAttribute("role") === "menuitem") {
								e.preventDefault();
								active.click();
							}
						}
					}}
				>
					{quotePreview && quotePreview.trim().length > 0 && (
						<div className="gui-context-quote" title={quotePreview}>
							{quotePreview.trim()}
						</div>
					)}
					{quickActions && quickActions.length > 0 && (
						<>
							<div className="gui-context-rail" role="group">
								{quickActions.map((qa, qi) => (
									<button
										key={qi}
										type="button"
										disabled={qa.disabled}
										className="gui-context-rail-btn"
										role="menuitem"
										title={qa.description ?? qa.label}
										onClick={() => {
											tapFeedback();
											onClose();
											qa.onSelect?.();
										}}
									>
										{qa.iconNode ? (
											qa.iconNode
										) : qa.icon ? (
											<Icon name={qa.icon as never} className="h-3.5 w-3.5" />
										) : null}
										<span className="truncate max-w-full">{qa.label}</span>
									</button>
								))}
							</div>
							{items.length > 0 && <div className="gui-context-divider" role="separator" />}
						</>
					)}
					{items.map((item, i) => {
						// Menu rows are static call-site arrays — the index is the identity.
						// A `divider` with nothing to show is a standalone separator: render
						// the line by itself, or it becomes a blank clickable menu row.
						if (isDividerOnly(item)) {
							return <div key={i} className="gui-context-divider" role="separator" />;
						}
						const hasSubmenu = Array.isArray(item.submenu) && item.submenu.length > 0;
						const isSubOpen = hasSubmenu && openSub?.index === i;
						return (
							<div
								key={i}
								className={hasSubmenu ? "gui-context-submenu-wrap" : undefined}
								onMouseEnter={e => {
									if (hasSubmenu && !item.disabled) {
										const btn = e.currentTarget.querySelector<HTMLButtonElement>("button");
										if (btn) openSubmenuAt(i, btn);
									} else if (openSub !== null) {
										cancelSubClose();
										setOpenSub(null);
									}
								}}
								onMouseLeave={() => {
									if (hasSubmenu) scheduleSubClose();
								}}
							>
								{item.divider && <div className="gui-context-divider" role="separator" />}
								<button
									ref={node => {
										if (node) triggerRefs.current.set(i, node);
										else triggerRefs.current.delete(i);
									}}
									type="button"
									disabled={item.disabled}
									className={`gui-context-item${item.danger ? " gui-context-item--danger" : ""}${item.disabled ? " gui-context-item--disabled" : ""}${isSubOpen ? " gui-context-item--submenu-open" : ""}`}
									role="menuitem"
									aria-haspopup={hasSubmenu ? "menu" : undefined}
									aria-expanded={hasSubmenu ? isSubOpen : undefined}
									data-submenu-index={hasSubmenu ? String(i) : undefined}
									onClick={e => {
										if (hasSubmenu) {
											e.preventDefault();
											e.stopPropagation();
											tapFeedback();
											if (isSubOpen) setOpenSub(null);
											else openSubmenuAt(i, e.currentTarget);
											return;
										}
										tapFeedback();
										onClose();
										item.onSelect?.();
									}}
								>
									{item.color ? (
										<span className={`gui-dot gui-dot-${item.color}`} />
									) : item.iconNode ? (
										item.iconNode
									) : item.icon ? (
										<Icon name={item.icon as never} className="h-3.5 w-3.5" />
									) : null}
									<span className="flex min-w-0 flex-1 flex-col">
										<span className="truncate">{item.label}</span>
										{item.description && <span className="gui-context-desc">{item.description}</span>}
									</span>
									{item.hint && <span className="gui-context-hint">{item.hint}</span>}
									{hasSubmenu && <Icon name="arrow-right-s" className="gui-context-chevron h-3.5 w-3.5" />}
								</button>
							</div>
						);
					})}
					{footerHint && <div className="gui-context-footer">{footerHint}</div>}
				</div>,
			)}
			{open &&
				openSub !== null &&
				activeSubItems &&
				activeSubItems.length > 0 &&
				typeof document !== "undefined" &&
				createPortal(
					<div
						ref={submenuElRef}
						role="menu"
						aria-orientation="vertical"
						aria-label={activeSubItem?.label}
						data-submenu-side={openSub.side}
						className="gui-menu-popup gui-menu-popup--entered gui-context-menu gui-context-submenu"
						style={{ position: "fixed", top: openSub.top, left: openSub.left }}
						onMouseEnter={cancelSubClose}
						onMouseLeave={scheduleSubClose}
						onMouseDown={e => e.stopPropagation()}
						onKeyDown={e => {
							const buttons = Array.from(
								e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)"),
							);
							if (buttons.length === 0) return;
							const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
							if (e.key === "ArrowDown") {
								e.preventDefault();
								buttons[(idx + 1) % buttons.length]!.focus();
							} else if (e.key === "ArrowUp") {
								e.preventDefault();
								buttons[(idx - 1 + buttons.length) % buttons.length]!.focus();
							} else if (e.key === "ArrowLeft" || e.key === "Escape") {
								e.preventDefault();
								e.stopPropagation();
								const parentIdx = openSub.index;
								setOpenSub(null);
								triggerRefs.current.get(parentIdx)?.focus();
							} else if (e.key === "Enter" || e.key === " ") {
								const active = document.activeElement as HTMLButtonElement | null;
								if (active?.getAttribute("role") === "menuitem") {
									e.preventDefault();
									active.click();
								}
							}
						}}
					>
						{activeSubItems.map((sub, si) => {
							if (isDividerOnly(sub)) {
								return <div key={si} className="gui-context-divider" role="separator" />;
							}
							return (
								<div key={si}>
									{sub.divider && <div className="gui-context-divider" role="separator" />}
									<button
										type="button"
										disabled={sub.disabled}
										className={`gui-context-item${sub.danger ? " gui-context-item--danger" : ""}${sub.disabled ? " gui-context-item--disabled" : ""}`}
										role="menuitem"
										onClick={() => {
											tapFeedback();
											setOpenSub(null);
											onClose();
											sub.onSelect?.();
										}}
									>
										{sub.color ? (
											<span className={`gui-dot gui-dot-${sub.color}`} />
										) : sub.iconNode ? (
											sub.iconNode
										) : sub.icon ? (
											<Icon name={sub.icon as never} className="h-3.5 w-3.5" />
										) : null}
										<span className="flex min-w-0 flex-1 flex-col">
											<span className="truncate">{sub.label}</span>
											{sub.description && <span className="gui-context-desc">{sub.description}</span>}
										</span>
										{sub.hint && <span className="gui-context-hint">{sub.hint}</span>}
									</button>
								</div>
							);
						})}
					</div>,
					document.body,
				)}
		</>
	);
}
