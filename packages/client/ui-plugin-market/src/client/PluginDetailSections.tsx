import type { RpcClient } from "@musepi/client-core";
import { Markdown, t, useLocale } from "@musepi/client-core";
import { dispatchDeepLink } from "@musepi/client-core/src/lib/deep-link/registry";
import { openExternalUrl } from "@musepi/client-core/src/lib/electron";
import { Disclosure, StackedMeter, type StackedMeterSegment } from "@musepi/client-ui-primitives";
import type { PluginStaticInventory, PluginStaticMetadata, PluginStaticSkillSummary } from "@musepi/pi-wire";
import { ChevronDown as ChevronDownIconData, ChevronRight as ChevronRightIconData } from "lucide";
import { ExternalLink, PanelRightOpen } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useEffect, useState } from "react";
import {
	type PluginContextUsage,
	resolvePanelOpenTarget,
	type RichCapabilityGroup,
	stripMarkdownFrontmatter,
} from "./plugin-detail-tabs";
import {
	markdownCacheGet as cacheGet,
	markdownCacheSet as cacheSet,
	parentDirOf,
	PluginMarkdownInspectorRow,
} from "./PluginCapabilityInspectors";

function formatNumber(n: number): string {
	return n.toLocaleString("en-US");
}

function DisclosureChevron({ open }: { open: boolean }): ReactNode {
	return (
		<MorphIcon
			icon={open ? ChevronDownIconData : ChevronRightIconData}
			size={13}
			spring="snappy"
			reducedMotion="user"
			className="gui-plugin-disclosure-chevron"
		/>
	);
}

/**
 * AGY-style Context Usage meter powered by `@musepi/client-ui-primitives`'s
 * `StackedMeter` + `Disclosure`. Shows exact measured token shares against
 * the 20,000-token extensions budget with bidirectional legend hover linkage.
 */
export function PluginContextUsageCard({ usage }: { usage: PluginContextUsage }): ReactNode {
	const [activeKey, setActiveKey] = useState<string | null>(null);
	const [detailsOpen, setDetailsOpen] = useState(false);

	if (usage.totalTokens <= 0) return null;

	const fillPercent = Math.min(100, Math.max(2.5, usage.percent));
	const segments: StackedMeterSegment[] = usage.categories.map(cat => ({
		key: cat.key,
		label: t(cat.labelKey),
		value: cat.tokens,
		formattedValue: `${formatNumber(cat.tokens)} token`,
		tone: cat.tone,
	}));

	return (
		<section className="gui-plugin-context-card">
			<div className="gui-plugin-context-head">
				<span className="gui-plugin-context-title">{t("tools.pluginContextUsage")}</span>
				<span className="gui-plugin-context-total">
					{t("tools.pluginContextUsageTokens", { count: formatNumber(usage.totalTokens) })}
				</span>
			</div>
			<div className="gui-plugin-context-meta">
				<span className="gui-plugin-context-ratio">
					{t("tools.pluginContextUsageOfBudget", {
						used: formatNumber(usage.totalTokens),
						budget: formatNumber(usage.budgetTokens),
						percent: usage.percent.toFixed(1),
					})}
				</span>
			</div>
			<div className="gui-plugin-context-track">
				<div className="gui-plugin-context-fill" style={{ width: `${fillPercent}%` }}>
					<StackedMeter
						segments={segments}
						activeKey={activeKey}
						onHoverKey={setActiveKey}
						size="md"
						ariaLabel={t("tools.pluginContextUsage")}
					/>
				</div>
			</div>
			<div className="gui-plugin-context-legend">
				{usage.categories.map(cat => {
					const share = Math.round((cat.tokens / usage.budgetTokens) * 1000) / 10;
					const highlighted = activeKey === cat.key;
					const dimmed = activeKey !== null && !highlighted;
					return (
						<span
							key={cat.key}
							className="gui-plugin-context-legend-item"
							data-tone={cat.tone}
							data-active={highlighted ? "true" : undefined}
							data-dimmed={dimmed ? "true" : undefined}
							onMouseEnter={() => setActiveKey(cat.key)}
							onMouseLeave={() => setActiveKey(null)}
						>
							<span className="gui-plugin-context-dot" data-tone={cat.tone} aria-hidden="true" />
							<span>{t(cat.labelKey)}</span>
							<span className="gui-plugin-context-legend-val">
								{formatNumber(cat.tokens)} · {share.toFixed(1)}%
							</span>
						</span>
					);
				})}
			</div>
			{usage.totalItemCount > 0 && (
				<Disclosure
					open={detailsOpen}
					onOpenChange={setDetailsOpen}
					className="gui-plugin-context-disclosure"
					summaryClassName="gui-plugin-context-disclosure-btn"
					summary={
						<>
							<DisclosureChevron open={detailsOpen} />
							<span>
								{detailsOpen
									? t("tools.pluginContextUsageHideDetails")
									: t("tools.pluginContextUsageShowDetails", { count: usage.totalItemCount })}
							</span>
						</>
					}
				>
					<div className="gui-plugin-context-breakdown">
						{usage.categories.map(cat =>
							cat.items.map(item => (
								<div key={`${cat.key}:${item.name}`} className="gui-plugin-context-breakdown-row">
									<span className="gui-plugin-context-dot" data-tone={cat.tone} aria-hidden="true" />
									<code className="gui-plugin-context-breakdown-name">{item.name}</code>
									<span className="gui-plugin-context-breakdown-cat">{t(cat.labelKey)}</span>
									<span className="gui-plugin-context-breakdown-val">{formatNumber(item.tokens)}</span>
								</div>
							)),
						)}
					</div>
				</Disclosure>
			)}
		</section>
	);
}

/** Lazy-loaded README.md / README.zh-CN.md editorial section. */
export function PluginReadmeSection({
	metadata,
	rpc,
}: {
	metadata?: PluginStaticMetadata | null;
	rpc: RpcClient | null;
}): ReactNode {
	const locale = useLocale();
	const targetPath =
		locale.toLowerCase().startsWith("zh") && metadata?.readmePathZh
			? metadata.readmePathZh
			: (metadata?.readmePath ?? metadata?.readmePathZh);
	const [content, setContent] = useState<string | null>(() => (targetPath ? (cacheGet(targetPath) ?? null) : null));

	useEffect(() => {
		if (!targetPath || !rpc) {
			setContent(null);
			return;
		}
		const cached = cacheGet(targetPath);
		if (cached !== undefined) {
			setContent(cached);
			return;
		}
		let alive = true;
		void rpc
			.request<{ content: string | null }>("fs.read", { path: targetPath })
			.then(res => {
				const text = res?.content ? stripMarkdownFrontmatter(res.content) : null;
				cacheSet(targetPath, text);
				if (alive) setContent(text);
			})
			.catch(() => {
				if (alive) setContent(null);
			});
		return () => {
			alive = false;
		};
	}, [targetPath, rpc]);

	if (!content) return null;

	return (
		<section className="gui-plugin-readme-section">
			<div className="gui-plugin-section-head">
				<span className="gui-ext-detail-label">{t("tools.pluginReadmeSection")}</span>
			</div>
			<div className="gui-plugin-readme">
				<Markdown text={content} basePath={targetPath ? parentDirOf(targetPath) : undefined} allowHtml />
			</div>
		</section>
	);
}

function SkillRow({ skill, rpc }: { skill: PluginStaticSkillSummary; rpc: RpcClient | null }): ReactNode {
	return (
		<PluginMarkdownInspectorRow
			name={skill.name}
			displayPrefix="/"
			description={skill.description}
			filePath={skill.filePath}
			tokens={skill.indexTokens}
			rpc={rpc}
			fallbackRead={
				rpc ? () => rpc.request<{ content: string | null }>("skills.read", { name: skill.name }) : undefined
			}
		/>
	);
}

/** Rich expandable skill list backed by `skillDetails` or bare declared skill names. */
export function PluginSkillsList({
	declared,
	rpc,
}: {
	declared?: PluginStaticInventory | null;
	rpc: RpcClient | null;
}): ReactNode {
	const list: readonly PluginStaticSkillSummary[] =
		declared?.skillDetails && declared.skillDetails.length > 0
			? declared.skillDetails
			: (declared?.items.skills ?? []).map(name => ({ name }));

	if (list.length === 0) {
		if ((declared?.counts.skills ?? 0) > 0) {
			return (
				<div className="gui-ext-plugins-desc">
					{t("tools.pluginGroupDeclaredCount", { count: declared!.counts.skills })}
				</div>
			);
		}
		return null;
	}

	return (
		<div className="gui-plugin-cap-list">
			{list.map(skill => (
				<SkillRow key={skill.name} skill={skill} rpc={rpc} />
			))}
		</div>
	);
}

/** Descriptive capability groups (UI Plugins, Tools, Commands, Rules, etc.). */
export function PluginRichGroupList({
	groups,
	defaultCollapseTechnical = true,
	rpc = null,
	onClose,
}: {
	groups: readonly RichCapabilityGroup[];
	defaultCollapseTechnical?: boolean;
	rpc?: RpcClient | null;
	onClose?: () => void;
}): ReactNode {
	return (
		<>
			{groups.map(group => {
				const count = group.items.length > 0 ? group.items.length : (group.declaredCount ?? 0);
				const hasDescriptions = group.items.some(item => item.description || item.label || item.filePath);
				const shouldCollapse =
					defaultCollapseTechnical && group.technical === true && group.items.length > 4 && !hasDescriptions;
				return (
					<PluginCapabilityGroup
						key={group.id}
						group={group}
						count={count}
						hasDescriptions={hasDescriptions}
						defaultOpen={!shouldCollapse}
						rpc={rpc}
						onClose={onClose}
					/>
				);
			})}
		</>
	);
}

function PluginCapabilityGroup({
	group,
	count,
	hasDescriptions,
	defaultOpen,
	rpc,
	onClose,
}: {
	group: RichCapabilityGroup;
	count: number;
	hasDescriptions: boolean;
	defaultOpen: boolean;
	rpc: RpcClient | null;
	onClose?: () => void;
}): ReactNode {
	const [open, setOpen] = useState(defaultOpen);
	return (
		<section className="gui-plugin-cap-section">
			<Disclosure
				open={open}
				onOpenChange={setOpen}
				summaryClassName="gui-plugin-cap-group-head"
				summary={
					<>
						<DisclosureChevron open={open} />
						<span className="gui-plugin-cap-group-title">{t(group.labelKey)}</span>
						{count > 0 && <span className="gui-plugin-tab-count">{count}</span>}
					</>
				}
			>
				{group.items.length > 0 ? (
					hasDescriptions ? (
						<div className="gui-plugin-cap-list">
							{group.items.map(item => {
								if (item.filePath) {
									return (
										<PluginMarkdownInspectorRow
											key={item.key}
											name={item.name}
											description={item.description}
											filePath={item.filePath}
											tokens={item.tokens}
											rpc={rpc}
										/>
									);
								}
								const openTarget = resolvePanelOpenTarget(item.name);
								return (
									<div key={item.key} className="gui-plugin-cap-row">
										<div className="gui-plugin-cap-row-head">
											<span
												className={`gui-plugin-cap-name${item.warn ? " gui-plugin-cap-name--warn" : ""}`}
											>
												{item.label ? item.label : <code>{item.name}</code>}
											</span>
											{item.label && <code className="gui-plugin-cap-code">{item.name}</code>}
											{item.badge === "unhosted" && (
												<span className="gui-ext-item-tag gui-ext-item-tag--err">
													{t("tools.pluginGroupUnhosted")}
												</span>
											)}
											{item.badge === "on-demand" && (
												<span className="gui-ext-item-tag">{t("tools.pluginAvailabilityOnDemand")}</span>
											)}
											{item.badge === "always" && (
												<span className="gui-ext-item-tag">{t("tools.pluginAvailabilityAlways")}</span>
											)}
											{typeof item.tokens === "number" && item.tokens > 0 && (
												<span className="gui-plugin-cap-tokens">~{item.tokens} tok</span>
											)}
											{openTarget && !item.warn && (
												<button
													type="button"
													className="gui-btn gui-btn--sm gui-plugin-ui-open-btn"
													onClick={() => {
														dispatchDeepLink(`app://panel/${openTarget.panelId}?focus=1`);
														onClose?.();
													}}
												>
													<PanelRightOpen size={12} aria-hidden="true" />
													<span>{t("marketplace.pluginOpenInSidebar")}</span>
												</button>
											)}
										</div>
										{item.description ? <div className="gui-plugin-cap-desc">{item.description}</div> : null}
									</div>
								);
							})}
						</div>
					) : (
						<div className="gui-plugin-named-list">
							{group.items.map(item => {
								const openTarget = resolvePanelOpenTarget(item.name);
								if (openTarget && !item.warn) {
									return (
										<button
											key={item.key}
											type="button"
											className="gui-plugin-named-chip gui-plugin-named-chip--action"
											title={t("marketplace.pluginOpenInSidebar")}
											onClick={() => {
												dispatchDeepLink(`app://panel/${openTarget.panelId}?focus=1`);
												onClose?.();
											}}
										>
											<span>{item.name}</span>
											<PanelRightOpen size={11} aria-hidden="true" />
										</button>
									);
								}
								return (
									<span
										key={item.key}
										className={`gui-plugin-named-chip${item.warn ? " gui-plugin-named-chip--warn" : ""}`}
									>
										{item.warn ? `${item.name} (${t("tools.pluginGroupUnhosted")})` : item.name}
									</span>
								);
							})}
						</div>
					)
				) : group.declaredCount ? (
					<div className="gui-ext-plugins-desc">
						{t("tools.pluginGroupDeclaredCount", { count: group.declaredCount })}
					</div>
				) : null}
			</Disclosure>
		</section>
	);
}

/** Compact overview preview disclosures for skills, UI plugins, agents, hooks, and tools. */
export function PluginOverviewCapabilities({
	declared,
	uiGroups,
	rulesGroups,
	onJumpTab,
}: {
	declared?: PluginStaticInventory | null;
	uiGroups: readonly RichCapabilityGroup[];
	rulesGroups: readonly RichCapabilityGroup[];
	onJumpTab(tab: "skills" | "ui" | "agents" | "hooks" | "rules"): void;
}): ReactNode {
	const skills: readonly PluginStaticSkillSummary[] =
		declared?.skillDetails && declared.skillDetails.length > 0
			? declared.skillDetails
			: (declared?.items.skills ?? []).map(name => ({ name }));
	const agents =
		declared?.agentDetails && declared.agentDetails.length > 0
			? declared.agentDetails
			: (declared?.items.agents ?? []).map(name => ({ name, description: undefined }));
	const hooks =
		declared?.hookDetails && declared.hookDetails.length > 0
			? declared.hookDetails
			: (declared?.items.hooks ?? []).map(name => ({ name, command: undefined }));
	const primaryUi = uiGroups.filter(g => !g.technical).flatMap(g => g.items);
	const primaryRules = rulesGroups
		.filter(
			g =>
				g.id === "runtime-tools" ||
				g.id === "declared-commands" ||
				g.id === "runtime-commands" ||
				g.id === "declared-rules",
		)
		.flatMap(g => g.items);

	if (
		skills.length === 0 &&
		primaryUi.length === 0 &&
		agents.length === 0 &&
		hooks.length === 0 &&
		primaryRules.length === 0
	) {
		return null;
	}

	return (
		<div className="gui-plugin-overview-caps">
			{skills.length > 0 && (
				<OverviewPreviewBlock
					title={t("tools.pluginTabSkills")}
					count={skills.length}
					rows={skills.slice(0, 4).map(s => ({ key: s.name, name: `/${s.name}`, desc: s.description }))}
					onViewAll={() => onJumpTab("skills")}
				/>
			)}
			{primaryUi.length > 0 && (
				<OverviewPreviewBlock
					title={t("tools.pluginTabUi")}
					count={primaryUi.length}
					rows={primaryUi.slice(0, 4).map(i => ({ key: i.key, name: i.label ?? i.name, desc: i.description }))}
					onViewAll={() => onJumpTab("ui")}
				/>
			)}
			{agents.length > 0 && (
				<OverviewPreviewBlock
					title={t("marketplace.pluginTabAgents")}
					count={agents.length}
					rows={agents.slice(0, 4).map(a => ({ key: a.name, name: a.name, desc: a.description }))}
					onViewAll={() => onJumpTab("agents")}
				/>
			)}
			{hooks.length > 0 && (
				<OverviewPreviewBlock
					title={t("marketplace.pluginTabHooks")}
					count={hooks.length}
					rows={hooks.slice(0, 4).map((h, i) => ({ key: `${h.name}:${i}`, name: h.name, desc: h.command }))}
					onViewAll={() => onJumpTab("hooks")}
				/>
			)}
			{primaryRules.length > 0 && (
				<OverviewPreviewBlock
					title={t("tools.pluginTabRules")}
					count={primaryRules.length}
					rows={primaryRules.slice(0, 4).map(i => ({ key: i.key, name: i.label ?? i.name, desc: i.description }))}
					onViewAll={() => onJumpTab("rules")}
				/>
			)}
		</div>
	);
}

function OverviewPreviewBlock({
	title,
	count,
	rows,
	onViewAll,
}: {
	title: string;
	count: number;
	rows: readonly { key: string; name: string; desc?: string }[];
	onViewAll(): void;
}): ReactNode {
	const [open, setOpen] = useState(true);
	return (
		<section className="gui-plugin-cap-section">
			<Disclosure
				open={open}
				onOpenChange={setOpen}
				summaryClassName="gui-plugin-cap-group-head"
				summary={
					<>
						<DisclosureChevron open={open} />
						<span className="gui-plugin-cap-group-title">{title}</span>
						<span className="gui-plugin-tab-count">{count}</span>
						{count > 0 && (
							<span
								role="button"
								tabIndex={0}
								className="gui-plugin-cap-more"
								onClick={e => {
									e.stopPropagation();
									onViewAll();
								}}
								onKeyDown={e => {
									if (e.key === "Enter" || e.key === " ") {
										e.preventDefault();
										e.stopPropagation();
										onViewAll();
									}
								}}
							>
								{t("tools.pluginViewAllTab")}
							</span>
						)}
					</>
				}
			>
				<div className="gui-plugin-overview-rows">
					{rows.map(row => (
						<div key={row.key} className="gui-plugin-overview-row">
							<span className="gui-plugin-overview-row-name">{row.name}</span>
							{row.desc ? <span className="gui-plugin-overview-row-desc">{row.desc}</span> : null}
						</div>
					))}
				</div>
			</Disclosure>
		</section>
	);
}

/** Clean AGY-style metadata footer with collapsible technical details. */
export function PluginMetadataFooter({
	developer,
	authorUrl,
	version,
	license,
	runtimeText,
	runtimeRunning,
	homepage,
	repository,
	technicalRows,
}: {
	developer: string;
	authorUrl?: string;
	version?: string;
	license?: string;
	runtimeText?: string;
	runtimeRunning?: boolean;
	homepage?: string;
	repository?: string;
	technicalRows?: readonly { readonly key: string; readonly value: string; readonly mono?: boolean }[];
}): ReactNode {
	const [techOpen, setTechOpen] = useState(false);

	return (
		<footer className="gui-plugin-meta-footer">
			<dl className="gui-plugin-meta-grid">
				<div>
					<dt>{t("tools.pluginDeveloper")}</dt>
					<dd>
						{authorUrl ? (
							<button
								type="button"
								className="gui-plugin-meta-link"
								onClick={() => void openExternalUrl(authorUrl)}
							>
								<span>{developer}</span>
								<ExternalLink size={11} aria-hidden="true" />
							</button>
						) : (
							developer
						)}
					</dd>
				</div>
				{version ? (
					<div>
						<dt>{t("tools.version")}</dt>
						<dd>
							<code>{version}</code>
						</dd>
					</div>
				) : null}
				{license ? (
					<div>
						<dt>{t("tools.pluginLicense")}</dt>
						<dd>{license}</dd>
					</div>
				) : null}
				{runtimeText ? (
					<div>
						<dt>{t("tools.extRuntimeStatus")}</dt>
						<dd className="gui-plugin-meta-runtime">
							{runtimeRunning !== undefined && (
								<span
									className={`gui-ext-runtime-dot${runtimeRunning ? " gui-ext-runtime-dot--running" : " gui-ext-runtime-dot--stopped"}`}
								/>
							)}
							{runtimeText}
						</dd>
					</div>
				) : null}
			</dl>
			{(homepage || repository) && (
				<div className="gui-plugin-meta-links">
					{homepage && (
						<button type="button" className="gui-plugin-meta-link" onClick={() => void openExternalUrl(homepage)}>
							<span>{t("peer.pluginDetailHomepage")}</span>
							<ExternalLink size={12} aria-hidden="true" />
						</button>
					)}
					{repository && (
						<button
							type="button"
							className="gui-plugin-meta-link"
							onClick={() => void openExternalUrl(repository)}
						>
							<span>{t("peer.pluginDetailRepository")}</span>
							<ExternalLink size={12} aria-hidden="true" />
						</button>
					)}
				</div>
			)}
			{technicalRows && technicalRows.length > 0 && (
				<Disclosure
					open={techOpen}
					onOpenChange={setTechOpen}
					className="gui-plugin-tech-disclosure"
					summaryClassName="gui-plugin-context-disclosure-btn"
					summary={
						<>
							<DisclosureChevron open={techOpen} />
							<span>{t("tools.pluginTechnicalInfo")}</span>
						</>
					}
				>
					<dl className="gui-plugin-facts">
						{technicalRows.map(row => (
							<div key={row.key}>
								<dt>{row.key}</dt>
								<dd>{row.mono ? <code>{row.value}</code> : row.value}</dd>
							</div>
						))}
					</dl>
				</Disclosure>
			)}
		</footer>
	);
}
