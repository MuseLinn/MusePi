/**
 * Extension registry subscription (moved from desktop slot-host): one
 * `extensions.list` poll + `extensions.changed` push per RpcClient, shared
 * by every slot consumer. The desktop shell publishes the React bridge
 * (`window.MusePiReact`) at slot-host import, before any subscription
 * starts, so the warm prefetch and preloads here deliberately do not
 * re-publish it.
 */

import { MAIN_CONVERSATION_KEY, MAIN_SLOT } from "@musepi/client-ui-layout/client";
import type { SlotCatalogEntry, SlotPrefixCatalogEntry } from "@musepi/collab-proto/slot-catalog.generated";
import type {
	ConfigFieldDesc,
	ConfigFieldError,
	LocalizedPluginText,
	PluginCompatibility,
	PluginComponentDesc,
	PluginConfigValues,
	PluginResources,
} from "@musepi/pi-wire";
import { resolveLocalizedText } from "@musepi/pi-wire";
import { useEffect, useMemo, useState } from "react";
import type { ExtensionWidgetArtifact } from "../widgets/extension-widgets";
import { importCompiledModule } from "./artifact-module";
import type { RpcClient } from "./rpc";
import { slotComponentsByPrefix, slotComponentsFor } from "./slot-core";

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
