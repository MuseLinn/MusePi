/**
 * Extension registry subscription (moved from desktop slot-host): one
 * `extensions.list` poll + `extensions.changed` push per RpcClient, shared
 * by every slot consumer. The desktop shell publishes the React bridge
 * (`window.MusePiReact`) at slot-host import, before any subscription
 * starts, so the warm prefetch and preloads here deliberately do not
 * re-publish it.
 */

import { MAIN_CONVERSATION_KEY, MAIN_SLOT } from "@musepi/client-ui-layout/client";
import { slotSeatClaimed } from "@musepi/collab-proto/extension-slots";
import type { SlotCatalogEntry, SlotPrefixCatalogEntry } from "@musepi/collab-proto/slot-catalog.generated";
import type {
	ConfigFieldDesc,
	ConfigFieldError,
	LocalizedPluginText,
	PluginCompatibility,
	PluginComponentDesc,
	PluginConfigValues,
	PluginResources,
	PluginRuntimeInventory,
	PluginStaticInventory,
} from "@musepi/pi-wire";
import { resolveLocalizedText } from "@musepi/pi-wire";
import { useEffect, useMemo, useState } from "react";
import { t } from "../i18n/index.js";
import type { ExtensionWidgetArtifact } from "../widgets/extension-widgets";
import { dismissActionToastSource, pushActionToast } from "./action-toast";
import { importCompiledModule } from "./artifact-module";
import type { RpcClient } from "./rpc";
import { slotComponentsByPrefix, slotComponentsFor } from "./slot-core";
import type { ResolvedPluginTheme } from "./theme-plugin";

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

/** One send-flight curve preset from extensions.list (`registerSendFlightCurve`). */
export interface SendFlightCurveItem {
	id: string;
	displayName: string;
	position: {
		response: number;
		dampingFraction: number;
		initialVelocity?: number;
		delayMs?: number;
		maxOvershootPx?: number;
	};
	scale: {
		response: number;
		dampingFraction: number;
		initialVelocity?: number;
		delayMs?: number;
		maxOvershootPx?: number;
	};
	height: {
		response: number;
		dampingFraction: number;
		initialVelocity?: number;
		delayMs?: number;
		maxOvershootPx?: number;
	};
	surfacePulse?: { response: number; dampingFraction: number; delayMs?: number; amount: number };
	arcLiftPx: number;
	extensionPath: string;
}

/** One landing effect preset from extensions.list (`registerMotionEffect`). */
export interface MotionEffectItem {
	id: string;
	displayName: string;
	base: "poof" | "comic-puff" | "ripple" | "spark" | "speedline";
	colors?: { primary?: string; secondary?: string };
	scale?: number;
	durationMs?: number;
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
	/** 清单声明的详情 banner 图 file:// URL（包内相对路径）；缺席即图标头行回退。 */
	banner?: string;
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
	/** Live Cordis Fiber registration inventory (when mounted). */
	runtimeInventory?: PluginRuntimeInventory;
	/** Static declaration inventory read from disk without executing code. */
	declared?: PluginStaticInventory;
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
	/** Send-flight curves contributed by active extensions (`registerSendFlightCurve`). */
	sendFlightCurves?: SendFlightCurveItem[];
	/** Message-landing effects contributed by active extensions (`registerMotionEffect`). */
	motionEffects?: MotionEffectItem[];
	/** Declarative GUI themes registered by active Cordis plugins (`ctx.ui.theme`). */
	uiThemes?: ResolvedPluginTheme[];
	/** Rail destinations contributed by active extensions
	 *  (registerDestination), merged over the built-in left column by id
	 *  (`mergeDestinations`). Optional for the same reason as `scrollbarSkins`:
	 *  an older daemon omits the field entirely. */
	destinations?: ExtensionDestinationItem[];
	/** Seat keys (`slot` or `slot#entryKey`) of the active slot contributions
	 *  (light + full). Lets the rail gate its built-in rows before the compiled
	 *  payloads land; older daemons omit it and the gates fall back to
	 *  `components`. */
	slotKeys?: string[];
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

/** Rail navigation metadata: what the shell needs to paint the left column
 *  without the compiled slot payloads. Served by `extensions.nav` and mirrored
 *  in the light/full `extensions.list` responses. */
export interface ExtensionNavData {
	destinations?: ExtensionDestinationItem[];
	slotKeys?: string[];
}

/** ── 全局单例 registry 数据源 ─────────────────────────────────────
 * 所有消费者(右面板/设置页/composer/rail/扩展中心/状态卡/motion 注入)
 * 共享**一个** extensions.list 轮询 + extensions.changed 即时刷新,而不是
 * 每个宿主独立轮询(此前 N 个宿主 = N 个轮询,同一 daemon 同一数据)。
 * 首个宿主挂载时启动,最后一个卸载时停止;失败保留旧数据不闪空。
 *
 * Navigation metadata is decoupled from the compiled payloads: `extensions.nav`
 * (or the light list) fills `meta` first, so the rail paints its destinations
 * and gates its built-in rows while the full `extensions.list` is still
 * compiling. The full response reconciles both `data` and `meta`; a change
 * pushed through `extensions.changed` refreshes nav and full together so a
 * disabled/removed contribution leaves the rail without waiting for a compile. */

interface RegistryStoreState {
	data: ExtensionRegistryData | null;
	meta: ExtensionNavData | null;
	version: string | null;
	timer: Timer | null;
	refs: number;
	/** Held by a prefetch that no React consumer has adopted yet. */
	prefetchHold: boolean;
	started: boolean;
	/** Invalidates in-flight responses across start/stop cycles. */
	epoch: number;
	unlisten?: () => void;
	listeners: Set<() => void>;
}

const registryStores = new WeakMap<RpcClient, RegistryStoreState>();
let latestExtensions: ExtensionItem[] = [];

/** Latest `extensions.list` rows seen by any active client registry store. */
export function getLatestExtensionItems(): readonly ExtensionItem[] {
	return latestExtensions;
}

function summarizePluginLoadError(raw: string, maxLen = 140): string {
	const firstLine =
		raw
			.split(/\r?\n/)
			.map(line => line.replace(/\s+/g, " ").trim())
			.find(line => line.length > 0) ?? "";
	if (firstLine.length <= maxLen) return firstLine;
	return `${firstLine.slice(0, maxLen - 1)}…`;
}

function classifyPluginLoadPhase(raw: string): "preflight-compat" | "entry-import" | "cordis-apply" {
	if (/compat|peer/i.test(raw)) return "preflight-compat";
	if (/import|enoent|cannot find|module not found/i.test(raw)) return "entry-import";
	return "cordis-apply";
}

/**
 * Emit idempotent notification-center errors for enabled extensions with `loadError`,
 * and automatically dismiss resolved notifications once they recover (`active` without error).
 */
export function syncPluginLoadErrorToasts(extensions: readonly ExtensionItem[]): void {
	for (const ext of extensions) {
		const pluginId = ext.packageName || ext.id || ext.name;
		const dedupeKey = `plugin-load-error:${pluginId}`;
		if (ext.state !== "disabled" && ext.loadError) {
			const pluginName = ext.displayName || ext.packageName || ext.name;
			const phase = classifyPluginLoadPhase(ext.loadError);
			const summary = summarizePluginLoadError(ext.loadError);
			pushActionToast({
				kind: "error",
				origin: "app",
				title: `${pluginName} · ${t("tools.extLoadFailed")}`,
				message: summary ? `${phase} — ${summary}` : phase,
				details: ext.loadError,
				group: `plugin-failure:${pluginId}`,
				meta: { pluginId, pluginName, phase },
				url: `/capability?tab=plugins&plugin=${encodeURIComponent(pluginId)}`,
				dedupeKey,
			});
		} else if (!ext.loadError && ext.state === "active") {
			dismissActionToastSource(dedupeKey);
		}
	}
}

const POLL_MS = 10_000;

function ensureRegistryStore(rpc: RpcClient): RegistryStoreState {
	let st = registryStores.get(rpc);
	if (!st) {
		st = {
			data: null,
			meta: null,
			version: null,
			timer: null,
			refs: 0,
			prefetchHold: false,
			started: false,
			epoch: 0,
			listeners: new Set(),
		};
		registryStores.set(rpc, st);
	}
	return st;
}

function notifyRegistry(st: RegistryStoreState): void {
	for (const listener of [...st.listeners]) listener();
}

function sameDestinations(
	a: readonly ExtensionDestinationItem[] | undefined,
	b: readonly ExtensionDestinationItem[] | undefined,
): boolean {
	if (a === b) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		const x = a[i] as ExtensionDestinationItem;
		const y = b[i] as ExtensionDestinationItem;
		if (
			x.id !== y.id ||
			x.label !== y.label ||
			x.icon !== y.icon ||
			x.panelId !== y.panelId ||
			x.order !== y.order ||
			x.keepsLane !== y.keepsLane ||
			x.morphIcon?.idle !== y.morphIcon?.idle ||
			x.morphIcon?.current !== y.morphIcon?.current
		) {
			return false;
		}
	}
	return true;
}

function sameSlotKeys(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
	if (a === b) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

/** Fast structural comparison for the light 10s poll response so idle polls
 *  never replace `st.data` or notify every subscribed component needlessly. */
function sameLightPayload(prev: ExtensionRegistryData, next: ExtensionRegistryData): boolean {
	if (prev.version !== next.version) return false;
	if (prev.extensions.length !== next.extensions.length) return false;
	for (let i = 0; i < prev.extensions.length; i++) {
		const a = prev.extensions[i]!;
		const b = next.extensions[i]!;
		if (
			a.id !== b.id ||
			a.state !== b.state ||
			a.disabledReason !== b.disabledReason ||
			a.loadError !== b.loadError
		) {
			return false;
		}
	}
	if (prev.providers.length !== next.providers.length) return false;
	for (let i = 0; i < prev.providers.length; i++) {
		const a = prev.providers[i]!;
		const b = next.providers[i]!;
		if (a.id !== b.id || a.enabled !== b.enabled) return false;
	}
	return true;
}

/** Merge the nav fields present in one response into `meta`; returns whether
 *  anything actually changed (identical metadata never re-renders the rail). */
function applyNav(
	st: RegistryStoreState,
	payload: { destinations?: ExtensionDestinationItem[]; slotKeys?: string[] },
): boolean {
	const hasDestinations = payload.destinations !== undefined;
	const hasSlotKeys = payload.slotKeys !== undefined;
	if (!hasDestinations && !hasSlotKeys) return false;
	const next: ExtensionNavData = {
		...(st.meta ?? {}),
		...(hasDestinations ? { destinations: payload.destinations } : {}),
		...(hasSlotKeys ? { slotKeys: payload.slotKeys } : {}),
	};
	const prev = st.meta;
	if (
		prev &&
		(hasDestinations ? sameDestinations(prev.destinations, next.destinations) : true) &&
		(hasSlotKeys ? sameSlotKeys(prev.slotKeys, next.slotKeys) : true)
	) {
		return false;
	}
	st.meta = next;
	return true;
}

function startRegistryStore(rpc: RpcClient): void {
	const st = ensureRegistryStore(rpc);
	if (st.started) return;
	st.started = true;
	st.epoch += 1;
	const epoch = st.epoch;
	const alive = (): boolean => st.started && st.epoch === epoch;
	// Single FIFO async queue per store so nav/full refreshes and light polls
	// never race or overwrite newer state with an out-of-order response.
	let queueTail: Promise<void> = Promise.resolve();
	let fullPending = false;
	let lightPending = false;
	const enqueue = (task: () => Promise<void>): void => {
		const next = queueTail.then(
			() => (alive() ? task() : undefined),
			() => (alive() ? task() : undefined),
		);
		queueTail = next.then(
			() => undefined,
			() => undefined,
		);
	};
	/** Full fetch: carries the compiled slot/view payloads. `delivery: "url"`
	 *  makes the daemon publish each module on its loopback origin and answer
	 *  with URLs, so this response stays metadata and a slot fetches the one
	 *  module it mounts. */
	const runFull = async (): Promise<void> => {
		try {
			const res = await rpc.request<ExtensionRegistryData | null>("extensions.list", { delivery: "url" });
			if (!alive() || !res) return;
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
				void importCompiledModule(chat).catch(() => undefined);
			}
			st.version = res.version ?? null;
			if (Array.isArray(res.extensions)) {
				latestExtensions = res.extensions;
				syncPluginLoadErrorToasts(res.extensions);
			}
			const metaChanged = applyNav(st, res);
			const dataChanged = res !== st.data;
			if (dataChanged) st.data = res;
			if (dataChanged || metaChanged) notifyRegistry(st);
		} catch {
			// 轮询失败保留上次数据(瞬时断连不闪空)
		}
	};
	const enqueueFull = (): void => {
		if (fullPending) return;
		fullPending = true;
		enqueue(async () => {
			fullPending = false;
			await runFull();
		});
	};
	/** Navigation metadata first: a light response (manifest-only on the daemon)
	 *  paints the rail long before the compiled payload finishes. Older daemons
	 *  answer with an unknown-method error; the full fetch still covers it.
	 *  Returns when the nav answer (or its failure) has settled. */
	const runNav = (): Promise<void> =>
		rpc
			.request<ExtensionNavData | null>("extensions.nav")
			.then(res => {
				if (!alive() || !res) return;
				if (applyNav(st, res)) notifyRegistry(st);
			})
			.catch(() => {
				// Older daemon without extensions.nav — full payload is authoritative.
			});
	/** Nav, then full. Sequential on purpose: a cold full fetch scans every
	 *  capability and loads the plugin module graphs, which starves the light
	 *  nav answer if both race the daemon at socket-open (measured: 300 ms nav
	 *  became 2.5 s when started beside the full scan). */
	const refreshAll = (): void => {
		enqueue(async () => {
			await runNav();
			if (!alive()) return;
			fullPending = false;
			await runFull();
		});
	};
	/** Poll: light rows only. The compiled payload is the expensive half and
	 *  only changes with the contribution set, so a matching `version` keeps
	 *  the last full payload in place. */
	const loadLight = (): void => {
		if (lightPending) return;
		lightPending = true;
		enqueue(async () => {
			lightPending = false;
			try {
				const res = await rpc.request<ExtensionRegistryData | null>("extensions.list", { components: false });
				if (!alive() || !res) return;
				if (!st.data || st.version === null || res.version !== st.version) {
					const metaChanged = applyNav(st, res);
					if (metaChanged) notifyRegistry(st);
					enqueueFull();
					return;
				}
				if (sameLightPayload(st.data, res)) return;
				// Merge the fresh light rows over the full payload: slot consumers
				// keep their compiled components and authoritative nav metadata.
				const { destinations: _d, slotKeys: _s, ...lightFields } = res;
				st.data = { ...st.data, ...lightFields, components: st.data.components };
				if (Array.isArray(res.extensions)) {
					latestExtensions = res.extensions;
					syncPluginLoadErrorToasts(res.extensions);
				}
				notifyRegistry(st);
			} catch {
				// 轮询失败保留上次数据(瞬时断连不闪空)
			}
		});
	};
	refreshAll();
	st.timer = setInterval(() => {
		if (document.visibilityState === "hidden") return;
		loadLight();
	}, POLL_MS);
	st.unlisten = rpc.addEventListener(event => {
		const payload = event.payload as { type?: string } | undefined;
		// HMR + mutation RPCs:daemon 清缓存后广播 extensions.changed,
		// 立即重拉 —— 不等下一个轮询周期。导航元数据先到,全量载荷随后对账:
		// 停用/移除贡献后左栏立刻消失,不等编译完成。
		if (payload?.type === "extensions.changed") refreshAll();
	});
}

function stopRegistryStore(rpc: RpcClient): void {
	const st = registryStores.get(rpc);
	if (!st) return;
	clearInterval(st.timer ?? undefined);
	st.timer = null;
	st.unlisten?.();
	st.unlisten = undefined;
	st.started = false;
	st.epoch += 1;
	st.data = null;
	st.meta = null;
	st.version = null;
	st.prefetchHold = false;
}

/**
 * Start the shared registry store before any React consumer mounts (the
 * desktop calls this the moment the socket opens, so the light nav metadata
 * and the full fetch overlap boot restore and the shell render). Idempotent:
 * an already-started store is adopted as-is. Returns a disposer that releases
 * this prefetch hold; a mounted consumer takes over the lifetime.
 */
export function prefetchExtensionRegistry(rpc: RpcClient | null): () => void {
	if (!rpc) return () => {};
	const st = ensureRegistryStore(rpc);
	if (!st.started) {
		st.prefetchHold = true;
		startRegistryStore(rpc);
	}
	let released = false;
	return () => {
		if (released) return;
		released = true;
		if (registryStores.get(rpc) !== st) return;
		st.prefetchHold = false;
		if (st.refs === 0) stopRegistryStore(rpc);
	};
}

function useRegistrySnapshot(rpc: RpcClient | null): {
	data: ExtensionRegistryData | null;
	meta: ExtensionNavData | null;
} {
	const [, setVersion] = useState(0);
	useEffect(() => {
		if (!rpc) return;
		const st = ensureRegistryStore(rpc);
		st.refs += 1;
		// A mounted consumer adopts the store; `refs` now owns its lifetime.
		st.prefetchHold = false;
		const listener = (): void => setVersion(v => v + 1);
		st.listeners.add(listener);
		if (!st.started) startRegistryStore(rpc);
		else listener(); // 已启动:立即同步当前数据
		return () => {
			st.listeners.delete(listener);
			st.refs -= 1;
			if (st.refs === 0) stopRegistryStore(rpc);
		};
	}, [rpc]);
	const st = rpc ? registryStores.get(rpc) : undefined;
	return { data: st?.data ?? null, meta: st?.meta ?? null };
}

/** 订阅全局 registry 数据(单例)。返回完整响应,消费者自行过滤子集。 */
export function useExtensionRegistry(rpc: RpcClient | null): ExtensionRegistryData | null {
	return useRegistrySnapshot(rpc).data;
}

/** Rail navigation metadata (destinations + slot seat keys), available before
 *  the compiled registry payload lands. */
export function useExtensionNav(rpc: RpcClient | null): ExtensionNavData | null {
	return useRegistrySnapshot(rpc).meta;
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

/**
 * Whether an active contribution claims one slot seat. Reads the light
 * `slotKeys` projection when the daemon provides it (so built-in rail rows can
 * appear before compiled payloads land) and falls back to the full compiled
 * components for older daemons. A disabled/removed plugin drops out of both
 * projections, so a gated row disappears with its contribution.
 */
export function useSlotClaimed(rpc: RpcClient | null, slot: string, entryKey?: string): boolean {
	const { data, meta } = useRegistrySnapshot(rpc);
	const navSlotKeys = meta?.slotKeys;
	const dataSlotKeys = data?.slotKeys;
	const components = data?.components;
	const hasFullData = data !== null;
	return useMemo(() => {
		if (hasFullData) {
			if (dataSlotKeys !== undefined) return slotSeatClaimed(dataSlotKeys, slot, entryKey);
			return slotComponentsFor(components ?? [], slot, entryKey).length > 0;
		}
		if (navSlotKeys !== undefined) return slotSeatClaimed(navSlotKeys, slot, entryKey);
		return false;
	}, [hasFullData, dataSlotKeys, navSlotKeys, components, slot, entryKey]);
}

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
