/**
 * Desktop slot-host shim. The mount engine itself lives in client-core
 * (`lib/slot-host-engine.tsx`, alongside the registry and pure selection);
 * this module is the desktop shell's share of the contract:
 *
 * - `SlotComponentProps` narrows the engine's base props with the concrete
 *   desktop surface contracts (`chatView`, `composer`, `panelShell`) — the
 *   types first-party plugin sources compile against.
 * - `resolveManagedBrowserPanelTab` (managed-browser host state).
 * - `useExtensionScrollbarSkins` (publishes into the ui-theme skins module).
 * - The `slot-host` host-module bindings a compiled plugin imports: slot
 *   constants, the engine mounts/hooks, and the desktop-only pieces above.
 *   Published once at load via the engine's `publishSlotHost`.
 *
 * Importing this module first evaluates `./host-modules`, which registers the
 * concrete supplier table the engine publishes.
 */
import "./host-modules";
import type { PanelShellProps } from "@musepi/client-core/src/lib/panel-shell";
import type { RpcClient } from "@musepi/client-core/src/lib/rpc";
import type { ChainOwnerContext, ChainSelect } from "@musepi/client-core/src/lib/slot-core";
import {
	electChainWinner,
	mergeListSeatEntries,
	selectLaunchablePanelTabs,
	selectPanelTabComponent,
	selectSidebarPanelComponent,
	selectTranscriptNodeComponents,
} from "@musepi/client-core/src/lib/slot-core";
import type {
	ArtifactsPageNavigation,
	BoardPageNavigation,
	CapabilityCenterPageNavigation,
	NotificationsPageNavigation,
	PluginClientContext,
	PrBoardPageNavigation,
	RoundDurationMap,
	ScheduledTasksPageNavigation,
	SettingsShellChannel,
	SlotComponentBaseProps,
	SlotConfigForm,
} from "@musepi/client-core/src/lib/slot-host-engine";
import {
	clientExtensionLoader,
	ConfigFormSlotMount,
	enterClientPluginPage,
	ERROR_FALLBACK_SLOT,
	GUI_SLOT_HOSTS,
	hostReactBindings,
	hostReactDOMBindings,
	hostReactDOMClientBindings,
	preloadSlotComponent,
	publishSlotHost,
	resolveManagedBrowserPanelTab,
	retryClientExtension,
	SlotComponentHost as EngineSlotComponentHost,
	SlotComponentMount,
	syncClientExtensions,
	useClientExtensionLoader,
	useClientExtensionStatus,
	useClientPluginPage,
	useExtensionDestinations,
	useExtensionToolViews,
	useExtensionWidgets,
	useUnhostedSlots,
} from "@musepi/client-core/src/lib/slot-host-engine";
import type { ScrollbarSkinItem } from "@musepi/client-core/src/lib/slot-registry";
import {
	extensionDescription,
	extensionDisplayName,
	prefetchExtensionRegistry,
	preloadSlotModules,
	useExtensionNav,
	useExtensionRegistry,
	useSlotClaimed,
	useSlotComponents,
	useSlotComponentsByPrefix,
} from "@musepi/client-core/src/lib/slot-registry";
import {
	COMPOSER_ACTIVITY_SLOT,
	COMPOSER_ATTACHMENTS_SLOT,
	COMPOSER_BAR_SLOT,
	COMPOSER_DOCK_SLOT,
	COMPOSER_FOR_SLOT,
	COMPOSER_INPUT_DOCK_SLOT,
	COMPOSER_LEFT_SLOT,
	COMPOSER_MODEL_SLOT,
	COMPOSER_OVERLAY_SLOT,
	COMPOSER_PERMISSION_SLOT,
	COMPOSER_PLAN_SLOT,
	COMPOSER_REQUEST_DRAFT_SLOT,
	COMPOSER_RIGHT_SLOT,
} from "@musepi/client-ui-composer/client";
import {
	CONVERSATION_CHAT_NODE_SLOT,
	HERO_AGENT_PRESET_SLOT,
	HERO_BRAND_MARK_SLOT,
	HERO_FRAME_SLOT,
	HERO_OPTIONS_SLOT,
	HERO_WORKSPACE_SLOT,
	SESSION_INFO_AGENTS_SLOT,
	SESSION_INFO_SLOT,
	SESSION_INFO_SLOT_PREFIX,
} from "@musepi/client-ui-conversation/client";
import type { ChatViewProps } from "@musepi/client-ui-conversation/src/client/ChatView";
import {
	BROWSER_HOST_SLOT,
	MAIN_ARTIFACTS_KEY,
	MAIN_BOARD_KEY,
	MAIN_CAPABILITY_KEY,
	MAIN_CONVERSATION_KEY,
	MAIN_NOTIFICATIONS_KEY,
	MAIN_PRBOARD_KEY,
	MAIN_SCHEDULED_KEY,
	MAIN_SLOT,
	NOTIFICATIONS_BELL_SLOT,
	PANEL_SHELL_SLOT,
	PANEL_TAB_SLOT_PREFIX,
	RAIL_SLOT_PREFIX,
	RIGHT_PANEL_SLOT,
	RIGHT_RAIL_SLOT,
	SETTINGS_SHELL_SLOT,
	SHELL_OVERLAY_SLOT,
} from "@musepi/client-ui-layout/client";
import {
	SETTINGS_EXTENSION_SLOT,
	SETTINGS_ITEM_SLOT_PREFIX,
	SETTINGS_SECTION_SLOT,
} from "@musepi/client-ui-settings/client";
import {
	CAPABILITY_PANEL_SLOT,
	SCHEDULED_PANEL_SLOT,
	SIDEBAR_PANEL_SLOT_PREFIX,
} from "@musepi/client-ui-sidebar/client";
import type { SessionInfoAgentRow, SessionInfoPluginRow, SessionInfoSlotData } from "@musepi/client-ui-slots";
import { setContributedScrollbarSkins } from "@musepi/client-ui-theme/skins";
import { type ReactNode, useEffect } from "react";
import type { ComposerProps } from "../components/Composer";

/**
 * Props every extension component receives when mounted from the desktop
 * shell: the engine's base contract narrowed with the concrete host-owned
 * surface contracts only this shell can type. Hosts pass what they have; a
 * component must treat every field as optional.
 */
export interface SlotComponentProps extends SlotComponentBaseProps {
	/** Host-owned welcome and session surface contract for the keyed main conversation destination. */
	chatView?: ChatViewProps;
	/** The input card's full contract for conversation.composer.bar: the same props the
	 *  built-in Composer takes, in either mode. ChatView builds this contract from the
	 *  session store; the mounted composer (contribution or built-in default) owns
	 *  draft/editor local state and receives it via initialDraft/onDraftChange. */
	composer?: ComposerProps;
	/** Full right-panel shell contract for panel.shell. */
	panelShell?: PanelShellProps;
}

/**
 * Map a mounted desktop slot seat to its lazy plugin-activation page id.
 *
 * Every top-level desktop view (`conversation`, `board`, `capability`,
 * `scheduled`, `prboard`, `artifacts`, `notifications`, and future main
 * destinations) mounts through `MAIN_SLOT` with `entryKey`, while the settings
 * surface mounts through `SETTINGS_SHELL_SLOT` (`"settings"`). Non-page seats
 * return `null` and do not affect active page state.
 */
export function resolveDesktopPluginPage(slot: string, entryKey?: string): string | null {
	if (slot === MAIN_SLOT && entryKey) return entryKey;
	if (slot === SETTINGS_SHELL_SLOT) return "settings";
	return null;
}

/** Desktop-typed `SlotComponentHost`: the engine's host with the three
 *  desktop-owned channels (`chatView` / `composer` / `panelShell`) typed
 *  concretely, so callers' inline channel objects keep their contextual
 *  parameter types. All other props forward untouched. */
export function SlotComponentHost({
	rpc,
	registryRpc,
	slot,
	entryKey,
	sessionId,
	cwd,
	page,
	chatView,
	composer,
	panelShell,
	settingsShell,
	browser,
	sessionInfo,
	fallback,
	overlay,
	children,
}: {
	rpc: RpcClient | null;
	/** Optional resident RPC source for slot discovery/artifacts so switching
	 *  the active session daemon keeps UI chrome mounted without reloading. */
	registryRpc?: RpcClient | null;
	slot: string;
	/** Keyed slots only: the dispatch key this occurrence renders for. */
	entryKey?: string;
	sessionId?: string | null;
	cwd?: string;
	page?: SlotComponentProps["page"];
	chatView?: ChatViewProps;
	composer?: ComposerProps;
	panelShell?: PanelShellProps;
	settingsShell?: SlotComponentProps["settingsShell"];
	browser?: SlotComponentProps["browser"];
	sessionInfo?: SlotComponentProps["sessionInfo"];
	/** 无可用贡献时渲染的内容(不传则保持原有「无贡献即空白」语义)。 */
	fallback?: ReactNode;
	/** 让 fallback 永久挂载:有贡献时隐藏而非卸载,保住它持有的状态(输入卡
	 *  草稿、DOM 状态)。只有 fallback 带状态的槽位才配这个。 */
	overlay?: boolean;
	/** hoc 席位的宿主内容:有贡献时交给组件包装,无贡献时直接渲染。 */
	children?: ReactNode;
}): ReactNode {
	useClientPluginPage(resolveDesktopPluginPage(slot, entryKey));
	return (
		<EngineSlotComponentHost
			rpc={rpc}
			registryRpc={registryRpc}
			slot={slot}
			entryKey={entryKey}
			sessionId={sessionId}
			cwd={cwd}
			page={page}
			chatView={chatView}
			composer={composer}
			panelShell={panelShell}
			settingsShell={settingsShell}
			browser={browser}
			sessionInfo={sessionInfo}
			fallback={fallback}
			overlay={overlay}
		>
			{children}
		</EngineSlotComponentHost>
	);
}

export type {
	ExtensionDestinationItem,
	ExtensionItem,
	ExtensionRegistryData,
	ExtensionTab,
	ProviderInfo,
	ScrollbarSkinItem,
	SlotComponent,
	StatusBarSegmentItem,
	ToolViewItem,
} from "@musepi/client-core/src/lib/slot-registry";
export type {
	ArtifactsPageNavigation,
	BoardPageNavigation,
	CapabilityCenterPageNavigation,
	ChainOwnerContext,
	ChainSelect,
	NotificationsPageNavigation,
	PluginClientContext,
	PrBoardPageNavigation,
	RoundDurationMap,
	ScheduledTasksPageNavigation,
	SessionInfoAgentRow,
	SessionInfoPluginRow,
	SessionInfoSlotData,
	SettingsShellChannel,
	SlotComponentBaseProps,
	SlotConfigForm,
};
export {
	BROWSER_HOST_SLOT,
	CAPABILITY_PANEL_SLOT,
	COMPOSER_ACTIVITY_SLOT,
	COMPOSER_ATTACHMENTS_SLOT,
	COMPOSER_BAR_SLOT,
	COMPOSER_DOCK_SLOT,
	COMPOSER_FOR_SLOT,
	COMPOSER_INPUT_DOCK_SLOT,
	COMPOSER_LEFT_SLOT,
	COMPOSER_MODEL_SLOT,
	COMPOSER_OVERLAY_SLOT,
	COMPOSER_PERMISSION_SLOT,
	COMPOSER_PLAN_SLOT,
	COMPOSER_REQUEST_DRAFT_SLOT,
	COMPOSER_RIGHT_SLOT,
	CONVERSATION_CHAT_NODE_SLOT,
	ConfigFormSlotMount,
	ERROR_FALLBACK_SLOT,
	electChainWinner,
	extensionDescription,
	extensionDisplayName,
	GUI_SLOT_HOSTS,
	HERO_AGENT_PRESET_SLOT,
	HERO_BRAND_MARK_SLOT,
	HERO_FRAME_SLOT,
	HERO_OPTIONS_SLOT,
	HERO_WORKSPACE_SLOT,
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
	mergeListSeatEntries,
	NOTIFICATIONS_BELL_SLOT,
	PANEL_SHELL_SLOT,
	PANEL_TAB_SLOT_PREFIX,
	prefetchExtensionRegistry,
	preloadSlotComponent,
	preloadSlotModules,
	RAIL_SLOT_PREFIX,
	RIGHT_PANEL_SLOT,
	RIGHT_RAIL_SLOT,
	SCHEDULED_PANEL_SLOT,
	SESSION_INFO_AGENTS_SLOT,
	SESSION_INFO_SLOT,
	SESSION_INFO_SLOT_PREFIX,
	SETTINGS_EXTENSION_SLOT,
	SETTINGS_ITEM_SLOT_PREFIX,
	SETTINGS_SECTION_SLOT,
	SETTINGS_SHELL_SLOT,
	SHELL_OVERLAY_SLOT,
	SIDEBAR_PANEL_SLOT_PREFIX,
	SlotComponentMount,
	selectLaunchablePanelTabs,
	selectPanelTabComponent,
	selectSidebarPanelComponent,
	selectTranscriptNodeComponents,
	clientExtensionLoader,
	enterClientPluginPage,
	retryClientExtension,
	syncClientExtensions,
	useClientExtensionLoader,
	useClientExtensionStatus,
	useClientPluginPage,
	useExtensionDestinations,
	useExtensionNav,
	useExtensionRegistry,
	useExtensionToolViews,
	useExtensionWidgets,
	useSlotClaimed,
	useSlotComponents,
	useSlotComponentsByPrefix,
	useUnhostedSlots,
};

/**
 * Scrollbar skins from extensions.list (registerScrollbarSkin): publish the
 * contributed catalog into the shared `scrollbar-skins` host module, so the
 * floating overlay (which may run inside a compiled bundle) and the appearance
 * picker read one list. Empty data clears the contributed set, leaving the
 * imported + built-in skins.
 */
const EMPTY_SCROLLBAR_SKINS: ScrollbarSkinItem[] = [];

export function useExtensionScrollbarSkins(rpc: RpcClient | null): void {
	const data = useExtensionRegistry(rpc);
	const skins = data?.scrollbarSkins ?? EMPTY_SCROLLBAR_SKINS;
	useEffect(() => {
		setContributedScrollbarSkins(
			skins.map(({ extensionPath: _extensionPath, pacGlyph, ...skin }) => ({
				...skin,
				pacGlyph: pacGlyph ?? null,
			})),
		);
	}, [skins]);
}

const slotHostBindings = {
	SETTINGS_EXTENSION_SLOT,
	MAIN_SLOT,
	MAIN_CONVERSATION_KEY,
	MAIN_CAPABILITY_KEY,
	MAIN_NOTIFICATIONS_KEY,
	MAIN_ARTIFACTS_KEY,
	MAIN_BOARD_KEY,
	MAIN_PRBOARD_KEY,
	MAIN_SCHEDULED_KEY,
	NOTIFICATIONS_BELL_SLOT,
	SHELL_OVERLAY_SLOT,
	PANEL_SHELL_SLOT,
	SETTINGS_SHELL_SLOT,
	ERROR_FALLBACK_SLOT,
	BROWSER_HOST_SLOT,
	RIGHT_PANEL_SLOT,
	RIGHT_RAIL_SLOT,
	PANEL_TAB_SLOT_PREFIX,
	SETTINGS_SECTION_SLOT,
	RAIL_SLOT_PREFIX,
	SETTINGS_ITEM_SLOT_PREFIX,
	COMPOSER_BAR_SLOT,
	COMPOSER_DOCK_SLOT,
	COMPOSER_INPUT_DOCK_SLOT,
	COMPOSER_LEFT_SLOT,
	COMPOSER_RIGHT_SLOT,
	COMPOSER_MODEL_SLOT,
	COMPOSER_ATTACHMENTS_SLOT,
	COMPOSER_PERMISSION_SLOT,
	COMPOSER_PLAN_SLOT,
	COMPOSER_ACTIVITY_SLOT,
	COMPOSER_OVERLAY_SLOT,
	COMPOSER_REQUEST_DRAFT_SLOT,
	COMPOSER_FOR_SLOT,
	HERO_FRAME_SLOT,
	HERO_BRAND_MARK_SLOT,
	HERO_WORKSPACE_SLOT,
	HERO_AGENT_PRESET_SLOT,
	HERO_OPTIONS_SLOT,
	CONVERSATION_CHAT_NODE_SLOT,
	SESSION_INFO_SLOT_PREFIX,
	SESSION_INFO_SLOT,
	SESSION_INFO_AGENTS_SLOT,
	SIDEBAR_PANEL_SLOT_PREFIX,
	SCHEDULED_PANEL_SLOT,
	CAPABILITY_PANEL_SLOT,
	GUI_SLOT_HOSTS,
	ConfigFormSlotMount,
	resolveManagedBrowserPanelTab,
	SlotComponentHost,
	SlotComponentMount,
	selectLaunchablePanelTabs,
	selectPanelTabComponent,
	selectSidebarPanelComponent,
	mergeListSeatEntries,
	selectTranscriptNodeComponents,
	extensionDisplayName,
	extensionDescription,
	useExtensionNav,
	useExtensionRegistry,
	useExtensionToolViews,
	useExtensionScrollbarSkins,
	useExtensionDestinations,
	useExtensionWidgets,
	clientExtensionLoader,
	enterClientPluginPage,
	retryClientExtension,
	syncClientExtensions,
	useClientExtensionLoader,
	useClientExtensionStatus,
	useClientPluginPage,
	resolveDesktopPluginPage,
	preloadSlotModules,
	preloadSlotComponent,
	prefetchExtensionRegistry,
	electChainWinner,
	useSlotClaimed,
	useSlotComponents,
	useSlotComponentsByPrefix,
	useUnhostedSlots,
};

// The bindings must exist before the table is published, so the module-level
// exposure runs after every declaration above.
publishSlotHost(slotHostBindings);
