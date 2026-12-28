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
import { t } from "@musepi/client-core";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { ConfigFormSlotMount } from "@musepi/client-core/src/lib/slot-host-engine";
import type { ExtensionItem, SlotComponent } from "@musepi/client-core/src/lib/slot-registry";
import { PluginIcon } from "@musepi/client-ui-plugin-market/src/client/PluginIcon";
import { DialogFrame, Icon } from "@musepi/client-ui-primitives";
import { SETTINGS_EXTENSION_SLOT, SETTINGS_ITEM_SLOT_PREFIX } from "@musepi/client-ui-settings/client";
import { Switch } from "@musepi/client-ui-settings-form";
import { type ReactNode, useRef, useState } from "react";
import {
	buildPluginRulesGroups,
	buildPluginUiGroups,
	mergeRuntimeInventories,
	type NamedGroup,
	nextTabIndex,
	PLUGIN_TAB_LABEL_KEYS,
	type PluginDetailTabId,
	resolveActiveTab,
	resolvePluginDetailTabs,
} from "./plugin-detail-tabs";
import { formatUpdateRange, type InstalledPluginUpdate } from "./plugin-management";
import { SuggestedPromptsList } from "./SuggestedPromptsList";
import { type PluginPackageEntry, sourceLevelLabel } from "./UnifiedPluginsView";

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

function renderPkgGroups(groups: readonly NamedGroup[]): ReactNode {
	return groups.map(group => (
		<div key={group.id} className="gui-ext-detail-section">
			<div className="gui-ext-detail-label">
				{t(group.labelKey)}
				{group.items.length > 0
					? ` · ${group.items.length}`
					: group.declaredCount
						? ` · ${group.declaredCount}`
						: ""}
			</div>
			{group.items.length > 0 ? (
				<div className="gui-plugin-named-list">
					{group.items.map(chip => (
						<span
							key={chip.key}
							className={`gui-plugin-named-chip${chip.warn ? " gui-plugin-named-chip--warn" : ""}`}
						>
							{chip.warn ? `${chip.label} (${t("tools.pluginGroupUnhosted")})` : chip.label}
						</span>
					))}
				</div>
			) : group.declaredCount ? (
				<div className="gui-ext-plugins-desc">
					{t("tools.pluginGroupDeclaredCount", { count: group.declaredCount })}
				</div>
			) : null}
		</div>
	));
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
	const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const mergedRuntime = mergeRuntimeInventories(modules);
	const activeRuntime = pkg?.enabled ? mergedRuntime : null;
	const fiberStates = [...new Set(modules.map(m => m.runtime?.fiberState).filter(Boolean))];
	const tabs = pkg
		? resolvePluginDetailTabs({
				declared: pkg.declared,
				runtimeInventory: mergedRuntime,
				componentsCount: modules.length,
				hasConfig: settingsComponents.length > 0,
			})
		: [];
	const activeTab = resolveActiveTab(tabs, tabState.id === pkgId ? tabState.tab : "overview");
	const selectTab = (tab: PluginDetailTabId): void => setTabState({ id: pkgId, tab });
	const uiGroups = pkg ? buildPluginUiGroups(pkg.declared, activeRuntime) : [];
	const rulesGroups = pkg ? buildPluginRulesGroups(pkg.declared, activeRuntime) : [];

	const askUninstall = (): void => {
		if (!pkg) return;
		void confirm(t("tools.pluginUninstallConfirm", { name: pkg.name }), t("tools.uninstall"), {
			destructive: true,
		}).then(ok => {
			if (ok) onUninstall(pkg);
		});
	};

	return (
		<DialogFrame open={open} onClose={onClose} label={t("tools.extPluginDetails")} className="gui-plugin-dialog">
			{pkg && (
				<>
					<div className="gui-dialog-head">
						<PluginIcon name={pkg.name} icon={pkg.icon} size={34} status={pkg.enabled ? "active" : "off"} />
						<span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{pkg.name}</span>
						<span className="gui-ext-item-tag">{`v${pkg.version}`}</span>
						{pkg.experimental && (
							<span className="gui-ext-item-tag gui-ext-item-tag--experimental">
								{t("tools.extExperimental")}
							</span>
						)}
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
					{tabs.length > 1 && (
						<div className="gui-plugin-tabs" role="tablist" aria-label={t("tools.extPluginDetails")}>
							{tabs.map((tab, index) => {
								const selected = tab.id === activeTab;
								return (
									<button
										key={tab.id}
										ref={el => {
											tabRefs.current[index] = el;
										}}
										type="button"
										role="tab"
										id={`gui-pkg-tab-${tab.id}`}
										aria-selected={selected}
										aria-controls={`gui-pkg-panel-${tab.id}`}
										tabIndex={selected ? 0 : -1}
										className={`gui-plugin-tab${selected ? " gui-plugin-tab--active" : ""}`}
										onClick={() => selectTab(tab.id)}
										onKeyDown={e => {
											const next = nextTabIndex(index, e.key, tabs.length);
											if (next === null) return;
											e.preventDefault();
											selectTab(tabs[next].id);
											tabRefs.current[next]?.focus();
										}}
									>
										<span>{t(PLUGIN_TAB_LABEL_KEYS[tab.id])}</span>
										{tab.count !== undefined && <span className="gui-plugin-tab-count">{tab.count}</span>}
									</button>
								);
							})}
						</div>
					)}
					<div
						className="gui-plugin-dialog-body"
						role={tabs.length > 1 ? "tabpanel" : undefined}
						id={`gui-pkg-panel-${activeTab}`}
						aria-labelledby={tabs.length > 1 ? `gui-pkg-tab-${activeTab}` : undefined}
					>
						{activeTab === "overview" && (
							<>
								<div className="gui-ext-detail-section">
									<div
										className={`gui-ext-detail-status${pkg.enabled ? " gui-ext-detail-status--active" : ""}`}
									>
										<span className={`gui-ext-dot${pkg.enabled ? "" : " gui-ext-dot--off"}`} />
										{pkg.enabled ? t("tools.pluginStateEnabled") : t("tools.pluginStateDisabled")}
										<span className="gui-ext-item-tag">{sourceLevelLabel("omp-plugins", pkg.scope)}</span>
										<span style={{ marginLeft: "auto" }}>
											<Switch
												checked={pkg.enabled}
												ariaLabel={`${t("tools.pluginEnable")} ${pkg.name}`}
												disabled={busy}
												onChange={() => onTogglePackage(pkg)}
											/>
										</span>
									</div>
									{pkg.description ? <div className="gui-ext-plugins-desc">{pkg.description}</div> : null}
								</div>
								{update && (
									<div className="gui-ext-detail-section">
										<div className="gui-ext-detail-status">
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
									</div>
								)}
								{pkg.tools > 0 || pkg.commands > 0 || pkg.handlers > 0 ? (
									<div className="gui-ext-plugins-meta">
										<span className="gui-ext-group-count">
											{t("tools.pluginCounts", {
												tools: pkg.tools,
												commands: pkg.commands,
												handlers: pkg.handlers,
											})}
										</span>
									</div>
								) : null}
								<div className="gui-ext-detail-section">
									<div className="gui-ext-detail-label">{t("tools.extRuntimeRegistered")}</div>
									{!pkg.enabled ? (
										<div className="gui-ext-plugins-desc">{t("tools.extNotActiveRuntime")}</div>
									) : fiberStates.length > 0 ? (
										<div className="gui-ext-plugins-desc">
											{`${t("tools.extFiberState")}: ${fiberStates.join(" / ")}`}
										</div>
									) : (
										<div className="gui-ext-plugins-desc">—</div>
									)}
								</div>
								<SuggestedPromptsList
									prompts={pkg.declared?.suggestedPrompts}
									onApplyPrompt={onApplyPrompt}
									onApplied={onClose}
								/>
							</>
						)}
						{activeTab === "skills" && (
							<div className="gui-ext-detail-section">
								<div className="gui-ext-detail-label">{t("tools.pluginTabSkills")}</div>
								{renderPkgChips(pkg.declared?.items.skills, pkg.declared?.counts.skills, "skill")}
							</div>
						)}
						{activeTab === "mcp" && (
							<div className="gui-ext-detail-section">
								<div className="gui-ext-detail-label">{t("tools.pluginTabMcp")}</div>
								{renderPkgChips(pkg.declared?.items.mcpServers, pkg.declared?.counts.mcpServers, "mcp")}
							</div>
						)}
						{activeTab === "ui" && (
							<>
								{!pkg.enabled && mergedRuntime && (
									<div className="gui-ext-plugins-desc">{t("tools.extNotActiveRuntime")}</div>
								)}
								{renderPkgGroups(uiGroups)}
							</>
						)}
						{activeTab === "rules" && (
							<>
								{!pkg.enabled && mergedRuntime && (
									<div className="gui-ext-plugins-desc">{t("tools.extNotActiveRuntime")}</div>
								)}
								{renderPkgGroups(rulesGroups)}
							</>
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
							<div className="gui-ext-detail-section">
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
				</>
			)}
		</DialogFrame>
	);
}
