import type { RpcClient } from "@musepi/client-core";
import { t, useScrollShadow } from "@musepi/client-core";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import type { ExtensionItem } from "@musepi/client-core/src/lib/slot-registry";
import { VoiceInputDevicePicker } from "@musepi/client-ui-composer/src/composer/VoiceInputDevicePicker";
import { kindGlyph, PluginIcon } from "@musepi/client-ui-plugin-market/src/client/PluginIcon";
import { DialogFrame, HeightMorph, Icon, ScrollEdgeBlur } from "@musepi/client-ui-primitives";
import { Switch } from "@musepi/client-ui-settings-form";
import {
	hiddenTiersFromComponents,
	SpeechModelPicker,
	STT_COMPONENT_TIERS,
	TIER_META,
	TTS_COMPONENT_TIERS,
	TTS_TIER_META,
} from "@musepi/client-ui-settings-form/src/client/voice-model-picker";
import { isSttDownloadEvent, isTtsDownloadEvent } from "@musepi/pi-wire";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
	buildPluginAccounts,
	buildRichRulesGroups,
	buildRichUiGroups,
	computePluginContextUsage,
	matchPluginMcpServers,
	type PluginDetailTabId,
	resolveActiveTab,
	resolvePluginDetailTabs,
} from "./plugin-detail-tabs";
import { PluginAccountsPanel, PluginAuthRequiredBanner } from "./PluginAccountsPanel";
import {
	dispatchPluginFixPrompt,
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
import {
	builtinDescription,
	builtinDisplayName,
	builtinText,
	PluginManifestSections,
	pluginStateLabel,
	sourceLevelLabel,
} from "./UnifiedPluginsView";
import { usePluginMcpStatus } from "./use-plugin-mcp-status";

/**
 * 插件详情液态玻璃弹层（dsh 插件详情页 parity，交互形态按小袁总决策
 * 从「跳转页面」改为「弹出浮层」，浮层本身日后可插件化）：
 * 标题（图标 + 显示名 + kind/来源标签 + 状态点）、ID + 描述、
 * 触发词 / 来源 / 路径、dsh「包含的组件」段——每个 entry 组件有独立
 * fiber，开关写入 disabledExtensionComponents，禁用后对应注册随 fiber 回收、
 * 清单配置表单与资源卡（PluginManifestSections 单一权威复用）。
 *
 * 语音包（stt / tts）的模型/音色字段不用裸下拉渲染，
 * 内嵌与设置页完全相同的 SpeechModelPicker 卡片（同一组件、同一
 * 下载通道、同一存储——双入口零漂移），其余字段才进通用表单。
 *
 * DialogFrame 常驻挂载由 open 驱动（GUI 规范：条件挂载会杀死退场动画）。
 */

/** 语音单元内由模型选择器卡片承载、不再进通用配置表单的设置键。 */
const VOICE_PICKER_KEYS: Record<string, readonly string[]> = {
	stt: ["stt.modelName"],
	tts: ["tts.localModel", "tts.localVoice"],
};

function VoiceModelPicker({
	item,
	rpc,
	open,
}: {
	item: ExtensionItem;
	rpc: RpcClient | null;
	open: boolean;
}): ReactNode {
	// 组件开关实时过滤：引擎组件停用 → 对应档位立即从选择器消失（与设置页
	// 同一 helper / 同一存储；item 来自全局 registry 单例，拨开关后经
	// extensions.changed 重拉，弹层内选择器同帧跟随）。
	if (item.id === "stt") {
		return (
			<div className="gui-ext-detail-section">
				<SpeechModelPicker
					rpc={rpc}
					titleKey="speech recognition model"
					radioName="stt-model-dialog"
					statusMethod="stt.modelStatus"
					downloadMethod="stt.modelDownload"
					settingsKey="stt.modelName"
					meta={TIER_META}
					isDownloadEvent={isSttDownloadEvent}
					autoFetchOnSelect
					hiddenTiers={hiddenTiersFromComponents(item.components, STT_COMPONENT_TIERS)}
				/>
				<div className="gui-settings-row">
					<div>
						<div className="gui-settings-row-label">{t("settings.voiceInputDevice")}</div>
						<div className="gui-settings-row-desc">{t("settings.voiceInputDeviceHint")}</div>
					</div>
					<VoiceInputDevicePicker active={open} />
				</div>
			</div>
		);
	}
	if (item.id === "tts") {
		return (
			<div className="gui-ext-detail-section">
				<SpeechModelPicker
					rpc={rpc}
					titleKey="speech synthesis model"
					radioName="tts-model-dialog"
					statusMethod="tts.modelStatus"
					downloadMethod="tts.modelDownload"
					settingsKey="tts.localModel"
					voiceSettingsKey="tts.localVoice"
					meta={TTS_TIER_META}
					isDownloadEvent={isTtsDownloadEvent}
					autoFetchOnSelect={false}
					hiddenTiers={hiddenTiersFromComponents(item.components, TTS_COMPONENT_TIERS)}
				/>
			</div>
		);
	}
	return null;
}

/** 兼容性归因段（回退保护②）：incompatible 给结构化证据 + 豁免授予入口
 *  （知情确认 → extensions.setVersionExemption，授予需 acceptRisk），
 *  exempted 如实标注 + 可撤销。豁免键用判定面里的 manifest name@version
 *  （与宿主判定同源，不是发现路径短名）。 */
function CompatibilitySection({
	item,
	rpc,
	onError,
}: {
	item: ExtensionItem;
	rpc: RpcClient | null;
	onError(m: string | null): void;
}): ReactNode {
	const { confirm } = useConfirm();
	const [busy, setBusy] = useState(false);
	const gate = item.compatibility;
	if (!gate) return null;

	const packageKey = `${gate.plugin.name}@${gate.plugin.version}`;
	const call = (enabled: boolean, acceptRisk: boolean): void => {
		if (!rpc || busy) return;
		setBusy(true);
		void rpc
			.request("extensions.setVersionExemption", {
				package: packageKey,
				runtimeVersion: gate.runtimeVersion,
				enabled,
				acceptRisk,
			})
			.then(() => onError(null))
			.catch((err: unknown) =>
				onError(`${t("tools.extCompatibilityGrantFailed")}: ${err instanceof Error ? err.message : String(err)}`),
			)
			.finally(() => setBusy(false));
		// daemon 扇出 extensions.changed → registry 重拉，标注自动刷新。
	};

	const grant = (): void => {
		void confirm(
			t("tools.extCompatibilityGrantConfirm", { name: packageKey, version: gate.runtimeVersion }),
			t("tools.extCompatibilityGrantLabel"),
		).then(ok => {
			if (ok) call(true, true);
		});
	};
	const revoke = (): void => {
		void confirm(t("tools.extCompatibilityRevokeConfirm", { name: packageKey })).then(ok => {
			if (ok) call(false, false);
		});
	};

	const peers = Object.entries(gate.unmetPeers);
	return (
		<div className="gui-ext-detail-section">
			<div
				className={`gui-ext-compat${gate.status === "exempted" ? " gui-ext-compat--exempted" : " gui-ext-compat--blocked"}`}
			>
				<div className="gui-ext-compat-head">
					<Icon name="alert" className="h-3.5 w-3.5 shrink-0" />
					<span>
						{gate.code === "malformed-manifest"
							? t("tools.extCompatibilityMalformed")
							: gate.status === "exempted"
								? t("tools.extCompatibilityExempted")
								: t("tools.extCompatibilityIncompatible")}
					</span>
					<span className="gui-ext-item-tag">{packageKey}</span>
				</div>
				{peers.length > 0 ? (
					<div className="gui-ext-compat-peers">
						<div className="gui-ext-compat-peers-label">{t("tools.extCompatibilityUnmetPeers")}</div>
						{peers.map(([name, range]) => (
							<div key={name} className="gui-ext-compat-peer">
								<span>{t("tools.extCompatibilityPeerLine", { name, range })}</span>
							</div>
						))}
					</div>
				) : null}
				{gate.detail ? <div className="gui-ext-compat-detail">{gate.detail}</div> : null}
				<div className="gui-ext-compat-runtime">
					{t("tools.extCompatibilityRuntime", { version: gate.runtimeVersion })}
				</div>
				{gate.status === "exempted" ? (
					<button type="button" className="gui-btn gui-btn--sm" disabled={busy || !rpc} onClick={revoke}>
						{t("tools.extCompatibilityRevoke")}
					</button>
				) : (
					<button type="button" className="gui-btn gui-btn--sm" disabled={busy || !rpc} onClick={grant}>
						{t("tools.extCompatibilityGrant")}
					</button>
				)}
			</div>
		</div>
	);
}

/** Component counts for the section header: 运行中 = parent live and enabled. */
export function componentCounts(
	components: readonly { enabled: boolean }[],
	parentActive: boolean,
): { total: number; running: number; stopped: number } {
	const running = components.filter(c => parentActive && c.enabled).length;
	return { total: components.length, running, stopped: components.length - running };
}

function ComponentsSection({
	item,
	rpc,
	onError,
}: {
	item: ExtensionItem;
	rpc: RpcClient | null;
	onError(m: string | null): void;
}): ReactNode {
	const [busy, setBusy] = useState<string | null>(null);
	if (!item.components || item.components.length === 0) return null;
	const parentActive = item.state === "active" && !item.loadError;

	const toggle = (componentId: string, enabled: boolean): void => {
		if (!rpc || busy) return;
		setBusy(componentId);
		void rpc
			.request("extensions.setComponentEnabled", { id: item.id, component: componentId, enabled })
			.then(() => onError(null))
			.catch((err: unknown) =>
				onError(`${t("tools.extComponentToggleFailed")}: ${err instanceof Error ? err.message : String(err)}`),
			)
			.finally(() => setBusy(null));
		// daemon 广播 extensions.changed → registry 单例重拉，不本地乐观更新。
	};

	const counts = componentCounts(item.components, parentActive);
	return (
		<div className="gui-ext-detail-section">
			<div className="gui-ext-detail-label">
				{t("tools.extPluginComponents")} ·{" "}
				{t("tools.extComponentsSummary", { total: counts.total, running: counts.running, stopped: counts.stopped })}
			</div>
			<div className="gui-plugin-components">
				{item.components.map(c => {
					// 组件名/描述同 builtin 覆盖模式：daemon 英文原文,GUI 按
					// `ext builtin <name> component <id>[ desc]` 键查译文。
					const title =
						(item.builtin ? builtinText(`ext builtin ${item.name} component ${c.id}`) : null) ??
						c.label ??
						c.name;
					const description =
						(item.builtin ? builtinText(`ext builtin ${item.name} component ${c.id} desc`) : null) ??
						c.description;
					const effective = parentActive && c.enabled;
					return (
						<div key={c.id} className="gui-plugin-component-row">
							<PluginIcon name={title} icon={c.icon ?? kindGlyph(item.kind)} size={30} />
							<div className="min-w-0 flex-1">
								<div className="gui-plugin-component-name">{title}</div>
								{description ? <div className="gui-plugin-component-desc">{description}</div> : null}
								<div className="gui-plugin-component-meta">
									<code>{c.id}</code>
									{c.packageName ? <span>@{c.packageName}</span> : null}
								</div>
								{!parentActive && c.enabled ? (
									<div className="gui-plugin-component-denied">{t("tools.extComponentParentDisabled")}</div>
								) : !c.enabled && c.disabledReason ? (
									<div className="gui-plugin-component-denied">{t("tools.extComponentDenied")}</div>
								) : null}
								{c.runtime && c.runtime.fiberState !== "ACTIVE" ? (
									<div className="gui-plugin-component-runtime">
										{t("tools.extFiberState")} {c.runtime.fiberState}
										{c.runtime.effects > 0 ? ` · ${c.runtime.effects}` : null}
									</div>
								) : null}
							</div>
							<span className={`gui-ext-dot${effective ? "" : " gui-ext-dot--off"}`} />
							{c.canToggle && (
								<Switch
									checked={effective}
									ariaLabel={`${t("tools.pluginEnable")} ${title}`}
									size="sm"
									disabled={busy === c.id || !parentActive}
									onChange={next => toggle(c.id, next)}
								/>
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}

function renderNamedChips(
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

export function PluginDetailDialog({
	open,
	onClose,
	item,
	rpc,
	onError,
	onToggle,
	onApplyPrompt,
	toggleBusy,
}: {
	open: boolean;
	onClose(): void;
	item: ExtensionItem | null;
	rpc: RpcClient | null;
	/** 组件开关错误出口（弹层内横幅）。 */
	onError(message: string | null): void;
	/** 条目整体启停（与插件包开关同一 RPC：extensions.setEnabled）。
	 *  缺省 = 只读条目（无禁用语义），不渲染总开关。 */
	onToggle?(item: ExtensionItem): void;
	onApplyPrompt?: (text: string) => void;
	/** 总开关忙碌中（父级同一把锁，防连点）。 */
	toggleBusy?: boolean;
}): ReactNode {
	const pickerKeys = item ? VOICE_PICKER_KEYS[item.id] : undefined;
	const filteredItem =
		item && pickerKeys && item.config
			? { ...item, config: item.config.filter(f => !pickerKeys.includes(f.key)) }
			: item;
	// 只读条目（主题包/渲染器包：禁用不改变运行时）不渲染死开关——与卡片
	// 行同一判据，一个条目在列表和详情里的可管性必须一致。
	const canToggle = item?.readonly !== true && onToggle !== undefined;
	// Banner load failure falls back to the icon head row (no empty frame).
	const [bannerFailedFor, setBannerFailedFor] = useState<string | null>(null);
	const pluginId = item?.id ?? "";
	const [tabState, setTabState] = useState<{ id: string; tab: PluginDetailTabId }>({
		id: pluginId,
		tab: "overview",
	});
	const bodyRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(bodyRef);
	const hasVoicePicker = item?.id === "stt" || item?.id === "tts";
	const hasManifestConfig = Boolean(
		filteredItem && (filteredItem.config?.length || item?.configErrors?.length || item?.resources),
	);
	const hasDeclaredMcp = (item?.declared?.items.mcpServers.length ?? 0) > 0;
	const includesConnector = Boolean(item?.declared?.items.mcpServers.some(n => n.startsWith("connector:")));
	const { servers: liveMcpServers, refresh: refreshMcpStatus } = usePluginMcpStatus(rpc, open && hasDeclaredMcp, {
		includeCatalog: includesConnector,
	});
	const mcpMatch = item
		? matchPluginMcpServers(
				item.declared?.items.mcpServers,
				item.declared?.mcpDetails,
				liveMcpServers,
				item.state === "active" && !item.loadError,
			)
		: { servers: [], errorCount: 0, authRequiredCount: 0, hasError: false, hasAuthWarning: false };
	const accounts = item ? buildPluginAccounts(mcpMatch) : [];
	const authRequiredCount = accounts.filter(a => a.needsAuth).length;
	const activeRuntime = item?.state === "active" ? item.runtimeInventory : null;
	const tabs = item
		? resolvePluginDetailTabs({
				declared: item.declared,
				runtimeInventory: item.runtimeInventory,
				componentsCount: item.components?.length ?? 0,
				hasConfig: hasVoicePicker || hasManifestConfig,
				accountsCount: accounts.length,
				accountsNeedsAuth: authRequiredCount > 0,
				mcpHasError: mcpMatch.hasError,
				mcpHasAuthWarning: mcpMatch.hasAuthWarning,
			})
		: [];
	const activeTab = resolveActiveTab(tabs, tabState.id === pluginId ? tabState.tab : "overview");
	const selectTab = (tab: PluginDetailTabId): void => setTabState({ id: pluginId, tab });
	useEffect(() => {
		if (bodyRef.current) bodyRef.current.scrollTop = 0;
	}, [pluginId, activeTab]);
	const uiGroups = item ? buildRichUiGroups(item.declared, activeRuntime) : [];
	const rulesGroups = item ? buildRichRulesGroups(item.declared, activeRuntime) : [];
	const contextUsage = item ? computePluginContextUsage(item.declared, activeRuntime) : null;
	const metadata = item?.declared?.metadata;
	const technicalRows: Array<{ key: string; value: string; mono?: boolean }> = item
		? [
				{ key: t("tools.extFullName"), value: item.id, mono: true },
				{
					key: t("tools.extConfigurationStatus"),
					value:
						item.enabledInPresets && item.enabledInPresets.length > 0
							? t("tools.extPresetProvidedDetail")
							: pluginStateLabel(item),
				},
				...(item.enabledInPresets && item.enabledInPresets.length > 0
					? [{ key: t("tools.extEnabled"), value: item.enabledInPresets.join(" · ") }]
					: []),
				...(item.trigger ? [{ key: t("tools.trigger"), value: item.trigger, mono: true }] : []),
				...(item.activation
					? [{ key: t("tools.extActivationCondition"), value: item.activation.key, mono: true }]
					: []),
				{
					key: t("tools.source"),
					value: t("tools.viaWithProviderWithLevel", {
						provider: item.source.providerName,
						level: sourceLevelLabel(item.source.provider, item.source.level),
					}),
				},
				{ key: t("tools.skillKvPath"), value: item.path, mono: true },
			]
		: [];
	return (
		<DialogFrame
			open={open}
			onClose={onClose}
			label={t("tools.extPluginDetails")}
			className="gui-plugin-dialog gui-plugin-dialog--module"
		>
			{item && filteredItem && (
				<>
					<div className="gui-dialog-head gui-plugin-dialog-head">
						<PluginIcon
							name={builtinDisplayName(item)}
							icon={item.icon ?? kindGlyph(item.kind)}
							size={36}
							status={
								item.loadError
									? "error"
									: item.state === "active"
										? "active"
										: item.state === "shadowed"
											? "shadowed"
											: "off"
							}
						/>
						<div className="gui-plugin-dialog-titlewrap">
							<span className="gui-plugin-dialog-title">{builtinDisplayName(item)}</span>
							<span className="gui-plugin-dialog-badges">
								<span className="gui-ext-item-tag">{item.id}</span>
								{item.version && <span className="gui-ext-item-tag">{`v${item.version}`}</span>}
								{item.experimental && (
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
						{/* 整体启停：与插件包详情、能力清单行同一个开关语义
						 *  （extensions.setEnabled）。头部收一个总闸，避免它在
						 *  状态行与组件段之间重复出现。 */}
						{canToggle && (
							<Switch
								checked={item.state === "active"}
								ariaLabel={`${t("tools.pluginEnable")} ${builtinDisplayName(item)}`}
								disabled={!rpc || toggleBusy === true}
								onChange={() => onToggle?.(item)}
							/>
						)}
						<button type="button" className="gui-tool-btn" onClick={onClose} aria-label={t("settings.close")}>
							<Icon name="close" className="h-4 w-4" />
						</button>
					</div>
					<PluginDetailTabs
						idPrefix="gui-ext"
						tabs={tabs}
						activeTab={activeTab}
						onSelect={selectTab}
						ariaLabel={t("tools.extPluginDetails")}
					/>
					<HeightMorph
						morphKey={`${pluginId}:${activeTab}`}
						className="gui-plugin-dialog-morph gui-scroll-frame gui-scroll-frame--dissolve"
					>
						<div
							ref={bodyRef}
							className="gui-plugin-dialog-body"
							data-scroll-dissolve-target="both"
							role={tabs.length > 1 ? "tabpanel" : undefined}
							id={`gui-ext-panel-${activeTab}`}
							aria-labelledby={tabs.length > 1 ? `gui-ext-tab-${activeTab}` : undefined}
						>
							{activeTab === "overview" && (
								<>
									{item.banner && bannerFailedFor !== item.id && (
										<img
											className="gui-plugin-banner"
											src={item.banner}
											alt=""
											onError={() => setBannerFailedFor(item.id)}
										/>
									)}
									<div className="gui-plugin-hero-lead">
										{builtinDescription(item) ? (
											<p className="gui-plugin-hero-desc">{builtinDescription(item)}</p>
										) : null}
										<div
											className={`gui-ext-detail-status${item.state === "active" && !item.loadError ? " gui-ext-detail-status--active" : item.state === "shadowed" ? " gui-ext-detail-status--shadowed" : ""}`}
										>
											<span
												className={`gui-ext-dot${item.loadError ? " gui-ext-dot--error" : item.state === "active" ? "" : item.state === "shadowed" ? " gui-ext-dot--shadowed" : " gui-ext-dot--off"}`}
											/>
											{pluginStateLabel(item)}
											<span className="gui-ext-item-tag">
												{sourceLevelLabel(item.source.provider, item.source.level)}
											</span>
										</div>
										{item.loadError && (
											<div className="gui-ext-detail-loaderror" title={item.loadError}>
												<Icon name="alert" className="h-3.5 w-3.5 shrink-0" />
												<span className="min-w-0 flex-1 truncate">{item.loadError}</span>
												<button
													type="button"
													className="gui-btn gui-btn--sm shrink-0"
													onClick={() => {
														const prompt = t("marketplace.pluginLoadFixPrompt", {
															plugin: builtinDisplayName(item),
															error: item.loadError ?? "",
														});
														dispatchPluginFixPrompt(prompt);
														onClose();
													}}
												>
													{t("marketplace.pluginFixWithAgent")}
												</button>
											</div>
										)}
									</div>
									<PluginAuthRequiredBanner
										count={authRequiredCount}
										onViewAccounts={() => selectTab("accounts")}
									/>
									<PluginMcpErrorBanner
										errorCount={mcpMatch.errorCount}
										onViewServers={() => selectTab("mcp")}
									/>
									<SuggestedPromptsList
										prompts={item.declared?.suggestedPrompts}
										icon={item.icon ?? kindGlyph(item.kind)}
										pluginName={builtinDisplayName(item)}
										onApplyPrompt={onApplyPrompt}
										onApplied={onClose}
									/>
									<CompatibilitySection item={item} rpc={rpc} onError={onError} />
									<PluginThemesSection
										identifiers={[item.packageName, item.name, item.id, builtinDisplayName(item)]}
										onClose={onClose}
									/>
									<PluginReadmeSection metadata={metadata} rpc={rpc} />
									<PluginOverviewCapabilities
										declared={item.declared}
										uiGroups={uiGroups}
										rulesGroups={rulesGroups}
										onJumpTab={selectTab}
									/>
									{contextUsage && contextUsage.totalTokens > 0 && (
										<PluginContextUsageCard usage={contextUsage} />
									)}
									<PluginMetadataFooter
										developer={metadata?.author ?? item.source.providerName}
										authorUrl={metadata?.authorUrl}
										version={item.version ? `v${item.version}` : undefined}
										license={metadata?.license}
										runtimeText={
											item.runtime
												? `${
														item.runtime.operational === "running"
															? t("tools.extOperationalRunning")
															: t("tools.extOperationalStopped")
													}${item.runtime.fiberState !== "ACTIVE" ? ` · ${item.runtime.fiberState}` : ""}`
												: undefined
										}
										runtimeRunning={item.runtime ? item.runtime.operational === "running" : undefined}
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
									<PluginSkillsList declared={item.declared} rpc={rpc} />
								</div>
							)}
							{activeTab === "mcp" && (
								<div className="gui-plugin-tab-stack">
									{mcpMatch.servers.length > 0 ? (
										<PluginMcpPanel
											declaredNames={item.declared?.items.mcpServers}
											declaredDetails={item.declared?.mcpDetails}
											liveServers={liveMcpServers}
											pluginActive={item.state === "active" && !item.loadError}
											pluginName={builtinDisplayName(item)}
											rpc={rpc}
											onViewAccounts={accounts.length > 0 ? () => selectTab("accounts") : undefined}
											onClose={onClose}
										/>
									) : (
										renderNamedChips(item.declared?.items.mcpServers, item.declared?.counts.mcpServers, "mcp")
									)}
								</div>
							)}
							{activeTab === "ui" && (
								<div className="gui-plugin-tab-stack">
									{item.state !== "active" && item.runtimeInventory && (
										<div className="gui-ext-plugins-desc">{t("tools.extNotActiveRuntime")}</div>
									)}
									<PluginMcpAppsList
										serverNames={item.declared?.items.mcpServers}
										rpc={rpc}
										enabled={open && item.state === "active" && !item.loadError}
										onClose={onClose}
									/>
									<PluginRichGroupList groups={uiGroups} rpc={rpc} onClose={onClose} />
								</div>
							)}
							{activeTab === "agents" && (
								<PluginAgentsList
									declared={item.declared}
									runtimeSubagents={activeRuntime?.subagents}
									rpc={rpc}
								/>
							)}
							{activeTab === "hooks" && <PluginHooksPanel declared={item.declared} rpc={rpc} />}
							{activeTab === "rules" && (
								<div className="gui-plugin-tab-stack">
									{item.state !== "active" && item.runtimeInventory && (
										<div className="gui-ext-plugins-desc">{t("tools.extNotActiveRuntime")}</div>
									)}
									<PluginRichGroupList groups={rulesGroups} rpc={rpc} onClose={onClose} />
								</div>
							)}
							{activeTab === "components" && <ComponentsSection item={item} rpc={rpc} onError={onError} />}
							{activeTab === "config" && (
								<div className="gui-plugin-config-pane">
									<VoiceModelPicker item={item} rpc={rpc} open={open} />
									{hasManifestConfig && <PluginManifestSections item={filteredItem} rpc={rpc} />}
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
