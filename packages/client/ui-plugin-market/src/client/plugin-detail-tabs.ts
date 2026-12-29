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

	const skillsCount = Math.max(countForSurface(d?.items.skills, d?.counts.skills), input.marketplaceSkillsCount ?? 0);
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
			};
		}),
		declaredCount: declared?.counts.rules,
	});

	push({
		id: "declared-agents",
		labelKey: "tools.pluginGroupAgents",
		items: (declared?.items.agents ?? []).map((name, i) => ({ key: `agent:${name}:${i}`, name })),
		declaredCount: declared?.counts.agents,
	});

	push({
		id: "declared-hooks",
		labelKey: "tools.pluginGroupHooks",
		items: (declared?.items.hooks ?? []).map((name, i) => ({ key: `hook:${name}:${i}`, name })),
		declaredCount: declared?.counts.hooks,
	});

	push({
		id: "runtime-subagents",
		labelKey: "tools.pluginGroupSubagents",
		items: (runtimeInventory?.subagents ?? []).map((name, i) => ({ key: `rt-sub:${name}:${i}`, name })),
		runtime: true,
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

/** Strip YAML frontmatter so SKILL.md bodies render cleanly inside `<Markdown>`. */
export function stripMarkdownFrontmatter(markdown: string): string {
	const normalized = markdown.replace(/^\uFEFF/, "");
	const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(normalized);
	return match ? normalized.slice(match[0].length).trimStart() : normalized;
}

/** Detect lightweight Markdown structure so plain marketplace prose keeps pre-wrap typography. */
export function looksLikeMarkdown(text: string): boolean {
	return /(?:^|\n)(?:#{1,6}\s|[-*]\s|\d+\.\s|```|\|.+\|)|`[^`]+`|\*\*[^*]+\*\*/.test(text);
}
