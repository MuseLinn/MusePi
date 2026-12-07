import { type TranslationKey, t } from "@musepi/client-core";
import { type ReactNode, useCallback, useState } from "react";
import { openExternalUrl } from "../lib/electron";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import { Icon, type IconName } from "@musepi/client-ui-primitives";

/**
 * Application menu (the header's leading hamburger).
 *
 * Shape follows the desktop convention every reference shell uses — one app
 * group, then File / Edit / View / Go / Help, each opening a flyout to its
 * right — instead of a flat list of shortcuts that duplicate the sidebar. The
 * native Electron `Menu` would draw a classic Win32 menu on Windows (no
 * acrylic), which is why the tray menu is self-drawn too; this stays in the
 * same material as the rest of the shell.
 *
 * Every entry runs a real action. There is no disabled placeholder: a menu row
 * that does nothing reads as a bug, and the reference's own entries map onto
 * capabilities this shell already has.
 */

export interface AppMenuActions {
	newSession(): void;
	openSettings(): void;
	addProject(): void;
	toggleSidebar(): void;
	togglePanel(): void;
	toggleTerminal(): void;
	toggleFocusMode(): void;
	openShortcuts(): void;
	openSearch(): void;
	reload(): void;
	/** Quit the app (Electron main owns teardown of the daemon). */
	quit(): void;
}

type Leaf = { id: string; label: TranslationKey; icon?: IconName; run(): void };
type Group = { id: string; label: TranslationKey; children: readonly Leaf[] };

const MENU_WIDTH_CLASS = "gui-app-menu";

/** Run a document editing command. Chromium routes these to the focused field;
 *  a menu row must return focus first or the command lands on the menu. */
function editCommand(command: "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll"): void {
	const active = document.activeElement;
	if (active instanceof HTMLElement) active.blur();
	document.execCommand(command);
}

function buildGroups(actions: AppMenuActions): readonly Group[] {
	return [
		{
			id: "app",
			label: "general.appMenuApp",
			children: [
				{ id: "settings", label: "settings.settings", icon: "settings-3", run: actions.openSettings },
				{ id: "shortcuts", label: "general.appMenuShortcuts", icon: "key", run: actions.openShortcuts },
				{ id: "reload", label: "general.appMenuReload", icon: "restart", run: actions.reload },
				{ id: "quit", label: "general.appMenuQuit", run: actions.quit },
			],
		},
		{
			id: "file",
			label: "general.appMenuFile",
			children: [
				{ id: "new-session", label: "general.newSession", icon: "add", run: actions.newSession },
				{ id: "add-project", label: "general.appMenuAddProject", icon: "folder-add", run: actions.addProject },
			],
		},
		{
			id: "edit",
			label: "general.appMenuEdit",
			children: [
				{ id: "undo", label: "general.appMenuUndo", run: () => editCommand("undo") },
				{ id: "redo", label: "general.appMenuRedo", run: () => editCommand("redo") },
				{ id: "cut", label: "general.appMenuCut", run: () => editCommand("cut") },
				{ id: "copy", label: "general.appMenuCopy", run: () => editCommand("copy") },
				{ id: "paste", label: "general.appMenuPaste", run: () => editCommand("paste") },
			],
		},
		{
			id: "view",
			label: "general.appMenuView",
			children: [
				{ id: "sidebar", label: "general.appMenuSidebar", icon: "layout-left", run: actions.toggleSidebar },
				{ id: "panel", label: "general.appMenuPanel", icon: "layout-right", run: actions.togglePanel },
				{ id: "terminal", label: "general.toggleTerminal", icon: "terminal-box", run: actions.toggleTerminal },
				{ id: "focus", label: "general.appMenuFocus", icon: "fullscreen", run: actions.toggleFocusMode },
			],
		},
		{
			id: "go",
			label: "general.appMenuGo",
			children: [
				{ id: "search", label: "general.appMenuSearch", icon: "search", run: actions.openSearch },
				{ id: "settings-go", label: "settings.settings", icon: "settings-3", run: actions.openSettings },
			],
		},
		{
			id: "help",
			label: "general.appMenuHelp",
			children: [
				{
					id: "docs",
					label: "general.appMenuDocs",
					icon: "book-open",
					run: () => void openExternalUrl("https://muselinn.github.io/MusePi/"),
				},
				{
					id: "issues",
					label: "general.appMenuIssues",
					icon: "bug",
					run: () => void openExternalUrl("https://github.com/MuseLinn/MusePi/issues"),
				},
			],
		},
	];
}

/** One top-level row plus its flyout. Its own component so the flyout's
 *  `useFloatingMenu` state is per group, not shared by the whole menu. */
function AppMenuGroup({
	group,
	open,
	setOpenGroup,
	onPick,
}: {
	group: Group;
	open: boolean;
	setOpenGroup(id: string | null): void;
	onPick(run: () => void): void;
}): ReactNode {
	const [anchor, setAnchor] = useState<HTMLElement | null>(null);
	const onOpenChange = useCallback((next: boolean) => setOpenGroup(next ? group.id : null), [setOpenGroup, group.id]);
	// `nested`: the flyout hangs off the app menu, so it must not close it
	// through the shared single-menu mutex.
	const menu = useFloatingMenu(open, onOpenChange, {
		className: `${MENU_WIDTH_CLASS} gui-app-menu--sub`,
		side: "right",
		anchor,
		gap: 2,
		nested: true,
	});
	return (
		<>
			<div
				ref={setAnchor}
				className="gui-app-menu-row gui-app-menu-row--group"
				data-open={open ? "true" : undefined}
				role="menuitem"
				aria-haspopup="menu"
				aria-expanded={open}
				tabIndex={0}
				// Hover opens and clicking keeps it open: a hover-only submenu is
				// unreachable on touch, and toggling it off on the click that
				// follows the hover would close what the pointer just opened.
				onPointerEnter={() => setOpenGroup(group.id)}
				onFocus={() => setOpenGroup(group.id)}
				onClick={() => setOpenGroup(group.id)}
				onKeyDown={event => {
					if (event.key === "ArrowRight") setOpenGroup(group.id);
					if (event.key === "ArrowLeft") setOpenGroup(null);
				}}
			>
				<span className="gui-app-menu-row-label">{t(group.label)}</span>
				<Icon name="arrow-right-s" className="h-3 w-3 gui-app-menu-row-arrow" />
			</div>
			{menu.renderMenu(
				group.children.map(leaf => (
					<button
						key={leaf.id}
						type="button"
						className="gui-app-menu-row"
						role="menuitem"
						onClick={() => onPick(leaf.run)}
					>
						{leaf.icon ? (
							<Icon name={leaf.icon} className="h-3.5 w-3.5" />
						) : (
							<span className="gui-app-menu-icon-gap" />
						)}
						<span className="gui-app-menu-row-label">{t(leaf.label)}</span>
					</button>
				)),
			)}
		</>
	);
}

export function AppMenu({ actions, onClose }: { actions: AppMenuActions; onClose(): void }): ReactNode {
	const groups = buildGroups(actions);
	// One flyout at a time: hovering another group replaces the open one
	// instead of stacking a second flyout beside the first.
	const [openGroup, setOpenGroup] = useState<string | null>(null);
	const pick = useCallback(
		(run: () => void) => {
			onClose();
			// Let the menu unmount before the action can move focus or open a
			// dialog on top of a closing popup.
			queueMicrotask(run);
		},
		[onClose],
	);
	return (
		<div className="gui-app-menu-list" role="menu">
			{groups.map(group => (
				<AppMenuGroup
					key={group.id}
					group={group}
					open={openGroup === group.id}
					setOpenGroup={setOpenGroup}
					onPick={pick}
				/>
			))}
		</div>
	);
}
