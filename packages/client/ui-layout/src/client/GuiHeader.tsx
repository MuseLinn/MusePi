import type { RpcClient } from "@musepi/client-core";
import { t, unarchiveSession, archiveSession as writeArchivedSession } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { onStreamKind } from "@musepi/client-core/src/lib/daemon-events-hub";
import {
	clearAnnouncedDevServers,
	getAnnouncedDevServers,
	setAnnouncedDevServers,
	urlsInTerminalOutput,
} from "@musepi/client-core/src/lib/dev-server-announced";
import {
	copyToClipboard,
	listOpenInApps,
	type OpenInApp,
	openExternalUrl,
	openMiniChat,
	openWith,
	projectName,
	shellPlatform,
} from "@musepi/client-core/src/lib/electron";
import {
	type ProjectAction,
	readProjectActions,
	resolveProjectActionIcon,
	writeProjectActions,
} from "@musepi/client-core/src/lib/project-actions";
import { pathBaseName } from "@musepi/client-core/src/lib/project-label";
import { usePrompt } from "@musepi/client-core/src/lib/prompt-dialog";
import {
	buildSessionMarkdown,
	finalAssistantText,
	hasSessionConversation,
	type MarkdownLabels,
	markdownFileName,
} from "@musepi/client-core/src/lib/session-markdown";
import type { GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { SlotComponentHost } from "@musepi/client-core/src/lib/slot-host-engine";
import { useStoreSelector } from "@musepi/client-core/src/lib/use-store";
import { Icon } from "@musepi/client-ui-primitives";
import { NOTIFICATIONS_BELL_SLOT } from "@musepi/client-ui-shell/client";
import type { SessionTabRow } from "@musepi/client-ui-sidebar/src/client/SessionTabsStrip";
import { Info as InfoIconData, Pause as PauseIconData, Play as PlayIconData, Square as SquareIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { CSSProperties, ReactNode, PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** Known open-in app ids → built-in oc-icon fallback (shown when the
 *  shell couldn't extract a real icon, e.g. WindowsApps aliases like
 *  wt.exe whose icon the shell won't resolve). */
const OPENIN_FALLBACK_ICON: Record<string, string> = {
	explorer: "folder",
	nautilus: "folder",
	dolphin: "folder",
	terminal: "terminal",
	"gnome-terminal": "terminal",
	konsole: "terminal",
	notepad: "file-text",
	vscode: "code",
	cursor: "code",
	zed: "code",
	intellij: "code",
	pycharm: "code",
	goland: "code",
	rider: "code",
	clion: "code",
	sublime: "code",
	kate: "code",
	bbedit: "code",
	gedit: "code",
	ghostty: "terminal",
	iterm: "terminal",
	warp: "terminal",
};

/** Localized open-in app label (fallback to the shell-provided English
 *  name when the key is missing — e.g. custom app ids). */
function openInLabel(app: { id: string; label: string }): string {
	const key = `open in ${app.id}` as unknown as Parameters<typeof t>[0];
	return t(key) === key ? app.label : t(key);
}

/** Transcript labels shared by the Markdown export and the clipboard copies. */
function sessionMarkdownLabels(): MarkdownLabels {
	return {
		user: t("general.user"),
		assistant: t("general.assistant"),
		advisor: t("general.advisor"),
		ircMe: t("transcript.ircMe"),
	};
}

import { AppMenu } from "@musepi/client-ui-layout/src/client/AppMenu";
import { ProjectActionsDialog } from "@musepi/client-ui-layout/src/client/ProjectActionsDialog";
import { MenuPopup } from "@musepi/client-ui-primitives/client";
import { observeResize } from "@musepi/client-ui-primitives/src/client/shared-resize";

/** "mm:ss" hold time for the paused-state hint (matches the composer's
 *  pause banner formatting). */
function formatPauseElapsed(pausedAt: number): string {
	const seconds = Math.max(0, Math.floor((Date.now() - pausedAt) / 1000));
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Window header — the container layer between the session sidebar and the
 * chat surface.
 * Full-width drag region; the leading cluster (hamburger, history arrows,
 * current-instance pill, command capsule that opens the palette) floats
 * window-anchored over the shared 48px band, the session title/tabs follow in
 * the centre row on the Sessions destination only (bot tabs in the bot lane;
 * bare on page destinations, whose workspace header lives in the page card),
 * and the top-right cluster (mini chat, open-in, more) closes the row; the
 * terminal toggle lives in the right rail.
 * No divider line in the welcome state.
 */

export function GuiHeader({
	store,
	rpc,
	sideCollapsed,
	sidebarDocked,
	panelAvailable = true,
	settingsActive = false,
	botLane = false,
	pageDestination = false,
	splitActive = false,
	rightDockLifted = false,
	botIdentity,
	paused,
	pausedAt,
	onTogglePause,
	pauseDisabled,
	sessionInfoOpen,
	onToggleSessionInfo,
	globalPaused,
	onToggleGlobalPause,
	onNewSession,
	onNavigateProjectHome,
	onOpenSettings,
	onToggleSidebar,
	onToggleRightPanel,
	onToggleFocusMode,
	onOpenShortcuts,
	onOpenSearch,
	terminalOpen,
	onToggleTerminal,
	project,
	onAddProject,
	onRenameSession,
	sessionLabel,
	remote,
	onOpenCollab,
	onDeleteSession,
	onSplitRight,
	onSplitDown,
	onHeaderSplitDragMove,
	onHeaderSplitDragEnd,
	instanceControl,
	onGoBack,
	onGoForward,
	canGoBack = false,
	canGoForward = false,
}: {
	store: GuiSessionStore | null;
	rpc: RpcClient;
	/** Sidebar collapsed: pad the header left so the title clears the
	 * traffic lights (window-anchored, like TitlebarLeftControls). */
	sideCollapsed: boolean;
	/** False for a page destination with no left panel (board / PR / capability
	 *  center): the fold button would fold nothing, and the collapsed spacer
	 *  would shove the breadcrumb into the far left. */
	panelAvailable?: boolean;
	/** Settings shell fills the column: the header is RESIDENT (mounted above
	 *  both the chat keeper and the settings shell), so the session breadcrumb,
	 *  title menu and per-session controls hide — their surface is not on
	 *  screen — and the title seat becomes the section-title slot the settings
	 *  shell portals its active section name into. */
	settingsActive?: boolean;
	/** Whether the sidebar slot is DOCKED in the flow next to the chat column
	 *  (its width = `--gui-side-w`). */
	sidebarDocked?: boolean;
	/** Bot lane (#W341): minimal bot identity + read-only exports only. */
	botLane?: boolean;
	/** A page destination owns the column with its own workspace header: this
	 *  topbar leaves the center bare and keeps only window-level controls. */
	pageDestination?: boolean;
	/** Split view active: each split pane renders its own external borderless
	 *  header with `<项目名> / <会话标题>` and per-session controls outside its
	 *  rounded card, so GuiHeader renders only the leading window cluster and
	 *  the global top-right utility cluster (`全局暂停`, `迷你窗`, bell). */
	splitActive?: boolean;
	/** Right-panel tab bar is lifted into the topbar row alongside GuiHeader:
	 *  header shrinks to stop at the right-panel seam so utility controls sit
	 *  left of the seam and the lifted tab bar owns the top-right drag band. */
	rightDockLifted?: boolean;
	/** The current bot's face+name node for the minimal title seat. */
	botIdentity?: ReactNode;
	/** Per-session agent freeze (TUI `/pause` parity). */
	paused?: boolean;
	pausedAt?: number | null;
	onTogglePause?(): void;
	/** No session open (welcome scene): nothing to freeze — button disabled. */
	pauseDisabled?: boolean;
	/** Per-session overview card open state (rendered in titlebar controls). */
	sessionInfoOpen?: boolean;
	onToggleSessionInfo?(): void;
	/** Process-global freeze (daemon-wide, fullscreen overlay): engaged state. */
	globalPaused?: boolean;
	onToggleGlobalPause?(): void;
	onNewSession(): void;
	/** Clicking `<项目名>` in the breadcrumb returns to Empty Home with that
	 *  project pre-selected (`selectedId = null`, keeping `project` set). */
	onNavigateProjectHome?(cwd: string | null): void;
	onOpenSettings(): void;
	/** App-menu actions that live in the shell, not in the header. */
	onToggleSidebar?(): void;
	onToggleRightPanel?(): void;
	onToggleFocusMode?(): void;
	onOpenShortcuts?(): void;
	onOpenSearch?(origin?: HTMLElement | null): void;
	terminalOpen: boolean;
	onToggleTerminal(): void;
	project: string | null;
	onAddProject(): void;
	/** Deprecated legacy prop retained optional for call-site compatibility. */
	sessions?: { id: string; label: string; timestamp: number }[];
	/** Deprecated legacy prop retained optional for call-site compatibility. */
	onSelectSession?(id: string): void;
	/** Persist a user-set session title (daemon session.rename). */
	onRenameSession(sessionId: string, title: string): void;
	/** Tree label of the active session — reflects renames. */
	sessionLabel?: string | null;
	/** Session cwd lives under the sshfs remote mount dir — show the
	 *  remote-workspace chip next to the title. */
	remote?: boolean;
	/** Open the collab remote-control dialog (session 分享). */
	onOpenCollab(): void;
	/** Permanently delete a session (journal + index). */
	onDeleteSession(sessionId: string): Promise<boolean>;
	/** Split the active session horizontally (right) or vertically (down). */
	onSplitRight?(): void;
	onSplitDown?(): void;
	/** Header-region pointer drag-to-split callbacks (4-way drop zone). */
	onHeaderSplitDragMove?(payload: { tabId: string; label: string; clientX: number; clientY: number }): void;
	onHeaderSplitDragEnd?(payload: {
		tabId: string;
		label: string;
		clientX: number;
		clientY: number;
		cancelled: boolean;
	}): void;
	/** Deprecated tab-strip props retained optional for test/caller compatibility. */
	tabs?: SessionTabRow[];
	previewTabId?: string | null;
	onSelectTab?(id: string): void;
	onKeepOpenTab?(id: string): void;
	onCloseTab?(id: string): void;
	onCloseOtherTabs?(id: string): void;
	onArchiveTab?(id: string): void;
	onExportSession?(sessionId: string, title: string): Promise<boolean>;
	onOpenMiniChat?(sessionId: string): void;
	onReorderTabs?(activeId: string, overId: string): void;
	onSplitRight?(sessionId: string): void;
	onSplitDown?(sessionId: string): void;
	instanceControl?: ReactNode;
	onGoBack?(): void;
	onGoForward?(): void;
	canGoBack?: boolean;
	canGoForward?: boolean;
}): ReactNode {
	const subscribeStore = useCallback(
		(cb: () => void): (() => void) => (store ? store.subscribe(cb) : () => {}),
		[store],
	);
	const getStoreSnapshot = useCallback(() => (store ? store.getSnapshot() : null), [store]);
	const [titleMenuOpen, setTitleMenuOpen] = useState(false);
	const selectHeaderSlice = useCallback(
		(snap: ReturnType<GuiSessionStore["getSnapshot"]> | null) => {
			if (!snap) {
				return {
					working: false,
					streaming: false,
					cwd: null as string | null,
					firstUserTitle: "",
					hasConversation: false,
					finalText: "",
				};
			}
			const first = snap.entries.find(
				e => e.type === "message" && (e as { message?: { role?: string } }).message?.role === "user",
			);
			let firstUserTitle = "";
			if (first) {
				const content = (first as { message?: { content?: unknown } }).message?.content;
				const text =
					typeof content === "string"
						? content.trim()
						: Array.isArray(content)
							? content
									.map(b => (b as { text?: string }).text ?? "")
									.join(" ")
									.trim()
							: "";
				if (text) firstUserTitle = text.slice(0, 40);
			}
			return {
				working: Boolean(snap.working),
				streaming: Boolean(snap.streaming),
				cwd: snap.state?.cwd ?? null,
				firstUserTitle,
				hasConversation: titleMenuOpen ? hasSessionConversation(snap.entries) : false,
				finalText: titleMenuOpen ? finalAssistantText(snap.entries) : "",
			};
		},
		[titleMenuOpen],
	);
	const headerSlice = useStoreSelector(subscribeStore, getStoreSnapshot, selectHeaderSlice);
	const statusText = headerSlice.working
		? headerSlice.streaming
			? t("settings.replying")
			: t("settings.working")
		: t("settings.idle");
	// Traffic lights are macOS-only. Windows/Linux get a native
	// titleBarOverlay (top-right ~138px) so the right cluster needs
	// clearance; macOS keeps the 172px left clearance for the
	// red/yellow/green buttons; other platforms (web) reclaim both.
	const isWin = shellPlatform() === "win32";
	const isLinux = shellPlatform() === "linux";
	const hasOverlay = isWin || isLinux;
	const projectCwd = headerSlice.cwd ?? store?.cwd ?? project ?? null;
	const projectLabel = projectCwd ? projectName(projectCwd) : t("general.local");
	// Trigger refs for the portaled popups (global z-order above the chat
	// surface — the header itself is z-1 and would trap in-flow menus).
	const projBtnRef = useRef<HTMLButtonElement | null>(null);
	const titleMenuBtnRef = useRef<HTMLButtonElement | null>(null);
	const openInBtnRef = useRef<HTMLButtonElement | null>(null);
	const globalControlsRef = useRef<HTMLDivElement | null>(null);
	// §5t titlebar avoidance: the fixed float cluster publishes its measured
	// width as --gui-float-controls-width; the collapsed-sidebar spacer carves
	// exactly that much.
	const floatRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		const el = floatRef.current;
		if (!el) return;
		let last = "";
		const publish = () => {
			const next = `${el.offsetWidth}px`;
			if (next === last) return;
			last = next;
			document.documentElement.style.setProperty("--gui-float-controls-width", next);
		};
		publish();
		return observeResize(el, publish);
	}, []);
	useEffect(() => {
		document.documentElement.style.setProperty("--gui-overlay-right-w", hasOverlay ? "150px" : "0px");
	}, [hasOverlay]);
	useEffect(() => {
		const el = globalControlsRef.current;
		if (!el) return;
		let last = "";
		let lastUtility = "";
		const publish = () => {
			const utility = `${el.offsetWidth + 8}px`;
			if (utility !== lastUtility) {
				lastUtility = utility;
				document.documentElement.style.setProperty("--gui-global-utility-w", utility);
			}
			const total = el.offsetWidth + (hasOverlay ? 150 : 16) + 8;
			const next = `${total}px`;
			if (next === last) return;
			last = next;
			document.documentElement.style.setProperty("--gui-global-controls-width", next);
		};
		publish();
		return observeResize(el, publish);
	}, [hasOverlay]);
	const menuBtnRef = useRef<HTMLButtonElement | null>(null);
	const [appMenuOpen, setAppMenuOpen] = useState(false);
	const [splitMenuOpen, setSplitMenuOpen] = useState(false);
	const [openInOpen, setOpenInOpen] = useState(false);
	const [projOpen, setProjOpen] = useState(false);
	const [editingTitle, setEditingTitle] = useState(false);
	const [draftTitle, setDraftTitle] = useState("");
	const cancelRenameRef = useRef(false);
	const renameInputRef = useRef<HTMLInputElement | null>(null);
	const didHeaderDragRef = useRef(false);
	const dragCleanupRef = useRef<(() => void) | null>(null);
	const openInDir = store?.cwd ?? project ?? "";
	const [devRunning, setDevRunning] = useState(false);
	const [devStopping, setDevStopping] = useState(false);
	// First http(s) URL seen in terminal output while the dev server runs
	// (with a preview button).
	const [devPreviewUrl, setDevPreviewUrl] = useState<string | null>(null);
	const [noDevFlash, setNoDevFlash] = useState(false);
	const noDevTimer = useRef<number | null>(null);

	// Open-in app list: real app icons
	// from the Electron shell, persisted selection like openInAppsStore.
	const [openInApps, setOpenInApps] = useState<OpenInApp[]>([]);
	const [openInScanning, setOpenInScanning] = useState(false);
	const [openInAppId, setOpenInAppId] = useState<string | null>(() => {
		try {
			return localStorage.getItem("musepi-gui-openin-app");
		} catch {
			return null;
		}
	});
	const loadOpenInApps = useCallback((): void => {
		setOpenInScanning(true);
		void listOpenInApps()
			.then(apps => {
				setOpenInApps(apps);
				setOpenInScanning(false);
			})
			.catch(() => setOpenInScanning(false));
	}, []);
	useEffect(() => {
		loadOpenInApps();
	}, [loadOpenInApps]);
	const selectedOpenInApp = openInApps.find(a => a.id === openInAppId) ?? openInApps[0] ?? null;
	const selectOpenInApp = (app: OpenInApp): void => {
		setOpenInAppId(app.id);
		setOpenInOpen(false);
		try {
			localStorage.setItem("musepi-gui-openin-app", app.id);
		} catch {
			// storage unavailable
		}
		if (openInDir) void openWith(app.appName, openInDir);
	};

	// Dev-server auto-discovery: look
	// for a dev/start/preview/serve/develop script and the package manager
	// from lockfiles, so the header button runs the right command.
	const DEV_SCRIPT_RE = /^(dev|start|preview|serve|develop)(:.*)?$/i;
	const [devCommand, setDevCommand] = useState<string | null>(null);
	// Manual re-detection (clicking auto-discover with no script yet).
	const [detectNonce, setDetectNonce] = useState(0);
	useEffect(() => {
		// detectNonce is only ever a re-run trigger (the detection itself is
		// stateless): the explicit read keeps the dependency meaningful.
		void detectNonce;
		const dir = store?.cwd ?? project;
		if (!dir || !rpc) {
			setDevCommand(null);
			return;
		}
		let cancelled = false;
		void rpc
			.request<{ content: string | null }>("fs.read", {
				path: `${dir}/package.json`,
			})
			.then(async res => {
				if (cancelled) return;
				try {
					const pkg = res?.content ? (JSON.parse(res.content) as { scripts?: Record<string, string> }) : null;
					const scripts = pkg?.scripts ?? {};
					const script = Object.keys(scripts).find(k => DEV_SCRIPT_RE.test(k));
					if (!script) {
						setDevCommand(null);
						return;
					}
					// Package manager from lockfiles.
					const locks: [string, string, string][] = [
						["pnpm-lock.yaml", "pnpm", "pnpm"],
						["yarn.lock", "yarn", "yarn"],
						["bun.lock", "bun", "bun run --shell=bun"],
						["bun.lockb", "bun", "bun run --shell=bun"],
						["package-lock.json", "npm", "npm run"],
					];
					let pm = "npm run";
					for (const [lock, , cmd] of locks) {
						const has = await rpc
							.request<{ content: string | null }>("fs.read", {
								path: `${dir}/${lock}`,
							})
							.then(r => r?.content !== null)
							.catch(() => false);
						if (has) {
							pm = cmd;
							break;
						}
					}
					setDevCommand(`${pm} ${script}`);
				} catch {
					setDevCommand(null);
				}
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [rpc, store, project, detectNonce]);
	const runDevServer = useCallback((): void => {
		if (!devCommand) {
			// Auto-discover with no script yet: re-scan (the user may have
			// just created package.json) and flash a hint when there is none.
			setDetectNonce(n => n + 1);
			if (noDevTimer.current) window.clearTimeout(noDevTimer.current);
			setNoDevFlash(true);
			noDevTimer.current = window.setTimeout(() => setNoDevFlash(false), 1800);
			return;
		}
		if (devRunning || devStopping) {
			// Stop: brief loader, then Ctrl+C into the active dock tab
			// (spinner while it runs).
			if (devStopping) return;
			setDevStopping(true);
			setTimeout(() => {
				window.dispatchEvent(new Event("musepi-gui-terminal-stop"));
				setDevRunning(false);
				setDevStopping(false);
				setDevPreviewUrl(null);
			}, 400);
			return;
		}
		if (!terminalOpen) onToggleTerminal();
		setTimeout(() => {
			window.dispatchEvent(new CustomEvent("musepi-gui-terminal-cmd", { detail: devCommand }));
		}, 900);
		setDevRunning(true);
		setDevPreviewUrl(null);
	}, [devCommand, devRunning, devStopping, terminalOpen, onToggleTerminal]);

	// While the dev server runs, watch the dock terminal output for http(s)
	// URLs: publish them as "announced" (the browser start page lists them and
	// prefers them over a scanned origin) and auto-open the first one once.
	const urlOpenedRef = useRef(false);
	useEffect(() => {
		const dir = store?.cwd ?? project ?? "";
		if (!devRunning) {
			urlOpenedRef.current = false;
			if (dir) clearAnnouncedDevServers(dir);
			return;
		}
		urlOpenedRef.current = false;
		return onStreamKind(rpc, "terminal-output", event => {
			const data = (event.payload as { data?: string } | null)?.data;
			if (!data) return;
			const urls = urlsInTerminalOutput(data);
			if (urls.length === 0) return;
			if (dir) {
				setAnnouncedDevServers(dir, [...getAnnouncedDevServers(dir), ...urls]);
			}
			const url = urls[0]!;
			setDevPreviewUrl(url);
			if (!urlOpenedRef.current) {
				urlOpenedRef.current = true;
				void openExternalUrl(url);
			}
		});
	}, [devRunning, rpc, store, project]);

	// Per-project custom actions:
	// listed above the auto-discover entry in the project-actions menu and
	// executed in the bottom terminal dock through the same
	// musepi-gui-terminal-cmd broadcast the dev server uses. Persisted in
	// localStorage keyed by cwd (terminal-tabs precedent).
	const actionDir = store?.cwd ?? project ?? "";
	const [projectActions, setProjectActions] = useState<ProjectAction[]>([]);
	const [actionsEditorOpen, setActionsEditorOpen] = useState(false);
	useEffect(() => {
		setProjectActions(actionDir ? readProjectActions(actionDir) : []);
	}, [actionDir]);
	const persistProjectActions = (next: ProjectAction[]): void => {
		setProjectActions(next);
		if (actionDir) writeProjectActions(actionDir, next);
	};
	const runProjectAction = (action: ProjectAction): void => {
		// Same execution path as the dev server: open the dock, then type
		// the command into the active tab once the pty is up.
		if (!terminalOpen) onToggleTerminal();
		setTimeout(() => {
			window.dispatchEvent(new CustomEvent("musepi-gui-terminal-cmd", { detail: action.command }));
		}, 900);
	};

	const sessionTitle = ((): string => {
		if (!store) return t("settings.musepi");
		if (headerSlice.firstUserTitle) return headerSlice.firstUserTitle;
		return (headerSlice.cwd ? pathBaseName(headerSlice.cwd) : "") || t("settings.session2");
	})();
	// A renamed title comes from the session tree, not the message stream.
	const title = sessionLabel?.trim() ? sessionLabel : sessionTitle;
	const sessionHome = !settingsActive && !pageDestination && !botLane && !splitActive;
	const showSessionControls = Boolean(store) && !settingsActive && !pageDestination && !splitActive;
	useEffect(() => {
		if (showSessionControls) return;
		setTitleMenuOpen(false);
		setProjOpen(false);
		setOpenInOpen(false);
		setEditingTitle(false);
	}, [showSessionControls]);
	useEffect(() => {
		setEditingTitle(false);
	}, [store?.sessionId]);
	useEffect(() => {
		if (!editingTitle) return;
		const input = renameInputRef.current;
		if (!input) return;
		input.focus();
		input.select();
	}, [editingTitle]);
	useEffect(() => () => dragCleanupRef.current?.(), []);

	const { prompt } = usePrompt();
	const beginInlineRename = (): void => {
		if (!store) return;
		cancelRenameRef.current = false;
		setDraftTitle(title);
		setEditingTitle(true);
	};
	const commitInlineRename = (): void => {
		if (cancelRenameRef.current) {
			cancelRenameRef.current = false;
			setEditingTitle(false);
			return;
		}
		const trimmed = draftTitle.trim();
		setEditingTitle(false);
		if (store && trimmed && trimmed !== title) {
			onRenameSession(store.sessionId, trimmed);
		}
	};
	const cancelInlineRename = (): void => {
		cancelRenameRef.current = true;
		setEditingTitle(false);
	};
	const beginHeaderSplitDrag = (e: ReactPointerEvent<HTMLDivElement>): void => {
		if (e.button !== 0 || editingTitle || !store || !onHeaderSplitDragMove || !onHeaderSplitDragEnd) return;
		if (e.target instanceof HTMLElement && e.target.closest("input, textarea")) return;
		const startX = e.clientX;
		const startY = e.clientY;
		const sessionId = store.sessionId;
		const dragLabel = title;
		let active = false;
		didHeaderDragRef.current = false;
		dragCleanupRef.current?.();
		const finish = (clientX: number, clientY: number, cancelled: boolean): void => {
			cleanup();
			if (active) {
				onHeaderSplitDragEnd({ tabId: sessionId, label: dragLabel, clientX, clientY, cancelled });
			}
		};
		const onMove = (ev: PointerEvent): void => {
			if (!active) {
				if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
				active = true;
				didHeaderDragRef.current = true;
			}
			onHeaderSplitDragMove({ tabId: sessionId, label: dragLabel, clientX: ev.clientX, clientY: ev.clientY });
		};
		const onUp = (ev: PointerEvent): void => finish(ev.clientX, ev.clientY, false);
		const onCancel = (ev: PointerEvent): void => finish(ev.clientX, ev.clientY, true);
		const onKey = (ev: KeyboardEvent): void => {
			if (ev.key === "Escape") finish(startX, startY, true);
		};
		const onBlur = (): void => finish(startX, startY, true);
		const cleanup = (): void => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("blur", onBlur);
			if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
		};
		dragCleanupRef.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
		window.addEventListener("keydown", onKey);
		window.addEventListener("blur", onBlur);
	};

	/** Export the active session transcript as a downloadable Markdown file
	 *  (client-side from the store). */
	const exportSessionMarkdown = (): void => {
		if (!store) return;
		const snap = store.getSnapshot();
		// Selection rule (advisor cards, hook notices, collab/skill prompts, and
		// the model-facing-XML trap) lives in lib/session-markdown.ts.
		const markdown = buildSessionMarkdown(title, snap.entries, sessionMarkdownLabels());
		const blob = new Blob([markdown], { type: "text/markdown" });
		const a = document.createElement("a");
		a.href = URL.createObjectURL(blob);
		a.download = `${markdownFileName(title)}.md`;
		a.click();
		URL.revokeObjectURL(a.href);
	};

	/** Clipboard copy of the conversation: the whole transcript in the export's
	 *  Markdown shape, or just the final assistant reply. */
	const copyConversation = (mode: "all" | "final"): void => {
		if (!store) return;
		const { entries } = store.getSnapshot();
		const text =
			mode === "all" ? buildSessionMarkdown(title, entries, sessionMarkdownLabels()) : finalAssistantText(entries);
		if (!text) return;
		void copyToClipboard(text).then(copied => {
			if (!copied) {
				toast(t("general.copyFailed"), "error");
				return;
			}
			toast(mode === "all" ? t("general.copiedAllConversation") : t("general.copiedFinalSummary"), "success");
		});
	};

	// Keyboard access to the two clipboard actions: Mod+Alt+C copies the
	// conversation, Mod+Alt+Shift+C only the final summary. Text fields keep
	// their native copy.
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			if (!(event.metaKey || event.ctrlKey) || !event.altKey) return;
			if (event.key.toLowerCase() !== "c") return;
			const target = event.target;
			if (
				target instanceof HTMLElement &&
				(target.isContentEditable ||
					target.tagName === "INPUT" ||
					target.tagName === "TEXTAREA" ||
					target.closest('[contenteditable="true"]') !== null)
			) {
				return;
			}
			event.preventDefault();
			copyConversation(event.shiftKey ? "final" : "all");
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [copyConversation]);

	const copyActions = useMemo((): { conversation: boolean; final: string } => {
		if (!titleMenuOpen) return { conversation: false, final: "" };
		return { conversation: headerSlice.hasConversation, final: headerSlice.finalText };
	}, [titleMenuOpen, headerSlice.hasConversation, headerSlice.finalText]);

	/** Archive the active session:
	 *  the shared session-archive store the sidebar reads, so the sidebar and
	 *  the peer/mobile shell follow without a reload (2026-09-15: this used to
	 *  write `musepi-gui-archived` directly while the peer shell wrote its own
	 *  key, leaving the two clients with unrelated archives). */
	const archiveActiveSession = (): void => {
		if (!store) return;
		const archivedId = store.sessionId;
		writeArchivedSession(archivedId, store.cwd ?? undefined);
		// Archiving immediately leaves the session — the least recoverable-
		// feeling path in the app, since the row vanishes from under the
		// cursor and the conversation switches. Every archive offers an undo;
		// the archive is a local list edit, so the reverse is free (no daemon
		// round trip, no confirm dialog).
		pushActionToast({
			kind: "success",
			message: t("general.sessionArchived"),
			dedupeKey: `session:archive:${archivedId}`,
			actionLabel: t("general.undo"),
			onAction: () => unarchiveSession(archivedId),
		});
		onNewSession();
	};

	/** Delete the active session — the confirm dialog lives in deleteSession
	 *  (settings 会话 toggle musepi-gui-confirm-delete), so the header must not
	 *  double-prompt. */
	const deleteActiveSession = (): void => {
		if (!store) return;
		void onDeleteSession(store.sessionId);
	};

	const toast = (text: string, kind?: "info" | "success" | "error"): void => {
		window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: { message: text, kind } }));
	};

	/** Move this session into a fresh isolated git worktree . Two existing pieces do the work: the
	 *  `worktree.create` RPC builds the tree under `~/.musepi/wt`
	 *  (`worktree.base` aware), and the `/move` slash command re-roots the live
	 *  session — `SessionManager.moveSession` plus its settings/plugin reloads,
	 *  so nothing about the cwd change is re-implemented here.
	 *
	 *  A killed/streaming session cannot move: `/move` refuses while streaming
	 *  and the handler reports it, which the toast surfaces. */
	const moveToNewWorktree = async (sessionId = store?.sessionId, cwd = store?.cwd): Promise<void> => {
		if (!rpc || !sessionId || !cwd) return;
		const suggested = `musepi/session-${Date.now().toString(36)}`;
		const branch = await prompt({
			title: t("general.moveNewWorktree"),
			defaultValue: suggested,
			placeholder: t("general.branchName"),
		});
		if (!branch) return;
		const created = await rpc
			.request<{ path?: string; error?: string }>("worktree.create", {
				cwd,
				branch,
			})
			.catch((err: unknown): { path?: string; error?: string } => ({
				error: err instanceof Error ? err.message : String(err),
			}));
		if (!created?.path) {
			toast(created?.error || t("general.worktreeFailed"));
			return;
		}
		const moved = await rpc
			.request<{ consumed?: boolean; reason?: string }>("session.slashCommand", {
				sessionId,
				text: `/move ${created.path}`,
			})
			.catch(() => null);
		if (!moved?.consumed) {
			toast(t("general.worktreeFailed"));
			return;
		}
		toast(t("general.movedWorktree"), "success");
	};

	// Outside click / Escape closes every open header popup (base-ui
	// DropdownMenu semantics). Clicking a trigger closes the OTHER menus and
	// lets its own onClick toggle (single-open); clicks inside a popup are
	// left to the item handlers.
	const anyMenuOpen = projOpen || titleMenuOpen || openInOpen;
	useEffect(() => {
		if (!anyMenuOpen) return;
		const closeAll = (except?: string): void => {
			if (except !== "proj") setProjOpen(false);
			if (except !== "titleMenu") setTitleMenuOpen(false);
			if (except !== "openIn") setOpenInOpen(false);
		};
		const onDoc = (e: MouseEvent): void => {
			const path = e.composedPath();
			if (path.some(el => el instanceof HTMLElement && el.hasAttribute("data-header-menu"))) return;
			const trigger = path.find(
				(el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute("data-header-trigger"),
			);
			closeAll(trigger?.getAttribute("data-header-trigger") ?? undefined);
		};
		const onKey = (e: KeyboardEvent): void => {
			if (e.key === "Escape") closeAll();
		};
		document.addEventListener("mousedown", onDoc);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDoc);
			document.removeEventListener("keydown", onKey);
		};
	}, [anyMenuOpen]);

	return (
		<header
			className={`gui-header flex flex-shrink-0 items-center gap-2 px-4${
				store ? " gui-header--session" : " gui-header--welcome"
			}${splitActive ? " gui-header--split" : ""}${rightDockLifted ? " gui-header--dock-lifted" : ""}`}
			data-split-active={splitActive ? "true" : undefined}
			data-right-dock-lifted={rightDockLifted ? "true" : undefined}
			style={
				{
					// Right carve only: native titleBarOverlay hit area (win/linux).
					// When the right-panel tab bar is lifted into the topbar row, CSS
					// stops the header left of the dock seam instead of padding under it.
					// Left clearance is the .gui-header-spacer's job (§5t) — never
					// an inline paddingLeft guess.
					...(hasOverlay && (!rightDockLifted || splitActive) ? { paddingRight: 150 } : {}),
					"--gui-side-w-visible":
						(sidebarDocked ?? (!sideCollapsed && panelAvailable)) ? "var(--gui-side-w)" : "0px",
				} as CSSProperties
			}
		>
			{/* Left titlebar cluster (window-anchored, over the header band above
			 * the rail/sidebar cards — the band every column shares): hamburger
			 * menu, back/forward history arrows, the current-instance pill, then
			 * the command capsule (W438). Project/dev controls stay at the
			 * trailing edge; the dev capsule used to sit here as a FIXED
			 * overlay, which collided with the traffic lights on narrow windows
			 * and read as a second, floating toolbar. */}
			<div className="gui-header-menu" data-gui-window-drag="off" ref={floatRef}>
				<button
					type="button"
					ref={menuBtnRef}
					data-header-trigger="menu"
					className="gui-header-menu-btn"
					title={t("general.appMenu")}
					aria-label={t("general.appMenu")}
					aria-expanded={appMenuOpen}
					onClick={() => setAppMenuOpen(open => !open)}
				>
					<Icon name="menu-2" className="h-4 w-4" />
				</button>
				<MenuPopup
					open={appMenuOpen}
					className="gui-app-menu"
					portal
					anchor={menuBtnRef.current}
					align="left"
					onOpenChange={setAppMenuOpen}
				>
					<AppMenu
						actions={{
							newSession: () => onNewSession?.(),
							openSettings: () => onOpenSettings?.(),
							addProject: () => onAddProject?.(),
							toggleSidebar: () => onToggleSidebar?.(),
							togglePanel: () => onToggleRightPanel?.(),
							toggleTerminal: () => onToggleTerminal?.(),
							toggleFocusMode: () => onToggleFocusMode?.(),
							openShortcuts: () => onOpenShortcuts?.(),
							openSearch: () => onOpenSearch?.(),
							reload: () => void window.electronAPI?.appMenuAction?.("reload"),
							quit: () => void window.electronAPI?.appMenuAction?.("quit"),
						}}
						onClose={() => setAppMenuOpen(false)}
					/>
				</MenuPopup>
				{/* History arrows: destinations + settings shell only (see
				 * lib/nav-history.ts). Disabled at the stack ends. */}
				{onGoBack && (
					<button
						type="button"
						data-header-nav="back"
						className="gui-header-menu-btn"
						title={t("general.goBack")}
						aria-label={t("general.goBack")}
						disabled={!canGoBack}
						onClick={onGoBack}
					>
						<Icon name="arrow-left-s" className="h-4 w-4" />
					</button>
				)}
				{onGoForward && (
					<button
						type="button"
						data-header-nav="forward"
						className="gui-header-menu-btn"
						title={t("general.goForward")}
						aria-label={t("general.goForward")}
						disabled={!canGoForward}
						onClick={onGoForward}
					>
						<Icon name="arrow-right-s" className="h-4 w-4" />
					</button>
				)}
				{/* Current-instance pill: the identity of the machine every
				 * session here runs on, leading the top row the way KiroCrew's
				 * does. In the fixed cluster (not in-flow): the 48px band above
				 * the cards is empty drag surface on every column, so the pill
				 * floats over the rail+sidebar band alike and the spacer below
				 * carves its overlap out of the chat column when the sidebar
				 * folds. */}
				{instanceControl}
				{/* Command capsule (KiroCrew's 「运行命令」): opens the same ⌘K
				 * palette the hamburger's Search action reaches. It sits in the
				 * leading window cluster beside the instance pill (W438), not
				 * between the tab strip and the trailing controls — the tab
				 * strip keeps the whole centre row. Hosts without a palette
				 * (tests/previews) pass no onOpenSearch and get no capsule. */}
				{onOpenSearch && (
					<button
						type="button"
						data-header-trigger="command"
						data-gui-window-drag="off"
						className="gui-header-command"
						title={t("general.commandCapsule")}
						aria-label={t("general.commandCapsule")}
						onClick={event => onOpenSearch?.(event.currentTarget)}
					>
						<Icon name="search" className="h-3.5 w-3.5" />
						<span className="gui-header-command-label">{t("general.commandCapsule")}</span>
						<kbd className="gui-header-command-key">{shellPlatform() === "darwin" ? "⌘K" : "Ctrl+K"}</kbd>
					</button>
				)}
				{onToggleGlobalPause && (
					<button
						type="button"
						data-header-trigger="global-pause"
						data-gui-window-drag="off"
						className={`gui-pause-btn gui-global-pause-btn gui-tool-btn--p2${globalPaused ? " gui-pause-btn--active" : ""}`}
						title={globalPaused ? t("tools.resumeAllSessions") : t("tools.pauseAllSessions")}
						aria-label={globalPaused ? t("tools.resumeAllSessions") : t("tools.pauseAllSessions")}
						aria-pressed={globalPaused === true}
						onClick={() => onToggleGlobalPause()}
					>
						<MorphIcon
							icon={globalPaused ? PlayIconData : SquareIconData}
							size={14}
							spring="snappy"
							reducedMotion="user"
							className="h-3.5 w-3.5"
						/>
					</button>
				)}
				<button
					type="button"
					data-header-trigger="mini-chat"
					data-gui-window-drag="off"
					className="gui-tool-btn gui-tool-btn--p2 h-7 w-7"
					title={t("general.miniChat")}
					aria-label={t("general.miniChat")}
					onClick={() => void openMiniChat()}
				>
					<Icon name="apps-2-ai" className="h-4 w-4" />
				</button>
			</div>
			{/* §5t leading-cluster carve spacer: reserves the part of the fixed
			 * float cluster (menu, history arrows, instance pill, command
			 * capsule) that overlaps the chat column, at every sidebar state
			 * (see gui-chat.css: it subtracts the open sidebar slot's width and
			 * clamps at 0). */}
			<div
				className="gui-header-spacer"
				data-collapsed={sideCollapsed || !panelAvailable ? "true" : undefined}
				// A page destination (no panel) must clear the fixed cluster in the
				// same frame the column widens: animating the spacer from 0 would
				// slide the title through the controls before it reaches its seat.
				data-instant={!panelAvailable ? "true" : undefined}
				aria-hidden="true"
			/>
			<div className="flex min-w-0 flex-1 items-center gap-0.5">
				{settingsActive ? (
					<div className="gui-header-title">
						<span id="gui-settings-header-title-slot" className="gui-settings-header-title-slot" />
					</div>
				) : botLane && !splitActive ? (
					<div className="gui-header-title">
						<span className="gui-header-bot-title" title={title}>
							{botIdentity ?? (
								<span className="min-w-0 truncate text-[14px] font-medium text-[var(--color-text)]">
									{title}
								</span>
							)}
						</span>
					</div>
				) : sessionHome && store ? (
					<div
						className="gui-header-breadcrumb"
						data-header-breadcrumb="true"
						data-session-drag-header={store.sessionId}
						data-gui-window-drag="off"
						onPointerDown={beginHeaderSplitDrag}
						onClickCapture={event => {
							if (!didHeaderDragRef.current) return;
							didHeaderDragRef.current = false;
							event.preventDefault();
							event.stopPropagation();
						}}
					>
						{botIdentity ? (
							<span className="gui-header-bot-title" title={title}>
								{botIdentity}
							</span>
						) : (
							<>
								<button
									type="button"
									className="gui-breadcrumb-project"
									data-breadcrumb-project="true"
									title={t("sessions.backToProjectHome", { project: projectLabel })}
									aria-label={t("sessions.backToProjectHome", { project: projectLabel })}
									onClick={() => {
										if (onNavigateProjectHome) onNavigateProjectHome(projectCwd);
										else onNewSession();
									}}
								>
									{projectLabel}
								</button>
								<span className="gui-breadcrumb-sep" aria-hidden="true">
									/
								</span>
								{editingTitle ? (
									<input
										ref={renameInputRef}
										type="text"
										className="gui-breadcrumb-title-input"
										data-breadcrumb-rename-input="true"
										aria-label={t("sessions.renameInputLabel")}
										value={draftTitle}
										onChange={e => setDraftTitle(e.target.value)}
										onBlur={commitInlineRename}
										onKeyDown={e => {
											if (e.key === "Enter") {
												e.preventDefault();
												commitInlineRename();
											} else if (e.key === "Escape") {
												e.preventDefault();
												cancelInlineRename();
											}
										}}
									/>
								) : (
									<button
										type="button"
										className="gui-breadcrumb-title"
										data-breadcrumb-title="true"
										dir="auto"
										title={`${title} · ${t("sessions.clickToRename")}`}
										aria-label={t("sessions.clickToRename")}
										onClick={beginInlineRename}
									>
										{title}
									</button>
								)}
								{remote && (
									<span className="gui-remote-chip" title={t("settings.remoteWorkspace")}>
										<Icon name="server" className="h-3 w-3" />
										{t("settings.remote2")}
									</span>
								)}
							</>
						)}
					</div>
				) : null}
			</div>
			<div className="ml-auto flex shrink-0 items-center gap-1">
				{/* Per-session controls live strictly inside each session's header
				 * segment (hidden in split view where every split pane owns its own
				 * external header segment — never duplicated into global controls). */}
				{showSessionControls && (
					<div
						className="gui-header-session-controls flex shrink-0 items-center gap-1"
						data-session-controls="true"
						data-gui-window-drag="off"
					>
						<div className="relative">
							<button
								type="button"
								ref={titleMenuBtnRef}
								data-header-trigger="titleMenu"
								className="gui-tool-btn h-7 w-7"
								title={t("tools.more")}
								aria-label={t("tools.more")}
								onClick={() => setTitleMenuOpen(v => !v)}
							>
								<Icon name="more-2" className="h-3.5 w-3.5" />
							</button>
							<MenuPopup
								open={titleMenuOpen}
								className="gui-overlay-menu"
								portal
								anchor={titleMenuBtnRef.current}
								align="right"
								onOpenChange={open => {
									setTitleMenuOpen(open);
									if (!open) setSplitMenuOpen(false);
								}}
							>
								{!botLane && (
									<>
										<button
											type="button"
											className="gui-view-opt"
											onClick={() => {
												setTitleMenuOpen(false);
												beginInlineRename();
											}}
										>
											<Icon name="pencil" className="h-3.5 w-3.5" />
											<span>{t("settings.renameSession")}</span>
										</button>
										<button
											type="button"
											className="gui-view-opt"
											onClick={() => {
												setTitleMenuOpen(false);
												if (store) void copyToClipboard(store.sessionId);
											}}
										>
											<Icon name="clipboard" className="h-3.5 w-3.5" />
											<span>{t("transcript.copySessionId")}</span>
										</button>
										<button
											type="button"
											className="gui-view-opt"
											onClick={() => {
												setTitleMenuOpen(false);
												onOpenCollab();
											}}
										>
											<Icon name="share-2" className="h-3.5 w-3.5" />
											<span>{t("settings.shareCurrentSession")}</span>
										</button>
										{(onSplitRight || onSplitDown) && (
											<div
												className="gui-title-submenu-wrap"
												onMouseEnter={() => setSplitMenuOpen(true)}
												onMouseLeave={() => setSplitMenuOpen(false)}
											>
												<button
													type="button"
													className="gui-view-opt gui-title-submenu-trigger"
													data-header-submenu="split"
													aria-haspopup="menu"
													aria-expanded={splitMenuOpen}
													onClick={() => setSplitMenuOpen(v => !v)}
												>
													<Icon name="layout-column" className="h-3.5 w-3.5" />
													<span>{t("sessions.split")}</span>
													<Icon name="arrow-right-s" className="ml-auto h-3.5 w-3.5 opacity-60" />
												</button>
												{splitMenuOpen && (
													<div className="gui-title-submenu gui-menu-popup gui-menu-popup--entered" role="menu">
														{onSplitRight && (
															<button
																type="button"
																role="menuitem"
																className="gui-view-opt"
																data-header-split-action="right"
																onClick={() => {
																	setSplitMenuOpen(false);
																	setTitleMenuOpen(false);
																	onSplitRight();
																}}
															>
																<Icon name="layout-right" className="h-3.5 w-3.5" />
																<span>{t("sessions.splitRight")}</span>
															</button>
														)}
														{onSplitDown && (
															<button
																type="button"
																role="menuitem"
																className="gui-view-opt"
																data-header-split-action="down"
																onClick={() => {
																	setSplitMenuOpen(false);
																	setTitleMenuOpen(false);
																	onSplitDown();
																}}
															>
																<Icon name="layout-column" className="h-3.5 w-3.5" />
																<span>{t("sessions.splitDown")}</span>
															</button>
														)}
													</div>
												)}
											</div>
										)}
									</>
								)}
								<button
									type="button"
									className="gui-view-opt"
									onClick={() => {
										setTitleMenuOpen(false);
										exportSessionMarkdown();
									}}
								>
									<Icon name="download" className="h-3.5 w-3.5" />
									<span>{t("general.exportMarkdown")}</span>
								</button>
								<button
									type="button"
									className={`gui-view-opt${copyActions.conversation ? "" : " opacity-50"}`}
									disabled={!copyActions.conversation}
									onClick={() => {
										setTitleMenuOpen(false);
										copyConversation("all");
									}}
								>
									<Icon name="file-copy" className="h-3.5 w-3.5" />
									<span>{t("general.copyAllConversation")}</span>
								</button>
								<button
									type="button"
									className={`gui-view-opt${copyActions.final === "" ? " opacity-50" : ""}`}
									disabled={copyActions.final === ""}
									onClick={() => {
										setTitleMenuOpen(false);
										copyConversation("final");
									}}
								>
									<Icon name="clipboard" className="h-3.5 w-3.5" />
									<span>{t("general.copyFinalSummary")}</span>
								</button>
								{!botLane && (
									<>
										<button
											type="button"
											className="gui-view-opt"
											onClick={() => {
												setTitleMenuOpen(false);
												void moveToNewWorktree();
											}}
										>
											<Icon name="folder-shared" className="h-3.5 w-3.5" />
											<span>{t("general.moveNewWorktree")}</span>
										</button>
										<div className="my-1 border-t border-[var(--border)]" />
										<button
											type="button"
											className="gui-view-opt"
											onClick={() => {
												setTitleMenuOpen(false);
												archiveActiveSession();
											}}
										>
											<Icon name="inbox-archive" className="h-3.5 w-3.5" />
											<span>{t("settings.archive")}</span>
										</button>
										<button
											type="button"
											className="gui-view-opt gui-view-opt--danger"
											onClick={() => {
												setTitleMenuOpen(false);
												deleteActiveSession();
											}}
										>
											<Icon name="delete-bin" className="h-3.5 w-3.5" />
											<span>{t("general.deleteSession")}</span>
										</button>
									</>
								)}
							</MenuPopup>
						</div>
						{!botLane && (
							<div className="gui-float-controls gui-float-controls--overlay">
								<div className="gui-openin-capsule" data-gui-window-drag="off">
									<button
										type="button"
										data-header-trigger="proj-main"
										className={`gui-openin-main${devRunning ? " gui-openin-main--running" : ""}`}
										title={
											devRunning || devStopping
												? t("general.stopDevServer")
												: devCommand
													? t("general.runDevServer")
													: t("general.autoDiscover")
										}
										aria-label={
											devRunning || devStopping
												? t("general.stopDevServer")
												: devCommand
													? t("general.runDevServer")
													: t("general.autoDiscover")
										}
										onClick={runDevServer}
									>
										{devRunning || devStopping ? (
											devStopping ? (
												<Icon
													name="loader-4"
													className="h-3.5 w-3.5 animate-spin text-[var(--color-warning)]"
												/>
											) : (
												<Icon name="stop" className="h-3.5 w-3.5" />
											)
										) : (
											<Icon name="scan-2" className="h-3.5 w-3.5" />
										)}
									</button>
									{devRunning && devPreviewUrl && (
										<button
											type="button"
											data-header-trigger="proj-preview"
											className="gui-openin-more"
											title={t("general.openPreview")}
											aria-label={t("general.openPreview")}
											onClick={() => void openExternalUrl(devPreviewUrl)}
										>
											<Icon name="global" className="h-3.5 w-3.5" />
										</button>
									)}
									<button
										type="button"
										ref={projBtnRef}
										data-header-trigger="proj"
										className="gui-openin-more"
										title={t("general.projectActions")}
										aria-label={t("general.projectActions")}
										onClick={() => setProjOpen(v => !v)}
									>
										<Icon name="arrow-down-s" className="h-3 w-3" />
									</button>
									{noDevFlash && (
										<div className="gui-openin-menu gui-header-no-dev" role="status">
											{t("general.noDevScript")}
										</div>
									)}
									<MenuPopup
										open={projOpen}
										className="gui-openin-menu"
										portal
										anchor={projBtnRef.current}
										align="right"
										onOpenChange={setProjOpen}
									>
										{projectActions.map(action => (
											<button
												key={action.id}
												type="button"
												className="gui-view-opt"
												onClick={() => {
													setProjOpen(false);
													runProjectAction(action);
												}}
											>
												<Icon name={resolveProjectActionIcon(action.icon)} className="h-3.5 w-3.5" />
												<span>{action.name}</span>
											</button>
										))}
										{projectActions.length > 0 && <div className="my-1 border-t border-[var(--border)]" />}
										<button
											type="button"
											className="gui-view-opt"
											onClick={() => {
												setProjOpen(false);
												setActionsEditorOpen(true);
											}}
										>
											<Icon name="add" className="h-3.5 w-3.5" />
											<span>{t("general.addNewAction")}</span>
										</button>
										<div className="my-1 border-t border-[var(--border)]" />
										<button
											type="button"
											className="gui-view-opt"
											onClick={() => {
												setProjOpen(false);
												runDevServer();
											}}
										>
											{devRunning || devStopping ? (
												devStopping ? (
													<Icon
														name="loader-4"
														className="h-3.5 w-3.5 animate-spin text-[var(--color-warning)]"
													/>
												) : (
													<Icon name="stop" className="h-3.5 w-3.5 text-[var(--color-warning)]" />
												)
											) : (
												<Icon name="scan-2" className="h-3.5 w-3.5" />
											)}
											<span>{t("general.autoDiscover")}</span>
											{!devCommand && (
												<span className="ml-auto pl-3 text-[11px] text-[var(--color-text-faint)]">
													{t("general.noDevScript")}
												</span>
											)}
										</button>
									</MenuPopup>
								</div>
							</div>
						)}
						{!botLane && openInDir && (
							<div className="gui-openin-capsule" data-gui-window-drag="off">
								<button
									type="button"
									data-header-trigger="openIn-main"
									className={`gui-openin-main${openInScanning ? " gui-openin-main--scanning" : ""}`}
									title={
										selectedOpenInApp
											? t("settings.openWithWithApp", {
													app: openInLabel(selectedOpenInApp),
												})
											: t("general.openActions")
									}
									aria-label={
										selectedOpenInApp
											? t("settings.openWithWithApp", {
													app: openInLabel(selectedOpenInApp),
												})
											: t("general.openActions")
									}
									onClick={() => {
										if (selectedOpenInApp) void openWith(selectedOpenInApp.appName, openInDir);
									}}
								>
									<span className="gui-openin-app-icon">
										{selectedOpenInApp?.iconDataUrl ? (
											<img src={selectedOpenInApp.iconDataUrl} alt="" draggable={false} />
										) : selectedOpenInApp && OPENIN_FALLBACK_ICON[selectedOpenInApp.id] ? (
											<Icon name={OPENIN_FALLBACK_ICON[selectedOpenInApp.id] as never} className="h-4 w-4" />
										) : (
											(selectedOpenInApp?.label.trim().slice(0, 1).toUpperCase() ?? "?")
										)}
									</span>
								</button>
								<button
									type="button"
									ref={openInBtnRef}
									data-header-trigger="openIn"
									className="gui-openin-more"
									title={t("settings.chooseOpenApp")}
									aria-label={t("settings.chooseOpenApp")}
									onClick={() => setOpenInOpen(v => !v)}
								>
									<Icon name="arrow-down-s" className="h-3 w-3" />
								</button>
								<MenuPopup
									open={openInOpen}
									className="gui-openin-menu"
									portal
									anchor={openInBtnRef.current}
									align="right"
									onOpenChange={setOpenInOpen}
								>
									<button
										type="button"
										className="gui-view-opt"
										onClick={() => {
											setOpenInOpen(false);
											void copyToClipboard(openInDir);
										}}
									>
										<Icon name="file-copy" className="h-3.5 w-3.5" />
										<span>{t("settings.copyPath")}</span>
									</button>
									<div className="my-1 border-t border-[var(--border)]" />
									{openInApps.map(app => {
										const active = selectedOpenInApp?.id === app.id;
										return (
											<button
												key={app.id}
												type="button"
												className={`gui-view-opt${active ? " gui-view-opt--active" : ""}`}
												onClick={() => selectOpenInApp(app)}
											>
												<span className="gui-openin-app-icon">
													{app.iconDataUrl ? (
														<img src={app.iconDataUrl} alt="" draggable={false} />
													) : OPENIN_FALLBACK_ICON[app.id] ? (
														<Icon name={OPENIN_FALLBACK_ICON[app.id] as never} className="h-4 w-4" />
													) : (
														(app.label.trim().slice(0, 1).toUpperCase() ?? "?")
													)}
												</span>
												<span>{openInLabel(app)}</span>
												{active && <Icon name="check" className="ml-auto h-3 w-3" />}
											</button>
										);
									})}
									{openInApps.length === 0 && (
										<div className="px-3 py-2 text-[12px] text-[var(--color-text-faint)]">
											{t("general.noApps")}
										</div>
									)}
									<button
										type="button"
										className="gui-view-opt"
										onClick={() => {
											setOpenInOpen(false);
											loadOpenInApps();
										}}
									>
										<Icon name="refresh" className="h-3.5 w-3.5" />
										<span>{t("general.refreshApps")}</span>
									</button>
									<div className="my-1 border-t border-[var(--border)]" />
									<button
										type="button"
										className="gui-view-opt"
										onClick={() => {
											setOpenInOpen(false);
											onAddProject();
										}}
									>
										<Icon name="folder-add" className="h-3.5 w-3.5" />
										<span>{t("settings.addProject")}</span>
									</button>
								</MenuPopup>
							</div>
						)}
						{!botLane && onToggleSessionInfo && (
							<button
								type="button"
								data-header-trigger="session-info"
								className={`gui-pause-btn gui-tool-btn--p2${sessionInfoOpen ? " gui-pause-btn--active" : ""}`}
								title={sessionInfoOpen ? t("general.sessionInfoHide") : t("general.sessionInfoShow")}
								aria-label={sessionInfoOpen ? t("general.sessionInfoHide") : t("general.sessionInfoShow")}
								aria-pressed={sessionInfoOpen === true}
								disabled={pauseDisabled === true}
								onClick={() => onToggleSessionInfo()}
							>
								<MorphIcon
									icon={InfoIconData}
									size={14}
									spring="snappy"
									reducedMotion="user"
									className="h-3.5 w-3.5"
								/>
							</button>
						)}
						{!botLane && onTogglePause && (
							<button
								type="button"
								data-header-trigger="pause"
								className={`gui-pause-btn gui-tool-btn--p2${paused ? " gui-pause-btn--active" : ""}`}
								title={
									pauseDisabled
										? t("tools.selectSessionPause")
										: paused
											? pausedAt
												? `${t("tools.resumeAllAgents")} · ${formatPauseElapsed(pausedAt)}`
												: t("tools.resumeAllAgents")
											: t("tools.pauseAllAgents")
								}
								aria-label={
									pauseDisabled
										? t("tools.selectSessionPause")
										: paused
											? t("tools.resumeAllAgents")
											: t("tools.pauseAllAgents")
								}
								aria-pressed={paused === true}
								disabled={pauseDisabled === true}
								onClick={() => onTogglePause()}
							>
								<MorphIcon
									icon={paused ? PlayIconData : PauseIconData}
									size={14}
									spring="snappy"
									reducedMotion="user"
									className="h-3.5 w-3.5"
								/>
							</button>
						)}
					</div>
				)}
				{showSessionControls && <span className="gui-header-cluster-sep" aria-hidden="true" />}
				{/* Top-right utility cluster: Notification Center bell stays pinned
				 * beside native OS window controls; global pause and mini-chat PiP
				 * sit beside the command capsule in the leading cluster. */}
				<div
					ref={globalControlsRef}
					className="gui-header-global-controls flex shrink-0 items-center gap-1"
					data-global-controls="true"
					data-gui-window-drag="off"
				>
					<SlotComponentHost rpc={rpc} slot={NOTIFICATIONS_BELL_SLOT} />
				</div>
			</div>
			{/* statusText mirrors the orb state for screen readers. */}
			<span className="sr-only">{statusText}</span>
			{/* Custom-actions editor ("添加新操作"): always mounted, driven by
			 * `open` so the DialogFrame exit animation plays. */}
			<ProjectActionsDialog
				open={actionsEditorOpen}
				onClose={() => setActionsEditorOpen(false)}
				actions={projectActions}
				onChange={persistProjectActions}
			/>
		</header>
	);
}
