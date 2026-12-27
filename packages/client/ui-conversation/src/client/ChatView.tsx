import type { McpAppToolCardMeta, RpcClient } from "@musepi/client-core";
import {
	buildTurnIndex,
	CodeHighlightProvider,
	ComputerViewerPipView,
	downloadBlob,
	getActivePanelContextSnapshot,
	isBranchFormingEntry,
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	motionDisabled,
	type ReactionEntryView,
	relTime,
	resolvePanelContextHintForSend,
	SessionErrorDock,
	SlidingNumber,
	springEasing,
	ThemeWallpaperLayer,
	Transcript,
	type TranscriptAnchor,
	type TranscriptAnchorCtl,
	type TranscriptNodeInjection,
	type TranslationKey,
	type TurnIndexItem,
	t,
	useAsyncJobs,
} from "@musepi/client-core";
import type { AskAnswer, AskRequest } from "@musepi/client-core/src/components/AskCard";
import {
	BrowserHandoffCard,
	type BrowserHandoffDecision,
	type BrowserHandoffRequest,
} from "@musepi/client-core/src/components/BrowserHandoffCard";
import {
	ComputerHandoffCard,
	type ComputerHandoffDecision,
	type ComputerHandoffRequest,
} from "@musepi/client-core/src/components/ComputerHandoffCard";
import { type ConnectorRequest, ConnectorRequestCard } from "@musepi/client-core/src/components/ConnectorRequestCard";
import {
	CredentialUseCard,
	type CredentialUseDecision,
	type CredentialUseRequest,
} from "@musepi/client-core/src/components/CredentialUseCard";
import { DockedApprovalCard, DockedAskCard, DockedSecretCard } from "@musepi/client-core/src/components/DockCards";
import type { HelperCardData } from "@musepi/client-core/src/components/HelperCard";
import {
	MailConnectCard,
	type MailConnectOAuthOutcome,
	type MailConnectPasswordInput,
	type MailConnectRequest,
} from "@musepi/client-core/src/components/MailConnectCard";
import {
	MailSendCard,
	type MailSendDecision,
	type MailSendRequest,
} from "@musepi/client-core/src/components/MailSendCard";
import {
	McpAuthCard,
	type McpAuthCardState,
	type McpAuthRequest,
} from "@musepi/client-core/src/components/McpAuthCard";
import {
	type OneTimeCodeAnswer,
	OneTimeCodeCard,
	type OneTimeCodeRequest,
} from "@musepi/client-core/src/components/OneTimeCodeCard";
import {
	ProxyApprovalCard,
	type SecretProxyApprovalDecision,
	type SecretProxyApprovalRequest,
	secretProxyApprovalFromPayload,
} from "@musepi/client-core/src/components/ProxyApprovalCard";
import type { SecretAnswer, SecretRequest } from "@musepi/client-core/src/components/SecretCard";
import { openNoteFromChat, openPlanFromChat } from "@musepi/client-core/src/components/transcript/canvas-jump";
import { hasTruncatedLeadingTurn } from "@musepi/client-core/src/components/transcript/round-collapse";
import { TurnTracePanel } from "@musepi/client-core/src/components/transcript/TurnTracePanel";
import {
	buildTurnTrace,
	resolveTurnTraceEndIdx,
	type TurnTrace,
	type TurnTraceTarget,
} from "@musepi/client-core/src/components/transcript/turn-trace";
import { useWorkingNow } from "@musepi/client-core/src/components/transcript/use-working-now";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { AGENT_ISLAND_TRANSITION, useAgentIdentity } from "@musepi/client-core/src/lib/agent-identity";
import {
	ADVISOR_AGENT_ROLE,
	DEFAULT_AGENT_ROLE,
	seedAgentRole,
	toolLaneOf,
} from "@musepi/client-core/src/lib/agent-role";
import { type AgentOutcome, agentSignalsFromSnapshot } from "@musepi/client-core/src/lib/agent-signals";
import { readAutoOpenGit } from "@musepi/client-core/src/lib/auto-open-git";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { useBotPhoto } from "@musepi/client-core/src/lib/bot-photo";
import { tintFromText } from "@musepi/client-core/src/lib/bot-tints";
import { browserPanelDescriptor } from "@musepi/client-core/src/lib/browser-panel-tabs";
import {
	askBtwTurn,
	closeBtw,
	consumeBtwPendingQuestion,
	dockBtwToPanel,
	openBtwFloating,
	setBtwModelOverride,
	setBtwQuote,
	stopBtwTurn,
	useBtwSessionState,
} from "@musepi/client-core/src/lib/btw-store";
import { companionMoodFromSession, companionStateFromSignals } from "@musepi/client-core/src/lib/companion";
import type { ComposerAttachApi } from "@musepi/client-core/src/lib/composer-attach";
import { redirectKeyToComposer, redirectPasteToComposer } from "@musepi/client-core/src/lib/composer-input-redirect";
import {
	publishComposerInsets,
	publishFloatingPanelClearance,
	registerComposerInsetReader,
	withdrawComposerInsets,
	withdrawFloatingPanelClearance,
} from "@musepi/client-core/src/lib/composer-inset-readers";
import {
	FLOATING_COMPOSER_DEFAULT_TAIL_INSET_PX,
	FLOATING_COMPOSER_GAP_PX,
	forgetComposerSlot,
	recordComposerSlotHeight,
} from "@musepi/client-core/src/lib/composer-tail-inset";
import { containingBlockOrigin } from "@musepi/client-core/src/lib/containing-block-origin";
import { dmReturnTargetFromMemory, rememberLastNonDm } from "@musepi/client-core/src/lib/dm-return";
import { openExternalUrl } from "@musepi/client-core/src/lib/electron";
import { electronBridge } from "@musepi/client-core/src/lib/electron-bridge";
import { FILE_WORKSPACE_SURFACE, registerInlineImagePreview } from "@musepi/client-core/src/lib/file-workspace";
import { useChatHighlight } from "@musepi/client-core/src/lib/highlight";
import { HISTORY_PAGE_MESSAGES } from "@musepi/client-core/src/lib/history-batch";
import { syncImageAnnotations } from "@musepi/client-core/src/lib/image-annotations";
import { useIslandNotice } from "@musepi/client-core/src/lib/island-notice";
import { type JumpTarget, resolveJumpEntryId } from "@musepi/client-core/src/lib/jump-target";
import { EMPTY_TRUSTED_WALK, filterVisibleEntries, walkLeafPath } from "@musepi/client-core/src/lib/leaf-walk";
import * as managedBrowser from "@musepi/client-core/src/lib/managed-browser-host";
import { findNotificationHistoryBySource } from "@musepi/client-core/src/lib/notification-history";
import {
	computerHandoffs as computerHandoffRegistry,
	connectorRequests as connectorRequestRegistry,
	mailConnectRequests as mailConnectRequestRegistry,
	mailSendRequests as mailSendRequestRegistry,
	secretRequests as secretRequestRegistry,
} from "@musepi/client-core/src/lib/notification-requests";
import { dispatchNotification } from "@musepi/client-core/src/lib/notify";
import { openFileInPanel } from "@musepi/client-core/src/lib/open-file-panel";
import {
	getPanelMaximized,
	setPanelMaximized,
	subscribePanelMaximize,
	updatePanelMaximized,
} from "@musepi/client-core/src/lib/panel-maximize";
import type { BotManagePaneProps } from "@musepi/client-core/src/lib/panel-shell";
import { panelTabId, toolPanelTabDescriptor } from "@musepi/client-core/src/lib/panel-tabs";
import { getPanelOccupancy, panelRowWidth, subscribePanelOccupancy } from "@musepi/client-core/src/lib/panel-width";
import { type PendingToolCallWire, pendingToolCallsNotice } from "@musepi/client-core/src/lib/pending-tool-calls";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { rasterizeToBlob } from "@musepi/client-core/src/lib/rasterize";
import type { RemoteHost } from "@musepi/client-core/src/lib/remote-hosts";
import { roomDisplayName, viewerFirstMembers } from "@musepi/client-core/src/lib/room-settings";
import { useMorphWidth } from "@musepi/client-core/src/lib/scene-morph";
import type { SendCorrelation } from "@musepi/client-core/src/lib/send-identity";
import type { ActiveTool, GuiSessionStore } from "@musepi/client-core/src/lib/session-store";
import { selectPanelTabComponent, selectTranscriptNodeComponents } from "@musepi/client-core/src/lib/slot-core";
import {
	resolveManagedBrowserPanelTab,
	SlotComponentHost,
	SlotComponentMount,
	useExtensionToolViews,
	useExtensionWidgets,
} from "@musepi/client-core/src/lib/slot-host-engine";
import {
	preloadSlotModules,
	useSlotComponents,
	useSlotComponentsByPrefix,
} from "@musepi/client-core/src/lib/slot-registry";
import {
	AGENT_INFO_SURFACE,
	COMPACTION_PANEL_SURFACE,
	compactionTabDescriptor,
	sessionAgentTabDescriptor,
	surfaceById,
	surfaceRequiresSession,
} from "@musepi/client-core/src/lib/surfaces/registry";
import { setDockOpen } from "@musepi/client-core/src/lib/terminal-dock-state";
import { transcriptPathIds } from "@musepi/client-core/src/lib/turn-map-path";
import { type UsePanelTabsResult, usePanelTabs } from "@musepi/client-core/src/lib/use-panel-tabs";
import { usePointerDrag } from "@musepi/client-core/src/lib/use-pointer-drag";
import { useStore } from "@musepi/client-core/src/lib/use-store";
import { morphSurfaceBack, morphSurfaceFrom } from "@musepi/client-core/src/lib/view-transition";
import {
	createIncrementalSpeaker,
	type IncrementalSpeaker,
	speak,
	voiceAvailable,
} from "@musepi/client-core/src/lib/voice";
import {
	createChatQuoteContext,
	type DisplayContext,
	type MessageDisplayContext,
} from "@musepi/client-core/src/messages/display-context";
import { PRESENTED_DELIVERABLES_TYPE, presentedFilesFromEntry } from "@musepi/client-core/src/tool-render/presented";
import { knowledgeShowOf } from "@musepi/client-core/src/tool-render/tools/knowledge";
import {
	BotDirectMessageButton,
	BotDmCapsule,
	BotRoomCapsule,
	DmCloseCapsule,
	DmIslandCloseButton,
	directRoomId,
	ensureDirectRoom,
} from "@musepi/client-ui-agents/src/client/BotDirectMessageButton";
import { BotIntro } from "@musepi/client-ui-agents/src/client/BotIntro";
import { BotEngineBadge } from "@musepi/client-ui-agents/src/client/bot-engine-badge";
import { IslandDeck, type IslandPodModel } from "@musepi/client-ui-agents/src/client/island-deck";
import {
	approvalsIslandPod,
	asksIslandPod,
	connectionIslandPod,
	groupGoalIslandPod,
	groupHoldIslandPod,
	helpersIslandPod,
	type IslandMemoryReview,
	type IslandPendingLearning,
	type IslandWorkView,
	jobsIslandPod,
	learningIslandPod,
	memoryIslandPod,
	memoryReviewIslandPod,
	sessionGoalIslandPod,
	todoIslandPod,
	worksIslandPod,
} from "@musepi/client-ui-agents/src/client/island-pods";
import { RoomFaceStack } from "@musepi/client-ui-agents/src/client/RoomFaceStack";
import type { RoomSettingsValue } from "@musepi/client-ui-agents/src/client/RoomSettingsPane";
import { useSessionTodos } from "@musepi/client-ui-agents/src/client/use-session-todos";
import { COMPOSER_BAR_SLOT } from "@musepi/client-ui-composer/client";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import type { CreationMessage } from "@musepi/client-ui-composer/src/composer/CreationModeRow";
import { flushPendingConnectorSelection } from "@musepi/client-ui-composer/src/composer/connector-panel";
import type { GoalDetail } from "@musepi/client-ui-composer/src/composer/goal-detail-card";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import type { SessionMemoryMode } from "@musepi/client-ui-composer/src/composer/MemoryModePicker";
import type { ReminderRow } from "@musepi/client-ui-composer/src/composer/RemindersPanel";
import { SessionComposer, type SessionComposerProps } from "@musepi/client-ui-composer/src/composer/SessionComposer";
import type { ThinkingLevel } from "@musepi/client-ui-composer/src/composer/ThinkingSelector";
import { CONVERSATION_CHAT_NODE_SLOT } from "@musepi/client-ui-conversation/client";
import { AskPopover } from "@musepi/client-ui-conversation/src/client/AskPopover";
import { BtwFloatingCard } from "@musepi/client-ui-conversation/src/client/BtwFloatingCard";
import { ChatDropAnchor } from "@musepi/client-ui-conversation/src/client/ChatDropAnchor";
import { ChatFind, type FindHit } from "@musepi/client-ui-conversation/src/client/ChatFind";
import { ContextMenu, type ContextMenuItem } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { MaximizedSessionCapsule } from "@musepi/client-ui-conversation/src/client/MaximizedSessionCapsule";
import {
	closeMemorySummaryDialog,
	MemoryDialog,
	openMemorySummaryDialog,
} from "@musepi/client-ui-conversation/src/client/MemoryDialog";
import { MessageTreeButton } from "@musepi/client-ui-conversation/src/client/MessageTree";
import { SaveImageDialog } from "@musepi/client-ui-conversation/src/client/SaveImageDialog";
import { SelectionToolbar } from "@musepi/client-ui-conversation/src/client/SelectionToolbar";
import {
	SessionArtifactPreviewDialog,
	type SessionArtifactPreviewRequest,
} from "@musepi/client-ui-conversation/src/client/SessionArtifactPreviewDialog";
import { type BreadcrumbSegment, SessionTreeNav } from "@musepi/client-ui-conversation/src/client/SessionTreeNav";
import {
	secretAnswerToParams,
	secretRequestFromPayload,
} from "@musepi/client-ui-conversation/src/client/secret-wiring";
import {
	SESSION_INFO_DOCK_MIN_ROW_PX,
	SESSION_INFO_PANEL_ROW_PX,
	SessionInfoCard,
	sessionInfoSeat,
} from "@musepi/client-ui-conversation/src/client/session-info-card";
import {
	activeSubagentsOf,
	BotTailDetail,
	WorkbenchTailDetail,
} from "@musepi/client-ui-conversation/src/client/TailPresenceDetail";
import { TerminalPanel } from "@musepi/client-ui-conversation/src/client/TerminalPanel";
import { TurnMapCanvas } from "@musepi/client-ui-conversation/src/client/TurnMapCanvas";
import { TurnNavigator } from "@musepi/client-ui-conversation/src/client/TurnNavigator";
import { PANEL_SHELL_SLOT, PANEL_TAB_SLOT_PREFIX } from "@musepi/client-ui-layout/client";
import { RightRail } from "@musepi/client-ui-layout/src/client/RightRail";
import { DialogFrame, Icon, Reveal, StatusText } from "@musepi/client-ui-primitives";
import { useDeepScrollShadow } from "@musepi/client-ui-primitives/client";
import { SplitterGrip } from "@musepi/client-ui-primitives/src/client/SplitterGrip";
import { onSettingsChanged } from "@musepi/client-ui-settings-form";
import {
	type AttachmentGetResult,
	type AttachmentStatResult,
	type BotIdentity,
	type ChatQuoteAnchor,
	type ContextUsageProjection,
	entryStartMs,
	type OfficeQuoteAnchor,
	type PdfQuoteAnchor,
	type SessionEntry,
	type SessionModeProjection,
} from "@musepi/pi-wire";
import { Info as InfoIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import {
	startTransition,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { BotDmOverlay } from "./BotDmOverlay";
import { useVoiceCall } from "./use-voice-call";

type HeroComposerProps = ComponentProps<typeof HeroComposer>;
type ChatComposerProps = ({ mode?: "session" } & SessionComposerProps) | ({ mode: "hero" } & HeroComposerProps);

/** Stable empty map for the desktop preview before a session store lands. */
const EMPTY_ACTIVE_TOOLS: ReadonlyMap<string, never> = new Map<string, never>();

/** session.history 分页响应，供 store 按需请求下一页。 */
interface HistoryPage {
	entries: SessionEntry[];
	hasMore: boolean;
	remaining: number;
	/** 显式下一锚点(P0-3):整页重叠时客户端采用它推进游标。 */
	nextBeforeId?: string | null;
	/** 游标失效(P0-3):daemon 不再回退到最新页,客户端据此停止分页。 */
	stale?: boolean;
}

/** "mm:ss" hold time for the pause banner; re-rendered by a 1s tick. */
function formatPauseElapsed(pausedAt: number): string {
	const seconds = Math.max(0, Math.floor((Date.now() - pausedAt) / 1000));
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Leaf a withdrawal's undo should branch back to.
 *
 *  The leaf is normally the newest entry. Two shapes are not addressable by
 *  `session.branchAt` and made the dock's undo look dead:
 *  - the optimistic echo row (`user:optimistic-N`) exists only in this client,
 *    so the daemon answers `Unknown message`;
 *  - a "root" pin has no leaf at all, so there is nothing to go back to. */
function undoLeafTarget(entries: readonly SessionEntry[], leafKey: string | "root" | null): string | null {
	if (leafKey === "root") return null;
	if (leafKey) return leafKey;
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const id = (entries[index] as { id?: unknown }).id;
		if (typeof id === "string" && !id.startsWith("user:optimistic-")) return id;
	}
	return null;
}

/**
 * `display.liveActivityRows` → the row count the transcript wants.
 *
 * The setting is a NAMED choice ("all" | "3" | "5" | "7" | "10"), not a bare
 * integer: "0" reads to a user as "show nothing" rather than "no limit", and an
 * enum also stops a typo from blanking the running turn. `0` is what the
 * transcript means by unlimited.
 */
export function activityRowsToNumber(value: unknown): number {
	if (typeof value !== "string") return 0;
	if (value === "all") return 0;
	const n = Number.parseInt(value, 10);
	return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Center pane — ONE rounded floating surface hosting two scenes:
 *  - welcome (no session): greeting, watermark, centered composer with
 *    border-beam glow; fades/zooms out when a session appears.
 *  - session: header (title/status + terminal & right-panel toggles in
 *    the top-right), transcript with the session-bound
 *    ContextPanel nested beneath it, bottom composer, optional dock.
 *
 * Immersive layout: the session-bound right panel lives INSIDE this
 * surface; the global session sidebar stays a separate full-height pane
 * whose controls float on the boundary next to this surface.
 */

function openChatViewBrowserPanel(panelTabs: UsePanelTabsResult, sessionId: string | null, forceNew = false): void {
	const managed = resolveManagedBrowserPanelTab({ forceNew, sessionId });
	const existing = panelTabs.tabs.find(tab => tab.surface === "browser" && tab.target === managed.id);
	panelTabs.open(browserPanelDescriptor(managed, t("tools.browserEmptyTab")), {
		column: existing?.column,
		maxPerSurface: Number.POSITIVE_INFINITY,
	});
}

/** Exit window shared by both session-info seats (matches the card's 180ms
 *  entrance and the right panel's 220ms width fold). */
const SESSION_INFO_SEAT_EXIT_MS = 180;

/** Focus-mode composer morph. The surface changes shape — a compact box
 *  becomes a full-height editor — so it uses a spring, like every other
 *  morph in the app. CRITICALLY DAMPED (bounce 0), not the 6% overshoot this
 *  used to carry: the composer is bottom-anchored, so an overshooting height
 *  pushes its top edge past the surface it is growing into and the settle
 *  reads as a bump against the window edge. The welcome form morphs on a
 *  zero-overshoot 280ms curve and both states must read the same.
 *  The curve is sampled from the shared spring resource AT MODULE LOAD, so
 *  there is no hardcoded copy of the stops to drift out of sync. */
const COMPOSER_MORPH_MS = 280;
const COMPOSER_MORPH_EASING = springEasing(
	{ visualDuration: COMPOSER_MORPH_MS / 1000, bounce: 0 },
	16,
	COMPOSER_MORPH_MS,
);

/**
 * Keep a node mounted for one exit animation. `open` mounts on the next
 * render; closing flips `closing` and unmounts after the exit window, so CSS
 * can play the reverse animation instead of the node disappearing between
 * frames. Motion-off collapses the window to 0ms — no invisible delay.
 */
function useExitPresence(open: boolean, exitMs: number): { mounted: boolean; closing: boolean } {
	const [mounted, setMounted] = useState(open);
	const [closing, setClosing] = useState(false);
	useEffect(() => {
		if (open) {
			setMounted(true);
			setClosing(false);
			return;
		}
		if (!mounted) return;
		const reduced = motionDisabled();
		setClosing(true);
		const timer = window.setTimeout(
			() => {
				setMounted(false);
				setClosing(false);
			},
			reduced ? 0 : exitMs,
		);
		return () => window.clearTimeout(timer);
	}, [open, exitMs, mounted]);
	return { mounted, closing };
}

/** Terminal dock resize bounds — one source for the pointer drag, the
 *  keyboard step and the persisted right-dock width. */
const TERMINAL_DOCK_HEIGHT_MIN = 96;
const TERMINAL_DOCK_HEIGHT_MAX = 480;
const TERMINAL_DOCK_RIGHT_WIDTH_MIN = 240;
const TERMINAL_DOCK_RIGHT_WIDTH_MAX = 720;

function clampDockHeight(height: number): number {
	return Math.min(TERMINAL_DOCK_HEIGHT_MAX, Math.max(TERMINAL_DOCK_HEIGHT_MIN, height));
}

function clampDockRightWidth(width: number): number {
	return Math.min(TERMINAL_DOCK_RIGHT_WIDTH_MAX, Math.max(TERMINAL_DOCK_RIGHT_WIDTH_MIN, width));
}

/**
 * 消息流顶部预留的头部带(px)。`.gui-chat-column .gui-transcript` 的
 * padding-top 与它同名同值(gui-chat.css,由 transcript-top-fade.test 守住):
 * 内容在这段距离内还没滑到头部行之下,顶部羽化不得出现——否则那条 56px
 * 的带子整块盖在空白头部带上,读成容器上边缘的高亮。
 */
export const TRANSCRIPT_HEAD_INSET = 52;

/** Module-level frozen object: two hooks compare deps by reference, and an
 *  inline object would re-attach every render. */

/**
 * Message-layout fallback chain: on bot/room lanes the bot-dedicated value
 * wins, then the global `chat.messageLayout`, then the lane default (bubble
 * for bot/room voices, flat for the workbench). The workbench never reads
 * the bot-dedicated value. Invalid stored values fall through, never win.
 */
export function resolveMessageLayout(input: {
	botConfigured?: unknown;
	configured?: unknown;
	isBotLane: boolean;
}): "bubble" | "flat" {
	const valid = (value: unknown): "bubble" | "flat" | undefined =>
		value === "bubble" || value === "flat" ? value : undefined;
	return (
		(input.isBotLane ? valid(input.botConfigured) : undefined) ??
		valid(input.configured) ??
		(input.isBotLane ? "bubble" : "flat")
	);
}

interface OpenTurnTraceState {
	snapshot: TurnTrace;
	target?: TurnTraceTarget;
	sessionId: string | null;
}

/** Keeps the 1s `useWorkingNow` tick scoped to the open trace dialog so a
 *  live trace refreshes smoothly without re-rendering all of `ChatView`. */
function LiveTurnTracePanel({
	state,
	entries,
	activeTools,
	working,
	streaming,
	onClose,
}: {
	state: OpenTurnTraceState;
	entries: readonly SessionEntry[];
	activeTools: ReadonlyMap<string, ActiveTool>;
	working: boolean;
	streaming: boolean;
	onClose(): void;
}): ReactNode {
	const endIdx = state.target ? resolveTurnTraceEndIdx(entries, state.target) : -1;
	const isLive = Boolean(working && state.target?.live && endIdx === entries.length - 1);
	const now = useWorkingNow(isLive);
	const activeList = useMemo(() => (isLive ? [...activeTools.values()] : []), [isLive, activeTools]);
	const trace = useMemo(() => {
		if (!state.target || endIdx < 0) return state.snapshot;
		return (
			buildTurnTrace(
				entries,
				state.target.startIdx,
				endIdx,
				isLive ? { now, streaming, active: activeList } : undefined,
			) ?? state.snapshot
		);
	}, [state.target, state.snapshot, entries, endIdx, isLive, now, streaming, activeList]);
	return <TurnTracePanel trace={trace} onClose={onClose} />;
}

export function ChatView({
	store,
	rpc,
	readOnly = false,
	mini = false,
	parentSession,
	onOpenParentSession,
	onOpenSession,
	onSend,
	onStop,
	onDecideApproval,
	onAllowApprovalForSession,
	onAlwaysAllowApproval,
	onForkSession,
	modes,
	agentPreset,
	onModeChange,
	memoryMode,
	onMemoryModeChange,
	/** M3.7a(v2 修订):design 模式内联形态的发送管线 —— 透传给欢迎页 composer。 */
	onDesignSubmit,
	defaultModelId,
	presetThinkingLevel,
	busy,
	project,
	onProject,
	daemonUrl,
	remoteHosts,
	onSwitchDevice,
	onAddDevice,
	onSubmitNewSession,
	rightPanelOpen,
	onOpenFileInPanel,
	renderMcpApp,
	renderMcpAppPanel,
	focusedPanelSessionId,
	onAddProvider,
	onOpenSettings,
	onToggleRightPanel,
	onExpandRightPanel,
	panelSelectRequest,
	terminalOpen,
	onCloseTerminal,
	onToggleTerminal,
	focusMode,
	onToggleFocus,
	paused,
	pausedAt,
	onResume,
	reminders,
	onSelectReminder,
	onMarkAllRead,
	sessionLoading,
	sessionLoadingStage,
	asks = [],
	onAskAnswer,
	mcpAuth,
	onMcpAuthAuthorize,
	onMcpAuthCancel,
	onMcpAuthDismiss,
	onOpenSettingsSection,
	sessionTitle,
	sessionInfoOpen = false,
	onToggleSessionInfo,
	connectionState,
	onReconnect,
	interruptedBanner,
	renderComposer,
	renderBotManagePane,
	useExtensionScrollbarSkins: useScrollbarSkins = () => {},
}: {
	store: GuiSessionStore | null;
	rpc: RpcClient;
	/** 顾问 transcript 只读态（session.tree 行的 advisor 标记传入）：
	 *  转录照常浏览，输入区替换为只读说明条，禁止发送。 */
	readOnly?: boolean;
	/** 纯聊天表面（Electron mini 窗）：右侧 rail 与面板是工作区 chrome，
	 *  mini 窗只保留 transcript + composer，两者都不渲染。 */
	mini?: boolean;
	/** 当前会话的父会话(fork 来源 / 子代理宿主)——非空时会话卡顶部行左缘
	 * 渲染「父级」返回按钮。 */
	parentSession?: { id: string; label: string | null } | null;
	/** 切换主视图到父会话。 */
	onOpenParentSession?(id: string): void;
	/** 切换主视图到任意会话(子会话行点击)——app.tsx 的 openSession。 */
	onOpenSession?(id: string): void;
	onSend(
		text: string,
		images?: { type: "image"; data: string; mimeType: string }[],
		deliverAs?: "prompt" | "steer" | "followUp",
		displayContext?: MessageDisplayContext,
		videos?: { type: "video"; mimeType: string; url?: string; data?: string }[],
		/** Branch parent the prompt attaches under; the optimistic echo needs
		 *  it so the transcript keeps one active path after a rewind. */
		parentId?: string | null,
		/** Send identity minted by the composer before the DOM changed; the
		 *  optimistic row and the RPC share it. */
		correlation?: SendCorrelation,
	): void;
	onStop(): void;
	onDecideApproval(requestId: string, approved: boolean, note?: string): void;
	onAllowApprovalForSession?(requestId: string, tool: string, note?: string): void;
	/** Persistent folder-grant answer (#W360 item 1): approve once and store
	 *  the grant for future sessions. Only invoked when the request carries
	 *  an alwaysAllow offer. */
	onAlwaysAllowApproval?(requestId: string): void;
	/** Open a forked session (session.forkAt result) — switches the UI to
	 *  the new branch and refreshes the tree. */
	onForkSession?(sessionId: string): Promise<void> | void;
	/** @deprecated The session composer no longer seeds a model — a live
	 *  session reads its own model and the agent info tab owns the switch.
	 *  Kept on the prop surface for the app's handoff wiring. */
	presetModelId?: string | null;
	/** Welcome 预设(mode)chip(welcome 场景;modes 未传则不渲染,见 Composer)。 */
	modes?: { id: string; label: string }[] | null;
	agentPreset?: string | null;
	onModeChange?(id: string | null): void;
	memoryMode?: SessionMemoryMode;
	onMemoryModeChange?(mode: SessionMemoryMode): void;
	/** M3.7a design 模式内联形态(§2.4):session.create + projectMetadata 管线。 */
	onDesignSubmit?(metadata: Record<string, unknown>, message?: CreationMessage): Promise<boolean>;
	/** The DEFAULT-role model (modelRoles.default): the welcome composer's
	 *  resting preselect for NEW sessions. Separate from presetModelId so
	 *  opening/switching sessions never changes what the welcome shows. */
	defaultModelId?: string | null;
	/** Daemon thinking default (boot snapshot) for the welcome composer. */
	presetThinkingLevel?: ThinkingLevel | null | undefined;
	/** Welcome scene (before the first session of the run). */
	busy: boolean;
	project: string | null;
	onProject(action: "folder" | "remote" | "none" | string): void;
	daemonUrl?: string;
	remoteHosts?: readonly RemoteHost[];
	onSwitchDevice?(host: RemoteHost | null): void;
	onAddDevice?(): void;
	onSubmitNewSession(
		text: string,
		opts?: {
			thinkingLevel?: ThinkingLevel | null;
			modelId?: string | null;
			images?: { type: "image"; data: string; mimeType: string }[];
			videos?: { type: "video"; mimeType: string; url?: string; data?: string }[];
			/** Armed welcome mode chips: applied to the session the first
			 *  prompt creates (goal: the prompt text becomes the objective). */
			planMode?: boolean;
			goalMode?: boolean;
		},
	): void;
	/** Process-global agent freeze (TUI /pause parity): banner over the
	 *  transcript while engaged, with a live hold timer. */
	paused?: boolean;
	pausedAt?: number | null;
	onResume?(): void;
	/** Session-bound right panel (context/files/terminal tools),
	 * "打开标签页" style — nested under the transcript inside this surface. */
	rightPanelOpen: boolean;
	/** Reveal a file in the right panel: the caller (App) opens the panel;
	 *  ChatView relays the path into the ContextPanel/FilePane preview. */
	onOpenFileInPanel?(path: string): void;
	/** Optional host renderer for hoisted MCP App (`ui://`) tool results. */
	renderMcpApp?: (meta: McpAppToolCardMeta) => ReactNode;
	/** Optional renderer for a named MCP App tab (`mcp-app:<server>/<tool>`) in the right panel. */
	renderMcpAppPanel?: (appKey: string) => ReactNode;
	/** Active split-pane session id; when set, right-panel tabs follow this session instead of the primary store. */
	focusedPanelSessionId?: string | null;
	/** 添加新提供商 menu action (composer model menu) — opens the
	 *  settings providers page. */
	onAddProvider?(): void;
	/** Open the settings surface at a section (tool-card "fix this in
	 *  settings" actions, e.g. web search provider failures). */
	onOpenSettings?(section?: string): void;
	/** Right-edge rail (RightRail) fold toggle — expands/collapses the
	 *  ContextPanel (app owns the persisted state). */
	onToggleRightPanel?(): void;
	/** Right-edge rail: expand the panel without toggling when a tool icon
	 *  is picked while the panel is collapsed. */
	onExpandRightPanel?(): void;
	/** ⌘1..8 surface jump (design-doc遗留项落地): App turns the shortcut
	 *  into a select request carrying a nonce; the nonce bump re-fires the
	 *  effect even when the same surface is requested twice. */
	panelSelectRequest?: { id: string; nonce: number } | null;
	terminalOpen: boolean;
	/** Last terminal tab closed → fold the dock (TerminalPanel onAllClosed). */
	onCloseTerminal?(): void;
	/** Right-rail terminal toggle: the rail button replaces the old
	 *  header one (the header keeps none). */
	onToggleTerminal?(): void;
	/** Focus mode: composer fills the surface. */
	focusMode: boolean;
	onToggleFocus(): void;
	/** Welcome-scene reminders (kimi 实时提醒 parity): background-working +
	 *  completed-unread sessions below the empty composer. */
	reminders?: readonly ReminderRow[];
	onSelectReminder?(sessionId: string): void;
	onMarkAllRead?(): void;
	/** Legacy boolean cold-open indicator; prefer `sessionLoadingStage`. */
	sessionLoading?: boolean;
	/** Two-stage session loading transition: `"hairline"` (0–200ms razor-thin
	 *  top progress bar only) → `"skeleton"` (>200ms in-flow conversation
	 *  skeleton inside the transcript area, zero frosted curtain). */
	sessionLoadingStage?: "idle" | "hairline" | "skeleton";
	/** Pending ask questions (TUI ask parity), oldest first. The daemon can
	 *  park several at once; the dock shows every one that belongs to this
	 *  session, and each card answers its own request via onAskAnswer
	 *  (session.askAnswer). */
	asks?: readonly AskRequest[];
	onAskAnswer?(requestId: string, answer: AskAnswer): void;
	/** Pending MCP authorization: a tool call parked on a server's browser
	 *  grant. Same slot as the ask card — placement belongs to this container,
	 *  not to the card. */
	mcpAuth?: (McpAuthRequest & { state?: McpAuthCardState; error?: string }) | null;
	onMcpAuthAuthorize?(request: McpAuthRequest): void;
	onMcpAuthCancel?(request: McpAuthRequest): void;
	onMcpAuthDismiss?(request: McpAuthRequest): void;
	/** Open a settings section from inside the conversation (a saved
	 *  credential's way into the vault). Absent hides that action. */
	onOpenSettingsSection?(section: string): void;
	/** Session title shown in the floating session info card (app.tsx owns the
	 *  session label; the card is the collapsed right panel's stand-in). */
	sessionTitle?: string | null;
	/** Session info card visibility (app.tsx persists one choice per session). */
	sessionInfoOpen?: boolean;
	onToggleSessionInfo?(): void;
	/** Daemon connection state for the island connection pod; absent or
	 *  "open" shows nothing. */
	connectionState?: "idle" | "connecting" | "open" | "closed";
	onReconnect?(): void;
	/** Session-level interrupted banner rendered inside the chat column below the header row. */
	interruptedBanner?: ReactNode;
	/** Host-composer renderer injected by the desktop shell (the draft /
	 *  attachment handoff and host-module registration live in the desktop
	 *  wrapper). Absent renders the package SessionComposer directly. */
	renderComposer?(props: ChatComposerProps): ReactNode;
	/** Desktop bot-manage pane renderer, forwarded into the panel-shell
	 *  payload (see PanelShellProps.renderBotManagePane). */
	renderBotManagePane?(props: BotManagePaneProps): ReactNode;
	/** Scrollbar-skin publishing hook injected by the desktop shell (the
	 *  skins registry lives in ui-theme, which client-core cannot depend on
	 *  without a cycle). Absent = skins are not published from this surface. */
	useExtensionScrollbarSkins?(rpc: RpcClient | null): void;
}): ReactNode {
	const noopSubscribe = (): (() => void) => () => {};
	const snap = useStore(
		store ? store.subscribe.bind(store) : noopSubscribe,
		store ? store.getSnapshot.bind(store) : () => null,
	);
	// 扩展 per-tool 渲染器(registerToolView):
	// 注册进 peer-client tool-render 外部表,transcript 按工具名分派。
	useExtensionToolViews(rpc);
	// Widget types contributed by plugins (registerWidget): compile the card
	// renderer and register it beside the built-in widget types.
	useExtensionWidgets(rpc);
	// Scrollbar skins contributed by theme bundles (registerScrollbarSkin):
	// publish them into the shared skin registry the floating rail reads.
	useScrollbarSkins(rpc);
	// Presentation switches (widget/board) must apply without a restart: after
	// any settings write, ask the daemon to drop tools that are now disabled.
	useEffect(() => {
		const sessionId = store?.sessionId;
		if (!rpc || !sessionId) return;
		const sync = (): void => {
			void rpc.request("session.toolGates", { sessionId }).catch(() => {});
		};
		return onSettingsChanged(sync);
	}, [rpc, store?.sessionId]);
	// Secret request cards: the daemon pushes `secret-request` on this
	// session's stream. Requests stay independent per requestId (parallel
	// tool calls can raise several); the value never enters the store —
	// SecretCard holds it for the duration of the input and answers through
	// secret.answer.
	const [secretRequests, setSecretRequests] = useState<readonly SecretRequest[]>([]);
	// Requests this window has already answered. The daemon broadcasts
	// `secret-request-end` to every subscriber — including this one, one
	// batcher beat after the RPC result. Those local ids keep their resolved
	// line until SecretCard's linger calls onSettled; only foreign ends
	// (another device answered, or the ten-minute timeout) drop a card.
	const answeredSecretRequestsRef = useRef<Set<string>>(new Set());
	useEffect(() => {
		const sessionId = store?.sessionId;
		return rpc.addEventListener(event => {
			// Own session only: an envelope without a session id is not this
			// chat's request, and a foreign session gets its own card.
			if (!sessionId || event.sessionId !== sessionId) return;
			if (event.kind === "secret-request") {
				const next = secretRequestFromPayload(event.payload);
				if (!next) return;
				// A subscribe replay of a request already on screen keeps one card.
				setSecretRequests(current =>
					current.some(item => item.requestId === next.requestId) ? current : [...current, next],
				);
				// Centre mirror + stamped note (the approval twin): the card
				// stays the only place a secret VALUE can be typed; the note
				// carries identity only, so the ask is findable from anywhere.
				secretRequestRegistry.register(next);
				const secretKey = `secret:${sessionId}:${next.requestId}`;
				if (!findNotificationHistoryBySource(secretKey)) {
					dispatchNotification(
						"question",
						{ lastMessage: next.name },
						{
							sessionId,
							meta: { secretRequestId: next.requestId },
							details: next.purpose,
							dedupeKey: secretKey,
						},
					);
				}
				return;
			}
			// Another device answered, or the request timed out as cancel.
			if (event.kind === "secret-request-end") {
				const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
				// A locally answered request keeps its settled line — the end
				// broadcast for it is this window's own write coming back.
				if (typeof requestId === "string" && !answeredSecretRequestsRef.current.has(requestId)) {
					setSecretRequests(current => current.filter(item => item.requestId !== requestId));
					secretRequestRegistry.unregister(requestId);
				}
			}
		});
	}, [rpc, store?.sessionId]);
	const answerSecret = useCallback(
		async (answer: SecretAnswer): Promise<void> => {
			// Mark before the send: the end broadcast can arrive before the RPC
			// response resolves, so marking on success would race the card off
			// screen. Failure rolls the mark back.
			answeredSecretRequestsRef.current.add(answer.requestId);
			try {
				await rpc.request("secret.answer", secretAnswerToParams(answer));
			} catch (err) {
				answeredSecretRequestsRef.current.delete(answer.requestId);
				throw err;
			}
			secretRequestRegistry.unregister(answer.requestId);
		},
		[rpc],
	);
	// Connector request cards: the agent asked for an app it is not connected
	// to. Same shape and lifecycle as the secret card — independent per
	// requestId, settled through `connector.request.answer`, and only this
	// session's stream is read.
	const [connectorRequests, setConnectorRequests] = useState<readonly ConnectorRequest[]>([]);
	const answeredConnectorRequestsRef = useRef<Set<string>>(new Set());
	useEffect(() => {
		const sessionId = store?.sessionId;
		return rpc.addEventListener(event => {
			if (!sessionId || event.sessionId !== sessionId) return;
			if (event.kind === "connector-request") {
				const payload = event.payload as Partial<ConnectorRequest> | undefined;
				if (
					!payload ||
					typeof payload.requestId !== "string" ||
					typeof payload.id !== "string" ||
					typeof payload.name !== "string" ||
					typeof payload.purpose !== "string" ||
					(payload.authMode !== "oauth" && payload.authMode !== "none" && payload.authMode !== "token")
				) {
					return;
				}
				const next: ConnectorRequest = {
					requestId: payload.requestId,
					id: payload.id,
					name: payload.name,
					purpose: payload.purpose,
					authMode: payload.authMode,
				};
				setConnectorRequests(current =>
					current.some(item => item.requestId === next.requestId) ? current : [...current, next],
				);
				connectorRequestRegistry.register(next);
				const connectorKey = `connector:${sessionId}:${next.requestId}`;
				if (!findNotificationHistoryBySource(connectorKey)) {
					dispatchNotification(
						"question",
						{ lastMessage: next.name },
						{
							sessionId,
							meta: { connectorRequestId: next.requestId },
							details: next.purpose,
							dedupeKey: connectorKey,
						},
					);
				}
				return;
			}
			if (event.kind === "connector-request-end") {
				const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
				if (typeof requestId === "string" && !answeredConnectorRequestsRef.current.has(requestId)) {
					setConnectorRequests(current => current.filter(item => item.requestId !== requestId));
					connectorRequestRegistry.unregister(requestId);
				}
			}
		});
	}, [rpc, store?.sessionId]);
	// Mail send confirmations: same lifecycle as secret/connector — the
	// daemon parks the send on this session's stream, the card decides, and
	// `mail.sendAnswer` settles it (the actual SMTP send happens daemon-side
	// only after a "send" decision). The centre mirror stamps the same way.
	const [mailSendRequests, setMailSendRequests] = useState<readonly MailSendRequest[]>([]);
	const answeredMailSendRequestsRef = useRef<Set<string>>(new Set());
	useEffect(() => {
		const sessionId = store?.sessionId;
		return rpc.addEventListener(event => {
			if (!sessionId || event.sessionId !== sessionId) return;
			if (event.kind === "mail-send-request") {
				const payload = event.payload as Partial<MailSendRequest> | undefined;
				if (
					!payload ||
					typeof payload.requestId !== "string" ||
					typeof payload.from !== "string" ||
					typeof payload.subject !== "string" ||
					typeof payload.text !== "string" ||
					!Array.isArray(payload.to)
				) {
					return;
				}
				const next: MailSendRequest = {
					requestId: payload.requestId,
					accountKind: payload.accountKind === "bot" ? "bot" : "user",
					from: payload.from,
					to: payload.to.filter((address): address is string => typeof address === "string"),
					subject: payload.subject,
					text: payload.text,
					...(typeof payload.tag === "string" ? { tag: payload.tag } : {}),
					attachmentNames: Array.isArray(payload.attachmentNames)
						? payload.attachmentNames.filter((name): name is string => typeof name === "string")
						: [],
					...(typeof payload.botId === "string" ? { botId: payload.botId } : {}),
				};
				setMailSendRequests(current =>
					current.some(item => item.requestId === next.requestId) ? current : [...current, next],
				);
				mailSendRequestRegistry.register({ ...next, sessionId });
				const mailKey = `mail-send:${sessionId}:${next.requestId}`;
				if (!findNotificationHistoryBySource(mailKey)) {
					dispatchNotification(
						"question",
						{ lastMessage: next.subject },
						{
							sessionId,
							meta: { mailSendRequestId: next.requestId },
							details: `${next.from} → ${next.to.join(", ")}`,
							dedupeKey: mailKey,
						},
					);
				}
				return;
			}
			if (event.kind === "mail-send-request-end") {
				const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
				if (typeof requestId === "string" && !answeredMailSendRequestsRef.current.has(requestId)) {
					setMailSendRequests(current => current.filter(item => item.requestId !== requestId));
					mailSendRequestRegistry.unregister(requestId);
				}
			}
		});
	}, [rpc, store?.sessionId]);
	// Computer hand-offs: the bot parked its run on a step only the person
	// can finish. Same lifecycle as the mail card — the centre mirrors it,
	// the decision goes back over `computer.handoffAnswer`.
	const [computerHandoffsState, setComputerHandoffsState] = useState<readonly ComputerHandoffRequest[]>([]);
	const answeredComputerHandoffsRef = useRef<Set<string>>(new Set());
	useEffect(() => {
		const sessionId = store?.sessionId;
		return rpc.addEventListener(event => {
			if (!sessionId || event.sessionId !== sessionId) return;
			if (event.kind === "computer-handoff-request") {
				const payload = event.payload as Partial<ComputerHandoffRequest> | undefined;
				if (!payload || typeof payload.requestId !== "string" || typeof payload.reason !== "string") return;
				const next: ComputerHandoffRequest = {
					requestId: payload.requestId,
					reason: payload.reason,
					...(typeof payload.botId === "string" ? { botId: payload.botId } : {}),
				};
				setComputerHandoffsState(current =>
					current.some(item => item.requestId === next.requestId) ? current : [...current, next],
				);
				computerHandoffRegistry.register({ ...next, sessionId });
				const handoffKey = `computer-handoff:${sessionId}:${next.requestId}`;
				if (!findNotificationHistoryBySource(handoffKey)) {
					dispatchNotification(
						"question",
						{ lastMessage: next.reason },
						{
							sessionId,
							meta: {
								computerHandoffRequestId: next.requestId,
								...(next.botId ? { member: next.botId } : {}),
							},
							details: next.reason,
							dedupeKey: handoffKey,
						},
					);
				}
				return;
			}
			if (event.kind === "computer-handoff-request-end") {
				const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
				if (typeof requestId === "string" && !answeredComputerHandoffsRef.current.has(requestId)) {
					setComputerHandoffsState(current => current.filter(item => item.requestId !== requestId));
					computerHandoffRegistry.unregister(requestId);
				}
			}
		});
	}, [rpc, store?.sessionId]);
	const answerComputerHandoff = useCallback(
		async (request: ComputerHandoffRequest, decision: ComputerHandoffDecision): Promise<void> => {
			answeredComputerHandoffsRef.current.add(request.requestId);
			try {
				await rpc.request("computer.handoffAnswer", {
					requestId: request.requestId,
					decision,
					sessionId: store?.sessionId,
				});
			} catch (err) {
				answeredComputerHandoffsRef.current.delete(request.requestId);
				throw err;
			}
			computerHandoffRegistry.unregister(request.requestId);
		},
		[rpc, store?.sessionId],
	);
	// One-time verification codes: the daemon holds the value; the card sends
	// it straight to `code.answer`, never into the session store/transcript.
	const [oneTimeCodeRequests, setOneTimeCodeRequests] = useState<readonly OneTimeCodeRequest[]>([]);
	const answeredOneTimeCodeRequestsRef = useRef<Set<string>>(new Set());
	useEffect(() => {
		const sessionId = store?.sessionId;
		return rpc.addEventListener(event => {
			if (!sessionId || event.sessionId !== sessionId) return;
			if (event.kind === "code-request") {
				const payload = event.payload as Partial<OneTimeCodeRequest> | undefined;
				if (
					!payload ||
					typeof payload.requestId !== "string" ||
					typeof payload.purpose !== "string" ||
					typeof payload.origin !== "string"
				) {
					return;
				}
				const next: OneTimeCodeRequest = {
					requestId: payload.requestId,
					purpose: payload.purpose,
					origin: payload.origin,
				};
				setOneTimeCodeRequests(current =>
					current.some(item => item.requestId === next.requestId) ? current : [...current, next],
				);
				return;
			}
			if (event.kind === "code-request-end") {
				const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
				if (typeof requestId === "string" && !answeredOneTimeCodeRequestsRef.current.has(requestId)) {
					setOneTimeCodeRequests(current => current.filter(item => item.requestId !== requestId));
				}
			}
		});
	}, [rpc, store?.sessionId]);
	const answerOneTimeCode = useCallback(
		async (requestId: string, answer: OneTimeCodeAnswer): Promise<void> => {
			answeredOneTimeCodeRequestsRef.current.add(requestId);
			try {
				await rpc.request("code.answer", {
					requestId,
					action: answer.action,
					...(answer.action === "save" ? { value: answer.value } : {}),
				});
			} catch (err) {
				answeredOneTimeCodeRequestsRef.current.delete(requestId);
				throw err;
			}
		},
		[rpc],
	);
	// Browser hand-off: same per-session lifecycle as the computer hand-off;
	// taking over is a real managed-browser ownership handoff (see below).
	const [browserHandoffsState, setBrowserHandoffsState] = useState<readonly BrowserHandoffRequest[]>([]);
	const answeredBrowserHandoffsRef = useRef<Set<string>>(new Set());
	const takenOverTabsRef = useRef<Map<string, string>>(new Map());
	useEffect(() => {
		const sessionId = store?.sessionId;
		return rpc.addEventListener(event => {
			if (!sessionId || event.sessionId !== sessionId) return;
			if (event.kind === "browser-handoff") {
				const payload = event.payload as Partial<BrowserHandoffRequest> | undefined;
				if (!payload || typeof payload.requestId !== "string" || typeof payload.reason !== "string") return;
				const next: BrowserHandoffRequest = {
					requestId: payload.requestId,
					reason: payload.reason,
					...(typeof payload.origin === "string" ? { origin: payload.origin } : {}),
					...(typeof payload.botId === "string" ? { botId: payload.botId } : {}),
				};
				setBrowserHandoffsState(current =>
					current.some(item => item.requestId === next.requestId) ? current : [...current, next],
				);
				return;
			}
			if (event.kind === "browser-handoff-end") {
				const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
				if (typeof requestId !== "string") return;
				const tabId = takenOverTabsRef.current.get(requestId);
				if (tabId) {
					takenOverTabsRef.current.delete(requestId);
					// The request ended (timeout / another device): release user control
					// so the agent can drive its tab again when the tool resumes.
					void managedBrowser.handBackAgentTab(tabId).catch(() => {});
				}
				if (!answeredBrowserHandoffsRef.current.has(requestId)) {
					setBrowserHandoffsState(current => current.filter(item => item.requestId !== requestId));
				}
			}
		});
	}, [rpc, store?.sessionId]);
	const answerBrowserHandoff = useCallback(
		async (request: BrowserHandoffRequest, decision: BrowserHandoffDecision): Promise<void> => {
			answeredBrowserHandoffsRef.current.add(request.requestId);
			const tabId = takenOverTabsRef.current.get(request.requestId);
			try {
				// Done or "skip this time": give the tab back to the agent first, so
				// the resumed tool never operates a user-owned tab.
				if (tabId) {
					await managedBrowser.handBackAgentTab(tabId);
					takenOverTabsRef.current.delete(request.requestId);
				}
				await rpc.request("browser.handoffAnswer", {
					requestId: request.requestId,
					decision,
				});
			} catch (err) {
				answeredBrowserHandoffsRef.current.delete(request.requestId);
				throw err;
			}
		},
		[rpc],
	);
	// Per-use confirmation before `fill_card` / `fill_contact` types a saved
	// card or contact into the page. Every call pushes a fresh request; the
	// card answers with a single allow/deny over `credential.useAnswer`.
	const [credentialUseRequests, setCredentialUseRequests] = useState<readonly CredentialUseRequest[]>([]);
	const answeredCredentialUsesRef = useRef<Set<string>>(new Set());
	useEffect(() => {
		const sessionId = store?.sessionId;
		return rpc.addEventListener(event => {
			if (!sessionId || event.sessionId !== sessionId) return;
			if (event.kind === "credential-use-request") {
				const payload = event.payload as Partial<CredentialUseRequest> | undefined;
				if (
					!payload ||
					typeof payload.requestId !== "string" ||
					(payload.kind !== "card" && payload.kind !== "contact") ||
					typeof payload.name !== "string" ||
					typeof payload.origin !== "string" ||
					typeof payload.summary !== "string" ||
					!Array.isArray(payload.fields)
				) {
					return;
				}
				const next: CredentialUseRequest = {
					requestId: payload.requestId,
					kind: payload.kind,
					name: payload.name,
					origin: payload.origin,
					summary: payload.summary,
					fields: payload.fields.filter((field): field is string => typeof field === "string"),
				};
				setCredentialUseRequests(current =>
					current.some(item => item.requestId === next.requestId) ? current : [...current, next],
				);
				return;
			}
			if (event.kind === "credential-use-request-end") {
				const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
				if (typeof requestId === "string" && !answeredCredentialUsesRef.current.has(requestId)) {
					setCredentialUseRequests(current => current.filter(item => item.requestId !== requestId));
				}
			}
		});
	}, [rpc, store?.sessionId]);
	const answerCredentialUse = useCallback(
		async (requestId: string, decision: CredentialUseDecision): Promise<void> => {
			answeredCredentialUsesRef.current.add(requestId);
			try {
				await rpc.request("credential.useAnswer", { requestId, decision });
			} catch (err) {
				answeredCredentialUsesRef.current.delete(requestId);
				throw err;
			}
		},
		[rpc],
	);
	// Local credential proxy collision approvals (W536): a shell request
	// carried an entry's fake value to a target outside its allowlist. The
	// daemon pushes the pending request; the card answers once / add rule /
	// deny over `secret.proxyApprovalAnswer`, and the daemon owns the timeout
	// and the fail-closed "never inject the real value" rule.
	const [proxyApprovals, setProxyApprovals] = useState<readonly SecretProxyApprovalRequest[]>([]);
	const answeredProxyApprovalsRef = useRef<Set<string>>(new Set());
	useEffect(() => {
		setProxyApprovals([]);
		answeredProxyApprovalsRef.current.clear();
	}, [store?.sessionId]);
	useEffect(() => {
		const sessionId = store?.sessionId;
		return rpc.addEventListener(event => {
			if (!sessionId || event.sessionId !== sessionId) return;
			if (event.kind === "secret-proxy-approval") {
				const next = secretProxyApprovalFromPayload(event.payload);
				if (!next) return;
				setProxyApprovals(current =>
					current.some(item => item.requestId === next.requestId) ? current : [...current, next],
				);
				return;
			}
			if (event.kind === "secret-proxy-approval-end") {
				const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
				if (typeof requestId === "string") {
					answeredProxyApprovalsRef.current.delete(requestId);
					setProxyApprovals(current => current.filter(item => item.requestId !== requestId));
				}
			}
		});
	}, [rpc, store?.sessionId]);
	const answerProxyApproval = useCallback(
		async (requestId: string, decision: SecretProxyApprovalDecision): Promise<void> => {
			const sessionId = store?.sessionId;
			answeredProxyApprovalsRef.current.add(requestId);
			try {
				await rpc.request("secret.proxyApprovalAnswer", {
					requestId,
					decision,
					...(sessionId ? { sessionId } : {}),
				});
				setProxyApprovals(current => current.filter(item => item.requestId !== requestId));
			} catch (err) {
				answeredProxyApprovalsRef.current.delete(requestId);
				pushActionToast({ kind: "error", message: t("general.sideSessionError") });
				throw err;
			}
		},
		[rpc, store?.sessionId],
	);
	// Background bot helpers (`run_subagent`, W514): the daemon pushes
	// helper-started / updated / completed on this parent chat's stream and
	// replays the card list on subscribe; cards stay readable after settling.
	const [helperCards, setHelperCards] = useState<readonly HelperCardData[]>([]);
	useEffect(() => {
		const sessionId = store?.sessionId;
		return rpc.addEventListener(event => {
			if (!sessionId || event.sessionId !== sessionId) return;
			if (event.kind !== "helper-started" && event.kind !== "helper-updated" && event.kind !== "helper-completed") {
				return;
			}
			const payload = event.payload as Partial<HelperCardData> | undefined;
			if (
				!payload ||
				typeof payload.helperId !== "string" ||
				!payload.helperId ||
				typeof payload.name !== "string" ||
				typeof payload.task !== "string" ||
				(payload.status !== "running" &&
					payload.status !== "completed" &&
					payload.status !== "failed" &&
					payload.status !== "stopped")
			) {
				return;
			}
			const next: HelperCardData = {
				helperId: payload.helperId,
				name: payload.name,
				task: payload.task,
				status: payload.status,
				...(typeof payload.progress === "string" ? { progress: payload.progress } : {}),
				...(typeof payload.result === "string" ? { result: payload.result } : {}),
			};
			setHelperCards(current => {
				const index = current.findIndex(item => item.helperId === next.helperId);
				if (index < 0) return [...current, next];
				// A late progress frame must never reopen a settled card.
				if (current[index]!.status !== "running" && next.status === "running") return current;
				const copy = current.slice();
				copy[index] = next;
				return copy;
			});
		});
	}, [rpc, store?.sessionId]);
	const stopHelper = useCallback(
		async (helperId: string): Promise<void> => {
			const result = (await rpc.request("helper.stop", {
				helperId,
				sessionId: store?.sessionId,
			})) as { ok?: boolean; error?: string } | undefined;
			if (result && result.ok === false) {
				throw new Error(result.error || "Could not stop the helper.");
			}
		},
		[rpc, store?.sessionId],
	);
	// Conversational mail connect: the bot parks on this card while the
	// person signs in (browser) or types credentials (password card).
	const [mailConnectRequestsState, setMailConnectRequestsState] = useState<readonly MailConnectRequest[]>([]);
	const answeredMailConnectsRef = useRef<Set<string>>(new Set());
	useEffect(() => {
		const sessionId = store?.sessionId;
		return rpc.addEventListener(event => {
			if (!sessionId || event.sessionId !== sessionId) return;
			if (event.kind === "mail-connect-request") {
				const payload = event.payload as Partial<MailConnectRequest> | undefined;
				if (!payload || typeof payload.requestId !== "string") return;
				const next: MailConnectRequest = {
					requestId: payload.requestId,
					mode: payload.mode === "password" ? "password" : "oauth",
					...(payload.provider ? { provider: payload.provider } : {}),
					...(payload.kind ? { kind: payload.kind } : {}),
					...(payload.botId ? { botId: payload.botId } : {}),
					...(payload.clientId ? { clientId: payload.clientId } : {}),
				};
				setMailConnectRequestsState(current =>
					current.some(item => item.requestId === next.requestId) ? current : [...current, next],
				);
				mailConnectRequestRegistry.register({ ...next, sessionId });
				const connectKey = `mail-connect:${sessionId}:${next.requestId}`;
				if (!findNotificationHistoryBySource(connectKey)) {
					dispatchNotification(
						"question",
						{ lastMessage: t("mailConnect.title") },
						{
							sessionId,
							meta: {
								mailConnectRequestId: next.requestId,
								...(next.botId ? { member: next.botId } : {}),
							},
							details: t("mailConnect.title"),
							dedupeKey: connectKey,
						},
					);
				}
				return;
			}
			if (event.kind === "mail-connect-request-end") {
				const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
				if (typeof requestId === "string" && !answeredMailConnectsRef.current.has(requestId)) {
					setMailConnectRequestsState(current => current.filter(item => item.requestId !== requestId));
					mailConnectRequestRegistry.unregister(requestId);
				}
			}
		});
	}, [rpc, store?.sessionId]);
	const beginMailOAuth = useCallback(
		async (request: MailConnectRequest): Promise<{ flowId: string }> => {
			const begun = await rpc.request<{ flowId: string; authUrl: string }>("mail.oauthBegin", {
				provider: request.provider ?? "google",
				...(request.clientId ? { clientId: request.clientId } : {}),
			});
			await openExternalUrl(begun.authUrl).catch(() => {});
			return { flowId: begun.flowId };
		},
		[rpc],
	);
	const pollMailOAuth = useCallback(
		async (flowId: string, request: MailConnectRequest): Promise<MailConnectOAuthOutcome> => {
			const result = await rpc.request<{ status: string; address?: string; error?: string }>("mail.oauthResult", {
				flowId,
			});
			if (result.status === "done") {
				// Mirror flow+address for the centre surface (its Finish
				// button completes the same flow without this chat).
				mailConnectRequestRegistry.register({
					...request,
					sessionId: store?.sessionId,
					flowId,
					address: result.address ?? "",
				});
				return { status: "done", flowId, address: result.address ?? "" };
			}
			if (result.status === "error") return { status: "error", error: result.error ?? "sign-in failed" };
			return { status: "pending" };
		},
		[rpc, store?.sessionId],
	);
	const completeMailOAuth = useCallback(
		async (request: MailConnectRequest, input: { flowId: string; kind: "user" | "bot" }): Promise<void> => {
			answeredMailConnectsRef.current.add(request.requestId);
			try {
				const view = await rpc.request<{ id: string; address: string }>("mail.connectOAuth", {
					flowId: input.flowId,
					kind: input.kind,
				});
				await rpc.request("mail.connectResolve", {
					requestId: request.requestId,
					status: "connected",
					accountId: view.id,
					address: view.address,
					sessionId: store?.sessionId,
				});
			} catch (err) {
				answeredMailConnectsRef.current.delete(request.requestId);
				throw err;
			}
			mailConnectRequestRegistry.unregister(request.requestId);
		},
		[rpc, store?.sessionId],
	);
	const connectMailPassword = useCallback(
		async (request: MailConnectRequest, input: MailConnectPasswordInput): Promise<void> => {
			answeredMailConnectsRef.current.add(request.requestId);
			try {
				await rpc.request("mail.connectPassword", {
					requestId: request.requestId,
					kind: input.kind,
					address: input.address,
					password: input.password,
					...(input.smtpPassword ? { smtpPassword: input.smtpPassword } : {}),
					sessionId: store?.sessionId,
				});
			} catch (err) {
				answeredMailConnectsRef.current.delete(request.requestId);
				throw err;
			}
			mailConnectRequestRegistry.unregister(request.requestId);
		},
		[rpc, store?.sessionId],
	);
	const cancelMailConnect = useCallback(
		async (request: MailConnectRequest): Promise<void> => {
			answeredMailConnectsRef.current.add(request.requestId);
			try {
				await rpc.request("mail.connectResolve", {
					requestId: request.requestId,
					status: "cancelled",
					sessionId: store?.sessionId,
				});
			} catch (err) {
				answeredMailConnectsRef.current.delete(request.requestId);
				throw err;
			}
			mailConnectRequestRegistry.unregister(request.requestId);
		},
		[rpc, store?.sessionId],
	);
	const answerMailSend = useCallback(
		async (request: MailSendRequest, decision: MailSendDecision): Promise<void> => {
			answeredMailSendRequestsRef.current.add(request.requestId);
			try {
				await rpc.request("mail.sendAnswer", {
					requestId: request.requestId,
					decision,
					sessionId: store?.sessionId,
				});
			} catch (err) {
				answeredMailSendRequestsRef.current.delete(request.requestId);
				throw err;
			}
			mailSendRequestRegistry.unregister(request.requestId);
		},
		[rpc, store?.sessionId],
	);
	const answerConnector = useCallback(
		async (request: ConnectorRequest, decision: "connect" | "decline"): Promise<void> => {
			answeredConnectorRequestsRef.current.add(request.requestId);
			try {
				await rpc.request("connector.request.answer", {
					requestId: request.requestId,
					decision,
				});
			} catch (err) {
				answeredConnectorRequestsRef.current.delete(request.requestId);
				throw err;
			}
			connectorRequestRegistry.unregister(request.requestId);
		},
		[rpc],
	);
	// Pause banner hold timer: tick every second while the freeze is engaged
	// so the "paused · mm:ss" clock advances.
	const [, setPauseTick] = useState(0);
	// A branch that ended mid-tool-call gets the TUI's resume warning here. The
	// daemon owns the detection; this re-reads it when the session opens and
	// whenever a turn settles, so a crash-then-reattach still reports it.
	const [pendingToolCalls, setPendingToolCalls] = useState<readonly PendingToolCallWire[] | null>(null);
	const [dismissedPendingCalls, setDismissedPendingCalls] = useState<string | null>(null);
	const sessionIdForPending = store?.sessionId;
	const workingForPending = snap?.working === true;
	useEffect(() => {
		if (!rpc || !sessionIdForPending) {
			setPendingToolCalls(null);
			return;
		}
		let cancelled = false;
		const current = store;
		const check = async (): Promise<void> => {
			try {
				const res = await rpc.request<{ calls: PendingToolCallWire[]; working?: boolean }>(
					"session.pendingToolCalls",
					{ sessionId: sessionIdForPending },
				);
				if (cancelled) return;
				setPendingToolCalls(res?.calls ?? []);
				// The daemon's own flag settles a run state this view inherited
				// from a crashed connection: no agent_end ever arrives, so a
				// reopened store can keep reporting a turn nobody is running.
				if (res?.working === false && current?.getSnapshot().working) current.adoptIdleState();
			} catch {
				if (!cancelled) setPendingToolCalls(null);
			}
		};
		void check();
		// Keep asking while this view believes a turn runs. The stream cannot
		// correct it by itself — the process that would have sent agent_end is
		// gone — and the flag would otherwise pin the stop capsule forever.
		const timer = workingForPending ? setInterval(() => void check(), 5_000) : null;
		return () => {
			cancelled = true;
			if (timer !== null) clearInterval(timer);
		};
	}, [rpc, sessionIdForPending, workingForPending, store]);
	const pendingCallsNotice = useMemo(
		() => (workingForPending ? null : pendingToolCallsNotice(pendingToolCalls ?? [])),
		[workingForPending, pendingToolCalls],
	);
	// Round-activity fold default (settings → 聊天). localStorage events do
	// not fire in the same document, so PrefToggle dispatches the companion
	// event; re-rendering here lets the Transcript reinterpret ALL existing
	// round deviations immediately (no reload / no migration).
	const [defaultRoundFoldExpanded, setDefaultRoundFoldExpanded] = useState(() => {
		try {
			return localStorage.getItem("musepi-gui-chat-roundfold") === "1";
		} catch {
			return false;
		}
	});
	useEffect(() => {
		const onChanged = (e: Event): void => {
			const detail = (e as CustomEvent<boolean>).detail;
			setDefaultRoundFoldExpanded(detail === true);
		};
		window.addEventListener("musepi-roundfold-default-changed", onChanged);
		return () => window.removeEventListener("musepi-roundfold-default-changed", onChanged);
	}, []);
	// 工具调用汇总 (settings → 聊天, default ON): consecutive tool calls
	// summarize into one line per run. Same companion-event pattern as the
	// round-fold default (localStorage events do not fire in the same
	// document) so flipping the toggle re-renders the live transcript.
	const [stickyUserPrompt, setStickyUserPrompt] = useState(() => {
		try {
			return (localStorage.getItem("musepi-gui-chat-stickyprompt") ?? "1") !== "0";
		} catch {
			return true;
		}
	});
	useEffect(() => {
		const onChanged = (event: Event): void => {
			setStickyUserPrompt((event as CustomEvent<boolean>).detail);
		};
		window.addEventListener("musepi-stickyprompt-changed", onChanged);
		return () => window.removeEventListener("musepi-stickyprompt-changed", onChanged);
	}, []);
	const [toolCallSummary, setToolCallSummary] = useState(() => {
		try {
			return (localStorage.getItem("musepi-gui-chat-toolsummary") ?? "1") !== "0";
		} catch {
			return true;
		}
	});
	useEffect(() => {
		const onChanged = (e: Event): void => {
			setToolCallSummary((e as CustomEvent<boolean>).detail === true);
		};
		window.addEventListener("musepi-toolsummary-changed", onChanged);
		return () => window.removeEventListener("musepi-toolsummary-changed", onChanged);
	}, []);
	/** TTS read-aloud 播放状态:行级指示 + 停止句柄。 */
	const [speakingId, setSpeakingId] = useState<string | null>(null);
	const stopSpeakRef = useRef<(() => void) | null>(null);
	useEffect(() => {
		if (paused !== true) return;
		const timer = setInterval(() => setPauseTick(t => t + 1), 1_000);
		return () => clearInterval(timer);
	}, [paused]);
	// Recap relative timestamp: re-render once a minute while a recap is up.
	const [, setRecapTick] = useState(0);
	useEffect(() => {
		if (!snap?.recap) return;
		const id = window.setInterval(() => setRecapTick(t => t + 1), 60_000);
		return () => clearInterval(id);
	}, [snap?.recap]);
	// Recap card fold: long recaps collapse to one line; click to expand.
	const [recapExpanded, setRecapExpanded] = useState(false);
	// TUI display-settings parity: the transcript honors these daemon
	// settings (colorBlindMode, display.smoothStreaming / hideToolActivity
	// / showTokenUsage / collapseCompacted). Read once on mount and on
	// settings-panel commits (SchemaSettings dispatches the settings-changed
	// event). settings.get returns schema defaults, so
	// unconfigured keys resolve to the same values the TUI uses.
	const [displaySettings, setDisplaySettings] = useState<Record<string, unknown>>({});
	useEffect(() => {
		let alive = true;
		const load = (): void => {
			void rpc
				.request<Record<string, unknown>>("settings.get", {
					keys: [
						"colorBlindMode",
						"display.smoothStreaming",
						"display.hideToolActivity",
						"display.hideToolActivity.bot",
						"display.showTokenUsage",
						"display.collapseCompacted",
						"display.liveActivityRows",
						"display.taskCardStyle",
						"tts.autoRead",
						"tts.rate",
						"tts.inputMode",
						"tts.readMode",
						"tts.enhanced",
						"tts.localVoice",
					],
				})
				.then(v => {
					if (alive) setDisplaySettings(v ?? {});
				})
				.catch(() => {});
		};
		load();
		const off = onSettingsChanged(load);
		return () => {
			alive = false;
			off();
		};
	}, [rpc]);
	// display.smoothStreaming controls the reveal via the html class —
	// sole source since the chat-settings toggle merged into 外观 (the old
	// musepi-gui-chat-smooth localStorage key no longer writes it, so stale
	// values must not stick).
	useEffect(() => {
		const cls = document.documentElement.classList;
		if (displaySettings["display.smoothStreaming"] === false) {
			cls.add("gui-chat-no-smooth");
		} else {
			cls.remove("gui-chat-no-smooth");
		}
	}, [displaySettings["display.smoothStreaming"]]);
	// TTS 自动朗读(tts.autoRead): delta 级边生成边朗读。每次快照更新都把当前
	// 完整回复喂给同一个控制器；它只挑出新完成的句子合成，第一句出声时模型
	// 还在写下一段。回合/会话切换时重建控制器，回合结束时 flush 尾句。
	/** Active two-layer voice call controller (Workbench + Bot + Group).
	 *  In `realtime` mode the daemon Talker owns audio; in `turn` mode
	 *  `useVoiceCall` drives dictation and condensed spoken summaries. */
	const sendAndCloseJumpRef = useRef<(text: string, displayContext?: MessageDisplayContext) => void>(() => {});
	const lastAssistantText = useMemo(() => {
		if (!snap) return "";
		for (let i = snap.entries.length - 1; i >= 0; i -= 1) {
			const e = snap.entries[i];
			if (e?.type !== "message" || e.message.role !== "assistant") continue;
			const blocks = e.message.content as { type?: string; text?: string }[];
			const text = blocks
				.filter(block => block.type === "text")
				.map(block => block.text ?? "")
				.join(" ")
				.trim();
			if (text) return text;
		}
		return "";
	}, [snap]);
	const voiceCallIdentityRef = useRef<{ surface: "workbench" | "bot" | "group"; title: string }>({
		surface: "workbench",
		title: "MusePi",
	});
	const voiceCall = useVoiceCall({
		rpc,
		sessionId: store?.sessionId ?? null,
		surface: voiceCallIdentityRef.current.surface,
		title: voiceCallIdentityRef.current.title,
		surfaceRef: voiceCallIdentityRef as never,
		titleRef: {
			get current() {
				return voiceCallIdentityRef.current.title;
			},
		},
		working: snap?.working === true,
		lastAssistantText,
		ttsVoice:
			typeof displaySettings["tts.localVoice"] === "string"
				? (displaySettings["tts.localVoice"] as string)
				: undefined,
		ttsRate: typeof displaySettings["tts.rate"] === "number" ? (displaySettings["tts.rate"] as number) : undefined,
		onSendUtterance: text => sendAndCloseJumpRef.current(text, { kind: "client-surface", surface: "voice" }),
		onError: message => dispatchNotification("error", { lastMessage: message }),
	});
	const voiceMode = Boolean(voiceCall.call);
	useEffect(() => {
		const onRate = (ev: Event): void => {
			const detail = (ev as CustomEvent<{ callId?: string; rating?: "up" | "down" | null }>).detail;
			if (detail?.callId) voiceCall.rate(detail.callId, detail.rating ?? null);
		};
		window.addEventListener("musepi-rate-voice-call", onRate);
		return () => window.removeEventListener("musepi-rate-voice-call", onRate);
	}, [voiceCall.rate]);
	const autoSpeakerRef = useRef<IncrementalSpeaker | null>(null);
	const autoSpeakerKeyRef = useRef<string | null>(null);
	// The last assistant message already on screen when a session is opened is
	// history, not a new reply. Without this guard, enabling auto-read and
	// switching sessions would read that old reply (or the whole last turn)
	// aloud on mount.
	const autoReadBaselineRef = useRef<{ sessionId: string; lastId: string | null } | null>(null);
	useEffect(() => {
		// When a live voice call is active, `useVoiceCall` (turn mode) or the
		// daemon Talker (realtime mode) owns spoken output — never double-speak.
		if (displaySettings["tts.autoRead"] !== true || voiceMode || !rpc) {
			autoSpeakerRef.current?.stop();
			autoSpeakerRef.current = null;
			autoSpeakerKeyRef.current = null;
			return;
		}
		if (!snap) return;
		const mode = displaySettings["tts.readMode"];
		const includeThinking = mode === "all";
		const parts: string[] = [];
		let lastId: string | null = null;
		for (const e of snap.entries) {
			if (e.type === "message" && e.message.role === "user") {
				parts.length = 0; // turn boundary
				continue;
			}
			if (e.type !== "message" || e.message.role !== "assistant") continue;
			lastId = e.id;
			const blocks = e.message.content as { type?: string; text?: string; thinking?: string }[];
			const text = blocks
				.filter(block => block.type === "text" || (includeThinking && block.type === "thinking"))
				.map(block => block.text ?? block.thinking ?? "")
				.join(" ");
			if (text.trim()) parts.push(text);
		}
		if (!lastId) return;
		const sid = store?.sessionId ?? "";
		if (autoReadBaselineRef.current?.sessionId !== sid) {
			autoReadBaselineRef.current = { sessionId: sid, lastId };
		}
		// Skip a settled reply that was already present when the session
		// opened. A reply that STARTED streaming while mounted already owns a
		// controller, so it must still reach finish() below.
		if (
			!snap.streaming &&
			!snap.working &&
			lastId === autoReadBaselineRef.current.lastId &&
			autoSpeakerRef.current === null
		) {
			return;
		}
		const key = `${sid}:${lastId}`;
		if (autoSpeakerKeyRef.current !== key) {
			autoSpeakerRef.current?.stop();
			stopSpeakRef.current?.(); // manual read-aloud must not overlap
			stopSpeakRef.current = null;
			autoSpeakerKeyRef.current = key;
			autoSpeakerRef.current = createIncrementalSpeaker(
				rpc,
				{
					voice:
						typeof displaySettings["tts.localVoice"] === "string"
							? (displaySettings["tts.localVoice"] as string)
							: undefined,
					rate:
						typeof displaySettings["tts.rate"] === "number" ? (displaySettings["tts.rate"] as number) : undefined,
					mode:
						displaySettings["tts.inputMode"] === "raw" || displaySettings["tts.inputMode"] === "summarize"
							? displaySettings["tts.inputMode"]
							: undefined,
					enhanced: displaySettings["tts.enhanced"] === true,
					sessionId: store?.sessionId,
				},
				activity => {
					if (activity.phase === "speaking") setSpeakingId(lastId);
					else if (activity.phase === "done" || activity.phase === "stopped") {
						setSpeakingId(prev => (prev === lastId ? null : prev));
					} else if (activity.phase === "error") {
						setSpeakingId(prev => (prev === lastId ? null : prev));
						dispatchNotification("error", { lastMessage: activity.message });
					}
				},
			);
		}
		const fullText = mode === "yield" ? (parts.at(-1) ?? "") : parts.join(" ");
		if (fullText.trim()) autoSpeakerRef.current?.feed(fullText);
		if (!snap.streaming && !snap.working) autoSpeakerRef.current?.finish();
	}, [
		snap,
		rpc,
		store?.sessionId,
		displaySettings["tts.autoRead"],
		displaySettings["tts.rate"],
		displaySettings["tts.inputMode"],
		displaySettings["tts.readMode"],
		displaySettings["tts.enhanced"],
		displaySettings["tts.localVoice"],
		voiceMode,
	]);
	useEffect(
		() => () => {
			autoSpeakerRef.current?.stop();
		},
		[],
	);
	// One container, two scenes, BIDIRECTIONAL transition: the incoming
	// scene mounts (fade/zoom in) while the outgoing one lingers 220ms
	// (matching the 200ms fade-out CSS transition) before unmounting.
	//
	// The composer FRAME additionally FLIP-morphs between the two scenes
	// (welcome: large centered hero → session: compact footer bar, and
	// back): both frames exist during the overlap window, so the incoming
	// one is measured against the outgoing rect and animated with a
	// translate+scale transform — one continuous morph, no cross-fade.
	// Initial scene by the store present at MOUNT: entering from the
	// board/scheduled views mounts this component only after openSession
	// resolved, so a store is already here — showing the welcome scene
	// first (even briefly) would flash an empty chat before the session
	// fades in. Fresh mounts with no store (app start) start on welcome.
	const [showWelcome, setShowWelcome] = useState(() => !store);
	const [welcomeLeaving, setWelcomeLeaving] = useState(false);
	const [showChat, setShowChat] = useState(() => !!store);
	const [chatLeaving, setChatLeaving] = useState(false);
	// Which scene's card is on screen. The composer is no longer part of either
	// card — it lives in the persistent host below the scenes — so a flip only
	// swaps the card surfaces and the composer travels with its own FLIP.
	const sceneRef = useRef<"welcome" | "chat">(store ? "chat" : "welcome");
	useEffect(() => {
		const next = store ? "chat" : "welcome";
		const flip = sceneRef.current !== next;
		sceneRef.current = next;
		if (!flip) return;
		if (store) {
			setChatLeaving(false);
			setShowChat(true);
			setWelcomeLeaving(true);
			const timer = setTimeout(() => setShowWelcome(false), 220);
			return () => clearTimeout(timer);
		}
		setWelcomeLeaving(false);
		setShowWelcome(true);
		setChatLeaving(true);
		const timer = setTimeout(() => setShowChat(false), 220);
		return () => clearTimeout(timer);
	}, [store]);
	// Desktop-only tree-sitter highlighting for transcript code blocks.
	const chatHighlight = useChatHighlight();
	// Idle lifecycle clock: the avatar's drowsy/bored/sleeping ladder is measured
	// in tens of seconds, so one 15s tick is enough — a 1s timer would re-render
	// the transcript for nothing.
	const [nowMs, setNowMs] = useState(() => Date.now());
	useEffect(() => {
		const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
		return () => window.clearInterval(id);
	}, []);
	// Turn outcome: the working→idle edge is the only moment the avatar can
	// celebrate or alert. Held briefly, then the live facts win again; a new
	// turn clears it at once.
	const [turnOutcome, setTurnOutcome] = useState<AgentOutcome | null>(null);
	const wasWorkingRef = useRef(false);
	useEffect(() => {
		const workingNow = snap?.working === true || snap?.streaming === true;
		if (workingNow) {
			setTurnOutcome(null);
		} else if (wasWorkingRef.current) {
			const lastAssistant = [...(snap?.entries ?? [])]
				.reverse()
				.find(entry => entry.type === "message" && entry.message.role === "assistant");
			let failed = false;
			if (lastAssistant?.type === "message" && lastAssistant.message.role === "assistant") {
				failed = lastAssistant.message.stopReason === "error";
			}
			setTurnOutcome({ kind: failed ? "failure" : "success", at: Date.now() });
		}
		wasWorkingRef.current = workingNow;
	}, [snap?.working, snap?.streaming, snap?.entries]);
	useEffect(() => {
		if (!turnOutcome) return;
		const timer = window.setTimeout(() => setTurnOutcome(null), 4_000);
		return () => window.clearTimeout(timer);
	}, [turnOutcome]);
	const agentSignals = useMemo(
		() =>
			agentSignalsFromSnapshot(snap, {
				now: nowMs,
				...(turnOutcome ? { outcome: turnOutcome, justFinished: true } : {}),
			}),
		[snap, nowMs, turnOutcome],
	);
	// Avatar display toggle lives in Settings → appearance (musepi-gui-avatars).
	// The per-row avatars are gone (one identity per conversation), so this now
	// decides whether the agent island carries the orb or the text alone.
	const showAvatars = localStorage.getItem("musepi-gui-avatars") !== "0";
	// The agent's identity (role/name/live state/orb) is the same contract the
	// Agent tab consumes. The daemon's `session.list` row is the source, with a
	// synchronous fallback so the island never waits to show an identity — the
	// workbench lane's `coder`, or `advisor` for the read-only transcript the app
	// already identified. A subagent session reads back as its own agent; it is
	// never relabeled as the session's coder.
	const agentIdentity = useAgentIdentity(
		rpc,
		store?.sessionId ?? null,
		snap,
		readOnly ? ADVISOR_AGENT_ROLE : DEFAULT_AGENT_ROLE,
		agentSignals,
	);
	const { role: agentRole, orb } = agentIdentity;
	voiceCallIdentityRef.current = {
		surface: agentRole.id === "bot" ? "bot" : agentRole.id === "group" ? "group" : "workbench",
		title:
			agentRole.id === "bot" || agentRole.id === "group"
				? (agentRole.name ?? (agentRole.id === "bot" ? "Bot" : "Group"))
				: "MusePi",
	};
	/** The room this session is a timeline for, or null. Read here (not near its
	 *  first render use) so the send path above can route through `group.send`. */
	const roomId = agentRole.id === "group" ? (agentRole.ownerId ?? null) : null;
	const [recoveredBotId, setRecoveredBotId] = useState<string | null>(null);
	useEffect(() => {
		if (agentRole.id !== "bot" || agentRole.ownerId || !rpc || !store?.sessionId) {
			setRecoveredBotId(null);
			return;
		}
		let alive = true;
		void rpc
			.request<Array<{ owner?: { kind?: string; id?: string }; agentRole?: { ownerId?: string } }> | null>(
				"session.list",
				{ sessionId: store.sessionId },
			)
			.then(rows => {
				if (!alive) return;
				const row = rows?.[0];
				const fromRole = row?.agentRole?.ownerId;
				const fromOwner = row?.owner?.kind === "bot" ? row.owner.id : undefined;
				setRecoveredBotId(fromRole || fromOwner || null);
			})
			.catch(() => {
				if (alive) setRecoveredBotId(null);
			});
		return () => {
			alive = false;
		};
	}, [agentRole.id, agentRole.ownerId, rpc, store?.sessionId]);
	const sessionBotId = agentRole.id === "bot" ? (agentRole.ownerId ?? recoveredBotId ?? null) : null;
	/** Which bot's chat this surface last showed. Entering a DM room from a
	 *  bot lane (that bot's DM button, a member jump, the lane's own room
	 *  row) makes that bot the viewer: the room's stored "我 ↔ 对方" name was
	 *  written from its initiator's side, so the rendered title flips to the
	 *  viewer's side. A cold restore/search entry has no such predecessor
	 *  in this instance and falls back to the neutral member-name join. */
	const [lastViewedBotId, setLastViewedBotId] = useState<string | null>(null);
	useEffect(() => {
		if (sessionBotId) setLastViewedBotId(sessionBotId);
	}, [sessionBotId]);
	/** Explicit viewer for a DM room opened from inside a bot chat (DM
	 *  button / message marker) — keyed by room id so a later cold open of
	 *  the same room does not inherit it once the surface leaves the room. */
	const [explicitDmViewer, setExplicitDmViewer] = useState<{ roomId: string; botId: string } | null>(null);
	useEffect(() => {
		if (agentRole.id !== "group") setExplicitDmViewer(null);
	}, [agentRole.id]);
	// The island's second line pairs the live state with how long ago the last
	// activity landed (the reference bot island's hierarchy). The 15s clock
	// above keeps it current without a per-frame timer.
	const agentLastActivity = useMemo(() => {
		// The island second line is a relative clock, always spelled out in
		// full ("1 小时前", never a bare "1/1" that reads as a counter).
		const last = snap?.entries[snap.entries.length - 1];
		if (!last) return null;
		let at = 0;
		try {
			at = entryStartMs(last);
		} catch {
			return null;
		}
		if (!Number.isFinite(at) || at <= 0) return null;
		const diff = Math.max(0, nowMs - at);
		if (diff < 60_000) return t("transcript.justNow");
		if (diff < 3_600_000) return t("transcript.minAgoWithCount", { count: String(Math.floor(diff / 60_000)) });
		if (diff < 86_400_000) return t("transcript.hAgoWithCount", { count: String(Math.floor(diff / 3_600_000)) });
		if (diff < 30 * 86_400_000)
			return t("transcript.daysAgoWithCount", { count: String(Math.floor(diff / 86_400_000)) });
		const date = new Date(at);
		return Number.isNaN(date.getTime())
			? null
			: t("transcript.activityDate", { date: `${date.getMonth() + 1}/${date.getDate()}` });
	}, [snap?.entries, nowMs]);
	/* Dual-mode tail presence collaboration badge & upward L2 glass popover body:
	 * Workbench gets live trace split bar, active `task` subagents (clicking opens
	 * the right-side SubagentPanel drawer), recent 5–6 steps piercing `run_code`
	 * subCalls, and changed-file summary; Bot gets calm assistant phrasing with
	 * active `run_subagent` helpers, one-click stop, and Activity pane shortcut. */
	const isBotLane = toolLaneOf(agentRole) === "bot";
	const [botManageTabRequest, setBotManageTabRequest] = useState<{
		tab: "details" | "activity" | "channels" | "library";
		nonce: number;
	} | null>(null);
	const botManageTabNonceRef = useRef(0);
	const openBotActivityPane = useCallback((): void => {
		botManageTabNonceRef.current += 1;
		setBotManageTabRequest({ tab: "activity", nonce: botManageTabNonceRef.current });
		setActiveView("session-agent");
		if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
	}, [rightPanelOpen, focusMode, onExpandRightPanel]);
	const runningHelpers = useMemo(() => helperCards.filter(helper => helper.status === "running"), [helperCards]);
	const activeSubagentCount = useMemo(
		() => (snap ? activeSubagentsOf(snap.agents, snap.lifecycle).length : 0),
		[snap],
	);
	const currentTurnAnchor = useMemo(() => {
		const entries = snap?.entries ?? [];
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i];
			if (entry?.type === "message" && entry.message.role === "user") {
				return { index: i, ts: entryStartMs(entry) };
			}
		}
		return null;
	}, [snap?.entries]);
	const tailBadgeNode = useMemo(() => {
		if (isBotLane) {
			if (runningHelpers.length === 0) return undefined;
			return t("transcript.presenceHelpersRunning", { count: String(runningHelpers.length) });
		}
		if (activeSubagentCount === 0) return undefined;
		return t("transcript.presenceSubagentsRunning", { count: String(activeSubagentCount) });
	}, [isBotLane, runningHelpers.length, activeSubagentCount]);
	/* The transcript or tail popover hands up a trace snapshot plus its index
	 * target so the dialog recomputes live from the session store while open. */
	const [turnTraceState, setTurnTraceState] = useState<OpenTurnTraceState | null>(null);
	const openTurnTrace = useCallback(
		(snapshot: TurnTrace, target?: TurnTraceTarget) => {
			setTurnTraceState({ snapshot, target, sessionId: snap?.sessionId ?? null });
		},
		[snap?.sessionId],
	);
	useEffect(() => {
		if (turnTraceState && turnTraceState.sessionId !== (snap?.sessionId ?? null)) {
			setTurnTraceState(null);
		}
	}, [turnTraceState, snap?.sessionId]);
	const tailDetailNode = useMemo(() => {
		if (!snap?.working) return undefined;
		if (isBotLane) {
			return (
				<BotTailDetail
					runningHelpers={runningHelpers}
					activeTools={snap.activeTools}
					entries={snap.entries}
					turnStartIdx={currentTurnAnchor?.index ?? 0}
					streaming={snap.streaming}
					paused={snap.state?.paused === true}
					approvals={snap.approvals.length}
					readOnly={readOnly}
					onStopHelper={stopHelper}
					onOpenActivityPane={openBotActivityPane}
				/>
			);
		}
		if (currentTurnAnchor === null && snap.activeTools.size === 0) return undefined;
		return (
			<WorkbenchTailDetail
				entries={snap.entries}
				activeTools={snap.activeTools}
				agents={snap.agents}
				progress={snap.progress}
				lifecycle={snap.lifecycle}
				turnStartIdx={currentTurnAnchor?.index ?? 0}
				turnStartMs={currentTurnAnchor?.ts ?? Date.now()}
				onOpenAgent={id => {
					store?.markAgentViewed(id);
					setPanelAgentId(id);
					setActiveView("agents");
					if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
				}}
				onOpenTrace={openTurnTrace}
			/>
		);
	}, [
		snap,
		isBotLane,
		runningHelpers,
		currentTurnAnchor,
		readOnly,
		stopHelper,
		openBotActivityPane,
		store,
		rightPanelOpen,
		focusMode,
		onExpandRightPanel,
		openTurnTrace,
	]);
	// Resizable terminal dock (drag the top edge).
	const [dockHeight, setDockHeight] = useState(176);
	// Dock side (bottom vs right). The TerminalPanel stays mounted across
	// switches so switching sides does not recreate pties.
	const [terminalPlacement, setTerminalPlacement] = useState<"bottom" | "right">(() =>
		localStorage.getItem("musepi-gui-terminal-placement") === "right" ? "right" : "bottom",
	);
	const [rightWidth, setRightWidth] = useState(() =>
		clampDockRightWidth(Number(localStorage.getItem("musepi-gui-terminal-right-width") ?? 360)),
	);
	useEffect(() => {
		const onPlacement = (event: Event): void => {
			const detail = (event as CustomEvent<"bottom" | "right">).detail;
			if (detail === "right" || detail === "bottom") setTerminalPlacement(detail);
		};
		window.addEventListener("musepi-gui-terminal-placement-changed", onPlacement as EventListener);
		return () => window.removeEventListener("musepi-gui-terminal-placement-changed", onPlacement as EventListener);
	}, []);
	const rightDockStartRef = useRef(rightWidth);
	/** Latest clamped drag width, for the release persist: reading the
	 *  `rightWidth` state closure in onDragEnd lags the final move (the
	 *  coalesced move's setState has not rendered yet), so the persisted
	 *  value trailed the release point by a frame of travel. */
	const rightDockWidthRef = useRef(rightWidth);
	const rightDockResizeDrag = usePointerDrag({
		onDragStart: () => {
			terminalDockRef.current?.classList.add("gui-terminal-dock--resizing");
			document.body.classList.add("gui-resizing");
			rightDockStartRef.current = rightWidth;
			rightDockWidthRef.current = rightWidth;
		},
		onDragMove: ({ dx }) => {
			const next = clampDockRightWidth(rightDockStartRef.current - dx);
			rightDockWidthRef.current = next;
			if (terminalDockRef.current) {
				terminalDockRef.current.style.width = `${next}px`;
			}
		},
		onDragEnd: () => {
			terminalDockRef.current?.classList.remove("gui-terminal-dock--resizing");
			document.body.classList.remove("gui-resizing");
			setRightWidth(rightDockWidthRef.current);
			localStorage.setItem("musepi-gui-terminal-right-width", String(rightDockWidthRef.current));
		},
	});
	// Terminal dock resize — unified usePointerDrag primitive (pointer
	// capture + cancel; the old window-listener version leaked listeners
	// when the pointer left the window and stuck mid-drag on cancel).
	const dockStartRef = useRef(dockHeight);
	const dockHeightRef = useRef(dockHeight);
	const dockResizeDrag = usePointerDrag({
		onDragStart: () => {
			// While dragging, suppress the open/close height transition so
			// the handle stays 1:1 with the pointer.
			terminalDockRef.current?.classList.add("gui-terminal-dock--resizing");
			document.body.classList.add("gui-resizing");
			dockStartRef.current = dockHeight;
			dockHeightRef.current = dockHeight;
		},
		onDragMove: ({ dy }) => {
			const next = clampDockHeight(dockStartRef.current - dy);
			dockHeightRef.current = next;
			if (terminalDockRef.current) {
				terminalDockRef.current.style.height = `${next}px`;
			}
		},
		onDragEnd: () => {
			terminalDockRef.current?.classList.remove("gui-terminal-dock--resizing");
			document.body.classList.remove("gui-resizing");
			setDockHeight(dockHeightRef.current);
		},
	});
	// Keyboard step on a dock grip: 2 % of the current size, 10 % with Shift,
	// inside the same bounds as the pointer drag. Arrows move the seam, so
	// growing the dock is Up for the bottom dock and Left for the right dock.
	const nudgeDockHeight = (direction: -1 | 1, coarse: boolean): void => {
		const step = Math.max(1, Math.round(dockHeight * (coarse ? 0.1 : 0.02)));
		setDockHeight(clampDockHeight(dockHeight + direction * step));
	};
	const nudgeDockRightWidth = (direction: -1 | 1, coarse: boolean): void => {
		const step = Math.max(1, Math.round(rightWidth * (coarse ? 0.1 : 0.02)));
		const next = clampDockRightWidth(rightWidth + direction * step);
		setRightWidth(next);
		localStorage.setItem("musepi-gui-terminal-right-width", String(next));
	};
	const terminalDockRef = useRef<HTMLDivElement | null>(null);
	// The dock's grip pill is `position: fixed` because the dock shell clips its
	// children (the open/close height animation needs it). A fixed pill cannot
	// read the seam from layout, so the dock publishes the midpoint between the
	// chat card's bottom edge and its own top edge into `--gui-dock-resize-seam`
	// — the pill then sits IN the gap instead of on top of the card.
	useLayoutEffect(() => {
		const dock = terminalDockRef.current;
		if (!dock || !terminalOpen || terminalPlacement !== "bottom") return;
		const write = (): void => {
			const dockRect = dock.getBoundingClientRect();
			const card = document.querySelector(".gui-chat-column, .gui-welcome-card, .gui-float-card");
			const cardRect = card?.getBoundingClientRect();
			const seam = cardRect && cardRect.bottom <= dockRect.top ? (cardRect.bottom + dockRect.top) / 2 : dockRect.top;
			// Same counting-block correction as the right-panel grip: a `fixed`
			// pill resolves against the nearest transformed/filtered ancestor.
			const origin = containingBlockOrigin(dock);
			dock.style.setProperty("--gui-dock-resize-seam", `${seam - origin.y}px`);
			// The band is `fixed` and full-width; keep it on the chat column so
			// it never covers the sidebar or the right panel.
			dock.style.setProperty("--gui-dock-resize-seam-x", `${dockRect.left - origin.x}px`);
			dock.style.setProperty("--gui-dock-resize-w", `${dockRect.width}px`);
		};
		write();
		const observer = new ResizeObserver(write);
		observer.observe(dock);
		window.addEventListener("resize", write);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", write);
		};
	}, [terminalOpen, terminalPlacement, dockHeight]);
	// The dock shell below stays mounted so open/close animates; the
	// TerminalPanel inside mounts on the FIRST dock open anywhere in this
	// view and then NEVER unmounts. Visibility still follows the session
	// (dockOpen is per session; a session whose dock was never opened shows
	// the dock folded), but folding is height 0, not disposal — the running
	// ptys and their scrollback survive a session switch round trip
	// (previously switching to a never-opened session unmounted the panel,
	// killing the ptys; returning spawned a fresh PowerShell and lost the
	// scrollback). Only the first open spawns ptys, so a session that never
	// opens the dock still never pays for one.
	const dockSessionKey = store?.sessionId ?? "";
	const [terminalEverOpened, setTerminalEverOpened] = useState<ReadonlySet<string>>(new Set());
	useEffect(() => {
		if (terminalOpen) setTerminalEverOpened(prev => setDockOpen(prev, dockSessionKey, true));
	}, [terminalOpen, dockSessionKey]);
	const terminalPanelMounted = terminalOpen || terminalEverOpened.size > 0;
	// The agent island's pod deck is chrome pinned under the pill; its resting
	// height is part of the band the transcript reserves (the rows inside it are
	// permanent). An OPEN pod panel is a transient overlay and reserves nothing.
	const [islandDeckRestH, setIslandDeckRestH] = useState(0);
	const transcriptRef = useRef<HTMLDivElement | null>(null);
	// The scroller is the element whose mask IS the end fade, so it is the
	// reader for --chat-composer-inset. Its ref is shared with useScrollShadow
	// and two children, hence a callback that fans out rather than a swap.
	const releaseTranscriptInsetReader = useRef<(() => void) | undefined>(undefined);
	const transcriptScrollerRef = useCallback((el: HTMLDivElement | null) => {
		releaseTranscriptInsetReader.current?.();
		releaseTranscriptInsetReader.current = registerComposerInsetReader(el) ?? undefined;
		transcriptRef.current = el;
	}, []);
	// 内容边界羽化:纵向上下羽化(transcript 自身,修复静态 data 属性从不
	// 更新的死接线)+ 深扫描消息内的工具渲染横向滚动块(tv-pre / diff,
	// 同 mask 配方,只在横向溢出时显示左右羽化)。顶部羽化带滚过 52px
	// 头部预留才出现——见 TRANSCRIPT_HEAD_INSET;island 的 pod 会把这
	// 段预留撑高,所以 inset 跟着实测的 deck 静高一起走。
	const islandScrollEdge = useMemo(() => ({ topInset: TRANSCRIPT_HEAD_INSET + islandDeckRestH }), [islandDeckRestH]);
	// useDeepScrollShadow attaches the root scroller too (deduped in scroll-shadow).
	useDeepScrollShadow(transcriptRef, ".tv-pre, .tv-diff, .tv-diff-sbs-cell", islandScrollEdge);

	/**
	 * Type anywhere, land in the composer.
	 *
	 * With nothing focused — after scrolling the conversation, or coming back
	 * to the window — a keystroke should start a message. The guards live in
	 * `composer-input-redirect`: a field, a page, a focused control, a floating
	 * layer or an active text selection all keep their own input. Paste goes
	 * through the composer's own handler so attachments and large-text gating
	 * still apply.
	 *
	 * Capture phase on the window: by the time a bubble-phase listener runs, a
	 * focused element has already acted on the key.
	 */
	useEffect(() => {
		const onKey = (event: KeyboardEvent): void => {
			redirectKeyToComposer(event);
		};
		const onPaste = (event: ClipboardEvent): void => {
			redirectPasteToComposer(event);
		};
		window.addEventListener("keydown", onKey, true);
		window.addEventListener("paste", onPaste, true);
		return () => {
			window.removeEventListener("keydown", onKey, true);
			window.removeEventListener("paste", onPaste, true);
		};
	}, []);
	// Pending jump requested from BotActivityPane for a different/archived session part.
	const pendingPartJumpRef = useRef<{ sessionId: string; entryId: string } | null>(null);
	// Jump requests (message tree / trajectory / canvas / branch bar): the
	// Transcript owns window expansion — a jump into the folded window
	// mounts the target row first, then scrolls + flashes (previously the
	// raw querySelector missed unmounted rows and fell back to scrollTop 0).
	const [jumpRequest, setJumpRequest] = useState<{ entryId: string; nonce: number } | null>(null);
	const jumpNonceRef = useRef(0);
	useEffect(() => {
		const pending = pendingPartJumpRef.current;
		if (!pending || store?.sessionId !== pending.sessionId) return;
		pendingPartJumpRef.current = null;
		jumpNonceRef.current += 1;
		setJumpRequest({ entryId: pending.entryId, nonce: jumpNonceRef.current });
	}, [store?.sessionId]);
	const handleJumpToSessionEntry = useCallback(
		(targetSessionId: string, entryId: string): void => {
			if (targetSessionId === store?.sessionId) {
				jumpNonceRef.current += 1;
				setJumpRequest({ entryId, nonce: jumpNonceRef.current });
				return;
			}
			pendingPartJumpRef.current = { sessionId: targetSessionId, entryId };
			onOpenSession?.(targetSessionId);
		},
		[store?.sessionId, onOpenSession],
	);
	// requestJump is defined further down (after loadOlder — the TurnNavigator may
	// target a turn above the loaded window, so a jump pages older chunks in
	// first; see the callback below the paging helper).
	// Session-switch reveal: when the active session changes, the transcript
	// rows play a staggered fade-in (逐字错峰) so the context swap reads as a
	// transition instead of a hard cut. The marker is removed after the
	// animation so streaming updates re-render normally.
	//
	// Scroll landing on switch (remembered anchor or tail) is owned solely by
	// Transcript's layout effect; this effect only pulses the switch stagger
	// reveal, cancels in-flight animations on teardown so Blink's
	// DocumentTimeline releases unmounted rows, and clears session-scoped UI state.
	useEffect(() => {
		if (!store) return;
		const el = transcriptRef.current;
		if (el) {
			el.dataset.switched = "1";
		}
		// #12: the revert dock is session state — its undo target (fromLeafKey)
		// belongs to the PREVIOUS session, and acting on it in the new session
		// sends a foreign node id to session.branchAt ("branch failed"). Clear
		// it on every session switch.
		setJumpBack(null);
		setJumpDockOpen(false);
		// Leaf pin + daemon path pin + map/chat view mode are session state
		// too: the component is REUSED across sessions (no remount), and a
		// foreign session's pins leaked into the new session (its transcript
		// filtered by the old session's path / the map view stuck on).
		setCurrentLeafKey(null);
		setPinnedPathIds(null);
		setViewModeState("chat");
		// Secret cards belong to the session that raised them — leaving the
		// session drops the card; the daemon replays it on return.
		setSecretRequests([]);
		answeredSecretRequestsRef.current.clear();
		setOneTimeCodeRequests([]);
		answeredOneTimeCodeRequestsRef.current.clear();
		setBrowserHandoffsState([]);
		answeredBrowserHandoffsRef.current.clear();
		// Background helper cards belong to their parent chat; settle/clear on
		// switch and let the daemon's subscribe replay rebuild this session's.
		setHelperCards([]);
		const timer = setTimeout(() => {
			if (el) delete el.dataset.switched;
		}, 700);
		return () => {
			clearTimeout(timer);
			if (el) {
				delete el.dataset.switched;
				if (typeof el.getAnimations === "function") {
					for (const anim of el.getAnimations({ subtree: true })) anim.cancel();
				}
			}
		};
	}, [store?.sessionId, store]);
	// Quote chips retain their source entry so a later card can jump back to it.
	const [quotes, setQuotes] = useState<DisplayContext[]>([]);
	const appendQuote = useCallback(
		(text: string, messageId?: string, comment?: string, anchor?: ChatQuoteAnchor): void => {
			const normalizedComment = comment?.trim() || undefined;
			setQuotes(current => {
				// Same text at a different spot in the message is a different
				// quote: the anchor's capture offset tells the two apart.
				const sameSpot = (existing: ChatQuoteAnchor | undefined): boolean =>
					(existing?.text ?? "") === (anchor?.text ?? "") && (existing?.start ?? 0) === (anchor?.start ?? 0);
				if (
					current.some(
						context =>
							context.kind === "chat-quote" &&
							context.quote === text &&
							(context.comment ?? "") === (normalizedComment ?? "") &&
							(!anchor || (context.messageId === messageId && sameSpot(context.anchor))),
					)
				)
					return current;
				return [...current, createChatQuoteContext({ messageId, quote: text, comment: normalizedComment, anchor })];
			});
		},
		[],
	);
	// Mirror staged image region annotations into the shared store so open
	// FilePane image tabs keep selection boxes in sync with the composer draft.
	useEffect(() => {
		syncImageAnnotations(quotes);
	}, [quotes]);

	// Global Cmd+L (app.tsx) and right-pane image annotation edits land here.
	useEffect(() => {
		const onQuoteAppend = (e: Event): void => {
			const detail = (e as CustomEvent<{ text?: string; messageId?: string; displayContext?: DisplayContext }>)
				.detail;
			if (detail?.displayContext) setQuotes(current => [...current, detail.displayContext!]);
			else if (detail?.text) appendQuote(detail.text, detail.messageId);
		};
		const onQuoteUpdate = (e: Event): void => {
			const detail = (e as CustomEvent<{ imageAnnotationId?: string; comment?: string }>).detail;
			if (!detail?.imageAnnotationId) return;
			const nextComment = detail.comment?.trim() ?? "";
			setQuotes(current =>
				current.map(ctx =>
					ctx.kind === "file-quote" && ctx.image?.id === detail.imageAnnotationId
						? { ...ctx, comment: nextComment }
						: ctx,
				),
			);
		};
		const onQuoteRemove = (e: Event): void => {
			const detail = (e as CustomEvent<{ imageAnnotationId?: string }>).detail;
			if (!detail?.imageAnnotationId) return;
			setQuotes(current =>
				current.filter(ctx => !(ctx.kind === "file-quote" && ctx.image?.id === detail.imageAnnotationId)),
			);
		};
		window.addEventListener("musepi-gui-quote-append", onQuoteAppend);
		window.addEventListener("musepi-gui-quote-update", onQuoteUpdate);
		window.addEventListener("musepi-gui-quote-remove", onQuoteRemove);
		return () => {
			window.removeEventListener("musepi-gui-quote-append", onQuoteAppend);
			window.removeEventListener("musepi-gui-quote-update", onQuoteUpdate);
			window.removeEventListener("musepi-gui-quote-remove", onQuoteRemove);
		};
	}, [appendQuote]);
	// File-reveal requests from transcript paths / artifact cards: relayed
	// into the ContextPanel → FilePane preview. nonce re-triggers the same
	// path (re-click while already open).
	const [openFileReq, setOpenFileReq] = useState<{
		path: string;
		nonce: number;
		pdf?: PdfQuoteAnchor;
		imageAnnotationId?: string;
		quote?: string;
		line?: number;
		column?: number;
		pin?: boolean;
	} | null>(null);
	// External browser reveal (chat link click → managed browser, proma
	// AgentBrowserLinkProvider parity). nonce re-triggers the same URL.
	const [openBrowserReq, setOpenBrowserReq] = useState<{ url: string; nonce: number } | null>(null);
	// Active right-panel view — TAB-PRIMARY (supersedes the "single navigation axis" model): one panel-level
	// tab strip hosts every open surface, and the rail opens-or-focuses tabs
	// instead of swapping the panel body. `activeView` is DERIVED from the
	// active tab's surface so every existing setActiveView call site keeps its
	// exact meaning — it now upserts a tab rather than mutating one variable.
	// Welcome scene has no session, so its tab set is keyed by the selected
	// project: workspace tabs (files / git / notes / browser) belong to the
	// directory, not to the session that will be created from it.
	const effectivePanelSessionId = focusedPanelSessionId ?? store?.sessionId ?? null;
	const panelTabs = usePanelTabs(`musepi-gui-panel-tabs-${effectivePanelSessionId ?? store?.cwd ?? project ?? ""}`);
	const activePanelTab = panelTabs.tabs.find(t => t.id === panelTabs.activeId) ?? null;
	const activeView = activePanelTab?.surface ?? null;
	// The compaction card renders as pressed while ITS summary is the focused
	// tab, and a second click closes it — so the transcript needs the entry id,
	// not just "some compaction tab is open".
	const openCompactionEntryId = activePanelTab?.surface === COMPACTION_PANEL_SURFACE ? activePanelTab.target : null;
	// Surfaces with open tabs — feeds the rail's has-content fallback so a
	// has-content surface stays visible while it has open tabs.
	const openSurfaces = useMemo(() => new Set(panelTabs.tabs.map(tab => tab.surface)), [panelTabs.tabs]);
	// Layer-1 session-tree leaf: null = follow the tip (linear session);
	// a branchAt / branch switch sets it to a historical node so sending
	// forks a new branch under it (TUI navigateTree parity). "root" pins the
	// view to the session ROOT (rewind of the FIRST user message — the active
	// path is empty); a bare string is safe because view keys are
	// `role:timestamp` and never collide with the sentinel.
	const [currentLeafKey, setCurrentLeafKey] = useState<string | "root" | null>(null);
	// Daemon-shipped active path (session.branchAt response / session_leaf_moved
	// broadcast `path`): a fallback id set for transcript filtering when the
	// local parentId walk is CUT (root above the loaded tail window — a rewind
	// target far above the tail used to leave the whole transcript unfiltered,
	// showing the rewound-away tail). null = no pin (walk decides).
	const [pinnedPathIds, setPinnedPathIds] = useState<ReadonlySet<string> | null>(null);
	// Layer-3: 聊天表面顶层 Chat | Canvas 切换(canvas = 会话树地图)。
	// startTransition:画布/对话互切是整树 mount/unmount(超长会话上万
	// 节点),可中断渲染让切换按钮与滚动先行响应,避免"点了没反应"的卡顿感。
	const [viewMode, setViewModeState] = useState<"chat" | "canvas">("chat");
	const setViewMode = useCallback((mode: "chat" | "canvas") => {
		startTransition(() => setViewModeState(mode));
	}, []);
	// 地图单一投影:轮级(节点 = 轮,164 轮 = 164 张卡)。
	// 消息级画布(SessionTreeCanvas)已下线:两套同数据源视图收敛为一个轮级
	// 地图,消息级分支结构由 ContextPanel 的 TrajectoryView 分支树模式承担。
	// Extension panel-tab slots (panel.tab.*) — launchable items live in the
	// rail; the panel also mounts tool- and session-provided on-demand tabs.
	const extTabs = useSlotComponentsByPrefix(rpc, PANEL_TAB_SLOT_PREFIX);
	// Declared AFTER extTabs: its dependency array reads extTabs, and that
	// array is evaluated during render (a TDZ reference would crash here).
	// extTabs feeds the tab-label lookup only. Keep it in a ref so
	// setActiveView's identity stays stable: ContextPanel's reveal effects
	// depend on that callback, and an unstable identity made the browser
	// reveal re-fire on EVERY render (browserOpenRequest is sticky — it is
	// never cleared — so the panel was yanked back to the browser tab
	// continuously, which read as "the + button does nothing").
	const extTabsRef = useRef(extTabs);
	extTabsRef.current = extTabs;
	// Strip label: registry display name for built-ins, the slot's own label for
	// extension tabs — a raw surface id like "ext:settings" must never reach a
	// tab title. Shared by every path that opens a rail surface.
	const tabLabelFor = useCallback((view: string): string => {
		if (view.startsWith("mcp-app:")) {
			const appKey = view.slice("mcp-app:".length);
			const slash = appKey.lastIndexOf("/");
			return slash >= 0 ? appKey.slice(slash + 1) : appKey;
		}
		const ext = view.startsWith("ext:") ? extTabsRef.current.find(x => `ext:${x.slot}` === view) : undefined;
		return ext ? (ext.label ?? ext.slot) : t((surfaceById(view)?.label ?? view) as TranslationKey);
	}, []);
	const openBrowserPanel = useCallback(
		(forceNew = false): void => openChatViewBrowserPanel(panelTabs, store?.sessionId ?? null, forceNew),
		[panelTabs, store?.sessionId],
	);
	/** Real takeover for a browser hand-off card: claim the bot's managed tab
	 *  through the same ownership handoff the browser overlay uses, then bring
	 *  the browser panel to the front. Throws on failure so the card stays in
	 *  its pending state with an alert instead of faking control. */
	const takeOverBrowserHandoff = useCallback(
		async (request: BrowserHandoffRequest): Promise<void> => {
			const sessionId = store?.sessionId ?? null;
			managedBrowser.setBrowserSession(sessionId);
			let host = managedBrowser.getHostState();
			let scoped = managedBrowser.browserTabsForSession(sessionId, host);
			if (scoped.length === 0) {
				// No tab yet: open the panel once (it publishes a session tab), then
				// take that managed tab over like any other.
				openBrowserPanel();
				host = managedBrowser.getHostState();
				scoped = managedBrowser.browserTabsForSession(sessionId, host);
			}
			if (scoped.length === 0) throw new Error(t("tools.handoffNoTab"));
			let pool = [...scoped];
			if (request.origin) {
				const matching = pool.filter(tab => {
					try {
						return new URL(tab.url).origin === request.origin;
					} catch {
						return false;
					}
				});
				if (matching.length > 0) pool = matching;
			}
			const target =
				pool.find(tab => tab.id === host.activeId) ??
				pool.find(tab => tab.agent || tab.agentId !== null) ??
				pool[pool.length - 1];
			if (!target) throw new Error(t("tools.handoffNoTab"));
			try {
				await managedBrowser.takeoverAgentOp(target.id);
			} catch (error) {
				throw new Error(error instanceof Error && error.message ? error.message : t("tools.handoffTakeoverFailed"));
			}
			takenOverTabsRef.current.set(request.requestId, target.id);
			managedBrowser.selectTab(target.id);
			openBrowserPanel();
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		},
		[openBrowserPanel, store?.sessionId, rightPanelOpen, focusMode, onExpandRightPanel],
	);
	// Session-list "Open to the Side": the row cannot reach the chat surface's
	// panel-tab state, so it posts an address and this surface owns the tab.
	// The same session is one tab (dedupeKey = session id); opening the active
	// session is a no-op — it is already the main chat.
	useEffect(() => {
		const onOpenSide = (event: Event): void => {
			const detail = (event as CustomEvent<{ sessionId?: unknown; label?: unknown; readOnly?: unknown }>).detail;
			const sessionId = typeof detail?.sessionId === "string" ? detail.sessionId : null;
			if (!sessionId || sessionId === store?.sessionId) return;
			const label =
				typeof detail?.label === "string" && detail.label.trim() ? detail.label : t("general.sideSession");
			panelTabs.open({
				surface: "session",
				target: sessionId,
				dedupeKey: sessionId,
				label,
				readOnly: detail?.readOnly === true,
			});
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		};
		window.addEventListener("musepi-gui-open-session-side", onOpenSide);
		return () => window.removeEventListener("musepi-gui-open-session-side", onOpenSide);
	}, [panelTabs.open, store?.sessionId, rightPanelOpen, focusMode, onExpandRightPanel]);

	// The right panel's shell is one large compiled module. Keeping it mounted
	// while the panel is closed (only so the collapse animates) makes every
	// session open pay for a surface nobody is looking at, so mounting waits for
	// the first open; from then on it stays mounted and the animation is intact.
	// A latch expressed as state adjusted during render (React's documented
	// derived-state pattern), not a ref mutated mid-render: the render below
	// reads it, and a ref write during render is invisible to the scheduler —
	// it only appeared to work because the same render already branched on
	// the open flag.
	const [panelShellMounted, setPanelShellMounted] = useState(false);
	const panelShellContributions = useSlotComponents(rpc, PANEL_SHELL_SLOT);
	// The right panel reaches its module lazily (the shell mounts on first
	// expand). Import it while the panel is still folded: the module cache makes
	// the mount-time import a hit, so the first click opens the panel in the
	// same frame instead of waiting for the fetch (which also stranded the
	// click that arrived during the load).
	useEffect(() => {
		preloadSlotModules(panelShellContributions);
	}, [panelShellContributions]);
	// Warm-mount the folded shell on browser idle so the first expand click
	// doesn't pay a synchronous mount inside flushSync (which stalls the first
	// ~100ms of the right-panel clip animation). While closed, `.gui-pane-right--inner--closed`
	// keeps width: 0 and content-visibility: hidden so idle mount has zero paint cost.
	useEffect(() => {
		if (mini || focusMode || panelShellMounted) return;
		const warm = () => setPanelShellMounted(true);
		const win = typeof window !== "undefined" ? window : null;
		const ric =
			win && "requestIdleCallback" in win
				? (win as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number })
						.requestIdleCallback
				: null;
		const cic =
			win && "cancelIdleCallback" in win
				? (win as Window & { cancelIdleCallback: (id: number) => void }).cancelIdleCallback
				: null;
		if (ric && cic) {
			const id = ric(warm, { timeout: 900 });
			return () => cic(id);
		}
		const timer = setTimeout(warm, 600);
		return () => clearTimeout(timer);
	}, [mini, focusMode, panelShellMounted]);
	if (rightPanelOpen && !focusMode && !panelShellMounted) setPanelShellMounted(true);

	const setActiveView = useCallback(
		(view: string | null): void => {
			// null = "nothing selected"; the empty state owns that, the rail and
			// the strip never navigate to it.
			if (!view) return;
			// Session-scoped surfaces read the session snapshot; opening one with
			// no session paints a placeholder. The rail and empty state gate them,
			// this guards the shortcut / request paths that land here directly.
			const target = surfaceById(view);
			if (target && surfaceRequiresSession(target) && !store?.sessionId) return;
			if (view === "browser") {
				openBrowserPanel();
				return;
			}
			if (view === FILE_WORKSPACE_SURFACE && !selectPanelTabComponent(extTabsRef.current, view)) return;
			panelTabs.open({ surface: view, label: tabLabelFor(view) });
		},
		[openBrowserPanel, panelTabs.open, tabLabelFor, store?.sessionId],
	);
	// The island's tab: one per session, opened in the right panel. Clicking
	// while it is the visible tab folds the panel (the rail's own rule) instead
	// of leaving the user on a tab they just asked to close.
	const agentInfoTabOpen =
		activePanelTab?.surface === AGENT_INFO_SURFACE && activePanelTab.target === (store?.sessionId ?? null);
	const agentInfoExpanded = agentInfoTabOpen && rightPanelOpen && !focusMode;
	/* The AVATAR is the morph's shared element — not the island.
	 *
	 * Naming the whole 40px pill made the transition read as a rectangle
	 * stretching into the panel's identity band, dragging the island's own text
	 * with it. What the gesture says is "this face is now the panel's head", so
	 * the face is what travels: the same size at both ends, a short hop right.
	 * `islandBodyRef` is the one morphing surface (pill + deck in one body,
	 * the reference island's shape); the shared-element morph uses the
	 * avatar inside it. */
	const islandBodyRef = useRef<HTMLDivElement | null>(null);
	const agentIslandAvatarRef = useRef<HTMLSpanElement | null>(null);
	/* Brief notices that stretch the island wide for a moment — a memory write
	 * landing is the first one. The hook owns the timer so this component only
	 * has to say "this just happened". */
	const { notice: islandNotice, post: postIslandNotice } = useIslandNotice();
	/** The memory dialog: opened by the island's memory notice (the notice is a
	 *  door once it has been read, not just a passing line) or by the panel's
	 *  memory row. */
	const [memoryDialogOpen, setMemoryDialogOpen] = useState(false);
	/** The element the memory dialog morphed from (island notice or panel
	 *  row), so closing can morph back into it. */
	const memoryOriginRef = useRef<HTMLElement | null>(null);
	const openMemoryDialog = useCallback((origin?: HTMLElement | null): void => {
		memoryOriginRef.current = origin ?? null;
		openMemorySummaryDialog(origin, () => setMemoryDialogOpen(true));
	}, []);
	const closeMemoryDialog = useCallback((): void => {
		closeMemorySummaryDialog(memoryOriginRef.current, () => setMemoryDialogOpen(false));
	}, []);
	// The panel's "Memory" row opens the same dialog. It sits under ContextPanel,
	// which cannot reach this component, so it asks over the window event the
	// codebase already uses for cross-panel intent.
	useEffect(() => {
		const onOpen = (event: Event): void => {
			const origin = (event as CustomEvent<{ origin?: HTMLElement }>).detail?.origin ?? null;
			openMemoryDialog(origin);
		};
		window.addEventListener("musepi-gui-open-memory", onOpen);
		return () => window.removeEventListener("musepi-gui-open-memory", onOpen);
	}, [openMemoryDialog]);
	/* A memory write lands as an event, not a transcript row: the island says so
	 * for a couple of seconds and then goes back to its resting shape. Driven off
	 * the store's monotonic seq so the same write is never announced twice, and a
	 * remount still shows the latest one. */
	const memoryActivity = snap?.memoryActivity;
	const memoryActivitySeq = useRef<number | null>(null);
	useEffect(() => {
		if (!memoryActivity) return;
		if (memoryActivitySeq.current === memoryActivity.seq) return;
		memoryActivitySeq.current = memoryActivity.seq;
		// Only the labels the notice can actually say. `consolidated` covers a
		// background pass over unknown entries, so it does not carry a count.
		const label =
			memoryActivity.kind === "noted"
				? t("agents.islandNoticeNoted")
				: memoryActivity.kind === "consolidated"
					? t("agents.islandNoticeConsolidated")
					: memoryActivity.kind === "cleared"
						? t("agents.islandNoticeCleared")
						: t("agents.islandNoticeLearned");
		postIslandNotice({
			kind: "memory",
			text: label,
			title: t("agents.islandNoticeMemoryTitle", {
				backend: memoryActivity.backend,
				scope: memoryActivity.scope,
				count: memoryActivity.count ?? 0,
			}),
		});
	}, [memoryActivity, postIslandNotice]);
	const toggleAgentInfo = useCallback((): void => {
		const sessionId = store?.sessionId;
		if (!sessionId) return;
		// A memory notice is a door, not a decoration: while it is up the island's
		// click opens memory instead of the panel. The pill is the only thing on
		// screen saying "memory just changed", so the obvious next thought — "what
		// changed?" — should land there rather than in the identity pane. A nested
		// button inside the island would be invalid markup, so the island's own
		// handler carries it.
		if (islandNotice?.kind === "memory") {
			openMemoryDialog(agentIslandAvatarRef.current);
			return;
		}
		const avatar = agentIslandAvatarRef.current;
		if (agentInfoExpanded && onToggleRightPanel) {
			const panelAvatar = document.querySelector<HTMLElement>(
				".gui-pane-right--inner:not(.gui-pane-right--inner--closed) .gui-agent-info-head > .gui-agent-avatar",
			);
			// Reverse one-take: the panel's face is the old snapshot and the
			// island's face is the destination the browser morphs back into.
			if (avatar && panelAvatar) {
				morphSurfaceBack(panelAvatar, avatar, AGENT_ISLAND_TRANSITION, onToggleRightPanel, {
					surfaceOnly: true,
					// The avatar names in gui-chat.css exist only under this
					// gesture's class, so unrelated morphs never capture them.
					extraClass: "gui-vt-agent-island",
				});
			} else {
				onToggleRightPanel();
			}
			return;
		}
		const open = (): void => {
			panelTabs.open(sessionAgentTabDescriptor(sessionId, tabLabelFor(AGENT_INFO_SURFACE)));
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		};
		// Without the avatar (avatars switched off, or the island unmounted in
		// focus mode) the click is a plain state change.
		if (avatar)
			morphSurfaceFrom(avatar, AGENT_ISLAND_TRANSITION, open, {
				surfaceOnly: true,
				extraClass: "gui-vt-agent-island",
			});
		else open();
	}, [
		agentInfoExpanded,
		islandNotice,
		store?.sessionId,
		onToggleRightPanel,
		panelTabs.open,
		tabLabelFor,
		rightPanelOpen,
		focusMode,
		onExpandRightPanel,
	]);
	// The agent info tab's approvals row is a jump, not a second decision
	// surface: it brings the chat's approval card into view and focuses its
	// first action.
	useEffect(() => {
		const onFocusApprovals = (): void => {
			const card = document.querySelector<HTMLElement>(".gui-approval-wrap");
			if (!card) return;
			card.scrollIntoView({ block: "nearest" });
			card.querySelector<HTMLElement>("button")?.focus();
		};
		window.addEventListener("musepi-gui-focus-approvals", onFocusApprovals);
		return () => window.removeEventListener("musepi-gui-focus-approvals", onFocusApprovals);
	}, []);
	// The asks pod's jump, twin of the approvals one: bring the docked ask
	// card into view and focus its first control.
	useEffect(() => {
		const onFocusAsks = (): void => {
			const card = document.querySelector<HTMLElement>(".gui-ask-float");
			if (!card) return;
			card.scrollIntoView({ block: "nearest" });
			card.querySelector<HTMLElement>("button, textarea, input")?.focus();
		};
		window.addEventListener("musepi-gui-focus-asks", onFocusAsks);
		return () => window.removeEventListener("musepi-gui-focus-asks", onFocusAsks);
	}, []);
	const openCompaction = useCallback(
		(entry: Extract<SessionEntry, { type: "compaction" }>): void => {
			if (!extTabsRef.current.some(item => `ext:${item.slot}` === COMPACTION_PANEL_SURFACE)) {
				pushActionToast({ kind: "error", message: t("transcript.compactionSummaryUnavailable") });
				return;
			}
			const descriptor = compactionTabDescriptor(entry.id, tabLabelFor(COMPACTION_PANEL_SURFACE));
			// Second click on an open, focused card closes its summary: the card
			// reports its own state through aria-expanded, so the toggle has to
			// live here where the panel's active tab is known.
			const existing = panelTabs.tabs.find(
				tab => tab.surface === descriptor.surface && tab.dedupeKey === descriptor.dedupeKey,
			);
			if (existing && panelTabs.activeId === existing.id && rightPanelOpen && !focusMode) {
				panelTabs.close(existing.id);
				return;
			}
			panelTabs.open(descriptor);
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		},
		[panelTabs, tabLabelFor, rightPanelOpen, focusMode, onExpandRightPanel],
	);
	const toolPanelRequests = useRef<{
		store: GuiSessionStore | null;
		baseline: boolean;
		seen: Set<string>;
		knowledgeSeen: Set<string>;
	}>({ store: null, baseline: false, seen: new Set(), knowledgeSeen: new Set() });
	useEffect(() => {
		const state = toolPanelRequests.current;
		if (state.store !== store) {
			state.store = store;
			state.baseline = false;
			state.seen.clear();
			state.knowledgeSeen.clear();
		}
		const requests = (snap?.entries ?? []).flatMap(entry => {
			const descriptor = toolPanelTabDescriptor(entry);
			return descriptor ? [{ id: entry.id, descriptor }] : [];
		});
		// `knowledge` show results in the same scan: a NEW show auto-opens its
		// panel destination once (the tool summary already claims "opened" —
		// until now only the card click made that true). Baseline entries are
		// marked seen without acting, so history never re-opens on load.
		const knowledgeShows = (snap?.entries ?? []).flatMap(entry => {
			if (entry.type !== "message" || entry.message.role !== "toolResult") return [];
			const shown = knowledgeShowOf(entry.message);
			return shown ? [{ id: entry.id, shown }] : [];
		});
		if (!state.baseline) {
			state.baseline = true;
			for (const request of requests) state.seen.add(request.id);
			for (const request of knowledgeShows) state.knowledgeSeen.add(request.id);
			return;
		}
		for (const request of requests) {
			if (state.seen.has(request.id)) continue;
			if (!extTabsRef.current.some(item => `ext:${item.slot}` === request.descriptor.surface)) continue;
			state.seen.add(request.id);
			panelTabs.open(request.descriptor);
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		}
		for (const request of knowledgeShows) {
			if (state.knowledgeSeen.has(request.id)) continue;
			state.knowledgeSeen.add(request.id);
			const { shown } = request;
			if (shown.kind === "plan") openPlanFromChat(shown.directory, shown.id, shown.title);
			else openNoteFromChat(shown.directory, shown.id, shown.title);
		}
	}, [store, snap?.entries, panelTabs.open, rightPanelOpen, focusMode, onExpandRightPanel]);
	// conversation.chat.node seat dispatch: extensions register renderers for specific
	// node kinds (transcriptNodeKind). A matched renderer OWNS the entry's
	// rendering (may include the built-in children base or render fully custom);
	// (may include the built-in children base or render fully custom);
	// unregistered kinds fall through to the built-in.
	// Memoized: the identity is part of EntryRow's memo comparison, and the
	// component set changes only on extensions.changed — not on stream frames.
	const transcriptNodeComponents = useSlotComponents(rpc, CONVERSATION_CHAT_NODE_SLOT);
	const renderTranscriptNode = useCallback(
		(node: TranscriptNodeInjection) => {
			const selected = selectTranscriptNodeComponents(transcriptNodeComponents, node.kind);
			if (selected.length === 0) return node.children;
			return (
				<>
					{selected.map(item => (
						<SlotComponentMount
							key={`${item.extensionId}:${item.slot}`}
							item={item}
							rpc={rpc}
							sessionId={store?.sessionId ?? null}
							cwd={store?.cwd ?? undefined}
							node={node}
						/>
					))}
				</>
			);
		},
		[transcriptNodeComponents, rpc, store?.sessionId, store?.cwd],
	);
	useEffect(() => {
		const onOpenFile = (ev: Event): void => {
			const detail = (
				ev as CustomEvent<{
					path?: string;
					pdf?: PdfQuoteAnchor;
					office?: OfficeQuoteAnchor;
					imageAnnotationId?: string;
					quote?: string;
					line?: number;
					column?: number;
					pin?: boolean;
				}>
			).detail;
			const path = detail?.path;
			if (typeof path !== "string" || !path) return;
			const line =
				typeof detail.line === "number" && Number.isInteger(detail.line) && detail.line > 0
					? detail.line
					: undefined;
			const column =
				typeof detail.column === "number" && Number.isInteger(detail.column) && detail.column > 0
					? detail.column
					: undefined;
			setOpenFileReq(prev => ({
				path,
				nonce: (prev?.nonce ?? 0) + 1,
				...(detail.pdf ? { pdf: detail.pdf } : {}),
				...(detail.office ? { office: detail.office } : {}),
				...(detail.imageAnnotationId ? { imageAnnotationId: detail.imageAnnotationId } : {}),
				...(detail.quote ? { quote: detail.quote } : {}),
				...(line ? { line, ...(column ? { column } : {}) } : {}),
				...(detail.pin === true ? { pin: true } : {}),
			}));
			onOpenFileInPanel?.(path);
		};
		window.addEventListener("musepi-open-file", onOpenFile);
		return () => window.removeEventListener("musepi-open-file", onOpenFile);
	}, [onOpenFileInPanel]);
	// Desktop wide viewport opens transcript images inside a right-side FilePane
	// tab (region comments + inline SketchPad); phone portrait / narrow viewports
	// and the mini window keep the shared-element fullscreen lightbox.
	const openImageInSidePanel = useCallback(
		(image: { src: string; alt: string }): boolean => {
			if (mini || !onOpenFileInPanel) return false;
			if (typeof window !== "undefined" && window.matchMedia("(max-width: 768px)").matches) return false;
			const virtualPath = registerInlineImagePreview(image.src, image.alt);
			window.dispatchEvent(new CustomEvent("musepi-open-file", { detail: { path: virtualPath } }));
			return true;
		},
		[mini, onOpenFileInPanel],
	);
	// External browser reveal (chat link click / MCP App ui/open-link → managed browser).
	useEffect(() => {
		const onOpenUrl = (ev: Event): void => {
			const detail = (ev as CustomEvent<{ url?: string }>).detail;
			const url = detail?.url;
			if (typeof url !== "string" || !url) return;
			setOpenBrowserReq(prev => ({ url, nonce: (prev?.nonce ?? 0) + 1 }));
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		};
		window.addEventListener("musepi-open-url", onOpenUrl);
		return () => window.removeEventListener("musepi-open-url", onOpenUrl);
	}, [rightPanelOpen, focusMode, onExpandRightPanel]);
	// MCP App side-pane promotion (InlineMcpAppCard "Open in sidebar" → right panel).
	useEffect(() => {
		const onOpenMcpApp = (ev: Event): void => {
			const detail = (ev as CustomEvent<{ appKey?: string }>).detail;
			const appKey = detail?.appKey;
			if (typeof appKey !== "string" || !appKey) return;
			setActiveView(`mcp-app:${appKey}`);
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		};
		window.addEventListener("musepi-open-mcp-app", onOpenMcpApp);
		return () => window.removeEventListener("musepi-open-mcp-app", onOpenMcpApp);
	}, [setActiveView, rightPanelOpen, focusMode, onExpandRightPanel]);
	// ⌘1..8 surface jump: App turns the digit into a select request; the
	// nonce bump re-fires even when the same surface is requested twice.
	// Selecting while collapsed expands the panel (rail-click parity).
	useEffect(() => {
		if (!panelSelectRequest?.id) return;
		setActiveView(panelSelectRequest.id);
		if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [panelSelectRequest?.nonce]);
	// `knowledge` show: the tool asked to put a plan in front of the user. The
	// request is stashed here (nonce-bumped) and consumed by NotesPane, which
	// opens the plan once its list has loaded — the rail jump alone cannot open
	// a plan whose row does not exist yet.
	const [planShowRequest, setPlanShowRequest] = useState<{
		directory: string;
		id: string;
		title: string;
		nonce: number;
	} | null>(null);
	useEffect(() => {
		const onOpenPlan = (ev: Event): void => {
			const detail = (ev as CustomEvent<{ directory?: string; id?: string; title?: string }>).detail;
			const id = detail?.id;
			const directory = detail?.directory;
			if (typeof id !== "string" || !id || typeof directory !== "string" || !directory) return;
			setPlanShowRequest(prev => ({
				directory,
				id,
				title: detail.title ?? "",
				nonce: (prev?.nonce ?? 0) + 1,
			}));
			// The panel only renders the project-knowledge surface, so opening a
			// plan always means opening that surface first.
			setActiveView("notes");
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		};
		window.addEventListener("musepi-open-plan", onOpenPlan);
		return () => window.removeEventListener("musepi-open-plan", onOpenPlan);
	}, [setActiveView, rightPanelOpen, focusMode, onExpandRightPanel]);
	// `knowledge` show on a note: same bridge, expanding the note in its list
	// instead of opening an editor (there is no separate note view).
	const [noteShowRequest, setNoteShowRequest] = useState<{
		directory: string;
		id: string;
		title: string;
		nonce: number;
	} | null>(null);
	useEffect(() => {
		const onOpenNote = (ev: Event): void => {
			const detail = (ev as CustomEvent<{ directory?: string; id?: string; title?: string }>).detail;
			const id = detail?.id;
			const directory = detail?.directory;
			if (typeof id !== "string" || !id || typeof directory !== "string" || !directory) return;
			setNoteShowRequest(prev => ({
				directory,
				id,
				title: detail.title ?? "",
				nonce: (prev?.nonce ?? 0) + 1,
			}));
			setActiveView("notes");
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		};
		window.addEventListener("musepi-open-note", onOpenNote);
		return () => window.removeEventListener("musepi-open-note", onOpenNote);
	}, [setActiveView, rightPanelOpen, focusMode, onExpandRightPanel]);
	// Turn-review open (turn-files card click): stash the named file, open the
	// review surface. Also publishes the host capability flag the transcript
	// card checks before routing row clicks to the review instead of the file.
	const [reviewRequest, setReviewRequest] = useState<{ path: string; nonce: number } | null>(null);
	useEffect(() => {
		(window as unknown as { __musepiReviewHost?: boolean }).__musepiReviewHost = true;
		const onOpenReview = (ev: Event): void => {
			const detail = (ev as CustomEvent<{ path?: string }>).detail;
			if (typeof detail?.path !== "string" || !detail.path) return;
			setReviewRequest(prev => ({ path: detail.path as string, nonce: (prev?.nonce ?? 0) + 1 }));
			setActiveView("review");
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		};
		window.addEventListener("musepi-open-review", onOpenReview);
		return () => {
			window.removeEventListener("musepi-open-review", onOpenReview);
			(window as unknown as { __musepiReviewHost?: boolean }).__musepiReviewHost = false;
		};
	}, [setActiveView, rightPanelOpen, focusMode, onExpandRightPanel]);
	// Generic content channel (openContentFromChat): open-or-focus the kind's
	// tab, then deliver the payload on the next frame so the body has mounted
	// its subscription. Unknown kinds are dropped — a kind nothing registered
	// is a wiring mistake, and opening a dead tab would be worse.
	useEffect(() => {
		const onOpenContent = (ev: Event): void => {
			const detail = (ev as CustomEvent<{ kind?: string; content?: unknown; key?: string | null }>).detail;
			const kind = detail?.kind;
			if (typeof kind !== "string" || !kind) return;
			const known = surfaceById(kind) !== undefined || extTabsRef.current.some(item => `ext:${item.slot}` === kind);
			if (!known) return;
			const descriptor = { surface: kind, target: detail.key ?? null, label: tabLabelFor(kind) };
			panelTabs.open(descriptor);
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
			const tabId = panelTabId(descriptor);
			const content = detail.content;
			requestAnimationFrame(() => {
				window.dispatchEvent(new CustomEvent("musepi-panel-content", { detail: { tabId, content } }));
			});
		};
		window.addEventListener("musepi-open-content", onOpenContent);
		return () => window.removeEventListener("musepi-open-content", onOpenContent);
	}, [panelTabs.open, rightPanelOpen, focusMode, onExpandRightPanel, tabLabelFor]);
	// Auto-open-Git preference: a finished turn that changed files opens the
	// Git surface (once per turn, announced by the session store). Default
	// off; the toggle lives in Settings → Chat.
	useEffect(() => {
		const onFilesChanged = (): void => {
			if (!readAutoOpenGit()) return;
			setActiveView("git");
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		};
		window.addEventListener("musepi-session-files-changed", onFilesChanged);
		return () => window.removeEventListener("musepi-session-files-changed", onFilesChanged);
	}, [setActiveView, rightPanelOpen, focusMode, onExpandRightPanel]);
	// Tree-path transcript pulse (TUI parity): branchAt / revertTo /
	// forkAt / btwBranch all mutate the CURRENT session's message flow
	// without a sessionId change, so the session-switch effect below (keyed
	// on store?.sessionId) never fires — the transcript would hard-cut.
	// This helper replays the same staggered reveal + tail-jump on demand.
	const pulseSwitch = useCallback((): void => {
		const el = transcriptRef.current;
		if (!el) return;
		el.dataset.switched = "1";
		el.scrollTop = el.scrollHeight;
		window.setTimeout(() => {
			delete el.dataset.switched;
		}, 700);
	}, []);
	// Jump-back (TUI navigateTree parity, 2026-08-25): 撤回 means branchAt,
	// NOT a truncation — the session leaf moves IN PLACE to the target
	// message, the old reply + tail stay reachable as a sibling branch on
	// the tree (natural undo, no daemon backup state; the tree is the
	// single source of truth). The composer gets the message text back for
	// editing, and the dock card above the composer shows the jump target
	// with an explicit undo (jump back to the leaf we came from).
	const [jumpBack, setJumpBack] = useState<{ fromLeafKey: string | null; text: string } | null>(null);
	const [jumpDockOpen, setJumpDockOpen] = useState(false);
	// Any new prompt after a jump-back commits the new branch — the undo
	// window closes (both branches stay on the tree).
	/**
	 * A room's own send: the daemon runs the turn.
	 *
	 * In a room the person is not prompting one agent — they are saying
	 * something several bots can answer. `group.send` writes the line to the
	 * shared timeline, routes it, and runs the chosen members; the room's
	 * transcript then arrives through the normal session stream, so there is
	 * nothing to echo optimistically here.
	 */
	const sendToRoom = useCallback(
		async (text: string): Promise<boolean> => {
			if (!rpc || !roomId) return false;
			try {
				await rpc.request("group.send", { id: roomId, text });
				return true;
			} catch {
				// Fall through to the normal send: a room whose route failed must
				// still be reachable, and the plain prompt at least lands.
				return false;
			}
		},
		[rpc, roomId],
	);

	const sendAndCloseJump = useCallback(
		(
			text: string,
			images?: { type: "image"; data: string; mimeType: string }[],
			deliverAs?: "prompt" | "steer" | "followUp",
			displayContext?: MessageDisplayContext,
			videos?: { type: "video"; mimeType: string; url?: string; data?: string }[],
			correlation?: SendCorrelation,
		): void => {
			// Branch parent BEFORE the leaf is dropped: the optimistic echo is
			// otherwise parentless, `walkLeafPath` treats the tail as a cut chain
			// and the transcript falls back to showing every sibling branch the
			// rewind just left behind.
			const entries = snap?.entries ?? [];
			const last = entries[entries.length - 1] as { id?: unknown } | undefined;
			const parentId =
				currentLeafKey === "root" ? null : (currentLeafKey ?? (typeof last?.id === "string" ? last.id : null));
			setJumpBack(null);
			// Sending from a branch point commits it: drop the explicit leaf so
			// the view follows the new tip. Without this the transcript filter
			// (visibleEntries, anchored on the leaf) would hide the very answer
			// the send just produced.
			//
			// This also hands authority BACK to the local walk. After a withdraw
			// the daemon's post-move path is authoritative and decides the
			// transcript; keeping it past this send would keep filtering the
			// transcript by a path that predates the new prompt and hide the
			// fresh answer. The daemon will broadcast the new path when the run
			// starts; until then the walk follows the optimistic echo (which is
			// parented to `parentId` for exactly this reason).
			setCurrentLeafKey(null);
			setPinnedPathIds(null);
			// Reverse model ↔ right-panel linkage: when the user keeps the
			// visible panel-context chip attached in the composer (not dismissed),
			// attach a concise pointer so the model knows which file/line/diff/page
			// they are looking at without guessing regexes.
			const activeSessionId = snap?.sessionId ?? null;
			const panelSnapshot = getActivePanelContextSnapshot();
			const panelHint =
				deliverAs === undefined || deliverAs === "prompt"
					? resolvePanelContextHintForSend(text, panelSnapshot.focus, activeSessionId, {
							attached: !panelSnapshot.dismissed,
						})
					: null;
			const outboundText = panelHint ? `${panelHint}\n${text}` : text;
			// A room routes the line instead of prompting one agent. Only for a
			// plain prompt: a steer or follow-up is aimed at the turn already
			// running, which a room does not have.
			if (roomId && (deliverAs === undefined || deliverAs === "prompt")) {
				void sendToRoom(outboundText).then(handled => {
					if (!handled) onSend(outboundText, images, deliverAs, displayContext, videos, parentId, correlation);
				});
				return;
			}
			onSend(outboundText, images, deliverAs, displayContext, videos, parentId, correlation);
		},
		[onSend, snap?.entries, snap?.sessionId, currentLeafKey, roomId, sendToRoom],
	);

	// Auto-preview newly presented deliverables (`present` tool) in the right
	// panel once the turn finishes,
	// and auto-open newly proposed plans (`xd://propose`) immediately for review.
	// Historical entries present on session mount/switch are seeded as seen so
	// reloading a transcript never pops open old files or plans.
	const seenPresentedSessionRef = useRef<string | null | undefined>(undefined);
	const seenPresentedIdsRef = useRef<Set<string>>(new Set());
	const seenProposedPlanIdsRef = useRef<Set<string>>(new Set());
	const pendingPresentedPathRef = useRef<string | null>(null);
	useEffect(() => {
		const entries = snap?.entries ?? [];
		const currentKey = snap?.sessionId ?? null;
		const extractProposedPlanPath = (entry: SessionEntry): string | null => {
			if (entry.type !== "message") return null;
			const msg = entry.message as { role?: unknown; details?: unknown } | undefined;
			if (msg?.role !== "toolResult" || !msg.details || typeof msg.details !== "object") return null;
			const details = msg.details as { planExists?: unknown; resolvedPath?: unknown };
			if (
				details.planExists === true &&
				typeof details.resolvedPath === "string" &&
				details.resolvedPath.length > 0
			) {
				return details.resolvedPath;
			}
			return null;
		};
		if (seenPresentedSessionRef.current !== currentKey) {
			seenPresentedSessionRef.current = currentKey;
			pendingPresentedPathRef.current = null;
			const seededPresented = new Set<string>();
			const seededPlans = new Set<string>();
			for (const entry of entries) {
				if (entry.type === "custom" && entry.customType === PRESENTED_DELIVERABLES_TYPE) {
					seededPresented.add(entry.id);
				}
				if (extractProposedPlanPath(entry) !== null) {
					seededPlans.add(entry.id);
				}
			}
			seenPresentedIdsRef.current = seededPresented;
			seenProposedPlanIdsRef.current = seededPlans;
			return;
		}
		if (mini || !onOpenFileInPanel) return;
		let latestProposedPlanPath: string | null = null;
		for (const entry of entries) {
			if (entry.type === "custom" && entry.customType === PRESENTED_DELIVERABLES_TYPE) {
				if (seenPresentedIdsRef.current.has(entry.id)) continue;
				seenPresentedIdsRef.current.add(entry.id);
				const files = presentedFilesFromEntry(entry.data);
				if (files.length > 0) pendingPresentedPathRef.current = files[0]!.path;
				continue;
			}
			const planPath = extractProposedPlanPath(entry);
			if (planPath && !seenProposedPlanIdsRef.current.has(entry.id)) {
				seenProposedPlanIdsRef.current.add(entry.id);
				latestProposedPlanPath = planPath;
			}
		}
		if (latestProposedPlanPath) {
			void openFileInPanel(latestProposedPlanPath, { pin: true });
			return;
		}
		if (!snap?.working && pendingPresentedPathRef.current) {
			const toOpen = pendingPresentedPathRef.current;
			pendingPresentedPathRef.current = null;
			void openFileInPanel(toOpen, { pin: true });
		}
	}, [snap?.entries, snap?.sessionId, snap?.working, mini, onOpenFileInPanel]);

	// Sync latest sendAndCloseJump callback for useVoiceCall turn-mode utterances.
	sendAndCloseJumpRef.current = (text, displayContext) => sendAndCloseJump(text, undefined, undefined, displayContext);

	// 保存为图片 → the export dialog (options + live preview) owns the
	// rasterization; the transcript row's save button just opens it.
	const [saveImageText, setSaveImageText] = useState<string | null>(null);
	const [artifactPreview, setArtifactPreview] = useState<SessionArtifactPreviewRequest | null>(null);
	useEffect(() => setArtifactPreview(null), [store]);

	/**
	 * Move the session leaf to `messageId` (TUI navigateTree parity). The old
	 * tail stays on the tree as a sibling branch — nothing is truncated.
	 *
	 * Returns whether the branch actually moved. Both failure shapes are
	 * reported: the daemon THROWS on an unknown message / unactivatable
	 * session, and answers `{ok:false}` when navigateTree cancels. Swallowing
	 * either left the action buttons looking dead — the user clicks 撤回/编辑,
	 * nothing moves, and no reason is shown (the same silent-failure class as
	 * the CSP-blocked copy button).
	 */
	const branchFailureText = useCallback(
		(err: unknown): string => {
			const message = err instanceof Error ? err.message : String(err);
			// SESSION_BUSY is the daemon's retryable "the run has not finished
			// stopping" answer: name the state instead of surfacing its internal
			// English sentence (with a timeout) in a localized UI.
			if (message.includes("SESSION_BUSY")) return t("general.branchBusy");
			return `${t("general.branchFailed")}: ${message}`;
		},
		[t],
	);
	const jumpBackToMessage = async (
		messageId: string,
		text: string,
		// `replace`: 编辑并重发 is an explicit per-message intent — the draft
		// is replaced by that message's text. Plain 撤回 (the default) only
		// backfills an EMPTY composer (TUI /tree parity: navigateTree's
		// editorText lands only when the editor is empty), so text the user
		// already typed is never clobbered by a tree move they may have
		// started before typing.
		opts?: { replace?: boolean },
	): Promise<boolean> => {
		if (!store) return false;
		// Kimi parity: undo restores the prompt AND its pictures. The entry is
		// the source; an off-window message still restores the text it carries.
		const images = userMessageImages(snap?.entries.find(entry => entry.id === messageId));
		const fromLeafKey = undoLeafTarget(snap?.entries ?? [], currentLeafKey);
		try {
			const res = await rpc.request<{
				ok: boolean;
				leafId: string | null;
				path?: string[];
			}>("session.branchAt", {
				sessionId: store.sessionId,
				messageId,
			});
			if (res?.ok !== true) {
				// Route through the shared in-app banner: an OS notification is
				// easy to miss and leaves the click looking like a no-op.
				window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: t("general.branchFailed") }));
				return false;
			}
			// null leafId = landed on the session ROOT (rewound past the first
			// user message). Pin explicitly — null means "follow the tip" and
			// would resurrect the tail we just dropped.
			setCurrentLeafKey(res.leafId ?? "root");
			// Daemon-shipped active path (additive contract): anchors the
			// transcript filter even when the walk from the leaf is cut by
			// the tail window (long-session rewind).
			if (Array.isArray(res.path)) setPinnedPathIds(new Set(res.path));
			if (text || images.length > 0) {
				setPendingEdit({
					text,
					...(images.length > 0 ? { images } : {}),
					...(opts?.replace === true ? { replace: true } : {}),
				});
			}
			// The dock stays even when the previous leaf is not addressable: the
			// text and close action are still useful, only undo is disabled.
			setJumpBack({ fromLeafKey, text });
			pulseSwitch();
			return true;
		} catch (err) {
			window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: branchFailureText(err) }));
			return false;
		}
	};
	// Undo the jump-back: branchAt back to the leaf we came from (the
	// sibling branch — nothing was ever truncated). Failures are surfaced:
	// a rejected undo used to be swallowed, so the dock's button read as dead.
	const undoJumpBack = async (): Promise<void> => {
		if (!store || !jumpBack) return;
		const target = jumpBack.fromLeafKey;
		if (!target) {
			window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: t("general.undoJumpUnavailable") }));
			return;
		}
		try {
			const res = await rpc.request<{
				ok: boolean;
				leafId: string | null;
				path?: string[];
			}>("session.branchAt", {
				sessionId: store.sessionId,
				messageId: target,
			});
			if (res?.ok !== true) {
				window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: t("general.branchFailed") }));
				return;
			}
			// Restored to the session TIP = nothing is pinned anymore: keep the
			// explicit leaf and the breadcrumb would resurrect the rewind view
			// on the next render cycle (nav showed a stale path after undo).
			const entries = store.getSnapshot().entries;
			const last = entries[entries.length - 1];
			const tipId = last && typeof last === "object" ? (last as { id?: unknown }).id : undefined;
			if (!res.leafId || res.leafId === tipId) {
				setCurrentLeafKey(null);
				setPinnedPathIds(null);
			} else {
				if (res.leafId) setCurrentLeafKey(res.leafId);
				if (Array.isArray(res.path)) setPinnedPathIds(new Set(res.path));
			}
			setJumpBack(null);
			pulseSwitch();
		} catch (err) {
			window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: branchFailureText(err) }));
		}
	};
	// Map 重答 (branchTo): branch to the turn's user message and backfill the
	// draft — the composer re-send re-answers it (TUI navigateTree parity,
	// 2026-08-24). session.branchAt moves the session leaf IN PLACE — the old
	// reply and any later tail stay on the tree as a sibling branch (NOT
	// truncated like revertTo, NOT copied like forkAt). The transcript ↻
	// retry no longer goes through here: it regenerates the assistant reply
	// in place via session.regenerateAt (no user text re-send, 2026-10-01).
	const branchTo = useCallback(
		async (
			messageId: string,
			/** Pin the transcript to THIS node instead of the daemon's returned
			 *  leaf. session.branchAt maps a USER message to its parent (the
			 *  message is re-answered by the next send), so navigation that
			 *  follows the returned leaf landed on the parent and the
			 *  active-path filter collapsed the transcript onto the branch
			 *  divider — "clicking a sibling made everything disappear". */
			pinTo?: string,
		): Promise<{ leafId: string | null; editorText: string | null } | null> => {
			if (!store) return null;
			try {
				const res = await rpc.request<{
					ok: boolean;
					leafId: string | null;
					editorText: string | null;
					path?: string[];
				}>("session.branchAt", { sessionId: store.sessionId, messageId });
				if (res?.ok !== true) {
					// A cancelled navigation (extension session_before_tree) must
					// say so — silently returning null left map/panel/breadcrumb
					// switches looking dead while the local pin may already have
					// moved (switchBranch used to pre-pin before this call).
					window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: t("general.branchFailed") }));
					return null;
				}
				const pinned = pinTo ?? res.leafId;
				if (pinned) setCurrentLeafKey(pinned);
				// Display path = daemon's active path, extended through the node
				// we pinned when they differ (branchAt lands a USER message on
				// its parent — the transcript must still show the clicked node).
				if (Array.isArray(res.path)) {
					setPinnedPathIds(new Set(pinTo ? [...res.path, pinTo] : res.path));
				}
				pulseSwitch();
				return { leafId: res.leafId ?? null, editorText: res.editorText ?? null };
			} catch (err) {
				window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: branchFailureText(err) }));
				return null;
			}
		},
		[rpc, store, branchFailureText, t],
	);
	const { confirm } = useConfirm();
	// Tree mutation while the agent runs (user report 2026-09-16): retrying from a
	// non-tip node re-anchors the pinned leaf under the in-flight run, and the
	// fresh reply was appended under the WRONG node. All four mutation entries
	// (retry / rewind / switchBranch / switchToNode) confirm + stop the run first;
	// pure navigation (jump) stays free.
	// Async handlers must read the LATEST working flag: the closure's `snap`
	// is frozen at render time, so a stop issued a moment ago would still
	// look running (or vice versa) while waiting to re-branch.
	const snapRef = useRef(snap);
	snapRef.current = snap;
	const waitWorkingCleared = useCallback(
		(timeoutMs = 6000): Promise<void> =>
			new Promise(resolve => {
				// Event-driven: the store emits on every applied daemon frame, so the
				// stop unwinds within ONE emission. Polling would busy-wait between
				// frames and still lag an emission behind (user preference: no
				// polling unless necessary). The timeout only guards a stuck run.
				let unsub: (() => void) | undefined;
				const done = (): void => {
					unsub?.();
					clearTimeout(timer);
					resolve();
				};
				const check = (): void => {
					if (store?.getSnapshot().working !== true) done();
				};
				const timer = setTimeout(done, timeoutMs);
				unsub = store?.subscribe(check);
				check();
			}),
		[store],
	);
	const confirmTreeOpWhileWorking = useCallback(async (): Promise<boolean> => {
		if (snap?.working !== true) return true;
		return confirm(
			`${t("general.agentRunning")}\n\n${t("general.treeOpInterruptsWork")}`,
			t("general.interruptContinue"),
		);
	}, [confirm, snap?.working, t]);
	// Fork is the one tree op that does NOT stop the run: the daemon snapshots
	// history at the current turn's start and the source keeps streaming.
	// Confirm only explains the snapshot boundary, so a user expecting the
	// in-flight reply can cancel instead of losing it. Returns false = cancelled.
	const confirmForkWhileWorking = useCallback(async (): Promise<boolean> => {
		if (snap?.working !== true) return true;
		return confirm(
			`${t("general.agentRunning")}\n\n${t("general.forkSnapshotHint")}`,
			t("general.continuePointNewSession"),
		);
	}, [confirm, snap?.working, t]);
	// 统一树操作守卫(retry / rewind / switchBranch 共用):运行中先
	// 确认,确认后停下在途回合并等它真正收敛(branchAt 在在途回合下重锚
	// 会把回复挂错节点,2026-09-16 用户报告)。纯导航(jump)不走此守卫。
	// 返回 false = 用户取消了确认(操作未执行)。
	const runTreeOp = useCallback(
		async (op: () => unknown, opts?: { confirmed?: boolean }): Promise<boolean> => {
			// `confirmed`: the caller already asked its own question, which named
			// this very operation (withdrawSettled). Asking again here stacked a
			// generic "interrupt the run?" under the named one.
			if (!opts?.confirmed && !(await confirmTreeOpWhileWorking())) return false;
			if (snapRef.current?.working) onStop();
			await waitWorkingCleared();
			await op();
			return true;
		},
		[confirmTreeOpWhileWorking, onStop, waitWorkingCleared],
	);
	// Regenerate (重试, the ↻ action under an ASSISTANT reply): truncate to
	// just before the reply and re-run the agent from there — session.regenerateAt
	// moves the leaf to the reply's parent (the old reply and its tail stay on
	// the tree as a sibling branch, nothing truncated) and schedules a fresh
	// agent run WITHOUT re-sending user text. The old flow branched to the
	// producing USER message and re-sent it, which duplicated the turn in the
	// model context and bumped the turn count (user report 2026-10-01).
	const regenerateFromAssistant = async (messageId: string): Promise<void> => {
		if (!store) return;
		await runTreeOp(async () => {
			try {
				const res = await rpc.request<{ ok: boolean; leafId: string | null; path?: string[] }>(
					"session.regenerateAt",
					{ sessionId: store.sessionId, messageId },
				);
				if (res?.ok !== true) {
					window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: t("general.branchFailed") }));
					return;
				}
				// Follow the fresh tip: the regenerated reply streams in as a new
				// sibling under the truncated node — the same follow-the-send
				// contract as the composer path.
				setCurrentLeafKey(null);
				setPinnedPathIds(null);
				pulseSwitch();
			} catch (err) {
				window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: branchFailureText(err) }));
			}
		});
	};
	/** One-line excerpt of the turn being withdrawn — the dialog must name the
	 *  turn, not describe an anonymous action. The full message is quoted in the
	 *  body below it; this is the title's recognition anchor. */
	const withdrawExcerpt = (text: string): string => {
		const flat = text.replace(/\s+/g, " ").trim();
		return flat.length > 48 ? `${flat.slice(0, 48)}…` : flat;
	};
	/** The ONE question every leaf-moving undo asks (撤回 / 编辑并重发 / 地图与
	 *  面板的重答): the turn moves to a side branch, nothing is deleted, what
	 *  the user can do next. `quote` is the turn's prompt as they wrote it; a
	 *  tree node whose content the client could not read gets the generic "an
	 *  earlier turn" — naming an empty turn would be a false statement, not a
	 *  neutral one. A running turn is named in the same dialog: the leaf cannot
	 *  move under the run, so the question also has to say it will be stopped.
	 *  Not the bare "are you sure": the action looks destructive and is not.
	 *
	 *  The excerpt is the TITLE and appears once: the old shape repeated the
	 *  whole prompt in the body right under a heading that already quoted it
	 *  (user report: the dialog read as the message pasted twice). */
	const confirmWithdraw = async (quote: string, busy: boolean): Promise<boolean> => {
		const flat = quote.replace(/\s+/g, " ").trim();
		const named = flat ? `“${withdrawExcerpt(flat)}”` : t("general.withdrawConfirmEarlierTurn");
		const body = [t("general.withdrawConfirm"), busy ? t("general.withdrawConfirmBusy") : ""];
		return confirm(named, t("general.withdrawConfirmAction"), {
			body: body.filter(Boolean).join("\n\n"),
		});
	};
	/** Order matters: name the turn WHILE the run still stands, then stop it. The
	 *  interrupt guard used to fire first, so a working-run withdraw asked twice
	 *  (interrupt? then withdraw?) and, read backwards, told the user the run
	 *  was being interrupted before they had decided to interrupt it.
	 *
	 *  `confirmed: true` is what makes the named question the ONLY one: the
	 *  guard would otherwise ask its own generic "interrupt the run?" right
	 *  after the user answered this one. The stop itself still happens here,
	 *  after the answer — the confirmation only owns the question. */
	const withdrawSettled = async (quote: string, op: () => Promise<unknown>): Promise<boolean> => {
		if (!(await confirmWithdraw(quote, snapRef.current?.working === true))) return false;
		await runTreeOp(op, { confirmed: true });
		return true;
	};
	// Rewind (撤回, the ⤺ action under a USER message): branch to the user
	// message's PARENT — the node BEFORE it — so the user message itself also
	// drops out of the active path (user-reported semantics, 2026-09-15).
	// Distinct from onEdit, which keeps the node and backfills its text, and
	// from retry, which keeps the node and re-answers it. The dropped tail
	// stays on the tree (map/trajectory) as a sibling branch; nothing is
	// truncated.
	//
	// EVERY 撤回 entry point funnels here — the transcript row button, the
	// message-tree panel row, the panel's turn re-answer and the map's — so this
	// is the one place the confirmation belongs. Cancelling returns before any
	// RPC, so the leaf cannot move; a running turn is named in the same dialog
	// (confirmWithdraw) instead of a second interrupt question.
	const rewindFromUserMessage = async (messageId: string, text: string): Promise<void> => {
		if (!store) return;
		// Converged path: branchAt AFTER the run actually unwinds (runTreeOp).
		// Hand the message's own id to branchAt: the daemon's user→parent
		// mapping covers rewind-to-root natively. The old entry lookup +
		// null-parentId interception toasted "branch failed" BEFORE the RPC
		// whenever the first user message was rewound.
		//
		// Kimi parity: the reverted prompt goes back into the composer. The
		// transcript passes the message text; an empty one still moves the leaf
		// without touching the draft (structural tree revert).
		await withdrawSettled(text, () => jumpBackToMessage(messageId, text));
	};
	/** Prompt text carried by a user entry (tree/menu revert needs the same
	 *  backfill without the transcript row's quoteText plumbing). */
	const userMessageText = (entry: SessionEntry | undefined): string => {
		if (entry?.type !== "message") return "";
		// `WireMessage` also carries BashExecutionMessage (no content field).
		const content = (entry.message as { content?: unknown }).content;
		if (typeof content === "string") return content;
		if (!Array.isArray(content)) return "";
		return content
			.filter((block): block is { type: "text"; text: string } => block.type === "text")
			.map(block => block.text)
			.join(" ");
	};
	/** Image blocks of the same user entry — Kimi restores them together with
	 *  the text on undo, so a re-answer does not silently lose the pictures. */
	const userMessageImages = (entry: SessionEntry | undefined): { type: "image"; data: string; mimeType: string }[] => {
		if (entry?.type !== "message") return [];
		const content = (entry.message as { content?: unknown }).content;
		if (!Array.isArray(content)) return [];
		return content.filter(
			(block): block is { type: "image"; data: string; mimeType: string } =>
				typeof block === "object" &&
				block !== null &&
				(block as { type?: unknown }).type === "image" &&
				typeof (block as { data?: unknown }).data === "string" &&
				typeof (block as { mimeType?: unknown }).mimeType === "string",
		);
	};
	interface PendingComposerEdit {
		text: string;
		images?: { type: "image"; data: string; mimeType: string }[];
		/** True only for explicit per-message intents (编辑并重发 / 重答 / 分叉):
		 *  replace whatever draft is in the composer. Absent for tree-move
		 *  backfills (撤回 / node switch), which land only in an EMPTY draft —
		 *  the TUI /tree rule — so a tree move never eats typed text. */
		replace?: boolean;
	}
	// Pending composer prefill: message text sent back for re-editing
	// (jump-back 回填 + transcript inline edit). null = no pending edit.
	const [pendingEdit, setPendingEdit] = useState<PendingComposerEdit | null>(null);
	// Fork (分叉 / TUI /branch parity): non-destructive — copy the session
	// truncated at this message into a NEW session, open it, and backfill
	// the composer with the message text (the TUI /branch loads the
	// selected message into the editor so the user can re-answer it).
	// `includeTarget` keeps the node as the new session's last record (TUI
	// navigateTree parity for assistant/toolResult nodes — continue from
	// there with a fresh prompt); user messages truncate before the node
	// and re-answer via the backfilled text.
	const forkFromMessage = useCallback(
		async (messageId: string, text?: string, includeTarget?: boolean): Promise<void> => {
			if (!store) return;
			// Fork does NOT stop the source: `snapshot: true` makes the daemon
			// cut at the current turn's start while the run keeps streaming, so
			// the fork is non-destructive even mid-answer.
			if (!(await confirmForkWhileWorking())) return;
			try {
				const res = await rpc.request<{ sessionId: string; parentId: string }>("session.forkAt", {
					sessionId: store.sessionId,
					messageId,
					includeTarget,
					snapshot: true,
				});
				if (res?.sessionId) {
					await onForkSession?.(res.sessionId);
					if (text) setPendingEdit({ text, replace: true });
				} else {
					window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: t("general.branchFailed") }));
				}
			} catch (err) {
				// Concurrent snapshot forks are rejected with a retryable code
				// (the source file is mid-read by another fork); every other
				// failure is reported too — a fork click must never read as a
				// no-op (unknown message/session used to vanish silently).
				if (err instanceof Error && err.message.includes("SESSION_FORK_IN_PROGRESS")) {
					window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: t("general.forkSnapshotRetry") }));
				} else {
					window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: branchFailureText(err) }));
				}
			}
		},
		[confirmForkWhileWorking, rpc, store, onForkSession, branchFailureText, t],
	);
	// ── Layer-1 session-tree topology (nav unification, 2026-08-24) ────
	// Children index over the view entries by parentId; the active path
	// (breadcrumb + transcript filtering) walks from the leaf up.
	const branchChildren = useMemo(() => {
		const map = new Map<string, { id: string; kind: string }[]>();
		for (const entry of snap?.entries ?? []) {
			const e = entry as { id?: string; parentId?: string | null; type?: string; message?: { role?: string } };
			if (typeof e.id !== "string" || typeof e.parentId !== "string" || !e.parentId) continue;
			// 分叉条只数会话分叉(message);custom 簿记/展示卡保留直接父链,
			// 后 parent 到最近 message 祖先,计入会让每条消息都亮"2 个分支"。
			if (!isBranchFormingEntry(entry as SessionEntry)) continue;
			const bucket = map.get(e.parentId);
			const row = {
				id: e.id,
				kind: e.message?.role ?? "message",
			};
			if (bucket) bucket.push(row);
			else map.set(e.parentId, [row]);
		}
		return map;
		// P1-12: gate on structureRev, not snap.entries — a streaming content
		// upsert replaces the message object but never touches id/parentId, so
		// the topology is unchanged. Deps stay deliberately narrow; sessionId is
		// the other list-shape event (a switch re-seeds entries at rev 0).
	}, [snap?.sessionId, snap?.structureRev]);
	// Current leaf: explicit branch switch wins; otherwise the LAST entry
	// (linear tip). Reset the override whenever the session changes.
	const effectiveLeaf = useMemo(() => {
		// Pinned to the session root (rewound past the first user message):
		// the active path is empty, so there is no leaf to walk from.
		if (currentLeafKey === "root") return null;
		const entries = snap?.entries ?? [];
		const last = entries[entries.length - 1];
		const lastId = typeof last === "object" && last !== null ? (last as { id?: unknown }).id : undefined;
		return currentLeafKey ?? (typeof lastId === "string" ? lastId : null);
		// P1-12: structureRev covers the last entry's identity. The store's
		// optimistic echo appends outside that counter — its row is parentless
		// and always renders, so a stale leaf id for the sub-second echo
		// window is invisible (see session-store.structureRev note).
		// sessionId: the component is reused across sessions and a snapshot-
		// seeded store starts its counter back at 0, so structureRev alone kept
		// the PREVIOUS session's leaf here (and its walk below) — the new
		// transcript was then filtered against the old path, leaving one row.
	}, [currentLeafKey, snap?.sessionId, snap?.structureRev, snap?.entries.length]);
	// Walk root → leaf via parentId (breadcrumb path). `complete` records WHY the
	// walk stopped — at a genuine root (an entry with no parentId — the topology
	// is trustworthy) or on a parentId that is not in the loaded window (the
	// chain is cut). The daemon rewrites SDK hex ids to message keys and clears
	// a link it cannot resolve, so a history session opened fresh can hand us a
	// chain whose start is outside the window — and filtering the transcript
	// against such a partial path dropped nearly every row (user: 打开旧会话只
	// 显示到最开始那条, 会话树也没亮). A parentless entry that is NOT the
	// oldest loaded one is a cut chain too (a role the emitter forgot to stamp),
	// never a trustworthy root — 实机回归: 尾顾问卡 parentId=null 被当真根,
	// 旧消息整批消失。Pure logic lives in lib/leaf-walk.ts (tested there).
	const leafWalk = useMemo(() => {
		// Pinned to the session root: no leaf, so the active path is empty
		// (and trustworthy — nothing is cut).
		if (currentLeafKey === "root") return EMPTY_TRUSTED_WALK;
		return walkLeafPath(snap?.entries ?? [], effectiveLeaf);
		// P1-12: the parentId chain only changes when the entry list shape
		// changes (structureRev); a content upsert preserves parentId on the
		// replacement object. sessionId: a session switch re-seeds the entries
		// with the counter reset to 0, so the walk must be rebuilt with them.
	}, [effectiveLeaf, currentLeafKey, snap?.sessionId, snap?.structureRev]);
	const leafPath = leafWalk.path;
	// Map-mode prompt-rail focus request: the rail is navigation, not a branch
	// change, so it hands the canvas a node to center + highlight.
	const [canvasFocus, setCanvasFocus] = useState<{ id: string; nonce: number } | null>(null);
	// Canvas-mode rail source: the map has no transcript scroller (the rail's
	// normal source is DOM measurement), so it is driven by the ACTIVE PATH —
	// one marker per user message on it, active = the turn the leaf sits in —
	// and a click switches the node instead of scrolling.
	const canvasRail = useMemo(() => {
		const byId = new Map<string, { content?: unknown }>();
		for (const e of snap?.entries ?? []) {
			const id = (e as { id?: unknown }).id;
			const m = (e as { message?: { content?: unknown } }).message;
			if (typeof id === "string" && m) byId.set(id, m);
		}
		const turns: { id: string; summary: string }[] = [];
		let activeIdx: number | null = null;
		for (const p of leafPath) {
			if (p.kind !== "user") continue;
			const content = byId.get(p.id)?.content;
			const blocks = Array.isArray(content) ? (content as Array<{ type?: string; text?: string }>) : [];
			const text =
				typeof content === "string"
					? content
					: blocks
							.filter(b => b?.type === "text")
							.map(b => b.text ?? "")
							.join(" ");
			turns.push({ id: p.id, summary: text.replace(/\s+/g, " ").trim().slice(0, 90) });
			activeIdx = turns.length - 1;
		}
		return { turns, activeIdx };
		// P1-12: the rail iterates the ACTIVE PATH's user turns — user message
		// content is final at insert (assistant messages stream, users don't),
		// so a content upsert can only stale the 90-char summary of a user
		// note, never the turn set. Topology gate is sufficient.
	}, [snap?.structureRev, leafPath]);
	// Active path id set for transcript filtering (off-path entries collapse).
	const activePathIds = useMemo(() => new Set(leafPath.map(p => p.id)), [leafPath]);
	// Path handed to the tree/map/trajectory for dimming. With a cut chain the
	// partial path would dim almost every node (the map's "where am I" anchor
	// and the off-path fade read as "nothing is lit"), so an untrustworthy walk
	// passes nothing and those views fall back to leaf-based highlighting —
	// UNLESS the daemon shipped the active path (session.branchAt response /
	// leaf_moved broadcast): that set is authoritative even when the local
	// chain is cut (long-session rewind), so it wins over passing nothing.
	const trustedPathIds = leafWalk.complete ? activePathIds : (pinnedPathIds ?? undefined);
	// Transcript input: the visible conversation is the ACTIVE PATH only —
	// sibling branches and the tail beyond the leaf stay on the tree (map /
	// trajectory / session tree keep the full list) but leave the transcript.
	// This applies to LINEAR sessions too: the fallback leaf is the last entry,
	// and in a branched session "last appended" is NOT "the branch in view", so
	// skipping the filter on re-entry rendered every sibling at once. Entries
	// without a parent chain (round markers, synthetic rows) always stay: they
	// hang off the session root, not off a branch point.
	//
	// The daemon's post-move path OVERRIDES the walk (user report: 撤回 left the
	// withdrawn turn in the transcript). The walk is only as good as the
	// parentId stamps in the loaded window, and live wire messages may omit
	// them — a tail whose parentIds all read null is indistinguishable from a
	// root run, so `complete` can be true while the path is wrong, and the
	// filter then rendered every sibling including the turn just withdrawn.
	// The branchAt/leaf_moved response is computed daemon-side from the real
	// session tree, so when it is present it IS the active path.
	const visibleEntries = useMemo(
		() =>
			filterVisibleEntries(snap?.entries ?? [], leafWalk, activePathIds, {
				authoritativePathIds: pinnedPathIds ?? undefined,
				pinnedToRoot: currentLeafKey === "root",
			}),
		[snap?.entries, activePathIds, leafWalk, currentLeafKey, pinnedPathIds],
	);

	// ── Agent island pods ────────────────────────────────────────────────
	// Session status used to sit as docks above the composer (the todo chip and
	// the background-job HUD). It lives in the island now: one compact row per
	// piece of status, one panel open at a time, and the island morphs to host
	// it on MusePi's own height-morph spring (see agent-island/island-deck).
	const todoBoard = useSessionTodos(rpc, store?.sessionId ?? null, visibleEntries);
	const {
		snapshot: jobsSnapshot,
		running: runningJobs,
		cancel: cancelIslandJob,
	} = useAsyncJobs(rpc, store?.sessionId ?? null);
	// A background job finishing while this chat is open still earns its
	// centre note (the transcript delivery is the detail; the note is the
	// "done — come look" signal, like the subtask twin). First snapshot for
	// a session only seeds: jobs finished before the window opened are
	// history, not news. Cancelled stays silent (the kill press's own echo).
	const seenFinishedJobsRef = useRef<Set<string>>(new Set());
	const finishedJobsSeededForRef = useRef<string | null>(null);
	useEffect(() => {
		const sessionId = store?.sessionId;
		if (!sessionId || !jobsSnapshot) return;
		const recent = jobsSnapshot.recent ?? [];
		if (finishedJobsSeededForRef.current !== sessionId) {
			finishedJobsSeededForRef.current = sessionId;
			seenFinishedJobsRef.current = new Set(recent.map(job => job.id));
			return;
		}
		for (const job of recent) {
			if (seenFinishedJobsRef.current.has(job.id)) continue;
			seenFinishedJobsRef.current.add(job.id);
			if (job.status === "cancelled") continue;
			const failed = job.status === "failed" || job.status === "lost";
			dispatchNotification(
				failed ? "error" : "subtask",
				{ lastMessage: job.label },
				{
					sessionId,
					meta: { jobId: job.id },
					details: job.label,
					dedupeKey: `job:${sessionId}:${job.id}:${job.status}`,
				},
			);
		}
	}, [jobsSnapshot, store?.sessionId]);
	const [islandNow, setIslandNow] = useState(() => Date.now());
	useEffect(() => {
		if (runningJobs.length === 0) return undefined;
		const timer = window.setInterval(() => setIslandNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [runningJobs.length]);
	const [openIslandPod, setOpenIslandPod] = useState<string | null>(null);
	const islandDeckRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		setOpenIslandPod(null);
	}, [store?.sessionId]);
	// Workbench goals always live on the agent island alongside live
	// approvals, tasks, jobs, learning, and memory review pods.
	const [sessionGoalDetail, setSessionGoalDetail] = useState<GoalDetail | null>(null);
	const refreshSessionGoal = useCallback((): void => {
		if (!rpc || !store?.sessionId) return;
		void rpc
			.request<GoalDetail>("session.goal", { sessionId: store.sessionId, op: "show" })
			.then(d => setSessionGoalDetail(d ?? null))
			.catch(() => setSessionGoalDetail(null));
	}, [rpc, store?.sessionId]);
	useEffect(() => {
		if (agentRole.id === "coder") refreshSessionGoal();
		else setSessionGoalDetail(null);
	}, [agentRole.id, refreshSessionGoal]);
	/**
	 * Open a bot's own conversation (works pod's receiver jump, private-chat
	 * faces). `session.create { botId }` is idempotent — one conversation
	 * per bot — so this resumes the bot's chat rather than minting a second.
	 */
	const openBotChat = useCallback(
		async (botId: string): Promise<void> => {
			if (!rpc) return;
			try {
				const { sessionId } = await rpc.request<{ sessionId: string }>("session.create", { botId });
				// Seed the lane before the switch: the row read lands a tick
				// later, and the first frame must already be the bot lane.
				seedAgentRole(sessionId, { id: "bot", ownerId: botId });
				onOpenSession?.(sessionId);
			} catch {
				// A bot that no longer exists simply does not open; the chat stays.
			}
		},
		[rpc, onOpenSession],
	);
	/**
	 * Delegations involving this conversation's bot (or its room's members),
	 * for the island works pod: the record the bots keep between themselves,
	 * made person-visible with the same closing moves. Polled on the lane
	 * cadence like the room record; actions refresh immediately.
	 */
	const [botWorks, setBotWorks] = useState<IslandWorkView[]>([]);
	const [botLearnings, setBotLearnings] = useState<IslandPendingLearning[]>([]);
	// Server-side message reactions (W372 session.reactions): fetched for
	// the bot lane's current session; toggles write through and refresh
	// the touched entry from the RPC response.
	const [serverReactions, setServerReactions] = useState<ReadonlyMap<string, ReactionEntryView[]>>(new Map());
	useEffect(() => {
		if (!rpc || !store?.sessionId || toolLaneOf(agentRole) !== "bot") {
			setServerReactions(new Map());
			return;
		}
		const currentSessionId = store.sessionId;
		let alive = true;
		void rpc
			.request<{ reactions?: Record<string, ReactionEntryView[]> }>("session.reactions", {
				sessionId: currentSessionId,
			})
			.then(res => {
				if (alive) setServerReactions(new Map(Object.entries(res?.reactions ?? {})));
			})
			.catch(() => {});
		const off = rpc.addEventListener?.(event => {
			const payload = event.payload as
				| {
						type?: string;
						sessionId?: string;
						entryId?: string;
						reactions?: ReactionEntryView[];
				  }
				| undefined;
			if (
				!alive ||
				payload?.type !== "session.reactions.changed" ||
				payload.sessionId !== currentSessionId ||
				typeof payload.entryId !== "string" ||
				!Array.isArray(payload.reactions)
			) {
				return;
			}
			const { entryId, reactions } = payload;
			setServerReactions(prev => {
				const next = new Map(prev);
				if (reactions.length > 0) next.set(entryId, reactions);
				else next.delete(entryId);
				return next;
			});
		});
		return () => {
			alive = false;
			off?.();
		};
	}, [rpc, store?.sessionId, agentRole]);
	const handleToggleReaction = useCallback(
		(sessionId: string, entryId: string, emoji: string): void => {
			if (!rpc) return;
			void rpc
				.request<{ reactions: ReactionEntryView[] }>("session.reactionToggle", { sessionId, entryId, emoji })
				.then(res => {
					setServerReactions(prev => {
						const next = new Map(prev);
						if (res.reactions.length > 0) next.set(entryId, res.reactions);
						else next.delete(entryId);
						return next;
					});
				})
				.catch(() => {});
		},
		[rpc],
	);
	const [memoryReviews, setMemoryReviews] = useState<IslandMemoryReview[]>([]);
	const [workNudges, setWorkNudges] = useState<Record<string, string>>({});
	const refreshBotWorks = useCallback((): void => {
		if (!rpc || (!sessionBotId && !roomId)) {
			setBotWorks([]);
			setBotLearnings([]);
			setMemoryReviews([]);
			return;
		}
		void rpc
			.request<IslandWorkView[]>("bot.works", {})
			.then(list => setBotWorks(Array.isArray(list) ? list : []))
			.catch(() => {});
		if (sessionBotId) {
			// Pending learnings ride the same cadence: a bot proposes during
			// its turns and the pod appears without a manual refresh.
			void rpc
				.request<IslandPendingLearning[]>("bot.learnings", { id: sessionBotId })
				.then(list => setBotLearnings(Array.isArray(list) ? list : []))
				.catch(() => {});
		}
		// Pending idle memory reviews (#W360 item 2) ride the same cadence,
		// for the bot's own chat or the room the person is speaking in.
		const reviewOwner = sessionBotId
			? { ownerKind: "bot" as const, ownerId: sessionBotId }
			: roomId
				? { ownerKind: "group" as const, ownerId: roomId }
				: null;
		if (reviewOwner) {
			void rpc
				.request<{ reviews?: IslandMemoryReview[] }>("memory.reviews", reviewOwner)
				.then(result => setMemoryReviews(Array.isArray(result?.reviews) ? result.reviews : []))
				.catch(() => {});
		}
	}, [rpc, sessionBotId, roomId]);
	const decideLearning = useCallback(
		(learningId: string, approve: boolean): void => {
			if (!rpc || !sessionBotId) return;
			void rpc
				.request("bot.learningDecide", { id: sessionBotId, learningId, approve })
				.then(refreshBotWorks)
				.catch(() => refreshBotWorks());
		},
		[rpc, sessionBotId, refreshBotWorks],
	);
	const decideMemoryReview = useCallback(
		(reviewId: string, approve: boolean): void => {
			if (!rpc || (!sessionBotId && !roomId)) return;
			void rpc
				.request("memory.reviewDecide", {
					ownerKind: sessionBotId ? "bot" : "group",
					ownerId: sessionBotId ?? roomId ?? "",
					reviewId,
					approve,
				})
				.then(refreshBotWorks)
				.catch(() => refreshBotWorks());
		},
		[rpc, sessionBotId, roomId, refreshBotWorks],
	);
	useEffect(() => {
		refreshBotWorks();
		if (!sessionBotId && !roomId) return undefined;
		const timer = window.setInterval(refreshBotWorks, 15_000);
		return () => window.clearInterval(timer);
	}, [refreshBotWorks, sessionBotId, roomId]);
	const actOnBotWork = useCallback(
		(method: "bot.workCancel" | "bot.workResume" | "bot.workAbandon", workId: string): void => {
			if (!rpc) return;
			void rpc
				.request(method, { workId })
				.then(refreshBotWorks)
				.catch(() => refreshBotWorks());
		},
		[rpc, refreshBotWorks],
	);
	const nudgeBotWork = useCallback(
		(workId: string): void => {
			const text = (workNudges[workId] ?? "").trim();
			if (!rpc || !text) return;
			void rpc
				.request("bot.workNudge", { workId, text })
				.then(() => {
					setWorkNudges(prev => {
						const next = { ...prev };
						delete next[workId];
						return next;
					});
					refreshBotWorks();
				})
				.catch(() => {});
		},
		[rpc, workNudges, refreshBotWorks],
	);
	const sessionWorks = sessionBotId
		? botWorks.filter(work => work.fromBotId === sessionBotId || work.toBotId === sessionBotId)
		: [];
	const islandPods: IslandPodModel[] = [
		sessionGoalIslandPod({
			detail: sessionGoalDetail,
			rpc,
			sessionId: store?.sessionId ?? "",
			onChanged: refreshSessionGoal,
			onClose: () => setOpenIslandPod(null),
		}),
		approvalsIslandPod({
			count: snap?.approvals.length ?? 0,
			approvals: snap?.approvals,
			onJump: () => window.dispatchEvent(new Event("musepi-gui-focus-approvals")),
			onDecide: onDecideApproval,
			onAllowForSession: onAllowApprovalForSession,
			onAlwaysAllow: onAlwaysAllowApproval,
		}),
		asksIslandPod({
			count: asks.length,
			onJump: () => window.dispatchEvent(new Event("musepi-gui-focus-asks")),
		}),
		connectionState !== undefined && connectionState !== "open"
			? connectionIslandPod({
					state: connectionState,
					onReconnect: () => onReconnect?.(),
				})
			: null,
		agentRole.id === "bot" || agentRole.id === "group"
			? memoryIslandPod({
					count: memoryActivity?.count ?? 0,
					onOpen: () => openMemoryDialog(agentIslandAvatarRef.current),
				})
			: null,
		todoIslandPod({
			phases: todoBoard.phases,
			total: todoBoard.total,
			done: todoBoard.done,
			hasActive: todoBoard.hasActive,
			current: todoBoard.current,
			appendText: todoBoard.appendText,
			onAppendChange: todoBoard.setAppendText,
			onOp: todoBoard.op,
		}),
		worksIslandPod({
			works: sessionWorks,
			nudges: workNudges,
			onNudgeChange: (workId, text) => setWorkNudges(prev => ({ ...prev, [workId]: text })),
			onCancel: workId => actOnBotWork("bot.workCancel", workId),
			onResume: workId => actOnBotWork("bot.workResume", workId),
			onAbandon: workId => actOnBotWork("bot.workAbandon", workId),
			onNudge: nudgeBotWork,
			onOpenBotChat: botId => void openBotChat(botId),
		}),
		helpersIslandPod({
			helpers: helperCards,
			readOnly,
			onStop: stopHelper,
			onOpenActivity: openBotActivityPane,
		}),
		learningIslandPod({
			items: sessionBotId ? botLearnings : [],
			onDecide: decideLearning,
		}),
		memoryReviewIslandPod({
			items: memoryReviews,
			onDecide: decideMemoryReview,
		}),
		jobsIslandPod({
			running: runningJobs,
			now: islandNow,
			onCancel: jobId => void cancelIslandJob(jobId),
			onDetails: () => {
				setActiveView("jobs");
				if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
			},
		}),
	].filter((pod): pod is IslandPodModel => pod !== null);
	const islandPodIds = islandPods.map(pod => pod.id).join(",");
	/** The pill NEVER shrinks to avatar-only — neither reference island does
	 *  that (DS Bot's compact and KiroCrew's pill both keep the labelled
	 *  pill). What rests hidden is the DECK (islandDeckHidden below, after
	 *  roomGoalPods): kept mounted and folded to zero height by HeightMorph
	 *  so hover springs it back instead of popping it in. */
	const [islandHover, setIslandHover] = useState(false);
	const islandHoverTimer = useRef<number | null>(null);
	const islandHoverEnter = useCallback((): void => {
		if (islandHoverTimer.current !== null) {
			window.clearTimeout(islandHoverTimer.current);
			islandHoverTimer.current = null;
		}
		setIslandHover(true);
	}, []);
	// The pill and the deck are separate hit targets with a 6px gap between
	// them; a short close delay bridges the travel so the deck does not
	// fold shut mid-journey (the standard hover-intent dwell).
	const islandHoverLeave = useCallback((): void => {
		if (islandHoverTimer.current !== null) window.clearTimeout(islandHoverTimer.current);
		islandHoverTimer.current = window.setTimeout(() => {
			islandHoverTimer.current = null;
			setIslandHover(false);
		}, 180);
	}, []);
	/* Width morph (shared scene-morph hook): the pill's width follows its
	 * content (status text, notice) as one spring instead of jumping — the
	 * CSS max-width ceiling transition alone never moved (content sat
	 * under both ceilings). */
	// The deck's presence is part of the width story: when pods appear (or
	// the deck unfolds on hover, or a pod panel opens) the body must spring
	// to deck width WITH its height morph, not snap wide first and then
	// animate tall — the reported "宽度突变，然后展开到一半" sequence.
	/** Floating two-bot DM overlay opened from a message_bot marker or the
	 *  header DM button (ds-bot ExchangeDialog / rakazo PeerMessagesOverlay
	 *  parity). Keeps the underlying chat mounted while the shared top island
	 *  body morphs directly into the two-bot DM capsule. */
	const [dmOverlay, setDmOverlay] = useState<{
		sessionId: string;
		roomId: string;
		viewerBotId: string;
		members: Array<{ id: string; name: string }>;
	} | null>(null);
	// Switching sessions in the sidebar dismisses any open DM overlay.
	useEffect(() => {
		setDmOverlay(null);
	}, [store?.sessionId]);
	const closeDmOverlay = useCallback((): void => setDmOverlay(null), []);
	const islandWidthKey = `${agentIdentity.status.label}|${islandNotice?.text ?? ""}|${agentIdentity.displayName}|${agentRole.id}|${store?.sessionId ?? ""}|${agentInfoExpanded ? "x" : ""}|${islandPods.length > 0 ? "d" : ""}|${openIslandPod ?? ""}|${islandHover ? "v" : ""}|${dmOverlay ? `dm:${dmOverlay.roomId}:${dmOverlay.members.map(m => m.id).join(",")}` : ""}`;
	useMorphWidth(islandBodyRef, islandWidthKey, { maxWidth: 520 });
	// A pod that stops applying must not leave its panel open.
	useEffect(() => {
		if (openIslandPod !== null && !islandPodIds.split(",").includes(openIslandPod)) setOpenIslandPod(null);
	}, [islandPodIds, openIslandPod]);
	// The deck is chrome, not a modal: Escape or a press outside closes it, and
	// the open panel owns Escape while it is up.
	useEffect(() => {
		if (openIslandPod === null) return undefined;
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			event.preventDefault();
			event.stopPropagation();
			setOpenIslandPod(null);
		};
		const onDown = (event: PointerEvent): void => {
			const target = event.target;
			if (target instanceof Node && islandDeckRef.current?.contains(target)) return;
			setOpenIslandPod(null);
		};
		window.addEventListener("keydown", onKey, true);
		document.addEventListener("pointerdown", onDown, true);
		return () => {
			window.removeEventListener("keydown", onKey, true);
			document.removeEventListener("pointerdown", onDown, true);
		};
	}, [openIslandPod]);
	// Freeze resting-height publishing not only while a pod panel is open, but
	// also throughout its collapse spring: when `openIslandPod` flips back to
	// null, HeightMorph is still shrinking from the expanded panel height down
	// to the resting row height. Publishing mid-collapse pushed the transcript's
	// padding-top down to the expanded height and re-rendered ChatView every
	// frame, making collapse visibly jump and stutter.
	const podClosingRef = useRef(false);
	if (openIslandPod !== null) podClosingRef.current = true;
	const syncDeckHeightRef = useRef<(() => void) | null>(null);
	const handleIslandDeckSettled = useCallback((): void => {
		if (openIslandPod !== null) return;
		if (!podClosingRef.current) return;
		podClosingRef.current = false;
		syncDeckHeightRef.current?.();
	}, [openIslandPod]);
	// Publish the deck's resting height onto the transcript scroller (the same
	// leaf-writer pattern the composer insets use: writing the custom property on
	// the column would restyle every virtualized row). Observing the deck keeps
	// the reserved transcript inset in step with resting pod additions/removals
	// while never moving the transcript during pod panel expand/collapse.
	useEffect(() => {
		const deck = islandDeckRef.current;
		const scroller = transcriptRef.current;
		if (!deck || !scroller) return undefined;
		const write = (): void => {
			if (openIslandPod !== null) return;
			if (podClosingRef.current) {
				if (deck.querySelector("[data-morphing='true']") !== null) return;
				podClosingRef.current = false;
			}
			const height = deck.offsetHeight;
			const value = `${height}px`;
			if (scroller.style.getPropertyValue("--gui-island-deck-h") !== value) {
				scroller.style.setProperty("--gui-island-deck-h", value);
			}
			// Also publish on the chat body: the ⌘F find bar and the floating
			// message-tree panel anchor inside the body (not the scroller) and
			// must clear the island deck instead of painting over it.
			const body = scroller.closest<HTMLElement>(".gui-chat-body");
			if (body && body.style.getPropertyValue("--gui-island-deck-h") !== value) {
				body.style.setProperty("--gui-island-deck-h", value);
			}
			setIslandDeckRestH(prev => (prev === height ? prev : height));
		};
		syncDeckHeightRef.current = write;
		write();
		if (typeof ResizeObserver !== "function") return undefined;
		const observer = new ResizeObserver(write);
		observer.observe(deck);
		return () => {
			if (syncDeckHeightRef.current === write) syncDeckHeightRef.current = null;
			observer.disconnect();
		};
	}, [openIslandPod, islandPodIds]);
	// 「对话在视」id 集,交给地图/轨迹/消息树判离路径。
	//
	// 这是 M82 遗留 P2 的修法:此前交给地图的是 `trustedPathIds`——walk/pin 的
	// 原始 id 集,不知道 daemon 只回 200 条的窗口边界。于是同一份会话,转录按
	// `filterVisibleEntries` 说「这是历史」,地图按原始集说「这是旁支」:
	// 尾部 parentId 全 null 时整条 live 会话被画成支线,截断 walk + 260 行时
	// 第 1-30 轮(转录照常显示)被涂成离路径。
	//
	// 现在只从**转录自己的输出**投影:转录显示什么,地图就认什么为主线。窗口
	// 规则仍只有一处(`filterVisibleEntries`),地图不再独立理解它。
	const onPathIds = useMemo(
		() => transcriptPathIds(snap?.entries ?? [], visibleEntries),
		[snap?.entries, visibleEntries],
	);
	// The leaf is "historical" when it already has children — sending now
	// would fork a new branch under it.
	const leafChildren = useMemo(() => {
		if (!effectiveLeaf) return [];
		return branchChildren.get(effectiveLeaf) ?? [];
	}, [branchChildren, effectiveLeaf]);
	const labelOf = (entry: { id: string } | undefined, fallback: string): string => {
		if (!entry) return fallback;
		const raw = (snap?.entries ?? []).find(
			e => typeof e === "object" && e !== null && (e as { id?: unknown }).id === entry.id,
		);
		if (!raw || typeof raw !== "object") return fallback;
		const m = (raw as { message?: { content?: unknown } }).message;
		const blocks = Array.isArray(m?.content) ? (m.content as Array<{ type?: string; text?: string }>) : [];
		const text =
			typeof m?.content === "string"
				? m.content
				: blocks
						.filter(b => b?.type === "text")
						.map(b => b.text ?? "")
						.join(" ");
		return text.replace(/\s+/g, " ").trim().slice(0, 60) || fallback;
	};
	const breadcrumb: BreadcrumbSegment[] = useMemo(
		() =>
			leafPath.map((p, i) => ({
				id: p.id,
				kind: (p.kind as "user") === "user" ? "user" : p.kind === "toolResult" ? "toolResult" : "assistant",
				label: labelOf(p, i === 0 ? t("transcript.root") : "…"),
			})),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[leafPath],
	);
	// Deepest node of the branch starting at `id` (newest-child chain). The
	// branch switcher navigates to this TIP, not to the picked node: picking a
	// USER-message sibling would otherwise be re-answered in place (branchAt
	// maps user messages to their parent) and its reply would fall off the
	// active path.
	const branchTipOf = useCallback(
		(id: string): string => {
			let cursor = id;
			const seen = new Set<string>([id]);
			for (;;) {
				const kids = branchChildren.get(cursor);
				const next = kids && kids.length > 0 ? kids[kids.length - 1]?.id : undefined;
				if (!next || seen.has(next)) return cursor;
				seen.add(next);
				cursor = next;
			}
		},
		[branchChildren],
	);
	const switchBranch = useCallback(
		async (childId: string): Promise<void> => {
			// Tree-op guard (runTreeOp, 2026-09-16收口): switchBranch was the
			// one mutation entry left on the raw confirm+stop path with a
			// render-frozen `snap` — the same class of race as retry/rewind.
			// snapRef reads the LATEST working flag inside the guard.
			await runTreeOp(async () => {
				// Jump the transcript to the picked sibling first, then move the
				// session leaf there (branchAt) so continuing forks from it.
				// The leaf pin is set by branchTo ONLY on success — pre-pinning
				// here left the view filtered to the picked sibling while the
				// daemon leaf stayed put whenever the branch move failed, so
				// the next send appended under the OLD branch invisibly.
				const target = branchTipOf(childId);
				requestJump({ entryId: target });
				await branchTo(target, target);
			});
		},
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[runTreeOp, branchTipOf, branchTo],
	);
	// switchToNode: 统一树节点切换入口(画布双击/面包屑/分支切换)。
	// 对齐 TUI /tree 的 navigateTree 语义——移动到目标 leaf + 滚动 + 回填草稿。
	// 消息树浮窗的行点击不再走这里:那是纯跳转(onJump),不改变 leaf。
	const switchToNode = useCallback(
		async (id: string, opts?: { backfillDraft?: boolean }): Promise<void> => {
			// Tree-op guard (runTreeOp): moving the leaf under an in-flight run
			// re-anchors it — confirm + stop + wait like retry/rewind/fork.
			await runTreeOp(async () => {
				requestJump({ entryId: id });
				// #12: an explicit node switch supersedes the revert dock — its undo
				// target is the leaf we CAME FROM, which this jump just replaced.
				setJumpBack(null);
				// Pin the clicked node itself: branchAt answers a USER message by
				// positioning at its parent, and following that leaf hid the node
				// the user just navigated to.
				const res = await branchTo(id, id);
				// 切换语义可显式关草稿回填(地图「切换到此分支」:纯切分支,
				// 若带着上一轮重答留下的草稿会让输入框停留在旧文本)。
				if (res?.editorText && opts?.backfillDraft !== false) setPendingEdit({ text: res.editorText });
			});
		},
		// P1-12: the entry lookup inside reads id/timestamp — both immutable
		// across content upserts — so structureRev (list shape) is the correct
		// freshness gate, and it keeps this callback stable across streaming
		// frames (it feeds the memo'd canvas cards via onSwitchToBranch). The
		// eslint comment below predates the biome-only setup (biome's
		// useExhaustiveDependencies is off) and is kept for editors running
		// the eslint plugin.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[snap?.structureRev, runTreeOp, branchTo],
	);

	// Lazy history backfill: the transcript fires this
	// when its tail window is fully expanded and the user scrolls up past
	// the oldest loaded entry. Pages the next chunk from session.history
	// (cursor = oldest loaded entry id) and prepends it into the store —
	// the daemon keeps the full transcript, nothing is lost.
	const activeHistoryStoreRef = useRef(store);
	activeHistoryStoreRef.current = store;
	const loadingOlder = snap?.historyLoading === true;
	// Key-based prepend anchoring (Transcript.anchorCtlRef): captured before
	// the session.history RPC, restored after the prepend commits — the old
	// scrollHeight-delta compensation jumped blindly (streaming tail growth
	// and estimate corrections both skew the delta) and triggered
	// measurement-correction cascades.
	const anchorCtlRef = useRef<TranscriptAnchorCtl | null>(null);
	// Bot part stitching: when this session's own history is exhausted, the
	// scroll-up gesture loads the previous part's entries and seams them
	// above the view (one continuous conversation across sessions). The bot
	// identity mirror lives here because loadOlder's closure must not chase
	// sessionBot state through renders; the load effect below keeps it fresh.
	const sessionBotRef = useRef<BotIdentity | null>(null);
	const roomRef = useRef<RoomSettingsValue | null>(null);
	// Mirrors for the tool-render host below (declared later in the body):
	// the marker's face lookup and DM open must not chase later state.
	const otherBotsRef = useRef<Array<{ id: string; name: string; avatar?: string; color?: string }>>([]);
	const dmBotsRef = useRef<Record<string, { name: string; avatar?: string; color?: string }>>({});
	/** Last non-DM session opened here — the DM capsule's close returns to it. */
	const stitchedPartsRef = useRef<
		Array<{ partId: string; seamEntryId: string | null; beforeId: string | null; hasMore: boolean }>
	>([]);
	const stitchingPartRef = useRef(false);
	useEffect(() => {
		stitchedPartsRef.current = [];
	}, [sessionBotId, roomId, store?.sessionId]);
	// Scroll-up stitching, two depths: page deeper into the oldest stitched
	// part first (its snapshot was a tail window), and only when that part
	// is exhausted cross to the next older part. Attempts whose seam entry
	// left the view (a snapshot reload un-stitches) are forgotten so the
	// part can stitch again; empty parts stay attempted.
	const stitchOlderBotPart = useCallback(async (): Promise<boolean> => {
		const activeStore = activeHistoryStoreRef.current;
		const owner = sessionBotRef.current ?? roomRef.current;
		const archived = owner?.parts ?? [];
		const currentPointer = owner?.currentSessionId;
		if (!rpc || !activeStore || (!archived.length && !currentPointer) || stitchingPartRef.current) return false;
		const viewIds = new Set((activeStore.getSnapshot().entries ?? []).map(e => e.id));
		stitchedPartsRef.current = stitchedPartsRef.current.filter(
			a => a.seamEntryId === null || viewIds.has(a.seamEntryId),
		);
		stitchingPartRef.current = true;
		try {
			// Depth first: page the oldest stitched part deeper via its own
			// session.history cursor before crossing to the next older part.
			const deepest = [...stitchedPartsRef.current].reverse().find(a => a.hasMore && a.beforeId);
			if (deepest) {
				const page = await rpc.request<HistoryPage>("session.history", {
					sessionId: deepest.partId,
					beforeId: deepest.beforeId,
					maxMessages: HISTORY_PAGE_MESSAGES,
				});
				if (activeHistoryStoreRef.current !== activeStore) return false;
				const entries = page?.entries ?? [];
				const ok = activeStore.prependStitchedPart(entries);
				const nextBeforeId = page?.nextBeforeId ?? entries[0]?.id ?? null;
				stitchedPartsRef.current = stitchedPartsRef.current.map(a =>
					a.partId === deepest.partId
						? { ...a, beforeId: nextBeforeId, hasMore: (page?.remaining ?? 0) > 0 && nextBeforeId !== null }
						: a,
				);
				return ok;
			}
			const sequence = [
				...archived,
				...(currentPointer && !archived.includes(currentPointer) ? [currentPointer] : []),
			];
			const idx = sequence.indexOf(activeStore.sessionId);
			const candidates = (idx >= 0 ? sequence.slice(0, idx) : [...archived]).filter(
				id => !stitchedPartsRef.current.some(a => a.partId === id),
			);
			const targetId = candidates[candidates.length - 1];
			if (!targetId) return false;
			const res = await rpc.request<{
				entries?: SessionEntry[];
				tail?: { hasMore: boolean; beforeId: string | null };
			}>("session.snapshot", { sessionId: targetId });
			if (activeHistoryStoreRef.current !== activeStore) return false;
			const entries = res?.entries ?? [];
			const seamEntryId = entries[entries.length - 1]?.id ?? null;
			const ok = activeStore.prependStitchedPart(entries);
			stitchedPartsRef.current = [
				...stitchedPartsRef.current,
				{
					partId: targetId,
					seamEntryId,
					beforeId: res?.tail?.beforeId ?? entries[0]?.id ?? null,
					hasMore: res?.tail?.hasMore === true,
				},
			];
			return ok;
		} catch {
			return false;
		} finally {
			stitchingPartRef.current = false;
		}
	}, [rpc]);
	/**
	 * Re-read the transcript from the daemon, so a "no reply" verdict is checked
	 * against fresh state rather than the live stream's view — the stream can drop a
	 * turn's events and leave the prompt as the last entry even though the daemon
	 * answered it.
	 *
	 * Mirrors the session_leaf_moved recovery: fetch a fresh snapshot and swap the
	 * view in place, preserving the store identity so the pinned leaf and the
	 * jump-back dock survive the refresh.
	 */
	const verifyTranscript = useCallback(async (): Promise<void> => {
		if (!rpc || !store) return;
		try {
			const res = await rpc.request<{
				snapshot: {
					entries: unknown[];
					state?: unknown;
					cursor: number;
					roundDurations?: [number, number][];
					tail?: { hasMore: boolean; beforeId: string | null };
				};
			}>("session.resume", { sessionId: store.sessionId });
			store.reloadFromSnapshot({
				entries: res.snapshot.entries as never,
				state: res.snapshot.state as never,
				cursor: res.snapshot.cursor,
				roundDurations: res.snapshot.roundDurations,
				tail: res.snapshot.tail,
			});
		} catch {
			// Daemon restarting, session gone, or an older daemon without the call:
			// the reconnect path re-opens the session. Swallowed on purpose — the dock
			// reads a settled-but-failed check as "still no reply", which is the
			// honest reading of a daemon it could not reach.
		}
	}, [rpc, store]);
	const loadOlder = useCallback(async (): Promise<void> => {
		if (!rpc || !store) return;
		const anchor: TranscriptAnchor | null = anchorCtlRef.current?.capture() ?? null;
		const sessionId = store.sessionId;
		const cursorStale = (): boolean => store.historyBlockedReason === "stale";
		let loaded = await store.loadOlder(
			beforeId =>
				rpc.request<HistoryPage>("session.history", { sessionId, beforeId, maxMessages: HISTORY_PAGE_MESSAGES }),
			// A stale cursor is repair, not the end of the session: one round
			// trip for a snapshot whose anchors the daemon still knows, then the
			// same gesture pages. `verifyTranscript` already knows how to read
			// that snapshot, so the repair costs no new protocol.
			async () => {
				if (!cursorStale()) return false;
				return store.recoverHistory(async () => {
					const res = await rpc.request<{
						snapshot: {
							entries: unknown[];
							state?: unknown;
							cursor: number;
							roundDurations?: [number, number][];
							tail?: { hasMore: boolean; beforeId: string | null };
						};
					}>("session.resume", { sessionId });
					return res.snapshot;
				});
			},
		);
		// Own history exhausted (and not blocked/stalled): cross the part seam
		// and stitch the previous bot part above the view, same anchor flow.
		if (!loaded && activeHistoryStoreRef.current === store && !store.hasMore && !store.historyBlockedReason) {
			loaded = await stitchOlderBotPart();
		}
		if (!loaded || activeHistoryStoreRef.current !== store) return;
		requestAnimationFrame(() => {
			requestAnimationFrame(() => {
				if (anchor && activeHistoryStoreRef.current === store) anchorCtlRef.current?.restore(anchor);
			});
		});
	}, [rpc, store, stitchOlderBotPart]);
	// Stable identity for the Transcript observer (rebuilding the observer
	// on every render would thrash the IntersectionObserver).
	const onLoadOlderStable = useCallback((): void => {
		void loadOlder();
	}, [loadOlder]);
	// ── ⌘F in-conversation find ────────────────────────────────────────
	// The daemon search is scoped to this session, so it sees the WHOLE
	// conversation rather than only the loaded transcript window; the jump
	// then pages the hit in through the normal transcript path. Hits arrive
	// newest first, so ↑ walks towards the present and ↓ back through history.
	const [findOpen, setFindOpen] = useState(false);
	const [findQuery, setFindQuery] = useState("");
	const [findHits, setFindHits] = useState<readonly FindHit[]>([]);
	const [findIndex, setFindIndex] = useState(-1);
	const [findSearching, setFindSearching] = useState(false);
	const findSessionId = store?.sessionId ?? null;
	// Monotonic request token: a slow reply for an abandoned query must not
	// land on top of a newer one — the debounce alone doesn't order the RPCs.
	const findTokenRef = useRef(0);
	useEffect(() => {
		if (!findOpen) return;
		const token = ++findTokenRef.current;
		const q = findQuery.trim();
		if (!q || !rpc || !findSessionId) {
			setFindHits([]);
			setFindIndex(-1);
			setFindSearching(false);
			return;
		}
		setFindSearching(true);
		const timer = setTimeout(() => {
			void rpc
				.request<{ matches: { timestamp: number; content: string }[] }>("session.search", {
					query: q,
					sessionId: findSessionId,
					limit: 200,
				})
				.then(res => {
					if (token !== findTokenRef.current) return;
					const hits = (res?.matches ?? [])
						.filter(m => typeof m.timestamp === "number" && Number.isFinite(m.timestamp))
						.map(m => ({
							timestampMs: m.timestamp,
							snippet: m.content.trim().slice(0, 160),
						}));
					setFindHits(hits);
					// Land on the first hit straight away: opening find with a query
					// already typed should reveal something.
					setFindIndex(hits.length > 0 ? 0 : -1);
					setFindSearching(false);
				})
				.catch(() => {
					if (token !== findTokenRef.current) return;
					setFindHits([]);
					setFindIndex(-1);
					setFindSearching(false);
				});
		}, 200);
		return () => clearTimeout(timer);
	}, [findOpen, findQuery, rpc, findSessionId]);
	const openFind = useCallback((): void => setFindOpen(true), []);
	const closeFind = useCallback((): void => {
		setFindOpen(false);
		setFindQuery("");
		setFindHits([]);
		setFindIndex(-1);
	}, []);
	// The window-level ⌘F handler (app.tsx) owns the binding so it composes with
	// every other shortcut in one chain; ChatView takes the dispatch.
	useEffect(() => {
		const onOpen = (): void => openFind();
		window.addEventListener("musepi-gui-find-in-chat", onOpen);
		return () => window.removeEventListener("musepi-gui-find-in-chat", onOpen);
	}, [openFind]);
	// Leaving the session (or switching to the canvas overview, which has no
	// transcript to search) must not leave a find bar over a pane it cannot
	// search — its hits would still be the previous session's.
	useEffect(() => {
		if (!findSessionId || viewMode === "canvas") closeFind();
	}, [findSessionId, viewMode, closeFind]);
	const stepFind = useCallback(
		(delta: number): void => {
			setFindIndex(prev => {
				const n = findHits.length;
				if (n === 0) return -1;
				return (Math.max(prev, 0) + delta + n) % n;
			});
		},
		[findHits.length],
	);
	// Jump via requestJumpRef — the single owner of "put this row on screen"
	// (pages older chunks, opens the compaction fold, scrolls the virtualizer,
	// flashes the row). Same path the TurnNavigator and the canvas use. The
	// indirection exists because requestJump is declared further down (it
	// depends on loadOlder) while this block needs to reach it.
	// The daemon's message table has no wire entry id (P1-17), so a hit
	// arrives as timestamp + text; JumpTarget resolves that against the loaded
	// entries and disambiguates same-millisecond collisions by content.
	const jumpToHit = useCallback((hit: FindHit): void => {
		requestJumpRef.current?.({ timestampMs: hit.timestampMs, snippet: hit.snippet });
	}, []);
	// Reveal the selected hit. Keyed on the selected HIT rather than the
	// query, so typing never yanks the viewport on a keystroke.
	const selectedHit = findIndex >= 0 ? findHits[findIndex] : undefined;
	useEffect(() => {
		if (selectedHit) jumpToHit(selectedHit);
	}, [selectedHit, jumpToHit]);
	// Overview surfaces share the transcript's bounded history window. Older
	// pages arrive only through store.loadOlder (explicit map/trajectory action
	// or a targeted jump), so opening a long session never backfills everything.
	const overviewEntries = (snap?.entries ?? []) as SessionEntry[];
	// 激活路径过滤(概览面):回退/切分支后,时间线/统计只应呈现"当前这条分
	// 支"的轮次——兄弟分支的轮属于树视图(地图/分支树保留全量淡显),不属于
	// 会话在视内容。与 transcript 同一套 leaf-walk 契约;null = 拓扑不可信且
	// 无 daemon 捎带路径 → 概览回退全量(旧行为)。
	const pathEntries = useMemo(
		() =>
			filterVisibleEntries(overviewEntries, leafWalk, activePathIds, {
				// Same authority as the transcript: the daemon's post-move path
				// decides which turns are on the active path, so the rail and the
				// map agree with what the conversation shows.
				authoritativePathIds: pinnedPathIds ?? undefined,
				pinnedToRoot: currentLeafKey === "root",
			}),
		[overviewEntries, leafWalk, activePathIds, currentLeafKey, pinnedPathIds],
	);
	const pathEntriesOrNull = leafWalk.complete || pinnedPathIds ? pathEntries : null;
	// Auto-backfill a truncated leading turn: when the daemon's initial 200-entry
	// tail slices a long turn so its opening user prompt sits in older history,
	// proactively page back (bounded to 3 turn-aligned batches per session) so
	// scrolling up reveals that turn's user message immediately without waiting.
	const leadingBackfillRef = useRef<{ sessionId: string; batches: number }>({ sessionId: "", batches: 0 });
	const leadingTurnTruncated = useMemo(() => hasTruncatedLeadingTurn(pathEntries), [pathEntries]);
	useEffect(() => {
		if (!rpc || !store) return;
		if (leadingBackfillRef.current.sessionId !== store.sessionId) {
			leadingBackfillRef.current = { sessionId: store.sessionId, batches: 0 };
		}
		if (!leadingTurnTruncated || !store.hasMore || store.historyBlocked || loadingOlder) return;
		if (leadingBackfillRef.current.batches >= 3) return;
		leadingBackfillRef.current.batches += 1;
		void loadOlder();
	}, [rpc, store, leadingTurnTruncated, loadingOlder, loadOlder]);
	// M1.11: data-driven TurnNavigator source — one lightweight record per turn
	// (~120B). The rail no longer measures turn positions from the DOM: rows
	// outside the transcript's render window don't exist to measure, which is
	// what made the rail drop turns on long sessions.
	//
	// Full-session index (session.turns): the local buildTurnIndex only covers
	// the LOADED window (the daemon tails 200 entries; older chunks page in on
	// scroll), so on a long session the rail silently dropped everything above
	// the paged-in region. The daemon scans the in-memory snapshot once and
	// ships one record per turn regardless of how much history is loaded; the
	// loaded set contributes only turns that arrived AFTER that scan (live
	// streaming), appended in timestamp order.
	const [daemonTurns, setDaemonTurns] = useState<TurnIndexItem[] | null>(null);
	useEffect(() => {
		if (!rpc || !store) {
			setDaemonTurns(null);
			return;
		}
		// Drop the previous session's index immediately: keeping it while the
		// new fetch is in flight painted the wrong rail on long sessions.
		setDaemonTurns(null);
		let cancelled = false;
		const sessionId = store.sessionId;
		// No `limit`: the daemon returns the full in-memory index. A limit of
		// 200 silently dropped older turns on long sessions, so the rail looked
		// empty / incomplete after a switch.
		rpc.request<{ turns: TurnIndexItem[] }>("session.turns", { sessionId })
			.then(res => {
				if (!cancelled) setDaemonTurns(Array.isArray(res?.turns) ? res.turns : null);
			})
			.catch(() => {
				// daemon predates session.turns / session unknown — fall back
				// to the loaded-window index.
				if (!cancelled) setDaemonTurns(null);
			});
		return () => {
			cancelled = true;
		};
	}, [rpc, store, store?.sessionId]);
	const loadedTurns = useMemo(() => buildTurnIndex(snap?.entries ?? []), [snap?.entries]);
	const railTurns = useMemo(() => {
		if (!daemonTurns) return loadedTurns;
		const byId = new Map(daemonTurns.map(turn => [turn.entryId, turn]));
		for (const turn of loadedTurns) {
			if (!byId.has(turn.entryId)) byId.set(turn.entryId, turn);
		}
		return [...byId.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
	}, [daemonTurns, loadedTurns]);
	// 分支在视:导航条只标激活路径上的轮次(兄弟分支的轮属于树视图,不在
	// 当前这条会话里)。仅在本地拓扑可信(walk complete)时过滤——那时整条
	// 路径都在加载窗内,过滤不丢轮;pinned 路径是尾窗截断集,按它过滤会把
	// 窗口外更早的路径轮抹掉,而 rail 还肩负全量索引 + 向上翻页的职责。
	const pathTurnIds = useMemo(() => {
		if (!leafWalk.complete || !pathEntriesOrNull) return null;
		const set = new Set<string>();
		for (const e of pathEntriesOrNull) {
			const id = (e as { id?: unknown }).id;
			if (typeof id === "string") set.add(id);
		}
		return set;
	}, [leafWalk.complete, pathEntriesOrNull]);
	const railTurnsInPath = useMemo(
		() => (pathTurnIds ? railTurns.filter(t => pathTurnIds.has(t.entryId)) : railTurns),
		[railTurns, pathTurnIds],
	);
	// TurnNavigator jump dispatcher (defined here — after loadOlder, which a jump
	// into the folded window pages through). The rail indexes the FULL session,
	// so the target may sit above the loaded window: page older chunks until
	// the entry materializes, then dispatch. (Dispatching immediately would
	// drop the jump — the Transcript resolves rows against the loaded set and
	// ignores requests it cannot find.)
	const requestJumpRef = useRef<((target: JumpTarget) => void) | null>(null);
	const requestJump = useCallback(
		(target: JumpTarget): void => {
			void (async () => {
				// Page until the target is inside the loaded window — the rail indexes
				// the FULL session, so a jump can target a row above the loaded set.
				let guard = 0;
				while (
					rpc &&
					store &&
					resolveJumpEntryId(snapRef.current?.entries, target) === null &&
					store.hasMore &&
					guard < 200
				) {
					guard++;
					await loadOlder();
				}
				// Unresolvable: drop it instead of dispatching a jump the Transcript
				// cannot satisfy. (Visible failure feedback is a separate P1-17 item.)
				const entryId = resolveJumpEntryId(snapRef.current?.entries, target);
				if (!entryId) return;
				jumpNonceRef.current += 1;
				setJumpRequest({ entryId, nonce: jumpNonceRef.current });
			})();
		},
		[rpc, store, loadOlder],
	);
	useEffect(() => {
		requestJumpRef.current = requestJump;
	}, [requestJump]);
	// P1-12: stable identities for the canvas card memo (TmNodeCard): the
	// previous inline arrows changed identity every ChatView render, which
	// recreated TurnMapCanvas's internal useCallbacks (they list these as
	// deps) and re-rendered every memo'd card on every streaming frame.
	// 双击/右键跳转:回对话模式 + 定位该轮(纯导航,不动 leaf)。
	const handleCanvasJumpToEntry = useCallback(
		(entryId: string): void => {
			setViewMode("chat");
			requestJump({ entryId });
		},
		[overviewEntries, requestJump],
	);
	// 「切换到此分支」:显式移动 leaf(session.branchAt,switchToNode 内含
	// 运行中保护 + 跳转)。纯切换语义关 branchAt 的草稿回填(地图锚 = 轮末
	// assistant/工具事件,本就不会回填;user 锚的重答回填属于「重新回答」,
	// 不属于切换),并清掉上一轮重答可能留下的草稿。
	const handleCanvasSwitchToBranch = useCallback(
		(id: string): void => {
			setPendingEdit(null);
			void switchToNode(id, { backfillDraft: false });
		},
		[switchToNode],
	);
	// 重答:分支到该轮并回填草稿(branchAt 定位在该轮本身,下一次发送即
	// 重答;运行中保护在 runTreeOp)。
	const handleCanvasBranchTo = useCallback(
		(id: string): void => {
			// Re-answer is the same leaf move as 撤回 (the turn leaves the active
			// path and its text comes back), so it asks the same question — once.
			const quote = userMessageText(snap?.entries.find(entry => entry.id === id));
			void withdrawSettled(quote, async () => {
				const res = await branchTo(id, id);
				if (res?.editorText) setPendingEdit({ text: res.editorText, replace: true });
			});
		},
		// Deliberately not listing withdrawSettled: it is a fresh closure each
		// render, and listing it would rebuild this card callback (fed to the
		// memo'd canvas) on every frame. It reads only confirm/runTreeOp/snapRef.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[runTreeOp, branchTo, snap?.entries],
	);
	const handleCanvasForkAt = useCallback(
		(id: string): void => {
			const entry = overviewEntries.find(
				e => typeof e === "object" && e !== null && (e as { id?: unknown }).id === id,
			);
			const isUser = entry?.type === "message" && entry.message.role === "user";
			void forkFromMessage(id, undefined, !isUser);
		},
		[overviewEntries, forkFromMessage],
	);
	const turnsData = useMemo(
		() => ({
			turns: railTurnsInPath,
			hasMoreAbove: store?.hasMore === true,
			// The rail's own pending state: the control must disable itself
			// rather than wait for the transcript's aria-hidden bar to move.
			loadingOlder,
			onRequestOlder: onLoadOlderStable,
		}),
		[railTurnsInPath, store?.hasMore, loadingOlder, onLoadOlderStable],
	);
	// Find-bar docking. `.gui-find` is absolutely positioned against
	// .gui-chat-body (the chat column's own box — it is the offset parent),
	// so the one thing it cannot know is how
	// much of that edge the TurnNavigator covers: the rail is a 24px absolutely-
	// positioned overlay hugging whichever side the user picked (设置 → 外观),
	// and its extent changes with the rail style and the turn count. Measure
	// it and publish the clearance rather than hardcoding a margin — a fixed
	// inset is what put the bar over the rail, then over the window edge.
	const FIND_EDGE_GAP_PX = 14;
	const FIND_RAIL_GAP_PX = 10;
	const chatBodyRef = useRef<HTMLDivElement | null>(null);
	// TurnNavigator returns null for an empty turn list, so its presence tracks the
	// same source it is fed; re-measure when that flips. The bot lane never
	// renders the rail (see the mount below), so it never counts as mounted
	// either — the sync falls back to the plain edge inset with no rail to
	// measure and no fake clearance left behind.
	const findRailMounted =
		toolLaneOf(agentRole) !== "bot" &&
		((viewMode === "canvas" ? canvasRail.turns : turnsData?.turns)?.length ?? 0) > 0;
	useEffect(() => {
		const host = chatBodyRef.current;
		if (!host) return;
		let lastValue = "";
		let rafId = 0;
		const sync = () => {
			rafId = 0;
			const rail = host.querySelector(".gui-turn-nav");
			let inset = FIND_EDGE_GAP_PX;
			if (rail instanceof HTMLElement) {
				const hostRect = host.getBoundingClientRect();
				const railRect = rail.getBoundingClientRect();
				// The rail hugs ONE edge; take the nearer side so the bar is pushed
				// inward from the rail instead of off the opposite edge.
				const extent = Math.min(hostRect.right - railRect.right, railRect.left - hostRect.left);
				if (extent > 0) inset = Math.max(inset, Math.ceil(extent + FIND_RAIL_GAP_PX));
			}
			const nextValue = `${inset}px`;
			if (nextValue !== lastValue) {
				lastValue = nextValue;
				host.style.setProperty("--gui-find-inset-end", nextValue);
			}
		};
		const schedule = () => {
			if (rafId) return;
			rafId = requestAnimationFrame(sync);
		};
		sync();
		const ro = new ResizeObserver(schedule);
		ro.observe(host);
		// The rail's extent tracks its own style and the turn count, so observe
		// it too for as long as it is mounted.
		const rail = host.querySelector(".gui-turn-nav");
		if (rail instanceof HTMLElement) ro.observe(rail);
		return () => {
			if (rafId) cancelAnimationFrame(rafId);
			ro.disconnect();
			host.style.removeProperty("--gui-find-inset-end");
		};
	}, [findRailMounted]);
	// The work-timer badge wants the ACTUAL effort this round used — the
	// last thinking_level_change entry carries the auto-classified resolved
	// level (the agent info tab shows the configured state; the badge must not).
	const resolvedThinkingLevel: string | null = (() => {
		if (!snap) return null;
		let level: string | null = null;
		for (const entry of snap.entries) {
			if (entry.type === "thinking_level_change") level = entry.thinkingLevel ?? null;
		}
		return level ?? snap.state?.thinkingLevel ?? null;
	})();
	// /btw shared state (floating card ↔ right-panel `panel.tab.side-question`).
	const btwSessionId = store?.sessionId ?? null;
	const btw = useBtwSessionState(btwSessionId);
	const [btwModels, setBtwModels] = useState<Array<{ value: string; label: string }>>([]);
	useEffect(() => {
		if (!rpc || btw.viewMode !== "floating") return;
		let alive = true;
		void rpc
			.request<Array<{ provider: string; id: string; name?: string }>>("models.listAvailable", {})
			.then(rows => {
				if (!alive || !Array.isArray(rows)) return;
				setBtwModels(
					rows
						.filter(r => r && typeof r.provider === "string" && typeof r.id === "string")
						.map(r => {
							const key = `${r.provider}/${r.id}`;
							return { value: key, label: r.name ? `${r.name} (${r.provider})` : key };
						}),
				);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc, btw.viewMode]);
	useEffect(() => {
		if (!rpc || !btwSessionId || btw.viewMode !== "floating" || !btw.pendingQuestion) return;
		const q = consumeBtwPendingQuestion(btwSessionId);
		if (!q) return;
		void askBtwTurn(
			rpc,
			btwSessionId,
			q,
			t("transcript.btwUnavailableNoActive"),
			t("transcript.btwFailedCheckDaemon"),
		);
	}, [rpc, btwSessionId, btw.viewMode, btw.pendingQuestion]);
	// Conversation transcript right-click menu (Shift+right-click preserves native menu).
	const [transcriptMenu, setTranscriptMenu] = useState<{ x: number; y: number; selection: string } | null>(null);
	const runTranscriptSlash = useCallback(
		(cmd: string): void => {
			const sid = store?.sessionId;
			if (rpc && sid) {
				void rpc
					.request<{ consumed?: boolean; prompt?: string }>("session.slashCommand", { sessionId: sid, text: cmd })
					.then(res => {
						if (res?.prompt && onSend) void onSend(res.prompt);
					})
					.catch(() => {});
				return;
			}
			window.dispatchEvent(new CustomEvent("musepi-gui-insert-text", { detail: { text: `${cmd} ` } }));
		},
		[rpc, store, onSend],
	);
	// Docked subagent detail (a swarm-card member row, the
	// composer's swarm chip or the agents roster). The detail belongs to the
	// right panel's agents view — the rail is the single navigation axis, so
	// selecting an agent opens THAT surface (expanding a folded panel)
	// instead of a standalone drawer, which the managed-browser page host
	// could cover.
	const [panelAgentId, setPanelAgentId] = useState<string | null>(null);
	// Session switch: the detail belongs to the session whose member row
	// opened it — a stale id must never resolve against another session's
	// agent list. (The store is disposed+recreated per openSession, so
	// without this reset the panel would linger across sessions.)
	useEffect(() => {
		setPanelAgentId(null);
	}, [store]);
	// Leaving the agents surface drops the docked detail: the layer lives in
	// the pane, and no other surface may end up underneath it.
	useEffect(() => {
		if (activeView !== "agents") setPanelAgentId(null);
	}, [activeView]);
	const selectAgent = (id: string | null): void => {
		if (id !== null) store?.markAgentViewed(id);
		setPanelAgentId(id);
	};
	const host = {
		hasAgent: (id: string) => snap?.agents.some(a => a.id === id) === true,
		openAgent: (id: string) => {
			if (snap?.agents.some(a => a.id === id) !== true) return;
			selectAgent(id);
			setActiveView("agents");
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		},
		// The message_bot marker's other end is THIS conversation's bot; the
		// peer's face comes from the same bot.list the DM picker reads.
		selfBotId: sessionBotId ?? undefined,
		botFaceInfo: (id: string) => {
			if (sessionBotRef.current?.id === id) {
				const bot = sessionBotRef.current;
				return { name: bot.name, avatar: bot.avatar, color: bot.color };
			}
			const dm = dmBotsRef.current[id];
			if (dm) return dm;
			const peer = otherBotsRef.current.find(bot => bot.id === id);
			return peer ? { name: peer.name, avatar: peer.avatar, color: peer.color } : undefined;
		},
		// Same resolution the header's DM button uses (find-or-create the
		// pair's room, then its session) — one path, two doors.
		openBotDm: async (fromBotId: string, toBotId: string): Promise<string | undefined> => {
			if (!rpc) return undefined;
			try {
				const self = sessionBotRef.current?.id === fromBotId ? sessionBotRef.current : null;
				const peerInfo = dmBotsRef.current[toBotId] ?? otherBotsRef.current.find(bot => bot.id === toBotId);
				const fromName = self?.name ?? t("agents.directMessageSelf");
				const toName = peerInfo?.name ?? toBotId;
				const rooms = await rpc.request<Array<{ id: string; memberIds: string[]; dm?: boolean }>>("group.list", {});
				const sessionId = await ensureDirectRoom(
					rpc,
					fromBotId,
					toBotId,
					{ from: fromName, to: toName },
					Array.isArray(rooms) ? rooms : [],
				);
				// Open the two-bot DM as a floating overlay over the current chat;
				// the persistent top avatar island springs directly into the two-bot
				// BotDmCapsule without navigating away from the active conversation.
				const dmRoomId = directRoomId(fromBotId, toBotId);
				setDmOverlay({
					sessionId,
					roomId: dmRoomId,
					viewerBotId: fromBotId,
					members: [
						{ id: fromBotId, name: fromName },
						{ id: toBotId, name: toName },
					],
				});
				return sessionId;
			} catch {
				return undefined;
			}
		},
		// Task card "转后台": the daemon adopts the running foreground spawn into
		// a background job, so the turn stops waiting but the agent keeps going.
		// A refusal (agent finished, background jobs disabled) surfaces as an
		// error toast — a silent no-op would read as a dead button.
		detachAgent: (id: string) => {
			void rpc
				.request<{ ok: boolean; jobId?: string; error?: string }>("agents.detach", { agentId: id })
				.then(res => {
					if (res?.ok === true) return;
					pushActionToast({
						kind: "error",
						message: t("tools.detachFailed"),
						details: res?.error,
					});
				})
				.catch((err: unknown) => {
					pushActionToast({
						kind: "error",
						message: t("tools.detachFailed"),
						details: err instanceof Error ? err.message : String(err),
					});
				});
		},
		// Inline widgets hand results back to the conversation (kimi
		// sendPrompt parity) — same path as the composer.
		sendPrompt: (text: string) => sendAndCloseJump(text),
		// Payload-omitted rows (daemon ships heavy blocks as empty shells):
		// fetch the full entry once per id and overlay it in the store;
		// failures release the claim so a later mount retries.
		restoreEntryPayload: (entryId: string) => {
			if (!store?.requestEntryRestore(entryId)) return;
			const sessionId = store.sessionId;
			void rpc
				.request<{ entry?: SessionEntry | null }>("session.entryPayload", { sessionId, entryId })
				.then(res => {
					if (res?.entry) store.applyRestoredEntry(res.entry);
					else store.forgetEntryRestore(entryId);
				})
				.catch(() => store.forgetEntryRestore(entryId));
		},
		// Tool cards with a "fix this in settings" action (web search
		// provider failures) jump straight to the matching section.
		openSettings: onOpenSettings ? (section?: string) => onOpenSettings(section) : undefined,
		openArtifact: snap?.sessionId
			? (id: string) => setArtifactPreview({ sessionId: snap.sessionId!, id })
			: undefined,
		// Delivery cards (`present`) and any other card with a file action. `open`
		// asks for the read-only right panel through the shared request (the same
		// event this view answers above); `reveal` is the OS file manager. Both are
		// optional capabilities the cards probe for.
		openFile: openFileInPanel,
		revealFile: electronBridge()?.openPath
			? async (path: string) => {
					const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
					const target = index > 0 ? path.slice(0, index) : path;
					return (await electronBridge()?.openPath?.(target)) ?? { ok: false, error: "unavailable" };
				}
			: undefined,
		// `knowledge` show: put a project plan in front of the user. The panel
		// switches to the project-knowledge surface and opens that plan; without
		// this the tool would claim to have shown something the user never saw.
		showPlan: (request: { directory: string; id: string; title: string }) =>
			openPlanFromChat(request.directory, request.id, request.title),
		// Widget card "下载为图片"/"复制为图片": rasterize the card and hand
		// the blob to the download/clipboard helper. modern-screenshot is imported
		// dynamically inside rasterizeToBlob on purpose (same as SaveImageDialog):
		// a static import would pull a large dependency into the main bundle for
		// a rarely used action. rasterizeToBlob also rebuilds sandboxed iframe
		// faces into same-origin shadows — the library's own iframe clone yields
		// an empty frame for them, which is what exported blank widget images.
		// Both actions return their promise so the card menu can show progress
		// and the result; failures surface through the toast channel — a silent
		// catch is what once made a blocked export read as a dead button.
		saveImage: async (element: HTMLElement, filename: string): Promise<void> => {
			try {
				const blob = await rasterizeToBlob(element, { pixelRatio: 2 });
				downloadBlob(filename, blob);
			} catch (err) {
				const detail = err instanceof Error ? err.message : String(err);
				window.dispatchEvent(
					new CustomEvent("musepi-gui-toast", { detail: `${t("settings.widgetDownloadImage")}: ${detail}` }),
				);
				throw err;
			}
		},
		copyImage: async (element: HTMLElement): Promise<void> => {
			try {
				const blob = await rasterizeToBlob(element, { pixelRatio: 2 });
				await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
			} catch (err) {
				const detail = err instanceof Error ? err.message : String(err);
				window.dispatchEvent(
					new CustomEvent("musepi-gui-toast", { detail: `${t("settings.copyImage2")}: ${detail}` }),
				);
				throw err;
			}
		},
		// The annotation tool's card-capture step: rasterize the card element
		// to a PNG blob; the overlay compositor merges it with the annotation
		// marks. The card hides the annotate action when this is absent.
		rasterizeCard: (element: HTMLElement) => rasterizeToBlob(element, { pixelRatio: 2 }),
		// Persisted inline images & user-message attachment cards resolve
		// `blob:sha256:` refs through the daemon's attachment RPCs.
		attachment: {
			stat: (hash: string) => rpc.request<AttachmentStatResult>("attachment.stat", { hash }),
			read: (hash: string, offset?: number, limit?: number) =>
				rpc.request<AttachmentGetResult | { error: string }>("attachment.get", { hash, offset, limit }),
		},
	};
	// Stop is immediate, matching bare Escape: the daemon keeps queued
	// messages. A blocking confirm made the button a no-op whenever its
	// context was unavailable, so the click always reaches `onStop`.
	const handleStop = useCallback((): void => {
		onStop();
	}, [onStop]);
	// Session composer focus morph: same WAAPI height animation as the
	// welcome form — current → parent height (open) or content height
	// (closed); the inline height is set to the target immediately and the
	// running animation overrides it visually until it finishes.
	//
	// Layout effect (not useEffect): the morph must pin the from-height and
	// start the animation BEFORE the browser paints the commit state. As a
	// passive effect it ran after paint, and opening painted a whole frame
	// of the post-commit layout first — the transcript wrapper is already
	// unmounted (`focusMode ? "hidden" : flex-1`) and the flex column
	// reflows, which visually reads as "the whole composer jumps UP to the
	// bottom of the now-taller remaining column, THEN grows" (the reported
	// wrong ordering). Pinning in the layout phase makes the first painted
	// frame the morph's own from-frame: the composer grows in place.
	//
	// gui-chat.css pins `transition: none` on the wrap for the morph window
	// (`.gui-composer-wrap--morphing`): the class's own `transition: height
	// 280ms` double-drove the WAAPI animation on the same property — two
	// competing 280ms curves fighting every frame (the frame-rate collapse).
	const composerWrapRef = useRef<HTMLDivElement | null>(null);
	// Persistent composer host (one node for BOTH scenes): the wrap lives under
	// `.gui-scenes` and is positioned over the active card, so welcome ⇄ session
	// moves the composer instead of mounting a second one. The box is measured
	// from the card (the session-info seat narrows the column) and the mode
	// change is carried by a translate FLIP on the wrap itself.
	const composerHostRef = useRef<HTMLDivElement | null>(null);
	const scenesRef = useRef<HTMLDivElement | null>(null);
	const composerHostBoxRef = useRef<{
		left: number;
		top: number;
		width: number;
		height: number;
	} | null>(null);
	const composerModeRef = useRef<boolean>(!!store);
	const composerModeRect = useRef<DOMRect | null>(null);
	const wrapMorphVer = useRef(0);
	/** The in-flight morph animation. Held so a rapid toggle can cancel it
	 *  instead of letting two animations write the same height property. */
	const wrapAnimRef = useRef<Animation | null>(null);

	// Session info dock seat. The dock is a real flex column beside the chat
	// column, so it needs a row wide enough to leave the transcript usable.
	// The ROW is measured, never the chat column: docking shrinks the column,
	// and measuring that would oscillate between the two seats.
	const chatRowRef = useRef<HTMLDivElement | null>(null);
	// The chat card itself: the drop anchor covers this, not the row (the row
	// also carries the right panel, which is not a composer surface).
	const chatColumnRef = useRef<HTMLDivElement | null>(null);
	// Composer file intake, published by whichever composer scene is mounted.
	const attachApiRef = useRef<ComposerAttachApi | null>(null);
	const welcomeCardRef = useRef<HTMLDivElement | null>(null);
	const resolveDropTarget = useCallback(
		(): HTMLElement | null => (showChat ? chatColumnRef.current : welcomeCardRef.current),
		[showChat],
	);
	const stageDroppedFiles = useCallback((files: File[]): void => {
		void attachApiRef.current?.addFiles(files);
	}, []);
	const chatRowWidthRef = useRef<number | null>(null);
	const sessionInfoPanelRowWidthRef = useRef(0);
	const [chatRowTier, setChatRowTier] = useState<0 | 1 | 2 | null>(null);
	const classifyChatRowTier = useCallback((width: number | null, panelW: number): 0 | 1 | 2 | null => {
		if (width === null) return null;
		if (width < SESSION_INFO_DOCK_MIN_ROW_PX) return 0;
		return width < SESSION_INFO_DOCK_MIN_ROW_PX + panelW ? 1 : 2;
	}, []);
	useEffect(() => {
		if (!showChat) return;
		const el = chatRowRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		let frame = 0;
		const flush = (): void => {
			frame = 0;
			const width = Math.floor(el.getBoundingClientRect().width);
			chatRowWidthRef.current = width;
			// Quantize to the two session-info dock breakpoints instead of
			// storing raw pixels: sidebar/rail/panel drags and fold animations
			// change width every frame, and per-pixel state re-rendered the
			// entire ChatView tree at 60Hz.
			const tier = classifyChatRowTier(width, sessionInfoPanelRowWidthRef.current);
			setChatRowTier(prev => (prev === tier ? prev : tier));
		};
		const schedule = (): void => {
			if (!frame) frame = requestAnimationFrame(flush);
		};
		flush();
		const observer = new ResizeObserver(schedule);
		observer.observe(el);
		return () => {
			if (frame) cancelAnimationFrame(frame);
			observer.disconnect();
		};
	}, [showChat, classifyChatRowTier]);

	/**
	 * Publish the floating composer's geometry.
	 *
	 * Two values, and they are not interchangeable:
	 * `--chat-composer-inset` is the slot's current height (the end fade matches
	 * the glass it meets), `--chat-composer-tail-inset` is what the list footer
	 * reserves — the RESTING height plus a gap, so a composer that grows takes
	 * the gap first instead of shoving the transcript on every keystroke.
	 *
	 * They are written onto the readers (the tail spacer and the fade band), not
	 * onto this column: a custom property on the column inherits into every
	 * virtualized row and restyles all of them. See composer-inset-readers.
	 */
	const [composerInset, setComposerInset] = useState(0);
	// Publishes the current height once, on demand. The ResizeObserver below
	// stays silent for the focus-morph window and calls this on release.
	const publishComposerInsetRef = useRef<(() => void) | null>(null);
	useEffect(() => {
		if (!showChat) return;
		const body = chatBodyRef.current;
		const wrap = composerWrapRef.current;
		if (!body || !wrap || typeof ResizeObserver === "undefined") return;
		let lastHeight = -1;
		let rafId = 0;
		const publish = (): void => {
			rafId = 0;
			const height = Math.round(wrap.getBoundingClientRect().height);
			if (height === 0 || height === lastHeight) return;
			lastHeight = height;
			// Same bailout as the chat-row width (#W417): ResizeObserver can
			// re-fire at the settled size, and an identical inset write used
			// to re-render the whole ChatView subtree during a switch.
			setComposerInset(prev => (prev === height ? prev : height));
			const { tailInset } = recordComposerSlotHeight(body, height);
			publishComposerInsets(body, { inset: height, tailInset });
		};
		publishComposerInsetRef.current = () => {
			lastHeight = -1;
			publish();
		};
		publish();
		const observer = new ResizeObserver(() => {
			// The ⌘⇧E morph rewrites the wrap height every frame. Publishing each
			// frame re-renders this whole view (inset state) and re-measures the
			// virtual transcript while the morph is already laying out — the
			// stutter the welcome form never had (it owns no such observer).
			// One write at release is enough: nothing below the composer reads
			// the inset mid-morph.
			if (wrap.classList.contains("gui-composer-wrap--morphing")) return;
			if (rafId) return;
			rafId = requestAnimationFrame(publish);
		});
		observer.observe(wrap);
		return () => {
			if (rafId) cancelAnimationFrame(rafId);
			publishComposerInsetRef.current = null;
			observer.disconnect();
			forgetComposerSlot(body);
			withdrawComposerInsets(body);
		};
	}, [showChat]);

	// Host box = the active card's rect, measured against the scenes wrapper.
	// Both modes render one card of the same box (gutter + row), so the host
	// keeps its geometry and only the wrap inside changes place.
	const measureComposerHost = useCallback((): void => {
		const scenes = scenesRef.current;
		const host = composerHostRef.current;
		const card = store ? chatColumnRef.current : welcomeCardRef.current;
		if (!scenes || !host || !card) return;
		const a = card.getBoundingClientRect();
		const b = scenes.getBoundingClientRect();
		const next = { left: a.left - b.left, top: a.top - b.top, width: a.width, height: a.height };
		const prev = composerHostBoxRef.current;
		if (
			prev &&
			Math.abs(prev.left - next.left) < 0.5 &&
			Math.abs(prev.top - next.top) < 0.5 &&
			Math.abs(prev.width - next.width) < 0.5 &&
			Math.abs(prev.height - next.height) < 0.5
		) {
			return;
		}
		composerHostBoxRef.current = next;
		// Write directly to the host DOM node so live panel drags keep the
		// floating composer locked to the card with zero React re-renders.
		host.style.left = `${next.left}px`;
		host.style.top = `${next.top}px`;
		host.style.width = `${next.width}px`;
		host.style.height = `${next.height}px`;
	}, [store]);
	useLayoutEffect(() => {
		measureComposerHost();
	}, [measureComposerHost, showWelcome, showChat]);
	useLayoutEffect(() => {
		const card = store ? chatColumnRef.current : welcomeCardRef.current;
		const scenes = scenesRef.current;
		if (!card || !scenes || typeof ResizeObserver === "undefined") return;
		let rafId = 0;
		const schedule = () => {
			if (rafId) return;
			rafId = requestAnimationFrame(() => {
				rafId = 0;
				measureComposerHost();
			});
		};
		const observer = new ResizeObserver(schedule);
		observer.observe(card);
		observer.observe(scenes);
		return () => {
			if (rafId) cancelAnimationFrame(rafId);
			observer.disconnect();
		};
	}, [measureComposerHost, store, showWelcome, showChat]);
	// A ResizeObserver only reports size changes; a late banner or status row
	// can move the card without resizing it, and a stale top reads as the
	// composer sitting off its seat. One frame per commit closes that window
	// (the epsilon bail above stops the re-render loop).
	useEffect(() => {
		const id = requestAnimationFrame(measureComposerHost);
		return () => cancelAnimationFrame(id);
	});

	// Welcome ⇄ session is one node changing place (centered ⇄ docked): a
	// translate FLIP on the wrap reads as the composer moving, not as a second
	// card appearing. The pre-flip rect is captured during render (the same
	// pattern as prevWrapTop below — the DOM still shows the old layout).
	// Non-empty → non-empty switches (including bot-lane ⇄ workbench) do NOT
	// flip: `mode` stays true, the bar only swaps props (lane/role) — that is
	// settled behaviour, not a missing guard.
	useLayoutEffect(() => {
		const wrap = composerWrapRef.current;
		const mode = !!store;
		const flipped = composerModeRef.current !== mode;
		composerModeRef.current = mode;
		if (!wrap || !flipped || motionDisabled()) return;
		// Anchor on the input card, not the wrap: the hero seat fills the whole
		// card and centres the card inside it, so the wrap's own top is the
		// surface top, not where the composer visually sits. A translation
		// computed from the card moves the wrap's content identically.
		const next = (wrap.querySelector<HTMLElement>(".gui-composer-frame") ?? wrap).getBoundingClientRect();
		const prev = composerModeRect.current;
		composerModeRect.current = next;
		if (!prev || typeof wrap.animate !== "function") return;
		const dx = prev.left - next.left;
		const dy = prev.top - next.top;
		if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
		wrap.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }], {
			duration: 240,
			easing: "cubic-bezier(0.22, 1, 0.36, 1)",
			composite: "replace",
		});
	}, [store]);

	// The ask card floats ABOVE the composer (`bottom: calc(100% + 4px)` in
	// gui-misc.css — the 4px gap is part of the clearance). Its box never
	// enters the wrap, so the wrap's ResizeObserver cannot measure it; without
	// a published clearance it would cover the last transcript rows. Publish
	// its height + gap as `--chat-floating-panel-clearance` (the tail spacer
	// and the end fade add it) while it is mounted.
	const askFloatRef = useRef<HTMLDivElement | null>(null);
	useLayoutEffect(() => {
		const panel = askFloatRef.current;
		const column = chatBodyRef.current;
		if (!panel || !column) return;
		const publish = (): void => {
			publishFloatingPanelClearance(column, Math.ceil(panel.getBoundingClientRect().height + 4));
		};
		publish();
		const observer = new ResizeObserver(publish);
		observer.observe(panel);
		return () => {
			observer.disconnect();
			withdrawFloatingPanelClearance(column);
		};
	}, [asks]);
	// Pre-toggle wrap top, captured during render (the DOM still shows the
	// previous commit's layout). The morph animates translateY against it:
	// the morph-window layout seats the wrap at its STEADY-STATE top, so a
	// plain height animation would paint frame 1 at the final position and
	// read as "the composer jumps first, then grows". First keyframe =
	// layout position + translateY(preTop - layoutTop) = the true
	// pre-toggle rect; the offset eases to 0 — both edges travel the
	// curve, no jump in either direction.
	const prevWrapTop = useRef<number | null>(null);
	const wrapEl = composerWrapRef.current;
	if (wrapEl) prevWrapTop.current = wrapEl.getBoundingClientRect().top;
	// Pre-flip rect for the welcome ⇄ session FLIP. Skipped on the render that
	// flips the mode, so the captured value is still the outgoing layout.
	if (wrapEl && composerModeRef.current === !!store) {
		composerModeRect.current = (
			wrapEl.querySelector<HTMLElement>(".gui-composer-frame") ?? wrapEl
		).getBoundingClientRect();
	}
	useLayoutEffect(() => {
		const el = composerWrapRef.current;
		if (!el) return;
		const from = el.getBoundingClientRect().height;
		let target: number;
		if (focusMode) {
			target = el.parentElement?.getBoundingClientRect().height ?? from;
		} else {
			// Unpinned content height (scrollHeight returns the element's
			// own height while the pinned inline height is set).
			const prev = el.style.height;
			el.style.height = "";
			void el.offsetHeight;
			target = el.getBoundingClientRect().height;
			el.style.height = prev;
		}
		if (Math.abs(from - target) < 1) {
			// No size change — release any pinned height so autosize flows.
			if (!focusMode) el.style.height = "";
			return;
		}
		// A View Transition owns the focus toggle when the browser has it: the
		// composer wrap carries `composer-surface`, so the browser morphs its
		// rect on one composited group. Running the WAAPI height animation on
		// top would double-drive height and read as two competing motions —
		// settle the final layout inside the transition instead.
		if (typeof document !== "undefined" && document.documentElement.classList.contains("gui-view-transition")) {
			// Freeze the CSS height transition for the same window: the browser
			// owns geometry now, and a 280ms transition running underneath the
			// transition snapshots is a second motion the user never asked for.
			el.style.transition = "none";
			el.style.height = focusMode ? `${target}px` : "";
			publishComposerInsetRef.current?.();
			wrapAnimRef.current = null;
			window.setTimeout(() => {
				el.style.transition = "";
				publishComposerInsetRef.current?.();
			}, 420);
			return;
		}
		// Reduced motion: land on the target immediately. WAAPI animations
		// are NOT covered by CSS @media rules, so without this early return
		// the user who asked for less motion still gets the full morph.
		if (motionDisabled()) {
			el.style.height = focusMode ? `${target}px` : "";
			return;
		}
		// Pin the TARGET height first: the layout then seats the wrap at
		// its steady-state top (bottom-anchored via --bottom-anchor while
		// focused), which is exactly the position the animation must land
		// on. Measure that seat before starting the animation.
		el.style.height = `${target}px`;
		el.classList.add("gui-composer-wrap--morphing");
		void el.offsetHeight;
		// The readers take the TARGET height up front: the observer skips the
		// morph, and leaving focus would otherwise keep the full-height tail
		// reserve until release while the transcript is already visible.
		publishComposerInsetRef.current?.();
		const layoutTop = el.getBoundingClientRect().top;
		const dy = prevWrapTop.current !== null ? prevWrapTop.current - layoutTop : 0;
		const fromTx = Math.abs(dy) >= 1 ? `translateY(${dy}px)` : "none";
		// A rapid ⌘⇧E toggle interrupts the previous morph. The version
		// guard below stops its `release`, but the old animation would keep
		// writing height every frame, fighting the new one on the same
		// property. Cancel it for real before starting the new one.
		wrapAnimRef.current?.cancel();
		const anim = el.animate(
			[
				{ height: `${from}px`, transform: fromTx },
				{ height: `${target}px`, transform: "none" },
			],
			{
				duration: COMPOSER_MORPH_MS,
				easing: COMPOSER_MORPH_EASING,
			},
		);
		wrapAnimRef.current = anim;
		// Release the pinned height once the morph settles (finish event is
		// unreliable — cancelled animations never fire it, headless never
		// advances — so a versioned timer backs it up). Open must stay
		// pinned (the fill); closed releases so autosize growth flows.
		const ver = ++wrapMorphVer.current;
		const release = (): void => {
			if (wrapMorphVer.current !== ver) return;
			el.classList.remove("gui-composer-wrap--morphing");
			if (!focusMode) el.style.height = "";
			if (wrapAnimRef.current === anim) wrapAnimRef.current = null;
			// The observer skipped every frame of the morph; publish the settled
			// height once so the tail spacer and the rail catch up.
			publishComposerInsetRef.current?.();
		};
		anim.addEventListener("finish", release);
		setTimeout(release, COMPOSER_MORPH_MS + 40);
		return () => {
			// Effect cleanup on unmount or a new focusMode tick: cancel the
			// animation so it cannot outlive the state it was morphing
			// towards. A cancelled animation never fires `finish`, so the
			// version guard is what keeps stale releases from unpinning a
			// newer morph.
			anim.cancel();
			if (wrapAnimRef.current === anim) wrapAnimRef.current = null;
		};
	}, [focusMode]);

	// Session info seat: the card's own preference (app.tsx) decides WHETHER it
	// shows; this decides WHERE. The dock is a flex sibling of the chat column,
	// so its width IS the chat column's push/pull. An open panel does not move
	// the card: it keeps that column between the chat and the panel while the
	// row still fits both, and folds to 0 (one spring, same as the panel) when
	// it does not — the card never changes seats for it.
	const panelOccupancy = useSyncExternalStore(subscribePanelOccupancy, getPanelOccupancy, getPanelOccupancy);
	const panelMaximized = useSyncExternalStore(subscribePanelMaximize, getPanelMaximized, getPanelMaximized);
	// A panel that is open but has not published yet (first render, or a
	// different host) still spends its default footprint: budgeting 0 there
	// would dock the column into a row that cannot hold both.
	const sessionInfoPanelRowWidth = panelOccupancy.open
		? panelRowWidth(panelOccupancy)
		: rightPanelOpen
			? SESSION_INFO_PANEL_ROW_PX
			: 0;
	sessionInfoPanelRowWidthRef.current = sessionInfoPanelRowWidth;
	useEffect(() => {
		const tier = classifyChatRowTier(chatRowWidthRef.current, sessionInfoPanelRowWidth);
		setChatRowTier(prev => (prev === tier ? prev : tier));
	}, [sessionInfoPanelRowWidth, classifyChatRowTier]);
	const chatRowWidth =
		chatRowTier === null
			? null
			: chatRowTier === 0
				? 0
				: chatRowTier === 1
					? SESSION_INFO_DOCK_MIN_ROW_PX
					: SESSION_INFO_DOCK_MIN_ROW_PX + sessionInfoPanelRowWidth;
	const [sessionInfoFloatRequested, setSessionInfoFloatRequested] = useState(false);
	const sessionInfoSessionId = store?.sessionId ?? null;
	useEffect(() => {
		// Another session's preference decides its own seat; a narrow-row reveal
		// does not carry over.
		setSessionInfoFloatRequested(false);
	}, [sessionInfoSessionId]);
	/**
	 * The other bots a private chat can be started with.
	 *
	 * One read per open of the bot lane's list — the same `bot.list` the panel
	 * uses, so the picker cannot offer a bot that no longer exists. Kept out of
	 * the render path when this session is not a bot's own chat.
	 */
	const [otherBots, setOtherBots] = useState<Array<{ id: string; name: string; avatar?: string; color?: string }>>([]);
	useEffect(() => {
		otherBotsRef.current = otherBots;
	}, [otherBots]);
	/** Face facts for the DM capsule's two bots, loaded with the room. */
	const [dmBots, setDmBots] = useState<Record<string, { name: string; avatar?: string; color?: string }>>({});
	useEffect(() => {
		dmBotsRef.current = dmBots;
	}, [dmBots]);
	/** A room's members, for its island: the room IS those faces. */
	const [roomMembers, setRoomMembers] = useState<Array<{ id: string; name: string }>>([]);
	/** A two-member room: its faces are links to those bots' own chats. */
	const [roomIsDirect, setRoomIsDirect] = useState(false);
	const maxCapsuleOpen =
		panelMaximized && rightPanelOpen && Boolean(store) && !roomIsDirect && !readOnly && !focusMode;
	const [maxCapsulePresent, setMaxCapsulePresent] = useState(false);
	useEffect(() => {
		if (maxCapsuleOpen) setMaxCapsulePresent(true);
	}, [maxCapsuleOpen]);
	/** The room itself, so its settings pane opens from this conversation rather
	 *  than only from the lane: the panel needs the notice, the answering rule
	 *  and the shared list, not just the faces the island draws. */
	const [room, setRoom] = useState<RoomSettingsValue | null>(null);
	// Room mirror for the stitch closure (same reason as sessionBotRef).
	useEffect(() => {
		roomRef.current = room;
	}, [room]);
	/** Track the last non-DM session so the DM capsule's close can return to it
	 *  (session switches are not nav-history places). The memory is module-scoped
	 *  in dm-return: this ChatView remounts per opened session, so a component
	 *  ref would be null every time a DM opens. A room session is recorded only
	 *  once its own record resolved as non-DM; both DM-open paths seed the group
	 *  role synchronously so `roomId` is never the stale coder/null fallback. */
	useEffect(() => {
		rememberLastNonDm({
			sessionId: store?.sessionId ?? null,
			roomId,
			room: room ? { id: room.id, dm: room.dm === true } : null,
		});
	}, [store?.sessionId, roomId, room]);
	useEffect(() => {
		if (!roomId || !rpc) {
			setRoomMembers([]);
			setRoom(null);
			// Leaving a DM room for a non-room session must clear the direct
			// flag too: stale-true kept the composer (and DM chrome) gated off
			// in the lane landed in (#W235 — the DM quote exit lands there).
			setRoomIsDirect(false);
			return;
		}
		let alive = true;
		const loadRoom = (): void => {
			void rpc
				.request<RoomSettingsValue[]>("group.list", {})
				.then(list => {
					if (!alive) return;
					const found = Array.isArray(list) ? list.find(entry => entry.id === roomId) : undefined;
					setRoom(found ?? null);
					setRoomMembers(found?.members ?? []);
					setRoomIsDirect(found?.dm === true);
					if (found) {
						// Every room's faces ride the same bot.list the picker
						// reads — fetched with the room so the head can draw each
						// member's chosen face + tint (DM capsule and group stack
						// alike) without a second surface.
						void rpc
							.request<Array<{ id: string; name: string; avatar?: string; color?: string }>>("bot.list", {})
							.then(bots => {
								if (!alive || !Array.isArray(bots)) return;
								setDmBots(
									Object.fromEntries(
										bots.map(bot => [
											bot.id,
											{
												name: bot.name,
												...(typeof bot.avatar === "string" ? { avatar: bot.avatar } : {}),
												...(typeof bot.color === "string" ? { color: bot.color } : {}),
											},
										]),
									),
								);
							})
							.catch(() => {});
					}
				})
				.catch(() => {
					if (alive) {
						setRoomMembers([]);
						setRoom(null);
					}
				});
		};
		loadRoom();
		// A bot can change the room's goal (or membership) mid-conversation via
		// update_group; the island reads this same record, so it re-reads on
		// the lane's poll cadence instead of only on open.
		const timer = window.setInterval(loadRoom, 15_000);
		return () => {
			alive = false;
			window.clearInterval(timer);
		};
	}, [roomId, rpc]);

	/** The room's goal, pod-side: status writes go through the whole-identity
	 *  upsert (read-modify-write, like the room settings pane). */
	const roomGoal = room?.goal;
	const setRoomGoalStatus = useCallback(
		(status: "active" | "paused" | "done"): void => {
			if (!rpc || !roomId || !room?.goal) return;
			void rpc
				.request<RoomSettingsValue | null>("group.get", { id: roomId })
				.then(current => {
					if (!current?.goal) return undefined;
					return rpc.request("group.upsert", {
						...current,
						goal: { ...current.goal, status, updatedAt: Date.now() },
					});
				})
				.then(() => rpc.request<RoomSettingsValue[]>("group.list", {}))
				.then(list => {
					const found = Array.isArray(list) ? list.find(entry => entry.id === roomId) : undefined;
					if (found) setRoom(found);
				})
				.catch(() => {});
		},
		[rpc, roomId, room?.goal],
	);
	/** Hold/resume from the island pod: same read-modify-write as the goal. */
	const setRoomHold = useCallback(
		(held: boolean): void => {
			if (!rpc || !roomId) return;
			void rpc
				.request<RoomSettingsValue | null>("group.get", { id: roomId })
				.then(current => {
					if (!current) return undefined;
					return rpc.request("group.upsert", { ...current, hold: held || undefined });
				})
				.then(() => rpc.request<RoomSettingsValue[]>("group.list", {}))
				.then(list => {
					const found = Array.isArray(list) ? list.find(entry => entry.id === roomId) : undefined;
					if (found) setRoom(found);
				})
				.catch(() => {});
		},
		[rpc, roomId],
	);
	// The viewing-side bot for a DM room opened from a bot lane: explicit
	// entry (DM button / message marker) wins, else the last bot chat this
	// surface showed. Undefined on a cold restore — the title then falls
	// back to the neutral member join (see roomDisplayName).
	const dmViewerBotId =
		roomId && roomIsDirect
			? explicitDmViewer?.roomId === roomId
				? explicitDmViewer.botId
				: (lastViewedBotId ?? undefined)
			: undefined;
	// Leave the DM room for the session before it: one logic for both close
	// affordances — the island hover button and the bottom-center close
	// capsule (#W229; the head capsule itself carries no ×). No previous
	// non-DM session: stay.
	const closeDmRoom = (): void => {
		const prev = dmReturnTargetFromMemory(store?.sessionId ?? null);
		if (prev) onOpenSession?.(prev);
	};
	// A quote taken inside the DM room does not answer there (the room has
	// no composer): it carries the quoted line into the viewing bot's own
	// 1v1 lane — the quotes state lives on this ChatView, which survives
	// the session switch, so the chip lands in that lane's composer. No
	// known viewer (cold restore): fall back to the previous non-DM
	// session, the lane the DM was opened from.
	const leaveDmForQuote = (): void => {
		if (dmViewerBotId) void openBotChat(dmViewerBotId);
		else closeDmRoom();
	};
	const quoteFromDm = (text: string, messageId?: string): void => {
		appendQuote(text, messageId);
		leaveDmForQuote();
	};
	const dmRoomTitle =
		room && roomIsDirect
			? roomDisplayName(
					room,
					roomMembers.map(member => ({ id: member.id, name: dmBots[member.id]?.name ?? member.name })),
					dmViewerBotId,
				)
			: undefined;
	// A direct room is two people talking, not a group workspace: no goal or
	// hold pods (and no goal objective taking the name line) — the capsule
	// beside the island is its identity surface.
	const roomGoalPods: IslandPodModel[] = roomIsDirect
		? []
		: [
				groupGoalIslandPod({
					goal: roomGoal && roomGoal.status !== "done" ? roomGoal : undefined,
					goalRun: room?.goalRun,
					onSetStatus: setRoomGoalStatus,
				}),
				groupHoldIslandPod({
					held: room?.hold === true,
					onResume: () => setRoomHold(false),
				}),
			].filter((pod): pod is IslandPodModel => pod !== null);
	// A room's delegations: works handed out or received by any member.
	const groupWorks = roomId
		? botWorks.filter(work => roomMembers.some(member => member.id === work.fromBotId || member.id === work.toBotId))
		: [];
	const groupWorksPods: IslandPodModel[] = roomIsDirect
		? []
		: [
				worksIslandPod({
					works: groupWorks,
					nudges: workNudges,
					onNudgeChange: (workId, text) => setWorkNudges(prev => ({ ...prev, [workId]: text })),
					onCancel: workId => actOnBotWork("bot.workCancel", workId),
					onResume: workId => actOnBotWork("bot.workResume", workId),
					onAbandon: workId => actOnBotWork("bot.workAbandon", workId),
					onNudge: nudgeBotWork,
					onOpenBotChat: botId => void openBotChat(botId),
				}),
			].filter((pod): pod is IslandPodModel => pod !== null);
	// The full pod list and the resting-hidden deck decision live here,
	// after BOTH pod sources exist (session pods above, room goal here).
	const allIslandPods = [...roomGoalPods, ...groupWorksPods, ...islandPods];
	// A delegation whose receiver is waiting on THIS bot's answer counts as
	// pending on the resting badge (the works pod itself folds away).
	const pendingWorkQuestions = botWorks.filter(
		work =>
			work.status === "running" && Boolean(work.question) && !work.questionAnswer && work.fromBotId === sessionBotId,
	).length;
	const islandPendingCount =
		(snap?.approvals.length ?? 0) +
		asks.length +
		runningJobs.length +
		runningHelpers.length +
		(todoBoard.hasActive ? 1 : 0) +
		roomGoalPods.length +
		pendingWorkQuestions +
		botLearnings.length +
		(sessionGoalDetail?.enabled ? 1 : 0);
	const islandDeckHidden =
		agentIdentity.status.key === "idle" &&
		!islandNotice &&
		runningHelpers.length === 0 &&
		// A dropped connection is exactly when the deck must stay readable:
		// the connection pod carries the state and its remedy.
		(connectionState === undefined || connectionState === "open") &&
		(snap?.approvals.length ?? 0) === 0 &&
		openIslandPod === null &&
		!agentInfoExpanded &&
		!islandHover &&
		allIslandPods.length > 0;

	/** The bot this conversation belongs to, so the right-hand pane can
	 *  describe THAT identity instead of the coding-session inspector.
	 *  `undefined` (via the panelShell prop) means this is not a bot chat;
	 *  a null value means the identity is still arriving. */
	const [sessionBot, setSessionBot] = useState<BotIdentity | null>(null);
	useEffect(() => {
		if (!sessionBotId || !rpc) {
			setSessionBot(null);
			sessionBotRef.current = null;
			return;
		}
		let alive = true;
		const load = (): void => {
			void rpc
				.request<BotIdentity | null>("bot.get", { id: sessionBotId })
				.then(found => {
					if (alive) {
						setSessionBot(found ?? null);
						sessionBotRef.current = found ?? null;
					}
				})
				.catch(() => {
					if (alive) {
						setSessionBot(null);
						sessionBotRef.current = null;
					}
				});
		};
		load();
		const off = rpc.addEventListener?.(event => {
			const payload = event.payload as { type?: string } | undefined;
			if (payload?.type === "bots.changed") load();
		});
		return () => {
			alive = false;
			off?.();
		};
	}, [sessionBotId, rpc]);

	/** Per-bot chat background （产品自选、无参考实现）. The identity above
	 *  already reloads on `bots.changed`, so a settings change repaints this
	 *  session with no remount. Only a `bot` role one-to-one chat ever sets
	 *  `sessionBotId` — workbench, group and DM surfaces read no background. */
	const chatBackground = sessionBotId && sessionBot?.id === sessionBotId ? sessionBot.background : undefined;
	const [botBackgroundImageUrl, setBotBackgroundImageUrl] = useState<string | null>(null);
	useEffect(() => {
		setBotBackgroundImageUrl(null);
		if (!sessionBotId || !rpc || chatBackground?.kind !== "image") return;
		let alive = true;
		void rpc
			.request<{ dataUrl: string | null }>("bot.avatarRead", { id: sessionBotId, slot: "background" })
			.then(read => {
				if (alive) setBotBackgroundImageUrl(read?.dataUrl ?? null);
			})
			.catch(() => {
				if (alive) setBotBackgroundImageUrl(null);
			});
		return () => {
			alive = false;
		};
	}, [sessionBotId, rpc, chatBackground?.kind, chatBackground?.value]);
	const botBackgroundStyle: CSSProperties | undefined =
		chatBackground?.kind === "color" && chatBackground.value
			? { backgroundColor: chatBackground.value }
			: chatBackground?.kind === "gradient" && chatBackground.value
				? { backgroundImage: chatBackground.value }
				: chatBackground?.kind === "image" && botBackgroundImageUrl
					? {
							backgroundImage: `url(${botBackgroundImageUrl})`,
							backgroundSize: "cover",
							backgroundPosition: "center",
						}
					: undefined;
	/** The bot's configured face for the island and the tail presence — not
	 *  the session id as a seed, which made every bot look like the app-wide
	 *  preset no matter what its identity said. */
	const sessionFace = useMemo(
		() =>
			sessionBot
				? botFace(
						{
							id: sessionBot.id,
							avatar: sessionBot.avatar,
							mascotFaceColor: sessionBot.mascotFaceColor,
							material: sessionBot.material,
						},
						AVATAR_PRESETS.map(preset => preset.id),
					)
				: null,
		[sessionBot],
	);
	/** The bot's uploaded photo, fetched only while its face is `photo` — the
	 *  island and the tail presence draw the same picture the lane draws. */
	const sessionPhoto = useBotPhoto(
		rpc,
		sessionFace?.preset === "photo" ? (sessionBot?.id ?? null) : null,
		sessionFace?.preset === "photo",
	);
	/** Has the bot chat said anything at all?
	 *
	 *  Not "has the person spoken": the opening kickoff is stored as a
	 *  `developer` message, so a transcript whose only content is the bot's own
	 *  greeting counted as untouched and got greeted again on every visit. Any
	 *  message means the chat has begun; only non-message entries (compaction,
	 *  model changes) stay neutral. */
	const hasSpokenBotMessages = useMemo(() => {
		for (const entry of snap?.entries ?? []) {
			if (entry.type === "message") return true;
		}
		return false;
	}, [snap?.entries]);
	const openingFiredFor = useRef<string | null>(null);
	const [openingHint, setOpeningHint] = useState<string | null>(null);
	useEffect(() => {
		if (!rpc || !sessionBotId || !store?.sessionId) return;
		if (agentRole.id !== "bot") return;
		// Only a never-spoken transcript gets an opening: a resumed chat must
		// not greet again. Match the daemon's freshness rule, not raw entry count.
		if (hasSpokenBotMessages) {
			setOpeningHint(null);
			return;
		}
		if (openingFiredFor.current === store.sessionId) return;
		const sessionId = store.sessionId;
		openingFiredFor.current = sessionId;
		setOpeningHint(null);
		void rpc
			.request<{ ok: true; started: boolean; reason?: "not-empty" | "unsupported" }>("bot.opening", {
				id: sessionBotId,
				sessionId,
			})
			.then(result => {
				if (result?.started) {
					setOpeningHint(null);
					return;
				}
				// A chat that already has content is the ordinary answer on a
				// revisit — the greeting is already there, nothing was skipped.
				// Only a real refusal deserves a warning.
				if (result?.reason === "not-empty") {
					setOpeningHint(null);
					return;
				}
				// started:false — model missing, older host, or the session was
				// not fresh after all. Leave a visible hint so the chat is not a
				// blank composer with no guidance.
				setOpeningHint(t("agents.botOpeningSkipped"));
			})
			.catch((error: unknown) => {
				// Allow a later retry if the first attempt failed (daemon restart,
				// model not ready yet). A swallowed permanent mark left the chat
				// blank forever.
				if (openingFiredFor.current === sessionId) openingFiredFor.current = null;
				setOpeningHint(
					t("agents.botOpeningFailed", {
						reason: error instanceof Error ? error.message : String(error),
					}),
				);
			});
	}, [rpc, sessionBotId, store?.sessionId, agentRole.id, hasSpokenBotMessages]);
	// Opening a bot chat should land on its identity pane, not the
	// workbench inspector that used to occupy this column. Remembered
	// per session so a later tab switch inside the same chat is left alone.
	const botPaneOpenedFor = useRef<string | null>(null);
	useEffect(() => {
		const sessionId = store?.sessionId;
		if (!sessionBotId || !sessionId) return;
		if (botPaneOpenedFor.current === sessionId) return;
		botPaneOpenedFor.current = sessionId;
		panelTabs.open(sessionAgentTabDescriptor(sessionId, tabLabelFor(AGENT_INFO_SURFACE)));
	}, [sessionBotId, store?.sessionId, panelTabs.open, tabLabelFor]);

	/**
	 * Message layout, read from settings and defaulted per lane.
	 *
	 * A bot or room conversation starts on bubble because several voices need
	 * their own shape to be told apart; the workbench keeps flat, which is what
	 * it has always drawn.
	 */
	const [messageLayout, setMessageLayout] = useState<"bubble" | "flat">("flat");
	const [bubbleWidth, setBubbleWidth] = useState(78);
	const [flatWidth, setFlatWidth] = useState(88);
	const [showThinking, setShowThinking] = useState(true);
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<Record<string, unknown>>("settings.get", {
				keys: [
					"chat.messageLayout",
					"chat.botMessageLayout",
					"chat.bubbleWidth",
					"chat.flatWidth",
					"chat.showThinking",
				],
			})
			.then(read => {
				if (!alive) return;
				// `settings.get` answers with the values directly, keyed by name.
				const values = read ?? {};
				const isBotLane = toolLaneOf(agentRole) === "bot";
				setMessageLayout(
					resolveMessageLayout({
						botConfigured: values["chat.botMessageLayout"],
						configured: values["chat.messageLayout"],
						isBotLane,
					}),
				);
				const bubble = Number(values["chat.bubbleWidth"]);
				if (Number.isFinite(bubble)) setBubbleWidth(Math.min(100, Math.max(40, bubble)));
				const flat = Number(values["chat.flatWidth"]);
				if (Number.isFinite(flat)) setFlatWidth(Math.min(100, Math.max(40, flat)));
				// The activity lane hides a bot's told reasoning, so a lane default
				// is enough when nobody configured it: a room reads as a chat.
				const thinking = values["chat.showThinking"];
				setShowThinking(typeof thinking === "boolean" ? thinking : !isBotLane);
			})
			.catch(() => {
				// An older daemon has no such keys; the lane default stands.
			});
		return () => {
			alive = false;
		};
	}, [rpc, agentRole]);

	/**
	 * Open the bot a `@mention` names.
	 *
	 * A chip carries the NAME (the router matches names), an open takes the id.
	 * The peers are already loaded above, so this is a lookup rather than a
	 * second round trip. A name that no longer resolves leaves the chip inert:
	 * the message stays a faithful record and nothing opens the wrong bot.
	 */
	/**
	 * Whether this conversation can address other bots at all.
	 *
	 * A bot's own chat and a room can; a workbench (`coder`) session cannot — it
	 * has no roster of peers, so a bot group there would offer something the
	 * session cannot act on. This is the same discrimination ds-bot makes by
	 * testing a session against its roster; here the daemon publishes it as
	 * `agentRole`, so no client-side roster lookup is needed.
	 *
	 * One value, two consumers (the composer's "@" menu and the transcript's
	 * mention chips): writing the rule twice is how the two would drift.
	 */
	const canMentionBots = agentRole.id === "bot" || agentRole.id === "group";

	const openMentionedBot = useCallback(
		(botName: string): void => {
			const target = otherBots.find(bot => bot.name === botName);
			if (target) void openBotChat(target.id);
		},
		[otherBots, openBotChat],
	);

	const botPeerSession = agentRole.id === "bot" ? (store?.sessionId ?? null) : null;
	useEffect(() => {
		if (!botPeerSession || !rpc) {
			setOtherBots([]);
			return;
		}
		let alive = true;
		void rpc
			.request<Array<{ id: string; name: string; avatar?: string; color?: string }>>("bot.list", {})
			.then(list => {
				if (!alive) return;
				setOtherBots(
					Array.isArray(list)
						? list.map(bot => ({
								id: bot.id,
								name: bot.name,
								...(typeof bot.avatar === "string" ? { avatar: bot.avatar } : {}),
								...(typeof bot.color === "string" ? { color: bot.color } : {}),
							}))
						: [],
				);
			})
			.catch(() => {
				// An older daemon without bot.list simply offers no peers.
				if (alive) setOtherBots([]);
			});
		return () => {
			alive = false;
		};
	}, [botPeerSession, rpc]);

	const sessionInfoSeatState = sessionInfoSeat({
		lane: toolLaneOf(agentRole),
		rowWidth: chatRowWidth,
		panelRowWidth: sessionInfoPanelRowWidth,
		panelOpen: rightPanelOpen && !focusMode,
		open: sessionInfoOpen,
		focusMode,
		floatRequested: sessionInfoFloatRequested,
	});
	const sessionInfoDock = sessionInfoSeatState.dock;
	// The card stays mounted through its exit window so the seat folds instead
	// of the row re-laying out in one frame.
	const sessionInfoDockOpen = sessionInfoSeatState.visible && sessionInfoDock;
	// A narrow row cannot dock, so the fallback seat floats OVER the transcript.
	// Auto-showing it there covers the conversation the card is meant to
	// summarize, so that seat waits for an explicit toggle.
	const sessionInfoNarrowRow = sessionInfoSeatState.narrow;
	const sessionInfoFloatOpen = sessionInfoSeatState.float;
	// What the narrow-row toggle drives: the float seat needs BOTH the stored
	// preference and an explicit request, so the click flips the pair instead of
	// reading back the rendered seat — focus mode or a leftover request must not
	// swallow it.
	const sessionInfoFloatChosen = sessionInfoOpen && sessionInfoFloatRequested;
	const sessionInfoVisible = sessionInfoDockOpen || sessionInfoFloatOpen;
	const sessionInfoDockPresence = useExitPresence(sessionInfoDockOpen, SESSION_INFO_SEAT_EXIT_MS);
	const sessionInfoFloatPresence = useExitPresence(sessionInfoFloatOpen, SESSION_INFO_SEAT_EXIT_MS);
	// Defer mounting the docked SessionInfoCard body (git watch, connectors,
	// plugins, flip-list) by one animation frame on a welcome → session flip so
	// Frame 0 only runs the chat surface, preserved editor, send flight, and
	// composer FLIP. Direct session mounts still render synchronously.
	const [sessionInfoDeferReady, setSessionInfoDeferReady] = useState(() => store !== null);
	useEffect(() => {
		if (!store) {
			setSessionInfoDeferReady(false);
			return;
		}
		if (sessionInfoDeferReady) return;
		let raf = 0;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const ready = () => setSessionInfoDeferReady(true);
		if (typeof requestAnimationFrame === "function") {
			raf = requestAnimationFrame(ready);
		} else {
			timer = setTimeout(ready, 0);
		}
		return () => {
			if (raf) cancelAnimationFrame(raf);
			if (timer !== null) clearTimeout(timer);
		};
	}, [store, sessionInfoDeferReady]);
	// The float covers the transcript it reports on, so it dismisses like the
	// other overlays: a press outside it, or Escape. Both clear only the
	// narrow-row reveal — the stored preference stays, so the header toggle
	// still reads "show" and reopens it in one press instead of two. The header
	// toggle is exempt: its own click owns the transition, and closing here
	// first would swallow the reopen.
	useEffect(() => {
		if (!sessionInfoFloatOpen) return;
		const onPointerDown = (event: PointerEvent): void => {
			const target = event.target instanceof Element ? event.target : null;
			const card = document.querySelector(".gui-session-info--float");
			if (card?.contains(target)) return;
			if (target?.closest(".gui-chat-info-toggle")) return;
			setSessionInfoFloatRequested(false);
		};
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			// Claim it: the window's bare Escape stops the running turn, and a
			// key that dismissed this card was not aimed at the turn.
			event.preventDefault();
			setSessionInfoFloatRequested(false);
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [sessionInfoFloatOpen]);
	// A draft session's connector pick was stored under the cwd while the
	// welcome composer owned it; that composer unmounts the moment the first
	// message creates a session, so the write-back is driven here instead.
	const connectorFlushedSessionRef = useRef<string | null>(null);
	const connectorSessionId = store?.sessionId ?? null;
	const connectorCwd = store?.cwd ?? null;
	useEffect(() => {
		if (!rpc || !connectorSessionId) return;
		if (connectorFlushedSessionRef.current === connectorSessionId) return;
		connectorFlushedSessionRef.current = connectorSessionId;
		void flushPendingConnectorSelection(rpc, connectorSessionId, connectorCwd);
	}, [rpc, connectorSessionId, connectorCwd]);
	// One props object, two seats: the dock is a SIBLING of the chat column (it
	// must never overlay the transcript), the float card lives inside it.
	const sessionInfoCardProps = {
		sessionId: store?.sessionId ?? null,
		rpc,
		cwd: store?.cwd ?? null,
		title: sessionTitle ?? null,
		contextUsage: (snap?.projections?.get("contextUsage") as ContextUsageProjection | undefined) ?? null,
		tabs: panelTabs.tabs,
		activeTabId: panelTabs.activeId,
		progress: snap?.progress ?? null,
		entries: snap?.entries ?? [],
		working: snap?.working ?? false,
		onSelectTab: (id: string): void => {
			panelTabs.activate(id);
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		},
		onOpenSurface: (id: string): void => {
			setActiveView(id);
			if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
		},
		onOpenSettings: (section?: string): void => {
			onOpenSettings?.(section);
		},
		// Context shake rewrites persisted entries without an entry event; the
		// card asks for the same snapshot reload the no-reply check uses.
		onSessionRewritten: (): void => {
			void verifyTranscript();
		},
		// Shake keeps its recovery snapshot as a session artifact; the status
		// line links to the same read-only preview tool cards use.
		onOpenArtifact: (id: string): void => {
			const sessionId = store?.sessionId;
			if (sessionId) setArtifactPreview({ sessionId, id });
		},
	};

	// The input card is a Cordis seat (`conversation.composer.bar`, single). ChatView
	// builds the props contract from the session store and renders the seat outlet;
	// the default occupant is the chat-view plugin's unified Composer entry, which
	// receives this same props object. SlotComponentHost additionally keeps the
	// built-in composer mounted underneath a takeover (overlay: hidden, not
	// unmounted) so its draft/DOM state survives the swap.
	//
	// The welcome-only fields below (preset/model defaults, modes, memoryMode,
	// designSubmit, reminders) exist ON PURPOSE only on the hero props: a bot
	// conversation is resumed, never started, and the bot lane offers no mode
	// switching or new-session surface. They are not threaded into the session
	// composer props — do not "fix" the asymmetry by wiring them through.
	const heroComposerProps: { mode: "hero" } & HeroComposerProps = {
		mode: "hero",
		busy,
		rpc,
		slotHost: SlotComponentHost,
		project,
		onProject,
		daemonUrl,
		remoteHosts,
		onSwitchDevice,
		onAddDevice,
		focused: focusMode,
		onToggleFocus,
		presetModelId: defaultModelId,
		presetThinkingLevel,
		onSubmit: (text, opts) => onSubmitNewSession(text, opts),
		reminders,
		onSelectReminder,
		onMarkAllRead,
		modes,
		agentPreset,
		onModeChange,
		memoryMode,
		onMemoryModeChange,
		designSubmit: onDesignSubmit,
		onAddProvider,
		attachApiRef,
	};
	const sessionComposerProps: SessionComposerProps | null = store
		? {
				working: snap?.working ?? false,
				contextUsage: (snap?.projections?.get("contextUsage") as ContextUsageProjection | undefined) ?? null,
				// Goal/plan switches are pushed (the daemon samples them after the
				// RPC that writes them), so the badges never wait on a timer.
				sessionMode: (snap?.projections?.get("sessionMode") as SessionModeProjection | undefined) ?? null,
				entries: snap?.entries ?? [],
				companionMood: companionMoodFromSession({
					working: snap?.working ?? false,
					streaming: snap?.streaming ?? false,
					hasApprovals: (snap?.approvals.length ?? 0) > 0,
				}),
				companionState: companionStateFromSignals(agentSignals),
				onSend: sendAndCloseJump,
				onStop: () => void handleStop(),
				onOpenBackgroundJobs: () => {
					setActiveView("jobs");
					if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
				},
				rpc,
				sessionId: store.sessionId,
				slotHost: SlotComponentHost,
				cwd: store.cwd,
				// Only a bot's own chat or a room can address other bots. A
				// workbench (coder) session has nobody to name, so its "@" menu
				// offers no bot group — the same discrimination ds-bot makes by
				// testing the session against its roster.
				canMentionBots,
				attachApiRef,
				welcome: showWelcome,
				// The island opens the agent info tab; the chip would duplicate it.
				keepModelChip: false,
				quotes,
				onQuotesChange: setQuotes,
				pendingEdit,
				onEditConsumed: () => setPendingEdit(null),
				focused: focusMode,
				onToggleFocus,
				onBtw: q => {
					if (btwSessionId) openBtwFloating(btwSessionId, q);
				},
				botId: sessionBotId ?? roomId ?? null,
				// Voice conversation (workbench + bot/group): live realtime Talker
				// when available, universal STT/TTS turn loop with spoken summary
				// otherwise. Only where a voice surface exists.
				voiceMode: voiceAvailable() ? voiceMode : undefined,
				onToggleVoiceMode: voiceAvailable() && store?.sessionId ? voiceCall.toggle : undefined,
				voiceCall: voiceCall.call,
				voiceCallCollapsed: voiceCall.collapsed,
				onToggleVoiceCallCollapse: voiceCall.toggleCollapse,
				onToggleVoiceCallMute: voiceCall.toggleMute,
				onToggleVoiceCallSpeakerMute: voiceCall.toggleSpeakerMute,
				// Call state for legacy callers of VoiceCallBar.
				voiceCallState: voiceMode ? (snap?.working ? "speaking" : "listening") : undefined,
				onEndVoiceCall: voiceCall.call ? voiceCall.end : undefined,
				// /new-part: archive this part and continue in a fresh one (the
				// daemon refuses while streaming/pending approval — say so).
				onNewPart: () => {
					if (!rpc || (!sessionBotId && !roomId)) return;
					void rpc
						.request<{ ok: boolean; sessionId?: string; reason?: string }>(
							sessionBotId ? "bot.newPart" : "group.newPart",
							{ id: sessionBotId ?? roomId },
						)
						.then(res => {
							if (res?.ok && res.sessionId) {
								onOpenSession?.(res.sessionId);
							} else {
								pushActionToast({
									kind: "error",
									message:
										res?.reason === "busy" || res?.reason === "pending-approval"
											? t("agents.botNewPartBusy")
											: t("agents.botNewPartFailed"),
								});
							}
						})
						.catch(() => pushActionToast({ kind: "error", message: t("agents.botNewPartFailed") }));
				},
				activeTask:
					displaySettings["display.taskCardStyle"] === "classic"
						? null
						: ([...(snap?.activeTools?.values() ?? [])].filter(t => t.toolName === "task").at(-1) ?? null),
				swarmHost: host,
				// A bot conversation keeps its context rewrite unnoticeable; the
				// workbench keeps the status line and its cancel affordance.
				showsCompactionMarks: toolLaneOf(agentRole) !== "bot",
			}
		: null;

	return (
		<main
			id={`session-panel-${store?.sessionId ?? "welcome"}`}
			role="tabpanel"
			className="gui-pane-center relative flex min-h-0 min-w-0 flex-1 flex-col"
		>
			{/* Selection→ask popover (session-scoped throwaway turns). */}
			<AskPopover rpc={rpc} sessionId={store?.sessionId ?? null} />
			{/* The memory dialog, portalled to the body by its own fixed backdrop.
			 * Mounted here rather than in the panel so it survives the panel
			 * closing — opening it from a notice must not require the side panel
			 * to be open, and the panel's own memory row cannot outlive it. */}
			<MemoryDialog
				open={memoryDialogOpen}
				onClose={closeMemoryDialog}
				rpc={rpc}
				{...(sessionBotId ? { botId: sessionBotId } : {})}
				{...(store?.sessionId ? { sessionId: store.sessionId } : {})}
				{...(agentIdentity.displayName ? { name: agentIdentity.displayName } : {})}
			/>
			{/* OS file drops: one anchor for the active scene's card, staging the
			 * files on whichever composer is mounted (session or welcome). */}
			<ChatDropAnchor resolveTarget={resolveDropTarget} onFiles={stageDroppedFiles} />
			{/* Window drag strip: the 8px margin above the floating surface
			 * plus the header's blank areas stay draggable; every button inside
			 * is no-drag. */}
			<div className="gui-drag-strip" aria-hidden />
			{/* Workspace split: the session column,
			 * the side pane and the terminal dock are INDEPENDENT rounded cards
			 * floating on the glass base — no more single
			 * card with a vertical divider. This wrapper is layout-only now;
			 * each region carries its own card chrome. `gui-chat-surface` stays
			 * as the JS anchor for the maximize measurement query. The window
			 * header (GuiHeader) is a separate container ABOVE it. */}
			<div
				className="gui-chat-surface flex min-h-0 flex-1 flex-col"
				/* Card-to-card spacing is owned by each card's own gutter margin
				 * (gui-chat.css "Workspace card gutters") — a flex gap here would
				 * stack on top of those margins and double the scenes→dock
				 * breath. The surface margin is the window gutter only. */
				style={{ margin: "var(--gui-card-gutter)" }}
			>
				{/* One row owns the workspace width: the scene stack (welcome or
				 * chat) beside the ALWAYS-present right column — dock seat, panel
				 * shell and rail. The rail is a shell-level destination, not a
				 * child of the chat scene, so the welcome screen keeps it
				 * (OpenChamber layout parity) and the panel opens there onto its
				 * empty-state page. `chatRowRef` measures this row for the
				 * session-info dock threshold; the panel and rail are part of the
				 * width it reports, exactly as they were when nested in the chat
				 * scene. */}
				<div ref={chatRowRef} className="flex min-h-0 flex-1">
					{/* Scene stack: both scenes mount during the 420ms overlap window,
					 * each absolute-filling this wrapper (so they cross-fade/morph
					 * full-surface). The wrapper itself is IN FLOW — the terminal
					 * dock after it genuinely pushes the scenes up instead of the
					 * dock becoming the only in-flow child and landing on top. */}
					<div ref={scenesRef} className="gui-scenes relative min-h-0 min-w-0 flex-1">
						{showWelcome && (
							<div
								className={`gui-scene gui-scene-welcome relative min-h-0 flex-1 gui-scene--enter${welcomeLeaving ? " gui-scene--leaving" : ""}`}
							>
								{/* Frameless like the chat scene (#W344): the middle column
								 * lost its rounded card frame, so the welcome scene sits
								 * full-bleed on the same glass instead of reintroducing
								 * a frame the chat scene no longer has. */}
								<div
									ref={el => {
										welcomeCardRef.current = el;
									}}
									className="gui-welcome-card flex min-h-0 flex-1 flex-col"
									style={{
										margin: "var(--gui-card-gutter) 0",
										position: "relative",
										paddingRight: terminalPlacement === "right" && terminalOpen ? rightWidth : 0,
									}}
								>
									{/* Background card only: the composer itself lives in the
									 * persistent host below the scenes, so welcome ⇄ session
									 * moves one DOM node instead of mounting a second one. */}
								</div>
							</div>
						)}
						{showChat && store && (
							<div
								className={`gui-scene gui-scene-chat flex min-h-0 flex-1 flex-col gui-scene--enter${chatLeaving ? " gui-scene--leaving" : ""}${showWelcome ? " gui-scene-chat--direct" : ""}`}
							>
								<div className="flex min-h-0 flex-1">
									{/* Session column: transcript + composer + dock. The
									 * docked session-info seat is this scene's sibling; the
									 * panel and rail live one level up, on the shared
									 * workspace row, so they survive the welcome ⇄ chat
									 * scene swap. */}
									<div
										ref={el => {
											chatColumnRef.current = el;
										}}
										className="gui-chat-column flex min-h-0 min-w-0 flex-1 flex-col"
										style={{ position: "relative", zIndex: 0 }}
									>
										{/* Per-bot chat background layer （产品自选、无参考实现）:
										 *  painted above the card surface, below every
										 *  content row, and never pointer-active — scroll
										 *  and input stay with the column underneath. */}
										{botBackgroundStyle ? (
											<div
												className="gui-bot-chat-background"
												data-bot-chat-background=""
												style={botBackgroundStyle}
												aria-hidden="true"
											/>
										) : null}
										{/* Maximize anchor (docs §3.3.2): the floated panel and
										 * its backdrop measure THIS column — the old target
										 * (.gui-chat-surface) also contains the panel and the
										 * rail, so maximizing swallowed the rail. */}
										{/* Chat-card header row: the parent-back button on the left,
										 * the Chat|Canvas switch + message-tree + session-info toggle
										 * on the right. A real row rather
										 * than an absolute overlay — an overlay sat on top of the
										 * first transcript row (message corner, hover quote pill)
										 * and stole its pointer. In focus mode the row keeps its
										 * flow slot (visibility, like the body) so the composer
										 * morph starts from the measured layout. */}
										<div
											className={`${focusMode ? "gui-chat-head gui-chat-head--focused-hidden" : "gui-chat-head"}${dmOverlay ? " gui-chat-head--dm-overlay" : ""}`}
										>
											<div className="gui-chat-head-left">
												{parentSession && store && (
													<button
														type="button"
														className="gui-parent-back"
														title={parentSession.label ?? t("general.backParent")}
														onClick={() => onOpenParentSession?.(parentSession.id)}
													>
														<Icon name="arrow-go-back" className="h-3 w-3 flex-shrink-0" />
														<span className="gui-parent-back-label">
															{t("general.backParent")}
															{parentSession.label ? ` · ${parentSession.label}` : ""}
														</span>
													</button>
												)}
												{/* Voice conversation lives in the composer beside the
												 *  dictation mic (Rakazo/GrokBot parity) — a header chip
												 *  read as a stray label, not a call control. */}
											</div>
											{/* Agent island — the conversation's ONE agent identity,
											 * centered inside the band the scroller reserves for the
											 * head row, so it covers no message, none of the sticky
											 * prompt and none of the composer; scrolling moves only
											 * the rows beneath it (pinned chrome, never faded).
											 * Two-line hierarchy: the orb beside a stacked copy —
											 * name plus lane tag on the first line, live state plus
											 * last-activity recency on the second. The taller island
											 * still fits the reserved band; the Agent tab keeps the
											 * large vertical identity.
											 *
											 * It is called an island, not a capsule, because three
											 * other capsules exist (open-in, model, usage pills) and
											 * "capsule" only named the shared shape. This control is
											 * the one that floats on the transcript band, expands in
											 * place and morphs into the Agent tab.
											 *
											 * Chat only: the canvas has its own top controls and no
											 * reserved band. `data-agent-status` / `data-agent-role`
											 * are the stable hooks the geometry and role tests assert
											 * on. */}
											{viewMode === "chat" && (
												<div
													ref={islandBodyRef}
													className={`gui-agent-island-body gui-liquid-glass gui-pane-regular${islandNotice ? " gui-pane-accent" : ""}`}
													onMouseEnter={islandHoverEnter}
													onMouseLeave={islandHoverLeave}
												>
													{/* DM room (#W236): the island position carries the two-bot
													 * capsule alone — both faces + tinted names ⇄, viewer first,
													 * no 「我」, no status line; the DM room shows no one's
													 * presence. Segments stay clickable into each bot's 1v1.
													 * A group room (W447) gets the sister capsule: member faces
													 * (RoomFaceStack's 1/2/3 fan/3+N stack) + room name in one
													 * centered pill — the same single-row form the DM head and
													 * both references use for rooms — clicking opens the room's
													 * details as the old island pill did. A DM whose peer was
													 * deleted (one member left) falls through to the island pill. */}
													{dmOverlay !== null || (roomIsDirect && roomMembers.length === 2) ? (
														<BotDmCapsule
															bots={viewerFirstMembers(
																dmOverlay ? dmOverlay.members : roomMembers,
																dmOverlay ? dmOverlay.viewerBotId : dmViewerBotId,
															).map(member => {
																const faceInfo = host.botFaceInfo?.(member.id);
																return {
																	id: member.id,
																	name: faceInfo?.name ?? dmBots[member.id]?.name ?? member.name,
																	avatar: faceInfo?.avatar ?? dmBots[member.id]?.avatar,
																	color: faceInfo?.color ?? dmBots[member.id]?.color,
																};
															})}
															onOpenBot={botId => {
																setDmOverlay(null);
																void openBotChat(botId);
															}}
														/>
													) : roomId && !roomIsDirect ? (
														<BotRoomCapsule
															members={roomMembers.map(member => ({
																id: member.id,
																name: dmBots[member.id]?.name ?? member.name,
																avatar: dmBots[member.id]?.avatar,
																color: dmBots[member.id]?.color,
															}))}
															roomName={room?.name?.trim() || agentIdentity.displayName}
															label={
																roomGoal && roomGoal.status !== "done" ? roomGoal.objective : undefined
															}
															pendingCount={islandDeckHidden ? islandPendingCount : 0}
															expanded={agentInfoExpanded}
															onOpen={toggleAgentInfo}
														/>
													) : (
														<button
															type="button"
															className={`gui-agent-island${snap?.working ? " gui-agent-island--working" : ""}`}
															data-agent-status={
																snap?.approvals.length ? "waiting" : snap?.working ? "working" : "idle"
															}
															data-agent-role={agentRole.id}
															data-notice={islandNotice ? islandNotice.kind : undefined}
															onFocus={islandHoverEnter}
															aria-expanded={agentInfoExpanded}
															title={t(
																agentInfoExpanded ? "general.agentInfoHide" : "general.agentInfoShow",
															)}
															onClick={toggleAgentInfo}
														>
															<span ref={agentIslandAvatarRef} className="gui-agent-island-avatar">
																{showAvatars &&
																	(agentRole.id === "group" && roomMembers.length > 0 ? (
																		// A room is its members: a stack of faces says
																		// that where a single avatar would claim the
																		// room is one identity.
																		<RoomFaceStack
																			members={roomMembers.map(member => ({
																				id: member.id,
																				name: dmBots[member.id]?.name ?? member.name,
																				avatar: dmBots[member.id]?.avatar,
																				color: dmBots[member.id]?.color,
																			}))}
																			direct={roomIsDirect}
																			viewerId={dmViewerBotId}
																			onOpenBot={botId => void openBotChat(botId)}
																		/>
																	) : (
																		<span
																			data-bot-face={sessionFace?.preset ?? ""}
																			data-bot-face-style={sessionFace?.style ?? ""}
																		>
																			{/* A bot lane waits for the identity before drawing: seeding
																			 *  on the session id (or the app-wide preset) while
																			 *  `bot.get` is in flight painted a pink generic face
																			 *  that disagreed with the pane's configured look. */}
																			{agentRole.id === "bot" && !sessionFace ? (
																				<span
																					className="gui-agent-avatar gui-agent-avatar--pending"
																					aria-hidden="true"
																				/>
																			) : (
																				<AgentAvatar
																					key={
																						sessionBot
																							? `${sessionBot.id}:${sessionBot.avatar ?? ""}`
																							: store.sessionId
																					}
																					state={orb}
																					pinnedMood={sessionBot?.defaultMood}
																					size={28}
																					signals={agentSignals}
																					seed={
																						sessionFace?.seed ??
																						(agentRole.id === "bot"
																							? (sessionBotId ?? undefined)
																							: store.sessionId)
																					}
																					preset={sessionFace?.preset}
																					style={sessionFace?.style}
																					tint={sessionBot?.color}
																					ink={sessionFace?.faceColor}
																					material={sessionFace?.material}
																					photoSrc={sessionPhoto}
																				/>
																			)}
																		</span>
																	))}
															</span>
															<span className="gui-agent-island-copy">
																<span className="gui-agent-island-line">
																	{/* A live room goal swaps into the pill's title line (the
																	 * reference group-goal island): the objective is what the
																	 * room is for right now; the room's name stays on the
																	 * tooltip and in the settings pane. */}
																	<span
																		className="gui-agent-island-name"
																		title={
																			roomGoal && roomGoal.status !== "done" && !roomIsDirect
																				? agentIdentity.displayName
																				: undefined
																		}
																	>
																		{roomGoal && roomGoal.status !== "done" && !roomIsDirect
																			? roomGoal.objective
																			: (dmRoomTitle ?? agentIdentity.displayName)}
																	</span>
																	{/* Engine badge after the name (dsbot header.js parity): only when bound; island faces stay mark-free (#W231). */}
																	{!roomId && !roomGoal ? (
																		<BotEngineBadge engine={sessionBot?.engine} />
																	) : null}
																	{!roomIsDirect &&
																		agentIdentity.roleLabel !== agentIdentity.displayName && (
																			<span className="gui-agent-role-tag">
																				{agentIdentity.roleLabel}
																			</span>
																		)}
																</span>
																<span className="gui-agent-island-meta">
																	{/* A notice REPLACES the state line rather than joining it.
																	 * The island is 40px tall inside a 52px band; a third
																	 * element would either wrap or eat the name's width.
																	 * The notice is also the more urgent of the two — it
																	 * is news, while the state is always there. */}
																	{islandNotice ? (
																		<span
																			className="gui-agent-island-notice"
																			data-kind={islandNotice.kind}
																			title={islandNotice.title ?? islandNotice.text}
																		>
																			<Icon
																				name={
																					islandNotice.kind === "memory"
																						? "database-2"
																						: islandNotice.kind === "error"
																							? "alert"
																							: "check"
																				}
																				className="gui-agent-island-notice-icon"
																				aria-hidden="true"
																			/>
																			<span className="gui-agent-island-notice-text">
																				<StatusText text={islandNotice.text} inline role="none" />
																			</span>
																		</span>
																	) : (
																		<>
																			<span className="gui-agent-island-dot" aria-hidden="true" />
																			<span className="gui-agent-island-status">
																				<StatusText
																					text={agentIdentity.status.label}
																					inline
																					role="none"
																				/>
																			</span>
																			{agentLastActivity && (
																				<>
																					<span
																						className="gui-agent-island-sep"
																						aria-hidden="true"
																					/>
																					<span className="gui-agent-island-time">
																						{agentLastActivity}
																					</span>
																				</>
																			)}
																		</>
																	)}
																</span>
															</span>
															<span className="gui-agent-island-go" aria-hidden="true">
																<Icon name="arrow-right-s" className="h-3 w-3" />
															</span>
															{islandDeckHidden && islandPendingCount > 0 ? (
																<span className="gui-agent-island-badge" aria-hidden="true">
																	<SlidingNumber value={islandPendingCount} />
																</span>
															) : null}
														</button>
													)}
													{/* DM room close (#W229): the liquid-glass button hung on the
													 * island body's edge, revealed on island/capsule hover. A sibling
													 * of the pill button (never nested inside it); same close logic
													 * as the bottom-center capsule. */}
													{dmOverlay ? (
														<DmIslandCloseButton onClose={closeDmOverlay} />
													) : roomIsDirect ? (
														<DmIslandCloseButton onClose={closeDmRoom} />
													) : null}
													{/* Pod deck inside the same body: session status (waiting
													 *  approval, todos, background jobs) as compact rows under
													 *  the pill row, expanding in place; the deck morphs its
													 *  height on the shared spring, so the BODY grows taller
													 *  as one shape change. */}
													<IslandDeck
														pods={dmOverlay ? [] : allIslandPods}
														hidden={islandDeckHidden}
														openId={openIslandPod}
														onToggle={id => setOpenIslandPod(open => (open === id ? null : id))}
														deckRef={islandDeckRef}
														onSettled={handleIslandDeckSettled}
													/>
												</div>
											)}
											{/* A bot's own chat is where a private chat with ANOTHER bot
											 *  starts: the reference puts it here, as a chip beside
											 *  the speaker, not as a row in the fleet list. Shown only
											 *  while there is another bot to talk to. */}
											{/* The DM capsule itself now lives in the island position
											 * above (#W236); only the bot-lane DM entry chip remains here. */}
											{!dmOverlay && agentRole.id === "bot" && agentRole.ownerId && otherBots.length > 0 ? (
												<BotDirectMessageButton
													rpc={rpc}
													fromBotId={agentRole.ownerId}
													others={otherBots}
													onOpen={(sessionId, roomId) => {
														const selfId = agentRole.ownerId;
														if (!selfId) return;
														const peer = otherBots.find(b => directRoomId(selfId, b.id) === roomId);
														const selfName = sessionBotRef.current?.name ?? t("agents.directMessageSelf");
														setDmOverlay({
															sessionId,
															roomId,
															viewerBotId: selfId,
															members: [
																{ id: selfId, name: selfName },
																{ id: peer?.id ?? roomId, name: peer?.name ?? roomId },
															],
														});
													}}
												/>
											) : null}
											{/* Layer-3: Chat | Canvas 顶层切换(canvas = 会话树地图)。
											 * Seated with the message-tree button on the right (user
											 * direction): both are ways of looking at the same tree, so
											 * they belong in one place. bot 与房间会话是单线对话：没有分支可画，
											 * 也没有 leaf 可切，所以切换器在这里没有第二个选项。 */}
											{toolLaneOf(agentRole) === "bot" ? null : (
												<div className="gui-surface-mode" role="tablist">
													<button
														type="button"
														role="tab"
														aria-selected={viewMode === "chat"}
														className={`gui-surface-mode-btn${viewMode === "chat" ? " gui-surface-mode-btn--on" : ""}`}
														onClick={() => setViewMode("chat")}
													>
														<Icon name="chat-history" className="h-3 w-3" />
														{t("transcript.surfaceChat")}
													</button>
													<button
														type="button"
														role="tab"
														aria-selected={viewMode === "canvas"}
														className={`gui-surface-mode-btn${viewMode === "canvas" ? " gui-surface-mode-btn--on" : ""}`}
														onClick={() => setViewMode("canvas")}
													>
														<Icon name="apps-2-ai" className="h-3 w-3" />
														{t("transcript.surfaceCanvas")}
													</button>
												</div>
											)}
											{/* Message-tree navigation sits in the header row, left of the
											 * session-info toggle. The old absolute button floated over
											 * the first transcript row and stole its hover/quote pill.
											 * No onNavigateTo: a row click is a jump, not a leaf switch. */}
											<MessageTreeButton
												entries={snap?.entries ?? []}
												onJump={entryId => requestJump({ entryId })}
												onFork={
													readOnly
														? undefined
														: (entry, text, includeTarget) =>
																void forkFromMessage(entry.id, text, includeTarget)
												}
												onRevertTo={
													readOnly
														? undefined
														: entry => void rewindFromUserMessage(entry.id, userMessageText(entry))
												}
												onSwitchTo={
													readOnly
														? undefined
														: entry => void switchToNode(entry.id, { backfillDraft: false })
												}
												activePathIds={onPathIds ?? undefined}
											/>
											{/* The session info card has no seat in the bot lane (its
											 * facts are a coding workspace's), so its toggle goes too —
											 * a button onto an absent card is a dead control. */}
											{onToggleSessionInfo && toolLaneOf(agentRole) !== "bot" && (
												<button
													type="button"
													className="gui-chat-info-toggle"
													aria-pressed={sessionInfoVisible}
													title={
														sessionInfoVisible
															? t("general.sessionInfoHide")
															: t("general.sessionInfoShow")
													}
													aria-label={
														sessionInfoVisible
															? t("general.sessionInfoHide")
															: t("general.sessionInfoShow")
													}
													onClick={() => {
														if (!sessionInfoNarrowRow) {
															onToggleSessionInfo();
															return;
														}
														// Narrow row: the float is the only seat, and it needs both the
														// stored preference and an explicit request, so each click sets
														// or clears the pair instead of reading back the rendered seat.
														if (sessionInfoFloatChosen) setSessionInfoFloatRequested(false);
														else setSessionInfoFloatRequested(true);
														if (sessionInfoFloatChosen === sessionInfoOpen) onToggleSessionInfo();
													}}
												>
													<MorphIcon
														icon={InfoIconData}
														size={14}
														spring="snappy"
														reducedMotion="user"
														aria-hidden
													/>
												</button>
											)}
										</div>
										{/* Focus mode hides the whole transcript column (not just the
										 * scroll container): the wrapper also carries flex:1, so
										 * leaving it mounted would split the surface in half and
										 * the composer could never fill it. */}
										<div
											ref={chatBodyRef}
											className={
												focusMode
													? "gui-chat-body--focused-hidden"
													: "gui-chat-body relative flex min-h-0 min-w-0 flex-1 flex-col"
											}
											/* A live reply the view follows: the end fade band turns
											 * solid over the composer zone (`.gui-chat-fade--end`,
											 * gui-chat.css) so no ghost row bleeds through the
											 * glass while the newest line streams in. At rest the
											 * band is a ramp and rows slide under the glass, which
											 * is what makes it read as floating. */
											data-live-tail={snap?.working ? "true" : undefined}
										>
											<ThemeWallpaperLayer surface="chat" />
											{(interruptedBanner ||
												paused === true ||
												(pendingCallsNotice && dismissedPendingCalls !== pendingCallsNotice.signature)) && (
												<div className="gui-chat-banners">
													{interruptedBanner}
													{paused === true && (
														<div className="gui-pause-banner" role="status" aria-live="polite">
															<span className="gui-pause-banner-icon">
																<Icon name="pause" className="h-3.5 w-3.5" />
															</span>
															<span className="gui-pause-banner-text">
																{t("tools.paused")}
																{pausedAt ? (
																	<span className="gui-pause-banner-timer" data-paused-at={pausedAt}>
																		{" "}
																		· {formatPauseElapsed(pausedAt)}
																	</span>
																) : null}
															</span>
															{onResume && (
																<button
																	type="button"
																	className="gui-pause-banner-resume"
																	onClick={() => onResume()}
																>
																	{t("tools.resume")}
																</button>
															)}
														</div>
													)}
													{pendingCallsNotice &&
														dismissedPendingCalls !== pendingCallsNotice.signature && (
															<div className="gui-pending-calls" role="status" aria-live="polite">
																<span className="gui-pending-calls-text">
																	{t("tools.pendingToolCalls", {
																		count: pendingCallsNotice.count,
																		calls: pendingCallsNotice.calls,
																	})}
																</span>
																<button
																	type="button"
																	className="gui-pending-calls-dismiss"
																	onClick={() =>
																		setDismissedPendingCalls(pendingCallsNotice.signature)
																	}
																>
																	{t("tools.dismissNotice")}
																</button>
															</div>
														)}
												</div>
											)}
											{/* Scroll-shadow: a real
											 * content fade via mask-image, applied only while the
											 * transcript overflows (top/bottom data attrs). */}
											<div className="gui-transcript-wrap relative min-h-0 min-w-0 flex-1">
												{store && (
													<div className="gui-pip-host" ref={registerComposerInsetReader}>
														<ComputerViewerPipView
															activeTools={snap?.activeTools ?? EMPTY_ACTIVE_TOOLS}
															sessionKey={store.sessionId}
															blocked={(snap?.approvals.length ?? 0) > 0}
														/>
													</div>
												)}
												{(() => {
													const effectiveLoadingStage =
														sessionLoadingStage ?? (sessionLoading === true ? "skeleton" : "idle");
													return (
														<>
															{(effectiveLoadingStage === "hairline" ||
																effectiveLoadingStage === "skeleton") && (
																<div
																	className="gui-session-hairline"
																	role="progressbar"
																	aria-label={t("sessions.loadingConversation")}
																	aria-busy="true"
																/>
															)}
															{effectiveLoadingStage === "skeleton" ? (
																<div
																	className="gui-session-skeleton"
																	role="status"
																	aria-label={t("sessions.loadingConversation")}
																>
																	<div className="gui-session-skeleton-inner" aria-hidden="true">
																		<div className="gui-skel-row gui-skel-row--user">
																			<span className="gui-skel-pill" style={{ width: "44%" }} />
																		</div>
																		<div className="gui-skel-row gui-skel-row--assistant">
																			<span className="gui-skel-line" style={{ width: "86%" }} />
																			<span className="gui-skel-line" style={{ width: "72%" }} />
																			<span className="gui-skel-line" style={{ width: "54%" }} />
																		</div>
																		<div className="gui-skel-row gui-skel-row--user">
																			<span className="gui-skel-pill" style={{ width: "36%" }} />
																		</div>
																		<div className="gui-skel-row gui-skel-row--assistant">
																			<span className="gui-skel-line" style={{ width: "78%" }} />
																			<span className="gui-skel-line" style={{ width: "61%" }} />
																		</div>
																	</div>
																</div>
															) : viewMode === "canvas" ? (
																<TurnMapCanvas
																	entries={overviewEntries}
																	loading={
																		snap?.historyLoading === true && overviewEntries.length === 0
																	}
																	hasMore={store?.hasMore ?? false}
																	loadingOlder={snap?.historyLoading === true}
																	historyBlocked={store?.historyBlocked ?? false}
																	onLoadOlder={onLoadOlderStable}
																	roundDurations={snap?.roundDurations}
																	leafId={currentLeafKey === "root" ? "" : effectiveLeaf}
																	pathIds={onPathIds}
																	onJumpToEntry={handleCanvasJumpToEntry}
																	onSwitchToBranch={readOnly ? undefined : handleCanvasSwitchToBranch}
																	onBranchTo={readOnly ? undefined : handleCanvasBranchTo}
																	onForkAt={readOnly ? undefined : handleCanvasForkAt}
																	composerInset={composerInset}
																/>
															) : (
																<>
																	<div
																		ref={transcriptScrollerRef}
																		className={`gui-transcript min-h-0 min-w-0 h-full overflow-y-auto px-5 py-4${effectiveLoadingStage === "idle" ? " gui-transcript--fadein" : ""}`}
																		data-top-scroll="false"
																		data-bottom-scroll="false"
																		onContextMenu={e => {
																			if (e.shiftKey) return;
																			const target = e.target as HTMLElement | null;
																			if (
																				target?.closest(
																					"a, input, textarea, [contenteditable], button",
																				)
																			)
																				return;
																			e.preventDefault();
																			const sel = window.getSelection();
																			const selText =
																				sel &&
																				sel.rangeCount > 0 &&
																				e.currentTarget.contains(sel.anchorNode)
																					? sel.toString().trim()
																					: "";
																			setTranscriptMenu({
																				x: e.clientX,
																				y: e.clientY,
																				selection: selText,
																			});
																		}}
																	>
																		<CodeHighlightProvider highlight={chatHighlight}>
																			<Transcript
																				key={store?.sessionId ?? ""}
																				entries={visibleEntries}
																				structureRev={snap?.structureRev}
																				sessionKey={store?.sessionId ?? ""}
																				registerComposerInsetReader={registerComposerInsetReader}
																				/* The branch bar lists siblings that are OFF the
																				 * active path, so it needs the full tree while the
																				 * transcript renders the path. */
																				branchEntries={snap?.entries ?? []}
																				/* No stream ghost: the view folds the assistant message into
																				 * entries at message_start, so the entry row IS the live
																				 * stream renderer (immutable upserts re-render it). */
																				stream={null}
																				streamDone={true}
																				/* A brand-new bot's first screen: one line
																				 * saying what it is for, saved as its identity
																				 * note. Absent for every other lane and once
																				 * the conversation has anything in it. */
																				emptySlot={
																					agentRole.id === "bot" && sessionBotId ? (
																						<>
																							{openingHint ? (
																								<div
																									className="gui-bot-opening-hint"
																									data-bot-opening-hint=""
																								>
																									{openingHint}
																								</div>
																							) : null}
																							<BotIntro
																								rpc={rpc}
																								bot={{
																									botId: sessionBotId,
																									name:
																										sessionBot?.name ??
																										agentRole.name ??
																										t("general.agentRoleBot"),
																									avatar: sessionBot?.avatar,
																									color: sessionBot?.color,
																								}}
																								hasMessages={hasSpokenBotMessages}
																							/>
																						</>
																					) : undefined
																				}
																				jumpRequest={jumpRequest}
																				activeTools={snap?.activeTools ?? EMPTY_ACTIVE_TOOLS}
																				working={snap?.working ?? false}
																				roundDurations={snap?.roundDurations}
																				thinkingLevel={resolvedThinkingLevel ?? undefined}
																				host={host}
																				/* A posted `@Name` opens that bot. Only where a
																				 * roster exists: a workbench session has no other
																				 * bots to reach, so its mentions stay inert. */
																				onOpenBot={canMentionBots ? openMentionedBot : undefined}
																				renderTranscriptNode={renderTranscriptNode}
																				renderMcpApp={renderMcpApp}
																				onOpenCompaction={openCompaction}
																				openCompactionEntryId={openCompactionEntryId}
																				/* Codex 编辑预览 parity: the lightbox edit button
																				 * opens the composer's sketch board with the image
																				 * as its base layer (event channel — the board
																				 * state lives inside the Composer). */
																				onEditImage={src => {
																					window.dispatchEvent(
																						new CustomEvent("musepi-gui-sketch-open", {
																							detail: { dataUrl: src },
																						}),
																					);
																				}}
																				onOpenImageInPanel={openImageInSidePanel}
																				/* Chat settings: user message
																				 * markdown/plain + long-message collapse. */
																				userPlain={(() => {
																					try {
																						return (
																							localStorage.getItem("musepi-gui-chat-usermsg") ===
																							"plain"
																						);
																					} catch {
																						return false;
																					}
																				})()}
																				collapseLongUserMessages={(() => {
																					try {
																						return (
																							localStorage.getItem(
																								"musepi-gui-chat-collapseuser",
																							) !== "0"
																						);
																					} catch {
																						return true;
																					}
																				})()}
																				defaultRoundFoldExpanded={defaultRoundFoldExpanded}
																				toolCallSummary={toolCallSummary}
																				stickyUserPrompt={stickyUserPrompt}
																				/* TUI display-settings parity: the daemon
																				 * settings drive the transcript (unflagged
																				 * from tuiOnly 2026-08-12). */
																				smoothStreaming={
																					displaySettings["display.smoothStreaming"] !== false
																				}
																				hideToolActivity={
																					displaySettings["display.hideToolActivity"] === true
																				}
																				/* The bot lane reads its OWN switch: its
																				 * default is the opposite of the workbench's,
																				 * so one key cannot answer for both. Unset
																				 * keeps the lane's own hidden default. */
																				hideBotToolActivity={
																					displaySettings["display.hideToolActivity.bot"] ===
																					undefined
																						? undefined
																						: displaySettings["display.hideToolActivity.bot"] ===
																							true
																				}
																				/* The lane comes from the daemon's listing row
																				 * (`agentRole`, read by `useAgentIdentity`): a bot
																				 * session hides its own tool activity. */
																				lane={toolLaneOf(agentRole)}
																				botChat={toolLaneOf(agentRole) === "bot"}
																				directRoom={roomIsDirect}
																				serverReactions={
																					toolLaneOf(agentRole) === "bot"
																						? serverReactions
																						: undefined
																				}
																				onToggleReaction={
																					toolLaneOf(agentRole) === "bot"
																						? handleToggleReaction
																						: undefined
																				}
																				messageLayout={messageLayout}
																				messageWidth={
																					messageLayout === "bubble" ? bubbleWidth : flatWidth
																				}
																				showThinking={showThinking}
																				showTokenUsage={
																					displaySettings["display.showTokenUsage"] === true
																				}
																				collapseCompacted={
																					displaySettings["display.collapseCompacted"] === true
																				}
																				liveActivityRows={
																					// The setting is a NAMED choice ('all' | '3' | '5' | '7' | '10'), so a
																					// bare 0 can never be mistaken for 'show nothing'.
																					activityRowsToNumber(
																						displaySettings["display.liveActivityRows"],
																					)
																				}
																				taskCardStyle={
																					displaySettings["display.taskCardStyle"] === "classic"
																						? "classic"
																						: "swarm"
																				}
																				colorBlind={displaySettings.colorBlindMode === true}
																				onQuote={
																					roomIsDirect
																						? quoteFromDm
																						: (text, messageId) => appendQuote(text, messageId)
																				}
																				onJumpToMessage={entryId => requestJump({ entryId })}
																				/* 撤回: move the leaf; the prompt is backfilled only
																				 * into an EMPTY composer (TUI /tree parity — typed
																				 * drafts are never clobbered by a tree move). */
																				onRevert={
																					readOnly
																						? undefined
																						: (id, text) => void rewindFromUserMessage(id, text)
																				}
																				/* 编辑并重发 (TUI navigateTree 选用户消息 parity):
																				 * branchAt 到该消息(leaf 落父节点,旧尾部成为
																				 * sibling branch)+ 原文回填 composer——发送即在
																				 * 该位置重答。后果与撤回相同(唯一的区别是草稿
																				 * 里已经填好原文),所以问同一句。 */
																				onEdit={
																					readOnly
																						? undefined
																						: (id, text) =>
																								void withdrawSettled(text, () =>
																									jumpBackToMessage(id, text, {
																										replace: true,
																									}),
																								)
																				}
																				onFork={
																					readOnly
																						? undefined
																						: (id, text, includeTarget) =>
																								void forkFromMessage(id, text, includeTarget)
																				}
																				onLoadOlder={onLoadOlderStable}
																				loadingOlder={loadingOlder}
																				historyBlocked={store.historyBlocked}
																				anchorCtlRef={anchorCtlRef}
																				onRetry={
																					readOnly
																						? undefined
																						: (id, _text) => void regenerateFromAssistant(id)
																				}
																				onSpeak={(text, id) => {
																					// TTS read-aloud via the daemon's local Kokoro worker;
																					// 行级播放状态(朗读中 → 该行按钮高亮,点击停止)。
																					if (stopSpeakRef.current) {
																						stopSpeakRef.current();
																						setSpeakingId(null);
																						return;
																					}
																					// Manual read-aloud takes over the shared audio graph.
																					autoSpeakerRef.current?.stop();
																					autoSpeakerRef.current = null;
																					autoSpeakerKeyRef.current = null;
																					const entryId = id ?? null;
																					stopSpeakRef.current = speak(
																						text,
																						rpc,
																						{
																							rate:
																								typeof displaySettings["tts.rate"] === "number"
																									? (displaySettings["tts.rate"] as number)
																									: undefined,
																						},
																						activity => {
																							if (activity.phase === "speaking")
																								setSpeakingId(entryId);
																							else if (
																								activity.phase === "done" ||
																								activity.phase === "stopped"
																							) {
																								stopSpeakRef.current = null;
																								setSpeakingId(prev =>
																									prev === entryId ? null : prev,
																								);
																							} else if (activity.phase === "error") {
																								stopSpeakRef.current = null;
																								setSpeakingId(prev =>
																									prev === entryId ? null : prev,
																								);
																								dispatchNotification("error", {
																									lastMessage: activity.message,
																								});
																							}
																						},
																					);
																					setSpeakingId(entryId);
																				}}
																				speakingId={speakingId}
																				onStopSpeak={() => {
																					stopSpeakRef.current?.();
																					stopSpeakRef.current = null;
																					setSpeakingId(null);
																				}}
																				onSaveImage={text => setSaveImageText(text)}
																				/* One identity per conversation, not one per
																				 * row: the agent's orb lives in the centered
																				 * island above the transcript and the user's
																				 * picture is the rail's account button. Empty
																				 * gutters let every row reclaim the 64px orb /
																				 * 28px user column (`.tr-gutter:empty`,
																				 * gui-chat.css) so the text gets the full
																				 * width. */
																				userGutter=""
																				agentGutter=""
																				/* The tail presence's mark: the same 28px orb the
																				 * island carries, so the conversation keeps ONE
																				 * identity while the work row stands where the reply
																				 * will land. */
																				tailAvatar={
																					showAvatars ? (
																						<AgentAvatar
																							state={orb}
																							pinnedMood={sessionBot?.defaultMood}
																							size={28}
																							signals={agentSignals}
																							seed={sessionFace?.seed ?? store.sessionId}
																							preset={sessionFace?.preset}
																							style={sessionFace?.style}
																							tint={sessionBot?.color}
																							ink={sessionFace?.faceColor}
																							material={sessionFace?.material}
																							photoSrc={sessionPhoto}
																						/>
																					) : undefined
																				}
																				/* A room line's face: the same avatar the lane
																				 * draws for that bot — its configured look when
																				 * the roster knows it, seeded on its id otherwise
																				 * (the capsule's botFace path, #W229). The
																				 * transcript has none of its own, so the host
																				 * supplies it — and only a shared timeline asks,
																				 * because only there must several voices be told
																				 * apart within one column. The speaker's name
																				 * wears the same tint (configured color, else
																				 * the name hash the capsule falls back to). */
																				roomAvatar={
																					roomId && showAvatars
																						? botId => {
																								const bot = dmBots[botId];
																								const face = botFace(
																									{ id: botId, avatar: bot?.avatar },
																									AVATAR_PRESETS.map(preset => preset.id),
																								);
																								return (
																									<AgentAvatar
																										state="listening"
																										size={20}
																										preset={face.preset}
																										seed={face.seed}
																										style={face.style}
																										tint={bot?.color}
																										ink={face.faceColor}
																										material={face.material}
																									/>
																								);
																							}
																						: undefined
																				}
																				roomSpeakerTint={
																					roomId && showAvatars
																						? (botId, name) =>
																								dmBots[botId]?.color ??
																								tintFromText(name.trim() ? name : botId)
																						: undefined
																				}
																				tailBadge={tailBadgeNode}
																				tailDetail={tailDetailNode}
																				onOpenTrace={openTurnTrace}
																				approvals={snap?.approvals.length ?? 0}
																				paused={snap?.state?.paused === true}
																				/* Layer-1 branch topology: multi-child messages render a
																				 * switchable branch bar; off-path entries collapse. */
																				branchInfo={{
																					childCount: new Map(
																						[...branchChildren.entries()].map(([pid, kids]) => [
																							pid,
																							kids.length,
																						]),
																					),
																					activePathIds,
																					onSwitchBranch: switchBranch,
																				}}
																			/>
																		</CodeHighlightProvider>
																		{/* Tail spacer. The composer floats over this
																		 * scroller, so without a reserved band the last
																		 * row would sit under it. INSIDE the scroller on
																		 * purpose: only scroll content counts toward
																		 * scrollHeight — parked below the scroller (its
																		 * old spot) it never entered the pin math and the
																		 * last row hid under the composer. The height is a
																		 * CSS variable the composer's ResizeObserver writes
																		 * (see the --chat-composer-inset effect), so a
																		 * growing textarea or a queue row resizes the
																		 * footer without re-rendering the list. The band is
																		 * exactly the floating stack's height, because every
																		 * dock (approvals, asks, jump-back, session-tree nav)
																		 * is a child of the wrap. While the session works
																		 * the growth allowance is off: the working strip and
																		 * the live-end fade sit in the gap, so a composer
																		 * grown into it (a queued message, the working strip)
																		 * left the last line under the glass. The ask card
																		 * above the composer is absolutely anchored (not part
																		 * of the wrap), so its published clearance is added
																		 * on top. A DM room has no composer (#W229): its band
																		 * is just the bottom close capsule's height plus any
																		 * floating-panel clearance, so the last line rests
																		 * right above the capsule. */}
																		<div
																			className="gui-chat-tail-spacer flex-shrink-0"
																			ref={registerComposerInsetReader}
																			style={{
																				height: roomIsDirect
																					? "calc(56px + var(--chat-floating-panel-clearance, 0px))"
																					: `calc(${
																							(snap?.working ?? false)
																								? `max(var(--chat-composer-tail-inset, ${FLOATING_COMPOSER_DEFAULT_TAIL_INSET_PX}px), calc(var(--chat-composer-inset, 0px) + ${FLOATING_COMPOSER_GAP_PX}px))`
																								: `var(--chat-composer-tail-inset, ${FLOATING_COMPOSER_DEFAULT_TAIL_INSET_PX}px)`
																						} + var(--chat-floating-panel-clearance, 0px))`,
																			}}
																			aria-hidden="true"
																		/>
																	</div>
																	{/* DM room bottom close capsule (#W236): fixed to the wrap's
																	 * bottom edge (absolute overlay on the relative wrap), so it
																	 * sits at the viewport bottom at any scroll depth or content
																	 * height; same close logic as the island hover button. The
																	 * tail spacer above still reserves its height in flow. */}
																	{roomIsDirect ? <DmCloseCapsule onClose={closeDmRoom} /> : null}
																	{/* Jump-to-bottom: the shared client-core Transcript owns the
																	 * canonical .tr-back-bottom (M1.10 follow re-arm).
																	 * The old desktop-local JumpToBottomButton was a DUPLICATE of
																	 * it (user: 滚动到底部的按钮有俩) and has been removed. */}
																	{/* Message-tree navigation now lives in the chat head row
																	 * (left of the session-info toggle), so it no longer
																	 * overlays the transcript's first row. */}
																	{/* In-message text selection actions:
																	 * quote a snippet (not the whole message), quote it with a comment,
																	 * ask about it, or copy it. */}
																	<SelectionToolbar
																		containerRef={transcriptRef}
																		onQuote={(text, _pdf, _office, comment, source) => {
																			appendQuote(text, source?.messageId, comment, source?.anchor);
																			// A selection quote in a DM room rides the same
																			// exit-to-the-viewer-lane path as a row quote.
																			if (roomIsDirect) leaveDmForQuote();
																		}}
																		onAsk={(text, x, y) => {
																			if (btwSessionId) {
																				openBtwFloating(btwSessionId, undefined, { text });
																			} else {
																				window.dispatchEvent(
																					new CustomEvent("musepi-gui-ask", {
																						detail: { text, x, y },
																					}),
																				);
																			}
																		}}
																		onCopy={text => void navigator.clipboard.writeText(text)}
																	/>
																	{/* Idle recap (TUI `※ recap:` status-line parity): the daemon
																	 * generates it after recap.idleSeconds of quiet; a rounded
																	 * floating card above the composer edge, foldable to one
																	 * line (click to expand/collapse), cleared by the next
																	 * wire activity or the dismiss button. */}
																	{snap?.recap && (
																		<div
																			className={`gui-recap-row gui-liquid-glass${recapExpanded ? " gui-recap-row--expanded" : ""}`}
																			title={recapExpanded ? t("tools.collapse") : t("tools.expand")}
																			role="button"
																			onClick={() => setRecapExpanded(v => !v)}
																		>
																			<span className="gui-recap-prefix">※</span>
																			<span className="gui-recap-text">{snap.recap.text}</span>
																			<span className="gui-recap-time">
																				{relTime(snap.recap.at)}
																			</span>
																			<Icon
																				name="arrow-down-s"
																				className={`gui-recap-chevron${recapExpanded ? " gui-recap-chevron--open" : ""}`}
																			/>
																			<button
																				type="button"
																				className="gui-recap-dismiss"
																				title={t("settings.dismiss")}
																				aria-label={t("settings.dismiss")}
																				onClick={e => {
																					e.stopPropagation();
																					store?.dismissRecap();
																				}}
																			>
																				<Icon name="close" className="h-3 w-3" />
																			</button>
																		</div>
																	)}
																	{/* Progressive-blur edge bands: THREE sibling backdrop
																	 * One bounded blur layer per edge graded by an eased
																	 * multi-stop mask on the parent band: matches the soft
																	 * progressive dissolve while cutting compositor blur
																	 * passes from 6 to 2. The end band is still the
																	 * composer-inset reader. */}
																	<div aria-hidden="true" className="gui-chat-fade gui-chat-fade--top">
																		<span className="gui-chat-fade-layer" />
																	</div>
																	<div
																		ref={registerComposerInsetReader}
																		aria-hidden="true"
																		className="gui-chat-fade gui-chat-fade--end"
																	>
																		<span className="gui-chat-fade-layer" />
																	</div>
																</>
															)}
														</>
													);
												})()}
											</div>
											{/* Turn-position rail: a marker per user message — hover previews
											 * the prompt, click jumps to that turn. In canvas mode
											 * the transcript scroller does not exist, so the rail
											 * switches to the active-path source below and clicks
											 * hand the node over to the map. The bot lane (1v1 and
											 * rooms alike, per `toolLaneOf`) never carries it: a
											 * bot conversation has no workbench turn axis to walk. */}
											{toolLaneOf(agentRole) === "bot" ? null : (
												<TurnNavigator
													rootRef={transcriptRef}
													nodeTurns={viewMode === "canvas" ? canvasRail.turns : undefined}
													activeTurnIndex={viewMode === "canvas" ? canvasRail.activeIdx : null}
													onSelectNode={id =>
														setCanvasFocus(prev => ({ id, nonce: (prev?.nonce ?? 0) + 1 }))
													}
													turnsData={viewMode === "canvas" ? undefined : turnsData}
													onJumpToTurn={entryId => requestJump({ entryId })}
												/>
											)}
										</div>
										{/* ⌘F find bar: floats over the conversation's
										 * top edge. It is a child of .gui-chat-body — the chat column's own
										 * box, and therefore its offset parent. NOT .gui-transcript-wrap:
										 * the pause banner sits in flow
										 * above the wrap, so the two boxes differ, and an earlier revision
										 * wrongly assumed the wrap was the ancestor. Absolutely positioned
										 * on purpose: a bar in flow would re-measure every virtual row. */}
										{findOpen && (
											<ChatFind
												hits={findHits}
												index={findIndex}
												query={findQuery}
												searching={findSearching}
												onQuery={setFindQuery}
												onPrev={() => stepFind(-1)}
												onNext={() => stepFind(1)}
												onClose={closeFind}
												onJumpTo={jumpToHit}
											/>
										)}
										{/* Floating session info card — only the explicit reveal of a
										 * row too narrow to dock. INSIDE the chat body (never over
										 * the rail or the panel) and below the header row; z-index 3
										 * keeps it under menus and tooltips. Mounted through its exit
										 * window so closing fades instead of blinking out. */}
										{sessionInfoFloatPresence.mounted && (
											<SessionInfoCard
												{...sessionInfoCardProps}
												mode="float"
												/* The composer floats over the transcript (absolute, bottom 0),
												 * so it takes no flow space: the card is handed its height to
												 * cap itself above it. The card cannot read the published
												 * `--chat-composer-inset` — it is a sibling of the element that
												 * publishes it, not a descendant. */
												bottomInset={composerInset}
												closing={sessionInfoFloatPresence.closing}
											/>
										)}
										{dmOverlay ? (
											<BotDmOverlay
												sessionId={dmOverlay.sessionId}
												activeSessionId={store?.sessionId ?? null}
												rpc={rpc}
												messageLayout={messageLayout}
												messageWidth={messageLayout === "bubble" ? bubbleWidth : flatWidth}
												host={host}
												roomAvatar={botId => {
													const faceInfo = host.botFaceInfo?.(botId);
													const bot = dmBots[botId];
													const face = botFace(
														{ id: botId, avatar: faceInfo?.avatar ?? bot?.avatar },
														AVATAR_PRESETS.map(preset => preset.id),
													);
													return (
														<AgentAvatar
															state="listening"
															size={20}
															preset={face.preset}
															seed={face.seed}
															style={face.style}
															tint={faceInfo?.color ?? bot?.color}
															ink={face.faceColor}
															material={face.material}
														/>
													);
												}}
												roomSpeakerTint={(botId, name) =>
													host.botFaceInfo?.(botId)?.color ??
													dmBots[botId]?.color ??
													tintFromText(name.trim() ? name : botId)
												}
												onClose={closeDmOverlay}
												onOpenBot={botId => {
													setDmOverlay(null);
													void openBotChat(botId);
												}}
												onQuote={(text, messageId) => {
													appendQuote(text, messageId);
													setDmOverlay(null);
												}}
											/>
										) : null}
									</div>
									{/* Docked session info column — the session's metadata as a
									 * workspace column beside the chat. It keeps its place while
									 * the panel is open as long as the row fits both, and folds
									 * to 0 (same spring as the panel) when it does not, so the
									 * card never changes seats. The wrapper stays in the row so
									 * opening and closing push/pull the chat column on one
									 * spring. */}
									{!focusMode && (
										<div
											className={`gui-session-info-seat${sessionInfoDockOpen ? "" : " gui-session-info-seat--closed"}`}
											inert={sessionInfoDockOpen ? undefined : true}
										>
											{sessionInfoDockPresence.mounted && sessionInfoDeferReady && (
												<SessionInfoCard {...sessionInfoCardProps} mode="dock" />
											)}
										</div>
									)}
								</div>
							</div>
						)}
						<div
							ref={composerHostRef}
							className={`gui-composer-host${dmOverlay ? " gui-composer-host--dm-hidden" : ""}`}
							data-mode={store ? "session" : "welcome"}
							inert={dmOverlay ? true : undefined}
						>
							<div
								ref={composerWrapRef}
								className={
									focusMode
										? "gui-composer-wrap gui-composer-wrap--bottom-anchor flex min-h-0 flex-col px-5 pb-3"
										: store
											? "gui-composer-wrap gui-composer-wrap--floating flex flex-col px-5 pb-1"
											: "gui-composer-wrap gui-composer-wrap--hero flex min-h-0 flex-1 flex-col justify-center"
								}
							>
								{/* Background helpers converge to top Agent Island, TailPresence popover,
								 * and right-side Activity pane rather than stacking above the composer. */}
								{/* Jump-back dock (TUI navigateTree parity, 2026-08-25):
								 * a floating card above the input — shows the target of the
								 * last 撤回 (non-destructive branchAt leaf move) with an
								 * explicit undo (jump back to the leaf we came from; the
								 * old tail stays on the tree as a sibling branch either
								 * way). Lives OUTSIDE the transcript so it never scrolls
								 * away; appears/disappears and expands with the shared
								 * Reveal motion (fade + collapse). */}
								<Reveal open={jumpBack !== null}>
									<div className="gui-revert-dock" role="region" aria-label={t("general.jumpedBack")}>
										{/* The disclosure is its own button; the two actions are
										 * siblings, never children. Nesting real buttons inside a
										 * role="button" row gave the dock two conflicting
										 * activation targets (click toggled the panel while the
										 * inner control was meant to run). */}
										<div className="gui-revert-dock-head">
											<button
												type="button"
												className="gui-revert-dock-toggle"
												aria-expanded={jumpDockOpen}
												onClick={() => setJumpDockOpen(v => !v)}
											>
												<Icon
													name="arrow-go-back"
													className="h-3.5 w-3.5 flex-shrink-0 text-[var(--color-warning)]"
												/>
												<span className="gui-revert-dock-title" title={jumpBack?.text}>
													{jumpBack
														? t("general.jumpedBack2") + (jumpBack.text ? `: ${jumpBack.text}` : "")
														: t("general.jumpedBack")}
												</span>
												<Icon
													name="arrow-down-s"
													className={`gui-revert-dock-chevron${jumpDockOpen ? " gui-revert-dock-chevron--open" : ""}`}
													aria-hidden="true"
												/>
											</button>
											<div className="gui-revert-dock-actions">
												<button
													type="button"
													className="gui-pane-action !w-auto px-1.5"
													title={t("general.undoJump")}
													disabled={!jumpBack?.fromLeafKey}
													onClick={() => {
														void undoJumpBack();
													}}
												>
													<Icon name="arrow-go-forward" className="h-3 w-3" />
												</button>
												<button
													type="button"
													className="gui-pane-action !w-auto px-1.5"
													title={t("settings.close")}
													onClick={() => {
														// #12: dismiss the dock but STAY at the reverted
														// position — the sibling branch stays on the tree,
														// reachable again via the breadcrumb or the row
														// buttons. The undo button above keeps its role.
														setJumpBack(null);
														setJumpDockOpen(false);
													}}
												>
													<Icon name="close" className="h-3 w-3" />
												</button>
											</div>
										</div>

										<Reveal open={jumpDockOpen}>
											<div className="gui-revert-dock-body">
												<div className="gui-revert-item">
													<span className="gui-revert-item-text" title={jumpBack?.text}>
														{jumpBack?.text ?? ""}
													</span>
												</div>
												<p className="gui-revert-hint">{t("general.jumpBackHint")}</p>
											</div>
										</Reveal>
									</div>
								</Reveal>
								{/* Session-level failure dock: a round the runtime gave up on, or one
								 *  that produced neither a reply nor an error. Docked above the composer
								 *  rather than in the message flow, and cleared by the next send. */}
								{!readOnly && (
									<SessionErrorDock
										entries={visibleEntries}
										working={snap?.working ?? false}
										verifyTranscript={verifyTranscript}
									/>
								)}
								{snap?.approvals.map((approval, index) => (
									<DockedApprovalCard
										key={approval.requestId}
										approval={approval}
										index={index}
										count={snap.approvals.length}
										onDecide={onDecideApproval}
										onAllowForSession={onAllowApprovalForSession}
										onAlwaysAllow={onAlwaysAllowApproval}
									/>
								))}
								{secretRequests.map((request, index) => (
									<DockedSecretCard
										key={request.requestId}
										request={request}
										index={index}
										count={secretRequests.length}
										onAnswer={answerSecret}
										onOpenVault={onOpenSettingsSection ? () => onOpenSettingsSection("secrets") : undefined}
										onSettled={requestId => {
											answeredSecretRequestsRef.current.delete(requestId);
											setSecretRequests(current => current.filter(item => item.requestId !== requestId));
										}}
									/>
								))}
								{connectorRequests.map(request => (
									<ConnectorRequestCard
										key={request.requestId}
										request={request}
										onAnswer={decision => answerConnector(request, decision)}
										onSettled={requestId => {
											answeredConnectorRequestsRef.current.delete(requestId);
											setConnectorRequests(current => current.filter(item => item.requestId !== requestId));
										}}
									/>
								))}
								{mailSendRequests.map(request => (
									<MailSendCard
										key={request.requestId}
										request={request}
										onAnswer={decision => answerMailSend(request, decision)}
										onSettled={requestId => {
											answeredMailSendRequestsRef.current.delete(requestId);
											setMailSendRequests(current => current.filter(item => item.requestId !== requestId));
										}}
									/>
								))}
								{mailConnectRequestsState.map(request => (
									<MailConnectCard
										key={request.requestId}
										request={request}
										onBeginOAuth={() => beginMailOAuth(request)}
										onPollOAuth={(flowId, req) => pollMailOAuth(flowId, req)}
										onCompleteOAuth={input => completeMailOAuth(request, input)}
										onConnectPassword={input => connectMailPassword(request, input)}
										onCancel={() => cancelMailConnect(request)}
										onSettled={requestId => {
											answeredMailConnectsRef.current.delete(requestId);
											setMailConnectRequestsState(current =>
												current.filter(item => item.requestId !== requestId),
											);
										}}
									/>
								))}
								{computerHandoffsState.map(request => (
									<ComputerHandoffCard
										key={request.requestId}
										request={request}
										onAnswer={decision => answerComputerHandoff(request, decision)}
										onSettled={requestId => {
											answeredComputerHandoffsRef.current.delete(requestId);
											setComputerHandoffsState(current =>
												current.filter(item => item.requestId !== requestId),
											);
										}}
									/>
								))}
								{oneTimeCodeRequests.map(request => (
									<OneTimeCodeCard
										key={request.requestId}
										request={request}
										onAnswer={answer => answerOneTimeCode(request.requestId, answer)}
										onSettled={requestId => {
											answeredOneTimeCodeRequestsRef.current.delete(requestId);
											setOneTimeCodeRequests(current =>
												current.filter(item => item.requestId !== requestId),
											);
										}}
									/>
								))}
								{browserHandoffsState.map(request => (
									<BrowserHandoffCard
										key={request.requestId}
										request={request}
										onTakeOver={() => takeOverBrowserHandoff(request)}
										onAnswer={decision => answerBrowserHandoff(request, decision)}
										onSettled={requestId => {
											answeredBrowserHandoffsRef.current.delete(requestId);
											takenOverTabsRef.current.delete(requestId);
											setBrowserHandoffsState(current =>
												current.filter(item => item.requestId !== requestId),
											);
										}}
									/>
								))}
								{credentialUseRequests.map(request => (
									<CredentialUseCard
										key={request.requestId}
										request={request}
										onAnswer={decision => answerCredentialUse(request.requestId, decision)}
										onSettled={requestId => {
											answeredCredentialUsesRef.current.delete(requestId);
											setCredentialUseRequests(current =>
												current.filter(item => item.requestId !== requestId),
											);
										}}
									/>
								))}
								{proxyApprovals.map(request => (
									<ProxyApprovalCard
										key={request.requestId}
										request={request}
										onAnswer={decision => {
											void answerProxyApproval(request.requestId, decision).catch(() => {});
										}}
									/>
								))}
								{mcpAuth && onMcpAuthAuthorize && onMcpAuthCancel && onMcpAuthDismiss && (
									<div className="gui-mcp-auth-wrap">
										<McpAuthCard
											request={mcpAuth}
											state={mcpAuth.state}
											error={mcpAuth.error}
											onAuthorize={onMcpAuthAuthorize}
											onCancel={onMcpAuthCancel}
											onDismiss={onMcpAuthDismiss}
										/>
									</div>
								)}
								{asks.length > 0 && onAskAnswer && (
									<div className="gui-ask-float" ref={askFloatRef}>
										{/* Every waiting question, oldest first. A folded card keeps
										 * its header visible (so a second one is never hidden) and
										 * expands in place to answer. */}
										{asks.map((pending, index) => (
											<DockedAskCard
												key={pending.requestId}
												ask={pending}
												index={index}
												count={asks.length}
												onAnswer={answer => onAskAnswer(pending.requestId, answer)}
											/>
										))}
									</div>
								)}
								{/* Layer-1 session-tree nav chrome: breadcrumb path + fork hint
								 * above the composer (root > … > leaf, click any segment to jump). */}
								{currentLeafKey !== null && !readOnly && (
									<SessionTreeNav
										segments={breadcrumb}
										activeLeafIsHistorical={leafChildren.length > 0}
										activeLeafLabel={labelOf({ id: effectiveLeaf ?? "" }, t("transcript.thisNode"))}
										onJump={id => {
											// /tree parity: 点击路径段 = 切换 leaf 到该节点
											// (旧尾部保留为 sibling branch),非仅滚动。
											switchToNode(id);
										}}
									/>
								)}
								{/* A DM room is a read-only two-bot timeline (#W229): no composer
								 * at all — talking to one of them goes through its own 1v1 lane
								 * (capsule segments / island faces). Prompting the room session
								 * from here used to send into the shared group session. */}
								{store ? (
									roomIsDirect ? null : readOnly ? (
										<div className="gui-readonly-bar" role="note">
											<Icon name="sparkling" className="h-3.5 w-3.5" />
											<span>{t("general.advisorTranscriptReadonly")}</span>
										</div>
									) : sessionComposerProps ? (
										<SlotComponentHost
											rpc={rpc}
											slot={COMPOSER_BAR_SLOT}
											composer={sessionComposerProps}
											fallback={
												renderComposer ? (
													renderComposer(sessionComposerProps)
												) : (
													<SessionComposer {...sessionComposerProps} />
												)
											}
											overlay
										/>
									) : null
								) : (
									<SlotComponentHost
										rpc={rpc}
										slot={COMPOSER_BAR_SLOT}
										composer={heroComposerProps}
										fallback={
											renderComposer ? (
												renderComposer(heroComposerProps)
											) : (
												<HeroComposer {...heroComposerProps} />
											)
										}
										overlay
									/>
								)}
							</div>
						</div>
					</div>
					{/* Right panel stays mounted so the width collapse animates;
					 * `open` folds it to a 0px sliver instead of unmounting. The
					 * mini window has no workspace chrome: no rail, no panel. */}
					{!mini && panelShellMounted && (
						<SlotComponentHost
							slot={PANEL_SHELL_SLOT}
							rpc={rpc}
							panelShell={{
								renderBotManagePane,
								botManageTabRequest,
								onJumpToSessionEntry: handleJumpToSessionEntry,
								onOpenFileInPanel: path => {
									void openFileInPanel(path, { pin: true });
								},
								renderComposer,
								renderMcpAppPanel,
								snap,
								rpc,
								cwd: store?.cwd ?? project ?? "",
								sessionTitle: sessionTitle ?? null,
								// A room's island opens the room's own settings: there is no
								// single agent identity to describe, and its facts are what a
								// person looks for while reading the shared timeline.
								// `undefined` says "not a room"; a value (null included) says
								// "a room, data may still be arriving". The panel needs the
								// distinction to avoid describing a shared timeline as one
								// agent while the room list loads.
								room: roomId ? room : undefined,
								selfBotId: dmViewerBotId,
								onRoomSaved: setRoom,
								onOpenBotChat: botId => void openBotChat(botId),
								bot: sessionBotId ? sessionBot : undefined,
								onBotSaved: setSessionBot,
								open: rightPanelOpen && !focusMode,
								openRequest: openFileReq,
								browserOpenRequest: openBrowserReq,
								// Takeover is an ownership handoff: the managed-browser side
								// refuses further agent commands on the tab. It must NOT stop
								// the turn — the agent continues and reads the refusal.
								onViewChange: setActiveView,
								panelTabs,
								onExpandPanel: onExpandRightPanel,
								// Only fold while it is actually open: a toggle would EXPAND a
								// folded panel, which is the opposite of what an empty tab set means.
								onCollapsePanel: () => {
									if (rightPanelOpen) onToggleRightPanel?.();
								},
								agentId: panelAgentId,
								onAgentSelect: selectAgent,
								onOpenSession,
								onNewSession: text => onSubmitNewSession(text),
								agentHost: host,
								extTabs,
								overviewEntries,
								overviewLoading: snap?.historyLoading === true,
								overviewError: store?.historyBlocked ?? false,
								onLoadOlderHistory: onLoadOlderStable,
								onJumpToEntry: entryId => requestJump({ entryId }),
								leafId: effectiveLeaf,
								activePathIds: onPathIds ?? undefined,
								pathEntries: pathEntriesOrNull,
								modeCatalog: modes,
								onOpenSettings,
								onAddProvider,
								planShowRequest,
								noteShowRequest,
								reviewRequest,
								onBranchTo: readOnly
									? undefined
									: id => {
											// Same question as the map and the transcript row: the
											// panel's re-answer moves the leaf exactly like 撤回.
											const quote = userMessageText(snap?.entries.find(entry => entry.id === id));
											void withdrawSettled(quote, async () => {
												const res = await branchTo(id, id);
												if (res?.editorText) setPendingEdit({ text: res.editorText, replace: true });
											});
										},
								onSwitchTo: readOnly
									? undefined
									: id => {
											setPendingEdit(null);
											void switchToNode(id, { backfillDraft: false });
										},
								onForkAt: readOnly
									? undefined
									: id => {
											const entry = snap?.entries.find(e => e.id === id);
											const isUser = entry?.type === "message" && entry.message.role === "user";
											void forkFromMessage(id, undefined, !isUser);
										},
							}}
						/>
					)}
					{/* Right-edge 44px icon rail: tool icons + panel fold toggle +
					 * extension rail.right slot. Sibling of the panel at the
					 * surface's right edge.
					 *
					 * Deliberately OUTSIDE the panelShellMounted latch below: that
					 * latch only arms once the panel has been open, so mounting the
					 * rail with it left a panel that started collapsed with NO way
					 * to reopen it — the rail is the reopen affordance, so it has
					 * to exist precisely when the panel does not. */}
					{!mini && (
						<RightRail
							lane={toolLaneOf(agentRole)}
							sessionId={store?.sessionId ?? null}
							cwd={store?.cwd ?? project ?? ""}
							rpc={rpc}
							openSurfaces={openSurfaces}
							rightPanelOpen={rightPanelOpen && !focusMode}
							terminalOpen={terminalOpen}
							onToggleTerminal={onToggleTerminal}
							extTabs={extTabs}
							onSelect={id => {
								// Same view while open → collapse (Chrome side-panel
								// semantics); otherwise select and expand.
								if (id === activeView && rightPanelOpen && !focusMode) {
									onToggleRightPanel?.();
									return;
								}
								setActiveView(id);
								if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
							}}
							onSelectNew={id => {
								// M1.12: middle-click / ⌘-click means "another one of
								// these" — a new instance, not a focus. The panel also
								// has to be showing for a second instance to be
								// reachable, so this expands rather than folds.
								if (id === "browser") openBrowserPanel(true);
								else panelTabs.open({ surface: id, label: tabLabelFor(id) }, { forceNew: true });
								if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
							}}
							onToggleRightPanel={onToggleRightPanel}
						/>
					)}
				</div>
				{btw.viewMode === "floating" && btwSessionId && !focusMode && (
					<BtwFloatingCard
						turns={btw.turns}
						asking={btw.asking}
						modelOverride={btw.modelOverride}
						modelOptions={btwModels}
						quote={btw.quote}
						onClearQuote={() => setBtwQuote(btwSessionId, null)}
						onModelChange={next => setBtwModelOverride(btwSessionId, next)}
						onAsk={question => {
							if (!rpc) return;
							return askBtwTurn(
								rpc,
								btwSessionId,
								question,
								t("transcript.btwUnavailableNoActive"),
								t("transcript.btwFailedCheckDaemon"),
							);
						}}
						onStop={() => stopBtwTurn(btwSessionId)}
						onBranch={async (question: string, replyText: string): Promise<boolean> => {
							if (!rpc) return true;
							try {
								const res = await rpc.request<{ ok?: boolean } | null>("session.btwBranch", {
									sessionId: btwSessionId,
									question,
									replyText,
								});
								// Promote = close the card; the new session appears
								// in the sidebar (session list refreshes via tree).
								if (res?.ok === true) closeBtw(btwSessionId);
							} catch {
								// daemon rejected (busy/guard) — keep the card open
							}
							return true;
						}}
						onDockToPanel={() => {
							dockBtwToPanel(btwSessionId);
							panelTabs.open({
								surface: "ext:panel.tab.side-question",
								label: t("transcript.sideQuestionPanelTitle"),
							});
							if (!rightPanelOpen || focusMode) onExpandRightPanel?.();
						}}
						onClose={() => closeBtw(btwSessionId)}
					/>
				)}
				{(maxCapsuleOpen || maxCapsulePresent) &&
					store &&
					!roomIsDirect &&
					!readOnly &&
					(() => {
						const activeTool = snap?.activeTools.size ? snap.activeTools.values().next().value : undefined;
						const maxStatusLabel = activeTool
							? activeTool.intent?.trim() || activeTool.toolName
							: agentIdentity.status.label;
						const maxStatusKind = snap?.approvals.length ? "waiting" : snap?.working ? "working" : "idle";
						const maxAvatar =
							showAvatars && !(agentRole.id === "bot" && !sessionFace) ? (
								<AgentAvatar
									key={sessionBot ? `${sessionBot.id}:${sessionBot.avatar ?? ""}` : store.sessionId}
									state={orb}
									pinnedMood={sessionBot?.defaultMood}
									size={20}
									signals={agentSignals}
									seed={
										sessionFace?.seed ??
										(agentRole.id === "bot" ? (sessionBotId ?? undefined) : store.sessionId)
									}
									preset={sessionFace?.preset}
									style={sessionFace?.style}
									tint={sessionBot?.color}
									ink={sessionFace?.faceColor}
									material={sessionFace?.material}
									photoSrc={sessionPhoto}
								/>
							) : undefined;
						const maxTranscriptNode = (
							<CodeHighlightProvider highlight={chatHighlight}>
								<Transcript
									key={`max-${store.sessionId}`}
									entries={visibleEntries}
									structureRev={snap?.structureRev}
									sessionKey={store.sessionId}
									branchEntries={snap?.entries ?? []}
									stream={null}
									streamDone={true}
									activeTools={snap?.activeTools ?? EMPTY_ACTIVE_TOOLS}
									working={snap?.working ?? false}
									roundDurations={snap?.roundDurations}
									thinkingLevel={resolvedThinkingLevel ?? undefined}
									host={host}
									onOpenBot={canMentionBots ? openMentionedBot : undefined}
									renderTranscriptNode={renderTranscriptNode}
									renderMcpApp={renderMcpApp}
									onOpenCompaction={openCompaction}
									openCompactionEntryId={openCompactionEntryId}
									defaultRoundFoldExpanded={defaultRoundFoldExpanded}
									toolCallSummary={toolCallSummary}
									stickyUserPrompt={false}
									disableReplyGuide
									smoothStreaming={displaySettings["display.smoothStreaming"] !== false}
									hideToolActivity={displaySettings["display.hideToolActivity"] === true}
									hideBotToolActivity={
										displaySettings["display.hideToolActivity.bot"] === undefined
											? undefined
											: displaySettings["display.hideToolActivity.bot"] === true
									}
									lane={toolLaneOf(agentRole)}
									botChat={toolLaneOf(agentRole) === "bot"}
									directRoom={roomIsDirect}
									serverReactions={toolLaneOf(agentRole) === "bot" ? serverReactions : undefined}
									onToggleReaction={toolLaneOf(agentRole) === "bot" ? handleToggleReaction : undefined}
									messageLayout={messageLayout}
									messageWidth={messageLayout === "bubble" ? bubbleWidth : flatWidth}
									showThinking={showThinking}
									showTokenUsage={displaySettings["display.showTokenUsage"] === true}
									collapseCompacted={displaySettings["display.collapseCompacted"] === true}
									liveActivityRows={activityRowsToNumber(displaySettings["display.liveActivityRows"])}
									taskCardStyle={displaySettings["display.taskCardStyle"] === "classic" ? "classic" : "swarm"}
									colorBlind={displaySettings.colorBlindMode === true}
									onQuote={(text, messageId) => appendQuote(text, messageId)}
									onRevert={(id, text) => void rewindFromUserMessage(id, text)}
									onEdit={(id, text) =>
										void withdrawSettled(text, () => jumpBackToMessage(id, text, { replace: true }))
									}
									onFork={(id, text, includeTarget) => void forkFromMessage(id, text, includeTarget)}
									onLoadOlder={onLoadOlderStable}
									loadingOlder={loadingOlder}
									historyBlocked={store.historyBlocked}
									onRetry={(id, _text) => void regenerateFromAssistant(id)}
									userGutter=""
									agentGutter=""
								/>
							</CodeHighlightProvider>
						);
						const renderMaxComposer = sessionComposerProps
							? (shellHeader: ReactNode) => (
									<SessionComposer
										{...sessionComposerProps}
										hideDecorations
										showPets
										shellHeader={shellHeader}
									/>
								)
							: undefined;
						return (
							<MaximizedSessionCapsule
								open={maxCapsuleOpen}
								onExited={() => setMaxCapsulePresent(false)}
								displayName={sessionBot?.name?.trim() || agentIdentity.displayName}
								statusLabel={maxStatusLabel}
								statusKind={maxStatusKind}
								working={snap?.working ?? false}
								pendingApprovals={snap?.approvals.length ?? 0}
								entries={snap?.entries ?? []}
								avatar={maxAvatar}
								transcriptNode={maxTranscriptNode}
								renderComposer={renderMaxComposer}
								onSend={text => sendAndCloseJump(text)}
								onStop={() => {
									void handleStop();
								}}
								onRestore={() => {
									const panel = document.querySelector<HTMLElement>(".gui-pane-right--maximized");
									if (panel) updatePanelMaximized(panel, false);
									else setPanelMaximized(false);
								}}
							/>
						);
					})()}
				{transcriptMenu && !focusMode && (
					<ContextMenu
						open
						x={transcriptMenu.x}
						y={transcriptMenu.y}
						quotePreview={transcriptMenu.selection || undefined}
						footerHint="Shift+右键：原生菜单"
						onClose={() => setTranscriptMenu(null)}
						items={
							transcriptMenu.selection
								? ([
										{
											label: "复制",
											icon: "file-copy",
											onSelect: () => {
												void navigator.clipboard?.writeText(transcriptMenu.selection).catch(() => {});
											},
										},
										{
											label: "引用到输入框",
											icon: "file-text",
											onSelect: () => appendQuote(transcriptMenu.selection),
										},
										{
											divider: true,
											label: "旁路追问选区",
											icon: "sparkling",
											hint: "/btw",
											onSelect: () => {
												if (btwSessionId) {
													openBtwFloating(btwSessionId, undefined, { text: transcriptMenu.selection });
												}
											},
										},
										{
											label: "基于选区规划",
											icon: "git-branch",
											hint: "/plan",
											onSelect: () => {
												window.dispatchEvent(
													new CustomEvent("musepi-gui-insert-text", {
														detail: {
															text: `/plan 基于以下内容制定计划：\n> ${transcriptMenu.selection.slice(0, 240)}\n`,
														},
													}),
												);
											},
										},
										{
											label: "沉淀为记忆",
											icon: "star-fill",
											onSelect: () => {
												window.dispatchEvent(
													new CustomEvent("musepi-gui-insert-text", {
														detail: {
															text: `请把下面这段经验沉淀到项目记忆里：\n> ${transcriptMenu.selection.slice(0, 320)}\n`,
														},
													}),
												);
											},
										},
										{
											divider: true,
											label: "压缩上下文",
											icon: "collapse-vertical",
											hint: "/compact",
											onSelect: () => runTranscriptSlash("/compact"),
										},
										{
											label: "引导设定目标",
											icon: "star",
											hint: "/guided-goal",
											onSelect: () => {
												window.dispatchEvent(
													new CustomEvent("musepi-gui-insert-text", { detail: { text: "/guided-goal " } }),
												);
											},
										},
									] satisfies ContextMenuItem[])
								: ([
										{
											label: "打开旁路提问",
											icon: "sparkling",
											hint: "/btw",
											onSelect: () => {
												if (btwSessionId) openBtwFloating(btwSessionId);
											},
										},
										{
											divider: true,
											label: "压缩上下文",
											icon: "collapse-vertical",
											hint: "/compact",
											onSelect: () => runTranscriptSlash("/compact"),
										},
										{
											label: "上下文用量",
											icon: "file-text",
											hint: "/context",
											onSelect: () => runTranscriptSlash("/context"),
										},
										{
											label: "引导设定目标",
											icon: "star",
											hint: "/guided-goal",
											onSelect: () => {
												window.dispatchEvent(
													new CustomEvent("musepi-gui-insert-text", { detail: { text: "/guided-goal " } }),
												);
											},
										},
									] satisfies ContextMenuItem[])
						}
					/>
				)}
				{/* Terminal dock: the shell stays MOUNTED so open/close animates
				 * (height 0 ↔ dockHeight). The TerminalPanel inside mounts on the
				 * first dock open and then persists across session switches —
				 * folding the dock hides it without killing the pties, so a
				 * switch-and-return finds the same terminals with scrollback
				 * intact. */}
				<div
					ref={terminalDockRef}
					className={`gui-terminal-dock relative flex flex-shrink-0 flex-col overflow-hidden${
						terminalOpen ? " gui-terminal-dock--open" : ""
					}${terminalPlacement === "right" ? " gui-terminal-dock--right" : ""}`}
					style={{
						height: terminalPlacement === "right" ? (terminalOpen ? "100%" : 0) : terminalOpen ? dockHeight : 0,
						...(terminalPlacement === "right" ? { width: terminalOpen ? rightWidth : 0 } : {}),
					}}
				>
					{/* Dock grips: both seams mount the shared pill on the dock's own
					 * edge band, and `.gui-terminal-dock--resizing` (set by the
					 * drags above) drives its drag state. A folded dock hides both
					 * handles, so the seam never needs a border to advertise it. */}
					<div
						className="gui-dock-handle"
						{...dockResizeDrag}
						style={{ touchAction: "none" }}
						role="separator"
						aria-orientation="horizontal"
						aria-label={t("settings.resizeTerminalDock")}
						tabIndex={0}
						onKeyDown={event => {
							const direction = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
							if (direction === 0) return;
							event.preventDefault();
							nudgeDockHeight(direction, event.shiftKey);
						}}
					>
						<SplitterGrip orientation="horizontal" />
					</div>
					{terminalPlacement === "right" && (
						<div
							className="gui-terminal-right-handle"
							{...rightDockResizeDrag}
							style={{ touchAction: "none" }}
							role="separator"
							aria-orientation="vertical"
							aria-label={t("settings.resizeTerminalDock")}
							tabIndex={0}
							onKeyDown={event => {
								const direction = event.key === "ArrowLeft" ? 1 : event.key === "ArrowRight" ? -1 : 0;
								if (direction === 0) return;
								event.preventDefault();
								nudgeDockRightWidth(direction, event.shiftKey);
							}}
						>
							<SplitterGrip />
						</div>
					)}
					{terminalPanelMounted && (
						<TerminalPanel
							rpc={rpc}
							cwd={store?.cwd ?? project ?? ""}
							defaultLabel={sessionBot?.name?.trim() || undefined}
							sessionId={store?.sessionId}
							onAllClosed={onCloseTerminal}
						/>
					)}
				</div>
			</div>
			{/* 保存为图片 export dialog (always mounted — DialogFrame drives its
			 * own enter/exit animation via `open`). */}
			<SaveImageDialog
				open={saveImageText !== null}
				text={saveImageText ?? ""}
				onClose={() => setSaveImageText(null)}
			/>
			{/* Turn trace: the round's steps on one time axis. The transcript derives
			 * it and hands it up; the shell lives here because DialogFrame is a
			 * desktop component and the shared layer must not reach for it. */}
			<DialogFrame
				open={turnTraceState !== null}
				onClose={() => setTurnTraceState(null)}
				label={t("transcript.traceTitle")}
				className="gui-dialog--turn-trace"
			>
				{turnTraceState !== null && (
					<div className="gui-turn-trace-body">
						<LiveTurnTracePanel
							state={turnTraceState}
							entries={snap?.entries ?? []}
							activeTools={snap?.activeTools ?? EMPTY_ACTIVE_TOOLS}
							working={snap?.working === true}
							streaming={snap?.streaming === true}
							onClose={() => setTurnTraceState(null)}
						/>
					</div>
				)}
			</DialogFrame>
			<SessionArtifactPreviewDialog rpc={rpc} request={artifactPreview} onClose={() => setArtifactPreview(null)} />
		</main>
	);
}

/** Host-owned session surface contract injected through the keyed main slot (conversation key). */
export type ChatViewProps = Parameters<typeof ChatView>[0];
