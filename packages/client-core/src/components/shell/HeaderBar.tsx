import { useFloatingMenu } from "@musepi/client-ui-primitives/client";
import { freeBotId } from "@musepi/pi-utils/bot-id";
import type { WorkspaceSessionInfo } from "@musepi/pi-wire";
import {
	ArrowLeft,
	AudioLines,
	Bot,
	CalendarClock,
	CircleUser,
	FolderGit2,
	GitCompareArrows,
	LayoutDashboard,
	LogOut,
	MessageSquare,
	MoreHorizontal,
	Package,
	Palette,
	PanelLeft,
	PanelRight,
	Search,
	Settings,
	SquarePen,
	Wrench,
} from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t, type TranslationKey } from "../../i18n/index.js";
import { pushActionToast } from "../../lib/action-toast";
import { useBackLayer } from "../../lib/back-stack";
import { isPhotoAvatar, useBotPhotos } from "../../lib/bot-photo";
import type { SessionActionDetail } from "../../lib/capacitor";
import { DISMISS_TRANSIENT_EVENT, isHarmonyShell, SESSION_ACTION_EVENT } from "../../lib/capacitor";
import type { SessionClient } from "../../lib/client";
import { fmtPercent, formatWhen, shortenPath } from "../../lib/format";
import { useShellLayout } from "../../lib/responsive-shell";
import type { RpcClient } from "../../lib/rpc";
import { seedMorphRect, sessionTitleMorphId, useMorphTarget } from "../../lib/scene-morph";
import { useFoldScreen } from "../../lib/use-fold-screen";
import { useMobileSurface } from "../../lib/use-mobile-surface";
import { usePeerSelector } from "../../lib/use-peer";
import type { BotManageIdentity } from "../bot-manage/BotManagePages";
import { BotManageSheet } from "../bot-manage/BotManageSheet";
import { CreateBotSheet } from "../bot-manage/CreateBotSheet";
import { RoomSettingsSheet } from "../bot-manage/RoomSettingsSheet";
import { AccentToggle } from "./AccentToggle";
import { DevicesSheet } from "./DevicesSheet";
import { HostManager } from "./HostManager";
import { LanguageToggle } from "./LanguageToggle";
import { MobileAgentIsland } from "./MobileAgentIsland";
import { phaseLabel } from "./phase-label";
import { laneOf } from "./session-lane";
import {
	type LaneIdentity,
	orphanIdentities,
	parseLaneIdentities,
	SessionsSheet,
	setSessionPinned,
} from "./SessionsSheet";
import { ThemeToggle } from "./ThemeToggle";
import { thinkingLevelLabel } from "./thinking-level";

/** The RPC delete call shared by the session sheet's two identity delete
 *  entries. Both daemon routes address the identity by `{ id }` (not
 *  `{ botId }` / `{ groupId }`); keeping the shape here makes the contract
 *  testable without mounting the header. */
export function deleteLaneIdentity(
	client: { rpc(method: string, params?: Record<string, unknown>): Promise<unknown> },
	kind: "bot" | "group",
	id: string,
): Promise<unknown> {
	return client.rpc(kind === "bot" ? "bot.delete" : "group.delete", { id });
}

/** Peer side panels reachable from the header nav. */
export type PeerPanel =
	"board" | "scheduled" | "files" | "changes" | "utilities" | "agents" | "marketplace" | "dock" | "voice" | "settings";

export interface HeaderBarProps {
	client: SessionClient;
	railOpen: boolean;
	onToggleRail(): void;
	onLeave(): void;
	/** Workspace back button (shown while a session is focused). */
	onBack?(): void;
	/** Currently open peer panel; null = transcript. */
	activePanel: PeerPanel | null;
	/** Currently open mobile right-split/sheet inspector tab (files or changes). */
	activeInspectorTab?: "files" | "changes" | "terminal" | "preview" | null;
	onSelectPanel(panel: PeerPanel | null): void;
	/** Current connection link (highlighted in the switcher). */
	currentLink: string;
	/** Jump to another saved connection. */
	onSwitchTo(link: string, name: string): void;
	/** Live sessions on this host; null = single-session/no workspace (no sheet). */
	sessions: readonly WorkspaceSessionInfo[] | null;
	/** Currently focused session (accent-highlighted in the sheet). */
	focusedSessionId: string | null;
	/** Focus a session from the switcher sheet. */
	onSelectSession(id: string): void;
	/** Return to an empty draft without creating a session until the first send. */
	onNewSession(): void;
	/**
	 * Find-in-conversation control. Supplied only where the transcript can act
	 * on a jump (the session view); the workspace and panel surfaces omit it,
	 * and the button is not drawn — a find button that opened a sheet wired to
	 * nothing would be worse than no button.
	 */
	findOpen?: boolean;
	onToggleFind?(): void;
	/** Master-detail split sidebar state (wide mobile / tablet / foldable). */
	splitSidebarOpen?: boolean;
	/** Toggles the left split sidebar instead of navigating back to workspace. */
	onToggleSplitSidebar?(): void;
	/** Opens the unified DevicesSheet when owned by the parent Session. */
	onOpenDevices?(): void;
	/** Optional preloaded lane identities from the parent Session (keeps sidebars & HarmonyOS bridge warm). */
	externalLaneIdentities?: readonly LaneIdentity[];
}

const PANEL_BUTTONS: ReadonlyArray<{ panel: PeerPanel; icon: ReactNode; title: TranslationKey }> = [
	{ panel: "board", icon: <LayoutDashboard size={14} />, title: "settings.board" },
	{ panel: "scheduled", icon: <CalendarClock size={14} />, title: "settings.scheduledTasks" },
	{ panel: "files", icon: <FolderGit2 size={14} />, title: "tools.workspace" },
	{ panel: "marketplace", icon: <Package size={14} />, title: "peer.marketplace" },
	{ panel: "dock", icon: <PanelRight size={14} />, title: "settings.workbench" },
	{ panel: "voice", icon: <AudioLines size={14} />, title: "settings.voice" },
];

/**
 * Payload for the native session sheet. The page owns the list and every
 * string, so the ArkTS sheet only renders rows and reports the chosen id —
 * it needs no session state and no i18n of its own. Times and counts are
 * pre-formatted here for the same reason.
 */
export type NativeSessionReadMark = { unread?: boolean; failed?: boolean };

export function nativeSessionPayload(
	sessions: readonly WorkspaceSessionInfo[],
	currentId: string | null,
	orphans: readonly LaneIdentity[] = [],
	botCount = 0,
	identities: readonly LaneIdentity[] = [],
	botPhotos: Readonly<Record<string, string>> = {},
	readMarks?: ReadonlyMap<string, NativeSessionReadMark>,
): string {
	const identityByKey = new Map<string, LaneIdentity>();
	for (const identity of identities) {
		identityByKey.set(`${identity.kind}:${identity.id}`, identity);
	}
	return JSON.stringify({
		current: currentId ?? "",
		sessions: sessions.map(session => {
			const ownerKey = session.owner ? `${session.owner.kind}:${session.owner.id}` : null;
			const identity = ownerKey ? identityByKey.get(ownerKey) : undefined;
			const photoUrl = session.owner?.kind === "bot" ? botPhotos[session.owner.id] : undefined;
			const mark = readMarks?.get(session.id);
			const updatedAtMs =
				typeof session.updatedAt === "number" && Number.isFinite(session.updatedAt)
					? session.updatedAt
					: Date.parse(String(session.updatedAt ?? ""));
			const ownerName = session.ownerName?.trim() || identity?.name || "";
			return {
				id: session.id,
				title: session.title ?? t("transcript.untitledSession"),
				...(ownerName ? { ownerName } : {}),
				cwd: session.cwd ? shortenPath(session.cwd) : "",
				meta: t("transcript.messagesWithCount", { count: String(session.messageCount) }),
				when: formatWhen(session.updatedAt),
				...(Number.isFinite(updatedAtMs) && updatedAtMs > 0 ? { updatedAt: updatedAtMs } : {}),
				current: session.id === currentId,
				working: session.working === true,
				unread: mark?.unread === true,
				failed: mark?.unread === true && mark?.failed === true,
				// The lane travels with the row so the ArkTS sheet can group without
				// repeating the owner rule; it is not a display string. The owner
				// id rides along so the sheet's delete can name the bot/room the
				// row belongs to (deleting a bot removes its conversations, like
				// the web sheet; the row id alone is only the session).
				lane: laneOf(session),
				ownerId: session.owner?.id ?? "",
				...(identity?.avatar ? { avatar: identity.avatar } : {}),
				...(identity?.color ? { color: identity.color } : {}),
				...(photoUrl ? { photoUrl } : {}),
			};
		}),
		// Identities with no session row yet (the same orphans the web sheet
		// lists under each lane heading), so the native sheet can open a bot
		// that has never spoken. Ships only the orphans: the shell renders
		// rows, it does not re-derive the rule (orphanIdentities owns it).
		orphans: orphans.map(identity => {
			const photoUrl = identity.kind === "bot" ? botPhotos[identity.id] : undefined;
			return {
				id: identity.id,
				name: identity.name,
				lane: identity.kind,
				...(identity.avatar ? { avatar: identity.avatar } : {}),
				...(identity.color ? { color: identity.color } : {}),
				...(photoUrl ? { photoUrl } : {}),
			};
		}),
		// Whether a room can be built at all (the daemon refuses fewer than
		// two members): the native create entry hides without it, like the
		// web picker's "+" (`bots.length >= 2`).
		canCreateGroup: botCount >= 2,
	});
}

/**
 * Settings is not a content panel, but it has to be reachable from every shell
 * shape: the settings page, the host manager and "disconnect" all live behind
 * it. It is normally reached through the sessions sheet footer, and a
 * single-session host (`sessions === null`) has no sheet at all — while the
 * compact header hides the theme, host and leave buttons. So: always in the
 * narrow panel menu, and in the wide toolbar only when there is no sheet to
 * reach it from.
 */
const SETTINGS_ENTRY: { panel: PeerPanel; icon: ReactNode; title: TranslationKey } = {
	panel: "settings",
	icon: <Settings size={14} />,
	title: "settings.settings",
};

const CHANGES_ENTRY: { panel: PeerPanel; icon: ReactNode; title: TranslationKey } = {
	panel: "changes",
	icon: <GitCompareArrows size={14} />,
	title: "shell.inspectorChanges",
};

const AGENTS_ENTRY: { panel: PeerPanel; icon: ReactNode; title: TranslationKey } = {
	panel: "agents",
	icon: <Bot size={14} />,
	title: "shell.panelAgents",
};

const UTILITIES_ENTRY: { panel: PeerPanel; icon: ReactNode; title: TranslationKey } = {
	panel: "utilities",
	icon: <Wrench size={14} />,
	title: "shell.panelUtilities",
};

/** Narrow menu = content panels + settings: on a phone it is the only door.
 * Grouped by intent (session context / extensions / preferences) so the
 * mobile menu reads as a small navigation surface, not a flat icon dump. The
 * separators carry the grouping — no redundant section labels. */
const PANEL_MENU_GROUPS: ReadonlyArray<ReadonlyArray<{ panel: PeerPanel; icon: ReactNode; title: TranslationKey }>> = [
	[PANEL_BUTTONS[0]!, PANEL_BUTTONS[1]!, PANEL_BUTTONS[2]!, CHANGES_ENTRY, AGENTS_ENTRY, PANEL_BUTTONS[4]!],
	[UTILITIES_ENTRY, PANEL_BUTTONS[3]!, PANEL_BUTTONS[5]!],
	[SETTINGS_ENTRY],
];

export function HeaderBar({
	client,
	railOpen,
	onToggleRail,
	onLeave,
	onBack,
	activePanel,
	activeInspectorTab = null,
	onSelectPanel,
	currentLink,
	onSwitchTo,
	sessions,
	focusedSessionId,
	onSelectSession,
	onNewSession,
	findOpen = false,
	onToggleFind,
	splitSidebarOpen,
	onToggleSplitSidebar,
	onOpenDevices,
	externalLaneIdentities,
}: HeaderBarProps): ReactNode {
	// Field-level subscriptions: the header only re-renders when its own
	// fields change, never on every transcript/notice frame.
	const mobile = useMobileSurface();
	const layout = useShellLayout();
	const narrow = layout !== "wide";
	// A wide unfolded phone is still a phone: 939vp of width does not turn a
	// touch shell into a desktop. Mobile shells always use the grouped panel
	// menu; only the remote browser keeps the flat wide toolbar.
	const compactNav = narrow || mobile;
	/**
	 * Header icon buttons carry no material of their own: the island capsule
	 * and the right capsule own the one glass surface (.sh-header-capsule /
	 * .gui-agent-island), and standalone buttons take the same 44px glass
	 * face from the compact header rules. Stamping a warp layer per icon is
	 * what made one row read as three systems.
	 */
	const iconClass = (on: boolean, extra = ""): string => `sh-btn sh-btn-icon${on ? " sh-btn-on" : ""}${extra}`;
	/** Inner foldable screen. The chat survives beside a panel there, so the
	 *  left control folds the sidebar open/closed instead of leaving the
	 *  workspace the way a one-pane phone's back control does. */
	const foldScreen = useFoldScreen();
	const innerScreen = mobile && foldScreen === "inner";
	const header = usePeerSelector(client, s => s.header);
	const state = usePeerSelector(client, s => s.state);
	const phase = usePeerSelector(client, s => s.phase);
	const readOnly = usePeerSelector(client, s => s.readOnly);
	const working = usePeerSelector(client, s => s.working);
	const streaming = usePeerSelector(client, s => s.stream !== null);
	const activeTools = usePeerSelector(client, s => s.activeTools);
	const approvalRequest = usePeerSelector(client, s => s.approvalRequest);
	const uiRequest = usePeerSelector(client, s => s.uiRequest);
	// The array is the stable snapshot field; counting it is O(agents) and belongs in a memo,
	// not in the selector, which runs on every store notification (progress ticks included).
	const agents = usePeerSelector(client, s => s.agents);
	const subCount = useMemo(() => agents.filter(a => a.kind === "sub").length, [agents]);
	const draftSession = mobile && sessions !== null && focusedSessionId === null;
	const focusedTitleSession = focusedSessionId
		? sessions?.find(session => session.id === focusedSessionId)
		: undefined;
	const focusedBotName =
		focusedTitleSession &&
		(focusedTitleSession.kind === "bot" ||
			focusedTitleSession.kind === "group" ||
			focusedTitleSession.owner?.kind === "bot" ||
			focusedTitleSession.owner?.kind === "group")
			? focusedTitleSession.ownerName?.trim() ||
				(focusedTitleSession.kind === "group" || focusedTitleSession.owner?.kind === "group"
					? t("agents.groupsTitle")
					: t("rail bots"))
			: null;
	const title =
		activePanel === "settings"
			? t("settings.settings")
			: draftSession
				? t("settings.newSession")
				: (focusedBotName ?? header?.title ?? state?.sessionName ?? t("settings.session2"));
	// Mobile 列表↔会话 morph target (M1.10 §3.3 批次 B): the title flies in
	// from the tapped workspace card's title (shared session-title id). The
	// id is absent on the directory view, where no counterpart exists. The
	// two hooks cover the button/span variants — exactly one renders, so
	// exactly one effect ever finds an element to fly.
	const titleMorphId = focusedSessionId != null ? sessionTitleMorphId(focusedSessionId) : null;
	const titleBtnMorphRef = useMorphTarget<HTMLButtonElement>(titleMorphId);
	const titleSpanMorphRef = useMorphTarget<HTMLSpanElement>(titleMorphId);
	const usage = state?.contextUsage;
	// Thinking level is wire vocabulary; the chip shows the localized rung.
	const thinkingText = thinkingLevelLabel(state?.thinkingLevel);
	let pct: number | null = null;
	if (usage) {
		pct =
			usage.percent ??
			(usage.tokens != null && usage.contextWindow !== null && usage.contextWindow > 0
				? (usage.tokens / usage.contextWindow) * 100
				: null);
	}

	// Compact browser windows get the same reachable session/settings sheet as
	// native shells, including when the workspace has no sessions yet.
	const canSwitch = activePanel !== "settings" && sessions != null && (mobile || narrow || sessions.length > 0);
	const [sheetOpen, setSheetOpen] = useState(false);
	/** The phone header's overflow menu; see the trigger for why it exists. */
	const [moreOpen, setMoreOpen] = useState(false);
	const [manageOpen, setManageOpen] = useState(false);
	const [manageBot, setManageBot] = useState<BotManageIdentity | null>(null);
	const [manageBotOverride, setManageBotOverride] = useState<BotManageIdentity | null>(null);
	const [createBotOpen, setCreateBotOpen] = useState(false);
	const [roomSettingsOpen, setRoomSettingsOpen] = useState(false);
	const [roomSettingsIdOverride, setRoomSettingsIdOverride] = useState<string | null>(null);
	const currentSession = sessions?.find(session => session.id === focusedSessionId);
	const currentBotId = currentSession?.owner?.kind === "bot" ? currentSession.owner.id : null;
	const currentGroupId = currentSession?.owner?.kind === "group" ? currentSession.owner.id : null;
	const activeManageBot = manageBotOverride ?? manageBot;
	const activeRoomId = roomSettingsIdOverride ?? currentGroupId;
	/** The lane's identities, so the sheet can show a bot that has no session. */
	const [laneIdentities, setLaneIdentities] = useState<LaneIdentity[]>(() => [...(externalLaneIdentities ?? [])]);
	const [laneReloadToken, setLaneReloadToken] = useState(0);
	useEffect(() => {
		if (externalLaneIdentities && externalLaneIdentities.length > 0) {
			setLaneIdentities(prev => (prev.length === 0 ? [...externalLaneIdentities] : prev));
		}
	}, [externalLaneIdentities]);
	/** Whether the NATIVE (HarmonyOS) switcher sheet is up; declared here
	 *  because the identities read below arms on either sheet opening. */
	const [nativeSheetOpen, setNativeSheetOpen] = useState(false);
	// Read once per open of the sheet: the peer has no push channel for the
	// lane, and this is cheap enough that a poll would be worse than a read.
	// The native sheet counts as an open too: on HarmonyOS `sheetOpen` never
	// flips, and without this the identity orphans never reach the payload.
	useEffect(() => {
		if (!sheetOpen && !nativeSheetOpen) return;
		let alive = true;
		void Promise.all([client.rpc("bot.list").catch(() => []), client.rpc("group.list").catch(() => [])]).then(
			([bots, groups]) => {
				if (!alive) return;
				setLaneIdentities([...parseLaneIdentities(bots, "bot"), ...parseLaneIdentities(groups, "group")]);
			},
		);
		return () => {
			alive = false;
		};
	}, [sheetOpen, nativeSheetOpen, client, laneReloadToken]);
	// The manage sheet needs the identity, not just the session card: model,
	// folder and colour live on bot.list, which a header already knows how to ask.
	useEffect(() => {
		if (!currentBotId) {
			setManageOpen(false);
			setManageBot(null);
			return;
		}
		let alive = true;
		void client
			.rpc<BotManageIdentity[]>("bot.list")
			.then(list => {
				if (!alive) return;
				const found = Array.isArray(list) ? list.find(row => row.id === currentBotId) : undefined;
				setManageBot(found ?? { id: currentBotId, name: currentSession?.ownerName ?? currentBotId });
			})
			.catch(() => {
				if (alive) setManageBot({ id: currentBotId, name: currentSession?.ownerName ?? currentBotId });
			});
		return () => {
			alive = false;
		};
	}, [client, currentBotId, currentSession?.ownerName]);
	const rpc = useMemo(
		() =>
			({
				request: (method: string, params?: unknown) =>
					client.rpc(method, params as Record<string, unknown> | undefined),
			}) as unknown as RpcClient,
		[client],
	);
	const effectiveLaneIdentities = laneIdentities.length > 0 ? laneIdentities : (externalLaneIdentities ?? []);
	const photoBotIds = useMemo(
		() =>
			effectiveLaneIdentities
				.filter(identity => identity.kind === "bot" && isPhotoAvatar(identity.avatar))
				.map(identity => identity.id),
		[effectiveLaneIdentities],
	);
	// HarmonyOS draws the switcher natively (system sheet + List): the page
	// feeds it rows and receives the chosen id back. Other shells keep the web
	// sheet, so the native path is opt-in on the bridge being present.
	const nativeSessions = isHarmonyShell() && typeof window.harmonyNative?.openSessionsSheet === "function";
	const connectionPhase = usePeerSelector(client, s => s.phase);
	const sessionIdsKey = useMemo(() => (sessions ?? []).map(row => row.id).join("\0"), [sessions]);
	const [nativeReadMarks, setNativeReadMarks] = useState<ReadonlyMap<string, NativeSessionReadMark>>(() => new Map());
	const readMarkSeqRef = useRef(0);
	const refreshReadMarks = useCallback((): void => {
		if (!nativeSessions) return;
		const seq = ++readMarkSeqRef.current;
		void client
			.rpc<{ states?: Array<{ sessionId?: unknown; unread?: unknown; failed?: unknown }> }>("sessionStatus.list")
			.then(res => {
				if (seq !== readMarkSeqRef.current) return;
				const next = new Map<string, NativeSessionReadMark>();
				for (const state of res?.states ?? []) {
					if (typeof state?.sessionId !== "string") continue;
					next.set(state.sessionId, { unread: state.unread === true, failed: state.failed === true });
				}
				setNativeReadMarks(next);
			})
			.catch(() => {
				// Older daemon without sessionStatus.list: omit dots quietly.
			});
	}, [nativeSessions, client]);
	// Reset cached read marks whenever switching daemon/client instances so old
	// session IDs never bleed across reconnects.
	useEffect(() => {
		readMarkSeqRef.current += 1;
		setNativeReadMarks(new Map());
	}, [client]);
	// Fetch immediately once the client finishes its handshake (not before,
	// when a connecting HostClient socket rejects immediately), and refresh
	// whenever the session list changes plus on the polling interval.
	useEffect(() => {
		if (!nativeSessions) return;
		if (connectionPhase !== "live" && connectionPhase !== "workspace") return;
		void sessionIdsKey;
		refreshReadMarks();
		const timer = setInterval(refreshReadMarks, 5_000);
		return () => {
			clearInterval(timer);
		};
	}, [nativeSessions, connectionPhase, sessionIdsKey, refreshReadMarks]);
	const botPhotos = useBotPhotos(nativeSessions || sheetOpen || nativeSheetOpen ? rpc : null, photoBotIds);
	/** Payload extras both pushes share: session-less identities + the room gate. */
	const nativePayloadExtras = useCallback(
		(): { orphans: LaneIdentity[]; botCount: number } => ({
			orphans: orphanIdentities(effectiveLaneIdentities, sessions ?? []),
			botCount: effectiveLaneIdentities.filter(identity => identity.kind === "bot").length,
		}),
		[effectiveLaneIdentities, sessions],
	);
	/** Wide-shell appearance popover: theme, accent and language share one
	 *  button instead of three separate controls competing with the panels. */
	const [appearanceOpen, setAppearanceOpen] = useState(false);

	/** One "open the session list" path for the title and the native side
	 *  rail: on HarmonyOS the list is a native sheet, elsewhere the web sheet. */
	/** Arm the web sheet's group-member picker on its next open (native create entry). */
	const [armGroupPicker, setArmGroupPicker] = useState(false);

	const openSessionList = useCallback((): void => {
		if (nativeSessions && sessions != null) {
			const extras = nativePayloadExtras();
			window.harmonyNative?.openSessionsSheet?.(
				nativeSessionPayload(
					sessions,
					focusedSessionId,
					extras.orphans,
					extras.botCount,
					effectiveLaneIdentities,
					botPhotos,
					nativeReadMarks,
				),
			);
			setNativeSheetOpen(true);
			return;
		}
		setSheetOpen(open => !open);
	}, [
		botPhotos,
		effectiveLaneIdentities,
		focusedSessionId,
		nativeReadMarks,
		nativeSessions,
		nativePayloadExtras,
		sessions,
	]);

	// The native side rail (unfolded foldable / landscape) has no session list
	// of its own; it asks this header to run the same open path as the title.
	useEffect(() => {
		const open = (): void => openSessionList();
		window.addEventListener("musepi:open-sessions", open);
		return () => window.removeEventListener("musepi:open-sessions", open);
	}, [openSessionList]);

	// Keep the native side's session mirror current.
	//
	// `nativeSheetOpen` used to gate this, because the only consumer was the
	// switcher sheet and pushing while it was closed was wasted work. The
	// desktop card reads the same mirror, and it is ALWAYS live — so gating on
	// the sheet meant a card could sit on the desktop showing "0 sessions" for
	// as long as the user never opened the switcher. The sheet's own refresh
	// still happens (it re-reads on open); this is now the unconditional path.
	useEffect(() => {
		if (!nativeSessions || sessions == null) return;
		const extras = nativePayloadExtras();
		window.harmonyNative?.setSessions?.(
			nativeSessionPayload(
				sessions,
				focusedSessionId,
				extras.orphans,
				extras.botCount,
				effectiveLaneIdentities,
				botPhotos,
				nativeReadMarks,
			),
		);
	}, [
		botPhotos,
		effectiveLaneIdentities,
		nativeReadMarks,
		nativeSessions,
		nativePayloadExtras,
		sessions,
		focusedSessionId,
	]);

	// The lane verbs, shared by the web sheet's props and the native sheet's
	// actions (SESSION_ACTION_EVENT), so the two switchers can never drift:
	// one minting rule, one failure surface. Both close their sheet first —
	// the web sheet via setSheetOpen in each prop below, the native one via
	// setNativeSheetOpen in the action listener.
	const openBotIdentity = useCallback(
		(botId: string): void => {
			void client.rpc<{ sessionId?: string }>("bot.open", { botId }).then(res => {
				if (res?.sessionId) onSelectSession(res.sessionId);
			});
		},
		[client, onSelectSession],
	);
	const openGroupIdentity = useCallback(
		(groupId: string): void => {
			void client
				.rpc<{ sessionId?: string }>("group.open", { groupId })
				.then(res => {
					if (res?.sessionId) onSelectSession(res.sessionId);
				})
				.catch(() => {
					pushActionToast({ kind: "error", message: t("agents.botsLoadFailed") });
				});
		},
		[client, onSelectSession],
	);
	const deleteBotIdentity = useCallback(
		(botId: string): void => {
			// `bot.delete` takes `{ id }`, like every bot route. Optimistically
			// drop the identity and re-read the roster on success so the sheet
			// row leaves at once; a daemon refusal (e.g. a running turn) leaves
			// the row in place and explains why.
			void deleteLaneIdentity(client, "bot", botId)
				.then(() => {
					setLaneIdentities(previous =>
						previous.filter(identity => !(identity.kind === "bot" && identity.id === botId)),
					);
					setLaneReloadToken(token => token + 1);
				})
				.catch(error => {
					pushActionToast({
						kind: "error",
						message: t("agents.botsDeleteFailed"),
						details: error instanceof Error ? error.message : undefined,
					});
				});
		},
		[client],
	);
	const deleteGroupIdentity = useCallback(
		(groupId: string): void => {
			void deleteLaneIdentity(client, "group", groupId)
				.then(() => {
					setLaneIdentities(previous =>
						previous.filter(identity => !(identity.kind === "group" && identity.id === groupId)),
					);
					setLaneReloadToken(token => token + 1);
				})
				.catch(error => {
					pushActionToast({
						kind: "error",
						message: t("agents.botsDeleteFailed"),
						details: error instanceof Error ? error.message : undefined,
					});
				});
		},
		[client],
	);
	const deleteSessionById = useCallback(
		(sessionId: string): void => {
			void client.rpc("session.delete", { sessionId }).catch(error => {
				pushActionToast({
					kind: "error",
					message: t("tools.sessionDeleteFailed"),
					details: error instanceof Error ? error.message : String(error),
				});
			});
		},
		[client],
	);
	const openBotManageById = useCallback(
		(botId: string): void => {
			const identity = effectiveLaneIdentities.find(item => item.kind === "bot" && item.id === botId);
			setManageBotOverride({
				id: botId,
				name: identity?.name ?? botId,
				avatar: identity?.avatar,
				color: identity?.color,
			});
			setManageOpen(true);
			void client
				.rpc<BotManageIdentity[]>("bot.list")
				.then(list => {
					const found = Array.isArray(list) ? list.find(row => row.id === botId) : undefined;
					if (found) setManageBotOverride(found);
				})
				.catch(() => {});
		},
		[client, effectiveLaneIdentities],
	);
	const openRoomSettingsById = useCallback((groupId: string): void => {
		setRoomSettingsIdOverride(groupId);
		setRoomSettingsOpen(true);
	}, []);
	const createGroupIdentity = useCallback(
		(name: string, memberIds: readonly string[]): void => {
			// Same collision rule as bot creation: `group.upsert` replaces
			// the whole room, so the id is minted against the existing
			// groups (a failed listing aborts, never guesses).
			void (async () => {
				const list = await client.rpc<unknown>("group.list").catch(() => null);
				if (!Array.isArray(list)) {
					pushActionToast({ kind: "error", message: t("agents.botsLoadFailed") });
					return;
				}
				const taken = list.map(row => String((row as { id?: unknown })?.id ?? "")).filter(id => id !== "");
				const id = freeBotId(name.trim() || "room", taken);
				await client.rpc("group.upsert", { id, name, memberIds });
				const res = await client.rpc<{ sessionId?: string }>("group.open", { groupId: id });
				if (res?.sessionId) onSelectSession(res.sessionId);
			})().catch((error: unknown) => {
				pushActionToast({
					kind: "error",
					message: t("agents.botsSaveFailed"),
					details: error instanceof Error ? error.message : String(error),
				});
			});
		},
		[client, onSelectSession],
	);

	useEffect(() => {
		if (!nativeSessions) return;
		const onAction = (event: Event): void => {
			const detail = (event as CustomEvent<SessionActionDetail>).detail;
			setNativeSheetOpen(false);
			if (detail.type === "pick") {
				readMarkSeqRef.current += 1;
				setNativeReadMarks(prev => {
					if (!prev.has(detail.id)) return prev;
					const next = new Map(prev);
					next.set(detail.id, { unread: false, failed: false });
					return next;
				});
				void client
					.rpc("sessionStatus.mark", { sessionId: detail.id, read: true })
					.finally(() => refreshReadMarks());
				if (detail.originRect) {
					seedMorphRect(sessionTitleMorphId(detail.id), detail.originRect);
				}
				onSelectSession(detail.id);
			} else if (detail.type === "markRead") {
				readMarkSeqRef.current += 1;
				setNativeReadMarks(prev => {
					const next = new Map(prev);
					next.set(detail.id, { unread: false, failed: false });
					return next;
				});
				void client
					.rpc("sessionStatus.mark", { sessionId: detail.id, read: true })
					.finally(() => refreshReadMarks());
			} else if (detail.type === "markUnread") {
				readMarkSeqRef.current += 1;
				setNativeReadMarks(prev => {
					const next = new Map(prev);
					next.set(detail.id, { unread: true, failed: false });
					return next;
				});
				void client
					.rpc("sessionStatus.mark", { sessionId: detail.id, unread: true })
					.finally(() => refreshReadMarks());
			} else if (detail.type === "markAllRead") {
				readMarkSeqRef.current += 1;
				const sessionIds = (sessions ?? []).map(row => row.id);
				setNativeReadMarks(prev => {
					const next = new Map(prev);
					for (const id of sessionIds) next.set(id, { unread: false, failed: false });
					return next;
				});
				void client.rpc("sessionStatus.markAll", { sessionIds }).finally(() => refreshReadMarks());
			} else if (detail.type === "new") onNewSession();
			else if (detail.type === "settings") onSelectPanel("settings");
			else if (detail.type === "hosts") {
				if (onOpenDevices) onOpenDevices();
				else setHostManagerOpen(true);
			} else if (detail.type === "openBot") openBotIdentity(detail.id);
			else if (detail.type === "openGroup") openGroupIdentity(detail.id);
			else if (detail.type === "deleteBot") deleteBotIdentity(detail.id);
			else if (detail.type === "deleteGroup") deleteGroupIdentity(detail.id);
			else if (detail.type === "deleteSession") deleteSessionById(detail.id);
			else if (detail.type === "pin" || detail.type === "unpin") {
				const targetSession = sessions?.find(row => row.id === detail.id);
				setSessionPinned(detail.id, detail.type === "pin", { client, session: targetSession });
			} else if (detail.type === "rename") {
				const sep = detail.id.indexOf("|");
				if (sep > 0) {
					const targetId = detail.id.slice(0, sep);
					const nextTitle = detail.id.slice(sep + 1).trim();
					if (targetId && nextTitle) {
						void client.rpc("session.rename", { sessionId: targetId, title: nextTitle }).catch(error => {
							pushActionToast({
								kind: "error",
								message: t("tools.sessionRenameFailed"),
								details: error instanceof Error ? error.message : String(error),
							});
						});
					}
				}
			} else if (detail.type === "fork") {
				void client
					.rpc<{ sessionId?: string; id?: string }>("session.fork", { sessionId: detail.id })
					.then(res => {
						const nextId =
							typeof res?.sessionId === "string" ? res.sessionId : typeof res?.id === "string" ? res.id : "";
						if (!nextId) {
							pushActionToast({ kind: "error", message: t("tools.sessionForkFailed") });
							return;
						}
						onSelectSession(nextId);
					})
					.catch(error => {
						pushActionToast({
							kind: "error",
							message: t("tools.sessionForkFailed"),
							details: error instanceof Error ? error.message : String(error),
						});
					});
			} else if (detail.type === "createBot") {
				setCreateBotOpen(true);
			} else if (detail.type === "createGroup") {
				// The room picker already chose its members in the WEB sheet;
				// the native sheet's create entry opens that same picker
				// there (armed so it starts expanded; cancelling there
				// returns to a closed sheet, never a native one).
				setArmGroupPicker(true);
				setSheetOpen(true);
			}
		};
		window.addEventListener(SESSION_ACTION_EVENT, onAction);
		return () => {
			window.removeEventListener(SESSION_ACTION_EVENT, onAction);
		};
	}, [
		client,
		deleteBotIdentity,
		deleteGroupIdentity,
		deleteSessionById,
		nativeSessions,
		onNewSession,
		onOpenDevices,
		onSelectPanel,
		onSelectSession,
		openBotIdentity,
		openGroupIdentity,
		refreshReadMarks,
		sessions,
	]);
	const [hostManagerOpen, setHostManagerOpen] = useState(false);
	const [panelMenuOpen, setPanelMenuOpen] = useState(false);
	// Header popovers ride the shared floating-menu layer (portal, flip +
	// clamp, glass material, enter/exit animation, dismissal layer) instead
	// of the hand-rolled switcher overlay + fixed offsets they grew with.
	const panelMenu = useFloatingMenu(panelMenuOpen, setPanelMenuOpen, { align: "right" });
	const moreMenu = useFloatingMenu(moreOpen, setMoreOpen, { align: "right" });
	const appearanceMenu = useFloatingMenu(appearanceOpen, setAppearanceOpen, { align: "right" });
	/** Close the transient popovers this header owns.
	 *
	 *  They are anchored to the screen they were opened on, so a destination
	 *  change has to take them down: measured on device, the "more" menu stayed
	 *  open over the Settings page with its scrim still swallowing taps. The
	 *  tab can also change without a tap (see app.tsx's auto-switch on
	 *  connect/disconnect), which is why this listens to the event instead of
	 *  being called from the tab handler. */
	useEffect(() => {
		const dismiss = (): void => {
			setMoreOpen(false);
			setPanelMenuOpen(false);
			setAppearanceOpen(false);
		};
		window.addEventListener(DISMISS_TRANSIENT_EVENT, dismiss);
		return () => window.removeEventListener(DISMISS_TRANSIENT_EVENT, dismiss);
	}, []);
	// Android back key closes the collapsed panels menu before the layers
	// beneath (rail/panel/workspace) — priority 84, under the server
	// switcher 85, above the agents rail 80.
	useBackLayer(
		84,
		panelMenuOpen,
		useCallback(() => {
			setPanelMenuOpen(false);
			return true;
		}, []),
	);

	const togglePanel = (panel: PeerPanel): void => {
		onSelectPanel(activePanel === panel ? null : panel);
		setPanelMenuOpen(false);
	};

	/**
	 * The menu without entries that would open an empty pane.
	 *
	 * `dock` renders `panel.tab.dock` through the compat slot host, which returns
	 * null when no extension has contributed to that slot — so on a stock
	 * install the item opened a blank screen. Measured on a phone: `panelCount`
	 * 0 for that entry while every other panel had one child. A menu entry that
	 * does nothing is worse than a missing one, so a group is dropped when
	 * nothing in it survives.
	 */
	const visiblePanelGroups = useCallback((): typeof PANEL_MENU_GROUPS => {
		const host = (globalThis as { MusePiCompatHost?: { getForSlot(slot: string): unknown[] } }).MusePiCompatHost;
		const hasSlot = (slot: string): boolean => (host?.getForSlot(slot) ?? []).length > 0;
		return PANEL_MENU_GROUPS.map(group =>
			group.filter(entry => {
				if (entry.panel === "dock") return hasSlot("panel.tab.dock");
				if (!mobile && (entry.panel === "changes" || entry.panel === "agents" || entry.panel === "utilities")) {
					return false;
				}
				return true;
			}),
		).filter(group => group.length > 0);
	}, [mobile]);

	const harmonyHeaderBridge = (
		window as unknown as {
			harmonyNative?: {
				setHeaderState?: (json: string) => void;
			};
		}
	).harmonyNative;
	const nativeHeader = typeof harmonyHeaderBridge?.setHeaderState === "function";
	const currentLane = currentSession ? laneOf(currentSession) : draftSession ? "code" : "";
	const canBackHeader = activePanel !== null || Boolean(onToggleSplitSidebar) || innerScreen || Boolean(onBack);

	useEffect(() => {
		if (!nativeHeader) return;
		const root = document.documentElement;
		root.dataset.harmonyNativeHeader = "1";
		return () => {
			delete root.dataset.harmonyNativeHeader;
			harmonyHeaderBridge?.setHeaderState?.(JSON.stringify({ active: false }));
		};
	}, [nativeHeader, harmonyHeaderBridge]);

	const activeIdentity = useMemo(() => {
		if (currentBotId) {
			const listed = effectiveLaneIdentities.find(item => item.kind === "bot" && item.id === currentBotId);
			return {
				kind: "bot" as const,
				id: currentBotId,
				name: manageBot?.name ?? listed?.name ?? currentSession?.ownerName ?? currentBotId,
				avatar: manageBot?.avatar ?? listed?.avatar,
				color: manageBot?.color ?? listed?.color,
				photoUrl: botPhotos[currentBotId],
			};
		}
		if (currentGroupId) {
			const listed = effectiveLaneIdentities.find(item => item.kind === "group" && item.id === currentGroupId);
			return {
				kind: "group" as const,
				id: currentGroupId,
				name: listed?.name ?? currentSession?.ownerName ?? currentGroupId,
				avatar: listed?.avatar,
				color: listed?.color,
				photoUrl: undefined,
			};
		}
		return null;
	}, [currentBotId, currentGroupId, effectiveLaneIdentities, manageBot, currentSession?.ownerName, botPhotos]);
	const firstActiveTool = activeTools.size > 0 ? [...activeTools.values()][0] : undefined;
	const headerLivePhase =
		approvalRequest || uiRequest
			? "approval"
			: activeTools.size > 0
				? "tool"
				: working || streaming
					? "thinking"
					: "idle";
	const headerStatusText = approvalRequest
		? approvalRequest.tool
			? `${t("general.needsMeKindApproval")} · ${approvalRequest.tool}`
			: t("general.needsMeKindApproval")
		: uiRequest
			? t("general.needsMeKindQuestion")
			: firstActiveTool
				? t("general.agentIslandRunningTool", { tool: firstActiveTool.toolName })
				: working || streaming
					? t("shell.sessionWorking")
					: phase === "live"
						? t("agents.botHubOnline")
						: phaseLabel(phase);

	useEffect(() => {
		if (!nativeHeader) return;
		const groups = visiblePanelGroups();
		const panels: Array<{ id: string; label: string; group: number; active: boolean }> = [];
		groups.forEach((group, groupIndex) => {
			for (const entry of group) {
				panels.push({
					id: entry.panel,
					label: t(entry.title),
					group: groupIndex,
					active: activePanel === entry.panel || activeInspectorTab === entry.panel,
				});
			}
		});
		harmonyHeaderBridge?.setHeaderState?.(
			JSON.stringify({
				active: true,
				title,
				phase,
				lane: currentLane,
				readOnly,
				activePanel: activePanel ?? "",
				canBack: canBackHeader,
				isBackToChat: activePanel !== null,
				isSidebarToggle: Boolean(onToggleSplitSidebar) || innerScreen,
				sidebarOpen: Boolean(onToggleSplitSidebar ? splitSidebarOpen : railOpen),
				canSwitch,
				hasSessions: sessions !== null,
				hasBot: Boolean(currentBotId || currentGroupId),
				hasFind: focusedSessionId !== null && onToggleFind !== undefined,
				hasNewSession: sessions !== null && (mobile || focusedSessionId !== null),
				...(activeIdentity?.avatar ? { avatar: activeIdentity.avatar } : {}),
				...(activeIdentity?.color ? { color: activeIdentity.color } : {}),
				...(activeIdentity?.photoUrl ? { photoUrl: activeIdentity.photoUrl } : {}),
				...(activeIdentity?.name ? { ownerName: activeIdentity.name } : {}),
				statusText: headerStatusText,
				livePhase: headerLivePhase,
				panels,
			}),
		);
	}, [
		nativeHeader,
		harmonyHeaderBridge,
		visiblePanelGroups,
		title,
		phase,
		currentLane,
		readOnly,
		activePanel,
		activeInspectorTab,
		canBackHeader,
		onToggleSplitSidebar,
		innerScreen,
		splitSidebarOpen,
		railOpen,
		canSwitch,
		sessions,
		currentBotId,
		currentGroupId,
		focusedSessionId,
		onToggleFind,
		mobile,
		activeIdentity,
		headerStatusText,
		headerLivePhase,
	]);

	useEffect(() => {
		if (!nativeHeader) return;
		const w = window as unknown as {
			__musepiHeader?: (payload: unknown) => void;
		};
		w.__musepiHeader = (payload: unknown): void => {
			const intent = payload as { type?: string; id?: string } | null;
			if (!intent) return;
			if (intent.type === "back") {
				if (activePanel !== null) onSelectPanel(null);
				else if (onToggleSplitSidebar) onToggleSplitSidebar();
				else if (innerScreen) onToggleRail();
				else onBack?.();
				return;
			}
			if (intent.type === "sessions") {
				if (canSwitch) openSessionList();
				return;
			}
			if (intent.type === "panel") {
				const id = (intent.id ?? "") as PeerPanel | "";
				if (id === "") onSelectPanel(null);
				else togglePanel(id);
				return;
			}
			if (intent.type === "newSession") {
				onNewSession();
				return;
			}
			if (intent.type === "find") {
				if (onToggleFind) {
					setSheetOpen(false);
					onToggleFind();
				}
				return;
			}
			if (intent.type === "botManage") {
				if (currentBotId) {
					setSheetOpen(false);
					setManageBotOverride(null);
					setManageOpen(true);
				} else if (currentGroupId) {
					setSheetOpen(false);
					setRoomSettingsIdOverride(null);
					setRoomSettingsOpen(true);
				}
				return;
			}
			if (intent.type === "settings") {
				onSelectPanel("settings");
				return;
			}
			if (intent.type === "leave") {
				onLeave();
			}
		};
		return () => {
			delete w.__musepiHeader;
		};
	}, [
		nativeHeader,
		activePanel,
		onSelectPanel,
		onToggleSplitSidebar,
		innerScreen,
		onToggleRail,
		onBack,
		canSwitch,
		openSessionList,
		togglePanel,
		onNewSession,
		onToggleFind,
		currentBotId,
		currentGroupId,
		onLeave,
	]);

	return (
		<header className={compactNav ? "sh-header sh-header--compact" : "sh-header"}>
			<div className="sh-header-left">
				{activePanel !== null && (
					<button
						type="button"
						className={iconClass(false)}
						onClick={() => onSelectPanel(null)}
						title={t("peer.backChat")}
					>
						<MessageSquare size={14} />
					</button>
				)}
				{onToggleSplitSidebar ? (
					<button
						type="button"
						className={iconClass(splitSidebarOpen === true)}
						data-split-sidebar-toggle=""
						onClick={onToggleSplitSidebar}
						title={splitSidebarOpen ? t("shell.collapseSidebar") : t("shell.expandSidebar")}
						aria-label={splitSidebarOpen ? t("shell.collapseSidebar") : t("shell.expandSidebar")}
						aria-expanded={splitSidebarOpen}
					>
						<PanelLeft size={14} />
					</button>
				) : innerScreen ? (
					// Unfolded inner screen: the conversation and the workspace list
					// share the screen, so the left control toggles the sidebar in
					// place rather than navigating back to it.
					<button
						type="button"
						className={iconClass(railOpen)}
						onClick={onToggleRail}
						title={railOpen ? t("shell.hideAgents") : t("shell.showAgents")}
						aria-expanded={railOpen}
					>
						<PanelLeft size={14} />
					</button>
				) : (
					onBack && (
						<button
							type="button"
							className={iconClass(false)}
							onClick={onBack}
							title={t("settings.backWorkspace")}
						>
							<ArrowLeft size={14} />
						</button>
					)
				)}
				{/* Mobile seat of the agent island (same identity/notice/deck as
				 * the desktop ChatView island — see MobileAgentIsland): the
				 * capsule carries avatar + session title + live state, so the
				 * plain title and cwd chip give way to it on a phone. The main
				 * segment toggles its deck; the trailing segment is the one
				 * session-switch landing (same canSwitch gate as the desktop
				 * title button). The title morph targets simply have no
				 * element on this surface. */}
				{mobile ? (
					<MobileAgentIsland
						client={client}
						sessionId={focusedSessionId}
						sessionTitle={title}
						readOnly={readOnly}
						onOpenSessions={canSwitch ? openSessionList : undefined}
						sessionsOpen={sheetOpen || nativeSheetOpen}
						bot={
							activeIdentity
								? {
										id: activeIdentity.id,
										name: activeIdentity.name,
										avatar: activeIdentity.avatar,
										color: activeIdentity.color,
										online: phase === "live",
										kind: activeIdentity.kind,
									}
								: null
						}
						onOpenBotManage={
							activeIdentity
								? () => {
										setSheetOpen(false);
										if (activeIdentity.kind === "bot") {
											setManageBotOverride(null);
											setManageOpen(true);
										} else {
											setRoomSettingsIdOverride(null);
											setRoomSettingsOpen(true);
										}
									}
								: undefined
						}
					/>
				) : canSwitch ? (
					<button
						type="button"
						ref={titleBtnMorphRef}
						data-morph-id={titleMorphId ?? undefined}
						className={`sh-title sh-title-btn${sheetOpen || nativeSheetOpen ? " sh-title--open" : ""}`}
						onClick={openSessionList}
						title={t("general.sessions")}
					>
						{title}
					</button>
				) : (
					<span
						ref={titleSpanMorphRef}
						className="sh-title"
						title={title}
						data-morph-id={titleMorphId ?? undefined}
					>
						{title}
					</span>
				)}
				{!mobile && state?.cwd && (
					<span className="sh-cwd" title={state.cwd}>
						{shortenPath(state.cwd)}
					</span>
				)}
			</div>
			<div className="sh-header-right">
				{readOnly && (
					<span className="sh-chip" title={t("shell.readOnlyLinkWatching")}>
						{t("shell.readOnly")}
					</span>
				)}
				{/* Model/thinking chips yield their width to the island capsule on
				 * a phone; both facts stay live in the composer/session info. */}
				{!mobile && state?.model && <span className="sh-chip sh-chip-meta">{state.model.name}</span>}
				{!mobile && thinkingText && <span className="sh-chip sh-chip-meta">{thinkingText}</span>}
				{/* Context gauge is desktop chrome: on a phone its track+% text
				    competes with the island capsule for the same row. The fact
				    stays reachable (composer/session info on mobile); here it
				    only renders where the row has width to spare. */}
				{!mobile && pct != null && (
					<span
						className={pct > 80 ? "sh-gauge sh-gauge-warn" : "sh-gauge"}
						title={`${t("shell.contextWithPct", { pct: fmtPercent(pct) })}`}
					>
						<span className="sh-gauge-track">
							<span className="sh-gauge-fill" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
						</span>
						<span className="sh-gauge-pct">{fmtPercent(pct)}</span>
					</span>
				)}
				{/* The island avatar is the identity on a phone; the participant
				 * stack would duplicate it at the width the capsule needs. */}
				{!mobile && state && state.participants.length > 0 && (
					<span className="sh-avatars">
						{state.participants.map((p, i) => (
							<span
								key={`${p.name}:${i}`}
								className={p.role === "host" ? "sh-avatar sh-avatar-host" : "sh-avatar"}
								title={`${p.name} · ${t(p.role === "host" ? "shell.roleHost" : "shell.rolePeer")}${p.readOnly ? ` · ${t("composer.viewOnly")}` : ""}`}
							>
								{(p.name[0] ?? "?").toUpperCase()}
							</span>
						))}
					</span>
				)}
				<span className={`sh-dot sh-dot-${phase}`} title={phaseLabel(phase)} />
				{/* Mobile right cluster in ONE glass capsule (same height/radius/
				    tokens as the left session capsule); display:contents keeps
				    the wide layout untouched. */}
				<span className="sh-header-capsule">
					{compactNav ? (
						<span className="sh-header-nav">
							<button
								ref={panelMenu.anchorRef}
								type="button"
								className={iconClass(activePanel !== null || activeInspectorTab !== null)}
								onClick={() => setPanelMenuOpen(open => !open)}
								title={t("general.panels")}
								aria-haspopup="menu"
								aria-expanded={panelMenuOpen}
							>
								<LayoutDashboard size={14} />
							</button>
							{panelMenu.renderMenu(
								<div className="sh-panel-menu-pop" role="menu" aria-label={t("general.panels")}>
									<div className="sh-switcher-title">{t("general.panels")}</div>
									{visiblePanelGroups().map((group, groupIndex) => (
										<div
											key={groupIndex}
											className={
												groupIndex > 0
													? "sh-panel-menu-group sh-panel-menu-group--sep"
													: "sh-panel-menu-group"
											}
										>
											{group.map(({ panel, icon, title }) => {
												const current = activePanel === panel || activeInspectorTab === panel;
												return (
													<button
														key={panel}
														type="button"
														role="menuitem"
														data-panel-menu-id={panel}
														className={
															current
																? "sh-switcher-item sh-panel-menu-item sh-switcher-item--cur"
																: "sh-switcher-item sh-panel-menu-item"
														}
														onClick={() => togglePanel(panel)}
													>
														{icon}
														<span>{t(title)}</span>
													</button>
												);
											})}
										</div>
									))}
								</div>,
							)}
						</span>
					) : (
						<span className="sh-header-nav">
							{/* Wide web toolbar: keep only high-signal workspace/session controls inline
							 * and tuck secondary panels (scheduled, marketplace, voice, dock) into the
							 * same grouped panel menu used on compact/mobile shells so the top bar stays
							 * calm and never crowds the Workspace directory. */}
							{PANEL_BUTTONS.filter(
								b => b.panel === "board" || (focusedSessionId !== null && b.panel === "files"),
							).map(({ panel, icon, title }) => (
								<button
									key={panel}
									type="button"
									className={iconClass(activePanel === panel)}
									onClick={() => onSelectPanel(activePanel === panel ? null : panel)}
									title={t(title)}
								>
									{icon}
								</button>
							))}
							<button
								ref={panelMenu.anchorRef}
								type="button"
								className={iconClass(
									activePanel !== null &&
										activePanel !== "settings" &&
										activePanel !== "board" &&
										activePanel !== "files",
								)}
								onClick={() => setPanelMenuOpen(open => !open)}
								title={t("general.panels")}
								aria-haspopup="menu"
								aria-expanded={panelMenuOpen}
							>
								<MoreHorizontal size={14} />
							</button>
							{panelMenu.renderMenu(
								<div className="sh-panel-menu-pop" role="menu" aria-label={t("general.panels")}>
									<div className="sh-switcher-title">{t("general.panels")}</div>
									{visiblePanelGroups().map((group, groupIndex) => (
										<div
											key={groupIndex}
											className={
												groupIndex > 0
													? "sh-panel-menu-group sh-panel-menu-group--sep"
													: "sh-panel-menu-group"
											}
										>
											{group.map(({ panel, icon, title }) => (
												<button
													key={panel}
													type="button"
													role="menuitem"
													className={
														activePanel === panel
															? "sh-switcher-item sh-panel-menu-item sh-switcher-item--cur"
															: "sh-switcher-item sh-panel-menu-item"
													}
													onClick={() => togglePanel(panel)}
												>
													{icon}
													<span>{t(title)}</span>
												</button>
											))}
										</div>
									))}
								</div>,
							)}
							{(sessions == null || !mobile) && (
								<button
									type="button"
									className={iconClass(activePanel === "settings")}
									onClick={() => onSelectPanel(activePanel === "settings" ? null : "settings")}
									title={t("settings.settings")}
									aria-label={t("settings.settings")}
								>
									<Settings size={14} />
								</button>
							)}
						</span>
					)}
					{(mobile || narrow) && activePanel === null && (
						<button
							ref={moreMenu.anchorRef}
							type="button"
							className={iconClass(moreOpen)}
							data-header-more=""
							onClick={() => setMoreOpen(open => !open)}
							title={t("shell.moreActions")}
							aria-label={t("shell.moreActions")}
							aria-expanded={moreOpen}
							aria-haspopup="menu"
						>
							<MoreHorizontal size={16} />
						</button>
					)}
					{moreMenu.renderMenu(
						<div className="sh-header-more-pop" role="menu" aria-label={t("shell.moreActions")}>
							{(mobile || narrow) && sessions !== null && (mobile || focusedSessionId !== null) ? (
								<button
									type="button"
									role="menuitem"
									className="sh-more-row"
									data-header-more-new=""
									onClick={() => {
										setMoreOpen(false);
										onNewSession();
									}}
								>
									<SquarePen size={16} aria-hidden />
									<span>{t("settings.newSession")}</span>
								</button>
							) : null}
							{currentBotId ? (
								<button
									type="button"
									role="menuitem"
									className="sh-more-row"
									data-header-more-bot=""
									onClick={() => {
										setMoreOpen(false);
										setSheetOpen(false);
										setManageBotOverride(null);
										setManageOpen(true);
									}}
								>
									<CircleUser size={16} aria-hidden />
									<span>{t("agents.botManageOpen")}</span>
								</button>
							) : currentGroupId ? (
								<button
									type="button"
									role="menuitem"
									className="sh-more-row"
									data-header-more-room=""
									onClick={() => {
										setMoreOpen(false);
										setSheetOpen(false);
										setRoomSettingsIdOverride(null);
										setRoomSettingsOpen(true);
									}}
								>
									<Settings size={16} aria-hidden />
									<span>{t("agents.groupsSettings")}</span>
								</button>
							) : null}
							{focusedSessionId !== null && onToggleFind !== undefined ? (
								<button
									type="button"
									role="menuitem"
									className="sh-more-row"
									data-header-more-find=""
									onClick={() => {
										setMoreOpen(false);
										setSheetOpen(false);
										onToggleFind();
									}}
								>
									<Search size={16} aria-hidden />
									<span>{t("transcript.findInConversation")}</span>
								</button>
							) : null}
							<button
								type="button"
								role="menuitem"
								className="sh-more-row"
								data-header-more-settings=""
								onClick={() => {
									setMoreOpen(false);
									onSelectPanel("settings");
								}}
							>
								<Settings size={16} aria-hidden />
								<span>{t("settings.settings")}</span>
							</button>
						</div>,
					)}
					{/* Bot-manage and Find used to duplicate More rows as standalone
					    capsule buttons (Bot manage even twice: capsule + More).
					    Both now live ONLY in More — one button per action. */}
					{!mobile && !narrow && (
						<>
							<button
								ref={appearanceMenu.anchorRef}
								type="button"
								className={iconClass(appearanceOpen)}
								onClick={() => setAppearanceOpen(open => !open)}
								title={t("settings.appearance")}
								aria-label={t("settings.appearance")}
								aria-expanded={appearanceOpen}
							>
								<Palette size={14} />
							</button>
							{appearanceMenu.renderMenu(
								<div className="sh-appearance-pop" role="dialog" aria-label={t("settings.appearance")}>
									<div className="sh-appearance-row">
										<span>{t("settings.theme")}</span>
										<ThemeToggle />
									</div>
									<div className="sh-appearance-row">
										<span>{t("settings.accent")}</span>
										<AccentToggle />
									</div>
									<div className="sh-appearance-row">
										<span>{t("settings.language")}</span>
										<LanguageToggle />
									</div>
								</div>,
							)}
							<HostManager currentLink={currentLink} phase={phase} onSwitchTo={onSwitchTo} onLeave={onLeave} />
						</>
					)}
					{/* The agents-rail toggle is wide-surface chrome: on a phone it
					    was a third capsule button squeezing the island title to
					    "Ses..." (W415 frame). The rail itself still opens from
					    the desktop/wide layouts; phones reach agents via the
					    sessions sheet. */}
					{!mobile && (
						<button
							type="button"
							className={iconClass(railOpen)}
							onClick={onToggleRail}
							title={railOpen ? t("shell.hideAgents") : t("shell.showAgents")}
						>
							<PanelRight size={14} />
							{subCount > 0 && <span className="sh-badge">{subCount}</span>}
						</button>
					)}
				</span>
				{!mobile && !narrow && (
					<button type="button" className={iconClass(false)} onClick={onLeave} title={t("shell.leaveSession")}>
						<LogOut size={14} />
					</button>
				)}
			</div>
			{sessions != null && (
				<SessionsSheet
					client={client}
					sessions={sessions}
					currentId={focusedSessionId}
					onSelect={onSelectSession}
					open={sheetOpen}
					onClose={() => setSheetOpen(false)}
					onNewSession={() => {
						setSheetOpen(false);
						onNewSession();
					}}
					onOpenSettings={() => {
						setSheetOpen(false);
						onSelectPanel("settings");
					}}
					onOpenHosts={() => {
						setSheetOpen(false);
						if (onOpenDevices) onOpenDevices();
						else setHostManagerOpen(true);
					}}
					laneIdentities={effectiveLaneIdentities}
					onOpenBot={botId => {
						setSheetOpen(false);
						openBotIdentity(botId);
					}}
					onOpenGroup={groupId => {
						setSheetOpen(false);
						openGroupIdentity(groupId);
					}}
					onOpenBotManage={botId => openBotManageById(botId)}
					onOpenRoomSettings={groupId => openRoomSettingsById(groupId)}
					onCreateBot={() => {
						setSheetOpen(false);
						setCreateBotOpen(true);
					}}
					onDeleteBot={botId => {
						deleteBotIdentity(botId);
					}}
					onDeleteGroup={groupId => {
						deleteGroupIdentity(groupId);
					}}
					onCreateGroup={(name, memberIds) => {
						setSheetOpen(false);
						createGroupIdentity(name, memberIds);
					}}
					armGroupPicker={armGroupPicker}
					onGroupPickerArmed={() => setArmGroupPicker(false)}
				/>
			)}
			{activeManageBot && (
				<BotManageSheet
					client={client}
					bot={activeManageBot}
					sessionId={focusedSessionId}
					online={phase === "live"}
					open={manageOpen}
					onClose={() => {
						setManageOpen(false);
						setManageBotOverride(null);
					}}
					readOnly={readOnly}
					onOpenWorkspace={() => {
						setManageOpen(false);
						setManageBotOverride(null);
						onSelectPanel("files");
					}}
					onSaved={next => {
						if (next.id === currentBotId) setManageBot(next);
						if (manageBotOverride?.id === next.id) setManageBotOverride(next);
						setLaneIdentities(prev =>
							prev.map(item =>
								item.kind === "bot" && item.id === next.id
									? {
											...item,
											name: next.name,
											...(next.avatar ? { avatar: next.avatar } : {}),
											...(next.color ? { color: next.color } : {}),
										}
									: item,
							),
						);
						setLaneReloadToken(token => token + 1);
					}}
					onOpenDm={roomId => {
						void client
							.rpc<{ sessionId?: string }>("group.open", { groupId: roomId })
							.then(res => {
								if (res?.sessionId) onSelectSession(res.sessionId);
							})
							.catch(() => {
								pushActionToast({ kind: "error", message: t("agents.botsLoadFailed") });
							});
					}}
				/>
			)}
			<CreateBotSheet
				client={client}
				open={createBotOpen}
				onClose={() => setCreateBotOpen(false)}
				existingBots={effectiveLaneIdentities
					.filter(item => item.kind === "bot")
					.map(item => ({ id: item.id, name: item.name }))}
				onCreated={result => {
					setLaneReloadToken(token => token + 1);
					setCreateBotOpen(false);
					if (result.sessionId) onSelectSession(result.sessionId);
				}}
			/>
			<RoomSettingsSheet
				client={client}
				roomId={activeRoomId}
				open={roomSettingsOpen && activeRoomId !== null}
				readOnly={readOnly}
				onClose={() => {
					setRoomSettingsOpen(false);
					setRoomSettingsIdOverride(null);
				}}
				onSaved={() => {
					setLaneReloadToken(token => token + 1);
				}}
				onDeleted={roomId => {
					setRoomSettingsOpen(false);
					setRoomSettingsIdOverride(null);
					setLaneIdentities(prev => prev.filter(item => !(item.kind === "group" && item.id === roomId)));
					setLaneReloadToken(token => token + 1);
					onNewSession();
				}}
				onOpenBot={botId => {
					setRoomSettingsOpen(false);
					setRoomSettingsIdOverride(null);
					openBotIdentity(botId);
				}}
				onNewPart={sessionId => {
					setRoomSettingsOpen(false);
					setRoomSettingsIdOverride(null);
					onSelectSession(sessionId);
				}}
			/>
			{mobile && !onOpenDevices && (
				<DevicesSheet
					open={hostManagerOpen}
					onClose={() => setHostManagerOpen(false)}
					currentLink={currentLink}
					phase={phase}
					onSwitchTo={onSwitchTo}
					onConnectNew={onLeave}
				/>
			)}
			{!mobile && narrow && (
				<HostManager
					currentLink={currentLink}
					phase={phase}
					onSwitchTo={onSwitchTo}
					onLeave={onLeave}
					open={hostManagerOpen}
					onOpenChange={setHostManagerOpen}
					hideTrigger
				/>
			)}
		</header>
	);
}
