import type { RpcClient } from "@musepi/client-core";
import { type TranslationKey, t, useLocale } from "@musepi/client-core";
import { HeightMorph, Icon, Reveal } from "@musepi/client-ui-primitives";
import { useDeepScrollShadow } from "@musepi/client-ui-primitives/client";
import type { LocalizedPluginText } from "@musepi/pi-wire";
import { ChevronDown as ChevronDownIconData, ChevronRight as ChevronRightIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { dismissActionToastSource, pushActionToast } from "../lib/action-toast";
import { readPluginPackages, setPluginManagementEnabled } from "../lib/plugin-management";
import { useConfirm } from "../lib/prompt-dialog";
import {
	ConfigFormSlotMount,
	type ExtensionItem,
	extensionDescription,
	extensionDisplayName,
	type ProviderInfo,
	SETTINGS_ITEM_SLOT_PREFIX,
	type SlotComponent,
	useExtensionRegistry,
	useUnhostedSlots,
} from "../lib/slot-host";
import { DiagnosticsView } from "./CapabilityCenter";
import { addTextToChat } from "./composer/add-to-chat";
import { MarketplaceView } from "./MarketplaceView";
import {
	canToggleExtension,
	isPluginLaneEntry,
	type PluginPackageEntry as PluginEntry,
	PluginManifestSections,
	pluginStateLabel,
	sourceLevelLabel,
} from "./UnifiedPluginsView";

/**
 * 扩展控制中心 (extension control center) — TUI /extensions parity in the
 * GUI: one unified inventory over all 10 capability kinds
 * (extension-module / skill / rule / tool / mcp / prompt / instruction /
 * context-file / hook / slash-command), three states (active / disabled /
 * shadowed), provider tabs + provider→kind→item tree + detail pane with
 * raw inspector. Data + mutations come from the daemon extensions.* RPCs,
 * which share the TUI's normalization and persistence (disabledExtensions
 * ids, mcp.json denylist for mcp:, disabledProviders).
 *
 * Data source: the shared useExtensionRegistry singleton (slot-host.tsx) —
 * one 10s poll + extensions.changed instant refresh for the whole GUI.
 * Mutations flip the daemon cache and broadcast extensions.changed, which
 * re-pulls this component; no local polling or optimistic shadow state.
 */

function kindLabel(kind: string): string {
	const key = `ext kind ${kind}`;
	const zh = t(key as TranslationKey);
	return zh === key ? kind : zh;
}

/** 一个 provider 节点是否只包含「仅检测到」的条目。
 *
 *  只读盘点类 provider 下的每个条目都属于另一个 harness，宿主无法装载其中任何
 *  一个。此时 provider 开关既不启用也不停用任何插件，只会让人以为能从这里打开
 *  它们。混有可装载条目时不隐藏——那时开关是真语义。 */
function isDiscoveryOnlyNode(node: { kinds: ReadonlyArray<{ items: readonly ExtensionItem[] }> }): boolean {
	const items = node.kinds.flatMap(kind => kind.items);
	return items.length > 0 && items.every(item => item.state === "discovered");
}

/**
 * The message a discovered entry hands to the composer.
 *
 * It states the facts the host already resolved — package name, installed
 * directory, whether it declares a bundle patch and a client half — and asks for
 * a migration assessment. The reader still opens the source itself; what this
 * avoids is the agent globbing a profile directory to rediscover a list the
 * inventory already produced.
 */
function discoveryPrompt(e: ExtensionItem): string {
	const facts = [
		`- Package: ${e.name}`,
		`- Installed at: ${e.path}`,
		e.version === undefined ? undefined : `- Version: ${e.version}`,
		e.description === undefined ? undefined : `- Declares: ${e.description}`,
	]
		.filter(Boolean)
		.join("\n");
	return [
		`Analyze the DeepSeek Harness plugin below for a possible port to MusePi.`,
		"",
		facts,
		"",
		"Read its source at that directory, then tell me:",
		"1. What capability it adds, and which MusePi extension point would carry it (tool, slot, prompt section, host service).",
		"2. What blocks a direct port — host APIs it imports that MusePi does not provide.",
		"3. The smallest working port, and what would stay behind.",
	].join("\n");
}

function stateLabel(e: ExtensionItem): string {
	// 语义单一权威在 UnifiedPluginsView.pluginStateLabel（插件 tab 行内
	// 展开与能力清单 detail pane 必须一致，防 drift）。
	return pluginStateLabel(e);
}

function levelLabel(s: ExtensionItem): string {
	// 单一权威判定在 UnifiedPluginsView.sourceLevelLabel（插件 tab 与
	// 能力清单的来源标签必须一致，防 drift）。builtin 注册表行/标注行
	// （含安装后的 bundled skills）优先显示"内置"——它们的 level 可能是
	// user（用户目录安装副本），但身份是内置部署物。
	if (s.builtin) return t("tools.extBuiltin");
	return sourceLevelLabel(s.source.provider, s.source.level);
}

/** User-owned skills (user-level files) can be deleted — mirrors the
 *  daemon's skills.delete guard (skillDeleteBlockReason). Bundled skills
 *  land in the user dir too, but the builtin registry annotates them
 *  (`builtin: true`), which is the discriminator; auto-learn
 *  (musepi-managed) and extension-declared virtual skills are excluded. */
function isDeletable(e: ExtensionItem): boolean {
	return (
		e.kind === "skill" &&
		!e.builtin &&
		e.source.level === "user" &&
		e.source.provider !== "musepi-managed" &&
		e.source.provider !== "extension"
	);
}

/** Track B legacy extension module: the daemon's `removable` fact is the
 *  single authority (same one `extensions.remove` re-checks). */
function isRemovableModule(e: ExtensionItem): boolean {
	return (e.kind === "plugin-module" || e.kind === "extension-module") && e.removable === true;
}

function isRemovable(e: ExtensionItem): boolean {
	return isDeletable(e) || isRemovableModule(e);
}

function removeLabel(e: ExtensionItem): string {
	return e.kind === "skill" ? t("tools.deleteSkill") : t("tools.extRemoveModule");
}

/** GUI-only capability kinds (visual extensions with no TUI-side effect):
 *  motion packs + the built-in style. Tagged with a badge in the list and
 *  the detail pane so users can tell GUI-surface extensions apart. */
function isGuiKind(e: ExtensionItem): boolean {
	return e.kind === "gui-motion" || e.kind === "style";
}

/**
 * 概览 tab (设计稿 2:1427): stats cards (数字 + 副文案) → needs-attention
 * (load errors + shadowed,每行带描述与动作按钮) → provider health
 * (per-source enable switches + 项数副行) → the capability-center CTA.
 * The CONFIG/diagnosis perspective; discovery & install live in the
 * first-class CapabilityCenterPage this CTA opens.
 */
function OverviewView({
	extensions,
	providers,
	unhosted,
	slots,
	onOpenDiagnostics,
	onOpenCapabilityCenter,
	onToggleProvider,
	onForceEnable,
}: {
	extensions: Array<{
		id: string;
		kind: string;
		name: string;
		displayName?: string;
		displayNameI18n?: LocalizedPluginText;
		loadError?: string | null;
		state: string;
		/** The extension whose same-named row displaced this one, when shadowed. */
		shadowedBy?: string | null;
		source: { provider: string };
	}>;
	providers: Array<{ id: string; displayName: string; enabled: boolean }>;
	unhosted: string[];
	slots: { exact: readonly string[]; prefixes: readonly string[] } | null;
	onOpenDiagnostics(): void;
	onOpenCapabilityCenter(): void;
	onToggleProvider(p: { id: string; displayName: string; enabled: boolean }): void;
	onForceEnable(e: { id: string }): void;
}): ReactNode {
	const locale = useLocale();
	const failed = extensions.filter(e => e.loadError);
	const shadowed = extensions.filter(e => e.state === "shadowed");
	const attention = [...failed, ...shadowed].slice(0, 6);
	const activeCount = extensions.filter(e => e.state === "active" && !e.loadError).length;
	const kindCount = new Set(extensions.map(e => e.kind)).size;
	const totalSlots = (slots?.exact.length ?? 0) + (slots?.prefixes.length ?? 0);
	// 来源健康度 skips the `native` provider: native 是应用自身配置源 +
	// builtin 标注行的集合,provider 级开关不存在(daemon 拒绝禁用
	// native),列表树里它作为只读节点出现(M2.1 起 native 不再是隐藏
	// 特例)。只有真正可开关的来源留在健康度列表。
	const managedProviders = providers.filter(p => p.id !== "native");
	const stats: { label: string; value: number; tone?: "err"; sub?: string }[] = [
		{
			label: t("tools.extStatTotal"),
			value: extensions.length,
			sub: t("tools.extStatTotalSubWithKindsWithSources", { kinds: kindCount, sources: managedProviders.length }),
		},
		{
			label: t("tools.extStatActive"),
			value: activeCount,
			sub: t("tools.extStatActiveSubWithN", { n: extensions.length - activeCount }),
		},
		{
			label: t("tools.extStatFailed"),
			value: failed.length,
			tone: failed.length > 0 ? "err" : undefined,
			sub: failed[0] ? extensionDisplayName(failed[0], locale) : undefined,
		},
		{
			label: t("tools.extStatUnhosted"),
			value: unhosted.length,
			sub: unhosted.length > 0 ? unhosted.join(", ") : t("tools.extStatUnhostedSubWithTotal", { total: totalSlots }),
		},
	];
	const providerCount = (p: { id: string }): number => extensions.filter(e => e.source.provider === p.id).length;
	return (
		<div className="gui-ext-overview">
			<div className="gui-ext-stat-row">
				{stats.map(s => (
					<div key={s.label} className={`gui-ext-stat-card${s.tone === "err" ? " gui-ext-stat-card--err" : ""}`}>
						<span className="gui-ext-stat-label">{s.label}</span>
						<span className="gui-ext-stat-value">{s.value}</span>
						{s.sub && <span className="gui-ext-stat-sub">{s.sub}</span>}
					</div>
				))}
			</div>
			<div className="gui-ext-overview-section">
				<div className="gui-ext-overview-head">
					<span className="gui-ext-overview-section-label">{t("tools.extNeedsAttention")}</span>
					<button type="button" className="gui-btn" onClick={onOpenDiagnostics}>
						{t("tools.extOpenDiagnostics")}
					</button>
				</div>
				{attention.length === 0 ? (
					<div className="gui-ext-empty">{t("tools.extNeedsAttentionEmpty")}</div>
				) : (
					<div className="gui-ext-overview-rows">
						{attention.map(e => (
							<div key={e.id} className="gui-ext-overview-row">
								<span
									className={`gui-ext-dot${e.loadError ? " gui-ext-dot--error" : " gui-ext-dot--shadowed"}`}
								/>
								<span className="gui-ext-overview-row-text">
									<span className="gui-ext-overview-row-title">{extensionDisplayName(e, locale)}</span>
									{/* Why it needs attention, in the row that says it does. A row
									 * that only states "shadowed" leaves the reader to open the
									 * detail pane to learn what shadowed it, which is the one
									 * fact that decides whether forcing it on is safe. */}
									{e.loadError ? (
										<span className="gui-ext-overview-row-sub">{e.loadError}</span>
									) : (
										e.shadowedBy && (
											<span className="gui-ext-overview-row-sub">
												{t("tools.shadowedByWithName", { name: e.shadowedBy })}
											</span>
										)
									)}
									{!e.loadError && !e.shadowedBy && (
										<span className="gui-ext-overview-row-sub">{t("tools.extShadowedNoSource")}</span>
									)}
								</span>
								{e.loadError ? (
									<>
										<span className="gui-ext-item-tag gui-ext-item-tag--err">{t("tools.extLoadFailed")}</span>
										<button type="button" className="gui-ext-overview-row-action" onClick={onOpenDiagnostics}>
											{t("tools.extViewDetails")}
										</button>
									</>
								) : (
									<>
										<span className="gui-ext-item-tag">{t("tools.extShadowed")}</span>
										<button
											type="button"
											className="gui-ext-overview-row-action"
											onClick={() => onForceEnable(e)}
										>
											{t("tools.forceEnable")}
										</button>
									</>
								)}
							</div>
						))}
					</div>
				)}
			</div>
			<div className="gui-ext-overview-section">
				<div className="gui-ext-overview-head">
					<span className="gui-ext-overview-section-label">{t("tools.extProviderHealth")}</span>
				</div>
				<div className="gui-ext-overview-rows">
					{managedProviders.map(p => (
						<div key={p.id} className="gui-ext-overview-row">
							<span className={`gui-ext-dot${p.enabled ? "" : " gui-ext-dot--off"}`} />
							<span className="gui-ext-overview-row-text">
								<span className="gui-ext-overview-row-title">{p.displayName}</span>
								<span className="gui-ext-overview-row-sub">
									{t("tools.extProviderItemsWithN", { n: providerCount(p) })}
								</span>
							</span>
							<button
								type="button"
								role="switch"
								aria-checked={p.enabled}
								aria-label={`${t("tools.extProvider")} ${p.displayName}`}
								className={`gui-toggle gui-toggle--sm${p.enabled ? " gui-toggle--on" : ""}`}
								onClick={() => onToggleProvider(p)}
							>
								{/* The knob IS the dot: an empty self-closing button
								 * rendered a track with no thumb (overview rows). */}
								<span className="gui-toggle-knob" />
							</button>
						</div>
					))}
				</div>
			</div>
			{/* CTA (设计稿 2:1427 底部):配置与诊断看完了 → 去能力中心发现/安装。 */}
			<button type="button" className="gui-ext-overview-cta" onClick={onOpenCapabilityCenter}>
				<Icon name="star" className="h-4 w-4" />
				<span className="min-w-0 flex-1 text-left">
					<span className="block text-[13px] font-medium">{t("tools.capabilityCenter")}</span>
					<span className="block truncate text-[12px] text-[var(--color-text-faint)]">
						{t("tools.extOpenCapabilityHint")}
					</span>
				</span>
				<Icon name="arrow-right-s" className="h-4 w-4 shrink-0 opacity-60" />
			</button>
		</div>
	);
}

export function ExtensionsCenter({
	rpc,
	onApplyPrompt,
}: {
	rpc: RpcClient | null;
	/** 宿主注入的「交给输入框」通道：写入草稿并关闭设置。
	 *  设置页把这段文字送进会话输入框，比在设置遮罩后面找 composer 可靠。 */
	onApplyPrompt?: (text: string) => void;
}): ReactNode {
	const locale = useLocale();
	const data = useExtensionRegistry(rpc);
	const extensions = data?.extensions ?? null;
	const tabs = data?.tabs ?? [];
	const providers = data?.providers ?? [];
	const unhosted = useUnhostedSlots(rpc);
	const [error, setError] = useState<string | null>(null);
	const reportError = useCallback((details: string): void => {
		setError(details);
		pushActionToast({
			kind: "error",
			title: t("tools.operationFailed"),
			message: t("tools.capabilityCenter"),
			details,
			dedupeKey: "extensions-center",
		});
	}, []);
	const clearError = useCallback((): void => {
		setError(null);
		dismissActionToastSource("extensions-center");
	}, []);
	// 设计稿 07 五 tab：概览 / 能力清单 / 插件 / 市场 / 槽位诊断 —— 配置与
	// 诊断视角；发现与安装（消费者视角）在一级「能力中心」（CapabilityCenterPage）。
	const [view, setView] = useState<"overview" | "inventory" | "plugins" | "marketplace" | "diagnostics">("overview");
	// 能力清单内部的 provider 子 tab（ALL + provider tabs，TUI buildProviderTabs 顺序）。
	const [tab, setTab] = useState("all");
	const [query, setQuery] = useState("");
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [detail, setDetail] = useState<{ content: string; filePath: string } | null>(null);
	const [raw, setRaw] = useState<string | null>(null);
	const [rawOpen, setRawOpen] = useState(false);
	const [collapsedKinds, setCollapsedKinds] = useState<Set<string>>(new Set());
	const { confirm } = useConfirm();
	// 插件列表:daemon plugins.list 是会话无关
	// 扩展扫描的独立 TTL 缓存 —— 与 extensions.list 分开拉取。
	const [plugins, setPlugins] = useState<PluginEntry[]>([]);
	const [pluginsError, setPluginsError] = useState<string | null>(null);
	// 横向边缘羽化:顶部/provider 两个 tab 条 + 详情里的横向代码块,
	// 深扫描一棵挂(只在横向溢出时出现左右羽化)。
	const centerRef = useRef<HTMLDivElement | null>(null);
	useDeepScrollShadow(centerRef, ".gui-ext-tabs, .gui-ext-detail-code pre");
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void readPluginPackages(rpc)
			.then(packages => {
				if (!alive) return;
				setPlugins(packages);
			})
			.catch((e: unknown) => alive && setPluginsError(e instanceof Error ? e.message : String(e)));
		return () => {
			alive = false;
		};
	}, [rpc]);
	// 扩展设置卡片:settings.item.<extId> 组件
	// 按扩展分组 —— "served ∩ enabled"(组件 extensionId = 扩展模块路径,
	// 与扩展中心条目的 path 匹配)。
	const extSettingCards = useMemo(() => {
		const enabled = new Set((data?.extensions ?? []).filter(e => e.state === "active").map(e => e.path));
		const nameOf = new Map((data?.extensions ?? []).map(e => [e.path, extensionDisplayName(e, locale)]));
		const byExt = new Map<string, SlotComponent[]>();
		for (const c of data?.components ?? []) {
			// Per-row config cards (`settings.item.<extId>`) live here. The
			// full-page `settings.extensions` panel does NOT: a plugin's own
			// management surface already mounts in its package detail dialog
			// (PluginPackageDialog 插件设置 section) — rendering the page slot
			// again buries a whole account-pool panel under the inventory.
			const isSettingsSurface = c.slot.startsWith(SETTINGS_ITEM_SLOT_PREFIX) && c.slot.split(".").length === 3;
			if (!isSettingsSurface) continue;
			if (!enabled.has(c.extensionId)) continue;
			const list = byExt.get(c.extensionId) ?? [];
			list.push(c);
			byExt.set(c.extensionId, list);
		}
		return [...byExt.entries()]
			.map(([extId, items]) => [extId, items, nameOf.get(extId) ?? extId.split(/[\\/]/).pop() ?? extId] as const)
			.sort((a, b) => a[2].localeCompare(b[2]));
	}, [data, locale]);
	const extSettingsScope = rpc
		? {
				get: (keys: string[]) => rpc.request<Record<string, unknown>>("settings.get", { keys }),
				set: (key: string, value: unknown) => rpc.request("settings.set", { key, value }) as Promise<void>,
			}
		: null;

	const selected = useMemo(() => (extensions ?? []).find(e => e.id === selectedId) ?? null, [extensions, selectedId]);

	// 插件 tab 计数 = 插件包 + 模块 lane（统一清单两条链路；判定单一权威
	// 在 UnifiedPluginsView.isPluginLaneEntry，与本视图过滤同口径）。
	const moduleCount = useMemo(() => (extensions ?? []).filter(isPluginLaneEntry).length, [extensions]);

	// Detail content (lazy): skills → SKILL.md via skills.read; context
	// files → fs.read; other kinds have no content file (inspector only).
	useEffect(() => {
		if (!selected || !rpc) {
			setDetail(null);
			return;
		}
		let alive = true;
		setDetail(null);
		setRaw(null);
		setRawOpen(false);
		if (selected.kind === "skill") {
			void rpc
				.request<{ content: string; filePath: string }>("skills.read", { name: selected.name })
				.then(res => {
					if (!alive) return;
					setDetail(res ? { content: res.content, filePath: res.filePath } : null);
				})
				.catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
		} else if (selected.kind === "context-file") {
			void rpc
				.request<{ content: string | null }>("fs.read", { path: selected.path })
				.then(res => {
					if (!alive) return;
					setDetail(res?.content ? { content: res.content, filePath: selected.path } : null);
				})
				.catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
		}
		return () => {
			alive = false;
		};
	}, [selected, rpc]);

	const loadRaw = (): void => {
		if (!selected || !rpc) return;
		setRawOpen(true);
		if (raw !== null) return;
		void rpc
			.request<{ raw: string }>("extensions.raw", { id: selected.id })
			.then(res => setRaw(res?.raw ?? "{}"))
			.catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
	};

	const toggle = (e: ExtensionItem, next: boolean): void => {
		if (!rpc) return;
		// daemon 广播 extensions.changed → 单例重拉,不本地乐观更新。
		void rpc
			.request("extensions.setEnabled", { id: e.id, enabled: next })
			.then(clearError)
			.catch((err: unknown) => reportError(err instanceof Error ? err.message : String(err)));
	};

	/** omp 生态智能兼容:shadowed 项显式启用/取消(写 forceEnabledExtensions)。
	 *  默认同名冲突低优先级自动让位(shadow);agent/用户分析 shadowedBy 详情后
	 *  可强制启用 —— 下次扫描该项存活、原胜者反向 shadow。 */
	const forceToggle = (e: ExtensionItem, next: boolean): void => {
		if (!rpc) return;
		void rpc
			.request("extensions.setForceEnabled", { id: e.id, enabled: next })
			.then(clearError)
			.catch((err: unknown) => reportError(err instanceof Error ? err.message : String(err)));
	};

	const toggleProvider = (p: ProviderInfo): void => {
		if (!rpc) return;
		void rpc
			.request("extensions.setProviderEnabled", { providerId: p.id, enabled: !p.enabled })
			.then(clearError)
			.catch((err: unknown) => reportError(err instanceof Error ? err.message : String(err)));
	};

	const togglePlugin = (p: PluginEntry): void => {
		if (!rpc) return;
		void setPluginManagementEnabled(rpc, p, !p.enabled)
			.then(res => {
				if (res.ok) {
					setPlugins(prev =>
						prev.map(x => (x.name === p.name ? { ...x, enabled: res.enabled ?? !p.enabled } : x)),
					);
					clearError();
				} else {
					setPlugins(prev => prev.map(x => (x.name === p.name ? { ...x, enabled: false } : x)));
					reportError(`${p.name}: ${res.error ?? "load failed"}`);
				}
			})
			.catch((err: unknown) => reportError(err instanceof Error ? err.message : String(err)));
	};

	const remove = (e: ExtensionItem): void => {
		if (!rpc) return;
		const skill = e.kind === "skill";
		void confirm(
			skill
				? t("tools.deleteSkillConfirmWithName", { name: e.name })
				: t("tools.extRemoveConfirm", { name: extensionDisplayName(e, locale) }),
			skill ? t("settings.delete") : t("tools.extRemoveModule"),
			{ destructive: true },
		).then(ok => {
			if (!ok) return;
			void rpc
				.request(
					skill ? "skills.delete" : "extensions.remove",
					skill ? { name: e.name } : { id: e.id, path: e.path },
				)
				.then(() => {
					if (selectedId === e.id) setSelectedId(null);
					clearError();
				})
				.catch((err: unknown) => reportError(err instanceof Error ? err.message : String(err)));
		});
	};

	// Search filter (name/description/trigger/provider/kind) + tab filter.
	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return (extensions ?? []).filter(e => {
			if (tab !== "all" && e.source.provider !== tab) return false;
			if (!q) return true;
			return [
				e.name,
				extensionDisplayName(e, locale),
				extensionDescription(e, locale) ?? "",
				e.trigger ?? "",
				e.source.providerName,
				e.kind,
			]
				.join(" ")
				.toLowerCase()
				.includes(q);
		});
	}, [extensions, tab, query, locale]);

	// Tree: one node per provider (native included since M2.1 — it renders
	// without a master switch, same as the inventory provider tabs). Empty
	// disabled providers stay hidden — EXCEPT musepi-extensions: the
	// MusePi-native extension provider is a first-class entry the user must
	// always see (management surface even with zero items, "插件化了用户要能
	// 了解"), unlike third-party providers. Builtin registry rows (magic
	// keywords / theme pack / renderer pack) ride the musepi-extensions node
	// with the 内置 badge via levelLabel.
	const tree = useMemo(() => {
		const nodes: {
			provider: ProviderInfo;
			count: number;
			enabled: boolean;
			kinds: { kind: string; count: number; items: ExtensionItem[] }[];
		}[] = [];
		for (const p of providers) {
			const items = filtered.filter(e => e.source.provider === p.id);
			// A provider tab narrows the inventory to that provider, so a node with
			// no matching row is not part of the result — it stayed behind only
			// because it was enabled, which made the selected tab read as "this one
			// floated to the top" rather than as a filter. The `native` node and
			// musepi-extensions are inventory surfaces the user must always be able
			// to reach, so the unfiltered view keeps them.
			const surfacesAll = tab === "all";
			if (items.length === 0 && !(surfacesAll && (p.enabled || p.id === "musepi-extensions"))) continue;
			const kinds = new Map<string, ExtensionItem[]>();
			for (const it of items) {
				const list = kinds.get(it.kind) ?? [];
				list.push(it);
				kinds.set(it.kind, list);
			}
			nodes.push({
				provider: p,
				count: items.length,
				enabled: p.enabled,
				kinds: [...kinds.entries()]
					.map(([kind, list]) => ({ kind, count: list.length, items: list }))
					.sort((a, b) => b.count - a.count),
			});
		}
		// 未注册 provider 的条目(扩展声明的技能 provider "extension" 等):
		// ALL tab 已计数,但 provider 树没有对应节点 —— 补一个合成节点,
		// 否则条目计数与可见列表不一致(数据在,渲染不出来)。
		const knownProviderIds = new Set(providers.map(p => p.id));
		const orphaned = filtered.filter(e => !knownProviderIds.has(e.source.provider));
		if (orphaned.length > 0) {
			const kinds = new Map<string, ExtensionItem[]>();
			for (const it of orphaned) {
				const list = kinds.get(it.kind) ?? [];
				list.push(it);
				kinds.set(it.kind, list);
			}
			nodes.push({
				provider: {
					id: "extension",
					displayName: t("tools.extensionProvider"),
					enabled: true,
				},
				count: orphaned.length,
				enabled: true,
				kinds: [...kinds.entries()]
					.map(([kind, list]) => ({ kind, count: list.length, items: list }))
					.sort((a, b) => b.count - a.count),
			});
		}
		nodes.sort((a, b) => (a.count === 0 ? 1 : 0) - (b.count === 0 ? 1 : 0) || b.count - a.count);
		return { nodes };
	}, [providers, filtered]);

	const toggleKind = (key: string): void => {
		setCollapsedKinds(prev => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
	};

	return (
		<div ref={centerRef} className="gui-ext-center">
			{/* 标题区 (设计稿 2:1427):大标题 + 副标题 + 右上槽位挂载胶囊。 */}
			<div className="gui-ext-head">
				<div className="gui-ext-head-text">
					<div className="gui-ext-head-title">{t("tools.extCenterTitle")}</div>
					<div className="gui-ext-head-sub">{t("tools.extCenterSubtitle")}</div>
				</div>
				{unhosted.length > 0 ? (
					<span className="gui-ext-head-pill gui-ext-head-pill--warn">
						<Icon name="alert" className="h-3 w-3" />
						{t("tools.slotUnhostedWithSlot", { slot: unhosted.join(", ") })}
					</span>
				) : (
					extensions !== null && (
						<span className="gui-ext-head-pill gui-ext-head-pill--ok">
							<Icon name="check" className="h-3 w-3" />
							{t("tools.allSlotsHosted")}
						</span>
					)
				)}
			</div>
			{/* Top tabs (设计稿 07): 概览 / 能力清单 / 插件 / 市场 / 槽位诊断.
			 * Provider tabs live INSIDE the inventory view. */}
			<div className="gui-ext-tabs" role="tablist">
				<button
					type="button"
					role="tab"
					aria-selected={view === "overview"}
					className={`gui-ext-tab${view === "overview" ? " gui-ext-tab--active" : ""}`}
					onClick={() => setView("overview")}
				>
					<Icon name="layout-column" className="h-3.5 w-3.5 shrink-0 opacity-70" />
					{t("tools.extOverview")}
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={view === "inventory"}
					className={`gui-ext-tab${view === "inventory" ? " gui-ext-tab--active" : ""}`}
					onClick={() => setView("inventory")}
				>
					{t("tools.extInventory")}
					<span className="gui-ext-tab-count">{(extensions ?? []).length}</span>
				</button>
				{/* 插件 tab:库存已并入能力中心单一管理面（全部库存模式），这里只留
				 * 深链——第二份库存树与能力中心互斥维护是此前的重复面。 */}
				<button
					type="button"
					role="tab"
					aria-selected={view === "plugins"}
					className={`gui-ext-tab${view === "plugins" ? " gui-ext-tab--active" : ""}`}
					onClick={() => setView("plugins")}
				>
					{t("settings.plugins")}
					<span className="gui-ext-tab-count">{plugins.length + moduleCount}</span>
				</button>
				{/* Marketplace tab:daemon marketplace.list 的远程插件目录
				 * 浏览/一键安装。从 @musepi/client-core 复用 MarketplaceGrid,
				 * MarketplacePanel 留在 peer-client 自己用(SessionClient 绑定,
				 * 这里用 RpcClient 适配)。 */}
				<button
					type="button"
					role="tab"
					aria-selected={view === "marketplace"}
					className={`gui-ext-tab${view === "marketplace" ? " gui-ext-tab--active" : ""}`}
					onClick={() => setView("marketplace")}
				>
					<Icon name="plug-2" className="h-3.5 w-3.5 shrink-0 opacity-70" />
					{t("peer.marketplace")}
				</button>
				{/* 槽位诊断 tab:加载失败 / 遮蔽 / 技能发现警告 / 已关闭来源 ——
				 * 一个回答"为什么没生效"的健康视图。 */}
				<button
					type="button"
					role="tab"
					aria-selected={view === "diagnostics"}
					className={`gui-ext-tab${view === "diagnostics" ? " gui-ext-tab--active" : ""}`}
					onClick={() => setView("diagnostics")}
				>
					<Icon name="pulse" className="h-3.5 w-3.5 shrink-0 opacity-70" />
					{t("tools.extSlotDiagnostics")}
				</button>
			</div>
			{error && <div className="px-1 pb-1 text-[12.5px] text-[var(--color-warning)]">{error}</div>}
			<div className="gui-ext-body">
				{/* 概览:统计卡 + 需要处理 + 来源健康度 + 能力中心 CTA(设计稿 07)。 */}
				{view === "overview" ? (
					<OverviewView
						extensions={extensions ?? []}
						providers={providers}
						unhosted={unhosted}
						onOpenDiagnostics={() => setView("diagnostics")}
						onOpenCapabilityCenter={() => window.dispatchEvent(new CustomEvent("musepi-open-capability"))}
						onToggleProvider={toggleProvider}
						slots={data?.slots ?? null}
						onForceEnable={e => forceToggle(e as ExtensionItem, true)}
					/>
				) : view === "diagnostics" ? (
					<DiagnosticsView rpc={rpc} extensions={extensions} tabs={tabs} />
				) : view === "plugins" ? (
					// 插件库存已并入能力中心单一管理面（全部库存模式）；这里只留深链，
					// 不再渲染第二份 UnifiedPluginsView 库存树。
					<div className="gui-ext-empty-state">
						<Icon name="plug-2" className="h-5 w-5 opacity-40" />
						<div className="gui-ext-empty-state-title">{t("tools.extPluginsMovedTitle")}</div>
						<p className="gui-ext-empty-state-desc">{t("tools.extPluginsMovedDesc")}</p>
						<button
							type="button"
							className="gui-btn"
							onClick={() =>
								window.dispatchEvent(
									new CustomEvent("musepi-open-capability", {
										detail: { tab: "plugins", pluginsMode: "inventory" },
									}),
								)
							}
						>
							<Icon name="plug-2" className="h-3.5 w-3.5" />
							{t("tools.extPluginsOpenCapability")}
						</button>
					</div>
				) : view === "marketplace" ? (
					<MarketplaceView rpc={rpc} />
				) : (
					<div className="gui-ext-inventory">
						{/* Inventory-internal provider tabs (TUI buildProviderTabs
						 * order): ALL + one per provider. Disabled providers render
						 * greyed but stay clickable. */}
						<div className="gui-ext-tabs" role="tablist">
							<button
								type="button"
								role="tab"
								aria-selected={tab === "all"}
								className={`gui-ext-tab${tab === "all" ? " gui-ext-tab--active" : ""}`}
								onClick={() => setTab("all")}
							>
								ALL
								<span className="gui-ext-tab-count">{(extensions ?? []).length}</span>
							</button>
							{tabs
								.filter(t => t.id !== "all")
								.map(tr => (
									<button
										key={tr.id}
										type="button"
										role="tab"
										aria-selected={tab === tr.id}
										className={`gui-ext-tab${tab === tr.id ? " gui-ext-tab--active" : ""}${tr.enabled ? "" : " gui-ext-tab--off"}`}
										onClick={() => setTab(tr.id)}
									>
										{tr.label}
										<span className="gui-ext-tab-count">{tr.count}</span>
									</button>
								))}
						</div>
						<div className="gui-ext-inventory-split">
							{/* Left: search + provider→kind→item tree. */}
							<div className="gui-ext-list">
								<div className="gui-ext-search">
									<Icon name="search" className="h-3.5 w-3.5 shrink-0 opacity-60" />
									<input
										className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none"
										placeholder={t("tools.searchSkills")}
										value={query}
										onChange={e => setQuery(e.target.value)}
									/>
								</div>
								<div className="gui-ext-list-scroll">
									{tree.nodes.map(node => {
										const providerKey = `p:${node.provider.id}`;
										const providerCollapsed = collapsedKinds.has(providerKey);
										return (
											<div key={node.provider.id} className="gui-ext-provider">
												<div
													className="gui-ext-provider-h"
													role="button"
													tabIndex={0}
													onClick={() => toggleKind(providerKey)}
												>
													<MorphIcon
														icon={providerCollapsed ? ChevronRightIconData : ChevronDownIconData}
														size={14}
														spring="snappy"
														reducedMotion="user"
														className="h-3.5 w-3.5 shrink-0 opacity-60"
													/>
													<span className={`gui-ext-dot${node.enabled ? "" : " gui-ext-dot--off"}`} />
													<span className="min-w-0 flex-1 truncate text-[12px] font-medium">
														{node.provider.displayName}
													</span>
													<span className="gui-ext-group-count">({node.count})</span>
													{/* 一个 provider 下的条目全是「仅检测到」时，它不装载任何东西，
													 *  开关会读成「启用这些插件」，因此不渲染。 */}
													{node.provider.id !== "native" && !isDiscoveryOnlyNode(node) && (
														<button
															type="button"
															role="switch"
															aria-checked={node.enabled}
															aria-label={`${t("tools.extProvider")} ${node.provider.displayName}`}
															className={`gui-toggle gui-toggle--sm${node.enabled ? " gui-toggle--on" : ""}`}
															onClick={e => {
																e.stopPropagation();
																toggleProvider(node.provider);
															}}
														>
															<span className="gui-toggle-knob" />
														</button>
													)}
												</div>
												<Reveal open={!providerCollapsed} className="gui-ext-provider-children">
													{node.kinds.map(k => {
														const kindKey = `${node.provider.id}:${k.kind}`;
														const kindCollapsed = collapsedKinds.has(kindKey);
														return (
															<div key={kindKey}>
																<div
																	className="gui-ext-kind-h"
																	role="button"
																	tabIndex={0}
																	onClick={() => toggleKind(kindKey)}
																>
																	<MorphIcon
																		icon={kindCollapsed ? ChevronRightIconData : ChevronDownIconData}
																		size={12}
																		spring="snappy"
																		reducedMotion="user"
																		className="h-3 w-3 shrink-0 opacity-50"
																	/>
																	<span className="min-w-0 flex-1 truncate text-[11.5px]">
																		{kindLabel(k.kind)}
																	</span>
																	<span className="gui-ext-group-count">{k.count}</span>
																</div>
																<Reveal open={!kindCollapsed}>
																	{k.items.map(e => (
																		<div
																			key={e.id}
																			role="button"
																			tabIndex={0}
																			className={`gui-ext-item${selectedId === e.id ? " gui-ext-item--selected" : ""}`}
																			onClick={() => setSelectedId(e.id)}
																			onKeyDown={ev => {
																				if (ev.key === "Enter" || ev.key === " ") {
																					ev.preventDefault();
																					setSelectedId(e.id);
																				}
																			}}
																		>
																			<span
																				className={`gui-ext-dot${e.loadError ? " gui-ext-dot--error" : e.state === "active" ? "" : e.state === "shadowed" ? " gui-ext-dot--shadowed" : " gui-ext-dot--off"}`}
																			/>
																			<span className="min-w-0 flex-1 truncate" title={e.name}>
																				{extensionDisplayName(e, locale)}
																			</span>
																			{e.loadError && (
																				<span className="gui-ext-item-tag gui-ext-item-tag--err">
																					{t("tools.extLoadFailed")}
																				</span>
																			)}
																			{isGuiKind(e) && (
																				<span className="gui-ext-item-tag gui-ext-item-tag--gui">
																					GUI
																				</span>
																			)}
																			<span className="gui-ext-item-tag">{levelLabel(e)}</span>
																			<span className="gui-ext-item-ops">
																				{isRemovable(e) && (
																					<button
																						type="button"
																						className="gui-icon-btn"
																						onClick={ev => {
																							ev.stopPropagation();
																							remove(e);
																						}}
																						title={removeLabel(e)}
																						aria-label={removeLabel(e)}
																					>
																						<Icon name="delete-bin" className="h-3 w-3" />
																					</button>
																				)}
																				{/* 只读内置项与「仅检测到」的外部条目都没有启停语义：
																				 *  开关在这里拨不动任何东西。 */}
																				{canToggleExtension(e) && (
																					<button
																						type="button"
																						role="switch"
																						aria-checked={e.state === "active"}
																						aria-label={
																							e.state === "active"
																								? t("tools.disableSkill")
																								: t("tools.enableSkill")
																						}
																						className={`gui-toggle gui-toggle--sm${e.state === "active" ? " gui-toggle--on" : ""}`}
																						onClick={ev => {
																							ev.stopPropagation();
																							toggle(e, e.state !== "active");
																						}}
																					>
																						<span className="gui-toggle-knob" />
																					</button>
																				)}
																			</span>
																		</div>
																	))}
																</Reveal>
															</div>
														);
													})}
												</Reveal>
											</div>
										);
									})}
									{filtered.length === 0 && <div className="gui-ext-empty">{t("tools.noSkillsFound")}</div>}
								</div>
							</div>
							{/* Right: detail pane (name / type / description / trigger /
							 * source / path / state / instructions / raw inspector). */}
							<div className="gui-ext-detail">
								{selected ? (
									<>
										<div className="gui-ext-detail-name">{extensionDisplayName(selected, locale)}</div>
										<div className="gui-ext-detail-meta">
											{t("tools.extensionType")}: {kindLabel(selected.kind)}
											{isGuiKind(selected) && (
												<span className="gui-ext-item-tag gui-ext-item-tag--gui">GUI</span>
											)}
											{selected.readonly && (
												<span className="gui-ext-item-tag">{t("tools.extReadOnly")}</span>
											)}
										</div>
										{extensionDescription(selected, locale) && (
											<p className="gui-ext-detail-desc">{extensionDescription(selected, locale)}</p>
										)}
										{selected.trigger && (
											<div className="gui-ext-detail-section">
												<div className="gui-ext-detail-label">{t("tools.trigger")}</div>
												<div className="gui-ext-detail-path">{selected.trigger}</div>
											</div>
										)}
										<div className="gui-ext-detail-section">
											<div className="gui-ext-detail-label">{t("tools.source")}</div>
											<div className="gui-ext-detail-value">
												{t("tools.viaWithProviderWithLevel", {
													provider: selected.source.providerName,
													level: levelLabel(selected),
												})}
											</div>
											<div className="gui-ext-detail-path">{selected.path}</div>
										</div>
										<div className="gui-ext-detail-section">
											<div className="gui-ext-detail-label">{t("tools.status")}</div>
											<div
												className={`gui-ext-detail-status${selected.state === "active" ? " gui-ext-detail-status--active" : selected.state === "shadowed" ? " gui-ext-detail-status--shadowed" : ""}`}
											>
												<span
													className={`gui-ext-dot${selected.state === "active" ? "" : selected.state === "shadowed" ? " gui-ext-dot--shadowed" : " gui-ext-dot--off"}`}
												/>
												{stateLabel(selected)}
												{selected.state === "shadowed" && selected.shadowedBy && (
													<span className="gui-ext-detail-shadowed">
														{t("tools.shadowedByWithName", { name: selected.shadowedBy })}
													</span>
												)}
											</div>
											{selected.loadError && (
												<div className="gui-ext-detail-loaderror" title={selected.loadError}>
													<Icon name="alert" className="h-3.5 w-3.5 shrink-0" />
													<span className="min-w-0 truncate">{selected.loadError}</span>
												</div>
											)}
										</div>
										{(selected.config?.length || selected.configErrors?.length || selected.resources) && (
											<PluginManifestSections key={selected.id} item={selected} rpc={rpc} />
										)}
										{selected.state === "discovered" && (
											<div className="gui-ext-detail-actions">
												<button
													type="button"
													className="gui-btn"
													onClick={() => {
														// The settings shell owns the hand-off: it writes the
														// composer draft and closes settings. The add-to-chat
														// registry only works while a live composer is mounted
														// and reachable, which it is not behind the overlay.
														const prompt = discoveryPrompt(selected);
														if (onApplyPrompt) onApplyPrompt(prompt);
														else addTextToChat(prompt);
													}}
												>
													<Icon name="ai-agent" className="h-3.5 w-3.5" />
													{t("tools.discoveredAskAgent")}
												</button>
											</div>
										)}
										{selected.state === "shadowed" && (
											<div className="gui-ext-detail-actions">
												<button
													type="button"
													className="gui-btn"
													onClick={() => forceToggle(selected, true)}
												>
													<Icon name="plug" className="h-3.5 w-3.5" />
													{t("tools.forceEnable")}
												</button>
											</div>
										)}
										{(selected.kind === "skill" || selected.kind === "context-file") && (
											<div className="gui-ext-detail-section">
												<div className="gui-ext-detail-label">{t("tools.instructions")}</div>
												<div className="gui-ext-detail-code">
													{detail ? (
														<pre>{detail.content}</pre>
													) : (
														<div className="text-[12px] text-[var(--color-text-faint)]">
															{t("tools.noContent")}
														</div>
													)}
												</div>
											</div>
										)}
										<div className="gui-ext-detail-section">
											<button
												type="button"
												className="gui-ext-detail-raw-toggle"
												onClick={loadRaw}
												aria-expanded={rawOpen}
											>
												<MorphIcon
													icon={rawOpen ? ChevronDownIconData : ChevronRightIconData}
													size={14}
													spring="snappy"
													reducedMotion="user"
													className="h-3.5 w-3.5"
												/>
												{t("tools.rawData")}
											</button>
											<HeightMorph morphKey={rawOpen ? "raw-open" : "raw-closed"}>
												{rawOpen && (
													<div className="gui-ext-detail-code">
														<pre>{raw ?? "…"}</pre>
													</div>
												)}
											</HeightMorph>
										</div>
										{isRemovable(selected) && (
											<div className="gui-ext-detail-actions">
												<button type="button" className="gui-btn" onClick={() => remove(selected)}>
													<Icon name="delete-bin" className="h-3.5 w-3.5" />
													{removeLabel(selected)}
												</button>
											</div>
										)}
									</>
								) : (
									<div className="gui-ext-detail-empty">{t("tools.selectExtension")}</div>
								)}
							</div>
						</div>
						{/* /.gui-ext-inventory-split */}
					</div>
				)}
			</div>
			{/* 扩展设置卡片(`settings.item.<extId>`
			 * 组件按扩展分组渲染在此 —— 插件的运行时配置随插件 inventory 展示,
			 * 不设设置页聚合 tab(registerSetting 配置项经 ui.tab 进现有 tab,
			 * settings.section 整页进设置页左侧导航)。 */}
			{extSettingCards.length > 0 && (
				<div className="gui-ext-itemcards">
					<div className="gui-ext-slots-head">
						<Icon name="plug-2" className="h-3.5 w-3.5 shrink-0 opacity-60" />
						<span className="text-[12px] font-medium">{t("tools.extensionSettings")}</span>
					</div>
					{extSettingCards.map(([extId, items, extName]) => (
						<div key={extId} className="gui-agent-card gui-ext-settings-card">
							<div className="gui-ext-settings-card-label">{extName}</div>
							{items.map(item => (
								<ConfigFormSlotMount
									key={`${item.slot}:${item.extensionId}`}
									item={item}
									rpc={rpc}
									settingsScope={extSettingsScope}
								/>
							))}
						</div>
					))}
				</div>
			)}
			{/* Bottom status bar (CCEC parity). */}
			<div className="gui-ext-statusbar">
				<span>{t("tools.extStatusHint")}</span>
				<span className="ml-auto truncate">
					{filtered.length} / {(extensions ?? []).length}
				</span>
			</div>
		</div>
	);
}
