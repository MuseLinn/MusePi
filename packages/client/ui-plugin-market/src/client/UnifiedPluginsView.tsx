import type { RpcClient } from "@musepi/client-core";
import { getLocaleSnapshot, SearchField, t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { copyToClipboard, openPathInFileManager } from "@musepi/client-core/src/lib/electron";
import {
	externalAgentBinary,
	type ExternalExecutableProbeResult,
} from "@musepi/client-core/src/lib/external-agent-config";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import {
	extensionDescription,
	extensionDisplayName,
	type ExtensionItem,
	useExtensionRegistry,
} from "@musepi/client-core/src/lib/slot-registry";
import { morphSurfaceBack, morphSurfaceFrom } from "@musepi/client-motion/client";
import { ContextMenu, type ContextMenuItem } from "@musepi/client-ui-conversation/src/client/ContextMenu";
import { kindGlyph, PluginIcon } from "@musepi/client-ui-plugin-market/src/client/PluginIcon";
import { PluginInstallDialog } from "@musepi/client-ui-plugin-market/src/client/PluginInstallDialog";
import { AdaptiveChunkGrid, Card, GuiSelect, Icon, ScrollFloatingHeader } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import { ConfigFormRenderer } from "@musepi/client-ui-settings-form/src/client/ConfigFormRenderer";
import { coerceConfigValues, type PluginStaticInventory, resolveLocalizedText } from "@musepi/pi-wire";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hasMissingRequiredConfig, matchPluginMcpServers } from "./plugin-detail-tabs";
import {
	checkPluginUpdates,
	formatUpdateRange,
	type InstalledPluginUpdate,
	readPluginPackages,
	upgradePlugin,
} from "./plugin-management";
import { PluginDetailDialog } from "./PluginDetailDialog";
import { PluginPackageDialog } from "./PluginPackageDialog";
import { usePluginMcpStatus } from "./use-plugin-mcp-status";

/**
 * 插件清单（能力中心插件页 manage/inventory 两模式共用）：插件包
 * （plugins.packages，marketplace/npm 安装）与 Track A 的 Cordis 插件模块
 * （extensions.list 的 kind=plugin-module）同屏汇总；Track B 的旧 Pi/omp
 * 扩展（kind=extension-module）属于扩展清单/兼容面，不在这里冒充插件。
 * 两个入口按层级分开：
 * - 能力中心（variant="list"）：唯一管理面——可启停或可配置的官方插件，
 *   按三段分组（内置插件配置 / 实验性插件 / 已安装插件），
 *   紧凑行，只留实验性/状态/版本；
 * - 能力中心全部库存（variant="cards"）：只读库存——按
 *   「会话插件 / 全局插件」两个平面分组，含只读提示词/渲染包与预设专用
 *   persona，行内带 id、只读/预设专用、配置/组件数等技术身份，不给启停开关。
 * - 行：图标 + 名称 + 一行描述 + 右侧启停开关;
 * - 点击行打开插件详情液态玻璃弹层（PluginDetailDialog）——配置表单、
 *   资源卡与「包含的组件」独立开关都在弹层内,不跳转页面;
 * - 顶栏「+ 添加插件」进 marketplace。
 *
 * 插件包数据由父级拉取传入（父级还要用它做 tab 计数）；扩展模块走
 * 共享 useExtensionRegistry 单例（10s 轮询 + extensions.changed 即时
 * 刷新），不新增轮询。
 */

/**
 * Whether an entry can be switched on or off in this host at all.
 *
 * A discovered entry belongs to another harness: it is listed so the agent can
 * read its source, and nothing here could enable it. A read-only pack has no
 * on/off semantics either. Both render as a status, never as a switch — a live
 * switch that does nothing is worse than no switch.
 */
export function canToggleExtension(e: ExtensionItem): boolean {
	if (e.readonly) return false;
	return e.state !== "discovered";
}

/** One installed plugin package from daemon plugins.packages (full
 *  inventory incl. disabled: name/version/description/scope/enabled). */
export interface PluginPackageEntry {
	name: string;
	version: string;
	path: string;
	scope: "user" | "project";
	enabled: boolean;
	description: string | null;
	experimental?: boolean;
	/** Manifest-declared icon: emoji, text glyph, or http(s)/file URI. */
	icon: string | null;
	/** Bundle enablement is the profile selection; package enablement is the runtime lock. */
	management?: "package" | "bundle";
	/** False for a selected bundle whose package or patch cannot be read. */
	readable?: boolean;
	/** Host-computed removal availability (`removable`). Absent on an older
	 *  daemon; the card treats only an explicit false as unremovable. */
	removable?: boolean;
	/** Why the row cannot be removed (project-scope package, missing bundle…). */
	removeBlockedReason?: string;
	/** Marketplace id when this package was installed from one
	 *  (`name@marketplace`); removal then has to clear that registry too. */
	marketplace?: string;
	tools: number;
	commands: number;
	handlers: number;
	declared?: PluginStaticInventory;
}

/** 来源类别标签（skill 管理 levelLabel 同款判定）：provider 属内置体系
 *  （native/musepi-managed/builtin-defaults）→ 内置，否则按 level 给
 *  项目级/用户级。插件包传 "omp-plugins"（永不命中内置分支）+ scope。
 *  单一权威实现，ExtensionsCenter 的 levelLabel 委托到这里。 */
export function sourceLevelLabel(provider: string, level: string): string {
	if (provider === "native" || provider === "musepi-managed" || provider === "builtin-defaults") {
		return t("tools.skillFilterBuiltin");
	}
	// builtin-registry 条目：musepi-extensions provider + native level。
	if (provider === "musepi-extensions" && level === "native") {
		return t("tools.skillFilterBuiltin");
	}
	return level === "project" ? t("tools.skillFilterProject") : t("tools.skillFilterUser");
}

/**
 * 插件 lane 判定（统一清单的「插件侧」口径，ExtensionsCenter 的 tab 计数
 * 与本视图共用此单一权威，防双口径漂移）：
 * - 只收 `kind=plugin-module`（Track A，cordis 插件轨）；
 * - `extension-module` 是 Track B 的旧 Pi/omp 扩展，属于扩展清单/兼容面，
 *   不是「插件」——把它放进插件列表会让一条扩展看起来像 MusePi 插件，
 *   并让用户误以为 Cordis 插件也存在 `agent/extensions`。
 */
export function isPluginLaneEntry(e: ExtensionItem): boolean {
	return e.kind === "plugin-module";
}

/**
 * 官方插件在两个入口的分层（管理面 vs 库存面）：
 * - manage：能力中心——用户能启停或配置的官方插件；
 * - inventory：设置里的完整库存——只读提示词/渲染包、预设专用 persona
 *   这类没有用户动作的单元。
 *
 * 判定只吃清单事实（presetOnly / readonly / config / components），不维护
 * 第二份插件名单：清单新增字段时两侧自动跟随。
 */
export type PluginSurface = "manage" | "inventory";

export function pluginSurface(e: ExtensionItem): PluginSurface {
	if (!e.builtin) return "manage";
	if (e.presetOnly) return "inventory";
	const actionable = (e.config?.length ?? 0) > 0 || (e.components?.length ?? 0) > 0;
	return e.readonly && !actionable ? "inventory" : "manage";
}

/**
 * dsh held-back 官方包同形：清单声明默认不进主列表的官方插件。未启用时扣在
 * 「更多官方插件」区，启用（state 变为 active）即 pin 回主列表，与 dsh 的
 * `pinnedToMainList`（不在 MORE 名单或已启用）同语义；判定只吃清单事实。
 */
export function isHeldBackOfficial(e: ExtensionItem): boolean {
	return e.builtin === true && e.listedByDefault === false && e.state !== "active";
}

/** 扣在「更多」区、但本身可管理的官方插件（设置库存面不受此影响）。 */
export function heldBackPluginsFor(modules: ExtensionItem[]): ExtensionItem[] {
	return modules.filter(e => isHeldBackOfficial(e) && pluginSurface(e) === "manage");
}

/** 一个入口要展示的官方条目：能力中心只取 manage 且不含被扣住的，设置取完整库存。 */
export function officialPluginsFor(variant: "list" | "cards", modules: ExtensionItem[]): ExtensionItem[] {
	const lane =
		variant === "list" ? modules.filter(e => e.kind === "plugin-module" || e.kind === "extension-module") : modules;
	return lane.filter(
		e => e.builtin && (variant === "cards" || (pluginSurface(e) === "manage" && !isHeldBackOfficial(e))),
	);
}

/**
 * 同包模块的分组键与包行标签：键用 daemon 给的 packagePath，缺失时模块自成
 * 一组（不加包头）。包行的存在只来自清单事实，不维护第二份包名单。
 */
export function packageKeyOf(e: ExtensionItem): string {
	return e.packagePath ?? e.id;
}

export function packageLabelOf(e: ExtensionItem): string {
	if (e.packageName) return e.packageName;
	const base = (e.packagePath ?? "").split(/[\\/]/).filter(Boolean).pop();
	return base ?? e.name;
}

/**
 * 管理面的三段分组（dsh 插件页 `basicTitle` / `extensionsTitle` /
 * `bundlesTitle` 同口径）：
 * - settings：声明了配置字段的内置插件——dsh 的「内置插件配置」只收注册了
 *   配置页的插件，不收没有配置项的普通内置包；
 * - experimental：实验性插件，行内带开关；
 * - official：随应用提供的其余内置包——dsh 里这些是 official bundle，
 *   既不属于「已安装」，也不是配置卡；
 * - installed：只有非官方的插件包与未归属模块——dsh 的「已安装插件」是
 *   `listed.filter(pkg => !pkg.official)`，官方包永不出现在这里，
 *   否则用户会以为随应用提供的包是自己装的、可以卸载。
 *
 * 判据只吃清单事实，不维护第二份名单。
 */
export type PluginGroup = "settings" | "experimental" | "official" | "installed";

export function pluginGroupOf(e: ExtensionItem): PluginGroup {
	if (e.experimental === true) return "experimental";
	if ((e.config?.length ?? 0) > 0) return "settings";
	// 内置包没有声明配置项也不是实验性：它是随应用提供的官方包。
	if (e.builtin) return "official";
	return "installed";
}

/** 条目状态标签（ExtensionsCenter detail pane 同款语义单一权威——
 * 加载失败是制胜的判据：条目在配置里可能
 * 名义 active，但实际什么都没注册。 */
export function pluginStateLabel(e: ExtensionItem): string {
	if (e.loadError) return t("tools.extLoadFailed");
	if (e.state === "active") return t("tools.extensionActive");
	if (e.state === "shadowed") return t("tools.extShadowed");
	// Found in another agent's install: listed, readable, not loadable here.
	if (e.state === "discovered") return t("tools.extDiscovered");
	return e.disabledReason === "provider-disabled" ? t("tools.extProviderDisabled") : t("tools.extItemDisabled");
}

/**
 * Whether `child` lives inside the directory `parent`.
 *
 * The two sides come from different RPCs and therefore from different
 * resolvers: `plugins.packages` returns a package directory built with
 * `path.join`, `extensions.list` returns each module's own entry path. They
 * currently agree on Windows, but the old literal `startsWith(parent + "/")`
 * stops matching silently the moment either side changes spelling — and
 * `startsWith` cannot tell a sibling that merely shares a prefix
 * (`demo-extra` under `demo`) from a real child.
 *
 * Comparing normalized prefixes answers containment directly. Renderer code
 * cannot import `node:path` (Electron gives the renderer no node integration),
 * so normalization is done here instead.
 */
function normalizePathForCompare(p: string): string {
	return p.replace(/\\/g, "/").replace(/\/+$/, "").toLocaleLowerCase();
}

export function isPathInside(child: string, parent: string): boolean {
	const base = normalizePathForCompare(parent);
	const target = normalizePathForCompare(child);
	return target.length > base.length && target.startsWith(`${base}/`);
}

/**
 * Total manageable entries for the sidebar badge: the official manage lane +
 * installed packages + user-level modules not owned by a package. Search
 * filtering must not move this number, and it must count what the pane can
 * actually show (not just `plugins.packages`, which is 0 when everything is
 * built in).
 */
export function manageablePluginCount(
	modules: ExtensionItem[],
	packages: readonly PluginPackageEntry[],
	variant: "list" | "cards" = "list",
): number {
	const official = officialPluginsFor(variant, modules);
	// 扣住条目在能力中心以「更多官方插件」区照样可见，计数随之计入（管理面，
	// 不是主列表面）；设置库存面里它们本就在 official 里，不重复计。
	const heldBack = variant === "list" ? heldBackPluginsFor(modules).length : 0;
	const packageBases = packages
		.map(p => (typeof p.path === "string" ? normalizePathForCompare(p.path) : ""))
		.filter(Boolean);
	const packaged = new Set(
		packageBases.length === 0
			? []
			: modules
					.filter(e => {
						if (e.builtin || typeof e.path !== "string" || !e.path) return false;
						const target = normalizePathForCompare(e.path);
						return packageBases.some(base => target.length > base.length && target.startsWith(`${base}/`));
					})
					.map(e => e.id),
	);
	const standalone = modules.filter(e => !e.builtin && !packaged.has(e.id)).length;
	return official.length + heldBack + packages.length + standalone;
}

/** i18n 键探测：命中返回译文，未命中返回 null（fallback 到 daemon 原文）。 */
export function builtinText(key: string): string | null {
	const label = t(key as Parameters<typeof t>[0]);
	return label === key ? null : label;
}

/** 内置插件单元的显示名解析：包自带的本地化文案（daemon `locale/*.json`
 *  按语言分列下发）优先；没有自带文案的旧 builtin-registry 单元再查 GUI
 *  覆盖表 `ext builtin <name>[ desc]`（与 kindTag 同模式，不改 daemon 避免
 *  TUI/GUI 双端分叉）；最后回退 daemon 原文。非内置条目同样先走本地化。 */
export function builtinDisplayName(e: ExtensionItem, locale: string = getLocaleSnapshot()): string {
	// 包自带的本地化文案（daemon 按语言分列下发）优先——它随包发布、随包更新；
	// GUI 覆盖表只为没有自带文案的旧注册表单元兜底。此前这里只查覆盖表，
	// 所有带 locale 文件的内置插件在中文界面下都显示英文 label。
	const localized = e.displayNameI18n ? resolveLocalizedText(e.displayNameI18n, locale) : undefined;
	if (localized) return localized;
	if (e.builtin) {
		const override = builtinText(`ext builtin ${e.name}`);
		if (override) return override;
	}
	return extensionDisplayName(e, locale);
}

export function builtinDescription(e: ExtensionItem, locale: string = getLocaleSnapshot()): string | undefined {
	const localized = e.descriptionI18n ? resolveLocalizedText(e.descriptionI18n, locale) : undefined;
	if (localized) return localized;
	if (e.builtin) {
		const override = builtinText(`ext builtin ${e.name} desc`);
		if (override) return override;
	}
	return extensionDescription(e, locale);
}

/**
 * 插件配置表单 + 资源卡 + fail-soft 丢弃提示（详情弹层内复用,
 * 单一权威）。表单是受控渲染 + 写入链路:初始值 = 清单默认值 ← 存储值
 * (daemon 已按字段钳制下发到 configValues);每次变更先乐观更新本地,
 * 再经 extensions.setConfig 落盘——失败回滚该键并显示错误,成功按字段的
 * restart 声明提示生效时机。
 */
export function PluginManifestSections({ item, rpc }: { item: ExtensionItem; rpc: RpcClient | null }): ReactNode {
	const [values, setValues] = useState<Record<string, unknown>>(() =>
		item.config ? coerceConfigValues(item.config, item.configValues) : {},
	);
	const [notice, setNotice] = useState<{ kind: "saved" | "error"; text: string } | null>(null);
	const resources = item.resources;
	const supportsExternalAgentProbe = externalAgentBinary(item.name) !== undefined;
	const supportsAndroidProbe =
		item.name === "musepi-android-emulator" || item.id === "plugin-module:musepi-android-emulator";
	const supportsProbe = supportsExternalAgentProbe || supportsAndroidProbe;
	const probeExecutable = useCallback(
		async (executable: string, key?: string): Promise<ExternalExecutableProbeResult> => {
			if (!rpc) throw new Error("Daemon unavailable");
			return (await rpc.request("ext.call", {
				extensionId: item.path,
				method: "probeExecutable",
				params: supportsAndroidProbe && key ? { executable, key } : { executable },
			})) as ExternalExecutableProbeResult;
		},
		[rpc, item.path, supportsAndroidProbe],
	);

	const handleChange = (key: string, value: unknown): void => {
		const desc = item.config?.find(f => f.key === key);
		const previous = values[key];
		setValues(prev => ({ ...prev, [key]: value }));
		setNotice(null);
		if (!rpc || !desc) return;
		void rpc
			.request("extensions.setConfig", { id: item.id, key, value })
			.then(() => {
				const hint =
					desc.restart && desc.restart !== "none"
						? ` · ${desc.restart === "session" ? t("tools.extRestartSession") : t("tools.extRestartDaemon")}`
						: "";
				setNotice({ kind: "saved", text: `${t("tools.extConfigSaved")}${hint}` });
			})
			.catch((err: unknown) => {
				setValues(prev => ({ ...prev, [key]: previous }));
				setNotice({ kind: "error", text: `${t("tools.extConfigSaveFailed")}: ${String(err)}` });
			});
	};

	return (
		<>
			{item.configErrors && item.configErrors.length > 0 && (
				<div className="gui-ext-detail-loaderror">
					<Icon name="alert" className="h-3.5 w-3.5 shrink-0" />
					<span className="min-w-0 truncate">
						{t("tools.extConfigErrors", { count: item.configErrors.length })}
					</span>
				</div>
			)}
			{item.config && item.config.length > 0 && (
				<div className="gui-ext-detail-section">
					<div className="gui-ext-detail-label">{t("tools.extPluginConfig")}</div>
					<div className="gui-plugin-config-desc">{t("tools.extPluginConfigDesc")}</div>
					<ConfigFormRenderer
						fields={item.config}
						values={values}
						onChange={handleChange}
						disabled={!rpc}
						onProbeExecutable={rpc && supportsProbe ? probeExecutable : undefined}
						validateEnvironment={supportsExternalAgentProbe}
					/>
					{notice && (
						<div
							className={`gui-plugin-config-notice${notice.kind === "error" ? " gui-plugin-config-notice--error" : ""}`}
						>
							{notice.text}
						</div>
					)}
				</div>
			)}
			{resources && (
				<div className="gui-ext-detail-section">
					<div className="gui-ext-detail-label">{t("tools.extPluginResources")}</div>
					<div className="gui-plugin-resources">
						{resources.disk && (
							<div className="gui-plugin-resource-row">
								<span className="gui-plugin-resource-key">{t("tools.extResourcesDisk")}</span>
								<span className="gui-plugin-resource-value">{resources.disk}</span>
							</div>
						)}
						{resources.memory && (
							<div className="gui-plugin-resource-row">
								<span className="gui-plugin-resource-key">{t("tools.extResourcesMemory")}</span>
								<span className="gui-plugin-resource-value">{resources.memory}</span>
							</div>
						)}
						{typeof resources.setupMinutes === "number" && (
							<div className="gui-plugin-resource-row">
								<span className="gui-plugin-resource-key">{t("tools.extResourcesSetup")}</span>
								<span className="gui-plugin-resource-value">{resources.setupMinutes}</span>
							</div>
						)}
						{resources.models && resources.models.length > 0 && (
							<div className="gui-plugin-resource-row">
								<span className="gui-plugin-resource-key">{t("tools.extResourcesModels")}</span>
								<span className="gui-plugin-resource-value">
									{resources.models.map(m => (m.size ? `${m.name} · ${m.size}` : m.name)).join(", ")}
								</span>
							</div>
						)}
					</div>
				</div>
			)}
		</>
	);
}

/** Shared horizontal geometry for package and module cards. Only the content
 * and actions vary; click and keyboard behavior stay identical in every view. */
function findPluginCard(
	attr: "data-plugin-card-id" | "data-plugin-package-name",
	value: string | null | undefined,
): HTMLElement | null {
	if (!value || typeof document === "undefined") return null;
	for (const el of document.querySelectorAll<HTMLElement>(`[${attr}]`)) {
		if (el.getAttribute(attr) === value) return el;
	}
	return null;
}

function PluginHorizontalCard({
	cardAttr,
	cardId,
	name,
	description,
	icon,
	tags,
	actions,
	onOpen,
}: {
	cardAttr?: "data-plugin-card-id" | "data-plugin-package-name";
	cardId?: string;
	name: string;
	description?: string | null;
	icon: ReactNode;
	tags?: ReactNode;
	actions?: ReactNode;
	onOpen(): void;
}): ReactNode {
	return (
		<Card
			variant="interactive"
			padding="sm"
			className="gui-plugin-card"
			{...(cardAttr && cardId ? { [cardAttr]: cardId } : {})}
			role="button"
			tabIndex={0}
			aria-label={`${t("tools.extOpenPluginDetails")} · ${name}`}
			onClick={onOpen}
			onKeyDown={event => {
				if (event.target !== event.currentTarget) return;
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					onOpen();
				}
			}}
		>
			<div className="gui-plugin-card-icon">{icon}</div>
			<div className="gui-plugin-card-content">
				<div className="gui-plugin-card-name" title={name}>
					{name}
				</div>
				<div className="gui-plugin-card-desc">{description}</div>
				<div className="gui-plugin-card-foot">{tags}</div>
			</div>
			<div className="gui-plugin-card-actions">
				{actions}
				<Icon name="arrow-right-s" className="h-3.5 w-3.5 shrink-0 opacity-40" />
			</div>
		</Card>
	);
}

interface ModuleCardProps {
	e: ExtensionItem;
	rpc: RpcClient | null;
	busy: boolean;
	mcpError?: boolean;
	onOpen(item: ExtensionItem): void;
	onToggle(item: ExtensionItem): void;
	/** 设置里的完整库存：带上技术身份（id、只读/预设专用、配置/组件数）。
	 *  能力中心只留用户能判断的状态与版本。 */
	detail?: boolean;
	/** 只读库存面（设置）：启用状态是能力中心的管理动作，这里不给开关。 */
	readOnly?: boolean;
}

function PluginCardOverflowMenu({
	idToCopy,
	folderPath,
	onOpen,
	onCheckUpdates,
	onUninstall,
}: {
	idToCopy: string;
	folderPath?: string;
	onOpen(): void;
	onCheckUpdates?: () => void;
	onUninstall?: () => void;
}): ReactNode {
	const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
	const items: ContextMenuItem[] = [
		{
			label: t("marketplace.pluginViewDetails"),
			icon: "eye",
			onSelect: onOpen,
		},
		...(folderPath
			? [
					{
						label: t("marketplace.pluginRevealInFolder"),
						icon: "folder" as const,
						onSelect: () => {
							void openPathInFileManager(folderPath);
						},
					},
				]
			: []),
		{
			label: t("marketplace.pluginCopyId"),
			icon: "file-copy",
			onSelect: () => {
				void copyToClipboard(idToCopy).then(ok => {
					if (ok) pushActionToast({ kind: "success", message: t("settings.copied"), dedupeKey: "plugin:id" });
				});
			},
		},
		...(onCheckUpdates
			? [
					{
						label: t("tools.pluginCheckUpdates"),
						icon: "refresh" as const,
						onSelect: onCheckUpdates,
					},
				]
			: []),
		...(onUninstall
			? [
					{
						label: t("tools.uninstall"),
						icon: "delete-bin" as const,
						danger: true,
						onSelect: onUninstall,
					},
				]
			: []),
	];
	return (
		<>
			<button
				type="button"
				className="gui-plugin-inline-icon-btn"
				title={t("marketplace.pluginMoreActions")}
				aria-label={t("marketplace.pluginMoreActions")}
				aria-haspopup="menu"
				aria-expanded={menuPos !== null}
				onClick={event => {
					event.stopPropagation();
					const rect = event.currentTarget.getBoundingClientRect();
					setMenuPos({ x: rect.right, y: rect.bottom + 4 });
				}}
			>
				<Icon name="more" className="h-3.5 w-3.5" />
			</button>
			<ContextMenu
				open={menuPos !== null}
				x={menuPos?.x ?? 0}
				y={menuPos?.y ?? 0}
				onClose={() => setMenuPos(null)}
				items={items}
			/>
		</>
	);
}

function removeBlockedLabel(reason?: string): string {
	switch (reason) {
		case "project-scope":
			return t("tools.removeBlockedProjectScope");
		case "missing":
			return t("tools.removeBlockedMissing");
		case "unmanaged-path":
			return t("tools.removeBlockedUnmanagedPath");
		default:
			return t("tools.removeBlockedUnmanagedPath");
	}
}

function ModulePluginCard({
	e,
	rpc,
	busy,
	mcpError = false,
	onOpen,
	onToggle,
	detail = false,
	readOnly = false,
}: ModuleCardProps): ReactNode {
	const name = builtinDisplayName(e);
	const configCount = e.config?.length ?? 0;
	const componentCount = e.components?.length ?? 0;
	const needsSetup = e.state === "active" && !e.loadError && hasMissingRequiredConfig(e);
	// The manifest banner (`musepi.banner`) renders only in the detail
	// dialog (PluginDetailDialog). List rows and inventory cards are
	// icon + name + status only — a banner strip here stretched every
	// list row that carried one (#W189).
	return (
		<PluginHorizontalCard
			cardAttr="data-plugin-card-id"
			cardId={e.id}
			name={name}
			description={builtinDescription(e)}
			icon={
				<PluginIcon
					name={name}
					icon={e.icon ?? kindGlyph(e.kind)}
					size={26}
					status={
						e.loadError || mcpError
							? "error"
							: e.state === "active"
								? "active"
								: e.state === "shadowed"
									? "shadowed"
									: "off"
					}
				/>
			}
			tags={
				<>
					{e.experimental && (
						<span className="gui-ext-item-tag gui-ext-item-tag--experimental">{t("tools.extExperimental")}</span>
					)}
					{mcpError && (
						<span className="gui-ext-item-tag gui-ext-item-tag--err">{t("marketplace.pluginMcpError")}</span>
					)}
					{needsSetup && (
						<span className="gui-ext-item-tag gui-ext-item-tag--warn">{t("marketplace.pluginNeedsSetup")}</span>
					)}
					{detail && e.presetOnly && <span className="gui-ext-item-tag">{t("tools.extPresetOnlyTag")}</span>}
					{detail && e.readonly && <span className="gui-ext-item-tag">{t("tools.extReadonlyTag")}</span>}
					{e.enabledInPresets && e.enabledInPresets.length > 0 && (
						<span className="gui-ext-item-tag gui-ext-item-tag--preset">{t("tools.extPresetTag")}</span>
					)}
					<span className={`gui-ext-item-tag${e.loadError ? " gui-ext-item-tag--err" : ""}`}>
						{pluginStateLabel(e)}
					</span>
					{detail && <span className="gui-ext-item-tag">{e.id}</span>}
					{e.version && <span className="gui-ext-item-tag">{`v${e.version}`}</span>}
					{e.removable === false && e.removeBlockedReason === "unmanaged-path" && (
						<span className="gui-ext-item-tag" title={removeBlockedLabel(e.removeBlockedReason)}>
							{t("tools.removeBlockedLocalLinkTag")}
						</span>
					)}
					{detail && configCount > 0 && (
						<span className="gui-ext-item-tag">{t("tools.extConfigCount", { count: configCount })}</span>
					)}
					{detail && componentCount > 0 && (
						<span className="gui-ext-item-tag">{t("tools.extComponentCount", { count: componentCount })}</span>
					)}
				</>
			}
			actions={
				<>
					{!e.readonly && !readOnly && (
						<Switch
							checked={e.state === "active"}
							ariaLabel={`${e.state === "active" ? t("tools.disableSkill") : t("tools.enableSkill")} ${e.name}`}
							size="sm"
							disabled={!rpc || busy}
							stopPropagation
							onChange={() => onToggle(e)}
						/>
					)}
					<PluginCardOverflowMenu idToCopy={e.id} folderPath={e.path || undefined} onOpen={() => onOpen(e)} />
				</>
			}
			onOpen={() => onOpen(e)}
		/>
	);
}

/** List and grid variants intentionally export the same card implementation,
 *  memoized so typing in search or toggling one plugin skips unchanged siblings. */
export const ModuleRow = memo(function ModuleRow(props: ModuleCardProps): ReactNode {
	return <ModulePluginCard {...props} />;
});

export const ModuleCard = memo(function ModuleCard(props: ModuleCardProps): ReactNode {
	return <ModulePluginCard {...props} />;
});

function PackagePluginCard({
	pkg,
	update,
	mcpError = false,
	uninstallBusy,
	onOpen,
	onToggle,
	onUninstall,
	onCheckUpdates,
	detail = false,
	readOnly = false,
}: {
	pkg: PluginPackageEntry;
	update?: InstalledPluginUpdate;
	mcpError?: boolean;
	uninstallBusy: boolean;
	onOpen(): void;
	onToggle(): void;
	onUninstall(): void;
	onCheckUpdates?: () => void;
	detail?: boolean;
	/** Inventory browsing: no switch/uninstall on the card — management
	 *  actions live in the manage view and the package detail dialog. */
	readOnly?: boolean;
}): ReactNode {
	return (
		<PluginHorizontalCard
			cardAttr="data-plugin-package-name"
			cardId={pkg.name}
			name={pkg.name}
			description={pkg.description}
			icon={
				<PluginIcon
					name={pkg.name}
					icon={pkg.icon}
					size={26}
					status={mcpError ? "error" : pkg.enabled ? "active" : "off"}
				/>
			}
			tags={
				<>
					{pkg.experimental && (
						<span className="gui-ext-item-tag gui-ext-item-tag--experimental">{t("tools.extExperimental")}</span>
					)}
					{mcpError && (
						<span className="gui-ext-item-tag gui-ext-item-tag--err">{t("marketplace.pluginMcpError")}</span>
					)}
					<span className="gui-ext-item-tag">{t("tools.pluginPackageTag")}</span>
					{detail && pkg.readable === false && (
						<span className="gui-ext-item-tag">{t("tools.bundleUnreadable" as Parameters<typeof t>[0])}</span>
					)}
					{detail && <span className="gui-ext-item-tag">{sourceLevelLabel("omp-plugins", pkg.scope)}</span>}
					<span className="gui-ext-item-tag">{`v${pkg.version}`}</span>
					{update?.pinned && <span className="gui-ext-item-tag">{t("tools.pluginUpdatePinned")}</span>}
					{update?.updateAvailable && (
						<span className="gui-ext-item-tag gui-ext-item-tag--gui">
							{t("tools.pluginUpdateAvailable", formatUpdateRange(update))}
						</span>
					)}
				</>
			}
			actions={
				readOnly ? (
					<PluginCardOverflowMenu idToCopy={pkg.name} folderPath={pkg.path || undefined} onOpen={onOpen} />
				) : (
					<>
						{pkg.removable !== false ? (
							<button
								type="button"
								className="gui-icon-btn"
								disabled={uninstallBusy}
								title={t("tools.uninstall")}
								aria-label={`${t("tools.uninstall")} ${pkg.name}`}
								onClick={event => {
									event.stopPropagation();
									onUninstall();
								}}
							>
								<Icon name="delete-bin" className="h-3.5 w-3.5" />
							</button>
						) : (
							<span
								className="gui-ext-item-tag"
								title={removeBlockedLabel(pkg.removeBlockedReason)}
								aria-label={removeBlockedLabel(pkg.removeBlockedReason)}
							>
								{pkg.removeBlockedReason === "project-scope"
									? t("tools.skillFilterProject")
									: t("tools.removeBlockedLocalLinkTag")}
							</span>
						)}
						<Switch
							checked={pkg.enabled}
							ariaLabel={`${t("tools.pluginEnable")} ${pkg.name}`}
							size="sm"
							stopPropagation
							onChange={() => onToggle()}
						/>
						<PluginCardOverflowMenu
							idToCopy={pkg.name}
							folderPath={pkg.path || undefined}
							onOpen={onOpen}
							onCheckUpdates={onCheckUpdates}
							onUninstall={pkg.removable !== false ? onUninstall : undefined}
						/>
					</>
				)
			}
			onOpen={onOpen}
		/>
	);
}

/** Search matching: a case-insensitive substring over any one text field counts. */
function matchesQuery(texts: (string | null | undefined)[], q: string): boolean {
	return q.length === 0 || texts.some(v => v?.toLocaleLowerCase().includes(q));
}

export function UnifiedPluginsView({
	rpc,
	plugins,
	pluginsError,
	onTogglePackage,
	onOpenMarketplace,
	onError,
	onApplyPrompt,
	onPackagesRefreshed,
	onCountChange,
	onInventoryCountChange,
	searchQuery,
	onSearchQueryChange,
	variant = "list",
}: {
	rpc: RpcClient | null;
	plugins: PluginPackageEntry[];
	pluginsError: string | null;
	onTogglePackage(p: PluginPackageEntry): void;
	onOpenMarketplace(): void;
	/** 模块开关/组件开关的错误出口（父级顶栏 error 横幅）。 */
	onError(message: string | null): void;
	onApplyPrompt?: (text: string) => void;
	/** 父级持有插件包清单；spec 安装完成后由本视图回读并交给它替换。 */
	onPackagesRefreshed?(packages: PluginPackageEntry[]): void;
	/** 本面板可管理条目的总数（官方 manage 层 + 插件包 + 未归属模块），
	 *  供二级左栏徽标使用；搜索过滤不影响它。 */
	onCountChange?(count: number): void;
	/** 库存模式的条目总数（完整库存口径），供页签计数显示；与管理面计数
	 *  并列时用户能直接看出管理面是库存的子集（#W189）。 */
	onInventoryCountChange?(count: number): void;
	/** Optional controlled search query so parent pages can share one search
	 *  bar across UnifiedPluginsView and sibling embedded sections. */
	searchQuery?: string;
	onSearchQueryChange?(value: string): void;
	/** list = 能力中心管理模式：只列真实插件模块（内置几个 + 用户
	 *  安装/自建）与插件包；cards = 能力中心全部库存模式：完整库存（含内置
	 *  插件单元），只读。 */
	variant?: "list" | "cards";
}): ReactNode {
	const data = useExtensionRegistry(rpc);
	// 防双击：一次只允许一个模块开关在途。插件包开关由父级 own。
	const [busyId, setBusyId] = useState<string | null>(null);
	// Search matches name, display name, id and description, case-insensitively.
	const [localQuery, setLocalQuery] = useState("");
	const query = searchQuery ?? localQuery;
	const setQuery = onSearchQueryChange ?? setLocalQuery;
	// 详情弹层：行点击打开，同一时刻至多一个。
	const [detailId, setDetailId] = useState<string | null>(null);
	const moduleOriginRef = useRef<HTMLElement | null>(null);
	const packageOriginRef = useRef<HTMLElement | null>(null);
	// spec 安装弹层：marketplace 只覆盖已收录的包,自建/未发布的插件走这条。
	const [installOpen, setInstallOpen] = useState(false);
	// 「添加插件」菜单锚点（市场 / 本机 spec 两条入口）。
	const [addMenuPos, setAddMenuPos] = useState<{ x: number; y: number } | null>(null);
	const addMenuItems: ContextMenuItem[] = [
		{
			label: t("tools.extAddFromMarket"),
			description: t("tools.extAddFromMarketHint"),
			icon: "plug-2",
			onSelect: onOpenMarketplace,
		},
		{
			label: t("tools.extAddFromSpec"),
			description: t("tools.extAddFromSpecHint"),
			icon: "download",
			onSelect: () => setInstallOpen(true),
		},
		{
			label: t("tools.extCreateWithAgent"),
			description: t("tools.extCreateWithAgentHint"),
			icon: "ai-agent",
			onSelect: () => window.dispatchEvent(new CustomEvent("musepi-create-plugin")),
		},
	];
	// 卸载在途标记（卡片直卸 + 详情弹层卸载共用,一次一个）。
	const [uninstallBusy, setUninstallBusy] = useState(false);
	const [updatesByName, setUpdatesByName] = useState<ReadonlyMap<string, InstalledPluginUpdate>>(() => new Map());
	const [checkingUpdates, setCheckingUpdates] = useState(false);
	const [updatesNote, setUpdatesNote] = useState<string | null>(null);
	const [upgradingName, setUpgradingName] = useState<string | null>(null);
	const { confirm } = useConfirm();
	const applyUpdatesList = useCallback((updates: readonly InstalledPluginUpdate[]): void => {
		setUpdatesByName(new Map(updates.map(item => [item.name, item])));
	}, []);
	/**
	 * Re-read the installed packages after a spec install or uninstall.
	 *
	 * The install ran on the daemon and the list this view renders came from the
	 * parent, so a completed install would otherwise leave the new package
	 * invisible until the settings panel was reopened. The daemon broadcasts
	 * `plugins.install.state`; this reads the authoritative list rather than
	 * patching the parent's copy from the install's own view of the result.
	 */
	const refreshPackages = useCallback((): void => {
		if (!rpc) return;
		window.dispatchEvent(new Event("musepi-plugins-changed"));
		void readPluginPackages(rpc)
			.then(packages => onPackagesRefreshed?.(packages))
			.catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)));
	}, [rpc, onError, onPackagesRefreshed]);

	const runCheckUpdates = useCallback((): void => {
		if (!rpc || checkingUpdates) return;
		setCheckingUpdates(true);
		setUpdatesNote(null);
		void checkPluginUpdates(rpc)
			.then(res => {
				applyUpdatesList(res.updates);
				onError(null);
				if (!res.updates.some(item => item.updateAvailable)) {
					setUpdatesNote(t("tools.pluginUpToDate"));
				}
			})
			.catch((err: unknown) => onError(err instanceof Error ? err.message : String(err)))
			.finally(() => setCheckingUpdates(false));
	}, [rpc, checkingUpdates, applyUpdatesList, onError]);

	const runUpgradePackage = useCallback(
		(p: PluginPackageEntry): void => {
			if (!rpc || upgradingName !== null) return;
			const pending = updatesByName.get(p.name);
			setUpgradingName(p.name);
			void upgradePlugin(rpc, p.name, pending?.source === "npm" ? pending.latestVersion : undefined)
				.then(res => {
					applyUpdatesList(res.updates);
					setUpdatesNote(null);
					onError(null);
					refreshPackages();
				})
				.catch((err: unknown) => onError(err instanceof Error ? err.message : String(err)))
				.finally(() => setUpgradingName(null));
		},
		[rpc, upgradingName, updatesByName, applyUpdatesList, onError, refreshPackages],
	);

	/** Uninstall one package (plugins.uninstall) and refresh the list. */
	const uninstallPackage = useCallback(
		async (p: PluginPackageEntry): Promise<void> => {
			if (!rpc) return;
			setUninstallBusy(true);
			try {
				// The row's origin decides which registry has to forget the package:
				// a marketplace install, a profile bundle, or an ordinary npm/link
				// package. The Host dispatches on these facts; the GUI never guesses.
				await rpc.request("plugins.uninstall", {
					name: p.name,
					...(p.marketplace ? { marketplace: p.marketplace } : {}),
					...(p.management ? { management: p.management } : {}),
					scope: p.scope,
				});
				setPackageDetail(current => (current?.name === p.name ? null : current));
				setUpdatesByName(current => {
					if (!current.has(p.name)) return current;
					const next = new Map(current);
					next.delete(p.name);
					return next;
				});
				onError(null);
				refreshPackages();
			} catch (err) {
				onError(err instanceof Error ? err.message : String(err));
			} finally {
				setUninstallBusy(false);
			}
		},
		[rpc, onError, refreshPackages],
	);

	/** 卸载是删除性的：先确认再执行。 */
	const uninstallWithConfirm = useCallback(
		(p: PluginPackageEntry): void => {
			void confirm(t("tools.pluginUninstallConfirm", { name: p.name }), t("tools.uninstall"), {
				destructive: true,
			}).then(ok => {
				if (ok) void uninstallPackage(p);
			});
		},
		[confirm, uninstallPackage],
	);
	/**
	 * Re-read the installed packages after a spec install.
	 *
	 * The install ran on the daemon and the list this view renders came from the
	 * parent, so a completed install would otherwise leave the new package
	 * invisible until the settings panel was reopened. The daemon broadcasts
	 * `plugins.install.state`; this reads the authoritative list rather than
	 * patching the parent's copy from the install's own view of the result.
	 */
	// 模块 lane：真实插件模块 + 内置插件单元（isPluginLaneEntry 单一权威，
	// 与 ExtensionsCenter tab 计数同口径）。其余 kind（skill/tool/mcp/…）
	// 在能力清单 tab 有完整 provider→kind→item 树，这里不重复。
	const modules = useMemo(() => (data?.extensions ?? []).filter(isPluginLaneEntry), [data]);
	const hasAnyDeclaredMcp = useMemo(
		() =>
			plugins.some(p => (p.declared?.items.mcpServers.length ?? 0) > 0) ||
			modules.some(e => (e.declared?.items.mcpServers.length ?? 0) > 0),
		[plugins, modules],
	);
	const { servers: liveMcpServers } = usePluginMcpStatus(rpc, hasAnyDeclaredMcp);
	const mcpErrorByModuleId = useMemo(() => {
		const out = new Set<string>();
		if (!liveMcpServers || liveMcpServers.length === 0) return out;
		for (const e of modules) {
			if ((e.declared?.items.mcpServers.length ?? 0) === 0 && (e.declared?.mcpDetails?.length ?? 0) === 0) {
				continue;
			}
			if (
				matchPluginMcpServers(
					e.declared?.items.mcpServers,
					e.declared?.mcpDetails,
					liveMcpServers,
					e.state === "active" && !e.loadError,
				).hasError
			) {
				out.add(e.id);
			}
		}
		return out;
	}, [modules, liveMcpServers]);
	const mcpErrorByPackageName = useMemo(() => {
		const out = new Set<string>();
		if (!liveMcpServers || liveMcpServers.length === 0) return out;
		for (const p of plugins) {
			if ((p.declared?.items.mcpServers.length ?? 0) === 0 && (p.declared?.mcpDetails?.length ?? 0) === 0) {
				continue;
			}
			if (
				matchPluginMcpServers(p.declared?.items.mcpServers, p.declared?.mcpDetails, liveMcpServers, p.enabled)
					.hasError
			) {
				out.add(p.name);
			}
		}
		return out;
	}, [plugins, liveMcpServers]);
	const moduleHasMcpError = (e: ExtensionItem): boolean => mcpErrorByModuleId.has(e.id);
	const packageHasMcpError = (p: PluginPackageEntry): boolean => mcpErrorByPackageName.has(p.name);
	// 分组：官方 = 内置插件单元；已安装 = 插件包 + 用户级模块。
	const normalizedQuery = query.trim().toLocaleLowerCase();
	// 两个模式的官方清单不同层：list（manage）只收可启停/可配置项，
	// cards（全部库存）是完整库存（含只读单元与预设专用 persona）。
	const officialPool = useMemo(() => officialPluginsFor(variant, modules), [modules, variant]);
	const official = useMemo(
		() =>
			officialPool.filter(e =>
				matchesQuery([e.name, e.displayName, e.id, e.description, builtinDescription(e)], normalizedQuery),
			),
		[officialPool, normalizedQuery],
	);
	const heldBack = useMemo(
		() =>
			heldBackPluginsFor(modules).filter(e =>
				matchesQuery([e.name, e.displayName, e.id, e.description, builtinDescription(e)], normalizedQuery),
			),
		[modules, normalizedQuery],
	);
	const installedModules = useMemo(
		() =>
			modules.filter(
				e =>
					!e.builtin &&
					matchesQuery([e.name, e.displayName, e.id, e.description, builtinDescription(e)], normalizedQuery),
			),
		[modules, normalizedQuery],
	);
	const filteredPackages = useMemo(
		() => plugins.filter(p => matchesQuery([p.name, p.description, p.path], normalizedQuery)),
		[plugins, normalizedQuery],
	);
	// Sidebar badge & tab counts: always compute both pools regardless of the
	// active variant so switching straight into either tab never shows `0` on
	// its sibling pill. Search filtering must not move either count.
	const managePluginCount = useMemo(() => manageablePluginCount(modules, plugins, "list"), [modules, plugins]);
	const inventoryPluginCount = useMemo(() => manageablePluginCount(modules, plugins, "cards"), [modules, plugins]);
	// Track B rows are not plugins; say where their removal still lives instead
	// of silently dropping them from this list.
	const legacyExtensionCount = useMemo(
		() => (data?.extensions ?? []).filter(e => e.kind === "extension-module" && e.removable === true).length,
		[data],
	);
	useEffect(() => {
		onCountChange?.(managePluginCount);
	}, [onCountChange, managePluginCount]);
	useEffect(() => {
		onInventoryCountChange?.(inventoryPluginCount);
	}, [inventoryPluginCount, onInventoryCountChange]);
	const detailItem = detailId ? (modules.find(e => e.id === detailId) ?? null) : null;

	// Deep-link focus (`app://plugin/<id>`): open the matching plugin detail dialog once loaded.
	const pendingFocusPluginRef = useRef<string | null>(null);
	useEffect(() => {
		const matchPlugin = (target: string): ExtensionItem | undefined =>
			modules.find(e => e.id === target || e.name === target || e.packageName === target);
		const onFocus = (event: Event): void => {
			const detail = (event as CustomEvent<{ kind?: string; id?: string }>).detail;
			if (detail?.kind !== "plugin" || !detail.id) return;
			const found = matchPlugin(detail.id);
			if (found) {
				setDetailId(found.id);
				pendingFocusPluginRef.current = null;
			} else {
				pendingFocusPluginRef.current = detail.id;
			}
		};
		window.addEventListener("musepi-focus-extension", onFocus);
		return () => window.removeEventListener("musepi-focus-extension", onFocus);
	}, [modules]);
	useEffect(() => {
		const pending = pendingFocusPluginRef.current;
		if (!pending) return;
		const found = modules.find(e => e.id === pending || e.name === pending || e.packageName === pending);
		if (found) {
			setDetailId(found.id);
			pendingFocusPluginRef.current = null;
		}
	}, [modules]);

	// dsh inventory planes: a preset's flattened composition is the session
	// plane; builtin entries outside that composition are global. The switcher
	// selects one preset (default first), and the capability-center list uses the
	// default preset so both surfaces classify the same way.
	const presets = data?.presets ?? [];
	const [chosenPresetId, setChosenPresetId] = useState<string | null>(null);
	const defaultPreset = presets.find(preset => preset.isDefault) ?? presets[0];
	const selectedPreset = presets.find(preset => preset.id === chosenPresetId) ?? defaultPreset;
	const sessionPreset = selectedPreset;
	const sessionNames = useMemo(() => new Set((sessionPreset?.rows ?? []).map(row => row.name)), [sessionPreset]);
	// 库存面（设置）的分组：会话插件按预设组合，其余是全局插件。
	const sessionPlugins = useMemo(() => official.filter(e => sessionNames.has(e.name)), [official, sessionNames]);
	const globalPlugins = useMemo(() => official.filter(e => !sessionNames.has(e.name)), [official, sessionNames]);
	// 一个插件包 + 它目录下的 Track A 模块是同一个插件的两条链路 —— 包是列表的
	// 唯一条目，模块收进包详情弹层的「包含的组件」。模块路径在包目录下即归
	// 该包（module path = <pkg>/index.ts）。未归属任何已安装包的插件模块
	// 保留自己的行（裸加载的 plugin 不经 node_modules）。
	const packagePaths = useMemo(() => filteredPackages.map(p => p.path).filter(Boolean), [filteredPackages]);
	const packagedModules = useMemo(
		() =>
			packagePaths.length === 0
				? []
				: installedModules.filter(e => packagePaths.some(pkgPath => isPathInside(e.path, pkgPath))),
		[installedModules, packagePaths],
	);
	const standaloneModules = useMemo(() => {
		const packaged = new Set(packagedModules.map(e => e.id));
		return installedModules.filter(e => !packaged.has(e.id));
	}, [installedModules, packagedModules]);
	// 管理面的三段（dsh 插件页同口径）：只有声明配置项的插件进「配置」组，
	// 实验性插件单独成组带开关，其余内置包与已安装包同列「已安装」。
	const grouped = useMemo(() => {
		const buckets: Record<PluginGroup, ExtensionItem[]> = {
			settings: [],
			experimental: [],
			official: [],
			installed: [],
		};
		for (const e of official) buckets[pluginGroupOf(e)].push(e);
		return buckets;
	}, [official]);
	// Overview stats double as scope filters; clicking the active card clears it.
	const [scope, setScope] = useState<"session" | "global" | "experimental" | "installed" | null>(null);
	const overviewStats: Array<{
		id: NonNullable<typeof scope>;
		label: string;
		value: number;
		sub?: string;
	}> = [
		{
			id: "session",
			label: t("tools.extPluginsSession"),
			value: sessionPlugins.length,
			sub:
				selectedPreset === undefined
					? t("tools.extPluginsSessionHint")
					: sessionPlugins.length === 0
						? t("tools.extPluginsSessionUndeclared", { preset: selectedPreset.label })
						: selectedPreset.label,
		},
		{
			id: "global",
			label: t("tools.extPluginsGlobal"),
			value: globalPlugins.length,
			sub: t("tools.extPluginsGlobalHint"),
		},
		{
			id: "experimental",
			label: t("tools.extPluginsExperimental"),
			value: grouped.experimental.length,
		},
		{
			id: "installed",
			label: t("tools.extPluginsInstalled"),
			value: filteredPackages.length + standaloneModules.length,
		},
	];
	const scopedOfficial = useMemo(() => {
		if (scope === "installed") return [];
		if (scope === null) return official;
		return official.filter(e => {
			if (scope === "session") return sessionNames.has(e.name);
			if (scope === "global") return !sessionNames.has(e.name);
			if (scope === "experimental") return e.experimental === true;
			return false;
		});
	}, [scope, official, sessionNames]);
	const scopedSession = useMemo(
		() => scopedOfficial.filter(e => sessionNames.has(e.name)),
		[scopedOfficial, sessionNames],
	);
	const scopedGlobal = useMemo(
		() => scopedOfficial.filter(e => !sessionNames.has(e.name)),
		[scopedOfficial, sessionNames],
	);
	const showInstalled = scope === null || scope === "installed";

	// 当前详情弹层打开的包 + 归属它的模块与设置组件。
	const [packageDetail, setPackageDetail] = useState<PluginPackageEntry | null>(null);
	const openModuleDetail = useCallback((item: ExtensionItem): void => {
		const origin = findPluginCard("data-plugin-card-id", item.id);
		moduleOriginRef.current = origin;
		morphSurfaceFrom(origin, "plugin-detail", () => setDetailId(item.id));
	}, []);
	const closeModuleDetail = useCallback((): void => {
		const origin = moduleOriginRef.current?.isConnected
			? moduleOriginRef.current
			: findPluginCard("data-plugin-card-id", detailId);
		morphSurfaceBack(document.querySelector(".gui-plugin-dialog--module"), origin, "plugin-detail", () =>
			setDetailId(null),
		);
	}, [detailId]);
	const openPackageDetail = useCallback((pkg: PluginPackageEntry): void => {
		const origin = findPluginCard("data-plugin-package-name", pkg.name);
		packageOriginRef.current = origin;
		morphSurfaceFrom(origin, "plugin-package", () => setPackageDetail(pkg));
	}, []);
	const closePackageDetail = useCallback((): void => {
		const origin = packageOriginRef.current?.isConnected
			? packageOriginRef.current
			: findPluginCard("data-plugin-package-name", packageDetail?.name);
		morphSurfaceBack(document.querySelector(".gui-plugin-dialog--package"), origin, "plugin-package", () =>
			setPackageDetail(null),
		);
	}, [packageDetail?.name]);
	const activePackageDetail = useMemo(
		() => (packageDetail ? (plugins.find(p => p.name === packageDetail.name) ?? packageDetail) : null),
		[packageDetail, plugins],
	);
	const packageModules = useMemo(
		() => (activePackageDetail ? installedModules.filter(e => isPathInside(e.path, activePackageDetail.path)) : []),
		[activePackageDetail, installedModules],
	);
	const packageComponents = useMemo(
		() =>
			activePackageDetail
				? (data?.components ?? []).filter(c => isPathInside(c.extensionId, activePackageDetail.path))
				: [],
		[activePackageDetail, data],
	);

	const officialRowEntries = useMemo(() => {
		const groups = new Map<string, ExtensionItem[]>();
		for (const e of grouped.official) {
			const key = packageKeyOf(e);
			const group = groups.get(key);
			if (group) group.push(e);
			else groups.set(key, [e]);
		}
		const out: Array<
			| { kind: "head"; key: string; label: string; count: number }
			| { kind: "module"; key: string; item: ExtensionItem }
		> = [];
		for (const [key, members] of groups) {
			if (members.length > 1) {
				out.push({
					kind: "head",
					key: `pkg:${key}`,
					label: packageLabelOf(members[0]!),
					count: members.length,
				});
			}
			for (const e of members) {
				out.push({ kind: "module", key: e.id, item: e });
			}
		}
		return out;
	}, [grouped.official]);

	// 同包模块收进一个包头之下（组内仍是逐模块行与开关）；单模块包不加头，
	// 与改版前逐行渲染一致。分组键只来自 daemon 的 packagePath 事实。
	const renderGroupedRows = (items: readonly ExtensionItem[]): ReactNode[] => {
		const groups = new Map<string, ExtensionItem[]>();
		for (const e of items) {
			const key = packageKeyOf(e);
			const group = groups.get(key);
			if (group) group.push(e);
			else groups.set(key, [e]);
		}
		const out: ReactNode[] = [];
		for (const [key, members] of groups) {
			if (members.length > 1) {
				out.push(
					<div className="gui-ext-package-head" key={`pkg:${key}`}>
						<span>{packageLabelOf(members[0]!)}</span>
						<span className="gui-ext-package-count">{members.length}</span>
					</div>,
				);
			}
			for (const e of members) {
				out.push(
					<ModuleRow
						key={e.id}
						e={e}
						rpc={rpc}
						busy={busyId !== null}
						mcpError={moduleHasMcpError(e)}
						onToggle={toggleModule}
						onOpen={openModuleDetail}
					/>,
				);
			}
		}
		return out;
	};

	const busyIdRef = useRef<string | null>(null);
	busyIdRef.current = busyId;
	const toggleModule = useCallback(
		(e: ExtensionItem): void => {
			if (!rpc || busyIdRef.current) return;
			setBusyId(e.id);
			void rpc
				.request("extensions.setEnabled", { id: e.id, enabled: e.state !== "active" })
				.then(() => onError(null))
				.catch((err: unknown) => onError(err instanceof Error ? err.message : String(err)))
				.finally(() => setBusyId(null));
			// daemon 广播 extensions.changed → registry 单例重拉，不本地乐观更新。
		},
		[rpc, onError],
	);

	// 双清空才是真空态：任一链路有货就展示统一清单。能力中心按 manage 层
	// 计数——只有只读库存时不该声称「已加载插件」。
	if (
		plugins.length === 0 &&
		officialPool.length === 0 &&
		heldBack.length === 0 &&
		standaloneModules.length === 0 &&
		!pluginsError
	) {
		return (
			<div className="gui-ext-plugins" data-variant={variant}>
				{/* Empty state with an exit: a bald「未加载插件」read as a
				 * broken page. Both plugin systems now surface here unified —
				 * when even the module lane is empty, say where each comes
				 * from instead of leaving a blank. */}
				<div className="gui-ext-empty-state">
					<Icon name="plug" className="h-5 w-5 opacity-40" />
					<div className="gui-ext-empty-state-title">{t("tools.noPluginsLoaded")}</div>
					<p className="gui-ext-empty-state-desc">{t("tools.pluginsEmptyHint")}</p>
					<p className="gui-ext-empty-state-desc">{t("tools.pluginsEmptyModulesHint")}</p>
					<button type="button" className="gui-btn" onClick={onOpenMarketplace}>
						<Icon name="plug-2" className="h-3.5 w-3.5" />
						{t("tools.goMarketplace")}
					</button>
				</div>
			</div>
		);
	}

	return (
		<div className="gui-ext-plugins" data-variant={variant}>
			{/* 面板顶栏：搜索 + 计数 + 「+ 添加插件」（在 ScrollHeaderHost 内自动提升至遮罩外浮层） */}
			<ScrollFloatingHeader>
				<div className="gui-ext-plugins-toolbar">
					<SearchField
						className="gui-ext-plugins-search"
						value={query}
						onChange={setQuery}
						placeholder={t("tools.extSearchPlugins")}
					/>
					{/* 计数行是管理面口径（grouped 只数 manage 池）；库存模式下概览统计卡
					 * 已经报库存数，同一行再报管理面数只会误导，隐藏。 */}
					{variant === "list" && (
						<span className="gui-ext-plugins-toolbar-count">
							{t("tools.extPluginsConfig")} {grouped.settings.length} · {t("tools.extPluginsExperimental")}{" "}
							{grouped.experimental.length} · {t("tools.extPluginsInstalled")}{" "}
							{grouped.installed.length + filteredPackages.length + standaloneModules.length}
						</span>
					)}
					{plugins.length > 0 && (
						<button
							type="button"
							className="gui-btn gui-btn--sm gui-cap-action"
							disabled={!rpc || checkingUpdates || upgradingName !== null}
							onClick={runCheckUpdates}
						>
							<Icon name="refresh" className={`h-3.5 w-3.5${checkingUpdates ? " gui-spin" : ""}`} />
							{checkingUpdates ? t("tools.pluginCheckingUpdates") : t("tools.pluginCheckUpdates")}
						</button>
					)}
					<button
						type="button"
						className="gui-btn gui-btn--sm gui-cap-action gui-cap-action--primary"
						aria-haspopup="menu"
						aria-expanded={addMenuPos !== null}
						onClick={event => {
							const rect = event.currentTarget.getBoundingClientRect();
							setAddMenuPos({ x: rect.right, y: rect.bottom + 4 });
						}}
					>
						<Icon name="add" className="h-3.5 w-3.5" />
						{t("tools.extAddPlugin")}
					</button>
					<ContextMenu
						open={addMenuPos !== null}
						x={addMenuPos?.x ?? 0}
						y={addMenuPos?.y ?? 0}
						onClose={() => setAddMenuPos(null)}
						items={addMenuItems}
					/>
				</div>
			</ScrollFloatingHeader>
			<div className="gui-ext-plugins-scope">
				{variant === "cards" ? t("tools.pluginsInventoryScopeHint") : t("tools.pluginsListScopeHint")}
			</div>
			{updatesNote && <div className="gui-ext-plugins-scope">{updatesNote}</div>}
			{legacyExtensionCount > 0 && (
				<div className="gui-ext-plugins-scope">
					{t("tools.legacyExtensionsHint", { count: legacyExtensionCount })}
				</div>
			)}
			{pluginsError && <div className="gui-ext-plugins-error">{pluginsError}</div>}
			{normalizedQuery.length > 0 &&
				official.length === 0 &&
				filteredPackages.length === 0 &&
				standaloneModules.length === 0 && <div className="gui-ext-plugins-error">{t("tools.noMatches")}</div>}
			{variant === "cards" ? (
				<div className="gui-ext-list-scroll">
					{/* Overview: four stat cards that double as scope filters. The
					 * preset selector names the session plane, so the concept stays visible
					 * even when a preset declares no rows. */}
					<div className="gui-ext-overview">
						<div className="gui-ext-stat-row">
							{overviewStats.map(stat => (
								<button
									key={stat.id}
									type="button"
									className={`gui-ext-stat-card gui-ext-stat-card--filter${scope === stat.id ? " gui-ext-stat-card--active" : ""}`}
									aria-pressed={scope === stat.id}
									onClick={() => setScope(current => (current === stat.id ? null : stat.id))}
								>
									<span className="gui-ext-stat-label">{stat.label}</span>
									<span className="gui-ext-stat-value">{stat.value}</span>
									{stat.sub !== undefined && <span className="gui-ext-stat-sub">{stat.sub}</span>}
								</button>
							))}
						</div>
						{presets.length > 1 && selectedPreset !== undefined && (
							<div className="gui-ext-preset-row">
								<span className="gui-ext-plugins-scope">{t("tools.extPluginsSessionHint")}</span>
								<GuiSelect
									value={selectedPreset.id}
									onChange={setChosenPresetId}
									ariaLabel={t("tools.extPluginsSession")}
									options={presets.map(preset => ({ value: preset.id, label: preset.label }))}
									className="gui-ext-preset-select"
								/>
							</div>
						)}
					</div>
					{/* 库存面按 dsh 的两个平面分组：预设组成的会话插件在前，
					 * 其余全局插件在后。启用状态归能力中心管，这里不给开关。 */}
					{scopedSession.length > 0 && (
						<div className="gui-ext-group">
							<div className="gui-ext-group-title">
								{t("tools.extPluginsSession")} · {scopedSession.length}
							</div>
							<AdaptiveChunkGrid
								items={scopedSession}
								className="gui-plugin-cards"
								getKey={e => `inventory:${e.id}`}
								renderItem={e => (
									<ModuleCard
										e={e}
										rpc={rpc}
										busy={busyId !== null}
										mcpError={moduleHasMcpError(e)}
										detail
										readOnly
										onOpen={openModuleDetail}
										onToggle={toggleModule}
									/>
								)}
							/>
						</div>
					)}
					{scopedGlobal.length > 0 && (
						<div className="gui-ext-group">
							<div className="gui-ext-group-title">
								{t("tools.extPluginsGlobal")} · {scopedGlobal.length}
							</div>
							<AdaptiveChunkGrid
								items={scopedGlobal}
								className="gui-plugin-cards"
								getKey={e => `inventory:${e.id}`}
								renderItem={e => (
									<ModuleCard
										e={e}
										rpc={rpc}
										busy={busyId !== null}
										mcpError={moduleHasMcpError(e)}
										detail
										readOnly
										onOpen={openModuleDetail}
										onToggle={toggleModule}
									/>
								)}
							/>
						</div>
					)}
					{showInstalled && (filteredPackages.length > 0 || standaloneModules.length > 0) && (
						<div className="gui-ext-group">
							<div className="gui-ext-group-title">
								{t("tools.extPluginsInstalled")} · {filteredPackages.length + standaloneModules.length}
							</div>
							{filteredPackages.length > 0 && (
								<div className="gui-plugin-cards">
									{filteredPackages.map(p => (
										<PackagePluginCard
											key={p.path}
											pkg={p}
											update={updatesByName.get(p.name)}
											mcpError={packageHasMcpError(p)}
											uninstallBusy={uninstallBusy}
											detail
											readOnly
											onOpen={() => openPackageDetail(p)}
											onToggle={() => onTogglePackage(p)}
											onUninstall={() => uninstallWithConfirm(p)}
										/>
									))}
								</div>
							)}
							<div className="gui-plugin-cards">
								{standaloneModules.map(e => (
									<ModuleCard
										key={`inventory:${e.id}`}
										e={e}
										rpc={rpc}
										busy={busyId !== null}
										mcpError={moduleHasMcpError(e)}
										detail
										readOnly
										onOpen={openModuleDetail}
										onToggle={toggleModule}
									/>
								))}
							</div>
						</div>
					)}
				</div>
			) : (
				<div className="gui-ext-list-scroll">
					{/* 管理面（能力中心）：dsh 插件页同口径——有配置项的内置插件、
					 * 实验性插件、其余随应用提供的官方包、最后才是用户装的包。
					 * 官方包绝不进「已安装」，否则用户会以为是自己装的可卸载。
					 * 预设平面的归类在设置里。 */}
					{/* 内置插件配置：声明了配置项的官方插件单独成组，点开即进详情
					 * 配置；与下方官方组互斥（同一模块只出现一次）。管理面全程行式
					 * 渲染，卡片网格只属于库存面。 */}
					{grouped.settings.length > 0 && (
						<div className="gui-ext-group">
							<div className="gui-ext-group-title">
								{t("tools.extPluginsConfig")} · {grouped.settings.length}
							</div>
							<div className="gui-plugin-cards">{renderGroupedRows(grouped.settings)}</div>
						</div>
					)}
					{grouped.experimental.length > 0 && (
						<div className="gui-ext-group">
							<div className="gui-ext-group-title">
								{t("tools.extPluginsExperimental")} · {grouped.experimental.length}
							</div>
							<div className="gui-plugin-cards">{renderGroupedRows(grouped.experimental)}</div>
						</div>
					)}
					{grouped.official.length > 0 && (
						<div className="gui-ext-group">
							<div className="gui-ext-group-title">
								{t("tools.extPluginsBundled")} · {grouped.official.length}
							</div>
							<AdaptiveChunkGrid
								items={officialRowEntries}
								className="gui-plugin-cards"
								getKey={entry => entry.key}
								renderItem={entry =>
									entry.kind === "head" ? (
										<div className="gui-ext-package-head">
											<span>{entry.label}</span>
											<span className="gui-ext-package-count">{entry.count}</span>
										</div>
									) : (
										<ModuleRow
											e={entry.item}
											rpc={rpc}
											busy={busyId !== null}
											mcpError={moduleHasMcpError(entry.item)}
											onToggle={toggleModule}
											onOpen={openModuleDetail}
										/>
									)
								}
							/>
						</div>
					)}
					{heldBack.length > 0 && (
						<div className="gui-ext-group">
							<div className="gui-ext-group-title">
								{t("tools.extPluginsMoreOfficial")} · {heldBack.length}
							</div>
							<div className="gui-ext-plugins-scope">{t("tools.extPluginsMoreOfficialHint")}</div>
							<AdaptiveChunkGrid
								items={heldBack}
								className="gui-plugin-cards"
								getKey={e => e.id}
								renderItem={e => (
									<ModuleRow
										e={e}
										rpc={rpc}
										busy={busyId !== null}
										mcpError={moduleHasMcpError(e)}
										onToggle={toggleModule}
										onOpen={openModuleDetail}
									/>
								)}
							/>
						</div>
					)}
					{(grouped.installed.length > 0 || filteredPackages.length > 0 || standaloneModules.length > 0) && (
						<div className="gui-ext-group">
							<div className="gui-ext-group-title">
								{t("tools.extPluginsInstalled")} ·{" "}
								{grouped.installed.length + filteredPackages.length + standaloneModules.length}
							</div>
							<div className="gui-plugin-cards">
								{filteredPackages.map(p => (
									<PackagePluginCard
										key={p.path}
										pkg={p}
										update={updatesByName.get(p.name)}
										mcpError={packageHasMcpError(p)}
										uninstallBusy={uninstallBusy}
										onOpen={() => openPackageDetail(p)}
										onToggle={() => onTogglePackage(p)}
										onUninstall={() => uninstallWithConfirm(p)}
										onCheckUpdates={rpc && !checkingUpdates ? runCheckUpdates : undefined}
									/>
								))}
								{grouped.installed.map(e => (
									<ModuleRow
										key={e.id}
										e={e}
										rpc={rpc}
										busy={busyId !== null}
										mcpError={moduleHasMcpError(e)}
										onToggle={toggleModule}
										onOpen={openModuleDetail}
									/>
								))}
								{standaloneModules.map(e => (
									<ModuleRow
										key={e.id}
										e={e}
										rpc={rpc}
										busy={busyId !== null}
										mcpError={moduleHasMcpError(e)}
										onToggle={toggleModule}
										onOpen={openModuleDetail}
									/>
								))}
							</div>
						</div>
					)}
				</div>
			)}
			<PluginDetailDialog
				open={detailItem !== null}
				onClose={closeModuleDetail}
				item={detailItem}
				rpc={rpc}
				onError={onError}
				onToggle={toggleModule}
				onApplyPrompt={onApplyPrompt}
				toggleBusy={busyId !== null}
			/>
			<PluginInstallDialog
				rpc={rpc}
				open={installOpen}
				onClose={() => setInstallOpen(false)}
				onInstalled={refreshPackages}
			/>
			<PluginPackageDialog
				open={activePackageDetail !== null}
				onClose={closePackageDetail}
				pkg={activePackageDetail}
				modules={packageModules}
				components={packageComponents}
				busy={busyId !== null}
				uninstalling={uninstallBusy}
				update={activePackageDetail ? updatesByName.get(activePackageDetail.name) : undefined}
				upgrading={activePackageDetail ? upgradingName === activePackageDetail.name : false}
				onUpgrade={runUpgradePackage}
				onUninstall={uninstallPackage}
				onTogglePackage={onTogglePackage}
				onToggleModule={toggleModule}
				onError={onError}
				onApplyPrompt={onApplyPrompt}
				rpc={rpc}
			/>
		</div>
	);
}
