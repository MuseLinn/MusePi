/**
 * Types for the Extension Control Center dashboard.
 */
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
import type { SourceMeta } from "../../capability/types";
import type { ExtensionHostBinding } from "../extensions/plugin-manifest";

/**
 * Extension kinds matching capability types.
 *
 * Module entries carry TWO kinds, one per loader track (see
 * `capability/module-entry.ts` for the full rationale): `plugin-module` is a
 * cordis-track plugin, `extension-module` a legacy Pi/omp extension. The two
 * share one enable/config key space — the package name — while kind is a
 * display label and key is deliberately independent of it.
 */
export type ExtensionKind =
	| "plugin-module"
	| "extension-module"
	| "skill"
	| "rule"
	| "tool"
	| "mcp"
	| "prompt"
	| "instruction"
	| "context-file"
	| "hook"
	| "slash-command"
	| "style"
	| "gui-motion"
	| "desktop-shell"
	| "magic-keyword"
	| "theme"
	| "tool-render"
	| "voice"
	| "terminal"
	| "browser"
	| "computer"
	| "lsp"
	| "file";

/**
 * Extension state.
 *
 * `discovered` marks an entry this host found but cannot load: another agent's
 * plugin, reported so a person can see it and hand its source to the agent. It
 * is never enabled, never disabled, and carries no enable switch — treating it
 * as `disabled` would imply flipping a switch makes it work.
 */
export type ExtensionState = "active" | "disabled" | "shadowed" | "discovered";

/**
 * Reason why an extension is disabled.
 */
export type DisabledReason = "provider-disabled" | "item-disabled" | "shadowed";

/**
 * Unified extension representation for the dashboard.
 * Normalizes all capability types into a common shape.
 */
export interface Extension {
	/** Unique ID: `${kind}:${name}` */
	id: string;
	/** Extension kind */
	kind: ExtensionKind;
	/** Extension name */
	name: string;
	/** Display name (may differ from name). The `en` fallback when the package
	 *  ships locale files; readers resolve {@link displayNameI18n} for their own
	 *  language first. */
	displayName: string;
	/** Description if available. Same fallback rule as {@link displayName}. */
	description?: string;
	/** Per-language display name from the package's `locale/<tag>.json`. */
	displayNameI18n?: LocalizedPluginText;
	/** Per-language description from the package's `locale/<tag>.json`. */
	descriptionI18n?: LocalizedPluginText;
	/** Manifest-declared experimental status. */
	experimental?: boolean;
	/** 清单声明的图标：emoji、文字字形或 http(s)/file URI。 */
	icon?: string;
	/** 清单声明的详情 banner 图 file:// URL（包内相对路径绝对化后）。 */
	banner?: string;
	/** 只在 Agent 预设里按会话提供（persona 包）：不构成独立的用户启停面。 */
	presetOnly?: boolean;
	/** Owns 包身份（package.json name + 包目录）：GUI 按它把同包模块收进一个包行。 */
	packageName?: string;
	packagePath?: string;
	/** Owning plugin package name for child capabilities (skills, rules, MCPs, hooks). */
	pluginId?: string;
	/** 清单声明默认不进能力中心主列表（dsh `listedByDefault` 同形）；启用后 pin 回主列表。 */
	listedByDefault?: boolean;
	/** Trigger pattern (slash command, glob, regex) */
	trigger?: string;
	/** Absolute path to source file */
	path: string;
	/** Source metadata */
	source: {
		provider: string;
		providerName: string;
		level: "user" | "project" | "native";
	};
	/** Current state */
	state: ExtensionState;
	/** Reason for disabled state */
	disabledReason?: DisabledReason;
	/** If shadowed, what shadows it */
	shadowedBy?: string;
	/** 加载失败原因(registerComponent 校验/语法等)。存在 = 扩展不可用,
	 *  dashboard 与 agent 感知层可见 —— fail-loud,不静默消失。 */
	loadError?: string;
	/** 来自 BUILTIN_EXTENSIONS(内置注册表)的条目或标注行 —— UI 显示"内置"徽章。 */
	builtin?: boolean;
	/** 只读展示项:无禁用语义,UI 不渲染停用开关(主题包/渲染器包)。 */
	readonly?: boolean;
	/** 插件清单声明的配置字段表(dsh 式管理页配置表单;解析见 extensions/plugin-manifest.ts)。 */
	config?: ConfigFieldDesc[];
	/** 被丢弃的坏配置字段及原因(fail-soft 证据,详情页展示)。 */
	configErrors?: ConfigFieldError[];
	/** 插件声明的资源占用(disk/memory/setup/models,详情页资源卡)。 */
	resources?: PluginResources;
	/** 第一方子系统的声明式宿主绑定；运行仍由原有子系统执行。 */
	host?: ExtensionHostBinding;
	/** 已落盘的插件配置值(经字段声明钳制;表单初始值)。 */
	configValues?: PluginConfigValues;
	/** dsh 式「包含的组件」状态(内置单元声明了组件才有;GUI 详情弹层渲染开关行)。 */
	components?: PluginComponentDesc[];
	/** dsh「会话插件」面：显式扩展白名单启用了该扩展的预设显示名列表
	 * （仅 extension-module 可能有;预设白名单 undefined = 全部启用,
	 * 不构成此语义）。 */
	enabledInPresets?: string[];
	/** cordis 运行时真实状态（仅接入 cordis fiber 的条目才有——builtin
	 * 单元随 daemon 挂载;user 插件会话装载,宿主面无 fiber,不编造）。
	 * fiberState = cordis fiber 状态机名;operational = 领域设置现读的
	 * 业务运行判定（比 fiberPhase 更贴我方架构：stt.enabled=false 时
	 * 语音确实没在跑,而 fiber 仍 ACTIVE——两层如实分开）。 */
	runtime?: {
		fiberState: string;
		effects: number;
		operational: "running" | "stopped";
	};
	/** dsh 式「启用条件」（真实可判定语义,非表达式字符串）：声明式设置条件
	 * （该键为 on 时单元启用）。预设提供的 user 插件走 enabledInPresets。 */
	activation?: { kind: "setting"; key: string };
	/** 清单版本（extension-module 从宿主 fiber 检视面透出;豁免键输入）。 */
	version?: string;
	/** 宿主算出的可删除事实（`removable`）：仅受管 `extensions/` 根下的
	 *  用户模块为 true；内置、随客户端分发的包、已装插件包内的模块与显式
	 *  外部路径为 false。UI 只按此渲染卸载入口，`extensions.remove` 再校验。 */
	removable?: boolean;
	/** 不可删除时的事实原因（`removable === false` 的模块行）。 */
	removeBlockedReason?: "builtin" | "bundled" | "unmanaged-path";
	/** 兼容性预检判定（回退保护②,extension-module 才有）：incompatible =
	 *  结构化拒绝的证据面（GUI 渲染归因与豁免入口）,exempted = 放行但
	 *  如实标注。兼容（无未满足 peer）无此项。 */
	compatibility?: PluginCompatibility;
	/** Live Cordis Fiber registration inventory (when mounted). */
	runtimeInventory?: PluginRuntimeInventory;
	/** Static declaration inventory read from disk without executing code. */
	declared?: PluginStaticInventory;
	/** Raw item data for inspector */
	raw: unknown;
}

/**
 * Tree node types for sidebar hierarchy.
 */
export type TreeNodeType = "provider" | "kind" | "item";

/**
 * Sidebar tree node.
 */
export interface TreeNode {
	/** Unique ID */
	id: string;
	/** Display label */
	label: string;
	/** Node type (provider can be toggled, kind groups items) */
	type: TreeNodeType;
	/** Whether this node/provider is enabled */
	enabled: boolean;
	/** Whether collapsed */
	collapsed: boolean;
	/** Child nodes */
	children: TreeNode[];
	/** Extension count (for display) */
	count?: number;
}

/**
 * Flattened tree item for navigation.
 */
export interface FlatTreeItem {
	node: TreeNode;
	depth: number;
	index: number;
}

/**
 * Focus region in the tabbed dashboard.
 */
export type FocusRegion = "tabs" | "list";

/**
 * Provider tab representation.
 */
export interface ProviderTab {
	/** Provider ID (or "all" for the ALL tab) */
	id: string;
	/** Display label */
	label: string;
	/** Whether provider is enabled (always true for "all") */
	enabled: boolean;
	/** Extension count for this provider */
	count: number;
}

/**
 * Tabbed dashboard state.
 */
export interface DashboardState {
	/** Provider tabs */
	tabs: ProviderTab[];
	/** Active tab index */
	activeTabIndex: number;

	/** All extensions (unfiltered) */
	extensions: Extension[];
	/** Extensions filtered by active tab */
	tabFiltered: Extension[];
	/** Extensions filtered by search (applied after tab filter) */
	searchFiltered: Extension[];
	/** Current search query */
	searchQuery: string;

	/** Selected index in main list */
	listIndex: number;
	/** Scroll offset for main list */
	scrollOffset: number;

	/** Currently selected extension for inspector */
	selected: Extension | null;
}

/**
 * Callbacks from dashboard to parent.
 */
export interface DashboardCallbacks {
	/** Called when provider is toggled */
	onProviderToggle: (providerId: string, enabled: boolean) => void;
	/** Called when extension item is toggled */
	onExtensionToggle: (extensionId: string, enabled: boolean) => void;
	/** Called when dashboard is closed */
	onClose: () => void;
}

/**
 * Create extension ID from kind and name.
 */
export function makeExtensionId(kind: ExtensionKind, name: string): string {
	return `${kind}:${name}`;
}

/**
 * Parse extension ID into kind and name.
 */
export function parseExtensionId(id: string): { kind: ExtensionKind; name: string } | null {
	const colonIdx = id.indexOf(":");
	if (colonIdx === -1) return null;
	return {
		kind: id.slice(0, colonIdx) as ExtensionKind,
		name: id.slice(colonIdx + 1),
	};
}

/**
 * Map SourceMeta to extension source shape.
 */
export function sourceFromMeta(meta: SourceMeta): Extension["source"] {
	return {
		provider: meta.provider,
		providerName: meta.providerName,
		level: meta.level,
	};
}
