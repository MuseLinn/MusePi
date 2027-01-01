import {
	archiveSession as writeArchivedSession,
	ensureLiquidGlass,
	ExpectedDisconnects,
	getLocaleSnapshot,
	isSessionArchived,
	type ResolvedPluginTheme,
	resolveToolRenderer,
	RpcClient,
	setLocale,
	setPluginThemes,
	setPromptSuggestion,
	type StreamEvent,
	subscribeLocale,
	t,
	type ThemeLoadError,
	ThemeWallpaperLayer,
	toolCallTitle,
	type TranslationKey,
	UI_BLOCK_ANSWER_EVENT,
	unarchiveSession,
} from "@musepi/client-core";
import { ActionToastStack } from "@musepi/client-core/src/components/ActionToast";
import type { AskAnswer, AskRequest } from "@musepi/client-core/src/components/AskCard";
import type { McpAuthRequest } from "@musepi/client-core/src/components/McpAuthCard";
import { laneOfHeader, showsCompactionMarks } from "@musepi/client-core/src/components/shell/session-lane";
import {
	computeSplitDropZone,
	type SplitDropCenterMode,
	SplitDropOverlay,
} from "@musepi/client-core/src/components/shell/SplitDropOverlay";
import {
	type ActionToastInput,
	dismissActionToastSource,
	dismissSessionCompletionToast,
	pushActionToast,
} from "@musepi/client-core/src/lib/action-toast";
import { peekAgentRoleSeed, seedAgentRole } from "@musepi/client-core/src/lib/agent-role";
import { agentSignalsFromSnapshot, type AgentSignalSource } from "@musepi/client-core/src/lib/agent-signals";
import { applyAgentEvent } from "@musepi/client-core/src/lib/agent-transcripts";
import { applyAppearancePrefs } from "@musepi/client-core/src/lib/appearance";
import { isPhotoAvatar, useBotPhotos } from "@musepi/client-core/src/lib/bot-photo";
import { tintFromText } from "@musepi/client-core/src/lib/bot-tints";
import { writeBrowserSettingsTab } from "@musepi/client-core/src/lib/browser-preferences";
import type { CompanionSessionCard, CompanionState } from "@musepi/client-core/src/lib/companion";
import {
	activeCompanionArt,
	aggregateCompanionMood,
	aggregateCompanionState,
	companionBotFor,
	type CompanionBotIdentity,
	companionCapsuleStyle,
	companionEnabled,
	companionMoodOfState,
	companionPlacementShowsDesktop,
	companionScale,
	companionStateFromPresence,
	companionStateFromSignals,
	effectiveCompanionPlacement,
} from "@musepi/client-core/src/lib/companion";
import { companionDecor } from "@musepi/client-core/src/lib/companion-decor";
import {
	dispatchPetChanged,
	dispatchPetInteraction,
	PET_ACTIVITY_EVENT,
	PET_CHANGED_EVENT,
} from "@musepi/client-core/src/lib/companion-events";
import { applyCompanionPalette, resolvedAccent } from "@musepi/client-core/src/lib/companion-palette";
import { migrateBotBetweenNodes } from "@musepi/client-core/src/lib/connection/bot-migrate";
import {
	compareVersionSkew,
	verifyEnvironmentIdentity,
} from "@musepi/client-core/src/lib/connection/environment-identity";
import {
	evaluateConnectedEnvironment,
	evaluateWslProbeOutcome,
	isTargetPortCollidingWithLocal,
	verifyWslDistroGuid,
} from "@musepi/client-core/src/lib/connection/environment-switch";
import {
	resolveSessionOwnerRpc,
	shouldRefreshSecondaryHostOnEvent,
} from "@musepi/client-core/src/lib/connection/multi-host-routing";
import {
	buildCachedHostSessionsFromTree,
	buildSecondaryHostSections,
	type CachedHostSession,
	findCachedSessionInMultiHostIndex,
	findProjectBinding,
	hostIconName,
	loadMultiHostIndex,
	loadProjectHostSetups,
	loadSessionHostMap,
	type MultiHostIndex,
	type ProjectHostSetup,
	type ProjectLocationBinding,
	pruneMultiHostIndex,
	resolveVerifiedHostId,
	saveMultiHostIndex,
	saveProjectBindings,
	saveProjectHostSetups,
	saveSessionHostMap,
	type SessionHostMap,
	setSessionHost,
	upsertHostSnapshot,
	upsertProjectBinding,
} from "@musepi/client-core/src/lib/connection/multi-host-sidebar";
import { NodeConnectionPool, type NodeRpcLike } from "@musepi/client-core/src/lib/connection/node-pool";
import {
	applyTargetStatus,
	dockerTransportOf,
	ensureManagedForwardedTarget,
	managedStartBlocker,
	type ManagedTargetStatus,
	pruneTargetStatuses,
	remoteDaemonPort,
	shellBridge,
} from "@musepi/client-core/src/lib/connection/remote-lifecycle";
import {
	bootTargetFor,
	dropTarget,
	loadChosenTargetId,
	loadStoredTargets,
	loadTargets,
	loadTargetStatuses,
	saveChosenTargetId,
	saveTargetStatuses,
	settledStatuses,
	statusesAfterTargetEdit,
	storeTarget,
	targetMatchesEndpoint,
	type TargetStatusMap,
} from "@musepi/client-core/src/lib/connection/target-store";
import {
	type ConnectionTarget,
	createTarget,
	daemonPortOf,
	isLoopbackUrl,
	LOCAL_TARGET_ID,
	localTargetUrl,
	scrubTokenFromText,
	stripToken,
	suggestForwardedPort,
	withReplacedPort,
} from "@musepi/client-core/src/lib/connection/targets";
import { useHostCatalog } from "@musepi/client-core/src/lib/connection/use-host-catalog";
import { defaultWslRunner } from "@musepi/client-core/src/lib/connection/wsl";
import { resolveWorkspacePathForTarget } from "@musepi/client-core/src/lib/connection/wsl-paths";
import { onDaemonEvent } from "@musepi/client-core/src/lib/daemon-events-hub";
import {
	daemonMethodProbeParams,
	isMissingDaemonExtensionError,
	isMissingDaemonMethodError,
	REQUIRED_DAEMON_EXTENSIONS,
	REQUIRED_DAEMON_METHODS,
	shouldRestartDaemon,
	shouldRestartForMissingExtensions,
	shouldRestartForMissingMethods,
} from "@musepi/client-core/src/lib/daemon-version";
import { deepLinkRegistry, subscribeDeepLink } from "@musepi/client-core/src/lib/deep-link/registry";
import { invalidateGitStatuses } from "@musepi/client-core/src/lib/git-status-cache";
import {
	SIDEBAR_WIDTH_DEFAULT_PX,
	SIDEBAR_WIDTH_MAX_PX,
	SIDEBAR_WIDTH_MIN_PX,
} from "@musepi/client-core/src/lib/layout-metrics";
import {
	DEFERRED_DESKTOP_CSS_ID,
	DEFERRED_DESKTOP_CSS_PATH,
	ensureLazyStylesheet,
	preloadLazyStylesheet,
} from "@musepi/client-core/src/lib/lazy-css";
import { setLocalAgentsCacheScope } from "@musepi/client-core/src/lib/local-agents-store";
import { watchManagedBrowserBridge } from "@musepi/client-core/src/lib/managed-browser-bridge";
import {
	findNotificationHistoryBySource,
	listNotificationHistory,
	removeNotificationHistoryBySource,
	subscribeNotificationHistory,
} from "@musepi/client-core/src/lib/notification-history";
import {
	openNotificationSession,
	subscribeNewChatRequest,
	subscribeNotificationChatRequest,
	subscribeNotificationInboxRequest,
	subscribeNotificationSessionRequest,
} from "@musepi/client-core/src/lib/notification-nav";
import { mcpAuthRequests } from "@musepi/client-core/src/lib/notification-requests";
import {
	dispatchNotification,
	dispatchScheduledRun,
	documentUnfocused,
	notifyWhileFocused,
	setViewedNotifySession,
} from "@musepi/client-core/src/lib/notify";
import {
	SETTINGS_TOUR_EVENT,
	showOnboardingSpotlight,
	showOnboardingTour,
} from "@musepi/client-core/src/lib/onboarding";
import { openFileInPanel } from "@musepi/client-core/src/lib/open-file-panel";
import {
	installPanelMaximizeController,
	pinMaximizedForClip,
	releaseMaximizedClipPin,
} from "@musepi/client-core/src/lib/panel-maximize";
import type { PanelShellProps } from "@musepi/client-core/src/lib/panel-shell";
import { PromptProvider, useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { buildCandidateUrls, buildWsUrl, newHostId, type RemoteHost } from "@musepi/client-core/src/lib/remote-hosts";
import { scheduledRunNote } from "@musepi/client-core/src/lib/scheduled-note";
import { captureSelectionContext, captureSelectionText } from "@musepi/client-core/src/lib/selection-capture";
import { createSendCorrelation, guiClientId, sendRequestIdentity } from "@musepi/client-core/src/lib/send-identity";
import { buildSessionMarkdown, markdownFileName } from "@musepi/client-core/src/lib/session-markdown";
import {
	clearRoundDurations,
	clearUnviewedCompletions,
	type CompanionBubbleKind,
	dispatchCompanionActivity,
	GuiSessionStore,
} from "@musepi/client-core/src/lib/session-store";
import {
	adjacentTabId,
	type ChatReadingWidth,
	clearPreviewTab,
	closeOtherTabIds,
	closeTabAndActivateNeighbour,
	closeTabsToRight,
	hasSidebarSessionDrag,
	loadPinnedTabIds,
	loadPreviewTabId,
	loadTabIds,
	openPreviewTab,
	orderTabsWithPinned,
	pinPreviewTab,
	readChatReadingWidth,
	readSidebarSessionDragData,
	removeTabId,
	reorderTabIds,
	savePinnedTabIds,
	savePreviewTabId,
	saveTabIds,
	SessionTabsWorkbenchContext,
	setActiveSidebarSessionDrag,
	type SidebarSessionDragPayload,
	type TabSplitDragPayload,
	toggleChatReadingWidth,
	togglePinTabId,
	useSessionTabsEnabled,
	writeChatReadingWidth,
} from "@musepi/client-core/src/lib/session-tabs";
import { sfxFor } from "@musepi/client-core/src/lib/sfx";
import {
	applySideSessionEvent,
	getSideSessionStore,
	subscribeSideSessionStoreRegistry,
} from "@musepi/client-core/src/lib/side-session-stores";
import {
	closePane,
	collectLeafPanes,
	countLeafPanes,
	createSinglePane,
	findLeafPane,
	isSelfSplitBlocked,
	movePaneToEdge,
	moveSessionToPane,
	resetRatio,
	setSplitRatio,
	type SplitDirection,
	type SplitDropZone,
	type SplitEdge,
	type SplitNode,
	splitPane,
	swapPanes,
} from "@musepi/client-core/src/lib/split-tree";
import { detectClientSurface } from "@musepi/client-core/src/lib/surface";
import {
	AGENT_INFO_SURFACE,
	readHiddenSurfaces,
	readSurfaceOrder,
	sessionAgentTabDescriptor,
	surfaceById,
} from "@musepi/client-core/src/lib/surfaces/registry";
import { isDockOpen, setDockOpen, toggleDockOpen } from "@musepi/client-core/src/lib/terminal-dock-state";
import { usePanelTabs } from "@musepi/client-core/src/lib/use-panel-tabs";
import { usePointerDrag } from "@musepi/client-core/src/lib/use-pointer-drag";
import {
	animateSurfaceClip,
	cancelSurfaceClip,
	morphSurfaceBack,
	morphSurfaceFrom,
	withViewTransition,
} from "@musepi/client-core/src/lib/view-transition";
import {
	createProject,
	directoriesEqual,
	listProjects,
	listSessionDirectories,
	updateProject,
	visibleSidebarProjects,
	type WorkspaceMutationResult,
} from "@musepi/client-core/src/lib/workspace-projects";
import {
	createChatQuoteContext,
	createFileQuoteContext,
	withClientSurfaceContext,
} from "@musepi/client-core/src/messages/display-context";
import { BotLaneLanding } from "@musepi/client-ui-agents/src/client/BotLaneLanding";
import { BotManagePane } from "@musepi/client-ui-agents/src/client/BotManagePane";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { avatarPresetId } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import type { CreationMessage } from "@musepi/client-ui-composer/src/composer/CreationModeRow";
import {
	DICTATE_NO_SURFACE_ERROR,
	dispatchDictateToggle,
	subscribeDictationSnapshots,
} from "@musepi/client-ui-composer/src/composer/dictation-surface";
import { ImportSessionsSetup } from "@musepi/client-ui-composer/src/composer/ImportSessionsSetup";
import type { SessionMemoryMode } from "@musepi/client-ui-composer/src/composer/MemoryModePicker";
import { OnboardingOverlay } from "@musepi/client-ui-composer/src/composer/OnboardingOverlay";
import { OnboardingSpotlight } from "@musepi/client-ui-composer/src/composer/OnboardingSpotlight";
import type { ReminderRow } from "@musepi/client-ui-composer/src/composer/RemindersPanel";
import { SplashCurtain } from "@musepi/client-ui-composer/src/composer/SplashCurtain";
import type { ThinkingLevel } from "@musepi/client-ui-composer/src/composer/ThinkingSelector";
import { uploadAttachmentFiles } from "@musepi/client-ui-composer/src/composer/use-attachments";
import {
	commitWelcomeLaunch,
	restoreWelcomeLaunch,
	stageWelcomeLaunch,
} from "@musepi/client-ui-composer/src/composer/welcome-draft-store";
import { ConnectDialog } from "@musepi/client-ui-connection/src/client/ConnectDialog";
import { ConnectionGate } from "@musepi/client-ui-connection/src/client/ConnectionGate";
import { InstanceButton } from "@musepi/client-ui-connection/src/client/InstanceButton";
import { InstanceManagerDialog } from "@musepi/client-ui-connection/src/client/InstanceManagerDialog";
import { PairConfirmDialog } from "@musepi/client-ui-connection/src/client/PairConfirmDialog";

const RemoteAccessDialog = lazy(() =>
	import("@musepi/client-ui-connection/src/client/RemoteAccessDialog").then(m => ({
		default: m.RemoteAccessDialog,
	})),
);

import type { SlotMultiHostContract, SlotRemoteHostEntry } from "@musepi/client-core/src/lib/slot-host-engine";
import { GettingStartedCapsule } from "@musepi/client-ui-conversation/src/client/GettingStartedCapsule";
import {
	applyGettingStartedSeeds,
	completionStreak,
	GETTING_STARTED_ARRIVED_EVENT,
	GETTING_STARTED_CHANGED_EVENT,
	GETTING_STARTED_OPEN_EVENT,
	GETTING_STARTED_SHOW_EVENT,
	GETTING_STARTED_STEPS,
	type GettingStartedState,
	type GettingStartedStepId,
	pendingGettingStartedCount,
	readGettingStarted,
	writeGettingStarted,
} from "@musepi/client-ui-conversation/src/client/GettingStartedPanel";
import { useSessionInfoCardVisibility } from "@musepi/client-ui-conversation/src/client/session-info-card";
import { SideSessionView } from "@musepi/client-ui-conversation/src/client/SideSessionView";
import { SplitPaneContainer } from "@musepi/client-ui-conversation/src/client/SplitPaneContainer";
import { AnnouncementOverlay } from "@musepi/client-ui-layout/src/client/AnnouncementOverlay";
import {
	AppRail,
	RailCommunityLinks,
	type RailItem,
	UserAccountButton,
} from "@musepi/client-ui-layout/src/client/AppRail";
import { ChatBootPlaceholder } from "@musepi/client-ui-layout/src/client/ChatBootPlaceholder";
import { ErrorBoundary, RegionBoundary } from "@musepi/client-ui-layout/src/client/ErrorBoundary";
import { GlobalPauseOverlay } from "@musepi/client-ui-layout/src/client/GlobalPauseOverlay";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
import { LocalAgentUpdateToast } from "@musepi/client-ui-layout/src/client/LocalAgentUpdateToast";
import {
	DEFAULT_PROJECT_LOCATION,
	ProjectDialog,
	type ProjectDialogTarget,
	type ProjectLocationChoice,
} from "@musepi/client-ui-layout/src/client/ProjectDialog";
import { RailUpdateButton } from "@musepi/client-ui-layout/src/client/RailUpdateButton";
import { RemoteAccessDisclaimerDialog } from "@musepi/client-ui-layout/src/client/RemoteAccessDisclaimerDialog";
import { RightRail } from "@musepi/client-ui-layout/src/client/RightRail";
import {
	type LocationGuideHost,
	SetProjectLocationDialog,
} from "@musepi/client-ui-layout/src/client/SetProjectLocationDialog";
import {
	type BootPhase,
	StartupSplash,
	useBootStatus,
	useSplashDismiss,
} from "@musepi/client-ui-layout/src/client/StartupSplash";
import { UpdateDialog } from "@musepi/client-ui-layout/src/client/UpdateDialog";
import { DialogFrame, eventMatches, Icon } from "@musepi/client-ui-primitives";
import { MenuPopup } from "@musepi/client-ui-primitives/client";
import { SplitterGrip } from "@musepi/client-ui-primitives/src/client/SplitterGrip";
import { THINKING_LEVELS } from "@musepi/client-ui-settings-form";
import { ShortcutsDialog } from "@musepi/client-ui-settings-shortcuts/ShortcutsDialog";
import type { SessionListNode } from "@musepi/client-ui-sidebar/src/client/SessionList";
import type { SessionRetitleResult } from "@musepi/client-ui-sidebar/src/client/SessionSidebar";
import {
	PINNED_SESSIONS_CHANGED_EVENT,
	PINNED_SESSIONS_KEY,
	readPinnedSessionIds,
	SessionSidebar,
} from "@musepi/client-ui-sidebar/src/client/SessionSidebar";
import type { SessionTabRow } from "@musepi/client-ui-sidebar/src/client/SessionTabsStrip";
import { SidebarToggleButton } from "@musepi/client-ui-sidebar/src/client/SidebarToggleButton";
import {
	applyScrollbarSkin,
	readScrollbarStyle,
	SCROLLBAR_SKINS_CHANGED_EVENT,
	SCROLLBAR_STYLE_CHANGED_EVENT,
} from "@musepi/client-ui-theme/skins";
import type { ExtensionDestination } from "@musepi/pi-coding-agent/extensibility/destinations";
import {
	type AgentEvent,
	type MessageDisplayContext,
	readForkBoundaryData,
	type SessionEntry,
	type SessionPresence,
	type SttModelStatusResponse,
	type SubagentProgressPayload,
	type WorkspaceProject,
} from "@musepi/pi-wire";
// Icon DATA, not components: `MorphIcon` consumes an `IconNode` (or a raw `d`
// string), while `lucide-react` exports components it cannot read — passing one
// threw during the first render and took the whole shell down.
import {
	CalendarClock,
	House as HouseNode,
	HousePlus,
	Info as InfoIconData,
	Layers,
	Layers2,
	LayoutDashboard,
	LayoutPanelTop,
	ListTodo,
	Pause as PauseIconData,
	Play as PlayIconData,
	Sparkles,
	Star,
} from "lucide";
import { MorphIcon } from "morphicons/react";
import type { CSSProperties, DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import {
	lazy,
	Suspense,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useReducer,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { createPortal, flushSync } from "react-dom";
// Loaded for its host-table registration: compiled input-card artifacts bind
// to `window.MusePiHostModules.composer`.
import { Composer, COMPOSER_INSERT_SESSION_REF_EVENT } from "./components/Composer";
import { WebGatewayAuthGate } from "./components/WebGatewayAuthGate";
import { type CuaAvatarCapture, type CuaHolderEntry, CuaIndicatorAvatarCapture } from "./cua-indicator-avatars";
import { createAppOpenBridge } from "./lib/app-install";
import {
	ACTIVE_SESSION_KEY,
	clearPersistedActiveSession,
	driveBootRestore,
	initialDestinationForPersistedLane,
	readPersistedActiveLane,
	writePersistedLaneRole,
} from "./lib/boot-restore";
import { destinationSettled, splashSettledFor, useBootUiGate } from "./lib/boot-ui-ready";
import {
	botFirstRunVisible,
	confirmedDeletedLaneSessions,
	destinationForSelectedSession,
	EMPTY_SCENES,
	hasPublishedSessionMeta,
	type InterfaceScenes,
	isDirectRoomSessionRole,
	isLaneRoleId,
	laneNameOf,
	laneOpenLeavesLane,
	recordInterfaceScene,
	resolveLandingScene,
	selectedSessionLaneKind,
	selectionLaneSync,
	tabEligibleForRole,
} from "./lib/bot-lane-open";
import { hasComputerGlowActivity } from "./lib/computer-glow";
import { type BootOutcome, runBootAttempt } from "./lib/connection/boot-attempt";
import { projectDaemonChoice } from "./lib/connection/project-instance";
import { observeCronRuns, readCronSeenAt, saveCronSeenAt } from "./lib/cron-notify";
import { cuaAvatarSignature, cuaPhotoFingerprint } from "./lib/cua-avatar";
import {
	copyToClipboard,
	listOpenInApps,
	openExternalUrl,
	openMiniChat,
	openWith,
	projectName,
	shellPlatform,
} from "./lib/electron";
import { escapeStopsTurn } from "./lib/escape-stop";
import { applyGlass, applyGlassMaterial, applyGlassTint, readGlassTint } from "./lib/glass";
import { syncLidSleepToShell } from "./lib/lid-sleep-sync";
import { applyMotionPreference, readMotionPreference } from "./lib/motion-pref";
import {
	canGoBack as canGoBackInHistory,
	canGoForward as canGoForwardInHistory,
	createNavHistory,
	goBack as goBackInHistory,
	goForward as goForwardInHistory,
	type NavPlace,
	pushNavPlace,
} from "./lib/nav-history";
import { registerPendingAsk, unregisterPendingAsk } from "./lib/notification-asks";
import { railDestinationsFrom, type RailItemDecoration } from "./lib/rail-destinations";
import {
	contributedPanelActive,
	contributedSidebarPanels,
	PEEK_CLOSED,
	peekReducer,
	railPeekEligible,
	resolveSidebarPanel,
} from "./lib/rail-peek";
import { grantRemoteAccessConsent, hasRemoteAccessConsent } from "./lib/remote-access-consent";
import { RetainedSessionStores } from "./lib/retained-session-stores";
import { readRightPanelSessionCollapsed, writeRightPanelCollapsed } from "./lib/right-panel-state";
import { cleanupAction, cleanupCandidates, cleanupDays, cleanupEnabled, runCleanupOnce } from "./lib/session-cleanup";
import {
	isConnectionNotReadyError,
	type SessionOpenMode,
	type SessionOpenOutcome,
	SessionOpenScheduler,
} from "./lib/session-reopen";
import { splitSettingsTarget } from "./lib/settings-nav";
import { computeSettingsShellState, settingsOpenAction } from "./lib/settings-shell";
import { committedContributedDestination, settingsReturnDestination } from "./lib/shell-swap";
import { sidebarDrawerThreshold } from "./lib/sidebar-drawer";
import { dockedPane, sidebarPanelPresent } from "./lib/sidebar-surface";
import {
	BROWSER_HOST_SLOT,
	hostReactBindings,
	hostReactDOMBindings,
	hostReactDOMClientBindings,
	MAIN_ARTIFACTS_KEY,
	MAIN_BOARD_KEY,
	MAIN_CAPABILITY_KEY,
	MAIN_CONVERSATION_KEY,
	MAIN_NOTIFICATIONS_KEY,
	MAIN_PRBOARD_KEY,
	MAIN_SCHEDULED_KEY,
	MAIN_SLOT,
	PANEL_SHELL_SLOT,
	PANEL_TAB_SLOT_PREFIX,
	prefetchExtensionRegistry,
	preloadSlotModules,
	selectSidebarPanelComponent,
	SETTINGS_SHELL_SLOT,
	SHELL_OVERLAY_SLOT,
	SIDEBAR_PANEL_SLOT_PREFIX,
	SlotComponentHost,
	SlotComponentMount,
	useExtensionDestinations,
	useExtensionNav,
	useExtensionScrollbarSkins,
	useSlotClaimed,
	useSlotComponents,
	useSlotComponentsByPrefix,
} from "./lib/slot-host";
import { startTeamActivityWatcher } from "./lib/team-notifications";
import { syncUpdateChannel } from "./lib/update-channel";
import { useMotionExtensions } from "./lib/use-motion-extensions";
import { initVisualEffects, syncAgentAuraFromSnapshot, triggerSensoryFeedback } from "./lib/visual-effects";
import {
	bindGatewayLocalTarget,
	clearHashToken,
	isWebHostedDocument,
	logoutWebGateway,
	probeWebGateway,
	resolveGatewayActiveTargetId,
	type WebGatewayProbeResult,
} from "./lib/web-gateway";
import { friendlyGatewayRpcError, isGatewayAuthLoss } from "./lib/web-gateway-session";
import { WELCOME_MODES_FALLBACK } from "./lib/welcome-modes";
import { BotLaneFirstRun } from "./plugins/bot-lane/BotLaneFirstRun";
import { faceOf } from "./plugins/bot-lane/panel";
const CommandPalette = lazy(() =>
	import("./plugins/settings-shell/CommandPalette").then(m => ({ default: m.CommandPalette })),
);

/** Cold-boot landing preference: `"home"` (default) opens straight onto the
 *  Empty Home / New Chat canvas without blocking on heavy transcript hydration;
 *  `"restore"` opts back into reopening the last active session. */
export const STARTUP_MODE_KEY = "musepi-gui-startup-mode";
export const STARTUP_MODE_CHANGED_EVENT = "musepi-gui-startup-mode-changed";
export type StartupMode = "home" | "restore";

/** Read the persisted cold-boot landing mode (`"home"` default, `"restore"` opt-in). */
export function readStartupMode(storage?: Pick<Storage, "getItem"> | null): StartupMode {
	const store = storage === undefined ? safeLocalStorage() : storage;
	if (!store) return "home";
	try {
		return store.getItem(STARTUP_MODE_KEY) === "restore" ? "restore" : "home";
	} catch {
		return "home";
	}
}

/** Persist the cold-boot landing mode and notify listeners in this window. */
export function writeStartupMode(mode: StartupMode, storage?: Pick<Storage, "setItem"> | null): void {
	const store = storage === undefined ? safeLocalStorage() : storage;
	if (store) {
		try {
			store.setItem(STARTUP_MODE_KEY, mode);
		} catch {
			// storage unavailable
		}
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(STARTUP_MODE_CHANGED_EVENT, { detail: mode }));
	}
}

/** Whether a cold boot should auto-restore the last active session. Deep links
 *  and mini-chat windows own their own session target and never auto-restore. */
export function shouldAutoRestoreOnBoot(
	storage: Pick<Storage, "getItem"> | null | undefined,
	options?: { isMini?: boolean; hasDeepLinkSession?: boolean },
): boolean {
	if (options?.isMini || options?.hasDeepLinkSession) return false;
	if (readStartupMode(storage) !== "restore") return false;
	try {
		return Boolean(storage?.getItem(ACTIVE_SESSION_KEY));
	} catch {
		return false;
	}
}

(window as unknown as { MusePiReact: unknown }).MusePiReact = hostReactBindings;
(window as unknown as { MusePiReactDOM: unknown }).MusePiReactDOM = hostReactDOMBindings;
(window as unknown as { MusePiReactDOMClient: unknown }).MusePiReactDOMClient = hostReactDOMClientBindings;

const STARTUP_SHELL =
	typeof window === "undefined"
		? undefined
		: (
				window as unknown as {
					electronAPI?: { startupPerf?: boolean; startupMark?(phase: string): void; daemonPort?: number | null };
				}
			).electronAPI;
const DEFAULT_PORT = STARTUP_SHELL?.daemonPort ?? 8300;
const DEFAULT_URL = `ws://127.0.0.1:${DEFAULT_PORT}`;

/**
 * Where this launch starts, as one pure function over the stored facts.
 *
 * The row decides, not the raw slot: a row keeps its token out of its own
 * `url` (the secret rides the connection URL only), so booting from `boot.url`
 * dropped the token and a `--remote-token` instance failed with 401 on the next
 * launch. `buildWsUrl` restores it. A local kind means the local daemon — using
 * the stored endpoint there would re-dial the forwarded row `bootTargetFor`
 * just refused, which is the opposite of its fallback.
 */
export function initialBootUrl(input: {
	storedUrl: string | null;
	targets: readonly ConnectionTarget[];
	chosenId: string | null;
	statuses: TargetStatusMap;
	defaultUrl: string;
	/** Desktop shells keep the local daemon anchored as `shellRpc` (Phase 2) so a stale WSL `chosenId` never replaces the shell on restart. */
	preferLocalShell?: boolean;
}): string {
	if (!input.storedUrl) return input.defaultUrl;
	if (input.preferLocalShell && input.targets.some(target => target.kind === "local")) {
		return input.defaultUrl;
	}
	const boot = bootTargetFor(input.targets, input.chosenId, input.statuses);
	if (boot.kind === "local") return input.defaultUrl;
	return buildWsUrl({ id: boot.id, label: boot.label, url: boot.url, token: boot.token });
}

/** Read once: a `useState` initializer still runs on every render, and
 *  re-reading storage there would cost a parse per paint. */
const INITIAL_URL = (() => {
	try {
		return initialBootUrl({
			storedUrl: localStorage.getItem("musepi-gui-url"),
			targets: loadTargets(DEFAULT_PORT),
			chosenId: loadChosenTargetId(),
			statuses: loadTargetStatuses(),
			defaultUrl: DEFAULT_URL,
			preferLocalShell: isElectron(),
		});
	} catch {
		return DEFAULT_URL;
	}
})();

function safeLocalStorage(): Storage | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		return null;
	}
}

const DESKTOP_THEME_PREF_VEIL_MODES = new Set(["auto", "subtle", "strong"]);
const DESKTOP_THEME_PREF_ACCENTS = new Set(["theme", "brand", "mono", "ocean", "jade", "custom"]);
const DESKTOP_THEME_PREF_HEX_RE = /^#[0-9a-f]{6}$/i;

function readDesktopThemePreferenceSnapshot(): Record<string, unknown> | null {
	const store = safeLocalStorage();
	if (!store) return null;
	const snapshot: Record<string, unknown> = {};
	try {
		const unifiedMode = store.getItem("musepi.theme.ui-unified-mode.v1");
		if (unifiedMode === "1" || unifiedMode === "0") snapshot.unifiedMode = unifiedMode === "1";
		const unifiedThemeId = store.getItem("musepi.theme.ui-unified.v1")?.trim();
		if (unifiedThemeId) snapshot.unifiedThemeId = unifiedThemeId;
		const lightThemeId = store.getItem("musepi.theme.ui-light.v1")?.trim();
		if (lightThemeId) snapshot.lightThemeId = lightThemeId;
		const darkThemeId = store.getItem("musepi.theme.ui-dark.v1")?.trim();
		if (darkThemeId) snapshot.darkThemeId = darkThemeId;
		const strongContrast = store.getItem("musepi.theme.strong-contrast.v1");
		if (strongContrast === "1" || strongContrast === "0") snapshot.strongContrast = strongContrast === "1";
		const wallpapersEnabled = store.getItem("musepi.theme.wallpapers.v1");
		if (wallpapersEnabled === "1" || wallpapersEnabled === "0") {
			snapshot.wallpapersEnabled = wallpapersEnabled === "1";
		}
		const veilMode = store.getItem("musepi.theme.wallpaper-veil.v1");
		if (veilMode && DESKTOP_THEME_PREF_VEIL_MODES.has(veilMode)) snapshot.wallpaperVeilMode = veilMode;
		const accent = store.getItem("musepi.theme.accent.v1");
		if (accent && DESKTOP_THEME_PREF_ACCENTS.has(accent)) snapshot.accent = accent;
		const customAccent = store.getItem("musepi.theme.accent-custom.v1")?.trim();
		if (customAccent && DESKTOP_THEME_PREF_HEX_RE.test(customAccent)) {
			snapshot.customAccent = customAccent.toLowerCase();
		}
	} catch {
		return null;
	}
	return Object.keys(snapshot).length > 0 ? snapshot : null;
}

/**
 * The lane role of the persisted active session, seeded before the first
 * shell paint so a restored bot/group chat resolves as the lane from frame
 * one (interface chrome, transcript lane and header) instead of waiting for
 * `session.list` and the extension registry to answer.
 */
const INITIAL_PERSISTED_LANE = readPersistedActiveLane(safeLocalStorage());
if (INITIAL_PERSISTED_LANE) seedAgentRole(INITIAL_PERSISTED_LANE.sessionId, INITIAL_PERSISTED_LANE.role);

/** Renderer-side startup marks, sent over the opt-in preload IPC bridge. */
function markStartup(phase: string): void {
	if (STARTUP_SHELL?.startupPerf !== true) return;
	STARTUP_SHELL.startupMark?.(`${phase} +${Math.round(performance.now())}ms`);
}

/** Transient RPC-error banner: how long a failure stays visible before
 *  auto-dismissing. Reconnect and the next successful session op clear it
 *  sooner. Long enough to read, short enough that a stale failure never
 *  sticks — the daemon usually recovers without a reconnect (the old
 *  behavior left the red bar until a full reload). */
const ERROR_BANNER_MS = 8_000;

/** RPC failure → banner text. "Unknown session" is the common stale-tree
 *  case (a deleted/unresumable row) — the raw message is just a UUID, so
 *  surface a plain hint instead of id noise. */
const fmtError = (op: string, err: unknown): string => {
	const msg = err instanceof Error ? err.message : String(err);
	if (/Unknown session/.test(msg)) return `${op}: ${t("settings.sessionUnavailable")}`;
	return `${op}: ${friendlyGatewayRpcError(msg)}`;
};

/** Electron shell environment (has electronAPI daemon bridge). */
function isElectron(): boolean {
	return typeof window !== "undefined" && "electronAPI" in window;
}

/** Discover a running daemon's port (Electron shell only). */
async function probeDaemonPort(): Promise<number | null> {
	if (!isElectron()) return null;
	try {
		const { electronAPI } = window as unknown as {
			electronAPI: { probeDaemonPort(): Promise<number | null> };
		};
		const port = await electronAPI.probeDaemonPort();
		return typeof port === "number" && port > 0 ? port : null;
	} catch {
		return null;
	}
}

/** Per-boot loopback daemon token from the shell (ws.token). */
async function probeDaemonToken(): Promise<string | null> {
	if (!isElectron()) return null;
	try {
		const { electronAPI } = window as unknown as {
			electronAPI: { probeDaemonToken?(): Promise<string | null> };
		};
		const token = await electronAPI.probeDaemonToken?.();
		return typeof token === "string" && token.length > 0 ? token : null;
	} catch {
		return null;
	}
}

function withWsToken(url: string, token: string): string {
	const parsed = new URL(url);
	if (parsed.searchParams.has("token")) return url;
	parsed.searchParams.set("token", token);
	return parsed.toString();
}

/**
 * Attach the local daemon token when this endpoint is the shell's own
 * loopback daemon. SSH / WSL / Docker rows keep their own tokens, and a
 * URL that already carries `?token=` is left alone.
 */
async function withLocalDaemonToken(url: string): Promise<string> {
	if (!isElectron() || !isLoopbackUrl(url)) return url;
	try {
		if (new URL(url).searchParams.has("token")) return url;
	} catch {
		return url;
	}
	const port = daemonPortOf(url, DEFAULT_PORT);
	const probed = await probeDaemonPort();
	if (probed !== null && probed !== port) return url;
	const token = await probeDaemonToken();
	return token ? withWsToken(url, token) : url;
}

async function withLocalDaemonAuth(targetUrls: string | readonly string[]): Promise<string | readonly string[]> {
	if (typeof targetUrls === "string") return withLocalDaemonToken(targetUrls);
	return Promise.all(targetUrls.map(url => withLocalDaemonToken(url)));
}

/** Is anything listening on this loopback port? Asked before a WebSocket
 *  handshake, whose timeout otherwise lands on the boot path when the daemon is
 *  not running yet. Unknown shapes answer `true` so the caller keeps trying. */
async function daemonPortOpen(port: number): Promise<boolean> {
	if (!isElectron()) return true;
	try {
		const { electronAPI } = window as unknown as {
			electronAPI: { daemonPortOpen?(p: number): Promise<boolean> };
		};
		return (await electronAPI.daemonPortOpen?.(port)) ?? true;
	} catch {
		return true;
	}
}

/** Launch `musepi serve --port` from the Electron shell. */
async function startDaemonViaShell(port: number): Promise<number> {
	const { electronAPI } = window as unknown as {
		electronAPI: { startDaemon(port: number): Promise<number> };
	};
	return await electronAPI.startDaemon(port);
}

/** Split a modelRoles value (`provider/id:level`) into the bare selector +
 * thinking level. "off"/known-level suffixes parse; no suffix → level null.
 * Returns undefined when the value is absent. */
function splitRoleValue(value: string | undefined): { model: string; level: string | null } | undefined {
	if (!value) return undefined;
	const colon = value.lastIndexOf(":");
	const suffix = colon > 0 ? value.slice(colon + 1) : "";
	if (suffix === "off" || (THINKING_LEVELS as readonly string[]).includes(suffix)) {
		return { model: value.slice(0, colon), level: suffix };
	}
	return { model: value, level: null };
}

/** session.list row fields the GUI tracks per session (metadata for the
 *  archive/sidebar + real-time working/unread status for reminders). */
interface SessionMetaRow {
	cwd?: string;
	model?: string;
	paused?: boolean;
	/** Live session with a running agent turn (kimi 进行中 parity). */
	working?: boolean;
	/** Session currently held by the daemon (subscribed or streaming). */
	live?: boolean;
	messageCount?: number;
	title?: string;
	timestamp?: string;
	/** Last-activity time. */
	updatedAt?: string;
	/** Lifecycle status from the session file tail (TUI session-list parity):
	 *  complete | interrupted | aborted | error | pending. Powers the
	 *  sidebar's colored status square so unfinished history is visible. */
	status?: "complete" | "interrupted" | "aborted" | "error" | "pending" | "unknown";
	/** 会话预设 id（work/chat/creator/design…）— 侧栏悬浮卡的预设行；
	 *  undefined = 未设预设（守护进程该字段为 null 的历史会话）。 */
	agentPreset?: string;
	/** 子代理数（session.list agentCount,不含 advisor）。 */
	agentCount?: number;
	/** Auxiliary sessions stay in session.list for navigation and inspection,
	 *  but do not appear in ambient pet, welcome or tray projections. */
	subagent?: boolean;
	advisor?: boolean;
	/** The lane row the daemon publishes (`session.list.agentRole`): `bot`
	 *  rows carry the bot's own name here. It is the one place the GUI can read
	 *  a bot chat's name without a `bot.list` round trip, so the header tab and
	 *  the title never fall back to 未命名会话 for a named bot. `dm` marks a
	 *  group-lane row whose room is a two-bot direct message (hidden from the
	 *  bot-lane tab strip, W447). */
	agentRole?: { id: string; name?: string; ownerId?: string; dm?: boolean };
	/** Structured presence from `session.list` / `session.presence`. */
	presence?: SessionPresence;
	/** Host-owned read state: the daemon compares completed turns, so the
	 *  marker survives restarts and is identical on every client. */
	read?: { unread?: boolean; failed?: boolean; manualUnread?: boolean };
}

function samePresence(a?: SessionPresence, b?: SessionPresence): boolean {
	if (!a || !b) return a === b;
	return (
		a.phase === b.phase &&
		a.working === b.working &&
		a.live === b.live &&
		a.paused === b.paused &&
		a.activeTool === b.activeTool &&
		a.pendingApprovals === b.pendingApprovals &&
		a.pendingQuestions === b.pendingQuestions &&
		a.updatedAt === b.updatedAt
	);
}

/** A row's lane, compared by value: a rename changes the bot's `name`, and the
 *  poll must treat that as news so tabs and titles follow it. */
function sameAgentRole(a?: SessionMetaRow["agentRole"], b?: SessionMetaRow["agentRole"]): boolean {
	if (!a || !b) return a === b;
	return a.id === b.id && a.name === b.name && a.ownerId === b.ownerId && a.dm === b.dm;
}

/** Poll-row equality at field granularity: every field the poll lane writes
 *  must match (missing payload fields fall back to the old row's value, the
 *  same merge the updater applies). Untouched fields (status/model) are not
 *  compared — the full refresh owns them. */
function pollRowEquals(old: SessionMetaRow, r: SessionMetaRow & { id: string }): boolean {
	return (
		old.working === (r.working === true) &&
		old.live === (r.live === true) &&
		old.messageCount === (r.messageCount ?? 0) &&
		old.paused === (r.paused === true) &&
		old.title === (r.title ?? old.title) &&
		old.timestamp === (r.timestamp ?? old.timestamp) &&
		old.updatedAt === (r.updatedAt ?? old.updatedAt) &&
		old.cwd === (r.cwd ?? old.cwd) &&
		old.agentPreset === (r.agentPreset ?? old.agentPreset) &&
		old.agentCount === (r.agentCount ?? 0) &&
		old.subagent === (r.subagent === true) &&
		old.advisor === (r.advisor === true) &&
		sameAgentRole(old.agentRole, r.agentRole ?? old.agentRole) &&
		samePresence(old.presence, r.presence)
	);
}

/** Collect every session id in a session tree (drift check for the poll:
 *  the sidebar tree must show exactly the sessions session.list knows). */
function collectTreeIds(nodes: SessionListNode[], out: Set<string>): void {
	for (const n of nodes) {
		out.add(n.entry.id);
		if (n.children.length > 0) collectTreeIds(n.children, out);
	}
}

/**
 * Stamp a freshly generated title onto one session tree row. The sidebar row,
 * its tab and the reminders all read the tree label / session metadata, so
 * applying the response locally is what makes AI rename visible when it
 * returns instead of on the next list poll. Every untouched subtree keeps its
 * identity, so memoized rows do not re-render. The 60-char cut and ellipsis
 * match `session.tree`'s own label rule, so the reconcile refresh does not
 * visibly re-trim the row.
 */
export function applyRetitledSessionLabel(
	nodes: SessionListNode[],
	sessionId: string,
	sessionTitle: string,
): SessionListNode[] {
	const label = sessionTitle.length > 60 ? `${sessionTitle.slice(0, 60)}…` : sessionTitle;
	const relabel = (list: SessionListNode[]): SessionListNode[] => {
		let changed = false;
		const next = list.map(node => {
			if (node.entry.id === sessionId) {
				if (node.entry.label === label) return node;
				changed = true;
				return { ...node, entry: { ...node.entry, label } };
			}
			const children = relabel(node.children);
			if (children === node.children) return node;
			changed = true;
			return { ...node, children };
		});
		return changed ? next : list;
	};
	return relabel(nodes);
}

/**
 * Map a failed `session.retitle` request onto the reason the row menu toasts.
 * The daemon reports its own rename failures as data; only transport and
 * version mismatches reach this classifier, and each one has a different
 * remedy: a dead socket needs a reconnect, an old daemon needs a restart (it
 * predates the method and answers "Unknown method"), and a late model pass
 * needs a retry.
 */
export function retitleFailureReason(error: unknown): SessionRetitleResult["reason"] {
	const message = error instanceof Error ? error.message : String(error);
	if (/unknown method/i.test(message)) return "unsupported";
	if (/request timeout/i.test(message)) return "timeout";
	if (isConnectionNotReadyError(error)) return "offline";
	return "failed";
}

/** Shared chrome for a surface-replacing view (board / scheduled / agents):
 *  the blur transition wrapper + the fixed chat-column + surface shell, with
 *  the view's page injected as children. The `<ChatView>` "chatSurface" is NOT
 *  routed through here (it already owns the chat-column); use this only for
 *  page views that replace the chat surface. */
function ChatSurfaceShell({ leave, children }: { leave?: boolean; children: ReactNode }) {
	return (
		<div className={leave ? "gui-view-leave" : "gui-view-enter"}>
			<div className="gui-chat-col relative flex min-w-0 flex-1 flex-col">
				{/* Identical two-layer geometry to ChatView: window gutter on the
				 * surface + card gutter on the floating card. Page destinations
				 * must not look 8px wider or cast a different shadow (see
				 * `.gui-page-card` in gui-chat.css). */}
				{/* Window band over the gutter above the card (main-view parity):
				 * ChatView's strip does the same inside `.gui-pane-center`, and a
				 * page destination has no chat header to inherit one from — without
				 * this the strip above the card was dead. It must be a SIBLING of
				 * the surface: a band inside it would turn the card draggable. */}
				<div className="gui-drag-strip" aria-hidden />
				<div className="gui-chat-surface flex min-h-0 flex-1 flex-col">
					<div className="gui-page-card flex min-h-0 flex-1 flex-col">
						<RegionBoundary scope="page">{children}</RegionBoundary>
					</div>
				</div>
			</div>
		</div>
	);
}

/** Normalize `session.resume` (`{ snapshot }`) to the `{ initial }` shape
 *  `useSideSessionStore` reads, so side split panes hydrate immediately from
 *  history/live snapshots without falling through or stalling on `"加载会话..."`. */
export function wrapSideSessionRpc(rpc: RpcClient): RpcClient {
	return new Proxy(rpc, {
		get(target, prop, receiver) {
			if (prop === "request") {
				return async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
					const result = await target.request<unknown>(method, params);
					if (
						method === "session.resume" &&
						result &&
						typeof result === "object" &&
						!("initial" in result) &&
						"snapshot" in result
					) {
						const record = result as Record<string, unknown>;
						return { ...record, initial: record.snapshot } as T;
					}
					return result as T;
				};
			}
			const value = Reflect.get(target, prop, receiver);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** Placement of a split leaf in the layout tree: top-row panes float their
 *  borderless breadcrumb header in the top titlebar band above their rounded
 *  cards, while vertically stacked lower panes render an identical borderless
 *  header strip between the upper and lower cards. */
export interface SplitLeafPlacement {
	readonly topRow: boolean;
	readonly topLeft: boolean;
	readonly topRight: boolean;
}

export interface SplitLeafPlacement {
	readonly topRow: boolean;
	readonly topLeft: boolean;
	readonly topRight: boolean;
	readonly bottomRow?: boolean;
	readonly bottomLeft?: boolean;
}

export function computeSplitLeafPlacements(root: SplitNode): Map<string, SplitLeafPlacement> {
	const map = new Map<string, SplitLeafPlacement>();
	const walk = (node: SplitNode, topRow: boolean, bottomRow: boolean, leftEdge: boolean, rightEdge: boolean): void => {
		if (node.kind === "leaf") {
			map.set(node.id, {
				topRow,
				topLeft: topRow && leftEdge,
				topRight: topRow && rightEdge,
				bottomRow,
				bottomLeft: bottomRow && leftEdge,
			});
			return;
		}
		if (node.direction === "row") {
			walk(node.first, topRow, bottomRow, leftEdge, false);
			walk(node.second, topRow, bottomRow, false, rightEdge);
		} else {
			walk(node.first, topRow, false, leftEdge, rightEdge);
			walk(node.second, false, bottomRow, leftEdge, rightEdge);
		}
	};
	walk(root, true, true, true, true);
	return map;
}

/** Active chat stage bounds inside `.gui-workbench-panes`, strictly excluding
 *  `.gui-pane-right--inner` and `.gui-right-rail` so split drop-zone magnets
 *  never extend over or obscure the Right Panel. */
export interface ScopedStageRect {
	readonly viewport: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
	readonly relative: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
}

export function computeScopedChatStageRect(host: HTMLElement): ScopedStageRect {
	const hostRect = host.getBoundingClientRect();
	const stageEl =
		host.querySelector<HTMLElement>(".gui-scenes") ?? host.querySelector<HTMLElement>(".gui-chat-column");
	if (stageEl) {
		const r = stageEl.getBoundingClientRect();
		if (r.width > 0 && r.height > 0) {
			return {
				viewport: { left: r.left, top: r.top, width: r.width, height: r.height },
				relative: {
					left: Math.max(0, r.left - hostRect.left),
					top: Math.max(0, r.top - hostRect.top),
					width: Math.min(r.width, Math.max(0, hostRect.right - r.left)),
					height: Math.min(r.height, Math.max(0, hostRect.bottom - r.top)),
				},
			};
		}
	}
	let rightLimit = hostRect.right;
	for (const el of host.querySelectorAll<HTMLElement>(
		".gui-pane-right--inner:not(.gui-pane-right--inner--closed), .gui-right-rail",
	)) {
		const r = el.getBoundingClientRect();
		if (r.width > 0 && r.left > hostRect.left) {
			rightLimit = Math.min(rightLimit, r.left);
		}
	}
	const width = Math.max(0, rightLimit - hostRect.left);
	return {
		viewport: { left: hostRect.left, top: hostRect.top, width, height: hostRect.height },
		relative: { left: 0, top: 0, width, height: hostRect.height },
	};
}

/** Borderless AGY-style external split-pane header rendered OUTSIDE each pane's
 *  rounded card (in the top titlebar band for top-row panes, or directly above
 *  lower stacked cards). Per-session actions reveal only on the focused pane
 *  or on hover / `:focus-visible`. */
export function WorkbenchSplitPaneHeader({
	paneId,
	sessionId,
	projectLabel,
	title,
	avatar,
	focused,
	working = false,
	topRow = false,
	topLeft = false,
	topRight = false,
	canSplit = true,
	paused = false,
	onTogglePause,
	sessionInfoOpen = false,
	onToggleSessionInfo,
	onOpenInIde,
	onNavigateProjectHome,
	onRenameSession,
	onOpenInMain,
	onSplitRight,
	onSplitDown,
	onSwap,
	onClose,
	onDragSplitMove,
	onDragSplitEnd,
}: {
	readonly paneId?: string;
	readonly sessionId?: string | null;
	readonly projectLabel?: string | null;
	readonly title: string;
	readonly avatar?: ReactNode;
	readonly focused: boolean;
	readonly working?: boolean;
	readonly topRow?: boolean;
	readonly topLeft?: boolean;
	readonly topRight?: boolean;
	readonly canSplit?: boolean;
	readonly paused?: boolean;
	readonly onTogglePause?: () => void;
	readonly sessionInfoOpen?: boolean;
	readonly onToggleSessionInfo?: () => void;
	readonly onOpenInIde?: () => void;
	readonly onNavigateProjectHome?: () => void;
	readonly onRenameSession?: (nextTitle: string) => void;
	readonly onOpenInMain?: () => void;
	readonly onSplitRight: () => void;
	readonly onSplitDown: () => void;
	readonly onSwap?: () => void;
	readonly onClose: () => void;
	readonly onDragSplitMove?: (payload: {
		tabId: string;
		label: string;
		projectLabel?: string | null;
		clientX: number;
		clientY: number;
	}) => void;
	readonly onDragSplitEnd?: (payload: {
		tabId: string;
		label: string;
		clientX: number;
		clientY: number;
		cancelled: boolean;
	}) => void;
}): ReactNode {
	const [menuOpen, setMenuOpen] = useState(false);
	const [editingTitle, setEditingTitle] = useState(false);
	const [draftTitle, setDraftTitle] = useState("");
	const cancelRenameRef = useRef(false);
	const renameInputRef = useRef<HTMLInputElement | null>(null);
	const overflowBtnRef = useRef<HTMLButtonElement | null>(null);
	const didDragRef = useRef(false);
	const dragCleanupRef = useRef<(() => void) | null>(null);

	useEffect(() => {
		setEditingTitle(false);
	}, [sessionId]);
	useEffect(() => {
		if (!editingTitle) return;
		const input = renameInputRef.current;
		if (!input) return;
		input.focus();
		input.select();
	}, [editingTitle]);
	useEffect(() => () => dragCleanupRef.current?.(), []);

	const beginInlineRename = (): void => {
		if (!onRenameSession) return;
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
		if (onRenameSession && trimmed && trimmed !== title) {
			onRenameSession(trimmed);
		}
	};
	const cancelInlineRename = (): void => {
		cancelRenameRef.current = true;
		setEditingTitle(false);
	};

	const beginHeaderDrag = (e: ReactPointerEvent<HTMLDivElement>): void => {
		if (e.button !== 0 || editingTitle || !sessionId || !onDragSplitMove || !onDragSplitEnd) return;
		if (e.target instanceof HTMLElement && e.target.closest(".gui-split-pane-actions, input, textarea")) return;
		const startX = e.clientX;
		const startY = e.clientY;
		let active = false;
		didDragRef.current = false;
		dragCleanupRef.current?.();
		const finish = (clientX: number, clientY: number, cancelled: boolean): void => {
			cleanup();
			if (active) {
				onDragSplitEnd({ tabId: sessionId, label: title, clientX, clientY, cancelled });
			}
		};
		const onMove = (ev: PointerEvent): void => {
			if (!active) {
				if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
				active = true;
				didDragRef.current = true;
			}
			onDragSplitMove({
				tabId: sessionId,
				label: title,
				projectLabel,
				clientX: ev.clientX,
				clientY: ev.clientY,
			});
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

	const placementClass = topRow ? " gui-split-pane-header--top-row" : " gui-split-pane-header--stacked";
	const edgeClasses = `${topLeft ? " gui-split-pane-header--top-left" : ""}${topRight ? " gui-split-pane-header--top-right" : ""}`;
	return (
		<div
			className={`gui-split-pane-header${focused ? " gui-split-pane-header--focused" : ""}${placementClass}${edgeClasses}`}
			data-split-pane-header={paneId ?? undefined}
			data-split-pane-drag-bar="true"
			data-split-pane-placement={topRow ? "top-row" : "stacked"}
			data-focused={focused ? "true" : undefined}
			data-working={working ? "true" : undefined}
			onPointerDown={beginHeaderDrag}
			onClickCapture={event => {
				if (!didDragRef.current) return;
				didDragRef.current = false;
				event.preventDefault();
				event.stopPropagation();
			}}
		>
			<div
				className="gui-split-pane-identity"
				data-session-drag-header={sessionId ?? undefined}
				data-gui-window-drag="off"
			>
				<span className="gui-split-pane-indicator" aria-hidden="true" />
				{avatar ? (
					<span className="gui-split-pane-avatar" aria-hidden="true">
						{avatar}
					</span>
				) : null}
				{projectLabel ? (
					<>
						<button
							type="button"
							className="gui-breadcrumb-project"
							data-breadcrumb-project="true"
							title={t("sessions.backToProjectHome", { project: projectLabel })}
							aria-label={t("sessions.backToProjectHome", { project: projectLabel })}
							onClick={e => {
								e.stopPropagation();
								onNavigateProjectHome?.();
							}}
						>
							{projectLabel}
						</button>
						<span className="gui-breadcrumb-sep" aria-hidden="true">
							/
						</span>
					</>
				) : null}
				{editingTitle ? (
					<input
						ref={renameInputRef}
						type="text"
						className="gui-breadcrumb-title-input"
						data-breadcrumb-rename-input="true"
						aria-label={t("sessions.renameInputLabel")}
						value={draftTitle}
						onClick={e => e.stopPropagation()}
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
				) : onRenameSession ? (
					<button
						type="button"
						className="gui-split-pane-title gui-breadcrumb-title"
						data-breadcrumb-title="true"
						dir="auto"
						title={`${title} · ${t("sessions.clickToRename")}`}
						aria-label={t("sessions.clickToRename")}
						onClick={e => {
							e.stopPropagation();
							beginInlineRename();
						}}
					>
						{title}
					</button>
				) : (
					<span className="gui-split-pane-title" dir="auto" title={title}>
						{title}
					</span>
				)}
			</div>
			{topRow ? <div className="gui-split-pane-drag-fill" data-gui-window-drag="band" aria-hidden="true" /> : null}
			<div
				className="gui-split-pane-actions"
				data-split-pane-actions="true"
				data-session-controls="true"
				data-gui-window-drag="off"
				data-open={menuOpen ? "true" : undefined}
			>
				{onToggleSessionInfo ? (
					<button
						type="button"
						data-split-pane-session-info="true"
						className={`gui-split-pane-btn${sessionInfoOpen ? " gui-split-pane-btn--active" : ""}`}
						title={sessionInfoOpen ? t("general.sessionInfoHide") : t("general.sessionInfoShow")}
						aria-label={sessionInfoOpen ? t("general.sessionInfoHide") : t("general.sessionInfoShow")}
						aria-pressed={sessionInfoOpen}
						onClick={e => {
							e.stopPropagation();
							onToggleSessionInfo();
						}}
					>
						<MorphIcon
							icon={InfoIconData}
							size={13}
							spring="snappy"
							reducedMotion="user"
							className="h-3.5 w-3.5"
						/>
					</button>
				) : null}
				{onOpenInIde ? (
					<button
						type="button"
						data-split-pane-open-ide="true"
						className="gui-split-pane-btn"
						title={t("sessions.openInIde")}
						aria-label={t("sessions.openInIde")}
						onClick={e => {
							e.stopPropagation();
							onOpenInIde();
						}}
					>
						<Icon name="code" className="h-3.5 w-3.5" />
					</button>
				) : null}
				{onTogglePause ? (
					<button
						type="button"
						data-split-pane-pause="true"
						className={`gui-split-pane-btn${paused ? " gui-split-pane-btn--active" : ""}`}
						title={paused ? t("sessions.resumeSession") : t("sessions.pauseSession")}
						aria-label={paused ? t("sessions.resumeSession") : t("sessions.pauseSession")}
						aria-pressed={paused}
						onClick={e => {
							e.stopPropagation();
							onTogglePause();
						}}
					>
						<MorphIcon
							icon={paused ? PlayIconData : PauseIconData}
							size={13}
							spring="snappy"
							reducedMotion="user"
							className="h-3.5 w-3.5"
						/>
					</button>
				) : null}
				<button
					type="button"
					ref={overflowBtnRef}
					data-split-pane-overflow="true"
					className="gui-split-pane-btn"
					title={t("tools.more")}
					aria-label={t("tools.more")}
					aria-haspopup="menu"
					aria-expanded={menuOpen}
					onClick={e => {
						e.stopPropagation();
						setMenuOpen(v => !v);
					}}
				>
					<Icon name="more-2" className="h-3.5 w-3.5" />
				</button>
				<MenuPopup
					open={menuOpen}
					className="gui-split-pane-menu"
					portal
					anchor={overflowBtnRef.current}
					align="right"
					onOpenChange={setMenuOpen}
				>
					{onOpenInMain ? (
						<button
							type="button"
							role="menuitem"
							className="gui-view-opt"
							onClick={e => {
								e.stopPropagation();
								setMenuOpen(false);
								onOpenInMain();
							}}
						>
							<Icon name="arrow-right" className="h-3.5 w-3.5" />
							<span>{t("sessions.openInMainPane")}</span>
						</button>
					) : null}
					{onRenameSession ? (
						<button
							type="button"
							role="menuitem"
							className="gui-view-opt"
							onClick={e => {
								e.stopPropagation();
								setMenuOpen(false);
								beginInlineRename();
							}}
						>
							<Icon name="pencil" className="h-3.5 w-3.5" />
							<span>{t("settings.renameSession")}</span>
						</button>
					) : null}
					<button
						type="button"
						role="menuitem"
						className="gui-view-opt"
						disabled={!canSplit}
						onClick={e => {
							e.stopPropagation();
							setMenuOpen(false);
							onSplitRight();
						}}
					>
						<Icon name="layout-right" className="h-3.5 w-3.5" />
						<span>{t("sessions.splitRight")}</span>
					</button>
					<button
						type="button"
						role="menuitem"
						className="gui-view-opt"
						disabled={!canSplit}
						onClick={e => {
							e.stopPropagation();
							setMenuOpen(false);
							onSplitDown();
						}}
					>
						<Icon name="layout-column" className="h-3.5 w-3.5" />
						<span>{t("sessions.splitDown")}</span>
					</button>
					{onSwap ? (
						<button
							type="button"
							role="menuitem"
							className="gui-view-opt"
							onClick={e => {
								e.stopPropagation();
								setMenuOpen(false);
								onSwap();
							}}
						>
							<Icon name="arrow-left-right" className="h-3.5 w-3.5" />
							<span>{t("sessions.swapPanes")}</span>
						</button>
					) : null}
				</MenuPopup>
				<button
					type="button"
					className="gui-split-pane-btn gui-split-pane-btn--close"
					title={t("sessions.closePane")}
					aria-label={t("sessions.closePane")}
					onClick={e => {
						e.stopPropagation();
						onClose();
					}}
				>
					<Icon name="close" className="h-3.5 w-3.5" />
				</button>
			</div>
		</div>
	);
}

/** Stable DOM slot that adopts a cached portal container without unmounting its
 *  React subtree when a pane moves between single-pane, split, and swapped layouts. */
function SplitPaneSlot({ host }: { readonly host: HTMLDivElement | null }): ReactNode {
	const attach = useCallback(
		(slot: HTMLDivElement | null) => {
			if (!slot || !host) return;
			if (host.parentElement !== slot) {
				slot.appendChild(host);
			}
		},
		[host],
	);
	return <div ref={attach} className="gui-split-pane-slot flex min-h-0 min-w-0 flex-1 flex-col" />;
}

/** Independent desktop right dock (ContextPanel + RightRail) mounted OUTSIDE
 *  `SplitPaneContainer` while split view is active, following the focused pane's
 *  session so the right panel is never trapped inside a single split pane. */
function WorkbenchRightDock({
	rpc,
	focusedSessionId,
	primaryStore,
	sessionTitle,
	cwd,
	rightPanelOpen,
	terminalOpen,
	onToggleRightPanel,
	onExpandRightPanel,
	onToggleTerminal,
	onOpenSession,
	onNewSession,
	onOpenSettings,
	onAddProvider,
	renderBotManagePane,
	renderComposer,
	modes,
	panelSelectRequest,
}: {
	readonly rpc: RpcClient | null;
	readonly focusedSessionId: string | null;
	readonly primaryStore: GuiSessionStore | null;
	readonly sessionTitle: string | null;
	readonly cwd: string;
	readonly rightPanelOpen: boolean;
	readonly terminalOpen: boolean;
	readonly onToggleRightPanel: () => void;
	readonly onExpandRightPanel: () => void;
	readonly onToggleTerminal: () => void;
	readonly onOpenSession: (id: string) => void;
	readonly onNewSession: (text: string) => void;
	readonly onOpenSettings: (section?: string) => void;
	readonly onAddProvider: () => void;
	readonly renderBotManagePane: (
		props: import("@musepi/client-core/src/lib/panel-shell").BotManagePaneProps,
	) => ReactNode;
	readonly renderComposer: (props: import("./components/Composer").ComposerProps) => ReactNode;
	readonly modes?: import("@musepi/client-core/src/lib/mode-label").ModeLabelEntry[];
	readonly panelSelectRequest?: { id: string; nonce: number } | null;
}): ReactNode {
	const sideStore = useSyncExternalStore(
		subscribeSideSessionStoreRegistry,
		() =>
			focusedSessionId && focusedSessionId !== primaryStore?.sessionId
				? getSideSessionStore(focusedSessionId)
				: null,
		() => null,
	);
	const storeForSnap =
		primaryStore && (!focusedSessionId || focusedSessionId === primaryStore.sessionId) ? primaryStore : sideStore;
	const subscribe = useMemo(
		() => (storeForSnap ? (listener: () => void) => storeForSnap.subscribe(listener) : () => () => {}),
		[storeForSnap],
	);
	const getSnapshot = useMemo(() => (storeForSnap ? () => storeForSnap.getSnapshot() : () => null), [storeForSnap]);
	const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
	const panelTabs = usePanelTabs(`musepi-gui-panel-tabs-${focusedSessionId ?? cwd}`);
	const extTabs = useSlotComponentsByPrefix(rpc, PANEL_TAB_SLOT_PREFIX);
	const extTabsRef = useRef(extTabs);
	extTabsRef.current = extTabs;

	const tabLabelFor = useCallback((view: string): string => {
		if (view.startsWith("mcp-app:")) {
			const appKey = view.slice("mcp-app:".length);
			const slash = appKey.lastIndexOf("/");
			return slash >= 0 ? appKey.slice(slash + 1) : appKey;
		}
		const ext = view.startsWith("ext:") ? extTabsRef.current.find(x => `ext:${x.slot}` === view) : undefined;
		return ext ? (ext.label ?? ext.slot) : t((surfaceById(view)?.label ?? view) as TranslationKey);
	}, []);

	const activePanelTab = panelTabs.tabs.find(tab => tab.id === panelTabs.activeId) ?? null;
	const activeView = activePanelTab?.surface ?? null;
	const openSurfaces = useMemo(() => new Set(panelTabs.tabs.map(tab => tab.surface)), [panelTabs.tabs]);

	const setActiveView = useCallback(
		(view: string | null): void => {
			if (!view) return;
			panelTabs.open({ surface: view, label: tabLabelFor(view) });
		},
		[panelTabs, tabLabelFor],
	);

	const handledSelectNonceRef = useRef(0);
	useEffect(() => {
		if (!panelSelectRequest || panelSelectRequest.nonce === handledSelectNonceRef.current) return;
		handledSelectNonceRef.current = panelSelectRequest.nonce;
		if (panelSelectRequest.id === AGENT_INFO_SURFACE && focusedSessionId) {
			panelTabs.open(sessionAgentTabDescriptor(focusedSessionId, tabLabelFor(AGENT_INFO_SURFACE)));
		} else {
			setActiveView(panelSelectRequest.id);
		}
		if (!rightPanelOpen) onExpandRightPanel();
	}, [
		panelSelectRequest,
		focusedSessionId,
		panelTabs,
		tabLabelFor,
		setActiveView,
		rightPanelOpen,
		onExpandRightPanel,
	]);

	const [openFileReq, setOpenFileReq] = useState<PanelShellProps["openRequest"]>(null);
	const [openBrowserReq, setOpenBrowserReq] = useState<PanelShellProps["browserOpenRequest"]>(null);
	const openFileNonceRef = useRef(0);
	const openBrowserNonceRef = useRef(0);
	useEffect(() => {
		setOpenFileReq(null);
		setOpenBrowserReq(null);
	}, [focusedSessionId]);
	useEffect(() => {
		const onOpenFile = (ev: Event): void => {
			const detail = (
				ev as CustomEvent<{
					path?: string;
					pdf?: PanelShellProps["openRequest"] extends infer R ? (R extends { pdf?: infer P } ? P : never) : never;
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
			openFileNonceRef.current += 1;
			setOpenFileReq({
				path,
				nonce: openFileNonceRef.current,
				...(detail.pdf ? { pdf: detail.pdf } : {}),
				...(detail.imageAnnotationId ? { imageAnnotationId: detail.imageAnnotationId } : {}),
				...(detail.quote ? { quote: detail.quote } : {}),
				...(line ? { line, ...(column ? { column } : {}) } : {}),
				...(detail.pin === true ? { pin: true } : {}),
			});
			if (!rightPanelOpen) onExpandRightPanel();
		};
		const onOpenUrl = (ev: Event): void => {
			const detail = (ev as CustomEvent<{ url?: string }>).detail;
			const url = detail?.url;
			if (typeof url !== "string" || !url) return;
			openBrowserNonceRef.current += 1;
			setOpenBrowserReq({ url, nonce: openBrowserNonceRef.current });
			if (!rightPanelOpen) onExpandRightPanel();
		};
		window.addEventListener("musepi-open-file", onOpenFile);
		window.addEventListener("musepi-open-url", onOpenUrl);
		return () => {
			window.removeEventListener("musepi-open-file", onOpenFile);
			window.removeEventListener("musepi-open-url", onOpenUrl);
		};
	}, [rightPanelOpen, onExpandRightPanel]);

	const [mounted, setMounted] = useState(rightPanelOpen);
	if (rightPanelOpen && !mounted) setMounted(true);

	return (
		<aside
			className="gui-workbench-right-dock flex min-h-0 flex-none flex-row"
			data-workbench-right-dock="true"
			data-focused-session-id={focusedSessionId ?? ""}
			aria-label={sessionTitle ?? t("settings.session2")}
		>
			{mounted && rpc ? (
				<SlotComponentHost
					slot={PANEL_SHELL_SLOT}
					rpc={rpc}
					panelShell={{
						renderBotManagePane,
						renderComposer,
						snap,
						rpc,
						cwd,
						sessionTitle,
						open: rightPanelOpen,
						openRequest: openFileReq,
						browserOpenRequest: openBrowserReq,
						onViewChange: setActiveView,
						panelTabs,
						onExpandPanel: onExpandRightPanel,
						onCollapsePanel: () => {
							if (rightPanelOpen) onToggleRightPanel();
						},
						agentId: null,
						onAgentSelect: () => {},
						onOpenSession,
						onNewSession,
						extTabs,
						modeCatalog: modes,
						onOpenSettings,
						onAddProvider,
					}}
				/>
			) : null}
			<RightRail
				lane="workbench"
				sessionId={focusedSessionId}
				cwd={cwd}
				rpc={rpc}
				openSurfaces={openSurfaces}
				rightPanelOpen={rightPanelOpen}
				terminalOpen={terminalOpen}
				onToggleTerminal={onToggleTerminal}
				extTabs={extTabs}
				onSelect={id => {
					if (id === activeView && rightPanelOpen) {
						onToggleRightPanel();
						return;
					}
					setActiveView(id);
					if (!rightPanelOpen) onExpandRightPanel();
				}}
				onSelectNew={id => {
					panelTabs.open({ surface: id, label: tabLabelFor(id) }, { forceNew: true });
					if (!rightPanelOpen) onExpandRightPanel();
				}}
				onToggleRightPanel={onToggleRightPanel}
			/>
		</aside>
	);
}

/** M3.2 创作面「保存为模板」toast（§3.4:保存入口放在创建成功 toast 上）。
 *  底部居中玻璃胶囊:确认文案 + 保存动作 + 关闭;保存成功后短暂展示结果
 *  再消失（app 级 8s 兜底计时器独立运行）。 */
function CreationSavedToast({
	saved,
	rpc,
	onDone,
}: {
	saved: { metadata: Record<string, unknown>; name: string } | null;
	rpc: RpcClient | null;
	onDone(): void;
}): ReactNode {
	const [state, setState] = useState<"idle" | "saving" | "done">("idle");
	useEffect(() => {
		setState("idle");
	}, [saved]);
	useEffect(() => {
		if (state !== "done") return;
		const timer = setTimeout(onDone, 1600);
		return () => clearTimeout(timer);
	}, [state, onDone]);
	if (!saved) return null;
	const save = (): void => {
		if (state !== "idle") return;
		setState("saving");
		// 模板 tab 记录来源 tab:kind 与 CREATION_TEMPLATE_TABS 同域
		// （live-artifact 落档为 prototype,rail 在 live-artifact 下同样可见）。
		const kind = saved.metadata.kind;
		const tab =
			typeof kind === "string" && ["prototype", "deck", "media", "other"].includes(kind) ? kind : "prototype";
		rpc?.request("creation.templates.save", {
			tab,
			...(saved.name ? { name: saved.name } : {}),
			metadata: saved.metadata,
		})
			.then(() => setState("done"))
			.catch(() => setState("idle"));
	};
	return (
		<div className="gui-creation-saved" role="status">
			<Icon name="check" className="gui-creation-saved-check" />
			<span className="gui-creation-saved-text">{t("creation.creationSavedToast")}</span>
			{state === "done" ? (
				<span className="gui-creation-saved-done">{t("creation.creationTemplateSaved")}</span>
			) : (
				<button type="button" className="gui-creation-saved-action" disabled={state === "saving"} onClick={save}>
					{t("creation.creationTemplateSaveAction")}
				</button>
			)}
			<button
				type="button"
				className="gui-creation-saved-close"
				aria-label={t("creation.creationClose")}
				onClick={onDone}
			>
				<Icon name="close" className="h-3.5 w-3.5" />
			</button>
		</div>
	);
}

/** Side-rail width: the pointer drag, the keyboard step and the double-click
 *  reset share one pair of bounds and one stored key. */
const SIDE_WIDTH_MIN = SIDEBAR_WIDTH_MIN_PX;
const SIDE_WIDTH_MAX = SIDEBAR_WIDTH_MAX_PX;
const SIDE_WIDTH_DEFAULT = SIDEBAR_WIDTH_DEFAULT_PX;
const SIDE_WIDTH_STORAGE_KEY = "musepi-gui-side-w";
const RIGHT_PANEL_SURFACE_SELECTOR = ".gui-pane-right--inner";
/** Rail destination pins (dsh panellist parity): null = everything pinned
 *  (factory state); a stored array is the pinned set, the rest live behind
 *  the rail's More menu. `home` is never unpinnable (AppRail enforces). */
const RAIL_PINNED_STORAGE_KEY = "musepi-gui-rail-pinned";

/** Snapshot shape shared by the resume and subscribe open paths. */
interface SessionInitialSnapshot {
	entries: unknown[];
	state?: unknown;
	cursor: number;
	header?: { cwd?: string; model?: string; title?: string };
	tail?: { hasMore: boolean; beforeId: string | null };
	activeTools?: {
		toolCallId: string;
		toolName: string;
		args: unknown;
		intent?: string;
		partialResult?: unknown;
		startedAt: number;
	}[];
	agentsProgress?: SubagentProgressPayload[];
	pendingApprovals?: Array<{ requestId: string; tool: string; prompt?: string }>;
	pendingAsks?: AskRequest[];
	pendingMcpAuth?: McpAuthRequest[];
	roundDurations?: [number, number][];
}

/**
 * Fetch one session's opening snapshot: resume first (snapshot + stream
 * attach in one request; the daemon serves the snapshot, then attaches
 * this connection, activating a history session on the way), subscribe as
 * the explicit-stream fallback. Pure transport — pending-ask side effects
 * stay in the open path so a hover prefetch never surfaces cards for a
 * session the person may not open.
 */
/**
 * Read-only warm-up fetch for hover prefetch: `session.snapshot` neither
 * subscribes nor activates the session (its server contract), so sweeping
 * the pointer down the sidebar cannot spin up AgentSessions — each
 * activation→dispose cycle used to append exit entries that refreshed
 * untouched rows' timestamps to "just now". The click path still runs the
 * activating resume (fire-and-forget) when it consumes a warm-up.
 */
async function fetchSessionSnapshot(rpc: RpcClient, sessionId: string): Promise<SessionInitialSnapshot> {
	return rpc.request<SessionInitialSnapshot>("session.snapshot", { sessionId });
}

async function fetchSessionInitial(rpc: RpcClient, sessionId: string): Promise<SessionInitialSnapshot> {
	try {
		const res = await rpc.request<{ stream: string | null; snapshot: SessionInitialSnapshot }>("session.resume", {
			sessionId,
		});
		return res.snapshot;
	} catch {
		const res = await rpc.request<{ stream: string | null; initial: SessionInitialSnapshot }>("session.subscribe", {
			sessionId,
		});
		return res.initial;
	}
}

export const SESSION_SNAPSHOT_CACHE_MAX = 12;

export type SessionLoadingStage = "idle" | "hairline" | "skeleton";

/** Bounded in-memory LRU cache of recent session snapshots so switching back
 *  to recently opened sessions paints immediately (0ms, zero loading state)
 *  while stale-while-revalidate refreshes silently in the background. */
export class SessionSnapshotLruCache<T = SessionInitialSnapshot> {
	readonly #entries = new Map<string, T>();
	readonly #max: number;

	constructor(max = SESSION_SNAPSHOT_CACHE_MAX) {
		this.#max = Math.max(1, max);
	}

	get size(): number {
		return this.#entries.size;
	}

	has(sessionId: string): boolean {
		return this.#entries.has(sessionId);
	}

	get(sessionId: string): T | undefined {
		const hit = this.#entries.get(sessionId);
		if (hit === undefined) return undefined;
		this.#entries.delete(sessionId);
		this.#entries.set(sessionId, hit);
		return hit;
	}

	set(sessionId: string, snapshot: T): void {
		if (this.#entries.has(sessionId)) this.#entries.delete(sessionId);
		this.#entries.set(sessionId, snapshot);
		while (this.#entries.size > this.#max) {
			const oldest = this.#entries.keys().next().value as string | undefined;
			if (oldest === undefined) break;
			this.#entries.delete(oldest);
		}
	}

	delete(sessionId: string): void {
		this.#entries.delete(sessionId);
	}

	clear(): void {
		this.#entries.clear();
	}
}

function AppInner(): ReactNode {
	// Re-render the whole tree when the locale flips (i18n toggle parity —
	// t() reads the module-level locale, so without a subscription the
	// strings would only update on the next unrelated render).
	const [localeTick, bumpLocale] = useReducer(x => x + 1, 0);
	useEffect(() => subscribeLocale(() => bumpLocale()), []);

	// Keep the shortcut hint in the compact command pill's tooltip after the
	// keycap badge is hidden in gui-chat.css (hotkey Ctrl+K / ⌘K stays live).
	useEffect(() => {
		void localeTick;
		if (typeof document === "undefined") return;
		const shortcut = shellPlatform() === "darwin" ? "⌘K" : "Ctrl+K";
		const tooltip = `${t("general.commandCapsule")} (${shortcut})`;
		for (const el of document.querySelectorAll<HTMLElement>('[data-header-trigger="command"]')) {
			if (el.getAttribute("title") !== tooltip) el.setAttribute("title", tooltip);
		}
	}, [localeTick]);

	// Apply persisted custom appearance (font scale / glass / bg tint) and
	// effect toggles (motion level / inline images / sound).
	useEffect(() => {
		try {
			const fs = localStorage.getItem("musepi-gui-font-scale");
			if (fs) document.documentElement.style.setProperty("--gui-font-scale", `${fs}px`);
			// Glass transparency (slider value = transparency %) — migrates the
			// v1 scrim-coefficient pref once, then applies scrim + adaptive text.
			applyGlass();
			// Liquid-glass rim refraction: injects the SVG displacement filter
			// and arms .gui-liquid-glass surfaces (composer card, status card).
			ensureLiquidGlass();
			// Window-transparency toggle OFF → opaque panes (overrides the slider).
			const glassEnabled = localStorage.getItem("musepi-gui-glass-enabled") !== "0";
			if (!glassEnabled) {
				document.documentElement.style.setProperty("--gui-glass-overlay", "100%");
				document.documentElement.classList.remove("gui-glass-adaptive");
			}
			// Desktop shell: mirror the toggle + theme onto the native window
			// material (light scheme → bright vibrancy, dark → under-window).
			applyGlassMaterial(glassEnabled);
			// 外观 → 玻璃底色: every pane keeps its frost and edge; this only
			// decides whether the glass family also lays its neutral tint.
			applyGlassTint(readGlassTint());
			applyMotionPreference(readMotionPreference());
			if (localStorage.getItem("musepi-gui-images") === "0") document.documentElement.classList.add("gui-no-images");
			else document.documentElement.classList.remove("gui-no-images");
			// Chat display prefs (settings → 聊天): applied as root classes so the
			// shared transcript CSS can hide/keep rows without prop drilling.
			const chat = (key: string, cls: string): void => {
				document.documentElement.classList.toggle(cls, localStorage.getItem(key) === "0");
			};
			chat("musepi-gui-chat-time", "gui-chat-hide-time");
			chat("musepi-gui-chat-rowactions", "gui-chat-hide-row-actions");
			chat("musepi-gui-chat-codehl", "gui-chat-plain-code");
			chat("musepi-gui-chat-thinking", "gui-chat-hide-thinking");
			chat("musepi-gui-chat-caret", "gui-chat-no-caret");
			document.documentElement.dataset.chatWidth = readChatReadingWidth();
			// gui-chat-no-smooth is NOT mapped here: 平滑流式 is controlled
			// solely by the daemon display.smoothStreaming setting (外观 →
			// 显示) since the chat tab merged into 外观 (2026-08-12). ChatView
			// syncs the class from settings.get, so the old localStorage key
			// must not re-apply a stale value at startup.
			// 消息字号 (settings → 外观 → 消息字号): --tr-font-size drives the
			// transcript body ladder. Rhythm (line height, row padding, paragraph
			// gaps) is fixed in transcript.css — it is not a user preference.
			const trFontSize = localStorage.getItem("musepi-gui-chat-font-size");
			if (trFontSize) document.documentElement.style.setProperty("--tr-font-size", `${trFontSize}px`);
			// Typing effect preset (settings → 聊天 → 逐字动效): NOT applied
			// here — effect classes now live on the streaming block's own
			// .tr-md root (Markdown.tsx reads the key per render), so finished
			// and historic messages always render plain text.
			// Code appearance prefs (settings → 外观 → 代码设置): root classes
			// for line numbers / long-line wrap; themes + size re-apply below.
			document.documentElement.classList.toggle(
				"gui-code-lines",
				localStorage.getItem("musepi-gui-code-lines") !== "0",
			);
			document.documentElement.classList.toggle(
				"gui-code-wrap",
				// Long-line wrap default ON (user direction): only an explicit
				// "0" disables it.
				localStorage.getItem("musepi-gui-code-wrap") !== "0",
			);
			// Font picks (--font-ui / --font-mono) + spacing density (--gui-density):
			// re-apply at startup so choices survive relaunches.
			applyAppearancePrefs();
		} catch {
			// storage unavailable
		}
		return initVisualEffects();
	}, []);
	// Scrollbar skin: the bar is native, so a skin only writes its palette and
	// the `data-scrollbar-skin` attribute on <html>. Re-apply when the picker
	// changes the choice and when a contributed skin replaces the selected id.
	useEffect(() => {
		const apply = (): void => applyScrollbarSkin(readScrollbarStyle());
		apply();
		window.addEventListener(SCROLLBAR_STYLE_CHANGED_EVENT, apply);
		window.addEventListener(SCROLLBAR_SKINS_CHANGED_EVENT, apply);
		return () => {
			window.removeEventListener(SCROLLBAR_STYLE_CHANGED_EVENT, apply);
			window.removeEventListener(SCROLLBAR_SKINS_CHANGED_EVENT, apply);
		};
	}, []);
	// The native window material follows the UI theme (light scheme = bright
	// vibrancy, dark = under-window): re-mirror whenever the theme module
	// flips the scheme knob on <html>. The pet window gets the scheme too —
	// it has no tokens.css and file:// storage events don't fire cross-
	// window, so the resolved data-theme is pushed over the pet bridge.
	useEffect(() => {
		const root = document.documentElement;
		const { electronAPI } = window as unknown as {
			electronAPI?: { petActivity?(payload: unknown): Promise<unknown> };
		};
		// Themed pet palette (companion-palette.ts): derive the orb's shell/ring/
		// face colors from the resolved --accent at startup, on every scheme
		// or accent-axis flip (the observer below), and push the accent to
		// the pet window alongside the theme so the floating pet matches.
		applyCompanionPalette(root);
		let rafId: number | null = null;
		const pushNow = (): void => {
			rafId = null;
			applyGlassMaterial(localStorage.getItem("musepi-gui-glass-enabled") !== "0");
			void electronAPI?.petActivity?.({
				theme: root.dataset.theme === "light" ? "light" : "dark",
				accent: resolvedAccent(root) ?? undefined,
			});
		};
		const push = (): void => {
			if (rafId !== null) return;
			rafId = window.requestAnimationFrame(pushNow);
		};
		// Push once at mount: the observer only fires on CHANGE, so a fresh
		// launch whose accent never flips sent the pet no accent at all and
		// the floating orb stayed on the SVG fallbacks (reported as "颜色都是
		// 黑色球体"). Timer attached and cleared with the observer so an
		// unmount during the first paint never leaves a stray send.
		const initial = window.setTimeout(pushNow, 0);
		const observer = new MutationObserver(push);
		observer.observe(root, {
			attributes: true,
			attributeFilter: ["data-theme", "data-accent", "data-ui-theme", "data-ui-theme-id", "data-contrast"],
		});
		window.addEventListener("musepi-ui-theme-changed", push);
		return () => {
			window.clearTimeout(initial);
			if (rafId !== null) window.cancelAnimationFrame(rafId);
			observer.disconnect();
			window.removeEventListener("musepi-ui-theme-changed", push);
		};
	}, []);
	const [connTargets, setConnTargets] = useState<ConnectionTarget[]>(() => loadTargets(DEFAULT_PORT));
	/**
	 * "Configured" means the user has stored at least one row of their own.
	 * The built-in local row is always present, so counting `connTargets`
	 * would make every install configured and `unconfigured` unreachable.
	 * Read once: this is a render-body read of storage otherwise, which would
	 * parse the slot on every paint for a value that cannot change under it.
	 */
	const [configured, setConfigured] = useState(() =>
		loadStoredTargets().some(target => target.id !== LOCAL_TARGET_ID),
	);
	useEffect(() => {
		setConfigured(loadStoredTargets().some(target => target.id !== LOCAL_TARGET_ID));
	}, [connTargets]);
	/** The target the last attempt started from — the row the manager is
	 *  pointed at and the row whose error belongs to the attempt. */
	const [chosenTargetId, setChosenTargetId] = useState<string | null>(() => loadChosenTargetId());
	const chosenTargetIdRef = useRef<string | null>(chosenTargetId);
	chosenTargetIdRef.current = chosenTargetId;
	const [switchingTargetId, setSwitchingTargetId] = useState<string | null>(null);
	const [targetStatuses, setTargetStatuses] = useState<TargetStatusMap>(() => loadTargetStatuses());
	/**
	 * Managed-process status per target, pushed by the main process.
	 *
	 * Separate from `targetStatuses` on purpose: that map records connect
	 * attempts (which the renderer makes), this one records processes (which
	 * the shell owns). A tunnel can die while the shell is idle, and a connect
	 * attempt can fail while its tunnel is perfectly healthy — folding the two
	 * into one slot would let each overwrite the other's fact.
	 */
	const [managedStatuses, setManagedStatuses] = useState<Record<string, ManagedTargetStatus>>({});
	const managedStatusesRef = useRef<Record<string, ManagedTargetStatus>>(managedStatuses);
	managedStatusesRef.current = managedStatuses;
	/**
	 * The host catalog, read once for this window.
	 *
	 * Both surfaces that offer a host — the instance form's picker and the
	 * workspace wizard's list — read this same value, so they cannot disagree
	 * about which hosts exist.
	 */
	const { catalog: hostCatalog } = useHostCatalog();
	/** Read once at boot: the supervisor survives a renderer reload, so a
	 *  reloaded window must adopt the statuses of tunnels still running. */
	useEffect(() => {
		const bridge = shellBridge();
		if (!bridge?.listTargets) return;
		let cancelled = false;
		void bridge.listTargets().then(
			rows => {
				if (cancelled) return;
				setManagedStatuses(current => rows.reduce(applyTargetStatus, current));
			},
			() => {},
		);
		const off = bridge.onTargetStatus?.(status => {
			setManagedStatuses(current => applyTargetStatus(current, status));
			if (status.status === "running") {
				setTargetStatuses(current => {
					if ((current[status.targetId]?.lastError ?? null) === null) return current;
					const next = settledStatuses(current, status.targetId, true, null);
					saveTargetStatuses(next);
					return next;
				});
			}
		});
		return () => {
			cancelled = true;
			off?.();
		};
	}, []);
	const [attempting, setAttempting] = useState(false);
	/** Which row's attempt is in flight, so the manager marks that row rather
	 *  than whatever row happens to be chosen. */
	const [attemptTargetId, setAttemptTargetId] = useState<string | null>(null);
	const connTargetsRef = useRef<ConnectionTarget[]>(connTargets);
	connTargetsRef.current = connTargets;
	/** Set only by the user's own 断开; cleared by any new attempt. It is what
	 *  keeps a deliberate disconnect off the failure page. */
	const [disconnectedByUser, setDisconnectedByUser] = useState(false);
	const [lastAttemptFailed, setLastAttemptFailed] = useState(false);
	const [url, setUrl] = useState<string>(INITIAL_URL);
	const [webGateway, setWebGateway] = useState<WebGatewayProbeResult | null>(null);
	const webGatewayRef = useRef<WebGatewayProbeResult | null>(null);
	const [rpc, setRpc] = useState<RpcClient | null>(null);
	// Resident local daemon client that owns UI chrome plugins (chat-view,
	// settings, rail panels, bot-lane) so switching the active session daemon to
	// WSL/SSH never reloads the shell or hides local bots.
	const [shellRpc, setShellRpc] = useState<RpcClient | null>(null);
	const shellRpcRef = useRef<RpcClient | null>(null);
	// Empty-state composer target selection (Orca parity): picking WSL/SSH on
	// the welcome screen only sets intent — zero reload until sending/creating.
	const [pendingTargetHostId, setPendingTargetHostId] = useState<string | null>(null);
	const pendingTargetHostIdRef = useRef<string | null>(null);
	pendingTargetHostIdRef.current = pendingTargetHostId;
	const uiRpc = shellRpc ?? rpc;
	/**
	 * The legacy host slice of the target list — one source of truth.
	 *
	 * `hosts` is what the instance switcher and the avatar menu consume
	 * (`RemoteHost` = endpoint + token + label). It is derived from
	 * `connTargets`, so adding a target in the connection manager shows up in
	 * the switcher and vice versa, and there is no second persisted list to
	 * drift. The local row is the switcher's `null` entry, so it is filtered out.
	 */
	/** Active target id, preferring the chosen row when two targets share a loopback URL. */
	const activeTargetId = useMemo(
		() => resolveGatewayActiveTargetId(connTargets, url, chosenTargetId, webGateway?.wsUrl),
		[connTargets, url, chosenTargetId, webGateway?.wsUrl],
	);
	const activeTargetIdRef = useRef<string | null>(activeTargetId);
	activeTargetIdRef.current = activeTargetId;

	/** The remote machine the daemon runs on, or null when it runs here. */
	const activeRemoteHost = useMemo(() => {
		const row = connTargets.find(target => target.id === activeTargetId);
		return row && row.id !== LOCAL_TARGET_ID ? row.label : null;
	}, [connTargets, activeTargetId]);

	const hosts: RemoteHost[] = useMemo(
		() =>
			connTargets
				.filter(target => target.id !== LOCAL_TARGET_ID)
				.map(target => ({ id: target.id, label: target.label, url: target.url, token: target.token })),
		[connTargets],
	);
	const [status, setStatus] = useState<"idle" | "connecting" | "open" | "closed">("idle");
	const statusRef = useRef(status);
	statusRef.current = status;
	const [browserOnline, setBrowserOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
	const [linkRttMs, setLinkRttMs] = useState<number | null>(null);
	const [error, setError] = useState<string | null>(null);
	// GUI motion packs (extension center → injected <style>): declared
	// before any early return — the booting splash early-returns and React
	// hook order must not shift between renders (see 2026-08-12 crash note).
	useMotionExtensions(uiRpc);
	// The updater follows `update.channel`; the main process cannot read
	// daemon settings, so the shell mirrors the value into it.
	useEffect(() => (rpc ? syncUpdateChannel(rpc) : undefined), [rpc]);
	useEffect(() => installPanelMaximizeController(), []);
	// Error banner sound (effects prefs → error): play once per error.
	const prevError = useRef<string | null>(null);
	useEffect(() => {
		if (error && error !== prevError.current) sfxFor("error");
		prevError.current = error;
	}, [error]);
	// Transient banner: auto-dismiss after a while so a failure that the
	// daemon recovered from never sticks until reload. A newer error resets
	// the timer; the manual × and successful session ops clear it sooner.
	const errorTimerRef = useRef<Timer | null>(null);
	useEffect(() => {
		if (!error) return;
		const id = setTimeout(() => setError(null), ERROR_BANNER_MS);
		errorTimerRef.current = id;
		return () => {
			clearTimeout(id);
		};
	}, [error]);
	// Shared in-app toast: any pane (welcome branch checkout, browser
	// annotation, image copy, …) dispatches `musepi-gui-toast` — route it into
	// the unified bottom-right toast stack instead of the top error banner:
	// these are transient action feedbacks, not daemon failures. Detail accepts
	// the shared toast input so callers can add a title, details, and source key.
	useEffect(() => {
		const onToast = (e: Event): void => {
			const detail = (e as CustomEvent<string | (Omit<ActionToastInput, "message"> & { message?: string })>).detail;
			const message = typeof detail === "string" ? detail : detail?.message;
			if (!message) return;
			// 历史语义：未带 kind 的事件原本一律进错误横幅，默认 error 保持
			// 该信号；成功的反馈（标注已附加、已移入 worktree）显式传 kind 覆盖。
			pushActionToast(
				typeof detail === "object"
					? { ...detail, kind: detail.kind ?? "error", message }
					: { kind: "error", message },
			);
		};
		window.addEventListener("musepi-gui-toast", onToast);
		return () => window.removeEventListener("musepi-gui-toast", onToast);
	}, []);
	// A UI block's collected choice arrives as one message, not one per press:
	// four options must not start four turns. User decisions travel as a normal
	// prompt, whereas renderer-originated repair diagnostics go through
	// `session.uiRepair` (`display: false` custom message) so they never appear
	// as a synthetic user bubble in Workbench or Bot mode.
	const sendUiBlockAnswer = useRef<
		| ((
				text: string,
				repair?: {
					auto?: boolean;
					signature?: string;
					targetKind?: "ui-block" | "widget";
					artifactKey?: string;
					toolCallId?: string;
					blockHash?: string;
					chainId?: string;
					attempt?: number;
				},
		  ) => void)
		| null
	>(null);
	useEffect(() => {
		const onAnswer = (event: Event): void => {
			const detail = (
				event as CustomEvent<{
					text?: unknown;
					repair?: {
						auto?: boolean;
						signature?: string;
						targetKind?: "ui-block" | "widget";
						artifactKey?: string;
						toolCallId?: string;
						blockHash?: string;
						chainId?: string;
						attempt?: number;
					};
				}>
			).detail;
			const text = typeof detail?.text === "string" ? detail.text : "";
			if (text) sendUiBlockAnswer.current?.(text, detail?.repair);
		};
		window.addEventListener(UI_BLOCK_ANSWER_EVENT, onAnswer);
		return () => window.removeEventListener(UI_BLOCK_ANSWER_EVENT, onAnswer);
	}, []);
	const [tree, setTree] = useState<SessionListNode[]>([]);
	// Sessions whose latest completed turn is unread on this host. The daemon
	// owns the record (`session.list` → `read`), persisted across restarts and
	// shared by every window and the phone shell; this state is only the poll's
	// projection of that answer, never a local cursor.
	const [unreadSessions, setUnreadSessions] = useState<Set<string>>(() => {
		// One-time upgrade from the retired localStorage cursor: sessions that
		// completed before the daemon kept a record are read (the host starts
		// with no completed turns), so the legacy keys only need removing —
		// nothing is retroactively marked unread.
		try {
			localStorage.removeItem("musepi-gui-unread");
			localStorage.removeItem("musepi-gui-read-count");
			localStorage.removeItem("musepi-gui-read-count-seeded");
		} catch {
			// storage unavailable
		}
		return new Set();
	});
	const unreadSessionsRef = useRef<Set<string>>(new Set());
	unreadSessionsRef.current = unreadSessions;
	/** Session ids whose latest completed turn failed and is still unread —
	 *  rendered with the failure marker instead of the plain unread dot. */
	const [failedSessions, setFailedSessions] = useState<Set<string>>(() => new Set());
	const failedSessionsRef = useRef<Set<string>>(new Set());
	failedSessionsRef.current = failedSessions;
	const treeRef = useRef<SessionListNode[]>([]);
	treeRef.current = tree;
	// refreshSessions 并发守卫: 多个 refresh 同时进行时(发送/删除/打开/标题事件
	// 交错), 只接受最新一轮的结果 — 否则慢的旧请求后完成会覆盖新状态 (已删会话
	// 残留在树里, 点击报 Unknown session)。
	const treeRefreshSeqRef = useRef(0);
	const metaRefreshSeqRef = useRef(0);
	/** session.list metadata keyed by id — folder display in the archive
	 * view, pause chips, and the real-time working/unread status
	 *  the sidebar + reminders panel derive from (kimi parity). */
	const [sessionMeta, setSessionMeta] = useState<Map<string, SessionMetaRow>>(new Map());
	const sessionMetaRef = useRef<Map<string, SessionMetaRow>>(new Map());
	sessionMetaRef.current = sessionMeta;
	/** True once a `session.list` read has succeeded — an empty table is still
	 *  a loaded answer (a profile with only lane sessions). */
	const sessionsLoadedRef = useRef(false);
	/** Pet-bubble refresh hook. The 5s session.list poll can flip `working`
	 *  after the store's final snapshot, so the cards need one more push. */
	const petPushRef = useRef<(() => void) | null>(null);
	useEffect(() => {
		petPushRef.current?.();
	}, [sessionMeta]);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	useEffect(() => {
		// A selected session may be a bot chat: the Muse capsule shows that
		// bot's name, so refresh the pet snapshot when the selection moves.
		petPushRef.current?.();
	}, [selectedId]);
	// Last-opened session persists across app restarts (boot restore below
	// reopens it through the same scheduler reconnect uses). Written on
	// selection, never cleared on deselect — going "home" is a view, and
	// the boot restore verifies the id still exists before opening.
	useEffect(() => {
		if (!selectedId) return;
		try {
			localStorage.setItem("musepi-gui-active-session", selectedId);
		} catch {
			// storage unavailable — restore is best-effort
		}
	}, [selectedId]);

	/** Process-global freeze (TUI `/pause` parity, daemon-wide): every session's
	 *  agents park until released. Drives the fullscreen frosted-glass overlay.
	 *  Orthogonal to per-session pauseInfo — releasing the global pause never
	 *  clears a session's own pause, and vice versa. */
	const [globalPause, setGlobalPause] = useState<{
		paused: boolean;
		pausedAt: number | null;
	}>({
		paused: false,
		pausedAt: null,
	});
	/** Selected session's freeze state (TUI `/pause` parity, per-session:
	 *  the daemon gates each session independently, so pausing one never
	 *  freezes the others). Synced via session.pauseStatus on open + the
	 *  session stream's pause-state envelopes. */
	const [pauseInfo, setPauseInfo] = useState<{
		sessionId: string | null;
		paused: boolean;
		pausedAt: number | null;
	}>({
		sessionId: null,
		paused: false,
		pausedAt: null,
	});
	const [store, setStore] = useState<GuiSessionStore | null>(null);
	const [connectError, setConnectError] = useState<string | null>(null);
	/** Same value for callbacks declared above it: boot settles the row's status
	 *  from whatever the last failed `connect()` reported. */
	const connectErrorRef = useRef<string | null>(null);
	connectErrorRef.current = connectError;
	const [booting, setBooting] = useState(true);
	// Splash diagnostics: the stage boot() is in (probe → spawn → gate →
	// connect) plus `compose` while the connected shell mounts its navigation
	// and first screen under the splash. Both are in-memory only — they
	// describe THIS attempt, so a retry starts from a clean stage. Each phase
	// owns its own budget; cumulative time across phases never trips it.
	const [bootPhase, setBootPhase] = useState<BootPhase>("probe");
	/** True while a persisted active session is still being proven alive.
	 *  The UI-ready gate waits for driveBootRestore's terminal decision so a
	 *  restored bot session never reveals the workbench first (and a stale id
	 *  clears before the reveal). */
	const [bootRestorePending, setBootRestorePending] = useState(() => {
		const params = typeof location !== "undefined" ? new URLSearchParams(location.search) : null;
		return shouldAutoRestoreOnBoot(safeLocalStorage(), {
			isMini: params?.get("mini") === "1",
			hasDeepLinkSession: Boolean(params?.get("session")?.trim()),
		});
	});
	/** The mounted main shell; the UI-ready surface probe reads this subtree. */
	const shellRootRef = useRef<HTMLDivElement | null>(null);
	/** Mirror of `booting` for callbacks declared above it: `connect()` needs
	 *  to know whether boot (which owns its own attempt flag) is driving. */
	const bootingRef = useRef(booting);
	bootingRef.current = booting;
	// Two-stage session loading transition:
	// - "idle": warm hit (retained store or LRU snapshot cache) — 0ms, zero loading chrome.
	// - "hairline": 0–200ms cold fetch grace window — razor-thin 2px top edge progress hairline only.
	// - "skeleton": >200ms cold fetch — in-flow conversation skeleton inside the transcript area
	//   (zero frosted curtain, Header & Composer stay live and uncovered).
	// MUST sit above booting/connect early returns (Rules of Hooks).
	const [sessionLoadingStage, setSessionLoadingStage] = useState<SessionLoadingStage>("idle");
	const sessionLoadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	/** Monotonic token guarding the 200ms skeleton escalation timer so a
	 *  superseded open can never escalate a newer open's loading stage. */
	const sessionLoadingTokenRef = useRef(0);
	/** In-memory LRU snapshot cache (max 12 sessions) for 0ms warm returns +
	 *  background stale-while-revalidate. */
	const snapshotCacheRef = useRef(new SessionSnapshotLruCache<SessionInitialSnapshot>(SESSION_SNAPSHOT_CACHE_MAX));
	// Panel collapse: side rail and context panel fold to thin
	// strips with a reopen button.
	const [sideCollapsed, setSideCollapsed] = useState(() => localStorage.getItem("musepi-gui-side") === "0");
	/** Tier one's own width: the 52px icon strip, or the wide rail with labels.
	 *  Independent of `sideCollapsed` (tier two) on purpose — KiroCrew's rail and
	 *  its sessions sidebar fold separately, and a person who wants labels but no
	 *  session list should not have to choose. */
	const [railExpanded, setRailExpanded] = useState(() => localStorage.getItem("musepi-gui-rail-wide") === "1");
	const [railPinnedIds, setRailPinnedIds] = useState<ReadonlySet<string> | null>(() => {
		try {
			const raw = localStorage.getItem(RAIL_PINNED_STORAGE_KEY);
			if (!raw) return null;
			const parsed = JSON.parse(raw) as unknown;
			return Array.isArray(parsed) ? new Set(parsed.filter((id): id is string => typeof id === "string")) : null;
		} catch {
			return null;
		}
	});
	const railExpandedRef = useRef(railExpanded);
	railExpandedRef.current = railExpanded;
	const toggleRailExpanded = useCallback((): void => {
		const next = !railExpandedRef.current;
		localStorage.setItem("musepi-gui-rail-wide", next ? "1" : "0");
		setRailExpanded(next);
	}, []);
	/** Hover-peek (2026-11-08): the rail reports the panel owned by the
	 *  HOVERED destination. Hovering the rail's empty band or a destination
	 *  without a panel floats nothing; 任务中心 peeks its own task list. The
	 *  hover alone never re-docks the panel — a click on the destination (or on
	 *  a row inside the floating pane) commits it and restores the width. */
	// One peek state (rail-peek.ts `peekReducer`): open / closing (panel id
	// kept mounted for the 140ms fade-out) / closed. The exit timer is an
	// effect of the `closing` phase, not a fourth hand-maintained fact.
	const [peek, dispatchPeek] = useReducer(peekReducer, PEEK_CLOSED);
	const peekPanel = peek.phase === "closed" ? null : peek.panelId;
	const peekHovered = peek.phase === "open";
	const openPeek = useCallback((panelId: string): void => {
		dispatchPeek({ type: "open", panelId });
	}, []);
	/** Entering the floating panel must keep it open without replacing the
	 *  panel id (the pointer leaves the tiny rail button first). */
	const holdPeek = useCallback((): void => {
		dispatchPeek({ type: "hold" });
	}, []);
	const closePeek = useCallback((): void => {
		dispatchPeek({ type: "close" });
	}, []);
	const dismissPeek = useCallback((): void => {
		dispatchPeek({ type: "dismiss" });
	}, []);
	useEffect(() => {
		if (peek.phase !== "closing") return;
		const timer = window.setTimeout(() => dispatchPeek({ type: "elapsed" }), 140);
		return () => window.clearTimeout(timer);
	}, [peek]);
	useEffect(() => {
		if (peekPanel === null) return;
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopImmediatePropagation();
			dismissPeek();
		};
		document.addEventListener("keydown", onKeyDown, true);
		return () => document.removeEventListener("keydown", onKeyDown, true);
	}, [peekPanel, dismissPeek]);
	/** Geometry hold for the peek: the floating panel can be covered by
	 *  page-level chrome on 任务中心 / 能力中心, so `pointerenter` on the keeper
	 *  never fires for those destinations and the peek closed the moment the
	 *  pointer left the rail button — visible but not reachable. While a peek
	 *  is open, the pointer's position decides: anywhere in the left column
	 *  (rail + panel) keeps it, moving out closes it. */
	useEffect(() => {
		if (peekPanel === null) return;
		// The keeper and its panes never re-mount across a peek, so resolve
		// them once per peek instead of querySelector-ing on every move.
		const keeper = document.querySelector<HTMLElement>(".gui-side-keeper");
		if (!keeper) return;
		const boxes = [keeper, ...keeper.querySelectorAll<HTMLElement>(":scope > .gui-pane-side")];
		// Hit-testing ran on EVERY pointermove: a query plus a
		// getBoundingClientRect per box, at hardware event rate (100–1000Hz),
		// each read forcing layout while the pane's own enter transition was
		// still dirtying it. The decision only needs the pointer's latest
		// position once per frame — coalesce to rAF like the width drags.
		let frame = 0;
		let latest: { x: number; y: number } | null = null;
		const hitTest = (): void => {
			frame = 0;
			const at = latest;
			latest = null;
			if (!at) return;
			// The floating pane is out of flow, so the keeper's own box is
			// zero-width while peeking — take the union of the keeper and its
			// pane boxes. The left bound is deliberately not tested: the rail
			// sits left of the panel and crossing its 8px gutter must not close
			// the peek before the pointer reaches the panel.
			let right = Number.NEGATIVE_INFINITY;
			let top = Number.POSITIVE_INFINITY;
			let bottom = Number.NEGATIVE_INFINITY;
			for (const box of boxes) {
				const rect = box.getBoundingClientRect();
				if (rect.width === 0 || rect.height === 0) continue;
				right = Math.max(right, rect.right);
				top = Math.min(top, rect.top);
				bottom = Math.max(bottom, rect.bottom);
			}
			const inside = Number.isFinite(right) && at.x <= right + 4 && at.y >= top - 4 && at.y <= bottom + 4;
			if (inside) holdPeek();
			else closePeek();
		};
		const onMove = (event: PointerEvent): void => {
			latest = { x: event.clientX, y: event.clientY };
			if (!frame) frame = requestAnimationFrame(hitTest);
		};
		window.addEventListener("pointermove", onMove, { passive: true });
		return () => {
			window.removeEventListener("pointermove", onMove);
			if (frame) cancelAnimationFrame(frame);
		};
	}, [peekPanel, holdPeek, closePeek]);
	const [narrowSidebarOpen, setNarrowSidebarOpen] = useState(false);
	// Drawer keyboard contract (dsh): Escape closes the drawer (capture phase,
	// so the global Escape turn-interrupt never sees it), focus lands on the
	// drawer's own toggle seat, and closing returns focus to the invoker when
	// nothing else claimed it meanwhile.
	useEffect(() => {
		if (!narrowSidebarOpen) return;
		const invoker = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const keeper = document.getElementById("gui-sidebar-list-region");
		keeper?.querySelector<HTMLElement>(".gui-sidebar-toggle")?.focus({ preventScroll: true });
		const onKey = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setNarrowSidebarOpen(false);
		};
		document.addEventListener("keydown", onKey, true);
		return () => {
			document.removeEventListener("keydown", onKey, true);
			const active = document.activeElement;
			if (invoker && document.contains(invoker) && (active === document.body || keeper?.contains(active))) {
				invoker.focus({ preventScroll: true });
			}
		};
	}, [narrowSidebarOpen]);
	/** Drawer mode is computed from the width the session column actually
	 *  needs (see sidebarDrawerThreshold), not a fixed window breakpoint: a
	 *  docked panel changes the answer. The ref is a render-time mirror of
	 *  the one state (the `sideCollapsedRef` pattern below) so the stable
	 *  click handlers can read it without a state dependency — the threshold
	 *  effect writes ONLY the state; nobody writes the ref but this render. */
	const sidebarDrawerRef = useRef(false);
	const [sidebarDrawer, setSidebarDrawer] = useState(false);
	sidebarDrawerRef.current = sidebarDrawer;
	const [sideWidth, setSideWidth] = useState<number>(() =>
		Number(localStorage.getItem(SIDE_WIDTH_STORAGE_KEY) ?? SIDE_WIDTH_DEFAULT),
	);
	/** Target collapsed state tracked synchronously so clicking mid-flight
	 *  during a deferred collapse immediately reverses from the live frame. */
	const sideTargetCollapsedRef = useRef(sideCollapsed);
	/** The one fold animation for both directions and both triggers (toggle
	 *  button, destination reveal): interruptible WAAPI clip morph to/from the
	 *  persistent toggle button's measured rect. Stable identity (reads no state
	 *  — `next` is the argument) so `revealSidePanel` keeps its mount-stable
	 *  contract. */
	const morphSideCollapsed = useCallback((next: boolean, anchorArg?: HTMLButtonElement): void => {
		sideTargetCollapsedRef.current = next;
		localStorage.setItem("musepi-gui-side", next ? "0" : "1");
		const resolveAnchor = (): HTMLButtonElement | null =>
			(anchorArg?.isConnected ? anchorArg : null) ??
			document.querySelector<HTMLButtonElement>(".gui-sidebar-toggle");
		const resolveKeeper = (): HTMLElement | null =>
			resolveAnchor()?.closest<HTMLElement>(".gui-side-keeper") ??
			document.querySelector<HTMLElement>(".gui-side-keeper");
		const resolveSurface = (): HTMLElement | null => {
			const keeper = resolveKeeper();
			return dockedPane(keeper, keeper?.dataset.dockedPanel);
		};
		animateSurfaceClip(
			resolveSurface,
			resolveAnchor,
			() => {
				setSideCollapsed(next);
			},
			{
				direction: next ? "to-anchor" : "from-anchor",
				layoutSync: { mode: "width", target: resolveKeeper },
			},
		);
	}, []);
	const toggleSidebar = useCallback(
		(_anchor?: HTMLButtonElement): void => {
			dismissPeek();
			if (sidebarDrawerRef.current) {
				setNarrowSidebarOpen(open => !open);
				return;
			}
			morphSideCollapsed(!sideTargetCollapsedRef.current, _anchor);
		},
		[dismissPeek, morphSideCollapsed],
	);
	/** Hover only previews a collapsed panel; clicking a destination owns the
	 *  commit, so the destination arrives WITH the panel its interaction lives
	 *  in instead of dropping the pane as soon as the pointer leaves the rail. */
	/** Read inside `revealSidePanel` without re-creating it on every collapse:
	 *  the callback is a dependency of the rail destinations, and those rebuild
	 *  a lot already. */
	const sideCollapsedRef = useRef(sideCollapsed);
	sideCollapsedRef.current = sideCollapsed;
	const revealSidePanel = useCallback((): void => {
		if (sidebarDrawerRef.current) {
			// Narrow layout: the panel IS the drawer — a destination click opens it.
			setNarrowSidebarOpen(true);
			return;
		}
		if (!sideCollapsedRef.current && !sideTargetCollapsedRef.current) {
			sideTargetCollapsedRef.current = false;
			setSideCollapsed(false);
			localStorage.setItem("musepi-gui-side", "1");
			return;
		}
		morphSideCollapsed(false);
	}, [morphSideCollapsed]);
	// Side-rail width drag. (The right panel has its own drag on the normalized
	// pointer-drag primitive — see ContextPanel.)
	const writeSideWidth = (width: number): void => {
		setSideWidth(width);
		localStorage.setItem(SIDE_WIDTH_STORAGE_KEY, String(width));
	};
	const sideResizeRef = useRef<{
		startW: number;
		latest: number;
		shell: HTMLElement | null;
		targets: HTMLElement[];
		band: HTMLElement | null;
		pill: HTMLElement | null;
	} | null>(null);
	useEffect(() => {
		let windowResizeTimer = 0;
		const clearResizing = (): void => {
			document.body.classList.remove("gui-resizing");
			document.body.classList.remove("gui-window-resizing");
			if (windowResizeTimer) {
				window.clearTimeout(windowResizeTimer);
				windowResizeTimer = 0;
			}
		};
		const onWindowResize = (): void => {
			if (!document.body.classList.contains("gui-window-resizing")) {
				document.body.classList.add("gui-window-resizing");
			}
			if (windowResizeTimer) window.clearTimeout(windowResizeTimer);
			windowResizeTimer = window.setTimeout(() => {
				windowResizeTimer = 0;
				document.body.classList.remove("gui-window-resizing");
			}, 240);
		};
		window.addEventListener("resize", onWindowResize, { passive: true });
		window.addEventListener("blur", clearResizing);
		return () => {
			window.removeEventListener("resize", onWindowResize);
			window.removeEventListener("blur", clearResizing);
			clearResizing();
		};
	}, []);
	const sideResizeDrag = usePointerDrag({
		onDragStart: ctx => {
			const band = ctx.element;
			const pill = band.querySelector<HTMLElement>(".gui-split-grip");
			band.setAttribute("data-resizing", "");
			pill?.setAttribute("data-resizing", "");
			// Scope live `--gui-side-w` writes to the actual consumers instead of
			// mutating `.gui-shell` (the root of the entire DOM tree) on every
			// drag frame, avoiding full-tree style recalculation across transcripts
			// and hidden keepers.
			const targets = Array.from(
				document.querySelectorAll<HTMLElement>(".gui-side-keeper, .gui-header, .gui-settings-nav-slot"),
			);
			sideResizeRef.current = {
				startW: sideWidth,
				latest: sideWidth,
				shell: document.querySelector<HTMLElement>(".gui-shell"),
				targets,
				band,
				pill,
			};
			document.body.classList.add("gui-resizing");
		},
		onDragMove: ctx => {
			const drag = sideResizeRef.current;
			if (!drag) return;
			const next = Math.min(SIDE_WIDTH_MAX, Math.max(SIDE_WIDTH_MIN, drag.startW + ctx.dx));
			drag.latest = next;
			const px = `${next}px`;
			if (drag.targets.length > 0) {
				for (const target of drag.targets) target.style.setProperty("--gui-side-w", px);
			} else {
				drag.shell?.style.setProperty("--gui-side-w", px);
			}
		},
		onDragEnd: () => {
			const drag = sideResizeRef.current;
			sideResizeRef.current = null;
			drag?.band?.removeAttribute("data-resizing");
			drag?.pill?.removeAttribute("data-resizing");
			if (drag) {
				drag.shell?.style.setProperty("--gui-side-w", `${drag.latest}px`);
				for (const target of drag.targets) target.style.removeProperty("--gui-side-w");
				writeSideWidth(drag.latest);
			}
			// Commit layout while transitions are suppressed, then clear
			// `body.gui-resizing` synchronously so rail/panel animations stay live.
			void drag?.shell?.offsetWidth;
			document.body.classList.remove("gui-resizing");
		},
		threshold: 0,
	});
	/** Keyboard step on the width grip: 2% of the current width, 10% with
	 *  Shift, inside the same bounds as the pointer drag. */
	const nudgeSideWidth = (direction: -1 | 1, coarse: boolean): void => {
		const step = sideWidth * (coarse ? 0.1 : 0.02);
		writeSideWidth(Math.round(Math.min(SIDE_WIDTH_MAX, Math.max(SIDE_WIDTH_MIN, sideWidth + direction * step))));
	};
	const [rightCollapsed, setRightCollapsed] = useState(() => readRightPanelSessionCollapsed(selectedId));
	const activeRightPanelSessionIdRef = useRef<string | null>(selectedId);
	const rightCollapsedRef = useRef(rightCollapsed);
	rightCollapsedRef.current = rightCollapsed;
	const rightTargetCollapsedRef = useRef(rightCollapsed);
	const morphRightCollapsed = useCallback((next: boolean, opts?: { immediate?: boolean }): void => {
		rightTargetCollapsedRef.current = next;
		writeRightPanelCollapsed(activeRightPanelSessionIdRef.current, next);
		const resolveSurface = (): HTMLElement | null =>
			document.querySelector<HTMLElement>(RIGHT_PANEL_SURFACE_SELECTOR);
		const resolveAnchor = (): HTMLButtonElement | null =>
			document.querySelector<HTMLButtonElement>(".gui-right-rail-collapse");
		// When the avatar-island shared-element View Transition owns this
		// open/close gesture (`html.gui-vt-agent-island`), commit the panel
		// state synchronously and skip the competing WAAPI clip so the avatar
		// snapshot is neither clipped on open nor duplicated on close.
		if (opts?.immediate || document.documentElement.classList.contains("gui-vt-agent-island")) {
			cancelSurfaceClip(resolveSurface());
			flushSync(() => {
				setRightCollapsed(next);
			});
			return;
		}
		// When collapsing a maximized (position: fixed) right panel, skip
		// `layoutSync: margin-left` (which dragged the fixed panel off to the
		// top-left corner by `-panelWidth`) and pin its overlay box so it
		// clips straight into the top-right collapse button identically to a
		// docked collapse.
		const currentSurface = resolveSurface();
		if (next && currentSurface?.classList.contains("gui-pane-right--maximized")) {
			pinMaximizedForClip(currentSurface);
			animateSurfaceClip(
				resolveSurface,
				resolveAnchor,
				() => {
					setRightCollapsed(true);
				},
				{
					direction: "to-anchor",
					onFinished: () => releaseMaximizedClipPin(currentSurface),
				},
			);
			return;
		}
		if (!next && currentSurface?.dataset.clipCollapsingMax === "true") {
			cancelSurfaceClip(currentSurface);
			releaseMaximizedClipPin(currentSurface);
		}
		animateSurfaceClip(
			resolveSurface,
			resolveAnchor,
			() => {
				setRightCollapsed(next);
			},
			{
				direction: next ? "to-anchor" : "from-anchor",
				layoutSync: { mode: "margin-left" },
			},
		);
	}, []);
	const rightHeadSlotRef = useCallback((el: HTMLDivElement | null): void => {
		if (el) window.dispatchEvent(new Event("musepi-right-head-slot"));
		else queueMicrotask(() => window.dispatchEvent(new Event("musepi-right-head-slot")));
	}, []);
	const toggleRightPanel = useCallback((): void => {
		morphRightCollapsed(!rightTargetCollapsedRef.current);
	}, [morphRightCollapsed]);
	// Session info card: one open choice per session, independent of the right
	// panel's state — the card keeps its dock seat beside an open panel.
	const sessionInfo = useSessionInfoCardVisibility({ sessionId: selectedId });
	const [sessionInfoToggleNonce, setSessionInfoToggleNonce] = useState(0);
	const togglePrimarySessionInfo = useCallback((): void => {
		setSessionInfoToggleNonce(n => n + 1);
	}, []);
	const [sideInfoOpenIds, setSideInfoOpenIds] = useState<Record<string, boolean>>({});
	const toggleSideSessionInfo = useCallback((sessionId: string): void => {
		setSideInfoOpenIds(prev => ({ ...prev, [sessionId]: !prev[sessionId] }));
	}, []);
	const [project, setProject] = useState<string | null>(() => {
		try {
			return localStorage.getItem("musepi-gui-project");
		} catch {
			return null;
		}
	});
	const [connectOpen, setConnectOpen] = useState(false);
	/** The connection manager as an in-app overlay: this is the avatar menu's
	 *  entrance. The disconnected and failure surfaces render the same
	 *  component full-page, so there is one implementation, three entrances. */
	const [collabOpen, setCollabOpen] = useState(false);
	const [instanceManagerOpen, setInstanceManagerOpen] = useState(false);
	const [collabScope, setCollabScope] = useState<"workspace" | "session">("workspace");
	const [remoteDisclaimerOpen, setRemoteDisclaimerOpen] = useState(false);
	const [remoteAccessConsented, setRemoteAccessConsented] = useState(() => hasRemoteAccessConsent());
	const pendingRemoteAction = useRef<(() => void) | null>(null);
	const requestRemoteAccess = useCallback(
		(openTarget: () => void) => {
			if (remoteAccessConsented) {
				openTarget();
				return;
			}
			pendingRemoteAction.current = openTarget;
			setRemoteDisclaimerOpen(true);
		},
		[remoteAccessConsented],
	);
	// The entrance owns the share scope: session menus share that one session,
	// the environment rail shares the workspace. The dialog has no scope switch.
	const openRemoteAccess = useCallback(
		(scope: "workspace" | "session") => {
			requestRemoteAccess(() => {
				setCollabScope(scope);
				setCollabOpen(true);
			});
		},
		[requestRemoteAccess],
	);
	const viewRemoteDisclaimer = useCallback((): void => {
		pendingRemoteAction.current = null;
		setRemoteDisclaimerOpen(true);
	}, []);
	const closeRemoteDisclaimer = useCallback((): void => {
		pendingRemoteAction.current = null;
		setRemoteDisclaimerOpen(false);
	}, []);
	const agreeRemoteDisclaimer = useCallback((): void => {
		grantRemoteAccessConsent();
		setRemoteAccessConsented(true);
		setRemoteDisclaimerOpen(false);
		const openTarget = pendingRemoteAction.current;
		pendingRemoteAction.current = null;
		openTarget?.();
	}, []);
	const [importOpen, setImportOpen] = useState(false);
	// 添加项目 → create-mode project dialog. Registering only happens on
	// save, so the user can add source folders before the project exists.
	const [projectDialog, setProjectDialog] = useState<{
		mode: "create";
		target: ProjectDialogTarget;
		/** Where the project runs, chosen in the dialog and kept across a close. */
		location?: ProjectLocationChoice;
	} | null>(null);
	/**
	 * Where a new project runs.
	 *
	 * Held by the shell rather than the dialog because it outlives one open:
	 * a user who adds three projects on the same build box should not re-answer
	 * the same two questions each time. It also decides which machine resolves
	 * the folder, which is a shell-level fact (the active daemon).
	 */
	const [projectLocation, setProjectLocation] = useState<ProjectLocationChoice>(DEFAULT_PROJECT_LOCATION);
	// Unified multi-host sidebar index + per-host project location bindings
	// (Orca parity): cached projections stay visible across active-host switches.
	const nodePoolRef = useRef<NodeConnectionPool | null>(null);
	// Tracks which verified hostId owns each live RpcClient instance so a stale
	// closure or boot-time fallback URL can never write Windows data under WSL.
	const rpcHostIdRef = useRef<WeakMap<RpcClient, string>>(new WeakMap());
	// Buffers `workspace.list` if it settles before `system.meta` stamps the
	// socket's verified hostId during initial boot.
	const pendingProjectsMirrorRef = useRef<{ rpc: RpcClient; projects: WorkspaceProject[] } | null>(null);
	const [multiHostIndex, setMultiHostIndex] = useState<MultiHostIndex>(() => loadMultiHostIndex(localStorage));
	/** 当前会话的父会话（「父级」返回按钮 / 「分叉自」跳转按钮数据源）：
	 *  侧栏树（含远程/WSL 子会话）中选中节点的父节点；若树中未直接挂接（例如
	 *  cross-worktree 分叉或 `/btw` 升级），则回退至快照中的 `fork_boundary`。 */
	const activeParentSession = useMemo((): { id: string; label: string | null; isFork: boolean } | null => {
		if (!selectedId) return null;
		const stack: SessionListNode[] = [...tree];
		while (stack.length > 0) {
			const node = stack.pop()!;
			for (const child of node.children) {
				if (child.entry.id === selectedId) {
					const isFork = child.entry.subagent !== true && child.entry.advisor !== true;
					return { id: node.entry.id, label: node.entry.label ?? null, isFork };
				}
			}
			stack.push(...node.children);
		}
		const remoteMatch = findCachedSessionInMultiHostIndex(multiHostIndex, selectedId);
		if (remoteMatch?.parent) {
			const isFork = remoteMatch.session.subagent !== true && remoteMatch.session.advisor !== true;
			return { id: remoteMatch.parent.id, label: remoteMatch.parent.label || null, isFork };
		}
		const entries = store?.getSnapshot()?.entries ?? [];
		for (let i = entries.length - 1; i >= 0; i--) {
			const forkData = readForkBoundaryData(entries[i]!);
			if (forkData) {
				return {
					id: forkData.parentSessionId,
					label: forkData.parentTitle ?? null,
					isFork: true,
				};
			}
		}
		return null;
	}, [tree, multiHostIndex, selectedId, store]);
	/** 选中会话是否为顾问 transcript（本地或远程 session.tree 行的 advisor 标记）
	 *  —— ChatView 据此把输入区换成只读说明条。 */
	const selectedIsAdvisor = useMemo(() => {
		if (!selectedId) return false;
		const stack: SessionListNode[] = [...tree];
		while (stack.length > 0) {
			const node = stack.pop()!;
			if (node.entry.id === selectedId) return node.entry.advisor === true;
			stack.push(...node.children);
		}
		return findCachedSessionInMultiHostIndex(multiHostIndex, selectedId)?.session.advisor === true;
	}, [tree, multiHostIndex, selectedId]);
	const [projectBindings, setProjectBindings] = useState<ProjectLocationBinding[]>(() =>
		loadProjectHostSetups(localStorage),
	);
	const projectBindingsRef = useRef<ProjectLocationBinding[]>(projectBindings);
	projectBindingsRef.current = projectBindings;
	const refreshSecondaryHostRef = useRef<(hostId: string) => Promise<void>>(async () => {});
	// Session-level host ownership (Orca/Paseo parity): opening or creating a
	// WSL/SSH session routes only that session through `NodeConnectionPool`
	// while keeping the local shell, sidebar, right rail, and bots intact.
	const [sessionHostMap, setSessionHostMap] = useState<SessionHostMap>(() => loadSessionHostMap(localStorage));
	const sessionHostMapRef = useRef<SessionHostMap>(sessionHostMap);
	sessionHostMapRef.current = sessionHostMap;
	const [remoteSessionRpc, setRemoteSessionRpc] = useState<RpcClient | null>(null);
	const [activeRemoteHostId, setActiveRemoteHostId] = useState<string | null>(null);
	const activeRemoteHostIdRef = useRef<string | null>(null);
	activeRemoteHostIdRef.current = activeRemoteHostId;
	const handleStreamEventRef = useRef<(sourceClient: RpcClient, event: StreamEvent) => void>(() => {});
	const preparedTargetConnRef = useRef<Map<string, { url: string; token?: string }>>(new Map());
	const inFlightHostRpcRef = useRef<Map<string, Promise<RpcClient | null>>>(new Map());
	const targetHostProbeSeqRef = useRef(0);
	const targetHostModelsCacheRef = useRef<Map<string, { status: "ready" | "no-models"; modelCount: number }>>(
		new Map(),
	);
	const [targetHostProbe, setTargetHostProbe] = useState<{
		hostId: string;
		status: "checking" | "ready" | "no-models" | "error";
		modelCount?: number;
		error?: string;
		syncing?: boolean;
	} | null>(null);
	const [poolStates, setPoolStates] = useState<Record<string, string>>({});
	const recordSessionHost = useCallback((sessionId: string, hostId: string | null): void => {
		setSessionHostMap(current => {
			const next = setSessionHost(current, sessionId, hostId);
			if (next !== current) {
				sessionHostMapRef.current = next;
				saveSessionHostMap(localStorage, next);
			}
			return next;
		});
	}, []);
	const sessionRpcFor = useCallback((sessionId?: string | null): RpcClient | null => {
		const hostId = sessionId ? sessionHostMapRef.current[sessionId] : undefined;
		if (hostId && hostId !== activeTargetIdRef.current) {
			const pooled = nodePoolRef.current?.getClient(hostId);
			return (pooled as unknown as RpcClient | null) ?? null;
		}
		return rpcRef.current;
	}, []);
	const [locationGuide, setLocationGuide] = useState<{
		projectName: string;
		defaultPath: string;
		host: LocationGuideHost;
	} | null>(null);
	const pendingHostActionRef = useRef<
		| { kind: "openSession"; hostId: string; sessionId: string }
		| { kind: "newSession"; hostId: string; cwd: string }
		| null
	>(null);
	useEffect(() => {
		const pool = new NodeConnectionPool({
			connectTimeoutMs: 6000,
			clientFactory: (urls, opts, nodeId) => {
				const client = new RpcClient(urls, opts);
				if (nodeId && nodeId !== LOCAL_TARGET_ID) {
					setLocalAgentsCacheScope(client, nodeId);
				}
				return client as unknown as NodeRpcLike;
			},
		});
		nodePoolRef.current = pool;
		const previousPoolStates = new Map<string, string>();
		const offSnap = pool.subscribe(entries => {
			const next: Record<string, string> = {};
			for (const entry of entries) {
				next[entry.id] = entry.state;
				const previous = previousPoolStates.get(entry.id);
				if (previous && previous !== "open" && entry.state === "open") {
					void refreshSecondaryHostRef.current(entry.id);
				}
				previousPoolStates.set(entry.id, entry.state);
			}
			setPoolStates(next);
		});
		const bgRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
		const scheduleBgHostRefresh = (nodeId: string): void => {
			const existing = bgRefreshTimers.get(nodeId);
			if (existing) clearTimeout(existing);
			bgRefreshTimers.set(
				nodeId,
				setTimeout(() => {
					bgRefreshTimers.delete(nodeId);
					void refreshSecondaryHostRef.current(nodeId);
				}, 800),
			);
		};
		const offEvents = pool.onNodeEvent((nodeId, event) => {
			if (nodeId === activeRemoteHostIdRef.current) {
				const client = pool.getClient(nodeId) as unknown as RpcClient | null;
				if (client) handleStreamEventRef.current(client, event);
				return;
			}
			if (shouldRefreshSecondaryHostOnEvent(event)) {
				scheduleBgHostRefresh(nodeId);
			}
		});
		return () => {
			for (const timer of bgRefreshTimers.values()) clearTimeout(timer);
			bgRefreshTimers.clear();
			offSnap();
			offEvents();
			pool.dispose();
			nodePoolRef.current = null;
		};
	}, []);
	useEffect(() => {
		nodePoolRef.current?.syncTargets(connTargets);
		setMultiHostIndex(current => {
			const next = pruneMultiHostIndex(current, connTargets);
			if (next !== current) saveMultiHostIndex(localStorage, next);
			return next;
		});
	}, [connTargets]);
	const updateMultiHostIndex = useCallback((updater: (current: MultiHostIndex) => MultiHostIndex): void => {
		setMultiHostIndex(current => {
			const next = updater(current);
			if (next !== current) saveMultiHostIndex(localStorage, next);
			return next;
		});
	}, []);
	const handleActiveProjectsLoaded = useCallback(
		(projects: WorkspaceProject[], sourceRpc: RpcClient): void => {
			const ownerId = rpcHostIdRef.current.get(sourceRpc);
			if (!ownerId) {
				pendingProjectsMirrorRef.current = { rpc: sourceRpc, projects };
				return;
			}
			const ownerRow = connTargetsRef.current.find(row => row.id === ownerId);
			if (!ownerRow) return;
			updateMultiHostIndex(current =>
				upsertHostSnapshot(current, ownerRow, {
					state: "online",
					projects,
					error: null,
					updatedAt: Date.now(),
				}),
			);
			// Phase 2: hydrate persisted ProjectHostSetup entries from the resident
			// daemon's projects.json while keeping any legacy local-only entries.
			if (ownerId === LOCAL_TARGET_ID) {
				const daemonSetups: ProjectHostSetup[] = [];
				const seen = new Set<string>();
				for (const proj of projects) {
					const key = proj.name.trim().toLowerCase();
					for (const setup of proj.hostSetups ?? []) {
						const token = `${key}::${setup.hostId}`;
						if (seen.has(token)) continue;
						seen.add(token);
						daemonSetups.push({
							projectKey: key,
							displayName: proj.name,
							hostId: setup.hostId,
							path: setup.path,
							...(setup.defaultEngine ? { defaultEngine: setup.defaultEngine } : {}),
							...(setup.defaultModel ? { defaultModel: setup.defaultModel } : {}),
							updatedAt: setup.updatedAt ?? 0,
						});
					}
				}
				if (daemonSetups.length > 0) {
					setProjectBindings(current => {
						const merged = [...daemonSetups];
						for (const row of current) {
							if (!seen.has(`${row.projectKey}::${row.hostId}`)) merged.push(row);
						}
						projectBindingsRef.current = merged;
						saveProjectHostSetups(localStorage, merged);
						return merged;
					});
				}
			}
		},
		[updateMultiHostIndex],
	);
	const applyCreatedProject = useCallback((result: WorkspaceMutationResult): void => {
		const root = result.workspace.root;
		setProject(root);
		try {
			localStorage.setItem("musepi-gui-project", root);
		} catch {
			// Storage unavailable: the registry still owns the project.
		}
		window.dispatchEvent(new CustomEvent("musepi-gui-project-added", { detail: root }));
		window.dispatchEvent(new CustomEvent("musepi-gui-projects-changed"));
	}, []);
	// Pending ask question (TUI ask parity): the agent asked mid-run and the
	// daemon pushed an ask-request envelope — the AskCard answers it via
	// session.askAnswer. Tagged with the OWNING session: asks raised in
	// other sessions are recorded too (the cross-session guard drops every
	// other envelope kind), but the card only shows for the session it
	// belongs to.
	// A queue, not a slot: the daemon can park several questions at once (a
	// background ask plus one raised later), and hiding the second behind the
	// first strands it. Ordered oldest-first; answering removes one.
	const [pendingAsks, setPendingAsks] = useState<Array<AskRequest & { sessionId?: string }>>([]);
	// answerAsk is memoized on selectedId only — the ref keeps the current
	// queue reachable without rebuilding the callback.
	const pendingAsksRef = useRef<Array<AskRequest & { sessionId?: string }>>([]);
	pendingAsksRef.current = pendingAsks;

	/** Insert/replace one ask in the queue, keeping arrival order. A NEW ask
	 *  clears any stale completion toast for the same session, and raises a
	 *  stamped centre note (meta.askRequestId) so it can be answered from the
	 *  notification centre — unless the user is already focused on that exact
	 *  session where the interactive AskCard just opened directly above the
	 *  composer (Slack/Linear/OpenCode parity: no redundant corner toast). */
	const upsertPendingAsk = useCallback((next: AskRequest & { sessionId?: string }): void => {
		const isNew = !pendingAsksRef.current.some(item => item.requestId === next.requestId);
		setPendingAsks(current => {
			const existing = current.findIndex(item => item.requestId === next.requestId);
			if (existing < 0) return [...current, next];
			const copy = [...current];
			copy[existing] = next;
			return copy;
		});
		registerPendingAsk(next);
		if (next.sessionId) {
			dismissSessionCompletionToast(next.sessionId);
		}
		if (isNew) {
			const viewingFocusedSession =
				next.sessionId !== undefined &&
				next.sessionId === dockSessionIdRef.current &&
				!documentUnfocused(typeof document === "undefined" ? undefined : document);
			const askBot = companionBotFor(
				next.sessionId ? sessionMetaRef.current.get(next.sessionId)?.agentRole : undefined,
				botIdentitiesRef.current,
				botPhotosRef.current,
			);
			void (
				window as unknown as { electronAPI?: { petActivity?(payload: unknown): Promise<unknown> } }
			).electronAPI?.petActivity?.({
				ask: {
					requestId: next.requestId,
					title: next.title,
					sessionId: next.sessionId,
					mode: next.mode,
					options: next.options,
					...(askBot ? { bot: askBot } : {}),
				},
			});
			if (viewingFocusedSession && !notifyWhileFocused()) return;
			const extraQuestions = (next.questions ?? [])
				.slice(1)
				.map(q => q.header?.trim() || q.question.trim())
				.filter(Boolean);
			dispatchNotification(
				"question",
				{ lastMessage: next.title },
				{
					sessionId: next.sessionId,
					meta: { askRequestId: next.requestId },
					details: extraQuestions.length > 0 ? extraQuestions.join(" · ") : undefined,
					dedupeKey: `ask:${next.sessionId ?? "?"}:${next.requestId}`,
				},
			);
		}
	}, []);
	/** Drop one ask (answered here or settled by another device), clearing its
	 *  live toast and notification centre row to match approval cleanup. */
	const removePendingAsk = useCallback((requestId: string): void => {
		const removed = pendingAsksRef.current.find(item => item.requestId === requestId);
		const key = `ask:${removed?.sessionId ?? "?"}:${requestId}`;
		setPendingAsks(current => current.filter(item => item.requestId !== requestId));
		unregisterPendingAsk(requestId);
		removeNotificationHistoryBySource(key);
		dismissActionToastSource(key);
		void (
			window as unknown as { electronAPI?: { petActivity?(payload: unknown): Promise<unknown> } }
		).electronAPI?.petActivity?.({ dismissAsk: requestId });
	}, []);
	// MCP authorization card: one parked browser grant per session. It stays
	// until the daemon reports a terminal state, so the settling frame carries
	// the reason the call failed instead of the card vanishing silently.
	const [pendingMcpAuth, setPendingMcpAuth] = useState<
		| (McpAuthRequest & { sessionId?: string; state?: "pending" | "success" | "error" | "cancelled"; error?: string })
		| null
	>(null);
	// daimon-canvas jump from chat: board id to open after the view swap.
	const [boardJumpId, setBoardJumpId] = useState<string | null>(null);
	/** 任务中心跳转目标任务 id（会话内 schedule_task 卡片 → 任务中心）。 */
	const [scheduledJumpId, setScheduledJumpId] = useState<string | null>(null);
	const [scheduledNewBot, setScheduledNewBot] = useState<{ botId: string; nonce: number } | null>(null);
	const [settingsOpen, setSettingsOpen] = useState(false);
	useEffect(() => {
		setViewedNotifySession(settingsOpen ? null : selectedId);
		return () => setViewedNotifySession(null);
	}, [selectedId, settingsOpen]);
	useEffect(() => {
		const api = window.electronAPI as
			{ onNotificationActivated?: (cb: (detail: { sessionId?: string }) => void) => () => void } | undefined;
		if (!api?.onNotificationActivated) return;
		return api.onNotificationActivated(detail => {
			if (typeof detail.sessionId === "string" && detail.sessionId.length > 0) {
				openNotificationSession(detail.sessionId);
			}
		});
	}, []);
	const [boardOpen, setBoardOpen] = useState(false);
	const [scheduledOpen, setScheduledOpen] = useState(false);
	const [capabilityOpen, setCapabilityOpen] = useState(false);
	// Warm the build-split deferred stylesheet in cache without activating its
	// rules in CSSOM on the cold chat screen; activate before painting any lazy
	// destination surface.
	useEffect(() => {
		if (typeof window === "undefined" || window.location?.protocol !== "file:") return;
		preloadLazyStylesheet(DEFERRED_DESKTOP_CSS_ID, DEFERRED_DESKTOP_CSS_PATH);
	}, []);
	useLayoutEffect(() => {
		if (!settingsOpen && !boardOpen && !scheduledOpen && !capabilityOpen) return;
		if (typeof window === "undefined" || window.location?.protocol !== "file:") return;
		void ensureLazyStylesheet(DEFERRED_DESKTOP_CSS_ID, DEFERRED_DESKTOP_CSS_PATH);
	}, [settingsOpen, boardOpen, scheduledOpen, capabilityOpen]);
	// Built-in destinations whose page is plugin-owned (keyed main seats). The
	// gates read the light nav metadata (`slotKeys`) as soon as the socket
	// opens, so the rail shows the row on its first frame; the compiled
	// component still arrives with the full registry payload.
	const capabilityAvailable = useSlotClaimed(uiRpc, MAIN_SLOT, MAIN_CAPABILITY_KEY);
	// Artifacts library page is plugin-owned (panel-artifacts, keyed main):
	// the destination exists only while its contribution resolves.
	const artifactsPageAvailable = useSlotClaimed(uiRpc, MAIN_SLOT, MAIN_ARTIFACTS_KEY);
	// Board page is plugin-owned (board-page, keyed main): the destination
	// exists only while its contribution resolves.
	const boardAvailable = useSlotClaimed(uiRpc, MAIN_SLOT, MAIN_BOARD_KEY);
	// Scheduled-tasks page is plugin-owned (scheduled-tasks, keyed main):
	// the destination exists only while its contribution resolves.
	const scheduledAvailable = useSlotClaimed(uiRpc, MAIN_SLOT, MAIN_SCHEDULED_KEY);
	// PR-board page is plugin-owned (pr-board, keyed main): the destination
	// exists only while its contribution resolves.
	const prBoardAvailable = useSlotClaimed(uiRpc, MAIN_SLOT, MAIN_PRBOARD_KEY);
	// Settings shell is plugin-owned (settings-shell package, settings.shell
	// slot): preload its module at boot so the first open renders sync from
	// the component cache instead of flashing blank through the import.
	const settingsShellComponents = useSlotComponents(uiRpc, SETTINGS_SHELL_SLOT);
	useEffect(() => {
		preloadSlotModules(settingsShellComponents);
	}, [settingsShellComponents]);
	/** The task center's second-tier panel is Cordis-owned
	 *  (`sidebar.panel.scheduled`), no host fallback: while the registry is
	 *  not ready (or the plugin is disabled / fails to compile) the slot
	 *  stays empty — the destination page gates on its own contribution. */
	const sidebarPanels = useSlotComponentsByPrefix(uiRpc, SIDEBAR_PANEL_SLOT_PREFIX);
	const scheduledPanelContribution = selectSidebarPanelComponent(sidebarPanels, "scheduled");
	/** The capability center owns the same slot with its own Cordis contribution
	 *  (`sidebar.panel.capability`), likewise with no built-in fallback. */
	const capabilityPanelContribution = selectSidebarPanelComponent(sidebarPanels, "capability");
	/** The getting-started checklist floats from the rail capsule instead of
	 *  docking (`sidebar.panel.gettingStarted`); no built-in fallback — the
	 *  capsule renders only while this resolves. */
	const gettingStartedContribution = selectSidebarPanelComponent(sidebarPanels, "gettingStarted");
	/** Destinations a plugin contributed (`extensions.list.destinations`). An
	 *  older daemon omits the field, which reads as no contributions. */
	const contributedDestinations = useExtensionDestinations(uiRpc);
	/** Navigation metadata (W488 light `extensions.nav`, mirrored in the
	 *  light/full `extensions.list` responses) — the UI-ready gate's registry
	 *  fact. It lands well before the compiled slot payloads; the surface probe
	 *  still waits for the real chat/panel modules to mount. Older daemons fill
	 *  the same `meta` from `extensions.list`, so this works both ways. */
	const navData = useExtensionNav(uiRpc);
	const registryLoaded = navData !== null;
	/** The plugin destination the user selected, if any. Its own panel is the
	 *  surface — a plugin destination has no page of its own. */
	const [contributedDestinationId, setContributedDestinationId] = useState<string | null>(() => {
		const storage = safeLocalStorage();
		return readStartupMode(storage) === "restore" ? initialDestinationForPersistedLane(storage) : null;
	});
	/** How many bots exist (`bot.list`), or null until the first read lands.
	 *  The bot lane's first-run page is a claim about the LIST, not about
	 *  whether a chat is open: `selectedId` is the open session, so keying the
	 *  page on it showed "还没有 bot" beside a populated lane. */
	const [botCount, setBotCount] = useState<number | null>(null);
	/** Computer-use holders as the daemon reports them, with identity/activity
	 *  fields for the hidden real-avatar capture (#W559). The OS capsule itself
	 *  only receives render fields + a verified PNG data URL. */
	const [cuaHolders, setCuaHolders] = useState<CuaHolderEntry[]>([]);
	const [cuaAvatars, setCuaAvatars] = useState<Record<string, CuaAvatarCapture>>({});
	/** Bot identities by id (#W341): face/tint source for the bot-lane tab
	 *  strip and the minimal header title. Filled by the same bot.list read
	 *  that counts the roster; a failed read keeps the last map. */
	const [botIdentities, setBotIdentities] = useState<
		ReadonlyMap<string, { name: string; avatar?: string; color?: string }>
	>(new Map());
	const botIdentitiesRef = useRef(botIdentities);
	botIdentitiesRef.current = botIdentities;
	// Photo faces are fetched on demand (`bot.avatarRead`): the live toast deck
	// and the desktop pet's conversation cards both carry these faces, and the
	// pet effect reads them through a ref (its closure is register-once).
	const botPhotoIds = useMemo(
		() => [...botIdentities.entries()].filter(([, ident]) => isPhotoAvatar(ident.avatar)).map(([id]) => id),
		[botIdentities],
	);
	const botPhotos = useBotPhotos(rpc, botPhotoIds);
	const holderPhotoIds = useMemo(
		() =>
			cuaHolders
				.filter(entry => entry.botId !== "" && entry.botKnown !== false && isPhotoAvatar(entry.avatar))
				.map(entry => entry.botId),
		[cuaHolders],
	);
	const holderPhotos = useBotPhotos(rpc, holderPhotoIds);
	const holderPhotosRef = useRef(holderPhotos);
	holderPhotosRef.current = holderPhotos;
	const holderPhotoKey = holderPhotoIds.map(id => `${id}:${cuaPhotoFingerprint(holderPhotos[id])}`).join(",");
	const holderPhotoMap = useMemo(() => {
		const out: Record<string, string> = {};
		for (const id of holderPhotoIds) {
			const src = holderPhotosRef.current[id];
			if (src) out[id] = src;
		}
		return out;
		// holderPhotoKey captures photo content changes without re-running on
		// every streaming render (useBotPhotos returns a fresh object).
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [holderPhotoIds, holderPhotoKey]);
	const onCuaAvatarCaptured = useCallback((capture: CuaAvatarCapture): void => {
		setCuaAvatars(prev => {
			const current = prev[capture.botId];
			if (
				current &&
				current.signature === capture.signature &&
				current.dataUrl === capture.dataUrl &&
				current.state === capture.state &&
				current.preset === capture.preset
			) {
				return prev;
			}
			return { ...prev, [capture.botId]: capture };
		});
	}, []);
	const botPhotosRef = useRef(botPhotos);
	botPhotosRef.current = botPhotos;
	const botPhotoKey = botPhotoIds.map(id => `${id}:${botPhotos[id] ? "1" : "0"}`).join(",");
	useEffect(() => {
		// Roster / photos land after the pet's first push on a cold boot: refresh
		// the cards once they do instead of waiting for the 15s poll.
		petPushRef.current?.();
	}, [botIdentities, botPhotoKey]);
	/** Live notification cards: stamp a bot sender (`meta.member`) with its
	 *  own face and tinted name, exactly like the bell row it becomes. */
	const resolveToastBotSender = useCallback(
		(botId: string) => {
			const ident = botIdentities.get(botId);
			if (!ident) return undefined;
			const face = faceOf({ id: botId, avatar: ident.avatar });
			const tint = ident.color?.trim() || tintFromText(ident.name || botId);
			return {
				label: ident.name,
				color: tint,
				avatar: (
					<span className="gui-notification-avatar" aria-hidden="true">
						<AgentAvatar
							state="listening"
							size={20}
							preset={face.preset}
							seed={face.seed}
							style={face.style}
							tint={tint}
							photoSrc={botPhotos[botId]}
						/>
					</span>
				),
			};
		},
		[botIdentities, botPhotos],
	);
	const readBotCount = useCallback(async (client: RpcClient | null): Promise<number | null> => {
		if (!client) return null;
		try {
			const list = await client.request<unknown[]>("bot.list", {});
			if (!Array.isArray(list)) return 0;
			setBotIdentities(
				new Map(
					list
						.filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
						.filter(row => typeof row.id === "string")
						.map(row => [
							row.id as string,
							{
								name: typeof row.name === "string" ? row.name : (row.id as string),
								avatar: typeof row.avatar === "string" && row.avatar ? row.avatar : undefined,
								color: typeof row.color === "string" && row.color.trim() ? row.color.trim() : undefined,
							},
						]),
				),
			);
			return list.length;
		} catch {
			// A failed read is not an answer: the last known count stands rather
			// than the lane claiming it is empty.
			return null;
		}
	}, []);
	// The lane's own list is the only authority on "how many bots", so the
	// shell reads the same route the panel polls and refreshes on the broadcast
	// — one fact, one owner. A failed read keeps the last answer: a dropped
	// socket must not flip a populated lane back to its first-run page.
	useEffect(() => {
		let alive = true;
		const load = (): void => {
			void readBotCount(rpc).then(count => {
				if (alive && count !== null) setBotCount(count);
			});
		};
		load();
		const off = rpc?.addEventListener?.(event => {
			const payload = event.payload as { type?: string } | undefined;
			if (payload?.type === "bots.changed") load();
		});
		return () => {
			alive = false;
			off?.();
		};
	}, [rpc, readBotCount]);
	// Push active desktop theme preferences to the connected daemon so paired
	// mobile/Harmony clients follow desktop appearance choices.
	useEffect(() => {
		if (!rpc) return;
		let lastPushedJson: string | null = null;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const pushNow = (): void => {
			const snapshot = readDesktopThemePreferenceSnapshot();
			if (!snapshot) return;
			const serialized = JSON.stringify(snapshot);
			if (serialized === lastPushedJson) return;
			lastPushedJson = serialized;
			void rpc.request("themes.setPreference", snapshot).catch(() => {
				// Older daemon without themes.setPreference — ignore silently.
			});
		};
		const schedulePush = (): void => {
			if (timer !== null) clearTimeout(timer);
			timer = setTimeout(() => {
				timer = null;
				pushNow();
			}, 150);
		};
		pushNow();
		window.addEventListener("musepi-ui-theme-changed", schedulePush);
		return () => {
			if (timer !== null) clearTimeout(timer);
			window.removeEventListener("musepi-ui-theme-changed", schedulePush);
		};
	}, [rpc]);
	const [prBoardOpen, setPrBoardOpen] = useState(false);
	// 产物 library page (left rail 产物): the workspace scan at page width,
	// twin of the right panel's artifacts surface. A jump dir from the
	// panel's browse-all preselects one artifact on arrival.
	const [artifactsOpen, setArtifactsOpen] = useState(false);
	const [artifactsJumpDir, setArtifactsJumpDir] = useState<string | null>(null);
	// Exact library item to open when landing on the 资料库 page from a chat
	// library card (`musepi-open-library`) or an app deep link (`musepi-open-app`).
	const [libraryJumpId, setLibraryJumpId] = useState<string | null>(null);
	// Notifications page: the bell's "open inbox" and the rail's entry both land
	// here. A shell destination rather than a modal, so a reader can keep a note
	// open while switching to the session that produced it.
	const [notificationsOpen, setNotificationsOpen] = useState(false);
	// Cron-run notifications: poll cron.list while the app is up; a run that
	// settles leaves a note in the notification center and a pet bubble, and the
	// sidebar 例行任务 button glows for a while (visible without any notification
	// permission).
	const [cronGlow, setCronGlow] = useState(false);
	const cronSeenAtRef = useRef<number | undefined>(readCronSeenAt());
	const cronGlowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		const poll = (): void => {
			void rpc
				.request<{
					tasks?: { id: string; name?: string; silent?: boolean }[];
					runs?: {
						id: string;
						taskId: string;
						status: string;
						startedAt: number;
						finishedAt?: number;
						error?: string;
						/** What the run last said, recorded by the daemon. */
						summary?: string;
						/** The conversation it landed in, for the note's jump. */
						sessionId?: string;
					}[];
				}>("cron.list", {})
				.then(res => {
					if (!alive) return;
					// The mark is persisted, so a run that settled while the app was
					// closed is still news on the next launch — once per task, since
					// several runs of one routine share a deck. The first observation
					// of a profile adopts what is already there instead of replaying it.
					// A silent routine still runs in its conversation; it just does not
					// announce. The flag lives on the task, so it survives restarts.
					const silentIds = new Set((res?.tasks ?? []).filter(t => t.silent === true).map(t => t.id));
					const observation = observeCronRuns(res?.runs ?? [], cronSeenAtRef.current, Date.now(), silentIds);
					cronSeenAtRef.current = observation.mark;
					saveCronSeenAt(observation.mark);
					if (observation.fresh.length === 0) return;
					// Notify with the task's NAME, not its id — "cron-abc finished"
					// tells the user nothing.
					const nameById = new Map((res?.tasks ?? []).map(t => [t.id, t.name]));
					for (const run of observation.fresh) {
						const taskName = nameById.get(run.taskId) ?? run.taskId ?? t("settings.scheduledTasks");
						// One note per run, not the shared "completion" toast: the note
						// says which routine ran and what it said, groups by task, and
						// carries the conversation so its detail can open it.
						dispatchScheduledRun(
							scheduledRunNote({
								taskId: run.taskId,
								taskName: nameById.get(run.taskId),
								runId: run.id,
								status: run.status,
								error: run.error,
								summary: run.summary,
								sessionId: run.sessionId,
								// A title, not a place: an unnamed task's note reads
								// "Scheduled task", the same word the origin filter uses.
								fallbackTitle: t("shell.notificationOriginCron"),
								fallbackBody: t("tools.scheduledTasksCompleted"),
							}),
						);
						if (run.status === "error") {
							dispatchCompanionActivity("error", `${taskName}${run.error ? ` · ${run.error}` : ""}`);
						} else {
							dispatchCompanionActivity("completed", `${t("tools.scheduledTasksCompleted")}: ${taskName}`);
						}
					}
					// Glow the sidebar 例行任务 button for 20s.
					setCronGlow(true);
					if (cronGlowTimerRef.current) clearTimeout(cronGlowTimerRef.current);
					cronGlowTimerRef.current = setTimeout(() => alive && setCronGlow(false), 20_000);
				})
				.catch(() => {});
		};
		poll();
		const timer = setInterval(() => {
			if (!document.hidden) poll();
		}, 20_000);
		const onVisible = (): void => {
			if (!document.hidden) poll();
		};
		document.addEventListener("visibilitychange", onVisible);
		// crons.changed (run finished/failed, task edits) → check immediately
		// instead of waiting for the next poll tick.
		const off = onDaemonEvent(rpc, "crons.changed", poll);
		return () => {
			alive = false;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisible);
			off();
			if (cronGlowTimerRef.current) clearTimeout(cronGlowTimerRef.current);
		};
	}, [rpc]);
	// Welcome 预设 chip 选项:modes.list 一次拉取 + modes.changed 即时刷新.
	// Fallback: if modes.list fails/returns empty the preset chip must still
	// render (the builtin 4 are always valid) instead of vanishing — the load
	// error is surfaced to the console so the real cause stays visible.
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		const load = (): void => {
			void rpc
				.request<{ modes: { id: string; label: string }[] } | null>("presets.list", {})
				.then(res => {
					if (!alive) return;
					const modes = res?.modes;
					const visible = Array.isArray(modes) ? modes.filter(mode => mode.id !== "creator") : [];
					setWelcomeModes(visible.length > 0 ? visible : WELCOME_MODES_FALLBACK);
				})
				.catch(err => {
					console.warn("[gui] modes.list failed; falling back to builtin modes", err);
					if (alive) setWelcomeModes(WELCOME_MODES_FALLBACK);
				});
			void rpc
				.request<{ id: string }>("presets.getDefault", {})
				.then(res => {
					if (alive) setWelcomeModeId(res.id === "creator" ? "work" : res.id);
				})
				.catch(() => {});
		};
		load();
		const off = onDaemonEvent(rpc, "presets.changed", load);
		return () => {
			alive = false;
			off();
		};
	}, [rpc]);
	// 托管浏览器桥:桥绑定后把真实端口推给 daemon —— agent 的 browser 工具
	// 据此默认接管右栏内置浏览器(用户显式设过 browser.gui 时以设置为准)。
	useEffect(() => {
		if (!rpc) return;
		return watchManagedBrowserBridge(rpc);
	}, [rpc]);
	// Board / scheduled / chat surface swap with the same blur transition
	// as the board home ↔ collection swap (150ms leave blur, 300ms enter).
	const [leavingView, setLeavingView] = useState<
		"board" | "scheduled" | "capability" | "prboard" | "artifacts" | "notifications" | "chat" | null
	>(null);
	// 能力中心当前 tab（受控：CapabilityCenterPage 始终挂载，切 tab 只改
	// 这里，页面内部不再各自 useState(initialTab)——否则人在能力中心时经
	// 侧边栏悬停菜单点另一个 tab 只更新了 state、组件不重挂载，永远不跳）。
	// musepi-open-capability 事件的可选 detail.tab 载荷与侧边栏悬停菜单都写这里。
	const [capabilityTab, setCapabilityTab] = useState<"skills" | "plugins" | "marketplace">("skills");
	// 插件页模式（管理面/全部库存）：设置深链写入这里、能力中心插件页切换回写；
	// 侧栏计数锚在管理面口径，所以库存模式不改计数来源。
	const [capabilityPluginsMode, setCapabilityPluginsMode] = useState<"manage" | "inventory">("manage");
	const swapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const viewSwapRef = useRef(
		(
			_to: "board" | "scheduled" | "capability" | "prboard" | "artifacts" | "notifications" | "chat",
			_destinationId?: string,
		): void => {},
	);
	const startNewTaskRef = useRef((_memoryMode?: SessionMemoryMode): void => {});
	useEffect(() => {
		const onOpenBoard = (e: Event) => {
			const id = (e as CustomEvent<{ id?: string }>).detail?.id;
			if (!id) return;
			setBoardJumpId(id);
			viewSwapRef.current("board");
		};
		window.addEventListener("musepi-open-board", onOpenBoard);
		// 会话内 schedule_task 卡片（issue #11）：跳到任务中心并选中该任务。
		const onOpenScheduledTask = (e: Event) => {
			const detail = (e as CustomEvent<{ id?: string; newBotId?: string; nonce?: number }>).detail;
			if (detail?.newBotId) {
				setScheduledNewBot({ botId: detail.newBotId, nonce: detail.nonce ?? Date.now() });
				setScheduledJumpId(null);
			} else if (detail?.id) {
				setScheduledJumpId(detail.id);
			} else {
				return;
			}
			viewSwapRef.current("scheduled");
		};
		window.addEventListener("musepi-open-scheduled-task", onOpenScheduledTask);
		// 设置 → 扩展控制中心概览的 CTA（设计稿 07 底部互跳）：开一级能力中心。
		// detail.tab 是可选载荷（＋市场卡 M3.7d：跳市场 tab）；无载荷的旧
		// 调用方保持默认 skills tab。
		const onOpenCapability = (e: Event): void => {
			if (!capabilityAvailable) return;
			const detail = (e as CustomEvent<{ tab?: string; pluginsMode?: string }>).detail;
			setCapabilityTab(detail?.tab === "marketplace" || detail?.tab === "plugins" ? detail.tab : "skills");
			if (detail?.pluginsMode === "inventory" || detail?.pluginsMode === "manage") {
				setCapabilityPluginsMode(detail.pluginsMode);
			}
			viewSwapRef.current("capability");
		};
		window.addEventListener("musepi-open-capability", onOpenCapability);
		// The right panel's 浏览全部 (and any artifact card that names its
		// library entry): land on the library page, preselecting the dir.
		const onOpenArtifacts = (e: Event) => {
			const dir = (e as CustomEvent<{ dir?: string }>).detail?.dir;
			setArtifactsJumpDir(typeof dir === "string" && dir ? dir : null);
			setLibraryJumpId(null);
			viewSwapRef.current("artifacts");
		};
		window.addEventListener("musepi-open-artifacts-page", onOpenArtifacts);
		// Library cards in the transcript (W475) and any other caller: open the
		// library page on the exact item id (`app:…`, `artifact:…`, `file:…`,
		// `board:…`). The page selects it (or opens the board destination).
		const onOpenLibrary = (e: Event) => {
			const id = (e as CustomEvent<{ id?: string }>).detail?.id;
			setLibraryJumpId(typeof id === "string" && id ? id : null);
			setArtifactsJumpDir(null);
			viewSwapRef.current("artifacts");
		};
		window.addEventListener("musepi-open-library", onOpenLibrary);
		// App deep links / installed-app open (W474): `{ appId }` lands on `app:<id>`.
		const onOpenApp = (e: Event) => {
			const appId = (e as CustomEvent<{ appId?: string }>).detail?.appId;
			if (typeof appId !== "string" || !appId) return;
			setLibraryJumpId(`app:${appId}`);
			setArtifactsJumpDir(null);
			viewSwapRef.current("artifacts");
		};
		window.addEventListener("musepi-open-app", onOpenApp);
		// The bell's "open inbox" lives in the header, the page in this shell:
		// the same window event seam the destinations above use.
		const unsubscribeNotices = subscribeNotificationInboxRequest(() => viewSwapRef.current("notifications"));
		// A note's "fix with agent" hands its text to the composer and asks for
		// the chat surface; the shell owns which session that is.
		const unsubscribeNoticeChat = subscribeNotificationChatRequest(() => viewSwapRef.current("chat"));
		const unsubscribeNewChat = subscribeNewChatRequest(() => startNewTaskRef.current("persistent"));
		// A note that names its conversation opens THAT one. The shell owns which
		// session is focused, so the bell hands the id over rather than switching
		// by itself.
		//
		// Archiving is a local list edit, not a deletion: an archived session still
		// exists, so opening it from a note has to lift the archive first. Without
		// that the jump appears to do nothing, because the sidebar keeps the row
		// out of sight.
		const unsubscribeNoticeSession = subscribeNotificationSessionRequest(sessionId => {
			if (isSessionArchived(sessionId)) unarchiveSession(sessionId);
			void openSessionRef.current(sessionId);
		});
		return () => {
			unsubscribeNotices();
			unsubscribeNoticeChat();
			unsubscribeNewChat();
			unsubscribeNoticeSession();
			window.removeEventListener("musepi-open-board", onOpenBoard);
			window.removeEventListener("musepi-open-scheduled-task", onOpenScheduledTask);
			window.removeEventListener("musepi-open-capability", onOpenCapability);
			window.removeEventListener("musepi-open-artifacts-page", onOpenArtifacts);
			window.removeEventListener("musepi-open-library", onOpenLibrary);
			window.removeEventListener("musepi-open-app", onOpenApp);
		};
	}, [capabilityAvailable]);
	// Section the settings pane lands on (sidebar 技能 entry + welcome
	// composer 自定义补充 preselect).
	const [settingsSection, setSettingsSection] = useState<string | undefined>(undefined);
	// ⌘K settings result: the page to land on and the schema row to scroll to.
	// SettingsView resolves aliases and retries the row until its schema loads.
	const [settingsRow, setSettingsRow] = useState<{
		section: string;
		key: string;
		nonce: number;
		group?: string;
	} | null>(null);
	// Settings open/close rides the same blur transition as the board /
	// scheduled / chat swaps: the outgoing surface blurs out (150ms), then
	// the settings view (or the workspace) enters with its 300ms blur-in.
	const [leavingSettings, setLeavingSettings] = useState(false);
	const settingsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	/** The lane that was active before Settings took the surface; restored
	 *  only by Settings' own Back button (not by explicit navigation). */
	const settingsReturnDestinationRef = useRef<string | null>(null);
	const openSettings = useCallback(
		// `section` is deliberately `unknown`, not the section union: several
		// call sites hand this function straight to an event prop
		// (`onSettings={openSettings}`, `onClick={onOpenSettings}`), so React
		// passes a MouseEvent. It used to be stored as the active section
		// verbatim — SettingsView's content switch has no branch for an event
		// object, so the pane opened BLANK and only a nav click (a real id)
		// filled it in. Only known section names are accepted; everything else
		// (DOM event, undefined, retired id) means "land on the default section".
		// `rowKey` is the optional deep-link target inside the section (the
		// bot id for Settings → Bot): carried to the pane as the pending row
		// on BOTH the open and the in-shell switch paths.
		(section?: unknown, rowKey?: string, group?: string): void => {
			// Any page id or capability alias is valid: SettingsView resolves it and
			// falls back to the default page, so this layer only rejects non-strings
			// (a DOM event that reached an `onX={openSettings}` prop).
			const target = typeof section === "string" && section.length > 0 ? section : undefined;
			if ((target === "connectors" || target === "mcp") && capabilityAvailable) {
				setSettingsOpen(false);
				setLeavingSettings(false);
				setCapabilityTab("plugins");
				setCapabilityPluginsMode("manage");
				viewSwapRef.current("capability");
				if (rowKey) {
					window.dispatchEvent(new CustomEvent("musepi-focus-extension", { detail: { kind: "mcp", id: rowKey } }));
				}
				return;
			}
			setSettingsRow(null);
			// Settings takes the surface from every destination, including a
			// plugin one (its own page never renders behind the shell). The
			// latched destination is released when the shell commits, not at
			// request time: clearing it here made a lane → settings switch show
			// the workbench for the 150 ms blur-out window.
			const startedWith = contributedDestinationId;
			// Already inside the shell (overview quick links, in-shell deep
			// links): switch section in place through the row-nonce channel
			// the ⌘K jump uses — SettingsView only reads initialSection at
			// mount, so a bare setSettingsSection would not move it. The old
			// bare `if (settingsOpen) return` dropped every such dispatch,
			// which read as dead buttons on the overview page.
			const action = settingsOpenAction({ settingsOpen, leavingSettings }, target);
			if (action === "noop") return;
			if (action === "switch" && target !== undefined) {
				setSettingsSection(target);
				setSettingsRow({
					section: target,
					key: rowKey ?? "",
					nonce: Date.now(),
					...(group ? { group } : {}),
				});
				return;
			}
			// Blur the current surface out first (leavingView keeps it mounted).
			settingsReturnDestinationRef.current = startedWith;
			setLeavingView(
				boardOpen
					? "board"
					: scheduledOpen
						? "scheduled"
						: capabilityOpen
							? "capability"
							: prBoardOpen
								? "prboard"
								: artifactsOpen
									? "artifacts"
									: notificationsOpen
										? "notifications"
										: "chat",
			);
			clearTimeout(settingsTimerRef.current ?? undefined);
			settingsTimerRef.current = setTimeout(() => {
				settingsTimerRef.current = null;
				setLeavingView(null);
				setSettingsSection(target);
				if (target && (rowKey || group)) {
					setSettingsRow({
						section: target,
						key: rowKey ?? "",
						nonce: Date.now(),
						...(group ? { group } : {}),
					});
				} else {
					setSettingsRow(null);
				}
				setSettingsOpen(true);
				setContributedDestinationId(current => committedContributedDestination({ startedWith, current }));
			}, 150);
		},
		[
			boardOpen,
			scheduledOpen,
			capabilityOpen,
			prBoardOpen,
			artifactsOpen,
			notificationsOpen,
			settingsOpen,
			leavingSettings,
			contributedDestinationId,
		],
	);
	const closeSettings = useCallback(
		(restoreDestination = false): void => {
			if (!settingsOpen || leavingSettings) return;
			const restore =
				restoreDestination && contributedDestinationId === null ? settingsReturnDestinationRef.current : null;
			settingsReturnDestinationRef.current = null;
			setLeavingSettings(true);
			clearTimeout(settingsTimerRef.current ?? undefined);
			settingsTimerRef.current = setTimeout(() => {
				settingsTimerRef.current = null;
				setLeavingSettings(false);
				setSettingsOpen(false);
				if (restore !== null) {
					setContributedDestinationId(current => settingsReturnDestination({ saved: restore, current }));
				}
			}, 150);
		},
		[settingsOpen, leavingSettings, contributedDestinationId],
	);
	viewSwapRef.current = (
		to: "board" | "scheduled" | "capability" | "prboard" | "artifacts" | "notifications" | "chat",
		destinationId?: string,
	): void => {
		// An explicit navigation owns the destination: cancel any Settings
		// Back restoration that would otherwise override it when its timer fires.
		settingsReturnDestinationRef.current = null;
		// The destination latch stays on the outgoing surface until the swap
		// commits. Clearing it here made every lane → page switch fall through to
		// the workbench for the 150 ms leave window (the visible 会话 flash).
		const startedWith = contributedDestinationId;
		const from = boardOpen
			? "board"
			: scheduledOpen
				? "scheduled"
				: capabilityOpen
					? "capability"
					: prBoardOpen
						? "prboard"
						: artifactsOpen
							? "artifacts"
							: notificationsOpen
								? "notifications"
								: "chat";
		// A same-target call must still clear any stale leave state — a
		// leftover leavingView keeps the leave frame mounted at opacity 0
		// (forwards fill) and the surface appears blank. Settings can be open
		// ON TOP of the target view (openSettings keeps the underneath view
		// mounted), e.g. 扩展控制中心 CTA → capability while capability was
		// already the underneath view — closing settings IS the jump, so the
		// early return must not skip it.
		if (from === to) {
			setLeavingView(null);
			if (swapTimerRef.current) {
				clearTimeout(swapTimerRef.current);
				swapTimerRef.current = null;
			}
			closeSettings();
			return;
		}
		// A swap is a jump TO a surface, and settings sits ON TOP of whichever
		// surface is underneath — leaving it open would cover the destination
		// (a note's "go to chat" from the settings bell landed on a chat the
		// shell kept hidden). Every target closes it, chat included.
		closeSettings();
		setLeavingView(from);
		if (swapTimerRef.current) clearTimeout(swapTimerRef.current);
		swapTimerRef.current = setTimeout(() => {
			setLeavingView(null);
			setBoardOpen(to === "board");
			setScheduledOpen(to === "scheduled");
			setCapabilityOpen(to === "capability");
			setPrBoardOpen(to === "prboard");
			setArtifactsOpen(to === "artifacts");
			setNotificationsOpen(to === "notifications");
			// Reconcile the latch together with the target page flags. Leaving it
			// alone through the leave keeps the lane visible while it blurs out;
			// clearing only the destination this swap started from lets a lane
			// picked during the leave win, and a page-only plugin destination
			// (no panelId) latches here so its rail row reads active.
			setContributedDestinationId(current =>
				committedContributedDestination({ startedWith, current, targetId: destinationId }),
			);
		}, 150);
	};
	useEffect(() => {
		if (capabilityOpen && !capabilityAvailable) viewSwapRef.current("chat");
	}, [capabilityOpen, capabilityAvailable]);
	useEffect(() => {
		if (artifactsOpen && !artifactsPageAvailable) viewSwapRef.current("chat");
	}, [artifactsOpen, artifactsPageAvailable]);
	useEffect(() => {
		if (boardOpen && !boardAvailable) viewSwapRef.current("chat");
	}, [boardOpen, boardAvailable]);
	useEffect(() => {
		if (scheduledOpen && !scheduledAvailable) viewSwapRef.current("chat");
	}, [scheduledOpen, scheduledAvailable]);
	useEffect(() => {
		if (prBoardOpen && !prBoardAvailable) viewSwapRef.current("chat");
	}, [prBoardOpen, prBoardAvailable]);
	// Settings shell visible across the whole close transition (blur-out
	// 150ms before unmount). While active it REPLACES the main layout by
	// slot: the nav column fills the sidebar slot (.gui-settings-nav-slot)
	// and the content fills the chat column — the workspace keepers (sidebar
	// + chat surface) stay mounted underneath, display:none, so closing
	// restores the session view without a re-mount. Slot/keeper decisions:
	// lib/settings-shell.ts (contract-tested).
	// A page destination owns the surface (its own header and back path), so
	// the session panel folds away instead of describing a surface it does not
	// own. The rail's 首页 destination brings it back; nothing unmounts.
	// Task center is the exception: its left panel is a REAL second-tier panel
	// in the rail's sidebar slot (2026-11-08), not a column inside the page.
	// Keeping it through the 150ms swap frame avoids a blank slot mid-jump.
	const scheduledActive = scheduledOpen || leavingView === "scheduled";
	// Capability center keeps its own second-tier panel through the 150ms swap
	// frame too, so the sidebar slot never blanks out mid-jump (task center
	// parity). The destination is plugin-gated, but the panel has a built-in
	// fallback, so it does not depend on the registry being ready.
	const capabilityActive = capabilityOpen || leavingView === "capability";
	const pageDestinationActive =
		boardOpen || scheduledOpen || capabilityOpen || prBoardOpen || artifactsOpen || notificationsOpen;
	const shell = computeSettingsShellState({
		settingsOpen,
		leavingSettings,
		pageDestinationActive,
		scheduledPanelActive: scheduledActive,
		capabilityPanelActive: capabilityActive,
	});
	const settingsActive = shell.settingsActive;
	/** Settings owns the nav slot while open; all three panes stay mounted
	 *  underneath so their state survives the trip. */
	const scheduledPanelVisible = scheduledActive && !settingsActive;
	const capabilityPanelVisible = capabilityActive && !settingsActive;
	/** A destination with a real second-tier panel keeps the fold control and
	 *  the resize handle; board / PR still own a single-column surface. A plugin
	 *  destination only counts when the active descriptor actually declares a
	 *  `panelId`: a whole-column plugin page (PR board) latches the same
	 *  contributed id for its rail row but owns no panel, and reporting one
	 *  hid the header's collapsed spacer so the title ran under the controls. */
	const secondTierPanelVisible =
		scheduledPanelVisible ||
		capabilityPanelVisible ||
		contributedPanelActive(contributedDestinations, contributedDestinationId);
	// A floating panel is only meaningful while the docked one is closed.
	// Clearing the state here (not in a render branch) keeps hook order stable.
	const peekEligible = railPeekEligible({
		sideCollapsed,
		settingsActive,
		narrowSidebarOpen,
		narrowSidebar: sidebarDrawer,
	});
	useEffect(() => {
		if (!peekEligible) dispatchPeek({ type: "dismiss" });
	}, [peekEligible]);
	/** `data-panel` is the single CSS authority for which mounted pane shows:
	 *  docked destination, or the one panel whose rail button is hovered.
	 *
	 *  The docked id is the ACTIVE destination's own `panelId`, never a
	 *  host-side white list — so a built-in and a plugin destination resolve
	 *  their pane by the same descriptor field. `railDestinations`, built later
	 *  from those descriptors, is the rail's copy of the same answer. */
	const activeContributed = contributedDestinations.find(destination => destination.id === contributedDestinationId);
	const activeDestinationPanelId = settingsActive
		? null
		: activeContributed
			? (activeContributed.panelId ?? null)
			: scheduledActive
				? "scheduled"
				: capabilityActive
					? "capability"
					: boardOpen || prBoardOpen || artifactsOpen || notificationsOpen
						? null
						: contributedDestinationId !== null
							? // A contributed destination whose registration has not arrived
								// yet owns the column: keep the Sessions sidebar out of its frame
								// instead of flashing the home pane under the bot rail.
								null
							: "home";
	const pageSurfaceActive = pageDestinationActive || contributedDestinationId !== null;
	/** Resident contributed panes (W304): every registered plugin sidebar
	 *  panel stays mounted like the built-ins; `data-panel` alone decides
	 *  which one the slot promotes. The old single-mount form unmounted the
	 *  whole subtree on every destination change (poll/search/selection
	 *  restarted on return — the switch lag). Selecting a destination whose
	 *  plugin is disabled resolves nothing and the slot stays empty. */
	const activePanelId = resolveSidebarPanel({
		settingsActive,
		sideCollapsed,
		peekPanel,
		activePanelId: activeDestinationPanelId,
		pageDestinationActive: pageSurfaceActive,
	});
	// Promotion follows the RESOLVED panel (peek may name a pane the docked
	// destination does not), so the resident list is keyed off `activePanelId`.
	const residentContributedPanels = contributedSidebarPanels(sidebarPanels, activePanelId);
	// Nav metadata names a plugin destination's panelId before its compiled
	// sidebar bundle arrives; only a panel with a mounted pane counts as
	// docked for the header spacer (otherwise the bot title overlaps the
	// command capsule while the sidebar slot is still 0 px wide).
	const activePanelPresent = sidebarPanelPresent({
		panelId: activePanelId,
		hasScheduledPanel: scheduledPanelContribution !== undefined,
		hasCapabilityPanel: capabilityPanelContribution !== undefined,
		hasContributedPanel: panelId => selectSidebarPanelComponent(sidebarPanels, panelId) !== undefined,
	});
	const togglePanelId = resolveSidebarPanel({
		settingsActive,
		sideCollapsed: false,
		peekPanel: null,
		activePanelId: activeDestinationPanelId,
		pageDestinationActive: pageSurfaceActive,
	});
	// The interface follows the conversation (bot-lane-open): a lane chat
	// opened from anywhere but its own panel — palette, notification,
	// restore — still lands in the bot interface (lane panel left, no
	// header tabs), and a coder chat opened under the lane hands the shell
	// back to the workbench. Blocked while settings or a page destination
	// owns the shell; the flags are deps, so the sync resumes on close.
	const selectedSessionMeta = selectedId ? sessionMeta.get(selectedId) : undefined;
	const [dismissedInterruptedIds, setDismissedInterruptedIds] = useState<ReadonlySet<string>>(() => new Set());
	const selectedSessionInterrupted =
		selectedId !== null &&
		selectedSessionMeta?.status === "interrupted" &&
		!selectedSessionMeta?.working &&
		!dismissedInterruptedIds.has(selectedId);
	const selectedLaneKind = selectedSessionLaneKind({
		selectedId,
		roleId: selectedSessionMeta?.agentRole?.id,
		metaKnown: hasPublishedSessionMeta(selectedSessionMeta),
		seedRoleId: peekAgentRoleSeed(selectedId)?.id,
	});
	// The selection-time mirror of the destination sync below: commitSelection
	// (the scheduler's synchronous select hook) reads it to seed the chat's
	// lane and move the destination IN THE SAME BATCH as the pick, so the
	// first painted frame is already the conversation's own interface
	// instead of one workbench frame the effect then corrects (W301).
	const selectionSyncRef = useRef({ destinationId: contributedDestinationId, laneRegistered: false, blocked: false });
	selectionSyncRef.current = {
		destinationId: contributedDestinationId,
		laneRegistered: contributedDestinations.some(destination => destination.id === "bot"),
		blocked: settingsActive || pageDestinationActive,
	};
	useEffect(() => {
		const next = destinationForSelectedSession({
			kind: selectedLaneKind,
			destinationId: contributedDestinationId,
			laneRegistered: contributedDestinations.some(destination => destination.id === "bot"),
			blocked: settingsActive || pageDestinationActive,
		});
		if (next !== undefined) setContributedDestinationId(next);
	}, [selectedLaneKind, contributedDestinationId, contributedDestinations, settingsActive, pageDestinationActive]);
	// Each interface remembers its own scene (bot-lane-open): the workbench's
	// empty welcome or coder chat, the lane's landing or bot chat. Switching
	// interface restores the remembered scene instead of opening the other
	// lane's first/latest conversation — which cold-loaded a session nobody
	// had activated and stalled the switch. A ref, not state: landings read
	// it at click/entry time and nothing renders from it.
	const interfaceScenesRef = useRef<InterfaceScenes>(EMPTY_SCENES);
	useEffect(() => {
		interfaceScenesRef.current = recordInterfaceScene(interfaceScenesRef.current, {
			kind: selectedLaneKind,
			selectedId,
			destinationId: contributedDestinationId,
		});
	}, [selectedLaneKind, selectedId, contributedDestinationId]);
	// Persist the open session's lane role beside its id (see boot-restore.ts):
	// the next cold start can then paint the lane destination from its first
	// shell frame instead of starting on Sessions and switching when the
	// extension registry answers. A coder pick clears the lane hint.
	useEffect(() => {
		if (!selectedId) return;
		const storage = safeLocalStorage();
		if (!storage) return;
		if (selectedLaneKind === "lane") {
			const role = selectedSessionMeta?.agentRole ?? peekAgentRoleSeed(selectedId);
			if (role && isLaneRoleId(role.id)) writePersistedLaneRole(role, storage);
		} else if (selectedLaneKind === "coder") {
			writePersistedLaneRole(null, storage);
		}
	}, [
		selectedId,
		selectedLaneKind,
		selectedSessionMeta?.agentRole?.id,
		selectedSessionMeta?.agentRole?.name,
		selectedSessionMeta?.agentRole?.ownerId,
		selectedSessionMeta?.agentRole?.dm,
	]);
	/** Whether a remembered session still exists; an unread list proves nothing. */
	const rememberedSessionExists = (id: string): boolean =>
		sessionMetaRef.current.size === 0 || sessionMetaRef.current.has(id);
	// Cross-component navigation into a settings section (welcome composer
	// 自定义补充 chip): open the pane on the requested section.
	useEffect(() => {
		const onOpenSection = (e: Event): void => {
			const raw = (e as CustomEvent<string>).detail;
			if (raw === "browser:extensions" || raw === "browser:data") {
				writeBrowserSettingsTab(raw === "browser:data" ? "data" : "extensions");
				openSettings("browser");
				return;
			}
			// Any section id (optionally `section:group`) navigates (overview
			// quick links and attention actions dispatch general/model/connectors/
			// session-memory:memory … here): SettingsView resolves aliases and page
			// ids; the optional group is handed to the page as settingsSection.group.
			const target = splitSettingsTarget(raw);
			if (target.section) openSettings(target.section, undefined, target.group);
		};
		window.addEventListener("musepi-gui-open-settings-section", onOpenSection);
		return () => window.removeEventListener("musepi-gui-open-settings-section", onOpenSection);
	}, [openSettings]);
	// Bot deep link (the lane menu's 「设置」): open Settings → Bot with the
	// bot preselected through the same openSettings row channel — the bots
	// page claims the pending key as its selection instead of a scroll jump.
	useEffect(() => {
		const onOpenBotSettings = (e: Event): void => {
			const botId = (e as CustomEvent<string>).detail;
			if (typeof botId !== "string" || botId.length === 0) return;
			openSettings("bots", botId);
		};
		window.addEventListener("musepi-gui-open-bot-settings", onOpenBotSettings);
		return () => window.removeEventListener("musepi-gui-open-bot-settings", onOpenBotSettings);
	}, [openSettings]);
	// PR board local-worktree handoff: checkout succeeded → switch workspace
	// context to the linked worktree, start a fresh composer session, and
	// attach a compact PR reference card.
	useEffect(() => {
		const onOpenWorktreeSession = (event: Event): void => {
			const detail = (
				event as CustomEvent<{
					cwd?: string;
					branch?: string;
					number?: number;
					title?: string;
					url?: string;
					headRefName?: string;
					keepProject?: boolean;
					promptText?: string;
				}>
			).detail;
			const targetCwd = detail?.cwd?.trim();
			if (targetCwd && !detail?.keepProject) {
				setProject(targetCwd);
				try {
					localStorage.setItem("musepi-gui-project", targetCwd);
				} catch {
					// Storage unavailable; React state still owns the selection.
				}
				window.dispatchEvent(new CustomEvent("musepi-gui-project-added", { detail: targetCwd }));
				window.dispatchEvent(new CustomEvent("musepi-gui-projects-changed"));
			} else if (!targetCwd && !detail?.keepProject) {
				return;
			}
			startNewTaskRef.current("persistent");
			const text =
				detail?.promptText?.trim() ||
				(detail?.number
					? [
							`Continue work on PR #${detail.number}${detail.title ? `: ${detail.title}` : ""}`,
							detail.branch
								? `Branch: ${detail.branch}${detail.headRefName ? ` (head: ${detail.headRefName})` : ""}`
								: "",
							detail.url ? `URL: ${detail.url}` : "",
						]
							.filter(Boolean)
							.join("\n")
					: "");
			if (text) {
				window.setTimeout(() => {
					window.dispatchEvent(new CustomEvent("musepi-gui-quote-append", { detail: { text } }));
				}, 80);
			}
		};
		window.addEventListener("musepi-open-worktree-session", onOpenWorktreeSession);
		return () => window.removeEventListener("musepi-open-worktree-session", onOpenWorktreeSession);
	}, []);

	// Centralized deep link dispatcher (`app://...` / validated `file://...` from chat pills & cards).
	useEffect(() => {
		return subscribeDeepLink(link => {
			void deepLinkRegistry.resolve(link.normalized, {
				openSettings: (section, options) => {
					openSettings(section, options?.projectId ?? options?.highlight, options?.group);
				},
				openProject: (projectId, tab) => {
					openSettings("project", projectId, tab);
				},
				openPlugin: (id, options) => {
					if (capabilityAvailable) {
						setCapabilityTab("plugins");
						viewSwapRef.current("capability");
						window.dispatchEvent(
							new CustomEvent("musepi-focus-extension", {
								detail: { kind: "plugin", id, projectId: options?.projectId },
							}),
						);
						return;
					}
					openSettings("skills", id);
				},
				openSkill: (name, options) => {
					if (capabilityAvailable) {
						setCapabilityTab("skills");
						viewSwapRef.current("capability");
						window.dispatchEvent(
							new CustomEvent("musepi-focus-extension", {
								detail: { kind: "skill", id: name, projectId: options?.projectId },
							}),
						);
						return;
					}
					openSettings("skills", name);
				},
				openMcp: serverName => {
					if (capabilityAvailable) {
						setCapabilityTab("plugins");
						setCapabilityPluginsMode("manage");
						viewSwapRef.current("capability");
						window.dispatchEvent(
							new CustomEvent("musepi-focus-extension", { detail: { kind: "mcp", id: serverName } }),
						);
						return;
					}
					openSettings("connectors", serverName);
				},
				openPanel: (panelId, options) => {
					if (rightCollapsedRef.current || rightTargetCollapsedRef.current) morphRightCollapsed(false);
					setPanelSelect({ id: panelId, nonce: ++panelSelectNonce.current });
					window.dispatchEvent(
						new CustomEvent("musepi-open-panel", { detail: { panelId, focus: options?.focus === true } }),
					);
				},
				openSession: sessionId => {
					if (isSessionArchived(sessionId)) unarchiveSession(sessionId);
					void openSessionRef.current(sessionId);
				},
				openView: dest => {
					if (dest === "new-chat") {
						startNewTaskRef.current("persistent");
						return;
					}
					const viewMap: Record<
						string,
						"artifacts" | "board" | "capability" | "chat" | "notifications" | "prboard" | "scheduled" | undefined
					> = {
						artifacts: "artifacts",
						board: "board",
						capability: "capability",
						chat: "chat",
						notifications: "notifications",
						pr: "prboard",
						prboard: "prboard",
						tasks: "scheduled",
						scheduled: "scheduled",
					};
					const mapped = viewMap[dest];
					if (mapped) viewSwapRef.current(mapped);
				},
				openFile: (filePath, options) => {
					void openFileInPanel(filePath, {
						...(options?.line ? { line: options.line } : {}),
						...(options?.endLine ? { endLine: options.endLine } : {}),
					});
					return { ok: true };
				},
			});
		});
	}, [capabilityAvailable, openSettings]);
	// Command palette (⌘K / sidebar 搜索): quick actions + session search.
	// A capsule click morphs the palette out of the capsule (and back on
	// close); ⌘K and menu invocations open plainly.
	const [paletteOpen, setPaletteOpen] = useState(false);
	const [paletteMounted, setPaletteMounted] = useState(false);
	const paletteOriginRef = useRef<HTMLElement | null>(null);
	const openPalette = (origin?: HTMLElement | null): void => {
		paletteOriginRef.current = origin ?? null;
		setPaletteMounted(true);
		if (origin) {
			morphSurfaceFrom(origin, "command-palette", () => setPaletteOpen(true));
		} else {
			setPaletteOpen(true);
		}
	};
	const closePalette = (): void => {
		const origin = paletteOriginRef.current;
		if (origin?.isConnected) {
			morphSurfaceBack(document.querySelector(".gui-palette"), origin, "command-palette", () =>
				setPaletteOpen(false),
			);
		} else {
			setPaletteOpen(false);
		}
	};
	// Keyboard-shortcuts reference. Always mounted:
	// DialogFrame plays its own exit animation when `open` flips false.
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	// Bottom integrated terminal drawer — independent of the
	// right-pane terminal tool. Open state is remembered PER SESSION: a
	// session whose dock was never opened stays closed (and ChatView then
	// never mounts TerminalPanel, so no daemon pties spawn unprompted on
	// session switch); switching back to a session that opened it restores
	// the dock. In-memory only — every dock starts closed on relaunch.
	const [terminalDockOpens, setTerminalDockOpens] = useState<ReadonlySet<string>>(new Set());
	const bottomTerminal = isDockOpen(terminalDockOpens, selectedId);
	// Own always-in-sync mirror of selectedId (assigned during render): the
	// pre-existing selectedIdRef is only patched at some mutation sites, so
	// it can go stale (e.g. session deleted at 2402) — the dock must key on
	// the exact rendered selection.
	const dockSessionIdRef = useRef<string | null>(selectedId);
	dockSessionIdRef.current = selectedId;
	const toggleTerminalDock = useCallback(() => {
		setTerminalDockOpens(prev => toggleDockOpen(prev, dockSessionIdRef.current));
	}, []);
	const closeTerminalDock = useCallback(() => {
		setTerminalDockOpens(prev => setDockOpen(prev, dockSessionIdRef.current, false));
	}, []);
	// ⌘1..8 surface jump: nonce bumps re-fire ChatView's select effect even
	// for the same surface. Order comes from the persisted rail order so the
	// digits match what the user sees on the rail.
	const [panelSelect, setPanelSelect] = useState<{
		id: string;
		nonce: number;
	} | null>(null);
	const panelSelectNonce = useRef(0);
	// Focus mode: the composer expands to fill the surface.
	const [focusMode, setFocusMode] = useState(false);
	/** The sidebar drawer threshold follows the widths the workspace actually
	 *  needs (docked sidebar + session minimum + docked panel minimum), so a
	 *  panel that is open folds the sidebar sooner than a bare workspace. */
	useEffect(() => {
		let rafId = 0;
		const compute = (): void => {
			rafId = 0;
			const next = window.innerWidth < sidebarDrawerThreshold(sideWidth, !rightCollapsed);
			setSidebarDrawer(prev => (prev === next ? prev : next));
		};
		const schedule = (): void => {
			if (rafId) return;
			rafId = requestAnimationFrame(compute);
		};
		compute();
		window.addEventListener("resize", schedule, { passive: true });
		return () => {
			if (rafId) cancelAnimationFrame(rafId);
			window.removeEventListener("resize", schedule);
		};
	}, [sideWidth, rightCollapsed]);
	useEffect(() => {
		if (!sidebarDrawer) setNarrowSidebarOpen(false);
	}, [sidebarDrawer]);
	// Mini chat window (Electron mini-chat-open → ?mini=1): a chat-only
	// surface — no sidebar, header, or settings.
	const isMini = typeof location !== "undefined" && new URLSearchParams(location.search).get("mini") === "1";
	// ── UI-ready gate: the splash only hands off to a composed first screen.
	// The facts live in lib/boot-ui-ready (one pure list): navigation metadata
	// answered (registryLoaded), the restored destination final
	// (destinationSettled), and the real surface + its panel mounted and
	// painted (DOM witness + two animation frames). `useBootUiGate` latches the
	// reveal once, resets for a new boot, and carries the bounded fallback.
	const laneRegistered = contributedDestinations.some(destination => destination.id === "bot");
	const destinationOk = destinationSettled({
		registryLoaded,
		restorePending: bootRestorePending,
		destinationId: contributedDestinationId,
		registeredIds: contributedDestinations.map(destination => destination.id),
		selectedLaneKind,
		laneRegistered,
	});
	const bootUi = useBootUiGate({
		booting,
		connected: rpc !== null && !isMini,
		registryLoaded,
		restorePending: bootRestorePending,
		destinationSettled: destinationOk,
		destinationId: contributedDestinationId,
		panelId: activeContributed?.panelId ?? (contributedDestinationId === "bot" ? "bot" : null),
		root: () => shellRootRef.current,
	});
	const revealShell = isMini || rpc === null ? true : bootUi.revealed;
	// Splash lifecycle — ONE layer instance spans the boot screen and the gate
	// over the mounted shell, so its intro never replays at the hand-off:
	//  - booting: splash fills the window, phase = the real boot phase;
	//  - connected but not revealed: the splash stays opaque (phase `compose`)
	//    while the shell composes underneath; the slow/stalled watchdog runs on
	//    this stage so a stuck gate still shows the notice + recovery controls;
	//  - revealed / boot failed: cross-fade over the ready surface (or the
	//    connection gate) for SPLASH_HANDOFF_MS, then unmount.
	const splashSettled = splashSettledFor({
		booting,
		mini: isMini,
		connected: rpc !== null,
		revealed: bootUi.revealed,
	});
	const splashDismiss = useSplashDismiss(splashSettled);
	// Defer daemon prewarm until the splash has fully exited so plugin/index
	// warmup never contends with first-frame shell mount or the fade-out.
	const prewarmSentRef = useRef<RpcClient | null>(null);
	useEffect(() => {
		if (!rpc || splashDismiss.mounted || prewarmSentRef.current === rpc) return;
		prewarmSentRef.current = rpc;
		const trigger = () => {
			void rpc.request("system.prewarmStart").catch(() => {});
		};
		const ric = (
			window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }
		).requestIdleCallback;
		if (typeof ric === "function") {
			const handle = ric(trigger, { timeout: 1200 });
			return () => {
				(window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(handle);
			};
		}
		const timer = setTimeout(trigger, 600);
		return () => clearTimeout(timer);
	}, [rpc, splashDismiss.mounted]);
	const splashWatchActive = booting || (rpc !== null && !isMini && !bootUi.revealed);
	const splashWatchPhase: BootPhase = booting ? bootPhase : "compose";
	const splashStatus = useBootStatus(splashWatchActive, splashWatchPhase);
	const splashPhaseForUi: BootPhase = booting || rpc === null ? bootPhase : "compose";
	const splashLayer = splashDismiss.mounted ? (
		<div
			className="gui-splash-handoff"
			data-splash-reveal={splashDismiss.fading ? "fade" : "wait"}
			aria-hidden={splashDismiss.fading ? "true" : undefined}
		>
			<StartupSplash phase={splashPhaseForUi} status={splashStatus} ready={splashSettled} />
		</div>
	) : null;
	// Recent-sessions menu (visible while the sidebar is collapsed).
	// Run the project dev server in the bottom terminal dock.
	/** 预设(mode)选择(欢迎页 chip):welcome 创建会话时随 create RPC 传入。
	 *  默认 Work(全量,= 未启用预设时的行为);一次选择应用到下一次新建,不随会话回写。 */
	const [welcomeModeId, setWelcomeModeId] = useState<string | null>(
		() => localStorage.getItem("musepi-gui-default-mode") ?? "work",
	);
	/** Mirror for the create-session handler: its useCallback deps don't
	 *  include the state (it must not re-subscribe per render), so the body
	 *  reads the ref — otherwise a welcome-chip pick (e.g. design) armed the
	 *  composer UI but the created session still landed on the STALE id
	 *  (hover card said "work mode", design style chips never appeared). */
	const welcomeModeIdRef = useRef<string | null>(welcomeModeId);
	const [welcomeMemoryMode, setWelcomeMemoryMode] = useState<SessionMemoryMode>("persistent");
	const welcomeMemoryModeRef = useRef<SessionMemoryMode>("persistent");
	/** modes.list(欢迎页 chip 选项;挂载 + modes.changed 刷新)。 */
	const [welcomeModes, setWelcomeModes] = useState<{ id: string; label: string }[] | null>(null);
	// ── M3.2 创作面(design chip 选中 → 欢迎页内联形态,v2 修订)────────────
	/** 创建成功后的「保存为模板」toast 载荷(§3.4:保存入口在成功 toast 上)。 */
	const [creationSaved, setCreationSaved] = useState<{
		metadata: Record<string, unknown>;
		name: string;
	} | null>(null);
	/** The DEFAULT-role model (modelRoles.default) — the welcome composer's
	 *  resting preselect for new sessions. Opening a session must not clobber
	 *  the welcome default with that session's model (a pick in one session
	 *  must not leak into the next new task). Updated by the boot settings
	 *  snapshot and the musepi-gui-default-model-changed event (selector
	 *  target button + settings DEFAULT row). */
	const [defaultModelId, setDefaultModelId] = useState<string | null>(null);
	/** Boot snapshot of the session thinking default (modelRoles.default suffix,
	 *  else settings.defaultThinkingLevel incl. auto) — replaces the old
	 *  localStorage mirror so the schema keys stay the single source. */
	const [presetThinkingLevel, setPresetThinkingLevel] = useState<ThinkingLevel | null | undefined>(undefined);
	const bootRef = useRef(false);
	const rpcRef = useRef<RpcClient | null>(null);
	const connectAttemptRef = useRef(0);
	const expectedDisconnectsRef = useRef(new ExpectedDisconnects());
	const storeRef = useRef<GuiSessionStore | null>(null);
	// (Warm-retention pool is declared further below, after the tab refs it
	// consults — see retainedStoresRef.)
	/** Settlement frames that arrived before the owning store was mounted
	 *  (snapshot→subscribe window). Applied when the store is created. */
	const deferredResolutionsRef = useRef(new Map<string, { approvals: Set<string>; asks: Set<string> }>());
	// Latest active-session tree label — read by the pet state pusher
	// (effect closure) without re-subscribing the effect per render.
	const activeLabelRef = useRef<string | null>(null);
	// Delete-confirmation dialog (settings 会话 toggle musepi-gui-confirm-delete).
	const { confirm } = useConfirm();
	// Reconnect restoration: the open session id + re-open callback, kept in
	// refs so onStatus (wired before openSession exists) can reach them.
	const selectedIdRef = useRef<string | null>(null);
	const openSessionRef = useRef<(sessionId: string) => Promise<void>>(async () => {});
	const closeTabRef = useRef<(sessionId: string) => void>(() => {});
	/** Bounded reconnect restore of the session on screen when the socket
	 *  dropped; assigned below, once the open path exists. */
	const restoreSessionRef = useRef<(sessionId: string) => void>(() => {});
	/** Boot restore intent: unlike `restoreSessionRef` (reconnect/resync of
	 *  the already-selected session), booting must RECORD the pick first —
	 *  `scheduler.restore` never selects, so its stillWanted check cancels
	 *  the run before attempt one when nothing is selected yet (the W295
	 *  live finding: persisted id present, landing still the welcome page). */
	const bootRestoreRef = useRef<(sessionId: string) => void>(() => {});
	// Header tab strip (multi-session tabs, settings 外观 → 聊天): ids, order,
	// and the single preview id persist independently; titles and live status
	// resolve from session metadata.
	const tabsEnabled = useSessionTabsEnabled();
	const tabsEnabledRef = useRef(tabsEnabled);
	tabsEnabledRef.current = tabsEnabled;
	const [tabIds, setTabIds] = useState<string[]>(() =>
		readStartupMode(safeLocalStorage()) === "restore" ? loadTabIds() : [],
	);
	const tabIdsRef = useRef<string[]>(tabIds);
	tabIdsRef.current = tabIds;
	/** Bot-lane open tabs (independent of workbench `tabIds`): tracks only
	 *  live bot/room sessions the user opened so tabs can be closed/reordered
	 *  cleanly and deleted bots never linger as stale unswitchable tabs. */
	const [botTabIds, setBotTabIds] = useState<string[]>([]);
	const botTabIdsRef = useRef<string[]>(botTabIds);
	botTabIdsRef.current = botTabIds;
	/** Guard against re-adding a just-closed active bot tab while `openSession(nextId)` is in flight. */
	const closingBotTabIdRef = useRef<string | null>(null);
	// Warm-retention pool for inactive session stores (see
	// retained-session-stores.ts): switching away parks the outgoing store
	// — still fed by the event pump — instead of disposing it, so a return
	// paints instantly and reconciles via journal catchup. Declared here,
	// above the event pump, because the pump consults it for parked-session
	// envelope routing. The keep set mirrors opencode's retention `keep`:
	// sidebar-pinned (置顶, musepi-gui-pinned — cached in a ref and synced via
	// PINNED_SESSIONS_CHANGED_EVENT + storage events so retain/sweep checks
	// never parse localStorage JSON) plus every session with an open header
	// tab (the working set above). Keeping a store is GUI-memory only — it
	// never opens or activates a daemon session by itself.
	const pinnedSessionIdsRef = useRef<ReadonlySet<string>>(readPinnedSessionIds());
	useEffect(() => {
		const onPinnedChanged = (event: Event): void => {
			const detail = (event as CustomEvent<unknown>).detail;
			if (Array.isArray(detail)) {
				pinnedSessionIdsRef.current = new Set(detail.filter((id): id is string => typeof id === "string"));
				return;
			}
			pinnedSessionIdsRef.current = readPinnedSessionIds();
		};
		const onStorage = (event: StorageEvent): void => {
			if (event.key === PINNED_SESSIONS_KEY || event.key === null) {
				pinnedSessionIdsRef.current = readPinnedSessionIds();
			}
		};
		window.addEventListener(PINNED_SESSIONS_CHANGED_EVENT, onPinnedChanged);
		window.addEventListener("storage", onStorage);
		return () => {
			window.removeEventListener(PINNED_SESSIONS_CHANGED_EVENT, onPinnedChanged);
			window.removeEventListener("storage", onStorage);
		};
	}, []);
	const retainedStoresRef = useRef(
		new RetainedSessionStores({
			isKept: sessionId => {
				if (
					tabsEnabledRef.current &&
					(tabIdsRef.current.includes(sessionId) || botTabIdsRef.current.includes(sessionId))
				)
					return true;
				return pinnedSessionIdsRef.current.has(sessionId);
			},
		}),
	);
	useEffect(() => () => retainedStoresRef.current.disposeAll(), []);
	// Keep botTabIds synced with opened live bot/room sessions and prune
	// sessions belonging to deleted bots.
	useEffect(() => {
		if (closingBotTabIdRef.current && selectedId !== closingBotTabIdRef.current) {
			closingBotTabIdRef.current = null;
		}
		const isLiveBotLaneSession = (id: string): boolean => {
			const meta = sessionMeta.get(id);
			const role = meta?.agentRole;
			if (!isLaneRoleId(role?.id) || isDirectRoomSessionRole(role)) return false;
			if (role?.id === "bot" && botIdentities.size > 0 && !botIdentities.has(role.ownerId ?? "")) return false;
			return true;
		};
		setBotTabIds(prev => {
			const pruned = prev.filter(isLiveBotLaneSession);
			if (
				selectedId &&
				selectedId !== closingBotTabIdRef.current &&
				isLiveBotLaneSession(selectedId) &&
				!pruned.includes(selectedId)
			) {
				pruned.push(selectedId);
			}
			if (pruned.length === prev.length && pruned.every((id, i) => id === prev[i])) return prev;
			botTabIdsRef.current = pruned;
			return pruned;
		});
	}, [selectedId, sessionMeta, botIdentities]);
	const [pinnedTabIds, setPinnedTabIds] = useState<string[]>(() => loadPinnedTabIds());
	const pinnedTabIdsRef = useRef<string[]>(pinnedTabIds);
	pinnedTabIdsRef.current = pinnedTabIds;
	const [previewTabId, setPreviewTabId] = useState<string | null>(() => loadPreviewTabId());
	const [chatWidth, setChatWidth] = useState<ChatReadingWidth>(() => readChatReadingWidth());
	useEffect(() => {
		document.documentElement.dataset.chatWidth = chatWidth;
	}, [chatWidth]);
	const handleToggleChatWidth = useCallback((): void => {
		setChatWidth(prev => {
			const next = toggleChatReadingWidth(prev);
			writeChatReadingWidth(next);
			return next;
		});
	}, []);
	/** Empty-state workbench runtime selection (`"native"` or `"local:<id>"`),
	 *  forwarded into `session.create` when the user sends their first prompt. */
	const [pendingEngine, setPendingEngine] = useState<string>("native");
	const pendingEngineRef = useRef<string>(pendingEngine);
	pendingEngineRef.current = pendingEngine;
	const handlePendingEngineChange = useCallback((engine: string): void => {
		const normalized = engine.trim() || "native";
		pendingEngineRef.current = normalized;
		setPendingEngine(normalized);
	}, []);
	const [splitState, setSplitState] = useState<{ root: SplitNode; focusedPaneId: string } | null>(null);
	const splitStateRef = useRef(splitState);
	splitStateRef.current = splitState;
	const [savedSplitState, setSavedSplitState] = useState<{ root: SplitNode; focusedPaneId: string } | null>(null);
	const savedSplitStateRef = useRef(savedSplitState);
	savedSplitStateRef.current = savedSplitState;
	const splitViewportRef = useRef<HTMLDivElement | null>(null);
	const paneHostsRef = useRef<Map<string, HTMLDivElement>>(new Map());
	const getPaneHost = useCallback((hostKey: string): HTMLDivElement | null => {
		if (typeof document === "undefined") return null;
		let node = paneHostsRef.current.get(hostKey);
		if (!node) {
			node = document.createElement("div");
			node.className = "gui-split-pane-portal-root flex min-h-0 min-w-0 flex-1 flex-col";
			node.dataset.splitPortalKey = hostKey;
			paneHostsRef.current.set(hostKey, node);
		}
		return node;
	}, []);
	useEffect(() => {
		const map = paneHostsRef.current;
		return () => {
			for (const node of map.values()) node.remove();
			map.clear();
		};
	}, []);
	const [tabSplitDrag, setTabSplitDrag] = useState<{
		tabId: string;
		label: string;
		projectLabel?: string | null;
		targetPaneId: string;
		zone: SplitDropZone;
		centerMode?: SplitDropCenterMode;
		botId?: string;
		clientX?: number;
		clientY?: number;
		showDragPreview?: boolean;
		overlayRect?: ScopedStageRect["relative"] | null;
	} | null>(null);
	const [sidePausedIds, setSidePausedIds] = useState<ReadonlySet<string>>(() => new Set());
	const focusedSplitSessionId = useMemo(() => {
		if (!splitState || countLeafPanes(splitState.root) <= 1) return null;
		const leaf = findLeafPane(splitState.root, splitState.focusedPaneId);
		if (!leaf || leaf.id === "primary") return null;
		return leaf.sessionId;
	}, [splitState]);
	// Per-session right-panel collapse state (dsh parity) outside split view.
	// Inside split view all panes share ONE right-panel container, so switching
	// focused panes keeps the dock open/collapsed state steady while switching
	// its per-session tabs.
	const splitActiveNow = splitState !== null && countLeafPanes(splitState.root) > 1;
	const rightPanelSessionId = focusedSplitSessionId ?? selectedId;
	activeRightPanelSessionIdRef.current = rightPanelSessionId;
	const prevRightPanelSessionIdRef = useRef<string | null>(rightPanelSessionId);
	const prevSplitActiveForRightPanelRef = useRef<boolean>(splitActiveNow);
	useLayoutEffect(() => {
		const wasSplit = prevSplitActiveForRightPanelRef.current;
		prevSplitActiveForRightPanelRef.current = splitActiveNow;
		if (splitActiveNow || wasSplit) {
			prevRightPanelSessionIdRef.current = rightPanelSessionId;
			return;
		}
		if (prevRightPanelSessionIdRef.current === rightPanelSessionId) return;
		prevRightPanelSessionIdRef.current = rightPanelSessionId;
		const nextCollapsed = readRightPanelSessionCollapsed(rightPanelSessionId);
		rightTargetCollapsedRef.current = nextCollapsed;
		if (rightCollapsedRef.current === nextCollapsed) return;
		cancelSurfaceClip(document.querySelector<HTMLElement>(RIGHT_PANEL_SURFACE_SELECTOR));
		setRightCollapsed(nextCollapsed);
	}, [rightPanelSessionId, splitActiveNow]);
	useEffect(() => {
		const clearDrag = (): void => {
			setActiveSidebarSessionDrag(null);
			setTabSplitDrag(null);
		};
		window.addEventListener("dragend", clearDrag);
		return () => window.removeEventListener("dragend", clearDrag);
	}, []);
	useEffect(() => {
		const keep = new Set<string>(["primary"]);
		if (splitState && countLeafPanes(splitState.root) > 1) {
			for (const leaf of collectLeafPanes(splitState.root)) {
				if (leaf.id !== "primary") keep.add(leaf.sessionId ?? leaf.id);
			}
		}
		for (const [key, node] of paneHostsRef.current.entries()) {
			if (!keep.has(key)) {
				node.remove();
				paneHostsRef.current.delete(key);
			}
		}
	}, [splitState]);
	const previewTabIdRef = useRef<string | null>(previewTabId);
	previewTabIdRef.current = previewTabId;
	const updatePreviewTabId = useCallback((next: string | null): void => {
		previewTabIdRef.current = next;
		savePreviewTabId(next);
		setPreviewTabId(next);
	}, []);
	useEffect(() => {
		if (!tabsEnabled || !selectedId) return;
		const current = tabIdsRef.current;
		const next = openPreviewTab(current, previewTabIdRef.current, selectedId);
		const idsChanged = next.ids.length !== current.length || next.ids.some((id, index) => id !== current[index]);
		if (idsChanged) {
			saveTabIds(next.ids);
			tabIdsRef.current = next.ids;
			setTabIds(next.ids);
		}
		if (next.previewTabId !== previewTabIdRef.current) updatePreviewTabId(next.previewTabId);
	}, [tabsEnabled, selectedId, updatePreviewTabId]);

	// `rpcRef` is updated exclusively by connection lifecycle transitions
	// (connect / commit / drop-recover / disconnect) — overwriting it during
	// render resets an in-flight socket back to the stale `rpc` state and
	// drops its `onStatus("open")` event.
	storeRef.current = store;
	welcomeModeIdRef.current = welcomeModeId;

	// Team activity into the notification centre: per-bot learning proposals
	// and delegation transitions raise stamped notes (meta identity +
	// registry payloads) so they are decidable/answerable outside the
	// owning bot's chat — the centre twin of the island pods. Poll-based
	// like the island's own cadence; the first poll only seeds.
	useEffect(() => {
		if (!rpc) return;
		return startTeamActivityWatcher(rpc);
	}, [rpc]);

	// ── Connect to the daemon ──────────────────────────────────────────────
	/** Project the host read state into the local marker sets. The daemon answers
	 *  `session.list.read`; every client shows that answer instead of tracking a
	 *  private message-count cursor. `failed` is already "unread AND the latest
	 *  completed turn failed", so it never outlives the unread dot. Identity is
	 *  preserved when nothing moved so the sidebar does not re-render per poll. */
	const syncUnread = useCallback(
		(rows: ReadonlyArray<{ id: string; read?: { unread?: boolean; failed?: boolean } }>): void => {
			const nextUnread = new Set<string>();
			const nextFailed = new Set<string>();
			for (const row of rows) {
				if (row.read?.unread === true) nextUnread.add(row.id);
				if (row.read?.failed === true) nextFailed.add(row.id);
			}
			setUnreadSessions(prev =>
				prev.size === nextUnread.size && [...nextUnread].every(id => prev.has(id)) ? prev : nextUnread,
			);
			setFailedSessions(prev =>
				prev.size === nextFailed.size && [...nextFailed].every(id => prev.has(id)) ? prev : nextFailed,
			);
		},
		[],
	);
	/** 一键已读 (reminders panel + pet badge): the daemon clears every record and
	 *  the unread set empties. Also dismisses the pet's completion/error bubbles
	 *  for those sessions — the badge and the bubbles track the same signal, so
	 *  clearing one must clear both (read 闭环). */
	const markAllRead = useCallback((): void => {
		const ids = [...unreadSessionsRef.current];
		void rpcRef.current
			?.request("sessionStatus.markAll", { sessionIds: [...sessionMetaRef.current.keys()] })
			.catch(() => {});
		if (ids.length > 0) {
			try {
				const api = (
					window as unknown as {
						electronAPI?: { petActivity?(p: unknown): Promise<unknown> };
					}
				).electronAPI;
				if (companionEnabled() && companionPlacementShowsDesktop(effectiveCompanionPlacement())) {
					void api?.petActivity?.({ dismissSessions: ids });
				}
			} catch {
				// pet bridge unavailable — bubbles just stay until dismissed
			}
		}
		setUnreadSessions(new Set());
		setFailedSessions(new Set());
	}, []);
	/** Sidebar context-menu toggle (标记为已读/未读). The host owns the pin, so
	 *  the choice sticks across clients and restarts; an explicit read later
	 *  clears it. The row updates immediately and the 5s poll reconciles. */
	const toggleUnread = useCallback((sessionId: string): void => {
		const markUnread = !unreadSessionsRef.current.has(sessionId);
		setUnreadSessions(prev => {
			const next = new Set(prev);
			if (markUnread) next.add(sessionId);
			else next.delete(sessionId);
			return next;
		});
		// A read clears the failure marker at once; a fresh pin learns whether
		// the latest completed turn failed from the daemon's answer.
		void rpcRef.current
			?.request<{ failed?: boolean }>(
				"sessionStatus.mark",
				markUnread ? { sessionId, unread: true } : { sessionId, read: true },
			)
			.then(state => {
				setFailedSessions(prev => {
					const has = prev.has(sessionId);
					const wants = state?.failed === true;
					if (has === wants) return prev;
					const next = new Set(prev);
					if (wants) next.add(sessionId);
					else next.delete(sessionId);
					return next;
				});
			})
			.catch(() => {});
	}, []);

	const refreshSessions = useCallback(
		async (client: RpcClient): Promise<void> => {
			// The two reads are independent: issuing them together saves one
			// round trip, so the sidebar's first list is ready sooner. Both keep
			// their own sequence guard, so a newer refresh still wins per lane.
			const tSeq = ++treeRefreshSeqRef.current;
			const mSeq = ++metaRefreshSeqRef.current;
			// Session tree (MusePi /tree) — non-fatal on daemons without it.
			const treeTask = (async (): Promise<void> => {
				try {
					const nodes = await client.request<SessionListNode[]>("session.tree");
					if (tSeq !== treeRefreshSeqRef.current) return;
					setTree(nodes ?? []);
				} catch {
					if (tSeq !== treeRefreshSeqRef.current) return;
					setTree([]);
				}
			})();
			// Metadata (cwd/model/status per session) — powers the archive
			// folder column, pause chips, and the working/unread derivation.
			const metaTask = (async (): Promise<void> => {
				try {
					const rows = await client.request<Array<SessionMetaRow & { id: string }>>("session.list");
					const list = rows ?? [];
					if (mSeq !== metaRefreshSeqRef.current) return;
					const nextMeta = new Map(
						list.map(r => [
							r.id,
							{
								cwd: r.cwd,
								model: r.model,
								paused: r.paused === true,
								working: r.working === true,
								live: r.live === true,
								messageCount: r.messageCount ?? 0,
								title: r.title,
								timestamp: r.timestamp,
								updatedAt: r.updatedAt,
								status: r.status,
								agentPreset: r.agentPreset,
								agentCount: r.agentCount ?? 0,
								subagent: r.subagent === true,
								advisor: r.advisor === true,
								agentRole: r.agentRole,
								presence: r.presence,
							},
						]),
					);
					// Eager: tab prune after bots.changed must not wait for a render.
					sessionMetaRef.current = nextMeta;
					sessionsLoadedRef.current = true;
					setSessionMeta(nextMeta);
					syncUnread(list);
				} catch {
					if (mSeq !== metaRefreshSeqRef.current) return;
					sessionMetaRef.current = new Map();
					sessionsLoadedRef.current = false;
					setSessionMeta(new Map());
				}
			})();
			await Promise.all([treeTask, metaTask]);
		},
		[syncUnread],
	);
	const refreshOwningHost = useCallback(
		(client: RpcClient, sessionId: string, explicitHostId?: string | null): Promise<void> => {
			if (client === rpcRef.current) return refreshSessions(client);
			const hostId = explicitHostId ?? sessionHostMapRef.current[sessionId];
			if (hostId) return refreshSecondaryHostRef.current(hostId);
			return Promise.resolve();
		},
		[refreshSessions],
	);

	// `bots.changed` fires for every identity edit (avatar, settings, name)
	// as well as deletes. Never treat a transient missing session row as a
	// delete: only a lane session whose owning bot/group is also gone from a
	// fresh roster is confirmed deleted. The selected chat therefore survives
	// edits; a real delete still prunes its tab / leaves the chat.
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		const off = onDaemonEvent(rpc, "bots.changed", () => {
			const beforeMeta = new Map(sessionMetaRef.current);
			void refreshSessions(rpc).then(async () => {
				if (!alive) return;
				const aliveIds = sessionMetaRef.current;
				const missing = [...beforeMeta.entries()].filter(
					([id, row]) => !aliveIds.has(id) && (row.agentRole?.id === "bot" || row.agentRole?.id === "group"),
				);
				if (missing.length === 0) return;
				const rosterRows = await Promise.all([
					rpc.request<Array<{ id?: unknown }>>("bot.list", {}).catch(() => null),
					rpc.request<Array<{ id?: unknown }>>("group.list", {}).catch(() => null),
				]);
				if (!alive) return;
				const idSet = (rows: Array<{ id?: unknown }> | null): ReadonlySet<string> | null =>
					Array.isArray(rows) ? new Set(rows.flatMap(row => (typeof row?.id === "string" ? [row.id] : []))) : null;
				const deleted = confirmedDeletedLaneSessions({
					missing,
					botIds: idSet(rosterRows[0]),
					groupIds: idSet(rosterRows[1]),
				});
				if (deleted.length === 0) return;
				const deletedIds = new Set(deleted);
				const prev = tabIdsRef.current;
				const next = prev.filter(id => !deletedIds.has(id));
				if (next.length !== prev.length) {
					saveTabIds(next);
					tabIdsRef.current = next;
					setTabIds(next);
				}
				const selected = selectedIdRef.current;
				if (selected && deletedIds.has(selected)) {
					closeTabRef.current?.(selected);
				}
			});
		});
		return () => {
			alive = false;
			off?.();
		};
	}, [rpc, refreshSessions]);

	// Real-time session status (kimi 实时提醒 parity): poll session.list so
	// the sidebar's 进行中 dot and the welcome reminders panel track sessions
	// working in the background (streaming turns, cron runs), and the
	// host-owned read state updates the unread/failed markers. One light RPC
	// per 5s. The merge is field-level: unchanged rows keep their object
	// identity and an unchanged payload keeps the map's identity, so React
	// skips the sidebar subtree entirely when nothing the GUI tracks moved.
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		const poll = (): void => {
			void rpc
				.request<Array<SessionMetaRow & { id: string }>>("session.list")
				.then(rows => {
					if (!alive) return;
					const list = rows ?? [];
					setSessionMeta(prev => {
						let next: Map<string, SessionMetaRow> | null = null;
						for (const r of list) {
							const old = prev.get(r.id);
							if (old && pollRowEquals(old, r)) continue;
							next ??= new Map(prev);
							next.set(r.id, {
								...old,
								working: r.working === true,
								live: r.live === true,
								messageCount: r.messageCount ?? 0,
								paused: r.paused === true,
								title: r.title ?? old?.title,
								timestamp: r.timestamp ?? old?.timestamp,
								updatedAt: r.updatedAt ?? old?.updatedAt,
								cwd: r.cwd ?? old?.cwd,
								agentPreset: r.agentPreset ?? old?.agentPreset,
								agentCount: r.agentCount ?? 0,
								subagent: r.subagent === true,
								advisor: r.advisor === true,
								agentRole: r.agentRole ?? old?.agentRole,
								presence: r.presence ?? old?.presence,
							});
						}
						return next ?? prev;
					});
					syncUnread(list);
					const ownerId = rpcHostIdRef.current.get(rpc);
					const ownerRow = ownerId ? connTargetsRef.current.find(row => row.id === ownerId) : undefined;
					if (ownerRow) {
						const cachedSessions: CachedHostSession[] = buildCachedHostSessionsFromTree(treeRef.current, list);
						updateMultiHostIndex(current =>
							upsertHostSnapshot(current, ownerRow, {
								state: "online",
								sessions: cachedSessions,
								error: null,
								updatedAt: Date.now(),
							}),
						);
					}
					// Tree sync: session.list is the freshest source of which
					// sessions exist. If its id set drifts from the sidebar
					// tree's (a session created or deleted outside this window,
					// or a refresh raced), refresh the tree so it never shows
					// stale rows the user can click into an error.
					const ids = new Set<string>();
					for (const r of list) ids.add(r.id);
					const treeIds = new Set<string>();
					collectTreeIds(treeRef.current, treeIds);
					let drift = ids.size !== treeIds.size;
					if (!drift) {
						for (const id of ids) {
							if (!treeIds.has(id)) {
								drift = true;
								break;
							}
						}
					}
					if (drift) void refreshSessions(rpc);
				})
				.catch(() => {});
		};
		poll();
		const timer = setInterval(() => {
			if (!document.hidden) poll();
		}, 5_000);
		const onVisible = (): void => {
			if (!document.hidden) poll();
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			alive = false;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [rpc, syncUnread, refreshSessions]);

	// Boot restore: reopen the session that was open when the app last quit,
	// once a list proves it still exists (an unfinished/interrupted run
	// reopens on its journaled transcript — the in-flight generation is gone
	// with the old process, the conversation and drafts are not). The
	// workbench meta table proves coder sessions; a bot chat or room timeline
	// quit from the lane may be proven lane-side instead (`bot.list`
	// currentSessionId/parts, `group.list` session pointers —
	// `bootRestoreAction` owns the decision). `driveBootRestore` starts both
	// roster reads the moment the socket opens (not after the meta table) and
	// re-evaluates as soon as any source lands, so a lane session opens
	// within one round trip instead of waiting out 500 ms ticks. Only an id
	// every source disowns is forgotten. OTA idle restarts reload the renderer
	// and re-read the same persisted id through this same effect. Skipped in
	// the mini window (it has its own deep-link session) and when a session is
	// already selected by faster boot paths.
	useEffect(() => {
		// `bootRestorePending` is the UI-ready gate's "restore settled" fact: it
		// is true only while a persisted session is actually being proven, and
		// every exit below clears it so the gate is never held by a stale flag.
		if (!rpc || status !== "open" || isMini) {
			setBootRestorePending(false);
			return;
		}
		if (selectedIdRef.current || urlSessionDeepLinkRef.current) {
			setBootRestorePending(false);
			return;
		}
		const storage = safeLocalStorage();
		if (readStartupMode(storage) !== "restore") {
			setBootRestorePending(false);
			return;
		}
		let persisted: string | null = null;
		try {
			persisted = storage?.getItem(ACTIVE_SESSION_KEY) ?? null;
		} catch {
			setBootRestorePending(false);
			return;
		}
		if (!persisted) {
			setBootRestorePending(false);
			return;
		}
		const persistedHost = sessionHostMapRef.current[persisted];
		if (persistedHost && persistedHost !== activeTargetIdRef.current) {
			// Remote/WSL sessions do not exist in the local daemon's `session.list`;
			// restore them directly through the per-host pool instead of letting
			// local `driveBootRestore` clear `ACTIVE_SESSION_KEY`.
			bootRestoreRef.current(persisted);
			setBootRestorePending(false);
			return;
		}
		setBootRestorePending(true);
		// Re-seed a persisted lane role so a long cold boot (daemon spawn)
		// still resolves the interface as the lane before `session.list` lands.
		const persistedLane = readPersistedActiveLane(storage);
		if (persistedLane && persistedLane.sessionId === persisted) seedAgentRole(persisted, persistedLane.role);
		let stopped = false;
		void driveBootRestore({
			rpc,
			persisted,
			meta: () => ({ rows: sessionMetaRef.current, loaded: sessionsLoadedRef.current }),
			isCancelled: () => stopped || selectedIdRef.current !== null,
			onAction: (action, ownerId) => {
				if (stopped) return;
				if (action === "restore") {
					bootRestoreRef.current(persisted);
					return;
				}
				if (action === "restore-bot") {
					// Seed before opening, the lane panel's own `startBotChat`
					// order: the destination sync and the first ChatView frame
					// read the lane from the seed until the list row lands.
					seedAgentRole(persisted, { id: "bot", ownerId: ownerId ?? undefined });
					bootRestoreRef.current(persisted);
					return;
				}
				if (action === "restore-group") {
					// Same seed-before-open order as the lane's own room opener
					// (`startGroupChat`): the group role lands the shell in the
					// lane and gives ChatView its room surface on the first frame.
					seedAgentRole(persisted, { id: "group", ownerId: ownerId ?? undefined });
					bootRestoreRef.current(persisted);
					return;
				}
				// Every source answered and none owns the id (deleted elsewhere):
				// forget the stale id + lane hint instead of retrying every
				// launch. An optimistic lane destination painted from the hint
				// returns to the workbench when nothing is selected.
				clearPersistedActiveSession(storage);
				if (selectedIdRef.current === null) {
					setContributedDestinationId(current =>
						current === "bot" && persistedLane?.sessionId === persisted ? null : current,
					);
				}
			},
		}).finally(() => {
			// Terminal decision (restored, stale, or the driver's own timeout):
			// the gate may now trust the destination sync + surface probe.
			if (!stopped) setBootRestorePending(false);
		});
		return () => {
			stopped = true;
			setBootRestorePending(false);
		};
	}, [rpc, status, isMini]);

	const connect = useCallback(
		/** Connect to the first reachable candidate; resolves with the endpoint that answered. */
		async (
			targetUrls: string | readonly string[],
			connectOpts?: { verifyTarget?: ConnectionTarget; preserveOnFailure?: boolean },
		): Promise<string> => {
			const preserve = Boolean(connectOpts?.preserveOnFailure);
			const previousClient = rpcRef.current;
			const attempt = preserve ? connectAttemptRef.current : ++connectAttemptRef.current;
			if (!preserve) {
				setError(null);
				setConnectError(null);
				setStatus("connecting");
			}
			let authedUrls: string | readonly string[];
			try {
				authedUrls = await withLocalDaemonAuth(targetUrls);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				if (!preserve && attempt === connectAttemptRef.current) {
					setStatus("idle");
					setConnectError(message);
					if (!bootingRef.current) setLastAttemptFailed(true);
				}
				throw new Error(message);
			}
			if (!preserve && attempt !== connectAttemptRef.current) {
				throw new Error("connection superseded");
			}
			const client = new RpcClient(authedUrls);
			if (!preserve) {
				rpcRef.current = client;
			}
			client.onStatus = phase => {
				if (rpcRef.current !== client) return;
				if (phase === "closed") {
					if (expectedDisconnectsRef.current.consume(client)) return;
					setStatus("closed");
					// The daemon that would have sent `agent_end` is gone, so the
					// turn the store shows cannot be running: a pinned stop capsule
					// would be a lie. The reconnect's snapshot restores the true
					// flag if the daemon (or a resumed turn) is in fact alive.
					storeRef.current?.adoptIdleState();
					// Unannounced drop (daemon restart / machine sleep): the
					// in-place auto-reconnect restore froze the main-window
					// renderer (ce1c9284d — CPU idle, clicks dead); recover
					// through the proven-working boot() path instead.
					recoverFromDropRef.current();
				} else if (phase === "connecting") setStatus("connecting");
				else if (phase === "open") {
					console.log("[gui] rpc open — restoring");
					setStatus("open");
					// Reconnect (daemon restart / machine sleep): clear the stale
					// error bar, refresh the session tree, and re-open the session
					// that was showing (the UI comes back to
					// the live session instead of a dead snapshot).
					setError(null);
					console.log("[gui] refreshSessions…");
					void refreshSessions(client).then(
						() => console.log("[gui] refreshSessions done"),
						err => console.log("[gui] refreshSessions err", String(err).slice(0, 80)),
					);
					const active = selectedIdRef.current;
					console.log("[gui] reopen session", active?.slice(0, 8));
					if (active) restoreSessionRef.current(active);
				}
			};
			// Route subscription envelopes to the active session store; provider
			// auth/prompt envelopes surface through the settings dialog instead.
			const dispatchStreamEvent = (sourceClient: RpcClient, event: StreamEvent): void => {
				const remoteClient = activeRemoteHostIdRef.current
					? (nodePoolRef.current?.getClient(activeRemoteHostIdRef.current) as unknown as RpcClient | null)
					: null;
				if (sourceClient !== rpcRef.current && sourceClient !== remoteClient) return;
				const activeHost = selectedIdRef.current ? sessionHostMapRef.current[selectedIdRef.current] : undefined;
				const isRemoteActive = Boolean(activeHost && activeHost !== activeTargetIdRef.current);
				const isForActiveSessionClient = isRemoteActive
					? sourceClient === remoteClient
					: sourceClient === rpcRef.current;
				// A subagent's own conversation frames ride the parent session's
				// stream but belong to no store: project them per agent id. Handled
				// before every session guard because this envelope is not that
				// session's journal record (seq 0) and would otherwise be read as a
				// gap by the watermark gate.
				if (event.kind === "agent-event") {
					const payload = event.payload as { agentId?: unknown; event?: unknown } | null;
					if (typeof payload?.agentId === "string" && payload.event && typeof payload.event === "object") {
						applyAgentEvent(payload.agentId, payload.event as AgentEvent);
					}
					return;
				}
				// A session open beside the active chat owns its own store: route
				// its envelopes there before the active-store cross-session guard
				// drops them. Global/provider envelopes have no session owner.
				// Exception: ask/MCP envelopes for a PARKED main store fall
				// through to the app-level handlers below — side routing would
				// consume them into (listener-less) side channels, and the warm
				// return path never re-subscribes to recover them.
				const parkedMainInteractive =
					(event.kind === "ask-request" ||
						event.kind === "ask-request-end" ||
						event.kind === "mcp-auth-request" ||
						event.kind === "mcp-auth-request-end") &&
					typeof event.sessionId === "string" &&
					retainedStoresRef.current.has(event.sessionId);
				if (
					!parkedMainInteractive &&
					event.kind !== "global-event" &&
					!event.kind.startsWith("provider-") &&
					applySideSessionEvent(event)
				) {
					return;
				}
				// A settlement for a session whose store is not mounted yet (the
				// snapshot was fetched, the card was rendered, the store is being
				// created while another device answers) is deferred and applied
				// once that store exists. Otherwise the end frame is dropped by the
				// cross-session guard and the card stays on screen forever.
				if (
					(event.kind === "approval-request-end" || event.kind === "ask-request-end") &&
					typeof event.sessionId === "string" &&
					event.sessionId !== storeRef.current?.sessionId
				) {
					const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
					if (typeof requestId === "string") {
						let entry = deferredResolutionsRef.current.get(event.sessionId);
						if (!entry) {
							entry = { approvals: new Set(), asks: new Set() };
							deferredResolutionsRef.current.set(event.sessionId, entry);
						}
						(event.kind === "approval-request-end" ? entry.approvals : entry.asks).add(requestId);
					}
				}
				// Ask card FIRST: an ask raised in a background session must be
				// recorded with its owning session even while another session
				// is displayed — the 窜台 guard below drops every other
				// cross-session envelope, and the subscribe-time daemon replay
				// re-delivers it when the user switches over anyway.
				if (event.kind === "ask-request") {
					upsertPendingAsk({
						...(event.payload as AskRequest),
						sessionId: event.sessionId,
					});
					return;
				}
				// Another device answered (or the ask was cancelled). Clear the
				// card here too; a stale card would keep answering a request
				// the daemon has already dropped.
				if (event.kind === "ask-request-end") {
					const requestId = (event.payload as { requestId?: unknown } | undefined)?.requestId;
					if (typeof requestId === "string") removePendingAsk(requestId);
					return;
				}
				// MCP authorization lives in the same slot with the same lifecycle:
				// record it with its owning session even while another session is
				// displayed (the daemon replays it on subscribe).
				if (event.kind === "mcp-auth-request") {
					const payload = event.payload as McpAuthRequest;
					setPendingMcpAuth({
						...payload,
						sessionId: event.sessionId,
						state: "pending",
					});
					// Mirror the parked grant for the notification centre and
					// stamp its note once per request (subscribe replays of a
					// still-pending grant must not re-raise it — the approval
					// source guard's twin).
					mcpAuthRequests.register({ ...payload, sessionId: event.sessionId });
					const sourceKey = `mcp-auth:${payload.requestId}`;
					if (typeof payload.requestId === "string" && !findNotificationHistoryBySource(sourceKey)) {
						dispatchNotification(
							"question",
							{ lastMessage: payload.serverName },
							{
								sessionId: event.sessionId,
								meta: { mcpAuthRequestId: payload.requestId },
								details: payload.serverName,
								dedupeKey: sourceKey,
							},
						);
					}
					return;
				}
				if (event.kind === "mcp-auth-request-end") {
					const payload = event.payload as { requestId?: unknown; status?: unknown; error?: unknown };
					if (typeof payload.requestId !== "string") return;
					const requestId = payload.requestId;
					const state =
						payload.status === "success" ? "success" : payload.status === "cancelled" ? "cancelled" : "error";
					setPendingMcpAuth(current =>
						current && current.requestId === requestId
							? { ...current, state, error: typeof payload.error === "string" ? payload.error : undefined }
							: current,
					);
					mcpAuthRequests.unregister(requestId);
					// A landed grant resolves the parked tool call; keep the confirmation
					// on screen briefly, then let the transcript take over.
					if (state === "success") {
						window.setTimeout(() => {
							setPendingMcpAuth(current => (current?.requestId === requestId ? null : current));
						}, 1500);
					}
					return;
				}
				// Global events (extensions.changed / modes.changed / STT-TTS
				// install progress…) ride their own "global-event" kind with an
				// INDEPENDENT seq space (P0-1) and are consumed exclusively via
				// rpc.addEventListener subscribers. They must never reach the
				// session store's journal watermark gate — as kind:"event"
				// their seqs advanced the watermark / triggered catchup storms
				// and could get real journal records dropped as "replays".
				if (event.kind === "global-event") return;
				// B1: envelopes carry the subscribing sessionId. The daemon
				// allows multi-subscription per connection now, so switching
				// sessions leaves the old subscription attached — drop events
				// from sessions this store isn't displaying (cross-session
				// 窜台 guard; UI-command/global envelopes have no sessionId
				// and pass through).
				if (event.sessionId !== undefined && event.sessionId !== storeRef.current?.sessionId) return;
				if (event.kind === "global-pause-state") {
					const payload = event.payload as {
						paused?: boolean;
						pausedAt?: number | null;
					};
					setGlobalPause({
						paused: payload.paused === true,
						pausedAt: payload.pausedAt ?? null,
					});
					return;
				}
				if (event.kind === "pause-state") {
					// Envelopes only arrive for the subscribed (selected)
					// session, so the state belongs to it.
					const payload = event.payload as {
						paused?: boolean;
						pausedAt?: number | null;
					};
					setPauseInfo({
						sessionId: selectedIdRef.current,
						paused: payload.paused === true,
						pausedAt: payload.pausedAt ?? null,
					});
					// Keep the sidebar badge live for the selected row.
					setSessionMeta(prev => {
						const id = selectedIdRef.current;
						if (!id) return prev;
						const row = prev.get(id);
						// Same rule as the open tail: never synthesize a role-less
						// row for a session the list has not published.
						if (!row) return prev;
						const next = new Map(prev);
						next.set(id, { ...row, paused: payload.paused === true });
						return next;
					});
					return;
				}
				if (event.kind.startsWith("provider-")) {
					return;
				}
				// Auto-generated session title landed (async after the first user
				// message — TUI parity): the session-tree label changed, so the
				// sidebar/header must refresh to show it.
				if (event.kind === "title") {
					if (sourceClient === rpcRef.current) void refreshSessions(sourceClient);
					else if (activeRemoteHostIdRef.current) {
						void refreshSecondaryHostRef.current(activeRemoteHostIdRef.current);
					}
					return;
				}
				// Next-input candidate for this session's empty composer. Held in
				// the client-core store so the composer (shared with the mobile
				// shell) reads one source; envelopes only reach the subscribed
				// session, so an absent id means "the selected one".
				if (event.kind === "suggestion") {
					if (!isForActiveSessionClient) return;
					const suggestionPayload = event.payload as { suggestion?: unknown } | undefined;
					const suggestion = typeof suggestionPayload?.suggestion === "string" ? suggestionPayload.suggestion : "";
					const target = event.sessionId ?? selectedIdRef.current;
					if (target) setPromptSuggestion(target, suggestion);
					return;
				}
				// Desktop notifications: the
				// agent turn completing and approval requests. Gated by the
				// notifications setting (musepi-gui-notify).
				if (!isForActiveSessionClient) return;
				const payload = event.payload as
					{ type?: string; message?: { role?: string; content?: unknown } } | undefined;
				if (event.kind === "approval-request") {
					storeRef.current?.apply(event);
					return;
				}
				if (payload?.type === "turn_end") {
					storeRef.current?.apply(event);
					return;
				}
				storeRef.current?.apply(event);
			};
			handleStreamEventRef.current = dispatchStreamEvent;
			client.onEvent = event => dispatchStreamEvent(client, event);
			try {
				await client.connect();
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				if (!preserve && attempt === connectAttemptRef.current && rpcRef.current === client) {
					rpcRef.current = null;
					setStatus("idle");
					setConnectError(message);
					// A failed attempt is a fact the gate renders: without this the
					// shell fell back to "no client" and showed the same page it shows
					// after a deliberate disconnect. Boot() owns its own attempt flag
					// and settles this at the end, so only non-boot callers set it here.
					if (!bootingRef.current) setLastAttemptFailed(true);
				}
				throw new Error(message);
			}
			if (!preserve && (attempt !== connectAttemptRef.current || rpcRef.current !== client)) {
				expectedDisconnectsRef.current.expect(client);
				client.close();
				throw new Error("connection superseded");
			}
			client.run();
			// Verify platform & pinned environmentId BEFORE committing the switch so a
			// colliding port or wrong daemon never replaces the live session.
			if (connectOpts?.verifyTarget) {
				let verifyMeta: {
					version?: string;
					musepiVersion?: string | null;
					environmentId?: string | null;
					platform?: string | null;
					arch?: string | null;
				} | null = null;
				try {
					verifyMeta = await client.request("system.meta");
				} catch (err) {
					if (preserve) {
						expectedDisconnectsRef.current.expect(client);
						client.close();
						throw err instanceof Error ? err : new Error(String(err));
					}
				}
				if (verifyMeta) {
					const check = evaluateConnectedEnvironment({ target: connectOpts.verifyTarget, meta: verifyMeta });
					if (!check.ok) {
						expectedDisconnectsRef.current.expect(client);
						client.close();
						if (check.reason === "wrong-platform") {
							throw new Error(t("settings.wslConnectedToWindows", { label: connectOpts.verifyTarget.label }));
						}
						throw new Error(
							t("settings.environmentIdMismatch", {
								label: connectOpts.verifyTarget.label,
								expected: check.expectedId.slice(0, 8),
								actual: check.actualId.slice(0, 8),
							}),
						);
					}
				}
				rpcHostIdRef.current.set(client, connectOpts.verifyTarget.id);
				if (connectOpts.verifyTarget.id === LOCAL_TARGET_ID) {
					const oldShell = shellRpcRef.current;
					if (oldShell && oldShell !== client && oldShell !== previousClient) {
						expectedDisconnectsRef.current.expect(oldShell);
						oldShell.close();
					}
					shellRpcRef.current = client;
					setShellRpc(client);
				}
			}
			if (preserve) {
				if (previousClient && previousClient !== client) {
					// Keep the resident local daemon client open so UI chrome plugins
					// and local bots never unmount or reload across host switches.
					if (previousClient !== shellRpcRef.current) {
						expectedDisconnectsRef.current.expect(previousClient);
						previousClient.close();
					}
					selectedIdRef.current = null;
					setSelectedId(null);
					storeRef.current?.dispose();
					storeRef.current = null;
					setStore(null);
					snapshotCacheRef.current.clear();
				}
				connectAttemptRef.current += 1;
				rpcRef.current = client;
				setError(null);
				setConnectError(null);
				setStatus("open");
			} else {
				if (attempt !== connectAttemptRef.current || rpcRef.current !== client) {
					expectedDisconnectsRef.current.expect(client);
					client.close();
					throw new Error("connection superseded");
				}
				setStatus("open");
			}
			setRpc(client);
			// Only prefetch the plugin registry for the active client when no resident
			// local shell client is anchored yet (avoids refetching 2.4MB over WSL).
			if (!shellRpcRef.current || shellRpcRef.current === client) {
				prefetchExtensionRegistry(client);
			}
			// Subscribe to daemon global events (extensions.changed /
			// modes.changed …). Without this the daemon never broadcasts
			// HMR invalidation — slot hosts fall back to 10s polling and
			// "instant refresh" is dead code. Fire-and-forget: a missing
			// RPC on older daemons is non-fatal (polling still works).
			client.request("events.subscribe", {}).catch(() => {});
			const hydrateThemes = (): void => {
				void client
					.request<{ themes?: ResolvedPluginTheme[]; errors?: ThemeLoadError[] }>("themes.list", {})
					.then(res => {
						if (Array.isArray(res?.themes)) {
							setPluginThemes(res.themes, Array.isArray(res.errors) ? res.errors : []);
						}
					})
					.catch(() => {
						// Older daemon without themes.list — keep built-in themes cleanly.
					});
			};
			hydrateThemes();
			// Git-dir push: HEAD/index/refs changed outside this window. Drop the
			// affected cache entries and tell mounted surfaces to re-read — no
			// per-directory timer. Knowledge push: any project-knowledge write
			// (panel RPC from another window, the model's `knowledge` tool in
			// any session) re-reads the mounted panel's lists via the same
			// GUI-local event its own writes already dispatch.
			client.addEventListener(event => {
				if (event.kind !== "global-event") return;
				const payload = event.payload as { type?: unknown; roots?: unknown } | undefined;
				if (payload?.type === "themes.changed" || payload?.type === "extensions.changed") {
					hydrateThemes();
					return;
				}
				if (payload?.type === "knowledge.changed") {
					window.dispatchEvent(new CustomEvent("musepi-notes-changed"));
					return;
				}
				if (payload?.type === "mcp.servers.changed") {
					window.dispatchEvent(new CustomEvent("musepi-mcp-servers-changed"));
					return;
				}
				if (payload?.type !== "git.statusChanged") return;
				const roots = Array.isArray(payload.roots)
					? payload.roots.filter((root): root is string => typeof root === "string")
					: [];
				invalidateGitStatuses(roots);
			});
			const reachedUrl = client.connectedUrl;
			// Local tokens rotate every daemon boot; persist the token-free
			// loopback URL and re-read ws.token on the next connect. Web-hosted
			// gateway sessions connect same-origin and never overwrite stored targets.
			if (!webGatewayRef.current) {
				localStorage.setItem("musepi-gui-url", isLoopbackUrl(reachedUrl) ? stripToken(reachedUrl) : reachedUrl);
			}
			// Reaching an endpoint clears a previous failure and records which
			// target boot should try next time. Only a row whose own endpoint
			// answered becomes the chosen row: boot walks discovered ports for
			// the local daemon and normalizes the port, so a WSL/SSH row's URL
			// arrives here only when that row's endpoint is what answered.
			setLastAttemptFailed(false);
			setDisconnectedByUser(false);
			const chosen = chosenTargetIdRef.current;
			const answered = connTargetsRef.current.find(row => row.id === chosen);
			if (
				answered &&
				[answered.url, ...(answered.candidates ?? [])].some(url => stripToken(url) === stripToken(reachedUrl))
			)
				saveChosenTargetId(answered.id);
			// Fetch the session list; errors (unknown method) are non-fatal on
			// older daemons — surface but keep the connection.
			try {
				const meta = await client.request<{
					version: string;
					engine: string;
					musepiVersion?: string | null;
					environmentId?: string | null;
					platform?: string | null;
					arch?: string | null;
				}>("system.meta");
				const verifiedOwnerId = resolveVerifiedHostId({
					targets: connTargetsRef.current,
					endpointUrl: reachedUrl,
					candidateHostId: resolveGatewayActiveTargetId(
						connTargetsRef.current,
						reachedUrl,
						chosen,
						webGatewayRef.current?.wsUrl,
					),
					platform: meta.platform,
				});
				if (verifiedOwnerId) {
					rpcHostIdRef.current.set(client, verifiedOwnerId);
					if (verifiedOwnerId === LOCAL_TARGET_ID && !shellRpcRef.current) {
						shellRpcRef.current = client;
						setShellRpc(client);
					}
					const buffered = pendingProjectsMirrorRef.current;
					if (buffered && buffered.rpc === client) {
						pendingProjectsMirrorRef.current = null;
						const ownerRow = connTargetsRef.current.find(row => row.id === verifiedOwnerId);
						if (ownerRow) {
							updateMultiHostIndex(current =>
								upsertHostSnapshot(current, ownerRow, {
									state: "online",
									projects: buffered.projects,
									error: null,
									updatedAt: Date.now(),
								}),
							);
						}
					}
				}
				const answeredMatchesReached =
					answered !== undefined &&
					[answered.url, ...(answered.candidates ?? [])].some(url => stripToken(url) === stripToken(reachedUrl));
				if (answeredMatchesReached && answered.kind !== "local" && !webGatewayRef.current) {
					const verdict = verifyEnvironmentIdentity(answered.expectedEnvironmentId, meta);
					if (verdict.kind === "pin") {
						setConnTargets(current =>
							storeTarget(current, { ...answered, expectedEnvironmentId: verdict.environmentId }),
						);
					} else if (verdict.kind === "mismatch") {
						pushActionToast({
							kind: "error",
							dedupeKey: `env-id-mismatch:${answered.id}`,
							message: t("settings.environmentIdMismatch", {
								label: answered.label,
								expected: verdict.expectedId.slice(0, 8),
								actual: verdict.actualId.slice(0, 8),
							}),
						});
					}
					const getAppVersion = (window as unknown as { electronAPI?: { getAppVersion?: () => Promise<string> } })
						.electronAPI?.getAppVersion;
					const appVersion = getAppVersion ? await getAppVersion().catch(() => null) : null;
					const serverVersion = meta.musepiVersion ?? meta.version;
					const skew = compareVersionSkew(appVersion, serverVersion);
					if (skew === "server-older" && appVersion && serverVersion) {
						pushActionToast({
							kind: "warning",
							dedupeKey: `env-version-skew:${answered.id}`,
							message: t("settings.versionSkewServerOlder", { server: serverVersion, client: appVersion }),
						});
					} else if (skew === "client-older" && appVersion && serverVersion) {
						pushActionToast({
							kind: "warning",
							dedupeKey: `env-version-skew:${answered.id}`,
							message: t("settings.versionSkewClientOlder", { client: appVersion, server: serverVersion }),
						});
					}
				}
			} catch (err) {
				setError(fmtError("system.meta", err));
			}
			await refreshSessions(client);
			// Subscribe to the process-global freeze state (daemon-wide
			// pause overlay; also returns the current value on boot).
			try {
				const st = await client.request<{
					paused: boolean;
					pausedAt: number | null;
				}>("daemon.pauseStatus");
				if (st)
					setGlobalPause({
						paused: st.paused === true,
						pausedAt: st.pausedAt ?? null,
					});
			} catch {
				// older daemon without the RPC — global pause stays hidden
			}
			// Per-session freeze state syncs on session open (openSession →
			// session.pauseStatus), so the header/banner render correctly for
			// the selected session; nothing global to fetch here.
			// Welcome-composer preselect = the TUI default model (modelRoles.default),
			// so the GUI agrees with the TUI /model panel on new sessions. Same
			// call also pulls the daemon interface language (settings.locale) and
			// the thinking default — both are config.yml-backed single sources
			// (F1/F2 audit fixes, 2026-08-11); the renderer mirrors them locally.
			// Slow settings discovery must not hold the shell: defaults arrive in place.
			void (async (): Promise<void> => {
				try {
					const res = await client.request<{
						modelRoles?: Record<string, string>;
						"settings.locale"?: string;
						defaultThinkingLevel?: string;
					}>("settings.get", {
						keys: ["modelRoles", "settings.locale", "defaultThinkingLevel"],
					});
					if (rpcRef.current !== client) return;
					const dflt = res?.defaultThinkingLevel;
					const dfltLevel =
						dflt === "auto" || (THINKING_LEVELS as readonly string[]).includes(dflt ?? "")
							? (dflt as ThinkingLevel)
							: undefined;
					if (res?.modelRoles?.default) {
						const role = splitRoleValue(res.modelRoles.default);
						// Bare selector for the model preselect; the thinking suffix
						// feeds the thinking preselect (null → inherit → falls back
						// to the configured defaultThinkingLevel; "off" → off).
						if (role) {
							setDefaultModelId(role.model);
							setPresetThinkingLevel(
								role.level === null ? dfltLevel : role.level === "off" ? null : (role.level as ThinkingLevel),
							);
						} else {
							setDefaultModelId(res.modelRoles.default);
						}
					} else {
						setPresetThinkingLevel(dfltLevel);
					}
					const locale = res?.["settings.locale"];
					if (locale === "zh-CN" || locale === "en-US") setLocale(locale);
				} catch {
					// settings RPC unavailable (older daemon) — localStorage fallback stands
				}
			})();
			return client.connectedUrl;
		},
		[refreshSessions],
	);

	// ── Boot: like opencode's desktop — the shell owns the daemon lifecycle.
	// LoadingSplash shows while we try the default URL, then (Electron) probe
	// for a running daemon, then spawn one via daemon-start. Only if all that
	// fails does the error page (with manual entry as advanced option) appear.
	const boot = useCallback(async (): Promise<void> => {
		setBooting(true);
		setConnectError(null);
		setBootPhase("probe");
		// Let the brand intro finish on fast connections. SDK prewarming stays
		// in the daemon and never holds the interactive shell hostage.
		markStartup("boot.start");
		const t0 = performance.now();
		// The row this boot is trying. A boot starts from `url`, which is the row
		// the last attempt started from (or the local fallback when that row did
		// not answer); it ends on whichever endpoint actually answered, so the
		// manager's list shows the success where it happened instead of on a row
		// that was never dialled.
		const bootFrom = resolveGatewayActiveTargetId(
			connTargetsRef.current,
			url,
			chosenTargetIdRef.current,
			webGatewayRef.current?.wsUrl,
		);
		// Boot settles the connection facts the gate reads: a failure here is
		// `unreachable`, a success is `connected` — never "the user disconnected".
		// The row is settled the same way, so a stale error from an earlier launch
		// does not outlive the attempt that replaced it.
		const recordBootOutcome = (ok: boolean, at: string, reason?: string): void => {
			setLastAttemptFailed(!ok);
			setDisconnectedByUser(false);
			const rowId = resolveGatewayActiveTargetId(connTargetsRef.current, at, bootFrom, webGatewayRef.current?.wsUrl);
			if (!rowId) return;
			chosenTargetIdRef.current = rowId;
			setChosenTargetId(rowId);
			saveChosenTargetId(rowId);
			setTargetStatuses(current => {
				// A failure always stores a sentence the row can show. The
				// sentinel is a last resort, not the normal answer: an ordinary
				// cold start (closed port, no throw) passes the reason in.
				const error = ok ? null : (reason ?? connectErrorRef.current ?? t("settings.cannotReachLocalDaemon"));
				// One scrub for every exit: this is the only place a boot result
				// becomes storage, and the reason may quote the token-bearing URL.
				const next = settledStatuses(current, rowId, ok, error);
				saveTargetStatuses(next);
				return next;
			});
		};
		// Remote hosts (instance switcher) skip the Electron version gate and
		// the local probe/spawn fallback — those only make sense for the
		// machine's own daemon.
		// A stored endpoint that does not parse must not throw its way out of
		// boot: it is a value the user or an older build wrote, not a bug here.
		// Anything unparseable is simply not local.
		const isLocalUrl = isLoopbackUrl;
		// Capability-restart guard: one restart attempt per URL per boot. The
		// probe path below recurses through connect → tryUrl, so without this
		// a daemon that STILL lacks the methods after a restart (spawn fell
		// back to an old binary) would restart-loop forever.
		const capabilityRestarted = new Set<string>();
		const tryUrl = async (u: string): Promise<boolean> => {
			try {
				setBootPhase("connect");
				const connectAt = performance.now();
				await connect(u);
				markStartup(`daemon.connected ${Math.round(performance.now() - connectAt)}ms`);
				// OTA/发布一致性:daemon 是 detached 进程(daemon.cjs spawn
				// detached:true),GUI 重启从不刷新它 —— 新版本 GUI 连旧
				// daemon 会看不到新功能(2026-08-17 实测)。daemon.cjs
				// spawn 时注入 MUSEPI_VERSION=GUI 版本,这里与当前 GUI
				// 版本比对:不一致 → daemon-restart(kill+spawn 新代码)
				// 后重连。
				//
				// 版本比对有个盲区:**dev / 工作区自建场景版本号不变**,
				// 代码却已经前进 —— 旧 daemon 与全新 GUI 报同一个
				// musepiVersion,版本门判定"最新",于是新 RPC 在界面上
				// 直接变成 `Unknown method`。所以再加一道能力探测:探
				// REQUIRED_DAEMON_METHODS 里的方法,有缺失就同样重启。
				// 探测失败(方法不存在)与其它错误区分开 —— 只有"确实
				// 答不上来"才算缺失,避免把参数错/权限错误判成陈旧。
				// The version gate restarts only this shell's own daemon. SSH /
				// WSL / Docker loopback forwards keep their own process.
				const localDaemonPort = await probeDaemonPort();
				if (isElectron() && isLocalUrl(u) && daemonPortOf(u, DEFAULT_PORT) === (localDaemonPort ?? DEFAULT_PORT)) {
					setBootPhase("gate");
					const rpc = rpcRef.current;
					const api = (
						window as unknown as {
							electronAPI?: {
								getAppVersion?(): Promise<string>;
								restartDaemon?(port: number): Promise<number>;
								daemonOrphaned?(): Promise<boolean>;
								adoptDaemon?(): Promise<boolean>;
							};
						}
					).electronAPI;
					if (rpc && api?.restartDaemon) {
						const meta = api.getAppVersion
							? await Promise.race([
									rpc
										.request<{ version?: string; musepiVersion?: string | null }>("system.meta")
										.catch(() => null),
									new Promise<null>(resolve => setTimeout(() => resolve(null), 4_000)),
								])
							: null;
						const appVersion = api.getAppVersion ? await api.getAppVersion().catch(() => null) : null;
						let stale = shouldRestartDaemon(meta, appVersion);
						if (!stale && !capabilityRestarted.has(u)) {
							// Bounded probes: the gate runs before the window is
							// usable, so a daemon that answers slowly (or not at
							// all) must not hold it open. A timeout reads as
							// "present" — restart is reserved for an explicit
							// "unknown method"/"unknown extension" answer, which
							// is the only proof the daemon predates this GUI.
							// A stale daemon answers a missing method with an error in
							// milliseconds; only a *slow* one times out. 4 s turned a
							// sluggish probe into a four-second boot, while a timeout is
							// already treated as "answered", so the short bound keeps the
							// stale detection and drops the wait.
							const CAPABILITY_PROBE_TIMEOUT_MS = 1_000;
							const bounded = <T,>(p: Promise<T>): Promise<T | "timeout"> =>
								Promise.race([
									p,
									new Promise<"timeout">(resolve =>
										setTimeout(() => resolve("timeout"), CAPABILITY_PROBE_TIMEOUT_MS),
									),
								]);
							const methodAnswers = await Promise.all(
								REQUIRED_DAEMON_METHODS.map(async method => {
									const outcome = await bounded(
										rpc
											.request(method, daemonMethodProbeParams(method))
											.then(() => "answered" as const)
											.catch(err =>
												isMissingDaemonMethodError(err) ? ("missing" as const) : ("answered" as const),
											),
									);
									return { method, outcome };
								}),
							);
							const answered = methodAnswers
								.filter(entry => entry.outcome !== "missing")
								.map(entry => entry.method);
							const slowProbes = methodAnswers.filter(entry => entry.outcome === "timeout");
							if (slowProbes.length > 0) {
								console.log(
									"[gui] capability probes timed out",
									slowProbes.map(entry => entry.method).join(","),
								);
							}
							stale = shouldRestartForMissingMethods(answered);
							if (!stale) {
								const extensionAnswers = await Promise.all(
									REQUIRED_DAEMON_EXTENSIONS.map(async id => {
										const outcome = await bounded(
											rpc
												.request("extensions.raw", { id })
												.then(() => "answered" as const)
												.catch(err =>
													isMissingDaemonExtensionError(err)
														? ("missing" as const)
														: ("answered" as const),
												),
										);
										return { id, outcome };
									}),
								);
								const answeredExtensions = extensionAnswers
									.filter(entry => entry.outcome !== "missing")
									.map(entry => entry.id);
								stale = shouldRestartForMissingExtensions(answeredExtensions);
							}
						}
						// 所有权接管门:probe→connect 启动路径从不跑 reaper
						// (reaper 只在 daemon-start),于是「上一个 GUI 崩溃/被
						// 不可捕获信号杀死」遗留的孤儿 daemon 会被无限期沿用
						// —— client.pid 永远指向死进程,之后每次退出
						// ownsDaemon() 都是 false,daemon 永远不随客户端退出。
						// 处理:无在跑回合 → 按陈旧同样重启(新代码 + 取得所有
						// 权);有在跑回合 → adopt(守护进程不动,所有权移交给
						// 本 GUI,退出时照常拆卸,回合不受影响)。
						if (!stale && !capabilityRestarted.has(u)) {
							// The two probes do not depend on each other: ownership is
							// an IPC to the shell, "is any turn running" is an RPC. Run
							// them together — serially they cost a full round trip each
							// on the boot path.
							// Bounded: the ownership probe shells out on Windows, and a slow
							// answer must not hold the window. A boot that cannot decide in
							// time keeps the working connection and leaves the decision to
							// the next launch — the same outcome as "not orphaned" here.
							const probes = Promise.all([
								api.daemonOrphaned?.().catch(() => false) ?? Promise.resolve(false),
								rpc.request<Array<{ working?: boolean }>>("session.list").catch(() => null),
							]);
							const decided = await Promise.race([
								probes,
								new Promise<null>(resolve => setTimeout(() => resolve(null), 800)),
							]);
							const orphaned = decided?.[0] ?? false;
							const rows = decided?.[1] ?? null;
							if (orphaned) {
								const working = rows?.some(r => r.working === true) ?? false;
								if (working) {
									await api.adoptDaemon?.().catch(() => {});
								} else {
									stale = true;
								}
							}
						}
						markStartup("version.gate");
						if (stale) {
							capabilityRestarted.add(u);
							const port = daemonPortOf(u, DEFAULT_PORT);
							expectedDisconnectsRef.current.expect(rpc);
							await api.restartDaemon(port);
							await connect(u);
							markStartup("daemon.restarted");
						}
					}
				}
				return true;
			} catch {
				return false;
			}
		};
		// The attempt itself never has to be right about "nothing happened":
		// `runBootAttempt` turns a throw, or a return without a settlement, into
		// a recorded failure. Without that, a launch that never connected could
		// leave `lastAttemptFailed` false and render the calm manager.
		let outcome: BootOutcome;
		try {
			if (!isElectron() && isWebHostedDocument()) {
				const gw = await probeWebGateway({ onClearHash: () => clearHashToken() });
				if (gw) {
					webGatewayRef.current = gw;
					setWebGateway(gw);
					setUrl(gw.wsUrl);
					if (gw.authRequired && !gw.authenticated) {
						setDisconnectedByUser(false);
						setLastAttemptFailed(false);
						return;
					}
					outcome = await runBootAttempt(
						async settle => {
							setDisconnectedByUser(false);
							setLastAttemptFailed(false);
							if (await tryUrl(gw.wsUrl)) {
								settle(true, gw.wsUrl);
								return;
							}
							settle(false, gw.wsUrl, connectErrorRef.current ?? t("settings.cannotReachLocalDaemon"));
						},
						{ at: gw.wsUrl, reason: t("settings.cannotReachLocalDaemon") },
					);
					if (outcome.threw) setConnectError(outcome.reason);
					recordBootOutcome(outcome.ok, outcome.at, outcome.reason ?? undefined);
					return;
				}
			}
			outcome = await runBootAttempt(
				async settle => {
					// A closed port cannot answer a handshake: skip the attempt instead of
					// waiting out its timeout (measured ~2 s on the boot path).
					setDisconnectedByUser(false);
					setLastAttemptFailed(false);
					const initialPort = daemonPortOf(url, DEFAULT_PORT);
					const reachable = !(isElectron() && isLocalUrl(url)) || (await daemonPortOpen(initialPort));
					if (reachable && (await tryUrl(url)) === true) {
						settle(true, url);
						return;
					}
					// Electron shell: discover a running daemon, else spawn one.
					if (isElectron() && isLocalUrl(url)) {
						setBootPhase("probe");
						const probeAt = performance.now();
						const port = await probeDaemonPort();
						markStartup(`daemon.probed ${Math.round(performance.now() - probeAt)}ms :${port ?? 0}`);
						if (port && (await tryUrl(`ws://127.0.0.1:${port}`)) === true) {
							settle(true, `ws://127.0.0.1:${port}`);
							return;
						}
						try {
							setBootPhase("spawn");
							const spawned = await startDaemonViaShell(DEFAULT_PORT);
							markStartup("daemon.spawned");
							if (await tryUrl(`ws://127.0.0.1:${spawned}`)) {
								settle(true, `ws://127.0.0.1:${spawned}`);
								return;
							}
							// The spawn returned a port but the first WebSocket handshake
							// raced the listener; retry once before giving up.
							await new Promise(resolve => setTimeout(resolve, 400));
							if (await tryUrl(`ws://127.0.0.1:${spawned}`)) {
								settle(true, `ws://127.0.0.1:${spawned}`);
								return;
							}
						} catch (err) {
							const msg = err instanceof Error ? err.message : String(err);
							connectErrorRef.current = msg;
							setConnectError(msg);
						}
					}
					// Every path above settled on success: getting here means the boot
					// tried and failed. The reason is the captured connect error when one
					// exists; a closed port never calls `connect()`, so an ordinary cold
					// start falls back to the translated sentence instead of a sentinel.
					settle(false, url, connectErrorRef.current ?? t("settings.cannotReachLocalDaemon"));
				},
				{ at: url, reason: t("settings.cannotReachLocalDaemon") },
			);
			if (outcome.threw) setConnectError(outcome.reason);
			recordBootOutcome(outcome.ok, outcome.at, outcome.reason ?? undefined);
		} finally {
			// Keep the minimum splash hold short (360ms) so warm daemon starts
			// enter the main UI briskly without an artificial pause.
			const holdMs = 360;
			const elapsed = performance.now() - t0;
			if (elapsed < holdMs) {
				const { promise, resolve } = Promise.withResolvers<void>();
				setTimeout(resolve, holdMs - elapsed);
				await promise;
			}
			markStartup("boot.done");
			setBooting(false);
		}
	}, [connect, url]);

	useEffect(() => {
		if (bootRef.current) return;
		bootRef.current = true;
		void boot();
	}, [boot]);

	// ── Unexpected-drop recovery (sleep/wake freeze fix, 2026-08-20) ───────
	// An unannounced close (daemon restart / machine sleep) MUST NOT be
	// restored in place — ce1c9284d documented that path freezing the
	// main-window renderer (CPU idle, console alive, clicks dead). The
	// proven-working recovery is what the 重新连接 button does: stop the
	// stale client's backoff retry, show the splash, boot() from a clean
	// state (fresh client + full init: events.subscribe, daemon.pauseStatus,
	// settings, session re-open). Pause state lives in the daemon, so a
	// global or per-session pause survives the reconnect and is re-fetched
	// during boot + openSession — nothing about pause is lost here.
	const recoveringRef = useRef(false);
	const recoverFromDropRef = useRef<() => void>(() => {});
	recoverFromDropRef.current = (): void => {
		if (recoveringRef.current) return;
		const currentRpc = rpcRef.current;
		const close = currentRpc?.lastClose;
		if (
			webGatewayRef.current?.authRequired &&
			isGatewayAuthLoss({ closeCode: close?.code, closeReason: close?.reason })
		) {
			recoveringRef.current = true;
			connectAttemptRef.current += 1;
			currentRpc?.close();
			if (shellRpcRef.current && shellRpcRef.current !== currentRpc) {
				expectedDisconnectsRef.current.expect(shellRpcRef.current);
				shellRpcRef.current.close();
			}
			shellRpcRef.current = null;
			setShellRpc(null);
			rpcRef.current = null;
			setRpc(null);
			void logoutWebGateway();
			const next = { ...webGatewayRef.current, authenticated: false, scope: undefined };
			webGatewayRef.current = next;
			setWebGateway(next);
			setConnectError(t("shell.webGatewaySessionExpired"));
			setBooting(false);
			recoveringRef.current = false;
			return;
		}
		recoveringRef.current = true;
		setBooting(true); // splash first — the main UI never flashes the error page
		connectAttemptRef.current += 1;
		currentRpc?.close(); // stop the stale client's backoff retry loop
		if (shellRpcRef.current && shellRpcRef.current !== currentRpc) {
			expectedDisconnectsRef.current.expect(shellRpcRef.current);
			shellRpcRef.current.close();
		}
		shellRpcRef.current = null;
		setShellRpc(null);
		rpcRef.current = null;
		setRpc(null);
		void boot().finally(() => {
			recoveringRef.current = false;
		});
	};

	// macOS sleep/wake: Electron tears down the renderer's WebSocket on
	// system sleep (electron#19993); the main process pushes a resume event
	// (powerMonitor) that fires reliably on wake where visibilitychange /
	// online may not. Recover proactively instead of waiting for the
	// keepalive loop to notice the dead socket.
	useEffect(() => {
		if (!window.electronAPI?.onPowerResume) return;
		return window.electronAPI.onPowerResume(() => recoverFromDropRef.current());
	}, []);

	useEffect(() => {
		const syncOnline = (): void => setBrowserOnline(navigator.onLine);
		window.addEventListener("online", syncOnline);
		window.addEventListener("offline", syncOnline);
		return () => {
			window.removeEventListener("online", syncOnline);
			window.removeEventListener("offline", syncOnline);
		};
	}, []);

	// Browser tabs do not get Electron's powerMonitor resume event. Recover
	// when the page comes back online or becomes visible with a dead socket.
	useEffect(() => {
		if (isElectron()) return;
		const recoverIfNeeded = (): void => {
			if (document.visibilityState !== "visible") return;
			if (!rpcRef.current) return;
			if (statusRef.current !== "open") recoverFromDropRef.current();
		};
		window.addEventListener("online", recoverIfNeeded);
		document.addEventListener("visibilitychange", recoverIfNeeded);
		return () => {
			window.removeEventListener("online", recoverIfNeeded);
			document.removeEventListener("visibilitychange", recoverIfNeeded);
		};
	}, []);

	useEffect(() => {
		if (status !== "open") {
			setLinkRttMs(null);
			return;
		}
		let lastPingSeq = -1;
		let consecutiveSlow = 0;
		const readRtt = (): void => {
			if (document.visibilityState === "hidden") {
				consecutiveSlow = 0;
				setLinkRttMs(null);
				return;
			}
			const client = rpcRef.current;
			if (!client) {
				setLinkRttMs(null);
				return;
			}
			const seq = client.pingSeq;
			if (seq === lastPingSeq) return;
			lastPingSeq = seq;
			const rtt = client.lastRttMs;
			if (typeof rtt === "number" && rtt >= 800) {
				consecutiveSlow += 1;
				if (consecutiveSlow >= 2) setLinkRttMs(rtt);
			} else {
				consecutiveSlow = 0;
				setLinkRttMs(rtt);
			}
		};
		readRtt();
		const timer = setInterval(readRtt, 5_000);
		return () => clearInterval(timer);
	}, [status]);

	// Route transient connection health notices (offline, reconnecting, high latency)
	// into the unified corner ActionToastStack as ephemeral toasts so they never
	// shift the workspace layout or pollute persistent notification history.
	useEffect(() => {
		if (!browserOnline) {
			dismissActionToastSource("conn:reconnecting");
			dismissActionToastSource("conn:high-latency");
			pushActionToast({
				kind: "error",
				dedupeKey: "conn:offline",
				ephemeral: true,
				message: t("shell.webGatewayOffline"),
			});
			return;
		}
		dismissActionToastSource("conn:offline");
		if ((status === "connecting" || status === "closed") && !booting) {
			dismissActionToastSource("conn:high-latency");
			pushActionToast({
				kind: "info",
				dedupeKey: "conn:reconnecting",
				ephemeral: true,
				message: t("shell.webGatewayReconnecting"),
			});
			return;
		}
		dismissActionToastSource("conn:reconnecting");
		if (status === "open" && typeof linkRttMs === "number" && linkRttMs >= 800) {
			const url = rpcRef.current?.connectedUrl ?? "";
			const isLoopback = /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(url);
			pushActionToast({
				kind: "info",
				dedupeKey: "conn:high-latency",
				ephemeral: true,
				message: t(isLoopback ? "shell.webGatewayHighLatencyLocal" : "shell.webGatewayHighLatency", {
					ms: linkRttMs,
				}),
			});
			return;
		}
		dismissActionToastSource("conn:high-latency");
	}, [browserOnline, status, booting, linkRttMs]);

	// Lid-closed sleep prevention is a machine-side effect (assertion, lid
	// action, inhibitor) the daemon cannot own, so the shell mirrors the
	// stored setting onto itself — at launch and after every write.
	useEffect(() => {
		if (!rpc) return;
		return syncLidSleepToShell(rpc);
	}, [rpc]);

	// Desktop custom-protocol OAuth callback (musepi://oauth/callback): the
	// shell forwards the URL, the daemon validates state and finishes the flow.
	useEffect(() => {
		const onCallback = window.electronAPI?.onOAuthCallback;
		if (!onCallback) return;
		return onCallback(url => {
			const client = rpcRef.current;
			if (client) void client.request("mcp.oauth.callback", { url }).catch(() => {});
		});
	}, []);

	// Installed saved-app launcher link (musepi://app/<id>?window=1): main
	// sends `app:open`; resolve the app through library.read once the daemon
	// RPC is ready, then ask main to open/update its own window. Requests that
	// arrive before the RPC is connected wait in the bridge queue.
	const appOpenBridgeRef = useRef<ReturnType<typeof createAppOpenBridge> | null>(null);
	useEffect(() => {
		const api = window.electronAPI?.appInstall;
		if (!api?.onOpenApp) return;
		const bridge = createAppOpenBridge({
			getRpc: () => rpcRef.current,
			api,
			onError: (error, id) => console.warn(`[app-install] couldn't open saved app ${id}: ${error}`),
		});
		appOpenBridgeRef.current = bridge;
		const off = api.onOpenApp(payload => {
			const id = typeof payload?.id === "string" ? payload.id : "";
			if (id) void bridge.handle(id);
		});
		return () => {
			off();
			if (appOpenBridgeRef.current === bridge) appOpenBridgeRef.current = null;
		};
	}, []);
	useEffect(() => {
		if (rpc) void appOpenBridgeRef.current?.flush();
	}, [rpc]);

	const disconnect = useCallback((): void => {
		storeRef.current?.dispose();
		storeRef.current = null;
		setStore(null);
		setSelectedId(null);
		selectedIdRef.current = null;
		setPauseInfo({ sessionId: null, paused: false, pausedAt: null });
		const currentRpc = rpcRef.current;
		connectAttemptRef.current += 1;
		currentRpc?.close();
		if (shellRpcRef.current && shellRpcRef.current !== currentRpc) {
			expectedDisconnectsRef.current.expect(shellRpcRef.current);
			shellRpcRef.current.close();
		}
		shellRpcRef.current = null;
		setShellRpc(null);
		setPendingTargetHostId(null);
		rpcRef.current = null;
		setRpc(null);
		setStatus("idle");
		if (webGatewayRef.current?.authRequired) {
			void logoutWebGateway();
			const next = { ...webGatewayRef.current, authenticated: false };
			webGatewayRef.current = next;
			setWebGateway(next);
		}
		// The distinction this exists for: an intentional disconnect is not a
		// failure, so the gate must show the connection manager, not 无法连接.
		setDisconnectedByUser(true);
		setAttempting(false);
		setAttemptTargetId(null);
	}, []);

	/** Shared WSL preflight + isolated port + managed daemon start + in-memory token read. */
	const prepareWslTarget = useCallback(
		async (
			target: ConnectionTarget,
			opts: { onInfo?: (dedupeKey: string, message: string) => void } = {},
		): Promise<
			{ ok: true; effectiveTarget: ConnectionTarget; wslToken?: string } | { ok: false; message: string }
		> => {
			const bridge = shellBridge();
			const localRow = connTargetsRef.current.find(row => row.id === LOCAL_TARGET_ID);
			const localPort = daemonPortOf(localRow?.url ?? localTargetUrl(DEFAULT_PORT));
			let effectiveTarget = target;
			let wslToken: string | undefined;
			let distro = target.distro?.trim() ?? "";
			let wslMusepiPath: string | undefined;
			// 0) Pin/verify Windows Lxss registration GUID and follow distro renames.
			if (distro && bridge?.readWslDistroGuid) {
				const guidRes = await bridge
					.readWslDistroGuid({ distro, expectedGuid: target.expectedWslDistroGuid })
					.catch(() => null);
				if (guidRes?.ok) {
					const guidVerdict = verifyWslDistroGuid(target.expectedWslDistroGuid, guidRes.guid);
					if (guidVerdict.kind === "mismatch") {
						return {
							ok: false,
							message: t("settings.wslDistroGuidMismatch", {
								distro,
								expected: guidVerdict.expectedGuid.slice(0, 8),
								actual: guidVerdict.actualGuid.slice(0, 8),
							}),
						};
					}
					if (guidVerdict.kind === "pin") {
						effectiveTarget = { ...effectiveTarget, expectedWslDistroGuid: guidVerdict.guid };
					}
					if (guidRes.renamedFrom && guidRes.distro && guidRes.distro !== distro) {
						const prevDistro = distro;
						distro = guidRes.distro;
						effectiveTarget = { ...effectiveTarget, distro };
						opts.onInfo?.(
							`wsl-renamed:${target.id}`,
							t("settings.wslDistroRenamed", { from: prevDistro, to: distro }),
						);
					}
				}
			}
			// 1) Pre-flight: verify `musepi` exists inside the target WSL distro.
			if (distro && bridge?.probeWslMusepi) {
				const probe = await bridge.probeWslMusepi({ distro });
				const verdict = evaluateWslProbeOutcome(probe, distro);
				if (!verdict.ok) {
					if (
						verdict.reason === "musepi-not-installed" &&
						bridge.getWslArtifactStatus &&
						bridge.deployWslArtifact
					) {
						const artifact = await bridge.getWslArtifactStatus({ distro }).catch(() => null);
						if (artifact?.available) {
							opts.onInfo?.(`wsl-deploy:${target.id}`, t("settings.wslDeploying"));
							const deployed = await bridge.deployWslArtifact({ distro });
							if (!deployed.ok) {
								return {
									ok: false,
									message: t("settings.wslDeployFailed", { distro, error: deployed.error || deployed.reason }),
								};
							}
							wslMusepiPath = deployed.path;
						}
					}
					if (!wslMusepiPath) {
						const msg = verdict.installCommand
							? t("settings.wslMusepiMissing", { distro, cmd: verdict.installCommand })
							: t("settings.wslProbeFailed", { distro, error: verdict.detail });
						return { ok: false, message: msg };
					}
				} else {
					wslMusepiPath = verdict.path;
				}
			}
			// 2) Isolate loopback port away from the Windows local daemon (8300).
			const managed = managedStatusesRef.current[target.id];
			let port =
				managed?.status === "running" && managed.listeningPort
					? managed.listeningPort
					: daemonPortOf(effectiveTarget.url);
			if (managed?.status !== "running" && isTargetPortCollidingWithLocal(effectiveTarget, localPort)) {
				const avoid = [
					localPort,
					...connTargetsRef.current
						.filter(row => row.id !== target.id && isLoopbackUrl(row.url))
						.map(row => daemonPortOf(row.url)),
				];
				const free = await bridge?.findFreeLoopbackPort?.(avoid).catch(() => null);
				port =
					typeof free === "number" && free > 0 ? free : suggestForwardedPort(connTargetsRef.current, localPort);
			}
			if (port !== daemonPortOf(effectiveTarget.url)) {
				effectiveTarget = { ...effectiveTarget, url: withReplacedPort(effectiveTarget.url, port) };
			}
			// 3) Auto-start the managed WSL daemon when not already running.
			if (distro && bridge?.startWslDaemon && managed?.status !== "running") {
				let started = await bridge.startWslDaemon({
					id: target.id,
					distro,
					port,
					...(wslMusepiPath ? { musepiPath: wslMusepiPath } : {}),
				});
				if (!started.ok && started.reason === "port-in-use") {
					const avoid = [
						localPort,
						port,
						...connTargetsRef.current
							.filter(row => row.id !== target.id && isLoopbackUrl(row.url))
							.map(row => daemonPortOf(row.url)),
					];
					const free = await bridge.findFreeLoopbackPort?.(avoid).catch(() => null);
					const retryPort =
						typeof free === "number" && free > 0
							? free
							: suggestForwardedPort([...connTargetsRef.current, effectiveTarget], localPort);
					port = retryPort;
					effectiveTarget = { ...effectiveTarget, url: withReplacedPort(effectiveTarget.url, retryPort) };
					started = await bridge.startWslDaemon({
						id: target.id,
						distro,
						port: retryPort,
						...(wslMusepiPath ? { musepiPath: wslMusepiPath } : {}),
					});
				}
				if (!started.ok && started.reason !== "already-running") {
					const reason = started.status?.error || started.error || started.reason;
					return { ok: false, message: t("settings.wslStartFailed", { distro, error: reason }) };
				}
			}
			// 3b) Read the WSL daemon's per-boot `ws.token` strictly in memory.
			if (distro && !effectiveTarget.token && bridge?.readWslDaemonToken) {
				const tokRes = await bridge.readWslDaemonToken({ distro }).catch(() => null);
				if (tokRes?.ok && tokRes.token) wslToken = tokRes.token;
			}
			return { ok: true, effectiveTarget, ...(wslToken ? { wslToken } : {}) };
		},
		[],
	);

	/** Connect from one stored target: the only path the manager and switchers use. */
	const connectToTarget = useCallback(
		/**
		 * Switch the shell to one instance using probe -> isolate port -> start
		 * -> verify -> commit semantics (OpenMausBot `switchLocalEnvironment`
		 * parity). If any step fails while another environment is live, stay on
		 * the current environment and surface the error instead of mutating `url`
		 * or `chosenTargetId`.
		 */
		async (target: ConnectionTarget): Promise<boolean> => {
			const hasLiveSession = rpcRef.current !== null && status === "open";
			const preserve = hasLiveSession && target.id !== activeTargetId;
			let effectiveTarget = target;
			let wslToken: string | undefined;
			setSwitchingTargetId(target.id);
			if (!preserve) {
				setDisconnectedByUser(false);
				setLastAttemptFailed(false);
				setAttempting(true);
				setAttemptTargetId(target.id);
			}

			const recordFailure = (rawMessage: string): void => {
				const message = scrubTokenFromText(rawMessage);
				setTargetStatuses(current => {
					const next = settledStatuses(current, target.id, false, message);
					saveTargetStatuses(next);
					return next;
				});
				if (!preserve) setLastAttemptFailed(true);
				pushActionToast({ kind: "error", dedupeKey: `env-switch-err:${target.id}`, message });
			};

			try {
				if (target.kind === "wsl") {
					const prepared = await prepareWslTarget(target, {
						onInfo: (dedupeKey, message) => pushActionToast({ kind: "info", dedupeKey, message }),
					});
					if (!prepared.ok) {
						recordFailure(prepared.message);
						return false;
					}
					effectiveTarget = prepared.effectiveTarget;
					wslToken = prepared.wslToken;
				}

				if (target.kind === "ssh" || target.kind === "docker") {
					const prepared = await ensureManagedForwardedTarget({
						target,
						defaultPort: DEFAULT_PORT,
						getStatus: () => managedStatusesRef.current[target.id],
						cannotReachMessage: t("settings.cannotReachLocalDaemon"),
					});
					if (!prepared.ok) {
						recordFailure(prepared.message);
						return false;
					}
					effectiveTarget = prepared.effectiveTarget;
				}

				const persistTarget = effectiveTarget;
				if (webGatewayRef.current && (effectiveTarget.id === LOCAL_TARGET_ID || effectiveTarget.kind === "local")) {
					effectiveTarget = bindGatewayLocalTarget(effectiveTarget, webGatewayRef.current.wsUrl);
				}

				const candidateUrls = buildCandidateUrls(effectiveTarget).map(candidate =>
					wslToken ? withWsToken(candidate, wslToken) : candidate,
				);
				const reached = await connect(candidateUrls, {
					verifyTarget: effectiveTarget,
					preserveOnFailure: preserve,
				});

				// 4) Commit chosen target & persisted endpoint/GUID/distro ONLY after connect + verify succeeded.
				// Gateway `/ws` is an in-memory bind; the stored local row keeps its loopback port.
				if (
					persistTarget.url !== target.url ||
					persistTarget.expectedWslDistroGuid !== target.expectedWslDistroGuid ||
					persistTarget.distro !== target.distro
				) {
					setConnTargets(current => storeTarget(current, persistTarget));
				}
				const reachedMatchesRow = targetMatchesEndpoint(effectiveTarget, reached);
				const reachedId = reachedMatchesRow
					? effectiveTarget.id
					: (connTargetsRef.current.find(row => targetMatchesEndpoint(row, reached))?.id ?? effectiveTarget.id);
				setDisconnectedByUser(false);
				setLastAttemptFailed(false);
				chosenTargetIdRef.current = reachedId;
				setChosenTargetId(reachedId);
				saveChosenTargetId(reachedId);
				setUrl(stripToken(reached));
				if (rpcRef.current) rpcHostIdRef.current.set(rpcRef.current, reachedId);
				setTargetStatuses(current => {
					const next = settledStatuses(current, reachedId, true, null);
					saveTargetStatuses(next);
					return next;
				});
				return true;
			} catch (err) {
				recordFailure(err instanceof Error ? err.message : String(err));
				return false;
			} finally {
				setSwitchingTargetId(null);
				if (!preserve) {
					setAttempting(false);
					setAttemptTargetId(null);
				}
			}
		},
		[connect, status, activeTargetId, prepareWslTarget],
	);

	/**
	 * Obtain an open `RpcClient` for any configured host via `NodeConnectionPool`
	 * without switching the active daemon or hiding the current host's sessions.
	 */
	const ensureHostRpc = useCallback(
		async (target: ConnectionTarget): Promise<RpcClient | null> => {
			if (
				target.id === activeTargetId &&
				rpcRef.current &&
				status === "open" &&
				rpcHostIdRef.current.get(rpcRef.current) === target.id
			) {
				return rpcRef.current;
			}
			// Fast path: reuse an already-open pooled connection immediately so
			// switching between local and WSL never re-runs wsl.exe probes.
			const pooledOpenClient =
				nodePoolRef.current?.status(target.id) === "open"
					? (nodePoolRef.current.getClient(target.id) as unknown as RpcClient | null)
					: null;
			if (pooledOpenClient) {
				if (rpcHostIdRef.current.get(pooledOpenClient) !== target.id) {
					rpcHostIdRef.current.set(pooledOpenClient, target.id);
				}
				return pooledOpenClient;
			}
			const existingFlight = inFlightHostRpcRef.current.get(target.id);
			if (existingFlight) return existingFlight;
			const pending = (async (): Promise<RpcClient | null> => {
				const pool = nodePoolRef.current;
				if (!pool) return null;
				let transientTarget: ConnectionTarget = target;
				if (webGatewayRef.current && (transientTarget.id === LOCAL_TARGET_ID || transientTarget.kind === "local")) {
					transientTarget = bindGatewayLocalTarget(transientTarget, webGatewayRef.current.wsUrl);
				}
				if (target.kind === "wsl") {
					const prepared = await prepareWslTarget(target);
					if (!prepared.ok) throw new Error(prepared.message);
					transientTarget = prepared.wslToken
						? { ...prepared.effectiveTarget, token: prepared.wslToken }
						: prepared.effectiveTarget;
					if (
						prepared.effectiveTarget.url !== target.url ||
						prepared.effectiveTarget.expectedWslDistroGuid !== target.expectedWslDistroGuid ||
						prepared.effectiveTarget.distro !== target.distro
					) {
						setConnTargets(current => storeTarget(current, prepared.effectiveTarget));
					}
				}
				pool.register(transientTarget);
				preparedTargetConnRef.current.set(target.id, {
					url: transientTarget.url,
					...(transientTarget.token ? { token: transientTarget.token } : {}),
				});
				const client = (await pool.connect(transientTarget.id)) as unknown as RpcClient;
				if (target.kind !== "local") {
					const meta = await client
						.request<{
							environmentId?: string | null;
							platform?: string | null;
						}>("system.meta")
						.catch(err => {
							pool.disconnect(transientTarget.id);
							throw err;
						});
					const check = evaluateConnectedEnvironment({ target: transientTarget, meta });
					if (!check.ok) {
						pool.disconnect(transientTarget.id);
						if (check.reason === "wrong-platform") {
							throw new Error(t("settings.wslConnectedToWindows", { label: target.label }));
						}
						throw new Error(
							t("settings.environmentIdMismatch", {
								label: target.label,
								expected: check.expectedId.slice(0, 8),
								actual: check.actualId.slice(0, 8),
							}),
						);
					}
				}
				rpcHostIdRef.current.set(client, target.id);
				return client;
			})().finally(() => {
				if (inFlightHostRpcRef.current.get(target.id) === pending) {
					inFlightHostRpcRef.current.delete(target.id);
				}
			});
			inFlightHostRpcRef.current.set(target.id, pending);
			return pending;
		},
		[activeTargetId, status, prepareWslTarget],
	);

	const refreshSecondaryHost = useCallback(
		async (hostId: string): Promise<void> => {
			const target = connTargetsRef.current.find(row => row.id === hostId);
			if (!target) return;
			// Keep an already-online host green during quiet background refreshes
			// instead of flashing amber `连接中…` on every session.send / poll.
			updateMultiHostIndex(current => {
				const existing = current[target.id];
				if (existing?.state === "online" && nodePoolRef.current?.status(target.id) === "open") {
					return current;
				}
				return upsertHostSnapshot(current, target, { state: "connecting", error: null });
			});
			try {
				const client = await ensureHostRpc(target);
				if (!client) throw new Error(t("locationGuide.connectFailed", { host: target.label }));
				const [rows, sessionRows, sessionTree, availableModels] = await Promise.all([
					listProjects(client),
					client.request<Array<SessionMetaRow & { id: string }>>("session.list"),
					client.request<SessionListNode[]>("session.tree").catch(() => null),
					client.request<unknown>("models.listAvailable", {}).catch(() => null),
				]);
				if (availableModels !== null) {
					const modelList = Array.isArray(availableModels)
						? availableModels
						: Array.isArray((availableModels as { models?: unknown[] } | null)?.models)
							? (availableModels as { models: unknown[] }).models
							: [];
					targetHostModelsCacheRef.current.set(target.id, {
						status: modelList.length === 0 ? "no-models" : "ready",
						modelCount: modelList.length,
					});
				}
				const projects = visibleSidebarProjects(rows);
				const sessions: CachedHostSession[] = buildCachedHostSessionsFromTree(sessionTree, sessionRows);
				updateMultiHostIndex(current =>
					upsertHostSnapshot(current, target, {
						state: "online",
						projects,
						sessions,
						error: null,
						updatedAt: Date.now(),
					}),
				);
			} catch (failure) {
				const message = scrubTokenFromText(failure instanceof Error ? failure.message : String(failure));
				updateMultiHostIndex(current => upsertHostSnapshot(current, target, { state: "error", error: message }));
				pushActionToast({ kind: "error", dedupeKey: `host-sync:${hostId}`, message });
			}
		},
		[ensureHostRpc, updateMultiHostIndex],
	);
	refreshSecondaryHostRef.current = refreshSecondaryHost;

	// Automatically hydrate already-running managed secondary hosts without cold-booting offline ones,
	// and ensure `local` never stays empty if the shell is ever anchored to a remote target.
	const syncedRunningRef = useRef<Set<string>>(new Set());
	useEffect(() => {
		for (const target of connTargets) {
			if (target.id === activeTargetId) continue;
			if (target.id === LOCAL_TARGET_ID) {
				const localSnap = multiHostIndex[LOCAL_TARGET_ID];
				const empty = !localSnap || (localSnap.projects.length === 0 && localSnap.sessions.length === 0);
				if (empty && !syncedRunningRef.current.has(LOCAL_TARGET_ID)) {
					syncedRunningRef.current.add(LOCAL_TARGET_ID);
					void refreshSecondaryHost(LOCAL_TARGET_ID);
				}
				continue;
			}
			const managed = managedStatuses[target.id];
			if (managed?.status === "running" && !syncedRunningRef.current.has(target.id)) {
				syncedRunningRef.current.add(target.id);
				void refreshSecondaryHost(target.id);
			} else if (managed?.status !== "running") {
				syncedRunningRef.current.delete(target.id);
			}
		}
	}, [connTargets, managedStatuses, activeTargetId, multiHostIndex, refreshSecondaryHost]);

	const probeTargetHostModels = useCallback(
		async (hostId: string): Promise<void> => {
			const target = connTargetsRef.current.find(row => row.id === hostId);
			if (!target) return;
			const seq = ++targetHostProbeSeqRef.current;
			const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
				new Promise<T>((resolve, reject) => {
					const timer = setTimeout(() => reject(new Error(`${label} timed out (${Math.round(ms / 1000)}s)`)), ms);
					promise.then(
						value => {
							clearTimeout(timer);
							resolve(value);
						},
						err => {
							clearTimeout(timer);
							reject(err);
						},
					);
				});
			const cached = targetHostModelsCacheRef.current.get(hostId);
			if (cached && nodePoolRef.current?.status(hostId) === "open") {
				setTargetHostProbe({ hostId, status: cached.status, modelCount: cached.modelCount });
			} else {
				setTargetHostProbe({ hostId, status: "checking" });
			}
			try {
				const client = await withTimeout(ensureHostRpc(target), 25_000, `connect ${target.label}`);
				if (targetHostProbeSeqRef.current !== seq) return;
				if (!client) {
					setTargetHostProbe({
						hostId,
						status: "error",
						error: t("locationGuide.connectFailed", { host: target.label }),
					});
					return;
				}
				const available = await withTimeout(
					client.request<unknown>("models.listAvailable", {}),
					10_000,
					"models.listAvailable",
				);
				if (targetHostProbeSeqRef.current !== seq) return;
				const list = Array.isArray(available)
					? available
					: Array.isArray((available as { models?: unknown[] } | null)?.models)
						? (available as { models: unknown[] }).models
						: [];
				if (list.length === 0) {
					targetHostModelsCacheRef.current.set(hostId, { status: "no-models", modelCount: 0 });
					setTargetHostProbe({ hostId, status: "no-models", modelCount: 0 });
				} else {
					targetHostModelsCacheRef.current.set(hostId, { status: "ready", modelCount: list.length });
					setTargetHostProbe({ hostId, status: "ready", modelCount: list.length });
				}
			} catch (err) {
				if (targetHostProbeSeqRef.current !== seq) return;
				setTargetHostProbe({
					hostId,
					status: "error",
					error: scrubTokenFromText(err instanceof Error ? err.message : String(err)),
				});
			}
		},
		[ensureHostRpc],
	);

	const activeRemoteProbeHostId =
		selectedId && sessionHostMap[selectedId] && sessionHostMap[selectedId] !== activeTargetId
			? sessionHostMap[selectedId]!
			: !store && pendingTargetHostId && pendingTargetHostId !== activeTargetId
				? pendingTargetHostId
				: null;
	useEffect(() => {
		if (!activeRemoteProbeHostId) {
			setTargetHostProbe(current => (current ? null : current));
			return;
		}
		void probeTargetHostModels(activeRemoteProbeHostId);
		if (!store) void refreshSecondaryHost(activeRemoteProbeHostId);
	}, [activeRemoteProbeHostId, store, probeTargetHostModels, refreshSecondaryHost]);

	const syncApiKeysToTarget = useCallback(
		async (hostId: string): Promise<void> => {
			const localClient = shellRpcRef.current ?? rpcRef.current;
			const target = connTargetsRef.current.find(row => row.id === hostId);
			if (!localClient || !target) return;
			setTargetHostProbe(current =>
				current && current.hostId === hostId ? { ...current, syncing: true } : current,
			);
			try {
				await ensureHostRpc(target);
				const conn = preparedTargetConnRef.current.get(target.id);
				if (!conn) throw new Error(t("locationGuide.connectFailed", { host: target.label }));
				const listing = await localClient.request<{
					providers?: Array<{ providerId: string; name: string; count: number }>;
				}>("providers.listSyncableApiKeys", {});
				const providers = listing?.providers ?? [];
				if (providers.length === 0) {
					pushActionToast({ kind: "info", message: t("multiHost.syncKeysNone") });
					setTargetHostProbe(current =>
						current && current.hostId === hostId ? { ...current, syncing: false } : current,
					);
					return;
				}
				const names = providers.map(p => p.name).join("、");
				const accepted = await confirm(
					t("multiHost.syncKeysConfirmTitle", { host: target.label }),
					t("multiHost.syncKeysConfirmAction"),
					{ body: t("multiHost.syncKeysConfirmBody", { host: target.label, providers: names }) },
				);
				if (!accepted) {
					setTargetHostProbe(current =>
						current && current.hostId === hostId ? { ...current, syncing: false } : current,
					);
					return;
				}
				const res = await localClient.request<{
					synced?: string[];
					failed?: Array<{ providerId: string; error: string }>;
				}>("providers.syncApiKeys", {
					targetWsUrl: conn.url,
					...(conn.token ? { targetToken: conn.token } : {}),
					providerIds: providers.map(p => p.providerId),
				});
				const synced = res?.synced ?? [];
				const failed = res?.failed ?? [];
				if (failed.length > 0) {
					pushActionToast({
						kind: "warning",
						message: t("multiHost.syncKeysPartial", {
							ok: synced.length,
							failed: failed.length,
							error: failed.map(f => `${f.providerId}: ${f.error}`).join("; "),
						}),
					});
				} else {
					pushActionToast({
						kind: "success",
						message: t("multiHost.syncKeysDone", {
							count: synced.length,
							host: target.label,
							providers: synced.join("、"),
						}),
					});
				}
				await probeTargetHostModels(hostId);
				if (typeof window !== "undefined") {
					window.dispatchEvent(new Event("musepi-gui-providers-changed"));
				}
			} catch (err) {
				pushActionToast({
					kind: "error",
					message: scrubTokenFromText(err instanceof Error ? err.message : String(err)),
				});
				setTargetHostProbe(current =>
					current && current.hostId === hostId ? { ...current, syncing: false } : current,
				);
			}
		},
		[ensureHostRpc, confirm, probeTargetHostModels],
	);

	const resolveTargetRpcForProject = useCallback(
		async (location: ProjectLocationChoice): Promise<{ rpc: RpcClient; label: string } | null> => {
			const choice = projectDaemonChoice(location, connTargetsRef.current, chosenTargetIdRef.current);
			if (choice.kind === "missing-host" || choice.kind === "unreachable") return null;
			const target =
				choice.kind === "switch"
					? choice.target
					: connTargetsRef.current.find(row => row.id === chosenTargetIdRef.current);
			if (!target) return null;
			const client = await ensureHostRpc(target);
			return client ? { rpc: client, label: target.label } : null;
		},
		[ensureHostRpc],
	);

	const secondaryHostSections = useMemo(
		() => buildSecondaryHostSections(activeTargetId ?? LOCAL_TARGET_ID, connTargets, multiHostIndex),
		[activeTargetId, connTargets, multiHostIndex],
	);

	const activeHostBadge = useMemo(() => {
		const row = connTargets.find(t => t.id === activeTargetId);
		return row ? { label: row.label, kind: row.kind } : null;
	}, [connTargets, activeTargetId]);

	const locationTargets = useMemo(
		() =>
			connTargets
				.filter(row => row.id !== activeTargetId)
				.map(row => ({ id: row.id, label: row.label, kind: row.kind })),
		[connTargets, activeTargetId],
	);

	/**
	 * Start the process a forwarded row needs.
	 *
	 * The main process owns the handle; this only asks. The supervisor's own
	 * status events carry the outcome, so a failed start shows ssh's stderr in
	 * the row instead of a message assembled here — the renderer never
	 * paraphrases a tool's error.
	 */
	const startManagedTarget = useCallback((target: ConnectionTarget): void => {
		const bridge = shellBridge();
		if (!bridge || managedStartBlocker(target, bridge.platform) !== null) return;
		const localPort = daemonPortOf(target.url);
		if (target.kind === "ssh") {
			void bridge.startSshTunnel?.({
				id: target.id,
				localPort,
				remotePort: remoteDaemonPort(target, DEFAULT_PORT),
				destination: target.sshHost ?? "",
				sshPort: target.sshPort,
				proxyJump: target.proxyJump,
				keyPath: target.keyPath,
			});
			return;
		}
		if (target.kind === "wsl") {
			void (async () => {
				let effectiveTarget = target;
				let distro = target.distro?.trim() ?? "";
				let musepiPath: string | undefined;
				if (distro && bridge.readWslDistroGuid) {
					const guidRes = await bridge
						.readWslDistroGuid({ distro, expectedGuid: target.expectedWslDistroGuid })
						.catch(() => null);
					if (guidRes?.ok) {
						const guidVerdict = verifyWslDistroGuid(target.expectedWslDistroGuid, guidRes.guid);
						if (guidVerdict.kind === "mismatch") {
							pushActionToast({
								kind: "error",
								dedupeKey: `env-switch-err:${target.id}`,
								message: t("settings.wslDistroGuidMismatch", {
									distro,
									expected: guidVerdict.expectedGuid.slice(0, 8),
									actual: guidVerdict.actualGuid.slice(0, 8),
								}),
							});
							return;
						}
						if (guidVerdict.kind === "pin") {
							effectiveTarget = { ...effectiveTarget, expectedWslDistroGuid: guidVerdict.guid };
						}
						if (guidRes.renamedFrom && guidRes.distro && guidRes.distro !== distro) {
							const prevDistro = distro;
							distro = guidRes.distro;
							effectiveTarget = { ...effectiveTarget, distro };
							pushActionToast({
								kind: "info",
								dedupeKey: `wsl-renamed:${target.id}`,
								message: t("settings.wslDistroRenamed", { from: prevDistro, to: distro }),
							});
						}
					}
				}
				if (distro && bridge.probeWslMusepi) {
					const probe = await bridge.probeWslMusepi({ distro });
					const verdict = evaluateWslProbeOutcome(probe, distro);
					if (!verdict.ok) {
						pushActionToast({
							kind: "error",
							dedupeKey: `env-switch-err:${target.id}`,
							message: verdict.installCommand
								? t("settings.wslMusepiMissing", { distro, cmd: verdict.installCommand })
								: t("settings.wslProbeFailed", { distro, error: verdict.detail }),
						});
						return;
					}
					musepiPath = verdict.path;
				}
				const started = await bridge.startWslDaemon?.({
					id: target.id,
					distro,
					port: localPort,
					...(musepiPath ? { musepiPath } : {}),
				});
				if (
					started &&
					(started.ok || started.reason === "already-running") &&
					(effectiveTarget.expectedWslDistroGuid !== target.expectedWslDistroGuid ||
						effectiveTarget.distro !== target.distro)
				) {
					setConnTargets(current => storeTarget(current, effectiveTarget));
				} else if (started && !started.ok) {
					pushActionToast({
						kind: "error",
						dedupeKey: `env-switch-err:${target.id}`,
						message: t("settings.wslStartFailed", {
							distro,
							error: started.status?.error || started.error || started.reason,
						}),
					});
				}
			})();
			return;
		}
		if (target.kind === "docker") {
			// The daemon binds the container-side port; `localPort` is the host side
			// the container publishes. Same distinction the ssh forward makes.
			// A remote container additionally needs the hop, which is why the
			// transport travels with the call instead of being assumed local.
			void bridge.dockerExec?.({
				id: target.id,
				container: target.container ?? "",
				port: localPort,
				containerPort: remoteDaemonPort(target, DEFAULT_PORT),
				transport: dockerTransportOf(target),
			});
		}
	}, []);
	/** Stop only what this shell started; the supervisor refuses the rest. */
	const stopManagedTarget = useCallback((target: ConnectionTarget): void => {
		void shellBridge()?.stopTarget?.(target.id);
	}, []);

	const addTarget = useCallback((target: ConnectionTarget): void => {
		const previous = connTargetsRef.current.find(row => row.id === target.id);
		setConnTargets(current => storeTarget(current, target));
		// A stored error describes the credential that produced it. Once the
		// token changes (or is removed) that error is about a secret the row no
		// longer has, so it is dropped rather than shown against the new one.
		setTargetStatuses(current => {
			const next = statusesAfterTargetEdit(current, previous, target);
			if (next === current) return current;
			saveTargetStatuses(next);
			return next;
		});
	}, []);
	/** Inline new-ssh-connection form (project dialog): store the target the
	 *  same way the connection manager does, and hand the row back so the
	 *  dialog can select it without a round trip through rendering. */
	const createSshTargetForProject = useCallback(
		async (input: {
			label: string;
			sshHost: string;
			sshPort?: number;
			remotePort?: number;
			keyPath?: string;
			proxyJump?: string;
		}) => {
			const target = createTarget({
				id: `target-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
				label: input.label,
				url: localTargetUrl(DEFAULT_PORT),
				kind: "ssh",
				sshHost: input.sshHost,
				sshPort: input.sshPort,
				remotePort: input.remotePort ?? DEFAULT_PORT,
				keyPath: input.keyPath,
				proxyJump: input.proxyJump,
			});
			addTarget(target);
			return {
				id: target.id,
				label: target.label,
				kind: target.kind,
				host: target.sshHost ?? input.sshHost,
				sshPort: target.sshPort,
				remotePort: target.remotePort,
				keyPath: target.keyPath,
				proxyJump: target.proxyJump,
			};
		},
		[addTarget],
	);

	/** Remote container discovery through the managed ssh exec (the same
	 *  bridge the connection manager probes with). Structured transport in,
	 *  parsed rows out — no shell string ever leaves this function. */
	const listRemoteContainersForProject = useCallback(
		async (transport: { destination: string; sshPort?: number; keyPath?: string; proxyJump?: string }) => {
			const bridge = shellBridge();
			if (!bridge?.dockerContainers) return { ok: false as const, reason: "no-bridge" };
			const listed = await bridge.dockerContainers({ daemonPort: DEFAULT_PORT, transport });
			if (!listed.ok) return { ok: false as const, reason: listed.reason, error: listed.error };
			const rows = listed.all ?? listed.containers ?? [];
			return {
				ok: true as const,
				containers: rows.map(row => ({ name: row.name, image: row.image, status: row.status })),
			};
		},
		[],
	);

	/** Claim a discovered container as a stored docker instance over its ssh
	 *  host (reusing an identical existing row when one is already stored). */
	const adoptContainerForProject = useCallback(
		async (input: {
			destination: string;
			sshPort?: number;
			keyPath?: string;
			proxyJump?: string;
			container: string;
			image?: string;
			status?: string;
		}) => {
			const existing = connTargetsRef.current.find(
				row => row.kind === "docker" && row.container === input.container && row.sshHost === input.destination,
			);
			const target =
				existing ??
				createTarget({
					id: `target-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
					label: input.container,
					url: localTargetUrl(DEFAULT_PORT),
					kind: "docker",
					container: input.container,
					sshHost: input.destination,
					sshPort: input.sshPort,
					remotePort: DEFAULT_PORT,
					keyPath: input.keyPath,
					proxyJump: input.proxyJump,
				});
			if (!existing) addTarget(target);
			return {
				id: target.id,
				label: target.label,
				kind: target.kind,
				host: target.container ?? input.container,
				sshPort: target.sshPort,
				remotePort: target.remotePort,
				keyPath: target.keyPath,
				proxyJump: target.proxyJump,
			};
		},
		[addTarget],
	);

	const removeConnTarget = useCallback((id: string): void => {
		// A removed row must not leave a live process behind with nothing on
		// screen naming it. The supervisor stops only its own record, so a
		// tunnel the user started survives a row deletion.
		void shellBridge()?.stopTarget?.(id);
		setManagedStatuses(current =>
			pruneTargetStatuses(
				current,
				connTargetsRef.current.filter(row => row.id !== id),
			),
		);
		setConnTargets(current => dropTarget(current, id));
	}, []);

	// ── Session selection → subscribe ──────────────────────────────────────
	// 防重入:重连风暴(rpc open 反复触发 reopen)会让多个 openSession 并发,
	// 同一 sessionId 重复 resume 会在 daemon 端撞上 "Agent was replaced" 竞态
	// (modes.list failed 的根源)。同一 session 的重复打开复用进行中的那次请求,
	// 不重复 resume——重复激活没有增量收益,而重试链需要那次尝试的真实结果。
	const openInFlightRef = useRef(new Map<string, Promise<SessionOpenOutcome>>());
	// Hover/press warm-up snapshots (openchamber prefetch parity): a sidebar
	// hover starts the resume RPC — daemon reactivation included — so the
	// click that follows joins the same promise instead of paying the
	// latency serially. Consumed by doOpenSession within 30s on the same
	// socket; capped because each entry pins a tail snapshot in memory.
	const prefetchInitialsRef = useRef(
		new Map<string, { client: RpcClient; promise: Promise<SessionInitialSnapshot>; startedAt: number }>(),
	);
	const startPrefetch = useCallback((sessionId: string): void => {
		const client = rpcRef.current;
		if (!client) return;
		if (storeRef.current?.sessionId === sessionId) return;
		if (retainedStoresRef.current.has(sessionId)) return;
		if (openInFlightRef.current.has(sessionId)) return;
		if (prefetchInitialsRef.current.has(sessionId)) return;
		while (prefetchInitialsRef.current.size >= 8) {
			const oldest = prefetchInitialsRef.current.keys().next().value as string | undefined;
			if (oldest === undefined) break;
			prefetchInitialsRef.current.delete(oldest);
		}
		const promise = fetchSessionSnapshot(client, sessionId);
		promise.catch(() => {});
		prefetchInitialsRef.current.set(sessionId, { client, promise, startedAt: Date.now() });
	}, []);
	// Hover intent debounce: a pointer sweep across the sidebar must not
	// kick a daemon activation per row passed over (each warm-up resume
	// backgrounds an AgentSession build). Hover waits 150ms of dwell;
	// press (pointerdown) is certain intent and fetches immediately.
	const prefetchHoverTimerRef = useRef<{ sessionId: string; timer: ReturnType<typeof setTimeout> } | null>(null);
	useEffect(
		() => () => {
			if (prefetchHoverTimerRef.current) clearTimeout(prefetchHoverTimerRef.current.timer);
		},
		[],
	);
	const prefetchSession = useCallback(
		(sessionId: string, intent: "hover" | "press" = "hover"): void => {
			const pending = prefetchHoverTimerRef.current;
			if (pending && (intent === "press" || pending.sessionId !== sessionId)) {
				clearTimeout(pending.timer);
				prefetchHoverTimerRef.current = null;
			}
			if (intent === "press") {
				startPrefetch(sessionId);
				return;
			}
			if (prefetchHoverTimerRef.current?.sessionId === sessionId) return;
			const timer = setTimeout(() => {
				prefetchHoverTimerRef.current = null;
				startPrefetch(sessionId);
			}, 150);
			(timer as { unref?: () => void }).unref?.();
			prefetchHoverTimerRef.current = { sessionId, timer };
		},
		[startPrefetch],
	);
	// Give up on a session and return to the welcome page: dispose the dead
	// store and clear the selection so the next open starts clean. Only the
	// session still on screen may be abandoned — a newer selection owns the
	// view now and its own open paints over this failure.
	const abandonSession = useCallback((sessionId: string, err: unknown): void => {
		if (selectedIdRef.current !== sessionId) return;
		if (sessionLoadingTimerRef.current !== null) {
			clearTimeout(sessionLoadingTimerRef.current);
			sessionLoadingTimerRef.current = null;
		}
		setSessionLoadingStage("idle");
		snapshotCacheRef.current.delete(sessionId);
		retainedStoresRef.current?.drop(sessionId);
		storeRef.current?.dispose();
		storeRef.current = null;
		setStore(null);
		setSelectedId(null);
		selectedIdRef.current = null;
		// A failed lane open (e.g. a stale persisted bot/group session on boot)
		// must not leave the bot lane latched with no conversation: that painted
		// the lane landing (with a main-bot tile mark) on launch, as if the app
		// had opened the bot interface but no chat. Clear the lane latch so the
		// shell falls back to the workbench; the error toast still explains why.
		setContributedDestinationId(current => (current === "bot" ? null : current));
		// Still leave the board on failure — the error shows in chat.
		viewSwapRef.current("chat");
		setError(fmtError("session.open", err));
	}, []);
	// The user's pick is the scheduler's `wanted` fact, so it is recorded BEFORE
	// the open is scheduled: an intent recorded only inside the attempt would
	// let the run cancel itself before that attempt asks the daemon (a click on
	// another session during a restore then issued no request at all). Retries
	// do not repeat this — the pick is made once per user action.
	const commitSelection = useCallback((sessionId: string): void => {
		// Opening is the explicit read shared by every client of this host:
		// the daemon clears the unread dot and any manual-unread pin, so the
		// phone and other windows agree. Drop the markers locally first so
		// the row reacts before the next poll.
		setUnreadSessions(prev => {
			if (!prev.has(sessionId)) return prev;
			const next = new Set(prev);
			next.delete(sessionId);
			return next;
		});
		setFailedSessions(prev => {
			if (!prev.has(sessionId)) return prev;
			const next = new Set(prev);
			next.delete(sessionId);
			return next;
		});
		void rpcRef.current?.request("sessionStatus.mark", { sessionId, read: true }).catch(() => {});
		// Synchronous lane sync (W301): an opener's seed or the published
		// row already knows this session's lane at pick time — seed the
		// chat's role from the row when no opener did, and move the
		// destination in this same batch. The destination effect below
		// stays as the backstop for rows that publish late, but it runs
		// after the paint, so waiting for it painted one workbench frame
		// on every bot open from outside the lane.
		const pickedMeta = sessionMetaRef.current.get(sessionId);
		const laneSync = selectionLaneSync({
			metaKnown: hasPublishedSessionMeta(pickedMeta),
			metaRole: pickedMeta?.agentRole,
			seedRoleId: peekAgentRoleSeed(sessionId)?.id,
			destinationId: selectionSyncRef.current.destinationId,
			laneRegistered: selectionSyncRef.current.laneRegistered,
			blocked: selectionSyncRef.current.blocked,
		});
		if (laneSync.seedRole) seedAgentRole(sessionId, laneSync.seedRole);
		if (laneSync.destination !== undefined) setContributedDestinationId(laneSync.destination);
		setSelectedId(sessionId);
		selectedIdRef.current = sessionId;
	}, []);
	// 真正的打开逻辑(openSession 的防重入包装内执行)。
	const doOpenSession = useCallback(
		async (sessionId: string, mode: SessionOpenMode = "pick"): Promise<SessionOpenOutcome> => {
			const ownedHostId = sessionHostMapRef.current[sessionId];
			let client: RpcClient | null = null;
			if (ownedHostId && ownedHostId !== activeTargetIdRef.current) {
				client = (nodePoolRef.current?.getClient(ownedHostId) as unknown as RpcClient | null) ?? null;
				if (!client) {
					const target = connTargetsRef.current.find(row => row.id === ownedHostId);
					if (target) {
						try {
							client = await ensureHostRpc(target);
						} catch (err) {
							return { status: "failed", error: err };
						}
					}
				}
				if (client) {
					activeRemoteHostIdRef.current = ownedHostId;
					setActiveRemoteHostId(ownedHostId);
					setRemoteSessionRpc(client);
				}
			} else {
				client = rpcRef.current;
				if (activeRemoteHostIdRef.current !== null) {
					activeRemoteHostIdRef.current = null;
					setActiveRemoteHostId(null);
					setRemoteSessionRpc(null);
				}
			}
			// No live client (the socket dropped again / boot is still running):
			// the daemon may be available by the next retry.
			if (!client) return { status: "transient", error: new Error("not connected") };
			// A new user action supersedes any stale failure banner — if this
			// open fails too, the error below re-surfaces it.
			setError(null);
			// Entering a session leaves the board/scheduled view — but ONLY
			// after the session data is ready: swapping first would render the
			// chat frame (welcome or the previous session) until the new store
			// arrives, flashing an empty intermediate. The swap happens right
			// before the new store mounts, so the blur transition lands
			// directly on the session view.
			// Keep the CURRENT store mounted while the next session loads — a
			// null intermediate flips ChatView to the welcome scene (empty→chat
			// animation) on every session switch. Only on failure do we fall
			// back to the welcome state.
			const previous = storeRef.current;
			// Monotonic token for this open's 200ms skeleton escalation timer.
			let openToken = sessionLoadingTokenRef.current;
			const clearLoading = (): void => {
				if (sessionLoadingTimerRef.current !== null) {
					clearTimeout(sessionLoadingTimerRef.current);
					sessionLoadingTimerRef.current = null;
				}
				setSessionLoadingStage("idle");
			};
			const buildStoreFromSnapshot = (initial: SessionInitialSnapshot): GuiSessionStore => {
				const headerCwd = (initial as { header?: { cwd?: unknown } } | null)?.header?.cwd;
				const stateCwd = (initial as { state?: { cwd?: unknown } } | null)?.state?.cwd;
				const cwd =
					(typeof headerCwd === "string" && headerCwd) ||
					(typeof stateCwd === "string" && stateCwd) ||
					sessionMetaRef.current.get(sessionId)?.cwd ||
					"";
				return new GuiSessionStore(
					sessionId,
					{
						entries: (initial?.entries ?? []) as never,
						state: initial?.state as never,
						cursor: initial?.cursor ?? 0,
						roundDurations: (initial as { roundDurations?: [number, number][] } | null)?.roundDurations,
						tail: (
							initial as {
								tail?: { hasMore: boolean; beforeId: string | null };
							} | null
						)?.tail,
						activeTools: initial?.activeTools,
						agentsProgress: initial?.agentsProgress,
						pendingApprovals: (
							initial as {
								pendingApprovals?: Array<{ requestId: string; tool: string; prompt?: string }>;
							} | null
						)?.pendingApprovals,
						projections: (
							initial as {
								projections?: { values: Record<string, unknown>; seq: number };
							} | null
						)?.projections,
					},
					cwd,
					{
						showsCompactionMarks: () =>
							showsCompactionMarks(
								laneOfHeader(
									(initial as { header?: { kind?: string; owner?: { kind?: string } } } | null)?.header,
								),
							),
						notifySender: () => {
							const role = sessionMetaRef.current.get(sessionId)?.agentRole;
							if (!role?.ownerId || (role.id !== "bot" && role.id !== "group")) return undefined;
							return {
								member: role.ownerId,
								...(role.name?.trim() ? { memberLabel: role.name.trim() } : {}),
							};
						},
						onGapDetected: async (afterSeq: number) => {
							const r = await client.request<{
								ok?: boolean;
								resyncRequired?: boolean;
							}>("session.catchup", {
								sessionId,
								afterSeq,
							});
							return { resyncRequired: r?.resyncRequired === true };
						},
						onResyncRequired: () => {
							restoreSessionRef.current(sessionId);
						},
						onLeafMoved: async () => {
							try {
								const res = await client.request<{
									snapshot: {
										header?: { cwd?: string };
										entries: unknown[];
										state?: unknown;
										cursor: number;
										roundDurations?: [number, number][];
										tail?: { hasMore: boolean; beforeId: string | null };
									};
								}>("session.resume", { sessionId });
								storeRef.current?.reloadFromSnapshot(
									{
										header: res.snapshot.header,
										entries: res.snapshot.entries as never,
										state: res.snapshot.state as never,
										cursor: res.snapshot.cursor,
										roundDurations: res.snapshot.roundDurations,
										tail: res.snapshot.tail,
									},
									{ allowStaleCursor: true },
								);
							} catch {
								// History session gone / daemon restarting / older daemon
							}
						},
					},
				);
			};
			// Shared open tail for warm paths (retained store or LRU snapshot
			// cache) and cold path: settle deferred resolutions, swap view,
			// clear loading synchronously (zero rAF), and refresh pause status.
			const finishOpen = (openedStore: GuiSessionStore): SessionOpenOutcome => {
				const deferredResolutions = deferredResolutionsRef.current.get(sessionId);
				if (deferredResolutions) {
					for (const requestId of deferredResolutions.approvals) openedStore.dismissApproval(requestId);
					if (deferredResolutions.asks.size > 0) {
						const settled = deferredResolutions.asks;
						setPendingAsks(current => current.filter(item => !settled.has(item.requestId)));
					}
					deferredResolutionsRef.current.delete(sessionId);
				}
				if (mode === "pick") viewSwapRef.current("chat");
				if (sessionLoadingTokenRef.current === openToken) {
					clearLoading();
				}
				void client
					.request<{ paused: boolean; pausedAt: number | null }>("session.pauseStatus", { sessionId })
					.then(st => {
						if (!st || selectedIdRef.current !== sessionId) return;
						setPauseInfo({
							sessionId,
							paused: st.paused === true,
							pausedAt: st.pausedAt ?? null,
						});
						setSessionMeta(prev => {
							const row = prev.get(sessionId);
							if (!row) return prev;
							const next = new Map(prev);
							next.set(sessionId, { ...row, paused: st.paused === true });
							return next;
						});
					})
					.catch(() => {
						// older daemon without pause RPC — header button stays hidden
					});
				return { status: "opened" };
			};
			if (sessionLoadingTimerRef.current !== null) {
				clearTimeout(sessionLoadingTimerRef.current);
				sessionLoadingTimerRef.current = null;
			}
			sessionLoadingTokenRef.current += 1;
			openToken = sessionLoadingTokenRef.current;
			setUnreadSessions(prev => {
				if (!prev.has(sessionId)) return prev;
				const next = new Set(prev);
				next.delete(sessionId);
				try {
					const api = (
						window as unknown as {
							electronAPI?: { petActivity?(p: unknown): Promise<unknown> };
						}
					).electronAPI;
					if (companionEnabled() && companionPlacementShowsDesktop(effectiveCompanionPlacement())) {
						void api?.petActivity?.({ dismissSessions: [sessionId] });
					}
				} catch {
					// pet bridge unavailable — bubbles just stay until dismissed
				}
				return next;
			});
			// The previous session's pause state must never leak into the new one.
			setPauseInfo({ sessionId, paused: false, pausedAt: null });
			// Warm path 1: a retained live store paints immediately (0ms, zero
			// loading chrome) and reconciles via journal catchup replay.
			const retainedHit = retainedStoresRef.current.take(sessionId);
			if (retainedHit && retainedHit !== previous) {
				clearLoading();
				if (previous) retainedStoresRef.current.retain(previous);
				storeRef.current = retainedHit;
				setStore(retainedHit);
				retainedHit.requestCatchupReplay();
				return finishOpen(retainedHit);
			}
			// Warm path 2: LRU snapshot cache hit (max 12 recent sessions) renders
			// immediately (0ms, zero loading state) and silently refreshes via
			// stale-while-revalidate in the background.
			const cachedSnapshot =
				mode === "pick" && previous?.sessionId !== sessionId ? snapshotCacheRef.current.get(sessionId) : undefined;
			if (cachedSnapshot) {
				clearLoading();
				if (previous) retainedStoresRef.current.retain(previous);
				const cachedStore = buildStoreFromSnapshot(cachedSnapshot);
				cachedStore.carryOptimisticFrom(previous);
				storeRef.current = cachedStore;
				setStore(cachedStore);
				// Stale-while-revalidate in the background without blocking or showing loading chrome.
				void fetchSessionInitial(client, sessionId)
					.then(fresh => {
						snapshotCacheRef.current.set(sessionId, fresh);
						for (const pending of fresh.pendingAsks ?? []) upsertPendingAsk({ ...pending, sessionId });
						const firstPendingMcpAuth = fresh.pendingMcpAuth?.[0];
						if (firstPendingMcpAuth) {
							setPendingMcpAuth({ ...firstPendingMcpAuth, sessionId, state: "pending" });
							mcpAuthRequests.register({ ...firstPendingMcpAuth, sessionId });
						}
						if (storeRef.current === cachedStore && selectedIdRef.current === sessionId) {
							cachedStore.reloadFromSnapshot(
								{
									header: (fresh as { header?: { cwd?: string } } | null)?.header,
									entries: (fresh?.entries ?? []) as never,
									state: fresh?.state as never,
									cursor: fresh?.cursor ?? 0,
									roundDurations: (fresh as { roundDurations?: [number, number][] } | null)?.roundDurations,
									tail: (
										fresh as {
											tail?: { hasMore: boolean; beforeId: string | null };
										} | null
									)?.tail,
								},
								{ allowStaleCursor: true },
							);
						}
					})
					.catch(() => {
						// Background SWR failure keeps the cached snapshot intact.
					});
				return finishOpen(cachedStore);
			}
			// Cold path: 0–200ms shows ONLY the razor-thin 2px top progress
			// hairline (zero skeleton flash on fast local loads); only if the
			// fetch exceeds 200ms do we escalate to the in-flow conversation skeleton.
			setSessionLoadingStage("hairline");
			sessionLoadingTimerRef.current = setTimeout(() => {
				sessionLoadingTimerRef.current = null;
				if (sessionLoadingTokenRef.current !== openToken) return;
				setSessionLoadingStage("skeleton");
			}, 200);
			(sessionLoadingTimerRef.current as { unref?: () => void }).unref?.();
			try {
				let initial: SessionInitialSnapshot | null = null;
				const prefetched = prefetchInitialsRef.current.get(sessionId);
				if (prefetched) prefetchInitialsRef.current.delete(sessionId);
				let consumedPrefetch = false;
				if (prefetched && prefetched.client === client && Date.now() - prefetched.startedAt < 30_000) {
					try {
						initial = await prefetched.promise;
						consumedPrefetch = true;
					} catch {
						initial = await fetchSessionInitial(client, sessionId);
					}
				} else {
					initial = await fetchSessionInitial(client, sessionId);
				}
				snapshotCacheRef.current.set(sessionId, initial);
				for (const pending of initial.pendingAsks ?? []) upsertPendingAsk({ ...pending, sessionId });
				const firstPendingMcpAuth = initial.pendingMcpAuth?.[0];
				if (firstPendingMcpAuth) {
					setPendingMcpAuth({ ...firstPendingMcpAuth, sessionId, state: "pending" });
					mcpAuthRequests.register({ ...firstPendingMcpAuth, sessionId });
				}
				if (selectedIdRef.current !== sessionId) {
					if (sessionLoadingTokenRef.current === openToken) {
						clearLoading();
					}
					return { status: "superseded" };
				}
				if (previous && previous.sessionId === sessionId) previous.dispose();
				else if (previous) retainedStoresRef.current.retain(previous);
				const next = buildStoreFromSnapshot(initial);
				next.carryOptimisticFrom(storeRef.current);
				storeRef.current = next;
				setStore(next);
				if (consumedPrefetch) {
					next.requestCatchupReplay();
					void client.request("session.resume", { sessionId }).catch(() => {});
				}
				return finishOpen(next);
			} catch (err) {
				clearLoading();
				if (isConnectionNotReadyError(err)) {
					console.error("[open] deferred", err);
					return { status: "transient", error: err };
				}
				abandonSession(sessionId, err);
				if (client === rpcRef.current) void refreshSessions(client);
				console.error("[open] failed", err);
				return { status: "failed", error: err };
			}
		},
		[abandonSession, refreshSessions, ensureHostRpc],
	);
	const openSessionAttempt = useCallback(
		(sessionId: string, mode: SessionOpenMode = "pick"): Promise<SessionOpenOutcome> => {
			// Join a running attempt for the same session instead of starting a
			// second resume (the daemon answers a duplicate resume with "Agent was
			// replaced"). Joining matters for the retry chain: a newer intent that
			// lands on top of an in-flight attempt must see that attempt's outcome,
			// not a "someone else is busy" verdict that ends its retries.
			const running = openInFlightRef.current.get(sessionId);
			if (running) return running;
			const attempt = doOpenSession(sessionId, mode).finally(() => {
				openInFlightRef.current.delete(sessionId);
			});
			openInFlightRef.current.set(sessionId, attempt);
			return attempt;
		},
		[doOpenSession],
	);
	// The scheduler owns open intent (see lib/session-reopen.ts): a user open
	// during a reconnect restore replaces that restore instead of racing it.
	// Its hooks read refs so they always call the current callbacks.
	const openAttemptRef = useRef(openSessionAttempt);
	const abandonRef = useRef(abandonSession);
	const selectRef = useRef(commitSelection);
	const schedulerRef = useRef<SessionOpenScheduler | null>(null);
	schedulerRef.current ??= new SessionOpenScheduler({
		select: sessionId => selectRef.current(sessionId),
		open: (sessionId, mode) => openAttemptRef.current(sessionId, mode),
		wanted: () => selectedIdRef.current,
		// Clicking the already-open session's row/tile settles in the
		// scheduler without re-fetching its snapshot or flashing the loading
		// skeleton; deliberate re-opens use `restore` (resync, reload below).
		alreadyOpen: sessionId => storeRef.current?.sessionId === sessionId,
		abandon: (sessionId, err) => abandonRef.current(sessionId, err),
	});
	openAttemptRef.current = openSessionAttempt;
	abandonRef.current = abandonSession;
	selectRef.current = commitSelection;
	const scheduler = schedulerRef.current;
	const openSession = useCallback(
		async (sessionId: string): Promise<void> => {
			if (storeRef.current?.sessionId === sessionId) {
				if (sessionLoadingTimerRef.current !== null) {
					clearTimeout(sessionLoadingTimerRef.current);
					sessionLoadingTimerRef.current = null;
				}
				setSessionLoadingStage("idle");
			}
			// Session switch sound (page flip) — only when another session was open.
			if (storeRef.current && storeRef.current.sessionId !== sessionId) sfxFor("switch");
			await scheduler.open(sessionId);
		},
		[scheduler],
	);
	openSessionRef.current = openSession;

	// Side-question "查看" bridge: scroll & briefly highlight the originating
	// turn in the main transcript when `musepi:jump-to-turn` fires.
	useEffect(() => {
		let highlightTimer: ReturnType<typeof setTimeout> | null = null;
		let retryTimer: ReturnType<typeof setTimeout> | null = null;
		let highlightedEl: HTMLElement | null = null;

		const clearHighlight = (): void => {
			if (highlightTimer !== null) {
				clearTimeout(highlightTimer);
				highlightTimer = null;
			}
			if (highlightedEl) {
				highlightedEl.classList.remove("gui-turn-jump-highlight");
				highlightedEl = null;
			}
		};

		const locateAndHighlight = (turnId?: string, quoteText?: string): boolean => {
			const root = document.querySelector<HTMLElement>(".gui-transcript");
			if (!root) return false;
			let target: HTMLElement | null = null;
			if (turnId?.trim()) {
				const escaped =
					typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(turnId) : turnId;
				target =
					root.querySelector<HTMLElement>(`[data-entry-id="${escaped}"]`) ??
					root.querySelector<HTMLElement>(`[data-turn-id="${escaped}"]`);
			}
			if (!target && quoteText?.trim()) {
				const needle = quoteText.trim().slice(0, 80);
				const candidates = root.querySelectorAll<HTMLElement>(".tr-entry, .tr-row");
				for (const node of candidates) {
					if ((node.textContent ?? "").includes(needle)) {
						target = node;
						break;
					}
				}
			}
			if (!target) return false;
			clearHighlight();
			const reducedMotion =
				document.documentElement.classList.contains("gui-motion-off") ||
				(typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
			target.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center" });
			target.classList.add("gui-turn-jump-highlight");
			highlightedEl = target;
			highlightTimer = setTimeout(clearHighlight, 1600);
			return true;
		};

		const onJumpToTurn = (event: Event): void => {
			const detail = (event as CustomEvent<{ sessionId?: string; turnId?: string; quoteText?: string }>).detail;
			if (!detail) return;
			if (retryTimer !== null) {
				clearTimeout(retryTimer);
				retryTimer = null;
			}
			const { sessionId, turnId, quoteText } = detail;
			if (sessionId && sessionId !== selectedIdRef.current) {
				void openSessionRef.current(sessionId).then(() => {
					retryTimer = setTimeout(() => {
						retryTimer = null;
						locateAndHighlight(turnId, quoteText);
					}, 120);
				});
				return;
			}
			if (!locateAndHighlight(turnId, quoteText)) {
				retryTimer = setTimeout(() => {
					retryTimer = null;
					locateAndHighlight(turnId, quoteText);
				}, 120);
			}
		};

		window.addEventListener("musepi:jump-to-turn", onJumpToTurn);
		return () => {
			window.removeEventListener("musepi:jump-to-turn", onJumpToTurn);
			if (retryTimer !== null) clearTimeout(retryTimer);
			clearHighlight();
		};
	}, []);

	// Allow docked right-panel plugins (e.g., side-question promotion) to open a
	// newly created/forked session and refresh the sidebar list.
	useEffect(() => {
		const onOpenSessionEvent = (event: Event): void => {
			const detail = (event as CustomEvent<{ sessionId?: unknown; refresh?: unknown }>).detail;
			const targetId = typeof detail?.sessionId === "string" ? detail.sessionId.trim() : "";
			if (!targetId) return;
			void (async () => {
				if (detail?.refresh === true && rpc) {
					await refreshSessions(rpc).catch(() => {});
				}
				await openSessionRef.current(targetId);
			})();
		};
		window.addEventListener("musepi-gui-open-session", onOpenSessionEvent);
		return () => window.removeEventListener("musepi-gui-open-session", onOpenSessionEvent);
	}, [rpc, refreshSessions]);
	// ── Reconnect restore ─────────────────────────────────────────────────
	// A drop keeps the session selected (adoptIdleState leaves the idle
	// transcript up), so this brings back exactly what was on screen. The
	// restore is one more open intent: the welcome page (null) or another
	// session ends it, so it never resurrects a session the user left — and it
	// never records a pick of its own.
	restoreSessionRef.current = (sessionId: string): void => {
		void scheduler.restore(sessionId).catch(err => console.error("[open] restore error", err));
	};
	bootRestoreRef.current = (sessionId: string): void => {
		void scheduler.open(sessionId).catch(err => console.error("[open] boot restore error", err));
	};
	// Explicit URL / CLI session deep-link (`?session=<id>` or `?mini=1&session=<id>`):
	// open the requested session once the socket is up regardless of startup mode.
	// Consumed once so a later reconnect never silently re-steals the window.
	const urlSessionDeepLinkRef = useRef<string | null>(
		typeof location !== "undefined" ? new URLSearchParams(location.search).get("session")?.trim() || null : null,
	);
	useEffect(() => {
		if (status !== "open") return;
		const id = urlSessionDeepLinkRef.current;
		if (!id) return;
		urlSessionDeepLinkRef.current = null;
		void openSession(id);
	}, [status, openSession]);
	// Stable sidebar row handler: rows are memoized, so an inline arrow at the
	// call site would re-render every row on each app render.
	const selectSession = useCallback(
		(sessionId: string): void => {
			setNarrowSidebarOpen(false);
			// Active split view:
			// - Clicking any member focuses that pane without disturbing the layout.
			// - Clicking an outside session stashes the split group so hovering any
			//   member later highlights the whole group and clicking restores it.
			const currentSplit = splitStateRef.current;
			if (currentSplit && countLeafPanes(currentSplit.root) > 1) {
				const primarySessionId = storeRef.current?.sessionId ?? null;
				const leaves = collectLeafPanes(currentSplit.root);
				const matchingLeaf = leaves.find(leaf =>
					leaf.id === "primary" ? primarySessionId === sessionId : leaf.sessionId === sessionId,
				);
				if (matchingLeaf) {
					setSplitState(prev => (prev ? { ...prev, focusedPaneId: matchingLeaf.id } : prev));
					return;
				}
				const stampedRoot = primarySessionId
					? moveSessionToPane(
							currentSplit.root,
							"primary",
							primarySessionId,
							sessionMetaRef.current.get(primarySessionId)?.title,
						)
					: currentSplit.root;
				setSavedSplitState({ root: stampedRoot, focusedPaneId: currentSplit.focusedPaneId });
				setSplitState(null);
				void openSession(sessionId);
				return;
			}
			// Returning to a backgrounded split group restores all panes and focuses
			// the specific member the user clicked.
			const saved = savedSplitStateRef.current;
			if (saved && countLeafPanes(saved.root) > 1) {
				const leaves = collectLeafPanes(saved.root);
				const matchingLeaf = leaves.find(leaf => leaf.sessionId === sessionId);
				if (matchingLeaf) {
					const primaryLeaf = leaves.find(leaf => leaf.id === "primary");
					setSavedSplitState(null);
					setSplitState({ root: saved.root, focusedPaneId: matchingLeaf.id });
					if (primaryLeaf?.sessionId && storeRef.current?.sessionId !== primaryLeaf.sessionId) {
						void openSession(primaryLeaf.sessionId);
					}
					return;
				}
			}
			void openSession(sessionId);
		},
		[openSession],
	);
	/** Open a conversation FROM the contributed lane's own panel.
	 *
	 *  Whether that leaves the lane is the destination's decision, not the
	 *  opener's: a contribution that declares `keepsLane` (the bot lane) shows
	 *  its conversations in its own column, so the rail must stay on it —
	 *  clearing the destination there detached the bot chat from its lane and
	 *  left the header, island and right pane describing the workbench. A
	 *  "place" contribution (a page that merely lists sessions) still hands the
	 *  conversation to the workbench, one definition of "open a session".
	 */
	const openSessionFromLane = useCallback(
		(sessionId: string): void => {
			if (laneOpenLeavesLane(contributedDestinations, contributedDestinationId)) setContributedDestinationId(null);
			selectSession(sessionId);
		},
		[contributedDestinations, contributedDestinationId, selectSession],
	);
	/**
	 * Entering the bot lane restores the lane's own scene.
	 *
	 * The lane used to auto-open the main bot (or the first row, or the latest
	 * coder chat on the way back) — a conversation nobody had activated this
	 * run, cold-loaded on every interface switch: the stall behind "coming
	 * back always opens the first session". Now the entry lands on what the
	 * lane last showed: its open bot chat (reopened directly), or its landing
	 * page when none was open (nothing opens; picking a face is the person's
	 * own click). Fired on the ENTRY edge only, so a pick made inside the
	 * lane — or a just-opened chat whose row has not published yet — is never
	 * fought or stolen.
	 */
	const botLaneEntryRef = useRef<{ previous: string | null }>({ previous: null });
	useEffect(() => {
		const state = botLaneEntryRef.current;
		const entered = contributedDestinationId === "bot";
		const wasEntered = state.previous === "bot";
		state.previous = contributedDestinationId;
		if (!entered || wasEntered) return;
		const kindNow = selectedSessionLaneKind({
			selectedId,
			roleId: selectedId ? sessionMetaRef.current.get(selectedId)?.agentRole?.id : undefined,
			metaKnown: selectedId !== null && sessionMetaRef.current.has(selectedId),
			seedRoleId: peekAgentRoleSeed(selectedId)?.id,
		});
		// A lane chat already open (restore/sync landed here) or a fresh pick
		// whose row has not published yet: the landing must not steal it.
		if (kindNow === "lane") return;
		if (selectedId !== null && kindNow === "unknown") return;
		const scene = resolveLandingScene(
			interfaceScenesRef.current.lane,
			id => sessionMetaRef.current.size === 0 || sessionMetaRef.current.has(id),
		);
		if (scene.kind === "session") {
			if (scene.id !== selectedId) void openSession(scene.id);
			return;
		}
		// Empty lane scene: land on the landing page and open nothing. A coder
		// chat still selected would make the interface-follows-conversation
		// sync bounce the destination straight back home, so the selection
		// clears locally (the coder scene keeps its id for the trip back —
		// recording the clear under the bot destination empties only the lane
		// scene) and the destination re-asserts after that sync's pass.
		if (kindNow === "coder") {
			storeRef.current?.dispose();
			storeRef.current = null;
			setStore(null);
			setSelectedId(null);
			selectedIdRef.current = null;
			setContributedDestinationId("bot");
		}
	}, [contributedDestinationId, selectedId, openSession]);
	// Mini-chat: pop the row's session into the
	// picture-in-picture mini window; on non-Electron hosts (browser dev)
	// openMiniChat resolves false and we fall back to opening it in place.
	const openMiniChatFor = useCallback(
		(sessionId: string): void => {
			void openMiniChat(sessionId).then(ok => {
				if (!ok) void openSession(sessionId);
			});
		},
		[openMiniChat, openSession],
	);

	const togglePause = useCallback(async (): Promise<void> => {
		const client = rpcRef.current;
		const sessionId = selectedIdRef.current;
		if (!client || !sessionId) return;
		setError(null);
		try {
			if (pauseInfo.paused && pauseInfo.sessionId === sessionId) {
				const res = await client.request<{
					duration: number | null;
					paused: boolean;
				}>("session.pauseRelease", {
					sessionId,
				});
				if (res)
					setPauseInfo({
						sessionId,
						paused: res.paused === true,
						pausedAt: null,
					});
			} else {
				const res = await client.request<{
					paused: boolean;
					pausedAt: number | null;
				}>("session.pause", {
					sessionId,
				});
				if (res)
					setPauseInfo({
						sessionId,
						paused: res.paused === true,
						pausedAt: res.pausedAt ?? null,
					});
			}
		} catch (err) {
			setError(fmtError("pause", err));
		}
	}, [pauseInfo.paused, pauseInfo.sessionId]);

	const toggleSessionPause = useCallback(
		async (targetSessionId: string): Promise<void> => {
			if (targetSessionId === selectedIdRef.current) {
				await togglePause();
				return;
			}
			const client = rpcRef.current;
			if (!client) return;
			const currentlyPaused =
				sidePausedIds.has(targetSessionId) || sessionMeta.get(targetSessionId)?.paused === true;
			try {
				const res = await client.request<{ paused?: boolean }>(
					currentlyPaused ? "session.pauseRelease" : "session.pause",
					{ sessionId: targetSessionId },
				);
				const nextPaused = res ? res.paused === true : !currentlyPaused;
				setSidePausedIds(prev => {
					const next = new Set(prev);
					if (nextPaused) next.add(targetSessionId);
					else next.delete(targetSessionId);
					return next;
				});
			} catch (err) {
				setError(fmtError("pause", err));
			}
		},
		[togglePause, sidePausedIds, sessionMeta],
	);

	const openPaneInIde = useCallback(async (cwd: string): Promise<void> => {
		if (!cwd) return;
		try {
			const apps = await listOpenInApps();
			const preferredId = (() => {
				try {
					return localStorage.getItem("musepi-gui-openin-app");
				} catch {
					return null;
				}
			})();
			const target = apps.find(app => app.id === preferredId) ?? apps[0];
			if (!target) return;
			const opened = await openWith(target.appName, cwd);
			if (!opened) await copyToClipboard(cwd);
		} catch {
			// open-in unavailable outside Electron
		}
	}, []);

	const toggleGlobalPause = useCallback(async (): Promise<void> => {
		const client = rpcRef.current;
		if (!client) return;
		setError(null);
		try {
			if (globalPause.paused) {
				const res = await client.request<{
					duration: number | null;
					paused: boolean;
				}>("daemon.pauseRelease");
				if (res) setGlobalPause({ paused: res.paused === true, pausedAt: null });
			} else {
				const res = await client.request<{
					paused: boolean;
					pausedAt: number | null;
				}>("daemon.pause");
				if (res)
					setGlobalPause({
						paused: res.paused === true,
						pausedAt: res.pausedAt ?? null,
					});
			}
		} catch (err) {
			setError(fmtError("global pause", err));
		}
	}, [globalPause.paused]);

	// Auto session cleanup (Settings → 会话 → 自动清理): runs in the app
	// shell so it survives the settings panel closing — hourly check, at
	// most one run per 24h (cooldown parity), only while the pref is on.
	useEffect(() => {
		if (!rpc || !cleanupEnabled()) return;
		let lastRun = 0;
		const tick = (): void => {
			if (!cleanupEnabled()) return;
			if (Date.now() - lastRun < 86_400_000) return;
			lastRun = Date.now();
			void (async () => {
				const ids = await cleanupCandidates(rpc, cleanupDays(), selectedIdRef.current);
				if (ids.length > 0) await runCleanupOnce(rpc, ids, cleanupAction());
			})();
		};
		const id = setInterval(tick, 3_600_000);
		return () => clearInterval(id);
	}, [rpc]);

	const createSession = useCallback(
		async (opts?: {
			thinkingLevel?: string | null;
			modelId?: string | null;
			cwd?: string | null;
			planMode?: boolean;
			goalMode?: string | null;
			prewalk?: boolean;
			memoryMode?: SessionMemoryMode;
			/** Explicit agentPreset override (creation flows pass "creator"); falls
			 * back to the welcome chip selection. */
			agentPreset?: string | null;
			/** Explicit workbench runtime override (`"native"` or `"local:<id>"`);
			 *  falls back to the empty-state `pendingEngine` selection. */
			engine?: string | null;
			/** M3.2 创作面 project metadata(§4 契约):随 create 一次落盘
			 * (daemon 会话头权威 + .musepi/project.json 镜像)。 */
			projectMetadata?: Record<string, unknown>;
			/** Explicit remote/WSL client & hostId (Phase 2 session-level routing). */
			targetRpc?: RpcClient;
			targetHostId?: string;
			/** Immediate sidebar label before the remote host refreshes titles. */
			optimisticLabel?: string;
			/** Skip cold openSession (used by provisional welcome launch fast path). */
			skipOpen?: boolean;
		}): Promise<string | null> => {
			const client = opts?.targetRpc ?? rpcRef.current;
			if (!client) {
				// No live client (boot gate stalled / socket dropped): the old
				// silent `return null` made every click do nothing with no
				// explanation. Surface it and recover through the boot path.
				setError("连接已断开，正在重连…");
				recoverFromDropRef.current();
				return null;
			}
			const isRemoteCreate = Boolean(opts?.targetHostId && opts.targetHostId !== activeTargetIdRef.current);
			// Swap to the chat surface up front: the create RPC can take
			// seconds, so the user must not sit on the welcome/board view
			// while it runs. Idempotent when already on chat (clears any
			// stale leave state); openSession re-swaps after the store
			// mounts, and the sessionLoading skeleton still arms there.
			viewSwapRef.current("chat");
			if (isRemoteCreate) setSessionLoadingStage("skeleton");
			setError(null);
			try {
				// The project picker chooses the workspace folder — it
				// becomes the session cwd so 按项目 groups by it.}
				const res = await client.request<{ sessionId: string }>("session.create", {
					// Creating a session instantiates the extension set for its new
					// context; on a daemon restoring many sessions that routinely
					// exceeds the 15s default — a timeout there is a spurious
					// failure (the immediate retry succeeds), not a dead daemon.
					timeoutMs: 120_000,
					...(opts?.cwd ? { cwd: opts.cwd } : {}),
					// Settings → 会话 → 自动生成会话标题: off keeps the session
					// title generic instead of falling back to the first message.
					autoTitle: localStorage.getItem("musepi-gui-autotitle") !== "0",
					memoryMode: opts?.memoryMode ?? welcomeMemoryModeRef.current,
					// Welcome-composer choices ride INSIDE the create RPC: the
					// daemon resolves modelPattern + thinkingLevel during initial
					// session setup, collapsing the old create → setThinkingLevel
					// → setModel serial chain (1–7s) into a single awaited RPC.
					// When an external ACP/local engine is selected, session-host
					// binds `boundLocalModel` and ignores `modelPattern`, so omit
					// MusePi's native model/thinking fields for wire clarity.
					...(() => {
						const resolvedEngine = opts?.engine ?? pendingEngineRef.current;
						if (resolvedEngine && resolvedEngine !== "native") {
							return { engine: resolvedEngine };
						}
						return {
							...(opts?.thinkingLevel ? { thinkingLevel: opts.thinkingLevel } : {}),
							...(opts?.modelId ? { modelPattern: opts.modelId } : {}),
							...(opts?.prewalk !== undefined ? { prewalk: opts.prewalk } : {}),
						};
					})(),
					// Welcome 预设 chip 选择 / 创作流覆盖:agentPreset 随 create 一次应用
					// (daemon 侧白名单/提示词/settings 覆盖);显式 agentPreset(创作流
					// creator)优先,否则用 welcome chip 选择;无选择 = 默认(Standard)。
					...((opts?.agentPreset ?? welcomeModeIdRef.current)
						? { agentPreset: opts?.agentPreset ?? welcomeModeIdRef.current }
						: {}),
					// 创作面板(M3.2)的 project metadata:形状/16KiB 校验在 daemon
					// 侧,失败即语义报错走下方 fmtError 横幅。
					...(opts?.projectMetadata ? { projectMetadata: opts.projectMetadata } : {}),
				});
				// Welcome plan/goal: apply the mode right after creation so
				// the new session opens in that mode (chip in the status row).
				if (opts?.planMode === true) {
					await client.request("session.setPlan", { sessionId: res.sessionId }).catch(() => {});
				}
				if (opts?.goalMode && (opts.memoryMode ?? welcomeMemoryModeRef.current) === "persistent") {
					await client
						.request("session.setGoal", {
							sessionId: res.sessionId,
							objective: opts.goalMode,
						})
						.catch(() => {});
				}
				// Sidebar tree/metadata refresh for the new session — fire and
				// forget: openSession and sendPrompt don't depend on it (the
				// ack-hooked refresh in sendPrompt plus the 5s poll cover a
				// drop), and awaiting it here only delayed the first send.
				if (isRemoteCreate && opts?.targetHostId) {
					const remoteHostId = opts.targetHostId;
					recordSessionHost(res.sessionId, remoteHostId);
					const remoteTarget = connTargetsRef.current.find(row => row.id === remoteHostId);
					if (remoteTarget) {
						updateMultiHostIndex(current => {
							const prev = current[remoteHostId];
							const nextSessions = [
								{
									id: res.sessionId,
									label: opts.optimisticLabel?.trim() || res.sessionId.slice(0, 8),
									cwd: opts.cwd ?? "",
									updatedAt: Date.now(),
								},
								...(prev?.sessions ?? []).filter(item => item.id !== res.sessionId),
							];
							return upsertHostSnapshot(current, remoteTarget, {
								state: "online",
								sessions: nextSessions,
								error: null,
								updatedAt: Date.now(),
							});
						});
					}
					if (!opts?.skipOpen) await openSession(res.sessionId);
					void refreshSecondaryHostRef.current(remoteHostId);
				} else {
					void refreshSessions(client);
					if (!opts?.skipOpen) await openSession(res.sessionId);
				}
				return res.sessionId;
			} catch (err) {
				if (isRemoteCreate) setSessionLoadingStage("idle");
				setError(fmtError("session.create", err));
				return null;
			}
		},
		[openSession, refreshSessions, defaultModelId, recordSessionHost, updateMultiHostIndex],
	);

	/** New task = empty composer awaiting the first prompt (TUI-like): the
	 *  session is only created when the message is sent. */
	const changeWelcomeMemoryMode = useCallback((memoryMode: SessionMemoryMode): void => {
		welcomeMemoryModeRef.current = memoryMode;
		setWelcomeMemoryMode(memoryMode);
	}, []);
	const startNewTask = useCallback(
		(memoryMode: SessionMemoryMode = "persistent", nextEngine?: string): void => {
			if (typeof nextEngine === "string") {
				handlePendingEngineChange(nextEngine);
			}
			changeWelcomeMemoryMode(memoryMode);
			viewSwapRef.current("chat");
			activeRemoteHostIdRef.current = null;
			setActiveRemoteHostId(null);
			setRemoteSessionRpc(null);
			storeRef.current?.dispose();
			storeRef.current = null;
			setStore(null);
			setSelectedId(null);
			selectedIdRef.current = null;
		},
		[changeWelcomeMemoryMode, handlePendingEngineChange],
	);
	startNewTaskRef.current = startNewTask;

	/** Clicking `<项目名>` in the header breadcrumb returns directly to Empty
	 *  Home with that project pre-selected (`selectedId = null`, keeping
	 *  `project` set). */
	const navigateToProjectHome = useCallback(
		(cwd: string | null): void => {
			if (cwd) {
				setProject(cwd);
				try {
					localStorage.setItem("musepi-gui-project", cwd);
				} catch {
					// storage unavailable
				}
			}
			setSplitState(null);
			startNewTask();
		},
		[startNewTask],
	);

	/** 空态(design 模式页 / 欢迎页)的文件附件:这两处都没有工作区,上传
	 *  只能发生在会话创建之后 —— 内容地址(blob://)前缀到提示词上再发送
	 *  (会话 composer 走同一条通道,channel/清洗/重名规则不漂移)。上传失败
	 *  返回 null:调用方必须放弃这次发送(一条附件没落地的消息只会误导 agent)。 */
	const uploadFirstMessageFiles = useCallback(
		async (
			text: string,
			files: File[] | undefined,
			cwd: string | null,
			targetClient?: RpcClient | null,
		): Promise<string | null> => {
			if (!files || files.length === 0) return text;
			const client = targetClient ?? rpcRef.current;
			if (!client) return null;
			try {
				const refs = await uploadAttachmentFiles(
					client,
					cwd,
					files.map(f => ({ file: f, name: f.name })),
				);
				return refs.length > 0 ? `${refs.join("\n")}\n\n${text}`.trim() : text;
			} catch (err) {
				const msg = `${t("composer.attachmentUploadFailed")}${err instanceof Error && err.message ? `: ${err.message}` : ""}`;
				dispatchCompanionActivity("error", msg);
				window.dispatchEvent(new CustomEvent("musepi-gui-toast", { detail: msg }));
				return null;
			}
		},
		[],
	);

	// 保存模板 toast 自动消失(8s;点保存/手动关闭提前清)。
	useEffect(() => {
		if (!creationSaved) return;
		const timer = setTimeout(() => setCreationSaved(null), 8000);
		return () => clearTimeout(timer);
	}, [creationSaved]);

	/** Remote workspace (ConnectDialog step 3): open a session rooted at the
	 *  mounted remote directory. The mount path is an ordinary local path, so
	 *  the session + tools work on it unchanged. */
	const handleOpenRemoteWorkspace = useCallback(
		(cwd: string): void => {
			setConnectOpen(false);
			void createSession({ cwd });
		},
		[createSession],
	);

	/** Open the project dialog first; the primary folder is chosen inside it,
	 *  like Kimi's create/edit project sheet. Registration happens on save, so
	 *  a cancelled dialog leaves the registry untouched. */
	/**
	 * Create the project on the daemon that owns it.
	 *
	 * `workspace.create` both registers the row and resolves `root` on the
	 * receiving daemon, so a project whose files are on another machine has to
	 * be created there — sending the request to whichever daemon is connected
	 * would record a path that daemon cannot see. A workspace belongs to
	 * one provider and fails rather than borrowing another; the caller must connect
	 * to the named instance before creating the project there.
	 */
	const createProjectOnChosenInstance = useCallback(
		async (params: {
			name: string;
			root: string;
			additionalDirs: readonly string[];
		}): Promise<WorkspaceMutationResult> => {
			const choice = projectDaemonChoice(
				{
					location: projectLocation.location,
					environment: projectLocation.environment,
					host: projectLocation.host,
					transportHost: projectLocation.transportHost,
				},
				connTargetsRef.current,
				chosenTargetIdRef.current,
			);
			if (choice.kind === "missing-host") throw new Error(t("settings.connectionHostRequired"));
			if (choice.kind === "unreachable") {
				throw new Error(t("settings.projectHostNoInstance"));
			}
			let reached: string = "";
			let targetForPath: ConnectionTarget | undefined;
			let client: RpcClient | null = rpcRef.current;
			if (choice.kind === "switch") {
				targetForPath = choice.target;
				reached = choice.target.label;
				if (shellRpcRef.current) {
					client = await ensureHostRpc(choice.target);
					if (!client) throw new Error(t("settings.projectHostConnectFailed", { label: reached }));
				} else {
					const switched = await connectToTarget(choice.target);
					if (!switched) throw new Error(t("settings.projectHostConnectFailed", { label: reached }));
					client = rpcRef.current;
				}
			} else {
				targetForPath = connTargetsRef.current.find(row => row.id === chosenTargetIdRef.current);
			}
			if (!client) throw new Error(t("settings.projectHostConnectFailed", { label: reached }));
			const rootResolved = resolveWorkspacePathForTarget(params.root, targetForPath);
			if (!rootResolved.ok) {
				throw new Error(
					t("settings.wslCrossDistroPath", {
						source: rootResolved.sourceDistro,
						target: rootResolved.targetDistro,
					}),
				);
			}
			const additionalResolved: string[] = [];
			for (const dir of params.additionalDirs) {
				const mapped = resolveWorkspacePathForTarget(dir, targetForPath);
				if (!mapped.ok) {
					throw new Error(
						t("settings.wslCrossDistroPath", {
							source: mapped.sourceDistro,
							target: mapped.targetDistro,
						}),
					);
				}
				additionalResolved.push(mapped.path);
			}
			return createProject(client, rootResolved.path, params.name, additionalResolved);
		},
		[projectLocation, connectToTarget, ensureHostRpc],
	);

	const addProject = useCallback((): void => {
		setProjectDialog({
			mode: "create",
			target: { root: "", name: "", additionalDirs: [] },
			location: projectLocation,
		});
	}, [projectLocation]);

	// Race-free host action handoff after switching the active daemon to a remote/WSL session.
	useEffect(() => {
		const pending = pendingHostActionRef.current;
		if (!pending || pending.hostId !== activeTargetId || !rpc || status !== "open") return;
		pendingHostActionRef.current = null;
		if (pending.kind === "openSession") {
			selectSession(pending.sessionId);
		} else {
			void createSession({ cwd: pending.cwd });
		}
	}, [activeTargetId, rpc, status, selectSession, createSession]);

	const ensureRemoteSessionHost = useCallback(
		async (hostId: string, sessionId: string): Promise<boolean> => {
			if (hostId === activeTargetIdRef.current) return true;
			const target = connTargetsRef.current.find(row => row.id === hostId);
			if (!target) return false;
			try {
				const client = await ensureHostRpc(target);
				if (!client) return false;
				recordSessionHost(sessionId, hostId);
				return true;
			} catch (err) {
				pushActionToast({
					kind: "error",
					message: scrubTokenFromText(err instanceof Error ? err.message : String(err)),
				});
				return false;
			}
		},
		[ensureHostRpc, recordSessionHost],
	);

	const openRemoteSession = useCallback(
		(hostId: string, sessionId: string): void => {
			if (hostId === activeTargetId && status === "open") {
				selectSession(sessionId);
				return;
			}
			const target = connTargetsRef.current.find(row => row.id === hostId);
			if (!target) return;
			// Phase 2: when the resident local daemon owns the shell, open the
			// remote session directly via NodeConnectionPool with zero shell swap.
			if (shellRpcRef.current) {
				void ensureHostRpc(target)
					.then(client => {
						if (!client) return;
						recordSessionHost(sessionId, hostId);
						activeRemoteHostIdRef.current = hostId;
						setActiveRemoteHostId(hostId);
						setRemoteSessionRpc(client);
						void openSession(sessionId);
					})
					.catch(err => {
						pushActionToast({
							kind: "error",
							message: scrubTokenFromText(err instanceof Error ? err.message : String(err)),
						});
					});
				return;
			}
			pendingHostActionRef.current = { kind: "openSession", hostId, sessionId };
			void connectToTarget(target).then(ok => {
				if (!ok && pendingHostActionRef.current?.hostId === hostId) {
					pendingHostActionRef.current = null;
				}
			});
		},
		[activeTargetId, status, selectSession, connectToTarget, ensureHostRpc, recordSessionHost, openSession],
	);

	const newSessionOnHost = useCallback(
		(hostId: string, cwd: string): void => {
			if (hostId === activeTargetId && status === "open") {
				void createSession({ cwd });
				return;
			}
			const target = connTargetsRef.current.find(row => row.id === hostId);
			if (!target) return;
			if (shellRpcRef.current) {
				void ensureHostRpc(target)
					.then(client => {
						if (!client) return;
						void createSession({ cwd, targetRpc: client, targetHostId: hostId });
					})
					.catch(err => {
						pushActionToast({
							kind: "error",
							message: scrubTokenFromText(err instanceof Error ? err.message : String(err)),
						});
					});
				return;
			}
			pendingHostActionRef.current = { kind: "newSession", hostId, cwd };
			void connectToTarget(target).then(ok => {
				if (!ok && pendingHostActionRef.current?.hostId === hostId) {
					pendingHostActionRef.current = null;
				}
			});
		},
		[activeTargetId, status, createSession, connectToTarget, ensureHostRpc],
	);

	const sendPrompt = useCallback(
		async (
			text: string,
			images?: { type: "image"; data: string; mimeType: string }[],
			sessionId?: string,
			deliverAs?: "prompt" | "steer" | "followUp" | "continue",
			displayContext?: MessageDisplayContext,
			videos?: { type: "video"; mimeType: string; url?: string; data?: string }[],
			parentId?: string | null,
			correlation?: { clientId: string; clientRequestId: string },
		): Promise<boolean> => {
			const id = sessionId ?? selectedId;
			const client = sessionRpcFor(id);
			if (!client || !id) return false;
			setError(null);
			dispatchPetInteraction(text.trimStart().startsWith("/") ? "slash" : "send");
			// One identity for the optimistic row and the RPC: the daemon stamps
			// `msg:<clientId>:<clientRequestId>` on the message it persists, and
			// the row that replaces the echo must keep the SAME virtual key, or
			// the ack remounts the bubble.
			const clientId = correlation?.clientId ?? guiClientId();
			const clientRequestId = correlation?.clientRequestId ?? crypto.randomUUID();
			const requestIdentity = sendRequestIdentity({ clientId, clientRequestId });
			// 乐观回显(TUI parity):发送瞬间把用户消息插入本地视图,不等
			// daemon 事件流回推——否则 reactivate 历史会话 / agent 思考
			// 准备慢时,输入框已清空但气泡要等 message_start 才出现,用户
			// 感觉"没发送"。
			const resolvedDisplayContext =
				deliverAs === "continue" ? displayContext : withClientSurfaceContext(displayContext, detectClientSurface());
			const store = storeRef.current;
			if (store && store.sessionId === id && !deliverAs) {
				store.optimisticEcho(text, images, resolvedDisplayContext, parentId, requestIdentity);
			}
			// Wait for any optimistic branchAt/regenerateAt move before hitting session.send
			// so the daemon appends the new user message under the reverted parent.
			await store?.waitPendingBranchOp();
			try {
				// Refresh the tree/metadata right after the daemon ACCEPTS the
				// message — a first message creates the session, and the sidebar
				// must show it immediately (the awaited RPC blocks until the
				// whole turn completes, so hook the refresh to the send ack
				// instead of after the await, or the row appears only later).
				const p = client.request("session.send", {
					sessionId: id,
					text,
					clientId,
					clientRequestId,
					...(deliverAs ? { deliverAs } : {}),
					...(resolvedDisplayContext ? { displayContext: resolvedDisplayContext } : {}),
					...(images && images.length > 0 ? { images } : {}),
					...(videos && videos.length > 0 ? { videos } : {}),
				});
				p.then(() => {
					void refreshOwningHost(client, id);
				}).catch(() => {});
				await p;
			} catch (err) {
				// 发送失败:daemon 从未收到这条消息,不会有 message_start 来认领,
				// 也可能永远没有 agent_end——不等那两个,在这里清掉乐观回显,
				// 不留幽灵气泡(签名对不上说明用户已发出下一条,不误伤)。
				store?.discardOptimisticEcho(text, images, requestIdentity);
				const msg = err instanceof Error ? err.message : String(err);
				if (/session unavailable/i.test(msg)) {
					const hostId = sessionHostMapRef.current[id];
					if (hostId && hostId !== activeTargetIdRef.current) {
						recordSessionHost(id, null);
						void refreshSecondaryHostRef.current(hostId);
					}
				}
				setError(fmtError("session.send", err));
				return false;
			}
			return true;
		},
		[selectedId, sessionRpcFor, refreshOwningHost, recordSessionHost],
	);

	const stop = useCallback(async (): Promise<void> => {
		const id = selectedId;
		if (id?.startsWith("pending:")) {
			let followUp = "";
			try {
				const draftKey = `musepi-gui-draft:${id}`;
				followUp = localStorage.getItem(draftKey) ?? "";
				localStorage.removeItem(draftKey);
				localStorage.removeItem(`musepi-gui-draft-attachments:${id}`);
			} catch {
				followUp = "";
			}
			restoreWelcomeLaunch(followUp);
			startNewTask();
			return;
		}
		const client = sessionRpcFor(id);
		if (!client || !id) return;
		sfxFor("stop");
		setError(null);
		try {
			// TUI Esc parity: dequeue queued user messages BEFORE the abort
			// (daemon `clearQueue`), else abort's post-abort drain auto-resumes
			// a queued steer into a fresh turn — the stop reads as ignored and
			// a following 撤回/编辑 branchAt fails SESSION_BUSY on the resumed
			// run. The dequeued text comes back in `restored` and is handed to
			// the composer (prepended to any draft, like the TUI editor).
			const res = (await client.request("session.abort", {
				sessionId: id,
				clearQueue: true,
			})) as {
				restored?: {
					steering?: Array<{ text?: string; images?: Array<{ type: "image"; data: string; mimeType: string }> }>;
					followUp?: Array<{ text?: string; images?: Array<{ type: "image"; data: string; mimeType: string }> }>;
				};
			} | null;
			const restoredItems = [...(res?.restored?.steering ?? []), ...(res?.restored?.followUp ?? [])];
			const restoredText = restoredItems
				.map(item => item.text ?? "")
				.filter(t => t.length > 0)
				.join("\n\n");
			const restoredImages = restoredItems.flatMap(item => item.images ?? []);
			if (restoredText.length > 0 || restoredImages.length > 0) {
				window.dispatchEvent(
					new CustomEvent("musepi-gui-restore-prompt", {
						detail: {
							text: restoredText,
							...(restoredImages.length > 0 ? { images: restoredImages } : {}),
							mode: "prepend",
						},
					}),
				);
			}
		} catch (err) {
			setError(fmtError("session.abort", err));
		}
	}, [selectedId]);

	// Computer-use identity bar (#W326/W559): poll the daemon holders snapshot
	// with bot face/activity fields; the hidden real-avatar capture turns each
	// holder into a verified PNG data URL (AgentAvatar offscreen). Main owns
	// the floating window; Stop clicks come back through the same session.abort
	// face as `stop` above. Adaptive cadence: 1s while a holder is active to
	// catch shorter state changes, 2s when idle.
	useEffect(() => {
		const api = window.electronAPI;
		if (!api?.computerHolders) return;
		let alive = true;
		let timer: number | null = null;
		const tick = async (): Promise<void> => {
			let entries: CuaHolderEntry[] = [];
			const client = rpcRef.current;
			if (client) {
				try {
					const res = (await client.request("cua.holders", {})) as {
						holders?: unknown;
						rows?: unknown;
					} | null;
					const raw = Array.isArray(res) ? res : (res?.holders ?? res?.rows ?? []);
					entries = (Array.isArray(raw) ? raw : [])
						.filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
						.map(row => {
							const botId = typeof row.botId === "string" ? row.botId : "";
							const name = typeof row.name === "string" ? row.name : "";
							const known = row.botKnown === true;
							const entry: CuaHolderEntry = {
								botId,
								name,
								appKey: typeof row.appKey === "string" ? row.appKey : "",
								appName: typeof row.appName === "string" ? row.appName : "",
								...(typeof row.task === "string" ? { task: row.task } : {}),
								...(typeof row.sinceTs === "number" ? { sinceTs: row.sinceTs } : {}),
								level: typeof row.level === "string" ? row.level : "",
								...(typeof row.color === "string" ? { color: row.color } : {}),
								botKnown: known,
							};
							if (known) {
								if (typeof row.avatar === "string" && row.avatar) entry.avatar = row.avatar;
								if (typeof row.mascotFaceColor === "string") entry.mascotFaceColor = row.mascotFaceColor;
								if (typeof row.material === "string") entry.material = row.material;
								if (typeof row.defaultMood === "string") entry.defaultMood = row.defaultMood;
								const activity =
									row.activity && typeof row.activity === "object"
										? (row.activity as Record<string, unknown>)
										: null;
								entry.activity = activity
									? {
											working: activity.working === true,
											...(typeof activity.phase === "string" ? { phase: activity.phase } : {}),
											tool: typeof activity.tool === "string" ? activity.tool : null,
											...(typeof activity.updatedAt === "number" ? { updatedAt: activity.updatedAt } : {}),
										}
									: null;
							}
							return entry;
						})
						.filter(entry => entry.botId || entry.name);
				} catch {
					// No holders RPC yet (or daemon down): keep previous state?
					// An empty snapshot hides the bar, matching the old behavior.
				}
			}
			if (!alive) return;
			setCuaHolders(entries);
			timer = window.setTimeout(() => void tick(), entries.length > 0 ? 1000 : 2000);
		};
		void tick();
		return () => {
			alive = false;
			if (timer !== null) window.clearTimeout(timer);
		};
	}, []);

	const cuaDefaultPreset = avatarPresetId();
	const cuaAvatarKey = useMemo(
		() =>
			cuaHolders
				.map(entry =>
					cuaAvatarSignature(entry, {
						photoSrc: holderPhotoMap[entry.botId],
						defaultPreset: cuaDefaultPreset,
					}),
				)
				.join("\n"),
		[cuaHolders, holderPhotoMap, cuaDefaultPreset],
	);
	useEffect(() => {
		const api = window.electronAPI;
		if (!api?.computerHolders) return;
		const entries = cuaHolders.map(entry => {
			const expected = cuaAvatarSignature(entry, {
				photoSrc: holderPhotoMap[entry.botId],
				defaultPreset: cuaDefaultPreset,
			});
			const capture = cuaAvatars[entry.botId];
			const attached =
				capture && capture.signature === expected
					? {
							avatarDataUrl: capture.dataUrl,
							avatarState: capture.state,
							avatarPreset: capture.preset,
						}
					: {};
			return {
				botId: entry.botId,
				name: entry.name,
				appKey: entry.appKey ?? "",
				appName: entry.appName ?? "",
				...(entry.task ? { task: entry.task } : {}),
				...(entry.sinceTs !== undefined ? { sinceTs: entry.sinceTs } : {}),
				level: entry.level ?? "",
				...(entry.color ? { color: entry.color } : {}),
				...attached,
			};
		});
		void api.computerHolders?.(entries, {
			stop: t("settings.stop"),
			stopAll: t("settings.cuaStopAll"),
			letGo: t("settings.cuaLetContinue"),
			state: t("settings.cuaOperating"),
			waiting: t("settings.cuaWaiting"),
		});
		// `cuaAvatarKey` tracks the avatar-relevant projection of holders/photos
		// without re-pushing on every streaming render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [cuaHolders, cuaAvatars, cuaAvatarKey]);

	useEffect(() => {
		const api = window.electronAPI;
		if (!api?.onCuaStopRequest) return;
		return api.onCuaStopRequest(({ action, botId }) => {
			// "letgo" releases a waiting holder via the holders surface
			// itself, not an abort — nothing to do on this face.
			if (action !== "stop" && action !== "stopall") return;
			const client = rpcRef.current;
			if (!client) return;
			for (const [sessionId, meta] of sessionMeta) {
				if (!meta.working) continue;
				if (botId && meta.agentRole?.id !== botId) continue;
				void client.request("session.abort", { sessionId, clearQueue: true }).catch(() => {});
			}
		});
	}, [sessionMeta]);

	// M3.7a 模式页「发送」(v2 内联形态):以 design 预设 + project metadata
	// 建会话,然后把欢迎页 composer 的首轮消息发进新会话(附件先落盘再前
	// 缀进提示词,与欢迎页同一 uploadFirstMessageFiles 通道)。成功后弹保
	// 存模板 toast(载荷 = 本次快照)并由 rail 收起模式页;失败返回 false,
	// composer 回填输入草稿,错误横幅已由 createSession 置好(daemon 的
	// 16KiB 语义报错原样透出)。
	const submitCreationSession = useCallback(
		async (metadata: Record<string, unknown>, message?: CreationMessage): Promise<boolean> => {
			const id = await createSession({
				cwd: project,
				agentPreset: "design",
				projectMetadata: metadata,
				thinkingLevel: message?.thinkingLevel ?? undefined,
				modelId: message?.modelId ?? undefined,
			});
			if (!id) return false;
			setCreationSaved({
				metadata,
				name: typeof metadata.name === "string" ? metadata.name : "",
			});
			if (message?.text.trim()) {
				const prompt = await uploadFirstMessageFiles(message.text, message.files, project ?? null);
				if (prompt === null) return true;
				await sendPrompt(prompt, message.images, id, undefined, message.displayContext);
			}
			return true;
		},
		[createSession, project, sendPrompt, uploadFirstMessageFiles],
	);
	// Welcome-page submission shared by the mini and main views: create the
	// session, then either send the prompt or — when the text is a slash
	// command (TUI parity) — execute it headlessly on the fresh session.
	// Command output surfaces via the pet bubble + desktop notification
	// (the in-session composer note is the Composer's job).
	const submitNewSession = useCallback(
		async (
			text: string,
			opts?: {
				thinkingLevel?: ThinkingLevel | null;
				modelId?: string | null;
				images?: { type: "image"; data: string; mimeType: string }[];
				videos?: { type: "video"; mimeType: string; url?: string; data?: string }[];
				displayContext?: MessageDisplayContext;
				/** Non-image chips from the empty-state composer. They have no
				 *  workspace at pick time, so we write them into the session we
				 *  just created — the same fs.write channel the session composer
				 *  uses — and prefix the prompt with the resulting paths. */
				files?: File[];
				planMode?: boolean;
				goalMode?: boolean;
				/** Guided goal (TUI /guided-goal parity, welcome entry): don't
				 *  send `text` as a message — create the session, then fire
				 *  `session.goal op:"guided"` so the agent runs the interview
				 *  kickoff (hidden synthetic prompt); `text` rides along as the
				 *  rough objective when present. */
				guidedGoal?: boolean;
				prewalk?: boolean;
			},
		): Promise<void> => {
			const isSlash = text.startsWith("/") && !text.startsWith("//");
			const bangBody = text.startsWith("!") ? (text.startsWith("!!") ? text.slice(2) : text.slice(1)).trim() : "";
			const isBang = text.startsWith("!") && bangBody.length > 0;
			// Typed "/guided-goal [objective]" on the welcome surface (TUI
			// /guided-goal parity): the generic slash dispatch would reject it
			// as tui-only, so it routes to the guided kickoff below — inline
			// args become the rough objective, welcome image chips ride along.
			const guidedMatch = isSlash ? /^\/guided-goal(?:\s+([\s\S]+))?$/.exec(text.trim()) : null;
			// Empty-state host intent (Orca/Paseo parity): route only the new
			// session to the chosen host via NodeConnectionPool — never swap the
			// resident local shell, sidebar, right rail, or bots.
			const targetHostId = pendingTargetHostIdRef.current;
			let sessionCwd = project;
			let targetRpcOverride: RpcClient | undefined;
			let targetHostOverride: string | undefined;
			let targetSetupDefaults: ProjectHostSetup | undefined;
			if (targetHostId && targetHostId !== activeTargetId) {
				const target = connTargetsRef.current.find(row => row.id === targetHostId);
				if (target) {
					if (sessionCwd) {
						const projectName = sessionCwd.split(/[\\/]/).filter(Boolean).pop() ?? "";
						const binding = projectName
							? findProjectBinding(projectBindingsRef.current, projectName, target.id)
							: undefined;
						if (binding) {
							targetSetupDefaults = binding;
							sessionCwd = binding.path;
						} else if (target.kind === "wsl") {
							const mapped = resolveWorkspacePathForTarget(sessionCwd, target);
							if (!mapped.ok) {
								pushActionToast({
									kind: "error",
									message: t("settings.wslCrossDistroPath", {
										source: mapped.sourceDistro,
										target: mapped.targetDistro,
									}),
								});
								return;
							}
							sessionCwd = mapped.path;
						}
					}
					if (shellRpcRef.current) {
						try {
							const pooled = await ensureHostRpc(target);
							if (!pooled) return;
							targetRpcOverride = pooled;
							targetHostOverride = target.id;
						} catch (err) {
							pushActionToast({
								kind: "error",
								message: scrubTokenFromText(err instanceof Error ? err.message : String(err)),
							});
							return;
						}
					} else {
						const switched = await connectToTarget(target);
						if (!switched) return;
						setPendingTargetHostId(null);
					}
				}
			} else if (targetHostId) {
				setPendingTargetHostId(null);
			}
			const client = targetRpcOverride ?? rpcRef.current;
			// Instant provisional launch (OpenCode parity): mount a provisional
			// session store synchronously at t = 0ms (local and remote/WSL hosts)
			// so Welcome → Chat switches immediately with the bidirectional morph
			// and paint-synced flight before `session.create` resolves.
			const canProvisionalLaunch = !isSlash && !isBang && !guidedMatch && !opts?.guidedGoal && Boolean(client);
			const pendingSessionId = canProvisionalLaunch ? `pending:${crypto.randomUUID()}` : null;
			const sendCorrelation = canProvisionalLaunch ? createSendCorrelation(guiClientId()) : undefined;
			let provisionalStore: GuiSessionStore | null = null;
			const consumePendingFollowUpDraft = (): string => {
				if (!pendingSessionId) return "";
				try {
					const draftKey = `musepi-gui-draft:${pendingSessionId}`;
					const followUp = localStorage.getItem(draftKey) ?? "";
					localStorage.removeItem(draftKey);
					localStorage.removeItem(`musepi-gui-draft-attachments:${pendingSessionId}`);
					return followUp;
				} catch {
					return "";
				}
			};
			const rollbackProvisional = (): void => {
				const followUp = consumePendingFollowUpDraft();
				restoreWelcomeLaunch(followUp);
				if (!provisionalStore || !pendingSessionId) return;
				if (selectedIdRef.current === pendingSessionId && storeRef.current === provisionalStore) {
					provisionalStore.dispose();
					storeRef.current = null;
					setStore(null);
					setSelectedId(null);
					selectedIdRef.current = null;
				}
			};
			if (canProvisionalLaunch && pendingSessionId && sendCorrelation) {
				const requestIdentity = sendRequestIdentity(sendCorrelation);
				const resolvedDisplayContext = withClientSurfaceContext(opts?.displayContext, detectClientSurface());
				provisionalStore = new GuiSessionStore(
					pendingSessionId,
					{
						entries: [],
						cursor: 0,
						state: {
							isStreaming: true,
							queuedMessageCount: 0,
							cwd: sessionCwd ?? "",
							participants: [],
						},
					},
					sessionCwd ?? "",
					{},
				);
				provisionalStore.optimisticEcho(text, opts?.images, resolvedDisplayContext, null, requestIdentity);
				storeRef.current = provisionalStore;
				setStore(provisionalStore);
				setSelectedId(pendingSessionId);
				selectedIdRef.current = pendingSessionId;
			}
			viewSwapRef.current("chat");
			const id = await createSession({
				thinkingLevel: opts?.thinkingLevel ?? undefined,
				modelId: opts?.modelId ?? targetSetupDefaults?.defaultModel ?? undefined,
				...(pendingEngineRef.current === "native" && targetSetupDefaults?.defaultEngine
					? { engine: targetSetupDefaults.defaultEngine }
					: {}),
				cwd: sessionCwd,
				planMode: opts?.planMode === true,
				// Slash/bash commands never become goals (the command runs instead).
				goalMode: opts?.goalMode === true && !isSlash && !isBang ? text : null,
				...(opts?.prewalk !== undefined ? { prewalk: opts.prewalk } : {}),
				optimisticLabel: text.trim().slice(0, 60),
				...(canProvisionalLaunch ? { skipOpen: true } : {}),
				...(targetRpcOverride ? { targetRpc: targetRpcOverride, targetHostId: targetHostOverride } : {}),
			});
			if (!id) {
				rollbackProvisional();
				return;
			}
			if (targetHostOverride) setPendingTargetHostId(null);
			if (canProvisionalLaunch && provisionalStore && pendingSessionId && client) {
				const prompt = await uploadFirstMessageFiles(text, opts?.files, sessionCwd ?? null, client);
				if (prompt === null) {
					rollbackProvisional();
					return;
				}
				const stillViewingPending =
					selectedIdRef.current === pendingSessionId && storeRef.current === provisionalStore;
				if (stillViewingPending) {
					// Promote in place (OpenCode single-id parity): keeps ONE store
					// instance, ONE Transcript mountKey, and ZERO second [store] teardown.
					provisionalStore.promoteSessionId(id, {
						notifySender: () => {
							const role = sessionMetaRef.current.get(id)?.agentRole;
							if (!role?.ownerId || (role.id !== "bot" && role.id !== "group")) return undefined;
							return {
								member: role.ownerId,
								...(role.name?.trim() ? { memberLabel: role.name.trim() } : {}),
							};
						},
						onGapDetected: async (afterSeq: number) => {
							const r = await client.request<{ ok?: boolean; resyncRequired?: boolean }>("session.catchup", {
								sessionId: id,
								afterSeq,
							});
							return { resyncRequired: r?.resyncRequired === true };
						},
						onResyncRequired: () => {
							restoreSessionRef.current(id);
						},
						onLeafMoved: async () => {
							try {
								const res = await client.request<{
									snapshot: {
										header?: { cwd?: string };
										entries: unknown[];
										state?: unknown;
										cursor: number;
										roundDurations?: [number, number][];
										tail?: { hasMore: boolean; beforeId: string | null };
									};
								}>("session.resume", { sessionId: id });
								storeRef.current?.reloadFromSnapshot(
									{
										header: res.snapshot.header,
										entries: res.snapshot.entries as never,
										state: res.snapshot.state as never,
										cursor: res.snapshot.cursor,
										roundDurations: res.snapshot.roundDurations,
										tail: res.snapshot.tail,
									},
									{ allowStaleCursor: true },
								);
							} catch {
								// History session gone / daemon restarting / older daemon
							}
						},
					});
					const followUp = consumePendingFollowUpDraft();
					if (followUp.trim().length > 0) {
						try {
							localStorage.setItem(`musepi-gui-draft:${id}`, followUp);
						} catch {
							// best-effort carry
						}
					}
					setSelectedId(id);
					selectedIdRef.current = id;
					if (targetHostOverride) {
						recordSessionHost(id, targetHostOverride);
						void refreshSecondaryHostRef.current(targetHostOverride);
					} else {
						void refreshSessions(client);
					}
					await client
						.request("session.resume", { sessionId: id })
						.catch(() => client.request("session.subscribe", { sessionId: id }).catch(() => {}));
				}
				const sent = await sendPrompt(
					prompt,
					opts?.images,
					id,
					undefined,
					opts?.displayContext,
					opts?.videos,
					null,
					sendCorrelation,
				);
				if (sent) commitWelcomeLaunch();
				return;
			}
			commitWelcomeLaunch();
			if (isBang) {
				// "!cmd" / "!!cmd" (TUI parity): run the shell command on the
				// fresh session; the daemon appends the result to its
				// transcript and model context (!! excludes it).
				if (!client) return;
				void client
					.request<{
						exitCode: number | null;
						cancelled: boolean;
						totalLines: number;
						outputTruncated: boolean;
						output: string;
					}>("session.bashCommand", { sessionId: id, command: text })
					.then(res => {
						if (!res) return;
						if (res.cancelled) {
							dispatchCompanionActivity("error", t("composer.bashCommandCancelled"));
							return;
						}
						const summary = t("composer.bashExitedCodeWithCodeWithLines", {
							code: res.exitCode === null ? "?" : String(res.exitCode),
							lines: String(res.totalLines),
						});
						dispatchCompanionActivity(res.exitCode === 0 ? "completed" : "error", summary);
						dispatchNotification("completion", { lastMessage: summary });
					})
					.catch(() => dispatchCompanionActivity("error", t("composer.bashCommandFailed")));
				return;
			}
			if (guidedMatch) {
				// Typed "/guided-goal [objective]": fire the guided kickoff on
				// the fresh session — inline args are the rough objective and
				// welcome image chips ride on it (TUI input.images parity).
				// The daemon's pre-checks (plan/vibe/goal states) reject with
				// their own wording; surface it instead of failing silently.
				if (!client) return;
				try {
					await client.request("session.goal", {
						sessionId: id,
						op: "guided",
						objective: (guidedMatch[1] ?? "").trim() || null,
						...(opts?.images && opts.images.length > 0 ? { images: opts.images } : {}),
						...(opts?.videos && opts.videos.length > 0 ? { videos: opts.videos } : {}),
					});
				} catch (err) {
					dispatchCompanionActivity(
						"error",
						`${t("general.guidedGoalFailed")}${err instanceof Error && err.message ? `: ${err.message}` : ""}`,
					);
				}
				return;
			}
			if (isSlash) {
				if (!client) return;
				void client
					.request<{
						consumed: boolean;
						reason?: string;
						prompt?: string;
						outputs?: string[];
					}>("session.slashCommand", { sessionId: id, text })
					.then(res => {
						if (!res?.consumed) {
							const msg =
								res?.reason === "tui-only"
									? t("composer.commandOnlyWorksTerminal")
									: res?.reason === "skill-not-found"
										? t("composer.skillNotFound")
										: t("composer.unknownSlashCommand");
							dispatchCompanionActivity("error", msg);
							return;
						}
						const out = (res.outputs ?? []).filter(Boolean).join("\n");
						if (out) {
							dispatchCompanionActivity("completed", out.slice(0, 200));
							dispatchNotification("completion", {
								lastMessage: out.slice(0, 140),
							});
						}
						if (res.prompt) void sendPrompt(res.prompt, undefined, id);
					})
					.catch(() => {});
				return;
			}
			if (opts?.guidedGoal) {
				// Guided goal (TUI /guided-goal parity, welcome entry): the fresh
				// session runs the interview kickoff — the agent interviews the
				// user in chat, then creates the goal via its `goal` tool. The
				// draft rides along as the rough objective; failures surface as
				// a pet error (the guided RPC swallowed silently once and the
				// menu looked dead — never again).
				if (!client) return;
				try {
					await client.request("session.goal", {
						sessionId: id,
						op: "guided",
						objective: text.trim() || null,
						...(opts.images && opts.images.length > 0 ? { images: opts.images } : {}),
						...(opts.videos && opts.videos.length > 0 ? { videos: opts.videos } : {}),
					});
				} catch (err) {
					dispatchCompanionActivity(
						"error",
						`${t("general.guidedGoalFailed")}${err instanceof Error && err.message ? `: ${err.message}` : ""}`,
					);
				}
				return;
			}
			// Empty-state file chips: the welcome surface has no workspace yet,
			// so the upload happens HERE, against the session we just created.
			// The session composer does the same work up front (it has a cwd);
			// same helper, so channel / sanitizing / collision rules can't drift.
			const prompt = await uploadFirstMessageFiles(text, opts?.files, sessionCwd ?? null, client);
			if (prompt === null) return;
			await sendPrompt(prompt, opts?.images, id, undefined, opts?.displayContext, opts?.videos);
		},
		[createSession, project, sendPrompt, activeTargetId, connectToTarget, ensureHostRpc, uploadFirstMessageFiles],
	);

	// A block's answer is delivered into the session on screen: user choices
	// travel as an ordinary prompt, whereas UI-block repair diagnostics go over
	// `session.uiRepair` so the daemon delivers a hidden (`display: false`)
	// custom message with signature deduplication instead of a user bubble.
	useEffect(() => {
		sendUiBlockAnswer.current = (
			text: string,
			repair?: {
				auto?: boolean;
				signature?: string;
				targetKind?: "ui-block" | "widget";
				artifactKey?: string;
				toolCallId?: string;
				blockHash?: string;
				chainId?: string;
				attempt?: number;
			},
		): void => {
			if (repair) {
				const client = rpcRef.current;
				if (!client || !selectedId) return;
				void client
					.request("session.uiRepair", {
						sessionId: selectedId,
						text,
						auto: repair.auto,
						signature: repair.signature,
						targetKind: repair.targetKind,
						artifactKey: repair.artifactKey,
						toolCallId: repair.toolCallId,
						blockHash: repair.blockHash,
						chainId: repair.chainId,
						attempt: repair.attempt,
					})
					.catch(err => {
						console.error("[ui-block] repair failed:", err);
					});
				return;
			}
			void sendPrompt(text);
		};
	}, [selectedId, sendPrompt]);

	/** Creation flow: open a chat session under the given agentPreset
	 *  (creation contexts pass "creator") and send the first prompt right
	 *  away — used by the board and settings-preset 新建输入框, where the
	 *  agent designs & saves the artifact (board / preset) in a chat. */
	const createAndSend = useCallback(
		async (text: string, agentPreset: string): Promise<void> => {
			viewSwapRef.current("chat");
			const id = await createSession({ cwd: project, agentPreset });
			if (id) void sendPrompt(text, undefined, id);
		},
		[createSession, sendPrompt, project],
	);

	/** Settings → 智能体 → 预设 新建输入框: stay in the normal `work` preset
	 *  and invoke `/skill:musepi-plugin-dev`, which admits the creation ring
	 *  tools on demand without switching to a dedicated creator mode. */
	const onPresetCreate = useCallback(
		(text: string): void => {
			const trimmed = text.trim();
			if (!trimmed) return;
			closeSettings();
			void createAndSend(`/skill:musepi-plugin-dev ${trimmed}`, "work");
		},
		[createAndSend, closeSettings],
	);

	/** Plugin pages → 「让 Agent 创建插件」 / 「使用智能体修复」: open the welcome
	 *  blank prefilled with the skill command or structured diagnostic prompt. */
	useEffect(() => {
		const openPrefilledWelcome = (text: string): void => {
			closeSettings();
			setWelcomeModeId(current => (current === "creator" ? "work" : current));
			stageWelcomeLaunch({ text, attachments: [] });
			restoreWelcomeLaunch("");
			startNewTask();
		};
		const onCreatePlugin = (): void => openPrefilledWelcome("/skill:musepi-plugin-dev ");
		const onFixPlugin = (event: Event): void => {
			const prompt = (event as CustomEvent<{ prompt?: string }>).detail?.prompt;
			if (!prompt?.trim()) return;
			openPrefilledWelcome(prompt);
		};
		window.addEventListener("musepi-create-plugin", onCreatePlugin);
		window.addEventListener("musepi-fix-plugin", onFixPlugin);
		return () => {
			window.removeEventListener("musepi-create-plugin", onCreatePlugin);
			window.removeEventListener("musepi-fix-plugin", onFixPlugin);
		};
	}, [closeSettings, startNewTask]);

	/** Persist a user-set session title (daemon session.rename), then
	 *  refresh the tree so the new label lands everywhere at once. */
	const renameSession = useCallback(
		(sessionId: string, title: string): void => {
			const client = sessionRpcFor(sessionId);
			if (!client) return;
			void client
				.request("session.rename", { sessionId, title })
				.then(() => refreshOwningHost(client, sessionId))
				.catch(() => {});
		},
		[sessionRpcFor, refreshOwningHost],
	);

	/** Reload a session from disk (daemon session.reload), then re-open it so
	 *  the transcript/history reflects the re-read file. */
	const reloadSession = useCallback(
		(sessionId: string): void => {
			const client = sessionRpcFor(sessionId);
			if (!client) return;
			snapshotCacheRef.current.delete(sessionId);
			// Re-open after the reload: the current session must really reload
			// (restore path — the pick path now no-ops an already-open session);
			// another session keeps the pick semantics (select + open).
			const reopen = async (): Promise<void> => {
				if (selectedIdRef.current === sessionId) await scheduler.restore(sessionId);
				else await openSession(sessionId);
			};
			void client
				.request("session.reload", { sessionId })
				.then(async result => {
					const errors = (result as { errors?: unknown } | undefined)?.errors;
					const failures = Array.isArray(errors) ? errors.length : 0;
					// The reload already succeeded; a failed re-open must not be
					// reported as a failed reload (the open path owns its own banner).
					await reopen().catch(() => {});
					await refreshOwningHost(client, sessionId).catch(() => {});
					pushActionToast(
						failures > 0
							? {
									kind: "warning",
									message: t("general.sessionReloadPartial", { count: failures }),
								}
							: { kind: "success", message: t("general.sessionReloaded") },
					);
				})
				.catch(async error => {
					await reopen().catch(() => {});
					const detail = error instanceof Error && error.message ? `: ${error.message}` : "";
					pushActionToast({ kind: "error", message: `${t("general.sessionReloadFailed")}${detail}` });
				});
		},
		[openSession, scheduler, sessionRpcFor, refreshOwningHost],
	);

	/** Fork a session from the sidebar Fork > submenu (current folder or new Git worktree). */
	const forkSession = useCallback(
		async (sessionId: string, mode: "current" | "worktree"): Promise<void> => {
			const client = sessionRpcFor(sessionId);
			if (!client) return;
			const dedupeKey = `session:fork:${sessionId}`;
			if (mode === "worktree") {
				const cwd = sessionMetaRef.current.get(sessionId)?.cwd ?? "";
				// Multi-folder pre-flight guard: refuse before creating any worktree
				// if the session or its managed workspace spans multiple folders.
				const [liveDirs, projects] = await Promise.all([
					listSessionDirectories(client, sessionId).catch(() => null),
					listProjects(client).catch(() => []),
				]);
				const matchedProject = cwd ? projects.find(project => directoriesEqual(project.root, cwd)) : undefined;
				const isMultiFolder =
					(Array.isArray(liveDirs) && liveDirs.length > 1) ||
					(matchedProject !== undefined && matchedProject.additionalDirs.length > 0);
				if (isMultiFolder) {
					pushActionToast({
						kind: "error",
						title: t("sessions.forkFailedTitle"),
						message: t("sessions.forkWorktreeMultiFolder"),
						dedupeKey,
					});
					return;
				}
			}
			try {
				const result = await client.request<{
					sessionId?: string;
					parentId?: string;
					cwd?: string;
					errorCode?: string;
					error?: string;
				}>("session.fork", {
					sessionId,
					...(mode === "worktree" ? { worktree: true } : {}),
				});
				if (result?.errorCode === "multi-folder") {
					pushActionToast({
						kind: "error",
						title: t("sessions.forkFailedTitle"),
						message: t("sessions.forkWorktreeMultiFolder"),
						dedupeKey,
					});
					return;
				}
				if (result?.errorCode === "not-git" || (result?.error && /not a git repositor/i.test(result.error))) {
					pushActionToast({
						kind: "error",
						title: t("sessions.forkFailedTitle"),
						message: t("sessions.forkWorktreeNotGit"),
						dedupeKey,
					});
					return;
				}
				if (result?.error || !result?.sessionId) {
					pushActionToast({
						kind: "error",
						title: t("sessions.forkFailedTitle"),
						message: result?.error || t("sessions.forkFailed"),
						dedupeKey,
					});
					return;
				}
				if (mode === "worktree") {
					window.dispatchEvent(new CustomEvent("musepi-gui-projects-changed"));
				}
				const sourceHostId = sessionHostMapRef.current[sessionId];
				if (sourceHostId && sourceHostId !== activeTargetIdRef.current) {
					recordSessionHost(result.sessionId, sourceHostId);
				}
				await refreshOwningHost(client, result.sessionId, sourceHostId);
				await openSession(result.sessionId);
				pushActionToast({
					kind: "success",
					message: mode === "worktree" ? t("sessions.forkWorktreeSucceeded") : t("sessions.forkSucceeded"),
					dedupeKey,
				});
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				const message = /WORKTREE_FORK_MULTI_FOLDER|multi-folder/i.test(msg)
					? t("sessions.forkWorktreeMultiFolder")
					: /not a git repositor/i.test(msg)
						? t("sessions.forkWorktreeNotGit")
						: t("sessions.forkFailed");
				pushActionToast({
					kind: "error",
					title: t("sessions.forkFailedTitle"),
					message,
					dedupeKey,
				});
			}
		},
		[openSession, sessionRpcFor, refreshOwningHost, recordSessionHost],
	);

	const decideApproval = useCallback(
		async (requestId: string, approved: boolean, note?: string): Promise<void> => {
			const id = selectedId;
			const client = sessionRpcFor(id);
			const current = storeRef.current;
			if (!client || !id || !current) return;
			setError(null);
			try {
				// note = the operator's free-text reason (TUI ask-dialog "✎ note"
				// parity). On a denial the daemon turns it into the rejection
				// reason the agent reads; on an approval it is recorded only.
				const trimmed = note?.trim();
				await client.request(approved ? "tool.approve" : "tool.deny", {
					sessionId: id,
					requestId,
					...(trimmed ? { note: trimmed } : {}),
				});
				current.dismissApproval(requestId);
			} catch (err) {
				setError(fmtError(approved ? "tool.approve" : "tool.deny", err));
			}
		},
		[selectedId, sessionRpcFor],
	);

	/** Approve now and stop asking about this tool for the rest of the session.
	 *  The daemon owns the scope; the card only says which tool it covers. */
	const allowApprovalForSession = useCallback(
		(requestId: string, tool: string, note?: string): void => {
			const id = selectedId;
			const client = sessionRpcFor(id);
			const current = storeRef.current;
			if (!client || !id || !current) return;
			setError(null);
			const trimmed = note?.trim();
			void client
				.request("tool.allowForSession", {
					sessionId: id,
					requestId,
					tool,
					...(trimmed ? { note: trimmed } : {}),
				})
				.then(() => current.dismissApproval(requestId))
				.catch(err => setError(fmtError("tool.allowForSession", err)));
		},
		[selectedId, sessionRpcFor],
	);

	/** Approve now and persist the folder grant (#W360 item 1): the daemon
	 *  prepares+verifies the grant before settling, so a refusal here leaves
	 *  the card on screen for an ordinary answer. */
	const alwaysAllowApproval = useCallback(
		(requestId: string): void => {
			const id = selectedId;
			const client = sessionRpcFor(id);
			const current = storeRef.current;
			if (!client || !id || !current) return;
			setError(null);
			void client
				.request("tool.alwaysAllow", { sessionId: id, requestId })
				.then(() => current.dismissApproval(requestId))
				.catch(err => setError(fmtError("tool.alwaysAllow", err)));
		},
		[selectedId, sessionRpcFor],
	);

	/** Ask answer (TUI ask parity): the floating AskCard above the composer
	 *  answered — resolve the daemon's ask-request promise.
	 *
	 *  The card names its own request, so answering the SECOND queued card
	 *  settles that one rather than whichever arrived first. */
	const answerAsk = useCallback(
		(requestId: string, answer: AskAnswer): void => {
			removePendingAsk(requestId);
			const id = selectedId;
			const client = sessionRpcFor(id);
			if (!client || !id) return;
			void client
				.request("session.askAnswer", {
					sessionId: id,
					requestId,
					answer,
				})
				.catch(() => {});
		},
		[removePendingAsk, selectedId, sessionRpcFor],
	);

	/** The ask queue renders only the asks belonging to the displayed session —
	 *  an ask raised in a background session stays recorded (the daemon
	 *  replays it on subscribe) but must not surface over another one. */
	const activeAsks = pendingAsks.filter(ask => ask.sessionId === undefined || ask.sessionId === selectedId);

	/** MCP authorization: open the flow's URL in the user's browser. The daemon
	 *  owns the callback listener, so the card never handles the grant itself. */
	const authorizeMcp = useCallback((request: McpAuthRequest): void => {
		void openExternalUrl(request.authorizationUrl).catch(() => {});
	}, []);

	/** Abandon the grant. The daemon cancels the flow, settles the card and lets
	 *  the parked tool call fail with the server's own 401. */
	const cancelMcpAuth = useCallback((request: McpAuthRequest): void => {
		setPendingMcpAuth(current => (current?.requestId === request.requestId ? null : current));
		const client = rpcRef.current;
		if (!client) return;
		void client.request("mcp.oauth.cancel", { flowId: request.flowId }).catch(() => {});
	}, []);

	/** Terminal-state acknowledgement: the flow already ended, so this only
	 *  clears the card. */
	const dismissMcpAuth = useCallback((request: McpAuthRequest): void => {
		setPendingMcpAuth(current => (current?.requestId === request.requestId ? null : current));
	}, []);

	const activeMcpAuth =
		pendingMcpAuth && (pendingMcpAuth.sessionId === undefined || pendingMcpAuth.sessionId === selectedId)
			? pendingMcpAuth
			: null;

	const switchHost = useCallback(
		(host: RemoteHost | null): void => {
			const target = host
				? connTargets.find(row => row.id === host.id)
				: connTargets.find(row => row.id === LOCAL_TARGET_ID);
			// Phase 2: while the resident local daemon owns the shell, picking a
			// remote/WSL host updates only the execution target — keeping sidebar,
			// right rail, wallpaper, pets, bots, and welcome chips intact.
			if (shellRpcRef.current && target) {
				if (target.id === activeTargetId) {
					setPendingTargetHostId(null);
					handlePendingEngineChange("native");
					if (storeRef.current) {
						pushActionToast({
							kind: "info",
							dedupeKey: "default-target-host",
							message: t("multiHost.defaultTargetSet", { host: target.label }),
						});
					}
					return;
				}
				setPendingTargetHostId(target.id);
				handlePendingEngineChange("native");
				// When already inside a session, the welcome-screen probe effect won't run —
				// refresh the target host once and surface explicit default-host feedback.
				if (storeRef.current) {
					void refreshSecondaryHost(target.id);
					pushActionToast({
						kind: "info",
						dedupeKey: "default-target-host",
						message: t("multiHost.defaultTargetSet", { host: target.label }),
					});
				}
				return;
			}
			setPendingTargetHostId(null);
			handlePendingEngineChange("native");
			if (target) {
				if (target.id === activeTargetId && status === "open") return;
				void connectToTarget(target);
				return;
			}
			// A host handed in without a stored row (the switcher's own add form
			// normalized it): still point the shell at it and remember the
			// endpoint, so a restart does not silently go back to the default.
			const targetUrl = host ? buildWsUrl(host) : (webGatewayRef.current?.wsUrl ?? localTargetUrl(DEFAULT_PORT));
			setUrl(targetUrl);
			if (!webGatewayRef.current) {
				localStorage.setItem("musepi-gui-url", targetUrl);
			}
			void connect(targetUrl).catch(() => {
				// error already surfaced via connectError
			});
		},
		[connTargets, connectToTarget, connect, activeTargetId, status, refreshSecondaryHost, handlePendingEngineChange],
	);
	// Unified device switcher shared by the top-bar InstanceButton and the
	// empty-state composer pill (zero duplicate host-selection paths).
	const selectComposerDevice = switchHost;
	const addHost = useCallback(
		(input: { label: string; url: string; token?: string }): void => {
			addTarget(
				createTarget({ id: newHostId(), label: input.label, url: input.url, token: input.token, kind: "manual" }),
			);
		},
		[addTarget],
	);
	const removeHost = useCallback(
		(id: string): void => {
			removeConnTarget(id);
		},
		[removeConnTarget],
	);
	/** Permanently delete a session (journal + index) and refresh the tree;
	 *  resets the UI when the deleted session was the active one. The
	 *  confirm dialog honors the settings toggle (musepi-gui-confirm-delete). */
	const deleteSession = useCallback(
		async (sessionId: string): Promise<boolean> => {
			const client = sessionRpcFor(sessionId);
			if (!client) return false;
			const ownedHostId = sessionHostMapRef.current[sessionId] ?? null;
			try {
				if (localStorage.getItem("musepi-gui-confirm-delete") !== "0") {
					const ok = await confirm(t("general.confirmDeleteSession"), undefined, { destructive: true });
					if (!ok) return false;
				}
				await client.request("session.delete", { sessionId });
				snapshotCacheRef.current.delete(sessionId);
				recordSessionHost(sessionId, null);
				// Drop the deleted session's frozen round totals + unviewed marks.
				clearRoundDurations(sessionId);
				clearUnviewedCompletions(sessionId);
				// Header tab strip: drop the deleted session's tab.
				setTabIds(prev => {
					const next = removeTabId(prev, sessionId);
					if (next.length !== prev.length) saveTabIds(next);
					return next;
				});
				updatePreviewTabId(clearPreviewTab(previewTabIdRef.current, sessionId));
				// Refresh the owning host's list (delete may affect nesting).
				await refreshOwningHost(client, sessionId, ownedHostId);
				if (storeRef.current?.sessionId === sessionId || selectedIdRef.current === sessionId) {
					activeRemoteHostIdRef.current = null;
					setActiveRemoteHostId(null);
					setRemoteSessionRpc(null);
					storeRef.current?.dispose();
					storeRef.current = null;
					setStore(null);
					setSelectedId(null);
					// The open scheduler reads this ref as "the session the user
					// wants": a deleted session must not become a reconnect target.
					selectedIdRef.current = null;
				}
				return true;
			} catch (err) {
				// e.g. the daemon refuses to delete a streaming session
				// (TUI parity) — surface why instead of failing silently.
				setError(fmtError("session.delete", err));
				return false;
			}
		},
		[confirm, updatePreviewTabId, sessionRpcFor, recordSessionHost, refreshOwningHost],
	);

	/** 侧栏悬浮卡的快捷回复：发给目标会话,不要求它是当前选中的那个。
	 *  `sendPrompt` 的第二个参数是图片、第三个才是 sessionId——这里显式传
	 *  目标 id，所以回复永远落在被悬停的那一行上。 */
	const quickReply = useCallback(
		(sessionId: string, text: string): Promise<boolean> => sendPrompt(text, undefined, sessionId),
		[sendPrompt],
	);

	/** Export ANY session's transcript as Markdown (row-menu parity with
	 *  the top-bar export, which only covers the active session). Read-only
	 *  session.snapshot RPC -- never subscribes or activates the session.
	 *  Selection rule (advisor cards etc.) shared with the top bar via
	 *  lib/session-markdown. Returns false when offline or unreadable. */
	const exportSessionById = useCallback(
		async (sessionId: string, title: string): Promise<boolean> => {
			const client = sessionRpcFor(sessionId);
			if (!client) return false;
			try {
				const snap = (await client.request("session.snapshot", { sessionId })) as {
					entries?: readonly SessionEntry[];
				};
				const markdown = buildSessionMarkdown(title, snap.entries ?? [], {
					user: t("general.user"),
					assistant: t("general.assistant"),
					advisor: t("general.advisor"),
					ircMe: t("transcript.ircMe"),
				});
				const blob = new Blob([markdown], { type: "text/markdown" });
				const a = document.createElement("a");
				a.href = URL.createObjectURL(blob);
				a.download = `${markdownFileName(title)}.md`;
				a.click();
				URL.revokeObjectURL(a.href);
				return true;
			} catch {
				return false;
			}
		},
		[sessionRpcFor],
	);

	/** AI rename any session: the
	 *  daemon generates a title from the first user message. The title lands
	 *  in the tree/metadata locally before the list refresh, so the row and
	 *  its tab rename on the response instead of waiting for a poll; the
	 *  refresh then reconciles with the daemon. Callers toast the reason on
	 *  failure. The model pass runs past the 15s default RPC cap, so this
	 *  carries its own timeout. */
	const retitleSessionById = useCallback(
		async (sessionId: string): Promise<SessionRetitleResult> => {
			const client = sessionRpcFor(sessionId);
			if (!client) return { ok: false, reason: "offline" };
			let res: { ok?: boolean; title?: string; reason?: string } | null;
			try {
				res = (await client.request("session.retitle", { sessionId }, { timeoutMs: 120_000 })) as {
					ok?: boolean;
					title?: string;
					reason?: string;
				} | null;
			} catch (err) {
				return { ok: false, reason: retitleFailureReason(err) };
			}
			if (res?.ok !== true) {
				const reason = res?.reason;
				return {
					ok: false,
					reason: reason === "empty" || reason === "generation-failed" || reason === "offline" ? reason : "failed",
				};
			}
			const title = typeof res.title === "string" ? res.title.trim() : "";
			if (title) {
				setTree(prev => applyRetitledSessionLabel(prev, sessionId, title));
				setSessionMeta(prev => {
					const row = prev.get(sessionId);
					if (!row || row.title === title) return prev;
					const next = new Map(prev);
					next.set(sessionId, { ...row, title });
					return next;
				});
			}
			// Reconcile in the background: nesting/cwd/status may have moved too.
			void refreshOwningHost(client, sessionId);
			return { ok: true, title: title || undefined };
		},
		[sessionRpcFor, refreshOwningHost],
	);

	// Pet voice button state: forward the active dictation surface's live
	// snapshot (phase/error/starting) to the pet window so its mic button
	// renders the engine's real state instead of a locally guessed pulse.
	useEffect(() => {
		const electronAPI = (
			window as unknown as {
				electronAPI?: { petActivity?(payload: unknown): Promise<unknown> };
			}
		).electronAPI;
		if (!electronAPI?.petActivity) return;
		return subscribeDictationSnapshots(update => {
			void electronAPI.petActivity?.({
				dictation: { phase: update.phase, error: update.error, starting: update.starting },
			});
		});
	}, []);

	// ── Agent companion pet bridge (伙伴): forward the live session mood
	// and activity bubbles to the floating pet window over Electron IPC.
	// Pref changes (settings page dispatches omp-pet-changed) show/hide the
	// window; the pet window asks for a fresh snapshot when it appears. ──
	useEffect(() => {
		const electronAPI = (
			window as unknown as {
				electronAPI?: {
					petActivity?(payload: unknown): Promise<unknown>;
					setPetVisible?(visible: boolean): Promise<unknown>;
					onPetStateRequest?(cb: () => void): () => void;
					onPetOpenSession?(cb: (sessionId: string) => void): () => void;
					onTrayOpenSession?(cb: (sessionId: string) => void): () => void;
					onTrayNewSession?(cb: () => void): () => void;
					onTrayOpenSettings?(cb: () => void): () => void;
					onPetGetSessionContent?(cb: (sessionId: string) => void): () => void;
					petSessionContent?(payload: unknown): Promise<unknown>;
					onPetCommand?(
						cb: (cmd: {
							type: string;
							text?: string;
							sessionId?: string;
							requestId?: string;
							approved?: boolean;
							botId?: string | null;
							openInApp?: boolean;
							targets?: Array<{ kind: "window" | "region"; title?: string; width?: number; height?: number }>;
							images?: { type: "image"; data: string; mimeType: string }[];
							files?: { name: string; mimeType: string; path?: string; data?: string }[];
						}) => void,
					): () => void;
					computerGlow?(on: boolean): Promise<unknown>;
					glowTarget?(input: unknown): Promise<unknown>;
					focusMainWindow?(): Promise<unknown>;
				};
			}
		).electronAPI;
		if (!electronAPI?.petActivity) return;
		let lastMood: string | null = null;
		let lastPetState: string | null = null;
		let lastSignalKey: string | null = null;
		let lastStatePush = 0;
		// W480 — the capsule style and the bot associated with the companion
		// (the selected bot chat). The pet window is a separate file://
		// document, so both ride the same pet:activity push as theme/scale/pet.
		const currentPetBot = (): ReturnType<typeof companionBotFor> | null => {
			const id = selectedIdRef.current;
			if (!id) return null;
			const meta = sessionMetaRef.current.get(id);
			return companionBotFor(meta?.agentRole, botIdentitiesRef.current, botPhotosRef.current) ?? null;
		};
		const currentPetBots = (): CompanionBotIdentity[] => {
			const out: CompanionBotIdentity[] = [];
			for (const [id, ident] of botIdentitiesRef.current.entries()) {
				const photo = botPhotosRef.current[id];
				out.push({
					id,
					name: ident.name,
					...(ident.avatar ? { avatar: ident.avatar } : {}),
					...(ident.color ? { color: ident.color } : {}),
					...(photo ? { photoSrc: photo } : {}),
				});
			}
			return out;
		};
		const currentPetClickPoint = (): boolean => {
			try {
				return localStorage.getItem("musepi-gui-pet-click-point") !== "0";
			} catch {
				return true;
			}
		};
		const pushPetChrome = (): void => {
			const decor = companionDecor();
			void electronAPI.petActivity?.({
				capsuleStyle: companionCapsuleStyle(),
				bot: currentPetBot(),
				bots: currentPetBots(),
				petClickPointAndChat: currentPetClickPoint(),
				petBody: decor.body,
				petBead: decor.bead,
				petBeadSize: decor.beadSize,
			});
		};
		const textOf = (content: unknown): string =>
			typeof content === "string"
				? content
				: Array.isArray(content)
					? content.map(b => (b as { text?: string }).text ?? "").join("\n")
					: "";
		// Session cards for the bubbles window (kimi-work parity): every
		// working session gets a live-status card, every unread finished
		// session a completion/error card. This is the AUTHORITATIVE list —
		// background sessions' events never reach this window's stream, so
		// per-event bubble pushes alone could never notify for them; the
		// session.list poll + the unread derivation feed this instead.
		const buildSessionCards = (
			activeToolName: string | null = null,
			activeLastMessage: string | null = null,
			liveWorking: boolean | null = null,
			activeSnap: AgentSignalSource | null = null,
		): CompanionSessionCard[] => {
			const findLabel = (nodes: SessionListNode[], id: string): string | null => {
				for (const n of nodes) {
					if (n.entry.id === id) return n.entry.label ?? n.label ?? null;
					const hit = findLabel(n.children, id);
					if (hit) return hit;
				}
				return null;
			};
			const cards: CompanionSessionCard[] = [];
			const unread = unreadSessionsRef.current;
			const failedUnread = failedSessionsRef.current;
			const selected = selectedIdRef.current;
			// Only the selected session has the full store snapshot. Background
			// sessions carry session.list facts, so their state degrades to
			// working / celebrate / alerting instead of inventing tool detail.
			const activeState: CompanionState | null = activeSnap
				? companionStateFromSignals(agentSignalsFromSnapshot(activeSnap))
				: null;
			const selectedAsk = pendingAsksRef.current.some(
				ask => ask.sessionId === undefined || ask.sessionId === selected,
			);
			const activeAttention: "approval" | "question" | undefined =
				activeSnap && (activeSnap.approvals?.length ?? 0) > 0 ? "approval" : selectedAsk ? "question" : undefined;
			for (const [id, meta] of sessionMetaRef.current) {
				if (meta.subagent || meta.advisor) continue;
				const title = meta.title ?? findLabel(treeRef.current, id) ?? t("settings.petSessionUntitled");
				const bot = companionBotFor(meta.agentRole, botIdentitiesRef.current, botPhotosRef.current);
				// The selected session's store snapshot is fresher than the 5s
				// session.list poll: trust it so the card flips at turn end.
				const working = id === selected && liveWorking !== null ? liveWorking : meta.working;
				if (working) {
					const live = id === selected;
					const presence = meta.presence;
					const metaAttention: "approval" | "question" | undefined = presence?.pendingApprovals
						? "approval"
						: presence?.pendingQuestions
							? "question"
							: undefined;
					const attention = live ? (activeAttention ?? metaAttention) : metaAttention;
					const backgroundState: CompanionState = presence ? companionStateFromPresence(presence) : "working";
					const state: CompanionState =
						attention === "approval"
							? "notifying"
							: attention === "question"
								? "curious"
								: live && activeState
									? activeState
									: backgroundState;
					const activityKey = `${meta.updatedAt ?? ""}:${meta.messageCount ?? 0}`;
					// The pet speaks the same vocabulary as the transcript. `activeToolName`
					// is the raw wire name ("bash"), so passing it straight into the copy
					// produced "正在使用 bash…" — an English identifier and a verb that says
					// the tool is being used rather than that it is doing something. The
					// label resolver is the same one the tool card uses, so a renamed or
					// newly added tool reads correctly here without a second table.
					const toolLabel = (raw: string | null): string | null =>
						raw === null ? null : toolCallTitle(raw, resolveToolRenderer(raw));
					const workingTool = toolLabel(live && activeToolName ? activeToolName : (presence?.activeTool ?? null));
					cards.push({
						sessionId: id,
						activityKey,
						title,
						...(bot ? { bot } : {}),
						phase: "working",
						statusText: attention
							? attention === "approval"
								? t("settings.petSessionWaitingApproval")
								: t("settings.petSessionNeedsInput")
							: workingTool
								? t("settings.petSessionUsingTool", { tool: workingTool })
								: t("settings.petSessionWorking"),
						replyPreview: null,
						mood: attention ? "waiting" : companionMoodOfState(state),
						companionState: state,
						attention,
					});
				} else if (unread.has(id)) {
					// The failure card keys off the host read state: a failed
					// completed turn that is still unread. A read failure (or a
					// non-failed completion) is a normal "done" card / no card.
					const failedCard = failedUnread.has(id);
					const state: CompanionState = failedCard ? "alerting" : "celebrate";
					cards.push({
						sessionId: id,
						activityKey: `${meta.updatedAt ?? ""}:${meta.messageCount ?? 0}`,
						title,
						...(bot ? { bot } : {}),
						phase: failedCard ? "error" : "done",
						statusText: failedCard ? t("settings.petSessionError") : t("settings.petSessionDone"),
						replyPreview: id === selected ? activeLastMessage : null,
						mood: companionMoodOfState(state),
						companionState: state,
					});
				}
			}
			// Working first (they want attention), then newest update.
			cards.sort((a, b) => {
				const aw = a.phase === "working" ? 0 : 1;
				const bw = b.phase === "working" ? 0 : 1;
				if (aw !== bw) return aw - bw;
				const am = sessionMetaRef.current.get(a.sessionId)?.updatedAt ?? "";
				const bm = sessionMetaRef.current.get(b.sessionId)?.updatedAt ?? "";
				return bm.localeCompare(am);
			});
			return cards.slice(0, 6);
		};
		const pushState = (force = false): void => {
			if (!companionEnabled() || !companionPlacementShowsDesktop(effectiveCompanionPlacement())) return;
			const snap = store?.getSnapshot();
			if (!snap) return;
			const now = Date.now();
			if (!force && now - lastStatePush < 1_000) return;
			lastStatePush = now;
			const selectedAsks = pendingAsksRef.current.filter(
				ask => ask.sessionId === undefined || ask.sessionId === selectedIdRef.current,
			).length;
			const liveSignals = agentSignalsFromSnapshot(snap, {
				now,
				unread: unreadSessionsRef.current.size,
				questions: selectedAsks,
			});
			// Latest active tool + last assistant text (≤80 chars) — the
			// pet panel's "what is the agent doing" summary.
			const tools = [...snap.activeTools.values()];
			const toolName = tools.length > 0 ? tools[tools.length - 1].toolName : null;
			let lastMessage: string | null = null;
			for (let i = snap.entries.length - 1; i >= 0; i--) {
				const e = snap.entries[i];
				if (e.type === "message" && e.message?.role === "assistant") {
					const body = textOf(e.message.content).trim();
					if (body) {
						lastMessage = body.length > 80 ? `${body.slice(0, 80)}…` : body;
						break;
					}
				}
			}
			void electronAPI.petActivity?.({
				state: {
					working: snap.working,
					streaming: snap.streaming,
					toolName,
					lastMessage,
					sessionTitle: activeLabelRef.current,
				},
				sessions: buildSessionCards(toolName, lastMessage, snap.working, snap),
				agentSignals: liveSignals,
				// The pet window cannot read this window's localStorage —
				// carry the locale so its panel strings match the UI, and the
				// resolved scheme so its chrome follows light/dark.
				locale: getLocaleSnapshot(),
				theme: document.documentElement.dataset.theme === "light" ? "light" : "dark",
				accent: resolvedAccent(document.documentElement) ?? undefined,
				motion: readMotionPreference(),
				connection: statusRef.current,
				capsuleStyle: companionCapsuleStyle(),
				bot: currentPetBot(),
				bots: currentPetBots(),
				petClickPointAndChat: currentPetClickPoint(),
			});
		};
		petPushRef.current = () => {
			pushState(true);
			pushPetChrome();
		};
		const pushMood = (): void => {
			if (!companionEnabled() || !companionPlacementShowsDesktop(effectiveCompanionPlacement())) return;
			const snap = store?.getSnapshot();
			if (!snap) return;
			const cards = buildSessionCards(null, null, snap.working, snap);
			const selectedAsks = pendingAsksRef.current.filter(
				ask => ask.sessionId === undefined || ask.sessionId === selectedIdRef.current,
			).length;
			const signals = agentSignalsFromSnapshot(snap, {
				now: Date.now(),
				unread: unreadSessionsRef.current.size,
				questions: selectedAsks,
			});
			const activeState = companionStateFromSignals(signals);
			const mood = aggregateCompanionMood(cards, companionMoodOfState(activeState));
			const state = aggregateCompanionState(cards, activeState);
			const signalKey = `${signals.phase ?? ""}:${signals.activity ?? ""}:${signals.approvals ?? 0}:${signals.questions ?? 0}:${signals.streaming === true}:${signals.working === true}`;
			if (mood !== lastMood || state !== lastPetState || signalKey !== lastSignalKey) {
				lastMood = mood;
				lastPetState = state;
				lastSignalKey = signalKey;
				void electronAPI.petActivity?.({ mood, companionState: state, agentSignals: signals });
			}
		};
		let unsub: (() => void) | null = null;
		// Computer-use glow latch — the subscribe callback runs on every
		// snapshot; only push the IPC when the computer tool's running
		// state actually flips (the activeTools map changes per tool frame).
		let glowOn = false;
		// computer.glow setting (default on) — cached here; the settings
		// page dispatches "musepi-glow-setting" after toggling to force a
		// re-read on the next snapshot.
		let glowEnabled = true;
		let glowFetched = false;
		// Last computer input event forwarded to the glow overlay (the
		// subscribe callback fires on every snapshot; dedupe by content).
		let lastGlowInput: string | null = null;
		const onGlowSetting = (): void => {
			glowFetched = false;
		};
		window.addEventListener("musepi-glow-setting", onGlowSetting);
		let wasBusy = Boolean(store?.getSnapshot()?.working || store?.getSnapshot()?.streaming);
		const attach = (): void => {
			unsub?.();
			wasBusy = Boolean(store?.getSnapshot()?.working || store?.getSnapshot()?.streaming);
			if (store) {
				unsub = store.subscribe(() => {
					pushMood();
					pushState();
					const snap = store?.getSnapshot();
					syncAgentAuraFromSnapshot(snap);
					const nowBusy = Boolean(snap?.working || snap?.streaming);
					if (wasBusy && !nowBusy && snap) {
						const nextState = companionStateFromSignals(
							agentSignalsFromSnapshot(snap, { unread: unreadSessionsRef.current.size }),
						);
						if (companionMoodOfState(nextState) !== "error") {
							dispatchPetInteraction("complete");
							triggerSensoryFeedback("complete");
						}
					}
					wasBusy = nowBusy;
					const tools = [...(snap?.activeTools?.values() ?? [])];
					// Only real input lights the overlay: a read-only run (windows,
					// screenshots, AX reads) emits no inputEvents and stays quiet.
					const hasComputer = hasComputerGlowActivity(tools);
					// Fetch the glow setting once the rpc is up; keep the
					// latch from showing the overlay when it's disabled.
					if (!glowFetched) {
						const r = rpcRef.current;
						if (r) {
							glowFetched = true;
							void r
								.request<Record<string, unknown>>("settings.get", {
									keys: ["computer.glow", "computer.blockAnimations"],
								})
								.then(v => {
									// computer.glow is the master switch; the plugin's
									// blockAnimations preference vetoes it per-plugin.
									glowEnabled = v?.["computer.glow"] !== false && v?.["computer.blockAnimations"] !== true;
								})
								.catch(() => {});
						}
					}
					if (glowEnabled && hasComputer !== glowOn) {
						glowOn = hasComputer;
						void electronAPI.computerGlow?.(hasComputer);
					} else if (!glowEnabled && glowOn) {
						glowOn = false;
						void electronAPI.computerGlow?.(false);
					}
					// Computer input events arrive as tool updates carrying
					// only details.inputEvents — forward each new one to the
					// glow overlay so it highlights the operation target.
					const latest = tools.findLast(t => t.toolName === "computer")?.partialResult as
						{ details?: { inputEvents?: unknown[] } } | undefined;
					const input = latest?.details?.inputEvents?.[0];
					if (input) {
						const key = JSON.stringify(input);
						if (key !== lastGlowInput) {
							lastGlowInput = key;
							void electronAPI.glowTarget?.(input);
						}
					}
				});
			}
		};
		attach();
		const onBubble = (e: Event): void => {
			if (!companionEnabled() || !companionPlacementShowsDesktop(effectiveCompanionPlacement())) return;
			const detail = (
				e as CustomEvent<{
					kind: CompanionBubbleKind;
					text: string;
					requestId?: string;
					sessionId?: string;
				}>
			).detail;
			// The bubble names the bot whose session it belongs to (when the
			// event carries a sessionId and that session is a bot chat): the
			// bubbles window draws its face + tinted name alongside the text.
			const bubbleBot = companionBotFor(
				detail.sessionId ? sessionMetaRef.current.get(detail.sessionId)?.agentRole : undefined,
				botIdentitiesRef.current,
				botPhotosRef.current,
			);
			// The bubble is a delivery surface only: the daemon already recorded the
			// completed turn in the host read state, so the unread badge and the
			// sidebar marker come from `session.list` — a window that missed the
			// event (or the phone) sees the same thing on its next read.
			void electronAPI.petActivity?.({
				bubble: {
					kind: detail.kind,
					text: detail.text,
					requestId: detail.requestId,
					// Carry the session so the bubble click can open it
					// directly (and the bubble window can dismiss it as read).
					sessionId: detail.sessionId,
					...(bubbleBot ? { bot: bubbleBot } : {}),
				},
				unreadCount: unreadSessionsRef.current.size,
			});
			// Question bubbles carry the approval requestId — surface the
			// approval card in the pet panel too.
			if (detail.kind === "question" && detail.requestId) {
				void electronAPI.petActivity?.({
					approval: {
						requestId: detail.requestId,
						tool: detail.text,
						...(bubbleBot ? { bot: bubbleBot } : {}),
					},
				});
			}
		};
		const onPetChanged = (): void => {
			const want = companionEnabled() && companionPlacementShowsDesktop(effectiveCompanionPlacement());
			void electronAPI.setPetVisible?.(want);
			if (!want) {
				lastMood = null;
				lastPetState = null;
			} else {
				pushMood();
				pushState(true);
				// Size slider changes live in the pet window too (the pet
				// window cannot hear localStorage writes from this window).
				void electronAPI.petActivity?.({ scale: companionScale() });
				// Nor the petdex registry — push the active pet descriptor
				// (builtin id or full package) so imported theme packages
				// render in the floating pet (2026-09-21 regression fix).
				void electronAPI.petActivity?.({ pet: activeCompanionArt() });
			}
			// Desktop capsular style + associated bot (W480) follow the same
			// preference-change broadcast as visibility.
			pushPetChrome();
		};
		// Recent-session list for the pet panel: derive from the tree (top 6
		// by timestamp) and push on tree change + a light 15s poll. The poll
		// only runs while the pet is enabled AND in desktop mode — an
		// always-on 15s interval would wake the renderer even on machines
		// that never enable the pet.
		const pushRecent = (): void => {
			if (!companionEnabled() || !companionPlacementShowsDesktop(effectiveCompanionPlacement())) return;
			const walk = (nodes: SessionListNode[]): { id: string; label: string; timestamp: number }[] => {
				const rows: { id: string; label: string; timestamp: number }[] = [];
				for (const n of nodes) {
					const meta = sessionMetaRef.current.get(n.entry.id);
					if (!meta?.subagent && !meta?.advisor) {
						rows.push({
							id: n.entry.id,
							label: n.entry.label ?? n.label ?? "",
							timestamp: new Date(n.entry.timestamp).getTime(),
						});
					}
					rows.push(...walk(n.children));
				}
				return rows;
			};
			const rows = walk(treeRef.current)
				.sort((a, b) => b.timestamp - a.timestamp)
				.slice(0, 6);
			const snap = storeRef.current?.getSnapshot();
			void electronAPI.petActivity?.({
				recentSessions: rows,
				unreadCount: unreadSessionsRef.current.size,
				sessions: buildSessionCards(null, null, snap?.working ?? null, snap),
				capsuleStyle: companionCapsuleStyle(),
				bot: currentPetBot(),
				bots: currentPetBots(),
				petClickPointAndChat: currentPetClickPoint(),
			});
		};
		let recentTimer: ReturnType<typeof setInterval> | null = null;
		const syncRecentPoll = (): void => {
			const want = companionEnabled() && companionPlacementShowsDesktop(effectiveCompanionPlacement());
			if (want && recentTimer === null) {
				pushRecent();
				recentTimer = setInterval(pushRecent, 15_000);
			} else if (!want && recentTimer !== null) {
				clearInterval(recentTimer);
				recentTimer = null;
			}
		};
		syncRecentPoll();
		// Pet panel "recent session" click → open it here.
		const unsubPetOpen = electronAPI.onPetOpenSession?.(sessionId => {
			if (typeof sessionId !== "string") return;
			void openSessionRef.current(sessionId);
		});
		// Menu-bar tray: session row → open it; the
		// "New Session" item → create one (same path as the welcome button).
		const unsubTrayOpen = electronAPI.onTrayOpenSession?.(sessionId => {
			if (typeof sessionId !== "string") return;
			void openSessionRef.current(sessionId);
		});
		const unsubTrayNew = electronAPI.onTrayNewSession?.(() => {
			void createSession();
		});
		// Menu-bar tray "Settings…" → the settings view (default section).
		const unsubTraySettings = electronAPI.onTrayOpenSettings?.(() => {
			openSettings();
		});
		window.addEventListener(PET_ACTIVITY_EVENT, onBubble);
		window.addEventListener(PET_CHANGED_EVENT, onPetChanged);
		// DEFAULT-role model changed via the selector's "set as DEFAULT"
		// target or the settings role tab: refresh the welcome preselect (a
		// boot-time snapshot would otherwise keep showing the OLD default on
		// the next new task). The in-chat selector shows each session's OWN
		// model, never the global default.
		const onDefaultModelChanged = (e: Event): void => {
			const ref = (e as CustomEvent<string>).detail;
			if (ref) setDefaultModelId(ref);
		};
		window.addEventListener("musepi-gui-default-model-changed", onDefaultModelChanged);
		const onDefaultModeChanged = (e: Event): void => {
			const ref = (e as CustomEvent<string | null>).detail;
			if (ref !== undefined) setWelcomeModeId(ref);
		};
		window.addEventListener("musepi-gui-default-mode-changed", onDefaultModeChanged);
		const unsubReq = electronAPI.onPetStateRequest?.(() => {
			lastMood = null; // force a resend
			lastPetState = null;
			lastSignalKey = null;
			lastStatePush = 0;
			pushMood();
			pushState(true);
			void electronAPI.petActivity?.({
				accent: resolvedAccent(document.documentElement) ?? undefined,
				motion: readMotionPreference(),
				connection: statusRef.current,
			});
			// The pet window (re)loaded — its localStorage carries no petdex
			// state: re-push the active pet descriptor alongside the rest.
			void electronAPI.petActivity?.({ pet: activeCompanionArt() });
			pushPetChrome();
		});
		// Pet-panel commands: quick reply → the active session (same
		// steer/followUp semantics as the composer); with no active session
		// the reply creates one, exactly like the welcome composer's first
		// message. Approval decision → tool.approve/tool.deny.
		const unsubCmd = electronAPI.onPetCommand?.(cmd => {
			if (cmd.type === "reply" && typeof cmd.text === "string" && cmd.text.trim()) {
				const text = cmd.text;
				if (storeRef.current) {
					void sendPrompt(text, undefined, cmd.sessionId ?? selectedIdRef.current ?? undefined);
				} else {
					void createSession().then(id => {
						if (id) void sendPrompt(text, undefined, id);
					});
				}
			} else if (cmd.type === "approve" && cmd.requestId) {
				void decideApproval(cmd.requestId, cmd.approved === true);
			} else if (cmd.type === "ask-answer" && cmd.requestId) {
				const ask = pendingAsksRef.current.find(item => item.requestId === cmd.requestId);
				const sessionId = ask?.sessionId ?? selectedIdRef.current;
				const client = sessionId ? sessionRpcFor(sessionId) : rpcRef.current;
				removePendingAsk(cmd.requestId);
				if (client && sessionId) {
					void client
						.request("session.askAnswer", {
							sessionId,
							requestId: cmd.requestId,
							answer: typeof cmd.text === "string" ? cmd.text : null,
						})
						.catch(() => {});
				}
				void electronAPI.petActivity?.({ dismissAsk: cmd.requestId });
			} else if (cmd.type === "mini-chat") {
				const id = selectedIdRef.current;
				if (id) {
					void openMiniChat(id).then(ok => {
						if (!ok) void openSession(id);
					});
				} else {
					void openMiniChat();
				}
			} else if (cmd.type === "new-chat") {
				// Pet quick bar: start a fresh chat. The window is already
				// focused (the main process focuses it), so this lands the
				// composer in front of the user ready to type.
				void createSession();
			} else if (cmd.type === "new-chat-send" && typeof cmd.text === "string" && cmd.text.trim()) {
				// The quick bar's composer: a NEW conversation carrying this
				// text (and any images it picked). It must not reuse the open
				// session the way a bubble reply does, so the session is
				// created first and the prompt goes into it.
				const text = cmd.text;
				const images = (cmd.images ?? []).filter(
					image =>
						image &&
						typeof image.data === "string" &&
						image.data.length > 0 &&
						typeof image.mimeType === "string" &&
						image.mimeType.startsWith("image/"),
				);
				const files = (cmd.files ?? []).slice(0, 4);
				const client = rpcRef.current;
				if (files.length > 0 && !client) return;
				// Non-image files travel as attachment references: the daemon
				// owns the bytes (attachment.putFile for a same-machine path,
				// attachment.put for an inlined Blob) and the prompt carries the
				// same [Attachment] lines the main composer emits.
				void (async () => {
					const refs: string[] = [];
					for (const file of files) {
						try {
							const result = file.path
								? await client!.request<{ url?: string; error?: string }>("attachment.putFile", {
										path: file.path,
										name: file.name,
										mimeType: file.mimeType,
									})
								: await client!.request<{ url?: string; error?: string }>("attachment.put", {
										name: file.name,
										mimeType: file.mimeType,
										content: file.data ?? "",
									});
							const url = result && !result.error ? result.url : undefined;
							if (url) refs.push(`[Attachment] ${url} (${file.name})`);
							else throw new Error(result?.error ?? "attachment upload failed");
						} catch {
							pushActionToast({
								kind: "warning",
								message: t("settings.petQuickbarFileUploadFailed"),
								dedupeKey: "pet:file-upload",
							});
							return;
						}
					}
					const prompt = refs.length > 0 ? `${text}\n\n${refs.join("\n")}` : text;
					void createSession().then(id => {
						if (id) void sendPrompt(prompt, images.length > 0 ? images : undefined, id);
					});
				})();
			} else if (cmd.type === "point-send") {
				const rawText = typeof cmd.text === "string" ? cmd.text.trim() : "";
				const images = (Array.isArray(cmd.images) ? cmd.images : []).filter(
					(image: { data?: unknown; mimeType?: unknown }) =>
						image &&
						typeof image.data === "string" &&
						image.data.length > 0 &&
						typeof image.mimeType === "string" &&
						image.mimeType.startsWith("image/"),
				);
				const targets = (Array.isArray(cmd.targets) ? cmd.targets : []).filter(
					(target: { kind?: unknown }) => target && (target.kind === "window" || target.kind === "region"),
				);
				const targetHeader = targets
					.map((target: { kind: "window" | "region"; title?: string }) =>
						target.kind === "window"
							? `[${t("settings.pointChatTargetWindow")}: ${target.title || ""}]`
							: `[${t("settings.pointChatTargetRegion")}: ${target.title || ""}]`,
					)
					.join("\n");
				const prompt = [targetHeader, rawText].filter(Boolean).join("\n\n");
				if (!prompt && images.length === 0) return;
				const botId = typeof cmd.botId === "string" && cmd.botId ? cmd.botId : null;
				const client = rpcRef.current;
				void (async () => {
					if (botId && client) {
						try {
							const opened = await client.request<{ sessionId?: string }>("bot.open", { id: botId });
							if (opened?.sessionId) {
								await sendPrompt(prompt, images.length > 0 ? images : undefined, opened.sessionId);
								return;
							}
						} catch {
							// Fall through to a new session if bot.open fails.
						}
					}
					const id = await createSession();
					if (id) await sendPrompt(prompt, images.length > 0 ? images : undefined, id);
				})();
			} else if (cmd.type === "dictate") {
				// Pet quick bar mic. The composer owns the dictation lifecycle
				// and its first-use download gate, so the request goes through
				// the surface registry's single active surface instead of
				// duplicating the flow here. No surface mounted (the main
				// window is on a page without a composer): report the failure
				// to the pet instead of letting its button fake-acknowledge.
				const dispatch = dispatchDictateToggle();
				if (!dispatch.dispatched) {
					void electronAPI?.petActivity?.({
						dictation: { phase: "idle", error: DICTATE_NO_SURFACE_ERROR, starting: false },
					});
				} else if (dispatch.focusMain) {
					// Only a click that starts dictation raises the main window
					// (the user watches the transcript land); stop/cancel clicks
					// and repeat clicks during first-use setup stay put. The
					// decision rides the registry dispatch above — main.cjs no
					// longer focuses on every dictate command.
					void electronAPI?.focusMainWindow?.();
				}
			} else if (cmd.type === "hide-pet") {
				// Capsule X (W480): hide the desktop pet and persist the master
				// switch off so a later preference change cannot pop it back.
				try {
					localStorage.setItem("musepi-gui-pet", "0");
				} catch {
					// storage unavailable
				}
				dispatchPetChanged();
			} else if (cmd.type === "mark-read" && typeof cmd.sessionId === "string") {
				// Pet bubble ✓: the user acknowledged that notification — clear
				// the host's unread record so no poll or other client resurrects
				// it. New activity on the session marks it unread again.
				const id = cmd.sessionId;
				void rpcRef.current?.request("sessionStatus.mark", { sessionId: id, read: true }).catch(() => {});
				setUnreadSessions(prev => {
					if (!prev.has(id)) return prev;
					const next = new Set(prev);
					next.delete(id);
					return next;
				});
				setFailedSessions(prev => {
					if (!prev.has(id)) return prev;
					const next = new Set(prev);
					next.delete(id);
					return next;
				});
			} else if (cmd.type === "mark-all-read") {
				// Pet badge click: clear every unread session (badge + the
				// pet's completion/error bubbles in one action).
				markAllRead();
			} else if (cmd.type === "stop-session" && typeof cmd.sessionId === "string") {
				// Pet bubble ■: abort a background working session (same RPC
				// as the composer stop, without the active-session sfx/error
				// chrome — the bubble card flips to 完成 on the next poll).
				const id = cmd.sessionId;
				const client = rpcRef.current;
				if (client) {
					void client.request("session.abort", { sessionId: id }).catch(() => {
						// best-effort — the card stays working until the poll
						// reflects the aborted state
					});
				}
			}
		});
		// Pet panel "recent session" click → return that session's transcript
		// (text-only) so the panel can show it in place. Data comes from the
		// same session.subscribe/resume snapshot the ChatView uses; the main
		// window itself does NOT switch sessions for this.
		const unsubGetContent = electronAPI.onPetGetSessionContent?.(sessionId => {
			if (typeof sessionId !== "string") return;
			void (async () => {
				const client = rpcRef.current;
				if (!client) return;
				// Read-only snapshot — MUST NOT session.subscribe: that would
				// attach this connection's live stream to an extra session,
				// which (with single-store routing) bleeds its events into the
				// currently displayed session (cross-session 窜台).
				let initial: { entries: unknown[] } | null = null;
				try {
					initial = await client.request<{ entries: unknown[] }>("session.snapshot", { sessionId });
				} catch {
					return;
				}
				const messages: Array<{ role: string; text: string }> = [];
				for (const e of initial?.entries ?? []) {
					const entry = e as {
						type?: string;
						message?: { role?: string; content?: unknown };
					};
					if (entry.type !== "message" || !entry.message) continue;
					const role = entry.message.role;
					if (role !== "user" && role !== "assistant") continue;
					const text = textOf(entry.message.content).trim();
					if (text)
						messages.push({
							role,
							text: text.length > 600 ? `${text.slice(0, 600)}…` : text,
						});
				}
				void electronAPI.petSessionContent?.({
					sessionId,
					messages: messages.slice(-60),
					loaded: true,
				});
			})();
		});
		onPetChanged(); // initial visibility sync
		return () => {
			petPushRef.current = null;
			unsub?.();
			unsubReq?.();
			unsubCmd?.();
			unsubGetContent?.();
			unsubPetOpen?.();
			unsubTrayOpen?.();
			unsubTrayNew?.();
			unsubTraySettings?.();
			if (recentTimer !== null) clearInterval(recentTimer);
			window.removeEventListener(PET_ACTIVITY_EVENT, onBubble);
			window.removeEventListener(PET_CHANGED_EVENT, onPetChanged);
			window.removeEventListener("musepi-gui-default-model-changed", onDefaultModelChanged);
			window.removeEventListener("musepi-gui-default-mode-changed", onDefaultModeChanged);
			window.removeEventListener("musepi-glow-setting", onGlowSetting);
		};
	}, [store, sendPrompt, decideApproval, createSession, markAllRead]);

	// ── Window shortcuts (settings → 快捷键 reference). ──────────────────
	useEffect(() => {
		const onKey = (e: KeyboardEvent): void => {
			if (!e.metaKey && !e.ctrlKey) {
				if (e.key === "Escape") {
					// Escape leaves focus mode first.
					if (focusMode) {
						setFocusMode(false);
						return;
					}
					// Bare Escape interrupts the running turn (TUI parity) —
					// but only when nothing else owns the key: a surface that
					// closed on Escape claimed it (defaultPrevented), and an
					// open dialog/menu or a non-composer field owns it
					// outright. Without this, a stray Escape (dismissing a
					// menu, a held key, a field's own Escape) aborts the turn
					// and the transcript records "Interrupted by user" for a
					// keypress the user aimed elsewhere.
					if (escapeStopsTurn(e, storeRef.current?.getSnapshot().working === true)) {
						void stop();
					}
				}
				return;
			}
			const mod = e.metaKey || e.ctrlKey;
			const k = e.key.toLowerCase();
			// Every binding below resolves through the shortcut registry
			// (设置 → 快捷键 is editable; capture UI), so a
			// user rebind takes effect here without touching this chain.
			if (mod && eventMatches(e, "ask")) {
				// Selection→ask: pop the ask popover for the
				// current non-composer selection (interpret/explain it in a
				// throwaway turn, never touching the transcript).
				e.preventDefault();
				const text = captureSelectionText();
				if (text) {
					const sel = window.getSelection();
					const rect = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).getBoundingClientRect() : null;
					window.dispatchEvent(
						new CustomEvent("musepi-gui-ask", {
							detail: {
								text,
								x: rect ? rect.left + rect.width / 2 : window.innerWidth / 2,
								y: rect ? rect.top : window.innerHeight / 2,
							},
						}),
					);
				}
			} else if (mod && eventMatches(e, "quote")) {
				// Cursor-style Cmd+L: quote the current
				// selection into the composer — the SAME quote-card style
				// as the toolbar 引用 button (append-only, stacked cards).
				// With no selection, focus the composer instead.
				e.preventDefault();
				const selection = captureSelectionContext();
				if (selection) {
					const displayContext = selection.file
						? createFileQuoteContext({ ...selection.file, quote: selection.text })
						: createChatQuoteContext({ quote: selection.text });
					window.dispatchEvent(
						new CustomEvent("musepi-gui-quote-append", { detail: { text: selection.text, displayContext } }),
					);
				} else {
					const chatHost = document.querySelector<HTMLElement>('[data-chat-input="true"]');
					(
						chatHost?.querySelector<HTMLElement>(".cm-content") ??
						chatHost?.querySelector<HTMLTextAreaElement>("textarea")
					)?.focus();
				}
			} else if (mod && eventMatches(e, "search")) {
				e.preventDefault();
				setPaletteOpen(v => !v);
			} else if (mod && eventMatches(e, "find-in-chat")) {
				// ⌘F: find within the open conversation. The bar
				// itself owns Escape/Enter/Enter-next, so only the open is
				// dispatched here — a second press while open re-seeds it.
				e.preventDefault();
				window.dispatchEvent(new CustomEvent("musepi-gui-find-in-chat"));
			} else if (mod && eventMatches(e, "open-folder")) {
				e.preventDefault();
				addProject();
			} else if (mod && eventMatches(e, "toggle-sidebar")) {
				e.preventDefault();
				toggleSidebar();
			} else if (mod && eventMatches(e, "toggle-terminal")) {
				e.preventDefault();
				toggleTerminalDock();
			} else if (mod && eventMatches(e, "new-task")) {
				e.preventDefault();
				startNewTask();
			} else if (mod && tabsEnabledRef.current && eventMatches(e, "tab-next")) {
				// 会话标签页 → 右邻（环绕）；开关关闭时不拦截。
				e.preventDefault();
				const next = adjacentTabId(tabIdsRef.current, selectedIdRef.current, 1, id =>
					sessionMetaRef.current.has(id),
				);
				if (next) void openSessionRef.current(next);
			} else if (mod && tabsEnabledRef.current && eventMatches(e, "tab-prev")) {
				e.preventDefault();
				const prevId = adjacentTabId(tabIdsRef.current, selectedIdRef.current, -1, id =>
					sessionMetaRef.current.has(id),
				);
				if (prevId) void openSessionRef.current(prevId);
			} else if (mod && eventMatches(e, "settings")) {
				e.preventDefault();
				openSettings();
			} else if (mod && eventMatches(e, "capture-screen")) {
				// ⇧⌘S: hand the composer the screen-capture
				// flow (annotate board opens on the shot; the chip rides the
				// next send).
				e.preventDefault();
				window.dispatchEvent(new CustomEvent("musepi-gui-capture-screen"));
			} else if (mod && eventMatches(e, "focus-mode")) {
				// ⌘⇧E: focus mode (composer fills the surface).
				e.preventDefault();
				withViewTransition(() => setFocusMode(v => !v), { surfaceOnly: true, extraClass: "gui-vt-focus" });
			} else if (mod && eventMatches(e, "toggle-panel")) {
				e.preventDefault();
				toggleRightPanel();
			} else if (mod && eventMatches(e, "panel-surfaces")) {
				// ⌘1..8: jump to the nth surface in rail order (design-doc
				// 遗留项) — digits match the rail's visual order, selecting
				// while collapsed expands the panel.
				e.preventDefault();
				const order = readSurfaceOrder(storeRef.current?.cwd || undefined).filter(id => surfaceById(id));
				const hidden = new Set(readHiddenSurfaces());
				const id = order.filter(surface => !hidden.has(surface))[Number(k) - 1];
				if (id) {
					if (rightCollapsedRef.current || rightTargetCollapsedRef.current) morphRightCollapsed(false);
					setPanelSelect({ id, nonce: ++panelSelectNonce.current });
				}
			} else if (mod && eventMatches(e, "scroll-transcript")) {
				// settings → 快捷键 reference: jump the transcript to the
				// latest message (smooth, like most chat apps).
				e.preventDefault();
				const scroller = document.querySelector<HTMLElement>(".gui-chat-surface .gui-transcript");
				if (scroller) scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [startNewTask, stop, focusMode, toggleTerminalDock]);

	// The rail's unread dot reads the same store the bell does. Subscribed
	// HERE, above the boot / connection / mini early returns: a hook after
	// one of those branches would fire only on the second render and trip
	// React's "more hooks than during the previous render".
	useSyncExternalStore(subscribeNotificationHistory, listNotificationHistory);

	/** Getting-started panel actions arrive over the window-event seam: the
	 *  Cordis plugin panel owns no host callbacks, so it asks here and the
	 *  shell opens the REAL entry point per step. The panel marks a row done
	 *  only when this handler answers with the ARRIVED event — dispatched
	 *  solely after the open actually happened (an unavailable capability
	 *  center answers with a toast instead, and no arrival). Factual steps
	 *  (provider / firstChat / voice / task) never complete on arrival:
	 *  only their seeds below count them. The capsule
	 *  summary (done/total/streak) and the rail-entry hide flag mirror from
	 *  the panel's changed event (and cross-tab storage writes); while
	 *  dismissed the capsule is not mounted at all (a legacy card dismissal
	 *  reads the same way), and Settings → 开始使用 opens it again. The same
	 *  effect owns the factual seeds (provider-ready, cached dictation
	 *  model) so the capsule count is right before the panel is ever
	 *  opened; the first-chat seed rides the session poll below. Declared
	 *  here, above the boot / connection / mini early returns, for the same
	 *  reason as the unread subscription directly above. */
	const summarizeGettingStarted = (current: GettingStartedState) => ({
		done: GETTING_STARTED_STEPS.length - pendingGettingStartedCount(current),
		total: GETTING_STARTED_STEPS.length,
		streakCurrent: completionStreak(current.doneAt).current,
		dismissed: current.dismissed,
	});
	const [gettingStartedSummary, setGettingStartedSummary] = useState(() =>
		summarizeGettingStarted(readGettingStarted()),
	);
	const [gettingStartedOpen, setGettingStartedOpen] = useState(false);
	// selectContributedDestination is defined below; the Bot step reaches the
	// latest one through this ref (the viewSwapRef pattern above).
	const selectContributedRef = useRef((_id: string): void => {});
	// Window navigation history (header back/forward arrows): places are rail
	// destinations and the settings shell — never session switches, which are
	// content inside `home` (see lib/nav-history.ts). The current place is
	// DERIVED from the same flags every surface predicate reads, and user
	// navigations push themselves via the effect below, so every entrance
	// (rail click, ⌘,, palette jump, settings back) lands in the stack
	// without each call site remembering to record it. Arrow-driven moves
	// set navApplyTargetRef first; the effect recognises its own landing
	// place and does not push it a second time. The 150ms view-swap timers
	// flip the derived place exactly once per move, which is what makes the
	// recognition reliable. (Declared here, above the early return, with
	// the other hooks — the destination decorations below are plain consts
	// and may sit after it.)
	const currentNavPlaceNow: NavPlace =
		settingsOpen || leavingSettings
			? "settings"
			: contributedDestinationId
				? `ext:${contributedDestinationId}`
				: boardOpen
					? "board"
					: scheduledOpen
						? "scheduled"
						: capabilityOpen
							? "capability"
							: prBoardOpen
								? "prboard"
								: artifactsOpen
									? "artifacts"
									: notificationsOpen
										? "notifications"
										: "home";
	const [navHistory, setNavHistory] = useState(() => createNavHistory("home"));
	const navApplyTargetRef = useRef<NavPlace | null>(null);
	const lastNavPlaceRef = useRef<NavPlace>(currentNavPlaceNow);
	useEffect(() => {
		const place = currentNavPlaceNow;
		if (place === lastNavPlaceRef.current) return;
		lastNavPlaceRef.current = place;
		const target = navApplyTargetRef.current;
		if (target !== null) {
			navApplyTargetRef.current = null;
			if (place === target) return;
			// The user navigated again mid-apply (or the target vanished, e.g.
			// the capability gate closed): record wherever they landed.
		}
		setNavHistory(history => pushNavPlace(history, place));
	}, [currentNavPlaceNow]);
	const applyNavPlace = (place: NavPlace): void => {
		navApplyTargetRef.current = place;
		if (place === "settings") {
			openSettings();
			return;
		}
		if (place.startsWith("ext:")) {
			selectContributedRef.current(place.slice("ext:".length));
			return;
		}
		if (place === "home") {
			closeSettings();
			viewSwapRef.current("chat");
			setContributedDestinationId(null);
			revealSidePanel();
			return;
		}
		if (place === "scheduled" || place === "capability") revealSidePanel();
		viewSwapRef.current(place as "board" | "scheduled" | "capability" | "prboard" | "artifacts" | "notifications");
	};
	// Plain render-scope arrows, like the destination decorations below:
	// they close over this render's history, which is exactly the stack the
	// click acts on.
	const goNavBack = (): void => {
		const { history, place } = goBackInHistory(navHistory);
		if (!place) return;
		setNavHistory(history);
		applyNavPlace(place);
	};
	const goNavForward = (): void => {
		const { history, place } = goForwardInHistory(navHistory);
		if (!place) return;
		setNavHistory(history);
		applyNavPlace(place);
	};
	useEffect(() => {
		const refreshGettingStarted = (): void => {
			const current = readGettingStarted();
			setGettingStartedSummary(summarizeGettingStarted(current));
			if (current.dismissed) setGettingStartedOpen(false);
		};
		// Host-owned factual seeds (the panel itself probes nothing): a
		// connected model and a cached dictation model are provable from the
		// daemon, so those rows complete themselves — before the panel is
		// ever opened, which is what makes the capsule count right on first
		// sight. `applyGettingStartedSeeds` owns the done/probed bookkeeping
		// and returns the same reference when nothing changed. Fail-open:
		// an unreadable probe leaves the row to the manual paths.
		const applySeeds = (facts: Parameters<typeof applyGettingStartedSeeds>[1]): void => {
			const current = readGettingStarted();
			const next = applyGettingStartedSeeds(current, facts);
			if (next !== current) {
				writeGettingStarted(next);
				// Wake an open panel (it listens for CHANGED and re-reads).
				window.dispatchEvent(new CustomEvent(GETTING_STARTED_CHANGED_EVENT));
				refreshGettingStarted();
			}
		};
		const probeSeeds = (): void => {
			if (!rpc) return;
			void rpc
				.request<{ model?: "ready" | "none" } | null>("setup.status", {})
				.then(status => {
					if (status?.model === "ready") applySeeds({ providerReady: true });
				})
				.catch(() => {});
			if (!readGettingStarted().probed.includes("voice")) {
				void rpc
					.request<SttModelStatusResponse>("stt.modelStatus", {})
					.then(async status => {
						const defaultKey = status.defaultKey ?? status.models[0]?.key;
						if (!defaultKey) return;
						const cached = status.models.find(m => m.key === defaultKey)?.cached ?? status.defaultCached ?? false;
						if (!cached) return;
						let enabled = true;
						try {
							const settings = await rpc.request<Record<string, unknown> | null>("settings.get", {
								keys: ["stt.enabled"],
							});
							enabled = settings?.["stt.enabled"] !== false;
						} catch {
							// Settings unreadable: cached model still counts.
						}
						if (enabled) applySeeds({ voiceReady: true });
					})
					.catch(() => {});
			}
			if (!readGettingStarted().probed.includes("task")) {
				void rpc
					.request<{ tasks?: unknown[] }>("cron.list")
					.then(result => {
						if ((result?.tasks?.length ?? 0) > 0) applySeeds({ hasCronTask: true });
					})
					.catch(() => {});
			}
		};
		const onOpenStep = (event: Event): void => {
			const id = (event as CustomEvent<string>).detail as GettingStartedStepId | undefined;
			let opened = true;
			if (id === "appearance") {
				openSettings("appearance");
				showOnboardingSpotlight({
					selector:
						".gui-theme-card-grid, [data-settings-page-active='true'] .gui-settings-page-title, .gui-settings-content",
					title: t("settings.onboardingCueAppearanceTitle"),
					body: t("settings.onboardingCueAppearanceBody"),
					autoDismissOn: "manual",
					autoHideMs: 5500,
				});
			} else if (id === "provider") {
				openSettings("providers");
				showOnboardingSpotlight({
					selector:
						"[data-settings-page-active='true'] .gui-settings-section, [data-settings-page-active='true'] .gui-settings-page-title, .gui-settings-content",
					title: t("settings.onboardingCueProviderTitle"),
					body: t("settings.onboardingCueProviderBody"),
					autoDismissOn: "manual",
					autoHideMs: 5500,
				});
			} else if (id === "voice") {
				openSettings("voice");
				showOnboardingSpotlight({
					selector:
						"[data-settings-page-active='true'] .gui-settings-section, [data-settings-page-active='true'] .gui-settings-page-title, .gui-settings-content",
					title: t("settings.onboardingCueVoiceTitle"),
					body: t("settings.onboardingCueVoiceBody"),
					autoDismissOn: "manual",
					autoHideMs: 5500,
				});
			} else if (id === "import") setImportOpen(true);
			else if (id === "task") viewSwapRef.current("scheduled");
			else if (id === "board") viewSwapRef.current("board");
			else if (id === "firstChat") {
				startNewTask();
				showOnboardingSpotlight({
					selector: ".gui-composer-shell, .gui-composer-wrap",
					title: t("settings.onboardingCueFirstSendTitle"),
					body: t("settings.onboardingCueFirstSendBody"),
					autoDismissOn: "send",
					celebrate: true,
				});
			} else if (id === "prboard") viewSwapRef.current("prboard");
			else if (id === "bot") {
				if (contributedDestinations.some(destination => destination.id === "bot")) {
					selectContributedRef.current("bot");
				} else {
					opened = false;
					window.dispatchEvent(
						new CustomEvent("musepi-gui-toast", { detail: t("settings.gettingStartedBotUnavailable") }),
					);
				}
			} else if (id === "capability") {
				if (capabilityAvailable) {
					window.dispatchEvent(new CustomEvent("musepi-open-capability"));
				} else {
					// Nothing opened: say so, and answer with no ARRIVED so the
					// row stays honestly pending instead of false-completing.
					opened = false;
					window.dispatchEvent(
						new CustomEvent("musepi-gui-toast", { detail: t("settings.gettingStartedCapabilityUnavailable") }),
					);
				}
			} else opened = false;
			// Factual steps (provider / firstChat / voice / task) do NOT complete
			// on arrival: their seeds are the only completion path, so opening
			// the page alone never false-completes them. Visit steps
			// (appearance / import / board / prboard / bot / capability) keep
			// the reference client's Try-it semantics: arriving counts.
			const factualStep = id === "provider" || id === "firstChat" || id === "voice" || id === "task";
			if (opened && id && !factualStep)
				window.dispatchEvent(new CustomEvent(GETTING_STARTED_ARRIVED_EVENT, { detail: id }));
		};
		const onShowEntry = (): void => {
			const current = readGettingStarted();
			if (current.dismissed) writeGettingStarted({ ...current, dismissed: false });
			refreshGettingStarted();
			setGettingStartedOpen(true);
		};
		const onSettingsTour = (): void => {
			showOnboardingTour([
				{
					selector: ".gui-settings-search-row, .gui-settings-search-slot, .gui-settings-nav-col",
					title: t("settings.onboardingTourSearchTitle"),
					body: t("settings.onboardingTourSearchBody"),
					autoDismissOn: "manual",
				},
				{
					selector: "[data-settings-page-active='true'] .gui-settings-page-title, .gui-settings-content",
					title: t("settings.onboardingTourPageTitle"),
					body: t("settings.onboardingTourPageBody"),
					autoDismissOn: "manual",
				},
				{
					selector: "[data-settings-footer-strip]",
					title: t("settings.onboardingTourFooterTitle"),
					body: t("settings.onboardingTourFooterBody"),
					autoDismissOn: "manual",
					celebrate: true,
				},
			]);
		};
		probeSeeds();
		window.addEventListener(GETTING_STARTED_OPEN_EVENT, onOpenStep);
		window.addEventListener(GETTING_STARTED_SHOW_EVENT, onShowEntry);
		window.addEventListener(SETTINGS_TOUR_EVENT, onSettingsTour);
		window.addEventListener(GETTING_STARTED_CHANGED_EVENT, refreshGettingStarted);
		window.addEventListener("storage", refreshGettingStarted);
		window.addEventListener("musepi-gui-providers-changed", probeSeeds);
		window.addEventListener("musepi-onboarding-finished", probeSeeds);
		window.addEventListener("focus", probeSeeds);
		return () => {
			window.removeEventListener(GETTING_STARTED_OPEN_EVENT, onOpenStep);
			window.removeEventListener(GETTING_STARTED_SHOW_EVENT, onShowEntry);
			window.removeEventListener(SETTINGS_TOUR_EVENT, onSettingsTour);
			window.removeEventListener(GETTING_STARTED_CHANGED_EVENT, refreshGettingStarted);
			window.removeEventListener("storage", refreshGettingStarted);
			window.removeEventListener("musepi-gui-providers-changed", probeSeeds);
			window.removeEventListener("musepi-onboarding-finished", probeSeeds);
			window.removeEventListener("focus", probeSeeds);
		};
	}, [rpc, openSettings, startNewTask, capabilityAvailable, contributedDestinations]);
	// First-chat seed from the session poll the shell already runs: sessions
	// carrying user messages (auxiliary subagent/advisor rows excluded) prove
	// the step historical-factively. `probed` in applyGettingStartedSeeds
	// makes it one-time, so a manual unmark afterwards sticks.
	useEffect(() => {
		const hasSessionWithMessages = [...sessionMeta.values()].some(
			row => !row.subagent && !row.advisor && (row.messageCount ?? 0) > 0,
		);
		if (!hasSessionWithMessages) return;
		const current = readGettingStarted();
		const next = applyGettingStartedSeeds(current, { hasSessionWithMessages: true });
		if (next !== current) {
			writeGettingStarted(next);
			window.dispatchEvent(new CustomEvent(GETTING_STARTED_CHANGED_EVENT));
			setGettingStartedSummary(summarizeGettingStarted(next));
		}
	}, [sessionMeta]);

	const handleWebGatewayAuthenticated = useCallback((): void => {
		const gw = webGatewayRef.current;
		if (!gw) return;
		void (async () => {
			const probed = await probeWebGateway({ onClearHash: () => clearHashToken() });
			const next: WebGatewayProbeResult = probed
				? { ...probed, authenticated: true }
				: { ...gw, authenticated: true };
			webGatewayRef.current = next;
			setWebGateway(next);
			setDisconnectedByUser(false);
			setLastAttemptFailed(false);
			setConnectError(null);
			void connect(next.wsUrl).catch(() => {
				// error surfaced via connectError
			});
		})();
	}, [connect]);

	// Hooks that depend on connection/workbench state MUST stay above the
	// `if (booting)` / `if (!rpc)` early returns so hook order is invariant.
	const wrappedSideRpcCacheRef = useRef<WeakMap<RpcClient, RpcClient>>(new WeakMap());
	const getWrappedSideSessionRpc = useCallback((client: RpcClient | null): RpcClient | null => {
		if (!client) return null;
		const cached = wrappedSideRpcCacheRef.current.get(client);
		if (cached) return cached;
		const wrapped = wrapSideSessionRpc(client);
		wrappedSideRpcCacheRef.current.set(client, wrapped);
		return wrapped;
	}, []);
	// Auto-connect any remote host referenced by an open split side pane so
	// Windows + WSL/SSH sessions can hydrate side-by-side without manual clicks.
	useEffect(() => {
		if (!splitState || countLeafPanes(splitState.root) <= 1) return;
		const neededHosts = new Set<string>();
		for (const leaf of collectLeafPanes(splitState.root)) {
			if (leaf.id === "primary" || !leaf.sessionId) continue;
			const ownedHostId = sessionHostMap[leaf.sessionId];
			if (!ownedHostId || ownedHostId === activeTargetId) continue;
			if (poolStates[ownedHostId] === "open" || poolStates[ownedHostId] === "connecting") continue;
			neededHosts.add(ownedHostId);
		}
		for (const hostId of neededHosts) {
			const target = connTargets.find(row => row.id === hostId);
			if (target) void ensureHostRpc(target).catch(() => {});
		}
	}, [splitState, sessionHostMap, activeTargetId, poolStates, connTargets, ensureHostRpc]);
	const handleMigrateBot = useCallback(
		async (params: {
			readonly botId: string;
			readonly botName: string;
			readonly sourceHostId: string;
			readonly targetHostId: string;
			readonly targetHostLabel: string;
		}) => {
			const pool = nodePoolRef.current;
			if (!pool) throw new Error(t("multiHost.poolNotReady"));
			for (const hostId of [params.sourceHostId, params.targetHostId]) {
				if (hostId === LOCAL_TARGET_ID) continue;
				const row = connTargetsRef.current.find(tRow => tRow.id === hostId);
				if (row) await ensureHostRpc(row);
			}
			const result = await migrateBotBetweenNodes(pool, {
				botId: params.botId,
				sourceNodeId: params.sourceHostId,
				targetNodeId: params.targetHostId,
				pauseSourceChannels: true,
			});
			return {
				migratedSkills: result.migratedSkills,
				pausedSourceChannels: result.pausedSourceChannels,
				warnings: result.warnings,
			};
		},
		[ensureHostRpc],
	);
	// Stage 3: expose open remote pooled hosts (plus all configured migration targets)
	// to contributed sidebar panels (e.g. bot-lane) for LivesOn aggregation & Move to.
	const multiHostSlotContract = useMemo<SlotMultiHostContract | undefined>(() => {
		const hosts: SlotRemoteHostEntry[] = [];
		const migrationTargets: Array<{ readonly id: string; readonly label: string; readonly kind: string }> = [];
		for (const target of connTargets) {
			if (target.id === activeTargetId) continue;
			migrationTargets.push({ id: target.id, label: target.label, kind: target.kind });
			if (poolStates[target.id] !== "open") continue;
			const client = nodePoolRef.current?.getClient(target.id) as unknown as RpcClient | null;
			if (client) {
				hosts.push({ id: target.id, label: target.label, kind: target.kind, rpc: client });
			}
		}
		if (hosts.length === 0 && migrationTargets.length === 0) return undefined;
		const localId = activeTargetId ?? LOCAL_TARGET_ID;
		const localLabel = connTargets.find(row => row.id === localId)?.label ?? t("general.local");
		return {
			localHostId: localId,
			localHostLabel: localLabel,
			hosts,
			migrationTargets,
			onOpenRemoteSession: openRemoteSession,
			onMigrateBot: handleMigrateBot,
		};
	}, [connTargets, activeTargetId, poolStates, openRemoteSession, handleMigrateBot]);
	// Stabilize workbench context callbacks behind a ref + useMemo so unrelated
	// App re-renders (5s session.list polls, timers, etc.) never recreate
	// callback identities or `workbenchContextValue`, which previously forced
	// Composer's `useMemo` slotHost to change component type and unmount/remount
	// the entire HeroComposer greeting & stats-pills subtree on every poll tick.
	const workbenchActionsRef = useRef<{
		handleTogglePinTab: (id: string) => void;
		handleCloseTabsToRight: (id: string) => void;
		startNewTask: (memoryMode?: SessionMemoryMode, engine?: string) => void;
		handleSplitSession: (
			tabId: string,
			direction: SplitDirection | SplitEdge,
			targetPaneId?: string,
			explicitLabel?: string,
		) => void;
		handleTabDragSplitMove: (payload: TabSplitDragPayload) => void;
		handleTabDragSplitEnd: (payload: TabSplitDragPayload & { readonly cancelled: boolean }) => void;
	}>({
		handleTogglePinTab: () => {},
		handleCloseTabsToRight: () => {},
		startNewTask,
		handleSplitSession: () => {},
		handleTabDragSplitMove: () => {},
		handleTabDragSplitEnd: () => {},
	});
	const stableTogglePin = useCallback((id: string) => workbenchActionsRef.current.handleTogglePinTab(id), []);
	const stableCloseToRight = useCallback((id: string) => workbenchActionsRef.current.handleCloseTabsToRight(id), []);
	const stableNewSession = useCallback(() => workbenchActionsRef.current.startNewTask(), []);
	const stableSplitRight = useCallback(
		(id: string) => workbenchActionsRef.current.handleSplitSession(id, "right"),
		[],
	);
	const stableSplitDown = useCallback(
		(id: string) => workbenchActionsRef.current.handleSplitSession(id, "bottom"),
		[],
	);
	const stableTabDragSplitMove = useCallback(
		(payload: TabSplitDragPayload) => workbenchActionsRef.current.handleTabDragSplitMove(payload),
		[],
	);
	const stableTabDragSplitEnd = useCallback(
		(payload: TabSplitDragPayload & { readonly cancelled: boolean }) =>
			workbenchActionsRef.current.handleTabDragSplitEnd(payload),
		[],
	);
	const stableStartNewWithEngine = useCallback(
		(engine?: string) => workbenchActionsRef.current.startNewTask("persistent", engine),
		[],
	);
	const workbenchContextValue = useMemo(
		() => ({
			pinnedIds: pinnedTabIds,
			onTogglePin: stableTogglePin,
			onCloseToRight: stableCloseToRight,
			onNewSession: stableNewSession,
			onSplitRight: stableSplitRight,
			onSplitDown: stableSplitDown,
			onTabDragSplitMove: stableTabDragSplitMove,
			onTabDragSplitEnd: stableTabDragSplitEnd,
			chatWidth,
			onToggleChatWidth: handleToggleChatWidth,
			pendingEngine,
			onPendingEngineChange: handlePendingEngineChange,
			onStartNewSessionWithEngine: stableStartNewWithEngine,
		}),
		[
			pinnedTabIds,
			stableTogglePin,
			stableCloseToRight,
			stableNewSession,
			stableSplitRight,
			stableSplitDown,
			stableTabDragSplitMove,
			stableTabDragSplitEnd,
			chatWidth,
			handleToggleChatWidth,
			pendingEngine,
			handlePendingEngineChange,
			stableStartNewWithEngine,
		],
	);

	// ── Boot / error page (opencode-style: splash while starting, error
	// only when the local daemon can't be reached at all) ───────────────
	// Splash gates on `booting` ALONE — not `!rpc && booting`: rpc connects
	// in ~150ms on a warm daemon and would unmount the splash mid-hold,
	// defeating MIN_SPLASH_MS (2026-08-11).
	if (booting) {
		// The splash layer is the second fragment child in every branch below
		// (boot screen → connection gate → main shell → mini): React keeps the
		// same element instance across those swaps, so the intro never replays
		// and the stage bead glides continuously into `compose`.
		return (
			<>
				<div className="gui-shell" aria-hidden="true" />
				{splashLayer}
			</>
		);
	}
	if (!rpc) {
		if (webGateway?.authRequired && !webGateway.authenticated) {
			return (
				<>
					<WebGatewayAuthGate onAuthenticated={handleWebGatewayAuthenticated} />
					{splashLayer}
				</>
			);
		}
		// One gate, one decision: `ConnectionGate` maps the connection facts to
		// a surface, so a deliberate disconnect can never render the failure copy.
		// The splash layer (above) cross-fades over whatever boot settled on.
		return (
			<>
				<ConnectionGate
					facts={{
						connected: false,
						attempting,
						disconnectedByUser,
						lastAttemptFailed,
						hasTargets: configured,
					}}
					targets={connTargets}
					statuses={targetStatuses}
					activeTargetId={activeTargetId}
					busyId={attempting ? attemptTargetId : null}
					lastError={connectError}
					connectError={connectError}
					error={error}
					detect={defaultWslRunner}
					platform={
						isElectron()
							? (window as unknown as { electronAPI?: { platform?: string } }).electronAPI?.platform
							: undefined
					}
					managed={managedStatuses}
					catalog={hostCatalog}
					onStartManaged={startManagedTarget}
					onStopManaged={stopManagedTarget}
					onConnect={target => {
						if (shellRpcRef.current && target.id !== activeTargetId) {
							setPendingTargetHostId(target.id);
							void refreshSecondaryHost(target.id);
							return;
						}
						void connectToTarget(target);
					}}
					onAdd={addTarget}
					onRemove={removeConnTarget}
					onCopy={text => void copyToClipboard(text)}
				/>
				{splashLayer}
			</>
		);
	}

	// ── Main: immersive three-pane layout with a persistent window toolbar
	// (opencode style): pane toggles live on the toolbar so they never hide
	// with the pane they control; the blank toolbar drags the window.
	// Recent sessions for the header switcher dropdown,
	// newest first.
	const recentSessions = ((): {
		id: string;
		label: string;
		timestamp: number;
	}[] => {
		const rows: { id: string; label: string; timestamp: number }[] = [];
		const walk = (nodes: SessionListNode[]): void => {
			for (const n of nodes) {
				const meta = sessionMeta.get(n.entry.id);
				if (!meta?.subagent && !meta?.advisor) {
					rows.push({
						id: n.entry.id,
						label: n.entry.label ?? n.label ?? "",
						timestamp: new Date(n.entry.timestamp).getTime(),
					});
				}
				walk(n.children);
			}
		};
		walk(tree);
		return rows.sort((a, b) => b.timestamp - a.timestamp).slice(0, 10);
	})();
	// Welcome-scene reminders (kimi 实时提醒 parity): sessions currently
	// working in the background (进行中) first, then completed-but-unread
	// ones. Derived from the polled session.list status + the unread set —
	// the tree labels lag cron-created sessions, so rows come from
	// sessionMeta, not the tree. Plain IIFE (like recentSessions): this
	// sits AFTER the booting/connect early returns, so a hook here would
	// violate the Rules of Hooks on the first render (splash skips it).
	// (The session-open loading overlay state used below lives above the
	// early returns with the other session state — see its declaration.)
	const reminders = ((): ReminderRow[] => {
		const rows: ReminderRow[] = [];
		for (const [id, meta] of sessionMeta) {
			if (meta.subagent || meta.advisor) continue;
			if (id === selectedId) continue;
			const working = meta.working === true && meta.paused !== true;
			const unread = unreadSessions.has(id);
			if (!working && !unread) continue;
			rows.push({
				id,
				title: meta.title?.trim() || t("transcript.untitledSession"),
				timestamp: meta.timestamp ? new Date(meta.timestamp).getTime() : 0,
				working,
				unread,
				project: meta.cwd ? meta.cwd.split(/[\\/]/).filter(Boolean).pop() : undefined,
			});
		}
		rows.sort((a, b) => Number(b.working) - Number(a.working) || b.timestamp - a.timestamp);
		return rows.slice(0, 20);
	})();
	// Title of the active session — the header shows it so renames stick (the
	// message-stream fallback cannot see renamed titles). A bot row never
	// reaches the tree (the daemon keeps the lane out of the sidebar's project
	// buckets), and a bot chat has no generated title until it speaks, so its
	// NAME is the answer: falling through to the tree left a named bot reading
	// 未命名会话 in the header.
	const activeSessionMeta = selectedId ? sessionMeta.get(selectedId) : undefined;
	const activeBotId = activeSessionMeta?.agentRole?.id === "bot" ? (activeSessionMeta.agentRole.ownerId ?? "") : "";
	const activeSessionLabel = ((): string | null => {
		if (!selectedId) return null;
		// A bot chat is identified by its bot (name + face), never by a stored
		// session title — historical titles must not leak into the chat chrome.
		if (activeBotId || activeSessionMeta?.agentRole?.id === "bot") {
			return (
				(activeBotId ? botIdentities.get(activeBotId)?.name?.trim() : undefined) ||
				activeSessionMeta?.agentRole?.name?.trim() ||
				activeBotId ||
				t("rail bots")
			);
		}
		const find = (nodes: SessionListNode[]): string | null => {
			for (const n of nodes) {
				if (n.entry.id === selectedId) return n.entry.label ?? n.label ?? null;
				const hit = find(n.children);
				if (hit !== null) return hit;
			}
			return null;
		};
		const ownedHostId = sessionHostMap[selectedId];
		const remoteLabel =
			ownedHostId && ownedHostId !== activeTargetId
				? (multiHostIndex[ownedHostId]?.sessions.find(s => s.id === selectedId)?.label ?? null)
				: null;
		return find(tree) ?? remoteLabel ?? laneNameOf(activeSessionMeta);
	})();
	activeLabelRef.current = activeSessionLabel;
	// Remote-workspace badge: the session's cwd lives under the daemon's
	// sshfs mount dir (~/.musepi/remote/<host>/…) — the header shows a
	// 远程 chip so a remote session is never mistaken for a local one.
	const activeSessionRemote = ((): boolean => {
		const cwd = sessionMeta.get(selectedId ?? "")?.cwd;
		if (!cwd) return false;
		return /(^|[\\/])\.musepi[\\/]remote[\\/]/.test(cwd);
	})();
	// ── Header tab strip (multi-session tabs): rows for the GuiHeader strip.
	// IIFEs, not hooks — this sits after the early returns (same rule as
	// recentSessions above).
	const treeLabelById = ((): Map<string, string> => {
		const map = new Map<string, string>();
		const walk = (nodes: SessionListNode[]): void => {
			for (const n of nodes) {
				map.set(n.entry.id, n.entry.label ?? n.label ?? "");
				walk(n.children);
			}
		};
		walk(tree);
		return map;
	})();
	/** A tab renders when the client knows its session (metadata or tree row);
	 *  ghost ids stay stored but hidden (partial session list must not destroy
	 *  the working set). */
	const tabRenderable = (id: string): boolean => sessionMeta.has(id) || treeLabelById.has(id);
	/** One bot-lane tab row's face+tint (#W341): the bot's configured face
	 *  (same AgentAvatar the lane rows draw) tinted by its configured color,
	 *  falling back to the name-hash tint. */
	const botTabOf = (botId: string, name: string): { face: ReactNode; tint: string } => {
		const ident = botIdentities.get(botId);
		const tint = ident?.color?.trim() || tintFromText(name || botId);
		const face = faceOf({ id: botId, avatar: ident?.avatar });
		return {
			tint,
			face: <AgentAvatar size={16} preset={face.preset} seed={face.seed} style={face.style} tint={tint} />,
		};
	};
	const sessionTabRows = ((): SessionTabRow[] => {
		if (!tabsEnabled) return [];
		// Bot lane (#W341): the strip lists ONLY bot-lane sessions (never the
		// workbench tabIds working set), each tab carrying its bot's face +
		// tint. Order: prior tab order first, then the rest newest-first; the
		// open bot chat always has a tab so the strip never renders empty
		// over a live conversation.
		if (contributedDestinationId === "bot") {
			// W447: the strip lists open live bots and group rooms only — a two-bot DM
			// room (`agentRole.dm`) or a deleted bot's stale session never appears as a tab.
			const botSessions = [...sessionMeta.entries()].filter(([, meta]) => {
				const role = meta.agentRole;
				if (!isLaneRoleId(role?.id)) return false;
				if (isDirectRoomSessionRole(role)) return false;
				if (role?.id === "bot" && botIdentities.size > 0 && !botIdentities.has(role.ownerId ?? "")) return false;
				return true;
			});
			const byId = new Map(botSessions);
			const orderedIds: string[] = [];
			for (const id of botTabIds) if (byId.has(id) && !orderedIds.includes(id)) orderedIds.push(id);
			if (
				selectedId &&
				selectedId !== closingBotTabIdRef.current &&
				byId.has(selectedId) &&
				!orderedIds.includes(selectedId)
			) {
				orderedIds.push(selectedId);
			}
			const pinnedSet = new Set(pinnedTabIds);
			const sortedBotIds = orderTabsWithPinned(orderedIds, pinnedTabIds);
			return sortedBotIds.map(id => {
				const meta = byId.get(id);
				const roleId = meta?.agentRole?.id ?? "";
				const botId = roleId === "bot" ? (meta?.agentRole?.ownerId ?? "") : "";
				// A bot row's identity is the bot's own name (never a session
				// title); a group room keeps its room name / title fallback.
				const name =
					roleId === "bot"
						? (botId ? botIdentities.get(botId)?.name?.trim() : undefined) ||
							meta?.agentRole?.name?.trim() ||
							botId ||
							t("transcript.untitledSession")
						: meta?.agentRole?.name?.trim() ||
							meta?.title?.trim() ||
							treeLabelById.get(id)?.trim() ||
							t("transcript.untitledSession");
				return {
					id,
					label: name,
					working: meta?.working === true && meta?.paused !== true,
					unread: unreadSessions.has(id),
					draft: false,
					pinned: pinnedSet.has(id),
					cwd: meta?.cwd,
					...(roleId === "bot" ? { bot: botTabOf(botId || id, name) } : {}),
				};
			});
		}
		const pinnedSet = new Set(pinnedTabIds);
		const orderedWorkbenchIds = orderTabsWithPinned(tabIds, pinnedTabIds);
		const rows: SessionTabRow[] = [];
		for (const id of orderedWorkbenchIds) {
			if (!tabRenderable(id)) continue;
			const meta = sessionMeta.get(id);
			if (!tabEligibleForRole(meta?.agentRole?.id)) continue;
			rows.push({
				id,
				label:
					meta?.title?.trim() ||
					treeLabelById.get(id)?.trim() ||
					laneNameOf(meta) ||
					t("transcript.untitledSession"),
				working: meta?.working === true && meta?.paused !== true,
				unread: unreadSessions.has(id),
				draft: meta ? (meta.messageCount ?? 0) === 0 : false,
				pinned: pinnedSet.has(id),
				cwd: meta?.cwd,
				hostId: sessionHostMap[id] ?? activeTargetId,
			});
		}
		return rows;
	})();
	/** Bot-lane header identity (#W341): the open bot chat's face + name for
	 *  the minimal no-tabs title seat. */
	const botLaneActive = contributedDestinationId === "bot";
	const headerBotIdentity = ((): ReactNode => {
		if (!selectedId) return undefined;
		const meta = sessionMeta.get(selectedId);
		const roleId = meta?.agentRole?.id;
		if (!isLaneRoleId(roleId)) return undefined;
		if (!botLaneActive && roleId !== "bot") return undefined;
		const botId = meta?.agentRole?.ownerId ?? "";
		const ident = botId ? botIdentities.get(botId) : undefined;
		const name =
			(roleId === "bot"
				? ident?.name?.trim() || meta?.agentRole?.name?.trim() || botId
				: ident?.name?.trim() || meta?.agentRole?.name?.trim() || meta?.title?.trim() || "") || "";
		if (!name) return undefined;
		const tint = ident?.color?.trim() || tintFromText(name);
		const face = faceOf({ id: botId || name, avatar: ident?.avatar });
		return (
			<span className="gui-header-bot-id">
				<AgentAvatar size={18} preset={face.preset} seed={face.seed} style={face.style} tint={tint} />
				<span className="min-w-0 truncate">{name}</span>
			</span>
		);
	})();

	const handleKeepOpenTab = (id: string): void => {
		updatePreviewTabId(pinPreviewTab(previewTabIdRef.current, id));
	};
	const handleTogglePinTab = (id: string): void => {
		const nextPinned = togglePinTabId(pinnedTabIdsRef.current, id);
		pinnedTabIdsRef.current = nextPinned;
		savePinnedTabIds(nextPinned);
		setPinnedTabIds(nextPinned);
		if (nextPinned.includes(id)) {
			updatePreviewTabId(pinPreviewTab(previewTabIdRef.current, id));
		}
	};
	const handleSelectTab = (id: string): void => {
		void openSession(id);
	};
	const handleCloseTab = (id: string): void => {
		if (pinnedTabIdsRef.current.includes(id)) {
			const nextPinned = pinnedTabIdsRef.current.filter(pid => pid !== id);
			pinnedTabIdsRef.current = nextPinned;
			savePinnedTabIds(nextPinned);
			setPinnedTabIds(nextPinned);
		}
		// Bot-lane tabs own their own closable working set (`botTabIds`) so the
		// persisted workbench working set is never touched from here.
		if (botLaneActive || botTabIdsRef.current.includes(id)) {
			const current = botTabIdsRef.current.includes(id) ? botTabIdsRef.current : sessionTabRows.map(row => row.id);
			const at = current.indexOf(id);
			const remaining = current.filter(tabId => tabId !== id);
			botTabIdsRef.current = remaining;
			setBotTabIds(remaining);
			if (id !== selectedId) return;
			closingBotTabIdRef.current = id;
			const ordered = [...remaining.slice(Math.max(0, at)), ...remaining.slice(0, Math.max(0, at)).reverse()];
			const closingRole = sessionMeta.get(id)?.agentRole?.id;
			const nextId =
				ordered.find(tabId => {
					const role = sessionMeta.get(tabId)?.agentRole?.id;
					return closingRole === "bot" ? role === "bot" : role === closingRole;
				}) ??
				ordered.find(tabId => sessionMeta.get(tabId)?.agentRole?.id === "bot") ??
				ordered[0];
			if (nextId) {
				void openSession(nextId);
			} else {
				startNewTask();
			}
			return;
		}
		// Computed outside the state updater — the open/next side effects
		// must run exactly once.
		const { ids, nextId } = closeTabAndActivateNeighbour(tabIdsRef.current, id, selectedId, tabRenderable);
		saveTabIds(ids);
		tabIdsRef.current = ids;
		setTabIds(ids);
		updatePreviewTabId(clearPreviewTab(previewTabIdRef.current, id));
		if (nextId) void openSession(nextId);
		else if (id === selectedId) startNewTask();
	};
	closeTabRef.current = handleCloseTab;
	const handleCloseOtherTabs = (id: string): void => {
		if (botLaneActive || botTabIdsRef.current.includes(id)) {
			const next = closeOtherTabIds(botTabIdsRef.current, id, pinnedTabIdsRef.current);
			const resolved = next.length > 0 ? next : [id];
			botTabIdsRef.current = resolved;
			setBotTabIds(resolved);
			if (id !== selectedId) void openSession(id);
			return;
		}
		const next = closeOtherTabIds(tabIdsRef.current, id, pinnedTabIdsRef.current);
		saveTabIds(next);
		tabIdsRef.current = next;
		setTabIds(next);
		updatePreviewTabId(previewTabIdRef.current === id ? id : null);
		if (selectedId !== id) void openSession(id);
	};
	const handleCloseTabsToRight = (id: string): void => {
		if (botLaneActive || botTabIdsRef.current.includes(id)) {
			const ordered = orderTabsWithPinned(botTabIdsRef.current, pinnedTabIdsRef.current);
			const next = closeTabsToRight(ordered, id, pinnedTabIdsRef.current);
			botTabIdsRef.current = next;
			setBotTabIds(next);
			if (selectedId && !next.includes(selectedId)) void openSession(id);
			return;
		}
		const ordered = orderTabsWithPinned(tabIdsRef.current, pinnedTabIdsRef.current);
		const next = closeTabsToRight(ordered, id, pinnedTabIdsRef.current);
		saveTabIds(next);
		tabIdsRef.current = next;
		setTabIds(next);
		if (previewTabIdRef.current && !next.includes(previewTabIdRef.current)) {
			updatePreviewTabId(null);
		}
		if (selectedId && !next.includes(selectedId)) void openSession(id);
	};
	const handleArchiveTab = (id: string): void => {
		// The archive is a local list edit — the undo is a synchronous
		// reverse, same contract as the header/sidebar archive paths.
		writeArchivedSession(id, sessionMeta.get(id)?.cwd);
		pushActionToast({
			kind: "success",
			message: t("general.sessionArchived"),
			dedupeKey: `session:archive:${id}`,
			actionLabel: t("general.undo"),
			onAction: () => unarchiveSession(id),
		});
	};
	const handleReorderTabs = (activeTabId: string, overTabId: string): void => {
		if (botLaneActive) {
			const next = reorderTabIds(botTabIdsRef.current, activeTabId, overTabId);
			botTabIdsRef.current = next;
			setBotTabIds(next);
			return;
		}
		const next = reorderTabIds(tabIdsRef.current, activeTabId, overTabId);
		saveTabIds(next);
		setTabIds(next);
	};
	const resolveAlternateSplitCandidate = (
		excludeIds: ReadonlySet<string>,
	): { readonly id: string; readonly label: string } | null => {
		for (const row of sessionTabRows) {
			if (!excludeIds.has(row.id)) return { id: row.id, label: row.label };
		}
		for (const item of recentSessions) {
			if (!excludeIds.has(item.id)) return { id: item.id, label: item.label };
		}
		return null;
	};
	const handleSplitSession = (
		tabId: string,
		direction: SplitDirection | SplitEdge,
		targetPaneId?: string,
		explicitLabel?: string,
	): void => {
		setSplitState(prev => {
			const primaryId = store?.sessionId ?? null;
			if (!prev || countLeafPanes(prev.root) <= 1) {
				let nextSessionId: string | null = tabId;
				let nextLabel =
					explicitLabel ?? sessionTabRows.find(row => row.id === tabId)?.label ?? t("general.sideSession");
				if (isSelfSplitBlocked(primaryId, nextSessionId)) {
					const alt = resolveAlternateSplitCandidate(new Set(primaryId ? [primaryId] : []));
					if (!alt) return prev;
					nextSessionId = alt.id;
					nextLabel = alt.label;
				}
				const primary = createSinglePane(primaryId, activeSessionLabel ?? t("settings.session2"), "primary");
				const { root, newPaneId } = splitPane(primary, primary.id, direction, nextSessionId, nextLabel);
				return newPaneId ? { root, focusedPaneId: newPaneId } : prev;
			}
			const anchor = targetPaneId && findLeafPane(prev.root, targetPaneId) ? targetPaneId : prev.focusedPaneId;
			const anchorLeaf = findLeafPane(prev.root, anchor);
			const anchorSessionId = anchor === "primary" ? primaryId : (anchorLeaf?.sessionId ?? null);
			let nextSessionId: string | null = tabId;
			let nextLabel =
				explicitLabel ?? sessionTabRows.find(row => row.id === tabId)?.label ?? t("general.sideSession");
			if (isSelfSplitBlocked(anchorSessionId, nextSessionId)) {
				const openIds = new Set<string>();
				for (const leaf of collectLeafPanes(prev.root)) {
					const sid = leaf.id === "primary" ? primaryId : leaf.sessionId;
					if (sid) openIds.add(sid);
				}
				const alt = resolveAlternateSplitCandidate(openIds);
				if (!alt) return prev;
				nextSessionId = alt.id;
				nextLabel = alt.label;
			}
			const { root, newPaneId } = splitPane(prev.root, anchor, direction, nextSessionId, nextLabel);
			return newPaneId ? { root, focusedPaneId: newPaneId } : prev;
		});
	};
	const resolveSplitDropTarget = (
		clientX: number,
		clientY: number,
		draggedSessionId?: string | null,
		sourcePaneId?: string | null,
	): { targetPaneId: string; zone: SplitDropZone; overlayRect: ScopedStageRect["relative"] | null } | null => {
		const host = splitViewportRef.current;
		if (!host) return null;
		const primarySessionId = store?.sessionId ?? null;
		const leaves = host.querySelectorAll<HTMLElement>("[data-split-pane-id]");
		if (leaves.length > 0) {
			for (const leafEl of leaves) {
				const paneId = leafEl.getAttribute("data-split-pane-id");
				if (!paneId || (sourcePaneId && paneId === sourcePaneId)) continue;
				const leafSessionId =
					paneId === "primary"
						? primarySessionId
						: leafEl.getAttribute("data-split-session-id") ||
							(splitState ? findLeafPane(splitState.root, paneId)?.sessionId : null) ||
							null;
				const blockedSelf = isSelfSplitBlocked(leafSessionId, draggedSessionId ?? null);
				const cardEl = leafEl.querySelector<HTMLElement>("[data-split-pane-card='true']") ?? leafEl;
				const zone = computeSplitDropZone(
					clientX,
					clientY,
					cardEl.getBoundingClientRect(),
					undefined,
					blockedSelf ? { allowDirectionalSplit: false, allowCenter: false } : undefined,
				);
				if (zone) return { targetPaneId: paneId, zone, overlayRect: null };
			}
			return null;
		}
		const blockedSelf = isSelfSplitBlocked(primarySessionId, draggedSessionId ?? null);
		const stage = computeScopedChatStageRect(host);
		const zone = computeSplitDropZone(
			clientX,
			clientY,
			stage.viewport,
			undefined,
			blockedSelf ? { allowDirectionalSplit: false, allowCenter: false } : undefined,
		);
		return zone ? { targetPaneId: "primary", zone, overlayRect: stage.relative } : null;
	};
	const handleTabDragSplitMove = (
		payload: TabSplitDragPayload & { readonly projectLabel?: string | null },
		sourcePaneId?: string | null,
	): void => {
		const hit = resolveSplitDropTarget(payload.clientX, payload.clientY, payload.tabId, sourcePaneId);
		const centerMode: SplitDropCenterMode =
			sourcePaneId && splitState && countLeafPanes(splitState.root) > 1 ? "swap" : "replace";
		const showDragPreview = Boolean(sourcePaneId);
		setTabSplitDrag(prev => {
			if (!hit && !showDragPreview) return prev === null ? prev : null;
			return {
				tabId: payload.tabId,
				label: payload.label,
				projectLabel: payload.projectLabel ?? null,
				targetPaneId: hit?.targetPaneId ?? "",
				zone: hit?.zone ?? "center",
				centerMode,
				clientX: payload.clientX,
				clientY: payload.clientY,
				showDragPreview,
				overlayRect: hit?.overlayRect ?? null,
			};
		});
	};
	const handleTabDragSplitEnd = (
		payload: TabSplitDragPayload & { readonly cancelled: boolean },
		sourcePaneId?: string | null,
	): void => {
		const hit = payload.cancelled
			? null
			: resolveSplitDropTarget(payload.clientX, payload.clientY, payload.tabId, sourcePaneId);
		setTabSplitDrag(null);
		if (!hit) return;
		if (hit.zone === "center") {
			if (sourcePaneId && splitState && countLeafPanes(splitState.root) > 1 && sourcePaneId !== hit.targetPaneId) {
				setSplitState(prev =>
					prev
						? {
								root: swapPanes(prev.root, sourcePaneId, hit.targetPaneId),
								focusedPaneId: hit.targetPaneId,
							}
						: null,
				);
				return;
			}
			if (!splitState || countLeafPanes(splitState.root) <= 1 || hit.targetPaneId === "primary") {
				void openSession(payload.tabId);
				return;
			}
			setSplitState(prev =>
				prev
					? {
							root: moveSessionToPane(prev.root, hit.targetPaneId, payload.tabId, payload.label),
							focusedPaneId: hit.targetPaneId,
						}
					: null,
			);
			return;
		}
		const dropEdge: SplitEdge = hit.zone;
		if (sourcePaneId && splitState && countLeafPanes(splitState.root) > 1 && sourcePaneId !== hit.targetPaneId) {
			setSplitState(prev => {
				if (!prev) return prev;
				// Preserve the moved leaf's identity (especially `"primary"`) so its
				// mounted chat surface stays alive and never orphans `store.sessionId`.
				const root = movePaneToEdge(prev.root, sourcePaneId, hit.targetPaneId, dropEdge);
				return root === prev.root ? prev : { root, focusedPaneId: sourcePaneId };
			});
			return;
		}
		handleSplitSession(payload.tabId, dropEdge, hit.targetPaneId, payload.label);
	};
	const findComposerDropHostAtPoint = (
		clientX: number,
		clientY: number,
		targetEl: HTMLElement | null,
	): HTMLElement | null => {
		const closestHost = targetEl?.closest<HTMLElement>("[data-composer-session-drop='true']");
		if (closestHost) return closestHost;
		const root = splitViewportRef.current;
		if (!root) return null;
		const hosts = root.querySelectorAll<HTMLElement>("[data-composer-session-drop='true']");
		for (const host of hosts) {
			const boxEl =
				host.closest(".gui-composer-wrap--hero") !== null
					? (host.querySelector<HTMLElement>(".gui-composer") ?? host)
					: host;
			const rect = boxEl.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) continue;
			if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
				return host;
			}
		}
		return null;
	};
	// HTML5 drag-and-drop bridge for left-sidebar session & bot rows:
	// - Dropping onto the chat viewport splits (4-way) or replaces the target pane.
	// - Hovering over a Workbench Composer defers cleanly so Composer highlights its
	//   "Drop to reference session" ring instead of fighting with SplitDropOverlay.
	const handleViewportDragOver = (e: ReactDragEvent<HTMLDivElement>): void => {
		if (!hasSidebarSessionDrag(e.dataTransfer)) return;
		const payload = readSidebarSessionDragData(e.dataTransfer);
		if (!payload) return;
		const targetEl = e.target as HTMLElement | null;
		if (!payload.isBot && findComposerDropHostAtPoint(e.clientX, e.clientY, targetEl)) {
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
			setTabSplitDrag(prev => (prev === null ? prev : null));
			return;
		}
		const dragId = payload.sessionId || (payload.botId ? `bot:${payload.botId}` : "");
		if (!dragId) return;
		const hit = resolveSplitDropTarget(e.clientX, e.clientY, payload.sessionId || null);
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = hit ? "copy" : "none";
		const centerMode: SplitDropCenterMode = payload.isBot ? "replace" : "reference";
		setTabSplitDrag(prev => {
			if (!hit) return prev === null ? prev : null;
			if (
				prev &&
				prev.tabId === dragId &&
				prev.targetPaneId === hit.targetPaneId &&
				prev.zone === hit.zone &&
				prev.centerMode === centerMode &&
				prev.overlayRect?.width === hit.overlayRect?.width
			) {
				return prev;
			}
			return {
				tabId: dragId,
				label: payload.title,
				targetPaneId: hit.targetPaneId,
				zone: hit.zone,
				centerMode,
				overlayRect: hit.overlayRect,
				...(payload.botId ? { botId: payload.botId } : {}),
			};
		});
	};
	const handleViewportDragLeave = (e: ReactDragEvent<HTMLDivElement>): void => {
		const related = e.relatedTarget as Node | null;
		if (related && e.currentTarget.contains(related)) return;
		setTabSplitDrag(prev => (prev === null ? prev : null));
	};
	const handleViewportDrop = (e: ReactDragEvent<HTMLDivElement>): void => {
		if (!hasSidebarSessionDrag(e.dataTransfer)) return;
		const payload = readSidebarSessionDragData(e.dataTransfer);
		const targetEl = e.target as HTMLElement | null;
		const matchedComposerHost =
			payload && !payload.isBot ? findComposerDropHostAtPoint(e.clientX, e.clientY, targetEl) : null;
		if (matchedComposerHost && payload) {
			e.preventDefault();
			e.stopPropagation();
			setActiveSidebarSessionDrag(null);
			setTabSplitDrag(null);
			if (payload.sessionId && !targetEl?.closest("[data-composer-session-drop='true']")) {
				matchedComposerHost.dispatchEvent(
					new CustomEvent<SidebarSessionDragPayload>(COMPOSER_INSERT_SESSION_REF_EVENT, {
						detail: payload,
					}),
				);
			}
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		setActiveSidebarSessionDrag(null);
		setTabSplitDrag(null);
		if (!payload) return;
		const hit = resolveSplitDropTarget(e.clientX, e.clientY, payload.sessionId || null);
		if (!hit) return;
		const commitDrop = (resolvedSessionId: string): void => {
			if (hit.zone === "center") {
				if (!payload.isBot) {
					const hostRoot = splitViewportRef.current;
					const selectorPane =
						typeof CSS !== "undefined" && typeof CSS.escape === "function"
							? CSS.escape(hit.targetPaneId)
							: hit.targetPaneId;
					const composerHost =
						hostRoot?.querySelector<HTMLElement>(
							`[data-split-pane-id="${selectorPane}"] [data-composer-session-drop='true']`,
						) ?? hostRoot?.querySelector<HTMLElement>("[data-composer-session-drop='true']");
					if (composerHost) {
						composerHost.dispatchEvent(
							new CustomEvent<SidebarSessionDragPayload>(COMPOSER_INSERT_SESSION_REF_EVENT, {
								detail: { ...payload, sessionId: resolvedSessionId },
							}),
						);
						if (splitState && countLeafPanes(splitState.root) > 1) {
							setSplitState(prev => (prev ? { ...prev, focusedPaneId: hit.targetPaneId } : null));
						}
					}
					return;
				}
				if (!splitState || countLeafPanes(splitState.root) <= 1 || hit.targetPaneId === "primary") {
					void openSession(resolvedSessionId);
					return;
				}
				setSplitState(prev =>
					prev
						? {
								root: moveSessionToPane(prev.root, hit.targetPaneId, resolvedSessionId, payload.title),
								focusedPaneId: hit.targetPaneId,
							}
						: null,
				);
				return;
			}
			handleSplitSession(resolvedSessionId, hit.zone, hit.targetPaneId, payload.title);
		};
		if (payload.sessionId) {
			commitDrop(payload.sessionId);
			return;
		}
		if (payload.botId) {
			const remoteHostId = payload.hostId && payload.hostId !== activeTargetId ? payload.hostId : null;
			const resolveRpc = async (): Promise<RpcClient | null> => {
				if (!remoteHostId) return rpcRef.current;
				const row = connTargetsRef.current.find(target => target.id === remoteHostId);
				return row ? await ensureHostRpc(row) : null;
			};
			void resolveRpc()
				.then(async targetRpc => {
					if (!targetRpc) return;
					const res = await targetRpc.request<{ sessionId: string }>("session.create", { botId: payload.botId });
					if (res?.sessionId) {
						if (remoteHostId) {
							setSessionHostMap(prev =>
								prev[res.sessionId] === remoteHostId ? prev : { ...prev, [res.sessionId]: remoteHostId },
							);
						}
						seedAgentRole(res.sessionId, { id: "bot", ownerId: payload.botId! });
						commitDrop(res.sessionId);
					}
				})
				.catch(() => {});
		}
	};
	const isSplitActive = Boolean(splitState && countLeafPanes(splitState.root) > 1);
	const splitSideLeaves = (() => {
		if (!splitState || countLeafPanes(splitState.root) <= 1) return [];
		const seen = new Set<string>();
		const list: Array<{
			readonly key: string;
			readonly paneId: string;
			readonly sessionId: string | null;
			readonly label: string;
		}> = [];
		for (const leaf of collectLeafPanes(splitState.root)) {
			if (leaf.id === "primary") continue;
			const key = leaf.sessionId ?? leaf.id;
			if (seen.has(key)) continue;
			seen.add(key);
			const row = leaf.sessionId ? sessionTabRows.find(r => r.id === leaf.sessionId) : undefined;
			list.push({
				key,
				paneId: leaf.id,
				sessionId: leaf.sessionId,
				label: leaf.label ?? row?.label ?? t("general.sideSession"),
			});
		}
		return list;
	})();
	const sidebarVisibleSessionIds = ((): ReadonlySet<string> | null => {
		if (!isSplitActive || !splitState) return null;
		const ids = new Set<string>();
		for (const leaf of collectLeafPanes(splitState.root)) {
			const sid = leaf.id === "primary" ? (store?.sessionId ?? leaf.sessionId) : leaf.sessionId;
			if (sid) ids.add(sid);
		}
		return ids;
	})();
	const sidebarFocusedSessionId = isSplitActive && splitState ? (focusedSplitSessionId ?? selectedId) : selectedId;
	const savedSplitSessionIds = ((): ReadonlySet<string> | null => {
		if (isSplitActive || !savedSplitState || countLeafPanes(savedSplitState.root) <= 1) return null;
		const ids = new Set<string>();
		for (const leaf of collectLeafPanes(savedSplitState.root)) {
			if (leaf.sessionId) ids.add(leaf.sessionId);
		}
		return ids.size >= 2 ? ids : null;
	})();
	workbenchActionsRef.current = {
		handleTogglePinTab,
		handleCloseTabsToRight,
		startNewTask,
		handleSplitSession,
		handleTabDragSplitMove,
		handleTabDragSplitEnd,
	};
	const isPendingRemoteTarget = !store && Boolean(pendingTargetHostId && pendingTargetHostId !== activeTargetId);
	const pendingRemoteTargetRpc =
		isPendingRemoteTarget && pendingTargetHostId && poolStates[pendingTargetHostId] === "open"
			? ((nodePoolRef.current?.getClient(pendingTargetHostId) as unknown as RpcClient | null) ?? null)
			: null;
	const effectiveSessionRpc =
		selectedId && activeRemoteHostId && sessionHostMap[selectedId] === activeRemoteHostId && remoteSessionRpc
			? remoteSessionRpc
			: isPendingRemoteTarget
				? pendingRemoteTargetRpc
				: rpc;
	const effectiveDefaultModelId = isPendingRemoteTarget ? null : defaultModelId;
	const effectivePresetThinkingLevel = isPendingRemoteTarget ? undefined : presetThinkingLevel;
	const targetHostRow = activeRemoteProbeHostId
		? (connTargets.find(row => row.id === activeRemoteProbeHostId) ?? null)
		: null;
	// Only surface the floating banner when user action is needed (missing models or
	// connection error); routine checking/ready states stay silent to avoid welcome clutter.
	const showTargetHostBanner =
		targetHostRow &&
		targetHostProbe?.hostId === targetHostRow.id &&
		(targetHostProbe.status === "no-models" || targetHostProbe.status === "error");
	const targetHostBanner = showTargetHostBanner ? (
		<div
			className="gui-target-host-banner"
			role="status"
			aria-live="polite"
			data-tone={targetHostProbe.status}
			data-float={!store ? "true" : undefined}
			data-target-host-banner={targetHostRow.id}
		>
			<Icon name={hostIconName(targetHostRow.kind)} className="h-3.5 w-3.5 flex-none opacity-80" />
			<span className="min-w-0 flex-1 truncate">
				{targetHostProbe.status === "no-models"
					? t("multiHost.targetNoModels", { host: targetHostRow.label })
					: t("multiHost.targetProbeFailed", {
							host: targetHostRow.label,
							error: targetHostProbe.error ?? "",
						})}
			</span>
			{targetHostProbe.status === "no-models" && (
				<button
					type="button"
					className="gui-target-host-banner-btn gui-target-host-banner-btn--primary"
					disabled={targetHostProbe.syncing === true}
					onClick={() => void syncApiKeysToTarget(targetHostRow.id)}
				>
					{targetHostProbe.syncing ? t("multiHost.syncKeysSyncing") : t("multiHost.syncKeysAction")}
				</button>
			)}
			{targetHostProbe.status === "error" && (
				<button
					type="button"
					className="gui-target-host-banner-btn"
					onClick={() => void probeTargetHostModels(targetHostRow.id)}
				>
					{t("multiHost.syncKeysRetry")}
				</button>
			)}
			{!store && (
				<button type="button" className="gui-target-host-banner-btn" onClick={() => setPendingTargetHostId(null)}>
					{t("settings.thisComputer")}
				</button>
			)}
		</div>
	) : null;
	const webGatewayViewer = webGateway?.scope === "viewer";
	const sessionReadOnly = selectedIsAdvisor || webGatewayViewer;
	const webGatewayViewerBanner = webGatewayViewer ? (
		<div className="gui-target-host-banner" role="status" aria-live="polite" data-tone="ready">
			<span className="min-w-0 flex-1 truncate">{t("shell.webGatewayViewerBanner")}</span>
		</div>
	) : null;
	const connectionBanners = (
		<>
			{webGatewayViewerBanner}
			{targetHostBanner}
		</>
	);
	// ── Mini chat window (?mini=1): the SAME boot/connect/session wiring,
	// rendered as a chat-only surface — a slim drag strip on top, then
	// ChatView full-bleed (transcript + composer, no sidebar/header).
	if (isMini) {
		const miniTitle = ((): string => {
			if (!store) return t("settings.musepi");
			const snap = store.getSnapshot();
			const first = snap.entries.find(
				e => e.type === "message" && (e as { message?: { role?: string } }).message?.role === "user",
			);
			if (first) {
				const content = (first as { message?: { content?: unknown } }).message?.content;
				if (typeof content === "string" && content.trim()) return content.trim().slice(0, 40);
			}
			return snap.state?.cwd?.split("/").pop() ?? t("settings.session2");
		})();
		return (
			<>
				<div className="gui-shell gui-shell--mini">
					{error && (
						<div className="gui-error gui-error-toast" role="alert">
							<span className="gui-error-toast-text">{error}</span>
							<button
								type="button"
								className="gui-error-toast-x"
								title={t("settings.dismiss")}
								aria-label={t("settings.dismiss")}
								onClick={() => setError(null)}
							>
								<Icon name="close" className="h-3 w-3" />
							</button>
						</div>
					)}
					{/* Window chrome: slim band (traffic lights ride above it at
					 * x16,y17) with the session title small. The band's leading inset
					 * is the macOS traffic-light reservation. */}
					<div className="gui-mini-drag" aria-hidden data-gui-window-drag="band">
						<span className="gui-mini-title">{miniTitle}</span>
					</div>
					<div className="gui-mini-chat relative flex min-h-0 min-w-0 flex-1 flex-col">
						{connectionBanners}
						<SlotComponentHost
							slot={MAIN_SLOT}
							entryKey={MAIN_CONVERSATION_KEY}
							rpc={effectiveSessionRpc}
							registryRpc={uiRpc}
							fallback={<ChatBootPlaceholder />}
							chatView={{
								renderBotManagePane: props => <BotManagePane {...props} />,
								renderComposer: props => <Composer {...props} />,
								useExtensionScrollbarSkins,
								store,
								// Null only while a pending non-local target connects; welcome hooks guard !rpc so local data never leaks.
								rpc: effectiveSessionRpc as RpcClient,
								registryRpc: uiRpc,
								connectionState: status,
								onReconnect: () => void boot(),
								readOnly: sessionReadOnly,
								mini: true,
								onAddProvider: () => openSettings("providers"),
								onOpenSettings: openSettings,
								onSend: (text, images, deliverAs, displayContext, videos, parentId, correlation) =>
									void sendPrompt(
										text,
										images,
										undefined,
										deliverAs,
										displayContext,
										videos,
										parentId,
										correlation,
									),
								onStop: stop,
								onDecideApproval: decideApproval,
								onAllowApprovalForSession: allowApprovalForSession,
								onAlwaysAllowApproval: alwaysAllowApproval,
								onForkSession: async forkId => {
									await refreshSessions(rpc);
									await openSession(forkId);
								},
								modes: welcomeModes,
								agentPreset: welcomeModeId,
								onModeChange: setWelcomeModeId,
								memoryMode: welcomeMemoryMode,
								onMemoryModeChange: changeWelcomeMemoryMode,
								onDesignSubmit: submitCreationSession,
								defaultModelId,
								presetThinkingLevel,
								busy: status === "connecting",
								paused: pauseInfo.sessionId === selectedId && pauseInfo.paused,
								pausedAt: pauseInfo.sessionId === selectedId ? pauseInfo.pausedAt : null,
								onResume: () => void togglePause(),
								project,
								onProject: action => {
									if (action === "remote") {
										setConnectOpen(true);
									} else if (action === "add") {
										addProject();
									} else if (action === "none") {
										setProject(null);
										localStorage.removeItem("musepi-gui-project");
									} else {
										setProject(action);
										localStorage.setItem("musepi-gui-project", action);
									}
								},
								daemonUrl: url,
								remoteHosts: hosts,
								activeTargetId: !store && pendingTargetHostId ? pendingTargetHostId : activeTargetId,
								switchingDeviceId: switchingTargetId,
								onSwitchDevice: selectComposerDevice,
								onAddDevice: () => requestRemoteAccess(() => setInstanceManagerOpen(true)),
								onSubmitNewSession: (text, opts) => void submitNewSession(text, opts),
								rightPanelOpen: false,
								terminalOpen: false,
								focusMode,
								onToggleFocus: () =>
									withViewTransition(() => setFocusMode(v => !v), {
										surfaceOnly: true,
										extraClass: "gui-vt-focus",
									}),
								reminders,
								onSelectReminder: id => void openSession(id),
								onMarkAllRead: markAllRead,
								sessionLoading: sessionLoadingStage === "skeleton",
								sessionLoadingStage,
								asks: activeAsks,
								onAskAnswer: answerAsk,
								mcpAuth: activeMcpAuth,
								onMcpAuthAuthorize: authorizeMcp,
								onMcpAuthCancel: cancelMcpAuth,
								onMcpAuthDismiss: dismissMcpAuth,
								onOpenSettingsSection: openSettings,
							}}
						/>
					</div>
					<ConnectDialog
						open={connectOpen}
						onClose={() => setConnectOpen(false)}
						rpc={rpc}
						catalog={hostCatalog}
						onOpenWorkspace={handleOpenRemoteWorkspace}
					/>
				</div>
				{splashLayer}
			</>
		);
	}

	/** App rail (two-tier shell): the permanent destination column left of the
	 *  panel. Each destination owns what the panel shows — 首页 the session
	 *  list, 设置 the settings nav, page destinations their own surface — so a
	 *  flat predicate over the mutually exclusive view flags is enough to name
	 *  the current one. 新建 / 搜索 stay in the panel: they are actions, not
	 *  destinations, and had been duplicated here. */
	const peekOpen = peekEligible && peekHovered && activePanelId !== null;

	// Plugin destinations select their own panel; the chat column keeps the
	// helper surface (chat). Clearing the four built-in page flags is what makes
	// "the plugin destination is current" true for every predicate below.
	const selectContributedDestination = (id: string): void => {
		dismissPeek();
		// The pr-board destination is plugin-registered but owns the whole
		// column (its keyed main page), not a second-tier panel: selecting it
		// swaps through the same viewSwap the deleted built-in decoration used,
		// and the swap commits the contributed latch together with the page flag
		// so the rail item (which resolves active/onSelect from the contributed
		// fallback decoration) reads current the moment the page lands.
		if (id === MAIN_PRBOARD_KEY) {
			// The latch is committed WITH the page flag after the leave frame
			// (targetId), so the outgoing lane stays on screen while it blurs out
			// and the rail row reads active the moment the page lands.
			viewSwapRef.current("prboard", MAIN_PRBOARD_KEY);
			revealSidePanel();
			return;
		}
		closeSettings();
		viewSwapRef.current("chat");
		setContributedDestinationId(id);
		revealSidePanel();
	};
	selectContributedRef.current = selectContributedDestination;
	/** Built-in destinations as plain data, so a plugin contribution can be
	 *  merged over them by id (`mergeDestinations`). `order` keeps the groups
	 *  apart: primary destinations first, the notification inbox last. */
	const builtinDestinations: ExtensionDestination[] = [
		{ id: "home", label: "rail sessions", icon: "chat-1", panelId: "home", order: 0 },
		...(scheduledAvailable
			? [
					{
						id: "scheduled",
						label: "settings.scheduledTasks",
						icon: "calendar-schedule",
						panelId: "scheduled",
						order: 10,
					},
				]
			: []),
		...(boardAvailable ? [{ id: "board", label: "settings.board", icon: "layout-column", order: 20 }] : []),
		// prboard is plugin-registered (destinations.register in its own
		// package, order 30): the rail item arrives with the contributed
		// merge and disappears with the plugin — no host row to gate here.
		// Library page (left rail 资料库): apps, boards, artifacts, files and
		// skills in one catalogue. The right panel's artifacts tab keeps its own
		// "产物" label; this destination is the full library.
		{ id: "artifacts", label: "tools.library", icon: "stack", order: 35 },
		// Capability center is gated on plugin availability, so it joins the rail
		// at runtime instead of rendering a dead destination.
		...(capabilityAvailable
			? [{ id: "capability", label: "tools.capabilityCenter", icon: "star", panelId: "capability", order: 40 }]
			: []),
	];
	/** Built-in presentation the wire descriptor cannot carry: icon geometry and
	 *  selection/unread behaviour stay host-owned; the descriptor owns `panelId`
	 *  (and id/label/icon), so the join cannot drop one side. */
	const builtinDecorations: Record<string, RailItemDecoration> = {
		home: {
			// Named for what it shows: the session list, not a marketing "home".
			morphIcon: { idle: HouseNode, current: HousePlus },
			active: !pageDestinationActive && !settingsActive && contributedDestinationId === null,
			onSelect: () => {
				closeSettings();
				viewSwapRef.current("chat");
				// Leaving a plugin lane is part of going home: `viewSwap` clears
				// the latched destination only when it swaps a BUILT-IN page, and
				// the lane is not one — without this the rail kept the bot lane
				// selected and the column kept the lane's empty state, so 会话
				// appeared to do nothing at all.
				setContributedDestinationId(null);
				// Going home restores the workbench's own scene (bot-lane-open):
				// the coder chat it last showed, or the welcome page when it
				// showed none. It used to land on the newest coder chat by
				// timestamp — cold-opening a session nobody had activated and
				// stalling the switch — and parked a bot transcript in the
				// workbench when the workbench had been left empty. A coder
				// chat already showing (or a fresh pick not yet published)
				// is the person's own place: leave it.
				if (selectedLaneKind === "lane" || selectedId === null) {
					const scene = resolveLandingScene(interfaceScenesRef.current.coder, rememberedSessionExists);
					if (scene.kind === "session") {
						if (scene.id !== selectedId) void openSession(scene.id);
					} else if (selectedLaneKind === "lane") {
						startNewTask();
					}
				}
				revealSidePanel();
			},
		},
		scheduled: {
			morphIcon: { idle: ListTodo, current: CalendarClock },
			active: scheduledOpen,
			/** A scheduled task just finished — the rail dot replaces the old
			 *  sidebar glow row (that menu row now lives in the rail). */
			unread: cronGlow,
			onSelect: () => {
				viewSwapRef.current("scheduled");
				revealSidePanel();
			},
		},
		board: {
			morphIcon: { idle: LayoutDashboard, current: LayoutPanelTop },
			active: boardOpen,
			onSelect: () => viewSwapRef.current("board"),
		},
		artifacts: {
			// W456: the 产物 rail row morphs like the other destinations (idle
			// stack → lifted layers) instead of standing as a static glyph.
			morphIcon: { idle: Layers, current: Layers2 },
			active: artifactsOpen,
			onSelect: () => viewSwapRef.current("artifacts"),
		},
		capability: {
			morphIcon: { idle: Star, current: Sparkles },
			active: capabilityOpen,
			onSelect: () => {
				setCapabilityTab("skills");
				viewSwapRef.current("capability");
				revealSidePanel();
			},
		},
	};
	const railDestinations: RailItem[] = railDestinationsFrom(
		builtinDestinations,
		contributedDestinations,
		builtinDecorations,
		contributedDestinationId,
		selectContributedDestination,
	);
	// The user picture replaced the rail's settings gear: the gear was a
	// single-purpose button for a menu of account/session actions, so the
	// picture now owns that slot and the menu (Settings / shortcuts / session
	// share / workspace remote access / disconnect). Remote
	// access keeps BOTH entrances: the session share needs an open session,
	// while the workspace share (mobile/browser join links) must work on the
	// welcome page, so they stay separate rows. One permanent entry, no
	// duplicated gear — it renders in every shape, so settings and remote
	// access stay reachable with no session. Instance status and host
	// switching deliberately do NOT live here: they seat in the header pill
	// (`instanceControl` below), named on every session; folding them into
	// this menu buried them behind the avatar, and keeping both seats would
	// list the same hosts from two adjacent popovers again.
	const railAccount = (
		<UserAccountButton
			rpc={rpc ?? null}
			cwd={sessionMeta.get(selectedId ?? "")?.cwd || project || ""}
			connected={status === "open"}
			onOpenSettings={openSettings}
			onOpenShortcuts={() => setShortcutsOpen(true)}
			onDisconnect={disconnect}
			disconnectLabel={webGateway?.authRequired ? t("shell.webGatewaySignOut") : undefined}
		/>
	);
	// The instance seat: ONE mount, in GuiHeader's leading row. In empty multi-host
	// state it reports overall host pool health instead of mirroring the composer's
	// pending target dropdown; inside an open remote session it names that session's host.
	const effectiveHostId = selectedId && sessionHostMap[selectedId] ? sessionHostMap[selectedId]! : activeTargetId;
	const effectiveHostConnected =
		effectiveHostId === activeTargetId
			? status === "open"
			: (effectiveHostId !== null && poolStates[effectiveHostId] === "open") ||
				(targetHostProbe?.hostId === effectiveHostId &&
					(targetHostProbe.status === "ready" || targetHostProbe.status === "no-models"));
	const effectiveHostConnecting =
		effectiveHostId === activeTargetId
			? status === "connecting"
			: Boolean(
					effectiveHostId &&
					(poolStates[effectiveHostId] === "connecting" ||
						(targetHostProbe?.hostId === effectiveHostId && targetHostProbe.status === "checking")),
				);
	const multiHostSummaryLabel = (() => {
		if (store || connTargets.length <= 1) return undefined;
		let online = 0;
		for (const target of connTargets) {
			if (target.id === activeTargetId) {
				if (status === "open") online += 1;
				continue;
			}
			if (
				poolStates[target.id] === "open" ||
				managedStatuses[target.id]?.status === "running" ||
				multiHostIndex[target.id]?.state === "online"
			) {
				online += 1;
			}
		}
		return t("multiHost.poolSummary", { online, total: connTargets.length });
	})();
	const effectiveHostUrl =
		effectiveHostId === activeTargetId
			? url
			: (preparedTargetConnRef.current.get(effectiveHostId ?? "")?.url ??
				connTargets.find(row => row.id === effectiveHostId)?.url ??
				url);
	const handleReconnectActiveHost = (): void => {
		if (effectiveHostId && effectiveHostId !== activeTargetId) {
			targetHostModelsCacheRef.current.delete(effectiveHostId);
			nodePoolRef.current?.disconnect(effectiveHostId);
			void probeTargetHostModels(effectiveHostId);
			void refreshSecondaryHost(effectiveHostId);
			return;
		}
		void boot();
	};
	const instanceControl = (
		<InstanceButton
			rpc={effectiveHostId === activeTargetId ? (rpc ?? null) : (effectiveSessionRpc ?? null)}
			connected={effectiveHostConnected}
			connecting={effectiveHostConnecting}
			summaryLabel={multiHostSummaryLabel}
			daemonUrl={effectiveHostUrl}
			hosts={hosts}
			activeTargetId={effectiveHostId}
			switchingTargetId={switchingTargetId}
			onSwitchHost={switchHost}
			onRemoveHost={removeHost}
			onReconnect={handleReconnectActiveHost}
			onOpenManager={() => requestRemoteAccess(() => setInstanceManagerOpen(true))}
			onOpenRemoteAccess={() => openRemoteAccess("workspace")}
			onOpenDisclaimer={viewRemoteDisclaimer}
			onOpenSettings={() => openSettings()}
		/>
	);
	/** The getting-started capsule rides at the rail's bottom edge, above the
	 *  footer actions: a vertical pill (ring + count) in the narrow rail, a
	 *  labelled pill in the wide one. It mounts only while the plugin panel
	 *  resolves and the entry is not hidden; the popover it opens floats
	 *  above the capsule and never displaces the second-tier column. */
	const gettingStartedCapsule = gettingStartedContribution && !gettingStartedSummary.dismissed && (
		<GettingStartedCapsule
			done={gettingStartedSummary.done}
			total={gettingStartedSummary.total}
			streakCurrent={gettingStartedSummary.streakCurrent}
			pending={gettingStartedSummary.done < gettingStartedSummary.total}
			open={gettingStartedOpen}
			onOpenChange={setGettingStartedOpen}
			expanded={railExpanded}
		>
			<SlotComponentMount item={gettingStartedContribution} rpc={rpc} />
		</GettingStartedCapsule>
	);
	/** The rail's footer keeps no instance trigger of its own: that seat
	 *  moved to the header pill, leaving the account row as the one
	 *  permanent rail control and the community line below it. */
	const railFooter = <RailUpdateButton />;

	// One fold/expand toggle for every destination that owns a second-tier
	// panel (home, task center, capability center, contributed panes). While
	// the panel is folded the toggle keeps its fixed rect over the freed
	// column (the reference session-list toggle's stable-pane behavior), so
	// the main column marks itself folded for the page header's leading lane
	// reservation — `data-side-folded` is true only while the toggle is
	// actually the collapsed-panel expander (not on destinations without a
	// panel, not in the settings shell, not behind the narrow drawer).
	const toggleShown = !pageDestinationActive || secondTierPanelVisible;
	const foldedToggleLane = toggleShown && sideCollapsed && !sidebarDrawer && !narrowSidebarOpen && !settingsActive;

	return (
		<>
			<div
				className="gui-shell"
				ref={shellRootRef}
				data-ui-ready={revealShell ? "true" : "false"}
				inert={!revealShell ? true : undefined}
				aria-hidden={!revealShell ? "true" : undefined}
				style={
					{
						"--gui-side-w": `${sideWidth}px`,
					} as CSSProperties
				}
			>
				{error && (
					<div className="gui-error gui-error-toast" role="alert">
						<span className="gui-error-toast-text">{error}</span>
						<button
							type="button"
							className="gui-error-toast-x"
							title={t("settings.dismiss")}
							aria-label={t("settings.dismiss")}
							onClick={() => setError(null)}
						>
							<Icon name="close" className="h-3 w-3" />
						</button>
					</div>
				)}
				{/* 工作区常驻挂载:设置壳层以槽位替换方式占用侧栏槽 + 聊天列
				 * (2026-09-24 起不再整层覆盖工作区),侧栏与聊天列各自的 keeper
				 * 只隐藏(display:none)不卸载——返回时长会话的 ChatView/转录/
				 * 虚拟列表状态与侧栏展开态全部保留,不再整树重挂、重新订阅、
				 * 重新物化上万条 entry。设置壳层自身仍按 blur-out/blur-in 进出。 */}
				<div className="gui-workspace-keeper gui-workspace-keeper--enter">
					{/* Immersive shell: a full-width toolbar riding
					 * the top edge, the three panes below it sharing its surface
					 * (no divider, same frosted tint). */}
					<div
						className="gui-main relative flex min-h-0 flex-1"
						data-narrow-sidebar={sidebarDrawer ? "true" : undefined}
						data-side-folded={foldedToggleLane ? "true" : undefined}
					>
						{/* Two-tier left column: the rail is a real flex child (not an
						 * overlay), so the panel slot and the chat column are pushed
						 * right by exactly its width — the same geometry ChatGPT's
						 * desktop shell uses. Keeping it outside the side-keeper means
						 * it also survives the settings round-trip, when the sidebar
						 * itself is display:none. */}
						{/* Software top title band (W441): one window-wide drag
						 * region across the top chrome row for every destination.
						 * It paints behind the header (z 6) and header-menu controls
						 * (z 50), so buttons/tabs/title/command/instance controls
						 * keep their own no-drag boxes and stay clickable; the blank
						 * chrome left of the chat header and above the rail/panels
						 * moves the window. Panel headers (`.gui-pane-drag`) are
						 * deliberately NOT drag regions. */}
						<div className="gui-window-titleband" aria-hidden data-gui-window-drag="band" />
						{/* The gutter strip between the top band and the rail card
						 * (W436): the header row is covered by the full-width band
						 * above; this covers only the gutter the rail starts below. */}
						<div className="gui-rail-titleband" aria-hidden data-gui-window-drag="band" />
						<AppRail
							destinations={railDestinations}
							account={railAccount}
							footerActions={
								<>
									{gettingStartedCapsule}
									{railFooter}
								</>
							}
							panelAvailable={(!pageDestinationActive || secondTierPanelVisible) && !settingsActive}
							onTogglePanel={toggleSidebar}
							onPeekPanel={peekEligible ? openPeek : undefined}
							onPeekEnd={peekEligible ? closePeek : undefined}
							// Closes the rail, below the account: the GitHub mark, then
							// star and issues on one line.
							community={<RailCommunityLinks expanded={railExpanded} />}
							expanded={railExpanded}
							onToggleExpanded={toggleRailExpanded}
							customizable={{
								pinnedIds: railPinnedIds ?? new Set(railDestinations.map(d => d.id)),
								onTogglePin: id => {
									setRailPinnedIds(current => {
										const next = new Set(current ?? railDestinations.map(d => d.id));
										if (next.has(id)) next.delete(id);
										else next.add(id);
										try {
											localStorage.setItem(RAIL_PINNED_STORAGE_KEY, JSON.stringify([...next]));
										} catch {
											// storage unavailable — pin choice is cosmetic
										}
										return next;
									});
								},
							}}
						/>
						{narrowSidebarOpen && (
							<button
								type="button"
								className="gui-sidebar-drawer-backdrop"
								aria-label={t("transcript.closeSidebar")}
								tabIndex={-1}
								onClick={() => setNarrowSidebarOpen(false)}
							/>
						)}
						{/* Sidebar keeper: display:none (not unmount) while the settings
						 * shell occupies the sidebar slot — expanded groups / tab state
						 * survive the settings round-trip. Narrow windows use the same
						 * mounted sidebar as a drawer instead of deleting its content. */}
						<div
							id="gui-sidebar-list-region"
							className={[
								"gui-side-keeper",
								shell.sideKeeperHidden ? "gui-side-keeper--hidden" : "",
								narrowSidebarOpen ? "gui-side-keeper--drawer-open" : "",
								peekEligible ? "gui-side-keeper--peek" : "",
							]
								.filter(Boolean)
								.join(" ")}
							// One authority for which mounted pane is visible: the
							// docked destination, or the panel owned by the hovered
							// rail button. CSS never guesses from destination flags.
							data-panel={activePanelId ?? undefined}
							data-capsule={sideCollapsed && !peekOpen && !narrowSidebarOpen ? "true" : undefined}
							data-docked-panel={togglePanelId ?? undefined}
							data-peek={peekEligible ? "true" : undefined}
							data-peek-open={peekOpen ? "true" : undefined}
							onPointerEnter={peekEligible ? holdPeek : undefined}
							onPointerLeave={peekEligible ? closePeek : undefined}
							onClickCapture={event => {
								if (narrowSidebarOpen && event.target instanceof Element && event.target.closest("button")) {
									setNarrowSidebarOpen(false);
								}
								if (event.target instanceof Element && event.target.closest(".gui-sidebar-toggle")) return;
								// Using a hover-peeked pane IS the commit gesture: the
								// floating pane belongs to a destination whose page is not
								// mounted, so the row's nav action would reach no subscriber
								// and the click would appear dead. Open that destination
								// first (capture runs before the row handler; state batches
								// until the event ends, so the click still lands correctly).
								if (!peekOpen || activePanelId === null) return;
								const peeked = railDestinations.find(item => item.panelId === activePanelId);
								if (!peeked) return;
								if (peeked.active) revealSidePanel();
								else peeked.onSelect();
							}}
						>
							{/* The side resizer lives INSIDE the keeper, so it is positioned
							 * against the panel card's own right edge (`left: 100%` + half
							 * the gap) instead of re-deriving that edge from rail/side/gutter
							 * tokens, and it hides together with the keeper (settings) and
							 * fades together with the active pane (page switch, peek). */}
							{!sideCollapsed && !shell.sideKeeperHidden && (
								<div
									className="gui-resize-x gui-resize-x--side"
									role="separator"
									aria-orientation="vertical"
									aria-label={t("settings.resizeSidebar")}
									tabIndex={0}
									{...sideResizeDrag}
									onKeyDown={e => {
										if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
										e.preventDefault();
										nudgeSideWidth(e.key === "ArrowLeft" ? -1 : 1, e.shiftKey);
									}}
									onDoubleClick={() => writeSideWidth(SIDE_WIDTH_DEFAULT)}
								>
									<SplitterGrip />
								</div>
							)}
							{toggleShown && (
								<SidebarToggleButton
									collapsed={sideCollapsed}
									panelId={togglePanelId}
									onToggle={toggleSidebar}
									sessions={recentSessions}
									selectedId={selectedId}
									onSelectSession={id => void openSession(id)}
									onNewSession={startNewTask}
								/>
							)}
							{/* Built-in panes take their width from `--gui-side-w` on the
							 * keeper (gui-side-panel.css), so they receive no width prop
							 * here — the inline width was always overridden by that
							 * variable's !important, and passing it only re-rendered
							 * every pane per width commit. Slot mounts below keep the
							 * width prop: it is part of the contributed-pane contract. */}
							<SessionSidebar
								nodes={tree}
								sessionMeta={sessionMeta}
								selectedId={sidebarFocusedSessionId}
								visibleSessionIds={sidebarVisibleSessionIds}
								savedSplitSessionIds={savedSplitSessionIds}
								rpc={uiRpc ?? undefined}
								onSelect={selectSession}
								onPrefetchSession={prefetchSession}
								onNewSession={startNewTask}
								onNewSessionInProject={cwd => {
									void createSession({ cwd });
								}}
								onOpenConnect={() => setConnectOpen(true)}
								onRenameSession={renameSession}
								onReloadSession={reloadSession}
								onForkSession={forkSession}
								onQuickReply={quickReply}
								onOpenSearch={openPalette}
								onOpenMiniChat={openMiniChatFor}
								onSplitRight={id => handleSplitSession(id, "right")}
								onSplitDown={id => handleSplitSession(id, "bottom")}
								unread={unreadSessions}
								failed={failedSessions}
								onToggleUnread={toggleUnread}
								onAddProject={() => {
									addProject();
								}}
								onImportSessions={() => setImportOpen(true)}
								modeCatalog={welcomeModes}
								collapsed={peekOpen || narrowSidebarOpen ? false : sideCollapsed}
								onDeleteArchived={deleteSession}
								onDeleteSession={deleteSession}
								onExportSession={exportSessionById}
								onRetitleSession={retitleSessionById}
								onProjectsLoaded={handleActiveProjectsLoaded}
								activeHostBadge={activeHostBadge}
								secondaryHosts={secondaryHostSections}
								projectBindings={projectBindings}
								locationTargets={locationTargets}
								onOpenRemoteSession={openRemoteSession}
								onEnsureRemoteSession={ensureRemoteSessionHost}
								onNewSessionOnHost={newSessionOnHost}
								onRefreshHost={hostId => void refreshSecondaryHost(hostId)}
								onSetProjectLocation={({ name, root, targetHostId }) => {
									const target = connTargetsRef.current.find(row => row.id === targetHostId);
									if (!target) return;
									const existing = findProjectBinding(projectBindings, name, target.id);
									const defaultPath =
										existing?.path ??
										(target.kind === "wsl"
											? (() => {
													const mapped = resolveWorkspacePathForTarget(root, target);
													return mapped.ok && mapped.translated ? mapped.path : "";
												})()
											: "");
									setLocationGuide({
										projectName: name,
										defaultPath,
										host: {
											id: target.id,
											label: target.label,
											kind: target.kind,
											...(target.distro ? { distro: target.distro } : {}),
										},
									});
								}}
							/>
							{/* Task center's left panel occupies the SAME slot as the
							 * session list. Both stay mounted: `data-panel` swaps which
							 * one is visible, so expanded session groups, the panel's
							 * search text and the selected task survive destination
							 * changes. A column inside ScheduledTasksPage disappears
							 * on the empty state and sits right of the slot — the old
							 * bug. The Cordis plugin owns the panel outright; no
							 * contribution, no panel (the destination gates separately). */}
							{scheduledPanelContribution ? (
								<SlotComponentMount
									item={scheduledPanelContribution}
									rpc={rpc}
									collapsed={peekOpen || narrowSidebarOpen ? false : sideCollapsed}
									width={sideWidth}
								/>
							) : null}
							{/* Capability center's three destinations moved OUT of the page
							 * header into this slot (2026-11-08): rail → one panel → one
							 * content column, the same two-tier geometry as 首页 / 任务中心.
							 * All three panes stay mounted so search text, the selected tab
							 * and expanded session groups survive destination changes and
							 * hover-peek. Plugin-owned outright; no contribution, no panel. */}
							{capabilityPanelContribution ? (
								<SlotComponentMount
									item={capabilityPanelContribution}
									rpc={rpc}
									collapsed={peekOpen || narrowSidebarOpen ? false : sideCollapsed}
									width={sideWidth}
								/>
							) : null}
							{/* Plugin destinations' own panes (`sidebar.panel.<id>`), the
							 * open-ended third case: the id is each destination's
							 * `panelId`, so no host rule enumerates plugin ids. Every
							 * contribution stays mounted (W304 resident, like the
							 * built-ins); `data-panel` + `data-contributed-panel`
							 * decide which one the stylesheet promotes. No built-in
							 * fallback exists — the rail row leaves with the plugin,
							 * and 首页 brings the session list back. */}
							{residentContributedPanels.map(panel => (
								<div
									key={`${panel.extensionId ?? panel.slot}:${panel.panelId}`}
									data-contributed-panel={panel.panelId}
									data-promoted={panel.promoted ? "true" : undefined}
								>
									<SlotComponentMount
										item={panel}
										rpc={uiRpc}
										multiHost={multiHostSlotContract}
										// The host's open session: the bot lane uses it to mark
										// the bot whose conversation is actually open, instead of
										// lighting a tile on a landing page with no chat behind it.
										sessionId={selectedId}
										collapsed={peekOpen || narrowSidebarOpen ? false : sideCollapsed}
										width={sideWidth}
										onExpandPanel={() => toggleSidebar()}
										// A contributed pane that starts a conversation must be able to
										// OPEN it: without this a lane like the bot column could only
										// tell the user to go find the session. The host owns session
										// switching, so it hands the pane the same opener the sidebar uses.
										onOpenSession={openSessionFromLane}
										// bot.delete tears the session down on the daemon; the lane then
										// asks the host to drop the matching header tab.
										onCloseSession={handleCloseTab}
									/>
								</div>
							))}
						</div>
						{settingsActive && (
							/* Settings nav slot: the sidebar slot's stand-in while the
							 * settings shell is active. SettingsView portals its nav
							 * column in here (id is the lookup key), so the settings
							 * navigation occupies the sidebar's geometry — same width
							 * language, same position — instead of a second nav column
							 * floating inside the chat area. The wrap owns the seam:
							 * the sidebar resizer lives inside the (hidden) keeper, so
							 * settings gets the same grip on its own right edge, driven
							 * by the same sideWidth state. */
							<div className="gui-settings-nav-wrap">
								<div
									id="gui-settings-nav-slot"
									className={
										shell.navSlotLeaving ? "gui-settings-nav-slot gui-slot-leave" : "gui-settings-nav-slot"
									}
									/* Window band: the portalled nav starts below this slot's
									 * top padding, so this strip — not the nav column — is the
									 * part above 返回 / 搜索 that moves the window. The band and
									 * the nav column's opt-out both live in gui-window-drag.css.
									 * Expanded width comes from `--gui-side-w` in the sheet
									 * (gui-board.css) so the slot tracks the seam drag
									 * transiently like every built-in pane; only the
									 * collapsed 256px is inline, overriding the variable. */
									style={sideCollapsed ? { width: 256 } : undefined}
								/>
								{!sideCollapsed && (
									<div
										className="gui-resize-x gui-resize-x--side"
										role="separator"
										aria-orientation="vertical"
										aria-label={t("settings.resizeSidebar")}
										tabIndex={0}
										{...sideResizeDrag}
										onKeyDown={e => {
											if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
											e.preventDefault();
											nudgeSideWidth(e.key === "ArrowLeft" ? -1 : 1, e.shiftKey);
										}}
										onDoubleClick={() => writeSideWidth(SIDE_WIDTH_DEFAULT)}
									>
										<SplitterGrip />
									</div>
								)}
							</div>
						)}
						<div
							className="gui-chat-col relative flex min-w-0 flex-1 flex-col"
							data-empty-home={selectedId === null ? "true" : undefined}
							data-workbench-split={isSplitActive ? "true" : undefined}
						>
							{/* The shared header is RESIDENT above the keeper/settings
							 * siblings: one topbar for every surface (48px drag band,
							 * instance pill, bell, window-button avoidance) in the chat
							 * column and the settings shell alike. Only the surface
							 * below swaps — the keeper hides it (display:none, not
							 * unmount) while settings fills the column, so the
							 * transcript/virtual-list state survives the round-trip. */}
							<SessionTabsWorkbenchContext.Provider value={workbenchContextValue}>
								{(() => {
									const rightDockLifted =
										!rightCollapsed &&
										!shell.chatColKeeperHidden &&
										!settingsOpen &&
										!boardOpen &&
										!scheduledOpen &&
										!capabilityOpen &&
										!prBoardOpen &&
										!artifactsOpen &&
										!notificationsOpen &&
										!(
											contributedDestinationId !== null &&
											(selectedId === null || (contributedDestinationId === "bot" && store === null))
										);
									return (
										<div
											className={`gui-workbench-topbar${isSplitActive ? " gui-workbench-topbar--split" : ""}`}
											data-right-dock-lifted={rightDockLifted ? "true" : undefined}
										>
											{/* DOM order precedes <GuiHeader> so `.gui-header`'s drag band
											 * reclaims any partially scrolled left tab overhang in Electron's
											 * DOM-ordered DraggableRegions collector while keeping
											 * `.gui-header-global-controls` after the slot. Visual order is
											 * owned by `.gui-workbench-topbar > .gui-header { order: -1; }`. */}
											{rightDockLifted && !isSplitActive ? (
												<div
													id="gui-right-panel-head-slot"
													ref={rightHeadSlotRef}
													className="gui-right-panel-head-slot"
												/>
											) : null}
											<GuiHeader
												store={store}
												rpc={rpc}
												sideCollapsed={
													pageDestinationActive && !secondTierPanelVisible
														? false
														: narrowSidebarOpen
															? false
															: sideCollapsed
												}
												panelAvailable={!pageDestinationActive || secondTierPanelVisible}
												// Narrow windows run the sidebar as an overlay drawer: it
												// leaves the flow, so the leading-cluster spacer must not
												// subtract its width there (W438).
												// A contributed destination that has not registered its panel yet
												// leaves the sidebar slot 0px wide: reporting it as docked made the
												// header spacer assume the missing sidebar already covered the
												// leading cluster, so the bot title overlapped the command capsule.
												sidebarDocked={
													!sidebarDrawer &&
													!sideCollapsed &&
													activePanelPresent &&
													(!pageDestinationActive || secondTierPanelVisible)
												}
												settingsActive={settingsActive}
												botLane={botLaneActive}
												// Board / task center / capability / PR / artifacts /
												// notifications / plugin pages own the column with their own
												// workspace header: no session title, switcher or tabs in the
												// topbar there (W438). Empty Home hides the workspace title
												// (`MusePi / Projects`) so the wallpaper breathes cleanly to
												// the top bar; split view hides the duplicate top tab strip
												// because the unified workbench frame owns the single shared
												// header row directly above each split column & right dock.
												pageDestination={
													(pageSurfaceActive && !botLaneActive) ||
													(selectedId === null && !settingsActive && !botLaneActive)
												}
												splitActive={isSplitActive}
												rightDockLifted={rightDockLifted}
												botIdentity={headerBotIdentity}
												paused={pauseInfo.sessionId === selectedId && pauseInfo.paused}
												pausedAt={pauseInfo.sessionId === selectedId ? pauseInfo.pausedAt : null}
												onTogglePause={() => void togglePause()}
												pauseDisabled={selectedId === null}
												sessionInfoOpen={sessionInfo.open}
												onToggleSessionInfo={togglePrimarySessionInfo}
												globalPaused={globalPause.paused}
												onToggleGlobalPause={() => void toggleGlobalPause()}
												onNewSession={startNewTask}
												onNavigateProjectHome={navigateToProjectHome}
												onOpenSettings={openSettings}
												onToggleSidebar={toggleSidebar}
												onToggleRightPanel={toggleRightPanel}
												onToggleFocusMode={() =>
													withViewTransition(() => setFocusMode(v => !v), {
														surfaceOnly: true,
														extraClass: "gui-vt-focus",
													})
												}
												onOpenShortcuts={() => setShortcutsOpen(true)}
												onOpenSearch={openPalette}
												terminalOpen={bottomTerminal}
												onToggleTerminal={toggleTerminalDock}
												project={project}
												onAddProject={addProject}
												onRenameSession={renameSession}
												sessionLabel={activeSessionLabel}
												remote={activeSessionRemote}
												onOpenCollab={() => openRemoteAccess("session")}
												onDeleteSession={deleteSession}
												onSplitRight={
													selectedId ? () => handleSplitSession(selectedId, "right") : undefined
												}
												onSplitDown={
													selectedId ? () => handleSplitSession(selectedId, "bottom") : undefined
												}
												instanceControl={instanceControl}
												onGoBack={goNavBack}
												onGoForward={goNavForward}
												canGoBack={canGoBackInHistory(navHistory)}
												canGoForward={canGoForwardInHistory(navHistory)}
											/>
										</div>
									);
								})()}
							</SessionTabsWorkbenchContext.Provider>
							<div
								className={
									shell.chatColKeeperHidden
										? "gui-chat-col-keeper gui-chat-col-keeper--hidden"
										: "gui-chat-col-keeper"
								}
							>
								{/* 表面区(会话 / 看板 / 任务中心 / 智能体 / 能力中心):chat
								 * keeper 绝对定位填满本区,alt 页面在流内替换——二者互不争抢
								 * 高度,且 chat 常驻挂载不再卸载。 */}
								<div className="gui-surface-area relative flex min-h-0 flex-1 flex-col">
									{(() => {
										const chatSurface = (
											<SlotComponentHost
												slot={MAIN_SLOT}
												entryKey={MAIN_CONVERSATION_KEY}
												rpc={effectiveSessionRpc}
												registryRpc={uiRpc}
												fallback={<ChatBootPlaceholder />}
												chatView={{
													mini: isSplitActive,
													focusedPanelSessionId: focusedSplitSessionId,
													showPets: !isSplitActive || splitState?.focusedPaneId === "primary",
													renderBotManagePane: props => <BotManagePane {...props} />,
													renderComposer: props => (
														<Composer
															{...props}
															showPets={!isSplitActive || splitState?.focusedPaneId === "primary"}
														/>
													),
													useExtensionScrollbarSkins,
													store,
													// Null only while a pending non-local target connects; welcome hooks guard !rpc so local data never leaks.
													rpc: effectiveSessionRpc as RpcClient,
													registryRpc: uiRpc,
													connectionState: status,
													onReconnect: () => void boot(),
													readOnly: sessionReadOnly,
													parentSession: activeParentSession,
													onOpenParentSession: id => void openSession(id),
													onOpenSession: id => void openSession(id),
													onSend: (
														text,
														images,
														deliverAs,
														displayContext,
														videos,
														parentId,
														correlation,
													) =>
														void sendPrompt(
															text,
															images,
															undefined,
															deliverAs,
															displayContext,
															videos,
															parentId,
															correlation,
														),
													onStop: stop,
													onDecideApproval: decideApproval,
													onAllowApprovalForSession: allowApprovalForSession,
													onAlwaysAllowApproval: alwaysAllowApproval,
													onForkSession: async forkId => {
														await refreshSessions(rpc);
														await openSession(forkId);
													},
													modes: welcomeModes,
													agentPreset: welcomeModeId,
													onModeChange: id => setWelcomeModeId(id),
													memoryMode: welcomeMemoryMode,
													onMemoryModeChange: changeWelcomeMemoryMode,
													onDesignSubmit: submitCreationSession,
													defaultModelId: effectiveDefaultModelId,
													presetThinkingLevel: effectivePresetThinkingLevel,
													busy: status === "connecting",
													paused: pauseInfo.sessionId === selectedId && pauseInfo.paused,
													pausedAt: pauseInfo.sessionId === selectedId ? pauseInfo.pausedAt : null,
													onResume: () => void togglePause(),
													project,
													onProject: action => {
														if (action === "remote") {
															setConnectOpen(true);
														} else if (action === "add") {
															addProject();
														} else if (action === "none") {
															setProject(null);
															localStorage.removeItem("musepi-gui-project");
														} else {
															setProject(action);
															localStorage.setItem("musepi-gui-project", action);
														}
													},
													daemonUrl: url,
													remoteHosts: hosts,
													activeTargetId:
														!store && pendingTargetHostId ? pendingTargetHostId : activeTargetId,
													switchingDeviceId: switchingTargetId,
													onSwitchDevice: selectComposerDevice,
													onAddDevice: () => requestRemoteAccess(() => setInstanceManagerOpen(true)),
													onSubmitNewSession: (text, opts) => void submitNewSession(text, opts),
													rightPanelOpen: !rightCollapsed,
													onOpenFileInPanel: () => {
														if (rightCollapsedRef.current || rightTargetCollapsedRef.current)
															morphRightCollapsed(false);
													},
													onAddProvider: () => openSettings("providers"),
													onOpenSettings: openSettings,
													onToggleRightPanel: toggleRightPanel,
													onExpandRightPanel: () => {
														if (rightCollapsedRef.current || rightTargetCollapsedRef.current)
															morphRightCollapsed(false);
													},
													panelSelectRequest: panelSelect,
													terminalOpen: bottomTerminal,
													onCloseTerminal: closeTerminalDock,
													onToggleTerminal: toggleTerminalDock,
													focusMode,
													onToggleFocus: () =>
														withViewTransition(() => setFocusMode(v => !v), {
															surfaceOnly: true,
															extraClass: "gui-vt-focus",
														}),
													reminders,
													onSelectReminder: id => void openSession(id),
													onMarkAllRead: markAllRead,
													sessionTitle: activeSessionLabel,
													sessionInfoOpen: sessionInfo.open,
													onToggleSessionInfo: sessionInfo.toggle,
													hideSessionInfoToggle: true,
													sessionInfoToggleNonce,
													sessionLoading: sessionLoadingStage === "skeleton",
													sessionLoadingStage,
													asks: activeAsks,
													onAskAnswer: answerAsk,
													mcpAuth: activeMcpAuth,
													onMcpAuthAuthorize: authorizeMcp,
													onMcpAuthCancel: cancelMcpAuth,
													onMcpAuthDismiss: dismissMcpAuth,
													onOpenSettingsSection: openSettings,
													interruptedBanner:
														selectedSessionInterrupted && selectedId ? (
															<div className="gui-interrupted-banner" role="status" aria-live="polite">
																<span className="gui-interrupted-banner-dot" aria-hidden="true" />
																<span className="gui-interrupted-banner-text">
																	上次执行因重启或中断暂停
																</span>
																<div className="gui-interrupted-banner-actions">
																	<button
																		type="button"
																		className="gui-interrupted-banner-btn gui-interrupted-banner-btn--primary"
																		onClick={() => {
																			const targetId = selectedId;
																			setDismissedInterruptedIds(prev => {
																				const next = new Set(prev);
																				next.add(targetId);
																				return next;
																			});
																			void sendPrompt("继续", undefined, targetId);
																		}}
																	>
																		继续执行
																	</button>
																	<button
																		type="button"
																		className="gui-interrupted-banner-btn"
																		aria-label={t("settings.dismiss")}
																		onClick={() => {
																			const targetId = selectedId;
																			setDismissedInterruptedIds(prev => {
																				const next = new Set(prev);
																				next.add(targetId);
																				return next;
																			});
																		}}
																	>
																		{t("settings.dismiss")}
																	</button>
																</div>
															</div>
														) : null,
												}}
											/>
										);
										// Chat 常驻挂载:看板/任务/能力中心打开时 chat 仅
										// display:none,不卸载——返回时会话/转录/虚拟列表状态全保留
										// (此前整树卸载,返回全量重挂重订阅,超长会话卡半天)。
										// 设置外壳是同一 flex 列里的兄弟且同样 flex:1,同时可见会
										// 各占一半高度,所以 keeper 一直隐藏到外壳卸载那一帧才显形。
										// 关闭时看到的是「外壳模糊淡出 → 聊天列出现」,不是交叉淡入;
										// 要叠化就得把外壳改成 absolute 覆盖层,那会在覆盖层下重做一次
										// 内容布局,得不偿失。
										// A contributed destination owns the column only while it has
										// nothing to show there. Once a conversation is open, the
										// reference keeps the lane highlighted in the rail AND
										// shows that conversation in the column — hiding it would
										// make selecting a bot look like it closed the chat. With
										// no session open, the workbench welcome composer must not
										// stand in for the lane: that is the screen that reads as
										// "nothing happened".
										const chatKeeperHidden =
											settingsOpen ||
											boardOpen ||
											scheduledOpen ||
											capabilityOpen ||
											prBoardOpen ||
											artifactsOpen ||
											notificationsOpen ||
											(contributedDestinationId !== null &&
												(selectedId === null || (contributedDestinationId === "bot" && store === null)));
										return (
											<>
												<div
													className={
														chatKeeperHidden
															? "gui-chat-keeper gui-chat-keeper--hidden"
															: "gui-chat-keeper gui-chat-keeper--enter"
													}
												>
													<div
														className={
															leavingView === "chat"
																? "gui-view-leave gui-chat-keeper-fill"
																: "gui-chat-keeper-fill"
														}
													>
														{connectionBanners}
														<SessionTabsWorkbenchContext.Provider value={workbenchContextValue}>
															<RegionBoundary scope="session" resetKey={selectedId ?? "none"}>
																{(() => {
																	const primaryPaneHost = getPaneHost("primary");
																	const focusedDockSessionId =
																		focusedSplitSessionId ?? store?.sessionId ?? null;
																	const focusedDockRow = focusedDockSessionId
																		? sessionTabRows.find(r => r.id === focusedDockSessionId)
																		: undefined;
																	const focusedDockLabel =
																		focusedDockSessionId === store?.sessionId
																			? (activeSessionLabel ?? t("settings.session2"))
																			: (focusedDockRow?.label ??
																				recentSessions.find(s => s.id === focusedDockSessionId)
																					?.label ??
																				activeSessionLabel ??
																				t("settings.session2"));
																	const focusedDockHostId = focusedDockSessionId
																		? (sessionHostMap[focusedDockSessionId] ?? null)
																		: null;
																	const focusedDockRemoteCwd =
																		focusedDockSessionId && focusedDockHostId
																			? multiHostIndex[focusedDockHostId]?.sessions.find(
																					s => s.id === focusedDockSessionId,
																				)?.cwd
																			: undefined;
																	const focusedDockCwd =
																		(focusedDockSessionId
																			? sessionMeta.get(focusedDockSessionId)?.cwd
																			: undefined) ||
																		focusedDockRemoteCwd ||
																		store?.cwd ||
																		project ||
																		"";
																	const focusedDockRpc =
																		resolveSessionOwnerRpc({
																			sessionId: focusedDockSessionId,
																			activeTargetId,
																			sessionHostMap,
																			poolStates,
																			getPooledClient: hostId =>
																				(nodePoolRef.current?.getClient(
																					hostId,
																				) as unknown as RpcClient | null) ?? null,
																			fallbackRpc: effectiveSessionRpc,
																		}) ?? effectiveSessionRpc;
																	const openPaneSessionIds = new Set<string>();
																	if (store?.sessionId) openPaneSessionIds.add(store.sessionId);
																	for (const item of splitSideLeaves) {
																		if (item.sessionId) openPaneSessionIds.add(item.sessionId);
																	}
																	const canSplitMore =
																		resolveAlternateSplitCandidate(openPaneSessionIds) !== null;
																	const splitPlacements =
																		isSplitActive && splitState
																			? computeSplitLeafPlacements(splitState.root)
																			: null;
																	const sidebarDockedNow =
																		!sidebarDrawer &&
																		!sideCollapsed &&
																		activePanelPresent &&
																		(!pageDestinationActive || secondTierPanelVisible);
																	const rightDockLifted =
																		!rightCollapsed &&
																		!shell.chatColKeeperHidden &&
																		!chatKeeperHidden;
																	const splitFrameStyle = isSplitActive
																		? ({
																				"--gui-side-w-visible": sidebarDockedNow
																					? "var(--gui-side-w)"
																					: "0px",
																				...(rightCollapsed ? { "--gui-right-dock-w": "44px" } : {}),
																			} as CSSProperties)
																		: undefined;
																	return (
																		<div
																			className="gui-workbench-frame gui-workbench-stage relative flex h-full min-h-0 min-w-0 flex-1 flex-row"
																			data-workbench-frame="true"
																			data-split-active={isSplitActive ? "true" : "false"}
																			data-right-dock-lifted={rightDockLifted ? "true" : "false"}
																			data-empty-home={selectedId === null ? "true" : "false"}
																			style={splitFrameStyle}
																		>
																			<div
																				ref={splitViewportRef}
																				className="gui-workbench-panes relative flex h-full min-h-0 min-w-0 flex-1 flex-col"
																				onDragOverCapture={handleViewportDragOver}
																				onDragLeave={handleViewportDragLeave}
																				onDrop={handleViewportDrop}
																			>
																				{isSplitActive && splitState ? (
																					<SplitPaneContainer
																						root={splitState.root}
																						focusedPaneId={splitState.focusedPaneId}
																						onFocusPane={paneId =>
																							setSplitState(prev =>
																								prev && prev.focusedPaneId !== paneId
																									? { ...prev, focusedPaneId: paneId }
																									: prev,
																							)
																						}
																						onResizeSplit={(splitId, ratio) =>
																							setSplitState(prev =>
																								prev
																									? {
																											...prev,
																											root: setSplitRatio(
																												prev.root,
																												splitId,
																												ratio,
																											),
																										}
																									: null,
																							)
																						}
																						onResetSplit={splitId =>
																							setSplitState(prev =>
																								prev
																									? {
																											...prev,
																											root: resetRatio(prev.root, splitId),
																										}
																									: null,
																							)
																						}
																						onSwapPanes={(paneIdA, paneIdB) =>
																							setSplitState(prev =>
																								prev
																									? {
																											...prev,
																											root: swapPanes(
																												prev.root,
																												paneIdA,
																												paneIdB,
																											),
																										}
																									: null,
																							)
																						}
																						onSplitPane={(paneId, dir) => {
																							const anchorLeaf = findLeafPane(
																								splitState.root,
																								paneId,
																							);
																							const anchorSid =
																								paneId === "primary"
																									? (store?.sessionId ?? null)
																									: (anchorLeaf?.sessionId ?? null);
																							handleSplitSession(anchorSid ?? "", dir, paneId);
																						}}
																						onClosePane={paneId => {
																							setSavedSplitState(null);
																							setSplitState(prev => {
																								if (!prev) return null;
																								const next = closePane(prev.root, paneId);
																								if (countLeafPanes(next) <= 1) return null;
																								const fallbackFocus =
																									collectLeafPanes(next)[0]?.id ?? next.id;
																								return {
																									root: next,
																									focusedPaneId:
																										prev.focusedPaneId === paneId
																											? fallbackFocus
																											: prev.focusedPaneId,
																								};
																							});
																						}}
																						activeDropTarget={
																							tabSplitDrag?.targetPaneId
																								? {
																										paneId: tabSplitDrag.targetPaneId,
																										zone: tabSplitDrag.zone,
																										centerMode: tabSplitDrag.centerMode,
																										label: tabSplitDrag.label,
																										sessionId: tabSplitDrag.tabId,
																									}
																								: null
																						}
																						renderPane={(leaf, ctx) => {
																							const isPrimary = leaf.id === "primary";
																							const targetSessionId = isPrimary
																								? (store?.sessionId ?? leaf.sessionId)
																								: leaf.sessionId;
																							const tabRow = targetSessionId
																								? sessionTabRows.find(
																										r => r.id === targetSessionId,
																									)
																								: undefined;
																							const paneMeta = targetSessionId
																								? sessionMeta.get(targetSessionId)
																								: undefined;
																							const paneCwd = isPrimary
																								? (store?.cwd ??
																									paneMeta?.cwd ??
																									project ??
																									null)
																								: (paneMeta?.cwd ?? project ?? null);
																							const paneProjectLabel = paneCwd
																								? projectName(paneCwd)
																								: t("general.local");
																							const title = isPrimary
																								? (activeSessionLabel ?? t("settings.session2"))
																								: (leaf.label ??
																									tabRow?.label ??
																									paneMeta?.title ??
																									t("general.sideSession"));
																							const panePaused = targetSessionId
																								? isPrimary
																									? pauseInfo.sessionId === targetSessionId &&
																										pauseInfo.paused
																									: sidePausedIds.has(targetSessionId) ||
																										paneMeta?.paused === true
																								: false;
																							const placement = splitPlacements?.get(
																								leaf.id,
																							) ?? {
																								topRow: true,
																								topLeft: false,
																								topRight: false,
																							};
																							const portalKey = isPrimary
																								? "primary"
																								: (leaf.sessionId ?? leaf.id);
																							const promoteSideToMain = (): void => {
																								if (isPrimary || !leaf.sessionId) return;
																								const promotedId = leaf.sessionId;
																								const prevPrimaryId = store?.sessionId ?? null;
																								const prevPrimaryLabel =
																									activeSessionLabel ?? t("settings.session2");
																								if (
																									prevPrimaryId &&
																									prevPrimaryId !== promotedId
																								) {
																									setSplitState(prev =>
																										prev
																											? {
																													root: moveSessionToPane(
																														prev.root,
																														leaf.id,
																														prevPrimaryId,
																														prevPrimaryLabel,
																													),
																													focusedPaneId: "primary",
																												}
																											: prev,
																									);
																								}
																								void openSession(promotedId);
																							};
																							return (
																								<div
																									className={`gui-split-pane-shell flex min-h-0 min-w-0 flex-1 flex-col${
																										placement.topRow
																											? " gui-split-pane-shell--top-row"
																											: " gui-split-pane-shell--stacked"
																									}${ctx.focused ? " gui-split-pane-shell--focused" : ""}`}
																									data-split-pane-placement={
																										placement.topRow ? "top-row" : "stacked"
																									}
																									data-top-left={
																										placement.topLeft ? "true" : undefined
																									}
																									data-bottom-row={
																										placement.bottomRow ? "true" : undefined
																									}
																									data-bottom-left={
																										placement.bottomLeft ? "true" : undefined
																									}
																									data-focused={
																										ctx.focused ? "true" : undefined
																									}
																								>
																									<WorkbenchSplitPaneHeader
																										paneId={leaf.id}
																										sessionId={targetSessionId}
																										projectLabel={paneProjectLabel}
																										title={title}
																										avatar={tabRow?.bot?.face}
																										focused={ctx.focused}
																										working={
																											tabRow?.working ??
																											paneMeta?.working ??
																											false
																										}
																										topRow={placement.topRow}
																										topLeft={placement.topLeft}
																										topRight={placement.topRight}
																										canSplit={canSplitMore}
																										paused={panePaused}
																										sessionInfoOpen={
																											isPrimary
																												? sessionInfo.open
																												: Boolean(
																														targetSessionId &&
																														sideInfoOpenIds[
																															targetSessionId
																														],
																													)
																										}
																										onToggleSessionInfo={
																											isPrimary
																												? togglePrimarySessionInfo
																												: targetSessionId
																													? () =>
																															toggleSideSessionInfo(
																																targetSessionId,
																															)
																													: undefined
																										}
																										onTogglePause={
																											targetSessionId
																												? () =>
																														void toggleSessionPause(
																															targetSessionId,
																														)
																												: undefined
																										}
																										onOpenInIde={
																											paneCwd
																												? () => void openPaneInIde(paneCwd)
																												: undefined
																										}
																										onNavigateProjectHome={() =>
																											navigateToProjectHome(paneCwd)
																										}
																										onRenameSession={
																											targetSessionId
																												? nextTitle =>
																														renameSession(
																															targetSessionId,
																															nextTitle,
																														)
																												: undefined
																										}
																										onOpenInMain={
																											!isPrimary && leaf.sessionId
																												? promoteSideToMain
																												: undefined
																										}
																										onSplitRight={ctx.onSplitRight}
																										onSplitDown={ctx.onSplitDown}
																										onSwap={
																											ctx.canSwap ? ctx.onSwap : undefined
																										}
																										onClose={ctx.onClose}
																										onDragSplitMove={payload =>
																											handleTabDragSplitMove(
																												payload,
																												leaf.id,
																											)
																										}
																										onDragSplitEnd={payload =>
																											handleTabDragSplitEnd(payload, leaf.id)
																										}
																									/>
																									<div
																										className="gui-split-pane-card relative flex min-h-0 min-w-0 flex-1 flex-col"
																										data-split-pane-card="true"
																									>
																										<SplitPaneSlot
																											host={getPaneHost(portalKey)}
																										/>
																									</div>
																								</div>
																							);
																						}}
																					/>
																				) : (
																					<>
																						<SplitPaneSlot host={primaryPaneHost} />
																						{tabSplitDrag &&
																						tabSplitDrag.targetPaneId === "primary" ? (
																							<div
																								className="gui-split-drop-scope"
																								data-split-drop-scope="chat-stage"
																								style={
																									tabSplitDrag.overlayRect
																										? {
																												left: `${tabSplitDrag.overlayRect.left}px`,
																												top: `${tabSplitDrag.overlayRect.top}px`,
																												width: `${tabSplitDrag.overlayRect.width}px`,
																												height: `${tabSplitDrag.overlayRect.height}px`,
																											}
																										: undefined
																								}
																							>
																								<SplitDropOverlay
																									active
																									zone={tabSplitDrag.zone}
																									centerMode={tabSplitDrag.centerMode}
																									label={tabSplitDrag.label}
																									draggedSessionId={tabSplitDrag.tabId}
																									targetSessionId={store?.sessionId ?? null}
																								/>
																							</div>
																						) : null}
																					</>
																				)}
																				{/* Persistent session-keyed portals keep ChatView and
																				 * every SideSessionView mounted across 1↔2↔3 splits and
																				 * pane swaps with zero tear-down or reload. */}
																				{primaryPaneHost
																					? createPortal(chatSurface, primaryPaneHost, "primary")
																					: null}
																				{splitSideLeaves.map(item => {
																					const sideHost = getPaneHost(item.key);
																					if (!sideHost) return null;
																					return createPortal(
																						<div
																							className="gui-side-session-stage"
																							data-side-session-stage={
																								item.sessionId ?? item.key
																							}
																						>
																							<ThemeWallpaperLayer surface="chat" />
																							<SideSessionView
																								sessionId={item.sessionId}
																								label={item.label}
																								hideHeader
																								peerChrome
																								rpc={getWrappedSideSessionRpc(
																									resolveSessionOwnerRpc({
																										sessionId: item.sessionId,
																										activeTargetId,
																										sessionHostMap,
																										poolStates,
																										getPooledClient: hostId =>
																											(nodePoolRef.current?.getClient(
																												hostId,
																											) as unknown as RpcClient | null) ??
																											null,
																										fallbackRpc: rpc,
																									}),
																								)}
																								registryRpc={uiRpc}
																								slotHost={SlotComponentHost}
																								showPets={
																									splitState?.focusedPaneId === item.paneId
																								}
																								sessionInfoOpen={Boolean(
																									item.sessionId &&
																									sideInfoOpenIds[item.sessionId],
																								)}
																								onToggleSessionInfo={
																									item.sessionId
																										? () =>
																												toggleSideSessionInfo(
																													item.sessionId!,
																												)
																										: undefined
																								}
																								activeSessionId={null}
																								onOpenAgentInfo={() => {
																									setSplitState(prev =>
																										prev
																											? {
																													...prev,
																													focusedPaneId: item.paneId,
																												}
																											: null,
																									);
																									setPanelSelect({
																										id: AGENT_INFO_SURFACE,
																										nonce: ++panelSelectNonce.current,
																									});
																									if (
																										rightCollapsedRef.current ||
																										rightTargetCollapsedRef.current
																									)
																										morphRightCollapsed(false);
																								}}
																								onOpenBackgroundJobs={() => {
																									setSplitState(prev =>
																										prev
																											? {
																													...prev,
																													focusedPaneId: item.paneId,
																												}
																											: null,
																									);
																									setPanelSelect({
																										id: "jobs",
																										nonce: ++panelSelectNonce.current,
																									});
																									if (
																										rightCollapsedRef.current ||
																										rightTargetCollapsedRef.current
																									)
																										morphRightCollapsed(false);
																								}}
																								onAddProvider={() => openSettings("providers")}
																								onOpenSession={id => {
																									const prevPrimaryId =
																										store?.sessionId ?? null;
																									const prevPrimaryLabel =
																										activeSessionLabel ??
																										t("settings.session2");
																									if (prevPrimaryId && prevPrimaryId !== id) {
																										setSplitState(prev => {
																											if (!prev) return prev;
																											const leaf = collectLeafPanes(
																												prev.root,
																											).find(
																												l =>
																													l.id !== "primary" &&
																													l.sessionId === id,
																											);
																											return leaf
																												? {
																														root: moveSessionToPane(
																															prev.root,
																															leaf.id,
																															prevPrimaryId,
																															prevPrimaryLabel,
																														),
																														focusedPaneId: "primary",
																													}
																												: prev;
																										});
																									}
																									void openSession(id);
																								}}
																								renderComposer={props => (
																									<Composer
																										{...props}
																										showPets={
																											splitState?.focusedPaneId ===
																											item.paneId
																										}
																									/>
																								)}
																							/>
																						</div>,
																						sideHost,
																						item.key,
																					);
																				})}
																			</div>
																			{isSplitActive ? (
																				<WorkbenchRightDock
																					rpc={focusedDockRpc}
																					focusedSessionId={focusedDockSessionId}
																					primaryStore={store}
																					sessionTitle={focusedDockLabel}
																					cwd={focusedDockCwd}
																					rightPanelOpen={!rightCollapsed}
																					terminalOpen={bottomTerminal}
																					onToggleRightPanel={toggleRightPanel}
																					onExpandRightPanel={() => {
																						if (
																							rightCollapsedRef.current ||
																							rightTargetCollapsedRef.current
																						)
																							morphRightCollapsed(false);
																					}}
																					onToggleTerminal={toggleTerminalDock}
																					onOpenSession={id => void openSession(id)}
																					onNewSession={text => void submitNewSession(text)}
																					onOpenSettings={openSettings}
																					onAddProvider={() => openSettings("providers")}
																					renderBotManagePane={props => (
																						<BotManagePane {...props} />
																					)}
																					renderComposer={props => <Composer {...props} />}
																					modes={welcomeModes ?? undefined}
																					panelSelectRequest={panelSelect}
																				/>
																			) : null}
																		</div>
																	);
																})()}
															</RegionBoundary>
														</SessionTabsWorkbenchContext.Provider>
													</div>
												</div>
												{contributedDestinationId === "bot" &&
												(selectedId === null || store === null) &&
												botCount !== null ? (
													/* The lane's first run belongs to the COLUMN, the way the
													 * reference's is a page: a 260px panel can hold a hint but
													 * not a mark, a sentence about what a bot is, and its
													 * routes. It is a claim about the LIST — `botCount === 0` —
													 * not about `selectedId`: the lane can hold bots while no
													 * chat is open, and "还没有 bot" beside a populated list is
													 * the lie this page must never tell. The bot count is read
													 * first (`botCount !== null`) so the page never flashes while
													 * the list is in flight; keeping it up while `store === null`
													 * also avoids flashing the workbench empty state while a
													 * clicked bot session is still loading. */
													<ChatSurfaceShell>
														{botFirstRunVisible({
															destinationId: contributedDestinationId,
															selectedId: store ? selectedId : null,
															botCount,
														}) ? (
															<BotLaneFirstRun
																rpc={uiRpc}
																onCreated={sessionId => void openSession(sessionId)}
															/>
														) : (
															<BotLaneLanding
																rpc={uiRpc}
																onOpenBot={sessionId => void openSession(sessionId)}
															/>
														)}
													</ChatSurfaceShell>
												) : leavingView === "board" ? (
													/* Leaving board → chat: the board surface stays
													 * mounted for its blur-out, then chat enters. */
													<div className="gui-view-leave">
														<div className="gui-chat-col relative flex min-w-0 flex-1 flex-col">
															<div className="gui-chat-surface flex min-h-0 flex-1 flex-col">
																<div className="gui-page-card flex min-h-0 flex-1 flex-col">
																	<SlotComponentHost
																		rpc={rpc}
																		registryRpc={uiRpc}
																		slot={MAIN_SLOT}
																		entryKey={MAIN_BOARD_KEY}
																		cwd={
																			project ?? sessionMeta.get(selectedId ?? "")?.cwd ?? undefined
																		}
																		page={{
																			onBack: () => viewSwapRef.current("chat"),
																			jumpId: boardJumpId,
																			onJumpConsumed: () => setBoardJumpId(null),
																			onChatCreate: text => {
																				// 对话创建 (kimi parity): leave the board and prompt the
																				// agent to design boards; with text, create a session
																				// (Creation flow: Creator persona) and send it
																				// right away.
																				const trimmed = text.trim();
																				if (!trimmed) {
																					setWelcomeModeId(current =>
																						current === "creator" ? "work" : current,
																					);
																					stageWelcomeLaunch({
																						text: t("settings.boardChatCreateTemplate"),
																						attachments: [],
																					});
																					restoreWelcomeLaunch("");
																					startNewTask();
																					return;
																				}
																				const prompt = `${trimmed}。请把这些组件放进一个新看板（用 board 工具 save）。`;
																				void createAndSend(prompt, "creator");
																			},
																		}}
																	/>
																</div>
															</div>
														</div>
													</div>
												) : boardOpen ? (
													/* Board view replaces the chat surface only — the
													 * sidebar stays (kimi Work tab parity). */
													<ChatSurfaceShell>
														<SlotComponentHost
															rpc={rpc}
															registryRpc={uiRpc}
															slot={MAIN_SLOT}
															entryKey={MAIN_BOARD_KEY}
															cwd={project ?? sessionMeta.get(selectedId ?? "")?.cwd ?? undefined}
															page={{
																onBack: () => viewSwapRef.current("chat"),
																jumpId: boardJumpId,
																onJumpConsumed: () => setBoardJumpId(null),
																onChatCreate: text => {
																	// 对话创建 (kimi parity): leave the board and prompt the
																	// agent to design boards; with text, create a session
																	// (Creation flow: Creator persona) and send it
																	// right away.
																	const trimmed = text.trim();
																	if (!trimmed) {
																		setWelcomeModeId(current =>
																			current === "creator" ? "work" : current,
																		);
																		stageWelcomeLaunch({
																			text: t("settings.boardChatCreateTemplate"),
																			attachments: [],
																		});
																		restoreWelcomeLaunch("");
																		startNewTask();
																		return;
																	}
																	const prompt = `${trimmed}。请把这些组件放进一个新看板（用 board 工具 save）。`;
																	void createAndSend(prompt, "creator");
																},
															}}
														/>
													</ChatSurfaceShell>
												) : leavingView === "scheduled" ? (
													/* Leaving scheduled → chat/board: scheduled blurs out first. */
													<ChatSurfaceShell leave>
														<SlotComponentHost
															rpc={rpc}
															registryRpc={uiRpc}
															slot={MAIN_SLOT}
															entryKey={MAIN_SCHEDULED_KEY}
															page={{
																onBack: () => viewSwapRef.current("chat"),
																initialTaskId: scheduledJumpId,
																newForBot: scheduledNewBot,
																onOpenSession: id => void openSession(id),
															}}
														/>
													</ChatSurfaceShell>
												) : scheduledOpen ? (
													/* Scheduled tasks view (kimi cron page parity). */
													<ChatSurfaceShell>
														<SlotComponentHost
															rpc={rpc}
															registryRpc={uiRpc}
															slot={MAIN_SLOT}
															entryKey={MAIN_SCHEDULED_KEY}
															page={{
																onBack: () => viewSwapRef.current("chat"),
																initialTaskId: scheduledJumpId,
																newForBot: scheduledNewBot,
																onOpenSession: id => void openSession(id),
															}}
														/>
													</ChatSurfaceShell>
												) : leavingView === "capability" ? (
													/* Leaving capability center → chat: blur out first. */
													<ChatSurfaceShell leave>
														<SlotComponentHost
															rpc={rpc}
															registryRpc={uiRpc}
															slot={MAIN_SLOT}
															entryKey={MAIN_CAPABILITY_KEY}
															page={{
																tab: capabilityTab,
																onTabChange: setCapabilityTab,
																pluginsMode: capabilityPluginsMode,
																onPluginsModeChange: setCapabilityPluginsMode,
																onBack: () => viewSwapRef.current("chat"),
															}}
														/>
													</ChatSurfaceShell>
												) : capabilityOpen ? (
													/* Capability center (设计稿 05: sidebar first-class entry —
													 * skills / plugins / marketplace over one card language). */
													<ChatSurfaceShell>
														<SlotComponentHost
															rpc={rpc}
															registryRpc={uiRpc}
															slot={MAIN_SLOT}
															entryKey={MAIN_CAPABILITY_KEY}
															page={{
																tab: capabilityTab,
																onTabChange: setCapabilityTab,
																pluginsMode: capabilityPluginsMode,
																onPluginsModeChange: setCapabilityPluginsMode,
																onBack: () => viewSwapRef.current("chat"),
															}}
														/>
													</ChatSurfaceShell>
												) : leavingView === "prboard" ? (
													/* Leaving PR board → chat: the board blurs out first. */
													<ChatSurfaceShell leave>
														<SlotComponentHost
															rpc={rpc}
															registryRpc={uiRpc}
															slot={MAIN_SLOT}
															entryKey={MAIN_PRBOARD_KEY}
															page={{ onBack: () => viewSwapRef.current("chat") }}
														/>
													</ChatSurfaceShell>
												) : prBoardOpen ? (
													/* PR/issue board (sidebar first-class entry): the shared
													 * PrCenter hosted full-page over the chat column. */
													<ChatSurfaceShell>
														<SlotComponentHost
															rpc={rpc}
															registryRpc={uiRpc}
															slot={MAIN_SLOT}
															entryKey={MAIN_PRBOARD_KEY}
															page={{ onBack: () => viewSwapRef.current("chat") }}
														/>
													</ChatSurfaceShell>
												) : leavingView === "artifacts" ? (
													/* Leaving the artifacts library → chat: blur out first. */
													<ChatSurfaceShell leave>
														<SlotComponentHost
															rpc={rpc}
															registryRpc={uiRpc}
															slot={MAIN_SLOT}
															entryKey={MAIN_ARTIFACTS_KEY}
															cwd={project ?? sessionMeta.get(selectedId ?? "")?.cwd ?? undefined}
															page={{ onBack: () => viewSwapRef.current("chat") }}
														/>
													</ChatSurfaceShell>
												) : artifactsOpen ? (
													/* Artifacts library (left rail 产物, panel-artifacts
													 * plugin page): the workspace scan at page width
													 * over the chat column. */
													<ChatSurfaceShell>
														<SlotComponentHost
															rpc={rpc}
															registryRpc={uiRpc}
															slot={MAIN_SLOT}
															entryKey={MAIN_ARTIFACTS_KEY}
															cwd={project ?? sessionMeta.get(selectedId ?? "")?.cwd ?? undefined}
															page={{
																onBack: () => viewSwapRef.current("chat"),
																jumpDir: artifactsJumpDir,
																onJumpConsumed: () => setArtifactsJumpDir(null),
																jumpId: libraryJumpId,
																onJumpIdConsumed: () => setLibraryJumpId(null),
															}}
														/>
													</ChatSurfaceShell>
												) : leavingView === "notifications" ? (
													<ChatSurfaceShell leave>
														<SlotComponentHost
															rpc={rpc}
															registryRpc={uiRpc}
															slot={MAIN_SLOT}
															entryKey={MAIN_NOTIFICATIONS_KEY}
															page={{ onBack: () => viewSwapRef.current("chat") }}
														/>
													</ChatSurfaceShell>
												) : notificationsOpen ? (
													<ChatSurfaceShell>
														<SlotComponentHost
															rpc={rpc}
															registryRpc={uiRpc}
															slot={MAIN_SLOT}
															entryKey={MAIN_NOTIFICATIONS_KEY}
															page={{ onBack: () => viewSwapRef.current("chat") }}
														/>
													</ChatSurfaceShell>
												) : null}
											</>
										);
									})()}
								</div>
							</div>
							{/* Settings shell (slot replacement): the nav column lives in
							 * the sidebar slot (see .gui-settings-nav-slot above; the
							 * portal target is looked up inside SettingsView), this
							 * fills the chat column below the resident GuiHeader with
							 * the content surface (the header above IS the shell's
							 * topbar too — one bar for every surface). Enters with the
							 * standard blur-in; the close path keeps it mounted
							 * through leavingSettings for the blur-out. */}
							{settingsActive ? (
								<div className={leavingSettings ? "gui-view-leave" : "gui-view-enter"}>
									<RegionBoundary scope="settings">
										<SlotComponentHost
											rpc={rpc}
											registryRpc={uiRpc}
											slot={SETTINGS_SHELL_SLOT}
											sessionId={store?.sessionId ?? null}
											cwd={sessionMeta.get(store?.sessionId ?? "")?.cwd}
											settingsShell={{
												onBack: () => closeSettings(true),
												initialSection: settingsSection,
												initialRow: settingsRow,
												onOpenSession: sessionId => {
													closeSettings();
													void openSession(sessionId);
												},
												onCreateChat: onPresetCreate,
											}}
										/>
									</RegionBoundary>
								</div>
							) : null}
						</div>
					</div>
				</div>
				<ConnectDialog
					open={connectOpen}
					onClose={() => setConnectOpen(false)}
					rpc={rpc}
					catalog={hostCatalog}
					onOpenWorkspace={handleOpenRemoteWorkspace}
				/>
				<CreationSavedToast saved={creationSaved} rpc={rpc} onDone={() => setCreationSaved(null)} />
				{collabOpen && (
					<Suspense fallback={null}>
						<RemoteAccessDialog
							rpc={rpc}
							sessionId={store?.sessionId ?? null}
							sessionTitle={activeSessionLabel}
							initialScope={collabScope}
							open={collabOpen}
							onClose={() => setCollabOpen(false)}
							onOpenDisclaimer={viewRemoteDisclaimer}
						/>
					</Suspense>
				)}
				<InstanceManagerDialog
					open={instanceManagerOpen}
					onClose={() => setInstanceManagerOpen(false)}
					rpc={rpc}
					connected={status === "open"}
					daemonUrl={url}
					hosts={hosts}
					activeTargetId={activeTargetId}
					onSwitchHost={switchHost}
					onAddTarget={addTarget}
					onRemoveHost={removeHost}
					onDisconnect={disconnect}
					onOpenDisclaimer={viewRemoteDisclaimer}
				/>
				<PairConfirmDialog rpc={rpc} />
				<RemoteAccessDisclaimerDialog
					open={remoteDisclaimerOpen}
					consented={remoteAccessConsented}
					onAgree={agreeRemoteDisclaimer}
					onDecline={closeRemoteDisclaimer}
					onClose={closeRemoteDisclaimer}
				/>
				{/* Session import (sidebar projects tab entry) — import sessions
				 * from other agents into MusePi. */}
				<DialogFrame
					open={importOpen}
					onClose={() => setImportOpen(false)}
					label={t("settings.importSessions")}
					className="gui-import-dialog"
				>
					<ImportSessionsSetup rpc={rpc} />
				</DialogFrame>
				{/* 添加项目 → name + primary + source folders. The registry entry
				 *  is created on save, so cancelling leaves no empty project row. */}
				<ProjectDialog
					open={projectDialog !== null}
					mode={projectDialog?.mode ?? "create"}
					target={projectDialog?.target ?? null}
					rpc={rpc}
					// `workspace.create` resolves the root on the daemon, so a remote
					// daemon needs the daemon-side picker rather than the OS dialog.
					remoteHost={activeRemoteHost}
					platform={
						isElectron()
							? (window as unknown as { electronAPI?: { platform?: string } }).electronAPI?.platform
							: undefined
					}
					location={projectDialog?.location ?? projectLocation}
					onLocationChange={next => {
						setProjectLocation(next);
						setProjectDialog(current => (current ? { ...current, location: next } : current));
					}}
					onCreate={createProjectOnChosenInstance}
					hostSetups={projectBindings}
					onSaveHostSetups={(savedProjectName, setups) => {
						const key = savedProjectName.trim().toLowerCase();
						setProjectBindings(current => {
							const rest = current.filter(row => row.projectKey !== key);
							const next = [...setups, ...rest];
							projectBindingsRef.current = next;
							saveProjectHostSetups(localStorage, next);
							return next;
						});
						const localRpc = shellRpcRef.current ?? rpcRef.current;
						const editedId = projectDialog?.target?.id;
						if (localRpc && editedId) {
							void updateProject(localRpc, editedId, {
								hostSetups: setups.map(s => ({
									hostId: s.hostId,
									path: s.path,
									...(s.defaultEngine ? { defaultEngine: s.defaultEngine } : {}),
									...(s.defaultModel ? { defaultModel: s.defaultModel } : {}),
									updatedAt: s.updatedAt,
								})),
							}).catch(() => {});
						}
					}}
					hosts={connTargets.flatMap(row => {
						const fact =
							row.kind === "ssh"
								? row.sshHost
								: row.kind === "docker"
									? row.container
									: row.kind === "wsl"
										? row.distro
										: undefined;
						return fact
							? [
									{
										id: row.id,
										label: row.label,
										kind: row.kind,
										host: fact,
										sshPort: row.sshPort,
										remotePort: row.remotePort,
										keyPath: row.keyPath,
										proxyJump: row.proxyJump,
									},
								]
							: [];
					})}
					onCreateSshTarget={createSshTargetForProject}
					onListRemoteContainers={listRemoteContainersForProject}
					onAdoptContainer={adoptContainerForProject}
					resolveTargetRpc={resolveTargetRpcForProject}
					onOpenLocationGuide={({ name, location, path: initialPath }) => {
						const choice = projectDaemonChoice(location, connTargetsRef.current, chosenTargetIdRef.current);
						if (choice.kind === "missing-host" || choice.kind === "unreachable") return;
						const target =
							choice.kind === "switch"
								? choice.target
								: connTargetsRef.current.find(row => row.id === chosenTargetIdRef.current);
						if (!target) return;
						const existing = findProjectBinding(projectBindings, name, target.id);
						setProjectDialog(null);
						setLocationGuide({
							projectName: name,
							defaultPath: initialPath || existing?.path || "",
							host: {
								id: target.id,
								label: target.label,
								kind: target.kind,
								...(target.distro ? { distro: target.distro } : {}),
							},
						});
					}}
					onClose={() => setProjectDialog(null)}
					onSaved={applyCreatedProject}
				/>
				<SetProjectLocationDialog
					open={locationGuide !== null}
					projectName={locationGuide?.projectName ?? ""}
					defaultPath={locationGuide?.defaultPath ?? ""}
					host={locationGuide?.host ?? null}
					resolveHostRpc={async () => {
						if (!locationGuide) return null;
						const target = connTargetsRef.current.find(row => row.id === locationGuide.host.id);
						return target ? ensureHostRpc(target) : null;
					}}
					onClose={() => setLocationGuide(null)}
					onSaved={({ hostId, path: savedPath, workspace }) => {
						setProjectBindings(current => {
							const next = upsertProjectBinding(current, {
								displayName: workspace.name || locationGuide?.projectName || savedPath,
								hostId,
								path: savedPath,
							});
							saveProjectBindings(localStorage, next);
							return next;
						});
						const target = connTargetsRef.current.find(row => row.id === hostId);
						if (target) {
							updateMultiHostIndex(current => {
								const existing = current[hostId]?.projects ?? [];
								const merged = [
									workspace,
									...existing.filter(p => p.id !== workspace.id && !directoriesEqual(p.root, workspace.root)),
								];
								return upsertHostSnapshot(current, target, {
									state: "online",
									projects: merged,
									error: null,
									updatedAt: Date.now(),
								});
							});
							void refreshSecondaryHost(hostId);
						}
						if (hostId === activeTargetId) {
							applyCreatedProject({ workspace, duplicates: [] });
						}
					}}
				/>
				{/* Ask card (TUI ask parity) renders inside ChatView as a floating
				 * card above the composer —
				 * see ChatView `ask`/`onAskAnswer` props. */}
				{/* Always mounted — CommandPalette self-hides and plays its exit
				 * animation when `open` flips false (Pop/DialogFrame parity). */}
				{/* Keyboard shortcuts — always mounted so DialogFrame can play its
				 * exit animation (CommandPalette parity). */}
				<ShortcutsDialog
					open={shortcutsOpen}
					onClose={() => setShortcutsOpen(false)}
					onOpenSettings={() => openSettings("shortcuts")}
				/>{" "}
				{paletteMounted ? (
					<Suspense fallback={null}>
						<CommandPalette
							open={paletteOpen}
							onClose={closePalette}
							rpc={rpc}
							sessions={recentSessions}
							onNewSession={startNewTask}
							onOpenWorkspace={() => {
								addProject();
							}}
							onSettings={openSettings}
							onToggleSidebar={toggleSidebar}
							onToggleTerminal={toggleTerminalDock}
							onTogglePreview={toggleRightPanel}
							onSelectSession={selectSession}
							onOpenCapability={capabilityAvailable ? () => viewSwapRef.current("capability") : undefined}
							onToggleFocusMode={() =>
								withViewTransition(() => setFocusMode(v => !v), {
									surfaceOnly: true,
									extraClass: "gui-vt-focus",
								})
							}
							onOpenShortcuts={() => setShortcutsOpen(true)}
							onImportSessions={() => setImportOpen(true)}
							onShowWhatsNew={() => window.dispatchEvent(new CustomEvent("musepi-open-announcement"))}
							onOpenSetting={(section, key) => {
								openSettings(section);
								setSettingsRow({ section, key, nonce: Date.now() });
							}}
						/>
					</Suspense>
				) : null}
				{/* Process-global freeze overlay: covers the entire window
				 * (settings dialogs included) with a frosted-glass scrim. */}
				<GlobalPauseOverlay
					paused={globalPause.paused}
					pausedAt={globalPause.pausedAt}
					onResume={() => void toggleGlobalPause()}
				/>
				{/* Zero-video procedural comic-poof cold-start splash (plays once per version). */}
				<SplashCurtain />
				{/* First-launch primer (settings footer 引导 reopens it via event). */}
				<OnboardingOverlay rpc={rpc} slotHost={SlotComponentHost} />
				{/* Single-step non-blocking contextual spotlight cue (first-run hand-off & GettingStarted). */}
				<OnboardingSpotlight />
				{/* What's-new release notes (daemon changelog.startup; settings
				 * footer 新功能 reopens via musepi-open-announcement). */}
				<AnnouncementOverlay rpc={rpc} />
				{/* Managed browser peers (right-pane tool): the <webview> elements live
				 * here so they survive panel close/switch — the pane only positions
				 * itself over them, and the agent keeps driving the same pages. */}
				<SlotComponentHost rpc={rpc} slot={BROWSER_HOST_SLOT} />
				{/* Notice deck: right-aligned under the bell, so a card and the
				 * history row it becomes are one place. */}
				<div className="gui-toast-deck">
					<LocalAgentUpdateToast rpc={rpc} />
					<ActionToastStack botSender={resolveToastBotSender} />
				</div>
				{/* Update dialog: opened from the left-rail circular-ring update button
				 * or account menu, and handles reboot nudge / failure / force-confirm. */}
				<UpdateDialog />
				{/* Root-level overlay seat. The scrollbar is native now (client-core
				 * base.css + ui-theme/skins.css), so the host contributes no fallback
				 * here; a Cordis plugin may still own a window-level overlay. */}
				<SlotComponentHost rpc={rpc} slot={SHELL_OVERLAY_SLOT} />
				{/* Hidden real-avatar renderer for the OS computer-use identity
				 * capsule (#W559): renders the actual AgentAvatar offscreen and
				 * feeds verified PNG data URLs into the holder snapshot. */}
				<CuaIndicatorAvatarCapture
					holders={cuaHolders}
					photoSources={holderPhotoMap}
					onCaptured={onCuaAvatarCaptured}
				/>
			</div>
			{/* Floating drag preview pill when rearranging split-pane headers (AGY parity). */}
			{tabSplitDrag?.showDragPreview &&
			typeof tabSplitDrag.clientX === "number" &&
			typeof tabSplitDrag.clientY === "number" &&
			typeof document !== "undefined"
				? createPortal(
						<div
							className="gui-split-drag-preview"
							data-split-drag-preview="true"
							aria-hidden="true"
							style={{
								transform: `translate3d(${Math.round(tabSplitDrag.clientX + 14)}px, ${Math.round(tabSplitDrag.clientY + 12)}px, 0)`,
							}}
						>
							{tabSplitDrag.projectLabel ? (
								<>
									<span className="gui-split-drag-preview-project">{tabSplitDrag.projectLabel}</span>
									<span className="gui-split-drag-preview-sep" aria-hidden="true">
										/
									</span>
								</>
							) : null}
							<span className="gui-split-drag-preview-title">{tabSplitDrag.label}</span>
						</div>,
						document.body,
					)
				: null}
			{/* Boot hand-off layer (opaque while the UI-ready gate waits, then
			 * one short cross-fade). It is a sibling of the shell root so the
			 * shell can be inert underneath it and the layer survives the
			 * boot-screen → shell swap as one element instance. */}
			{splashLayer}
		</>
	);
}

/** PromptProvider wrapper (Electron sandbox has no window.prompt). */
export function App(): ReactNode {
	return (
		<ErrorBoundary>
			<PromptProvider>
				<AppInner />
			</PromptProvider>
		</ErrorBoundary>
	);
}
