import type { RpcClient } from "@musepi/client-core";
import { Segmented, t } from "@musepi/client-core";
import { dismissActionToastSource, pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import {
	type CapabilityPluginsMode,
	type CapabilityTab,
	clearCapabilityNav,
	publishCapabilityNav,
	subscribeCapabilityNavAction,
} from "@musepi/client-core/src/lib/capability-nav";
import { onDaemonEvent } from "@musepi/client-core/src/lib/daemon-events-hub";
import { summarizeSlotError } from "@musepi/client-core/src/lib/slot-host-engine";
import { useExtensionRegistry } from "@musepi/client-core/src/lib/slot-registry";
import { WorkspacePageHeader } from "@musepi/client-ui-layout/src/client/WorkspacePageHeader";
import { CapabilityCenter } from "@musepi/client-ui-plugin-market/src/client/CapabilityCenter";
import { MarketplaceView } from "@musepi/client-ui-plugin-market/src/client/MarketplaceView";
import {
	readPluginPackages,
	setPluginManagementEnabled,
} from "@musepi/client-ui-plugin-market/src/client/plugin-management";
import { RulesOverviewPane } from "@musepi/client-ui-plugin-market/src/client/RulesOverviewPane";
import { SkillMarketView } from "@musepi/client-ui-plugin-market/src/client/SkillMarketView";
import {
	isPluginLaneEntry,
	manageablePluginCount,
	type PluginPackageEntry as PluginEntry,
	UnifiedPluginsView,
} from "@musepi/client-ui-plugin-market/src/client/UnifiedPluginsView";
import { ScrollEdgeBlur, ScrollHeaderHost, ScrollHeaderScope } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ConnectorsSettingsPage from "../connectors-settings/page";
import { ClientExtensionsSection } from "./ClientExtensionsSection";

/** First-class Skills / Plugins / Marketplace page owned by the desktop Cordis plugin.
 *  The tab UNION lives in `lib/capability-nav` so the second-tier panel and
 *  this page cannot drift; this alias keeps the page's public prop shape. */
export type Tab = CapabilityTab;
/** 技能 tab 的子分段:发现 / 我安装的 N / 规则 N。 */
type SkillPane = "discover" | "installed" | "rules";

/** The page body is the single scroll surface. Its tool row (search / count /
 *  add) sits flush at the top as a sticky bar with zero vertical jump between
 *  `scrollTop = 0` and scrolled state. Top and bottom progressive-blur bands
 *  (`ScrollEdgeBlur`) sit outside the scroller so Chromium samples live
 *  scrolling content cleanly. */
export function CapabilityCenterPage({
	rpc,
	page: { tab, onTabChange, pluginsMode = "manage", onPluginsModeChange, onBack },
}: {
	rpc: RpcClient | null;
	/** SlotComponentMount keeps full-page navigation under the `page` prop. */
	page: {
		onBack(): void;
		/** 受控当前 tab（app.tsx 的 capabilityTab state）：侧边栏悬停菜单、
		 * 扩展控制中心 CTA 等外部入口在页面已挂载时也能切 tab——组件只在
		 * mount 时读一次的 initialTab 会让这些跳转静默失效。 */
		tab: Tab;
		onTabChange(tab: Tab): void;
		/** 插件页模式（受控，app.tsx 持有）：设置深链以 inventory 进入全量库存，
		 *  页内切换经 onPluginsModeChange 回写。缺省管理面。 */
		pluginsMode?: CapabilityPluginsMode;
		onPluginsModeChange?(mode: CapabilityPluginsMode): void;
	};
}): ReactNode {
	// The design spec puts the remote catalog INSIDE 技能 as a 发现 sub-pane
	// (我安装的 is the other half). 市场 stays as its own tab because the
	// settings-side 扩展控制中心 still links here for plugin sources.
	const [skillPane, setSkillPane] = useState<SkillPane>("discover");
	// Keep-alive lazy mounting: mount heavy panes only on first visit so initial
	// open does not render 200+ hidden cards or fire ~7 off-screen RPCs, while
	// visited panes stay mounted for instant 0ms switch-back with state intact.
	const [visited, setVisited] = useState<ReadonlySet<string>>(() => {
		const initial = new Set<string>([tab]);
		if (tab === "skills") initial.add("skill:discover");
		return initial;
	});
	useEffect(() => {
		setVisited(prev => {
			const needTab = !prev.has(tab);
			const skillKey = tab === "skills" ? `skill:${skillPane}` : null;
			const needSkill = skillKey !== null && !prev.has(skillKey);
			if (!needTab && !needSkill) return prev;
			const next = new Set(prev);
			next.add(tab);
			if (skillKey) next.add(skillKey);
			return next;
		});
	}, [tab, skillPane]);
	const [plugins, setPlugins] = useState<PluginEntry[]>([]);
	const [pluginsQuery, setPluginsQuery] = useState("");
	const [marketQuery, setMarketQuery] = useState("");
	const [marketCategory, setMarketCategory] = useState<string | null>(null);
	const [marketRefreshToken, setMarketRefreshToken] = useState(0);
	const [serviceCategories, setServiceCategories] = useState<Array<{ id: string; label: string }>>([]);
	const [serviceHasMatches, setServiceHasMatches] = useState(false);
	const handleCatalogMeta = useCallback(
		(meta: { categories: Array<{ id: string; label: string }>; hasMatches: boolean }): void => {
			setServiceCategories(prev =>
				prev.length === meta.categories.length &&
				prev.every(
					(item, idx) => item.id === meta.categories[idx]?.id && item.label === meta.categories[idx]?.label,
				)
					? prev
					: meta.categories,
			);
			setServiceHasMatches(prev => (prev === meta.hasMatches ? prev : meta.hasMatches));
		},
		[],
	);
	const [pluginsError, setPluginsError] = useState<string | null>(null);
	// 「我安装的 N」的计数:只为标签上的数字,列表本身由 CapabilityCenter
	// 自己拉取(它有 warnings/来源过滤等更完整的模型)。
	const [installedCount, setInstalledCount] = useState(0);
	const [rulesCount, setRulesCount] = useState(0);
	// 插件 tab 的可管理条目数：由 UnifiedPluginsView 按它实际展示的清单上报
	// （官方 manage 层 + 插件包 + 未归属模块），不再用 plugins.packages 的
	// 安装包数量冒充——那个值在没有市场安装时是 0，与页面内容不符。
	const registryData = useExtensionRegistry(rpc);
	const fallbackPluginCount = useMemo(() => {
		const modules = (registryData?.extensions ?? []).filter(isPluginLaneEntry);
		return manageablePluginCount(modules, plugins, "list");
	}, [registryData, plugins]);
	const [pluginCount, setPluginCount] = useState<number | null>(null);
	const effectivePluginCount = pluginCount ?? fallbackPluginCount;
	// 全部库存页签的计数（库存模式下由 UnifiedPluginsView 上报完整库存口径）：
	// 两页签各带计数时，管理面是库存子集这件事不用打开就看得见（#W189）。
	const [inventoryCount, setInventoryCount] = useState<number | null>(null);
	const fallbackInventoryCount = useMemo(() => {
		const modules = (registryData?.extensions ?? []).filter(isPluginLaneEntry);
		return manageablePluginCount(modules, plugins, "cards");
	}, [registryData, plugins]);
	const effectiveInventoryCount = inventoryCount ?? fallbackInventoryCount;
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const [atStart, setAtStart] = useState(false);
	const [atEnd, setAtEnd] = useState(false);
	useEffect(() => {
		const body = bodyRef.current;
		if (!body) return;
		const update = (): void => {
			const start = body.scrollTop > 2;
			const end = body.scrollTop + body.clientHeight < body.scrollHeight - 4;
			setAtStart(prev => (prev === start ? prev : start));
			setAtEnd(prev => (prev === end ? prev : end));
		};
		const observer = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
		observer?.observe(body);
		for (const child of body.children) observer?.observe(child);
		update();
		body.addEventListener("scroll", update, { passive: true });
		return () => {
			body.removeEventListener("scroll", update);
			observer?.disconnect();
		};
	}, [tab, skillPane, pluginsMode]);
	const reportPluginsError = useCallback(
		(details: string, title = t("tools.extLoadFailed"), pluginName?: string): void => {
			setPluginsError(details);
			const summary = summarizeSlotError(details);
			const prefix = pluginName ?? t("settings.plugins");
			pushActionToast({
				kind: "error",
				origin: "app",
				title,
				message: summary ? `${prefix} · ${summary}` : prefix,
				details,
				...(pluginName
					? {
							group: `plugin-failure:${pluginName}`,
							meta: { pluginId: pluginName, pluginName, phase: "plugin-action" },
						}
					: {}),
				url: pluginName
					? `/capability?tab=plugins&plugin=${encodeURIComponent(pluginName)}`
					: "/capability?tab=plugins",
				dedupeKey: pluginName ? `capability-center:plugin:${pluginName}` : "capability-center:plugins",
			});
		},
		[],
	);
	const clearPluginsError = useCallback((): void => {
		setPluginsError(null);
		dismissActionToastSource("capability-center:plugins");
	}, []);

	const loadInstalledCount = useCallback((): void => {
		if (!rpc) return;
		void rpc
			.request<{ skills: unknown[] }>("skills.list", {})
			.then(res => setInstalledCount(res?.skills?.length ?? 0))
			.catch(() => {});
	}, [rpc]);

	useEffect(() => {
		loadInstalledCount();
	}, [loadInstalledCount]);

	// 三个 tab 面板常驻挂载（gui-capability-pane 用 display 切换），
	// 插件清单在 mount 时即拉取——切到插件 tab 时列表已就绪（持久化 +
	// 切换动效的前提：不能等 tab 激活才挂载/才发请求）。
	// extensions.changed（组件开关/启停/HMR，daemon 统一扇出）即时重拉——
	// 详情弹层里的组件开关不用重进页面即可看到最新状态。
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		const load = (): void => {
			void readPluginPackages(rpc)
				.then(packages => {
					if (!alive) return;
					setPlugins(packages);
					clearPluginsError();
				})
				.catch((e: unknown) => {
					if (alive) reportPluginsError(e instanceof Error ? e.message : String(e));
				});
		};
		load();
		const unlisten = onDaemonEvent(rpc, "extensions.changed", load);
		return () => {
			alive = false;
			unlisten();
		};
	}, [rpc, clearPluginsError, reportPluginsError]);

	const togglePlugin = (p: PluginEntry): void => {
		if (!rpc) return;
		void setPluginManagementEnabled(rpc, p, !p.enabled)
			.then(res => {
				if (res.ok) {
					setPlugins(prev =>
						prev.map(x => (x.name === p.name ? { ...x, enabled: res.enabled ?? !p.enabled } : x)),
					);
					clearPluginsError();
					window.dispatchEvent(new Event("musepi-plugins-changed"));
				} else {
					// Load failed: leave the toggle where it was and surface why.
					setPlugins(prev => prev.map(x => (x.name === p.name ? { ...x, enabled: false } : x)));
					reportPluginsError(`${p.name}: ${res.error ?? "load failed"}`, t("tools.operationFailed"), p.name);
				}
			})
			.catch((err: unknown) =>
				reportPluginsError(err instanceof Error ? err.message : String(err), t("tools.operationFailed"), p.name),
			);
	};

	const applyPrompt = useCallback(
		(text: string): void => {
			window.dispatchEvent(new CustomEvent("musepi-gui-insert-text", { detail: { text } }));
			onBack();
		},
		[onBack],
	);
	// No daemon-side plugin removal RPC (list/packages/setEnabled only) — the
	// enable toggle is the management surface; removal happens on disk.

	// Two-tier shell (2026-11-08): the three destination tabs live in the
	// rail's sidebar slot (`sidebar.panel.capability`), NOT in this page
	// header. This page publishes ONE projection of its state and accepts
	// actions from that panel — one tab source, one selected row, no second
	// copy of the RPC data. The compiled plugin binds `capability-nav`
	// through the host module table, so page and panel share one store.
	useEffect(() => {
		publishCapabilityNav({ tab, skillsCount: installedCount, pluginsCount: effectivePluginCount });
	}, [tab, installedCount, effectivePluginCount]);
	useEffect(
		() =>
			subscribeCapabilityNavAction(action => {
				onTabChange(action.type === "add" ? "marketplace" : action.tab);
				if (action.type === "select" && action.pluginsMode) onPluginsModeChange?.(action.pluginsMode);
			}),
		[onTabChange, onPluginsModeChange],
	);
	useEffect(() => () => clearCapabilityNav(), []);

	// Deep-link focus (`app://skill/<name>`): ensure the installed skills sub-pane is active so the drawer opens.
	useEffect(() => {
		const onFocus = (event: Event): void => {
			const detail = (event as CustomEvent<{ kind?: string; id?: string }>).detail;
			if (detail?.kind === "skill" && detail.id) {
				setSkillPane("installed");
			}
		};
		window.addEventListener("musepi-focus-extension", onFocus);
		return () => window.removeEventListener("musepi-focus-extension", onFocus);
	}, []);

	const headerMeta =
		tab === "skills"
			? { icon: "sparkling" as const, title: t("tools.skillsTab") }
			: tab === "plugins"
				? { icon: "plug" as const, title: t("settings.plugins") }
				: { icon: "plug-2" as const, title: t("peer.marketplace") };

	return (
		<div className="gui-agents-center gui-capability-page">
			<WorkspacePageHeader icon={headerMeta.icon} title={headerMeta.title} />
			{/* 技能子分段条放在滚动体外：主 tab 已移到二级左栏，这个二级分段
			 * 仍属于内容列，各面板工具行才能以统一偏移吸顶（subtabs 若在滚动
			 * 体内，吸顶偏移随面板层级而变）。 */}
			{tab === "skills" && (
				<div className="gui-capability-subtabs">
					<Segmented<SkillPane>
						value={skillPane}
						options={[
							{ value: "discover", label: t("general.discover") },
							{ value: "installed", label: t("general.installedWithCount", { count: installedCount }) },
							{ value: "rules", label: t("tools.rulesTabWithCount", { count: rulesCount }) },
						]}
						onChange={next => setSkillPane(next)}
						ariaLabel={t("tools.capabilityCenter")}
					/>
				</div>
			)}
			{/* 插件页模式（管理面/全部库存）与技能子分段同位：唯一插件管理面，
			 * 设置里的库存已并入这里（inventory 模式），设置只留深链入口。 */}
			{tab === "plugins" && (
				<div className="gui-capability-subtabs">
					<Segmented<CapabilityPluginsMode>
						value={pluginsMode}
						options={[
							{ value: "manage", label: t("tools.pluginsModeManageWithCount", { count: effectivePluginCount }) },
							{
								value: "inventory",
								label: t("tools.pluginsModeInventoryWithCount", { count: effectiveInventoryCount }),
							},
						]}
						onChange={next => onPluginsModeChange?.(next)}
						ariaLabel={t("tools.capabilityCenter")}
					/>
				</div>
			)}
			{/* ScrollHeaderHost lifts each pane's toolbar outside the masked scroller
			 * so rows dissolve to 0% alpha before `y = 0` with zero mid-blur cutoff. */}
			<ScrollHeaderHost
				className="gui-capability-scroll"
				data-edge-start={atStart ? "" : undefined}
				data-edge-end={atEnd ? "" : undefined}
			>
				<div className="gui-capability-body" ref={bodyRef} data-scroll-dissolve-target="both">
					{/* 三个面板常驻挂载、display 切换（gui-capability-pane）：切 tab
					 * 不丢各面板的滚动位置/输入态/已拉取数据，切入面板有淡入上浮动效
					 * （display none→block 会重放 keyframes）。 */}
					<div className={`gui-capability-pane${tab === "skills" ? " gui-capability-pane--on" : ""}`}>
						<div className={`gui-capability-pane${skillPane === "discover" ? " gui-capability-pane--on" : ""}`}>
							{visited.has("skill:discover") && (
								<ScrollHeaderScope active={tab === "skills" && skillPane === "discover"}>
									<SkillMarketView rpc={rpc} onInstalled={loadInstalledCount} />
								</ScrollHeaderScope>
							)}
						</div>
						<div className={`gui-capability-pane${skillPane === "installed" ? " gui-capability-pane--on" : ""}`}>
							{visited.has("skill:installed") && (
								<ScrollHeaderScope active={tab === "skills" && skillPane === "installed"}>
									<CapabilityCenter rpc={rpc} onCountChange={setInstalledCount} />
								</ScrollHeaderScope>
							)}
						</div>
						<div className={`gui-capability-pane${skillPane === "rules" ? " gui-capability-pane--on" : ""}`}>
							{visited.has("skill:rules") && (
								<ScrollHeaderScope active={tab === "skills" && skillPane === "rules"}>
									<RulesOverviewPane rpc={rpc} onCountChange={setRulesCount} />
								</ScrollHeaderScope>
							)}
						</div>
					</div>
					<div className={`gui-capability-pane${tab === "plugins" ? " gui-capability-pane--on" : ""}`}>
						{/* 唯一插件管理面：manage 模式是可启停/可配置层，inventory 模式是
						 * 原设置里的全部库存（只读包、预设专用 persona）。两种口径的计数
						 * 均由 UnifiedPluginsView 按各自完整口径独立上报，任意模式进入都不会显示 0。 */}
						{/* key 按模式隔离：搜索词、范围筛选等视图状态各自独立，
						 * 切页签不串扰（#W189）。插件包数据在父级 state，切模式不丢。 */}
						{visited.has("plugins") && (
							<ScrollHeaderScope active={tab === "plugins"}>
								<UnifiedPluginsView
									key={pluginsMode}
									rpc={rpc}
									plugins={plugins}
									pluginsError={pluginsError}
									variant={pluginsMode === "inventory" ? "cards" : "list"}
									searchQuery={pluginsMode === "manage" ? pluginsQuery : undefined}
									onSearchQueryChange={pluginsMode === "manage" ? setPluginsQuery : undefined}
									onTogglePackage={togglePlugin}
									onOpenMarketplace={() => onTabChange("marketplace")}
									onError={reportPluginsError}
									onApplyPrompt={applyPrompt}
									onCountChange={setPluginCount}
									onInventoryCountChange={setInventoryCount}
								/>
								<ClientExtensionsSection searchQuery={pluginsMode === "manage" ? pluginsQuery : undefined} />
								{pluginsMode === "manage" && (
									<div className="gui-capability-connectors">
										<ConnectorsSettingsPage
											rpc={rpc}
											onApplyPrompt={applyPrompt}
											embedded
											embeddedMode="connected"
											searchQuery={pluginsQuery}
										/>
									</div>
								)}
							</ScrollHeaderScope>
						)}
					</div>
					<div className={`gui-capability-pane${tab === "marketplace" ? " gui-capability-pane--on" : ""}`}>
						{visited.has("marketplace") && (
							<ScrollHeaderScope active={tab === "marketplace"}>
								<MarketplaceView
									rpc={rpc}
									onApplyPrompt={applyPrompt}
									searchQuery={marketQuery}
									onSearchQueryChange={setMarketQuery}
									selectedCategory={marketCategory}
									onCategoryChange={setMarketCategory}
									extraCategories={serviceCategories}
									extraHasMatches={serviceHasMatches}
									onRefreshExtra={() => setMarketRefreshToken(n => n + 1)}
									extraSections={
										<div className="gui-capability-connectors gui-capability-connectors--market">
											<ConnectorsSettingsPage
												rpc={rpc}
												onApplyPrompt={applyPrompt}
												embedded
												embeddedMode="catalog"
												searchQuery={marketQuery}
												selectedCategory={marketCategory}
												refreshToken={marketRefreshToken}
												onCatalogMetaChange={handleCatalogMeta}
											/>
										</div>
									}
								/>
							</ScrollHeaderScope>
						)}
					</div>
				</div>
				<ScrollEdgeBlur edge="top" overlay progressive />
				<ScrollEdgeBlur edge="end" overlay />
			</ScrollHeaderHost>
		</div>
	);
}

export default CapabilityCenterPage;
