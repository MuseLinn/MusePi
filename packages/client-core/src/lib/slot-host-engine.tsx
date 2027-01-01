/**
 * Slot mount engine (moved from desktop `lib/slot-host.tsx`): subscription
 * driven selection, chain election, the synchronous materialization cache,
 * per-mount `apply()` lifetime, crash isolation, and the React/window bridges
 * compiled plugin modules bind to. The desktop shell keeps a thin
 * `slot-host.tsx` shim: it narrows `SlotComponentBaseProps` with the concrete
 * desktop surface contracts (`chatView` / `composer` / `panelShell`), owns the
 * managed-browser tab resolver, assembles the `slot-host` host-module bindings
 * (constants + this engine + desktop-only pieces), and publishes them once at
 * load via {@link publishSlotHost}.
 */

import type { SessionInfoSlotData } from "@musepi/client-ui-slots";
import {
	EXTENSION_SLOT_DECLARATION,
	EXTENSION_SLOT_NAMES,
	slotKindOf,
	slotScopeOf,
} from "@musepi/collab-proto/extension-slots";
import type { SessionEntry } from "@musepi/pi-wire";
import * as React from "react";
import {
	Children,
	cloneElement,
	Component,
	type ComponentType,
	createContext,
	createElement,
	createRef,
	forwardRef,
	Fragment,
	lazy,
	memo,
	Profiler,
	PureComponent,
	type ReactNode,
	startTransition,
	StrictMode,
	Suspense,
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
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";
import { jsx, jsxs } from "react/jsx-runtime";
import { ErrorBoundary, formatGuiErrorDetails, InlineError } from "../components/common/error-boundary";
import {
	bindTranslationNamespace,
	getLocaleSnapshot,
	registerTranslationNamespace,
	subscribeLocale,
	t,
	unregisterTranslationNamespace,
} from "../i18n/index.js";
import type { ToolRenderer } from "../tool-render/types";
import { loadExtensionWidgets } from "../widgets/extension-widgets";
import { registerExternalWidgets } from "../widgets/registry";
import { dismissActionToastSource, pushActionToast } from "./action-toast";
import type { SessionArtifactFile } from "./artifact-index";
import {
	importCompiledModule,
	type ImportCompiledModuleOptions,
	invalidateCompiledModule,
	resolveArtifactUrl,
} from "./artifact-module";
import {
	bindClientCordisRpc,
	type ClientModuleScopeContext,
	type ClientToolSlotService,
	type ClientUISlotContribution,
	getClientCordisRoot,
	getClientUISlotVersion,
	mountClientCordisPlugin,
	mountClientModuleScope,
	resolveClientUISlotContributions,
	subscribeClientUISlots,
} from "./client-cordis-host";
import {
	type ClientExtensionDescriptor,
	clientExtensionLoader,
	enterClientPluginPage,
	retryClientExtension,
	syncClientExtensions,
	useClientExtensionLoader,
	useClientExtensionStatus,
	useClientPluginPage,
} from "./client-extension-loader";

export {
	clientExtensionLoader,
	enterClientPluginPage,
	retryClientExtension,
	syncClientExtensions,
	useClientExtensionLoader,
	useClientExtensionStatus,
	useClientPluginPage,
};
import type { FileWorkspaceHost } from "./file-workspace";
import { fmtTokens } from "./format";
import { exposeHostModules, registerHostModule } from "./host-modules";
import {
	DEFERRED_DESKTOP_CSS_ID,
	DEFERRED_DESKTOP_CSS_PATH,
	ensureLazyStylesheet,
	slotNeedsDeferredCss,
} from "./lazy-css";
import {
	browserTabsForSession,
	createTab,
	getHostState,
	type ManagedTab,
	setBrowserSession,
} from "./managed-browser-host";
import type { PanelShellProps } from "./panel-shell";
import type { RpcClient } from "./rpc";
import { type ChainSelect, electChainWinner } from "./slot-core";
import type { ExtensionDestinationItem, ExtensionItem, SlotComponent } from "./slot-registry";
import { getLatestExtensionItems, useExtensionNav, useExtensionRegistry, useSlotComponents } from "./slot-registry";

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

let slotHostBindingsRef: Record<string, unknown> | null = null;

/**
 * Publish the host bindings (called once by the desktop shell shim at
 * module load) and re-assert the window bridges. Mounts call
 * `ensureSlotHostPublished` before importing a compiled module: the React
 * and i18n globals are always (re)installed so a compiled artifact can
 * evaluate even when no shell shim ran (peer/test bundles mount slots
 * directly), while the bindings registration and host-module table publish
 * happen only after a shell actually publishes its bindings — the table
 * belongs to the shell that owns the concrete host modules.
 */
export function publishSlotHost(bindings: Record<string, unknown>): void {
	slotHostBindingsRef = bindings;
	exposeHostReact();
}

function ensureSlotHostPublished(): void {
	exposeHostReact();
}

function exposeHostReact(): void {
	// Pure selector tests and server-side imports have no browser global. The
	// compiled-plugin bridge is installed by the browser mounts below.
	if (typeof window === "undefined") return;
	(window as unknown as { MusePiReact: unknown }).MusePiReact = hostReactBindings;
	(window as unknown as { MusePiReactDOM: unknown }).MusePiReactDOM = hostReactDOMBindings;
	(window as unknown as { MusePiReactDOMClient: unknown }).MusePiReactDOMClient = hostReactDOMClientBindings;
	if (slotHostBindingsRef) {
		registerHostModule("slot-host", slotHostBindingsRef);
		exposeHostModules();
	}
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
	(window as unknown as { MusePiCordis: unknown }).MusePiCordis = {
		getRoot: getClientCordisRoot,
		mountPlugin: mountClientCordisPlugin,
		loader: clientExtensionLoader,
		enterPage: enterClientPluginPage,
		retryExtension: retryClientExtension,
	};
}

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
const configFormCache = new WeakMap<RpcClient, Map<string, SlotConfigFormSnapshot>>();

function useConfigForm(rpc: RpcClient | null, namespace: string | undefined): SlotConfigForm | null {
	const [snapshot, setSnapshot] = useState<SlotConfigFormSnapshot | null>(() =>
		rpc && namespace ? (configFormCache.get(rpc)?.get(namespace) ?? null) : null,
	);
	const listenersRef = useRef(new Set<() => void>());

	const publish = useCallback(
		(next: SlotConfigFormSnapshot): void => {
			if (rpc && namespace) {
				let byNs = configFormCache.get(rpc);
				if (!byNs) {
					byNs = new Map();
					configFormCache.set(rpc, byNs);
				}
				byNs.set(namespace, next);
			}
			setSnapshot(next);
			for (const listener of listenersRef.current) listener();
		},
		[rpc, namespace],
	);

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
		if (!rpc || !namespace) return;
		const cached = configFormCache.get(rpc)?.get(namespace);
		if (cached) {
			setSnapshot(cached);
			return;
		}
		void refresh();
	}, [rpc, namespace, refresh]);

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
	settingsScope?: SlotComponentBaseProps["settingsScope"];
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
	/** Scoped browser Cordis `Context` owned by this mounted module. */
	readonly cordis: ClientModuleScopeContext["cordis"];
	/** Browser Cordis `slots` service (`tool.call.toolview`, `tool.call.images`, UI slots). */
	readonly slots: ClientToolSlotService;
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
 *  state; the host supplies only the live edges it cannot own (back action,
 *  landing section/row, session opening, the instance pill element). */
export interface SettingsShellChannel {
	onBack(): void;
	initialSection?: string;
	initialRow?: { section: string; key: string; nonce: number; group?: string } | null;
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
	/** Exact library item id to open (`app:…`, `artifact:…`, `file:…`, `board:…`). */
	jumpId?: string | null;
	onJumpIdConsumed?(): void;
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
	/** Open a fresh editor prefilled for this bot (bot-panel jump). */
	newForBot?: { botId: string; nonce: number } | null;
	onOpenSession?(id: string): void;
}
/** Keyed `main` PR-board destination: back only (the board keeps its own
 *  project internally). */
export interface PrBoardPageNavigation {
	onBack(): void;
}

/** Per-round duration inputs (trajectory channel): the host builds them
 *  from entry timestamps; the trajectory surface only reads them. */
export type RoundDurationMap = ReadonlyMap<number, number> | readonly (readonly [number, number])[];

export interface SlotRemoteHostEntry {
	readonly id: string;
	readonly label: string;
	readonly kind: string;
	readonly rpc: RpcClient;
}

export interface SlotMultiHostContract {
	readonly localHostId?: string;
	readonly localHostLabel?: string;
	readonly hosts: readonly SlotRemoteHostEntry[];
	/** All configured non-local hosts (including currently disconnected ones) eligible as migration targets. */
	readonly migrationTargets?: ReadonlyArray<{
		readonly id: string;
		readonly label: string;
		readonly kind: string;
	}>;
	readonly onOpenRemoteSession: (hostId: string, sessionId: string) => void;
	readonly onMigrateBot?: (params: {
		readonly botId: string;
		readonly botName: string;
		readonly sourceHostId: string;
		readonly targetHostId: string;
		readonly targetHostLabel: string;
	}) => Promise<{
		readonly migratedSkills: number;
		readonly pausedSourceChannels: readonly string[];
		readonly warnings: readonly string[];
	}>;
}

export interface SlotComponentBaseProps {
	/** Host content the entry wraps (hoc slots only). A contribution must
	 *  render it as-is; a fragment adds no box, so the owner's layout is
	 *  untouched. Absent on additive slots. */
	children?: ReactNode;
	/** Chain slots only: the value this entry's `select(owner)` returned to
	 *  win the election (the `matched` value). Absent on every other kind. */
	matched?: unknown;
	/** Daemon RPC bridge (models.list / session.setModel / …). */
	rpc?: RpcClient | null;
	/** Open non-local hosts from NodeConnectionPool for multi-host aggregation (e.g. bot-lane). */
	multiHost?: SlotMultiHostContract;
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
	/** The section id this mount renders plus the pane-wide leave action;
	 *  `group` carries an in-page sub-tab deep link (`session-memory:memory`). */
	settingsSection?: { id: string; close(): void; group?: string; groupNonce?: number };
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
	chatView?: unknown;
	/** The input card's full contract for conversation.composer.bar: the same props the
	 *  built-in Composer takes, in either mode. The host keeps state ownership;
	 *  a contributor only renders it. */
	composer?: unknown;
	/** Full right-panel shell contract for panel.shell. */
	panelShell?: PanelShellProps;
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
		reviewRequest?: { path: string; diff?: string; line?: number; label?: string; nonce: number } | null;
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

/** Daemon-declared slots with no desktop mount point (diagnostics: a new
 *  slot added in collab-proto surfaces here before the GUI implements it). */
export function useUnhostedSlots(rpc: RpcClient | null): string[] {
	const data = useExtensionRegistry(rpc);
	return useMemo(() => {
		if (!data?.slots) return [];
		return data.slots.exact.filter(s => !(GUI_SLOT_HOSTS.exact as readonly string[]).includes(s));
	}, [data]);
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
export function isCompactSlot(slot: string): boolean {
	return slot.startsWith("conversation.input.") && slot !== "conversation.input.dock";
}

export function summarizeSlotError(raw: string, maxLen = 140): string {
	const firstLine =
		raw
			.split(/\r?\n/)
			.map(line => line.replace(/\s+/g, " ").trim())
			.find(line => line.length > 0) ?? "";
	if (firstLine.length <= maxLen) return firstLine;
	return `${firstLine.slice(0, maxLen - 1)}…`;
}

interface SlotItemLike {
	label?: string;
	extensionId?: string;
	slot: string;
}

function normalizePluginId(raw: string): string {
	const cleaned = raw.replace(/\\/g, "/");
	const nmIdx = cleaned.lastIndexOf("/node_modules/");
	if (nmIdx >= 0) {
		const tail = cleaned.slice(nmIdx + "/node_modules/".length);
		const parts = tail.split("/");
		if (parts[0]?.startsWith("@") && parts[1]) return `${parts[0]}/${parts[1]}`;
		if (parts[0]) return parts[0];
	}
	return raw;
}

/**
 * Resolve a readable plugin display name from the live extension registry,
 * avoiding generic fallback labels like "插件" or raw filesystem paths.
 */
export function resolvePluginDisplayName(
	extensionId?: string,
	fallbackLabel?: string,
	extensions: readonly ExtensionItem[] = getLatestExtensionItems(),
): { pluginId: string; pluginName: string } {
	if (extensionId) {
		const hit = extensions.find(
			e => e.id === extensionId || e.path === extensionId || e.name === extensionId || e.packageName === extensionId,
		);
		if (hit) {
			return {
				pluginId: hit.packageName || hit.id || hit.name,
				pluginName: hit.displayName || hit.packageName || hit.name,
			};
		}
		const normalized = normalizePluginId(extensionId);
		return { pluginId: normalized, pluginName: fallbackLabel || normalized };
	}
	const label = fallbackLabel || "unknown-plugin";
	return { pluginId: label, pluginName: label };
}

export function reportSlotLoadError(item: SlotItemLike, error: string): void {
	const { pluginId, pluginName } = resolvePluginDisplayName(item.extensionId, item.label);
	const summary = summarizeSlotError(error);
	const dedupeKey = `slot-load-error:${item.extensionId ?? pluginName}:${item.slot}`;
	pushActionToast({
		kind: "error",
		origin: "app",
		title: `${pluginName} · ${t("general.guiSlotLoadFailed")}`,
		message: summary ? `${item.slot} — ${summary}` : item.slot,
		details: error,
		group: `plugin-failure:${pluginId}`,
		meta: { pluginId, pluginName, phase: "slot-mount", slot: item.slot },
		url: `/capability?tab=plugins&plugin=${encodeURIComponent(pluginId)}`,
		dedupeKey,
	});
}

function clearSlotLoadError(item: SlotItemLike): void {
	const { pluginName } = resolvePluginDisplayName(item.extensionId, item.label);
	dismissActionToastSource(`slot-load-error:${item.extensionId ?? pluginName}:${item.slot}`);
}

function sidebarPaneClass(slot: string): string | undefined {
	if (slot === "sidebar.panel.scheduled") return "gui-pane-side gui-scheduled-slot";
	if (slot === "sidebar.panel.capability") return "gui-pane-side gui-capability-slot";
	if (slot.startsWith("sidebar.panel.")) return "gui-pane-side gui-contributed-slot";
	return undefined;
}

function SlotEntryGuard({
	item,
	rpc,
	registryRpc,
	resetKey,
	fallback,
	children,
}: {
	item: SlotComponent;
	rpc?: RpcClient | null;
	registryRpc?: RpcClient | null;
	resetKey: string;
	/** Chain seats: the owner's content, rendered silently on crash. */
	fallback?: ReactNode;
	children: ReactNode;
}): ReactNode {
	const isFaceSeat = item.slot === ERROR_FALLBACK_SLOT;
	const faceItems = useSlotComponents(isFaceSeat ? null : (registryRpc ?? rpc ?? null), ERROR_FALLBACK_SLOT);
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
								registryRpc={registryRpc}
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

/** Mount every extension-contributed component registered for a slot.
 *
 *  `fallback` 属于「该槽位必须有内容」的宿主(信息卡的分区):没有任何可渲染
 *  贡献时渲染宿主内置实现,而不是留白。编译失败的贡献(`error` 有值、`code`
 *  为空)同样按不可用处理 —— 卡片里放一个错误框不如继续显示内置读数。
 *
 *  `overlay` 是给「fallback 里持有状态」的槽位用的(输入卡草稿、DOM 状态):
 *  它让 fallback **永久挂载**,有贡献时把它包进一个隐藏容器而不是卸载,所以
 *  插件接管时草稿不会丢。这里借的是参考实现 `conversation.composer`
 *  **chain** 的 fallback 语义(`renderSlotChain` 的 overlay:fallback 只隐藏、
 *  不卸载——该实现的 bar 本身就是默认输入卡);MusePi 的 bar 席位
 *  本身并不相同:它是 single 席位,默认占据者是注册进该席位的 chat-view
 *  插件条目,宿主内建 Composer 只是另一份并存的 fallback 副本。 */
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
	 *  the active session daemon (e.g. local <-> WSL) keeps UI chrome mounted. */
	registryRpc?: RpcClient | null;
	slot: string;
	/** Keyed slots only: the dispatch key this occurrence renders for. */
	entryKey?: string;
	sessionId?: string | null;
	cwd?: string;
	page?: SlotComponentBaseProps["page"];
	chatView?: SlotComponentBaseProps["chatView"];
	composer?: SlotComponentBaseProps["composer"];
	panelShell?: SlotComponentBaseProps["panelShell"];
	settingsShell?: SlotComponentBaseProps["settingsShell"];
	browser?: SlotComponentBaseProps["browser"];
	sessionInfo?: SlotComponentBaseProps["sessionInfo"];
	/** 无可用贡献时渲染的内容(不传则保持原有「无贡献即空白」语义)。 */
	fallback?: ReactNode;
	/** 让 fallback 永久挂载:有贡献时隐藏而非卸载,保住它持有的状态(输入卡
	 *  草稿、DOM 状态)。只有 fallback 带状态的槽位才配这个。 */
	overlay?: boolean;
	/** hoc 席位的宿主内容:有贡献时交给组件包装,无贡献时直接渲染。 */
	children?: ReactNode;
}): ReactNode {
	const items = useSlotComponents(registryRpc ?? rpc, slot, entryKey);
	const cordisSlotVersion = useSyncExternalStore(
		subscribeClientUISlots,
		getClientUISlotVersion,
		getClientUISlotVersion,
	);
	// Scope gate: a `session` slot mounted without a session binding never
	// mounts its contributions — the fallback (or nothing) stands in, the
	// same outcome as no contribution. `session-maybe` mounts freely.
	const scopeGated = slotScopeOf(slot) === "session" && !sessionId;
	const slotKind = slotKindOf(slot);
	const keyedUngated = slotKind === "keyed" && entryKey === undefined;
	const cordisItems = useMemo<readonly ClientUISlotContribution[]>(() => {
		void cordisSlotVersion;
		if (scopeGated || keyedUngated) return [];
		return resolveClientUISlotContributions(slot, entryKey);
	}, [cordisSlotVersion, scopeGated, keyedUngated, slot, entryKey]);
	// Chain slots: load each candidate's module once to read its optional
	// `select(owner)` export, elect the first non-null in order, and render
	// only the winner (with `matched`). While electing (or on no match) the
	// fallback renders, exactly the no-contribution path below.
	const isChain = slotKind === "chain";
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
					ensureSlotHostPublished();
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
	const renderCordisContribution = (entry: ClientUISlotContribution): ReactNode => {
		const Comp = entry.component;
		const compProps: SlotComponentBaseProps = {
			rpc,
			sessionId,
			cwd,
			slot: entry.slot,
			extensionId: entry.extensionId,
			...(page ? { page } : {}),
			...(chatView ? { chatView } : {}),
			...(composer ? { composer } : {}),
			...(panelShell ? { panelShell } : {}),
			...(settingsShell ? { settingsShell } : {}),
			...(browser ? { browser } : {}),
			...(sessionInfo ? { sessionInfo } : {}),
			...(children !== undefined ? { children } : {}),
		};
		return (
			<ErrorBoundary
				key={`cordis:${entry.extensionId}:${entry.id ?? entry.owner}`}
				label={entry.label ?? entry.extensionId}
				fallback={fallback ?? null}
			>
				<Comp {...compProps} />
			</ErrorBoundary>
		);
	};
	if (isChain) {
		const winner = chainWinner;
		if (winner) {
			return (
				<SlotComponentMount
					key={`${winner.item.extensionId}:${winner.item.slot}`}
					item={winner.item}
					rpc={rpc}
					registryRpc={registryRpc}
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
		if (cordisItems.length > 0) return <>{cordisItems.map(renderCordisContribution)}</>;
		return fallback ?? null;
	}
	const rawRenderable =
		scopeGated || keyedUngated ? [] : fallback === undefined ? items : items.filter(item => item.error === undefined);
	// Single/keyed seats hold one occupant: a live browser Cordis contribution
	// takes precedence over daemon-compiled items when present.
	const cordisWinsSingleSeat = (slotKind === "single" || slotKind === "keyed") && cordisItems.length > 0;
	const renderable = cordisWinsSingleSeat ? [] : rawRenderable;
	const totalContributions = renderable.length + cordisItems.length;
	if (fallback !== undefined && totalContributions === 0 && !overlay) return <>{fallback}</>;
	return (
		<>
			{/* overlay: the fallback keeps its tree position for good. The wrapper is
			 *  always mounted — `display: contents` makes it generate no box, so the
			 *  fallback lays out as if it were a direct child — and only switching to
			 *  `display: none` hides it when a contribution wins. Rendering it
			 *  conditionally (or unmounting it) would destroy the state it holds:
			 *  the composer slot's fallback IS the real Composer, so its draft lives
			 *  here. Same technique as the reference's chain overlay — the
			 *  `conversation.composer` chain fallback borrowed for the bar seat
			 *  (a `single` here, with the built-in Composer as a separate
			 *  fallback copy). */}
			{fallback !== undefined && overlay ? (
				<div data-slot-overlay-fallback={slot} style={{ display: totalContributions === 0 ? "contents" : "none" }}>
					{fallback}
				</div>
			) : null}
			{renderable.map(item => (
				<SlotComponentMount
					key={`${item.extensionId}:${item.id ?? item.slot}`}
					item={item}
					rpc={rpc}
					registryRpc={registryRpc}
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
			{cordisItems.map(renderCordisContribution)}
		</>
	);
}

/** 单个槽位组件挂载(动态 tab/rail 注入用——内核级 slot 的宿主侧接收端)。
 *  扩展组件收到 SlotComponentBaseProps(rpc/sessionId/cwd/slot/extensionId),
 *  全部可选 —— 宿主持有哪项传哪项。 */
/** Materialized slot components by artifact identity (revisioned URL or
 *  exact inline source): a remount after the first load renders
 *  synchronously instead of flashing blank through another async import —
 *  memoized materialization (`loadCache`), adapted to this host. The
 *  identity is safe because delivery URLs are revisioned by content
 *  (extension-service publishArtifacts) and inline code is its own key.
 *  `apply()` still runs per mount below; only the evaluated module and its
 *  component are shared, exactly like an ESM module record. */
interface SlotCompEntry {
	mod: { default?: unknown; apply?: unknown };
	Comp: ComponentType<SlotComponentBaseProps>;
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
async function loadSlotModule(item: SlotComponent, options?: ImportCompiledModuleOptions): Promise<SlotCompEntry> {
	// Compiled components bind to the HOST react instance via the
	// `React` identifier (window.MusePiReact) — see
	// daemon/extension-artifact-compiler.ts. Inject before import.
	ensureSlotHostPublished();
	const mod = (await importCompiledModule(item, options)) as {
		default?: unknown;
		apply?: (ctx: PluginClientContext) => void;
	};
	const Comp = mod?.default;
	if (typeof Comp !== "function") {
		throw new Error("component module must export a default React component");
	}
	const entry: SlotCompEntry = { mod, Comp: Comp as ComponentType<SlotComponentBaseProps> };
	const key = slotCompKey(item);
	if (key) cacheSlotComp(key, entry);
	return entry;
}

/** Warm a slot component ahead of its mount (dsbot's lazy `preload()`: the
 *  resolved component is cached, so the first render is synchronous).
 *  `apply()` still runs per mount; preloading only fetches and evaluates. */
export function preloadSlotComponent(item: SlotComponent): Promise<ComponentType<SlotComponentBaseProps> | null> {
	const key = slotCompKey(item);
	if (!key || item.error) return Promise.resolve(null);
	const hit = slotCompCache.get(key);
	if (hit) return Promise.resolve(hit.Comp);
	return loadSlotModule(item)
		.then(entry => entry.Comp)
		.catch(() => null);
}

function peekSlotComponent(item: SlotComponent): ComponentType<SlotComponentBaseProps> | null {
	const key = slotCompKey(item);
	return key ? (slotCompCache.get(key)?.Comp ?? null) : null;
}

// Ref-counted content + prefix deduplication for plugin slot stylesheets:
// 56 of 65 first-party plugins re-bundle the exact same ~39 KB
// @musepi/client-ui-primitives CSS prefix followed by their own rules.
// Sharing both exact matches and brace-closed common prefixes keeps a single
// <style> copy in <head> with identical cascade order.
interface SlotStyleEntry {
	css: string;
	style: HTMLStyleElement;
	refs: number;
	/** Ref-release callback for a shared prefix mounted ahead of this sheet. */
	releasePrefix?: () => void;
}
const slotStyleEntries = new Set<SlotStyleEntry>();

const MIN_SHARED_PREFIX_LEN = 256;

function findBraceClosedCommonPrefix(a: string, b: string): number {
	const limit = Math.min(a.length, b.length);
	let i = 0;
	while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
	if (i < MIN_SHARED_PREFIX_LEN) return 0;
	// If the common prefix already ends at the end of `a` (and the next char in
	// `b` starts a new rule or whitespace) or vice versa, trim back to the last
	// top-level `}` so we never split inside a rule body, string, or comment.
	let depth = 0;
	let quote = 0;
	let inComment = false;
	let lastTopClose = 0;
	for (let k = 0; k < i; k += 1) {
		const ch = a.charCodeAt(k);
		const next = k + 1 < i ? a.charCodeAt(k + 1) : 0;
		if (inComment) {
			if (ch === 42 /* * */ && next === 47 /* / */) {
				inComment = false;
				k += 1;
			}
			continue;
		}
		if (quote) {
			if (ch === 92 /* \ */) k += 1;
			else if (ch === quote) quote = 0;
			continue;
		}
		if (ch === 47 /* / */ && next === 42 /* * */) {
			inComment = true;
			k += 1;
			continue;
		}
		if (ch === 34 /* " */ || ch === 39 /* ' */) {
			quote = ch;
			continue;
		}
		if (ch === 123 /* { */) depth += 1;
		else if (ch === 125 /* } */) {
			depth = Math.max(0, depth - 1);
			if (depth === 0) lastTopClose = k + 1;
		}
	}
	return lastTopClose >= MIN_SHARED_PREFIX_LEN ? lastTopClose : 0;
}

function releaseSlotStyleEntry(entry: SlotStyleEntry): void {
	entry.refs -= 1;
	if (entry.refs > 0) return;
	slotStyleEntries.delete(entry);
	entry.style.remove();
	const prefix = entry.releasePrefix;
	entry.releasePrefix = undefined;
	prefix?.();
}

function pruneDisconnectedSlotStyles(): void {
	for (const entry of slotStyleEntries) {
		if (!entry.style.isConnected) slotStyleEntries.delete(entry);
	}
}

export function acquireSlotStyle(rawCss: string, ownerKey: string): () => void {
	const css = rawCss.trim();
	if (!css) return () => {};
	pruneDisconnectedSlotStyles();

	// 1. Exact match reuse.
	for (const entry of slotStyleEntries) {
		if (entry.css === css) {
			entry.refs += 1;
			return () => releaseSlotStyleEntry(entry);
		}
	}

	// 2. Check for a brace-closed shared prefix with any mounted entry.
	let bestEntry: SlotStyleEntry | null = null;
	let bestPrefixLen = 0;
	for (const entry of slotStyleEntries) {
		const prefixLen = findBraceClosedCommonPrefix(entry.css, css);
		if (prefixLen > bestPrefixLen) {
			bestPrefixLen = prefixLen;
			bestEntry = entry;
		}
	}

	if (bestEntry && bestPrefixLen > 0) {
		const prefixCss = css.slice(0, bestPrefixLen).trim();
		const restCss = css.slice(bestPrefixLen).trim();

		// Ensure the shared prefix lives in its own <style> ahead of `bestEntry`
		// so cascade order stays identical for both existing and new consumers.
		let sharedEntry: SlotStyleEntry | null = null;
		if (bestEntry.css === prefixCss) {
			sharedEntry = bestEntry;
		} else {
			for (const entry of slotStyleEntries) {
				if (entry.css === prefixCss) {
					sharedEntry = entry;
					break;
				}
			}
			if (!sharedEntry) {
				const sharedStyle = document.createElement("style");
				sharedStyle.setAttribute("data-slot-css-shared", "");
				sharedStyle.textContent = prefixCss;
				bestEntry.style.before(sharedStyle);
				sharedEntry = {
					css: prefixCss,
					style: sharedStyle,
					refs: 0,
					releasePrefix: bestEntry.releasePrefix,
				};
				slotStyleEntries.add(sharedEntry);
				const prevRest = bestEntry.css.slice(bestPrefixLen).trim();
				bestEntry.css = prevRest;
				bestEntry.style.textContent = prevRest;
				sharedEntry.refs += 1;
				const heldShared = sharedEntry;
				bestEntry.releasePrefix = () => releaseSlotStyleEntry(heldShared);
			}
		}

		if (!restCss) {
			sharedEntry.refs += 1;
			const heldShared = sharedEntry;
			return () => releaseSlotStyleEntry(heldShared);
		}

		// Reuse an exact match for the remainder only when it already follows
		// the shared prefix in document order so cascade precedence is preserved.
		for (const entry of slotStyleEntries) {
			if (
				entry.css === restCss &&
				sharedEntry.style.compareDocumentPosition(entry.style) & Node.DOCUMENT_POSITION_FOLLOWING
			) {
				entry.refs += 1;
				return () => releaseSlotStyleEntry(entry);
			}
		}

		sharedEntry.refs += 1;
		const heldShared = sharedEntry;
		const style = document.createElement("style");
		style.setAttribute("data-slot-css", ownerKey);
		style.textContent = restCss;
		document.head.appendChild(style);
		const entry: SlotStyleEntry = {
			css: restCss,
			style,
			refs: 1,
			releasePrefix: () => releaseSlotStyleEntry(heldShared),
		};
		slotStyleEntries.add(entry);
		return () => releaseSlotStyleEntry(entry);
	}

	const style = document.createElement("style");
	style.setAttribute("data-slot-css", ownerKey);
	style.textContent = css;
	document.head.appendChild(style);
	const entry: SlotStyleEntry = { css, style, refs: 1 };
	slotStyleEntries.add(entry);
	return () => releaseSlotStyleEntry(entry);
}

export function SlotComponentMount({
	item,
	rpc,
	registryRpc,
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
	multiHost,
	children,
}: {
	item: SlotComponent;
	rpc?: RpcClient | null;
	registryRpc?: RpcClient | null;
	multiHost?: SlotMultiHostContract;
	sessionId?: string | null;
	cwd?: string;
	onOpenSession?: SlotComponentBaseProps["onOpenSession"];
	onCloseSession?: SlotComponentBaseProps["onCloseSession"];
	onApplyPrompt?: SlotComponentBaseProps["onApplyPrompt"];
	onCreateChat?: SlotComponentBaseProps["onCreateChat"];
	settingsSection?: SlotComponentBaseProps["settingsSection"];
	page?: SlotComponentBaseProps["page"];
	/** Host-owned welcome and session surface contract (keyed main, conversation key only). */
	chatView?: SlotComponentBaseProps["chatView"];
	/** Full input-card contract (conversation.composer.bar only). */
	composer?: SlotComponentBaseProps["composer"];
	panelShell?: SlotComponentBaseProps["panelShell"];
	settingsShell?: SlotComponentBaseProps["settingsShell"];
	browser?: SlotComponentBaseProps["browser"];
	/** Settings read/write proxy (keyed settings-item hosts inject it). */
	settingsScope?: SlotComponentBaseProps["settingsScope"];
	/** Current right-panel tab instance (panel.tab.* only). */
	panelTab?: SlotComponentBaseProps["panelTab"];
	/** Host-owned file workspace contract (panel.tab.files only). */
	fileWorkspace?: SlotComponentBaseProps["fileWorkspace"];
	/** Host-owned project-knowledge requests (panel.tab.notes only). */
	knowledge?: SlotComponentBaseProps["knowledge"];
	/** Host-owned artifact reveal actions (panel.tab.artifacts only). */
	artifacts?: SlotComponentBaseProps["artifacts"];
	/** Host-owned jobs-pane visibility (panel.tab.jobs only). */
	jobs?: SlotComponentBaseProps["jobs"];
	/** Host-owned turn-review inputs (panel.tab.review only). */
	review?: SlotComponentBaseProps["review"];
	/** Host-owned trajectory inputs (panel.tab.trajectory only). */
	trajectory?: SlotComponentBaseProps["trajectory"];
	/** conversation.chat.node slot 节点上下文: 命中
	 *  kind 的组件收到它,可用 node.children 增强或完全自绘。 */
	node?: SlotComponentBaseProps["node"];
	/** turn 级上下文。 */
	turn?: SlotComponentBaseProps["turn"];
	/** `chat.session-info.*` 分区的只读卡片数据。 */
	sessionInfo?: SlotComponentBaseProps["sessionInfo"];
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
	const [retryAttempt, setRetryAttempt] = useState(0);
	const moduleTeardown = useRef<(() => void) | null>(null);
	const [Comp, setComp] = useState<ComponentType<SlotComponentBaseProps> | null>(() => peekSlotComponent(item));
	const handleRetryLoad = useCallback(() => {
		const key = slotCompKey(item);
		if (key) slotCompCache.delete(key);
		invalidateCompiledModule(item);
		setError(null);
		setComp(null);
		setRetryAttempt(attempt => attempt + 1);
	}, [item]);
	// The form is always constructed (never conditionally) — a component with
	// no namespace simply gets `null`, which is what "no form" means.
	const ownConfigForm = useConfigForm(rpc ?? null, item.extensionId);
	const resolvedConfigForm = configForm !== undefined ? configForm : ownConfigForm;
	// Scope binding generation (session/session-maybe semantics): the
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
	// Activate build-split deferred CSS before painting lazy surfaces (settings,
	// right-panel tabs, board, task center, non-home sidebar panels).
	useLayoutEffect(() => {
		if (!slotNeedsDeferredCss(item.slot, item.id)) return;
		if (
			typeof window === "undefined" ||
			(window.location?.protocol !== "file:" && !document.getElementById(`${DEFERRED_DESKTOP_CSS_ID}-preload`))
		) {
			return;
		}
		void ensureLazyStylesheet(DEFERRED_DESKTOP_CSS_ID, DEFERRED_DESKTOP_CSS_PATH);
	}, [item.slot, item.id]);
	// Component-scoped CSS (daemon extracts it at compile time): inject a
	// deduplicated <style> beside the component and release it on unmount.
	useEffect(() => {
		if (!item.css && !item.cssUrl) return;
		const ownerKey = `${item.extensionId}:${item.id ?? item.slot}`;
		let alive = true;
		let release: (() => void) | null = null;
		if (item.css) {
			release = acquireSlotStyle(item.css, ownerKey);
		} else if (item.cssUrl) {
			void fetch(resolveArtifactUrl(item.cssUrl))
				.then(res => (res.ok ? res.text() : ""))
				.then(text => {
					if (alive && text) release = acquireSlotStyle(text, ownerKey);
				})
				.catch(() => {
					// A missing sheet leaves the slot unstyled, never unmounted.
				});
		}
		return () => {
			alive = false;
			release?.();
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
			moduleTeardown.current = mountClientModuleScope(`${item.extensionId}@${item.slot}`, scope => {
				(mod.apply as (ctx: PluginClientContext) => void)({
					effect: scope.effect,
					signal: scope.signal,
					slot: item.slot,
					extensionId: item.extensionId,
					cordis: scope.cordis,
					slots: scope.slots,
				});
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
		if (item.error) {
			setError(item.error);
			reportSlotLoadError(item, item.error);
			return cleanup;
		}
		// Synchronous path (materialization parity): a previously
		// materialized revision renders this same frame, and apply() runs
		// in this layout effect — before paint, exactly as the async path
		// awaited it before first render.
		const key = slotCompKey(item);
		const cached = key && retryAttempt === 0 ? slotCompCache.get(key) : undefined;
		if (cached) {
			runApply(cached.mod);
			clearSlotLoadError(item);
			if (Comp !== cached.Comp) setComp(() => cached.Comp);
			return cleanup;
		}
		void (async () => {
			try {
				const entry = await loadSlotModule(
					item,
					retryAttempt > 0 ? { attempt: retryAttempt, forceReload: true } : undefined,
				);
				if (!alive) return;
				runApply(entry.mod);
				clearSlotLoadError(item);
				// React 19:setState(函数) 会被当作 updater 执行 —— 直接传
				// Component 会把它调用一次,state 变成执行结果(JSX 元素),
				// 渲染时 "<Comp />" 报 "got: <div />"。包一层返回组件本身。
				setComp(() => entry.Comp);
			} catch (e) {
				if (alive) {
					const errText = String(e);
					setError(errText);
					reportSlotLoadError(item, errText);
				}
			}
		})();
		return cleanup;
	}, [item.code, item.url, item.error, item.extensionId, item.slot, scopeGatedMount, retryAttempt]);
	if (error) {
		const canRetryLoad = !item.error && Boolean(item.url || item.code);
		if (isCompactSlot(item.slot)) {
			const pluginLabel = item.label ?? item.extensionId ?? item.slot;
			const summary = summarizeSlotError(error, 120);
			const tooltip = `${pluginLabel} · ${t("general.guiSlotLoadFailed")}${summary ? `: ${summary}` : ""}`;
			return (
				<button
					type="button"
					className="gui-slot-error-chip"
					title={tooltip}
					aria-label={tooltip}
					onClick={event => {
						event.stopPropagation();
						if (canRetryLoad) handleRetryLoad();
						else reportSlotLoadError(item, error);
					}}
				>
					<span aria-hidden="true">!</span>
				</button>
			);
		}
		const surface = (
			<InlineError
				className="gui-slot-error"
				title={`${item.label ?? item.slot} · ${t("general.guiSlotLoadFailed")}`}
				message={error}
				onRetry={canRetryLoad ? handleRetryLoad : undefined}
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
	const hostProps: SlotComponentBaseProps = {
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
		multiHost,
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
			registryRpc={registryRpc}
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
/** Bind the active shell `RpcClient` onto the browser Cordis root's `rpc` service. */
export function useBindClientCordisRpc(rpc: RpcClient | null): void {
	useEffect(() => {
		if (!rpc) return;
		return bindClientCordisRpc(rpc);
	}, [rpc]);
}

export function useExtensionToolViews(rpc: RpcClient | null): void {
	useBindClientCordisRpc(rpc);
	const data = useExtensionRegistry(rpc);
	const toolViews = data?.toolViews ?? [];
	useEffect(() => {
		const descriptors: ClientExtensionDescriptor[] = toolViews.map(item => ({
			id: `toolview:${item.extensionId}:${item.tool}`,
			name: item.label ?? item.tool,
			kind: "toolview",
			url: item.url,
			code: item.code,
			error: item.error,
			load: async ({ attempt, epoch }) => {
				ensureSlotHostPublished();
				const mod = (await importCompiledModule(item, {
					attempt: attempt + epoch,
					forceReload: attempt > 0 || epoch > 0,
				})) as { default?: unknown; apply?: unknown };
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
				const cordisApply =
					typeof mod.apply === "function"
						? (mod.apply as (ctx: ClientModuleScopeContext["cordis"]) => void)
						: null;
				if (!renderer && !cordisApply) {
					throw new TypeError(`toolview for "${item.tool}" missing default export (component or ToolRenderer)`);
				}
				const finalRenderer =
					renderer && item.label && !renderer.label ? { ...renderer, label: item.label } : renderer;
				return scope => {
					if (finalRenderer) {
						scope.slots.inject("tool.call.toolview", function* () {
							yield scope.slots.register({ name: "tool.call.toolview", key: item.tool }, finalRenderer);
						});
					}
					if (cordisApply) {
						cordisApply(scope.cordis);
					}
				};
			},
		}));
		void clientExtensionLoader.sync(descriptors, { scope: "toolviews" });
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
			ensureSlotHostPublished();
			const defs = await loadExtensionWidgets(widgets);
			if (alive) registerExternalWidgets(defs);
		})();
		return () => {
			alive = false;
		};
	}, [widgets]);
}

/**
 * Rail destinations from extensions.list (registerDestination). The rail merges
 * these over its built-in column by id, so a plugin owns an entry — and, when
 * the destination names one, the second-tier panel beside it. An older daemon
 * omits the field, which reads as "no contributions".
 */
export function useExtensionDestinations(rpc: RpcClient | null): ExtensionDestinationItem[] {
	const data = useExtensionRegistry(rpc);
	const nav = useExtensionNav(rpc);
	const destinations = data !== null ? (data.destinations ?? nav?.destinations) : nav?.destinations;
	return useMemo(() => destinations ?? EMPTY_DESTINATIONS, [destinations]);
}

const EMPTY_DESTINATIONS: ExtensionDestinationItem[] = [];

/**
 * Resolve (or create) the managed-browser panel tab for a session: the
 * active scoped tab when one exists, else a fresh blank tab (published
 * synchronously by the host store). Moved here from the desktop shim
 * because the managed-browser host state itself now lives in client-core.
 */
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
