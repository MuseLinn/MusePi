/**
 * Shared wire contracts for project-scoped extension management,
 * progressive disclosure token budgets, and client UI deep links.
 *
 * Dependency-free so `@musepi/client-core`, `apps/desktop`, and
 * `@musepi/pi-coding-agent` share one canonical schema.
 */

export type ExtensionScopeLayer = "builtin" | "global" | "project";

export type ManagedExtensionKind = "rule" | "skill" | "plugin" | "mcp" | "hook";

export type ExtensionBudgetStatus = "included" | "demoted_pointer" | "excluded" | "disabled";

export type DeepLinkKind = "settings" | "project" | "plugin" | "skill" | "mcp" | "panel" | "session" | "view" | "file";

export type ExtensionDisclosureMode = "index" | "pointer" | "inline";

export interface ProjectExtensionOverride {
	/** Explicit project-level enablement; null/undefined inherits Global/Built-in. */
	enabled?: boolean | null;
	/** Optional plugin feature/component overrides (plugins only). */
	features?: string[];
	/** Optional disclosure mode override (rules/skills only). */
	disclosure?: ExtensionDisclosureMode;
	/** Non-sensitive config overrides only; secrets are forbidden here. */
	config?: Record<string, unknown>;
	updatedAt: number;
	/** Write separation: persisted overrides are user-authored via the UI. */
	updatedBy: "user";
}

export interface ProjectTokenBudgets {
	/** Always-apply + indexed rules budget (default 20,000). */
	rulesMaxTokens: number;
	/** Combined skills + MCP tools budget (default 20,000). */
	extensionsMaxTokens: number;
	/** Optional per-domain sub-limit inside extensionsMaxTokens. */
	skillsSubLimitTokens?: number;
	mcpSubLimitTokens?: number;
}

export const DEFAULT_PROJECT_TOKEN_BUDGETS: Readonly<ProjectTokenBudgets> = {
	rulesMaxTokens: 20_000,
	extensionsMaxTokens: 20_000,
};

export interface ProjectConfig {
	version: 1;
	projectId: string;
	/** Mirrors WorkspaceProject roots for convenience; WorkspaceRegistry remains authoritative. */
	roots?: string[];
	/** Map from canonical extension ID (`<kind>:<name>`) to project override. */
	extensionOverrides: Record<string, ProjectExtensionOverride>;
	tokenBudgets?: Partial<ProjectTokenBudgets>;
	/** Automatically demote large rules / exclude large extensions over budget (default true). */
	autoDegradeOverBudget?: boolean;
	updatedAt: number;
}

export interface ExtensionTokenEstimate {
	/** Progressive disclosure cost (name + description + globs). */
	indexTokens: number;
	/** Full inline payload cost (rule body / full MCP tool schema / SKILL.md). */
	fullTokens: number;
	/** Active cost currently injected into the model prompt. */
	activeTokens: number;
}

export interface ExcludedMcpToolSummary {
	name: string;
	tokens: number;
}

export interface ExtensionManifestEntry {
	id: string;
	kind: ManagedExtensionKind;
	name: string;
	displayName: string;
	description?: string;
	/** Where the extension definition originates. */
	sourceScope: ExtensionScopeLayer;
	/** Which layer supplies the effective enablement in this project. */
	effectiveScope: ExtensionScopeLayer;
	/** Whether the extension is enabled in the Global/Built-in layers. */
	globalEnabled: boolean;
	/** Explicit project override (`null`/`undefined` = inherit). */
	projectOverride?: boolean | null;
	/** Final effective enablement in this project. */
	enabled: boolean;
	/** Disabled because parent plugin or source is off. */
	disabledReason?: "item-disabled" | "provider-disabled" | "parent-disabled" | "shadowed";
	/** Read-only built-in/theme items cannot be toggled. */
	readonly?: boolean;
	parentPluginId?: string;
	/** Workspace root that owns a project-local extension, if any. */
	workspaceRoot?: string;
	tokenEstimate: ExtensionTokenEstimate;
	budgetStatus: ExtensionBudgetStatus;
	budgetReason?: string;
	/** Real tool count reported by a live or cached MCP server (`undefined` if unknown). */
	toolCount?: number;
	/** Number of individual MCP tools excluded to stay within budget. */
	excludedToolCount?: number;
	/** Sum of estimated tokens removed by per-tool MCP exclusion. */
	excludedToolTokens?: number;
	/** Names and token costs of individually excluded MCP tools. */
	excludedTools?: ExcludedMcpToolSummary[];
	/** Validated client deep link (`app://...`). */
	deepLink: string;
	/** Optional resource URI (e.g. `skill://...`, `rule://...`) without body text. */
	sourceUri?: string;
}

/** Lightweight model-facing introspection row (no bodies, no secrets). */
export interface ExtensionIntrospectionRow {
	id: string;
	kind: ManagedExtensionKind;
	name: string;
	scope: ExtensionScopeLayer;
	effectiveScope: ExtensionScopeLayer;
	enabled: boolean;
	budgetStatus: ExtensionBudgetStatus;
	tokenEstimate: number;
	deepLink: string;
	description?: string;
}

export interface ProjectTokenBudgetItem {
	id: string;
	kind: "rule" | "skill" | "mcp";
	name: string;
	displayName: string;
	scope: ExtensionScopeLayer;
	effectiveScope: ExtensionScopeLayer;
	parentPluginId?: string;
	workspaceRoot?: string;
	indexTokens: number;
	fullTokens: number;
	activeTokens: number;
	budgetStatus: ExtensionBudgetStatus;
	budgetReason?: string;
	/** Real tool count reported by a live or cached MCP server (`undefined` if unknown). */
	toolCount?: number;
	/** Number of individual MCP tools excluded to stay within budget. */
	excludedToolCount?: number;
	/** Sum of estimated tokens removed by per-tool MCP exclusion. */
	excludedToolTokens?: number;
	/** Names and token costs of individually excluded MCP tools. */
	excludedTools?: ExcludedMcpToolSummary[];
	deepLink: string;
	sourceUri?: string;
	alwaysApply?: boolean;
}

export interface ProjectTokenBudgetCategory {
	usedTokens: number;
	limitTokens: number;
	percent: number;
	overBudget: boolean;
	includedCount: number;
	demotedCount: number;
	excludedCount: number;
	disabledCount: number;
}

export interface ProjectTokenBudgetReport {
	projectId: string | null;
	workspaceFilter: string | null;
	approximate: boolean;
	autoDegradeOverBudget: boolean;
	budgets: ProjectTokenBudgets;
	rules: ProjectTokenBudgetCategory;
	/** Combined Skills + MCP Tools budget summary. */
	extensions: ProjectTokenBudgetCategory;
	skills: Omit<ProjectTokenBudgetCategory, "limitTokens" | "overBudget"> & {
		limitTokens: number;
		percentOfCombined: number;
	};
	mcp: Omit<ProjectTokenBudgetCategory, "limitTokens" | "overBudget"> & {
		limitTokens: number;
		percentOfCombined: number;
		/** Total individual MCP tools excluded across all servers (when tool lists are known). */
		excludedToolCount?: number;
	};
	overBudget: boolean;
	items: ProjectTokenBudgetItem[];
	demotedItems: ProjectTokenBudgetItem[];
	excludedItems: ProjectTokenBudgetItem[];
	/** Concise summary suitable for a system prompt notice when over budget. */
	promptNotice?: string;
	computedAt: number;
}

export interface DeepLinkSpec {
	kind: DeepLinkKind;
	pattern: string;
	description: string;
}
