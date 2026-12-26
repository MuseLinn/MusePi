/**
 * Pure tab resolution and named-item grouping for plugin detail dialogs
 * (PluginDetailDialog, PluginPackageDialog, MarketplaceDetailDialog).
 * Zero React/DOM dependencies so unit tests and all dialog surfaces share one source of truth.
 */

import type { PluginRuntimeInventory, PluginStaticInventory, PluginStaticSlotItem } from "@musepi/pi-wire";

export type PluginDetailTabId = "overview" | "skills" | "mcp" | "ui" | "rules" | "components" | "config";

export interface PluginDetailTab {
	readonly id: PluginDetailTabId;
	readonly count?: number;
}

export interface PluginDetailTabInput {
	readonly declared?: PluginStaticInventory | null;
	readonly runtimeInventory?: PluginRuntimeInventory | null;
	readonly componentsCount?: number;
	readonly hasConfig?: boolean;
	readonly marketplaceSkillsCount?: number;
}

export interface NamedChipItem {
	readonly key: string;
	readonly label: string;
	readonly warn?: boolean;
}

export interface NamedGroup {
	readonly id: string;
	readonly labelKey:
		| "tools.pluginGroupSlots"
		| "tools.pluginGroupUiModules"
		| "tools.pluginGroupToolViews"
		| "tools.pluginGroupWidgets"
		| "tools.pluginGroupRuntimeSlots"
		| "tools.pluginGroupFileViewers"
		| "tools.pluginGroupRules"
		| "tools.pluginGroupAgents"
		| "tools.pluginGroupCommands"
		| "tools.pluginGroupHooks"
		| "tools.pluginGroupExtensions"
		| "tools.pluginGroupAssets"
		| "tools.pluginGroupTools"
		| "tools.pluginGroupRpc"
		| "tools.pluginGroupSubagents"
		| "tools.pluginGroupServices"
		| "tools.pluginGroupSystemPrompt";
	readonly items: readonly NamedChipItem[];
	readonly declaredCount?: number;
	readonly runtime?: boolean;
}

export const PLUGIN_TAB_LABEL_KEYS = {
	overview: "tools.pluginTabOverview",
	skills: "tools.pluginTabSkills",
	mcp: "tools.pluginTabMcp",
	ui: "tools.pluginTabUi",
	rules: "tools.pluginTabRules",
	components: "tools.pluginTabComponents",
	config: "tools.pluginTabConfig",
} as const satisfies Record<PluginDetailTabId, string>;

function stringChips(prefix: string, list: readonly string[] | undefined): NamedChipItem[] {
	if (!list || list.length === 0) return [];
	return list.map((name, i) => ({ key: `${prefix}:${name}:${i}`, label: name }));
}

function slotChips(list: readonly PluginStaticSlotItem[] | undefined): NamedChipItem[] {
	if (!list || list.length === 0) return [];
	return list.map((s, i) => ({
		key: `slot:${s.name}:${i}`,
		label: s.name,
		warn: !s.hosted,
	}));
}

function countForSurface(items: readonly unknown[] | undefined, count: number | undefined): number {
	return Math.max(items?.length ?? 0, count ?? 0);
}

/** Merge live runtime inventories from multiple extension modules belonging to one package. */
export function mergeRuntimeInventories(
	modules: readonly { readonly runtimeInventory?: PluginRuntimeInventory }[],
): PluginRuntimeInventory | null {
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

/** Ordered AGY-style tabs: empty tabs are omitted automatically; overview is always first. */
export function resolvePluginDetailTabs(input: PluginDetailTabInput): PluginDetailTab[] {
	const d = input.declared;
	const r = input.runtimeInventory;
	const tabs: PluginDetailTab[] = [{ id: "overview" }];

	const skillsCount = Math.max(
		countForSurface(d?.items.skills, d?.counts.skills),
		input.marketplaceSkillsCount ?? 0,
	);
	if (skillsCount > 0) tabs.push({ id: "skills", count: skillsCount });

	const mcpCount = countForSurface(d?.items.mcpServers, d?.counts.mcpServers);
	if (mcpCount > 0) tabs.push({ id: "mcp", count: mcpCount });

	const uiCount =
		countForSurface(d?.items.slots, d?.counts.slots) +
		countForSurface(d?.items.uiModules, d?.counts.uiModules) +
		(d?.fileViewers?.length ?? 0) +
		(r?.slots.length ?? 0) +
		(r?.toolViews.length ?? 0) +
		(r?.widgets.length ?? 0);
	if (uiCount > 0) tabs.push({ id: "ui", count: uiCount });

	const rulesCount =
		countForSurface(d?.items.rules, d?.counts.rules) +
		countForSurface(d?.items.agents, d?.counts.agents) +
		countForSurface(d?.items.commands, d?.counts.commands) +
		countForSurface(d?.items.hooks, d?.counts.hooks) +
		countForSurface(d?.items.extensions, d?.counts.extensions) +
		countForSurface(d?.items.assets, d?.counts.assets) +
		(r?.tools.length ?? 0) +
		(r?.commands.length ?? 0) +
		(r?.rpc.length ?? 0) +
		(r?.subagents.length ?? 0) +
		(r?.services.length ?? 0) +
		(r?.systemPromptSections.length ?? 0);
	if (rulesCount > 0) tabs.push({ id: "rules", count: rulesCount });

	const componentsCount = input.componentsCount ?? 0;
	if (componentsCount > 0) tabs.push({ id: "components", count: componentsCount });

	if (input.hasConfig) tabs.push({ id: "config" });

	return tabs;
}

/** Named UI Plugin groups rendered inside the `ui` tab. */
export function buildPluginUiGroups(
	declared?: PluginStaticInventory | null,
	runtimeInventory?: PluginRuntimeInventory | null,
): NamedGroup[] {
	const groups: NamedGroup[] = [];
	const push = (group: NamedGroup): void => {
		if (group.items.length > 0 || (group.declaredCount ?? 0) > 0) groups.push(group);
	};
	push({
		id: "declared-slots",
		labelKey: "tools.pluginGroupSlots",
		items: slotChips(declared?.items.slots),
		declaredCount: declared?.counts.slots,
	});
	push({
		id: "declared-ui-modules",
		labelKey: "tools.pluginGroupUiModules",
		items: stringChips("ui", declared?.items.uiModules),
		declaredCount: declared?.counts.uiModules,
	});
	push({
		id: "declared-file-viewers",
		labelKey: "tools.pluginGroupFileViewers",
		items: (declared?.fileViewers ?? []).map((fv, i) => ({
			key: `fv:${fv.panelSlot}:${i}`,
			label: `${fv.label} (${fv.extensions.join(", ")})`,
		})),
	});
	push({
		id: "runtime-slots",
		labelKey: "tools.pluginGroupRuntimeSlots",
		items: stringChips("rt-slot", runtimeInventory?.slots),
		runtime: true,
	});
	push({
		id: "runtime-tool-views",
		labelKey: "tools.pluginGroupToolViews",
		items: stringChips("rt-tv", runtimeInventory?.toolViews),
		runtime: true,
	});
	push({
		id: "runtime-widgets",
		labelKey: "tools.pluginGroupWidgets",
		items: stringChips("rt-widget", runtimeInventory?.widgets),
		runtime: true,
	});
	return groups;
}

/** Named Rules & Tools groups rendered inside the `rules` tab. */
export function buildPluginRulesGroups(
	declared?: PluginStaticInventory | null,
	runtimeInventory?: PluginRuntimeInventory | null,
): NamedGroup[] {
	const groups: NamedGroup[] = [];
	const push = (group: NamedGroup): void => {
		if (group.items.length > 0 || (group.declaredCount ?? 0) > 0) groups.push(group);
	};
	push({
		id: "declared-rules",
		labelKey: "tools.pluginGroupRules",
		items: stringChips("rule", declared?.items.rules),
		declaredCount: declared?.counts.rules,
	});
	push({
		id: "declared-agents",
		labelKey: "tools.pluginGroupAgents",
		items: stringChips("agent", declared?.items.agents),
		declaredCount: declared?.counts.agents,
	});
	push({
		id: "declared-commands",
		labelKey: "tools.pluginGroupCommands",
		items: stringChips("cmd", declared?.items.commands),
		declaredCount: declared?.counts.commands,
	});
	push({
		id: "declared-hooks",
		labelKey: "tools.pluginGroupHooks",
		items: stringChips("hook", declared?.items.hooks),
		declaredCount: declared?.counts.hooks,
	});
	push({
		id: "declared-extensions",
		labelKey: "tools.pluginGroupExtensions",
		items: stringChips("ext", declared?.items.extensions),
		declaredCount: declared?.counts.extensions,
	});
	push({
		id: "declared-assets",
		labelKey: "tools.pluginGroupAssets",
		items: stringChips("asset", declared?.items.assets),
		declaredCount: declared?.counts.assets,
	});
	push({
		id: "runtime-tools",
		labelKey: "tools.pluginGroupTools",
		items: stringChips("rt-tool", runtimeInventory?.tools),
		runtime: true,
	});
	push({
		id: "runtime-commands",
		labelKey: "tools.pluginGroupCommands",
		items: stringChips("rt-cmd", runtimeInventory?.commands),
		runtime: true,
	});
	push({
		id: "runtime-rpc",
		labelKey: "tools.pluginGroupRpc",
		items: stringChips("rt-rpc", runtimeInventory?.rpc),
		runtime: true,
	});
	push({
		id: "runtime-subagents",
		labelKey: "tools.pluginGroupSubagents",
		items: stringChips("rt-sub", runtimeInventory?.subagents),
		runtime: true,
	});
	push({
		id: "runtime-services",
		labelKey: "tools.pluginGroupServices",
		items: stringChips("rt-svc", runtimeInventory?.services),
		runtime: true,
	});
	push({
		id: "runtime-system-prompt",
		labelKey: "tools.pluginGroupSystemPrompt",
		items: stringChips("rt-sp", runtimeInventory?.systemPromptSections),
		runtime: true,
	});
	return groups;
}

/** Fall back to "overview" if the requested tab is no longer present. */
export function resolveActiveTab(tabs: readonly PluginDetailTab[], requested: PluginDetailTabId): PluginDetailTabId {
	return tabs.some(tab => tab.id === requested) ? requested : "overview";
}

/** Keyboard roving-tabindex navigation for horizontal tablists. */
export function nextTabIndex(current: number, key: string, total: number): number | null {
	if (total <= 1) return null;
	if (key === "ArrowRight") return (current + 1) % total;
	if (key === "ArrowLeft") return (current - 1 + total) % total;
	if (key === "Home") return 0;
	if (key === "End") return total - 1;
	return null;
}
