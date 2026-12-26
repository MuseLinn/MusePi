import type { MarketplaceCardAction, MarketplaceCardEntry } from "@musepi/client-core";
import { t, useScrollShadow } from "@musepi/client-core";
import { openExternalUrl } from "@musepi/client-core/src/lib/electron";
import { MarketplaceVersionChoice, upgradableVersions } from "@musepi/client-ui-plugin-market/client";
import { PluginIcon } from "@musepi/client-ui-plugin-market/src/client/PluginIcon";
import { DialogFrame } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import { RefreshCw } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import {
	nextTabIndex,
	PLUGIN_TAB_LABEL_KEYS,
	type PluginDetailTabId,
	resolveActiveTab,
	resolvePluginDetailTabs,
} from "./plugin-detail-tabs";
import { SuggestedPromptsList } from "./SuggestedPromptsList";
import "./gui-marketplace-detail.css";

export interface MarketplaceDetailEntry extends MarketplaceCardEntry {
	displayName?: string;
	longDescription?: string;
	capabilities?: string[];
	skills?: Array<{ name: string; description: string }>;
	suggestedPrompts?: string[];
}

export function MarketplaceDetailDialog({
	open,
	entry,
	busy,
	activeAction = null,
	loading = false,
	error,
	onClose,
	onAction,
	onToggleEnabled,
	onApplyPrompt,
}: {
	open: boolean;
	entry: MarketplaceDetailEntry | null;
	busy: boolean;
	activeAction?: "install" | "upgrade" | "remove" | null;
	/** Full detail is still being read (clone/tags); the card data shown meanwhile is not the whole story. */
	loading?: boolean;
	error: string | null;
	onClose(): void;
	onAction(action: MarketplaceCardAction): Promise<void>;
	onToggleEnabled(enabled: boolean): Promise<void>;
	onApplyPrompt?: (text: string) => void;
}): ReactNode {
	const scrollRef = useRef<HTMLDivElement>(null);
	useScrollShadow(scrollRef);
	// Selection is scoped to the entry it was made in: opening another plugin
	// (or the same one after a refresh changed its versions) starts fresh
	// instead of carrying a version across plugins.
	const versionsKey = [
		entry?.name ?? "",
		entry?.marketplace ?? "",
		(entry?.versions ?? []).join(","),
		entry?.installedVersion ?? "",
	].join(":");
	const [picked, setPicked] = useState<{ key: string; version: string } | null>(null);
	const entryId = `${entry?.name ?? ""}:${entry?.marketplace ?? ""}`;
	const [tabState, setTabState] = useState<{ id: string; tab: PluginDetailTabId }>({
		id: entryId,
		tab: "overview",
	});
	const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
	if (!entry)
		return (
			<DialogFrame open={false} onClose={onClose} label={t("peer.pluginDetails")}>
				{null}
			</DialogFrame>
		);
	const tabs = resolvePluginDetailTabs({ marketplaceSkillsCount: entry.skills?.length ?? 0 });
	const activeTab = resolveActiveTab(tabs, tabState.id === entryId ? tabState.tab : "overview");
	const selectTab = (tab: PluginDetailTabId): void => setTabState({ id: entryId, tab });
	const name = entry.displayName ?? entry.name;
	const description = entry.longDescription ?? entry.description;
	const versions = entry.versions ?? [];
	const installableVersions = upgradableVersions(versions, entry.installedVersion);
	const selection = picked?.key === versionsKey ? picked.version : null;
	const targetVersion = selection ?? installableVersions[0];
	// One version is not a choice: a repository with no tags only adds the
	// catalog and installed versions, and a single chip would be pure chrome.
	const showVersionList = entry.installed === true && versions.length > 1;
	const showUpgrade = entry.installed === true && (targetVersion !== undefined || entry.updateAvailable === true);
	return (
		<DialogFrame open={open} onClose={onClose} label={name} className="gui-dialog--shortcuts gui-marketplace-detail">
			<div className="gui-marketplace-detail-shell" data-action-busy={activeAction !== null ? "true" : "false"}>
				<header className="gui-marketplace-detail-header">
					<PluginIcon
						name={name}
						icon={entry.icon}
						size={52}
						status={entry.installed ? (entry.enabled === false ? "off" : "active") : undefined}
					/>
					<div className="gui-marketplace-detail-heading">
						<div className="gui-marketplace-detail-titleline">
							<h2>{name}</h2>
							<span className="gui-ext-item-tag">{t("peer.marketplaceSegmentCatalog")}</span>
							{entry.version && <span className="gui-ext-item-tag">v{entry.version}</span>}
						</div>
						{entry.description && <p>{entry.description}</p>}
					</div>
					<div className="gui-marketplace-detail-header-actions">
						{entry.installed && (
							<Switch
								checked={entry.enabled !== false}
								ariaLabel={`${entry.enabled === false ? "Enable" : "Disable"} ${name}`}
								disabled={busy}
								onChange={next => void onToggleEnabled(next)}
							/>
						)}
						<button type="button" className="gui-icon-btn" aria-label={t("settings.close")} onClick={onClose}>
							×
						</button>
					</div>
				</header>

				{tabs.length > 1 && (
					<div className="gui-plugin-tabs" role="tablist" aria-label={name}>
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
									id={`gui-mp-tab-${tab.id}`}
									aria-selected={selected}
									aria-controls={`gui-mp-panel-${tab.id}`}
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
					ref={scrollRef}
					className="gui-marketplace-detail-scroll"
					role={tabs.length > 1 ? "tabpanel" : undefined}
					id={`gui-mp-panel-${activeTab}`}
					aria-labelledby={tabs.length > 1 ? `gui-mp-tab-${activeTab}` : undefined}
				>
					{activeTab === "overview" && (
						<>
							{loading && (
								<p className="gui-marketplace-detail-loading" role="status">
									{t("marketplace.detailLoading")}
								</p>
							)}
							{error && (
								<div className="gui-ext-detail-loaderror" role="alert">
									{error}
								</div>
							)}
							{description && (
								<section className="gui-marketplace-detail-section">
									<h3>{t("peer.pluginDetailIntro")}</h3>
									<p className="gui-marketplace-detail-prose">{description}</p>
								</section>
							)}
							{showVersionList && (
								<section className="gui-marketplace-detail-section">
									<h3>{t("marketplace.versions")}</h3>
									<MarketplaceVersionChoice
										versions={versions}
										installedVersion={entry.installedVersion}
										selected={targetVersion ?? null}
										onSelect={version => setPicked({ key: versionsKey, version })}
										busy={busy}
									/>
								</section>
							)}
							{entry.capabilities && entry.capabilities.length > 0 && (
								<section className="gui-marketplace-detail-section">
									<h3>{t("peer.pluginDetailCapabilities")}</h3>
									<div className="gui-marketplace-detail-chips">
										{entry.capabilities.map(capability => (
											<span key={capability} className="gui-ext-item-tag">
												{capability}
											</span>
										))}
									</div>
								</section>
							)}
							<SuggestedPromptsList
								prompts={entry.suggestedPrompts}
								onApplyPrompt={onApplyPrompt}
								onApplied={onClose}
							/>
						</>
					)}
					{activeTab === "skills" && entry.skills && entry.skills.length > 0 && (
						<section className="gui-marketplace-detail-section">
							<h3>{t("peer.pluginDetailSkills")}</h3>
							<div className="gui-marketplace-skill-list">
								{entry.skills.map(skill => (
									<article key={skill.name} className="gui-marketplace-skill">
										<h4>{skill.name}</h4>
										<p>{skill.description}</p>
									</article>
								))}
							</div>
						</section>
					)}
				</div>

				<footer className="gui-marketplace-detail-footer">
					<div className="gui-marketplace-detail-meta">
						{entry.author && <span>{t("peer.pluginAuthorBy", { author: entry.author })}</span>}
						{entry.installedVersion && <span>v{entry.installedVersion}</span>}
						{entry.license && <span>{entry.license}</span>}
						<span>{entry.marketplace}</span>
					</div>
					<div className="gui-marketplace-detail-actions">
						{entry.homepage && (
							<button type="button" className="gui-btn" onClick={() => void openExternalUrl(entry.homepage!)}>
								{t("peer.pluginDetailHomepage")}
							</button>
						)}
						{entry.repository && (
							<button type="button" className="gui-btn" onClick={() => void openExternalUrl(entry.repository!)}>
								{t("peer.pluginDetailRepository")}
							</button>
						)}
						{!entry.installed && (
							<button
								type="button"
								className="gui-btn gui-btn-primary"
								disabled={busy}
								onClick={() => void onAction({ kind: "install", entry })}
							>
								{activeAction === "install" ? (
									<>
										<RefreshCw size={12} strokeWidth={2.2} className="gui-mp-spin" aria-hidden="true" />
										{t("peer.pluginInstalling")}
									</>
								) : (
									t("peer.pluginInstall")
								)}
							</button>
						)}
						{showUpgrade && (
							<button
								type="button"
								className="gui-btn gui-btn-primary"
								disabled={busy}
								onClick={() => void onAction({ kind: "upgrade", entry, targetVersion })}
							>
								<RefreshCw
									size={12}
									strokeWidth={2.2}
									className={activeAction === "upgrade" ? "gui-mp-spin" : undefined}
									aria-hidden="true"
								/>
								{activeAction === "upgrade"
									? t("peer.pluginUpgrading")
									: targetVersion !== undefined
										? t("marketplace.upgradeToVersion", { version: targetVersion })
										: t("peer.pluginUpgrade")}
							</button>
						)}
						{entry.installed && (
							<button
								type="button"
								className="gui-btn"
								disabled={busy}
								onClick={() => void onAction({ kind: "remove", entry })}
							>
								{activeAction === "remove" ? (
									<>
										<RefreshCw size={12} strokeWidth={2.2} className="gui-mp-spin" aria-hidden="true" />
										{t("peer.pluginRemoving")}
									</>
								) : (
									t("peer.pluginRemove")
								)}
							</button>
						)}
					</div>
				</footer>
			</div>
		</DialogFrame>
	);
}
