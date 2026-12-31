/**
 * Pure tab resolution and named-item grouping for plugin detail dialogs
 * (PluginDetailDialog, PluginPackageDialog, MarketplaceDetailDialog).
 * Zero React/DOM dependencies so unit tests and all dialog surfaces share one source of truth.
 */

import type { ResolvedPluginTheme } from "@musepi/client-core";
import type {
	ConfigFieldDesc,
	PluginRuntimeCommandSummary,
	PluginRuntimeInventory,
	PluginRuntimePromptSectionSummary,
	PluginRuntimeSlotSummary,
	PluginRuntimeToolSummary,
	PluginRuntimeToolViewSummary,
	PluginRuntimeWidgetSummary,
	PluginStaticInventory,
	PluginStaticMcpSummary,
	PluginStaticSlotItem,
} from "@musepi/pi-wire";

export type PluginDetailTabId =
	"overview" | "accounts" | "skills" | "mcp" | "ui" | "agents" | "hooks" | "rules" | "components" | "config";

export interface PluginDetailTab {
	readonly id: PluginDetailTabId;
	readonly count?: number;
	readonly alert?: boolean;
	readonly alertTone?: "error" | "warn";
}

export interface PluginDetailTabInput {
	readonly declared?: PluginStaticInventory | null;
	readonly runtimeInventory?: PluginRuntimeInventory | null;
	readonly componentsCount?: number;
	readonly hasConfig?: boolean;
	readonly marketplaceSkillsCount?: number;
	readonly accountsCount?: number;
	readonly accountsNeedsAuth?: boolean;
	readonly mcpHasError?: boolean;
	readonly mcpHasAuthWarning?: boolean;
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
	accounts: "marketplace.pluginTabAccounts",
	skills: "tools.pluginTabSkills",
	mcp: "tools.pluginTabMcp",
	ui: "tools.pluginTabUi",
	agents: "marketplace.pluginTabAgents",
	hooks: "marketplace.pluginTabHooks",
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

/** Merge live runtime inventories (including rich detail records) across multiple extension modules. */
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

	const toolDetailMap = new Map<string, PluginRuntimeToolSummary>();
	const slotDetailMap = new Map<string, PluginRuntimeSlotSummary>();
	const toolViewDetailMap = new Map<string, PluginRuntimeToolViewSummary>();
	const widgetDetailMap = new Map<string, PluginRuntimeWidgetSummary>();
	const commandDetailMap = new Map<string, PluginRuntimeCommandSummary>();
	const promptDetailMap = new Map<string, PluginRuntimePromptSectionSummary>();

	for (const inv of active) {
		for (const item of inv.toolDetails ?? []) {
			const prev = toolDetailMap.get(item.name);
			if (!prev) {
				toolDetailMap.set(item.name, item);
			} else {
				const label = prev.label ?? item.label;
				const description = prev.description ?? item.description;
				const tokens =
					typeof prev.tokens === "number" && prev.tokens > 0
						? prev.tokens
						: typeof item.tokens === "number" && item.tokens > 0
							? item.tokens
							: undefined;
				toolDetailMap.set(item.name, {
					name: item.name,
					...(label ? { label } : {}),
					...(description ? { description } : {}),
					...(tokens !== undefined ? { tokens } : {}),
				});
			}
		}
		for (const item of inv.slotDetails ?? []) {
			const prev = slotDetailMap.get(item.slot);
			if (!prev) {
				slotDetailMap.set(item.slot, item);
			} else {
				const label = prev.label ?? item.label;
				const availability = prev.availability ?? item.availability;
				slotDetailMap.set(item.slot, {
					slot: item.slot,
					...(label ? { label } : {}),
					...(availability ? { availability } : {}),
				});
			}
		}
		for (const item of inv.toolViewDetails ?? []) {
			const prev = toolViewDetailMap.get(item.tool);
			if (!prev || (!prev.label && item.label)) toolViewDetailMap.set(item.tool, item);
		}
		for (const item of inv.widgetDetails ?? []) {
			const prev = widgetDetailMap.get(item.type);
			if (!prev || (!prev.label && item.label)) widgetDetailMap.set(item.type, item);
		}
		for (const item of inv.commandDetails ?? []) {
			const prev = commandDetailMap.get(item.name);
			if (!prev || (!prev.description && item.description)) commandDetailMap.set(item.name, item);
		}
		for (const item of inv.promptSectionDetails ?? []) {
			const prev = promptDetailMap.get(item.name);
			if (!prev) {
				promptDetailMap.set(item.name, item);
			} else {
				const tokens = (prev.tokens ?? 0) + (item.tokens ?? 0);
				promptDetailMap.set(item.name, {
					name: item.name,
					...(tokens > 0 ? { tokens } : {}),
				});
			}
		}
	}

	const toolDetails = [...toolDetailMap.values()].sort((a, b) => a.name.localeCompare(b.name));
	const slotDetails = [...slotDetailMap.values()].sort((a, b) => a.slot.localeCompare(b.slot));
	const toolViewDetails = [...toolViewDetailMap.values()].sort((a, b) => a.tool.localeCompare(b.tool));
	const widgetDetails = [...widgetDetailMap.values()].sort((a, b) => a.type.localeCompare(b.type));
	const commandDetails = [...commandDetailMap.values()].sort((a, b) => a.name.localeCompare(b.name));
	const promptSectionDetails = [...promptDetailMap.values()].sort((a, b) => a.name.localeCompare(b.name));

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
		...(toolDetails.length > 0 ? { toolDetails } : {}),
		...(slotDetails.length > 0 ? { slotDetails } : {}),
		...(toolViewDetails.length > 0 ? { toolViewDetails } : {}),
		...(widgetDetails.length > 0 ? { widgetDetails } : {}),
		...(commandDetails.length > 0 ? { commandDetails } : {}),
		...(promptSectionDetails.length > 0 ? { promptSectionDetails } : {}),
	};
}

/** Ordered AGY-style tabs: empty tabs are omitted automatically; overview is always first. */
export function resolvePluginDetailTabs(input: PluginDetailTabInput): PluginDetailTab[] {
	const d = input.declared;
	const r = input.runtimeInventory;
	const tabs: PluginDetailTab[] = [{ id: "overview" }];

	if ((input.accountsCount ?? 0) > 0) {
		tabs.push({
			id: "accounts",
			count: input.accountsCount,
			...(input.accountsNeedsAuth ? { alert: true, alertTone: "warn" as const } : {}),
		});
	}

	const skillsCount = Math.max(countForSurface(d?.items.skills, d?.counts.skills), input.marketplaceSkillsCount ?? 0);
	if (skillsCount > 0) tabs.push({ id: "skills", count: skillsCount });

	const mcpCount = countForSurface(d?.items.mcpServers, d?.counts.mcpServers);
	if (mcpCount > 0) {
		const alert = input.mcpHasError ? "error" : input.mcpHasAuthWarning ? "warn" : undefined;
		tabs.push({
			id: "mcp",
			count: mcpCount,
			...(alert ? { alert: true, alertTone: alert } : {}),
		});
	}

	const uiCount =
		countForSurface(d?.items.slots, d?.counts.slots) +
		countForSurface(d?.items.uiModules, d?.counts.uiModules) +
		(d?.fileViewers?.length ?? 0) +
		(r?.slots.length ?? 0) +
		(r?.toolViews.length ?? 0) +
		(r?.widgets.length ?? 0);
	if (uiCount > 0) tabs.push({ id: "ui", count: uiCount });

	const agentsCount = countForSurface(d?.items.agents, d?.counts.agents) + (r?.subagents.length ?? 0);
	if (agentsCount > 0) tabs.push({ id: "agents", count: agentsCount });

	const hooksCount = countForSurface(d?.items.hooks, d?.counts.hooks);
	if (hooksCount > 0) tabs.push({ id: "hooks", count: hooksCount });

	const rulesCount =
		countForSurface(d?.items.rules, d?.counts.rules) +
		countForSurface(d?.items.commands, d?.counts.commands) +
		countForSurface(d?.items.extensions, d?.counts.extensions) +
		countForSurface(d?.items.assets, d?.counts.assets) +
		(r?.tools.length ?? 0) +
		(r?.commands.length ?? 0) +
		(r?.rpc.length ?? 0) +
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

export interface PluginContextCategory {
	readonly key: "skills" | "tools" | "rules" | "prompts";
	readonly tone: "input" | "output" | "cache-read" | "warn";
	readonly labelKey:
		| "tools.pluginContextCategorySkills"
		| "tools.pluginContextCategoryTools"
		| "tools.pluginContextCategoryRules"
		| "tools.pluginContextCategoryPrompts";
	readonly tokens: number;
	readonly count: number;
	readonly items: readonly { readonly name: string; readonly tokens: number }[];
}

export interface PluginContextUsage {
	readonly totalTokens: number;
	readonly budgetTokens: number;
	readonly percent: number;
	readonly totalItemCount: number;
	readonly categories: readonly PluginContextCategory[];
}

export const DEFAULT_PLUGIN_CONTEXT_BUDGET_TOKENS = 20_000;

/**
 * Compute deterministic context-window token usage for a plugin from its static
 * declarations (skill index cost + rules) and live runtime inventory (tool schemas
 * + static system prompt sections). Zero fabricated estimates: only items with
 * measured token counts contribute.
 */
export function computePluginContextUsage(
	declared?: PluginStaticInventory | null,
	runtimeInventory?: PluginRuntimeInventory | null,
	budgetTokens: number = DEFAULT_PLUGIN_CONTEXT_BUDGET_TOKENS,
): PluginContextUsage {
	const safeBudget = budgetTokens > 0 ? budgetTokens : DEFAULT_PLUGIN_CONTEXT_BUDGET_TOKENS;
	const skillItems = (declared?.skillDetails ?? [])
		.filter(s => typeof s.indexTokens === "number" && s.indexTokens > 0)
		.map(s => ({ name: s.name, tokens: s.indexTokens! }));
	const toolItems = (runtimeInventory?.toolDetails ?? [])
		.filter(t => typeof t.tokens === "number" && t.tokens > 0)
		.map(t => ({ name: t.name, tokens: t.tokens! }));
	const ruleItems = (declared?.ruleDetails ?? [])
		.filter(r => typeof r.tokens === "number" && r.tokens > 0)
		.map(r => ({ name: r.name, tokens: r.tokens! }));
	const promptItems = (runtimeInventory?.promptSectionDetails ?? [])
		.filter(p => typeof p.tokens === "number" && p.tokens > 0)
		.map(p => ({ name: p.name, tokens: p.tokens! }));

	const rawCategories: Array<PluginContextCategory> = [
		{
			key: "skills",
			tone: "input",
			labelKey: "tools.pluginContextCategorySkills",
			tokens: skillItems.reduce((acc, i) => acc + i.tokens, 0),
			count: skillItems.length,
			items: skillItems,
		},
		{
			key: "tools",
			tone: "output",
			labelKey: "tools.pluginContextCategoryTools",
			tokens: toolItems.reduce((acc, i) => acc + i.tokens, 0),
			count: toolItems.length,
			items: toolItems,
		},
		{
			key: "rules",
			tone: "cache-read",
			labelKey: "tools.pluginContextCategoryRules",
			tokens: ruleItems.reduce((acc, i) => acc + i.tokens, 0),
			count: ruleItems.length,
			items: ruleItems,
		},
		{
			key: "prompts",
			tone: "warn",
			labelKey: "tools.pluginContextCategoryPrompts",
			tokens: promptItems.reduce((acc, i) => acc + i.tokens, 0),
			count: promptItems.length,
			items: promptItems,
		},
	];
	const categories = rawCategories.filter(cat => cat.tokens > 0);
	const totalTokens = categories.reduce((acc, cat) => acc + cat.tokens, 0);
	const totalItemCount = categories.reduce((acc, cat) => acc + cat.count, 0);
	const percent = Math.round((totalTokens / safeBudget) * 1000) / 10;
	return { totalTokens, budgetTokens: safeBudget, percent, totalItemCount, categories };
}

export interface RichCapabilityItem {
	readonly key: string;
	readonly name: string;
	readonly label?: string;
	readonly description?: string;
	readonly badge?: "on-demand" | "always" | "unhosted";
	readonly warn?: boolean;
	readonly tokens?: number;
	readonly filePath?: string;
}

export interface RichCapabilityGroup {
	readonly id: string;
	readonly labelKey: NamedGroup["labelKey"];
	readonly items: readonly RichCapabilityItem[];
	readonly declaredCount?: number;
	readonly technical?: boolean;
	readonly runtime?: boolean;
}

/** Rich UI Plugin groups with human-readable labels and availability badges. */
export function buildRichUiGroups(
	declared?: PluginStaticInventory | null,
	runtimeInventory?: PluginRuntimeInventory | null,
): RichCapabilityGroup[] {
	const groups: RichCapabilityGroup[] = [];
	const push = (group: RichCapabilityGroup): void => {
		if (group.items.length > 0 || (group.declaredCount ?? 0) > 0) groups.push(group);
	};

	const rtSlotMeta = new Map((runtimeInventory?.slotDetails ?? []).map(s => [s.slot, s]));
	const rtToolViewMeta = new Map((runtimeInventory?.toolViewDetails ?? []).map(v => [v.tool, v]));
	const rtWidgetMeta = new Map((runtimeInventory?.widgetDetails ?? []).map(w => [w.type, w]));

	const declaredSlotItems: RichCapabilityItem[] = (declared?.items.slots ?? []).map((s, i) => {
		const meta = rtSlotMeta.get(s.name);
		const badge = !s.hosted
			? "unhosted"
			: meta?.availability === "on-demand"
				? "on-demand"
				: meta?.availability === "always"
					? "always"
					: undefined;
		return {
			key: `slot:${s.name}:${i}`,
			name: s.name,
			...(meta?.label ? { label: meta.label } : {}),
			...(badge ? { badge } : {}),
			...(!s.hosted ? { warn: true } : {}),
		};
	});
	push({
		id: "declared-slots",
		labelKey: "tools.pluginGroupSlots",
		items: declaredSlotItems,
		declaredCount: declared?.counts.slots,
	});

	const declaredSlotNames = new Set((declared?.items.slots ?? []).map(s => s.name));
	const extraRuntimeSlots: RichCapabilityItem[] = (runtimeInventory?.slots ?? [])
		.filter(name => !declaredSlotNames.has(name))
		.map((slot, i) => {
			const meta = rtSlotMeta.get(slot);
			const badge =
				meta?.availability === "on-demand" ? "on-demand" : meta?.availability === "always" ? "always" : undefined;
			return {
				key: `rt-slot:${slot}:${i}`,
				name: slot,
				...(meta?.label ? { label: meta.label } : {}),
				...(badge ? { badge } : {}),
			};
		});
	push({
		id: "runtime-slots",
		labelKey: "tools.pluginGroupRuntimeSlots",
		items: extraRuntimeSlots,
		runtime: true,
	});

	push({
		id: "declared-file-viewers",
		labelKey: "tools.pluginGroupFileViewers",
		items: (declared?.fileViewers ?? []).map((fv, i) => ({
			key: `fv:${fv.panelSlot}:${i}`,
			name: `${fv.label} (${fv.extensions.join(", ")})`,
			description: fv.panelSlot,
		})),
	});

	push({
		id: "runtime-tool-views",
		labelKey: "tools.pluginGroupToolViews",
		items: (runtimeInventory?.toolViews ?? []).map((tool, i) => {
			const meta = rtToolViewMeta.get(tool);
			return {
				key: `rt-tv:${tool}:${i}`,
				name: tool,
				...(meta?.label ? { label: meta.label } : {}),
			};
		}),
		runtime: true,
	});

	push({
		id: "runtime-widgets",
		labelKey: "tools.pluginGroupWidgets",
		items: (runtimeInventory?.widgets ?? []).map((type, i) => {
			const meta = rtWidgetMeta.get(type);
			return {
				key: `rt-widget:${type}:${i}`,
				name: type,
				...(meta?.label ? { label: meta.label } : {}),
			};
		}),
		runtime: true,
	});

	push({
		id: "declared-ui-modules",
		labelKey: "tools.pluginGroupUiModules",
		items: (declared?.items.uiModules ?? []).map((mod, i) => ({
			key: `ui:${mod}:${i}`,
			name: mod,
		})),
		declaredCount: declared?.counts.uiModules,
		technical: true,
	});

	return groups;
}

/** Rich Rules & Tools groups separating user-facing capabilities from internal plumbing. */
export function buildRichRulesGroups(
	declared?: PluginStaticInventory | null,
	runtimeInventory?: PluginRuntimeInventory | null,
): RichCapabilityGroup[] {
	const groups: RichCapabilityGroup[] = [];
	const push = (group: RichCapabilityGroup): void => {
		if (group.items.length > 0 || (group.declaredCount ?? 0) > 0) groups.push(group);
	};

	const rtToolMeta = new Map((runtimeInventory?.toolDetails ?? []).map(t => [t.name, t]));
	const rtCmdMeta = new Map((runtimeInventory?.commandDetails ?? []).map(c => [c.name, c]));
	const rtPromptMeta = new Map((runtimeInventory?.promptSectionDetails ?? []).map(p => [p.name, p]));
	const staticRuleMeta = new Map((declared?.ruleDetails ?? []).map(r => [r.name, r]));
	const staticCmdMeta = new Map((declared?.commandDetails ?? []).map(c => [c.name, c]));

	push({
		id: "runtime-tools",
		labelKey: "tools.pluginGroupTools",
		items: (runtimeInventory?.tools ?? []).map((name, i) => {
			const meta = rtToolMeta.get(name);
			return {
				key: `rt-tool:${name}:${i}`,
				name,
				...(meta?.label ? { label: meta.label } : {}),
				...(meta?.description ? { description: meta.description } : {}),
				...(meta?.tokens ? { tokens: meta.tokens } : {}),
			};
		}),
		runtime: true,
	});

	push({
		id: "declared-commands",
		labelKey: "tools.pluginGroupCommands",
		items: (declared?.items.commands ?? []).map((name, i) => {
			const meta = staticCmdMeta.get(name);
			return {
				key: `cmd:${name}:${i}`,
				name: `/${name}`,
				...(meta?.description ? { description: meta.description } : {}),
			};
		}),
		declaredCount: declared?.counts.commands,
	});

	push({
		id: "runtime-commands",
		labelKey: "tools.pluginGroupCommands",
		items: (runtimeInventory?.commands ?? []).map((name, i) => {
			const meta = rtCmdMeta.get(name);
			return {
				key: `rt-cmd:${name}:${i}`,
				name: `/${name}`,
				...(meta?.description ? { description: meta.description } : {}),
			};
		}),
		runtime: true,
	});

	push({
		id: "declared-rules",
		labelKey: "tools.pluginGroupRules",
		items: (declared?.items.rules ?? []).map((name, i) => {
			const meta = staticRuleMeta.get(name);
			return {
				key: `rule:${name}:${i}`,
				name,
				...(meta?.description ? { description: meta.description } : {}),
				...(meta?.tokens ? { tokens: meta.tokens } : {}),
				...(meta?.filePath ? { filePath: meta.filePath } : {}),
			};
		}),
		declaredCount: declared?.counts.rules,
	});

	push({
		id: "runtime-system-prompt",
		labelKey: "tools.pluginGroupSystemPrompt",
		items: (runtimeInventory?.systemPromptSections ?? []).map((name, i) => {
			const meta = rtPromptMeta.get(name);
			return {
				key: `rt-sp:${name}:${i}`,
				name,
				...(meta?.tokens ? { tokens: meta.tokens } : {}),
			};
		}),
		runtime: true,
	});

	// Technical plumbing — collapsed by default when noisy.
	push({
		id: "runtime-rpc",
		labelKey: "tools.pluginGroupRpc",
		items: (runtimeInventory?.rpc ?? []).map((name, i) => ({ key: `rt-rpc:${name}:${i}`, name })),
		runtime: true,
		technical: true,
	});

	push({
		id: "runtime-services",
		labelKey: "tools.pluginGroupServices",
		items: (runtimeInventory?.services ?? []).map((name, i) => ({ key: `rt-svc:${name}:${i}`, name })),
		runtime: true,
		technical: true,
	});

	push({
		id: "declared-extensions",
		labelKey: "tools.pluginGroupExtensions",
		items: (declared?.items.extensions ?? []).map((name, i) => ({ key: `ext:${name}:${i}`, name })),
		declaredCount: declared?.counts.extensions,
		technical: true,
	});

	push({
		id: "declared-assets",
		labelKey: "tools.pluginGroupAssets",
		items: (declared?.items.assets ?? []).map((name, i) => ({ key: `asset:${name}:${i}`, name })),
		declaredCount: declared?.counts.assets,
		technical: true,
	});

	return groups;
}

export interface ParsedMarkdownFrontmatter {
	readonly meta: Record<string, string>;
	readonly body: string;
}

/** Parse leading YAML frontmatter into flat string key/value metadata + body.
 *  Prevents `---` blocks (e.g. `trigger: always_on`) from rendering as Setext headings. */
export function parseMarkdownFrontmatter(markdown: string): ParsedMarkdownFrontmatter {
	const normalized = markdown.replace(/^\uFEFF/, "");
	const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized);
	if (!match) return { meta: {}, body: normalized };
	const meta: Record<string, string> = {};
	for (const rawLine of (match[1] ?? "").split(/\r?\n/)) {
		const hit = /^([A-Za-z0-9_-]+):\s*(.+)$/.exec(rawLine.trim());
		if (!hit?.[1] || !hit[2]) continue;
		const value = hit[2].trim().replace(/^["']|["']$/g, "");
		if (value && value !== "|" && value !== ">" && value !== "|-" && value !== ">-") {
			meta[hit[1]] = value;
		}
	}
	return { meta, body: normalized.slice(match[0].length).trimStart() };
}

/** Strip YAML frontmatter so SKILL.md / rule / agent bodies render cleanly inside `<Markdown>`. */
export function stripMarkdownFrontmatter(markdown: string): string {
	return parseMarkdownFrontmatter(markdown).body;
}

/** Detect lightweight Markdown structure so plain marketplace prose keeps pre-wrap typography. */
export function looksLikeMarkdown(text: string): boolean {
	return /(?:^|\n)(?:#{1,6}\s|[-*]\s|\d+\.\s|```|\|.+\|)|`[^`]+`|\*\*[^*]+\*\*/.test(text);
}

/** True when a plugin declares at least one required config field (no default) that is currently unset. */
export function hasMissingRequiredConfig(item: {
	readonly config?: readonly ConfigFieldDesc[];
	readonly configValues?: Readonly<Record<string, unknown>>;
}): boolean {
	const fields = item.config;
	if (!fields || fields.length === 0) return false;
	const values = item.configValues ?? {};
	for (const field of fields) {
		if (field.default !== undefined) continue;
		const val = values[field.key];
		if (val === undefined || val === null) return true;
		if (typeof val === "string" && val.trim() === "") return true;
		if (field.type === "list" && Array.isArray(val) && val.length === 0) return true;
	}
	return false;
}

function normalizeThemeMatchKey(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/^(?:plugin-module|extension-module):/, "")
		.replace(/^@[^/]+\//, "")
		.replace(/[^a-z0-9]+/g, "");
}

/** Match resolved declarative themes belonging to a given plugin package/module. */
export function matchPluginThemes(
	pluginThemes: readonly ResolvedPluginTheme[],
	identifiers: readonly (string | null | undefined)[],
): ResolvedPluginTheme[] {
	if (pluginThemes.length === 0) return [];
	const keys = new Set<string>();
	for (const id of identifiers) {
		if (!id) continue;
		const raw = id.trim().toLowerCase();
		if (raw) keys.add(raw);
		const norm = normalizeThemeMatchKey(id);
		if (norm) keys.add(norm);
	}
	if (keys.size === 0) return [];
	return pluginThemes.filter(theme => {
		const idRaw = theme.pluginId.trim().toLowerCase();
		const nameRaw = theme.pluginName.trim().toLowerCase();
		const idNorm = normalizeThemeMatchKey(theme.pluginId);
		const nameNorm = normalizeThemeMatchKey(theme.pluginName);
		return (
			keys.has(idRaw) ||
			keys.has(nameRaw) ||
			(idNorm !== "" && keys.has(idNorm)) ||
			(nameNorm !== "" && keys.has(nameNorm))
		);
	});
}

export interface LiveMcpServerInfo {
	readonly name: string;
	readonly transport?: "stdio" | "http" | "sse";
	readonly status?: "connected" | "connecting" | "disconnected";
	readonly url?: string;
	readonly command?: string;
	readonly enabled?: boolean;
	readonly authType?: "oauth" | "apikey";
	readonly authenticated?: boolean;
	readonly authRequired?: boolean;
	readonly scopes?: readonly string[];
	readonly authDomain?: string;
	readonly connectorId?: string;
	readonly connectorAuthMode?: "oauth" | "none" | "token";
	readonly connectorTokenSet?: boolean;
	readonly connectorDeviceAuth?: boolean;
	readonly connectorVerified?: "oauth" | "none" | "token" | "needs-app";
	readonly connectorDocsUrl?: string;
}

export interface PluginMcpServerRow {
	readonly name: string;
	readonly transport?: "stdio" | "http" | "sse";
	readonly status: "connected" | "connecting" | "disconnected" | "unknown";
	readonly command?: string;
	readonly url?: string;
	readonly authKind?: "oauth" | "apikey" | "token";
	readonly authenticated?: boolean;
	readonly authRequired: boolean;
	readonly needsSetup: boolean;
	readonly deviceAuth: boolean;
	readonly scopes?: readonly string[];
	readonly authDomain?: string;
	readonly docsUrl?: string;
	readonly isError: boolean;
}

export interface PluginMcpMatchResult {
	readonly servers: readonly PluginMcpServerRow[];
	readonly errorCount: number;
	readonly authRequiredCount: number;
	readonly hasError: boolean;
	readonly hasAuthWarning: boolean;
}

export interface PluginAccountRow {
	readonly serverName: string;
	readonly label: string;
	readonly authKind: "oauth" | "apikey" | "token";
	readonly status: "unauthenticated" | "authenticated" | "connecting" | "needs-setup";
	readonly domain?: string;
	readonly scopes?: readonly string[];
	readonly canOAuthLogin: boolean;
	readonly deviceAuth: boolean;
	readonly isConnector: boolean;
	readonly docsUrl?: string;
	readonly needsAuth: boolean;
}

function hostnameFromUrl(url: string | undefined): string | undefined {
	if (!url) return undefined;
	try {
		return new URL(url).hostname || undefined;
	} catch {
		return undefined;
	}
}

/**
 * Join static MCP declarations from a plugin with live daemon server status.
 * Distinguishes authentication gaps (`authRequired` / `needsSetup`) from non-auth
 * disconnected errors (`isError`) so dialogs show actionable sign-in prompts
 * instead of misleading red failure banners.
 */
export function matchPluginMcpServers(
	declaredNames: readonly string[] | undefined,
	declaredDetails: readonly PluginStaticMcpSummary[] | undefined,
	liveServers: readonly LiveMcpServerInfo[] | null,
	pluginActive = true,
): PluginMcpMatchResult {
	const detailMap = new Map((declaredDetails ?? []).map(d => [d.name, d]));
	const names = [...new Set([...(declaredNames ?? []), ...(declaredDetails ?? []).map(d => d.name)])].sort();
	const liveMap = new Map<string, LiveMcpServerInfo>();
	for (const srv of liveServers ?? []) {
		liveMap.set(srv.name, srv);
		const lower = srv.name.toLowerCase();
		if (!liveMap.has(lower)) liveMap.set(lower, srv);
	}
	const servers: PluginMcpServerRow[] = names.map(name => {
		const detail = detailMap.get(name);
		const live = liveMap.get(name) ?? liveMap.get(name.toLowerCase());
		const status: PluginMcpServerRow["status"] =
			live?.status === "connected" || live?.status === "connecting" || live?.status === "disconnected"
				? live.status
				: "unknown";
		const authKind: PluginMcpServerRow["authKind"] =
			live?.authType ??
			(live?.connectorAuthMode === "oauth" ? "oauth" : live?.connectorAuthMode === "token" ? "token" : undefined);
		const deviceAuth = live?.connectorDeviceAuth === true;
		const isEnabled = live?.enabled !== false;
		const needsSetup =
			pluginActive &&
			liveServers !== null &&
			isEnabled &&
			status !== "connected" &&
			((live?.connectorVerified === "needs-app" && live.connectorTokenSet === false) ||
				(authKind === "token" && live?.connectorTokenSet === false));
		const authRequired =
			pluginActive &&
			liveServers !== null &&
			isEnabled &&
			!needsSetup &&
			status !== "connected" &&
			status !== "connecting" &&
			(live?.authRequired === true || (authKind === "oauth" && live?.authenticated !== true && live !== undefined));
		const isError =
			pluginActive && liveServers !== null && isEnabled && status === "disconnected" && !authRequired && !needsSetup;
		const transport = live?.transport ?? detail?.transport;
		const command = live?.command ?? detail?.command;
		const url = live?.url ?? detail?.url;
		const authDomain = live?.authDomain ?? hostnameFromUrl(url);
		return {
			name,
			...(transport ? { transport } : {}),
			status,
			...(command ? { command } : {}),
			...(url ? { url } : {}),
			...(authKind ? { authKind } : {}),
			...(live?.authenticated !== undefined ? { authenticated: live.authenticated } : {}),
			authRequired,
			needsSetup,
			deviceAuth,
			...(live?.scopes && live.scopes.length > 0 ? { scopes: live.scopes } : {}),
			...(authDomain ? { authDomain } : {}),
			...(live?.connectorDocsUrl ? { docsUrl: live.connectorDocsUrl } : {}),
			isError,
		};
	});
	const errorCount = servers.filter(s => s.isError).length;
	const authRequiredCount = servers.filter(s => s.authRequired || s.needsSetup).length;
	return {
		servers,
		errorCount,
		authRequiredCount,
		hasError: errorCount > 0,
		hasAuthWarning: authRequiredCount > 0,
	};
}

/**
 * Derive account rows for the plugin `Accounts` tab from joined MCP status.
 * Only servers that declare auth (`oauth`, `token`, `apikey`) or triggered a
 * live auth challenge appear.
 */
export function buildPluginAccounts(mcpMatch: PluginMcpMatchResult): PluginAccountRow[] {
	const accounts: PluginAccountRow[] = [];
	for (const srv of mcpMatch.servers) {
		if (!srv.authKind && !srv.authRequired && !srv.needsSetup) continue;
		const authKind = srv.authKind ?? "oauth";
		const isConnector = srv.name.startsWith("connector:");
		const label = isConnector ? srv.name.slice("connector:".length) : srv.name;
		let status: PluginAccountRow["status"];
		if (srv.needsSetup) status = "needs-setup";
		else if (srv.status === "connecting") status = "connecting";
		else if (srv.authenticated === true || (srv.status === "connected" && !srv.authRequired)) {
			status = "authenticated";
		} else {
			status = "unauthenticated";
		}
		const needsAuth = srv.needsSetup || srv.authRequired;
		const canOAuthLogin = authKind === "oauth" && !srv.needsSetup && !srv.deviceAuth && status !== "connecting";
		accounts.push({
			serverName: srv.name,
			label,
			authKind,
			status,
			...(srv.authDomain ? { domain: srv.authDomain } : {}),
			...(srv.scopes ? { scopes: srv.scopes } : {}),
			canOAuthLogin,
			deviceAuth: srv.deviceAuth,
			isConnector,
			...(srv.docsUrl ? { docsUrl: srv.docsUrl } : {}),
			needsAuth,
		});
	}
	return accounts;
}

/** Resolve whether a slot name corresponds to an openable right-panel tab (`panel.tab.*`). */
export function resolvePanelOpenTarget(slotName: string): { kind: "panel"; panelId: string } | null {
	if (!slotName.startsWith("panel.tab.")) return null;
	const panelId = slotName.slice("panel.tab.".length).trim();
	if (!panelId) return null;
	return { kind: "panel", panelId };
}
