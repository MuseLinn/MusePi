/**
 * Deterministic progressive-disclosure token budget engine for
 * Rules, Skills, and MCP Tools.
 *
 * Pure and side-effect free so daemon RPCs, system-prompt assembly,
 * introspection tools, and unit tests all compute identical decisions.
 *
 * Precedence & degradation contract:
 * 1. Scope retention priority: `project` > `global` > `builtin`.
 *    When over budget, lower-priority scopes are demoted/excluded first.
 * 2. Within the same scope, the largest token consumers are demoted/excluded
 *    first, tie-broken lexicographically by `id` (100% deterministic across OSes).
 * 3. Rules over `rulesMaxTokens`: only `alwaysApply` rules are demoted to a
 *    pointer (`rule://<name>`), lowering their cost to `indexTokens`.
 * 4. Skills + MCP over `extensionsMaxTokens` (and optional sub-limits):
 *    largest items are marked `excluded` (`activeTokens = 0`) without altering
 *    their persisted enablement toggle.
 */

import {
	DEFAULT_PROJECT_TOKEN_BUDGETS,
	type ExcludedMcpToolSummary,
	type ExtensionManifestEntry,
	type ExtensionScopeLayer,
	type ProjectTokenBudgetCategory,
	type ProjectTokenBudgetItem,
	type ProjectTokenBudgetReport,
	type ProjectTokenBudgets,
} from "@musepi/pi-wire";
import { createMCPToolName } from "../mcp/tool-bridge";

export interface TokenCounter {
	countTokens(text: string): number;
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g;

/**
 * Deterministic fallback estimator when no session `Tokenizer` is available
 * (e.g. project settings inspected with no open chat session).
 */
export function estimateTextTokens(text: string): number {
	if (!text) return 0;
	const cjkMatches = text.match(CJK_RE);
	const cjkCount = cjkMatches ? cjkMatches.length : 0;
	const nonCjkCount = Math.max(0, text.length - cjkCount);
	return Math.ceil(nonCjkCount / 4) + Math.ceil(cjkCount / 1.5);
}

/** Count tokens via a session Tokenizer when supplied, falling back cleanly. */
export function countTokensWith(text: string, tokenizer?: TokenCounter): number {
	if (!text) return 0;
	if (tokenizer) {
		try {
			const count = tokenizer.countTokens(text);
			if (Number.isFinite(count) && count >= 0) return Math.round(count);
		} catch {
			// Fall back to deterministic estimator if tokenizer fails.
		}
	}
	return estimateTextTokens(text);
}

export interface TokenBudgetCandidate {
	id: string;
	kind: "rule" | "skill" | "mcp";
	name: string;
	displayName: string;
	scope: ExtensionScopeLayer;
	effectiveScope: ExtensionScopeLayer;
	enabled: boolean;
	parentPluginId?: string;
	workspaceRoot?: string;
	indexTokens: number;
	fullTokens: number;
	/** Real tool count reported by a live or cached MCP server (`undefined` if unknown). */
	toolCount?: number;
	/** Per-tool schema token estimates for MCP servers enabling single-tool eviction. */
	tools?: readonly ExcludedMcpToolSummary[];
	alwaysApply?: boolean;
	deepLink: string;
	sourceUri?: string;
}

export interface ComputeTokenBudgetInput {
	projectId: string | null;
	workspaceFilter?: string | null;
	approximate?: boolean;
	budgets?: Partial<ProjectTokenBudgets>;
	autoDegradeOverBudget?: boolean;
	candidates: readonly TokenBudgetCandidate[];
	now?: number;
}

/** Lower score = demoted/excluded earlier when over budget. */
const SCOPE_RETENTION_RANK: Record<ExtensionScopeLayer, number> = {
	builtin: 0,
	global: 1,
	project: 2,
};

function compareEvictionOrder(
	a: { scope: ExtensionScopeLayer; cost: number; id: string },
	b: { scope: ExtensionScopeLayer; cost: number; id: string },
): number {
	const scopeDiff = SCOPE_RETENTION_RANK[a.scope] - SCOPE_RETENTION_RANK[b.scope];
	if (scopeDiff !== 0) return scopeDiff;
	if (b.cost !== a.cost) return b.cost - a.cost;
	return a.id.localeCompare(b.id);
}

function normalizeBudgets(raw?: Partial<ProjectTokenBudgets>): ProjectTokenBudgets {
	const positive = (v: unknown, fallback: number): number =>
		typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
	const out: ProjectTokenBudgets = {
		rulesMaxTokens: positive(raw?.rulesMaxTokens, DEFAULT_PROJECT_TOKEN_BUDGETS.rulesMaxTokens),
		extensionsMaxTokens: positive(raw?.extensionsMaxTokens, DEFAULT_PROJECT_TOKEN_BUDGETS.extensionsMaxTokens),
	};
	if (
		typeof raw?.skillsSubLimitTokens === "number" &&
		Number.isFinite(raw.skillsSubLimitTokens) &&
		raw.skillsSubLimitTokens >= 0
	) {
		out.skillsSubLimitTokens = Math.floor(raw.skillsSubLimitTokens);
	}
	if (
		typeof raw?.mcpSubLimitTokens === "number" &&
		Number.isFinite(raw.mcpSubLimitTokens) &&
		raw.mcpSubLimitTokens >= 0
	) {
		out.mcpSubLimitTokens = Math.floor(raw.mcpSubLimitTokens);
	}
	return out;
}

function percentOf(used: number, limit: number): number {
	if (limit <= 0) return used > 0 ? 100 : 0;
	return Math.round((used / limit) * 1000) / 10;
}

function summarizeCategory(items: readonly ProjectTokenBudgetItem[], limitTokens: number): ProjectTokenBudgetCategory {
	let usedTokens = 0;
	let includedCount = 0;
	let demotedCount = 0;
	let excludedCount = 0;
	let disabledCount = 0;
	for (const item of items) {
		usedTokens += item.activeTokens;
		if (item.budgetStatus === "included") includedCount++;
		else if (item.budgetStatus === "demoted_pointer") demotedCount++;
		else if (item.budgetStatus === "excluded") excludedCount++;
		else disabledCount++;
	}
	return {
		usedTokens,
		limitTokens,
		percent: percentOf(usedTokens, limitTokens),
		overBudget: usedTokens > limitTokens,
		includedCount,
		demotedCount,
		excludedCount,
		disabledCount,
	};
}

function pathsMatchFilter(itemRoot: string | undefined, filter: string | null): boolean {
	if (!filter) return true;
	if (!itemRoot) return false;
	const norm = (p: string): string => {
		const slashed = p.trim().replace(/\\/g, "/").replace(/\/+$/, "");
		return /^[A-Za-z]:\//.test(slashed) ? slashed.toLowerCase() : slashed;
	};
	return norm(itemRoot) === norm(filter);
}

/**
 * Compute the full project token budget report and deterministic degradation decisions.
 */
export function computeProjectTokenBudget(input: ComputeTokenBudgetInput): ProjectTokenBudgetReport {
	const budgets = normalizeBudgets(input.budgets);
	const autoDegrade = input.autoDegradeOverBudget !== false;
	const workspaceFilter = input.workspaceFilter?.trim() || null;

	const filtered = input.candidates.filter(c => pathsMatchFilter(c.workspaceRoot, workspaceFilter));
	const candidateToolsById = new Map<string, readonly ExcludedMcpToolSummary[]>();
	const items: ProjectTokenBudgetItem[] = filtered.map(c => {
		const indexTokens = Math.max(0, Math.round(c.indexTokens));
		const fullTokens = Math.max(indexTokens, Math.round(c.fullTokens));
		const baseActive = !c.enabled
			? 0
			: c.kind === "rule"
				? c.alwaysApply
					? fullTokens
					: indexTokens
				: c.kind === "skill"
					? indexTokens
					: fullTokens;
		if (c.kind === "mcp" && c.tools && c.tools.length > 0) {
			candidateToolsById.set(c.id, c.tools);
		}
		return {
			id: c.id,
			kind: c.kind,
			name: c.name,
			displayName: c.displayName,
			scope: c.scope,
			effectiveScope: c.effectiveScope,
			...(c.parentPluginId ? { parentPluginId: c.parentPluginId } : {}),
			...(c.workspaceRoot ? { workspaceRoot: c.workspaceRoot } : {}),
			indexTokens,
			fullTokens,
			activeTokens: baseActive,
			budgetStatus: c.enabled ? "included" : "disabled",
			...(c.toolCount !== undefined ? { toolCount: c.toolCount } : {}),
			deepLink: c.deepLink,
			...(c.sourceUri ? { sourceUri: c.sourceUri } : {}),
			...(c.alwaysApply !== undefined ? { alwaysApply: c.alwaysApply } : {}),
		};
	});

	const ruleItems = items.filter(i => i.kind === "rule");
	const skillItems = items.filter(i => i.kind === "skill");
	const mcpItems = items.filter(i => i.kind === "mcp");
	const extItems = [...skillItems, ...mcpItems];

	// Step A: Rules — demote largest alwaysApply rules from lowest scope to path pointers.
	const rulesInitial = ruleItems.reduce((sum, i) => sum + i.activeTokens, 0);
	const rulesRawOverBudget = rulesInitial > budgets.rulesMaxTokens;
	if (autoDegrade && rulesRawOverBudget) {
		let used = rulesInitial;
		const demotable = ruleItems
			.filter(i => i.budgetStatus === "included" && i.alwaysApply === true && i.fullTokens > i.indexTokens)
			.sort((a, b) =>
				compareEvictionOrder(
					{ scope: a.scope, cost: a.fullTokens - a.indexTokens, id: a.id },
					{ scope: b.scope, cost: b.fullTokens - b.indexTokens, id: b.id },
				),
			);
		for (const item of demotable) {
			if (used <= budgets.rulesMaxTokens) break;
			const saved = item.activeTokens - item.indexTokens;
			item.activeTokens = item.indexTokens;
			item.budgetStatus = "demoted_pointer";
			item.budgetReason = "over_rules_budget";
			used -= saved;
		}
	}

	// Step B1: Optional per-domain sub-limits inside extensionsMaxTokens.
	// MCP servers carrying per-tool estimates evict individual heavy tools first
	// so the remaining tools stay usable (Antigravity parity); servers without
	// known tool lists fall back to deterministic whole-server eviction.
	const applyExclusionLimit = (pool: ProjectTokenBudgetItem[], limit: number, reason: string): void => {
		let used = pool.reduce((sum, i) => sum + i.activeTokens, 0);
		if (used <= limit) return;
		interface EvictionUnit {
			item: ProjectTokenBudgetItem;
			tool?: ExcludedMcpToolSummary;
			scope: ExtensionScopeLayer;
			cost: number;
			id: string;
		}
		const units: EvictionUnit[] = [];
		for (const item of pool) {
			if (item.budgetStatus !== "included" || item.activeTokens <= 0) continue;
			const tools = candidateToolsById.get(item.id);
			if (item.kind === "mcp" && tools && tools.length > 0) {
				const alreadyExcluded = new Set((item.excludedTools ?? []).map(t => t.name));
				for (const tool of tools) {
					if (alreadyExcluded.has(tool.name) || tool.tokens <= 0) continue;
					units.push({ item, tool, scope: item.scope, cost: tool.tokens, id: `${item.id}::${tool.name}` });
				}
			} else {
				units.push({ item, scope: item.scope, cost: item.activeTokens, id: item.id });
			}
		}
		units.sort(compareEvictionOrder);
		for (const unit of units) {
			if (used <= limit) break;
			const { item, tool } = unit;
			if (!tool) {
				used -= item.activeTokens;
				item.activeTokens = 0;
				item.budgetStatus = "excluded";
				item.budgetReason = reason;
				continue;
			}
			const serverTools = candidateToolsById.get(item.id) ?? [];
			used -= unit.cost;
			item.activeTokens = Math.max(0, item.activeTokens - unit.cost);
			const nextExcluded = [...(item.excludedTools ?? []), tool];
			item.excludedTools = nextExcluded;
			item.excludedToolCount = nextExcluded.length;
			item.excludedToolTokens = (item.excludedToolTokens ?? 0) + tool.tokens;
			item.budgetReason = reason;
			if (nextExcluded.length >= serverTools.length) {
				item.activeTokens = 0;
				item.budgetStatus = "excluded";
			}
		}
	};

	const extInitial = extItems.reduce((sum, i) => sum + i.activeTokens, 0);
	let anySubLimitOver = false;
	if (budgets.skillsSubLimitTokens !== undefined) {
		const skillInitial = skillItems.reduce((sum, i) => sum + i.activeTokens, 0);
		if (skillInitial > budgets.skillsSubLimitTokens) anySubLimitOver = true;
		if (autoDegrade) applyExclusionLimit(skillItems, budgets.skillsSubLimitTokens, "over_skills_sublimit");
	}
	if (budgets.mcpSubLimitTokens !== undefined) {
		const mcpInitial = mcpItems.reduce((sum, i) => sum + i.activeTokens, 0);
		if (mcpInitial > budgets.mcpSubLimitTokens) anySubLimitOver = true;
		if (autoDegrade) applyExclusionLimit(mcpItems, budgets.mcpSubLimitTokens, "over_mcp_sublimit");
	}

	// Step B2: Combined Skills + MCP limit.
	const extAfterSub = extItems.reduce((sum, i) => sum + i.activeTokens, 0);
	const extRawOverBudget = extAfterSub > budgets.extensionsMaxTokens;
	if (autoDegrade && extRawOverBudget) {
		applyExclusionLimit(extItems, budgets.extensionsMaxTokens, "over_extensions_budget");
	}

	const rulesSummary = summarizeCategory(ruleItems, budgets.rulesMaxTokens);
	const extSummary = summarizeCategory(extItems, budgets.extensionsMaxTokens);
	const skillsBase = summarizeCategory(skillItems, budgets.skillsSubLimitTokens ?? budgets.extensionsMaxTokens);
	const mcpBase = summarizeCategory(mcpItems, budgets.mcpSubLimitTokens ?? budgets.extensionsMaxTokens);

	// Preserve pre-degradation over-budget signal so the UI still warns the user that items were degraded/excluded.
	// Sort deterministically by id so report arrays never depend on filesystem/discovery order.
	const demotedItems = items
		.filter(i => i.budgetStatus === "demoted_pointer")
		.sort((a, b) => a.id.localeCompare(b.id));
	const excludedItems = items.filter(i => i.budgetStatus === "excluded").sort((a, b) => a.id.localeCompare(b.id));
	const mcpExcludedToolCount = mcpItems.reduce((sum, item) => sum + (item.excludedToolCount ?? 0), 0);
	const mcpPartialCount = mcpItems.filter(i => i.budgetStatus !== "excluded" && (i.excludedToolCount ?? 0) > 0).length;
	const overBudget =
		rulesRawOverBudget ||
		extRawOverBudget ||
		anySubLimitOver ||
		rulesSummary.overBudget ||
		extSummary.overBudget ||
		demotedItems.length > 0 ||
		excludedItems.length > 0 ||
		mcpExcludedToolCount > 0;

	const notices: string[] = [];
	if (demotedItems.length > 0) notices.push(`${demotedItems.length} rule(s) demoted to pointers`);
	if (excludedItems.length > 0 || mcpExcludedToolCount > 0) {
		const exSkills = excludedItems.filter(i => i.kind === "skill").length;
		const exMcpServers = excludedItems.filter(i => i.kind === "mcp" && !i.excludedToolCount).length;
		if (exSkills > 0) notices.push(`${exSkills} skill(s) excluded`);
		if (mcpExcludedToolCount > 0) notices.push(`${mcpExcludedToolCount} MCP tool(s) excluded`);
		else if (exMcpServers > 0) notices.push(`${exMcpServers} MCP server(s) excluded`);
		else if (mcpPartialCount > 0) notices.push(`${mcpPartialCount} MCP server(s) trimmed`);
	}
	const budgetLink = input.projectId ? `app://project/${input.projectId}/budget` : "app://settings/context";
	const promptNotice =
		notices.length > 0
			? `Project token budget exceeded: ${notices.join(", ")}. Review at ${budgetLink}.`
			: extInitial > budgets.extensionsMaxTokens && !autoDegrade
				? `Project extensions exceed ${budgets.extensionsMaxTokens} tokens (${extInitial}). Review at ${budgetLink}.`
				: undefined;

	return {
		projectId: input.projectId,
		workspaceFilter,
		approximate: input.approximate !== false,
		autoDegradeOverBudget: autoDegrade,
		budgets,
		rules: { ...rulesSummary, overBudget: rulesRawOverBudget || rulesSummary.overBudget },
		extensions: {
			...extSummary,
			percent: percentOf(extInitial, budgets.extensionsMaxTokens),
			overBudget: extRawOverBudget || anySubLimitOver || extSummary.overBudget,
		},
		skills: {
			usedTokens: skillsBase.usedTokens,
			limitTokens: budgets.skillsSubLimitTokens ?? budgets.extensionsMaxTokens,
			percent: skillsBase.percent,
			percentOfCombined: percentOf(skillsBase.usedTokens, budgets.extensionsMaxTokens),
			includedCount: skillsBase.includedCount,
			demotedCount: skillsBase.demotedCount,
			excludedCount: skillsBase.excludedCount,
			disabledCount: skillsBase.disabledCount,
		},
		mcp: {
			usedTokens: mcpBase.usedTokens,
			limitTokens: budgets.mcpSubLimitTokens ?? budgets.extensionsMaxTokens,
			percent: mcpBase.percent,
			percentOfCombined: percentOf(mcpBase.usedTokens, budgets.extensionsMaxTokens),
			includedCount: mcpBase.includedCount,
			demotedCount: mcpBase.demotedCount,
			excludedCount: mcpBase.excludedCount,
			disabledCount: mcpBase.disabledCount,
			...(mcpExcludedToolCount > 0 ? { excludedToolCount: mcpExcludedToolCount } : {}),
		},
		overBudget,
		items,
		demotedItems,
		excludedItems,
		...(promptNotice ? { promptNotice } : {}),
		computedAt: input.now ?? Date.now(),
	};
}

/**
 * Resolved project-level prompt filtering overlay derived from
 * `ProjectConfigService.resolveProjectState`.
 */
export interface ProjectPromptOverlay {
	projectId: string | null;
	disabledSkillNames: ReadonlySet<string>;
	excludedSkillNames: ReadonlySet<string>;
	disabledRuleNames: ReadonlySet<string>;
	demotedRuleNames: ReadonlySet<string>;
	disabledMcpNames: ReadonlySet<string>;
	excludedMcpNames: ReadonlySet<string>;
	/** Public MCP tool names (`mcp__<server>_<tool>`) excluded individually over budget. */
	excludedMcpToolNames: ReadonlySet<string>;
	promptNotice?: string;
}

/** Build the pure session prompt overlay from resolved extensions + token budget report. */
export function buildProjectPromptOverlay(
	extensions: readonly ExtensionManifestEntry[],
	budget: ProjectTokenBudgetReport,
): ProjectPromptOverlay {
	const disabledSkillNames = new Set<string>();
	const excludedSkillNames = new Set<string>();
	const disabledRuleNames = new Set<string>();
	const demotedRuleNames = new Set<string>();
	const disabledMcpNames = new Set<string>();
	const excludedMcpNames = new Set<string>();
	const excludedMcpToolNames = new Set<string>();

	for (const ext of extensions) {
		if (!ext.enabled) {
			if (ext.kind === "skill") disabledSkillNames.add(ext.name);
			else if (ext.kind === "rule") disabledRuleNames.add(ext.name);
			else if (ext.kind === "mcp") disabledMcpNames.add(ext.name);
			continue;
		}
		if (ext.budgetStatus === "demoted_pointer" && ext.kind === "rule") {
			demotedRuleNames.add(ext.name);
		} else if (ext.budgetStatus === "excluded") {
			if (ext.kind === "skill") excludedSkillNames.add(ext.name);
			else if (ext.kind === "mcp") excludedMcpNames.add(ext.name);
		}
		if (ext.kind === "mcp" && ext.excludedTools && ext.excludedTools.length > 0) {
			for (const tool of ext.excludedTools) {
				excludedMcpToolNames.add(createMCPToolName(ext.name, tool.name));
			}
		}
	}

	return {
		projectId: budget.projectId,
		disabledSkillNames,
		excludedSkillNames,
		disabledRuleNames,
		demotedRuleNames,
		disabledMcpNames,
		excludedMcpNames,
		excludedMcpToolNames,
		...(budget.promptNotice ? { promptNotice: budget.promptNotice } : {}),
	};
}

/** True when a tool or server name belongs to a blocked MCP server. */
export function isBlockedMcpName(name: string, blockedServers: ReadonlySet<string>): boolean {
	if (blockedServers.size === 0) return false;
	if (blockedServers.has(name)) return true;
	const lower = name.toLowerCase();
	for (const server of blockedServers) {
		const s = server.toLowerCase();
		if (lower === s) return true;
		if (lower.startsWith(`mcp__${s}__`) || lower.startsWith(`${s}__`) || lower.startsWith(`${s}:`)) {
			return true;
		}
	}
	return false;
}
