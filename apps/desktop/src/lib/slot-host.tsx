import {
	bindTranslationNamespace,
	ErrorBoundary,
	fmtTokens,
	formatGuiErrorDetails,
	getLocaleSnapshot,
	InlineError,
	importCompiledModule,
	loadExtensionWidgets,
	registerExternalToolRenderers,
	registerExternalWidgets,
	registerTranslationNamespace,
	type StreamEvent,
	subscribeLocale,
	type ToolRenderer,
	t,
	unregisterTranslationNamespace,
} from "@musepi/client-core";
import type { ExtensionWidgetArtifact } from "@musepi/client-core/src/widgets/extension-widgets";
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
// The session-info projection is slot contract, so it lives with the slot types.
import type { SessionInfoAgentRow, SessionInfoPluginRow, SessionInfoSlotData } from "@musepi/client-ui-slots";
import {
	EXTENSION_SLOT_DECLARATION,
	EXTENSION_SLOT_NAMES,
	slotKindOf,
	slotScopeOf,
} from "@musepi/collab-proto/extension-slots";

export type { SessionInfoAgentRow, SessionInfoPluginRow, SessionInfoSlotData };

import type { RpcClient } from "@musepi/client-core";
import { setContributedScrollbarSkins } from "@musepi/client-ui-theme/skins";
import type { SlotCatalogEntry, SlotPrefixCatalogEntry } from "@musepi/collab-proto/slot-catalog.generated";
import type {
	ConfigFieldDesc,
	ConfigFieldError,
	LocalizedPluginText,
	PluginCompatibility,
	PluginComponentDesc,
	PluginConfigValues,
	PluginResources,
	SessionEntry,
} from "@musepi/pi-wire";
import { resolveLocalizedText } from "@musepi/pi-wire";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import * as React from "react";
import {
	Children,
	Component,
	cloneElement,
	createContext,
	createElement,
	createRef,
	Fragment,
	forwardRef,
	lazy,
	memo,
	Profiler,
	PureComponent,
	StrictMode,
	Suspense,
	startTransition,
	use,
	useActionState,
	useCallback,
	useContext,
	useDebugValue,
	useDeferredValue,
	useEffect,
	useEffectEvent,
	useId,
	useImperativeHandle,
	useInsertionEffect,
	useLayoutEffect,
	useMemo,
	useOptimistic,
	useReducer,
	useRef,
	useState,
	useSyncExternalStore,
	useTransition,
} from "react";
import { jsx, jsxs } from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";
import type { ChatViewProps } from "../components/ChatView";
import type { ComposerProps } from "../components/Composer";
import type { ContextPanel } from "../components/ContextPanel";
import type { RoundDurationMap } from "../components/trajectory-data";
import type { SessionArtifactFile } from "./artifact-index";
import {
	type ChainOwnerContext,
	type ChainSelect,
	electChainWinner,
	mergeListSeatEntries,
	selectLaunchablePanelTabs,
	selectPanelTabComponent,
	selectSidebarPanelComponent,
	selectTranscriptNodeComponents,
	slotComponentsByPrefix,
	slotComponentsFor,
} from "./slot-core";

export {
	type ChainOwnerContext,
	type ChainSelect,
	electChainWinner,
	mergeListSeatEntries,
	selectLaunchablePanelTabs,
	selectPanelTabComponent,
	selectSidebarPanelComponent,
	selectTranscriptNodeComponents,
};

import type { FileWorkspaceHost } from "./file-workspace";
import { exposeHostModules, registerHostModule } from "./host-modules";
import {
	browserTabsForSession,
	createTab,
	getHostState,
	type ManagedTab,
	setBrowserSession,
} from "./managed-browser-host";

export const hostReactBindings = {
	...React,
	Children,
	Component,
	Fragment,
	Profiler,
	PureComponent,
	StrictMode,
	Suspense,
	cloneElement,
	createContext,
	createElement,
	createRef,
	forwardRef,
	lazy,
	memo,
	startTransition,
	use,
	useActionState,
	useCallback,
	useContext,
	useDebugValue,
	useDeferredValue,
	useEffect,
	useEffectEvent,
	useId,
	useImperativeHandle,
	useInsertionEffect,
	useLayoutEffect,
	useMemo,
	useOptimistic,
	useReducer,
	useRef,
	useState,
	useSyncExternalStore,
	useTransition,
	createPortal: ReactDOM.createPortal,
	jsx,
	jsxs,
	// These are host values, not an ESM namespace. The compiler's CommonJS
	// interop must wrap the complete object for `import React from "react"`.
	__esModule: false,
};
export const hostReactDOMBindings = {
	...ReactDOM,
	createPortal: ReactDOM.createPortal,
	flushSync: ReactDOM.flushSync,
	version: ReactDOM.version,
	__esModule: false,
};
export const hostReactDOMClientBindings = {
	...ReactDOMClient,
	createRoot: ReactDOMClient.createRoot,
	hydrateRoot: ReactDOMClient.hydrateRoot,
	__esModule: false,
};

/**
 * The React surface compiled plugin modules bind to: the artifact compiler
 * maps the `React` identifier to `window.MusePiReact`, so whatever lands here
 * IS the plugin's whole platform. The react namespace itself has no
 * `createPortal` (that export lives in react-dom), and a plugin that portals
 * its popover crashed on open with "React.createPortal is not a function" —
 * spread the namespace and add the portal entry.
 */
function exposeHostReact(): void {
	// Pure selector tests and server-side imports have no browser global. The
	// compiled-plugin bridge is installed by the browser mounts below.
	if (typeof window === "undefined") return;
	(window as unknown as { MusePiReact: unknown }).MusePiReact = hostReactBindings;
	(window as unknown as { MusePiReactDOM: unknown }).MusePiReactDOM = hostReactDOMBindings;
	(window as unknown as { MusePiReactDOMClient: unknown }).MusePiReactDOMClient = hostReactDOMClientBindings;
	registerHostModule("slot-host", slotHostBindings);
	exposeHostModules();
	// The plugin's other platform surface: its own translation namespace.
	//
	// A compiled plugin module cannot import from client-core, so the namespace
	// API is injected the same way React is. Without it a plugin has to call the
	// flat `registerTranslations`, which shares one key space with the host and
	// with every other plugin — two plugins using `title` silently overwrite each
	// other and the winner depends on load order.
	(window as unknown as { MusePiI18n: unknown }).MusePiI18n = {
		register: registerTranslationNamespace,
		unregister: unregisterTranslationNamespace,
		bind: bindTranslationNamespace,
		/** The locale tag in effect, read live. */
		get locale(): string {
			return getLocaleSnapshot();
		},
		subscribe: subscribeLocale,
	};
}

/**
 * Renderer-side component slots: extensions
 * register components via `ctx.slots.register({ slot, moduleUrl })`, the
 * daemon compiles them to self-contained ESM and serves the code through
 * `extensions.list`; this module dynamically imports (blob: URL) and mounts
 * the default export into the slot. Enable/disable takes effect within the
 * 10s poll window — no restart, no rebuild.
 *
 * Slot names are a shared contract with the daemon
 * (@musepi/collab-proto/extension-slots — single authority): `extensions.list`
 * returns the declared exact/prefix slots, and the diagnostics hook compares
 * them against GUI_SLOT_HOSTS so a daemon-side slot with no desktop host
 * shows up in the extension center instead of silently missing.
 */

export {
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
export {
	SETTINGS_EXTENSION_SLOT,
	SETTINGS_ITEM_SLOT_PREFIX,
	SETTINGS_SECTION_SLOT,
} from "@musepi/client-ui-settings/client";
export {
	CAPABILITY_PANEL_SLOT,
	SCHEDULED_PANEL_SLOT,
	SIDEBAR_PANEL_SLOT_PREFIX,
} from "@musepi/client-ui-sidebar/client";
export {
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
	HERO_AGENT_PRESET_SLOT,
	HERO_BRAND_MARK_SLOT,
	HERO_FRAME_SLOT,
	HERO_OPTIONS_SLOT,
	HERO_WORKSPACE_SLOT,
	SESSION_INFO_AGENTS_SLOT,
	SESSION_INFO_SLOT,
	SESSION_INFO_SLOT_PREFIX,
};

/** 一条插件读数(卡片从扩展注册表筛出的 plugin-module / extension-module)。 */

/** 桌面端实际挂载的槽位(与 daemon 声明对比,诊断未挂载槽位)。
 *  exact 顺序与 collab-proto EXTENSION_SLOT_DECLARATION.exact 对齐。 */
/** 桌面端实际挂载的槽位(与 EXTENSION_SLOT_DECLARATION 对齐,诊断未挂载)。
 *  Values derived from the collab-proto single source of truth. */
export const GUI_SLOT_HOSTS = {
	exact: EXTENSION_SLOT_NAMES,
	prefixes: EXTENSION_SLOT_DECLARATION.prefixes,
} as const;

/**
 * The config form a slot component receives, mirroring the daemon's
 * `ConfigForm` over the RPC boundary.
 *
 * Shaped for a form: `getSnapshot` is synchronous (a form renders from it every
 * frame), writes are async and report whether the revision fence held.
 */
export interface SlotConfigForm {
	getSnapshot(): SlotConfigFormSnapshot;
	subscribe(listener: () => void): () => void;
	mutate(ops: readonly SlotConfigFieldOp[], expectedRevision?: number): Promise<boolean>;
	set(field: string, value: unknown): Promise<boolean>;
	unset(field: string): Promise<boolean>;
}

interface SlotConfigFormSnapshot {
	status: "ready" | "readonly" | "unavailable";
	/** Effective values: the manifest base with the user layer over it. */
	value: Record<string, unknown> | undefined;
	/** Manifest-declared defaults — what a cleared field returns to. */
	base: Record<string, unknown> | undefined;
	/** The user layer. Key PRESENCE marks an override, regardless of value. */
	user: Record<string, unknown> | undefined;
	revision: number | undefined;
	writable: boolean;
	mode: "host" | "memory";
}

/** One field edit; `unset` clears the user layer so the field re-inherits. */
type SlotConfigFieldOp = { kind: "set"; field: string; value: unknown } | { kind: "unset"; field: string };

export interface SlotComponent {
	slot: string;
	extensionId: string;
	label?: string;
	/** Self-contained ESM JavaScript (react bundled in). */
	code: string;
	/** Loopback URL of the same module, when the daemon serves artifacts as
	 *  resources — the mount fetches this instead of the inline code. */
	url?: string;
	/** Loopback URL of the component-scoped stylesheet, when it is served as a
	 *  resource rather than inline in {@link SlotComponent.css}. */
	cssUrl?: string;
	error?: string;
	/** Component-scoped CSS extracted at compile time (rendered via <style>). */
	css?: string;
	/** List-slot render order (ascending; registration order otherwise). */
	order?: number;
	/** Entry identity within its slot (one dock entry per pill); the mount key
	 *  and the injected stylesheet key include it, so two entries from one
	 *  plugin in the same list slot stay distinct. */
	id?: string;
	/** On-demand panel tabs render when opened but have no rail launcher. */
	availability?: "always" | "on-demand";
	/** conversation.chat.node slot: node kinds (transcriptNodeKind entryKey) this
	 *  renderer owns. No entryKinds → does not participate in per-kind
	 *  dispatch (targets other exact slots). */
	entryKinds?: string[];
	/** Keyed-slot dispatch key (entryKey): the key this contribution renders
	 *  for. `entryKinds` is the multi-key spelling chat.node uses. */
	key?: string;
	/** Settings-page nav identity (dsh `settings.section` owner options): the
	 *  registrant names the icon, search keywords and position of its page. */
	icon?: string;
	keywords?: readonly string[];
}

/** One compiled per-tool view from extensions.list (registerToolView —
 *  ). Module default export must be a
 *  ToolRenderer-shaped object ({ Summary, Body?, Card? }). */
export interface ToolViewItem {
	tool: string;
	extensionId: string;
	label?: string;
	/** Self-contained ESM JavaScript (react bundled in). Empty on compile failure. */
	code: string;
	/** Loopback URL of the same module (see {@link SlotComponent.url}). */
	url?: string;
	/** Loopback URL of the component-scoped stylesheet (see
	 *  {@link SlotComponent.cssUrl}). */
	cssUrl?: string;
	error?: string;
	/** Component-scoped CSS extracted at compile time. */
	css?: string;
}

/** One compiled widget type from extensions.list (registerWidget). */
type WidgetViewItem = ExtensionWidgetArtifact;
/** One status-bar segment from extensions.list (registerStatusBarSegment —
 *  static label rendered after the built-in model/mode/context segments,
 *  ordered by `order`). */
export interface StatusBarSegmentItem {
	/** Unique segment id (`statusbar.seg.<id>` slot key). */
	id: string;
	/** Static display label. */
	label: string;
	/** Order among daemon-contributed segments (ascending; registration order otherwise). */
	order?: number;
	/** Forward-compat renderer hint for hosts that register named renderers. */
	renderKey?: string;
	/** Extension entry path that contributed it (identity). */
	extensionPath: string;
}

/** One scrollbar skin from extensions.list (registerScrollbarSkin — the
 *  floating rail merges it over the built-in catalog by id). */
export interface ScrollbarSkinItem {
	id: string;
	displayName: string;
	base: "gummy" | "pacman";
	colors: { accent: string; track: string; eaten: string };
	size: number;
	pacGlyph?: string | null;
	/** Extension entry path that contributed it (identity). */
	extensionPath: string;
}

/** One rail destination contributed by an active extension
 *  (registerDestination), in the `extensions.list` wire shape. The GUI merges
 *  it over its built-in left column by id. `label` is literal display text
 *  (the rail's loose lookup shows a dot-free string as written) and `icon` an
 *  icon name. `extensionPath` is provenance: which entry contributed the row. */
export interface ExtensionDestinationItem {
	id: string;
	label: string;
	icon: string;
	morphIcon?: { idle: string; current: string };
	panelId?: string;
	/** Conversations opened from this destination stay on it (see
	 *  `ExtensionDestination.keepsLane`). The host reads it to decide whether a
	 *  pane's "open session" leaves the lane or fills its column. */
	keepsLane?: boolean;
	/** Position in the rail; `undefined` sorts last. */
	order?: number;
}

/** One normalized capability entry in extensions.list (10 kinds, TUI
 *  /extensions parity). Type home here so consumers (ExtensionsCenter,
 *  settings-sections) share one shape. */
export interface ExtensionItem {
	id: string;
	kind: string;
	name: string;
	displayName: string;
	description?: string;
	/**
	 * 插件自带的按语言分列显示名/说明（包内 `locale/<tag>.json`）。
	 * 缺省 = 该包只有一份文案，读 `displayName` / `description`。
	 * 语言由界面挑：`extensionDisplayName()` / `extensionDescription()`。
	 */
	displayNameI18n?: LocalizedPluginText;
	descriptionI18n?: LocalizedPluginText;
	/** Manifest-declared experimental status. */
	experimental?: boolean;
	/** 清单声明的图标：emoji、文字字形或 http(s)/file URI。 */
	icon?: string;
	/** 只在 Agent 预设里按会话提供（persona 包）。 */
	presetOnly?: boolean;
	/** Owns 包身份（package.json name + 包目录）：能力中心按它把同包模块收成包行组。 */
	packageName?: string;
	packagePath?: string;
	/** 清单声明默认不进能力中心主列表；启用后 pin 回主列表（设置库存面不受影响）。 */
	listedByDefault?: boolean;
	trigger?: string;
	path: string;
	source: { provider: string; providerName: string; level: "user" | "project" | "native" };
	state: "active" | "disabled" | "shadowed" | "discovered";
	disabledReason?: "provider-disabled" | "item-disabled" | "shadowed";
	shadowedBy?: string;
	/** 加载失败原因 —— 存在 = 扩展不可用(fail-loud,不静默消失)。 */
	loadError?: string;
	/** 来自内置注册表(BUILTIN_EXTENSIONS)的条目或标注行 —— 渲染"内置"徽章。 */
	builtin?: boolean;
	/** 只读展示项(主题包/渲染器包):无禁用语义,不渲染停用开关。 */
	readonly?: boolean;
	/** 插件清单声明的配置字段表(管理页;daemon 经 pi-wire 校验后下发)。 */
	config?: ConfigFieldDesc[];
	/** 被丢弃的坏配置字段及原因(fail-soft 证据)。 */
	configErrors?: ConfigFieldError[];
	/** 插件声明的资源占用(disk/memory/setup/models)。 */
	resources?: PluginResources;
	/** 已落盘的插件配置值(daemon 按字段钳制后下发;表单初始值)。 */
	configValues?: PluginConfigValues;
	/** 「包含的组件」状态(声明了组件的内置单元才有;详情弹层渲染开关行)。 */
	components?: PluginComponentDesc[];
	/** dsh「会话插件」面:显式预设白名单启用了该扩展的预设名列表。 */
	enabledInPresets?: string[];
	/** cordis 运行状态（仅接入 fiber 的条目才有;builtin 单元随 daemon
	 *  挂载,user 插件会话装载无宿主 fiber,缺省如实不显示）。 */
	runtime?: { fiberState: string; effects: number; operational: "running" | "stopped" };
	/** 「启用条件」:镜像设置键为 on 时启用。 */
	activation?: { kind: "setting"; key: string };
	/** 插件清单版本（extension-module 条目;宿主 runtime 透出,回退保护②）。 */
	version?: string;
	/** 宿主算出的可删除事实（dsh `removable`）：仅受管 `extensions/` 根下的
	 *  用户模块为 true。UI 只按此渲染卸载入口，`extensions.remove` 再校验。 */
	removable?: boolean;
	/** 不可删除时的事实原因（模块行）。 */
	removeBlockedReason?: "builtin" | "bundled" | "unmanaged-path";
	/** 兼容性预检判定（回退保护②;incompatible = 结构化拒绝的证据面,
	 *  exempted = 精确版本豁免放行,GUI 归因段据此渲染 + 提供豁免入口）。 */
	compatibility?: PluginCompatibility;
}

/**
 * 一个扩展在 `locale` 下的显示名：包内 locale 文件 → 清单单句文案 → 模块名。
 *
 * 语言属于界面，不属于 daemon：同一条 `extensions.list` 在中文 TUI 与英文 GUI
 * 里读出两个名字，服务端不必知道谁在看。
 */
export function extensionDisplayName(
	item: {
		readonly name: string;
		readonly displayName?: string;
		readonly displayNameI18n?: LocalizedPluginText;
	},
	locale: string,
): string {
	const localized = resolveLocalizedText(item.displayNameI18n, locale);
	return localized || item.displayName || item.name;
}

/** 同 {@link extensionDisplayName}，说明那一列。 */
export function extensionDescription(
	item: {
		readonly description?: string;
		readonly descriptionI18n?: LocalizedPluginText;
	},
	locale: string,
): string | undefined {
	return resolveLocalizedText(item.descriptionI18n, locale) || item.description;
}

export interface ExtensionTab {
	id: string;
	label: string;
	enabled: boolean;
	count: number;
}

export interface ProviderInfo {
	id: string;
	displayName: string;
	enabled: boolean;
}

/** Full extensions.list response — the single registry datum all slot
 *  hosts and the extension center consume. */
export interface ExtensionRegistryData {
	extensions: ExtensionItem[];
	tabs: ExtensionTab[];
	providers: ProviderInfo[];
	components: SlotComponent[];
	/** Per-tool renderer views (registerToolView
	 *  analogue): compiled modules dispatched by tool name in the
	 *  transcript. */
	toolViews: ToolViewItem[];
	/** Widget types contributed by active extensions (registerWidget):
	 *  daemon metadata plus the compiled renderer module. */
	widgets: WidgetViewItem[];
	/** Status-bar segments contributed by active extensions
	 *  (registerStatusBarSegment), rendered after the built-ins by `order`. */
	statusBarSegments: StatusBarSegmentItem[];
	/** Scrollbar skins contributed by active extensions (registerScrollbarSkin),
	 *  merged over the built-in catalog by id (old daemons omit the field). */
	scrollbarSkins?: ScrollbarSkinItem[];
	/** Rail destinations contributed by active extensions
	 *  (registerDestination), merged over the built-in left column by id
	 *  (`mergeDestinations`). Optional for the same reason as `scrollbarSkins`:
	 *  an older daemon omits the field entirely. */
	destinations?: ExtensionDestinationItem[];
	/** Slot contract from the daemon (collab-proto single authority). `catalog`
	 *  carries each slot's contract and occupants; older daemons omit it. */
	slots: {
		exact: readonly string[];
		prefixes: readonly string[];
		catalog?: readonly SlotCatalogEntry[];
		prefixCatalog?: readonly SlotPrefixCatalogEntry[];
	};
	/** Identity of the compiled contribution set (daemon-side). The poll
	 *  fetches the light form and full-fetches only when this changes. */
	version?: string;
	/** dsh「会话插件」面:完整组合的预设清单(旧 daemon 无该字段)。 */
	presets?: {
		id: string;
		label: string;
		isDefault?: boolean;
		rows?: { name: string; entryId: string | null; enabled: boolean; fiberPhase: "active" | "failed" | null }[];
	}[];
}

/** Props every extension component receives when mounted. Hosts pass what
 *  they have; a component must treat every field as optional — the same
 *  component may be mounted in different hosts (panel tab vs composer). */
/**
 * A namespace's config form, backed by the daemon's pluginConfig.* RPCs.
 *
 * Snapshot access is synchronous — a form renders from it every frame — so the
 * snapshot is cached locally and refreshed after each write (and on mount).
 * Writes report whether the revision fence held, which is the whole difference
 * from `settingsScope`: a stale editor is told it lost instead of clobbering.
 *
 * Not exported: only `ConfigFormSlotMount` needs it, and a host wanting a form
 * for its own namespace uses that component.
 */
function useConfigForm(rpc: RpcClient | null, namespace: string | undefined): SlotConfigForm | null {
	const [snapshot, setSnapshot] = useState<SlotConfigFormSnapshot | null>(null);
	const listenersRef = useRef(new Set<() => void>());

	const publish = useCallback((next: SlotConfigFormSnapshot): void => {
		setSnapshot(next);
		for (const listener of listenersRef.current) listener();
	}, []);

	const refresh = useCallback(async (): Promise<void> => {
		if (!rpc || !namespace) return;
		try {
			const view = await rpc.request<{ snapshot: SlotConfigFormSnapshot }>("pluginConfig.form", { namespace });
			publish(view.snapshot);
		} catch {
			// A namespace with no form is not an error the component needs to
			// render differently for — it simply gets no form.
			publish({
				status: "unavailable",
				value: undefined,
				base: undefined,
				user: undefined,
				revision: undefined,
				writable: false,
				mode: "memory",
			});
		}
	}, [rpc, namespace, publish]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	// Wire the mutable form object once per namespace/rpc, so a component can
	// hold it across renders without resubscribing.
	return useMemo(() => {
		if (!rpc || !namespace) return null;
		const write = async (ops: readonly SlotConfigFieldOp[], expectedRevision?: number): Promise<boolean> => {
			if (!ops || ops.length === 0) return true;
			const result = await rpc.request<{ applied: boolean; revision: number | undefined }>("pluginConfig.mutate", {
				namespace,
				ops,
				...(expectedRevision !== undefined ? { expectedRevision } : {}),
			});
			await refresh();
			return result.applied === true;
		};
		const form: SlotConfigForm = {
			getSnapshot: () =>
				snapshot ?? {
					status: "unavailable",
					value: undefined,
					base: undefined,
					user: undefined,
					revision: undefined,
					writable: false,
					mode: "memory",
				},
			subscribe: listener => {
				listenersRef.current.add(listener);
				return () => {
					listenersRef.current.delete(listener);
				};
			},
			mutate: write,
			set: (field, value) => write([{ kind: "set", field, value }]),
			unset: field => write([{ kind: "unset", field }]),
		};
		return form;
	}, [rpc, namespace, snapshot, refresh]);
}

/**
 * Mount a settings component with its namespace's config form.
 *
 * The form is built here rather than inside `SlotComponentMount` because the
 * namespace belongs to the EXTENSION, not to one component: an extension may
 * contribute several settings components and they all edit the same namespace
 * values, so they share one form — and therefore one revision fence between
 * them. Two editors on two components of one extension cannot clobber each
 * other silently.
 */
export function ConfigFormSlotMount({
	item,
	rpc,
	settingsScope,
	namespace,
}: {
	item: SlotComponent;
	rpc: RpcClient | null;
	settingsScope?: SlotComponentProps["settingsScope"];
	/** Namespace for the form; defaults to the component's extension id. */
	namespace?: string;
}): ReactNode {
	const configForm = useConfigForm(rpc, namespace ?? item.extensionId);
	return <SlotComponentMount item={item} rpc={rpc} settingsScope={settingsScope} configForm={configForm} />;
}

/**
 * The context a plugin component module's `apply(ctx)` receives.
 *
 * A module MAY export `apply` alongside its default component. It is called once
 * per module load, before the component mounts, and exists for contributions
 * that are NOT per-render: one shared stylesheet, one event source across the
 * plugin's panels, window-level listeners.
 *
 * Without it those contributions have no owner: a reload swaps the compiled
 * module, the old module is never run again, and whatever it installed stays in
 * the document for the life of the window (duplicate `<style>` tags, sockets
 * still open against a module nobody can unload).
 *
 * Host contract:
 * - `effect(dispose)` collects a teardown; disposers run in REVERSE order
 *   (later contributions may depend on earlier ones).
 * - `signal` aborts when the module is superseded or unmounted — pass it to
 *   `fetch`/`EventSource` rather than tracking lifetime by hand.
 * - Both are per-load: a recompiled module gets a fresh ctx, and the previous
 *   one's disposers have already run.
 */
export interface PluginClientContext {
	/** Register a teardown for a contribution this module installed. */
	effect(dispose: () => void, label?: string): void;
	/** Aborted when this module load is superseded or unmounted. */
	readonly signal: AbortSignal;
	/** The slot this component was mounted into (`conversation.input.model`, …). */
	readonly slot: string;
	/** The extension entry path this component came from. */
	readonly extensionId: string;
}
export interface CapabilityCenterPageNavigation {
	tab: "skills" | "plugins" | "marketplace";
	onTabChange(tab: "skills" | "plugins" | "marketplace"): void;
	/** 插件页模式（受控）：缺省管理面；设置深链以 inventory 进入全部库存。 */
	pluginsMode?: "manage" | "inventory";
	onPluginsModeChange?(mode: "manage" | "inventory"): void;
	onBack(): void;
}
/** Keyed `main` notifications destination: the shell owns the destination, so the page only needs
 *  the way back. */
export interface NotificationsPageNavigation {
	onBack(): void;
}
/** Settings shell contract (settings.shell): the shell owns nav + section
 *  state; the host supplies only the live edges it cannot own (provider
 *  event stream, back action, landing section/row, session opening, the
 *  instance pill element). */
export interface SettingsShellChannel {
	providerEvent?: StreamEvent | null;
	onBack(): void;
	initialSection?: string;
	initialRow?: { section: string; key: string; nonce: number } | null;
	onOpenSession?(sessionId: string): void;
	onCreateChat?(text: string): void;
	instanceControl?: ReactNode;
}
/** Keyed `main` artifact-library destination: the shell owns the destination
 *  and the preselected artifact (panel browse-all), the page owns the rest. */
export interface ArtifactsPageNavigation {
	onBack(): void;
	jumpDir?: string | null;
	onJumpConsumed?(): void;
}
/** Keyed `main` board destination: back, board-jump consumption, and the
 *  board-to-chat creation hand-off (leave and prompt the agent to build). */
export interface BoardPageNavigation {
	onBack(): void;
	jumpId?: string | null;
	onJumpConsumed?(): void;
	onChatCreate?(text: string): void;
}
/** Keyed `main` scheduled-tasks destination: back, the task to preselect on
 *  open (chat schedule-card jump), and opening a run's session. */
export interface ScheduledTasksPageNavigation {
	onBack(): void;
	initialTaskId?: string | null;
	onOpenSession?(id: string): void;
}
/** Keyed `main` PR-board destination: back only (the board keeps its own
 *  project internally). */
export interface PrBoardPageNavigation {
	onBack(): void;
}
export interface SlotComponentProps {
	/** Host content the entry wraps (hoc slots only). A contribution must
	 *  render it as-is; a fragment adds no box, so the owner's layout is
	 *  untouched. Absent on additive slots. */
	children?: ReactNode;
	/** Chain slots only: the value this entry's `select(owner)` returned to
	 *  win the election (dsh `matched`). Absent on every other kind. */
	matched?: unknown;
	/** Daemon RPC bridge (models.list / session.setModel / …). */
	rpc?: RpcClient | null;
	/** Second-tier panel fold state: true renders the capsule (icon strip)
	 *  form instead of the full panel. Only sidebar.panel.* mounts receive
	 *  it; absent means expanded, as everywhere else. */
	collapsed?: boolean;
	/** The sidebar slot's current width (expanded geometry), for panels that
	 *  size themselves inline instead of inheriting `--gui-side-w`. */
	width?: number | string;
	/** Expand the folded sidebar slot back to full width (the capsule's
	 *  "show full list" action). Absent when the host cannot fold. */
	onExpandPanel?: () => void;
	/** Active session id, when the host has one. */
	sessionId?: string | null;
	/** Session working directory, when the host has one. */
	cwd?: string;
	/** Host-owned navigation into another session (settings pages that list
	 *  sessions). Absent when the host cannot switch sessions. */
	onOpenSession?: (sessionId: string) => void;
	/** Close a session's header tab without deleting it again — used when a
	 *  lane already tore the session down (bot.delete) and the tab must go. */
	onCloseSession?: (sessionId: string) => void;
	/** Settings-page contract: hand an example sentence to the composer and
	 *  leave settings. Present only on settings.section page mounts whose page
	 *  offers "apply to composer" (connectors, marketplace examples). */
	onApplyPrompt?: (text: string) => void;
	/** Settings-page contract: create a new session and send `text` as its
	 *  first prompt, then leave settings. Distinct from `onApplyPrompt`, which
	 *  only fills the composer the user is already in. */
	onCreateChat?: (text: string) => void;
	/** Settings-page view contract: the section id this mount renders and the
	 *  surface's leave action. */
	settingsSection?: { id: string; close(): void };
	/** The slot id this component was registered into. */
	slot?: string;
	/** Extension path that contributed this component. */
	extensionId?: string;
	/** Navigation contract for the full-page keyed-main (capability) mount. */
	page?:
		| CapabilityCenterPageNavigation
		| NotificationsPageNavigation
		| ArtifactsPageNavigation
		| BoardPageNavigation
		| ScheduledTasksPageNavigation
		| PrBoardPageNavigation;
	/** Host-owned welcome and session surface contract for the keyed main conversation destination. */
	chatView?: ChatViewProps;
	/** The input card's full contract for conversation.composer.bar: the same props the
	 *  built-in Composer takes, in either mode. The host keeps state ownership;
	 *  a contributor only renders it. */
	composer?: ComposerProps;
	/** Full right-panel shell contract for panel.shell. */
	panelShell?: ComponentProps<typeof ContextPanel>;
	/** Settings shell contract for settings.shell. */
	settingsShell?: SettingsShellChannel;
	/** Managed browser pane contract for panel.tab.browser. */
	browser?: {
		open: boolean;
		openRequest?: { url: string; nonce: number } | null;
		onTakeover?(info: { tabId: string; url: string; title: string }): void;
	};
	/** Current right-panel tab instance; present only for panel.tab.* mounts. */
	panelTab?: {
		id: string;
		surface: string;
		target: string | null;
		label: string;
		readOnly: boolean;
		dedupeKey?: string | null;
	};
	/** Host-owned file tabs, drafts, reveal requests, and editor history. */
	fileWorkspace?: FileWorkspaceHost;
	/** Host-owned project-knowledge reveal requests and the todo hand-off
	 *  (panel.tab.notes): the agent's `knowledge` show requests land here
	 *  because only the host session store carries their nonces. */
	knowledge?: {
		showPlanRequest?: { directory: string; id: string; title: string; nonce: number } | null;
		showNoteRequest?: { directory: string; id: string; title: string; nonce: number } | null;
		onSendTodoToNewSession?(text: string): void;
	};
	/** Host-owned artifact reveal actions (panel.tab.artifacts): session
	 *  files are derived host-side from the live snapshot; opening one
	 *  previews it in the files surface, which only the host can route. */
	artifacts?: {
		sessionFiles?: readonly SessionArtifactFile[];
		onOpenFile?(path: string): void;
		onBrowseFolder?(): void;
		onOpenLibrary?(dir?: string): void;
	};
	/** Host-owned jobs-pane visibility (panel.tab.jobs): the pane polls only
	 *  while the right panel is open — a closed panel keeps bodies mounted,
	 *  so mounting alone is not visibility. */
	jobs?: {
		visible?: boolean;
	};
	/** Host-owned turn-review inputs (panel.tab.review): transcript entries
	 *  and the turn-files reveal request live in the host session store;
	 *  opening a file routes into the files surface only the host can open. */
	review?: {
		entries?: readonly SessionEntry[];
		reviewRequest?: { path: string; nonce: number } | null;
		onOpenFile?(path: string): void;
	};
	/** Host-owned trajectory inputs (panel.tab.trajectory): the entry window,
	 *  older-history paging and branch-navigation callbacks all live in the
	 *  host session store / ChatView wiring. */
	trajectory?: {
		entries?: readonly unknown[];
		fullEntries?: readonly unknown[] | null;
		pathEntries?: readonly unknown[] | null;
		fullLoading?: boolean;
		fullError?: boolean;
		onLoadOlderHistory?: () => void;
		modelId?: string;
		roundDurations?: RoundDurationMap;
		onJumpToEntry?: (entryId: string) => void;
		leafId?: string | null;
		activePathIds?: ReadonlySet<string>;
		onBranchTo?(id: string): void;
		onSwitchTo?(id: string): void;
		onForkAt?(id: string): void;
	};
	/** Shared token formatter so plugin readouts match the host transcript. */
	formatTokens?: (value: number) => string;
	/** Settings read/write proxy bound to this extension's keys
	 *  (settings.get/settings.set RPC — the daemon gates writes on
	 *  registerSetting keys). Keyed settings-item components receive it;
	 *  other hosts pass nothing. */
	settingsScope?: {
		get(keys: string[]): Promise<Record<string, unknown>>;
		set(key: string, value: unknown): Promise<void>;
	} | null;
	/**
	 * The namespace's config form — the settings contract a real form needs on
	 * top of `settingsScope`: a revision fence (so a stale write is refused
	 * rather than clobbering a newer one) and a base/user split (so "did the
	 * user set this" is answerable, and a field can be reset to inherit).
	 *
	 * Absent when the host has no namespace for the component, the same as
	 * `settingsScope`; a component that needs it must treat it as optional.
	 */
	configForm?: SlotConfigForm | null;
	/** Daemon-side extension RPC bridge (registerRpc
	 *  analogue): invoke a JSON-RPC method registered by THIS extension
	 *  (ext.call RPC). Bound to the component's extensionId; absent when
	 *  no rpc bridge is available. */
	extensionCall?: (method: string, params?: unknown) => Promise<unknown>;
	/** conversation.chat.node slot。宿主(渲染器)按节点
	 *  kind(entryKey)派发到注册组件;组件可用 `children`(内建 MusePi 渲染)做
	 *  增强/追加,或独立渲染。核心消息渲染仍由宿主持有 —— 扩展只贡献到 slot。 */
	node?: {
		/** 该 transcript 条目的原始 wire 值。 */
		entry: SessionEntry;
		/** transcriptNodeKind(entry) —— slot 的派发键(entryKey)。 */
		kind: string;
		/** 归属回合序号(可选)。 */
		turnIndex?: number;
		/** 内建 MusePi 对该条目的渲染 —— 用于“增强而不替换核心渲染”。 */
		children?: ReactNode;
	} | null;
	/** turn 级上下文。用于回合底 footer / 总结面板。 */
	turn?: {
		turnIndex: number;
		userText?: string;
		assistantMessageId?: string;
		usage?: { input?: number; output?: number; cache?: number };
		durationMs?: number;
	} | null;
	/** `chat.session-info.*` 分区的只读卡片数据(宿主已从共享扩展注册表读好)。 */
	sessionInfo?: SessionInfoSlotData | null;
}

/** ── 全局单例 registry 数据源 ─────────────────────────────────────
 * 所有消费者(右面板/设置页/composer/rail/扩展中心/状态卡/motion 注入)
 * 共享**一个** extensions.list 轮询 + extensions.changed 即时刷新,而不是
 * 每个宿主独立轮询(此前 N 个宿主 = N 个轮询,同一 daemon 同一数据)。
 * 首个宿主挂载时启动,最后一个卸载时停止;失败保留旧数据不闪空。 */

interface RegistryStoreState {
	data: ExtensionRegistryData | null;
	version: string | null;
	timer: Timer | null;
	refs: number;
	unlisten?: () => void;
}

const registryStores = new WeakMap<RpcClient, RegistryStoreState>();

const POLL_MS = 10_000;

function startRegistryStore(rpc: RpcClient, notify: () => void): void {
	const st = registryStores.get(rpc)!;
	/** Full fetch: carries the compiled slot/view payloads. `delivery: "url"`
	 *  makes the daemon publish each module on its loopback origin and answer
	 *  with URLs, so this response stays metadata and a slot fetches the one
	 *  module it mounts. */
	const loadFull = (): void => {
		void rpc
			.request<ExtensionRegistryData | null>("extensions.list", { delivery: "url" })
			.then(res => {
				if (!res) return;
				// Warm the boot-critical module: the chat surface is imported the
				// moment a session opens, and its parse is the longest single step
				// on that path. Fetching it together with the registry overlaps it
				// with everything else the shell does before the first click.
				const chat = res.components?.find(
					c =>
						c.slot === MAIN_SLOT &&
						(c.key === MAIN_CONVERSATION_KEY || c.entryKinds?.includes(MAIN_CONVERSATION_KEY) === true) &&
						(c.url || c.code),
				);
				if (chat) {
					// The module runs against the host's React the moment it
					// evaluates; publishing it here (the mount path does the same)
					// keeps the prefetch from being the first, React-less evaluation.
					exposeHostReact();
					void importCompiledModule(chat).catch(() => undefined);
				}
				st.version = res.version ?? null;
				if (res !== st.data) {
					st.data = res;
					notify();
				}
			})
			.catch(() => {
				// 轮询失败保留上次数据(瞬时断连不闪空)
			});
	};
	/** Poll: light rows only. The compiled payload is the expensive half and
	 *  only changes with the contribution set, so a matching `version` keeps
	 *  the last full payload in place. */
	const load = (): void => {
		if (document.visibilityState === "hidden") return;
		void rpc
			.request<ExtensionRegistryData | null>("extensions.list", { components: false })
			.then(res => {
				if (!res) return;
				if (!st.data || st.version === null || res.version !== st.version) {
					loadFull();
					return;
				}
				// Merge the fresh light rows over the full payload: slot consumers
				// keep their compiled components, the list keeps its state.
				st.data = { ...st.data, ...res, components: st.data.components };
				notify();
			})
			.catch(() => {
				// 轮询失败保留上次数据(瞬时断连不闪空)
			});
	};
	loadFull();
	st.timer = setInterval(load, POLL_MS);
	st.unlisten = rpc.addEventListener(event => {
		const payload = event.payload as { type?: string } | undefined;
		// HMR + mutation RPCs:daemon 清缓存后广播 extensions.changed,
		// 立即重拉 —— 不等下一个轮询周期。
		if (payload?.type === "extensions.changed") loadFull();
	});
}

/** 订阅全局 registry 数据(单例)。返回完整响应,消费者自行过滤子集。 */
export function useExtensionRegistry(rpc: RpcClient | null): ExtensionRegistryData | null {
	const [, setVersion] = useState(0);
	useEffect(() => {
		if (!rpc) return;
		let st = registryStores.get(rpc);
		if (!st) {
			st = { data: null, version: null, timer: null, refs: 0 };
			registryStores.set(rpc, st);
		}
		st.refs += 1;
		const first = st.refs === 1;
		if (first) startRegistryStore(rpc, () => setVersion(v => v + 1));
		else setVersion(v => v + 1); // 已启动:立即同步当前数据
		return () => {
			st!.refs -= 1;
			if (st!.refs === 0) {
				clearInterval(st!.timer ?? undefined);
				st!.unlisten?.();
				st!.data = null;
				st!.version = null;
			}
		};
	}, [rpc]);
	return rpc ? (registryStores.get(rpc)?.data ?? null) : null;
}

/** Daemon-declared slots with no desktop mount point (diagnostics: a new
 *  slot added in collab-proto surfaces here before the GUI implements it). */
export function useUnhostedSlots(rpc: RpcClient | null): string[] {
	const data = useExtensionRegistry(rpc);
	return useMemo(() => {
		if (!data?.slots) return [];
		return data.slots.exact.filter(s => !(GUI_SLOT_HOSTS.exact as readonly string[]).includes(s));
	}, [data]);
}

/** Warm compiled slot modules without rendering their component.
 *
 *  A slot that mounts lazily (the right-panel shell arms on first open) pays
 *  the module fetch at the moment it first appears: the first click that
 *  mounted it spent a frame or more waiting for the import and read as "the
 *  toggle did nothing", and the click that arrived after the load folded the
 *  freshly mounted panel. The browser's module cache is keyed by URL, so the
 *  mount-time import becomes a cache hit.
 */
export function preloadSlotModules(components: readonly SlotComponent[]): void {
	for (const item of components) {
		if (item.error || (item.code.length === 0 && !item.url)) continue;
		exposeHostReact();
		void importCompiledModule(item).catch(() => {
			// A failed preload leaves the mount-time error path untouched.
		});
	}
}

/** Pick compiled components registered for one exact slot. For `keyed`
 *  slots the caller passes the dispatch key (`entryKey`): only entries
 *  whose `key` (or `entryKinds`, the chat-node spelling) carries it match,
 *  and the winner takes the cell like `single`. */
export function useSlotComponents(rpc: RpcClient | null, slot: string, entryKey?: string): SlotComponent[] {
	const data = useExtensionRegistry(rpc);
	return useMemo(() => slotComponentsFor(data?.components ?? [], slot, entryKey), [data, slot, entryKey]);
}

/** Crash-face seat (`error.fallback`, single/root in collab-proto): a plugin
 *  occupying it renders the region/inline error face for other seats. */
export const ERROR_FALLBACK_SLOT = "error.fallback";

/** Per-entry crash isolation for one slot mount (per-entry supervision):
 *  a contributor that throws while rendering degrades to its slot's fallback
 *  (chain) or an inline crash face — never to the app root. The face is the
 *  `error.fallback` plugin's when one occupies the seat, receiving
 *  {error, scope, slotKey, extensionId, label, reset} as `matched`; a face
 *  that itself crashes lands on the built-in face because the face's own
 *  mount skips the plugin lookup. Every catch is reported by the shared
 *  boundary into the renderer diagnostic ring with slot + extension
 *  identity. `resetKey` (mount generation + module identity) re-arms the
 *  boundary when the contribution is recompiled or remounted. */
/** Sidebar-panel seats take part in the keeper's pane-visibility system
 *  (`gui-side-panel.css`): an error surface for one must wear the pane's
 *  classes so it hides with the inactive panes and takes the card's place
 *  when its own panel is active. Rendered bare it fell into the keeper's
 *  flow and painted below the active card. */
function sidebarPaneClass(slot: string): string | undefined {
	if (slot === "sidebar.panel.scheduled") return "gui-pane-side gui-scheduled-slot";
	if (slot === "sidebar.panel.capability") return "gui-pane-side gui-capability-slot";
	if (slot.startsWith("sidebar.panel.")) return "gui-pane-side gui-contributed-slot";
	return undefined;
}

function SlotEntryGuard({
	item,
	rpc,
	resetKey,
	fallback,
	children,
}: {
	item: SlotComponent;
	rpc?: RpcClient | null;
	resetKey: string;
	/** Chain seats: the owner's content, rendered silently on crash. */
	fallback?: ReactNode;
	children: ReactNode;
}): ReactNode {
	const isFaceSeat = item.slot === ERROR_FALLBACK_SLOT;
	const faceItems = useSlotComponents(isFaceSeat ? null : (rpc ?? null), ERROR_FALLBACK_SLOT);
	const faceItem = isFaceSeat ? undefined : faceItems[0];
	const label = item.label ?? item.slot;
	const paneClass = sidebarPaneClass(item.slot);
	if (fallback !== undefined) {
		return (
			<ErrorBoundary fallback={fallback} scope={item.slot} label={label} resetKey={resetKey}>
				{children}
			</ErrorBoundary>
		);
	}
	return (
		<ErrorBoundary
			variant="inline"
			scope={item.slot}
			label={label}
			resetKey={resetKey}
			fallback={
				faceItem
					? info => (
							<SlotComponentMount
								item={faceItem}
								rpc={rpc}
								matched={{
									error: { name: info.error.name, message: info.error.message, stack: info.error.stack },
									scope: item.slot,
									slotKey: item.slot,
									extensionId: item.extensionId,
									label,
									reset: info.reset,
								}}
							/>
						)
					: paneClass
						? info => (
								<div className={paneClass}>
									<InlineError
										className="gui-slot-error"
										title={label}
										message={info.error.message || undefined}
										details={formatGuiErrorDetails(info.error, info.componentStack)}
										onRetry={info.reset}
									/>
								</div>
							)
						: undefined
			}
		>
			{children}
		</ErrorBoundary>
	);
}

/** Owner context a chain contribution's `select` judges (plain data only —
 *  the dsh chain contract: a pure function of the owner, first non-null wins). */
/** Pick compiled components whose slot starts with a namespace prefix
 *  (内核级 slot:PANEL_TAB_SLOT_PREFIX 等按前缀自动挂载)。 */
export function useSlotComponentsByPrefix(rpc: RpcClient | null, prefix: string): SlotComponent[] {
	const data = useExtensionRegistry(rpc);
	// A fresh array literal is a new dep each render; key the memo on the
	// joined list so the sort does not rerun under an unchanged registry.
	const prefixes = typeof prefix === "string" ? [prefix] : prefix;
	const prefixKey = prefixes.join("\u0000");
	return useMemo(() => slotComponentsByPrefix(data?.components ?? [], prefixes), [data, prefixKey]);
}

export function resolveManagedBrowserPanelTab(options?: {
	forceNew?: boolean;
	url?: string;
	sessionId?: string | null;
}): ManagedTab {
	if (options?.sessionId !== undefined) setBrowserSession(options.sessionId);
	const current = getHostState();
	const scoped = browserTabsForSession(current.sessionId, current);
	const active = options?.forceNew === true ? undefined : scoped.find(tab => tab.id === current.activeId);
	if (active) return active;
	void createTab(options?.url ?? "about:blank", { sessionId: current.sessionId }).catch(() => {});
	const created = browserTabsForSession(getHostState().sessionId, getHostState()).find(
		tab => tab.id === getHostState().activeId,
	);
	if (!created) throw new Error("managed browser tab creation did not publish an active tab");
	return created;
}

/** Mount every extension-contributed component registered for a slot.
 *
 *  `fallback` 属于「该槽位必须有内容」的宿主(信息卡的分区):没有任何可渲染
 *  贡献时渲染宿主内置实现,而不是留白。编译失败的贡献(`error` 有值、`code`
 *  为空)同样按不可用处理 —— 卡片里放一个错误框不如继续显示内置读数。
 *
 *  `overlay` 是给「fallback 里持有状态」的槽位用的(输入卡草稿、DOM 状态):
 *  它让 fallback **永久挂载**,有贡献时把它包进一个隐藏容器而不是卸载,所以
 *  插件接管时草稿不会丢。参考实现的同一条规则:fallback 只隐藏、不卸载。 */
export function SlotComponentHost({
	rpc,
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
	slot: string;
	/** Keyed slots only: the dispatch key this occurrence renders for. */
	entryKey?: string;
	sessionId?: string | null;
	cwd?: string;
	page?: SlotComponentProps["page"];
	chatView?: SlotComponentProps["chatView"];
	composer?: SlotComponentProps["composer"];
	panelShell?: SlotComponentProps["panelShell"];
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
	const items = useSlotComponents(rpc, slot, entryKey);
	// Scope gate: a `session` slot mounted without a session binding never
	// mounts its contributions — the fallback (or nothing) stands in, the
	// same outcome as no contribution. `session-maybe` mounts freely.
	const scopeGated = slotScopeOf(slot) === "session" && !sessionId;
	// Chain slots: load each candidate's module once to read its optional
	// `select(owner)` export, elect the first non-null in order, and render
	// only the winner (with `matched`). While electing (or on no match) the
	// fallback renders, exactly the no-contribution path below.
	const isChain = slotKindOf(slot) === "chain";
	const [chainWinner, setChainWinner] = useState<{ item: SlotComponent; matched: unknown } | null | undefined>(
		undefined,
	);
	useEffect(() => {
		if (!isChain) return;
		if (scopeGated) {
			setChainWinner(null);
			return;
		}
		let alive = true;
		void (async () => {
			const selects = new Map<SlotComponent, ChainSelect | undefined>();
			for (const item of items) {
				if (item.error !== undefined) continue;
				try {
					exposeHostReact();
					const mod = (await importCompiledModule(item)) as { select?: unknown };
					if (typeof mod.select === "function") selects.set(item, mod.select as ChainSelect);
				} catch {
					// A candidate whose module will not load simply never elects.
				}
				if (!alive) return;
			}
			if (alive) {
				setChainWinner(electChainWinner(items, selects, { slot, sessionId, cwd }));
			}
		})();
		return () => {
			alive = false;
		};
	}, [isChain, items, slot, sessionId, cwd]);
	if (isChain) {
		const winner = chainWinner;
		if (!winner) return fallback ?? null;
		return (
			<SlotComponentMount
				key={`${winner.item.extensionId}:${winner.item.slot}`}
				item={winner.item}
				rpc={rpc}
				sessionId={sessionId}
				cwd={cwd}
				page={page}
				chatView={chatView}
				composer={composer}
				panelShell={panelShell}
				settingsShell={settingsShell}
				browser={browser}
				sessionInfo={sessionInfo}
				matched={winner.matched}
				guardFallback={fallback ?? null}
			>
				{children}
			</SlotComponentMount>
		);
	}
	const keyedUngated = slotKindOf(slot) === "keyed" && entryKey === undefined;
	const renderable =
		scopeGated || keyedUngated ? [] : fallback === undefined ? items : items.filter(item => item.error === undefined);
	if (fallback !== undefined && renderable.length === 0 && !overlay) return <>{fallback}</>;
	return (
		<>
			{/* overlay: the fallback keeps its tree position for good. The wrapper is
			 *  always mounted — `display: contents` makes it generate no box, so the
			 *  fallback lays out as if it were a direct child — and only switching to
			 *  `display: none` hides it when a contribution wins. Rendering it
			 *  conditionally (or unmounting it) would destroy the state it holds:
			 *  the composer slot's fallback IS the real Composer, so its draft lives
			 *  here. Same technique as the reference's chain overlay. */}
			{fallback !== undefined && overlay ? (
				<div data-slot-overlay-fallback={slot} style={{ display: renderable.length === 0 ? "contents" : "none" }}>
					{fallback}
				</div>
			) : null}
			{renderable.map(item => (
				<SlotComponentMount
					key={`${item.extensionId}:${item.id ?? item.slot}`}
					item={item}
					rpc={rpc}
					sessionId={sessionId}
					cwd={cwd}
					page={page}
					chatView={chatView}
					composer={composer}
					panelShell={panelShell}
					settingsShell={settingsShell}
					browser={browser}
					sessionInfo={sessionInfo}
				>
					{children}
				</SlotComponentMount>
			))}
		</>
	);
}

/** 单个槽位组件挂载(动态 tab/rail 注入用——内核级 slot 的宿主侧接收端)。
 *  扩展组件收到 SlotComponentProps(rpc/sessionId/cwd/slot/extensionId),
 *  全部可选 —— 宿主持有哪项传哪项。 */
/** Materialized slot components by artifact identity (revisioned URL or
 *  exact inline source): a remount after the first load renders
 *  synchronously instead of flashing blank through another async import —
 *  dsh's memoized materialization (`loadCache`), adapted to this host. The
 *  identity is safe because delivery URLs are revisioned by content
 *  (extension-service publishArtifacts) and inline code is its own key.
 *  `apply()` still runs per mount below; only the evaluated module and its
 *  component are shared, exactly like an ESM module record. */
interface SlotCompEntry {
	mod: { default?: unknown; apply?: unknown };
	Comp: ComponentType<SlotComponentProps>;
}

const slotCompCache = new Map<string, SlotCompEntry>();
const SLOT_COMP_CACHE_MAX = 64;

function slotCompKey(item: SlotComponent): string | null {
	if (item.url) return item.url;
	return item.code ? item.code : null;
}

function cacheSlotComp(key: string, entry: SlotCompEntry): void {
	slotCompCache.delete(key);
	slotCompCache.set(key, entry);
	if (slotCompCache.size > SLOT_COMP_CACHE_MAX) {
		const oldest = slotCompCache.keys().next().value;
		if (oldest !== undefined) slotCompCache.delete(oldest);
	}
}

/** Load (or reuse) a slot module and its component, without running apply(). */
async function loadSlotModule(item: SlotComponent): Promise<SlotCompEntry> {
	// Compiled components bind to the HOST react instance via the
	// `React` identifier (window.MusePiReact) — see
	// daemon/extension-artifact-compiler.ts. Inject before import.
	exposeHostReact();
	const mod = (await importCompiledModule(item)) as {
		default?: unknown;
		apply?: (ctx: PluginClientContext) => void;
	};
	const Comp = mod?.default;
	if (typeof Comp !== "function") {
		throw new Error("component module must export a default React component");
	}
	const entry: SlotCompEntry = { mod, Comp: Comp as ComponentType<SlotComponentProps> };
	const key = slotCompKey(item);
	if (key) cacheSlotComp(key, entry);
	return entry;
}

/** Warm a slot component ahead of its mount (dsbot's lazy `preload()`: the
 *  resolved component is cached, so the first render is synchronous).
 *  `apply()` still runs per mount; preloading only fetches and evaluates. */
export function preloadSlotComponent(item: SlotComponent): Promise<ComponentType<SlotComponentProps> | null> {
	const key = slotCompKey(item);
	if (!key || item.error) return Promise.resolve(null);
	const hit = slotCompCache.get(key);
	if (hit) return Promise.resolve(hit.Comp);
	return loadSlotModule(item)
		.then(entry => entry.Comp)
		.catch(() => null);
}

function peekSlotComponent(item: SlotComponent): ComponentType<SlotComponentProps> | null {
	const key = slotCompKey(item);
	return key ? (slotCompCache.get(key)?.Comp ?? null) : null;
}

export function SlotComponentMount({
	item,
	rpc,
	sessionId,
	cwd,
	onOpenSession,
	onCloseSession,
	onApplyPrompt,
	onCreateChat,
	settingsSection,
	page,
	chatView,
	composer,
	panelShell,
	settingsShell,
	browser,
	settingsScope,
	panelTab,
	fileWorkspace,
	knowledge,
	artifacts,
	jobs,
	review,
	trajectory,
	node,
	turn,
	sessionInfo,
	configForm,
	matched,
	guardFallback,
	collapsed,
	width,
	onExpandPanel,
	children,
}: {
	item: SlotComponent;
	rpc?: RpcClient | null;
	sessionId?: string | null;
	cwd?: string;
	onOpenSession?: SlotComponentProps["onOpenSession"];
	onCloseSession?: SlotComponentProps["onCloseSession"];
	onApplyPrompt?: SlotComponentProps["onApplyPrompt"];
	onCreateChat?: SlotComponentProps["onCreateChat"];
	settingsSection?: SlotComponentProps["settingsSection"];
	page?: SlotComponentProps["page"];
	/** Host-owned welcome and session surface contract (keyed main, conversation key only). */
	chatView?: SlotComponentProps["chatView"];
	/** Full input-card contract (conversation.composer.bar only). */
	composer?: SlotComponentProps["composer"];
	panelShell?: SlotComponentProps["panelShell"];
	settingsShell?: SlotComponentProps["settingsShell"];
	browser?: SlotComponentProps["browser"];
	/** Settings read/write proxy (keyed settings-item hosts inject it). */
	settingsScope?: SlotComponentProps["settingsScope"];
	/** Current right-panel tab instance (panel.tab.* only). */
	panelTab?: SlotComponentProps["panelTab"];
	/** Host-owned file workspace contract (panel.tab.files only). */
	fileWorkspace?: SlotComponentProps["fileWorkspace"];
	/** Host-owned project-knowledge requests (panel.tab.notes only). */
	knowledge?: SlotComponentProps["knowledge"];
	/** Host-owned artifact reveal actions (panel.tab.artifacts only). */
	artifacts?: SlotComponentProps["artifacts"];
	/** Host-owned jobs-pane visibility (panel.tab.jobs only). */
	jobs?: SlotComponentProps["jobs"];
	/** Host-owned turn-review inputs (panel.tab.review only). */
	review?: SlotComponentProps["review"];
	/** Host-owned trajectory inputs (panel.tab.trajectory only). */
	trajectory?: SlotComponentProps["trajectory"];
	/** conversation.chat.node slot 节点上下文: 命中
	 *  kind 的组件收到它,可用 node.children 增强或完全自绘。 */
	node?: SlotComponentProps["node"];
	/** turn 级上下文。 */
	turn?: SlotComponentProps["turn"];
	/** `chat.session-info.*` 分区的只读卡片数据。 */
	sessionInfo?: SlotComponentProps["sessionInfo"];
	/** 该组件的 config form(宿主从 pluginConfig.* 构造);缺省时本组件
	 *  按 extensionId 自行构造一个。 */
	configForm?: SlotConfigForm | null;
	/** Chain winner's `matched` value (chain slots only). */
	matched?: unknown;
	/** Crash fallback for this mount (chain seats): the owner's content,
	 *  rendered when the contribution throws. Undefined → inline crash face. */
	guardFallback?: ReactNode;
	/** Second-tier fold state forwarded to sidebar.panel.* mounts. */
	collapsed?: boolean;
	/** Sidebar slot width forwarded alongside `collapsed`. */
	width?: number | string;
	/** Expand the folded sidebar slot back to full width (the capsule's
	 *  "show full list" action). Only sidebar.panel.* mounts receive it. */
	onExpandPanel?: () => void;
	/** hoc slots: the owner's content, rendered by the contribution. */
	children?: ReactNode;
}): ReactNode {
	const [error, setError] = useState<string | null>(null);
	// This mount's module-level teardown (see the pply(ctx) call below). Held in
	// This mount's module-level teardown (see the apply(ctx) call below). Held
	// resolved — a local would be out of scope by then.
	const moduleTeardown = useRef<(() => void) | null>(null);
	const [Comp, setComp] = useState<ComponentType<SlotComponentProps> | null>(() => peekSlotComponent(item));
	// The form is always constructed (never conditionally) — a component with
	// no namespace simply gets `null`, which is what "no form" means.
	const ownConfigForm = useConfigForm(rpc ?? null, item.extensionId);
	const resolvedConfigForm = configForm !== undefined ? configForm : ownConfigForm;
	// Scope binding generation (dsh session/session-maybe semantics): the
	// mounted component remounts when its session binding changes — for
	// `session-maybe` the FIRST binding is adopted without remounting (a
	// blank entry mounting pre-session keeps its state), later changes
	// remount. `root` slots never remount for scope. The module-load
	// effect above is untouched: remounting resets view state, not the
	// module's apply() lifetime (the mount owns that).
	const scope = slotScopeOf(item.slot);
	const scopeGatedMount = scope === "session" && !sessionId;
	const [gen, setGen] = useState(0);
	const boundSessionRef = useRef<string | null>(null);
	const prevSessionRef = useRef(sessionId);
	useEffect(() => {
		if (scope === "session-maybe") {
			if (!sessionId) return;
			if (boundSessionRef.current === null) {
				boundSessionRef.current = sessionId;
				return;
			}
			if (boundSessionRef.current !== sessionId) {
				boundSessionRef.current = sessionId;
				setGen(g => g + 1);
			}
			return;
		}
		if (scope === "session" && prevSessionRef.current !== sessionId) {
			prevSessionRef.current = sessionId;
			setGen(g => g + 1);
		}
	}, [scope, sessionId]);
	// Component-scoped CSS (daemon extracts it at compile time): inject a
	// <style> beside the component and drop it on unmount.
	useEffect(() => {
		if (!item.css && !item.cssUrl) return;
		const style = document.createElement("style");
		style.setAttribute("data-slot-css", `${item.extensionId}:${item.id ?? item.slot}`);
		document.head.appendChild(style);
		// Inline when the daemon sent it, fetched when it published the sheet as
		// its own artifact resource — the slot paints either way, and a fetched
		// sheet lands right after the module it belongs to.
		let alive = true;
		if (item.css) style.textContent = item.css;
		else if (item.cssUrl) {
			void fetch(item.cssUrl)
				.then(res => (res.ok ? res.text() : ""))
				.then(text => {
					if (alive && text) style.textContent = text;
				})
				.catch(() => {
					// A missing sheet leaves the slot unstyled, never unmounted.
				});
		}
		return () => {
			alive = false;
			style.remove();
		};
	}, [item.css, item.cssUrl, item.extensionId, item.slot]);
	useLayoutEffect(() => {
		if (scopeGatedMount) return;
		let alive = true;
		// Daemon compile failure (item.error set + empty code): the blob
		// import of "" would fail with a misleading "must export a default
		// React component" — surface the daemon's real error instead.
		if (item.error) {
			setError(item.error);
			return () => {
				alive = false;
			};
		}
		// Module-level setup: a plugin whose contribution is NOT per-render
		// (one stylesheet, one shared event source, window listeners) has
		// nowhere else to put it, and no way to clean it up. `apply(ctx)`
		// gets a disposer list and an abort signal that this mount owns —
		// both die with the component, including on a reload that swaps
		// `item.code` for the recompiled module. A module with no `apply`
		// export is the common case (a pure component) and stays as it was.
		const runApply = (mod: { apply?: unknown }): void => {
			if (typeof mod.apply !== "function") return;
			const controller = new AbortController();
			const disposers: Array<() => void> = [];
			moduleTeardown.current = () => {
				controller.abort();
				// Reverse order: later contributions may depend on earlier
				// ones (a listener registered on top of an open connection).
				for (let i = disposers.length - 1; i >= 0; i--) disposers[i]?.();
			};
			(mod.apply as (ctx: PluginClientContext) => void)({
				effect(dispose, label) {
					void label;
					disposers.push(dispose);
				},
				signal: controller.signal,
				slot: item.slot,
				extensionId: item.extensionId,
			});
		};
		const cleanup = (): void => {
			alive = false;
			// Run the module's teardown BEFORE the next load replaces it: a
			// reload would otherwise leave the old stylesheet in <head> and the
			// old EventSource open against a module nobody will ever unload.
			moduleTeardown.current?.();
			moduleTeardown.current = null;
		};
		// Synchronous path (dsh materialization parity): a previously
		// materialized revision renders this same frame, and apply() runs
		// in this layout effect — before paint, exactly as the async path
		// awaited it before first render.
		const key = slotCompKey(item);
		const cached = key ? slotCompCache.get(key) : undefined;
		if (cached) {
			runApply(cached.mod);
			if (Comp !== cached.Comp) setComp(() => cached.Comp);
			return cleanup;
		}
		void (async () => {
			try {
				const entry = await loadSlotModule(item);
				if (!alive) return;
				runApply(entry.mod);
				// React 19:setState(函数) 会被当作 updater 执行 —— 直接传
				// Component 会把它调用一次,state 变成执行结果(JSX 元素),
				// 渲染时 "<Comp />" 报 "got: <div />"。包一层返回组件本身。
				setComp(() => entry.Comp);
			} catch (e) {
				if (alive) setError(String(e));
			}
		})();
		return cleanup;
	}, [item.code, item.url, item.error, item.extensionId, item.slot, scopeGatedMount]);
	if (error) {
		const surface = (
			<InlineError
				className="gui-slot-error"
				title={`${item.label ?? item.slot} · ${t("general.guiSlotLoadFailed")}`}
				message={error}
			/>
		);
		const paneClass = sidebarPaneClass(item.slot);
		return paneClass ? <div className={paneClass}>{surface}</div> : surface;
	}
	if (scopeGatedMount) return null;
	if (!Comp) return null;
	// Extension components receive the host's live context as optional props
	// (RPC bridge, session id, cwd, slot identity) — a component may ignore
	// them entirely; hosts pass what they have.
	const hostProps: SlotComponentProps = {
		rpc,
		sessionId,
		cwd,
		onOpenSession,
		onCloseSession,
		onApplyPrompt,
		onCreateChat,
		settingsSection,
		page,
		chatView,
		composer,
		panelShell,
		settingsShell,
		browser,
		slot: item.slot,
		extensionId: item.extensionId,
		settingsScope,
		configForm: resolvedConfigForm,
		panelTab,
		fileWorkspace,
		knowledge,
		artifacts,
		jobs,
		review,
		trajectory,
		formatTokens: fmtTokens,
		node,
		turn,
		sessionInfo,
		matched,
		collapsed,
		width,
		onExpandPanel,
		// 扩展 RPC 桥(registerRpc):绑定当前
		// 组件的 extensionId,组件直接调自己扩展的 daemon 侧方法。
		extensionCall:
			rpc && item.extensionId
				? (method, params) =>
						rpc.request("ext.call", {
							extensionId: item.extensionId,
							method,
							params,
							sessionId: sessionId ?? undefined,
						})
				: undefined,
	};
	return (
		<SlotEntryGuard
			item={item}
			rpc={rpc}
			resetKey={`${gen}:${item.code.length}:${item.url ?? ""}`}
			fallback={guardFallback}
		>
			<Comp key={gen} {...hostProps}>
				{children}
			</Comp>
		</SlotEntryGuard>
	);
}

/**
 * 扩展 per-tool 渲染器注册(registerToolView):把 extensions.list 的
 * toolViews(daemon 编译好的 ESM)blob-import
 * 并注册进 peer-client 的 tool-render 外部注册表,transcript 按工具名
 * 分派时扩展渲染器覆盖内置。模块 default export 必须是 ToolRenderer
 * 形状({ label?, Icon?, Summary, Body?, Card? })。任何宿主挂载一次即可 ——
 * registry 是全局单例(peer-client module 级)。
 */
export function useExtensionToolViews(rpc: RpcClient | null): void {
	const data = useExtensionRegistry(rpc);
	const toolViews = data?.toolViews ?? [];
	useEffect(() => {
		if (toolViews.length === 0) {
			registerExternalToolRenderers({});
			return;
		}
		let alive = true;
		const registered: Record<string, ToolRenderer> = {};
		void (async () => {
			for (const item of toolViews) {
				if (item.error) continue; // 编译失败:回退内置/generic 渲染器
				try {
					exposeHostReact();
					const mod = (await importCompiledModule(item)) as { default?: unknown };
					if (!alive) return;
					const exported = mod.default;
					// 两种合法形状:
					// ① default = React 组件 → 作为全卡 Card 渲染;
					// ② default = ToolRenderer 对象({ Summary, Body?, Card? })
					// 与 peer-client 内置注册表同构。
					let renderer: ToolRenderer | null = null;
					if (typeof exported === "function") {
						renderer = { Card: exported as ToolRenderer["Card"] } as ToolRenderer;
					} else if (exported && typeof exported === "object") {
						renderer = exported as ToolRenderer;
					}
					if (!renderer) {
						console.warn(`toolview for "${item.tool}" missing default export (component or ToolRenderer)`);
						continue;
					}
					registered[item.tool] = item.label && !renderer.label ? { ...renderer, label: item.label } : renderer;
				} catch (e) {
					console.warn(`toolview "${item.tool}" load failed`, e);
				}
			}
			if (alive) registerExternalToolRenderers(registered);
		})();
		return () => {
			alive = false;
		};
	}, [toolViews]);
}

/**
 * Widget types from extensions.list (registerWidget): compile each renderer
 * module and register the metadata + component into client-core's widget
 * registry. Empty data clears the external set, so disabling the plugin (or a
 * daemon without the field) leaves only the built-ins.
 */
export function useExtensionWidgets(rpc: RpcClient | null): void {
	const data = useExtensionRegistry(rpc);
	const widgets = data?.widgets ?? [];
	useEffect(() => {
		if (widgets.length === 0) {
			registerExternalWidgets([]);
			return;
		}
		let alive = true;
		void (async () => {
			exposeHostReact();
			const defs = await loadExtensionWidgets(widgets);
			if (alive) registerExternalWidgets(defs);
		})();
		return () => {
			alive = false;
		};
	}, [widgets]);
}

/**
 * Scrollbar skins from extensions.list (registerScrollbarSkin): publish the
 * contributed catalog into the shared `scrollbar-skins` host module, so the
 * floating overlay (which may run inside a compiled bundle) and the appearance
 * picker read one list. Empty data clears the contributed set, leaving the
 * imported + built-in skins.
 */
export function useExtensionScrollbarSkins(rpc: RpcClient | null): void {
	const data = useExtensionRegistry(rpc);
	const skins = data?.scrollbarSkins ?? [];
	useEffect(() => {
		setContributedScrollbarSkins(
			skins.map(({ extensionPath: _extensionPath, pacGlyph, ...skin }) => ({
				...skin,
				pacGlyph: pacGlyph ?? null,
			})),
		);
	}, [skins]);
}

/**
 * Rail destinations from extensions.list (registerDestination). The rail merges
 * these over its built-in column by id, so a plugin owns an entry — and, when
 * the destination names one, the second-tier panel beside it. An older daemon
 * omits the field, which reads as "no contributions".
 */
export function useExtensionDestinations(rpc: RpcClient | null): ExtensionDestinationItem[] {
	const data = useExtensionRegistry(rpc);
	return useMemo(() => data?.destinations ?? EMPTY_DESTINATIONS, [data]);
}

const EMPTY_DESTINATIONS: ExtensionDestinationItem[] = [];

/**
 * The slot surface a compiled plugin binds to.
 *
 * Every slot constant, selector and mount component a plugin may import lives
 * here: the compiler replaces the import with this object, so the plugin
 * mounts through the host's registry instead of owning a second one that polls
 * `extensions.list` by itself. The React bindings stay out — compiled modules
 * receive React through `window.MusePiReact`.
 */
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
	useExtensionRegistry,
	useExtensionToolViews,
	useExtensionScrollbarSkins,
	useExtensionDestinations,
	useExtensionWidgets,
	preloadSlotModules,
	preloadSlotComponent,
	electChainWinner,
	useSlotComponents,
	useSlotComponentsByPrefix,
	useUnhostedSlots,
};

// The bindings must exist before the table is published, so the module-level
// exposure runs after every declaration above.
exposeHostReact();
