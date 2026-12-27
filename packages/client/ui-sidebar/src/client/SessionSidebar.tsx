import type { RpcClient } from "@musepi/client-core";
import { compactAge, t, useArchivedSessions } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import {
	hostIconName,
	type HostPresenceState,
	partitionRemoteSessionsByProject,
	type ProjectLocationBinding,
	type SecondaryHostSection,
} from "@musepi/client-core/src/lib/connection/multi-host-sidebar";
import type { ConnectionTargetKind } from "@musepi/client-core/src/lib/connection/targets";
import { isElectron, openPathInFileManager, pickDirectory } from "@musepi/client-core/src/lib/electron";
import { animateFlip, captureRectsByKey, type FlipPoint } from "@musepi/client-core/src/lib/flip";
import { useHoverCardEnabled } from "@musepi/client-core/src/lib/hover-card-pref";
import type { ModeLabelEntry } from "@musepi/client-core/src/lib/mode-label";
import { pathBaseName, projectLabel, projectLabels } from "@musepi/client-core/src/lib/project-label";
import { useConfirm, usePrompt } from "@musepi/client-core/src/lib/prompt-dialog";
import { useScrollShadow } from "@musepi/client-core/src/lib/use-scroll-shadow";
import { useSlidingThumb } from "@musepi/client-core/src/lib/use-sliding-thumb";
import {
	addSessionDirectory,
	createProject,
	deleteProject,
	directoriesEqual,
	listProjects,
	listSessionDirectories,
	migrateLegacyProjects,
	mirrorProjects,
	removeSessionDirectory,
	updateProject,
	visibleSidebarProjects,
	type WorkspaceMutationResult,
} from "@musepi/client-core/src/lib/workspace-projects";
import {
	fileRootSelection,
	isRemoteMirrorCwd,
	resolveWorkspaceRoot,
	rootSelectionKey,
} from "@musepi/client-core/src/lib/workspace-roots";
import { MemoryModeOptions, type SessionMemoryMode } from "@musepi/client-ui-composer/src/composer/MemoryModePicker";
import { ContextMenu } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { ProjectDialog, type ProjectDialogTarget } from "@musepi/client-ui-layout/src/client/ProjectDialog";
import { DialogFrame, Icon, Reveal, shortcutLabel } from "@musepi/client-ui-primitives";
import { MenuPopup, Switch } from "@musepi/client-ui-primitives/client";
import { ScrollEdgeBlur } from "@musepi/client-ui-primitives/src/client/ScrollEdgeBlur";
import { type CustomGroup, CustomGroups } from "@musepi/client-ui-sidebar/src/client/CustomGroups";
import { GroupedSessionList } from "@musepi/client-ui-sidebar/src/client/GroupedSessionList";
import {
	firstCardFocusable,
	lastFocusable,
	ProjectHoverCard,
} from "@musepi/client-ui-sidebar/src/client/ProjectHoverCard";
import { SessionHoverCard } from "@musepi/client-ui-sidebar/src/client/SessionHoverCard";
import {
	hasCollapsedSubtrees,
	revealSessionInTree,
	SessionList,
	type SessionListNode,
	type SessionStatus,
	SplitGroupHoverContext,
	SplitVisibleSessionsContext,
	setAllSubtreesCollapsed,
	useHasCollapsedSubtrees,
} from "@musepi/client-ui-sidebar/src/client/SessionList";
import { SessionSearchBar } from "@musepi/client-ui-sidebar/src/client/SessionSearchBar";
import { filterSessionTree } from "@musepi/client-ui-sidebar/src/client/session-list-shared";
import type { SessionDirectoryInfo, SessionPresence, WorkspaceProject } from "@musepi/pi-wire";
import {
	ChevronsDownUp as ChevronsDownUpIconData,
	ChevronsUpDown as ChevronsUpDownIconData,
	Search as SearchIconData,
	X as XIconData,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

const SESSION_EMOJI_PALETTE = [
	"📁",
	"🐛",
	"✨",
	"🧠",
	"🚀",
	"🔧",
	"📝",
	"🎨",
	"⚡",
	"🔍",
	"🧪",
	"📦",
	"🌱",
	"🔥",
	"💡",
	"🧩",
	"🛠️",
	"📊",
	"🎯",
	"🤖",
	"📌",
	"🗂️",
	"🧭",
	"🫧",
] as const;

/**
 * Left pane: menu (new/search/scheduled/skills), a group/
 * project tab row, then the session list, and a user footer with daemon
 * status + theme toggles. Rounded containers, background-delta hierarchy,
 * no hairline borders.
 */
/** Accent colors for custom groups (right-click → 更改颜色). */
const GROUP_COLORS = ["accent", "green", "orange", "blue", "purple", "pink"];

/**
 * Outcome of an AI rename as the row menu consumes it. `ok` carries the
 * generated title so the caller can show it before its list refresh lands;
 * a failure carries why, so the toast names the next action instead of a
 * generic "failed" (the reason vocabulary is the daemon's own, plus the
 * client-side transport/version failures).
 */
export interface SessionRetitleResult {
	ok: boolean;
	title?: string;
	reason?: "empty" | "generation-failed" | "offline" | "timeout" | "unsupported" | "failed";
}

/** Failure copy per reason. `unsupported` is an old daemon that predates
 *  `session.retitle` — only an app/daemon restart loads the handler. */
function retitleFailureMessage(reason: string | undefined): string {
	switch (reason) {
		case "empty":
			return t("general.aiRenameEmpty");
		case "generation-failed":
			return t("general.aiRenameGenerationFailed");
		case "offline":
			return t("general.aiRenameOffline");
		case "timeout":
			return t("general.aiRenameTimeout");
		case "unsupported":
			return t("general.aiRenameUnsupported");
		default:
			return t("general.aiRenameFailed");
	}
}

/**
 * Collapsible body of a project block (shared Reveal standard — height via
 * useCollapse px, see components/Reveal.tsx).
 */
function ProjectCollapse({ collapsed, children }: { collapsed: boolean; children: ReactNode }): ReactNode {
	return <Reveal open={!collapsed}>{children}</Reveal>;
}

export const PINNED_SESSIONS_KEY = "musepi-gui-pinned";
export const PINNED_SESSIONS_CHANGED_EVENT = "musepi-gui-pinned-changed";

export function readPinnedSessionIds(): ReadonlySet<string> {
	try {
		const raw = localStorage.getItem(PINNED_SESSIONS_KEY);
		if (!raw) return new Set();
		const parsed = JSON.parse(raw) as unknown;
		return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
	} catch {
		return new Set();
	}
}

export function SessionSidebar({
	nodes,
	sessionMeta,
	selectedId,
	visibleSessionIds,
	savedSplitSessionIds,
	onSelect,
	onPrefetchSession,
	onNewSession,
	onNewSessionInProject,
	onOpenConnect,
	onAddProject,
	onRenameSession,
	onQuickReply,
	onOpenSearch,
	onOpenMiniChat,
	collapsed,
	width,
	onDeleteArchived,
	onDeleteSession,
	onExportSession,
	onRetitleSession,
	onReloadSession,
	onForkSession,
	unread,
	failed,
	onToggleUnread,
	onImportSessions,
	modeCatalog,
	rpc,
	onProjectsLoaded,
	activeHostBadge,
	secondaryHosts,
	projectBindings,
	locationTargets,
	onOpenRemoteSession,
	onEnsureRemoteSession,
	onNewSessionOnHost,
	onRefreshHost,
	onSetProjectLocation,
}: {
	nodes: SessionListNode[];
	/** session.list metadata (cwd/model/status) keyed by id — archive folder
	 *  column + sidebar pause chip + working/unread derivation + status color. */
	sessionMeta: Map<
		string,
		{
			cwd?: string;
			model?: string;
			paused?: boolean;
			working?: boolean;
			status?: "complete" | "interrupted" | "aborted" | "error" | "pending" | "unknown";
			/** 会话预设 id — 悬浮卡的预设行(app 侧 SessionMetaRow 的子集)。 */
			agentPreset?: string;
			/** 子代理数（session.list agentCount）—— >0 的会话行出现展开 chevron。 */
			agentCount?: number;
			/** 结构化会话状态（`session.list` 行自带）——「需要你」标记与悬浮卡
			 *  明细的判据都在它的两个计数上。 */
			presence?: SessionPresence;
		}
	>;
	selectedId: string | null;
	/** All session ids currently visible across split view panes (null/undefined in single-pane mode). */
	visibleSessionIds?: ReadonlySet<string> | null;
	/** Saved split-group session ids when switched away; hovering any member highlights all of them. */
	savedSplitSessionIds?: ReadonlySet<string> | null;
	onSelect(id: string): void;
	/** Hover/press warm-up for a row (snapshot prefetch): intent arrives
	 *  before the click lands, so the open joins an in-flight fetch instead
	 *  of paying the daemon latency serially. Delegated at the aside via
	 *  `data-session-id` row roots, so no per-row prop threading. "press"
	 *  (pointerdown) is certain intent and fetches immediately; "hover"
	 *  may be debounced host-side so a pointer sweep doesn't warm every
	 *  row it crosses. */
	onPrefetchSession?(sessionId: string, intent: "hover" | "press"): void;
	onNewSession(memoryMode?: SessionMemoryMode): void;
	/** Create a session rooted at one project row (hover "+"). */
	onNewSessionInProject?(cwd: string): void;
	onOpenConnect(): void;
	/** 添加项目 — native directory picker, then the project dialog. */
	onAddProject?(): void;
	/** Persist a user-set session title (daemon session.rename). */
	onRenameSession?(sessionId: string, title: string): void;
	/** 悬浮卡的快捷回复：把一句话发进目标会话，不要求它是当前选中的那个。 */
	onQuickReply?(sessionId: string, text: string): void | Promise<boolean>;
	/** Open the app-level command palette (⌘K / sidebar 搜索). */
	onOpenSearch(): void;
	collapsed: boolean;
	/** Permanently delete a session's local data (journal + index) via the
	 *  daemon; returns success so the UI only drops the archive row on a real
	 *  deletion (the confirm dialog wording promises data cleanup). */
	onDeleteArchived(sessionId: string): Promise<boolean>;
	/** Permanently delete a session from its row menu (same daemon
	 *  session.delete + centralized confirm as the top-bar menu).
	 *  Optional: without it the row menu simply omits the delete item. */
	onDeleteSession?(sessionId: string): Promise<boolean> | void;
	/** Export a session transcript as Markdown from its row menu (same
	 *  client-side download as the top-bar menu). Optional: without it
	 *  the row menu omits the export item. */
	onExportSession?(sessionId: string, title: string): Promise<boolean>;
	/** AI rename a session from its row menu (daemon session.retitle).
	 *  Resolves the outcome so the menu can toast the failure reason.
	 *  Optional: without it the row menu omits the AI item. */
	onRetitleSession?(sessionId: string): Promise<SessionRetitleResult>;
	/** Reload a session from disk (daemon session.reload), then reopen it. */
	onReloadSession?(sessionId: string): void;
	/** Fork a session from its row context menu (current folder or new Git worktree). */
	onForkSession?(sessionId: string, mode: "current" | "worktree"): Promise<void> | void;
	/** Pane width in px (draggable resize). */
	width?: number;
	/** Unread session ids (daemon-owned read state, projected by the app's
	 *  `session.list` poll — shared with the phone and other windows). */
	unread?: ReadonlySet<string>;
	/** Unread ids whose latest completed turn failed — rendered with the
	 *  failure marker instead of the plain unread dot. */
	failed?: ReadonlySet<string>;
	/** Context-menu 标记为已读/未读 toggle. */
	onToggleUnread?(sessionId: string): void;
	/** Open the session-import dialog (projects tab entry). */
	onImportSessions?(): void;
	/** modes.list catalog (builtin + user-created presets) — forwarded to the
	 *  hover card's mode row (shared naming chain, lib/mode-label.ts). */
	modeCatalog?: readonly ModeLabelEntry[] | null;
	/** Mini chat: pop a session row out into the
	 *  picture-in-picture mini chat window (Electron); non-Electron hosts
	 *  should fall back to opening the session in place. */
	onOpenMiniChat?(sessionId: string): void;
	/** Daemon RPC client — the projects-tab ghost sweep probes each persisted
	 *  folder with fs.stat; absent (non-Electron dev hosts) the sweep skips. */
	rpc?: RpcClient;
	/** Called when the active daemon's `workspace.list` settles so the shell can
	 *  mirror it into the unified multi-host sidebar index without refetching. */
	onProjectsLoaded?(projects: WorkspaceProject[], sourceRpc: RpcClient): void;
	/** Optional badge for the active host (e.g. WSL/SSH glyph when active). */
	activeHostBadge?: { label: string; kind: ConnectionTargetKind } | null;
	/** Projects and sessions cached/live on all non-active configured hosts. */
	secondaryHosts?: readonly SecondaryHostSection[];
	/** Per-host logical project path bindings used to merge remote sessions inline. */
	projectBindings?: readonly ProjectLocationBinding[];
	/** Other configured hosts where a project can be bound via SetProjectLocationDialog. */
	locationTargets?: readonly { id: string; label: string; kind: ConnectionTargetKind }[];
	/** Open a session owned by a non-active host (routes via NodeConnectionPool when local shell is pinned). */
	onOpenRemoteSession?(hostId: string, sessionId: string): void;
	/** Ensure the remote host connection and sessionHostMap binding exist before row actions. */
	onEnsureRemoteSession?(hostId: string, sessionId: string): Promise<boolean>;
	/** Start a new session inside a project owned by a non-active host. */
	onNewSessionOnHost?(hostId: string, cwd: string): void;
	/** Connect/refresh a non-active host's project and session index in the background. */
	onRefreshHost?(hostId: string): void;
	/** Launch the guided SetProjectLocationDialog for a project on another host. */
	onSetProjectLocation?(input: { name: string; root: string; targetHostId: string }): void;
}): ReactNode {
	const [projView, setProjView] = useState<"status" | "project" | "groups" | "timeline" | "none">(() => {
		try {
			const saved = localStorage.getItem("musepi-gui-proj-view");
			if (
				saved === "status" ||
				saved === "project" ||
				saved === "groups" ||
				saved === "timeline" ||
				saved === "none"
			) {
				return saved;
			}
		} catch {}
		return "status";
	});
	const updateProjView = useCallback((next: "status" | "project" | "groups" | "timeline" | "none"): void => {
		setProjView(next);
		try {
			localStorage.setItem("musepi-gui-proj-view", next);
		} catch {}
	}, []);
	const tab: "groups" | "projects" = projView === "groups" ? "groups" : "projects";
	const setTab = useCallback(
		(next: "groups" | "projects") => updateProjView(next === "groups" ? "groups" : "project"),
		[updateProjView],
	);
	const [projMenu, setProjMenu] = useState(false);
	const [newMenuOpen, setNewMenuOpen] = useState(false);
	const newMenuAnchorRef = useRef<HTMLButtonElement | null>(null);
	// Tab-row quick toggle: null = per-group state, true = all open, false = all closed.
	const [groupsAll, setGroupsAll] = useState<boolean | null>(null);
	const [splitGroupHovered, setSplitGroupHovered] = useState(false);
	useEffect(() => {
		if (!savedSplitSessionIds || savedSplitSessionIds.size < 2) setSplitGroupHovered(false);
	}, [savedSplitSessionIds]);
	const splitGroupHoverValue = useMemo(
		() =>
			savedSplitSessionIds && savedSplitSessionIds.size >= 2
				? { memberIds: savedSplitSessionIds, hovered: splitGroupHovered, setHovered: setSplitGroupHovered }
				: null,
		[savedSplitSessionIds, splitGroupHovered],
	);
	// 悬停卡总开关（设置 → 聊天）：关时整层不挂载，行 hover 与 → 键都不出卡。
	const hoverCardEnabled = useHoverCardEnabled();
	const [pinned, setPinned] = useState<string[]>(() => {
		try {
			return JSON.parse(localStorage.getItem(PINNED_SESSIONS_KEY) ?? "[]") as string[];
		} catch {
			return [];
		}
	});
	const persistPinned = (next: string[]): void => {
		setPinned(next);
		try {
			localStorage.setItem(PINNED_SESSIONS_KEY, JSON.stringify(next));
		} catch {
			// storage unavailable
		}
		window.dispatchEvent(new CustomEvent(PINNED_SESSIONS_CHANGED_EVENT, { detail: next }));
	};

	const [sessionEmoji, setSessionEmojiMap] = useState<ReadonlyMap<string, string>>(() => {
		try {
			const raw = localStorage.getItem("musepi-gui-session-emoji");
			return raw ? new Map(Object.entries(JSON.parse(raw) as Record<string, string>)) : new Map();
		} catch {
			return new Map();
		}
	});
	const setSessionEmoji = (id: string, emoji: string | null): void => {
		const next = new Map(sessionEmoji);
		if (emoji === null || emoji.trim().length === 0) next.delete(id);
		else next.set(id, emoji.trim().slice(0, 16));
		setSessionEmojiMap(next);
		try {
			localStorage.setItem("musepi-gui-session-emoji", JSON.stringify(Object.fromEntries(next)));
		} catch {
			// storage unavailable
		}
	};
	const [emojiTarget, setEmojiTarget] = useState<string | null>(null);
	const [emojiDraft, setEmojiDraft] = useState("");
	// Derived lifecycle status per session (complete/interrupted/aborted/
	// error/pending) — TUI session-list parity, from session.list.
	const statuses = useMemo(
		() =>
			new Map<string, SessionStatus>(
				[...sessionMeta.entries()]
					.filter(([, m]) => m.status !== undefined)
					.map(([id, m]) => [id, m.status as SessionStatus]),
			),
		[sessionMeta],
	);
	const { prompt } = usePrompt();
	const { confirm } = useConfirm();
	const renameSession = (id: string): void => {
		const current = nodes.find(n => n.entry.id === id)?.entry.label ?? "";
		void prompt({ title: t("settings.renameSession"), defaultValue: current }).then(next => {
			if (!next || next === current) return;
			onRenameSession?.(id, next);
		});
	};
	// The OS label follows the shell, not the UI language: Finder is macOS-only.
	const openFolderLabel = (): string => {
		const platform = (window as unknown as { electronAPI?: { platform?: string } }).electronAPI?.platform ?? "";
		if (platform === "win32") return t("settings.openInExplorer");
		if (platform === "darwin") return t("settings.openFinder");
		return t("settings.openInFileManager");
	};
	const openFolder = (target: string): void => {
		// The web build has no OS bridge; a failed toast there would blame the
		// path for a missing shell feature.
		if (!isElectron()) return;
		void openPathInFileManager(target).then(ok => {
			if (!ok) pushActionToast({ kind: "error", message: t("settings.openFolderFailed") });
		});
	};
	const openInFinder = (id: string): void => {
		const cwd = sessionMeta.get(id)?.cwd;
		if (!cwd) return;
		openFolder(cwd);
	};
	/** 项目行悬浮卡当前展开的项目根。pointer hover 与键盘 focus 写同一个值:
	 *  `:focus-visible` 由 CSS 决定,而真正的显示/隐藏必须由 React 状态驱动
	 *  (卡片里有按钮,纯 CSS 的 `:focus-within` 会把鼠标点击后的焦点留在块
	 *  内,卡片再也关不掉)。卡片要调 openFolder,所以放在它之后。
	 *
	 *  锚点存的是**视口矩形**而不是「还有多少高度」:卡片已 portal 到 body
	 *  (`position: fixed`),它要的是视口坐标 —— 侧栏外缘在哪、悬停行在哪。 */
	const [projectCard, setProjectCard] = useState<{
		path: string;
		row: { top: number; bottom: number };
		sidebar: { left: number; right: number };
	} | null>(null);
	const projectCardTimer = useRef<number | null>(null);
	/** 当前打开的卡片元素 + 触发它的项目块 —— portal 之后两者不再同源,
	 *  `Tab` 交棒与「焦点是否仍在卡内」都需要直接持有它们。 */
	const projectCardEl = useRef<HTMLDivElement | null>(null);
	const projectBlockEl = useRef<HTMLElement | null>(null);
	const showProjectCard = useCallback((path: string, block?: HTMLElement): void => {
		if (projectCardTimer.current !== null) window.clearTimeout(projectCardTimer.current);
		projectCardTimer.current = null;
		// 卡片贴在**侧栏**外缘,不是贴在块上:块只有一行宽,侧栏才是那一列。
		// 侧栏矩形取块最近的 `.gui-pane-side`;取不到(单测/独立渲染)时退回块
		// 自身,卡片至少贴着那一行。
		const rect = block?.getBoundingClientRect();
		const rail = (block?.closest(".gui-pane-side") ?? block)?.getBoundingClientRect();
		projectBlockEl.current = block ?? null;
		setProjectCard({
			path,
			row: { top: rect?.top ?? 0, bottom: rect?.bottom ?? 0 },
			sidebar: { left: rail?.left ?? 0, right: rail?.right ?? rect?.right ?? 0 },
		});
	}, []);
	/** 指针/焦点离开后延迟收卡:跨块移动(离块→进卡)不闪灭。 */
	const hideProjectCardSoon = useCallback((): void => {
		if (projectCardTimer.current !== null) window.clearTimeout(projectCardTimer.current);
		projectCardTimer.current = window.setTimeout(() => {
			projectCardTimer.current = null;
			projectCardEl.current = null;
			projectBlockEl.current = null;
			setProjectCard(null);
		}, 120);
	}, []);
	/** 键盘从项目块进入卡片:portal 节点在 body 末尾,原生 Tab 顺序够不到,
	 *  所以在块的最后一个控件上显式交棒。 */
	const focusIntoProjectCard = useCallback((): void => {
		firstCardFocusable(projectCardEl.current)?.focus();
	}, []);
	/** Shift+Tab 从卡片首控件回到项目块:回到触发它的那个控件。 */
	const returnFocusToProjectBlock = useCallback((): void => {
		const block = projectBlockEl.current;
		if (!block) return;
		const controls = block.querySelectorAll<HTMLElement>(
			'button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
		);
		(controls[0] ?? block).focus();
	}, []);
	useEffect(() => {
		if (projectCard === null) return;
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			setProjectCard(null);
		};
		// 滚动即收卡:卡片按项目行位置定位,行一滚就会离位(与会话悬浮卡
		// `SessionHoverCard.tsx` 的 scroll 处理同一理由)。scroll 不冒泡,
		// 捕获阶段挂 window 才能覆盖侧栏内层的滚动容器。
		//
		// 卡片已 portal 到 body,所以它的**自己的**目录列表滚动也走这条捕获
		// 链,必须显式放过:12 个目录起列表就超出一屏,滚它就收卡等于把刚做
		// 出来的可达性当场收走——包括键盘聚焦第 11 个打开按钮时列表自动滚出
		// 的那一次。
		const onScroll = (event: Event): void => {
			const target = event.target;
			if (target instanceof Element && target.closest(".gui-project-hover-card")) return;
			setProjectCard(null);
		};
		// 尺寸变化同样让锚点失效(卡片按侧栏与项目行的矩形定位);会话悬浮卡
		// 走同一套收卡时机,kimi-code 的 workspace 卡也在 resize 时关闭。
		const onResize = (): void => setProjectCard(null);
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("scroll", onScroll, true);
		window.addEventListener("resize", onResize);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("scroll", onScroll, true);
			window.removeEventListener("resize", onResize);
		};
	}, [projectCard]);
	useEffect(
		() => () => {
			if (projectCardTimer.current !== null) window.clearTimeout(projectCardTimer.current);
		},
		[],
	);
	const [viewMenu, setViewMenu] = useState(false);
	const viewMenuAnchorRef = useRef<HTMLButtonElement | null>(null);
	const projMenuAnchorRef = useRef<HTMLButtonElement | null>(null);
	const [showSubtitle, setShowSubtitle] = useState<boolean>(() => {
		try {
			return localStorage.getItem("musepi-gui-session-subtitle") !== "0";
		} catch {
			return true;
		}
	});
	const toggleShowSubtitle = useCallback((): void => {
		setShowSubtitle(prev => {
			const next = !prev;
			try {
				localStorage.setItem("musepi-gui-session-subtitle", next ? "1" : "0");
			} catch {}
			return next;
		});
	}, []);
	const [projSort, setProjSort] = useState<"updated" | "created">("updated");
	// `cwd` is a workspace-derived group's stable identity (issue #15).
	const [groups, setGroups] = useState<CustomGroup[]>(() => {
		try {
			const raw = localStorage.getItem("musepi-gui-groups");
			return raw ? (JSON.parse(raw) as CustomGroup[]) : [];
		} catch {
			return [];
		}
	});
	// Inline group-name editing (double-click the block / context menu).
	const [groupEditIdx, setGroupEditIdx] = useState<number | null>(null);
	// Archived sessions (archive view). Shared with the peer/mobile shell
	// through peer-client's session-archive module — one localStorage key, one
	// event, and it migrates the two legacy keys (2026-09-15). archivedAt is
	// display time; cwd is captured at archive time from session.list so the
	// archive row can show the folder (tree nodes carry no cwd).
	const { archived, ids: archivedIds, archive: archiveSession, unarchive: unarchiveSession } = useArchivedSessions();
	const [archivedView, setArchivedView] = useState(false);
	// Archive rows name the folder; two archived workspaces that share a
	// basename widen to their parent instead of reading as the same project.
	// The full cwd stays on the row's title.
	const archivedLabels = useMemo(() => projectLabels(archived.flatMap(a => (a.cwd ? [a.cwd] : []))), [archived]);
	// Content-boundary feather (transcript parity): the session list scrolls
	// inside the sidebar — data-top-scroll / data-bottom-scroll flip the
	// mask-image fade on and off as the list overflows (useScrollShadow).
	const sessionListRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(sessionListRef);
	// The traveling wash for the open session (shared sliding-thumb
	// mechanism): one thumb inside the scroll container slides between
	// rows across every list mode (timeline/projects/search render into
	// this same container, keyed remounts re-place it in place). The
	// row's own left bar keeps its job — marking the row itself — while
	// the wash carries the position between switches.
	const sessionThumb = useSlidingThumb(selectedId);
	useLayoutEffect(() => {
		sessionThumb.place();
	}, [projView, showSubtitle, archivedView, sessionThumb]);
	// The collapsed capsule is the same single-select shape at icon scale:
	// its own thumb instance (only one of the two surfaces is mounted).
	const capsuleThumb = useSlidingThumb(selectedId);
	// Project blocks (projects tab): the daemon's persisted registry
	// (`workspace.list`) — explicit managed projects plus implicit rows
	// backfilled from session cwds. The sidebar keeps no project list of its
	// own; every mutation goes through RPC and then reloads.
	const [projects, setProjects] = useState<WorkspaceProject[]>([]);
	const [projectsError, setProjectsError] = useState<string | null>(null);
	// Bumped after a mutation or a project-added broadcast to re-run the load.
	const [projectsRevision, setProjectsRevision] = useState(0);
	const reloadProjects = useCallback((): void => setProjectsRevision(revision => revision + 1), []);
	/** Visual order only (drag-to-reorder). Daemon rows the order does not name
	 *  keep their `lastOpenedAt` order at the bottom. */
	const [projectOrder, setProjectOrder] = useState<string[]>(() => {
		try {
			const raw = localStorage.getItem("musepi-gui-projects-order");
			const parsed: unknown = raw ? JSON.parse(raw) : [];
			return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string") : [];
		} catch {
			return [];
		}
	});
	const orderedProjects = useMemo(() => {
		const rank = new Map(projectOrder.map((root, index) => [root, index]));
		return [...projects].sort((a, b) => {
			const left = rank.get(a.root);
			const right = rank.get(b.root);
			if (left === undefined && right === undefined) return 0;
			if (left === undefined) return 1;
			if (right === undefined) return -1;
			return left - right;
		});
	}, [projects, projectOrder]);
	// Merge secondary-host sessions matching local logical projects inline (Orca parity);
	// remote-only projects and host sync controls remain in the footer section.
	const partitionedHosts = useMemo(
		() => partitionRemoteSessionsByProject(orderedProjects, secondaryHosts ?? [], projectBindings ?? []),
		[orderedProjects, secondaryHosts, projectBindings],
	);
	const mergedHostCounts = useMemo(() => {
		const counts = new Map<string, number>();
		for (const items of Object.values(partitionedHosts.inlineByProjectRoot)) {
			for (const item of items) {
				counts.set(item.hostId, (counts.get(item.hostId) ?? 0) + 1);
			}
		}
		return counts;
	}, [partitionedHosts.inlineByProjectRoot]);
	const visibleRemainingSections = useMemo(
		() =>
			partitionedHosts.remainingSections.filter(section => {
				const hasRemaining = section.groups.length > 0 || section.orphanSessions.length > 0;
				const hasMerged = (mergedHostCounts.get(section.hostId) ?? 0) > 0;
				if (!hasRemaining && hasMerged && section.state === "online" && !section.error) {
					return false;
				}
				return true;
			}),
		[partitionedHosts.remainingSections, mergedHostCounts],
	);
	// FLIP settle on project-block reorder: block tops captured at drop time
	// (in the block/head onDrop handlers), played once the new order commits.
	const projectFlipRef = useRef<{ root: HTMLElement; rects: Map<string, FlipPoint> } | null>(null);
	const captureProjectFlip = (el: Element): void => {
		const wrap = el.closest("[data-project-root]");
		const root = wrap?.parentElement;
		if (!(root instanceof HTMLElement)) return;
		projectFlipRef.current = {
			root,
			rects: captureRectsByKey(root, "[data-project-root]", "data-project-root"),
		};
	};
	const projectRootsKey = JSON.stringify(orderedProjects.map(p => p.root));
	useLayoutEffect(() => {
		const pending = projectFlipRef.current;
		if (!pending) return;
		projectFlipRef.current = null;
		animateFlip(pending.root, "[data-project-root]", "data-project-root", pending.rects);
	}, [projectRootsKey]);
	/** Insert-edge hint while dragging a project head (M2.8): which block
	 * shows the shared .gui-drop-line, and on which edge. The block body
	 * keeps its swap-on-drop semantics; the head offers precise
	 * insert-before/after positioning. */
	const [projInsert, setProjInsert] = useState<{
		path: string;
		edge: "before" | "after";
	} | null>(null);
	// Per-project collapse state, keyed by root (expanded by default).
	const [collapsedProjects, setCollapsedProjects] = useState<string[]>(() => {
		try {
			const raw = localStorage.getItem("musepi-gui-projects-collapsed");
			const parsed: unknown = raw ? JSON.parse(raw) : [];
			return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string") : [];
		} catch {
			return [];
		}
	});
	// Per-host collapse state for secondary multi-host sections (expanded by default).
	const [collapsedHosts, setCollapsedHosts] = useState<string[]>(() => {
		try {
			const raw = localStorage.getItem("musepi-gui-hosts-collapsed");
			const parsed: unknown = raw ? JSON.parse(raw) : [];
			return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
		} catch {
			return [];
		}
	});
	const toggleHostSection = useCallback((hostId: string): void => {
		setCollapsedHosts(prev => {
			const next = prev.includes(hostId) ? prev.filter(id => id !== hostId) : [...prev, hostId];
			try {
				localStorage.setItem("musepi-gui-hosts-collapsed", JSON.stringify(next));
			} catch {}
			return next;
		});
	}, []);
	// Selecting or creating a session reveals it once: its project and its
	// parent-session chain expand, while every unrelated manual fold stays put.
	const revealedSelection = useRef<string | null>(null);
	useEffect(() => {
		if (!selectedId || revealedSelection.current === selectedId) return;
		const cwd = sessionMeta.get(selectedId)?.cwd;
		if (cwd) {
			setCollapsedProjects(current => (current.includes(cwd) ? current.filter(path => path !== cwd) : current));
		}
		// A brand-new session reaches the tree one poll later; leave the marker
		// unset until then so the parent chain still opens.
		if (revealSessionInTree(nodes, selectedId)) revealedSelection.current = selectedId;
	}, [nodes, selectedId, sessionMeta]);
	const [sessionCtx, setSessionCtx] = useState<{
		id: string;
		x: number;
		y: number;
	} | null>(null);
	/** Working directories of the session whose row menu is open (loaded on
	 *  demand; a snapshot session has none). */
	const [sessionDirs, setSessionDirs] = useState<SessionDirectoryInfo[] | null>(null);
	// Stable row callback: session rows are memoized, so an inline arrow at each
	// call site would defeat the memo on every sidebar render (5s status poll,
	// streaming updates, pinned/tag edits) and re-render the whole list.
	const openSessionCtx = useCallback((id: string, x: number, y: number): void => {
		setSessionCtx({ id, x, y });
	}, []);
	// AI rename in flight (row menu item disables while its own run is
	// pending -- show a spinner; disabled-with-same-label
	// is the ContextMenu vocabulary for busy here).
	const [retitlingId, setRetitlingId] = useState<string | null>(null);
	// Row display title for the export filename/header: node label wins,
	// then the entry label, then the raw id.
	const sessionNodeOf = (id: string): SessionListNode | null => {
		const walk = (ns: SessionListNode[]): SessionListNode | null => {
			for (const n of ns) {
				if (n.entry.id === id) return n;
				const child = walk(n.children ?? []);
				if (child) return child;
			}
			return null;
		};
		return walk(nodes);
	};
	const sessionLabelOf = (id: string): string => {
		const node = sessionNodeOf(id);
		return node?.label ?? node?.entry.label ?? id;
	};
	const [groupCtx, setGroupCtx] = useState<{
		index: number;
		x: number;
		y: number;
	} | null>(null);
	const [projectCtx, setProjectCtx] = useState<{
		path: string;
		x: number;
		y: number;
	} | null>(null);
	const [remoteSessionCtx, setRemoteSessionCtx] = useState<{
		hostId: string;
		hostLabel: string;
		id: string;
		label: string;
		x: number;
		y: number;
	} | null>(null);
	// Paused sessions (per-session freeze) — rendered as a pause chip on rows.
	const pausedIds = useMemo(
		() => new Set([...sessionMeta.entries()].filter(([, meta]) => meta.paused === true).map(([id]) => id)),
		[sessionMeta],
	);
	// Live sessions with a running agent turn (kimi 进行中 parity) — a
	// pulsing accent dot on the row, fed by the app's session.list poll.
	const workingIds = useMemo(
		() =>
			new Set(
				[...sessionMeta.entries()]
					.filter(([, meta]) => meta.working === true && meta.paused !== true)
					.map(([id]) => id),
			),
		[sessionMeta],
	);
	// 欠用户东西的会话：待审批 / 待回答 / 待回复。判据是 presence 的两个计数
	// ——daemon 已经把它们算成 phase 了(GUI 侧不再自己推)。行标记与悬浮卡
	// 是否去拉明细都读这一个集合。
	const needsYouIds = useMemo(
		() =>
			new Set(
				[...sessionMeta.entries()]
					.filter(
						([, meta]) => (meta.presence?.pendingApprovals ?? 0) + (meta.presence?.pendingQuestions ?? 0) > 0,
					)
					.map(([id]) => id),
			),
		[sessionMeta],
	);

	const deleteArchived = useCallback(
		async (id: string): Promise<void> => {
			// Confirm lives in deleteSession (settings toggle); real cleanup
			// (journal + index) happens daemon-side — only drop the archive
			// row when the RPC confirmed the data is gone.
			const ok = await onDeleteArchived(id);
			if (ok) {
				unarchiveSession(id);
			}
		},
		[onDeleteArchived, unarchiveSession],
	);
	useEffect(() => {
		localStorage.setItem("musepi-gui-groups", JSON.stringify(groups));
	}, [groups]);
	// Import-created groups (ImportSessionsSetup merges into the same store
	// and dispatches this) — the storage event is same-document-deaf, so a
	// custom event re-reads them live.
	useEffect(() => {
		const onExternal = (): void => {
			try {
				const raw = localStorage.getItem("musepi-gui-groups");
				setGroups(
					raw
						? (JSON.parse(raw) as {
								name: string;
								sessions: string[];
								color?: string;
							}[])
						: [],
				);
			} catch {
				// ignore malformed storage
			}
		};
		window.addEventListener("musepi-gui-groups-changed", onExternal);
		return () => window.removeEventListener("musepi-gui-groups-changed", onExternal);
	}, []);
	useEffect(() => {
		try {
			localStorage.setItem("musepi-gui-projects-collapsed", JSON.stringify(collapsedProjects));
		} catch {
			// storage unavailable
		}
	}, [collapsedProjects]);
	useEffect(() => {
		try {
			localStorage.setItem("musepi-gui-projects-order", JSON.stringify(projectOrder));
		} catch {
			// storage unavailable
		}
	}, [projectOrder]);
	// Session cwds are the daemon's implicit-project backfill input, so a new
	// workspace must re-run `workspace.list` — that is how a folder picked in
	// the header (or a session created elsewhere) reaches this tab. Remote
	// mirrors (~/.musepi/remote/…) stay out; they belong to 远程连接.
	const sessionCwdKey = useMemo(() => {
		const cwds = new Set<string>();
		for (const [, meta] of sessionMeta) {
			if (meta.cwd && !/(^|[\\/])\.musepi[\\/]remote[\\/]/.test(meta.cwd)) cwds.add(meta.cwd);
		}
		return [...cwds].sort().join("\n");
	}, [sessionMeta]);
	// Registry load: import the pre-registry localStorage list once, then read
	// `workspace.list` and mirror the roots back for surfaces that still read
	// the legacy key (HeroComposer, PR board, scheduled tasks).
	useEffect(() => {
		if (!rpc) {
			setProjects([]);
			return;
		}
		let cancelled = false;
		void (async () => {
			try {
				const migration = await migrateLegacyProjects(rpc);
				if (cancelled) return;
				if (!migration.migrated && migration.imported.length === 0 && migration.failed.length > 0) {
					pushActionToast({ kind: "error", message: t("settings.projectMigrationFailed") });
				}
				const rows = await listProjects(rpc);
				if (cancelled) return;
				// Remote-session mirrors (~/.musepi/remote/…) belong to 远程连接,
				// not the local workspace list: keep them out of the implicit
				// blocks the daemon backfills from every session cwd.
				const visible = visibleSidebarProjects(rows);
				setProjects(visible);
				setProjectsError(null);
				mirrorProjects(localStorage, visible);
				onProjectsLoaded?.(visible, rpc);
			} catch (error) {
				if (cancelled) return;
				setProjectsError(error instanceof Error ? error.message : String(error));
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [rpc, projectsRevision, sessionCwdKey]);
	// Folders the app picks (添加项目 menu, ⌘O, welcome composer) create the
	// registry row themselves and announce it — re-read instead of patching a
	// local copy, so the daemon stays the only list.
	useEffect(() => {
		const onProjectsChanged = (): void => reloadProjects();
		window.addEventListener("musepi-gui-projects-changed", onProjectsChanged);
		window.addEventListener("musepi-gui-project-added", onProjectsChanged);
		return () => {
			window.removeEventListener("musepi-gui-projects-changed", onProjectsChanged);
			window.removeEventListener("musepi-gui-project-added", onProjectsChanged);
		};
	}, [reloadProjects]);
	// Implicit rows are backfilled from session cwds, so deleted temp/test
	// workspaces (Temp\daemon-viewkey-*) would linger forever. Sweep only
	// implicit rows (a managed row was added deliberately and may be a
	// temporarily unavailable mount); the daemon tombstones the root, so the
	// removed row does not come back on the next load.
	useEffect(() => {
		if (!rpc) return;
		const gone = projects.filter(project => project.kind === "implicit");
		if (gone.length === 0) return;
		let cancelled = false;
		void Promise.all(
			gone.map(p => rpc.request<{ exists?: boolean }>("fs.stat", { path: p.root }).catch(() => null)),
		).then(results => {
			if (cancelled) return;
			const missing = gone.filter((_, index) => results[index]?.exists === false);
			if (missing.length === 0) return;
			void Promise.allSettled(missing.map(project => deleteProject(rpc, project.id))).then(() => {
				if (!cancelled) reloadProjects();
			});
		});
		return () => {
			cancelled = true;
		};
	}, [rpc, projects, reloadProjects]);
	// Root choices in the session row menu need the live session's working
	// directories; load them when the menu opens and drop them on close.
	useEffect(() => {
		const sessionId = sessionCtx?.id;
		setSessionDirs(null);
		if (!rpc || !sessionId) return;
		let cancelled = false;
		void listSessionDirectories(rpc, sessionId)
			.then(rows => {
				if (!cancelled) setSessionDirs(rows);
			})
			.catch(() => {
				// A snapshot session is not live: no additional roots to offer.
			});
		return () => {
			cancelled = true;
		};
	}, [rpc, sessionCtx?.id]);
	// The header's session ⋯ menu (and the task center) can archive sessions —
	// useArchivedSessions subscribes to the shared store, so this component's
	// copy follows every writer without a reload.
	const visibleNodes = nodes.filter(n => !archivedIds.has(n.entry.id));
	// Session search: the tree is filtered by
	// label + cwd through the shared filterSessionTree, which also reports how
	// many sessions the query kept — the box's count and the filtered list come
	// from the same pass and so can never disagree.
	const [sessionQuery, setSessionQuery] = useState("");
	const [searchOpen, setSearchOpen] = useState(false);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const { nodes: searchedNodes, matched: searchMatchCount } = useMemo(
		() =>
			filterSessionTree(
				visibleNodes,
				sessionQuery,
				n => `${n.label ?? n.entry.label ?? ""} ${sessionMeta.get(n.entry.id)?.cwd ?? ""}`,
			),
		[visibleNodes, sessionQuery, sessionMeta],
	);
	const searchActive = sessionQuery.trim().length > 0;
	const pinnedNodes = searchedNodes.filter(n => pinned.includes(n.entry.id));
	// Closing the box clears the query with it: a filtered list must never
	// outlive the control that explains it.
	const closeSearch = useCallback((): void => {
		setSearchOpen(false);
		setSessionQuery("");
	}, []);
	const handleSearchOpenChange = useCallback(
		(next: boolean): void => {
			if (next) setSearchOpen(true);
			else closeSearch();
		},
		[closeSearch],
	);
	// Sidebar-search accelerator: ⌘⇧F (Ctrl+Shift+F elsewhere). Plain ⌘F
	// belongs to the in-chat find bar (find-in-chat in the shortcut
	// registry) — the two entry points never fight; ⌘K remains
	// the app command palette; a collapsed pane leaves the keys alone.
	useEffect(() => {
		if (collapsed) return;
		const onKey = (event: KeyboardEvent): void => {
			if (!(event.metaKey || event.ctrlKey) || event.altKey || !event.shiftKey) return;
			if (event.key.toLowerCase() !== "f") return;
			event.preventDefault();
			setSearchOpen(true);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [collapsed]);
	// Scheduled-task sessions get their own section (例行任务) instead of
	// cluttering the regular session flow. Pinned wins (pinned section
	// owns them while pinned).
	const cronNodes = searchedNodes.filter(n => n.entry.source === "cron" && !pinned.includes(n.entry.id));
	const regularNodes = searchedNodes.filter(n => n.entry.source !== "cron" && !pinned.includes(n.entry.id));
	/** Shared 例行任务 section block (used by groups + projects tabs). */
	const cronSection = (
		<div className="mb-1.5">
			<div className="gui-group-label flex items-center gap-1 px-2 pb-1 pt-2.5">
				<Icon name="calendar-schedule" className="h-3.5 w-3.5" />
				{t("settings.scheduledTasks")}
			</div>
			<SessionList
				nodes={cronNodes}
				selectedId={selectedId}
				onSelect={onSelect}
				onContextMenu={openSessionCtx}
				pausedIds={pausedIds}
				workingIds={workingIds}
				needsYouIds={needsYouIds}
				statuses={statuses}
				emojis={sessionEmoji}
				onRenameSession={onRenameSession}
				searchQuery={sessionQuery}
				retitlingId={retitlingId}
			/>
		</div>
	);
	const projectRoots = useMemo(() => projects.map(project => project.root), [projects]);
	const projectOf = useCallback(
		(root: string): WorkspaceProject | undefined => projects.find(project => project.root === root),
		[projects],
	);
	/** Run one registry mutation, then re-read `workspace.list`. */
	const runProjectMutation = useCallback(
		async (action: () => Promise<unknown>, message: string): Promise<void> => {
			try {
				await action();
				reloadProjects();
			} catch (error) {
				const detail = error instanceof Error && error.message ? `: ${error.message}` : "";
				pushActionToast({ kind: "error", message: `${message}${detail}` });
			}
		},
		[reloadProjects],
	);
	const toggleProject = (path: string): void => {
		setCollapsedProjects(prev => (prev.includes(path) ? prev.filter(p => p !== path) : [...prev, path]));
	};
	const removeProject = (root: string): void => {
		const project = projectOf(root);
		if (!rpc || !project) return;
		// Disambiguated too (issue #15) — "remove demo?" is ambiguous when two
		// different folders are both called demo.
		void confirm(`${t("general.removeProject")} ${projectLabel(root, projectRoots)}?`, t("general.remove"), {
			destructive: true,
		}).then(ok => {
			if (!ok) return;
			void runProjectMutation(() => deleteProject(rpc, project.id), t("settings.projectDeleteFailed")).then(() => {
				setCollapsedProjects(prev => prev.filter(p => p !== root));
				setProjectOrder(prev => prev.filter(p => p !== root));
			});
		});
	};
	const promoteProject = (root: string): void => {
		const project = projectOf(root);
		if (!rpc || !project) return;
		void createProject(rpc, project.root, project.name)
			.then(result => {
				reloadProjects();
				// Promotion is a claim to manage the project; open the editor so
				// the next action (naming/source folders) is one click away.
				setProjectDialog({
					mode: "edit",
					target: {
						id: result.workspace.id,
						root: result.workspace.root,
						name: result.workspace.name,
						additionalDirs: result.workspace.additionalDirs,
					},
				});
			})
			.catch(error => {
				const detail = error instanceof Error && error.message ? `: ${error.message}` : "";
				pushActionToast({ kind: "error", message: `${t("settings.projectPromoteFailed")}${detail}` });
			});
	};
	// One modal owns every project mutation (name + source folders). The
	// daemon row stays the authority: the dialog is seeded from the loaded
	// list, and a successful save re-reads it.
	const [projectDialog, setProjectDialog] = useState<{
		mode: "create" | "edit";
		target: ProjectDialogTarget;
	} | null>(null);
	const openProjectEditor = (root: string): void => {
		const project = projectOf(root);
		if (!project) return;
		setProjectDialog({
			mode: "edit",
			target: {
				id: project.id,
				root: project.root,
				name: project.name,
				additionalDirs: project.additionalDirs,
			},
		});
	};
	const applyProjectResult = useCallback(
		(result: WorkspaceMutationResult): void => {
			const previousRoot = projectDialog?.target.root;
			const workspace = result.workspace;
			// Collapse/order state is keyed by root; move it with a primary swap
			// so the block keeps its place instead of reopening elsewhere.
			if (previousRoot && !directoriesEqual(previousRoot, workspace.root)) {
				const remap = (root: string): string => (directoriesEqual(root, previousRoot) ? workspace.root : root);
				setCollapsedProjects(prev => prev.map(remap));
				setProjectOrder(prev => prev.map(remap));
			}
			reloadProjects();
		},
		[projectDialog?.target.root, reloadProjects],
	);
	// ── Session working directories (live session header) ──────────────
	// The file pane offers these roots; the daemon validates and reports an
	// already-present directory through `duplicate` instead of failing.
	const addWorkingDirectory = async (sessionId: string, remember = false): Promise<void> => {
		if (!rpc) return;
		const directory = (await pickDirectory())?.trim();
		if (!directory) return;
		try {
			const result = await addSessionDirectory(rpc, sessionId, directory);
			setSessionDirs(result.directories);
			if (result.duplicate) {
				pushActionToast({
					kind: "error",
					message: t("settings.directoryDuplicate", { path: result.duplicate.directory }),
				});
				return;
			}
			pushActionToast({
				kind: "success",
				message: t("settings.directoryAdded", { path: result.directory ?? directory }),
			});
			if (!remember) return;
			const cwd = sessionMeta.get(sessionId)?.cwd;
			if (!cwd || isRemoteMirrorCwd(cwd)) return;
			const project = projectOf(cwd);
			try {
				if (project?.kind === "managed") {
					const next = [...project.additionalDirs];
					if (!next.some(existing => directoriesEqual(existing, directory))) next.push(directory);
					await updateProject(rpc, project.id, { additionalDirs: next });
				} else {
					// Implicit row (session-history backfill): creating the project
					// promotes it and seeds the directory in one call.
					await createProject(rpc, cwd, project?.name ?? pathBaseName(cwd), [directory]);
				}
				reloadProjects();
				pushActionToast({
					kind: "success",
					message: t("settings.directoryRemembered", { path: directory }),
				});
			} catch (rememberError) {
				const detail = rememberError instanceof Error && rememberError.message ? `: ${rememberError.message}` : "";
				pushActionToast({ kind: "error", message: `${t("settings.rememberDirectoryFailed")}${detail}` });
			}
		} catch (error) {
			const detail = error instanceof Error && error.message ? `: ${error.message}` : "";
			pushActionToast({ kind: "error", message: `${t("settings.addDirectoryFailed")}${detail}` });
		}
	};
	const removeWorkingDirectory = async (sessionId: string, directory: string): Promise<void> => {
		if (!rpc) return;
		try {
			setSessionDirs(await removeSessionDirectory(rpc, sessionId, directory));
			pushActionToast({
				kind: "success",
				message: t("settings.directoryRemoved", { path: directory }),
			});
		} catch (error) {
			const detail = error instanceof Error && error.message ? `: ${error.message}` : "";
			pushActionToast({ kind: "error", message: `${t("settings.removeDirectoryFailed")}${detail}` });
		}
	};
	// Collapse/expand every project at once (tab-row quick toggle).
	const collapseAllProjects = (collapse: boolean): void => {
		setCollapsedProjects(collapse ? [...projectRoots] : []);
	};
	// Icon direction for the same button: any collapsed subtree/block means
	// the next click expands, so the glyph shows the action, not a fixed shape.
	const subtreesCollapsed = useHasCollapsedSubtrees();
	const anyCollapsed =
		tab === "groups" ? groupsAll === true || subtreesCollapsed : collapsedProjects.length > 0 || subtreesCollapsed;
	const renameGroup = (index: number): void => {
		// Inline edit inside the group block (no prompt dialog).
		setGroupCtx(null);
		setGroupEditIdx(index);
	};
	const createGroup = (): void => {
		setTab("groups");
		setGroups(groups => [
			...groups,
			{
				name: t("settings.newGroup"),
				sessions: [],
				color: GROUP_COLORS[Math.floor(Math.random() * GROUP_COLORS.length)],
			},
		]);
	};
	const prefetchFromPointerTarget = (target: EventTarget | null, intent: "hover" | "press"): void => {
		// Advisor transcripts are read-only mirrors — warming them is pointless
		// and must never activate them (their rows would refresh on dispose).
		if (target instanceof HTMLElement && target.closest("[data-advisor]")) return;
		const id =
			target instanceof HTMLElement
				? target.closest<HTMLElement>("[data-session-id]")?.dataset.sessionId
				: undefined;
		if (id) onPrefetchSession?.(id, intent);
	};
	// Capsule form: the folded panel keeps its place at icon scale (new,
	// search, then one letter button per session) instead of vanishing — the
	// fold toggle above the seat expands it back, and names ride titles.
	if (collapsed) {
		const flat: Array<{ id: string; label: string }> = [];
		const walkCapsule = (ns: SessionListNode[]): void => {
			for (const node of ns) {
				if (node.entry.type === "session") {
					flat.push({ id: node.entry.id, label: node.label ?? node.entry.label ?? node.entry.id });
				}
				walkCapsule(node.children ?? []);
			}
		};
		walkCapsule(nodes);
		return (
			<aside
				className="gui-pane-side gui-pane-side--immersive gui-pane-side--collapsed flex h-full flex-shrink-0 flex-col overflow-hidden"
				style={{ width: "var(--gui-side-capsule-w)" }}
				aria-label={t("general.sessions")}
			>
				<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
				<div className="gui-side-capsule" ref={capsuleThumb.setRoot} onScroll={capsuleThumb.onScroll}>
					<span className="gui-slide-thumb" ref={capsuleThumb.thumbRef} aria-hidden="true" />
					<span className="gui-sidebar-toggle-seat" aria-hidden="true" />
					<button
						type="button"
						className="gui-side-capsule-btn"
						title={t("general.newSession")}
						aria-label={t("general.newSession")}
						onClick={() => onNewSession()}
					>
						<Icon name="add" className="h-4 w-4" />
					</button>
					<button
						type="button"
						className="gui-side-capsule-btn"
						title={t("settings.search")}
						aria-label={t("settings.search")}
						onClick={() => onOpenSearch()}
					>
						<Icon name="search" className="h-4 w-4" />
					</button>
					<span className="gui-side-capsule-sep" aria-hidden="true" />
					{flat.slice(0, 24).map(session => (
						<button
							key={session.id}
							type="button"
							className={`gui-side-capsule-btn${session.id === selectedId || visibleSessionIds?.has(session.id) ? " gui-side-capsule-btn--active" : ""}`}
							title={session.label}
							aria-label={session.label}
							data-session-id={session.id}
							data-thumb-active={session.id === selectedId ? "" : undefined}
							onClick={() => onSelect(session.id)}
						>
							{[...session.label][0]?.toUpperCase() ?? "?"}
						</button>
					))}
				</div>
			</aside>
		);
	}
	return (
		<SplitVisibleSessionsContext.Provider value={visibleSessionIds ?? null}>
			<SplitGroupHoverContext.Provider value={splitGroupHoverValue}>
				<aside
					className="gui-pane-side gui-pane-side--immersive flex h-full flex-shrink-0 flex-col overflow-hidden"
					style={{ width: width ?? 256 }}
					onPointerOver={e => prefetchFromPointerTarget(e.target, "hover")}
					onPointerDown={e => prefetchFromPointerTarget(e.target, "press")}
					onFocus={e => prefetchFromPointerTarget(e.target, "hover")}
				>
					<div className="flex h-full min-h-0 w-full flex-col">
						{/* Traffic-light clearance (macOS overlay title bar, y=14). */}
						<div className="gui-pane-drag flex h-9 flex-shrink-0 items-center justify-end pr-2" />
						<div className="gui-sidebar-header">
							<span className="gui-sidebar-toggle-seat" aria-hidden="true" />
							<span className="gui-sidebar-title">{t("general.sessions")}</span>
							<div className="gui-sidebar-new">
								<button type="button" className="gui-sidebar-new-main" onClick={() => onNewSession()}>
									<Icon name="add" className="h-3.5 w-3.5" />
									{t("general.newSession")}
								</button>
								<button
									type="button"
									ref={newMenuAnchorRef}
									className="gui-sidebar-new-more"
									aria-label={t("general.newSession")}
									aria-expanded={newMenuOpen}
									onClick={() => setNewMenuOpen(open => !open)}
								>
									<Icon name="arrow-down-s" className="h-3 w-3" />
								</button>
							</div>
							<MenuPopup
								open={newMenuOpen}
								className="gui-sidebar-new-menu"
								anchor={newMenuAnchorRef.current}
								align="right"
								onOpenChange={setNewMenuOpen}
							>
								<button
									type="button"
									className="gui-view-opt"
									onClick={() => {
										setNewMenuOpen(false);
										onNewSession();
									}}
								>
									<Icon name="add-circle" className="h-3.5 w-3.5" />
									{t("general.newSession")}
								</button>
								<button
									type="button"
									className="gui-view-opt"
									onClick={() => {
										setNewMenuOpen(false);
										createGroup();
									}}
								>
									<Icon name="folder" className="h-3.5 w-3.5" />
									{t("settings.newGroup")}
								</button>
								<div className="gui-sidebar-new-memory">
									<MemoryModeOptions
										value="persistent"
										modes={["incognito", "temporary"]}
										onChange={mode => {
											setNewMenuOpen(false);
											onNewSession(mode);
										}}
									/>
								</div>
								<div className="my-1 border-t border-[var(--color-border)] opacity-60" />
								{onAddProject && (
									<button
										type="button"
										className="gui-view-opt"
										onClick={() => {
											setNewMenuOpen(false);
											onAddProject();
										}}
									>
										<Icon name="folder-add" className="h-3.5 w-3.5" />
										{t("settings.addProject")}
									</button>
								)}
								<button
									type="button"
									className="gui-view-opt"
									onClick={() => {
										setNewMenuOpen(false);
										onOpenConnect();
									}}
								>
									<Icon name="server" className="h-3.5 w-3.5" />
									{t("settings.remoteConnection")}
								</button>
								{onImportSessions && (
									<button
										type="button"
										className="gui-view-opt"
										onClick={() => {
											setNewMenuOpen(false);
											onImportSessions();
										}}
									>
										<Icon name="download" className="h-3.5 w-3.5" />
										{t("settings.importSessions")}
									</button>
								)}
							</MenuPopup>
						</div>
						{/* Group / project tabs: the shared Segmented control (sliding
						 * thumb, hover preview, drag, arrows) — the bespoke capsule
						 * this replaced carried its own measured thumb plus a hidden
						 * width copy; only the icon-only decision still needs the
						 * measurement, which the hidden copy below still reports.
						 * No ⌘K search row here anymore: the header capsule owns
						 * global search, the cluster's magnifier owns session search.
						 * mx-5 keeps the switch flush with the header row's content
						 * above, and ml-auto on the cluster mirrors the shortcut
						 * symbols' right edge — both scale with pane width. */}
						<div className="gui-tabstrip relative mx-5 mt-3 flex items-center gap-1">
							<button
								ref={viewMenuAnchorRef}
								type="button"
								className={`gui-view-trigger${viewMenu ? " gui-view-trigger--open" : ""}`}
								title={t("settings.viewSort")}
								aria-label={t("settings.viewSort")}
								aria-expanded={viewMenu}
								onClick={() => setViewMenu(v => !v)}
							>
								<Icon
									name={
										projView === "status"
											? "pulse"
											: projView === "project"
												? "folder"
												: projView === "groups"
													? "stack"
													: projView === "timeline"
														? "history"
														: "list-unordered"
									}
									className="h-3.5 w-3.5 shrink-0"
								/>
								<span className="truncate">
									{projView === "status"
										? t("settings.byStatus")
										: projView === "project"
											? t("settings.byProject")
											: projView === "groups"
												? t("settings.groups")
												: projView === "timeline"
													? t("settings.timeline")
													: t("settings.noGrouping")}
								</span>
								<Icon name="arrow-down-s" className="h-3.5 w-3.5 shrink-0 opacity-60" />
							</button>
							{/* Right cluster: compact tools flush to the right edge. */}
							<div className="ml-auto flex flex-shrink-0 items-center gap-0.5">
								{projView === "groups" && (
									<button
										type="button"
										className="gui-tab-action"
										title={t("settings.newGroup")}
										aria-label={t("settings.newGroup")}
										onClick={createGroup}
									>
										<Icon name="add-circle" className="h-3.5 w-3.5" />
									</button>
								)}
								<button
									type="button"
									className="gui-tab-action"
									data-search-toggle="true"
									title={`${t("settings.searchSessions")} (${shortcutLabel("⌘⇧F")})`}
									aria-label={t("settings.searchSessions")}
									aria-expanded={searchOpen}
									onClick={() => {
										if (searchOpen) closeSearch();
										else setSearchOpen(true);
									}}
								>
									<MorphIcon
										icon={searchOpen ? XIconData : SearchIconData}
										size={14}
										spring="snappy"
										reducedMotion="user"
										className="h-3.5 w-3.5"
									/>
								</button>
								<button
									type="button"
									className="gui-tab-action"
									title={t("general.expandCollapseAll")}
									aria-label={t("general.expandCollapseAll")}
									onClick={() => {
										const collapse =
											tab === "groups"
												? groupsAll === null
													? !hasCollapsedSubtrees()
													: groupsAll === true
												: collapsedProjects.length === 0 && !hasCollapsedSubtrees();
										if (tab === "groups") setGroupsAll(!collapse);
										else collapseAllProjects(collapse);
										setAllSubtreesCollapsed(collapse);
									}}
								>
									<MorphIcon
										icon={anyCollapsed ? ChevronsUpDownIconData : ChevronsDownUpIconData}
										size={14}
										spring="snappy"
										reducedMotion="user"
										className="h-3.5 w-3.5"
									/>
								</button>
							</div>
						</div>
						{/* Unified view/sort menu across all 5 grouping modes. */}
						<MenuPopup
							open={viewMenu}
							className="gui-view-menu"
							portal
							anchor={viewMenuAnchorRef.current}
							align="left"
							onOpenChange={setViewMenu}
						>
							<div className="px-2 py-1 text-[13px] font-semibold uppercase tracking-wider text-[var(--color-text-faint)]">
								{t("settings.view")}
							</div>
							<button
								type="button"
								className={`gui-view-opt${projView === "status" ? " gui-view-opt--active" : ""}`}
								onClick={() => {
									updateProjView("status");
									setViewMenu(false);
								}}
							>
								<Icon name="pulse" className="h-3.5 w-3.5" />
								<span>{t("settings.byStatus")}</span>
								{projView === "status" && <Icon name="check" className="h-3 w-3 ml-auto" />}
							</button>
							<button
								type="button"
								className={`gui-view-opt${projView === "project" ? " gui-view-opt--active" : ""}`}
								onClick={() => {
									updateProjView("project");
									setViewMenu(false);
								}}
							>
								<Icon name="folder" className="h-3.5 w-3.5" />
								<span>{t("settings.byProject")}</span>
								{projView === "project" && <Icon name="check" className="h-3 w-3 ml-auto" />}
							</button>
							<button
								type="button"
								className={`gui-view-opt${projView === "groups" ? " gui-view-opt--active" : ""}`}
								onClick={() => {
									updateProjView("groups");
									setViewMenu(false);
								}}
							>
								<Icon name="stack" className="h-3.5 w-3.5" />
								<span>{t("settings.groups")}</span>
								{projView === "groups" && <Icon name="check" className="h-3 w-3 ml-auto" />}
							</button>
							<button
								type="button"
								className={`gui-view-opt${projView === "timeline" ? " gui-view-opt--active" : ""}`}
								onClick={() => {
									updateProjView("timeline");
									setViewMenu(false);
								}}
							>
								<Icon name="history" className="h-3.5 w-3.5" />
								<span>{t("settings.timeline")}</span>
								{projView === "timeline" && <Icon name="check" className="h-3 w-3 ml-auto" />}
							</button>
							<button
								type="button"
								className={`gui-view-opt${projView === "none" ? " gui-view-opt--active" : ""}`}
								onClick={() => {
									updateProjView("none");
									setViewMenu(false);
								}}
							>
								<Icon name="list-unordered" className="h-3.5 w-3.5" />
								<span>{t("settings.noGrouping")}</span>
								{projView === "none" && <Icon name="check" className="h-3 w-3 ml-auto" />}
							</button>
							<div className="mt-1 px-2 py-1 text-[13px] font-semibold uppercase tracking-wider text-[var(--color-text-faint)]">
								{t("settings.sortBy")}
							</div>
							<button
								type="button"
								className={`gui-view-opt${projSort === "updated" ? " gui-view-opt--active" : ""}`}
								onClick={() => {
									setProjSort("updated");
									setViewMenu(false);
								}}
							>
								<Icon name="chat-1" className="h-3.5 w-3.5" />
								<span>{t("settings.updatedTime")}</span>
								{projSort === "updated" && <Icon name="check" className="h-3 w-3 ml-auto" />}
							</button>
							<button
								type="button"
								className={`gui-view-opt${projSort === "created" ? " gui-view-opt--active" : ""}`}
								onClick={() => {
									setProjSort("created");
									setViewMenu(false);
								}}
							>
								<Icon name="history" className="h-3.5 w-3.5" />
								<span>{t("settings.createdTime")}</span>
								{projSort === "created" && <Icon name="check" className="h-3 w-3 ml-auto" />}
							</button>
							<div className="my-1 border-t border-[var(--color-border)] opacity-60" />
							<div className="gui-view-opt--switch">
								<span className="gui-view-opt--switch-label">
									<Icon name="folder-3" className="h-3.5 w-3.5" />
									<span>{t("settings.showSubtitle")}</span>
								</span>
								<Switch
									size="sm"
									checked={showSubtitle}
									ariaLabel={t("settings.showSubtitle")}
									onChange={() => toggleShowSubtitle()}
								/>
							</div>
							<div className="gui-view-opt--switch">
								<span className="gui-view-opt--switch-label">
									<Icon name="archive" className="h-3.5 w-3.5" />
									<span>{t("settings.archivedOnly")}</span>
								</span>
								<Switch
									size="sm"
									checked={archivedView}
									ariaLabel={t("settings.archivedOnly")}
									onChange={next => {
										setArchivedView(next);
										setViewMenu(false);
									}}
								/>
							</div>
						</MenuPopup>
						{/* Sessions list — custom groups in groups tab; project/timeline in
						 * projects; archived sessions in the archive view. */}
						<div className="gui-sessions-tab mt-2 flex min-h-0 flex-1 flex-col overflow-hidden">
							<SessionSearchBar
								open={searchOpen}
								query={sessionQuery}
								matchCount={searchMatchCount}
								inputRef={searchInputRef}
								onQueryChange={setSessionQuery}
								onOpenChange={handleSearchOpenChange}
							/>
							{archivedView && (
								<div className="gui-archived-banner">
									<span className="gui-archived-banner-label">
										<Icon name="archive" className="h-3.5 w-3.5 shrink-0" />
										<span>{t("settings.archivedOnly")}</span>
									</span>
									<button
										type="button"
										className="gui-archived-banner-back"
										onClick={() => setArchivedView(false)}
									>
										{t("settings.back")}
									</button>
								</div>
							)}
							{/* AI rename runs a model pass (seconds, up to the RPC cap). The
							 *  target row shows its own spinner; this strip stays as the
							 *  announced status (aria-live) and keeps the run visible when
							 *  that row is scrolled out of view or inside a closed group. */}
							{retitlingId !== null && (
								<div
									className="gui-group-label flex items-center gap-1.5 px-3 pb-1 pt-1 text-[var(--color-accent)]"
									role="status"
									aria-live="polite"
								>
									<Icon name="loader-4" className="h-3.5 w-3.5 flex-shrink-0 animate-spin" />
									<span className="min-w-0 truncate">
										{t("general.aiRenamingFor", { name: sessionLabelOf(retitlingId) })}
									</span>
								</div>
							)}
							{/* A flex column wrapper: the scroller's `flex-1` only bounds its
							 *  height when its parent is a flex container. As a plain block the
							 *  list grew to its content height and the pane's overflow-hidden
							 *  clipped the tail — the list could not scroll at all. */}
							<div className="gui-scroll-frame flex min-h-0 flex-1 flex-col">
								<div
									ref={el => {
										sessionListRef.current = el;
										sessionThumb.setRoot(el);
									}}
									/* Keyed by view so a groups↔projects (or archive) switch
									 * remounts the pane with the fade-in — the swap reads as a
									 * transition instead of an instant content replacement. */
									key={archivedView ? "archived" : tab}
									className="gui-sessions-list gui-tab-pane-in min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-1.5 pb-2"
									data-top-scroll="false"
									data-bottom-scroll="false"
									aria-busy={retitlingId !== null || undefined}
									onScroll={sessionThumb.onScroll}
								>
									<span className="gui-slide-thumb" ref={sessionThumb.thumbRef} aria-hidden="true" />
									{archivedView ? (
										archived.length === 0 ? (
											<p className="px-2 py-4 text-[13px] text-[var(--color-text-faint)]">
												{t("transcript.noArchivedSessions")}
											</p>
										) : (
											archived.map(a => {
												const node = nodes.find(n => n.entry.id === a.sessionId);
												return (
													<div key={a.sessionId} className="gui-archive-row">
														<div className="min-w-0 flex-1">
															<div className="truncate text-[13px]">
																{node?.entry.label ?? t("transcript.untitledSession")}
															</div>
															<div className="flex items-center gap-1 text-[13px] text-[var(--color-text-faint)]">
																<Icon name="folder-3" className="h-3 w-3 flex-shrink-0" />
																<span className="min-w-0 flex-1 truncate" title={a.cwd || undefined}>
																	{a.cwd
																		? (archivedLabels.get(a.cwd) ?? pathBaseName(a.cwd))
																		: t("transcript.noFolder")}
																</span>
																<span className="flex-shrink-0">
																	{new Date(a.archivedAt).toLocaleString()}
																</span>
															</div>
														</div>
														<button
															type="button"
															className="gui-archive-act"
															title={t("settings.unarchive")}
															aria-label={t("settings.unarchive")}
															onClick={() => unarchiveSession(a.sessionId)}
														>
															<Icon name="restart" className="h-3.5 w-3.5" />
														</button>
														<button
															type="button"
															className="gui-archive-act gui-archive-act--danger"
															title={t("settings.delete")}
															aria-label={t("settings.delete")}
															onClick={() => void deleteArchived(a.sessionId)}
														>
															<Icon name="delete-bin" className="h-3.5 w-3.5" />
														</button>
													</div>
												);
											})
										)
									) : searchActive && searchMatchCount === 0 ? null : tab === "projects" ? (
										<>
											{/* Show the inline add-project/remote trigger only in
											 * project grouping; other views keep it in the 新建对话 menu. */}
											{projView === "project" && (
												<div className="relative">
													<button
														type="button"
														className="gui-connect-add"
														ref={projMenuAnchorRef}
														onClick={() => setProjMenu(v => !v)}
													>
														<Icon name="add-circle" className="h-4 w-4" />
														<span>{t("settings.addProjectRemote")}</span>
													</button>
													<MenuPopup
														open={projMenu}
														className="gui-add-project-menu"
														anchor={projMenuAnchorRef.current}
														onOpenChange={setProjMenu}
													>
														<button
															type="button"
															className="gui-view-opt"
															onClick={() => {
																setProjMenu(false);
																onAddProject?.();
															}}
														>
															<Icon name="folder-add" className="h-3.5 w-3.5" />
															<span>{t("settings.addProject")}</span>
														</button>
														<button
															type="button"
															className="gui-view-opt"
															onClick={() => {
																setProjMenu(false);
																onOpenConnect();
															}}
														>
															<Icon name="server" className="h-3.5 w-3.5" />
															<span>{t("settings.remoteConnection")}</span>
														</button>
														<button
															type="button"
															className="gui-view-opt"
															onClick={() => {
																setProjMenu(false);
																onImportSessions?.();
															}}
														>
															<Icon name="download" className="h-3.5 w-3.5" />
															<span>{t("settings.importSessions")}</span>
														</button>
													</MenuPopup>
												</div>
											)}
											{projectsError && (
												<p className="gui-error mx-2" role="alert">
													{projectsError}
												</p>
											)}
											<div key={projView} className="gui-session-view-pane">
												{projView === "status" || projView === "none"
													? (() => {
															const projectNames = new Map<string, string>();
															for (const p of orderedProjects) projectNames.set(p.root, p.name);
															const subtitles = showSubtitle
																? new Map(
																		[...pinnedNodes, ...regularNodes].flatMap(n => {
																			const cwd = sessionMeta.get(n.entry.id)?.cwd;
																			if (!cwd) return [];
																			return [
																				[
																					n.entry.id,
																					projectNames.get(cwd) ?? pathBaseName(cwd),
																				] as const,
																			];
																		}),
																	)
																: undefined;
															if (projView === "none") {
																return (
																	<>
																		{pinnedNodes.length > 0 && (
																			<div className="mb-1.5">
																				<div className="gui-group-label px-2 pb-1 pt-2.5">
																					{t("settings.pinned")}
																				</div>
																				<SessionList
																					nodes={pinnedNodes}
																					selectedId={selectedId}
																					onSelect={onSelect}
																					onContextMenu={openSessionCtx}
																					unread={unread}
																					failed={failed}
																					pausedIds={pausedIds}
																					workingIds={workingIds}
																					needsYouIds={needsYouIds}
																					emojis={sessionEmoji}
																					subtitles={subtitles}
																					onRenameSession={onRenameSession}
																					searchQuery={sessionQuery}
																					retitlingId={retitlingId}
																				/>
																			</div>
																		)}
																		{cronNodes.length > 0 && cronSection}
																		<SessionList
																			nodes={regularNodes}
																			selectedId={selectedId}
																			onSelect={onSelect}
																			onContextMenu={openSessionCtx}
																			unread={unread}
																			failed={failed}
																			pausedIds={pausedIds}
																			workingIds={workingIds}
																			needsYouIds={needsYouIds}
																			emojis={sessionEmoji}
																			subtitles={subtitles}
																			maxVisible={15}
																			onRenameSession={onRenameSession}
																			searchQuery={sessionQuery}
																			retitlingId={retitlingId}
																		/>
																	</>
																);
															}
															const runningList: SessionListNode[] = [];
															const needsYouList: SessionListNode[] = [];
															const idleList: SessionListNode[] = [];
															for (const n of regularNodes) {
																const id = n.entry.id;
																if (workingIds?.has(id)) runningList.push(n);
																else if (needsYouIds?.has(id) || failed?.has(id)) needsYouList.push(n);
																else idleList.push(n);
															}
															return (
																<>
																	{pinnedNodes.length > 0 && (
																		<div className="mb-1.5">
																			<div className="gui-group-label px-2 pb-1 pt-2.5">
																				{t("settings.pinned")}
																			</div>
																			<SessionList
																				nodes={pinnedNodes}
																				selectedId={selectedId}
																				onSelect={onSelect}
																				onContextMenu={openSessionCtx}
																				unread={unread}
																				failed={failed}
																				pausedIds={pausedIds}
																				workingIds={workingIds}
																				needsYouIds={needsYouIds}
																				emojis={sessionEmoji}
																				subtitles={subtitles}
																				onRenameSession={onRenameSession}
																				searchQuery={sessionQuery}
																				retitlingId={retitlingId}
																			/>
																		</div>
																	)}
																	{runningList.length > 0 && (
																		<div className="mb-1.5">
																			<div className="gui-group-label px-2 pb-1 pt-2.5">
																				{t("settings.statusRunning")}
																			</div>
																			<SessionList
																				nodes={runningList}
																				selectedId={selectedId}
																				onSelect={onSelect}
																				onContextMenu={openSessionCtx}
																				unread={unread}
																				failed={failed}
																				pausedIds={pausedIds}
																				workingIds={workingIds}
																				needsYouIds={needsYouIds}
																				emojis={sessionEmoji}
																				subtitles={subtitles}
																				onRenameSession={onRenameSession}
																				searchQuery={sessionQuery}
																				retitlingId={retitlingId}
																			/>
																		</div>
																	)}
																	{needsYouList.length > 0 && (
																		<div className="mb-1.5">
																			<div className="gui-group-label px-2 pb-1 pt-2.5">
																				{t("settings.statusNeedsYou")}
																			</div>
																			<SessionList
																				nodes={needsYouList}
																				selectedId={selectedId}
																				onSelect={onSelect}
																				onContextMenu={openSessionCtx}
																				unread={unread}
																				failed={failed}
																				pausedIds={pausedIds}
																				workingIds={workingIds}
																				needsYouIds={needsYouIds}
																				emojis={sessionEmoji}
																				subtitles={subtitles}
																				onRenameSession={onRenameSession}
																				searchQuery={sessionQuery}
																				retitlingId={retitlingId}
																			/>
																		</div>
																	)}
																	{idleList.length > 0 && (
																		<div className="mb-1.5">
																			<div className="gui-group-label px-2 pb-1 pt-2.5">
																				{t("settings.statusIdle")}
																			</div>
																			<SessionList
																				nodes={idleList}
																				selectedId={selectedId}
																				onSelect={onSelect}
																				onContextMenu={openSessionCtx}
																				unread={unread}
																				failed={failed}
																				pausedIds={pausedIds}
																				workingIds={workingIds}
																				needsYouIds={needsYouIds}
																				emojis={sessionEmoji}
																				subtitles={subtitles}
																				maxVisible={10}
																				onRenameSession={onRenameSession}
																				searchQuery={sessionQuery}
																				retitlingId={retitlingId}
																			/>
																		</div>
																	)}
																	{cronNodes.length > 0 && cronSection}
																</>
															);
														})()
													: projView === "timeline"
														? (() => {
																const projectNames = new Map<string, string>();
																for (const p of orderedProjects) projectNames.set(p.root, p.name);
																const subtitles = showSubtitle
																	? new Map(
																			[...pinnedNodes, ...regularNodes].flatMap(n => {
																				const cwd = sessionMeta.get(n.entry.id)?.cwd;
																				if (!cwd) return [];
																				return [
																					[
																						n.entry.id,
																						projectNames.get(cwd) ?? pathBaseName(cwd),
																					] as const,
																				];
																			}),
																		)
																	: undefined;
																return (
																	<>
																		{pinnedNodes.length > 0 && (
																			<div className="mb-1.5">
																				<div className="gui-group-label px-2 pb-1 pt-2.5">
																					{t("settings.pinned")}
																				</div>
																				<SessionList
																					nodes={pinnedNodes}
																					selectedId={selectedId}
																					onSelect={onSelect}
																					onContextMenu={openSessionCtx}
																					pausedIds={pausedIds}
																					workingIds={workingIds}
																					needsYouIds={needsYouIds}
																					statuses={statuses}
																					emojis={sessionEmoji}
																					subtitles={subtitles}
																					onRenameSession={onRenameSession}
																					searchQuery={sessionQuery}
																					retitlingId={retitlingId}
																				/>
																			</div>
																		)}
																		{cronNodes.length > 0 && cronSection}
																		<GroupedSessionList
																			nodes={regularNodes}
																			selectedId={selectedId}
																			onSelect={onSelect}
																			onContextMenu={openSessionCtx}
																			unread={unread}
																			failed={failed}
																			pausedIds={pausedIds}
																			workingIds={workingIds}
																			needsYouIds={needsYouIds}
																			statuses={statuses}
																			emojis={sessionEmoji}
																			subtitles={subtitles}
																			onRenameSession={onRenameSession}
																			searchQuery={sessionQuery}
																			retitlingId={retitlingId}
																		/>
																	</>
																);
															})()
														: (() => {
																// Project blocks: registry rows from `workspace.list`,
																// each a collapsible block. Sessions group by exact cwd;
																// a project without sessions still shows (empty state)
																// so a freshly picked 添加项目 appears immediately.
																const byCwd = new Map<string, SessionListNode[]>();
																const noFolder: SessionListNode[] = [];
																for (const n of regularNodes) {
																	const cwd = sessionMeta.get(n.entry.id)?.cwd;
																	if (cwd) {
																		const list = byCwd.get(cwd) ?? [];
																		list.push(n);
																		byCwd.set(cwd, list);
																	} else {
																		noFolder.push(n);
																	}
																}
																// Issue #15: identity stays the full path; only the
																// LABEL widens when two folders share a basename
																// (`a/demo` vs `b/demo`). A managed project's own name
																// wins unless two projects share it.
																const labels = projectLabels(
																	orderedProjects.map(project => project.root),
																);
																const nameCounts = new Map<string, number>();
																for (const project of orderedProjects) {
																	nameCounts.set(
																		project.name,
																		(nameCounts.get(project.name) ?? 0) + 1,
																	);
																}
																return (
																	<>
																		{pinnedNodes.length > 0 && (
																			<div className="mb-1.5">
																				<div className="gui-group-label px-2 pb-1 pt-2.5">
																					{t("settings.pinned")}
																				</div>
																				<SessionList
																					nodes={pinnedNodes}
																					selectedId={selectedId}
																					onSelect={onSelect}
																					onContextMenu={openSessionCtx}
																					pausedIds={pausedIds}
																					workingIds={workingIds}
																					needsYouIds={needsYouIds}
																					statuses={statuses}
																					emojis={sessionEmoji}
																					onRenameSession={onRenameSession}
																					searchQuery={sessionQuery}
																					retitlingId={retitlingId}
																				/>
																			</div>
																		)}
																		{cronNodes.length > 0 && cronSection}
																		{orderedProjects.map(project => {
																			const path = project.root;
																			const list = byCwd.get(path) ?? [];
																			if (project.kind === "implicit" && list.length === 0)
																				return null;
																			const isCollapsed = collapsedProjects.includes(path);
																			const label =
																				(nameCounts.get(project.name) ?? 0) > 1
																					? (labels.get(path) ?? pathBaseName(path))
																					: project.name;
																			return (
																				<div
																					key={path}
																					data-project-root={path}
																					className="mb-1.5"
																					onDragOver={e => {
																						e.preventDefault();
																						e.dataTransfer.dropEffect = "move";
																					}}
																					onDrop={e => {
																						e.preventDefault();
																						const data = e.dataTransfer.getData("text/plain");
																						if (!data.startsWith("project:")) return;
																						const from = data.slice(8);
																						if (from === path) return;
																						const next = orderedProjects.map(
																							project => project.root,
																						);
																						const fi = next.indexOf(from);
																						const ti = next.indexOf(path);
																						if (fi < 0 || ti < 0) return;
																						const [moved] = next.splice(fi, 1);
																						next.splice(ti, 0, moved!);
																						// FLIP: snapshot block tops before the reorder commits.
																						captureProjectFlip(e.currentTarget);
																						setProjectOrder(next);
																					}}
																				>
																					<div
																						className={`gui-project-block${
																							projInsert?.path === path
																								? ` gui-drop-line${projInsert.edge === "after" ? " gui-drop-line--after" : ""}`
																								: ""
																						}`}
																						onMouseEnter={e =>
																							showProjectCard(path, e.currentTarget)
																						}
																						onMouseLeave={hideProjectCardSoon}
																						onFocus={e => {
																							// 键盘焦点落在可见控件上才展开(与 `:focus-visible` 同一判据);
																							// 鼠标点击留下的焦点不展开,否则卡片会一直挂在屏幕上。
																							if (
																								!(e.target as HTMLElement).matches(
																									":focus-visible",
																								)
																							)
																								return;
																							showProjectCard(path, e.currentTarget);
																						}}
																						onBlur={e => {
																							// 焦点仍在块内(移到另一个控件)时不收;移进卡片也不收。
																							const next = e.relatedTarget as Node | null;
																							if (e.currentTarget.contains(next)) return;
																							if (
																								next instanceof Element &&
																								next.closest(".gui-project-hover-card")
																							)
																								return;
																							hideProjectCardSoon();
																						}}
																						onKeyDown={e => {
																							// 卡片 portal 在 body 末尾,原生 Tab 顺序从块内最后一个控件会跳到
																							// 文档后续内容,永远进不了卡片。在最后那一站显式交棒。
																							if (e.key !== "Tab" || e.shiftKey) return;
																							if (projectCard?.path !== path) return;
																							if (e.target !== lastFocusable(e.currentTarget))
																								return;
																							e.preventDefault();
																							focusIntoProjectCard();
																						}}
																					>
																						<button
																							type="button"
																							className="gui-project-head"
																							title={path}
																							aria-expanded={!isCollapsed}
																							draggable
																							onDragStart={e => {
																								e.dataTransfer.setData(
																									"text/plain",
																									`project:${path}`,
																								);
																								e.dataTransfer.effectAllowed = "move";
																							}}
																							onDragEnd={() => setProjInsert(null)}
																							/** Head-level insert positioning (M2.8): hovering the
																							 * head's top/bottom half shows the shared drop line and
																							 * drops insert there; the block body keeps swap-on-drop. */
																							onDragOver={e => {
																								if (
																									!e.dataTransfer.types.includes("text/plain")
																								)
																									return;
																								e.preventDefault();
																								e.stopPropagation();
																								e.dataTransfer.dropEffect = "move";
																								const r =
																									e.currentTarget.getBoundingClientRect();
																								setProjInsert({
																									path,
																									edge:
																										e.clientY < r.top + r.height / 2
																											? "before"
																											: "after",
																								});
																							}}
																							onDragLeave={() =>
																								setProjInsert(cur =>
																									cur?.path === path ? null : cur,
																								)
																							}
																							onDrop={e => {
																								e.preventDefault();
																								e.stopPropagation();
																								const data =
																									e.dataTransfer.getData("text/plain");
																								const r =
																									e.currentTarget.getBoundingClientRect();
																								const edge =
																									e.clientY < r.top + r.height / 2
																										? ("before" as const)
																										: ("after" as const);
																								setProjInsert(null);
																								if (!data.startsWith("project:")) return;
																								const from = data.slice(8);
																								if (from === path) return;
																								const current = orderedProjects.map(
																									project => project.root,
																								);
																								const next = current.filter(
																									root => root !== from,
																								);
																								let ti = next.indexOf(path);
																								if (ti < 0) return;
																								if (edge === "after") ti += 1;
																								next.splice(ti, 0, from);
																								if (
																									next.every((root, i) => root === current[i])
																								)
																									return;
																								// FLIP: snapshot block tops before the reorder commits.
																								captureProjectFlip(e.currentTarget);
																								setProjectOrder(next);
																							}}
																							onClick={() => toggleProject(path)}
																							onContextMenu={e => {
																								// Project blocks carry the same right-click
																								// menu as group blocks (remove project lives here, not as
																								// a lone side button).
																								e.preventDefault();
																								setProjectCtx({
																									path,
																									x: e.clientX,
																									y: e.clientY,
																								});
																							}}
																						>
																							<Icon name="folder" className="h-3 w-3" />
																							<span className="min-w-0 flex-1 truncate">
																								{label}
																							</span>
																							{activeHostBadge &&
																								activeHostBadge.kind !== "local" && (
																									<span
																										className="gui-host-badge"
																										title={activeHostBadge.label}
																									>
																										<Icon
																											name={hostIconName(
																												activeHostBadge.kind,
																											)}
																											className="h-2.5 w-2.5"
																										/>
																										<span>{activeHostBadge.label}</span>
																									</span>
																								)}
																							{project.kind === "implicit" && (
																								<span
																									className="flex-shrink-0 text-[10px] text-[var(--color-text-faint)]"
																									title={t("settings.implicitProjectHint")}
																								>
																									{t("settings.implicitProject")}
																								</span>
																							)}
																							<span className="gui-project-count">
																								{list.length +
																									(partitionedHosts.inlineByProjectRoot[path]
																										?.length ?? 0)}
																							</span>
																							<Icon
																								name="arrow-down-s"
																								className={`gui-project-chevron${isCollapsed ? " gui-project-chevron--closed" : ""}`}
																							/>
																						</button>
																						<span className="gui-project-actions">
																							{project?.kind === "implicit" ? (
																								<button
																									type="button"
																									className="gui-project-action"
																									title={t("settings.promoteProject")}
																									aria-label={t("settings.promoteProject")}
																									disabled={!rpc}
																									onClick={e => {
																										e.stopPropagation();
																										promoteProject(path);
																									}}
																								>
																									<Icon
																										name="folder-add"
																										className="h-3 w-3"
																									/>
																								</button>
																							) : (
																								<button
																									type="button"
																									className="gui-project-action"
																									title={t("projectDialog.editTitle")}
																									aria-label={t("projectDialog.editTitle")}
																									disabled={!rpc}
																									onClick={e => {
																										e.stopPropagation();
																										openProjectEditor(path);
																									}}
																								>
																									<Icon name="pencil" className="h-3 w-3" />
																								</button>
																							)}
																							<button
																								type="button"
																								className="gui-project-action"
																								title={t("tools.more")}
																								aria-label={t("tools.more")}
																								aria-haspopup="menu"
																								onClick={e => {
																									e.stopPropagation();
																									const rect =
																										e.currentTarget.getBoundingClientRect();
																									setProjectCtx({
																										path,
																										x: rect.left,
																										y: rect.bottom + 4,
																									});
																								}}
																							>
																								<Icon name="more" className="h-3 w-3" />
																							</button>
																							<button
																								type="button"
																								className="gui-project-action gui-project-action--new"
																								title={t("settings.newSession")}
																								aria-label={t("settings.newSession")}
																								disabled={!onNewSessionInProject}
																								onClick={e => {
																									e.stopPropagation();
																									onNewSessionInProject?.(path);
																								}}
																							>
																								<Icon name="add" className="h-3 w-3" />
																							</button>
																						</span>
																						{projectCard?.path === path && (
																							<ProjectHoverCard
																								name={label}
																								directories={[
																									{ path, primary: true },
																									...project.additionalDirs.map(root => ({
																										path: root,
																										primary: false,
																									})),
																								]}
																								sessionCount={list.length}
																								labelOf={pathBaseName}
																								onOpenDirectory={openFolder}
																								openLabel={openFolderLabel()}
																								anchor={projectCard}
																								cardRef={element => {
																									projectCardEl.current = element;
																								}}
																								onPointerEnter={() => {
																									if (projectCardTimer.current !== null)
																										window.clearTimeout(
																											projectCardTimer.current,
																										);
																									projectCardTimer.current = null;
																								}}
																								onPointerLeave={hideProjectCardSoon}
																								onRequestReturnFocus={returnFocusToProjectBlock}
																							/>
																						)}
																					</div>
																					<ProjectCollapse collapsed={isCollapsed}>
																						{(() => {
																							const q = sessionQuery.trim().toLowerCase();
																							const inlineItems = (
																								partitionedHosts.inlineByProjectRoot[path] ?? []
																							).filter(
																								item =>
																									!q ||
																									item.session.label
																										.toLowerCase()
																										.includes(q) ||
																									item.hostLabel.toLowerCase().includes(q),
																							);
																							if (list.length === 0 && inlineItems.length === 0) {
																								return (
																									<p className="gui-project-empty">
																										{t("settings.noSessions")}
																									</p>
																								);
																							}
																							return (
																								<>
																									{list.length > 0 && (
																										<SessionList
																											nodes={list}
																											selectedId={selectedId}
																											onSelect={onSelect}
																											onContextMenu={openSessionCtx}
																											unread={unread}
																											failed={failed}
																											pausedIds={pausedIds}
																											workingIds={workingIds}
																											needsYouIds={needsYouIds}
																											statuses={statuses}
																											emojis={sessionEmoji}
																											onRenameSession={onRenameSession}
																											searchQuery={sessionQuery}
																											retitlingId={retitlingId}
																										/>
																									)}
																									{inlineItems.length > 0 && (
																										<ul
																											className="gui-sessions-inline-remote"
																											role="list"
																										>
																											{inlineItems.map(item => {
																												const age = item.session.updatedAt
																													? compactAge(item.session.updatedAt, Date.now())
																													: "";
																												const isSelected = selectedId === item.session.id;
																												const isWorking =
																													item.session.working === true &&
																													item.session.paused !== true;
																												return (
																													<li
																														key={`${item.hostId}:${item.session.id}`}
																														data-session-id={item.session.id}
																														data-host-id={item.hostId}
																													>
																														<div
																															className={`gui-session-row gui-session-row--remote${isSelected ? " gui-session-row-active" : ""}`}
																															data-row-state={
																																isWorking
																																	? "working"
																																	: item.session.paused
																																		? "paused"
																																		: "idle"
																															}
																															onClick={event => {
																																if (
																																	(event.target as HTMLElement).closest(
																																		"button",
																																	)
																																)
																																	return;
																																onOpenRemoteSession?.(
																																	item.hostId,
																																	item.session.id,
																																);
																															}}
																															onContextMenu={e => {
																																e.preventDefault();
																																setRemoteSessionCtx({
																																	hostId: item.hostId,
																																	hostLabel: item.hostLabel,
																																	id: item.session.id,
																																	label: item.session.label,
																																	x: e.clientX,
																																	y: e.clientY,
																																});
																															}}
																														>
																															<span
																																className="gui-tree-fold gui-tree-fold--leaf"
																																aria-hidden="true"
																															/>
																															<button
																																type="button"
																																className="gui-session-row-main"
																																data-host-session={`${item.hostId}:${item.session.id}`}
																																aria-current={
																																	isSelected ? "true" : undefined
																																}
																																title={`${item.hostLabel} · ${item.session.label}`}
																																onClick={() =>
																																	onOpenRemoteSession?.(
																																		item.hostId,
																																		item.session.id,
																																	)
																																}
																															>
																																<div className="gui-session-row-body">
																																	<div className="gui-session-row-headline">
																																		<span className="gui-session-title">
																																			{item.session.label}
																																		</span>
																																		{isWorking && (
																																			<span
																																				className="gui-tree-working"
																																				role="img"
																																				aria-label={t("settings.inProgress")}
																																				title={t("settings.inProgress")}
																																			>
																																				<Icon
																																					name="loader-4"
																																					className="gui-tree-working-spin"
																																				/>
																																			</span>
																																		)}
																																		{item.session.paused && (
																																			<span
																																				className="gui-tree-pause"
																																				role="img"
																																				aria-label={t("tools.paused")}
																																				title={t("tools.paused")}
																																			>
																																				<Icon
																																					name="pause"
																																					className="h-3 w-3"
																																				/>
																																			</span>
																																		)}
																																		<span className="gui-host-badge">
																																			{item.hostLabel}
																																		</span>
																																	</div>
																																</div>
																															</button>
																															<span className="gui-session-time">
																																{age}
																															</span>
																														</div>
																													</li>
																												);
																											})}
																										</ul>
																									)}
																								</>
																							);
																						})()}
																					</ProjectCollapse>
																				</div>
																			);
																		})}
																		{noFolder.length > 0 && (
																			<div className="mb-1.5">
																				<div className="gui-group-label flex items-center gap-1 px-2 pb-1 pt-2.5">
																					<Icon name="folder" className="h-3 w-3" />
																					<span className="min-w-0 flex-1 truncate">
																						{t("transcript.noFolder")}
																					</span>
																					<span className="text-[12px] text-[var(--color-text-faint)]">
																						{noFolder.length}
																					</span>
																				</div>
																				<SessionList
																					nodes={noFolder}
																					selectedId={selectedId}
																					onSelect={onSelect}
																					onContextMenu={openSessionCtx}
																					unread={unread}
																					failed={failed}
																					pausedIds={pausedIds}
																					workingIds={workingIds}
																					needsYouIds={needsYouIds}
																					statuses={statuses}
																					emojis={sessionEmoji}
																					onRenameSession={onRenameSession}
																					searchQuery={sessionQuery}
																					retitlingId={retitlingId}
																				/>
																			</div>
																		)}
																		{visibleRemainingSections.length > 0 && (
																			<div
																				className="gui-multi-host-sections"
																				data-multi-host-sections=""
																			>
																				<div className="gui-host-divider">
																					<span>{t("multiHost.otherHosts")}</span>
																				</div>
																				{visibleRemainingSections.map(section => {
																					const hostCollapsed = collapsedHosts.includes(
																						section.hostId,
																					);
																					const stateLabel = (
																						state: HostPresenceState,
																					): string => {
																						switch (state) {
																							case "online":
																								return t("multiHost.stateOnline");
																							case "connecting":
																								return t("multiHost.stateConnecting");
																							case "offline":
																								return t("multiHost.stateOffline");
																							case "error":
																								return t("multiHost.stateError");
																							default:
																								return t("multiHost.stateIdle");
																						}
																					};
																					const q = sessionQuery.trim().toLowerCase();
																					const filteredGroups = section.groups.map(
																						group => ({
																							...group,
																							sessions: q
																								? group.sessions.filter(
																										s =>
																											s.label
																												.toLowerCase()
																												.includes(q) ||
																											group.project.name
																												.toLowerCase()
																												.includes(q),
																									)
																								: group.sessions,
																						}),
																					);
																					const visibleGroups = q
																						? filteredGroups.filter(
																								g =>
																									g.sessions.length > 0 ||
																									g.project.name
																										.toLowerCase()
																										.includes(q),
																							)
																						: filteredGroups;
																					const visibleOrphans = q
																						? section.orphanSessions.filter(s =>
																								s.label.toLowerCase().includes(q),
																							)
																						: section.orphanSessions;
																					const totalSessions =
																						section.groups.reduce(
																							(sum, g) => sum + g.sessions.length,
																							0,
																						) + section.orphanSessions.length;
																					return (
																						<div
																							key={section.hostId}
																							className="gui-host-section"
																							data-host-section={section.hostId}
																						>
																							<div className="flex items-center gap-1">
																								<button
																									type="button"
																									className="gui-host-head"
																									aria-expanded={!hostCollapsed}
																									title={`${section.label} · ${stateLabel(section.state)}${section.error ? ` — ${section.error}` : ""}`}
																									onClick={() =>
																										toggleHostSection(
																											section.hostId,
																										)
																									}
																								>
																									<Icon
																										name={hostIconName(
																											section.kind,
																										)}
																										className="h-3.5 w-3.5 flex-none"
																									/>
																									<span
																										className="gui-host-dot"
																										data-state={section.state}
																									/>
																									<span className="min-w-0 flex-1 truncate">
																										{section.label}
																									</span>
																									<span className="gui-project-count">
																										{totalSessions ||
																											stateLabel(section.state)}
																									</span>
																									<Icon
																										name="arrow-down-s"
																										className={`gui-project-chevron${hostCollapsed ? " gui-project-chevron--closed" : ""}`}
																									/>
																								</button>
																								{onRefreshHost && (
																									<button
																										type="button"
																										className="gui-host-refresh-btn"
																										disabled={
																											section.state ===
																											"connecting"
																										}
																										title={t(
																											section.state === "online"
																												? "multiHost.refresh"
																												: "multiHost.connect",
																										)}
																										aria-label={t(
																											section.state === "online"
																												? "multiHost.refresh"
																												: "multiHost.connect",
																										)}
																										data-host-refresh={
																											section.hostId
																										}
																										onClick={e => {
																											e.stopPropagation();
																											onRefreshHost(
																												section.hostId,
																											);
																										}}
																									>
																										<Icon
																											name="refresh"
																											className={`h-3 w-3${section.state === "connecting" ? " oc-icon-spin" : ""}`}
																										/>
																									</button>
																								)}
																							</div>
																							<ProjectCollapse
																								collapsed={hostCollapsed}
																							>
																								{visibleGroups.length === 0 &&
																								visibleOrphans.length === 0 ? (
																									(mergedHostCounts.get(section.hostId) ??
																										0) > 0 && !section.error ? null : (
																										<p className="gui-project-empty">
																											{section.error ||
																												(section.state === "online"
																													? t("multiHost.emptyHostOnline")
																													: t("multiHost.emptyHost"))}
																										</p>
																									)
																								) : (
																									<>
																										{visibleGroups.map(
																											group => {
																												const projKey = `${section.hostId}::${group.project.root}`;
																												const projCollapsed =
																													collapsedProjects.includes(
																														projKey,
																													);
																												return (
																													<div
																														key={projKey}
																														className="mb-1"
																														data-host-project={
																															projKey
																														}
																													>
																														<div className="gui-project-block">
																															<button
																																type="button"
																																className="gui-project-head"
																																title={`${section.label}: ${group.project.root}`}
																																aria-expanded={
																																	!projCollapsed
																																}
																																onClick={() =>
																																	toggleProject(
																																		projKey,
																																	)
																																}
																															>
																																<Icon
																																	name="folder"
																																	className="h-3 w-3"
																																/>
																																<span className="min-w-0 flex-1 truncate">
																																	{
																																		group
																																			.project
																																			.name
																																	}
																																</span>
																																<span className="gui-project-count">
																																	{
																																		group
																																			.sessions
																																			.length
																																	}
																																</span>
																																<Icon
																																	name="arrow-down-s"
																																	className={`gui-project-chevron${projCollapsed ? " gui-project-chevron--closed" : ""}`}
																																/>
																															</button>
																															{onNewSessionOnHost && (
																																<span className="gui-project-actions">
																																	<button
																																		type="button"
																																		className="gui-project-action gui-project-action--new"
																																		title={t(
																																			"settings.newSession",
																																		)}
																																		aria-label={t(
																																			"settings.newSession",
																																		)}
																																		onClick={e => {
																																			e.stopPropagation();
																																			onNewSessionOnHost(
																																				section.hostId,
																																				group
																																					.project
																																					.root,
																																			);
																																		}}
																																	>
																																		<Icon
																																			name="add"
																																			className="h-3 w-3"
																																		/>
																																	</button>
																																</span>
																															)}
																														</div>
																														<ProjectCollapse
																															collapsed={
																																projCollapsed
																															}
																														>
																															{group.sessions
																																.length ===
																															0 ? (
																																<p className="gui-project-empty">
																																	{t(
																																		"settings.noSessions",
																																	)}
																																</p>
																															) : (
																																group.sessions.map(
																																	s => (
																																		<button
																																			key={
																																				s.id
																																			}
																																			type="button"
																																			className="gui-host-session-row"
																																			data-host-session={`${section.hostId}:${s.id}`}
																																			title={`${section.label} · ${s.label}`}
																																			onClick={() =>
																																				onOpenRemoteSession?.(
																																					section.hostId,
																																					s.id,
																																				)
																																			}
																																			onContextMenu={e => {
																																				e.preventDefault();
																																				setRemoteSessionCtx({
																																					hostId: section.hostId,
																																					hostLabel: section.label,
																																					id: s.id,
																																					label: s.label,
																																					x: e.clientX,
																																					y: e.clientY,
																																				});
																																			}}
																																		>
																																			<Icon
																																				name={hostIconName(
																																					section.kind,
																																				)}
																																				className="h-3 w-3 flex-none opacity-60"
																																			/>
																																			<span className="min-w-0 flex-1 truncate">
																																				{
																																					s.label
																																				}
																																			</span>
																																		</button>
																																	),
																																)
																															)}
																														</ProjectCollapse>
																													</div>
																												);
																											},
																										)}
																										{visibleOrphans.length >
																											0 && (
																											<div className="mb-1">
																												<div className="gui-group-label flex items-center gap-1 px-2 pb-0.5 pt-1.5">
																													<Icon
																														name="folder"
																														className="h-3 w-3"
																													/>
																													<span className="min-w-0 flex-1 truncate">
																														{t(
																															"multiHost.orphanSessions",
																														)}
																													</span>
																												</div>
																												{visibleOrphans.map(
																													s => (
																														<button
																															key={s.id}
																															type="button"
																															className="gui-host-session-row"
																															data-host-session={`${section.hostId}:${s.id}`}
																															title={`${section.label} · ${s.label}`}
																															onClick={() =>
																																onOpenRemoteSession?.(
																																	section.hostId,
																																	s.id,
																																)
																															}
																															onContextMenu={e => {
																																e.preventDefault();
																																setRemoteSessionCtx({
																																	hostId: section.hostId,
																																	hostLabel: section.label,
																																	id: s.id,
																																	label: s.label,
																																	x: e.clientX,
																																	y: e.clientY,
																																});
																															}}
																														>
																															<Icon
																																name={hostIconName(
																																	section.kind,
																																)}
																																className="h-3 w-3 flex-none opacity-60"
																															/>
																															<span className="min-w-0 flex-1 truncate">
																																{s.label}
																															</span>
																														</button>
																													),
																												)}
																											</div>
																										)}
																									</>
																								)}
																							</ProjectCollapse>
																						</div>
																					);
																				})}
																			</div>
																		)}
																	</>
																);
															})()}
											</div>
										</>
									) : (
										<>
											{/* Pinned sessions show in the groups tab too, above custom groups. */}
											{pinnedNodes.length > 0 && (
												<div className="mb-1.5">
													<div className="gui-group-label px-2 pb-1 pt-2.5">{t("settings.pinned")}</div>
													<SessionList
														nodes={pinnedNodes}
														selectedId={selectedId}
														onSelect={onSelect}
														onContextMenu={openSessionCtx}
														pausedIds={pausedIds}
														workingIds={workingIds}
														needsYouIds={needsYouIds}
														statuses={statuses}
														emojis={sessionEmoji}
														onRenameSession={onRenameSession}
														searchQuery={sessionQuery}
														retitlingId={retitlingId}
													/>
												</div>
											)}
											{/* The groups tab lists sessions too — custom
											 * groups on top, then the time-grouped session tree. */}
											<CustomGroups
												groups={groups}
												allOverride={groupsAll}
												onOverrideClear={() => setGroupsAll(null)}
												// Pinned sessions leave their groups (mutually exclusive): the
												// pinned section above owns them while pinned.
												nodes={searchedNodes.filter(n => !pinned.includes(n.entry.id))}
												selectedId={selectedId}
												onSelect={onSelect}
												onSessionContextMenu={openSessionCtx}
												onAddGroup={() =>
													setGroups(g => [
														...g,
														{
															name: t("settings.newGroup"),
															sessions: [],
															color: GROUP_COLORS[Math.floor(Math.random() * GROUP_COLORS.length)],
														},
													])
												}
												onNewSession={onNewSession}
												onDropSession={(i, id) =>
													setGroups(gs =>
														gs.map((g, gi) =>
															gi !== i
																? g
																: {
																		...g,
																		sessions: g.sessions.includes(id)
																			? g.sessions
																			: [...g.sessions, id],
																	},
														),
													)
												}
												onContextMenu={(i, x, y) => setGroupCtx({ index: i, x, y })}
												onReorder={(from, to) =>
													setGroups(gs => {
														const next = [...gs];
														const [moved] = next.splice(from, 1);
														next.splice(to, 0, moved);
														return next;
													})
												}
												editIndex={groupEditIdx}
												onEditStart={setGroupEditIdx}
												onRename={(i, name) =>
													setGroups(gs => gs.map((g, gi) => (gi === i ? { ...g, name } : g)))
												}
												onReorderMember={(gi, sessionId, to) =>
													setGroups(gs =>
														gs.map((g, i) => {
															if (i !== gi) return g;
															const from = g.sessions.indexOf(sessionId);
															if (from < 0) return g;
															const next = [...g.sessions];
															next.splice(from, 1);
															next.splice(to, 0, sessionId);
															return { ...g, sessions: next };
														}),
													)
												}
												unread={unread}
												failed={failed}
												pausedIds={pausedIds}
												workingIds={workingIds}
												needsYouIds={needsYouIds}
												statuses={statuses}
												emojis={sessionEmoji}
												onRenameSession={onRenameSession}
												searchQuery={sessionQuery}
												retitlingId={retitlingId}
											/>
											{cronNodes.length > 0 && cronSection}
											<GroupedSessionList
												nodes={regularNodes}
												selectedId={selectedId}
												onSelect={onSelect}
												onContextMenu={openSessionCtx}
												unread={unread}
												failed={failed}
												pausedIds={pausedIds}
												workingIds={workingIds}
												needsYouIds={needsYouIds}
												statuses={statuses}
												emojis={sessionEmoji}
												onRenameSession={onRenameSession}
												searchQuery={sessionQuery}
												retitlingId={retitlingId}
											/>
										</>
									)}
								</div>
								<ScrollEdgeBlur edge="top" />
								<ScrollEdgeBlur edge="end" />
							</div>
						</div>
						{/* No sidebar footer: the instance seat is the header pill and
						 * the account entry lives in the rail — the footer block that
						 * duplicated both here was already always switched off in
						 * the desktop shell, so it is gone rather than dormant. */}
					</div>
					{/* Session right-click menu: archive, copy id. */}
					<ContextMenu
						open={sessionCtx !== null}
						x={sessionCtx?.x ?? 0}
						y={sessionCtx?.y ?? 0}
						onClose={() => setSessionCtx(null)}
						items={
							sessionCtx
								? [
										{
											label: pinned.includes(sessionCtx.id)
												? t("settings.unpinTask")
												: t("settings.pinTask"),
											icon: "pushpin",
											onSelect: () =>
												persistPinned(
													pinned.includes(sessionCtx.id)
														? pinned.filter(x => x !== sessionCtx.id)
														: [sessionCtx.id, ...pinned],
												),
										},
										{
											label: t("settings.setSessionEmoji"),
											icon: "emotion-happy",
											onSelect: () => {
												setEmojiDraft(sessionEmoji.get(sessionCtx.id) ?? "");
												setEmojiTarget(sessionCtx.id);
												setSessionCtx(null);
											},
										},
										{
											label: t("general.reloadSession"),
											icon: "refresh",
											disabled: !onReloadSession,
											onSelect: () => onReloadSession?.(sessionCtx.id),
										},
										...(onForkSession
											? [
													{
														label: t("sessions.fork"),
														icon: "git-branch",
														disabled: sessionNodeOf(sessionCtx.id)?.entry.advisor === true,
														submenu: [
															{
																label: t("sessions.forkInCurrentFolder"),
																icon: "folder",
																onSelect: () => {
																	void onForkSession(sessionCtx.id, "current");
																},
															},
															{
																label: t("sessions.forkInNewWorktree"),
																icon: "git-branch",
																onSelect: () => {
																	const id = sessionCtx.id;
																	const cwd = sessionMeta.get(id)?.cwd;
																	const project = cwd ? projectOf(cwd) : undefined;
																	const isMultiFolder =
																		(sessionDirs !== null && sessionDirs.length > 1) ||
																		(project !== undefined && project.additionalDirs.length > 0);
																	if (isMultiFolder) {
																		pushActionToast({
																			kind: "error",
																			title: t("sessions.forkFailedTitle"),
																			message: t("sessions.forkWorktreeMultiFolder"),
																			dedupeKey: `session:fork:${id}`,
																		});
																		return;
																	}
																	void onForkSession(id, "worktree");
																},
															},
														],
													},
												]
											: []),
										{
											label: t("settings.renameTask"),
											icon: "pencil",
											onSelect: () => void renameSession(sessionCtx.id),
										},
										// AI rename (daemon session.retitle: title from the first
										// user message, same pipeline as auto-title). Gated on the
										// prop so hosts without it keep the old menu shape. The row
										// carries the busy state until the call settles, so cleanup
										// lives in `finally` — a host callback that throws
										// synchronously must not wedge `retitlingId`.
										...(onRetitleSession
											? [
													{
														label:
															retitlingId === sessionCtx.id
																? t("general.aiRenaming")
																: t("general.aiRename"),
														icon: "ai-generate-2",
														disabled: retitlingId !== null,
														onSelect: () => {
															const id = sessionCtx.id;
															const run = onRetitleSession;
															setRetitlingId(id);
															void (async () => {
																try {
																	const result = await run(id);
																	if (!result.ok)
																		pushActionToast({
																			kind: "error",
																			message: retitleFailureMessage(result.reason),
																		});
																} catch {
																	pushActionToast({
																		kind: "error",
																		message: retitleFailureMessage("failed"),
																	});
																} finally {
																	setRetitlingId(current => (current === id ? null : current));
																}
															})();
														},
													},
												]
											: []),
										{
											// Open this session beside the active chat. The
											// chat surface owns the panel tabs, so the row
											// hands the request over as a window event — the
											// same bridge pattern as the selection ask.
											label: t("general.openToSide"),
											icon: "layout-right",
											onSelect: () => {
												const id = sessionCtx.id;
												const node = sessionNodeOf(id);
												const advisor = node?.entry.advisor === true;
												const rawEntryLabel = node?.entry.label ?? "";
												window.dispatchEvent(
													new CustomEvent("musepi-gui-open-session-side", {
														detail: {
															sessionId: id,
															label:
																advisor && !rawEntryLabel.trim()
																	? t("general.advisorSession")
																	: sessionLabelOf(id),
															readOnly: advisor,
														},
													}),
												);
												setSessionCtx(null);
											},
										},
										{
											// Right-click: any session row (parent or
											// subagent) can be popped out into the mini chat
											// window; non-Electron hosts fall back to opening
											// it in place (handled by the app callback).
											label: t("general.openMiniChat"),
											icon: "chat-1",
											onSelect: () => onOpenMiniChat?.(sessionCtx.id),
										},
										{
											label: t("settings.archiveTask"),
											icon: "archive",
											// cwd rides along so the archive row can show the folder.
											// Archiving is a local list edit, so the undo is a
											// synchronous reverse — no confirm dialog, no RPC.
											onSelect: () => {
												archiveSession(sessionCtx.id, sessionMeta.get(sessionCtx.id)?.cwd);
												pushActionToast({
													kind: "success",
													message: t("general.sessionArchived"),
													dedupeKey: `session:archive:${sessionCtx.id}`,
													actionLabel: t("general.undo"),
													onAction: () => unarchiveSession(sessionCtx.id),
												});
											},
										},
										{
											label: unread?.has(sessionCtx.id) ? t("settings.markRead") : t("settings.markUnread"),
											icon: "chat-1",
											onSelect: () => onToggleUnread?.(sessionCtx.id),
										},
										{ divider: true },
										{
											label: t("settings.copyPath"),
											icon: "folder",
											disabled: !sessionMeta.get(sessionCtx.id)?.cwd,
											onSelect: () => {
												const cwd = sessionMeta.get(sessionCtx.id)?.cwd;
												if (cwd) void navigator.clipboard?.writeText(cwd).catch(() => {});
											},
										},
										// 文件面板根目录：一个会话可挂多个工作目录，文件面板
										// 一次只浏览一个；这里选择的是「下次打开文件面板时用哪
										// 个根」，选择按 session id 隔离，切会话不会串。
										...(() => {
											if (!sessionDirs || !rpc) return [];
											const roots = sessionDirs.map(directory => directory.path);
											const cwd = sessionMeta.get(sessionCtx.id)?.cwd ?? roots[0] ?? "";
											if (!cwd) return [];
											const selected = resolveWorkspaceRoot(
												cwd,
												roots,
												fileRootSelection.get(rootSelectionKey(sessionCtx.id, cwd)),
											);
											return [
												{ divider: true },
												...(roots.length > 1
													? roots.map(path => ({
															label: pathBaseName(path),
															description: directoriesEqual(path, cwd)
																? t("settings.primaryDirectory")
																: path,
															icon: directoriesEqual(path, selected) ? "check" : "folder",
															onSelect: () => {
																fileRootSelection.set(rootSelectionKey(sessionCtx.id, cwd), path);
																pushActionToast({
																	kind: "success",
																	message: t("general.fileRootSelected", { path }),
																});
															},
														}))
													: []),
												{
													label: t("settings.addWorkingDirectory"),
													icon: "folder-add",
													onSelect: () => void addWorkingDirectory(sessionCtx.id),
												},
												...(isRemoteMirrorCwd(cwd)
													? []
													: [
															{
																label: t("settings.addWorkingDirectoryRemember"),
																description: t("settings.addWorkingDirectoryRememberHint"),
																icon: "folder-add" as const,
																onSelect: () => void addWorkingDirectory(sessionCtx.id, true),
															},
														]),
												...sessionDirs
													.filter(directory => !directory.primary)
													.map(directory => ({
														label: `${t("settings.removeDirectory")}: ${pathBaseName(directory.path)}`,
														description: directory.path,
														icon: "delete-bin",
														danger: true,
														onSelect: () => void removeWorkingDirectory(sessionCtx.id, directory.path),
													})),
											];
										})(),
										{
											label: t("transcript.copySessionId"),
											icon: "clipboard",
											onSelect: () => {
												void navigator.clipboard?.writeText(sessionCtx.id).catch(() => {});
											},
										},
										{ divider: true },
										{
											label: openFolderLabel(),
											icon: "folder-open",
											disabled: !sessionMeta.get(sessionCtx.id)?.cwd,
											onSelect: () => openInFinder(sessionCtx.id),
										},
										// Export transcript (read-only session.snapshot RPC,
										// same Markdown builder as the top-bar menu). Gated on
										// the prop like delete.
										...(onExportSession
											? [
													{
														label: t("general.exportMarkdown"),
														icon: "download",
														onSelect: () => {
															const id = sessionCtx.id;
															void onExportSession(id, sessionLabelOf(id)).then(ok => {
																if (!ok)
																	pushActionToast({
																		kind: "error",
																		message: t("general.exportFailed"),
																	});
															});
														},
													},
												]
											: []),
										// Permanent delete (daemon session.delete + centralized
										// confirm in app.deleteSession, same as the top-bar menu).
										// Gated on the prop so hosts without deletion keep the
										// old menu shape.
										...(onDeleteSession
											? [
													{ divider: true },
													{
														label: t("general.deleteSession"),
														icon: "delete-bin",
														danger: true,
														onSelect: () => {
															void onDeleteSession(sessionCtx.id);
														},
													},
												]
											: []),
									]
								: []
						}
					/>
					{/* Group right-click menu: rename / delete. */}
					<ContextMenu
						open={groupCtx !== null}
						x={groupCtx?.x ?? 0}
						y={groupCtx?.y ?? 0}
						onClose={() => setGroupCtx(null)}
						items={
							groupCtx
								? [
										{
											label: t("transcript.renameGroup"),
											icon: "pencil",
											onSelect: () => renameGroup(groupCtx.index),
										},
										{ divider: true },
										...GROUP_COLORS.map(color => ({
											label: t("settings.groupColorWithColor", { color: color }),
											icon: "circle" as const,
											onSelect: () =>
												setGroups(gs => gs.map((g, i) => (i === groupCtx.index ? { ...g, color } : g))),
											color,
										})),
										{ divider: true },
										{
											label: t("transcript.deleteGroup"),
											icon: "delete-bin",
											danger: true,
											onSelect: () => setGroups(gs => gs.filter((_, i) => i !== groupCtx.index)),
										},
									]
								: []
						}
					/>
					{/* Project block right-click menu: same frosted-glass ContextMenu
					 * component as the group menu — open folder, copy path, rename,
					 * working directories, remove project. An implicit row (session
					 * history backfill) is read-only until it is promoted to managed. */}
					<ContextMenu
						open={projectCtx !== null}
						x={projectCtx?.x ?? 0}
						y={projectCtx?.y ?? 0}
						onClose={() => setProjectCtx(null)}
						items={(() => {
							if (!projectCtx) return [];
							const project = projectOf(projectCtx.path);
							const reveal = {
								label: openFolderLabel(),
								icon: "folder-open",
								onSelect: () => openFolder(projectCtx.path),
							};
							const copyPath = {
								label: t("settings.copyPath"),
								icon: "clipboard",
								onSelect: () => {
									void navigator.clipboard?.writeText(projectCtx.path).catch(() => {});
								},
							};
							const locationItems =
								onSetProjectLocation && locationTargets && locationTargets.length > 0
									? [
											{ divider: true as const },
											...locationTargets.map(target => ({
												label: t("multiHost.setLocationOn", { host: target.label }),
												icon: hostIconName(target.kind),
												onSelect: () => {
													onSetProjectLocation({
														name: project?.name ?? pathBaseName(projectCtx.path),
														root: projectCtx.path,
														targetHostId: target.id,
													});
												},
											})),
										]
									: [];
							if (!project || project.kind === "implicit") {
								return [
									reveal,
									copyPath,
									{ divider: true },
									{
										label: t("settings.promoteProject"),
										description: t("settings.promoteProjectHint"),
										icon: "folder-add",
										disabled: !rpc,
										onSelect: () => promoteProject(projectCtx.path),
									},
									...locationItems,
								];
							}
							return [
								reveal,
								copyPath,
								{ divider: true },
								{
									label: t("projectDialog.editTitle"),
									description: t("settings.manageDirectoriesHint"),
									icon: "pencil",
									disabled: !rpc,
									onSelect: () => {
										setProjectCtx(null);
										openProjectEditor(projectCtx.path);
									},
								},
								...locationItems,
								{ divider: true },
								{
									label: t("general.removeProject"),
									icon: "delete-bin",
									danger: true,
									disabled: !rpc,
									onSelect: () => removeProject(projectCtx.path),
								},
							];
						})()}
					/>
					<ContextMenu
						open={remoteSessionCtx !== null}
						x={remoteSessionCtx?.x ?? 0}
						y={remoteSessionCtx?.y ?? 0}
						onClose={() => setRemoteSessionCtx(null)}
						items={(() => {
							if (!remoteSessionCtx) return [];
							const ctx = remoteSessionCtx;
							const runWithHost = async (fn: () => void | Promise<unknown>): Promise<void> => {
								if (onEnsureRemoteSession) {
									const ok = await onEnsureRemoteSession(ctx.hostId, ctx.id);
									if (!ok) return;
								}
								await fn();
							};
							return [
								...(onRenameSession
									? [
											{
												label: t("settings.renameTask"),
												icon: "pencil",
												onSelect: () => {
													void (async () => {
														const next = await prompt({
															title: t("settings.renameTask"),
															defaultValue: ctx.label,
														});
														const trimmed = next?.trim();
														if (!trimmed || trimmed === ctx.label) return;
														await runWithHost(() => onRenameSession(ctx.id, trimmed));
													})();
												},
											},
										]
									: []),
								{
									label: t("transcript.copySessionId"),
									icon: "clipboard",
									onSelect: () => {
										void navigator.clipboard?.writeText(ctx.id).catch(() => {});
									},
								},
								...(onExportSession
									? [
											{
												label: t("general.exportMarkdown"),
												icon: "download",
												onSelect: () => {
													void runWithHost(async () => {
														const ok = await onExportSession(ctx.id, ctx.label);
														if (!ok) {
															pushActionToast({
																kind: "error",
																message: t("general.exportFailed"),
															});
														}
													});
												},
											},
										]
									: []),
								...(onDeleteSession
									? [
											{ divider: true as const },
											{
												label: t("general.deleteSession"),
												icon: "delete-bin",
												danger: true,
												onSelect: () => {
													void runWithHost(() => onDeleteSession(ctx.id));
												},
											},
										]
									: []),
							];
						})()}
					/>
					{/* Session emoji: a compact palette plus a free-text field so a
					 * custom glyph is still possible. Stored locally like tags/pins. */}
					<DialogFrame
						open={emojiTarget !== null}
						onClose={() => setEmojiTarget(null)}
						label={t("settings.sessionEmoji")}
						className="gui-emoji-dialog"
					>
						<div className="flex flex-col gap-3">
							<div className="gui-new-project-field">
								<div className="gui-new-project-label">{t("settings.sessionEmoji")}</div>
								<input
									className="gui-input w-full"
									value={emojiDraft}
									maxLength={16}
									autoFocus
									placeholder="😀"
									onChange={event => setEmojiDraft(event.target.value)}
									onKeyDown={event => {
										if (event.key === "Enter" && emojiTarget) {
											setSessionEmoji(emojiTarget, emojiDraft);
											setEmojiTarget(null);
										}
									}}
								/>
								<p className="m-0 text-[11px] text-[var(--color-text-faint)]">
									{t("settings.sessionEmojiHint")}
								</p>
							</div>
							<div className="gui-emoji-grid">
								{SESSION_EMOJI_PALETTE.map(emoji => (
									<button
										key={emoji}
										type="button"
										className={`gui-emoji-chip${emojiDraft === emoji ? " gui-emoji-chip--active" : ""}`}
										onClick={() => setEmojiDraft(emoji)}
									>
										{emoji}
									</button>
								))}
							</div>
							<div className="flex items-center justify-between gap-2">
								<button
									type="button"
									className="gui-btn"
									onClick={() => {
										if (emojiTarget) setSessionEmoji(emojiTarget, null);
										setEmojiTarget(null);
									}}
								>
									{t("settings.clearEmoji")}
								</button>
								<div className="flex items-center gap-2">
									<button type="button" className="gui-btn" onClick={() => setEmojiTarget(null)}>
										{t("settings.cancel")}
									</button>
									<button
										type="button"
										className="gui-btn gui-btn-primary"
										onClick={() => {
											if (emojiTarget) setSessionEmoji(emojiTarget, emojiDraft);
											setEmojiTarget(null);
										}}
									>
										{t("general.save")}
									</button>
								</div>
							</div>
						</div>
					</DialogFrame>
					{/* One project modal for name + source folders. Create and edit share
					 * the same body so the sidebar, project header and file pane cannot
					 * drift into separate editing surfaces. */}
					<ProjectDialog
						open={projectDialog !== null}
						mode={projectDialog?.mode ?? "edit"}
						target={projectDialog?.target ?? null}
						rpc={rpc ?? null}
						onClose={() => setProjectDialog(null)}
						onSaved={applyProjectResult}
					/>
					{/* Session hover card — one instance for the whole sidebar; rows
					 *  report through the module bus (SessionHoverCard.tsx), the card
					 *  portals to document.body so the sidebar's glass/transform
					 *  ancestors can't hijack its fixed positioning. */}
					{hoverCardEnabled && (
						<SessionHoverCard
							meta={sessionMeta}
							modeCatalog={modeCatalog}
							rpc={rpc ?? null}
							{...(onQuickReply ? { onQuickReply } : {})}
						/>
					)}
				</aside>
			</SplitGroupHoverContext.Provider>
		</SplitVisibleSessionsContext.Provider>
	);
}
