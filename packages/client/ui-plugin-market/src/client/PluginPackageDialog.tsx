/**
 * PluginPackageDialog — the installed-plugin-package detail surface: the big
 * brand icon left, name + version +
 * description, status line, and 卸载 in the header. A package's extension
 * modules render inside here as 包含的组件 rows with their own toggles —
 * NOT as separate list rows (the package is the one list entry), and the
 * package's settings components (slot settings.extensions / settings.item.*
 * whose extensionId lives under the package dir) mount in a 插件设置
 * section, which is where a plugin's own management UI appears.
 *
 * `settings.section` page entries are deliberately excluded: a full settings nav page
 * (its own scrollable multi-section layout) does not fit a dialog — it
 * would render a second copy of the page next to the settings nav entry it
 * already lives in. Detail surfaces get the compact settings.extensions /
 * settings.item.* components instead.
 */

import type { RpcClient } from "@musepi/client-core";
import { t, useScrollShadow } from "@musepi/client-core";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { ConfigFormSlotMount } from "@musepi/client-core/src/lib/slot-host-engine";
import type { ExtensionItem, SlotComponent } from "@musepi/client-core/src/lib/slot-registry";
import { PluginIcon } from "@musepi/client-ui-plugin-market/src/client/PluginIcon";
import { DialogFrame, HeightMorph, Icon, ScrollEdgeBlur } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import { SETTINGS_EXTENSION_SLOT, SETTINGS_ITEM_SLOT_PREFIX } from "@musepi/client-ui-settings/client";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
	buildPluginAccounts,
	buildRichRulesGroups,
	buildRichUiGroups,
	computePluginContextUsage,
	matchPluginMcpServers,
	mergeRuntimeInventories,
	type PluginDetailTabId,
	resolveActiveTab,
	resolvePluginDetailTabs,
} from "./plugin-detail-tabs";
import { formatUpdateRange, type InstalledPluginUpdate } from "./plugin-management";
import { PluginAccountsPanel, PluginAuthRequiredBanner } from "./PluginAccountsPanel";
import {
	PluginAgentsList,
	PluginHooksPanel,
	PluginMcpAppsList,
	PluginMcpErrorBanner,
	PluginMcpPanel,
	PluginThemesSection,
} from "./PluginCapabilityInspectors";
import {
	PluginContextUsageCard,
	PluginMetadataFooter,
	PluginOverviewCapabilities,
	PluginReadmeSection,
	PluginRichGroupList,
	PluginSkillsList,
} from "./PluginDetailSections";
import { PluginDetailTabs } from "./PluginDetailTabs";
import { SuggestedPromptsList } from "./SuggestedPromptsList";
import { type PluginPackageEntry, sourceLevelLabel } from "./UnifiedPluginsView";
import { usePluginMcpStatus } from "./use-plugin-mcp-status";

function renderPkgChips(
	list: readonly string[] | undefined,
	declaredCount: number | undefined,
	prefix: string,
): ReactNode {
	if (list && list.length > 0) {
		return (
			<div className="gui-plugin-named-list">
				{list.map((name, i) => (
					<span key={`${prefix}:${name}:${i}`} className="gui-plugin-named-chip">
						{name}
					</span>
				))}
			</div>
		);
	}
	if ((declaredCount ?? 0) > 0) {
		return (
			<div className="gui-ext-plugins-desc">{t("tools.pluginGroupDeclaredCount", { count: declaredCount! })}</div>
		);
	}
	return null;
}

export function PluginPackageDialog({
	open,
	onClose,
	pkg,
	modules,
	components,
	busy,
	uninstalling,
	update,
	upgrading = false,
	onUpgrade,
	onUninstall,
	onTogglePackage,
	onToggleModule,
	onError,
	onApplyPrompt,
	rpc,
}: {
	open: boolean;
	onClose(): void;
	pkg: PluginPackageEntry | null;
	/** The package's extension modules (path under the package dir). */
	modules: ExtensionItem[];
	/** Slot components whose extensionId lives under the package dir. */
	components: SlotComponent[];
	busy: boolean;
	uninstalling: boolean;
	update?: InstalledPluginUpdate;
	upgrading?: boolean;
	onUpgrade?(p: PluginPackageEntry): void;
	onUninstall(p: PluginPackageEntry): void;
	onTogglePackage(p: PluginPackageEntry): void;
	onToggleModule(e: ExtensionItem): void;
	onError(m: string | null): void;
	onApplyPrompt?: (text: string) => void;
	rpc: RpcClient | null;
}): ReactNode {
	const { confirm } = useConfirm();
	const settingsComponents = components.filter(
		c => c.slot === SETTINGS_EXTENSION_SLOT || c.slot.startsWith(SETTINGS_ITEM_SLOT_PREFIX),
	);
	// A plugin's own panel persists through settingsScope — the same proxy the
	// settings-page cards receive. Without it a panel that writes settings
	// would see `undefined` where it expects a read/write object.
	const settingsScope = rpc
		? {
				get: (keys: string[]) => rpc.request<Record<string, unknown>>("settings.get", { keys }),
				set: (key: string, value: unknown) => rpc.request("settings.set", { key, value }) as Promise<void>,
			}
		: null;

	const pkgId = pkg ? `${pkg.name}@${pkg.version}:${pkg.path}` : "";
	const [tabState, setTabState] = useState<{ id: string; tab: PluginDetailTabId }>({
		id: pkgId,
		tab: "overview",
	});
	const bodyRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(bodyRef);
	const mergedRuntime = mergeRuntimeInventories(modules);
	const activeRuntime = pkg?.enabled ? mergedRuntime : null;
	const hasDeclaredMcp = (pkg?.declared?.items.mcpServers.length ?? 0) > 0;
	const includesConnector = Boolean(pkg?.declared?.items.mcpServers.some(n => n.startsWith("connector:")));
	const { servers: liveMcpServers, refresh: refreshMcpStatus } = usePluginMcpStatus(rpc, open && hasDeclaredMcp, {
		includeCatalog: includesConnector,
	});
	const mcpMatch = pkg
		? matchPluginMcpServers(pkg.declared?.items.mcpServers, pkg.declared?.mcpDetails, liveMcpServers, pkg.enabled)
		: { servers: [], errorCount: 0, authRequiredCount: 0, hasError: false, hasAuthWarning: false };
	const accounts = pkg ? buildPluginAccounts(mcpMatch) : [];
	const authRequiredCount = accounts.filter(a => a.needsAuth).length;
	const fiberStates = [...new Set(modules.map(m => m.runtime?.fiberState).filter(Boolean))];
	const tabs = pkg
		? resolvePluginDetailTabs({
				declared: pkg.declared,
				runtimeInventory: mergedRuntime,
				componentsCount: modules.length,
				hasConfig: settingsComponents.length > 0,
				accountsCount: accounts.length,
				accountsNeedsAuth: authRequiredCount > 0,
				mcpHasError: mcpMatch.hasError,
				mcpHasAuthWarning: mcpMatch.hasAuthWarning,
			})
		: [];
	const activeTab = resolveActiveTab(tabs, tabState.id === pkgId ? tabState.tab : "overview");
	const selectTab = (tab: PluginDetailTabId): void => setTabState({ id: pkgId, tab });
	useEffect(() => {
		if (bodyRef.current) bodyRef.current.scrollTop = 0;
	}, [pkgId, activeTab]);
	const uiGroups = pkg ? buildRichUiGroups(pkg.declared, activeRuntime) : [];
	const rulesGroups = pkg ? buildRichRulesGroups(pkg.declared, activeRuntime) : [];
	const contextUsage = pkg ? computePluginContextUsage(pkg.declared, activeRuntime) : null;
	const metadata = pkg?.declared?.metadata;
	const technicalRows: Array<{ key: string; value: string; mono?: boolean }> = pkg
		? [
				{ key: t("tools.extFullName"), value: pkg.name, mono: true },
				{ key: t("tools.skillKvLevel"), value: sourceLevelLabel("omp-plugins", pkg.scope) },
				...(pkg.marketplace ? [{ key: "Marketplace", value: pkg.marketplace, mono: true }] : []),
				...(pkg.tools > 0 || pkg.commands > 0 || pkg.handlers > 0
					? [
							{
								key: t("tools.pluginTabRules"),
								value: t("tools.pluginCounts", {
									tools: pkg.tools,
									commands: pkg.commands,
									handlers: pkg.handlers,
								}),
							},
						]
					: []),
				{ key: t("tools.skillKvPath"), value: pkg.path, mono: true },
			]
		: [];

	const askUninstall = (): void => {
		if (!pkg) return;
		void confirm(t("tools.pluginUninstallConfirm", { name: pkg.name }), t("tools.uninstall"), {
			destructive: true,
		}).then(ok => {
			if (ok) onUninstall(pkg);
		});
	};

	return (
		<DialogFrame
			open={open}
			onClose={onClose}
			label={t("tools.extPluginDetails")}
			className="gui-plugin-dialog gui-plugin-dialog--package"
		>
			{pkg && (
				<>
					<div className="gui-dialog-head gui-plugin-dialog-head">
						<PluginIcon name={pkg.name} icon={pkg.icon} size={36} status={pkg.enabled ? "active" : "off"} />
						<div className="gui-plugin-dialog-titlewrap">
							<span className="gui-plugin-dialog-title">{pkg.name}</span>
							<span className="gui-plugin-dialog-badges">
								<span className="gui-ext-item-tag">{`v${pkg.version}`}</span>
								<span className="gui-ext-item-tag">{sourceLevelLabel("omp-plugins", pkg.scope)}</span>
								{pkg.experimental && (
									<span className="gui-ext-item-tag gui-ext-item-tag--experimental">
										{t("tools.extExperimental")}
									</span>
								)}
								{authRequiredCount > 0 && (
									<span className="gui-ext-item-tag gui-ext-item-tag--warn">
										{t("marketplace.pluginAuthUnauthenticated")}
									</span>
								)}
								{mcpMatch.hasError && (
									<span className="gui-ext-item-tag gui-ext-item-tag--err">
										{t("marketplace.pluginMcpError")}
									</span>
								)}
							</span>
						</div>
						<Switch
							checked={pkg.enabled}
							ariaLabel={`${t("tools.pluginEnable")} ${pkg.name}`}
							disabled={busy}
							onChange={() => onTogglePackage(pkg)}
						/>
						{pkg.removable !== false ? (
							<button
								type="button"
								className="gui-tool-btn"
								disabled={uninstalling}
								onClick={askUninstall}
								title={t("tools.uninstall")}
								aria-label={`${t("tools.uninstall")} ${pkg.name}`}
							>
								<Icon name="delete-bin" className="h-4 w-4" />
							</button>
						) : (
							<span
								className="gui-ext-item-tag"
								title={
									pkg.removeBlockedReason === "project-scope"
										? t("tools.removeBlockedProjectScope")
										: pkg.removeBlockedReason === "missing"
											? t("tools.removeBlockedMissing")
											: t("tools.removeBlockedUnmanagedPath")
								}
							>
								{pkg.removeBlockedReason === "project-scope"
									? t("tools.skillFilterProject")
									: t("tools.removeBlockedLocalLinkTag")}
							</span>
						)}
						<button type="button" className="gui-tool-btn" onClick={onClose} aria-label={t("settings.close")}>
							<Icon name="close" className="h-4 w-4" />
						</button>
					</div>
					<PluginDetailTabs
						idPrefix="gui-pkg"
						tabs={tabs}
						activeTab={activeTab}
						onSelect={selectTab}
						ariaLabel={t("tools.extPluginDetails")}
					/>
					<HeightMorph
						morphKey={`${pkgId}:${activeTab}`}
						className="gui-plugin-dialog-morph gui-scroll-frame gui-scroll-frame--dissolve"
					>
						<div
							ref={bodyRef}
							className="gui-plugin-dialog-body"
							data-scroll-dissolve-target="both"
							role={tabs.length > 1 ? "tabpanel" : undefined}
							id={`gui-pkg-panel-${activeTab}`}
							aria-labelledby={tabs.length > 1 ? `gui-pkg-tab-${activeTab}` : undefined}
						>
							{activeTab === "overview" && (
								<>
									<div className="gui-plugin-hero-lead">
										{pkg.description ? <p className="gui-plugin-hero-desc">{pkg.description}</p> : null}
										<div
											className={`gui-ext-detail-status${pkg.enabled ? " gui-ext-detail-status--active" : ""}`}
										>
											<span className={`gui-ext-dot${pkg.enabled ? "" : " gui-ext-dot--off"}`} />
											{pkg.enabled ? t("tools.pluginStateEnabled") : t("tools.pluginStateDisabled")}
											<span className="gui-ext-item-tag">{sourceLevelLabel("omp-plugins", pkg.scope)}</span>
										</div>
									</div>
									{update && (
										<div className="gui-plugin-update-card">
											<span className="gui-ext-item-tag">{update.source === "git" ? "Git" : "npm"}</span>
											{update.pinned && (
												<span className="gui-ext-item-tag">{t("tools.pluginUpdatePinned")}</span>
											)}
											{update.updateAvailable ? (
												<>
													<span className="gui-ext-item-tag gui-ext-item-tag--gui">
														{t("tools.pluginUpdateAvailable", formatUpdateRange(update))}
													</span>
													{onUpgrade && (
														<button
															type="button"
															className="gui-btn gui-btn--sm gui-cap-action gui-cap-action--primary"
															style={{ marginLeft: "auto" }}
															disabled={!rpc || upgrading || uninstalling}
															onClick={() => onUpgrade(pkg)}
														>
															{upgrading ? t("tools.pluginUpgrading") : t("tools.pluginUpgrade")}
														</button>
													)}
												</>
											) : update.error ? (
												<span className="gui-ext-item-tag gui-ext-item-tag--err">{update.error}</span>
											) : (
												<span className="gui-ext-item-tag">
													{update.source === "git"
														? (update.latestCommit ?? update.currentCommit ?? "HEAD")
														: update.latestVersion
															? `v${update.latestVersion}`
															: "—"}
												</span>
											)}
										</div>
									)}
									<PluginAuthRequiredBanner
										count={authRequiredCount}
										onViewAccounts={() => selectTab("accounts")}
									/>
									<PluginMcpErrorBanner
										errorCount={mcpMatch.errorCount}
										onViewServers={() => selectTab("mcp")}
									/>
									<SuggestedPromptsList
										prompts={pkg.declared?.suggestedPrompts}
										icon={pkg.icon}
										pluginName={pkg.name}
										onApplyPrompt={onApplyPrompt}
										onApplied={onClose}
									/>
									<PluginThemesSection identifiers={[pkg.name]} onClose={onClose} />
									<PluginReadmeSection metadata={metadata} rpc={rpc} />
									<PluginOverviewCapabilities
										declared={pkg.declared}
										uiGroups={uiGroups}
										rulesGroups={rulesGroups}
										onJumpTab={selectTab}
									/>
									{contextUsage && contextUsage.totalTokens > 0 && (
										<PluginContextUsageCard usage={contextUsage} />
									)}
									<PluginMetadataFooter
										developer={
											metadata?.author ??
											(pkg.marketplace ? pkg.marketplace : sourceLevelLabel("omp-plugins", pkg.scope))
										}
										authorUrl={metadata?.authorUrl}
										version={`v${pkg.version}`}
										license={metadata?.license}
										runtimeText={
											!pkg.enabled
												? t("tools.extNotActiveRuntime")
												: fiberStates.length > 0
													? fiberStates.join(" / ")
													: undefined
										}
										runtimeRunning={pkg.enabled && fiberStates.length > 0 ? true : undefined}
										homepage={metadata?.homepage}
										repository={metadata?.repository}
										technicalRows={technicalRows}
									/>
								</>
							)}
							{activeTab === "accounts" && (
								<PluginAccountsPanel
									accounts={accounts}
									rpc={rpc}
									onAuthChanged={refreshMcpStatus}
									onClose={onClose}
								/>
							)}
							{activeTab === "skills" && (
								<div className="gui-plugin-tab-stack">
									<PluginSkillsList declared={pkg.declared} rpc={rpc} />
								</div>
							)}
							{activeTab === "mcp" && (
								<div className="gui-plugin-tab-stack">
									{mcpMatch.servers.length > 0 ? (
										<PluginMcpPanel
											declaredNames={pkg.declared?.items.mcpServers}
											declaredDetails={pkg.declared?.mcpDetails}
											liveServers={liveMcpServers}
											pluginActive={pkg.enabled}
											rpc={rpc}
											onViewAccounts={accounts.length > 0 ? () => selectTab("accounts") : undefined}
											onClose={onClose}
										/>
									) : (
										renderPkgChips(pkg.declared?.items.mcpServers, pkg.declared?.counts.mcpServers, "mcp")
									)}
								</div>
							)}
							{activeTab === "ui" && (
								<div className="gui-plugin-tab-stack">
									{!pkg.enabled && mergedRuntime && (
										<div className="gui-ext-plugins-desc">{t("tools.extNotActiveRuntime")}</div>
									)}
									<PluginMcpAppsList
										serverNames={pkg.declared?.items.mcpServers}
										rpc={rpc}
										enabled={open && pkg.enabled}
										onClose={onClose}
									/>
									<PluginRichGroupList groups={uiGroups} rpc={rpc} onClose={onClose} />
								</div>
							)}
							{activeTab === "agents" && (
								<PluginAgentsList
									declared={pkg.declared}
									runtimeSubagents={activeRuntime?.subagents}
									rpc={rpc}
								/>
							)}
							{activeTab === "hooks" && <PluginHooksPanel declared={pkg.declared} rpc={rpc} />}
							{activeTab === "rules" && (
								<div className="gui-plugin-tab-stack">
									{!pkg.enabled && mergedRuntime && (
										<div className="gui-ext-plugins-desc">{t("tools.extNotActiveRuntime")}</div>
									)}
									<PluginRichGroupList groups={rulesGroups} rpc={rpc} onClose={onClose} />
								</div>
							)}
							{activeTab === "components" && (
								<div className="gui-ext-detail-section">
									<div className="gui-ext-detail-label">
										{t("tools.extIncludedComponents")} · {modules.length}
									</div>
									{modules.map(m => (
										<div key={m.id} className="gui-ext-provider-h">
											<code className="min-w-0 flex-1 truncate">{m.displayName || m.name}</code>
											<span
												className={`gui-ext-dot${m.loadError ? " gui-ext-dot--error" : m.state === "active" ? "" : " gui-ext-dot--off"}`}
											/>
											{m.loadError ? (
												<span className="gui-ext-item-tag gui-ext-item-tag--err">
													{t("tools.extLoadFailed")}
												</span>
											) : null}
											<span style={{ marginLeft: "auto" }}>
												<Switch
													checked={m.state === "active"}
													onChange={() => onToggleModule(m)}
													ariaLabel={`${m.state === "active" ? t("tools.disableSkill") : t("tools.enableSkill")} ${m.displayName || m.name}`}
													disabled={busy}
													size="sm"
												/>
											</span>
										</div>
									))}
								</div>
							)}
							{activeTab === "config" && (
								<div className="gui-plugin-config-pane">
									<div className="gui-ext-detail-label">{t("tools.pluginSettingsSection")}</div>
									{settingsComponents.map(item => (
										<ConfigFormSlotMount
											key={`${item.slot}:${item.extensionId}`}
											item={item}
											rpc={rpc}
											settingsScope={settingsScope}
										/>
									))}
								</div>
							)}
						</div>
						<ScrollEdgeBlur edge="top" />
						<ScrollEdgeBlur edge="end" />
					</HeightMorph>
				</>
			)}
		</DialogFrame>
	);
}
