import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { Icon, useFloatingMenu } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";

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
}

/**
 * A `divider` item carrying no label / description / icon / action is a
 * standalone separator — it must render the line alone. Rendering it as a row
 * too produced the blank clickable menu item between "copy path" and "remove
 * project" (issue #13): the project menu passes a bare `{ divider: true }`
 * while the group menus hang `divider` on the following real item.
 */
export function isDividerOnly(item: ContextMenuItem): boolean {
	return item.divider === true && !item.label && !item.description && !item.onSelect && !item.icon;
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
	return renderMenu(
		<div
			role="menu"
			aria-orientation="vertical"
			onKeyDown={e => {
				// Keyboard menu navigation: ↑/↓ cycle enabled items, Home/End
				// jump, Enter/Space activate. Esc handled by the floating menu.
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
				return (
					<div key={i}>
						{item.divider && <div className="gui-context-divider" role="separator" />}
						<button
							type="button"
							disabled={item.disabled}
							className={`gui-context-item${item.danger ? " gui-context-item--danger" : ""}${item.disabled ? " gui-context-item--disabled" : ""}`}
							role="menuitem"
							onClick={() => {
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
						</button>
					</div>
				);
			})}
			{footerHint && <div className="gui-context-footer">{footerHint}</div>}
		</div>,
	);
}
