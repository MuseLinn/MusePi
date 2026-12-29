/**
 * Shared wire types for static plugin declarations and live Cordis runtime inventories.
 * Zero runtime dependencies.
 */

export interface PluginStaticSlotItem {
	readonly name: string;
	readonly hosted: boolean;
}

export interface PluginStaticFileViewer {
	readonly extensions: readonly string[];
	readonly label: string;
	readonly panelSlot: string;
}

export interface PluginStaticSkillSummary {
	readonly name: string;
	readonly description?: string;
	readonly filePath?: string;
	readonly indexTokens?: number;
	readonly fullTokens?: number;
}

export interface PluginStaticCommandSummary {
	readonly name: string;
	readonly description?: string;
}

export interface PluginStaticRuleSummary {
	readonly name: string;
	readonly description?: string;
	readonly tokens?: number;
	readonly filePath?: string;
}

export interface PluginStaticAgentSummary {
	readonly name: string;
	readonly description?: string;
	readonly filePath?: string;
}

export interface PluginStaticHookSummary {
	readonly name: string;
	readonly event?: string;
	readonly matcher?: string;
	readonly command?: string;
	readonly timeout?: number;
	readonly filePath?: string;
	readonly rawDefinition?: string;
}

export interface PluginStaticMcpSummary {
	readonly name: string;
	readonly transport?: "stdio" | "http" | "sse";
	readonly command?: string;
	readonly url?: string;
}

export interface PluginStaticMetadata {
	readonly author?: string;
	readonly authorUrl?: string;
	readonly license?: string;
	readonly homepage?: string;
	readonly repository?: string;
	readonly readmePath?: string;
	readonly readmePathZh?: string;
}

export interface PluginStaticCounts {
	readonly skills: number;
	readonly agents: number;
	readonly rules: number;
	readonly commands: number;
	readonly mcpServers: number;
	readonly hooks: number;
	readonly extensions: number;
	readonly slots: number;
	readonly uiModules: number;
	readonly assets: number;
}

export interface PluginStaticItems {
	readonly skills: readonly string[];
	readonly agents: readonly string[];
	readonly rules: readonly string[];
	readonly commands: readonly string[];
	readonly mcpServers: readonly string[];
	readonly hooks: readonly string[];
	readonly extensions: readonly string[];
	readonly slots: readonly PluginStaticSlotItem[];
	readonly uiModules: readonly string[];
	readonly assets: readonly string[];
}

export interface PluginStaticInventory {
	readonly manifests: readonly string[];
	readonly counts: PluginStaticCounts;
	readonly items: PluginStaticItems;
	readonly dynamicSlotCalls: number;
	/** Starter prompts declared in `plugin.json` or `package.json` (`musepi.suggestedPrompts`). */
	readonly suggestedPrompts?: readonly string[];
	/** File-extension → right-panel slot associations declared in `package.json` (`musepi.fileViewers`). */
	readonly fileViewers?: readonly PluginStaticFileViewer[];
	readonly skillDetails?: readonly PluginStaticSkillSummary[];
	readonly commandDetails?: readonly PluginStaticCommandSummary[];
	readonly ruleDetails?: readonly PluginStaticRuleSummary[];
	readonly agentDetails?: readonly PluginStaticAgentSummary[];
	readonly hookDetails?: readonly PluginStaticHookSummary[];
	readonly mcpDetails?: readonly PluginStaticMcpSummary[];
	readonly metadata?: PluginStaticMetadata;
}

export interface PluginRuntimeToolSummary {
	readonly name: string;
	readonly label?: string;
	readonly description?: string;
	readonly tokens?: number;
}

export interface PluginRuntimeSlotSummary {
	readonly slot: string;
	readonly label?: string;
	readonly availability?: string;
}

export interface PluginRuntimeToolViewSummary {
	readonly tool: string;
	readonly label?: string;
}

export interface PluginRuntimeWidgetSummary {
	readonly type: string;
	readonly label?: string;
}

export interface PluginRuntimeCommandSummary {
	readonly name: string;
	readonly description?: string;
}

export interface PluginRuntimePromptSectionSummary {
	readonly name: string;
	readonly tokens?: number;
}

export interface PluginRuntimeCounts {
	readonly tools: number;
	readonly toolViews: number;
	readonly commands: number;
	readonly settings: number;
	readonly slots: number;
	readonly rpc: number;
	readonly systemPromptSections: number;
	readonly subagents: number;
	readonly widgets: number;
	readonly services: number;
}

export interface PluginRuntimeInventory {
	readonly tools: readonly string[];
	readonly toolViews: readonly string[];
	readonly commands: readonly string[];
	readonly settings: readonly string[];
	readonly slots: readonly string[];
	readonly rpc: readonly string[];
	readonly systemPromptSections: readonly string[];
	readonly subagents: readonly string[];
	readonly widgets: readonly string[];
	readonly services: readonly string[];
	readonly counts: PluginRuntimeCounts;
	readonly toolDetails?: readonly PluginRuntimeToolSummary[];
	readonly slotDetails?: readonly PluginRuntimeSlotSummary[];
	readonly toolViewDetails?: readonly PluginRuntimeToolViewSummary[];
	readonly widgetDetails?: readonly PluginRuntimeWidgetSummary[];
	readonly commandDetails?: readonly PluginRuntimeCommandSummary[];
	readonly promptSectionDetails?: readonly PluginRuntimePromptSectionSummary[];
}
