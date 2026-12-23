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
import type { PluginRuntimeInventory, PluginStaticInventory } from "@musepi/pi-wire";
import type { ReactNode } from "react";
import { type PluginPackageEntry, sourceLevelLabel } from "./UnifiedPluginsView";

const DECLARED_SURFACE_ORDER: ReadonlyArray<keyof PluginStaticInventory["counts"]> = [
	"skills",
	"agents",
	"rules",
	"commands",
	"mcpServers",
	"hooks",
	"extensions",
	"slots",
	"uiModules",
	"assets",
];

function mergeRuntimeInventories(modules: readonly ExtensionItem[]): PluginRuntimeInventory | null {
	const active = modules.map(m => m.runtimeInventory).filter((v): v is PluginRuntimeInventory => v !== undefined);
	if (active.length === 0) return null;
	const uniq = (fn: (inv: PluginRuntimeInventory) => readonly string[]): string[] =>
		[...new Set(active.flatMap(fn))].sort();
	const tools = uniq(i => i.tools);
	const toolViews = uniq(i => i.toolViews);
	const commands = uniq(i => i.commands);
	const settings = uniq(i => i.settings);
	const slots = uniq(i => i.slots);
	const rpc = uniq(i => i.rpc);
	const systemPromptSections = uniq(i => i.systemPromptSections);
	const subagents = uniq(i => i.subagents);
	const widgets = uniq(i => i.widgets);
	const services = uniq(i => i.services);
	return {
		tools,
		toolViews,
		commands,
		settings,
		slots,
		rpc,
		systemPromptSections,
		subagents,
		widgets,
		services,
		counts: {
			tools: tools.length,
			toolViews: toolViews.length,
			commands: commands.length,
			settings: settings.length,
			slots: slots.length,
			rpc: rpc.length,
			systemPromptSections: systemPromptSections.length,
			subagents: subagents.length,
			widgets: widgets.length,
			services: services.length,
		},
	};
}

function renderRuntimeTags(inv: PluginRuntimeInventory): ReactNode {
	const groups: Array<[string, readonly string[]]> = [
		["tools", inv.tools],
		["toolViews", inv.toolViews],
		["commands", inv.commands],
		["settings", inv.settings],
		["slots", inv.slots],
		["rpc", inv.rpc],
		["systemPrompt", inv.systemPromptSections],
		["subagents", inv.subagents],
		["widgets", inv.widgets],
		["services", inv.services],
	];
	const nonEmpty = groups.filter(([, list]) => list.length > 0);
	if (nonEmpty.length === 0) return null;
	return (
		<div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }}>
			{nonEmpty.map(([label, list]) => (
				<span key={label} className="gui-ext-item-tag" title={list.join(", ")}>
					{`${label}: ${list.length}`}
				</span>
			))}
		</div>
	);
}

export function PluginPackageDialog({
	open,
	onClose,
	pkg,
	modules,
	components,
	busy,
	uninstalling,
	onUninstall,
	onTogglePackage,
	onToggleModule,
	onError,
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
	onUninstall(p: PluginPackageEntry): void;
	onTogglePackage(p: PluginPackageEntry): void;
	onToggleModule(e: ExtensionItem): void;
	onError(m: string | null): void;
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
					<div className="gui-plugin-dialog-body">
						<div className="gui-ext-detail-section">
							<div className={`gui-ext-detail-status${pkg.enabled ? " gui-ext-detail-status--active" : ""}`}>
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
						{pkg.declared && (
							<div className="gui-ext-detail-section">
								<div className="gui-ext-detail-label">{t("tools.extDeclaredInventory")}</div>
								{DECLARED_SURFACE_ORDER.some(k => (pkg.declared?.counts[k] ?? 0) > 0) ? (
									<div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }}>
										{DECLARED_SURFACE_ORDER.filter(k => (pkg.declared?.counts[k] ?? 0) > 0).map(k => (
											<span key={k} className="gui-ext-item-tag">
												{`${k}: ${pkg.declared?.counts[k]}`}
											</span>
										))}
									</div>
								) : (
									<div className="gui-ext-plugins-desc">{t("tools.extNoDeclaredItems")}</div>
								)}
								{pkg.declared.items.slots.length > 0 && (
									<div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }}>
										{pkg.declared.items.slots.map(s => (
											<span
												key={s.name}
												className={`gui-ext-item-tag${s.hosted ? "" : " gui-ext-item-tag--experimental"}`}
											>
												{s.hosted ? s.name : `${s.name} (unhosted)`}
											</span>
										))}
									</div>
								)}
							</div>
						)}
						<div className="gui-ext-detail-section">
							<div className="gui-ext-detail-label">{t("tools.extRuntimeRegistered")}</div>
							{(() => {
								if (!pkg.enabled) {
									return <div className="gui-ext-plugins-desc">{t("tools.extNotActiveRuntime")}</div>;
								}
								const merged = mergeRuntimeInventories(modules);
								const fiberStates = [...new Set(modules.map(m => m.runtime?.fiberState).filter(Boolean))];
								return (
									<>
										{fiberStates.length > 0 && (
											<div className="gui-ext-plugins-desc">
												{`${t("tools.extFiberState")}: ${fiberStates.join(" / ")}`}
											</div>
										)}
										{merged ? renderRuntimeTags(merged) : <div className="gui-ext-plugins-desc">—</div>}
									</>
								);
							})()}
						</div>
						{modules.length > 0 && (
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
						{settingsComponents.length > 0 && (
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
