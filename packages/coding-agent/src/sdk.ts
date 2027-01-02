import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	Agent,
	type AgentEvent,
	type AgentMessage,
	type AgentOptions,
	type AgentTelemetryConfig,
	type AgentTool,
	AppendOnlyContextManager,
	filterProviderReplayMessages,
	type PauseGate,
	type ThinkingLevel,
} from "@musepi/pi-agent-core";
import type {
	CredentialDisabledEvent,
	Effort,
	GenerateContext,
	Message,
	Model,
	ModelUsageHealth,
	ProviderSessionState,
	ServiceTier,
	SimpleStreamOptions,
} from "@musepi/pi-ai";
import { resolveApiKeyOnce } from "@musepi/pi-ai/auth-retry";
import type { Dialect } from "@musepi/pi-ai/dialect";
import {
	getOpenAICodexTransportDetails,
	prewarmOpenAICodexResponses,
} from "@musepi/pi-ai/providers/openai-codex-responses";
import { toolWireSchema } from "@musepi/pi-ai/utils/schema";
import { FALLBACK_DIALECT, preferredDialect } from "@musepi/pi-catalog/identity";
import type { Component } from "@musepi/pi-tui";
import { $env, $flag, getAgentDir, getProjectDir, logger, postmortem, prompt, Snowflake } from "@musepi/pi-utils";
import { INTENT_FIELD } from "@musepi/pi-wire";
import {
	discoverAdvisorConfigs,
	discoverWatchdogFiles,
	formatActiveRepoWatchdogPrompt,
	formatAdvisorContextPrompt,
	loadAdvisorTranscriptCosts,
} from "./advisor";
import type { Surface } from "./assembly/types.ts";
import { AsyncJobManager } from "./async";
import { AutoLearnController, buildAutoLearnInstructions } from "./autolearn/controller";
import { createAutoresearchExtension } from "./autoresearch";
import { loadCapability } from "./capability";
import { resolveEffectiveDisabledExtensions } from "./capability/plugin-identity";
import { type Rule, ruleCapability, setActiveRules } from "./capability/rule";
import { bucketRules } from "./capability/rule-buckets";
import { shouldEnableAppendOnlyContext } from "./config/append-only-context-mode";
import { shouldInlineToolDescriptors } from "./config/inline-tool-descriptors-mode";
import { isAuthenticated, kNoAuth, ModelRegistry } from "./config/model-registry";
import {
	formatModelSelectorValue,
	formatModelString,
	formatModelStringWithRouting,
	getModelMatchPreferences,
	parseModelPattern,
	parseModelString,
	pickDefaultAvailableModel,
	resolveAllowedModels,
	resolveCliModel,
	resolveConfiguredModelPatterns,
	resolveModelRoleValue,
} from "./config/model-resolver";
import { loadPromptTemplates as loadPromptTemplatesInternal, type PromptTemplate } from "./config/prompt-templates";
import { applyProviderGlobalsFromSettings } from "./config/provider-globals";
import { buildServiceTierByFamily } from "./config/service-tier";
import { Settings, type SkillsSettings } from "./config/settings";
import type { SettingPath } from "./config/settings-schema";
import { botConnectorOffSet, filterToolsForBot } from "./connectors/bot-filter";
import type { ConnectorConnectOutcome } from "./connectors/connect-outcome";
import { CursorExecHandlers, type CursorMcpResourceAdapter } from "./cursor";
import { createBridgeEditTool, createBridgeGrepFactory } from "./cursor-bridge-tools";
import { PRODUCT_SKILL_NAMES } from "./plugins/prompt/product-skills/index";
import { collabTool, type CollabToolHandle } from "./tools/collab";
import type { PluginManagementHandle } from "./tools/plugin-manager";
import { jsonSchemaToTsType } from "./tools/run-code-signatures";
import { type ScheduledTaskHandle, scheduleTaskTool } from "./tools/schedule-task";
import "./discovery";
import { createImageUrlServiceFromSettings } from "./blob-broker/service";
import { wrapStreamFnWithBlobUrlFallback } from "./blob-broker/stream-fallback";
import type { BotCodeMode } from "./bots/store";
import { initializeWithSettings } from "./discovery";
import { discoverBundledPresetPluginPackages } from "./discovery/builtin";
import { setInvocationConfiguredExtensions, withOmpExtensionRootScope } from "./discovery/omp-extension-roots";
import { disposeAllJuliaKernelSessions, disposeJuliaKernelSessionsByOwner } from "./eval/jl/executor";
import { disposeVmContextsByOwner } from "./eval/js/context-manager";
import { disposeAllKernelSessions, disposeKernelSessionsByOwner } from "./eval/py/executor";
import { disposeAllRubyKernelSessions, disposeRubyKernelSessionsByOwner } from "./eval/rb/executor";
import { defaultEvalSessionId } from "./eval/session-id";
import { isCapabilityActive } from "./extensibility/capability-activation";
import {
	type CustomCommandsLoadResult,
	loadCustomCommands as loadCustomCommandsInternal,
	type LoadedCustomCommand,
} from "./extensibility/custom-commands";
import { discoverCustomToolPaths, loadCustomTools, type ToolPathWithSource } from "./extensibility/custom-tools";
import type { CustomTool, CustomToolContext, CustomToolSessionEvent } from "./extensibility/custom-tools/types";
import {
	CREATION_RING_TOOL_NAMES,
	EXTENSION_META_TOOL_NAMES,
	isCreationRingToolName,
} from "./extensibility/extension-meta-tools";
import {
	discoverAndLoadExtensions,
	discoverExtensionPaths,
	emitSessionStartEvent,
	type ExtensionContext,
	type ExtensionFactory,
	type ExtensionModeDefinition,
	ExtensionRunner,
	ExtensionToolWrapper,
	type ExtensionUIContext,
	type LoadExtensionsResult,
	loadPluginFromFactory,
	pluginHostOwner,
	type RegisteredTool,
	type ToolDefinition,
	wrapRegisteredTools,
} from "./extensibility/extensions";
import { defaultExtensionHandlerTimeoutMs } from "./extensibility/extensions/handler-timeout";
// Class import off the barrel: the extensions index deliberately omits it, so
// the preload path takes it from the owning module like `session-loader` does.
import { PluginRuntime } from "./extensibility/plugin-runtime/plugin-api";
import { acquirePreset, type PresetLease } from "./extensibility/plugins/preset-pool";
import type { MountedPresetPlugin } from "./extensibility/plugins/preset-runtime";
import {
	defaultSessionConfigReader,
	loadSessionPlugins,
	loadSessionPluginsCached,
} from "./extensibility/plugins/runtime/session-loader";
import {
	loadSkillsWithRoots as loadSkillsWithRootsInternal,
	setActiveSkills,
	type Skill,
	type SkillWarning,
} from "./extensibility/skills";
import { type FileSlashCommand, loadSlashCommands as loadSlashCommandsInternal } from "./extensibility/slash-commands";
import { isBlockedMcpName, type ProjectPromptOverlay } from "./extensibility/token-budget";
import type { HindsightSessionState } from "./hindsight/state";
import { InternalUrlRouter, LocalProtocolHandler, type LocalProtocolOptions } from "./internal-urls";
import { setSharedLspEnabled } from "./lsp/client";
import { LSP_STARTUP_EVENT_CHANNEL, type LspStartupEvent } from "./lsp/startup-events";
import {
	deduplicateMCPToolsByName,
	discoverAndLoadMCPTools,
	getMCPToolOriginKey,
	type MCPLoadResult,
	MCPManager,
	MCPToolCache,
	type MCPToolsLoadResult,
	parseMCPToolName,
} from "./mcp";
import { MCP_CONNECTION_STATUS_EVENT_CHANNEL, type McpConnectionStatusEvent } from "./mcp/startup-events";
import { clearMemoryToolDeveloperInstructionsCache } from "./memories";
import { createSessionMemoryRuntimeContext, resolveMemoryBackend } from "./memory-backend";
import { memoryDirectoryFor } from "./memory-backend/memory-directory";
import { MEMORY_BACKEND_TOOL_NAMES } from "./memory-backend/tool-names";
import type { MnemopiSessionState } from "./mnemopi/state";
import { applyPendingMagicKeywords } from "./modes/magic-keyword-registry";
import {
	discoverBundledSessionPromptPluginPaths,
	ensureBundledPluginsLoaded,
	ensureHostHalfPluginsLoaded,
	resetBundledPluginsLoaded,
} from "./plugins-runtime/loader";
import { readAssetPolicy } from "./presets/asset-policy";
import { readDesignSystemSelection, registerExtensionDesignSystem } from "./presets/design-systems";
import { presetsDir } from "./presets/locations";
import { PresetRegistry, type PresetResolveScope } from "./presets/registry";
import { ensureModeTemplates, type ModeDefinition, type ResolvedMode } from "./presets/resolve";
import { STANDARD_TOP_LEVEL_TOOL_NAMES } from "./presets/standard-profile";
import { mergeSectionsIntoBase, PromptComposer } from "./prompts/composer";
import {
	type PromptContextOptions,
	PromptHost,
	removeScopedPromptHostLedger,
	replayPromptHostLedger,
	type ScopedPromptHostLedger,
} from "./prompts/host";
import { type ProjectContextHolder, registerProjectContextSections } from "./prompts/project-context";
import cordisPluginsTemplate from "./prompts/system/cordis-plugins.md" with { type: "text" };
import extensionsInventoryTemplate from "./prompts/system/extensions-inventory.md" with { type: "text" };
import lateDiagnosticTemplate from "./prompts/tools/lsp-late-diagnostic.md" with { type: "text" };
import { AgentLifecycleManager } from "./registry/agent-lifecycle";
import { type AgentRef, AgentRegistry, MAIN_AGENT_ID } from "./registry/agent-registry";
import {
	buildSessionSecretObfuscator,
	deobfuscateSessionContext,
	deobfuscateToolArguments,
	obfuscateMessages,
	obfuscateProviderContext,
	redactPlaintextPii,
	type SecretObfuscator,
} from "./secrets";
import { AgentSession, type InitialRetryFallbackState, type PlanYolo, type Prewalk } from "./session/agent-session";
import type { AgentSessionConfig } from "./session/agent-session-types";
import { discoverAuthStorage as discoverAuthStorageFromConfig } from "./session/auth-broker-config";
import type { AuthStorage } from "./session/auth-storage";
import { CacheWarmer } from "./session/cache-warmer";
import { createInterruptedTurnAbortMessage } from "./session/exit-diagnostics";
import { memoryToolNamesForMode, normalizeMemoryMode, type SessionMemoryMode } from "./session/memory-mode";
import {
	convertToLlm,
	type CustomMessage,
	LSP_LATE_DIAGNOSTIC_MESSAGE_TYPE,
	replaceLlmImagesWithText,
	USER_INTERRUPT_LABEL,
	wrapSteeringForModel,
} from "./session/messages";
import { clampProviderContextImages } from "./session/provider-image-budget";
import {
	expandDefaultRetryFallbackChains,
	findRetryFallbackCandidates,
	resolveRetryFallbackChainKey,
	type RetryFallbackResolutionContext,
} from "./session/retry-fallback-chains";
import { getRestorableSessionModels } from "./session/session-context";
import { SessionManager } from "./session/session-manager";
import { collectMountedMCPToolRoutes, projectMountedMCPXdevGuidance } from "./session/session-tools";
import { createSettingsAwareStreamFn } from "./session/settings-stream-fn";
import { SnapcompactInlineTransformer } from "./session/snapcompact-inline";
import { createSnapcompactSavingsRecorder } from "./session/snapcompact-savings-journal";
import { closeAllConnections } from "./ssh/connection-manager";
import { unmountAll } from "./ssh/sshfs-mount";
import {
	buildSystemPrompt as buildSystemPromptInternal,
	type BuildSystemPromptResult,
	loadProjectContextFiles as loadContextFilesInternal,
	projectSystemPromptToolMetadata,
} from "./system-prompt";
import { AgentOutputManager } from "./task/output-manager";
import { normalizeConcurrencyLimit } from "./task/parallel";
import { usesCodexTaskPrompt } from "./task/prompt-policy";
import { wrapStreamFnWithProviderConcurrency } from "./task/provider-concurrency";
import { isScoutSpawnable } from "./task/spawn-policy";
import type { StructuredSubagentSchemaMode } from "./task/types";
import {
	AUTO_THINKING,
	concreteThinkingLevel,
	type ConfiguredThinkingLevel,
	parseConfiguredThinkingLevel,
	parseThinkingLevel,
	resolveProvisionalAutoLevel,
	resolveThinkingLevelForModel,
	shouldDisableReasoning,
	toReasoningEffort,
} from "./thinking";
import {
	BashTool,
	BUILTIN_TOOLS,
	createOrchestratorTools,
	createTools,
	createVibeTools,
	defaultLoadModeForToolName,
	type DeferredDiagnosticsEntry,
	discoverStartupLspServers,
	EditTool,
	EvalTool,
	getSearchTools,
	GlobTool,
	GrepTool,
	HIDDEN_TOOLS,
	isMountableUnderXdev,
	listXdevTools,
	type LspStartupServerInfo,
	ReadTool,
	releaseComputerSessionsForOwner,
	resolveMountedXdevExecutable,
	supportsExternalThinking,
	type Tool,
	type ToolSession,
	warmupLspServers,
	WebSearchTool,
	WriteTool,
	xdevDocsAll,
	xdevEntries,
} from "./tools";
import { agnesVideoGenTool } from "./tools/agnes-video-gen";
import { isMCPToolName, normalizeToolNames } from "./tools/builtin-names";
import type { ClientIntrospectHandle } from "./tools/client-introspect";
import { ToolContextStore } from "./tools/context";
import { isIrcEnabled } from "./tools/coordination";
import { generateVideoTool } from "./tools/generate-video";
import { getImageGenTools } from "./tools/image-gen";
import { registerExtensionMediaProvider } from "./tools/image-providers";
import { isOfficeTool } from "./tools/office-activation";
import { wrapToolWithMetaNotice } from "./tools/output-meta";
import { isRegisteredToolEnabled } from "./tools/registered-tool-gate";
import { queueResolveHandler } from "./tools/resolve";
import { RunCodeTool } from "./tools/run-code";
import { CODE_ONLY_DIRECT_CONTROL_TOOL_SET, directToolNamesForMode } from "./tools/run-code-callable";
import { USER_TODO_EDIT_CUSTOM_TYPE } from "./tools/todo";
import { getToolsAllowlist, isToolAllowedByAllowlist } from "./tools/tool-allowlist";
import { ttsTool } from "./tools/tts";
import { WaitForScriptTool } from "./tools/wait-for-script";
import { resolveActiveRepoContext } from "./utils/active-repo-context";
import { EventBus } from "./utils/event-bus";
import { normalizeProviderContextImagesForModel } from "./utils/image-loading";
import { buildNamedToolChoice } from "./utils/tool-choice";
import { VibeSessionRegistry } from "./vibe/runtime";
import { buildWorkspaceTree, type WorkspaceTree } from "./workspace-tree";

type McpNotificationEntry = {
	serverName: string;
	uri: string;
};

type LateDiagnosticsDetails = {
	files: Array<{ path: string; summary: string; errored: boolean; messages: string[] }>;
};

/** 扩展 id = 发现路径的稳定名(目录 index 入口 → 目录名;直接文件 → 去扩展名)。
 *  与 discovery/helpers getExtensionNameFromPath 同规则 —— mode 白名单、
 *  composer source(ext:<id>)、热切 entryPath 查找必须一致,否则白名单
 *  永不匹配(<dir>/index.ts 的 basename 是 index.ts 而非目录名)。 */
export function extensionIdOf(extensionPath: string): string {
	const base = extensionPath.replace(/\\/g, "/").split("/").pop() ?? extensionPath;
	if (base === "index.ts" || base === "index.js") {
		const parts = extensionPath.replace(/\\/g, "/").split("/");
		return parts[parts.length - 2] ?? base;
	}
	const dot = base.lastIndexOf(".");
	return dot > 0 ? base.slice(0, dot) : base;
}

function buildLateDiagnosticsBatchMessage(
	entries: DeferredDiagnosticsEntry[],
): CustomMessage<LateDiagnosticsDetails> | null {
	if (entries.length === 0) return null;
	const files = entries.map(entry => ({
		path: entry.path,
		summary: entry.summary,
		messages: entry.messages,
		errored: entry.errored,
	}));
	const details: LateDiagnosticsDetails = {
		files: files.map(file => ({
			path: file.path,
			summary: file.summary,
			errored: file.errored,
			messages: file.messages,
		})),
	};
	return {
		role: "custom",
		customType: LSP_LATE_DIAGNOSTIC_MESSAGE_TYPE,
		content: prompt.render(lateDiagnosticTemplate, {
			multiple: files.length > 1,
			files,
		}),
		display: true,
		attribution: "agent",
		details,
		timestamp: Date.now(),
	};
}

function buildMcpNotificationBatchMessage(entries: McpNotificationEntry[]): AgentMessage | null {
	const resources: McpNotificationEntry[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		const key = `${entry.serverName}\0${entry.uri}`;
		if (seen.has(key)) continue;
		seen.add(key);
		resources.push(entry);
	}
	if (resources.length === 0) return null;
	const lines = [`[MCP notification] ${resources.length} resource(s) updated:`];
	for (const resource of resources) {
		lines.push(`- server="${resource.serverName}" uri=${resource.uri}`);
	}
	lines.push('Use read(path="mcp://<uri>") to inspect if relevant.');
	return {
		role: "user",
		content: [{ type: "text", text: lines.join("\n") }],
		attribution: "agent",
		timestamp: Date.now(),
	};
}

function createPendingMCPTool(name: string): Tool {
	const parsed = parseMCPToolName(name);
	const serverName = parsed?.serverName;
	const mcpToolName = parsed?.toolName ?? name;
	const label = serverName ? `${serverName}/${mcpToolName}` : name;
	const message = serverName
		? `MCP server "${serverName}" is still connecting; tool "${name}" is not yet available. Retry after the MCP connection completes.`
		: `MCP discovery is still in progress; tool "${name}" is not yet available. Retry after MCP connection completes.`;
	const tool: Tool & { mcpServerName?: string; mcpToolName?: string } = {
		name,
		label,
		description: `Pending MCP tool. ${message}`,
		parameters: {
			type: "object",
			properties: {},
			additionalProperties: true,
		},
		approval: "write",
		intent: "omit",
		mcpServerName: serverName,
		mcpToolName,
		async execute() {
			return {
				content: [{ type: "text", text: message }],
				details: { serverName, mcpToolName, isError: true },
				isError: true,
			};
		},
	};
	return tool;
}

function collectPendingMCPToolNames(explicitToolNames: readonly string[] | undefined): string[] {
	const names = new Set<string>();
	for (const name of explicitToolNames ?? []) {
		const normalized = name.toLowerCase();
		if (isMCPToolName(normalized)) names.add(normalized);
	}
	return [...names];
}

function logMCPLoadErrors(errors: MCPLoadResult["errors"]): void {
	for (const [serverName, error] of errors) {
		logger.error("MCP tool load failed", { path: `mcp:${serverName}`, error });
	}
}

function applyMCPEnvironment(result: { exaApiKeys: string[] }): void {
	if (result.exaApiKeys.length > 0 && !$env.EXA_API_KEY) {
		Bun.env.EXA_API_KEY = result.exaApiKeys[0];
	}
}

// Types
export interface CreateAgentSessionOptions {
	/** Working directory for project-local discovery. Default: getProjectDir() */
	cwd?: string;
	/** Session-scoped long-term memory behavior, persisted in the session header. */
	memoryMode?: SessionMemoryMode;
	/** Additional workspace directories beyond cwd (multi-root), absolute or cwd-relative. */
	additionalDirectories?: string[];
	/** Global config directory. Default: ~/.musepi/agent */
	agentDir?: string;
	/** Spawns to allow. Default: "*" */
	spawns?: string;

	/** Auth storage for credentials. Default: discoverAuthStorage(agentDir) */
	authStorage?: AuthStorage;
	/** Model registry. Default: discoverModels(authStorage, agentDir) */
	modelRegistry?: ModelRegistry;
	/**
	 * Request credential resolver. Defaults to the model registry's normal
	 * session-affine resolver. Security scans use this narrow seam to keep one
	 * durable OAuth row pinned for the operation without changing ordinary
	 * provider routing.
	 */
	getApiKey?: AgentOptions["getApiKey"];

	/**
	 * Freeze gate for this session's agent scope. Multi-session hosts (the
	 * GUI daemon) pass a per-session gate so pausing one session never
	 * freezes the others; inherited by subagents spawned from this session.
	 * Absent ⇒ the process-global TUI `/pause` gate applies.
	 */
	pauseGate?: PauseGate;

	/** Model to use. Default: from settings, else first available */
	model?: Model;
	/** Raw model pattern(s) (e.g. from --model CLI flag) to resolve after extensions load.
	 * Used when model lookup is deferred because extension-provided models aren't registered yet. */
	modelPattern?: string | string[];
	/** Authenticated fallback selector for deferred subagent model patterns. */
	modelPatternAuthFallback?: string;
	/** Role name used to install retry fallbacks after deferred subagent patterns resolve. */
	modelPatternFallbackRole?: string;
	/** Validated default retry chain to install when a deferred singleton pattern resolves. */
	modelPatternDefaultFallbackChain?: string[];
	/** Thinking selector. Default: from settings, else unset */
	thinkingLevel?: ConfiguredThinkingLevel;
	/** Hard ceiling on the session's thinking effort (e.g. a task spawn's `task.maxEffort`-capped hint); retry-fallback recovery re-clamps to it. */
	thinkingLevelCeiling?: Effort;
	/** OpenAI service-tier override for this session. `null` omits `service_tier`. */
	openAIServiceTier?: ServiceTier | null;
	/** Models available for cycling (Ctrl+P in interactive mode) */
	scopedModels?: Array<{ model: Model; thinkingLevel?: ThinkingLevel }>;
	/** Prewalk from the starting model to a fast/cheap target at the first edit/write once the todo list exists. */
	prewalk?: Prewalk;
	/**
	 * Own a prompt-cache warmer for this session. Defaults to on for the main
	 * agent loop; pass `false` for spawned/one-shot sessions (subagents, task
	 * executors) so they never issue paid warm requests of their own.
	 */
	cacheWarming?: boolean;
	/** Append and flush the host journal before a side-effecting tool executes. */
	flushDurableToolIntent?: AgentSessionConfig["flushDurableToolIntent"];
	/** Force read-only plan mode at start, auto-approve on the model's first resolve call, then switch to execute. */
	planYolo?: PlanYolo;

	/** Provider-facing system prompt override. Replaces the fully rendered default blocks. */
	systemPrompt?: string | string[] | ((defaultPrompt: string[]) => string | string[]);
	/** Already-loaded custom prompt text rendered through the bundled custom system prompt template. */
	customSystemPrompt?: string;
	/** Already-loaded text appended through the bundled system prompt templates. */
	appendSystemPrompt?: string;
	/** Interface label surfaced in the role line ("terminal (TUI)" /
	 *  "desktop (GUI)") so the agent knows which MusePi frontend it runs in. */
	interfaceLabel?: string;
	/**
	 * Validated project metadata (M3 creation surface, `version: 1`). When
	 * `designSystemId` references a registered design system, that system's
	 * prompt brief is injected into the session prompt via the composer
	 * (source `design-system`, order 40 — right after mode preset sections).
	 */
	projectMetadata?: Record<string, unknown>;
	/**
	 * Already-loaded title-generation system prompt override (typically
	 * {@link discoverTitleSystemPromptFile} → {@link resolvePromptInput}). When
	 * set, every automatic session-title generation path on this session — the
	 * first-input title and the replan-driven refresh — uses this prompt
	 * instead of the bundled default. Refresh on cwd change via
	 * {@link AgentSession.setTitleSystemPrompt}.
	 */
	titleSystemPrompt?: string;
	/** Optional provider-facing session identifier for prompt caches and sticky auth selection.
	 * Keeps persisted session files isolated while reusing provider-side caches. */
	providerSessionId?: string;
	/** Optional provider-facing prompt cache key, distinct from request lineage. */
	providerPromptCacheKey?: string;
	/** Whether `providerPromptCacheKey` is caller-pinned or inherited from a full fork. */
	providerPromptCacheKeySource?: "explicit" | "fork";
	/** Absolute wall-clock deadline in Unix epoch milliseconds. */
	deadline?: number;

	/** Custom tools to register (in addition to built-in tools). Accepts both CustomTool and ToolDefinition. */
	customTools?: (CustomTool | ToolDefinition)[];
	/**
	 * Daemon-injected collab share handle for the `collab` tool. Passed by
	 * daemon hosts so an agent session can start/stop remote sharing of its
	 * own session; absent in standalone TUI/CLI sessions.
	 */
	collabTool?: CollabToolHandle;
	/** Daemon-provided scheduled-task bridge for the `schedule_task` tool. */
	scheduledTasks?: ScheduledTaskHandle;
	/** Daemon-provided plugin management bridge for the `plugin_manager` tool. */
	pluginManagement?: PluginManagementHandle;
	/** Inline extensions (merged with discovery). */
	extensions?: ExtensionFactory[];
	/** Additional extension paths to load (merged with discovery). */
	additionalExtensionPaths?: string[];
	/** Disable extension discovery (explicit paths still load). */
	disableExtensionDiscovery?: boolean;
	/**
	 * Pre-loaded extensions (skips file discovery and the per-session factory
	 * call). Used by the CLI when extensions are loaded early to parse custom
	 * flags — the same process owns the returned instances, so reusing them is
	 * safe.
	 *
	 * NEVER pass this across session boundaries (e.g. parent → subagent).
	 * `Extension` instances close over a parent-bound `ExtensionAPI` (cwd,
	 * eventBus, runtime), and reusing them would route tools/handlers/commands
	 * back through the parent. For subagents, forward
	 * {@link preloadedExtensionPaths} instead.
	 *
	 * @internal
	 */
	preloadedExtensions?: LoadExtensionsResult;
	/**
	 * Pre-discovered extension source paths. When provided, the filesystem-scan
	 * inside `discoverExtensionPaths()` is skipped — the session still calls
	 * `loadExtensions()` itself so each `Extension` is bound to THIS session's
	 * `ExtensionAPI` (cwd, eventBus, runtime).
	 *
	 * This is the safe pass-through for parent → subagent forwarding.
	 */
	preloadedExtensionPaths?: string[];
	/**
	 * Pre-discovered custom-tool source paths from `.omp/tools/`, `.claude/tools/`,
	 * plugins, etc. When provided, the filesystem-scan inside
	 * `discoverCustomToolPaths()` is skipped — subagents inherit the parent's
	 * scan result and call `loadCustomTools()` themselves so each session binds
	 * tools to its OWN `CustomToolAPI` (cwd, exec, pushPendingAction, UI).
	 *
	 * Forwarding the loaded `LoadedCustomTool[]` instances directly would reuse
	 * the parent's session-bound API and route tool execution back through the
	 * parent — wrong for isolated tasks and for pending-action routing.
	 */
	preloadedCustomToolPaths?: ToolPathWithSource[];

	/** Shared event bus for tool/extension communication. Default: creates new bus. */
	eventBus?: EventBus;

	/** Skills. Default: discovered from multiple locations */
	skills?: Skill[];
	/** Rules. Default: discovered from multiple locations */
	rules?: Rule[];
	/** GenerateContext files (AGENTS.md content). Default: discovered walking up from cwd */
	contextFiles?: Array<{ path: string; content: string }>;
	/** Pre-built workspace tree (skips re-scanning; passed by parents to subagents). */
	workspaceTree?: WorkspaceTree;
	/** Prompt templates. Default: discovered from cwd/.omp/prompts/ + agentDir/prompts/ */
	promptTemplates?: PromptTemplate[];
	/** File-based slash commands. Default: discovered from commands/ directories */
	slashCommands?: FileSlashCommand[];

	/**
	 * Enable MCP capabilities. `false` skips MCP discovery and ignores
	 * `mcpManager`, preventing process-global or inherited MCP access. Default:
	 * true.
	 */
	enableMCP?: boolean;
	/** Existing MCP manager to reuse when MCP is enabled (skips discovery, propagates to toolSession). */
	mcpManager?: MCPManager;

	/** Enable LSP integration (tool, formatting, diagnostics, warmup). Default: true */
	enableLsp?: boolean;
	/** Restrict LSP to navigation and diagnostics even when enabled. Defaults to true for restricted sessions. */
	lspReadOnly?: boolean;
	/** Whether this invocation may expose IRC. `false` removes it even for subagents. */
	enableIrc?: boolean;
	/** Skip subprocess-kernel availability checks and prelude warmup */
	skipPythonPreflight?: boolean;
	/** Tool names explicitly requested (enables disabled-by-default tools) */
	toolNames?: string[];
	/** Limit the session to explicitly supplied tool names, without discovered extras. */
	restrictToolNames?: boolean;
	/**
	 * Permit only caller-supplied SDK custom tools inside a restricted session.
	 * They must still be named in {@link toolNames}; discovered extensions, MCP,
	 * and ambient custom tools remain disabled. Default: false.
	 */
	allowRestrictedCustomTools?: boolean;

	/** Output schema for structured completion (subagents). */
	outputSchema?: unknown;
	/** Enforcement policy for {@link outputSchema}; defaults to legacy permissive behavior. */
	outputSchemaMode?: StructuredSubagentSchemaMode;
	/** Whether to include the yield tool by default */
	requireYieldTool?: boolean;
	/** Task recursion depth (for subagent sessions). Default: 0 */
	taskDepth?: number;
	/** Parent Hindsight state to alias for subagent memory tools. */
	parentHindsightSessionState?: HindsightSessionState;
	/** Parent Mnemopi state to alias for subagent memory tools. */
	parentMnemopiSessionState?: MnemopiSessionState;
	/** Pre-allocated agent identity for IRC routing. Default: "Main" for top-level, parentTaskPrefix-derived for sub. */
	agentId?: string;
	/**
	 * The memory bank this session's facts belong to, when they belong to an
	 * identity (a bot, a room) rather than to the working folder.
	 *
	 * Absent on a project session, which keeps the cwd-derived bank. A caller
	 * that knows the owner passes it so the daemon's own lane and the memory it
	 * reads agree about what "this thing's memory" means.
	 */
	memoryScope?: string;
	/**
	 * Settings one session runs under, applied to a per-session clone of
	 * {@link Settings} after the preset's own overrides (so a caller that owns
	 * the lane, like the bot lane, can force a value a preset would otherwise
	 * set). Runtime-only: never written back to the config file, and never
	 * reaches the shared discovery cache other sessions read.
	 */
	sessionSettingsOverrides?: Array<[SettingPath, unknown]>;
	/**
	 * Whether the advisor may run in this session. `false` is a hard lock, not
	 * a default: `session.advisor` / `setAdvisorEnabled` / `/advisor` all stay
	 * refused for the session's lifetime, even if `advisor.enabled` is on
	 * globally. The bot lane uses it because an advisor speaks a second voice
	 * into someone's conversation and the lane has no control to turn it off.
	 */
	advisorLockedOff?: boolean;
	/**
	 * Whether this session is a bot's own conversation. The lane keeps its
	 * rule in `bots/lane-policy.ts`; the one behaviour that needs the runtime
	 * rather than settings is the question tool, which defaults to a
	 * non-blocking ask here so a bot is not parked waiting for an answer.
	 */
	botLane?: boolean;
	/** The bot id when `botLane` is set (per-bot learnings capture). */
	botId?: string;
	/** True for a hidden background-helper session of a bot: keeps the bot's
	 * identity, grants and workspace, but omits delegation and identity tools. */
	helperSession?: boolean;
	/**
	 * The bot this session's spawned subagent inherits from its parent. It
	 * carries only the credential grant identity (so a subagent cannot sidestep
	 * a bot's secret grants), not the bot-lane behaviour `botId` implies.
	 */
	parentBotId?: string;
	/** Code-mode tier for bot sessions: installs `run_code` and tiers the
	 *  direct tool set (see session/session-tools.ts). Set by the daemon
	 *  host from the bot's resolved `bots.codeMode`. Call-shape only —
	 *  the lane denylist applies at every tier (lane-policy). */
	codeMode?: BotCodeMode;
	/** Display name for the agent in IRC. Default: "main" or "sub". */
	agentDisplayName?: string;
	/** Optional shared agent registry for IRC routing. Default: AgentRegistry.global(). */
	agentRegistry?: AgentRegistry;
	/**
	 * Registry generation authorized for this creation. `null` requires the id
	 * to be absent; an AgentRef allows a parked revival to reuse only that ref.
	 * Undefined preserves legacy unconditional registration for external SDK callers.
	 * @internal
	 */
	expectedAgentRef?: AgentRef | null;
	/** Parent task ID prefix for nested artifact naming (e.g., "Extensions") */
	parentTaskPrefix?: string;
	/**
	 * Registry id of the spawning agent, recorded as this subagent's parent in
	 * the agent registry. Distinct from `parentTaskPrefix`, which is this agent's
	 * own artifact/output-id prefix (the executor passes the child's own id
	 * there, so it must never double as the parent link). Undefined for the
	 * top-level "Main" session, which has no parent.
	 */
	parentAgentId?: string;
	/** Inherited eval executor session id for subagents sharing parent eval state. */
	parentEvalSessionId?: string;

	/** Session manager. Default: session stored under the configured agentDir sessions root */
	sessionManager?: SessionManager;

	/** Override local:// protocol options for subagent local:// sharing. Default: uses the session's own artifacts dir and session ID. */
	localProtocolOptions?: LocalProtocolOptions;

	/** Settings instance. Default: Settings.init({ cwd, agentDir }) */
	settings?: Settings;

	/** 会话预设(mode)id:v1 会话创建时应用(扩展白名单/提示词注入/settings 覆盖;Modes v2 §6.1)。 */
	modeId?: string;

	/** 预设目录(测试/嵌入可覆盖;默认 <home>/.musepi/modes,决策 #5)。 */
	modeDir?: string;
	/** Profile/plugin composition root used to resolve bundle-declared presets. */
	profileHome?: string;
	/**
	 * Shared preset registry (the daemon host injects its singleton).
	 * When present it also owns the file layer, so pair it with the default
	 * `modeDir`; an explicit `modeDir` only applies to the local fallback
	 * registry built when this is absent.
	 */
	presetRegistry?: PresetRegistry;
	/**
	 * Legacy alias for `settings`. Older Pi extensions pass SettingsManager.create(...)
	 * through this field; accept it so their SDK calls keep the configured settings.
	 */
	settingsManager?: Settings | Promise<Settings>;

	/** Whether UI is available (enables interactive tools like ask). Default: false */
	hasUI?: boolean;
	/**
	 * Register UI-only tools (`ask`) even though {@link hasUI} stays false during
	 * construction. Subagents use this so a parent UI context injected right after
	 * `createAgentSession` resolves can answer the tool, while MCP discovery and
	 * LSP startup keep their headless paths.
	 */
	toolSessionHasUI?: boolean;
	/**
	 * A GUI surface renders throttled tool previews (the desktop picture-in-picture).
	 * Only the rpc-ui daemon sets it: the TUI and headless runs have no viewer, so
	 * tools must not spend capture work there even though {@link hasUI} is true.
	 */
	viewerSurface?: boolean;
	/**
	 * Defer `confirm` reserve-policy fallback until AgentSession prompt-time UI is configured.
	 * ACP uses this while capabilities are negotiated without enabling UI-only tools.
	 */
	deferUsageReserveConfirmation?: boolean;

	/**
	 * Opt-in OpenTelemetry instrumentation forwarded to the underlying Agent.
	 * Passing `{}` enables the loop's GenAI-semantic-convention spans. See
	 * {@link AgentTelemetryConfig} for the full surface (hooks, content capture,
	 * cost estimator, agent identity).
	 *
	 * Safe to enable without an OTEL SDK registered in the host: the
	 * `@opentelemetry/api` package returns a no-op tracer in that case.
	 */
	telemetry?: AgentTelemetryConfig;

	/**
	 * Fired once, when the agent loop hands its first request to the provider
	 * transport (i.e. the `streamFn` wrapper is first invoked). Used to measure
	 * subagent launch latency — the boundary between "session built" and "model
	 * call dispatched". This is the loop's dispatch point, slightly before the
	 * actual provider HTTP call (per-request prep, identical across all
	 * requests, follows it), which is the right granularity for launch timing.
	 */
	onFirstChatDispatch?: () => void;

	/** Whether to auto-approve all tool calls (--auto-approve CLI flag). Default: false */
	autoApprove?: boolean;
}

/** Result from createAgentSession */
export interface CreateAgentSessionResult {
	/** The created session */
	session: AgentSession;
	/** Extensions result (loaded extensions + runtime) */
	extensionsResult: LoadExtensionsResult;
	/** The session's prompt host — single owner for section/context/variable/tool contributions. */
	promptHost?: PromptHost;
	/** Update tool UI context (interactive mode) */
	setToolUIContext: (uiContext: ExtensionUIContext, hasUI: boolean) => void;
	/** Inject connector enablement for `connector_catalog` action `request`. */
	setConnectorRequests?: (port: { connect(id: string): Promise<ConnectorConnectOutcome> }) => void;
	/** Inject read-only client introspection handle for `client_introspect`. */
	setClientIntrospect?: (port: ClientIntrospectHandle | undefined) => void;
	/** Inject project-level extension/budget overlay resolver applied during system prompt assembly. */
	setProjectPromptOverlay?: (resolver: (() => Promise<ProjectPromptOverlay | null>) | undefined) => void;
	/** MCP manager for server lifecycle management (undefined if MCP disabled) */
	mcpManager?: MCPManager;
	/** Warning if session was restored with a different model than saved */
	modelFallbackMessage?: string;
	/** LSP servers detected for startup; warmup may continue in the background */
	lspServers?: LspStartupServerInfo[];
	/** Shared event bus for tool/extension communication */
	eventBus: EventBus;
}

export type DialectFormat = "auto" | "native" | Dialect;

export function resolveDialect(
	format: DialectFormat,
	model: (Pick<Model, "supportsTools"> & Partial<Pick<Model, "id">>) | undefined,
): Dialect | undefined {
	if (format === "native") return undefined;
	if (format === "auto") {
		if (model?.supportsTools !== false) return undefined;
		if (!model.id) return "glm";
		const preferred = preferredDialect(model.id);
		return preferred === FALLBACK_DIALECT ? "glm" : preferred;
	}
	return format;
}

// Re-exports

export type { PromptTemplate } from "./config/prompt-templates";
export { Settings, type SkillsSettings } from "./config/settings";
export type { CustomCommand, CustomCommandFactory } from "./extensibility/custom-commands/types";
export type { CustomTool, CustomToolFactory } from "./extensibility/custom-tools/types";
export type * from "./extensibility/extensions";
export type { Skill } from "./extensibility/skills";
export type { FileSlashCommand } from "./extensibility/slash-commands";
export type { MCPManager, MCPServerConfig, MCPServerConnection, MCPToolsLoadResult } from "./mcp";
// Agent registry: pass a private instance per `createAgentSession` when
// embedding several concurrent top-level sessions in one process (the default
// global registry admits only one "Main" per process generation).
export { type AgentRef, AgentRegistry, MAIN_AGENT_ID } from "./registry/agent-registry";
export type { Tool } from "./tools";
export { buildDirectoryTree, buildWorkspaceTree, type DirectoryTree, type WorkspaceTree } from "./workspace-tree";

export {
	// Individual tool classes (for custom usage)
	BashTool,
	// Tool classes and factories
	BUILTIN_TOOLS,
	createTools,
	EditTool,
	EvalTool,
	GlobTool,
	GrepTool,
	HIDDEN_TOOLS,
	ReadTool,
	type ToolSession,
	WebSearchTool,
	WriteTool,
};

// Helper Functions

// Discovery Functions

/**
 * Create an AuthStorage instance.
 *
 * Default: local SQLite store at `<agentDir>/agent.db`.
 *
 * Broker mode: when `MUSEPI_AUTH_BROKER_URL` is set, credentials are pulled from
 * a remote auth-broker over the wire. Refresh tokens never leave the broker;
 * the client receives access tokens with `refresh = "__remote__"` and calls
 * back into the broker through the {@link AuthStorageOptions.refreshOAuthCredential}
 * override to re-mint access tokens when needed.
 *
 * Delegates to {@link ./session/auth-broker-config} so the TUI and the catalog
 * generator share the same credential-discovery logic.
 */
export async function discoverAuthStorage(agentDir: string = getAgentDir()): Promise<AuthStorage> {
	return discoverAuthStorageFromConfig(agentDir);
}

/**
 * Discover extensions from cwd.
 */
export async function discoverExtensions(cwd?: string): Promise<LoadExtensionsResult> {
	const resolvedCwd = cwd ?? getProjectDir();

	return discoverAndLoadExtensions([], resolvedCwd);
}

/**
 * Path-only counterpart of {@link loadSessionExtensions}: the FS-heavy scan
 * without the per-session module load. Subagents reuse the parent's path list
 * (cached on {@link ToolSession.extensionPaths}) and rebuild Extension
 * instances themselves so each session's `ExtensionAPI` (cwd, eventBus,
 * runtime) is its own.
 */
export async function discoverSessionExtensionPaths(
	options: Pick<CreateAgentSessionOptions, "disableExtensionDiscovery" | "additionalExtensionPaths">,
	cwd: string,
	settings: Settings,
): Promise<string[]> {
	const configuredPaths = options.disableExtensionDiscovery
		? (options.additionalExtensionPaths ?? [])
		: [...(options.additionalExtensionPaths ?? []), ...(settings.get("extensions") ?? [])];
	const disabledExtensionIds = options.disableExtensionDiscovery
		? undefined
		: resolveEffectiveDisabledExtensions(
				settings.get("disabledExtensions") ?? [],
				settings.get("enabledOptionalExtensions") ?? [],
			);
	return discoverExtensionPaths(configuredPaths, cwd, disabledExtensionIds, {
		ambient: !options.disableExtensionDiscovery,
	});
}

/**
 * Merge the six readonly core prompt package paths ahead of caller-provided or
 * discovered paths, deduped by resolved path.
 *
 * Core paths come first so their prompt sections compose before user
 * extensions'; a core path the caller or discovery already resolved is not
 * mounted twice. See `discoverBundledSessionPromptPluginPaths` for why these
 * six load in every session.
 */
async function withCoreSessionPromptPaths(otherPaths: readonly string[]): Promise<string[]> {
	const corePaths = await discoverBundledSessionPromptPluginPaths();
	const seen = new Set(corePaths.map(corePath => path.resolve(corePath)));
	const merged = [...corePaths];
	for (const otherPath of otherPaths) {
		const resolved = path.resolve(otherPath);
		if (seen.has(resolved)) continue;
		seen.add(resolved);
		merged.push(otherPath);
	}
	return merged;
}

/**
 * Load the discovered/configured extensions for a session — everything {@link
 * createAgentSession} would load except the inline factory extensions it appends
 * itself. Extracted so the CLI can resolve extension-registered flags (and thus
 * classify `@file` arguments extension-aware) *before* a session — and its
 * terminal breadcrumb — is created, then hand the result back through
 * {@link CreateAgentSessionOptions.preloadedExtensions} so the work is not
 * repeated. Keep this the single source of the discovery branch logic.
 */
export async function loadSessionExtensions(
	options: Pick<CreateAgentSessionOptions, "disableExtensionDiscovery" | "additionalExtensionPaths">,
	cwd: string,
	settings: Settings,
	eventBus: EventBus,
	surface?: Surface,
): Promise<LoadExtensionsResult> {
	let paths = await discoverSessionExtensionPaths(options, cwd, settings);
	if (surface) {
		paths = await applyAssemblyFilter(paths, cwd, settings, surface);
	}
	// One pipeline for every plugin, host-level or session-level. The legacy
	// loader disagreed with the host-level one about which module shapes are a
	// plugin at all, so a class-shaped plugin loaded at the host level and threw
	// at the session level; this routes sessions through the same mount.
	const result = await logger.time("loadSessionPlugins", loadSessionPlugins, paths, cwd, eventBus);
	for (const { path, error } of result.errors) {
		logger.error("Failed to load extension", { path, error });
	}
	return result;
}

/**
 * Apply assembly.toml filters (include/exclude/items.surfaces/items.enabled)
 * to a discovered extension path list.
 *
 * Imported dynamically on purpose: assembly/verify.ts imports `extensionIdOf`
 * back from this module, so a static import would close a sdk → assembly → sdk
 * cycle at module-init time.
 *
 * Never throws. A missing or malformed manifest must not block extension
 * loading — that is what bootVerifyExtensions reports separately. When no
 * manifest exists this is a no-op beyond settings.disabledExtensions, which
 * the discovery pass already applied (idempotent).
 */
async function applyAssemblyFilter(
	paths: string[],
	cwd: string,
	settings: Settings,
	surface: Surface,
): Promise<string[]> {
	try {
		const { filterExtensionPaths } = await import("./assembly/verify.ts");
		const { loadAssembly } = await import("./assembly/index.ts");
		const { manifest } = await loadAssembly(cwd);
		return filterExtensionPaths(paths, manifest, settings, surface);
	} catch {
		return paths;
	}
}

/**
 * Load discovered/configured extensions and register their providers into
 * `modelRegistry`, then discover the dynamic provider catalogs. One-shot CLIs
 * (`musepi bench`, dry-balance) build a bare {@link ModelRegistry} that only knows
 * built-in catalog providers; without this, providers contributed by an
 * extension (e.g. a custom OpenAI-compatible provider under
 * `~/.musepi/agent/extensions/`) never reach model resolution. Mirrors the
 * session / `musepi models` path: drain the queued provider registrations, then
 * `refreshRuntimeProviders` so dynamically-discovered models exist before
 * selectors are resolved.
 */
export async function loadCliExtensionProviders(
	modelRegistry: ModelRegistry,
	settings: Settings,
	cwd: string,
	options: Pick<CreateAgentSessionOptions, "disableExtensionDiscovery" | "additionalExtensionPaths"> = {},
): Promise<void> {
	const eventBus = new EventBus();
	const extensionsResult = await loadSessionExtensions(options, cwd, settings, eventBus);
	const activeSources = extensionsResult.extensions.map(extension => extension.path);
	modelRegistry.syncExtensionSources(activeSources);
	for (const sourceId of new Set(activeSources)) {
		modelRegistry.clearSourceRegistrations(sourceId);
	}
	for (const { name, config, sourceId } of extensionsResult.runtime.pendingProviderRegistrations) {
		modelRegistry.registerProvider(name, config, sourceId);
	}
	extensionsResult.runtime.pendingProviderRegistrations = [];
	for (const { config, sourceId } of extensionsResult.runtime.pendingMediaProviderRegistrations) {
		registerExtensionMediaProvider(config, sourceId);
	}
	extensionsResult.runtime.pendingMediaProviderRegistrations = [];
	for (const { config, sourceId } of extensionsResult.runtime.pendingDesignSystemRegistrations) {
		registerExtensionDesignSystem(config, sourceId);
	}
	extensionsResult.runtime.pendingDesignSystemRegistrations = [];
	await modelRegistry.refreshRuntimeProviders();
}

/**
 * Discover skills from cwd and agentDir.
 */
export async function discoverSkills(
	cwd?: string,
	_agentDir?: string,
	settings?: SkillsSettings,
	additionalDirectories: readonly string[] = [],
): Promise<{ skills: Skill[]; warnings: SkillWarning[] }> {
	// First-party file skills remain inside their Cordis packages; only user-authored
	// skills are scanned from <agentDir>/skills by the native provider.
	return await loadSkillsWithRootsInternal({
		...settings,
		cwd: cwd ?? getProjectDir(),
		additionalDirectories,
	});
}

/**
 * Discover context files (AGENTS.md) walking up from cwd.
 * Returns files sorted by depth (farther from cwd first, so closer files appear last/more prominent).
 */
export async function discoverContextFiles(
	cwd?: string,
	_agentDir?: string,
	disabledExtensions?: string[],
): Promise<Array<{ path: string; content: string; depth?: number }>> {
	return await loadContextFilesInternal({
		cwd: cwd ?? getProjectDir(),
		disabledExtensions,
	});
}

/**
 * Discover prompt templates from cwd and agentDir.
 */
export async function discoverPromptTemplates(cwd?: string, agentDir?: string): Promise<PromptTemplate[]> {
	return await loadPromptTemplatesInternal({
		cwd: cwd ?? getProjectDir(),
		agentDir: agentDir ?? getAgentDir(),
	});
}

/**
 * Discover file-based slash commands from commands/ directories.
 */
export async function discoverSlashCommands(cwd?: string): Promise<FileSlashCommand[]> {
	return loadSlashCommandsInternal({ cwd: cwd ?? getProjectDir() });
}

/**
 * Discover custom commands (TypeScript slash commands) from cwd and agentDir.
 */
export async function discoverCustomTSCommands(cwd?: string, agentDir?: string): Promise<CustomCommandsLoadResult> {
	const resolvedCwd = cwd ?? getProjectDir();
	const resolvedAgentDir = agentDir ?? getAgentDir();

	return loadCustomCommandsInternal({
		cwd: resolvedCwd,
		agentDir: resolvedAgentDir,
	});
}

/**
 * Discover MCP servers from .mcp.json files.
 * Returns the manager and loaded tools.
 */
export async function discoverMCPServers(cwd?: string): Promise<MCPToolsLoadResult> {
	const resolvedCwd = cwd ?? getProjectDir();
	return discoverAndLoadMCPTools(resolvedCwd);
}

// API Key Helpers

// System Prompt

export interface BuildSystemPromptOptions {
	tools?: Tool[];
	skills?: Skill[];
	contextFiles?: Array<{ path: string; content: string }>;
	cwd?: string;
	customPrompt?: string;
	appendPrompt?: string;
	inlineToolDescriptors?: boolean;
	includeWorkspaceTree?: boolean;
	/** Include the read-only security:// resource inventory entry. Default: false. */
	securityEnabled?: boolean;
	/** Interface label surfaced in the role line ("terminal (TUI)" /
	 *  "desktop (GUI)") so the agent knows which MusePi frontend it runs in. */
	interfaceLabel?: string;
}

/**
 * Build the default provider-facing system prompt blocks.
 *
 * The returned `systemPrompt` preserves the stable harness prompt and dynamic project context
 * as separate entries so providers can cache prompt prefixes without concatenating blocks.
 */
export async function buildSystemPrompt(options: BuildSystemPromptOptions = {}): Promise<BuildSystemPromptResult> {
	const toolNames = options.tools?.map(tool => tool.name);
	const toolMap = options.tools ? new Map(options.tools.map(tool => [tool.name, tool])) : undefined;
	const promptTools = toolMap
		? projectSystemPromptToolMetadata(
				toolMap,
				options.inlineToolDescriptors ? { mode: "full" } : { mode: "compact", toolNames: toolNames ?? [] },
			)
		: undefined;
	return await buildSystemPromptInternal({
		cwd: options.cwd,
		customPrompt: options.customPrompt,
		skills: options.skills,
		contextFiles: options.contextFiles,
		appendSystemPrompt: options.appendPrompt,
		inlineToolDescriptors: options.inlineToolDescriptors,
		includeWorkspaceTree: options.includeWorkspaceTree,
		securityEnabled: options.securityEnabled,
		interfaceLabel: options.interfaceLabel,
		toolNames,
		tools: promptTools,
	});
}

// Internal Helpers

function createCustomToolContext(
	ctx: ExtensionContext & {
		scheduledTasks?: ScheduledTaskHandle;
		collab?: CollabToolHandle;
		pluginManagement?: PluginManagementHandle;
	},
): CustomToolContext {
	// The runtime object is the agent tool context (getToolContext()), which
	// carries the daemon-injected handles via declaration merging — but the
	// static ExtensionContext type omits them, hence the intersection above.
	// Dropping the two fields here made `schedule_task` / `collab` report
	// "(no daemon)" even when the desktop daemon was connected (issue #25).
	return {
		sessionManager: ctx.sessionManager,
		modelRegistry: ctx.modelRegistry,
		model: ctx.model,
		isIdle: ctx.isIdle,
		hasQueuedMessages: ctx.hasPendingMessages,
		abort: ctx.abort,
		localProtocolOptions: ctx.localProtocolOptions,
		scheduledTasks: ctx.scheduledTasks,
		collab: ctx.collab,
		pluginManagement: ctx.pluginManagement,
	};
}

function isCustomTool(tool: CustomTool | ToolDefinition): tool is CustomTool {
	// To distinguish, we mark converted tools with a hidden symbol property.
	// If the tool doesn't have this marker, it's a CustomTool that needs conversion.
	return !(tool as any).__isToolDefinition;
}

function isLegacyBuiltinToolDefinition(tool: CustomTool | ToolDefinition): boolean {
	return !isCustomTool(tool) && "__musepiLegacyBuiltinTool" in tool && tool.__musepiLegacyBuiltinTool === true;
}

const TOOL_DEFINITION_MARKER = Symbol("__isToolDefinition");
/** Matches the truncation applied to per-server instructions inside `rebuildSystemPrompt`. */
const MAX_MCP_INSTRUCTIONS_LENGTH = 4000;

let sshCleanupRegistered = false;

async function cleanupSshResources(): Promise<void> {
	const results = await Promise.allSettled([closeAllConnections(), unmountAll()]);
	for (const result of results) {
		if (result.status === "rejected") {
			logger.warn("SSH cleanup failed", { error: String(result.reason) });
		}
	}
}

function registerSshCleanup(): void {
	if (sshCleanupRegistered) return;
	sshCleanupRegistered = true;
	postmortem.register("ssh-cleanup", cleanupSshResources);
}

let evalCleanupRegistered = false;

function registerEvalCleanup(): void {
	if (evalCleanupRegistered) return;
	evalCleanupRegistered = true;
	postmortem.register("python-cleanup", disposeAllKernelSessions);
	postmortem.register("ruby-cleanup", disposeAllRubyKernelSessions);
	postmortem.register("julia-cleanup", disposeAllJuliaKernelSessions);
}

export function customToolToDefinition(tool: CustomTool): ToolDefinition {
	const definition: ToolDefinition & { [TOOL_DEFINITION_MARKER]: true } = {
		name: tool.name,
		label: tool.label,
		description: tool.description,
		parameters: tool.parameters,
		hidden: tool.hidden,
		defaultInactive: tool.defaultInactive,
		loadMode: defaultLoadModeForToolName(tool.name, tool.loadMode),
		deferrable: tool.deferrable,
		approval: typeof tool.approval === "function" ? tool.approval.bind(tool) : tool.approval,
		// Preserved through RegisteredToolAdapter so MCP-backed tools' explicit
		// `strict: false` (#4336/#4340) survives the custom-tool → definition bridge.
		strict: tool.strict,
		mcpServerName: tool.mcpServerName,
		mcpToolName: tool.mcpToolName,
		execute: (toolCallId, params, signal, onUpdate, ctx) =>
			tool.execute(toolCallId, params, onUpdate, createCustomToolContext(ctx), signal),
		onSession: tool.onSession ? (event, ctx) => tool.onSession?.(event, createCustomToolContext(ctx)) : undefined,
		renderCall: tool.renderCall,
		renderResult: tool.renderResult
			? (result, options, theme): Component => {
					const component = tool.renderResult?.(
						result,
						{ expanded: options.expanded, isPartial: options.isPartial, spinnerFrame: options.spinnerFrame },
						theme,
					);
					// Return empty component if undefined to match Component type requirement
					return component ?? ({ render: () => [] } as unknown as Component);
				}
			: undefined,
		[TOOL_DEFINITION_MARKER]: true,
	};
	return definition;
}

function createCustomToolsExtension(tools: CustomTool[]): ExtensionFactory {
	const uniqueTools = deduplicateMCPToolsByName(tools);
	return api => {
		for (const tool of uniqueTools) {
			api.tools.register(customToolToDefinition(tool));
		}

		const runOnSession = async (event: CustomToolSessionEvent, ctx: ExtensionContext) => {
			for (const tool of uniqueTools) {
				if (!tool.onSession) continue;
				try {
					await tool.onSession(event, createCustomToolContext(ctx));
				} catch (err) {
					logger.warn("Custom tool onSession error", { tool: tool.name, error: String(err) });
				}
			}
		};

		api.on("session_start", async (_event, ctx) =>
			runOnSession({ reason: "start", previousSessionFile: undefined }, ctx),
		);
		api.on("session_switch", async (event, ctx) =>
			runOnSession({ reason: "switch", previousSessionFile: event.previousSessionFile }, ctx),
		);
		api.on("session_branch", async (event, ctx) =>
			runOnSession({ reason: "branch", previousSessionFile: event.previousSessionFile }, ctx),
		);
		api.on("session_tree", async (_event, ctx) =>
			runOnSession({ reason: "tree", previousSessionFile: undefined }, ctx),
		);
		api.on("session_shutdown", async (_event, ctx) =>
			runOnSession({ reason: "shutdown", previousSessionFile: undefined }, ctx),
		);
		api.on("auto_compaction_start", async (event, ctx) =>
			runOnSession({ reason: "auto_compaction_start", trigger: event.reason, action: event.action }, ctx),
		);
		api.on("auto_compaction_end", async (event, ctx) =>
			runOnSession(
				{
					reason: "auto_compaction_end",
					action: event.action,
					result: event.result,
					aborted: event.aborted,
					willRetry: event.willRetry,
					errorMessage: event.errorMessage,
				},
				ctx,
			),
		);
		api.on("auto_retry_start", async (event, ctx) =>
			runOnSession(
				{
					reason: "auto_retry_start",
					attempt: event.attempt,
					maxAttempts: event.maxAttempts,
					delayMs: event.delayMs,
					errorMessage: event.errorMessage,
					errorId: event.errorId,
				},
				ctx,
			),
		);
		api.on("auto_retry_end", async (event, ctx) =>
			runOnSession(
				{
					reason: "auto_retry_end",
					success: event.success,
					attempt: event.attempt,
					finalError: event.finalError,
					retryErrors: event.retryErrors,
				},
				ctx,
			),
		);
		api.on("ttsr_triggered", async (event, ctx) =>
			runOnSession({ reason: "ttsr_triggered", rules: event.rules }, ctx),
		);
		api.on("todo_reminder", async (event, ctx) =>
			runOnSession(
				{
					reason: "todo_reminder",
					todos: event.todos,
					attempt: event.attempt,
					maxAttempts: event.maxAttempts,
				},
				ctx,
			),
		);
	};
}

// Factory

/**
 * Build LoadedCustomCommand entries for all MCP prompts across connected servers.
 * These are re-created whenever prompts change (setOnPromptsChanged callback).
 */
function buildMCPPromptCommands(manager: MCPManager): LoadedCustomCommand[] {
	const commands: LoadedCustomCommand[] = [];
	for (const serverName of manager.getConnectedServers()) {
		const prompts = manager.getServerPrompts(serverName);
		if (!prompts?.length) continue;
		for (const prompt of prompts) {
			const commandName = `${serverName}:${prompt.name}`;
			commands.push({
				path: `mcp:${commandName}`,
				resolvedPath: `mcp:${commandName}`,
				source: "bundled",
				command: {
					name: commandName,
					description: prompt.description ?? `MCP prompt from ${serverName}`,
					async execute(args: string[]) {
						const promptArgs: Record<string, string> = {};
						for (const arg of args) {
							const eqIdx = arg.indexOf("=");
							if (eqIdx > 0) {
								promptArgs[arg.slice(0, eqIdx)] = arg.slice(eqIdx + 1);
							}
						}
						const result = await manager.executePrompt(serverName, prompt.name, promptArgs);
						if (!result) return "";
						const parts: string[] = [];
						for (const msg of result.messages) {
							const contentItems = Array.isArray(msg.content) ? msg.content : [msg.content];
							for (const item of contentItems) {
								if (item.type === "text") {
									parts.push(item.text);
								} else if (item.type === "resource") {
									const resource = item.resource;
									if (resource.text) parts.push(resource.text);
								}
							}
						}
						return parts.join("\n\n");
					},
				},
			});
		}
	}
	return commands;
}

/** Dependencies used to construct an isolated auto-learn capture agent. */
export interface AutoLearnCaptureRunnerOptions {
	sourceAgent: Agent;
	captureTools: AgentTool[];
	createAgent: (options: AgentOptions) => Agent;
	onPayload?: SimpleStreamOptions["onPayload"];
	onResponse?: SimpleStreamOptions["onResponse"];
	createSessionId?: () => string;
}

/** Build a private capture runner over a detached message snapshot and provider session. */
export function createAutoLearnCaptureRunner(
	options: AutoLearnCaptureRunnerOptions,
): (content: string, signal?: AbortSignal) => Promise<void> {
	return async (content, signal) => {
		if (options.captureTools.length === 0 || signal?.aborted) return;
		const captureModel = options.sourceAgent.state.model;
		if (!captureModel) return;

		const captureSessionId = options.createSessionId?.() ?? Bun.randomUUIDv7();
		const capturePromptCacheKey =
			options.sourceAgent.promptCacheKey ?? options.sourceAgent.sessionId ?? captureSessionId;
		const captureProviderSessionState = new Map<string, ProviderSessionState>();
		const captureMessages = options.sourceAgent.state.messages.map((message): AgentMessage => {
			if (message.role === "assistant") {
				return { ...message, responseId: undefined, providerPayload: undefined };
			}
			if (message.role === "user" || message.role === "developer") {
				return { ...message, providerPayload: undefined };
			}
			return message;
		});
		const captureAgent = options.createAgent({
			initialState: {
				systemPrompt: [...options.sourceAgent.state.systemPrompt],
				model: captureModel,
				thinkingLevel: options.sourceAgent.state.thinkingLevel,
				disableReasoning: options.sourceAgent.state.disableReasoning,
				tools: options.captureTools,
				messages: captureMessages,
			},
			sessionId: captureSessionId,
			promptCacheKey: capturePromptCacheKey,
			providerSessionState: captureProviderSessionState,
			getApiKey: requestModel => options.sourceAgent.getApiKey?.(requestModel),
			onPayload: options.onPayload,
			onResponse: options.onResponse,
		});
		captureAgent.setMetadataResolver(provider => options.sourceAgent.metadataForProvider(provider));
		const captureMessage: CustomMessage = {
			role: "custom",
			customType: "autolearn-nudge",
			content,
			display: false,
			attribution: "agent",
			timestamp: Date.now(),
		};
		const abortCapture = () => captureAgent.abort(signal?.reason);
		signal?.addEventListener("abort", abortCapture, { once: true });
		try {
			if (signal?.aborted) {
				abortCapture();
				return;
			}
			await captureAgent.prompt(captureMessage);
		} catch (error) {
			if (!signal?.aborted) throw error;
		} finally {
			signal?.removeEventListener("abort", abortCapture);
			for (const [providerKey, state] of captureProviderSessionState) {
				try {
					state.close();
				} catch (error) {
					logger.warn("Failed to close auto-learn capture provider state", {
						providerKey,
						error: String(error),
					});
				}
			}
			captureProviderSessionState.clear();
		}
	};
}
/**
 * Create an AgentSession with the specified options.
 *
 * @example
 * ```typescript
 * // Minimal - uses defaults
 * const { session } = await createAgentSession();
 *
 * // With explicit model
 * import { getModel } from '@musepi/pi-ai';
 * const { session } = await createAgentSession({
 *   model: getModel('anthropic', 'claude-opus-4-5'),
 *   thinkingLevel: 'high',
 * });
 *
 * // Continue previous session
 * const { session, modelFallbackMessage } = await createAgentSession({
 *   continueSession: true,
 * });
 *
 * // Full control
 * const { session } = await createAgentSession({
 *   model: myModel,
 *   getApiKey: async () => Bun.env.MY_KEY,
 *   systemPrompt: ['You are helpful.'],
 *   tools: codingTools({ cwd: getProjectDir() }),
 *   skills: [],
 *   sessionManager: SessionManager.inMemory(),
 * });
 * ```
 */
/** One-shot migration from the retired user-directory skill installer. */
let bundledSkillsEnsured = false;

export function bundledSkillsDir(agentDir = getAgentDir()): string {
	return path.join(agentDir, "skills");
}

const BUNDLED_MANIFEST = ".bundled-manifest.json";

function hashSkillContent(content: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < content.length; i++) {
		h ^= content.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return String(h >>> 0);
}

/** Skills a plugin owns today. */
const PLUGIN_OWNED_BUNDLED_SKILLS = ["android-emulator", ...PRODUCT_SKILL_NAMES] as const;

/** Skills that used to ship inside a plugin package. Kept for migration only:
 *  `musepi-contributing` now lives in the repository's `.agents/skills`, so an
 *  old untouched copy installed next to the user's skills is pruned once. */
const LEGACY_PLUGIN_OWNED_SKILLS: readonly string[] = ["musepi-contributing"];

/** Remove only unedited legacy copies whose skill now belongs to a Cordis plugin. */
export function migratePluginOwnedBundledSkills(skillsDir: string, manifest: Record<string, string>): boolean {
	let dirty = false;
	for (const name of [...PLUGIN_OWNED_BUNDLED_SKILLS, ...LEGACY_PLUGIN_OWNED_SKILLS]) {
		const previousHash = manifest[name];
		if (previousHash === undefined) continue;
		const target = path.join(skillsDir, name, "SKILL.md");
		try {
			const disk = fs.readFileSync(target, "utf8");
			if (hashSkillContent(disk) !== String(previousHash)) continue;
			fs.rmSync(path.dirname(target), { recursive: true, force: true });
			delete manifest[name];
			dirty = true;
		} catch {
			// A missing or unreadable file is left to the ordinary skill scanner.
		}
	}
	return dirty;
}

function readBundledManifest(skillsDir: string): Record<string, string> {
	try {
		const parsed = JSON.parse(fs.readFileSync(path.join(skillsDir, BUNDLED_MANIFEST), "utf8")) as unknown;
		return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, string>) : {};
	} catch {
		return {};
	}
}

function writeBundledManifest(skillsDir: string, manifest: Record<string, string>): void {
	try {
		fs.writeFileSync(path.join(skillsDir, BUNDLED_MANIFEST), JSON.stringify(manifest, null, "\t"));
	} catch {
		// A failed manifest write only means migration will be retried next start.
	}
}

export function ensureBundledSkills(agentDir = getAgentDir()): void {
	if (bundledSkillsEnsured) return;
	bundledSkillsEnsured = true;
	const skillsDir = bundledSkillsDir(agentDir);
	const manifest = readBundledManifest(skillsDir);
	if (migratePluginOwnedBundledSkills(skillsDir, manifest)) writeBundledManifest(skillsDir, manifest);
}

/**
 * Tool-session bot identity: a bot's own session uses `botId`; a spawned
 * subagent inherits `parentBotId` so credential grants and bash secret
 * injection stay scoped to the bot it acts for.
 */
export function toolSessionBotId(
	options: Pick<CreateAgentSessionOptions, "botId" | "parentBotId">,
): string | undefined {
	return options.botId ?? options.parentBotId;
}

export async function createAgentSession(options: CreateAgentSessionOptions = {}): Promise<CreateAgentSessionResult> {
	const rootMode = options.disableExtensionDiscovery ? "explicit-only" : "merge";
	return await withOmpExtensionRootScope(options.additionalExtensionPaths ?? [], rootMode, () =>
		createAgentSessionScoped(options),
	);
}

async function createAgentSessionScoped(options: CreateAgentSessionOptions): Promise<CreateAgentSessionResult> {
	const cwd = options.cwd ?? getProjectDir();
	const agentDir = options.agentDir ?? getAgentDir();
	ensureBundledSkills(agentDir);
	const eventBus = options.eventBus ?? new EventBus();

	registerSshCleanup();
	registerEvalCleanup();

	// Pin authStorage to modelRegistry.authStorage: ModelRegistry.getApiKey() routes refresh
	// failures through that instance, so any divergent storage handed to the bridge / mcpManager
	// / session would silently miss credential_disabled events.
	const modelRegistry =
		options.modelRegistry ??
		new ModelRegistry(options.authStorage ?? (await logger.time("discoverModels", discoverAuthStorage, agentDir)));
	// Track whether we internally created the authStorage so disposal can close it.
	// Caller-provided storage stays owned by the caller.
	const ownsAuthStorage = !options.authStorage && !options.modelRegistry;
	const authStorage = modelRegistry.authStorage;
	if (options.authStorage && options.authStorage !== authStorage) {
		throw new Error(
			"options.authStorage and options.modelRegistry.authStorage must be the same instance when both are provided",
		);
	}
	// Subscribe before any getApiKey() call so startup model probes can't fire a
	// credential_disabled event past us. An embedder's constructor handler makes the
	// listener set non-empty from construction, which defeats AuthStorage's no-listener
	// buffer — so we can't rely on it to catch startup events for the extension runner.
	const startupCredentialDisabledEvents: CredentialDisabledEvent[] = [];
	let credentialDisabledTarget: ExtensionRunner | undefined;
	const unsubscribeCredentialDisabled: (() => void) | undefined = authStorage.onCredentialDisabled(event => {
		if (credentialDisabledTarget) {
			// Discard return: any handler error is routed through runner.onError listeners.
			void credentialDisabledTarget.emitCredentialDisabled(event);
		} else {
			startupCredentialDisabledEvents.push(event);
		}
	});
	let settings = await (options.settings ??
		options.settingsManager ??
		logger.time("settings", Settings.init, { cwd, agentDir }));
	logger.time("initializeWithSettings", initializeWithSettings, settings);
	// Snapshot this session's effective `extensions` setting onto its invocation
	// scope so startup sub-discovery (omp-plugins sibling skills/hooks/…)
	// honors the same complete policy that post-startup reloads and recursive
	// children consume — including a caller-supplied in-memory Settings whose
	// overlays never reach a settings.json on disk.
	setInvocationConfiguredExtensions(settings.get("extensions") ?? [], settings.extensionsSourceLevel());
	// Lane-owned overrides (a bot session) land before tool construction: the
	// tool slate is built once from settings (`memory.backend` decides whether
	// the memory tools exist at all), so a value applied after `createTools`
	// could only prune, never add. The clone keeps the shared discovery cache —
	// and every workbench session reading it — untouched. Presets may still
	// override a key later; the lane re-asserts its own values after that.
	if (options.sessionSettingsOverrides && options.sessionSettingsOverrides.length > 0) {
		settings = await settings.cloneForCwd(cwd);
		for (const [key, value] of options.sessionSettingsOverrides) {
			(settings as Settings).override(key as Parameters<Settings["override"]>[0], value as never);
		}
	}
	// Modes v1(§5.4/§6.1):解析会话预设 + 用户全局提示词区块。
	// composer 统一承载:mode 区块(source=mode:<id>)+ 用户区块(source=user,
	// 后 add 同名胜 → 用户覆盖预设,§4.3);modeId 只由顶层会话传入。
	// Modes v2 §5.5 + preset registry 收口:会话预设一律经 PresetRegistry
	// 解析(文件 > profile 预载分区 > 本会话层 > 静态宿主模式)。本会话层是
	// 活 provider:扩展加载完成前读 initialExtensionModes,runner 建好后读
	// runner.getExtensionModes()(含热启用/禁用的扩展,§6.2),每次 lookup 现查、
	// 不快照;版本指纹由当前会话层内容现算,热切换时缓存自然 miss。宿主静态
	// 层(全局预设名册)由注册表内部承担——本会话发现未加载的扩展声明预设
	// 因此仍可解析,否则 agentPresets.list 会列出选不中的行。
	const presetRegistry =
		options.presetRegistry ??
		new PresetRegistry({
			modesDir: () => options.modeDir ?? presetsDir(),
			cwd: () => cwd,
			homeDir: () => options.profileHome ?? os.homedir(),
		});
	let extensionRunnerRef: ExtensionRunner | undefined;
	let initialExtensionModes: Array<{ extensionId: string; mode: ExtensionModeDefinition }> = [];
	const currentSessionModes = (): Array<{ extensionId: string; mode: ExtensionModeDefinition }> =>
		extensionRunnerRef ? extensionRunnerRef.getExtensionModes() : initialExtensionModes;
	const presetScope: PresetResolveScope = {
		cwd,
		homeDir: options.profileHome ?? os.homedir(),
		sessionMode: modeId => {
			const match = currentSessionModes().find(s => s.mode.id === modeId);
			return match ? ({ ...match.mode } as ModeDefinition) : undefined;
		},
		sessionVersion: () =>
			currentSessionModes()
				.map(s => `${s.extensionId}\u0000${JSON.stringify(s.mode)}`)
				.join("\u0000"),
	};

	// Modes v2:modeRuntime 是可变的 —— session.setMode 热切换原地更新
	// resolved/composer/activeExtensionIds(§6.2),rebuildSystemPrompt 闭包
	// 每次重建都经 composer 重组。
	// 初始 resolve 延后到扩展加载完成后(白名单过滤前)—— 扩展声明的 mode
	// 在创建会话时即可解析(extensionsResult 就绪,runner 未建走初始集)。
	const modeRuntime: {
		resolved: ResolvedMode | undefined;
		composer: PromptComposer;
		/** 当前生效的 mode 扩展白名单(热切换启用/禁用方向追踪,§6.2)。 */
		activeExtensionIds: Set<string>;
	} = (() => {
		const composer = new PromptComposer();
		const rawSections = settings.get("prompt.sections");
		const userSections =
			Array.isArray(rawSections) && rawSections.length > 0
				? (rawSections as { name: string; order: number; text: string }[])
				: undefined;
		if (userSections && userSections.length > 0) {
			for (const section of userSections) composer.add({ ...section, source: "user" });
		}
		return { resolved: undefined, composer, activeExtensionIds: new Set() };
	})();
	let cordisPresetLease: PresetLease | undefined;
	let cordisPresetRecords: MountedPresetPlugin[] = [];
	/** Scope key of the preset generation this session joined (dispatch filter). */
	let cordisPresetKey: object | undefined;
	// Every session owns one PromptHost (core prompt pluginization): extension
	// plugins reach it through `ctx.systemPrompt.host`, assembly merges its sections
	// per baseSlots in `rebuildSystemPrompt`, and lifecycle switches release or
	// replay contributions per owner. Main agents and subagents both get one.
	const promptHost = new PromptHost({ owner: "session" });
	// Session extension runtime, captured when the load paths below run so the
	// owner-ledger helpers can reach the per-owner replay records.
	let sessionExtensionRuntime: LoadExtensionsResult["runtime"] | undefined;
	/** Leaves the cached plugin generation when this session ends. */
	let sessionRuntimeRelease: (() => void) | undefined;
	/** Prompt replay records live on the runner's session scope, so concurrent
	 *  sessions sharing an instance set never replay each other's entries. */
	const sessionPromptLedgers = (): Map<string, ScopedPromptHostLedger> | undefined =>
		extensionRunnerRef?.getSessionPromptHostLedgers();
	/** Release one extension owner's prompt-host contributions (disable/teardown direction). */
	const removeExtensionHostSections = (extensionPath: string): void => {
		const owner = pluginHostOwner(extensionPath);
		const ledger = sessionPromptLedgers()?.get(owner);
		if (ledger) removeScopedPromptHostLedger(promptHost, owner, ledger);
		else promptHost.removeByOwner(owner);
	};
	/** Forget one extension owner's recorded registrations (records are going away). */
	const clearExtensionHostLedger = (extensionPath: string): void => {
		const ledger = sessionPromptLedgers()?.get(pluginHostOwner(extensionPath));
		if (ledger) ledger.entries.length = 0;
	};
	/** Replay one extension owner's recorded registrations (re-enable direction). */
	const replayExtensionHostSections = (extensionPath: string): void => {
		const owner = pluginHostOwner(extensionPath);
		const ledger = sessionPromptLedgers()?.get(owner);
		if (ledger) replayPromptHostLedger(promptHost, owner, ledger);
	};
	// A preset that declares a prompt composition but mounts none of it is a
	// failed mount, not an empty preset: the prompt builder must fail closed
	// instead of falling back to the unrestricted default prompt.
	let cordisPresetMountErrors: Array<{ path: string; error: string }> = [];
	const mountCordisPreset = async (resolved: ResolvedMode, registrationRuntime: LoadExtensionsResult["runtime"]) => {
		const { getEnabledPlugins, resolvePluginExtensionPaths } = await import("./extensibility/plugins/runtime/loader");
		const [installed, bundled] = await Promise.all([
			getEnabledPlugins(cwd, { home: options.profileHome ?? os.homedir() }),
			discoverBundledPresetPluginPackages(),
		]);
		// Package-name resolution is the preset's only path contract. Installed
		// packages win a name collision (a user's install shadows the shipped
		// copy); bundled packages supply the first-party rows (including the
		// preset-only persona packages) without any hardcoded entry path here.
		const entries = new Map<string, string[]>();
		for (const plugin of installed) entries.set(plugin.name, resolvePluginExtensionPaths(plugin));
		for (const [name, paths] of bundled) {
			if (!entries.has(name)) entries.set(name, [...paths]);
		}
		const lease = await acquirePreset(registrationRuntime, resolved.id, resolved.plugins, {
			cwd,
			eventBus,
			runtime: registrationRuntime,
			readConfig: await defaultSessionConfigReader(),
			entryResolver: { resolveEntries: async () => entries },
		});
		cordisPresetLease = lease;
		cordisPresetRecords = lease.records;
		cordisPresetMountErrors = lease.errors;
		cordisPresetKey = lease.key;
		for (const error of lease.errors) logger.error("Failed to mount Cordis preset plugin", error);
		return { records: lease.records, errors: lease.errors, key: lease.key };
	};
	const unmountCordisPreset = async (): Promise<void> => {
		for (const record of cordisPresetRecords) {
			// Detach the synthetic record from this session's runner without
			// disposing the pooled preset fiber (the lease owns generation
			// disposal once its last user leaves). Leaving the record behind
			// keeps its entry mtime visible to the daemon watcher, so a later
			// reload resurrects a preset the user already switched away from.
			session.extensionRunner?.detachExtension(record.extension.resolvedPath);
			await session.removeExtensionTools([...record.extension.tools.keys()]);
			modeRuntime.composer.removeBySource(`ext:${extensionIdOf(record.extension.path)}`);
			// Prompt host 贡献随 preset 一起释放;ledger 一并清空,防止后续
			// replay 把用户已切走的 persona 区块复活(与 runner mtime 同理)。
			removeExtensionHostSections(record.extension.path);
			clearExtensionHostLedger(record.extension.path);
		}
		// Leave the generation; the last session of a retired one disposes it.
		cordisPresetLease?.release();
		cordisPresetLease = undefined;
		cordisPresetRecords = [];
		cordisPresetMountErrors = [];
		cordisPresetKey = undefined;
		session.extensionRunner?.setPresetScopeKey(undefined);
	};
	// M3 §3:projectMetadata 挂可变 ref —— session.setDesignSystem 热写
	// designSystemId 键,rebuildSystemPrompt 闭包每次重建都重读
	// ref.current 重解析注册表(与 modeRuntime 同一"可变状态 + 闭包重读"形态)。
	const projectMetadataState: { current: Record<string, unknown> | null } = {
		current: options.projectMetadata ?? null,
	};
	// settings 覆盖(§4.3):mode 键合并进 per-session 克隆实例,不污染共享
	// discovery.settings(daemon 多会话隔离);用户全局显式值已在克隆快照,
	// cloneForCwd 的 #global/#project 独立,set 只写本会话视图。
	// Modes v2:应用走 override(运行时非持久),键记入 appliedModeSettingsKeys
	// 供热切换清旧(§6.2)—— v1 的 set() 会经克隆实例持久化进 config.yml,
	// 与"mode 是会话级角色"语义不符,改为运行时覆盖。
	// 填充时机:紧随初始 resolve(扩展加载完成后),见下方注入点。
	const appliedModeSettingsKeys: string[] = [];
	// Credential-scoped built-in catalogs (github-copilot 等) 的缓存行在构造期
	// 无法解析,模型选择器校验前做一次本地离线水合(oh-my-pi parity)。
	await modelRegistry.hydrateCredentialScopedModelCaches();
	if (!options.modelRegistry) {
		modelRegistry.refreshInBackground();
	}
	// Kick off workspace tree discovery early. The native workspace scan returns
	// both the rendered-tree input and the AGENTS.md directory-context index, so
	// startup does not perform a second recursive filesystem search. Subagents
	// inherit the parent's resolved values via options.
	const STARTUP_SCAN_DEADLINE_MS = 5000;
	const includeWorkspaceTree = settings.get("includeWorkspaceTree") ?? false;
	const workspaceTreePromise: Promise<WorkspaceTree> = options.workspaceTree
		? Promise.resolve(options.workspaceTree)
		: includeWorkspaceTree
			? logger.time("buildWorkspaceTree", () => buildWorkspaceTree(cwd, { timeoutMs: STARTUP_SCAN_DEADLINE_MS }))
			: Promise.resolve({ rootPath: cwd, rendered: "", truncated: false, totalLines: 0, agentsMdFiles: [] });
	workspaceTreePromise.catch(() => {});

	// Independent discoveries that depend only on cwd/agentDir — kicked off in parallel and awaited
	// at their respective consumer sites. Their work can overlap with model resolution, secret loading,
	// session-context build, tool creation, MCP discovery, and extension discovery.
	const contextFilesPromise = options.contextFiles
		? Promise.resolve(options.contextFiles)
		: logger.time("discoverContextFiles", discoverContextFiles, cwd, agentDir);
	contextFilesPromise.catch(() => {});
	const resolveRepoContext = async (repoCwd: string) => {
		try {
			return await resolveActiveRepoContext(repoCwd);
		} catch (err) {
			logger.debug("Failed to resolve active repo context", { err: String(err) });
			return null;
		}
	};
	const activeRepoContextPromise = logger.time("resolveActiveRepoContext", resolveRepoContext, cwd);
	activeRepoContextPromise.catch(() => {});
	const watchdogFilesPromise = logger.time("discoverWatchdogFiles", () => discoverWatchdogFiles(cwd, agentDir));
	watchdogFilesPromise.catch(() => {});
	const advisorConfigsPromise = logger.time("discoverAdvisorConfigs", () => discoverAdvisorConfigs(cwd, agentDir));
	advisorConfigsPromise.catch(() => {});
	const promptTemplatesPromise = options.promptTemplates
		? Promise.resolve(options.promptTemplates)
		: logger.time("discoverPromptTemplates", discoverPromptTemplates, cwd, agentDir);
	promptTemplatesPromise.catch(() => {});
	const slashCommandsPromise = options.slashCommands
		? Promise.resolve(options.slashCommands)
		: logger.time("discoverSlashCommands", discoverSlashCommands, cwd);
	slashCommandsPromise.catch(() => {});
	const skillsSettings = settings.getGroup("skills");
	const disabledExtensionIds = resolveEffectiveDisabledExtensions(
		settings.get("disabledExtensions") ?? [],
		settings.get("enabledOptionalExtensions") ?? [],
	);
	const configuredDirs = options.additionalDirectories ?? settings.get("workspace.additionalDirectories");
	const discoveredSkillsPromise =
		options.skills === undefined
			? logger.time(
					"discoverSkills",
					discoverSkills,
					cwd,
					agentDir,
					{
						...skillsSettings,
						disabledExtensions: disabledExtensionIds,
					},
					configuredDirs,
				)
			: undefined;
	discoveredSkillsPromise?.catch(() => {});

	// Initialize provider preferences from settings
	applyProviderGlobalsFromSettings(settings);

	const sessionManager =
		options.sessionManager ??
		logger.time("sessionManager", () =>
			SessionManager.create(cwd, SessionManager.getDefaultSessionDir(cwd, agentDir)),
		);
	if (options.memoryMode && !options.sessionManager) sessionManager.setMemoryMode(options.memoryMode);
	if (configuredDirs.length > 0) {
		// Merge with any roots restored from the session header (resume/fork), not replace.
		const existing = sessionManager.getAdditionalDirectories();
		const merged = [...new Set([...existing, ...configuredDirs])];
		await sessionManager.setAdditionalDirectories(merged);
	}
	const providerSessionId = options.providerSessionId ?? sessionManager.getSessionId();
	const forkCacheShapeChanged =
		options.model !== undefined ||
		options.modelPattern !== undefined ||
		options.thinkingLevel !== undefined ||
		options.systemPrompt !== undefined ||
		options.customSystemPrompt !== undefined ||
		options.appendSystemPrompt !== undefined ||
		options.toolNames !== undefined ||
		options.customTools !== undefined;
	const inheritedPromptCacheKey = forkCacheShapeChanged
		? undefined
		: sessionManager.getHeader()?.providerPromptCacheKey;
	const providerPromptCacheKey = options.providerPromptCacheKey ?? inheritedPromptCacheKey;
	const providerPromptCacheKeySource =
		options.providerPromptCacheKey !== undefined
			? (options.providerPromptCacheKeySource ?? "explicit")
			: providerPromptCacheKey !== undefined
				? "fork"
				: undefined;
	// Startup model *selection* only needs to know whether auth is configured for
	// a candidate's provider — never the resolved key bytes. Use the synchronous,
	// side-effect-free probe (`hasConfiguredAuth`): it refreshes no OAuth tokens,
	// executes no `!command` keys, and issues no auth-broker requests. Resolving the
	// real key here (`getApiKey`) blocks resume on those network paths — a slow or
	// unreachable OAuth/broker endpoint stalls startup for the full ~10s refresh
	// timeout per candidate (observed as a hang in `restoreSessionModel`). The real
	// key is resolved lazily per request via ModelRegistry.resolver.
	const hasModelAuth = (candidate: Model): boolean => modelRegistry.hasConfiguredAuth(candidate);

	// Load and create the secret obfuscator early so resumed session state and prompt
	// warnings reflect actual loaded secrets, not just the setting toggle. Agent-card
	// secrets are explicit user grants: the same single instance always includes them,
	// even when the generic scanner is off (`secrets.enabled: false`). The provider
	// boundary trusts `hasSecrets()` and never re-checks the setting.
	const obfuscator: SecretObfuscator | undefined = await buildSessionSecretObfuscator(
		cwd,
		agentDir,
		options.agentDir,
		settings.get("secrets.enabled"),
	);
	const secretsEnabled = obfuscator?.hasSecrets() === true;

	// An abnormal process exit after a non-terminal message tail is durable
	// evidence that the old process can no longer finish that turn. Preserve the
	// partial transcript and append one terminal aborted assistant record before
	// rebuilding runtime context. The helper is idempotent once that record exists.
	let existingBranch = logger.time("getSessionBranch", () => sessionManager.getBranch());
	const interruptedTurnAbort = createInterruptedTurnAbortMessage(existingBranch);
	if (interruptedTurnAbort) {
		sessionManager.appendMessage(interruptedTurnAbort);
		existingBranch = logger.time("getRecoveredSessionBranch", () => sessionManager.getBranch());
	}
	let existingSession = logger.time("loadSessionContext", () =>
		deobfuscateSessionContext(sessionManager.buildSessionContext(), obfuscator),
	);
	const hasExistingSession = existingBranch.length > 0;
	const hasThinkingEntry = existingBranch.some(entry => entry.type === "thinking_level_change");
	const hasServiceTierEntry = existingBranch.some(entry => entry.type === "service_tier_change");

	const deferredModelPatterns = Array.isArray(options.modelPattern)
		? options.modelPattern.map(pattern => pattern.trim()).filter(Boolean)
		: options.modelPattern?.trim()
			? [options.modelPattern.trim()]
			: [];
	const hasExplicitModel = options.model !== undefined || deferredModelPatterns.length > 0;
	const modelMatchPreferences = getModelMatchPreferences(settings);
	const allowedModels = await logger.time("resolveAllowedModels", () =>
		resolveAllowedModels(modelRegistry, settings, modelMatchPreferences),
	);
	let defaultRoleSpec = logger.time("resolveDefaultModelRole", () =>
		resolveModelRoleValue(settings.getModelRole("default"), allowedModels, {
			settings,
			matchPreferences: modelMatchPreferences,
		}),
	);
	// Modes v1(§6.1):mode.modelRole 覆盖默认档位 —— 仅当调用方未显式指定 model。
	// 解析 settings.modelRoles[role] 或内置角色(fast/small/slow 等);解析失败回退默认。
	const modeResolvedRole = modeRuntime.resolved?.modelRole;
	if (modeResolvedRole && !options.model && !options.modelPattern) {
		const modeRoleSpec = logger.time("resolveModeModelRole", () =>
			resolveModelRoleValue(settings.getModelRole(modeResolvedRole), allowedModels, {
				settings,
				matchPreferences: modelMatchPreferences,
			}),
		);
		if (modeRoleSpec.model) defaultRoleSpec = modeRoleSpec;
	}
	let model = options.model;
	let modelFallbackMessage: string | undefined;
	let initialRetryFallback: InitialRetryFallbackState | undefined;
	// Identify session model strings to restore in fallback order. We do an
	// initial pass here so model-dependent setup (thinking-level resolution,
	// host preconnect) can use the restored model; extension-registered
	// providers aren't visible yet, so we retry the preferred candidates once
	// extensions register below.
	const sessionModelStrings =
		!hasExplicitModel && hasExistingSession
			? getRestorableSessionModels(existingSession.models, sessionManager.getLastModelChangeRole())
			: [];
	let restoredSessionModelIndex = -1;
	let restoredSessionThinkingLevel: ConfiguredThinkingLevel | undefined;
	if (!hasExplicitModel && !model && sessionModelStrings.length > 0) {
		logger.time("restoreSessionModel", () => {
			let failedSessionModel: string | undefined;
			for (let i = 0; i < sessionModelStrings.length; i++) {
				const sessionModelStr = sessionModelStrings[i];
				const parsedModel = parseModelString(sessionModelStr, {
					allowMaxSuffix: true,
					allowAutoAlias: true,
					isLiteralModelId: (provider, id) => modelRegistry.find(provider, id) !== undefined,
				});
				if (!parsedModel) {
					failedSessionModel ??= sessionModelStr;
					continue;
				}

				const restoredModel = modelRegistry.find(parsedModel.provider, parsedModel.id);
				if (restoredModel && hasModelAuth(restoredModel)) {
					model = restoredModel;
					restoredSessionModelIndex = i;
					restoredSessionThinkingLevel = parsedModel.thinkingLevel;
					break;
				}
				failedSessionModel ??= sessionModelStr;
			}
			if (failedSessionModel) {
				modelFallbackMessage = `Could not restore model ${failedSessionModel}`;
			}
		});
	}

	// If still no model, try settings default.
	// Skip settings fallback when an explicit model was requested.
	if (!hasExplicitModel && !model && defaultRoleSpec.model) {
		const settingsDefaultModel = defaultRoleSpec.model;
		logger.time("resolveSettingsDefaultModel", () => {
			// defaultRoleSpec.model already comes from modelRegistry.getAvailable(),
			// so re-validating auth here just repeats the expensive lookup path.
			model = settingsDefaultModel;
		});
	}

	const taskDepth = options.taskDepth ?? 0;

	// Resolves the session/agent thinking level using the same precedence we
	// apply at startup: explicit option → persisted session entry → restored
	// model selector suffix → default role's explicit selector → selected
	// model's defaultLevel → global settings default. Run again after extension
	// role reclaim so the final model's own defaults aren't masked by an earlier
	// fallback model's.
	const pickInitialThinkingLevel = (selectedModel: Model | undefined): ConfiguredThinkingLevel | undefined => {
		let level = options.thinkingLevel;
		if (level === undefined && hasExistingSession && hasThinkingEntry) {
			level =
				parseConfiguredThinkingLevel(existingSession.configuredThinkingLevel) ??
				parseThinkingLevel(existingSession.thinkingLevel);
		}
		if (level === undefined && !hasThinkingEntry && restoredSessionThinkingLevel !== undefined) {
			level = restoredSessionThinkingLevel;
		}
		if (level === undefined && !hasExplicitModel && !hasThinkingEntry && defaultRoleSpec.explicitThinkingLevel) {
			level = defaultRoleSpec.thinkingLevel;
		}
		if (level === undefined && selectedModel?.thinking?.defaultLevel !== undefined) {
			level = selectedModel.thinking.defaultLevel;
		}
		if (level === undefined) {
			level = parseConfiguredThinkingLevel(settings.get("defaultThinkingLevel"));
		}
		return level;
	};
	let thinkingLevel = pickInitialThinkingLevel(model);
	let autoThinking = thinkingLevel === AUTO_THINKING;
	// Concrete level the agent/session start with. With `auto` this is the
	// provisional level shown until the first per-turn classification resolves;
	// `auto` itself stays a session-only concept handled by AgentSession.
	let effectiveThinkingLevel: ThinkingLevel | undefined = concreteThinkingLevel(thinkingLevel);
	if (model) {
		const resolvedModel = model;
		effectiveThinkingLevel = logger.time("resolveThinkingLevelForModel", () =>
			autoThinking
				? resolveProvisionalAutoLevel(resolvedModel)
				: resolveThinkingLevelForModel(resolvedModel, effectiveThinkingLevel),
		);
		// Fire-and-forget TLS+H2 handshake to the model's host so it overlaps
		// with the rest of session setup (extension/skill load, tool registry,
		// system prompt build). Without this, the first `fetch(...)` pays the
		// full handshake serially — 100–300 ms transcontinental for
		// api.anthropic.com from a residential IP. Every mode benefits
		// (interactive, print, rpc, acp).
		preconnectModelHost(model.baseUrl);
	}

	let skills: Skill[];
	let skillWarnings: SkillWarning[];
	if (options.skills !== undefined) {
		skills = options.skills;
		skillWarnings = [];
	} else {
		const discovered = await (discoveredSkillsPromise ?? Promise.resolve({ skills: [], warnings: [] }));
		skills = discovered.skills;
		skillWarnings = discovered.warnings;
	}

	// Discover rules and bucket them in one pass to avoid repeated scans over large rule sets.
	const { ttsrManager, rulebookRules, alwaysApplyRules, allRules } = await logger.time(
		"discoverTtsrRules",
		async () => {
			const { TtsrManager } = await import("./export/ttsr");
			const ttsrSettings = settings.getGroup("ttsr");
			const ttsrManager = new TtsrManager(ttsrSettings);
			const rulesResult =
				options.rules !== undefined
					? { items: options.rules, warnings: undefined }
					: await loadCapability<Rule>(ruleCapability.id, { cwd });
			const { rulebookRules, alwaysApplyRules } = bucketRules(rulesResult.items, ttsrManager, {
				builtinRules: ttsrSettings.builtinRules,
				disabledRules: ttsrSettings.disabledRules,
			});
			if (existingSession.injectedTtsrRules.length > 0) {
				ttsrManager.restoreInjected(existingSession.injectedTtsrRules);
			}
			return { ttsrManager, rulebookRules, alwaysApplyRules, allRules: rulesResult.items };
		},
	);

	// Resolve contextFiles up-front (it's needed before tool creation). The
	// workspace tree scan is slow on large repos and we MUST NOT block startup on
	// it. On timeout we forward `undefined` to ToolSession; buildSystemPromptInternal
	// will re-race the same promise through its own withDeadline path. Background
	// work continues so caches still warm.
	const raceWithDeadline = async <T>(name: string, work: Promise<T>): Promise<T | undefined> => {
		let timedOut = false;
		const result = await Promise.race([
			work,
			Bun.sleep(STARTUP_SCAN_DEADLINE_MS).then(() => {
				timedOut = true;
				return undefined;
			}),
		]);
		if (timedOut) {
			logger.warn("Startup scan exceeded deadline; deferring to system prompt fallback", {
				name,
				timeoutMs: STARTUP_SCAN_DEADLINE_MS,
				cwd,
			});
		}
		return result;
	};
	const [initialContextFiles, resolvedWorkspaceTree, watchdogFiles, initialActiveRepoContext, discoveredAdvisors] =
		await Promise.all([
			contextFilesPromise,
			raceWithDeadline("buildWorkspaceTree", workspaceTreePromise),
			watchdogFilesPromise,
			activeRepoContextPromise,
			advisorConfigsPromise,
		]);
	let contextFiles = initialContextFiles;

	let agent: Agent;
	let session!: AgentSession;
	let hasSession = false;
	let hasRegistered = false;
	const restrictToolNames = options.restrictToolNames === true;
	const enableLsp = options.enableLsp ?? !restrictToolNames;
	const lspReadOnly = options.lspReadOnly ?? restrictToolNames;
	const asyncMaxJobs = Math.min(100, Math.max(1, settings.get("async.maxJobs") ?? 100));
	// Only the first top-level session in a process owns an AsyncJobManager.
	// Subagents inherit the parent's manager via `AsyncJobManager.instance()`
	// (set below), and any additional top-level session spun up in-process
	// (e.g. the agent-creation architect in `agents-hub.ts`) must share
	// the live singleton — otherwise its dispose path would clobber the
	// owning session's manager and break the `task`/`bash` async paths
	// (issue #1923). The `instance()` guard means later sessions also skip
	// constructing an orphaned manager that nothing would ever route to.
	// Delivery is owner-routed: every AgentSession registers its own sink
	// (see session/async-job-delivery.ts), so the manager takes no default
	// onJobComplete here.
	const asyncJobManager =
		!options.parentTaskPrefix && !AsyncJobManager.instance()
			? new AsyncJobManager({ maxRunningJobs: asyncMaxJobs })
			: undefined;

	const scopedAsyncJobManager = asyncJobManager ?? (options.parentTaskPrefix ? AsyncJobManager.instance() : undefined);

	const agentRegistry = options.agentRegistry ?? AgentRegistry.global();
	// Reassigned at registration when the registry re-keys a top-level session
	// to a scoped main id (`Main-2`) because another conversation already holds
	// the bare `Main` slot. Every closure below reads it late, so the session,
	// its subagents (`parentId`), and its teardown all use the real id.
	let resolvedAgentId = options.agentId ?? options.parentTaskPrefix ?? MAIN_AGENT_ID;
	const resolvedAgentDisplayName =
		options.agentDisplayName ?? ((options.taskDepth ?? 0) > 0 || options.parentTaskPrefix ? "sub" : "main");
	const agentKind = (options.taskDepth ?? 0) > 0 || options.parentTaskPrefix ? ("sub" as const) : ("main" as const);
	let registeredAgentRef: AgentRef | undefined;
	/**
	 * Forget the agent ref on teardown — unless it is a retained terminal ref.
	 * Parking disposes the session but keeps the ref addressable (history://,
	 * revive); a hard kill leaves it as a terminal `aborted` tombstone. Both are
	 * detached (session === null) by the time dispose runs, per the AgentRef
	 * invariant, so preserving them never keeps a disposed session reachable — an
	 * aborted ref that still holds a live session is a bug and is unregistered
	 * rather than handed to ensureLive. Only process teardown / a plain release
	 * unregisters.
	 */
	const unregisterUnlessParked = (): void => {
		const ref = registeredAgentRef;
		if (!ref || agentRegistry.get(resolvedAgentId) !== ref) return;
		if (ref.status === "parked" || (ref.status === "aborted" && !ref.session)) return;
		if (AgentLifecycleManager.global().isParking(resolvedAgentId, ref)) return;
		agentRegistry.unregister(resolvedAgentId, ref);
	};
	const evalKernelOwnerId = `agent-session:${Snowflake.next()}`;

	try {
		const getActiveModelString = (): string | undefined => {
			const activeModel = agent?.state.model;
			if (activeModel) return formatModelString(activeModel);
			if (model) return formatModelString(model);
			return undefined;
		};
		// Per-path mutation counter shared across edit/write tools. Late-diagnostics
		// entries capture it at fetch time and are dropped at injection if a newer
		// mutation (any tool) bumped it in the meantime.
		const fileMutationVersions = new Map<string, number>();
		const disposeCallbacks = new Set<() => void>();
		const activeToolNames = new Set<string>();
		const toolRegistry = new Map<string, Tool>();
		const setActiveToolNames = (names: Iterable<string>): void => {
			activeToolNames.clear();
			for (const name of names) {
				activeToolNames.add(name);
			}
		};
		let activeCodeMode: BotCodeMode = options.codeMode ?? "off";
		const toolSession: ToolSession = {
			get cwd() {
				return sessionManager.getCwd();
			},
			isToolActive: name => activeToolNames.has(name),
			setActiveToolNames,
			toolRegistry,
			hasUI: options.hasUI === true || options.toolSessionHasUI === true,
			viewerSurface: options.viewerSurface === true,
			get uiContext() {
				return toolContextStore.getUIContext();
			},
			getApiKey: options.getApiKey,
			pauseGate: options.pauseGate,
			get additionalDirectories() {
				return sessionManager.getAdditionalDirectories();
			},
			enableLsp,
			lspReadOnly,
			enableIrc: restrictToolNames ? false : options.enableIrc,
			restrictToolNames,
			get hasEditTool() {
				const requestedToolNames = options.toolNames ? normalizeToolNames(options.toolNames) : undefined;
				return restrictToolNames
					? requestedToolNames?.includes("edit") === true
					: !requestedToolNames || requestedToolNames.includes("edit");
			},
			skipPythonPreflight: options.skipPythonPreflight,
			contextFiles,
			workspaceTree: resolvedWorkspaceTree,
			get skills() {
				return session?.skills ?? skills;
			},
			refreshSkills: () => session.refreshSkills(),
			activateSkill: name => session?.activateSkill(name) ?? Promise.resolve(),
			isSkillActivated: name => session?.isSkillActivated(name) ?? false,
			getMemoryScope: () => session?.getMemoryScope?.(),
			// LearnTool calls this after a lesson save: drop the frozen per-session
			// memory-instruction snapshot, then rebuild the base prompt so the next
			// turn carries the new lesson. `session` is unassigned until the
			// AgentSession is constructed below, so the closure stays nullable.
			refreshMemoryInstructions: async () => {
				clearMemoryToolDeveloperInstructionsCache(session);
				await session?.refreshBaseSystemPrompt();
			},
			rules: allRules,
			eventBus,
			outputSchema: options.outputSchema,
			outputSchemaMode: options.outputSchemaMode,
			requireYieldTool: options.requireYieldTool,
			prewalkArmed: options.prewalk !== undefined,
			getOrchestratorState: () => session?.getPrewalkSnapshot(),
			isOrchestratorReadOnly: () => session?.isOrchestratorReadOnly() ?? false,
			taskDepth: options.taskDepth ?? 0,
			getSessionFile: () => sessionManager.getSessionFile() ?? null,
			sessionManager,
			getEvalKernelOwnerId: () => evalKernelOwnerId,
			getEvalSessionId: () =>
				session?.getEvalSessionId() ?? options.parentEvalSessionId ?? defaultEvalSessionId(toolSession),
			assertEvalExecutionAllowed: () => session?.assertEvalExecutionAllowed(),
			trackEvalExecution: (execution, abortController) =>
				session ? session.trackEvalExecution(execution, abortController) : execution,
			getSessionId: () => sessionManager.getSessionId?.() ?? null,
			isDisposed: () => session?.isDisposed ?? false,
			getHindsightSessionState: () => session?.getHindsightSessionState(),
			getMnemopiSessionState: () => session?.getMnemopiSessionState(),
			getAgentId: () => resolvedAgentId,
			getToolByName: name => session?.getToolByName(name),
			getEnabledToolNames: () => session?.getEnabledToolNames() ?? [],
			agentRegistry,
			// The global lifecycle releases through AgentRegistry.global(); wiring it
			// onto a caller-supplied registry would report a cancel while releasing an
			// unrelated global ref. With no lifecycle, `job_kill` falls back to
			// dispose + unregister on the session's own registry.
			agentLifecycle: options.agentRegistry ? undefined : () => AgentLifecycleManager.global(),
			getSessionSpawns: () => options.spawns ?? "*",
			getModelString: () => (hasExplicitModel && model ? formatModelString(model) : undefined),
			getActiveModelString,
			getActiveModel: () => agent?.state.model ?? model,
			getInspectImageModeOverride: () => session?.getInspectImageModeOverride(),
			getServiceTierByFamily: () => session?.serviceTierByFamily,
			getImageAttachments: () => session?.getImageAttachments() ?? [],
			getPlanModeState: () => session?.getPlanModeState(),
			getPlanReferencePath: () => session?.getPlanReferencePath() ?? "local://PLAN.md",
			getGoalModeState: () => session?.getGoalModeState(),
			getGoalRuntime: () => session?.goalRuntime,
			getUsageStatistics: () => sessionManager.getUsageStatistics(),
			getTurnBudget: () => sessionManager.getTurnBudget(),
			recordEvalSubagentUsage: output => sessionManager.recordEvalSubagentOutput(output),
			getClientBridge: () => session?.clientBridge,
			queueDeferredDiagnostics: entry => session?.yieldQueue.enqueue(LSP_LATE_DIAGNOSTIC_MESSAGE_TYPE, entry),
			queueLaunchCompletion: notification =>
				session?.queueLaunchCompletion(notification) ??
				Promise.reject(new Error("Session unavailable for launch completion delivery")),
			registerDisposeCallback: callback => {
				disposeCallbacks.add(callback);
				return () => disposeCallbacks.delete(callback);
			},
			registerSessionChangeCallback: callback => session?.registerSessionChangeCallback(callback),
			bumpFileMutationVersion: path => {
				const next = (fileMutationVersions.get(path) ?? 0) + 1;
				fileMutationVersions.set(path, next);
				return next;
			},
			getFileMutationVersion: path => fileMutationVersions.get(path) ?? 0,
			getTodoPhases: () => session.getTodoPhases(),
			setTodoPhases: phases => session.setTodoPhases(phases),
			getCheckpointState: () => session.getCheckpointState(),
			setCheckpointState: state => session.setCheckpointState(state ?? undefined),
			getLastCompletedRewind: () => session.getLastCompletedRewind(),
			getToolChoiceQueue: () => session.toolChoiceQueue,
			buildToolChoice: name => {
				const m = session.model;
				return m ? buildNamedToolChoice(name, m) : undefined;
			},
			steer: msg =>
				session.agent.steer({
					role: "custom",
					customType: msg.customType,
					content: msg.content,
					display: false,
					details: msg.details,
					attribution: "agent",
					timestamp: Date.now(),
				}),
			peekQueueInvoker: () => session.peekQueueInvoker(),
			peekPendingInvoker: () => session.peekPendingInvoker(),
			clearPendingInvokers: () => session.clearPendingInvokers(),
			peekPlanProposalHandler: () => session.peekPlanProposalHandler(),
			setPlanProposalHandler: handler => session.setPlanProposalHandler(handler),
			allocateOutputArtifact: async toolType => {
				try {
					return await sessionManager.allocateArtifactPath(toolType);
				} catch {
					return {};
				}
			},
			getArtifactManager: () => sessionManager.getArtifactManager(),
			// Read through to the live binding: the initial preset resolve swaps
			// `settings` for a per-session clone AFTER the tool session object is
			// built, and a captured value would keep every tool gate (including
			// `tools.disabled`) on the preset-less original.
			get settings() {
				return settings;
			},
			authStorage,
			modelRegistry,
			getTelemetry: () => agent?.telemetry,
			// Subagents inherit the singleton (the parent's manager) so their bash/task
			// completions still flow into the spawning conversation's yieldQueue.
			// Secondary in-process top-level sessions (no parentTaskPrefix, no
			// constructed manager because the singleton was already installed) leave
			// this undefined so tools and session job snapshots refuse async work
			// instead of silently routing into the owning session (issue #1923).
			asyncJobManager: scopedAsyncJobManager,
			...(options.botLane ? { botLane: true } : {}),
			...(toolSessionBotId(options) ? { botId: toolSessionBotId(options) } : {}),
			...(options.helperSession ? { helperSession: true } : {}),
			get codeMode() {
				return activeCodeMode;
			},
		};

		// Wire process-wide internal URL singletons owned by their real classes.
		// Top-level sessions install the active snapshots; subagents inherit them.
		// Artifact and agent-output URLs resolve via `AgentRegistry.global()` —
		// the protocol handlers walk each ref's `sessionManager.getArtifactsDir()`,
		// which collapses to the parent's dir for subagents (they adopt the
		// parent's ArtifactManager) so one lookup hits everything.
		const getArtifactsDir = () => sessionManager.getArtifactsDir();
		if (!options.parentTaskPrefix) {
			setActiveSkills(skills);
			// Include TTSR rules so `rule://<name>` can resolve them too. They are
			// registered with the manager and bucketed out before rulebook/always,
			// so without this a TTSR-only rule (e.g. a triggered builtin) is not
			// addressable and `rule://` reports "Available: none".
			setActiveRules([...rulebookRules, ...alwaysApplyRules, ...ttsrManager.getRules()]);
			if (asyncJobManager) AsyncJobManager.setInstance(asyncJobManager);
		}
		const localProtocolOptions = options.localProtocolOptions ?? {
			getArtifactsDir,
			getSessionId: () => sessionManager.getSessionId?.() ?? null,
		};
		if (options.localProtocolOptions && !options.parentTaskPrefix) {
			LocalProtocolHandler.setOverride(options.localProtocolOptions);
		}
		toolSession.getArtifactsDir = getArtifactsDir;
		toolSession.localProtocolOptions = localProtocolOptions;
		toolSession.agentOutputManager = new AgentOutputManager(
			getArtifactsDir,
			options.parentTaskPrefix ? { parentPrefix: options.parentTaskPrefix } : undefined,
		);

		// Create built-in tools (already wrapped with meta notice formatting)
		await logger.time("createAllTools", createTools, toolSession, options.toolNames);

		// Restricted sessions cannot inherit or discover MCP capabilities.
		const enableMCP = !restrictToolNames && (options.enableMCP ?? true);
		let mcpManager: MCPManager | undefined = enableMCP ? options.mcpManager : undefined;
		toolSession.mcpManager = mcpManager;
		toolSession.enableMCP = enableMCP;
		const deferMCPDiscoveryForUI = enableMCP && !mcpManager && options.hasUI === true;
		const customTools: CustomTool[] = [];
		const initialMcpManagerTools: CustomTool[] = [];
		let startDeferredMCPDiscovery: ((liveSession: AgentSession) => void) | undefined;
		const startupQuiet = settings.get("startup.quiet");
		const onMCPStatus = (event: McpConnectionStatusEvent) => {
			if (!options.hasUI || startupQuiet) return;
			if (event.type === "connecting" && event.serverNames.length === 0) return;
			eventBus.emit(MCP_CONNECTION_STATUS_EVENT_CHANNEL, event);
		};
		const mcpDiscoverOptions = {
			onStatus: onMCPStatus,
			enableProjectConfig: settings.get("mcp.enableProjectConfig") ?? true,
			// Always filter Exa - we have native integration
			filterExa: true,
			// Filter browser MCP servers when builtin browser tool is active
			filterBrowser: settings.get("browser.enabled") ?? false,
		};
		if (enableMCP && !mcpManager) {
			if (deferMCPDiscoveryForUI) {
				const cacheStorage = settings.getStorage();
				mcpManager = new MCPManager(cwd, cacheStorage ? new MCPToolCache(cacheStorage) : null);
				mcpManager.setAuthStorage(authStorage);
				toolSession.mcpManager = mcpManager;

				if (settings.get("mcp.notifications")) {
					mcpManager.setNotificationsEnabled(true);
				}

				const deferredMCPManager = mcpManager;
				startDeferredMCPDiscovery = liveSession => {
					void (async () => {
						try {
							const mcpResult = await logger.time("discoverAndLoadMCPTools", () =>
								deferredMCPManager.discoverAndConnect(mcpDiscoverOptions),
							);
							// The session can be torn down while servers are still connecting.
							// Don't resurrect tools on a disposed session, and don't leak the
							// transports/subprocesses the connect just spawned.
							if (liveSession.isDisposed) {
								await deferredMCPManager.disconnectAll();
								return;
							}
							applyMCPEnvironment(mcpResult);
							logMCPLoadErrors(mcpResult.errors);
							// Per-bot connector exclusions (offFor) apply to the deferred
							// mount exactly as to the synchronous one below.
							const botOff = options.botId
								? await botConnectorOffSet(options.botId, settings.getAgentDir())
								: new Set<string>();
							const visibleTools = filterToolsForBot(
								mcpResult.tools as Array<{ mcpServerName?: string }>,
								botOff,
							) as typeof mcpResult.tools;
							// Connected MCP tools are enabled and mounted under xd:// devices.
							await liveSession.refreshMCPTools(visibleTools);
						} catch (error) {
							logger.error("MCP tool load failed", {
								path: ".mcp.json",
								error: error instanceof Error ? error.message : String(error),
							});
						}
					})();
				};
			} else {
				const mcpResult = await logger.time("discoverAndLoadMCPTools", discoverAndLoadMCPTools, cwd, {
					...mcpDiscoverOptions,
					cacheStorage: settings.getStorage(),
					authStorage,
				});
				mcpManager = mcpResult.manager;
				toolSession.mcpManager = mcpManager;

				if (settings.get("mcp.notifications")) {
					mcpManager.setNotificationsEnabled(true);
				}
				applyMCPEnvironment(mcpResult);

				// Log MCP errors
				for (const { path, error } of mcpResult.errors) {
					logger.error("MCP tool load failed", { path, error });
				}

				// MCP tools are LoadedCustomTool, extract the tool property while
				// retaining their origins for initial registry ownership.
				// Per-bot connector exclusions (offFor) filter the mount for bot
				// sessions only; workbench sessions keep every enabled connector.
				const botOffSet = options.botId
					? await botConnectorOffSet(options.botId, settings.getAgentDir())
					: new Set<string>();
				const loadedMcpTools = filterToolsForBot(
					mcpResult.tools.map(loaded => loaded.tool),
					botOffSet,
				);
				customTools.push(...loadedMcpTools);
				initialMcpManagerTools.push(...loadedMcpTools);
			}
		}
		// Only top-level sessions own the global MCPManager. Subagents already
		// receive the parent's manager via `options.mcpManager`, and reassigning
		// the singleton to the same value is a no-op — keep the gate explicit
		// to mirror the AsyncJobManager ownership rule.
		if (mcpManager && !options.parentTaskPrefix) MCPManager.setInstance(mcpManager);

		const builtInToolNames = [...toolRegistry.keys()];
		let customToolPaths: ToolPathWithSource[] = [];
		const inlineExtensions: ExtensionFactory[] = [];
		if (!restrictToolNames) {
			// Add image tools when generation is enabled and either no explicit tool
			// whitelist was given or it names `generate_image`. Unlike built-in tools
			// (filtered in `createTools`), custom tools are force-activated via
			// `alwaysInclude` below, so an explicit `--no-tools`/whitelist must be
			// honored here or image-gen would leak past every filter (issue #5305).
			const imageGenRequested = !options.toolNames || options.toolNames.includes("generate_image");
			if (settings.get("generate_image.enabled") && imageGenRequested) {
				const imageGenTools = await logger.time("getImageGenTools", () => getImageGenTools(modelRegistry, model));
				if (imageGenTools.length > 0) {
					customTools.push(...(imageGenTools as unknown as CustomTool[]));
				}
			}

			if (settings.get("speechgen.enabled")) {
				customTools.push(ttsTool as unknown as CustomTool);
			}

			// Video generation: generic `generate_video` (supports built-in &
			// extension-registered custom providers) plus backwards-compatible
			// `agnes_video_gen` alias.
			if (settings.get("agnes_video_gen.enabled")) {
				customTools.push(generateVideoTool as unknown as CustomTool);
				customTools.push(agnesVideoGenTool as unknown as CustomTool);
			}
			// Collab share tool (default enabled): lets the agent start/stop
			// remote sharing of the current session. Absent when no daemon
			// injects a collab handle — the tool reports "unavailable" at use.
			customTools.push(collabTool as unknown as CustomTool);
			// Scheduled-task tool: mounted like collab (not settings-gated) so
			// the roster is stable; without a daemon-injected handle it says so
			// at use instead of vanishing from the tool list.
			customTools.push(scheduleTaskTool as unknown as CustomTool);

			// Add web search tools
			if (options.toolNames?.includes("web_search")) {
				customTools.push(...getSearchTools());
			}

			// Discover custom tools from `.omp/tools/`, `.claude/tools/`, plugins, etc.
			// Subagents reuse the parent's scan via `preloadedCustomToolPaths` to skip
			// the FS walk, but ALWAYS re-call `loadCustomTools` here so factories bind
			// to THIS session's `CustomToolAPI` (cwd, exec, pushPendingAction, UI).
			// Forwarding the parent's `LoadedCustomTool[]` directly would route tool
			// execution back through the parent — wrong for isolated tasks and for
			// pending-action queueing.
			customToolPaths =
				options.preloadedCustomToolPaths ??
				(await logger.time("discoverCustomToolPaths", () => discoverCustomToolPaths([], cwd)));
			const customToolsLoadResult = await logger.time("loadCustomTools", () =>
				loadCustomTools(customToolPaths, cwd, builtInToolNames, action => queueResolveHandler(toolSession, action)),
			);
			for (const { path, error } of customToolsLoadResult.errors) {
				logger.error("Custom tool load failed", { path, error });
			}
			if (customToolsLoadResult.tools.length > 0) {
				customTools.push(...customToolsLoadResult.tools.map(loaded => loaded.tool));
			}

			inlineExtensions.push(...(options.extensions ?? []));
			inlineExtensions.push(createAutoresearchExtension);
			if (customTools.length > 0) {
				inlineExtensions.push(createCustomToolsExtension(customTools));
			}
		}
		// Forward the path list (NOT the loaded tools) to subagents so they
		// re-bind under their own `CustomToolAPI` while skipping the FS scan.
		toolSession.customToolPaths = customToolPaths;

		// Load extensions. Four paths:
		//   1. `preloadedExtensions` (CLI): caller already loaded — reuse the
		//      Extension instances. `runtime` is shared so flag values set
		//      pre-creation flow into the live session.
		//   2. `preloadedExtensionPaths` (subagent): caller resolved paths;
		//      skip the FS scan but always re-call `loadSessionPlugins` here so
		//      each `Extension` binds to THIS session's `ExtensionAPI`
		//      (cwd, eventBus, runtime).
		//   3. No preload: run the full session discovery.
		//   4. `restrictToolNames` (subagents): no caller extensions at all.
		// Every branch mounts the six readonly core prompt packages on THIS
		// session (see `discoverBundledSessionPromptPluginPaths`): they only
		// contribute through `ctx.systemPrompt.host`, so a preload pass that ran
		// without a session host produced no live sections, and discovery
		// never runs in branches 2 and 4. Core paths are deduped against
		// caller/discovered paths so a core package already resolved elsewhere
		// mounts exactly once. Nothing outside the six is loaded globally into
		// every session — ambient plugins stay discovery-scoped.
		// `disableExtensionDiscovery` is honored implicitly: a caller that set
		// the flag and pre-resolved the result already reflects that choice.
		// The session PromptHost (declared above) is created before extension
		// loading so plugins reach it through `ctx.systemPrompt.host`; every load
		// path below carries it on the session runtime.
		let extensionPaths: string[];
		let extensionsResult: LoadExtensionsResult;
		if (restrictToolNames) {
			// Allocate a session runtime without evaluating caller-provided extension
			// instances, paths, or factories. The core prompt packages still mount:
			// their prompt-host sections are part of a restricted session's contract.
			extensionPaths = await discoverBundledSessionPromptPluginPaths();
			extensionsResult = await loadSessionPlugins(extensionPaths, cwd, eventBus, { promptHost, settings });
		} else if (options.preloadedExtensions) {
			const preloaded = options.preloadedExtensions;
			// A stub result (tests) may carry a minimal runtime; a real one is
			// reused so the remount lands in the session's single runtime.
			const runtime = preloaded.runtime ?? new PluginRuntime();
			// Remount the core prompt packages through the SHARED runtime: the
			// preload pass ran without this session's prompt host, so its core
			// records hold no live promptHost contributions. Same-path preload
			// records are replaced by the fresh core Extension records; every
			// other preload record is kept as-is and NOT re-executed.
			const coreResult = await loadSessionPlugins(await discoverBundledSessionPromptPluginPaths(), cwd, eventBus, {
				promptHost,
				runtime,
				settings,
			});
			for (const { path, error } of coreResult.errors) {
				logger.error("Failed to load core prompt package", { path, error });
			}
			const corePathSet = new Set(coreResult.extensions.map(ext => path.resolve(ext.resolvedPath)));
			extensionsResult = {
				...preloaded,
				extensions: [
					...coreResult.extensions,
					...preloaded.extensions.filter(ext => !corePathSet.has(path.resolve(ext.resolvedPath))),
				],
				errors: [...preloaded.errors, ...coreResult.errors],
				runtime,
			};
			// Capture paths for downstream forwarding; filter inline-factory
			// entries (`<inline-N>`) — those are per-session, not source paths.
			extensionPaths = extensionsResult.extensions
				.map(ext => ext.resolvedPath)
				.filter(p => !p.startsWith("<inline"));
		} else if (options.preloadedExtensionPaths) {
			extensionPaths = await withCoreSessionPromptPaths(options.preloadedExtensionPaths);
			{
				const cachedLoad = await logger.time(
					"loadSessionPlugins",
					loadSessionPluginsCached,
					extensionPaths,
					cwd,
					eventBus,
					{ promptHost },
				);
				// A per-session array: inline extensions and reloads must not
				// mutate the generation other sessions joined.
				extensionsResult = { ...cachedLoad.result, extensions: [...cachedLoad.result.extensions] };
				sessionRuntimeRelease = cachedLoad.release;
			}
			for (const { path, error } of extensionsResult.errors) {
				logger.error("Failed to load extension", { path, error });
			}
		} else {
			const discovered = await logger.time("discoverSessionExtensionPaths", () =>
				discoverSessionExtensionPaths(options, cwd, settings),
			);
			extensionPaths = await withCoreSessionPromptPaths(discovered);
			{
				const cachedLoad = await logger.time(
					"loadSessionPlugins",
					loadSessionPluginsCached,
					extensionPaths,
					cwd,
					eventBus,
					{ promptHost },
				);
				// A per-session array: inline extensions and reloads must not
				// mutate the generation other sessions joined.
				extensionsResult = { ...cachedLoad.result, extensions: [...cachedLoad.result.extensions] };
				sessionRuntimeRelease = cachedLoad.release;
			}
			for (const { path, error } of extensionsResult.errors) {
				logger.error("Failed to load extension", { path, error });
			}
		}
		sessionExtensionRuntime = extensionsResult.runtime;
		// The session's plugin generation is the scope its tool providers resolve
		// through the joined agent scope. Set after the load, before any rebuild.
		toolSession.pluginScope = extensionsResult.runtime.pluginScope;
		// Forward the source-path list (NOT the loaded instances) so subagents
		// rebuild their own session-scoped extensions.
		toolSession.extensionPaths = extensionPaths;
		/** Drop every built tool the live settings deny from the registry and the
		 *  xdev slate, so a denylist or preset allowlist applied or changed after
		 *  `createTools` still reaches the next turn. Both the preset's and the
		 *  lane's `tools.disabled` take this path; a preset `tools.allow`
		 *  allowlist also drops tools it does not name. */
		const pruneDisabledToolsFromSlate = (): void => {
			const denylist = settings.get("tools.disabled");
			const allowlist = getToolsAllowlist(settings);
			if (!Array.isArray(denylist) && allowlist === undefined) return;
			for (const name of [...toolRegistry.keys()]) {
				const denied = Array.isArray(denylist) && (denylist as string[]).includes(name);
				if (!denied && isToolAllowedByAllowlist(allowlist, name)) continue;
				toolRegistry.delete(name);
				toolSession.xdev?.builtInNames.delete(name);
				toolSession.xdev?.mountedNames.delete(name);
			}
		};

		// Modes v2 §5.5:初始 resolve 注入点 —— 扩展已加载(extensionsResult
		// 就绪),runner 尚未构造。扩展声明的 mode 走 initialExtensionModes
		// 兜底;文件 mode 行为与 v1 完全一致(文件层优先)。
		initialExtensionModes = extensionsResult.extensions.flatMap(ext =>
			ext.modes.map(mode => ({ extensionId: ext.resolvedPath, mode })),
		);
		if (options.modeId) {
			const modeDir = options.modeDir ?? presetsDir();
			ensureModeTemplates(modeDir);
			// 预载点(与注册表注释呼应):同步 lookup 只读预载分区,故初始
			// resolve 前必须 ensureProfile 本会话的 (cwd, home) 分区。
			await presetRegistry.ensureProfile(presetScope.cwd, presetScope.homeDir);
			modeRuntime.resolved = presetRegistry.resolve(options.modeId, presetScope);
			for (const section of modeRuntime.resolved.prompt) {
				modeRuntime.composer.add({ ...section, source: `mode:${modeRuntime.resolved.id}` });
			}
			modeRuntime.activeExtensionIds = new Set(modeRuntime.resolved.extensions ?? []);
			// settings 覆盖(§4.3)紧随 resolve:mode 键合并进 per-session 克隆,
			// 白名单过滤与后续 settings 消费均看到覆盖后的值。
			if (Object.keys(modeRuntime.resolved.settings).length > 0) {
				const sessionSettings = await settings.cloneForCwd(cwd);
				for (const [key, value] of Object.entries(modeRuntime.resolved.settings)) {
					(sessionSettings as Settings).override(key as Parameters<Settings["override"]>[0], value as never);
				}
				settings = sessionSettings;
				appliedModeSettingsKeys.push(...Object.keys(modeRuntime.resolved.settings));
				// `createTools` ran before the preset resolved settings were known,
				// so a preset denylist (chat's keep-set) has to prune the slate it
				// already built. Without this the first turn after choosing chat
				// still sees read/edit/write; the runtime switch path rebuilds the
				// slate instead.
				pruneDisabledToolsFromSlate();
			}
		}
		// The preset may have overridden a key the lane owns (a bot preset can
		// name an advisor or a backend). `settings` is already this session's own
		// clone — the pre-tool block cloned it, and the preset block clones from
		// it again — so re-asserting here never touches the shared cache.
		if (options.sessionSettingsOverrides && options.sessionSettingsOverrides.length > 0) {
			for (const [key, value] of options.sessionSettingsOverrides) {
				(settings as Settings).override(key as Parameters<Settings["override"]>[0], value as never);
			}
			pruneDisabledToolsFromSlate();
		}
		// Modes v1(§4.3/决策 #10):预设扩展白名单过滤 —— 三态:
		// extensions undefined = 全部启用;[] = 仅内置核心;数组 = 白名单。
		// 扩展 id = 发现路径 basename(loader.createPluginRecord 无独立 id 字段)。
		// 用户全局 disabledExtensions 在 discoverSessionExtensionPaths/settings 层最后生效。
		if (modeRuntime.resolved) {
			const whitelist = modeRuntime.resolved.extensions;
			if (whitelist !== undefined) {
				const before = extensionsResult.extensions.length;
				extensionsResult.extensions = extensionsResult.extensions.filter(ext => {
					const id = extensionIdOf(ext.path);
					return whitelist.includes(id);
				});
				logger.debug("modes: extension whitelist filtered", {
					mode: modeRuntime.resolved.id,
					before,
					after: extensionsResult.extensions.length,
				});
			}
		}
		if (modeRuntime.resolved && modeRuntime.resolved.plugins.length > 0) {
			const mounted = await mountCordisPreset(modeRuntime.resolved, extensionsResult.runtime);
			const presetPaths = new Set(mounted.records.map(record => record.extension.resolvedPath));
			extensionsResult.extensions = extensionsResult.extensions.filter(ext => !presetPaths.has(ext.resolvedPath));
			extensionsResult.extensions.push(...mounted.records.map(record => record.extension));
		}
		// Modes v2(§5.5):扩展 prompt 区块(registerPrompt)以 source=ext:<id>
		// 注入 composer —— 与 mode/user 区块同槽,按 order 混排;扩展 reload
		// 时按 source 整源卸载重挂(热切换增量语义)。
		for (const ext of extensionsResult.extensions) {
			if (ext.promptSections.length === 0) continue;
			const source = `ext:${extensionIdOf(ext.path)}`;
			modeRuntime.composer.removeBySource(source);
			for (const section of ext.promptSections) modeRuntime.composer.add({ ...section, source });
		}
		// 扩展清单区块(agent 感知,§5.7):agent 必须知道已启用哪些扩展及其
		// 贡献能力 —— "插件化了不能 agent 自己不知道插件相关的事"。模板
		// 走 prompts/system/extensions-inventory.md + Handlebars(prompt.render),
		// order 25 注入区,热切换整源重挂。
		const rebuildExtensionInventory = (
			exts: ReadonlyArray<{ label?: string; path: string; tools: Map<string, unknown> }>,
		): void => {
			const named = exts
				.map(ext => ({
					label: ext.label ?? path.basename(ext.path),
					tools: [...ext.tools.keys()].sort().join(", "),
				}))
				.filter(e => e.label.length > 0);
			modeRuntime.composer.removeBySource("ext:inventory");
			modeRuntime.composer.add(
				{
					name: "extensions-inventory",
					order: 25,
					text: prompt.render(extensionsInventoryTemplate, { extensions: named }),
				},
				"ext:inventory",
			);
		};
		rebuildExtensionInventory(extensionsResult.extensions);
		// Cordis creation guide: the tool ring is active, so the model gets the
		// workflow, identity rules, and the Track A/Track B boundary in the same
		// prompt instead of inferring them from tool schemas alone. Removed again
		// when a preset switch turns the ring off.
		const applyCordisGuide = (): void => {
			modeRuntime.composer.removeBySource("cordis:guide");
			if (settings.get("tools.extensionMetaTools") !== true) return;
			modeRuntime.composer.add({ name: "cordis-plugins", order: 24, text: cordisPluginsTemplate }, "cordis:guide");
		};
		applyCordisGuide();

		// Load inline extensions from factories
		if (inlineExtensions.length > 0) {
			for (let i = 0; i < inlineExtensions.length; i++) {
				const factory = inlineExtensions[i];
				const loaded = await loadPluginFromFactory(
					factory,
					cwd,
					eventBus,
					extensionsResult.runtime,
					`<inline-${i}>`,
				);
				extensionsResult.extensions.push(loaded);
			}
		}

		// Process provider registrations queued during extension loading.
		// This must happen before the runner is created so that models registered by
		// extensions are available for model selection on session resume / fallback.
		if (!restrictToolNames) {
			const activeExtensionSources = extensionsResult.extensions.map(extension => extension.path);
			modelRegistry.syncExtensionSources(activeExtensionSources);
			for (const sourceId of new Set(activeExtensionSources)) {
				modelRegistry.clearSourceRegistrations(sourceId);
			}
		}
		if (extensionsResult.runtime.pendingProviderRegistrations.length > 0) {
			for (const { name, config, sourceId } of extensionsResult.runtime.pendingProviderRegistrations) {
				modelRegistry.registerProvider(name, config, sourceId);
			}
			extensionsResult.runtime.pendingProviderRegistrations = [];
		}
		// Media provider registrations consume alongside provider registrations
		// (both queued during extension loading).
		if (extensionsResult.runtime.pendingMediaProviderRegistrations.length > 0) {
			for (const { config, sourceId } of extensionsResult.runtime.pendingMediaProviderRegistrations) {
				registerExtensionMediaProvider(config, sourceId);
			}
			extensionsResult.runtime.pendingMediaProviderRegistrations = [];
		}
		// Design system registrations consume alongside media providers
		// (M3 §3: same pending → registry replay lifecycle).
		if (extensionsResult.runtime.pendingDesignSystemRegistrations.length > 0) {
			for (const { config, sourceId } of extensionsResult.runtime.pendingDesignSystemRegistrations) {
				registerExtensionDesignSystem(config, sourceId);
			}
			extensionsResult.runtime.pendingDesignSystemRegistrations = [];
		}
		// Magic keywords follow the same pending → registry replay lifecycle: an
		// extension's keyword lands in the registry a session reads, and an unload
		// (which clears this queue) is what removes it again. The first-party trio
		// loads here too: they ship as a bundled plugin package, and this is the
		// one site that must guarantee them regardless of discovery options.
		await ensureBundledPluginsLoaded(cwd, settings);
		// Host-scope packages (`musepi.scope: "host"`) register process-wide
		// facts such as memory backend providers. The daemon mounts them before
		// it listens; every other host — TUI, ACP, SDK, print — mounts them here,
		// before the first session resolves a backend, so both paths agree.
		await ensureHostHalfPluginsLoaded(cwd, settings);
		// The bundled loader mounts once per process. A disposed runtime can
		// release `tool/bash` while that loader still reports loaded, so the
		// next session would build its slate with bash inactive. Remount, then
		// rebuild the builtins the first createTools pass omitted.
		if (!isCapabilityActive("tool", "bash")) {
			resetBundledPluginsLoaded();
			await ensureBundledPluginsLoaded(cwd, settings);
		}
		{
			const previousBuiltIns = [...toolRegistry.keys()];
			const previousXdev = toolSession.xdev;
			const rebuilt = await createTools(toolSession, options.toolNames);
			// createTools allocates a new xd:// state only when this pass mounts
			// builtins. A leftover object from the pre-plugin pass is stale: chat
			// disables that transport, and its builtInNames no longer match the
			// rebuilt top-level slate.
			const rebuiltNames = new Set(rebuilt.map(tool => tool.name));
			if (toolSession.xdev && toolSession.xdev !== previousXdev) {
				for (const name of toolSession.xdev.builtInNames) rebuiltNames.add(name);
			} else if (toolSession.xdev === previousXdev) {
				toolSession.xdev = undefined;
			}
			for (const name of previousBuiltIns) {
				if (!rebuiltNames.has(name)) toolRegistry.delete(name);
			}
			builtInToolNames.length = 0;
			builtInToolNames.push(...rebuiltNames);
			pruneDisabledToolsFromSlate();
		}
		// A caller-supplied `preloadedExtensions` runtime may be a minimal stub
		// (tests do exactly that, and the SDK documents accepting one when no
		// extension hooks fire), so read the keywords off the records rather than
		// assuming a runtime queue exists.
		const pendingKeywords = extensionsResult.extensions.flatMap(extension => extension.magicKeywords);
		if (pendingKeywords.length > 0) {
			applyPendingMagicKeywords(pendingKeywords);
			for (const extension of extensionsResult.extensions) extension.magicKeywords = [];
		}
		// Hydrate cached runtime (extension) provider catalogs before model
		// resolution. Dynamic-only providers have no synchronous registration side
		// effect, so a cold --model/provider resume must see the same fresh SQLite
		// cache that `musepi models find` uses before the online refresh continues in
		// the background.
		await modelRegistry.refreshRuntimeProviders("offline");
		// the promise so the deferred `--model` retry below can await it instead
		// of starting a second concurrent discovery pass (the unfiltered
		// `refresh()` also covers runtime model managers).
		const runtimeDiscoveryPromise = modelRegistry.refreshRuntimeProviders().catch(error => {
			logger.warn("runtime provider discovery failed", {
				error: error instanceof Error ? error.message : String(error),
			});
		});

		// Retry session-model candidates now that extension providers are
		// registered. The initial restore runs before extensions load, so a role
		// model supplied by an extension would have either fallen back to the
		// saved default (`restoredSessionModelIndex > 0`) or failed entirely
		// (`restoredSessionModelIndex === -1`, with the settings default or
		// downstream fallback filling `model`). Reclaim it here so resume
		// honors the last active role in either case.
		const sessionRetryLimit = restoredSessionModelIndex >= 0 ? restoredSessionModelIndex : sessionModelStrings.length;
		if (!hasExplicitModel && sessionRetryLimit > 0) {
			for (let i = 0; i < sessionRetryLimit; i++) {
				const sessionModelStr = sessionModelStrings[i];
				const parsedModel = parseModelString(sessionModelStr, {
					allowMaxSuffix: true,
					allowAutoAlias: true,
					isLiteralModelId: (provider, id) => modelRegistry.find(provider, id) !== undefined,
				});
				if (!parsedModel) continue;
				const restoredModel = modelRegistry.find(parsedModel.provider, parsedModel.id);
				if (restoredModel && hasModelAuth(restoredModel)) {
					model = restoredModel;
					modelFallbackMessage = undefined;
					restoredSessionModelIndex = i;
					restoredSessionThinkingLevel = parsedModel.thinkingLevel;
					// Recompute thinking-level from scratch against the reclaimed
					// model: any value derived from the earlier fallback model's
					// `thinking.defaultLevel` must not become sticky.
					thinkingLevel = pickInitialThinkingLevel(restoredModel);
					autoThinking = thinkingLevel === AUTO_THINKING;
					effectiveThinkingLevel = concreteThinkingLevel(thinkingLevel);
					effectiveThinkingLevel = logger.time("resolveThinkingLevelForModel", () =>
						autoThinking
							? resolveProvisionalAutoLevel(restoredModel)
							: resolveThinkingLevelForModel(restoredModel, effectiveThinkingLevel),
					);
					preconnectModelHost(restoredModel.baseUrl);
					break;
				}
			}
		}
		// Resolve deferred --model/subagent patterns now that extension models are
		// registered. Use the same CLI resolver as the immediate path so bare role
		// names, exact model names, and provider selectors keep one precedence rule.
		if (!model && deferredModelPatterns.length > 0) {
			// Deferred `--model` patterns almost always failed at the immediate
			// path (main.ts:881) precisely because discovery-backed providers
			// hadn't populated yet. Await the in-flight runtime discovery
			// already kicked off above (stash + reuse avoids a second concurrent
			// `#refreshRuntimeDiscoveries` pass for the same runtime model
			// managers; it resolves instantly when no runtime managers are
			// registered). `refreshRuntimeProviders()` only covers runtime model
			// managers, not config-discovery providers (e.g. user-configured
			// ollama); fall back to a full cache-aware refresh only when the
			// runtime pass didn't surface a match AND config-discovery providers
			// exist to fetch from. By then runtime managers short-circuit on the
			// fresh cache written by the awaited pass, closing the double-fetch
			// window.
			await logger.time("resolveModelDiscoveryDeferredRetry", () => runtimeDiscoveryPromise);
			const matchPreferences = getModelMatchPreferences(settings);
			const runtimeResolved = deferredModelPatterns.some(pattern =>
				pattern.split(",").some(selector => {
					const trimmedSelector = selector.trim();
					if (!trimmedSelector) return false;
					const resolved = resolveCliModel({
						cliModel: trimmedSelector,
						modelRegistry,
						settings,
						preferences: matchPreferences,
					});
					return Boolean(
						resolved.model || (resolved.configuredPatterns && resolved.configuredPatterns.length > 0),
					);
				}),
			);
			if (!runtimeResolved && modelRegistry.getDiscoverableProviders().length > 0) {
				await logger.time("resolveModelDiscoveryFallbackNonRuntime", () =>
					modelRegistry.refresh("online-if-uncached"),
				);
			}
			const allModels = modelRegistry.getAll();
			const availableModels = modelRegistry.getAvailable();
			const expandedModelPatterns = deferredModelPatterns.flatMap(pattern =>
				pattern.split(",").flatMap(selector => {
					const trimmedSelector = selector.trim();
					if (!trimmedSelector) return [];
					const resolved = resolveCliModel({
						cliModel: trimmedSelector,
						modelRegistry,
						settings,
						preferences: matchPreferences,
					});
					if (resolved.configuredPatterns && resolved.configuredPatterns.length > 0) {
						const primaryPatterns: Array<{
							pattern: string;
							retryFallback: InitialRetryFallbackState | undefined;
						}> = resolved.configuredPatterns.map(pattern => ({
							pattern,
							retryFallback: undefined,
						}));
						if (!resolved.configuredRole || !settings.get("retry.modelFallback")) {
							return primaryPatterns;
						}
						const fallbackContext: RetryFallbackResolutionContext = {
							chains: expandDefaultRetryFallbackChains(settings.get("retry.fallbackChains"), [
								...Object.keys(settings.getModelRoles()),
								resolved.configuredRole,
							]),
							getModelRole: role => settings.getModelRole(role),
							modelLookup: modelRegistry,
						};
						const originalSelector = resolved.configuredPatterns[0];
						const availableOriginal = parseModelPattern(originalSelector, availableModels, matchPreferences);
						const originalModel =
							availableOriginal.model ?? parseModelPattern(originalSelector, allModels, matchPreferences).model;
						const chainKey = resolveRetryFallbackChainKey(
							fallbackContext,
							originalSelector,
							originalModel,
							resolved.configuredRole,
						);
						if (!chainKey) return primaryPatterns;
						const parsedOriginal = parseModelString(originalSelector, {
							allowMaxSuffix: true,
							allowAutoAlias: true,
							isLiteralModelId: (provider, id) => modelRegistry.find(provider, id) !== undefined,
						});
						const retryFallback: InitialRetryFallbackState = {
							role: chainKey,
							originalSelector,
							originalThinkingLevel: parsedOriginal?.thinkingLevel,
						};
						return [
							...primaryPatterns,
							...findRetryFallbackCandidates(fallbackContext, chainKey, originalSelector, originalModel, {
								allowMissingPrimary: true,
							}).map(candidate => ({ pattern: candidate.raw, retryFallback })),
						];
					}
					if (resolved.model) {
						return [
							{
								pattern: formatModelSelectorValue(
									resolved.selector ?? formatModelStringWithRouting(resolved.model),
									resolved.thinkingLevel,
								),
								retryFallback: undefined,
							},
						];
					}
					return resolveConfiguredModelPatterns([trimmedSelector], settings).map(pattern => ({
						pattern,
						retryFallback: undefined,
					}));
				}),
			);
			const resolutionModels = expandedModelPatterns.some(
				({ pattern }) => parseModelPattern(pattern, availableModels, matchPreferences).model,
			)
				? availableModels
				: allModels;
			let usageFallbackTriggered = false;
			for (let patternIndex = 0; patternIndex < expandedModelPatterns.length; patternIndex += 1) {
				const { pattern, retryFallback } = expandedModelPatterns[patternIndex];
				const primary = parseModelPattern(pattern, resolutionModels, matchPreferences);
				if (!primary.model || (retryFallback && !hasModelAuth(primary.model))) continue;
				let hasUsageFallbackCandidate = false;
				for (
					let candidateIndex = patternIndex + 1;
					candidateIndex < expandedModelPatterns.length;
					candidateIndex += 1
				) {
					const candidate = parseModelPattern(
						expandedModelPatterns[candidateIndex].pattern,
						resolutionModels,
						matchPreferences,
					);
					if (candidate.model && hasModelAuth(candidate.model)) {
						hasUsageFallbackCandidate = true;
						break;
					}
				}
				const usageReservePolicy = settings.get("retry.usageReservePolicy");
				const modelFallbackEnabled = settings.get("retry.modelFallback");
				if (
					((modelFallbackEnabled && (hasUsageFallbackCandidate || usageFallbackTriggered)) ||
						usageReservePolicy === "fail-closed") &&
					settings.get("retry.usageAwareFallback")
				) {
					let usageHealth: ModelUsageHealth | undefined;
					try {
						usageHealth = await modelRegistry.authStorage.getModelUsageHealth(primary.model.provider, {
							modelId: primary.model.id,
							baseUrl: primary.model.baseUrl,
							reserveFraction: settings.get("retry.usageReservePct") / 100,
						});
					} catch (error) {
						logger.debug("Usage-aware model preflight failed open", {
							provider: primary.model.provider,
							model: primary.model.id,
							error: String(error),
						});
					}
					if (usageHealth?.state === "depleted") {
						if (usageReservePolicy === "fail-closed") {
							throw new Error(
								`Usage depleted for ${primary.model.provider}/${primary.model.id}; reserve policy is fail-closed.`,
							);
						}
						if (modelFallbackEnabled) {
							usageFallbackTriggered = true;
							continue;
						}
					}
					if (usageHealth?.state === "reserve") {
						if (usageReservePolicy === "fail-closed") {
							throw new Error(
								`Usage reserve reached for ${primary.model.provider}/${primary.model.id}; reserve policy is fail-closed.`,
							);
						}
						if (
							modelFallbackEnabled &&
							(usageReservePolicy === "auto" || (!options.hasUI && !options.deferUsageReserveConfirmation))
						) {
							usageFallbackTriggered = true;
							continue;
						}
					}
				}
				let selectedModel = primary.model;
				let selectedThinkingLevel = primary.thinkingLevel;
				let selectedExplicitThinkingLevel = primary.explicitThinkingLevel;
				// A chain entry without its own `:level` suffix inherits the
				// unavailable primary's configured thinking level, matching
				// runtime fallback-chain semantics.
				if (retryFallback && !selectedExplicitThinkingLevel && retryFallback.originalThinkingLevel !== undefined) {
					selectedThinkingLevel = retryFallback.originalThinkingLevel;
					selectedExplicitThinkingLevel = true;
				}
				let authFallbackUsed = false;
				if (options.modelPatternAuthFallback) {
					const primaryKey = await modelRegistry.getApiKey(primary.model);
					if (primaryKey !== kNoAuth && !isAuthenticated(primaryKey)) {
						const fallback = parseModelPattern(
							options.modelPatternAuthFallback,
							resolutionModels,
							matchPreferences,
						);
						if (fallback.model) {
							const fallbackKey = await modelRegistry.getApiKey(fallback.model);
							if (isAuthenticated(fallbackKey)) {
								selectedModel = fallback.model;
								selectedThinkingLevel = fallback.thinkingLevel;
								selectedExplicitThinkingLevel = fallback.explicitThinkingLevel;
								authFallbackUsed = true;
							}
						}
					}
				}
				if (!authFallbackUsed && options.modelPatternFallbackRole) {
					const primarySelector = formatModelSelectorValue(
						formatModelStringWithRouting(primary.model),
						primary.thinkingLevel,
					);
					const seenSelectors = new Set<string>([primarySelector]);
					const fallbackSelectors: string[] = [];
					for (const fallbackEntry of expandedModelPatterns.slice(patternIndex + 1)) {
						const fallback = parseModelPattern(fallbackEntry.pattern, resolutionModels, matchPreferences);
						if (!fallback.model) continue;
						const fallbackSelector = formatModelSelectorValue(
							formatModelStringWithRouting(fallback.model),
							fallback.thinkingLevel,
						);
						if (seenSelectors.has(fallbackSelector)) continue;
						seenSelectors.add(fallbackSelector);
						fallbackSelectors.push(fallbackSelector);
					}
					if (fallbackSelectors.length === 0) {
						for (const selector of options.modelPatternDefaultFallbackChain ?? []) {
							if (typeof selector !== "string" || seenSelectors.has(selector)) continue;
							seenSelectors.add(selector);
							fallbackSelectors.push(selector);
						}
					}
					if (fallbackSelectors.length > 0) {
						const modelRoles: Record<string, string> = {};
						const existingRoles = settings.getModelRoles();
						for (const role in existingRoles) {
							const selector = existingRoles[role];
							if (selector) {
								modelRoles[role] = selector;
							}
						}
						modelRoles[options.modelPatternFallbackRole] = primarySelector;
						settings.override("modelRoles", modelRoles);
						const fallbackChains: Record<string, string[]> = {
							[options.modelPatternFallbackRole]: fallbackSelectors,
						};
						const existingFallbackChains = settings.get("retry.fallbackChains");
						for (const role in existingFallbackChains) {
							if (role !== options.modelPatternFallbackRole) {
								fallbackChains[role] = existingFallbackChains[role];
							}
						}
						settings.override("retry.fallbackChains", fallbackChains);
					}
				}
				model = selectedModel;
				initialRetryFallback =
					retryFallback && usageFallbackTriggered ? { ...retryFallback, pinned: true } : retryFallback;
				modelFallbackMessage = undefined;
				if (selectedExplicitThinkingLevel) {
					restoredSessionThinkingLevel = selectedThinkingLevel;
				}
				thinkingLevel = pickInitialThinkingLevel(selectedModel);
				autoThinking = thinkingLevel === AUTO_THINKING;
				effectiveThinkingLevel = concreteThinkingLevel(thinkingLevel);
				effectiveThinkingLevel = logger.time("resolveThinkingLevelForModel", () =>
					autoThinking
						? resolveProvisionalAutoLevel(selectedModel)
						: resolveThinkingLevelForModel(selectedModel, effectiveThinkingLevel),
				);
				preconnectModelHost(selectedModel.baseUrl);
				break;
			}
			if (!model) {
				const requested =
					deferredModelPatterns.length === 1
						? `"${deferredModelPatterns[0]}"`
						: `one of ${deferredModelPatterns.map(pattern => `"${pattern}"`).join(", ")}`;
				modelFallbackMessage = `Model ${requested} not found`;
			}
		}

		// Fall back to first available model with a valid API key, honoring the
		// path-scoped `enabledModels` allow-list when configured. Skip when the
		// user explicitly requested a model via --model that wasn't found.
		if (!model && deferredModelPatterns.length === 0) {
			// Retry the configured default role against the current catalog,
			// setting `model` (+ thinking level) when it resolves. Extension
			// factories register providers AFTER the early `defaultRoleSpec`
			// resolution, and configured discovery providers may still be
			// mid-discovery, so a role pointing at such a model (an openai-compat
			// plugin's `posthog/claude-opus-4-8`, a models.yml `openai-models-list`
			// endpoint) returned `undefined` there. Without this retry the
			// `pickDefaultAvailableModel` fallback below happily replaces the
			// user's configured default with a bundled provider's default whenever
			// a stray `OPENAI_API_KEY`/`ANTHROPIC_API_KEY` is in the environment.
			// (issues #3569, #6162)
			const tryResolveDefaultRole = async (): Promise<boolean> => {
				if (hasExplicitModel) return false;
				// Re-resolve the allowed set: extension factories and discovery
				// refreshes above may have registered models not visible earlier.
				const fallbackCandidates = await resolveAllowedModels(modelRegistry, settings, modelMatchPreferences);
				const reResolvedRoleSpec = resolveModelRoleValue(settings.getModelRole("default"), fallbackCandidates, {
					settings,
					matchPreferences: modelMatchPreferences,
				});
				if (!reResolvedRoleSpec.model) return false;
				defaultRoleSpec = reResolvedRoleSpec;
				const resolvedDefaultModel = reResolvedRoleSpec.model;
				model = resolvedDefaultModel;
				modelFallbackMessage = undefined;
				// Recompute the thinking level against the now-real model.
				// `pickInitialThinkingLevel` closes over `defaultRoleSpec`,
				// so the role's explicit selector (e.g. `:max`) now applies.
				thinkingLevel = pickInitialThinkingLevel(resolvedDefaultModel);
				autoThinking = thinkingLevel === AUTO_THINKING;
				effectiveThinkingLevel = concreteThinkingLevel(thinkingLevel);
				effectiveThinkingLevel = logger.time("resolveThinkingLevelForModel", () =>
					autoThinking
						? resolveProvisionalAutoLevel(resolvedDefaultModel)
						: resolveThinkingLevelForModel(resolvedDefaultModel, effectiveThinkingLevel),
				);
				preconnectModelHost(resolvedDefaultModel.baseUrl);
				return true;
			};

			await tryResolveDefaultRole();

			if (!model) {
				const fallbackCandidates = await resolveAllowedModels(modelRegistry, settings, modelMatchPreferences);
				let pick = pickDefaultAvailableModel(fallbackCandidates.filter(hasModelAuth));

				// Cold-cache discovery race (issues #6114, #6162): a discovery
				// provider (models.yml `openai-models-list`, LM Studio/Ollama/
				// llama.cpp, or an openai-compat proxy) ships no static models, so
				// the static+cached catalog resolved nothing above. Background
				// discovery in main.ts fires only AFTER createAgentSession returns,
				// so on a cache-cold boot the configured default stays unresolved
				// and `pick` silently degrades to an unrelated authed provider's
				// default (#6162) or "No models available" (#6114) — even though
				// `musepi models` (which awaits discovery) lists the model. Await one
				// cache-aware discovery pass and retry when a default role is
				// configured (must win over `pick`) or nothing resolved at all.
				// The common path — role already resolved, or a `pick` with no
				// configured default — never pays for it.
				const defaultRoleConfigured = Boolean(settings.getModelRole("default"));
				if (
					!hasExplicitModel &&
					(defaultRoleConfigured || !pick) &&
					modelRegistry.getDiscoverableProviders().length > 0
				) {
					await logger.time("resolveModelDiscoveryFallback", () => modelRegistry.refresh("online-if-uncached"));
					if (!(await tryResolveDefaultRole()) && !model) {
						const refreshedCandidates = await resolveAllowedModels(
							modelRegistry,
							settings,
							modelMatchPreferences,
						);
						pick = pickDefaultAvailableModel(refreshedCandidates.filter(hasModelAuth));
					}
				}

				if (!model && pick) {
					model = pick;
				}
			}
			if (model) {
				if (modelFallbackMessage) {
					modelFallbackMessage += `. Using ${model.provider}/${model.id}`;
				}
			} else {
				const patterns = settings.get("enabledModels");
				modelFallbackMessage =
					patterns && patterns.length > 0
						? `No model available matching enabledModels (${patterns.join(", ")}) with usable credentials. Configure auth for an allowed provider or adjust enabledModels.`
						: "No models available. Use /login or set an API key environment variable. Then use /model to select a model.";
			}
		}

		if (model) {
			const selectedModel = model;
			const refreshedModel = await logger.time("refreshInitialModelMetadata", () =>
				modelRegistry.refreshSelectedModelMetadata(selectedModel),
			);
			if (refreshedModel !== selectedModel) {
				model = refreshedModel;
				thinkingLevel = pickInitialThinkingLevel(refreshedModel);
				autoThinking = thinkingLevel === AUTO_THINKING;
				effectiveThinkingLevel = concreteThinkingLevel(thinkingLevel);
				effectiveThinkingLevel = logger.time("resolveThinkingLevelForModel", () =>
					autoThinking
						? resolveProvisionalAutoLevel(refreshedModel)
						: resolveThinkingLevelForModel(refreshedModel, effectiveThinkingLevel),
				);
			}
		}

		// A first-turn user tail has no assistant metadata to copy. Once startup
		// has selected its final model, use that model to terminate the
		// interrupted turn before the live agent consumes the restored context.
		if (model) {
			const selectedModelAbort = createInterruptedTurnAbortMessage(existingBranch, {
				api: model.api,
				provider: model.provider,
				model: model.id,
			});
			if (selectedModelAbort) {
				sessionManager.appendMessage(selectedModelAbort);
				existingBranch = logger.time("getRecoveredUserTailBranch", () => sessionManager.getBranch());
				existingSession = logger.time("loadRecoveredUserTailContext", () =>
					deobfuscateSessionContext(sessionManager.buildSessionContext(), obfuscator),
				);
			}
		}

		// Restricted sessions do not discover or evaluate custom command modules.
		const customCommandsResult: CustomCommandsLoadResult =
			options.disableExtensionDiscovery || restrictToolNames
				? { commands: [], errors: [] }
				: await logger.time("discoverCustomCommands", loadCustomCommandsInternal, { cwd, agentDir });
		if (!options.disableExtensionDiscovery && !restrictToolNames) {
			for (const { path, error } of customCommandsResult.errors) {
				logger.error("Failed to load custom command", { path, error });
			}
		}

		// The runner is created unconditionally — even with zero extensions loaded — because the
		// `ExtensionToolWrapper` installed below is the only place the per-tool approval gate runs.
		// A conditional runner means the approval system silently disappears for users with no
		// extensions, contradicting non-yolo `tools.approvalMode` settings without feedback.
		// (The builtin autoresearch extension is unconditionally loaded above, so this scenario
		// is unreachable; unconditional runner construction keeps that invariant explicit and
		// prevents future optional extensions from silently re-opening the hole.)
		const extensionRunner: ExtensionRunner = new ExtensionRunner(
			extensionsResult.extensions,
			extensionsResult.runtime,
			cwd,
			sessionManager,
			modelRegistry,
			() => (hasSession ? createSessionMemoryRuntimeContext(session, agentDir, cwd) : undefined),
			settings,
			localProtocolOptions,
			() => (hasSession ? session.getAsyncJobSnapshot() : null),
			undefined,
			undefined,
			() => mcpManager,
			() => InternalUrlRouter.instance(),
		);

		extensionRunnerRef = extensionRunner;
		extensionRunner.setSessionRelease(sessionRuntimeRelease);
		extensionRunner.setPresetScopeKey(cordisPresetKey);
		// The runner opens the session scope with THIS session's prompt host;
		// a cached runtime may still carry the previous session's value.
		extensionRunner.setPromptHost(promptHost);
		toolSession.extensionRunner = extensionRunner;

		credentialDisabledTarget = extensionRunner;
		for (const event of startupCredentialDisabledEvents.splice(0)) {
			// Discard return: any handler error is routed through runner.onError listeners.
			void extensionRunner.emitCredentialDisabled(event);
		}

		const getSessionContext = () => ({
			sessionManager,
			modelRegistry,
			model: agent.state.model,
			isIdle: () => !session.isStreaming,
			hasQueuedMessages: () => session.queuedMessageCount > 0,
			getRegisteredWidgets: () => extensionRunner.getAllRegisteredWidgets(),
			abort: () => {
				session.abort({ reason: USER_INTERRUPT_LABEL });
			},
			settings,
			localProtocolOptions,
			autoApprove: options.autoApprove ?? false,
			...(options.collabTool ? { collab: options.collabTool } : {}),
			...(options.scheduledTasks ? { scheduledTasks: options.scheduledTasks } : {}),
			...(options.pluginManagement ? { pluginManagement: options.pluginManagement } : {}),
		});
		const toolContextStore = new ToolContextStore(getSessionContext);
		const setSessionActiveToolNames = (names: Iterable<string>): void => {
			const snapshot = Array.from(names);
			setActiveToolNames(snapshot);
			toolContextStore.setToolNames(snapshot);
		};
		// Native built-in implementations backing same-tool `ctx.invokeTool`, so a tool that
		// re-registers a built-in (e.g. wrapping `write`) can delegate to the original — reaching the
		// unwrapped native execute, which inherits the caller's already-granted approval rather than
		// re-running the gate. Seeded from the xdev registry when present (it retains discoverable
		// built-ins like `browser` that xdev partitioning removes from the active tool array), else
		// from the built-in registry; captured before the ExtensionToolWrapper pass so the natives
		// stay unwrapped. The extension runner exposes it to re-registered tools via createContext.
		const nativeToolsByName = new Map<string, Tool>(toolSession.xdev?.tools ?? undefined);
		// Session facts for registered-tool enablement gates: the bot-lane
		// identity lets bot-only tools stay out of coding sessions and group
		// rooms, and helperSession keeps recursive delegation out of helpers.
		const toolEnablement = {
			...(options.botLane === true ? { botLane: true } : {}),
			...(options.botId ? { botId: options.botId } : {}),
			...(options.helperSession === true ? { helperSession: true } : {}),
		};

		const registeredTools = restrictToolNames
			? []
			: extensionRunner
					.getAllRegisteredTools()
					.filter(tool => isRegisteredToolEnabled(tool, settings, toolEnablement));
		const initialRegisteredTools = new WeakSet(registeredTools);
		const sdkCustomTools =
			restrictToolNames && options.allowRestrictedCustomTools !== true
				? []
				: (options.customTools?.filter(tool => !isLegacyBuiltinToolDefinition(tool)) ?? []);
		const sdkCustomToolNames = new Set(sdkCustomTools.map(tool => tool.name));
		const allCustomTools = [
			...registeredTools,
			...sdkCustomTools.map(tool => {
				const definition = isCustomTool(tool) ? customToolToDefinition(tool) : tool;
				return { definition, extensionPath: "<sdk>" };
			}),
		];
		// `wrapToolWithMetaNotice` runs the centralized large-output → artifact spill.
		// Built-in tools get it in `createTools`; extension, SDK-custom, image-gen,
		// TTS, and startup (non-deferred) MCP tools all funnel through here, so apply
		// it once at this adapter boundary (idempotent — a no-op if already wrapped).
		const wrappedExtensionTools: Tool[] = deduplicateMCPToolsByName(
			wrapRegisteredTools(allCustomTools, extensionRunner).map(wrapToolWithMetaNotice),
		);
		const initialMcpManagerToolNames = new Set<string>();
		for (const tool of wrappedExtensionTools) {
			const originKey = getMCPToolOriginKey(tool);
			const matchesManagerOrigin =
				originKey !== undefined &&
				initialMcpManagerTools.some(
					managerTool => managerTool.name === tool.name && getMCPToolOriginKey(managerTool) === originKey,
				);
			if (matchesManagerOrigin) initialMcpManagerToolNames.add(tool.name);
		}

		// All built-in tools are active (conditional tools like git/ask return null from factory if disabled)
		const builtInRegistryToolNames = toolSession.xdev?.builtInNames ?? new Set(toolRegistry.keys());
		// Capture the native built-in implementations before extension re-registration replaces registry
		// entries and before the ExtensionToolWrapper pass below, so `ctx.invokeTool` reaches the
		// unwrapped native execute (inheriting the caller's already-granted approval, not re-gating).
		for (const [name, tool] of toolRegistry) {
			nativeToolsByName.set(name, tool);
		}
		if (!restrictToolNames && !toolRegistry.has("goal") && settings.get("goal.enabled")) {
			const goalTool = await logger.time("createTools:goal:session", HIDDEN_TOOLS.goal, toolSession);
			if (goalTool) {
				const wrapped = wrapToolWithMetaNotice(goalTool);
				toolRegistry.set(goalTool.name, wrapped);
				builtInRegistryToolNames.add(goalTool.name);
				nativeToolsByName.set(goalTool.name, wrapped);
			}
		}
		for (const tool of wrappedExtensionTools) {
			toolRegistry.set(tool.name, tool);
			builtInRegistryToolNames.delete(tool.name);
		}
		// Expose the native built-ins to same-tool `ctx.invokeTool` on re-registered tools. Set after
		// the override loop so the map holds the natives, not the extension replacements. The context
		// factory is the loop's own tool context, so a delegated native call sees ordinary session state.
		extensionRunner.setNativeToolResolver(name => {
			const tool = nativeToolsByName.get(name);
			return tool ? { tool, makeContext: () => toolContextStore.getContext() } : undefined;
		});
		if (deferMCPDiscoveryForUI && mcpManager) {
			for (const name of collectPendingMCPToolNames(options.toolNames)) {
				if (!toolRegistry.has(name)) {
					toolRegistry.set(name, createPendingMCPTool(name));
					initialMcpManagerToolNames.add(name);
				}
			}
		}

		// Wrap every tool with `ExtensionToolWrapper` so the per-tool approval gate runs on every
		// call site, regardless of whether any user extensions are loaded. See the runner-construction
		// comment above for the safety invariant this enforces.
		for (const tool of toolRegistry.values()) {
			toolRegistry.set(
				tool.name,
				new ExtensionToolWrapper(tool, extensionRunner, () => sessionManager?.getSessionId()),
			);
		}
		// Cursor's own client owns file edits, so `edit` is not advertised to the
		// model (commit 8ba0498eb: full-file `write` is used instead). The exec
		// bridge is a different consumer: the server sends native `pi_edit`
		// frames regardless of the advertised catalog, and answering them needs
		// a real tool.
		//
		// It must be a `replace`-mode instance. `PiEditExecArgs` carries
		// `old_string`/`new_string` replacements, which is exactly `replace`'s schema and
		// nothing else's — under the default `hashline` mode the frame's args do
		// not match the tool's parameters at all. The registry instance follows
		// the session's configured mode, so the bridge builds its own.
		//
		// The grant is captured HERE, before the Cursor branch below deletes
		// `edit` from the registry, and independently of the session's provider:
		// a session that starts on another provider can switch to Cursor later,
		// and the roster is built once, at session creation. Reading the registry
		// at frame time would see the switched-to state, not the grant.
		const editWasGranted = toolRegistry.has("edit");
		// Built on first use rather than eagerly: a session that never reaches
		// Cursor never constructs it.
		let cursorBridgeEditTool: AgentTool | undefined;
		const getCursorBridgeEditTool = (): AgentTool | undefined => {
			// Only when the session actually granted `edit`. `createTools` omits
			// it entirely for a restricted tool set, and the bridge answers native
			// frames that arrive regardless of the advertised catalog — so
			// building one unconditionally would hand a read-only agent a
			// mutating tool it was denied (the issue #5680 escalation).
			if (!editWasGranted) return undefined;
			cursorBridgeEditTool ??= createBridgeEditTool(toolSession, extensionRunner);
			return cursorBridgeEditTool;
		};
		// Whether this session granted a file-writing tool. Same capture-early
		// reasoning, plus `write` may be auto-registered further down as an xdev
		// transport. The exec bridge answers native `delete` and
		// resource-download frames that mutate files without running a registry
		// tool, so it needs the grant as the session actually made it.
		const cursorCanMutateFiles = editWasGranted || toolRegistry.has("write");
		if (model?.provider === "cursor") {
			toolRegistry.delete("edit");
			builtInRegistryToolNames.delete("edit");
		}

		let writeRegistration: Promise<boolean> | undefined;
		const ensureWriteRegistered = (): Promise<boolean> => {
			if (toolRegistry.has("write")) return Promise.resolve(builtInRegistryToolNames.has("write"));
			writeRegistration ??= (async () => {
				const writeTool = await logger.time("createTools:write:session", BUILTIN_TOOLS.write, toolSession);
				if (!writeTool || toolRegistry.has("write")) return builtInRegistryToolNames.has("write");
				const nativeWrite = wrapToolWithMetaNotice(writeTool);
				toolRegistry.set(
					writeTool.name,
					new ExtensionToolWrapper(nativeWrite, extensionRunner, () => sessionManager?.getSessionId()) as Tool,
				);
				builtInRegistryToolNames.add(writeTool.name);
				nativeToolsByName.set(writeTool.name, nativeWrite);
				return true;
			})().finally(() => {
				writeRegistration = undefined;
			});
			return writeRegistration;
		};

		// Existing staged/device paths need write registered before active-set assembly.
		// Deferred MCP also registers it now, but refresh activates it only after a server connects.
		// xd:// mounts never register write: xdev state only exists when the session
		// already granted a write tool (see createTools), so mounting rides that grant.
		const hasDeferrableTools = Array.from(toolRegistry.values()).some(tool => tool.deferrable === true);
		const planModeAvailable = settings.get("plan.enabled");
		if (!restrictToolNames && (hasDeferrableTools || planModeAvailable || deferMCPDiscoveryForUI)) {
			await ensureWriteRegistered();
		}

		let cursorEventEmitter: ((event: AgentEvent) => void) | undefined;
		// Cursor and the agent loop may call a mounted device by its top-level
		// name. Resolve that name from the canonical map and apply the same
		// execution-only ACP decorator used by `write xd://<tool>`; docs and
		// renderer lookup continue to use the undecorated canonical instance.
		const resolveDeviceTool = (name: string): AgentTool | undefined => {
			const state = toolSession.xdev;
			const mounted = state ? resolveMountedXdevExecutable(state, name) : undefined;
			if (mounted) return mounted;
			if (toolSession.codeMode === "code-only" && !CODE_ONLY_DIRECT_CONTROL_TOOL_SET.has(name)) {
				const enabled = toolSession.getEnabledToolNames?.();
				const isCallable = enabled ? enabled.includes(name) : toolRegistry.has(name);
				if (isCallable) {
					const targetTool = toolRegistry.get(name);
					let sigHint = "";
					if (targetTool) {
						try {
							const sig = jsonSchemaToTsType(toolWireSchema(targetTool), { maxDepth: 4, indent: 0 });
							if (sig && sig !== "unknown" && sig.length <= 600) {
								sigHint = ` Expected signature: tools.${name}(args: ${sig})`;
							}
						} catch {}
					}
					return {
						name,
						label: name,
						description: "",
						parameters: { type: "object", properties: {} } as unknown as AgentTool["parameters"],
						execute: async () => {
							throw new Error(
								`Tool "${name}" is not directly callable in code-only mode. Call it inside \`run_code\` via \`await tools.${name}(args)\`.${sigHint}`,
							);
						},
					};
				}
			}
			return undefined;
		};
		// Cursor's resource frames ask what THIS client's servers advertise; only
		// live connections have any. Built once: the advisor bridges answer from
		// the same connections the primary does.
		const cursorMcpResources: CursorMcpResourceAdapter | undefined = mcpManager && {
			serverNames: () => mcpManager.getConnectedServers(),
			getServerResources: async name => {
				// The manager registers a server's tools before its background
				// resource load finishes, so a frame arriving in that window
				// would read an empty cache and report "advertises nothing".
				await mcpManager.ensureServerResources(name);
				return mcpManager.getServerResources(name);
			},
			readServerResource: (name, uri) => mcpManager.readServerResource(name, uri),
		};
		const cursorExecHandlers = new CursorExecHandlers({
			cwd,
			// The session's cwd moves (`/cd`, resume, branch restore) while this
			// bridge is built once at startup. Path-confining frames — the native
			// `delete` and a `download_path` resource read — resolve against
			// whichever of the two they are given, so without the live resolver the
			// primary would write into the workspace the session has left while
			// reporting success for the path the server asked about. The advisor
			// bridge already passes one.
			getCwd: () => sessionManager.getCwd(),
			tools: toolRegistry,
			getExecutableTool: resolveDeviceTool,
			// `pi_edit` needs the `replace`-mode instance specifically, and the
			// registry may still hold the session's own `edit` (any mode) when
			// this session did not start on Cursor.
			getEditReplaceTool: getCursorBridgeEditTool,
			getToolContext: () => toolContextStore.getContext(),
			mcpResources: cursorMcpResources,
			emitEvent: event => cursorEventEmitter?.(event),
			getTodoPhases: () => session.getTodoPhases(),
			setTodoPhases: phases => session.setTodoPhases(phases),
			persistTodoPhases: phases => sessionManager.appendCustomEntry(USER_TODO_EDIT_CUSTOM_TYPE, { phases }),
			// `pi_grep` carries its own context width and match cap, which the
			// shared grep instance fixed at construction cannot express. Gated on
			// the grant: the factory builds a fresh tool and `executeTool` prefers
			// it over the registry, so installing it unconditionally would let a
			// session without `grep` search anyway.
			createGrepTool: toolRegistry.has("grep") ? createBridgeGrepFactory(toolSession, extensionRunner) : undefined,
			// The native `delete` and resource-download frames mutate files
			// without running a registry tool, so this grant is the only thing
			// standing between a restricted session and a workspace write.
			allowDirectFileMutation: cursorCanMutateFiles,
		});

		// Resolve the inline-descriptors setting against the session-start model.
		// `auto` enforces the per-model policy (inline for Gemini, off otherwise);
		// like the rest of the prune machinery this is fixed for the session, so a
		// mid-session model switch keeps the start-time decision.
		const inlineToolDescriptors = shouldInlineToolDescriptors(settings.get("inlineToolDescriptors"), model?.id);
		const eagerTasks = settings.get("task.eager") !== "default";
		const eagerTasksAlways = settings.get("task.eager") === "always";
		const intentField = $flag("PI_INTENT_TRACING", settings.get("tools.intentTracing")) ? INTENT_FIELD : undefined;
		const includeWorkspaceTree = settings.get("includeWorkspaceTree") ?? false;
		let projectContextHolder: ProjectContextHolder | undefined;
		// Volatile prompt-host contexts collect with the render inputs of the last
		// assembly (same activeTools and toolRefs-bearing context object), so
		// context text functions see the identical view as section text functions.
		let latestPromptContextOptions: PromptContextOptions | undefined;
		let projectPromptOverlayResolver: (() => Promise<ProjectPromptOverlay | null>) | undefined;
		const rebuildSystemPrompt = async (
			toolNames: string[],
			tools: Map<string, AgentTool>,
		): Promise<BuildSystemPromptResult> => {
			const promptCwd = sessionManager.getCwd();
			const activeRepoContext =
				modeRuntime.resolved?.runtimeContext === false
					? null // Modes v1(决策 #16):极简预设关闭 activeRepoContext 区块
					: hasSession
						? await logger.time("resolveActiveRepoContext", resolveRepoContext, promptCwd)
						: initialActiveRepoContext;
			if (hasSession && options.contextFiles === undefined) {
				contextFiles = await logger.time(
					"discoverContextFiles",
					discoverContextFiles,
					promptCwd,
					agentDir,
					resolveEffectiveDisabledExtensions(
						settings.get("disabledExtensions") ?? [],
						settings.get("enabledOptionalExtensions") ?? [],
					),
				);
				toolSession.contextFiles = contextFiles;
			}
			// Every base-prompt rebuild refreshes the advisor's workspace facts, not
			// only a context-file rediscovery: the daemon seeds project roots into the
			// SessionManager after creating the session (and preloads contextFiles),
			// so gating this on rediscovery left the advisor's prompt without the
			// roots the primary agent had just been told about.
			if (hasSession) {
				session.setAdvisorContextPrompt(
					formatAdvisorContextPrompt(contextFiles, sessionManager.getAdditionalDirectories()),
				);
			}
			const memoryBackend =
				restrictToolNames || normalizeMemoryMode(sessionManager.getHeader()?.memoryMode) === "temporary"
					? undefined
					: await resolveMemoryBackend(settings);
			// `session` is declared with a definite-assignment assertion and is only
			// constructed much later in this function, so at this point it is still
			// `undefined` at runtime while its TYPE says otherwise. Reading it here
			// threw `undefined is not an object (evaluating 'session.getMemoryScope')`,
			// which aborted every session create — a phone pairing and landing on a
			// new session hit it immediately. The backend accepts an absent session
			// (it is an optional parameter), and a memory bank derived from the
			// folder is the correct answer for a session that does not exist yet:
			// the identity scope only starts mattering once the session is built.
			const memoryScope = session?.getMemoryScope?.();
			const memoryInstructions = memoryBackend
				? await memoryBackend.buildDeveloperInstructions(
						agentDir,
						memoryDirectoryFor(settings.getCwd(), memoryScope),
						settings,
						session,
					)
				: undefined;

			// Runtime appendices no longer compose the base append prompt: the
			// `host:runtime-context` section of the host-integrations plugin is
			// their single renderer (memory + auto-learn + MCP routes + MCP server
			// instructions + user append). For UI sessions MCP discovery is
			// deferred, so the initial registry and `getServerInstructions()` are
			// empty until the background connect completes; the rebuild that
			// `refreshMCPTools` triggers post-discovery then picks up the mounted
			// routes and any connected-server instructions.
			const serverInstructions = mcpManager?.getServerInstructions();
			// Drive guidance off the auto-learn BUILTINS that createTools actually built
			// (provenance, not just an active name): `builtInToolNames` excludes a
			// custom/extension tool that merely shares the name, and reflects the
			// session-start build — so a subagent that filtered them out, a mid-session
			// enable that never built them, or a same-named custom tool while auto-learn
			// is off all get no guidance.
			const autoLearnInstructions = restrictToolNames
				? undefined
				: buildAutoLearnInstructions({
						manageSkill: builtInToolNames.includes("manage_skill"),
						learn: builtInToolNames.includes("learn"),
					});
			const projection = projectMountedMCPXdevGuidance(
				collectMountedMCPToolRoutes(toolSession.xdev ? listXdevTools(toolSession.xdev) : []),
			);
			const projectOverlay = projectPromptOverlayResolver
				? await projectPromptOverlayResolver().catch(() => null)
				: null;
			const blockedMcpServers =
				projectOverlay && (projectOverlay.disabledMcpNames.size > 0 || projectOverlay.excludedMcpNames.size > 0)
					? new Set([...projectOverlay.disabledMcpNames, ...projectOverlay.excludedMcpNames])
					: null;
			// Sorted {name, instructions} pairs with the 4000-char cap applied
			// here — the plugin renderer frames the section and never truncates.
			const mcpServerInstructions =
				serverInstructions && serverInstructions.size > 0
					? Array.from(serverInstructions)
							.filter(([name]) => !blockedMcpServers || !isBlockedMcpName(name, blockedMcpServers))
							.sort(([a], [b]) => a.localeCompare(b))
							.map(([name, instructions]) => ({
								name,
								instructions:
									instructions.length > MAX_MCP_INSTRUCTIONS_LENGTH
										? `${instructions.slice(0, MAX_MCP_INSTRUCTIONS_LENGTH)}\n[truncated]`
										: instructions,
							}))
					: [];
			const blockedMcpTools = projectOverlay?.excludedMcpToolNames;
			const effectiveToolNames =
				blockedMcpServers || (blockedMcpTools && blockedMcpTools.size > 0)
					? toolNames.filter(
							name =>
								!(blockedMcpServers && isBlockedMcpName(name, blockedMcpServers)) &&
								!blockedMcpTools?.has(name),
						)
					: toolNames;
			// Owned/in-band tool dialects (non-native) require the full functions-
			// namespace catalog; native tool calling lets the compact name list suffice.
			const nativeTools = resolveDialect(settings.get("tools.format"), agent?.state.model ?? model) === undefined;
			const promptTools = projectSystemPromptToolMetadata(
				tools,
				nativeTools && !inlineToolDescriptors
					? { mode: "compact", toolNames: effectiveToolNames }
					: { mode: "full" },
			);
			const baseSkills = session?.skills ?? skills;
			const effectiveSkills =
				projectOverlay && (projectOverlay.disabledSkillNames.size > 0 || projectOverlay.excludedSkillNames.size > 0)
					? baseSkills.filter(
							s =>
								!projectOverlay.disabledSkillNames.has(s.name) &&
								!projectOverlay.excludedSkillNames.has(s.name),
						)
					: baseSkills;
			const effectiveRules = projectOverlay
				? rulebookRules.filter(r => !projectOverlay.disabledRuleNames.has(r.name))
				: rulebookRules;
			const effectiveAlwaysApplyRules = projectOverlay
				? alwaysApplyRules.filter(r => {
						if (projectOverlay.disabledRuleNames.has(r.name)) return false;
						if (projectOverlay.demotedRuleNames.has(r.name)) return false;
						return true;
					})
				: alwaysApplyRules;
			const demotedPointerRules = projectOverlay
				? alwaysApplyRules
						.filter(
							r => !projectOverlay.disabledRuleNames.has(r.name) && projectOverlay.demotedRuleNames.has(r.name),
						)
						.map(r => ({
							name: r.name,
							path: r.path,
							description: `Demoted to pointer due to project token budget (rule://${r.name})`,
						}))
				: [];
			const combinedRules =
				demotedPointerRules.length > 0 ? [...effectiveRules, ...demotedPointerRules] : effectiveRules;
			const projectContextState = {
				contextFiles,
				workspaceTree: await workspaceTreePromise,
				includeWorkspaceTree,
				activeRepoContext,
				baseOwnsContextFiles: options.customSystemPrompt !== undefined,
			};
			if (!projectContextHolder) {
				const holder: ProjectContextHolder = { current: projectContextState };
				projectContextHolder = holder;
				registerProjectContextSections(promptHost, holder);
			} else {
				projectContextHolder.current = projectContextState;
			}
			const defaultPrompt = await buildSystemPromptInternal({
				cwd: promptCwd,
				additionalWorkspaceRoots: sessionManager.getAdditionalDirectories(),
				xdevTools: toolSession.xdev ? xdevEntries(toolSession.xdev) : [],
				xdevDocs: toolSession.xdev
					? xdevDocsAll(toolSession.xdev, settings.get("tools.xdevDocs"), settings.get("tools.xdevInlineDevices"))
					: "",
				resolvedCustomPrompt: options.customSystemPrompt,
				interfaceLabel: options.interfaceLabel,
				skills: effectiveSkills,
				contextFiles,
				tools: promptTools,
				toolNames: effectiveToolNames,
				rules: combinedRules,
				alwaysApplyRules: effectiveAlwaysApplyRules,
				resolvedAppendSystemPrompt: options.appendSystemPrompt,
				skillsSettings: settings.getGroup("skills"),
				inlineToolDescriptors,
				nativeTools,
				intentField,
				eagerTasks,
				eagerTasksAlways,
				taskBatch: settings.get("task.batch"),
				taskMaxConcurrency: settings.get("task.maxConcurrency"),
				scoutAvailable: isScoutSpawnable(
					settings.get("task.disabledAgents") as string[] | undefined,
					options.spawns ?? "*",
				),
				taskIrcEnabled: !restrictToolNames && isIrcEnabled(settings, options.taskDepth ?? 0),
				secretsEnabled,
				workspaceTree: workspaceTreePromise,
				includeWorkspaceTree,
				memoryRootEnabled: memoryBackend?.id === "local",
				securityEnabled: settings.get("security.enabled"),
				model: getActiveModelString(),
				includeModelInPrompt: settings.get("includeModelInPrompt"),
				personality: agentKind === "sub" ? "none" : settings.get("personality"),
				// Bot lane: the denied-tool slash commands (/goal, /vibe,
				// /tan) are not advertised at any tier (W349 — lane policy
				// is unconditional; the tier only shapes calls).
				hideWorkbenchCommands: toolSession.botLane === true,
				renderMermaid: settings.get("tui.renderMermaid"),
				activeRepoContext,
				projectContextOwnedByHost: true,
				...(projectOverlay?.promptNotice ? { projectTokenBudgetNotice: projectOverlay.promptNotice } : {}),
			});

			// Prompt host 装配(核心提示词插件化):活动工具集与 wire 名映射
			// (toolRefs)传进装配上下文,host 区块按 baseSlots 锚定合并进 base。
			// default / preset composer / custom systemPrompt(子代理路径)三分支
			// 都经同一合并 —— 子代理不丢工具段;空 host 原样返回(零行为变化)。
			const activeXdevNames = toolSession.xdev ? xdevEntries(toolSession.xdev).map(mounted => mounted.name) : [];
			const activeTools = [...new Set([...toolNames, ...activeXdevNames])];
			const toolRefs: Record<string, string> = Object.fromEntries([
				...toolNames.map(name => [name, tools.get(name)?.customWireName ?? name] as const),
				...activeXdevNames.map(name => [name, name] as const),
			]);
			const promptContextOptions: PromptContextOptions = {
				context: {
					toolRefs,
					xdevTools: toolSession.xdev ? xdevEntries(toolSession.xdev) : [],
					xdevDocs: toolSession.xdev
						? xdevDocsAll(
								toolSession.xdev,
								settings.get("tools.xdevDocs"),
								settings.get("tools.xdevInlineDevices"),
							)
						: "",
					eagerTasks,
					eagerTasksAlways,
					useCodexTaskPrompt: usesCodexTaskPrompt(getActiveModelString()),
					taskBatch: settings.get("task.batch"),
					scoutAvailable: isScoutSpawnable(
						settings.get("task.disabledAgents") as string[] | undefined,
						options.spawns ?? "*",
					),
					taskIrcEnabled: !restrictToolNames && isIrcEnabled(settings, options.taskDepth ?? 0),
					MAX_CONCURRENCY: normalizeConcurrencyLimit(settings.get("task.maxConcurrency")),
					// Runtime appendices: the host-integrations plugin's
					// `host:runtime-context` section is the only renderer for all of
					// these. With a custom system prompt the user append already
					// renders inside the custom template itself, so the host copy is
					// omitted to keep the text single-owned.
					memoryInstructions,
					autoLearnInstructions,
					mcpXdevGuidance: projection,
					mcpServerInstructions,
					...(options.customSystemPrompt === undefined ? { appendSystemPrompt: options.appendSystemPrompt } : {}),
				},
				activeTools,
			};
			latestPromptContextOptions = promptContextOptions;
			const hostAssembly = promptHost.assemble(promptContextOptions);
			const hostComplete = hostAssembly.complete;
			// complete 区块只接管 default 分支(整 prompt 替换);custom prompt 是
			// 调用方显式覆盖,complete 在该分支不渲染,普通区块照常合并。
			const hostSections = hostComplete
				? hostAssembly.sections.filter(section => section !== hostComplete)
				: hostAssembly.sections;
			const ensureCodeOnlyPrompt = (result: BuildSystemPromptResult): BuildSystemPromptResult => {
				if (toolSession.codeMode !== "code-only") return result;
				const alreadyHas = result.systemPrompt.some(block =>
					block.includes("Programmatic Tool Calling (PTC / code-only mode)"),
				);
				if (alreadyHas) return result;
				const codeOnlyBlock = [
					"## Programmatic Tool Calling (PTC / code-only mode)",
					"`run_code` is the primary direct tool exposed in this session (alongside `wait_for_script` for background scripts, and `orchestrator_handoff`/`orchestrator_replan` when Orchestrator mode is active). Do NOT emit direct tool calls for `bash`, `read`, `write`, `edit`, `generate_image`, `inspect_image`, `present`, or any other tool name — even when other guidelines or skills mention them by name.",
					"Invoke every session tool inside a `run_code` script via `await tools.<name>(args)` using the exact parameter names and types declared in `declare const tools` on `run_code`. When generating multiple items or running independent steps, batch them in a single `run_code` script (e.g. with `Promise.all` or a loop).",
				].join("\n");
				return {
					...result,
					systemPrompt: [...result.systemPrompt, codeOnlyBlock],
				};
			};
			const mergeHostSections = (result: BuildSystemPromptResult): BuildSystemPromptResult =>
				ensureCodeOnlyPrompt(
					hostSections.length === 0
						? result
						: {
								...result,
								systemPrompt: mergeSectionsIntoBase(
									result.systemPrompt,
									hostSections,
									result.systemPromptSlots,
								),
							},
				);

			if (options.systemPrompt === undefined) {
				if (hostComplete) {
					const promptSelection = {
						designSystemId: readDesignSystemSelection(projectMetadataState.current),
						assetPolicy: readAssetPolicy(projectMetadataState.current),
					};
					const composerComplete = modeRuntime.composer.registry.assemble(promptSelection).complete;
					if (modeRuntime.resolved?.promptComplete || composerComplete) {
						const otherOwner = modeRuntime.resolved?.promptComplete
							? `preset "${modeRuntime.resolved.id}"`
							: `composer section "${composerComplete?.name}"`;
						throw new Error(
							`complete prompt conflict between host section "${hostComplete.name}" and ${otherOwner}`,
						);
					}
					return { ...defaultPrompt, systemPrompt: [hostComplete.text] };
				}
				const hostMerged = mergeHostSections(defaultPrompt);
				// The design-guidance bundled plugin owns the design/asset brief
				// text and rendering. The host supplies only the current selection;
				// the plugin's registerPrompt function text resolves it on every
				// rebuild (single section per name — no accumulation).
				const promptSelection = {
					designSystemId: readDesignSystemSelection(projectMetadataState.current),
					assetPolicy: readAssetPolicy(projectMetadataState.current),
				};
				// Modes v1(§5.7):composer 挂点 —— 注入区块按 order 插槽进 base;
				// promptComplete 时只输出预设 sections,忽略内置区块。
				const preset = modeRuntime.resolved;
				if (preset) {
					const pluginPromptSections = cordisPresetRecords.reduce(
						(total, record) => total + record.extension.promptSections.length,
						0,
					);
					const compositionExpected =
						preset.promptComplete ||
						preset.prompt.length > 0 ||
						preset.plugins.some(row => row.enabled !== false);
					// A selected preset whose packages failed to mount and contributed
					// no prompt section is a failed persona, not a preset-less session.
					// Returning the default prompt here would silently restore the full
					// work persona the user switched away from.
					if (
						pluginPromptSections === 0 &&
						compositionExpected &&
						cordisPresetMountErrors.length > 0 &&
						preset.plugins.some(row => row.enabled !== false)
					) {
						throw new Error(
							`preset "${preset.id}" failed to mount its prompt package: ${cordisPresetMountErrors
								.map(error => `${error.path}: ${error.error}`)
								.join("; ")}`,
						);
					}
					if (preset.promptComplete) {
						const complete = modeRuntime.composer.composeComplete(promptSelection);
						if (!options.botLane) {
							return {
								...defaultPrompt,
								systemPrompt: complete,
							};
						}
						const runtimeSections = hostSections.filter(section => section.name === "host:runtime-context");
						return ensureCodeOnlyPrompt({
							...defaultPrompt,
							systemPrompt:
								runtimeSections.length > 0
									? mergeSectionsIntoBase(complete, runtimeSections, undefined)
									: options.appendSystemPrompt?.trim()
										? [...complete, options.appendSystemPrompt]
										: complete,
						});
					}
				}
				if (modeRuntime.composer.size > 0) {
					const composed = modeRuntime.composer.registry.assemble(promptSelection);
					if (composed.complete) {
						return ensureCodeOnlyPrompt({ ...defaultPrompt, systemPrompt: [composed.complete.text] });
					}
					return ensureCodeOnlyPrompt({
						...defaultPrompt,
						systemPrompt: mergeSectionsIntoBase(
							defaultPrompt.systemPrompt,
							[...hostSections, ...composed.sections],
							defaultPrompt.systemPromptSlots,
						),
					});
				}
				return hostMerged;
			}
			const customPrompt =
				typeof options.systemPrompt === "function"
					? options.systemPrompt(mergeHostSections(defaultPrompt).systemPrompt)
					: options.systemPrompt;
			return {
				systemPrompt: typeof customPrompt === "string" ? [customPrompt] : customPrompt,
			};
		};

		const toolNamesFromRegistry = Array.from(toolRegistry.keys());
		const explicitlyRequestedToolNames = options.toolNames ? normalizeToolNames(options.toolNames) : undefined;
		// When `requireYieldTool` is set, the subagent's prompts and idle-reminders demand a
		// `yield` call to terminate. The tool registry already includes `yield` (see
		// `createTools`), but an explicit `toolNames` list would otherwise drop it from the
		// active set — leaving the model unable to satisfy the contract. Mirror the same
		// invariant `parseAgentFields` enforces on frontmatter `tools`.
		if (
			options.requireYieldTool === true &&
			explicitlyRequestedToolNames &&
			!explicitlyRequestedToolNames.includes("yield")
		) {
			explicitlyRequestedToolNames.push("yield");
		}
		// Auto-learn builtins are force-included into the registry by `createTools`
		// for enabled top-level sessions (tools/index.ts), but — like `yield` above —
		// an explicit `toolNames` list would otherwise drop them from the ACTIVE set,
		// leaving the nudge/guidance pointing at tools the model cannot call. Activate
		// exactly the builtins createTools built (`builtInToolNames` — provenance, so a
		// same-named custom/extension tool is never force-activated when auto-learn is
		// off) to keep guidance, controller, and the active set consistent.
		if (!restrictToolNames && explicitlyRequestedToolNames) {
			for (const name of ["manage_skill", "learn"]) {
				if (builtInToolNames.includes(name) && !explicitlyRequestedToolNames.includes(name)) {
					explicitlyRequestedToolNames.push(name);
				}
			}
		}
		// Checkpoint and rewind are a pair: `createTools` auto-includes the sister
		// tool in the registry, but an explicit `toolNames` list would otherwise
		// drop it from the ACTIVE set — leaving the agent able to checkpoint but
		// unable to rewind (or vice versa). Mirror the pairing here. Unlike the
		// manage_skill/learn mirror above, this is a safety pairing — it applies
		// to restricted sessions too.
		if (explicitlyRequestedToolNames) {
			if (builtInToolNames.includes("checkpoint") && !explicitlyRequestedToolNames.includes("rewind")) {
				explicitlyRequestedToolNames.push("rewind");
			} else if (builtInToolNames.includes("rewind") && !explicitlyRequestedToolNames.includes("checkpoint")) {
				explicitlyRequestedToolNames.push("checkpoint");
			}
		}
		const requestedToolNames = explicitlyRequestedToolNames ?? toolNamesFromRegistry;
		const normalizedRequested = requestedToolNames.filter(name => toolRegistry.has(name));
		const defaultInactiveToolNames = new Set([
			...registeredTools.filter(tool => tool.definition.defaultInactive).map(tool => tool.definition.name),
			// Office tools are admitted by the Office skill (the activation skill set):
			// registered for later activation, but never in the initial slate.
			...builtInToolNames.filter(name => isOfficeTool(name)),
		]);
		const extensionMetaToolsRequested = settings.get("tools.extensionMetaTools") === true;
		/** The preset's declared top-level surface: the
		 *  default work profile uses the standard list, other profiles opt in. */
		const presetTopLevelTools: readonly string[] =
			modeRuntime.resolved?.topLevelTools ??
			(modeRuntime.resolved === undefined || modeRuntime.resolved.id === "work"
				? STANDARD_TOP_LEVEL_TOOL_NAMES
				: []);
		const requestedActiveToolNames = normalizedRequested.filter(name => name !== "goal");
		const explicitlyRequestedToolNameSet = explicitlyRequestedToolNames
			? new Set(explicitlyRequestedToolNames)
			: undefined;
		const initialRequestedActiveToolNames = options.toolNames
			? requestedActiveToolNames
			: requestedActiveToolNames.filter(name => !defaultInactiveToolNames.has(name));
		let initialToolNames = [...initialRequestedActiveToolNames];

		// Custom tools and extension-registered tools are always included regardless of toolNames filter.
		// Restricted callers own the list, so never widen it with registered tools.
		const alwaysInclude: string[] = restrictToolNames
			? []
			: [
					...sdkCustomTools.filter(t => t.defaultInactive !== true).map(t => t.name),
					...registeredTools.filter(t => !t.definition.defaultInactive).map(t => t.definition.name),
				];
		for (const name of alwaysInclude) {
			if (toolRegistry.has(name) && !initialToolNames.includes(name)) {
				initialToolNames.push(name);
			}
		}
		// Settings/preset override (tools.extensionMetaTools, e.g. the creator
		// preset): surface the Cordis creation ring as top-level active tools from
		// session start. Track B's extension_* loader is a compatibility surface
		// and is never activated by this ring. Without the flag the ring only
		// mounts as xd:// devices and needs /extensions for top-level access.
		// An explicit toolNames list means the caller owns the set — don't widen.
		if (extensionMetaToolsRequested && !options.toolNames) {
			for (const name of CREATION_RING_TOOL_NAMES) {
				if (toolRegistry.has(name) && !initialToolNames.includes(name)) initialToolNames.push(name);
			}
		}
		// Preset-declared top-level surface: these tools stay in the schema even
		// when the xd:// partition would otherwise mount them as devices. A
		// default-inactive tool is excluded: its preset entry says where it belongs
		// once activated, not that it starts active (Office tools are admitted by a
		// skill).
		if (!options.toolNames) {
			for (const name of presetTopLevelTools) {
				if (defaultInactiveToolNames.has(name)) continue;
				if (toolRegistry.has(name) && !initialToolNames.includes(name)) initialToolNames.push(name);
			}
		}

		// Preset-level tool allowlist: keep every enabled name for a later
		// broader-preset restore, but only allowlisted names enter the active
		// slate, xd:// mounts, and run_code's callable set.
		const toolsAllowlist = getToolsAllowlist(settings);
		const botLanePreserved = options.botLane
			? new Set(sdkCustomTools.filter(t => t.defaultInactive !== true).map(t => t.name))
			: undefined;
		const allowTool = (name: string): boolean =>
			!toolsAllowlist || toolsAllowlist.has(name) || botLanePreserved?.has(name) === true;
		const initialAllowlistedOut = toolsAllowlist ? initialToolNames.filter(name => !allowTool(name)) : [];
		if (toolsAllowlist) initialToolNames = initialToolNames.filter(allowTool);

		// Code-mode tier assembly at startup, mirroring SessionTools'
		// applyActiveToolsByName: script removes program tools from the direct
		// set (they stay callable in scripts), code-only keeps run_code alone.
		// The pre-filter list is the session's enabled set, used by run_code's
		// signature declaration and by later selection changes.
		const initialEnabledToolNames = [...initialToolNames];
		if (options.codeMode && options.codeMode !== "off") {
			const directAllowed = new Set(directToolNamesForMode(initialToolNames, options.codeMode));
			initialToolNames = initialToolNames.filter(name => directAllowed.has(name));
		}
		const xdevReadAvailable = builtInRegistryToolNames.has("read") && initialToolNames.includes("read");
		const xdevWriteAvailable = builtInRegistryToolNames.has("write") && initialToolNames.includes("write");

		// Pre-register in the global agent registry BEFORE building the system prompt,
		// so that subagents launched in the same parallel batch can see each other in
		// their initial `# IRC Peers` block (rendered inside `rebuildSystemPrompt`).
		// The session reference is attached after construction below.
		const registrationInput = {
			id: resolvedAgentId,
			displayName: resolvedAgentDisplayName,
			kind: agentKind,
			parentId: options.parentAgentId,
			session: null,
			sessionFile: sessionManager.getSessionFile() ?? null,
			status: "running" as const,
		};
		registeredAgentRef =
			options.expectedAgentRef === undefined
				? agentRegistry.register(registrationInput)
				: agentRegistry.registerIfAvailable(registrationInput, options.expectedAgentRef);
		if (!registeredAgentRef) {
			throw new Error(`Agent "${resolvedAgentId}" is already owned by another session generation.`);
		}
		// The registry may have re-keyed this main to a scoped id (see
		// AgentRegistry.register). Adopt it before anything binds to the id:
		// the session config, subagent `parentId`, IRC roster and the teardown
		// guard all read `resolvedAgentId` afterwards.
		resolvedAgentId = registeredAgentRef.id;
		// A reused parked ref remains parked until the new AgentSession is fully
		// constructed and attached. Startup failure therefore leaves it revivable.
		hasRegistered = options.expectedAgentRef === undefined || options.expectedAgentRef === null;

		// Partition the initial enabled set for the xd:// transport. Tool instances
		// remain in the canonical map; only presentation names move between layers.
		// Mounting requires both transport halves in the granted set (`read xd://`
		// discovers, `write xd://<tool>` executes); a session without either keeps
		// every tool top-level instead of auto-granting the missing transport.
		if (toolSession.xdev) {
			const topLevelToolNames: string[] = [];
			const mountedNames: string[] = [];
			for (const name of initialToolNames) {
				const tool = toolRegistry.get(name);
				const explicitlyRequested = explicitlyRequestedToolNameSet?.has(name) === true;
				// Creation-ring tools stay top-level: mounting them as xd:// devices
				// would re-hide the very tools the override just surfaced.
				const pinnedTopLevel =
					(extensionMetaToolsRequested && CREATION_RING_TOOL_NAMES.includes(name)) ||
					presetTopLevelTools.includes(name);
				if (
					tool &&
					xdevReadAvailable &&
					xdevWriteAvailable &&
					!explicitlyRequested &&
					!pinnedTopLevel &&
					isMountableUnderXdev(tool)
				)
					mountedNames.push(name);
				else topLevelToolNames.push(name);
			}
			toolSession.xdev.mountedNames.clear();
			for (const name of mountedNames) toolSession.xdev.mountedNames.add(name);
			initialToolNames = topLevelToolNames;
			if (mountedNames.length > 0 && !initialToolNames.includes("write")) initialToolNames.push("write");
		}

		setSessionActiveToolNames(initialToolNames);
		const { systemPrompt } = await logger.time(
			"buildSystemPrompt",
			rebuildSystemPrompt,
			initialToolNames,
			toolRegistry,
		);

		const promptTemplates = await promptTemplatesPromise;
		toolSession.promptTemplates = promptTemplates;

		const slashCommands = await slashCommandsPromise;

		// Keep image blocks off the wire when they'd be rejected: either the user
		// disabled images (`images.blockImages`) or the active model has no vision
		// support. The latter covers switching from a vision model to a text-only
		// one mid-session — historical image blocks would otherwise be replayed to
		// a provider that 400s on them (#5400). Read both dynamically so a `/model`
		// switch or setting change takes effect on the next turn.
		const convertToLlmWithBlockImages = (messages: AgentMessage[]): Message[] => {
			const converted = convertToLlm(messages);
			if (settings.get("images.blockImages")) {
				return replaceLlmImagesWithText(converted, "Image reading is disabled.");
			}
			const activeModel = agent?.state.model ?? model;
			if (activeModel && !activeModel.input.includes("image")) {
				return replaceLlmImagesWithText(
					converted,
					"[image omitted: the active model does not support image input]",
				);
			}
			return converted;
		};

		// Final convertToLlm: live provider replay drops API-level refusal errors,
		// then applies secret obfuscation to the remaining outbound context, then
		// masks plaintext personal data.
		//
		// The two layers are separate on purpose. `obfuscateMessages` only knows
		// values that were REGISTERED as secrets — anything typed into a secret
		// card, pasted as a key, or matched by a configured pattern. An identity
		// card number a person types in passing is outside it by construction, and
		// because the obfuscator short-circuits on `hasSecrets()`, a session with
		// no registered secrets was sending those through untouched.
		//
		// Order matters: secrets first, PII second. A registered secret can itself
		// look like a phone number or a card, and masking it first would leave the
		// PII pass looking at a placeholder — and, worse, would mean the secret's
		// own exact form never got replaced by the placeholder the deobfuscation
		// path knows how to restore.
		const convertToLlmFinal = (messages: AgentMessage[]): Message[] => {
			const converted = filterProviderReplayMessages(convertToLlmWithBlockImages(messages));
			const withSecrets = obfuscator?.hasSecrets() === true ? obfuscateMessages(obfuscator, converted) : converted;
			return redactPlaintextPii(withSecrets, settings);
		};

		const transformContext = async (messages: AgentMessage[], _signal?: AbortSignal) => {
			const withContext = await extensionRunner.emitContext(messages);
			return wrapSteeringForModel(withContext);
		};
		// Per-request provider-context transforms. Obfuscate FIRST so secrets are
		// redacted from text before snapcompact rasterizes it into PNG frames. Clamp
		// to the provider budget before normalizing decoder-incompatible images so
		// dropped historical images never pay a transcode cost.
		// URL-mirrored images: providers that fetch image URLs get a broker URL
		// instead of inline base64. Decoration runs LAST among image transforms so
		// the served bytes are exactly the bytes that would have shipped inline.
		const blobBroker = createImageUrlServiceFromSettings(settings, sessionManager.getCwd(), model =>
			modelRegistry.getApiKey(model, providerSessionId),
		);
		blobBroker?.prewarm();
		const snapcompactSystemPromptMode = settings.get("snapcompact.systemPrompt");
		const snapcompactInline =
			snapcompactSystemPromptMode !== "none" || settings.get("snapcompact.toolResults")
				? new SnapcompactInlineTransformer(
						{
							renderSystemPrompt: snapcompactSystemPromptMode,
							renderToolResults: settings.get("snapcompact.toolResults"),
							shape: settings.get("snapcompact.shape"),
						},
						// Journal the tokens each imaged tool result keeps off the wire
						// (frames never reach session.jsonl, so this is their only trace).
						createSnapcompactSavingsRecorder(() => sessionManager.getSessionFile() ?? null),
						// With a serving blob broker, frames become lazy URLs: rasterized
						// only when a provider fetches them, never held as pixels here.
						blobBroker?.frameSink,
					)
				: undefined;
		const transformProviderContext = async (
			context: GenerateContext,
			transformModel: Model,
		): Promise<GenerateContext> => {
			let transformed = obfuscator ? obfuscateProviderContext(obfuscator, context) : context;
			if (snapcompactInline) transformed = await snapcompactInline.transform(transformed, transformModel);
			transformed = clampProviderContextImages(transformed, transformModel);
			transformed = await normalizeProviderContextImagesForModel(transformed, transformModel);
			if (blobBroker) transformed = await blobBroker.decorateContext(transformed, transformModel);
			return transformed;
		};
		const onPayload = async (payload: unknown, model?: Model) => {
			return await extensionRunner.emitBeforeProviderRequest(payload, model);
		};
		const onResponse: SimpleStreamOptions["onResponse"] = async (response, model) => {
			await extensionRunner.emitAfterProviderResponse(response, model);
		};

		const setToolUIContext = (uiContext: ExtensionUIContext, hasUI: boolean) => {
			toolContextStore.setUIContext(uiContext, hasUI);
		};
		const setConnectorRequests = (port: { connect(id: string): Promise<ConnectorConnectOutcome> }) => {
			toolContextStore.setConnectorRequests(port);
		};
		const setClientIntrospect = (port: ClientIntrospectHandle | undefined) => {
			toolContextStore.setClientIntrospect(port);
		};
		const setProjectPromptOverlay = (resolver: (() => Promise<ProjectPromptOverlay | null>) | undefined) => {
			projectPromptOverlayResolver = resolver;
		};

		const initialTools = initialToolNames
			.map(name => toolRegistry.get(name))
			.filter((tool): tool is AgentTool => tool !== undefined);
		const autoLearnCaptureTools = initialTools.filter(tool => tool.name === "manage_skill" || tool.name === "learn");

		const openaiWebsocketSetting = settings.get("providers.openaiWebsockets") ?? "off";
		const preferOpenAICodexWebsockets =
			openaiWebsocketSetting === "on" ? true : openaiWebsocketSetting === "off" ? false : undefined;
		const configuredServiceTierByFamily = hasServiceTierEntry
			? (existingSession.serviceTier ?? {})
			: buildServiceTierByFamily(
					settings.get("tier.openai"),
					settings.get("tier.anthropic"),
					settings.get("tier.google"),
				);
		const initialServiceTierByFamily = { ...configuredServiceTierByFamily };
		if (options.openAIServiceTier === null) {
			delete initialServiceTierByFamily.openai;
		} else if (options.openAIServiceTier !== undefined) {
			initialServiceTierByFamily.openai = options.openAIServiceTier;
		}

		// One-shot launch-latency marker: fired the first time the loop dispatches
		// a chat request to the provider transport. See onFirstChatDispatch.
		let notifyFirstChatDispatch = options.onFirstChatDispatch;
		// Shared, settings-aware stream wrapper used by the main agent, advisor,
		// and side-channel requests (`/btw`, `/omfg`, IRC auto-replies, handoff).
		// Keeps OpenRouter sticky-routing variants, antigravity endpoint routing,
		// in-flight caps, and the loop guard consistent across every provider call
		// the session drives. Wrapped in a per-provider concurrency limiter so
		// each LLM HTTP request — not the whole subagent lifecycle — holds the
		// slot, preventing the nested-spawn deadlock from issue #3749.
		const settingsAwareStreamFn = wrapStreamFnWithBlobUrlFallback(
			wrapStreamFnWithProviderConcurrency(settings, createSettingsAwareStreamFn(settings)),
			blobBroker,
		);
		// Prompt-cache warmer for the main agent loop only: replays the last
		// request through the same settings-aware wrapper just before the entry
		// would expire, so idle gaps do not force a full-prefix cache re-write.
		const cacheWarmer =
			options.cacheWarming === false
				? undefined
				: new CacheWarmer({
						stream: (model, context, streamOptions) => settingsAwareStreamFn(model, context, streamOptions),
						getPromptTokens: () => session.lastPromptTokens(),
						getMode: () => settings.get("providers.cacheWarming"),
						decide: event => extensionRunner.emitCacheWarmingDecision(event),
					});
		const transformToolCallArguments = (args: Record<string, unknown>): Record<string, unknown> => {
			let result = args;
			const maxTimeout = settings.get("tools.maxTimeout");
			if (maxTimeout > 0 && typeof result.timeout === "number") {
				result = { ...result, timeout: Math.min(result.timeout, maxTimeout) };
			}
			if (obfuscator?.hasSecrets()) {
				result = deobfuscateToolArguments(obfuscator, result);
			}
			return result;
		};
		const kimiApiFormatSetting = settings.get("providers.kimiApiFormat");
		const kimiApiFormat = kimiApiFormatSetting === "auto" ? undefined : kimiApiFormatSetting;
		agent = new Agent({
			initialState: {
				systemPrompt,
				model,
				thinkingLevel: toReasoningEffort(effectiveThinkingLevel),
				disableReasoning: shouldDisableReasoning(effectiveThinkingLevel),
				tools: initialTools,
			},
			cwd,
			// Live cwd: `/move` updates SessionManager (and process cwd) without
			// reconstructing the Agent, so a static cwd would strand GitLab Duo Agent
			// namespace/project discovery on the original repo's git remote. Re-read it
			// per turn from the SessionManager.
			cwdResolver: () => sessionManager.getCwd(),
			pauseGate: options.pauseGate,
			convertToLlm: convertToLlmFinal,
			onPayload,
			onResponse,
			sessionId: providerSessionId,
			promptCacheKey: providerPromptCacheKey,
			deadline: options.deadline,
			transformContext,
			transformProviderContext,
			steeringMode: settings.get("steeringMode") ?? "one-at-a-time",
			followUpMode: settings.get("followUpMode") ?? "one-at-a-time",
			interruptMode: settings.get("interruptMode") ?? "immediate",
			thinkingBudgets: settings.getGroup("thinkingBudgets"),
			temperature: settings.get("temperature") >= 0 ? settings.get("temperature") : undefined,
			topP: settings.get("topP") >= 0 ? settings.get("topP") : undefined,
			topK: settings.get("topK") >= 0 ? settings.get("topK") : undefined,
			minP: settings.get("minP") >= 0 ? settings.get("minP") : undefined,
			presencePenalty: settings.get("presencePenalty") >= 0 ? settings.get("presencePenalty") : undefined,
			repetitionPenalty: settings.get("repetitionPenalty") >= 0 ? settings.get("repetitionPenalty") : undefined,
			hideThinkingSummary: settings.get("omitThinking"),
			kimiApiFormat,
			preferWebsockets: preferOpenAICodexWebsockets,
			getToolContext: tc => toolContextStore.getContext(tc),
			getApiKey: options.getApiKey ?? (requestModel => modelRegistry.resolver(requestModel, agent.sessionId)),
			streamFn: (streamModel, context, streamOptions) => {
				if (notifyFirstChatDispatch) {
					const cb = notifyFirstChatDispatch;
					notifyFirstChatDispatch = undefined;
					try {
						cb();
					} catch (err) {
						logger.warn("onFirstChatDispatch hook threw", {
							error: err instanceof Error ? err.message : String(err),
						});
					}
				}
				const externalThinking =
					settings.get("externalThinking") &&
					agent.state.tools.some(tool => tool.name === "think") &&
					supportsExternalThinking(streamModel);
				const merged: SimpleStreamOptions = {
					...streamOptions,
					forceReasoningOff: externalThinking || streamOptions?.forceReasoningOff,
				};
				const stream = settingsAwareStreamFn(streamModel, context, merged);
				// Main-loop requests only: side-channel and advisor calls carry a
				// suffixed sessionId and must not take over the warmer.
				if (streamOptions?.sessionId === session.sessionId) {
					session.startCacheWarming(streamModel, context, merged);
				}
				return stream;
			},
			cursorExecHandlers,
			getCursorTools: () => (toolSession.xdev ? listXdevTools(toolSession.xdev) : []),
			transformToolCallArguments,
			resolveFallbackTool: resolveDeviceTool,
			intentTracing: !!intentField,
			pruneToolDescriptions: inlineToolDescriptors,
			dialect: resolveDialect(settings.get("tools.format"), model),
			abortOnFabricatedToolResult: settings.get("tools.abortOnFabricatedResult"),
			getToolChoice: () => session?.nextToolChoiceDirective(),
			onToolChoiceUnavailable: () => session?.toolChoiceQueue.reject("unavailable"),
			telemetry: options.telemetry,
			appendOnlyContext: model
				? shouldEnableAppendOnlyContext(settings.get("provider.appendOnlyContext"), model)
					? new AppendOnlyContextManager()
					: undefined
				: undefined,
		});

		cursorEventEmitter = event => agent.emitExternalEvent(event);

		// Restore messages if session has existing data
		if (hasExistingSession) {
			agent.replaceMessages(existingSession.messages);
			if (options.openAIServiceTier !== undefined) {
				sessionManager.appendServiceTierChange(
					Object.keys(initialServiceTierByFamily).length > 0 ? initialServiceTierByFamily : null,
				);
			}
		} else {
			// Save initial model, thinking level, and service tier for new sessions so they can be restored on resume.
			if (model) {
				sessionManager.appendModelChange(`${model.provider}/${model.id}`);
			}
			if (!autoThinking) {
				// Do not write the `auto` selector before the first turn resolves; auto
				// classification persists its concrete effort once a real user turn runs.
				sessionManager.appendThinkingLevelChange(effectiveThinkingLevel);
			}
			if (options.openAIServiceTier !== undefined || Object.keys(initialServiceTierByFamily).length > 0) {
				sessionManager.appendServiceTierChange(
					Object.keys(initialServiceTierByFamily).length > 0 ? initialServiceTierByFamily : null,
				);
			}
		}

		// Full toolset for the advisor, built unconditionally so it can be toggled at
		// runtime. Bound to a DISTINCT ToolSession (its own `-advisor` session id +
		// agent id) so the advisor's tool state — snapshot, seen-lines, conflict, and
		// summary caches, all keyed on session identity — stays isolated from the
		// primary, while edit/bash/write stay fully functional: the advisor is a full
		// agent and its config's `tools` selects which of these it actually gets
		// (defaulting to read/grep/glob).
		const advisorToolSession: ToolSession = {
			...toolSession,
			get cwd() {
				return sessionManager.getCwd();
			},
			hasEditTool: true,
			requireYieldTool: false,
			getSessionId: () => {
				const id = sessionManager.getSessionId?.();
				return id ? `${id}-advisor` : null;
			},
			queueLaunchCompletion: notification =>
				session?.queueLaunchCompletion(notification) ??
				Promise.reject(new Error("Session unavailable for launch completion delivery")),
			getAgentId: () => "advisor",
			// The primary's availability signals are wrong for advisors: their tool
			// slate is filtered separately at runtime (default read/grep/glob, no
			// write transport), so xd:// devices are unreachable and read must never
			// advertise inspect_image — images are inlined, and the provider
			// boundary handles text-only advisor models.
			xdev: undefined,
			isToolActive: name => name !== "inspect_image" && toolSession.isToolActive?.(name) === true,
		};
		const advisorToolBuilds: Array<Tool | null | Promise<Tool | null>> = [];
		for (const name in BUILTIN_TOOLS) {
			advisorToolBuilds.push(BUILTIN_TOOLS[name as keyof typeof BUILTIN_TOOLS](advisorToolSession));
		}
		const built = await Promise.all(advisorToolBuilds);
		// Wrapped like every registry tool: `ExtensionToolWrapper` is where the
		// approval mode, per-tool `tools.approval.<tool>` policies and
		// `autoApprove` are enforced. The advisor's loop and its Cursor exec
		// bridge both run these instances directly, so a raw one would execute a
		// `bash`/`write` the user configured as `ask` or `deny`. Meta-notice
		// first, matching the registry's wrap order.
		const advisorTools: Tool[] = built
			.filter((tool): tool is Tool => tool != null)
			.map(
				tool =>
					new ExtensionToolWrapper(wrapToolWithMetaNotice(tool), extensionRunner, () =>
						sessionManager?.getSessionId(),
					) as Tool,
			);

		const advisorWatchdogPrompts = [...watchdogFiles];
		if (initialActiveRepoContext) {
			advisorWatchdogPrompts.push(formatActiveRepoWatchdogPrompt(initialActiveRepoContext));
		}
		const advisorWatchdogPrompt = advisorWatchdogPrompts.length > 0 ? advisorWatchdogPrompts.join("\n\n") : undefined;
		// Hand the advisor the same project context files (AGENTS.md, etc.) the
		// primary agent gets in its system prompt, so the read-only reviewer judges
		// against the user's standing project rules instead of advising blind.
		// Modes v2(§6.2):会话内热切换 —— 由 AgentSession.setMode 调起,替换
		// 扩展白名单、composer 区块、settings 覆盖与模型角色,最后重建 system
		// prompt。忙会话由 AgentSession 侧门控(pending → agent_end 补做)。
		// 顶层会话注入;子代理无 modeSwitcher(继承父 resolved)。
		// 边界(照 P5 反模式守卫):不事务回滚 —— 中途失败返回 error,已应用部分
		// 保留;extensions===undefined(无白名单)的热切换保持当前加载集,不改动。
		const switchMode = async (
			modeId: string | null,
			_opts?: { hot?: boolean },
		): Promise<{ ok: boolean; error?: string }> => {
			const prev = modeRuntime.resolved;
			// null = 清除预设:卸载 mode 区块 + 全部白名单扩展工具 + settings 覆盖。
			if (modeId === null) {
				if (prev?.id) modeRuntime.composer.removeBySource(`mode:${prev.id}`);
				for (const id of modeRuntime.activeExtensionIds) {
					const entryPath = extensionPaths.find(p => extensionIdOf(p) === id);
					if (entryPath) {
						await session.removeExtensionTools(extensionRunner.getExtensionToolNames(entryPath));
						removeExtensionHostSections(entryPath);
					}
					modeRuntime.composer.removeBySource(`ext:${id}`);
				}
				modeRuntime.activeExtensionIds.clear();
				for (const key of appliedModeSettingsKeys) {
					(settings as Settings).clearOverride(key as never);
				}
				appliedModeSettingsKeys.length = 0;
				await unmountCordisPreset();
				modeRuntime.resolved = undefined;
				sessionManager.setModeId(null);
				await session.refreshBaseSystemPrompt();
				void extensionRunner.emitHostEvent("agent-preset/selected", {
					sessionId: session.sessionId,
					agentPreset: null,
				});
				logger.info("Mode cleared", { sessionId: session.sessionId });
				return { ok: true };
			}
			let next: ResolvedMode;
			try {
				const dir = options.modeDir ?? presetsDir();
				ensureModeTemplates(dir);
				next = presetRegistry.resolve(modeId, presetScope);
			} catch (error) {
				return { ok: false, error: error instanceof Error ? error.message : String(error) };
			}
			await unmountCordisPreset();
			if (next.plugins.length > 0) {
				const mounted = await mountCordisPreset(next, extensionsResult.runtime);
				extensionRunner.setPresetScopeKey(mounted.key);
				for (const record of mounted.records) {
					await extensionRunner.adoptExtension(record.extension);
					const source = `ext:${extensionIdOf(record.extension.path)}`;
					for (const section of record.extension.promptSections) modeRuntime.composer.add({ ...section, source });
				}
			}
			// 1) composer:卸载旧 mode 区块 → 挂新 mode 区块(沿用初始 base,§5.6)。
			if (prev?.id) modeRuntime.composer.removeBySource(`mode:${prev.id}`);
			for (const section of next.prompt) modeRuntime.composer.add({ ...section, source: `mode:${next.id}` });
			// 2) the Cordis creation guide follows the creation-ring override, not
			//    the mode itself: switching to creator adds it, leaving removes it.
			applyCordisGuide();
			// 2) settings:清旧 mode 的运行时覆盖 → 应用新 mode 的(用户全局显式值
			//    最后生效,§4.3;override/clearOverride 非持久,不污染会话配置)。
			const toolSettingsSnapshot = (): string =>
				JSON.stringify([
					settings.get("tools.disabled"),
					settings.get("tools.allow"),
					settings.get("tools.extensionMetaTools"),
				]);
			const toolSettingsBefore = toolSettingsSnapshot();
			for (const key of appliedModeSettingsKeys) {
				(settings as Settings).clearOverride(key as never);
			}
			const nextSettingsKeys = Object.keys(next.settings ?? {});
			for (const key of nextSettingsKeys) {
				(settings as Settings).override(key as never, (next.settings as Record<string, unknown>)[key] as never);
			}
			appliedModeSettingsKeys.length = 0;
			appliedModeSettingsKeys.push(...nextSettingsKeys);
			// Before the first message a preset switch changes the tool contract
			// itself (chat removes read/edit/write; work restores them). The
			// built-in slate was derived once at session start, so rebuild it from
			// the now-current preset settings and re-apply the active set — the
			// prompt is rebuilt from that same set below, keeping both in sync.
			if (toolSettingsSnapshot() !== toolSettingsBefore) {
				const previousBuiltIns = new Set(builtInRegistryToolNames);
				const previousActive = session.getActiveToolNames();
				const previousXdev = toolSession.xdev;
				const rebuilt = await createTools(toolSession, options.toolNames);
				const rebuiltXdev = toolSession.xdev;
				let nextBuiltInNames: string[];
				if (rebuiltXdev && rebuiltXdev !== previousXdev) {
					nextBuiltInNames = [...rebuiltXdev.builtInNames];
					if (previousXdev) {
						// SessionTools holds the original xdev object by reference —
						// createTools allocates a fresh one, so fold its state back
						// into the live object instead of orphaning the old one.
						previousXdev.builtInNames.clear();
						for (const name of rebuiltXdev.builtInNames) previousXdev.builtInNames.add(name);
						previousXdev.mountedNames.clear();
						for (const name of rebuiltXdev.mountedNames) previousXdev.mountedNames.add(name);
						toolSession.xdev = previousXdev;
					}
				} else {
					// The preset denied the write transport (chat), so createTools
					// did not rebuild xd:// and left the previous preset's mounts
					// in place. Detach them; the rebuilt slate is top-level.
					nextBuiltInNames = rebuilt.map(tool => tool.name);
					toolSession.xdev = undefined;
				}
				session.setXdevState(toolSession.xdev);
				const nextBuiltInSet = new Set(nextBuiltInNames);
				for (const name of previousBuiltIns) {
					if (!nextBuiltInSet.has(name)) toolRegistry.delete(name);
				}
				if (!toolSession.xdev) {
					builtInRegistryToolNames.clear();
					for (const name of nextBuiltInSet) builtInRegistryToolNames.add(name);
				}
				const nextActive = new Set(
					previousActive.filter(name => !previousBuiltIns.has(name) && toolRegistry.has(name)),
				);
				for (const name of nextBuiltInSet) {
					if (!defaultInactiveToolNames.has(name)) nextActive.add(name);
				}
				for (const name of EXTENSION_META_TOOL_NAMES) {
					// Only the creation ring follows the preset flag. The Track B
					// compatibility loader is left exactly as the session had it
					// (e.g. activated by an explicit /extensions), so a mode switch
					// never silently grants or revokes it.
					if (!isCreationRingToolName(name)) continue;
					if (settings.get("tools.extensionMetaTools") === true && !options.toolNames && toolRegistry.has(name)) {
						nextActive.add(name);
					} else {
						nextActive.delete(name);
					}
				}
				await session.setActiveToolsByName([...nextActive]);
			}
			// 3) 扩展启用/禁用方向(§6.2):白名单 diff。undefined = 无白名单,
			//    保持当前加载集不动(边界见上)。
			if (next.extensions !== undefined) {
				const prevIds = modeRuntime.activeExtensionIds;
				const nextIds = new Set(next.extensions);
				for (const id of nextIds) {
					if (prevIds.has(id)) continue;
					const entryPath = extensionPaths.find(p => extensionIdOf(p) === id);
					if (!entryPath) {
						return { ok: false, error: `mode "${next.id}" references unknown extension "${id}"` };
					}
					if (extensionRunner.isExtensionLoaded(entryPath)) {
						await extensionRunner.activateExtensionTools(entryPath);
					} else {
						const res = await extensionRunner.loadExtension(entryPath);
						if (res.errors.length > 0) {
							return { ok: false, error: `failed to load extension "${id}": ${res.errors.join("; ")}` };
						}
					}
					// 新启用扩展的 prompt 区块(ext:<id>)同步进 composer。
					const loaded = extensionRunner.getExtensionByPath(entryPath);
					if (loaded && loaded.promptSections.length > 0) {
						const source = `ext:${id}`;
						modeRuntime.composer.removeBySource(source);
						for (const section of loaded.promptSections) modeRuntime.composer.add({ ...section, source });
					}
					// Prompt host 贡献恢复:已加载扩展由 ledger 重放(工厂不重跑),
					// 新加载扩展工厂已重注册,replay 幂等(remove + 重放同一 ledger)。
					replayExtensionHostSections(entryPath);
				}
				for (const id of prevIds) {
					if (nextIds.has(id)) continue;
					const entryPath = extensionPaths.find(p => extensionIdOf(p) === id);
					if (entryPath) {
						await session.removeExtensionTools(extensionRunner.getExtensionToolNames(entryPath));
						removeExtensionHostSections(entryPath);
					}
					modeRuntime.composer.removeBySource(`ext:${id}`);
				}
				modeRuntime.activeExtensionIds = nextIds;
				// 扩展清单区块跟随热切换(agent 感知保持新鲜)。
				const activeExts = [...nextIds]
					.map(id => {
						const p = extensionPaths.find(x => extensionIdOf(x) === id);
						return p ? extensionRunner.getExtensionByPath(p) : undefined;
					})
					.filter((e): e is NonNullable<typeof e> => e !== undefined);
				rebuildExtensionInventory(activeExts);
			}
			// 4) 模型:新旧 mode 的 modelRole 不同 → 会话级切模型(§6.2)。
			if (next.modelRole && next.modelRole !== prev?.modelRole) {
				const roleSpec = resolveModelRoleValue(settings.getModelRole(next.modelRole), allowedModels, {
					settings,
					matchPreferences: modelMatchPreferences,
				});
				if (roleSpec.model && roleSpec.model.id !== session.model?.id) {
					await session.setModelTemporary(roleSpec.model);
				}
			}
			modeRuntime.resolved = next;
			// 5) 重建 system prompt(经 composer 重组,§5.6)。
			sessionManager.setModeId(next.id);
			await session.refreshBaseSystemPrompt();
			void extensionRunner.emitHostEvent("agent-preset/selected", {
				sessionId: session.sessionId,
				agentPreset: next.id,
			});
			logger.info("Mode hot-switched", { modeId, sessionId: session.sessionId });
			return { ok: true };
		};
		const advisorContextPrompt = formatAdvisorContextPrompt(contextFiles, sessionManager.getAdditionalDirectories());
		// Owned only when this session created the manager; subagents receive a
		// parent's manager via `options.mcpManager` and MUST NOT disconnect it.
		const ownedMcpManager = options.mcpManager ? undefined : mcpManager;
		// A resumed session already has advisor turns on disk; without this the status
		// line would restart its `(adv)` total at zero for the rest of the session.
		const initialAdvisorCosts = await loadAdvisorTranscriptCosts(sessionManager.getSessionFile());
		session = new AgentSession({
			advisorWatchdogPrompt,
			cacheWarmer,
			advisorContextPrompt,
			advisorSharedInstructions: discoveredAdvisors.sharedInstructions,
			advisorConfigs: discoveredAdvisors.advisors,
			pauseGate: options.pauseGate,
			flushDurableToolIntent: options.flushDurableToolIntent,
			agent,
			pruneToolDescriptions: inlineToolDescriptors,
			thinkingLevel: autoThinking ? AUTO_THINKING : effectiveThinkingLevel,
			thinkingLevelCeiling: options.thinkingLevelCeiling,
			initialRetryFallback,
			prewalk: options.prewalk,
			planYolo: options.planYolo,
			serviceTierByFamily: initialServiceTierByFamily,
			sessionManager,
			initialAdvisorCosts,
			settings,
			autoApprove: options.autoApprove,
			scoutAllowedBySpawnPolicy: isScoutSpawnable(undefined, options.spawns ?? "*"),
			evalKernelOwnerId,
			// Defined only for top-level sessions (creation is gated above).
			// AgentSession uses this to decide whether it may dispose the global
			// AsyncJobManager on teardown; subagents inherit the parent's and
			// **MUST NOT** tear it down.
			ownedAsyncJobManager: asyncJobManager,
			asyncJobManager: scopedAsyncJobManager,
			scopedModels: options.scopedModels,
			promptTemplates,
			slashCommands,
			extensionRunner,
			getMCPManager: () => mcpManager,
			// Modes v2:顶层会话才有热切换;子代理(restrictToolNames)继承父 resolved。
			modeSwitcher: restrictToolNames ? undefined : switchMode,
			// Modes v2 (§5.5):扩展 reload 后按源重挂 prompt 区块。
			onExtensionPromptSectionsChanged: entryPaths => {
				for (const entryPath of entryPaths) {
					const id = extensionIdOf(entryPath);
					const source = `ext:${id}`;
					modeRuntime.composer.removeBySource(source);
					const loaded = extensionRunner.getExtensionByPath(entryPath);
					if (loaded) {
						for (const section of loaded.promptSections) modeRuntime.composer.add({ ...section, source });
					}
				}
			},
			getPromptRevision: () => modeRuntime.composer.revision,
			customCommands: customCommandsResult.commands,
			projectMetadataState,
			skills,
			skillWarnings,
			skillsReloadable: options.skills === undefined,
			codeMode: options.codeMode,
			onCodeModeChanged: mode => {
				activeCodeMode = mode;
			},
			createCodeModeTools: () => [
				new RunCodeTool(toolSession) as AgentTool,
				new WaitForScriptTool(toolSession) as AgentTool,
			],
			initialEnabledToolNames,
			initialAllowlistedOut,
			toolEnablement,
			skillsSettings: settings.getGroup("skills"),
			modelRegistry,
			toolRegistry,
			memoryAgentDir: agentDir,
			memoryTaskDepth: taskDepth,
			createMemoryTools: restrictToolNames
				? undefined
				: async () => {
						const allowed = new Set(
							memoryToolNamesForMode(
								normalizeMemoryMode(session?.memoryMode ?? sessionManager.getHeader()?.memoryMode),
							),
						);
						const tools = await Promise.all(
							MEMORY_BACKEND_TOOL_NAMES.filter(name => allowed.has(name)).map(name =>
								BUILTIN_TOOLS[name](toolSession),
							),
						);
						return tools.filter((tool): tool is AgentTool => tool !== null);
					},
			createComputerTool: restrictToolNames
				? undefined
				: async () => (await BUILTIN_TOOLS.computer(toolSession)) ?? null,
			createThinkTool: async () => (await HIDDEN_TOOLS.think(toolSession)) ?? null,
			createInspectImageTool: restrictToolNames
				? undefined
				: async () => (await BUILTIN_TOOLS.inspect_image(toolSession)) ?? null,
			createVibeTools:
				(options.taskDepth ?? 0) === 0 && !options.parentTaskPrefix && !options.botLane
					? () => createVibeTools(toolSession)
					: undefined,
			createOrchestratorTools: !restrictToolNames ? () => createOrchestratorTools(toolSession) : undefined,
			builtInToolNames: builtInRegistryToolNames,
			mcpManagerToolNames: initialMcpManagerToolNames,
			transformContext,
			transformProviderContext,
			onPayload,
			onResponse,
			sideStreamFn: settingsAwareStreamFn,
			advisorStreamFn: settingsAwareStreamFn,
			preferWebsockets: preferOpenAICodexWebsockets,
			convertToLlm: convertToLlmFinal,
			rebuildSystemPrompt,
			collectPromptContexts: () =>
				promptHost.collectContext({ ...(latestPromptContextOptions ?? {}), recordDelivery: false }),
			// A preloaded contextFiles array (daemon path) is frozen at creation;
			// a reload re-discovers it here so the rebuilt prompt carries the
			// current AGENTS.md bytes instead of the startup copy.
			reloadContextFiles: async () => {
				contextFiles = await discoverContextFiles(
					sessionManager.getCwd(),
					agentDir,
					resolveEffectiveDisabledExtensions(
						settings.get("disabledExtensions") ?? [],
						settings.get("enabledOptionalExtensions") ?? [],
					),
				);
				toolSession.contextFiles = contextFiles;
				session.setAdvisorContextPrompt(
					formatAdvisorContextPrompt(contextFiles, sessionManager.getAdditionalDirectories()),
				);
			},
			getXdevToolEntries: () => (toolSession.xdev ? xdevEntries(toolSession.xdev) : []),
			xdev: toolSession.xdev,
			presentationPinnedToolNames: explicitlyRequestedToolNameSet,
			setActiveToolNames: setSessionActiveToolNames,
			ensureWriteRegistered,
			getMcpServerInstructions: mcpManager
				? () => {
						const raw = mcpManager.getServerInstructions();
						if (!raw || raw.size === 0) return raw;
						const out = new Map<string, string>();
						for (const [name, text] of raw) {
							out.set(
								name,
								text.length > MAX_MCP_INSTRUCTIONS_LENGTH ? text.slice(0, MAX_MCP_INSTRUCTIONS_LENGTH) : text,
							);
						}
						return out;
					}
				: undefined,
			disconnectOwnedMcpManager: ownedMcpManager ? () => ownedMcpManager.disconnectAll() : undefined,
			ttsrManager,
			obfuscator,
			agentId: resolvedAgentId,
			agentKind,
			...(options.memoryScope ? { memoryScope: options.memoryScope } : {}),
			...(options.advisorLockedOff ? { advisorLockedOff: true } : {}),
			providerSessionId: options.providerSessionId,
			providerPromptCacheKeySource,
			parentEvalSessionId: options.parentEvalSessionId,
			advisorTools,
			// Same per-call `grep` seam the primary bridge gets, built against the
			// advisor's own tool session so a `pi_grep` frame's context width and
			// match cap are honored there too.
			advisorCreateGrepTool: createBridgeGrepFactory(advisorToolSession, extensionRunner),
			// Same `replace`-mode requirement as the primary bridge; the advisor
			// path gates it on the advisor's own `edit` grant.
			advisorCreateEditTool: () => createBridgeEditTool(advisorToolSession, extensionRunner),
			// The advisor's bridge tools are wrapped for approval, but the wrapper
			// reads the mode and per-tool policies only from the execute-time
			// context — the primary bridge passes the same store.
			advisorGetToolContext: () => toolContextStore.getContext(),
			// Same live connections the primary bridge reads; an advisor's
			// resource frame would otherwise report every server as empty.
			advisorMcpResources: cursorMcpResources,
			titleSystemPrompt: options.titleSystemPrompt,
		});
		hasSession = true;
		// Extension factories normally register tools before session construction,
		// but Pi-compatible extensions may discover them asynchronously from a
		// session_start handler. Install those late registrations into the live
		// registry and serialize activation so no update can overwrite a sibling.
		const scheduledToolRegistrations = new WeakMap<RegisteredTool, Promise<void>>();
		const scheduleToolRegistration = (registered: RegisteredTool, signal?: AbortSignal): Promise<void> => {
			const scheduled = scheduledToolRegistrations.get(registered);
			if (scheduled) return scheduled;
			const activationSignal = signal ?? AbortSignal.timeout(defaultExtensionHandlerTimeoutMs());

			const [wrapped] = wrapRegisteredTools([registered], extensionRunner);
			if (!wrapped) return Promise.resolve();
			const name = registered.definition.name;
			const liveTool = new ExtensionToolWrapper(wrapToolWithMetaNotice(wrapped), extensionRunner, () =>
				sessionManager?.getSessionId(),
			);
			// Capture ordinary extension precedence while the listener observes this exact registration.
			// A later same-name registration may replace the extension map before serialized activation runs.
			const isEffectiveRegistrant = extensionRunner.getRegisteredTool(name) === registered;
			const activation = session.runToolRegistryMutation(async () => {
				activationSignal.throwIfAborted();
				const existingTool = toolRegistry.get(name);
				const previousExtensionMcpTool = session.getExtensionMCPTool(name);
				const wasMcpManagerTool = session.hasMCPManagerTool(name);
				if (existingTool) {
					// RPC host tools and SDK custom tools retain their startup precedence when an
					// extension registers the same name later.
					if (session.hasRpcHostTool(name) || sdkCustomToolNames.has(name)) return;
					// Put the replacement first so same-origin MCP re-registration keeps it. Distinct MCP origins still
					// use the stable winner; ordinary tool collisions retain the extension runner's last-wins precedence.
					const competingTools = deduplicateMCPToolsByName([liveTool, existingTool]);
					if (competingTools.length === 1) {
						if (competingTools[0] !== liveTool) return;
					} else if (!isEffectiveRegistrant) {
						return;
					}
				} else if (!isEffectiveRegistrant) {
					return;
				}

				const enabled = session.getEnabledToolNames();
				const alreadyEnabled = enabled.includes(name);
				const explicitlyRequested = explicitlyRequestedToolNameSet?.has(name) === true;
				const mounted = session.getMountedXdevToolNames();
				const wasBuiltIn = builtInRegistryToolNames.has(name);
				toolRegistry.set(name, liveTool);
				builtInRegistryToolNames.delete(name);
				session.setToolBuiltIn(name, false);
				session.setExtensionMCPTool(name, liveTool);
				try {
					if (registered.definition.defaultInactive && !explicitlyRequested) {
						if (!alreadyEnabled) return;
						await session.setActiveToolPresentation(
							enabled.filter(enabledName => enabledName !== name),
							mounted.filter(mountedName => mountedName !== name),
							existingTool !== undefined,
							activationSignal,
						);
						return;
					}
					// Re-registration refreshes the implementation, but it must not reverse an
					// explicit setActiveTools() decision that disabled the previous definition.
					if (existingTool && !alreadyEnabled) return;
					const shouldMount =
						!explicitlyRequested &&
						toolSession.xdev !== undefined &&
						builtInRegistryToolNames.has("read") &&
						builtInRegistryToolNames.has("write") &&
						enabled.includes("read") &&
						enabled.includes("write") &&
						isMountableUnderXdev(liveTool);
					const nextMounted = shouldMount
						? mounted.includes(name)
							? mounted
							: [...mounted, name]
						: mounted.filter(mountedName => mountedName !== name);
					await session.setActiveToolPresentation(
						alreadyEnabled ? enabled : [...enabled, name],
						nextMounted,
						existingTool !== undefined,
						activationSignal,
					);
				} catch (error) {
					if (existingTool) {
						toolRegistry.set(name, existingTool);
					} else {
						toolRegistry.delete(name);
					}
					if (wasBuiltIn) builtInRegistryToolNames.add(name);
					session.setToolBuiltIn(name, wasBuiltIn);
					session.setExtensionMCPTool(name, previousExtensionMcpTool);
					session.setMCPManagerTool(name, wasMcpManagerTool);
					throw error;
				}
			}, activationSignal);
			scheduledToolRegistrations.set(registered, activation);
			return activation;
		};
		if (!restrictToolNames) {
			// A late registration must pass the same session gate as the initial
			// snapshot; otherwise a tool dropped by `enabled`/`tools.disabled`
			// comes straight back through the listener.
			const unsubscribeToolRegistrations = extensionRunner.onToolRegistered((registered, signal) =>
				isRegisteredToolEnabled(registered, settings) ? scheduleToolRegistration(registered, signal) : undefined,
			);
			disposeCallbacks.add(unsubscribeToolRegistrations);

			// Close the construction race: a background registration can land after
			// the initial snapshot but before the live listener above is attached.
			for (const registered of extensionRunner.getAllRegisteredTools()) {
				if (!initialRegisteredTools.has(registered) && isRegisteredToolEnabled(registered, settings)) {
					await scheduleToolRegistration(registered);
				}
			}
		}
		session.yieldQueue.register<McpNotificationEntry>("mcp-notification", {
			build: buildMcpNotificationBatchMessage,
		});
		session.yieldQueue.register<DeferredDiagnosticsEntry>(LSP_LATE_DIAGNOSTIC_MESSAGE_TYPE, {
			build: buildLateDiagnosticsBatchMessage,
			isStale: entry => entry.isStale(),
		});

		// Attach the live session to the pre-registered ref so peers can route IRC
		// messages here. Refresh sessionFile in case it was unavailable at pre-register
		// time. The dispose wrapper below unregisters on teardown (unless parked).
		if (
			!registeredAgentRef ||
			!agentRegistry.attachSession(
				resolvedAgentId,
				session,
				sessionManager.getSessionFile() ?? null,
				registeredAgentRef,
			) ||
			!agentRegistry.setStatus(resolvedAgentId, "running", registeredAgentRef)
		) {
			throw new Error(`Agent "${resolvedAgentId}" was replaced during session initialization.`);
		}
		hasRegistered = true;
		// MCP notification bridge cleanup — assigned when the bridge is wired below,
		// invoked from the dispose wrapper AND registered as a postmortem so both
		// explicit-dispose (SDK embedders that reuse the process across sessions) and
		// process-exit paths tear the listener down. Nulled after use so the closure
		// graph (`extensionRunner`, `session`) can be GC'd instead of retained by the
		// process-global postmortem list.
		let unsubscribeMcpNotifications: (() => void) | undefined;
		let unregisterMcpPostmortem: (() => void) | undefined;

		{
			// The session owns the prompt host's lifetime: closing it releases every
			// live contribution and rejects late registrations from unwinding
			// handlers, so a disposed session cannot keep prompt state alive.
			session.setPromptHostClose(() => promptHost.close());
			const originalDispose = session.dispose.bind(session);
			session.dispose = async () => {
				try {
					// Reject new session work (eval starts) the moment disposal
					// begins — the lifecycle await below opens an async gap before
					// AgentSession.dispose() would otherwise set its guards.
					session.beginDispose();
					if (agentKind === "main") {
						// Top-level teardown owns the global agent lifecycle: park timers,
						// adopted subagent sessions, revivers. Tear it down while shared
						// resources (kernels, MCP, LSP) are still live. Subagent disposal
						// must NOT touch the global lifecycle.
						const vibeRegistry = VibeSessionRegistry.global();
						const vibeParentSession = {
							getAgentId: () => resolvedAgentId,
							getSessionId: () => sessionManager.getSessionId(),
							getSessionFile: () => sessionManager.getSessionFile() ?? null,
							sessionManager,
							asyncJobManager: scopedAsyncJobManager,
							settings,
							getActiveModelString,
						};
						await vibeRegistry.suspendScope(vibeRegistry.ownerScope(vibeParentSession), scopedAsyncJobManager);
						await AgentLifecycleManager.global().dispose();
					}
					await unmountCordisPreset();
					await originalDispose();
				} finally {
					unregisterUnlessParked();
					unsubscribeCredentialDisabled?.();
					unsubscribeMcpNotifications?.();
					unregisterMcpPostmortem?.();
					for (const callback of disposeCallbacks) callback();
					disposeCallbacks.clear();
					// Drop refs so the process-global postmortem list doesn't retain
					// the bridge closure past explicit dispose.
					unsubscribeMcpNotifications = undefined;
					unregisterMcpPostmortem = undefined;
					if (ownsAuthStorage) authStorage.close();
				}
			};
		}

		if (model?.api === "openai-codex-responses") {
			// `.api` equality doesn't narrow the generic; the guard makes this cast sound.
			const codexModel = model as Model<"openai-codex-responses">;
			const codexTransport = getOpenAICodexTransportDetails(codexModel, {
				sessionId: providerSessionId,
				baseUrl: codexModel.baseUrl,
				preferWebsockets: preferOpenAICodexWebsockets,
				providerSessionState: session.providerSessionState,
			});
			if (codexTransport.websocketPreferred) {
				void (async () => {
					try {
						const codexPrewarmApiKey = options.getApiKey
							? // `getApiKey` returns a value-or-promise union; unwrap the promise,
								// then resolve the result if it is itself an ApiKeyResolver.
								await resolveApiKeyOnce(await options.getApiKey(codexModel))
							: await modelRegistry.getApiKey(codexModel, providerSessionId);
						if (!codexPrewarmApiKey) return;
						await logger.time("prewarmOpenAICodexResponses", prewarmOpenAICodexResponses, codexModel, {
							apiKey: codexPrewarmApiKey,
							sessionId: providerSessionId,
							preferWebsockets: preferOpenAICodexWebsockets,
							providerSessionState: session.providerSessionState,
						});
					} catch (error) {
						const errorMessage = error instanceof Error ? error.message : String(error);
						logger.debug("Codex websocket prewarm failed", {
							error: errorMessage,
							provider: codexModel.provider,
							model: codexModel.id,
						});
					}
				})();
			}
		}

		// Broker-shared language servers: one server per project, multiplexed
		// across musepi instances by the LSP mux daemon. Session-level because the
		// flag lives in module state consulted on every client cold-start.
		setSharedLspEnabled(enableLsp && settings.get("lsp.shared"));

		// Start LSP warmup in the background so startup does not block on language server initialization.
		// With `lsp.lazy` (the default) the warmup is skipped: recognized servers are still discovered and
		// surfaced in the UI as "available", but cold-start on first use — the lsp tool or an edit/write
		// touching a matching file type — through `getOrCreateClient`.
		// Print/script invocations (`hasUI=false`) skip it regardless: they don't render the warmup status
		// indicator AND typically finish before LSP servers would have stabilized — warming them just spends
		// CPU parsing big `initialize` responses concurrently with the LLM stream consumer, jittering
		// perceived latency.
		let lspServers: CreateAgentSessionResult["lspServers"];
		if (enableLsp && options.hasUI && settings.get("lsp.lazy")) {
			lspServers = discoverStartupLspServers(cwd, "available");
		} else if (enableLsp && options.hasUI) {
			lspServers = discoverStartupLspServers(cwd);
			if (lspServers.length > 0) {
				void (async () => {
					try {
						const result = await logger.time("warmupLspServers", warmupLspServers, cwd);
						const serversByName = new Map(result.servers.map(server => [server.name, server] as const));
						for (const server of lspServers ?? []) {
							const next = serversByName.get(server.name);
							if (!next) continue;
							server.status = next.status;
							server.fileTypes = next.fileTypes;
							server.error = next.error;
						}
						const event: LspStartupEvent = {
							type: "completed",
							servers: result.servers,
						};
						if (!startupQuiet) eventBus.emit(LSP_STARTUP_EVENT_CHANNEL, event);
					} catch (error) {
						const errorMessage = error instanceof Error ? error.message : String(error);
						logger.warn("LSP server warmup failed", { cwd, error: errorMessage });
						for (const server of lspServers ?? []) {
							server.status = "error";
							server.error = errorMessage;
						}
						const event: LspStartupEvent = {
							type: "failed",
							error: errorMessage,
						};
						if (!startupQuiet) eventBus.emit(LSP_STARTUP_EVENT_CHANNEL, event);
					}
				})();
			}
		}

		const startMemoryBackend = async () => {
			const memoryBackend = await resolveMemoryBackend(settings);
			await memoryBackend.start({
				session,
				settings,
				modelRegistry,
				agentDir,
				taskDepth,
				parentHindsightSessionState: options.parentHindsightSessionState,
				parentMnemopiSessionState: options.parentMnemopiSessionState,
				memoryDirectory: memoryDirectoryFor(session.sessionManager.getCwd(), session.getMemoryScope()),
			});
		};

		const runAutoLearnCapture = createAutoLearnCaptureRunner({
			sourceAgent: agent,
			captureTools: autoLearnCaptureTools,
			onPayload,
			onResponse,
			createAgent: captureOptions => {
				const captureModel = captureOptions.initialState?.model;
				const captureSessionId = captureOptions.sessionId;
				if (!captureModel || !captureSessionId) throw new Error("Auto-learn capture identity is incomplete");
				return new Agent({
					...captureOptions,
					cwd: sessionManager.getCwd(),
					cwdResolver: () => sessionManager.getCwd(),
					pauseGate: options.pauseGate,
					convertToLlm: convertToLlmFinal,
					transformContext: async messages => wrapSteeringForModel(messages),
					transformProviderContext: async (context, transformModel) => {
						let transformed = obfuscator ? obfuscateProviderContext(obfuscator, context) : context;
						transformed = clampProviderContextImages(transformed, transformModel);
						transformed = await normalizeProviderContextImagesForModel(transformed, transformModel);
						if (blobBroker) transformed = await blobBroker.decorateContext(transformed, transformModel);
						return transformed;
					},
					thinkingBudgets: agent.thinkingBudgets,
					temperature: agent.temperature,
					topP: agent.topP,
					topK: agent.topK,
					minP: agent.minP,
					presencePenalty: agent.presencePenalty,
					repetitionPenalty: agent.repetitionPenalty,
					serviceTierResolver: agent.serviceTierResolver,
					hideThinkingSummary: agent.hideThinkingSummary,
					maxRetryDelayMs: agent.maxRetryDelayMs,
					kimiApiFormat,
					preferWebsockets: preferOpenAICodexWebsockets,
					getToolContext: toolCall => toolContextStore.getContext(toolCall),
					// The capture replays the primary's prefix under its own transport
					// session: point effort controls at the primary lineage so it shares
					// cached updates without mutating the primary's provider state.
					streamFn: (streamModel, context, streamOptions) =>
						settingsAwareStreamFn(streamModel, context, {
							...streamOptions,
							parentSessionId: session.sessionId,
							parentProviderSessionState: session.providerSessionState,
						}),
					transformToolCallArguments,
					resolveFallbackTool: resolveDeviceTool,
					intentTracing: !!intentField,
					pruneToolDescriptions: inlineToolDescriptors,
					dialect: resolveDialect(settings.get("tools.format"), captureModel),
					abortOnFabricatedToolResult: settings.get("tools.abortOnFabricatedResult"),
					appendOnlyContext: shouldEnableAppendOnlyContext(
						settings.get("provider.appendOnlyContext"),
						captureModel,
					)
						? new AppendOnlyContextManager()
						: undefined,
				});
			},
		});

		// Auto-learn can immediately trigger a private capture after the first real
		// stop. When a memory backend is selected, install that backend's
		// per-session state first so the capture turn's `learn` tool observes the
		// same initialized state as normal memory tools. Other sessions keep memory
		// startup in the background to preserve the existing startup profile.
		//
		// Gated on `autolearn.enabled` to match the tools: `createTools` builds the
		// `learn`/`manage_skill` registry ONCE at session start and no settings
		// change rebuilds it, so installing the controller while disabled would let a
		// mid-session enable fire a nudge pointing at tools the session never built.
		// Activation is therefore a session-start decision for BOTH the controller
		// and the tools; the fire-time re-check in `#onAgentEnd` still handles a
		// mid-session DISABLE. The subscription lives for the session's lifetime; the
		// reference is intentionally discarded (the listener retains it).
		if (!restrictToolNames) {
			if (settings.get("autolearn.enabled") && taskDepth === 0) {
				await logger.time("startMemoryStartupTask", startMemoryBackend);
				new AutoLearnController({
					session,
					settings,
					capture: content => session.runAutolearnCapture(signal => runAutoLearnCapture(content, signal)),
				});
			} else {
				void logger.time("startMemoryStartupTask", startMemoryBackend);
			}
		}

		// MCP manager wiring has two ownership models:
		//   * Single-slot callbacks (tools/prompts/resources changed) — exactly one
		//     owner per manager. When reusing a parent's manager (subagent path,
		//     see task/executor.ts), the parent already owns these slots so we
		//     MUST NOT overwrite them. Guarded by `!options.mcpManager`.
		//   * Notification listener — multi-listener by design. Every session with
		//     an MCP manager (fresh OR reused) needs its own bridge to its own
		//     `extensionRunner` so extensions loaded in that session receive frames.
		//     Guarded only by `mcpManager` (see the second `if` below).
		if (mcpManager && !options.mcpManager) {
			mcpManager.setOnToolsChanged(async tools => {
				try {
					await session.refreshMCPTools(tools);
				} catch (error) {
					logger.warn("MCP tool refresh failed", {
						error: error instanceof Error ? error.message : String(error),
					});
				}
			});
			// Wire prompt refresh → rebuild MCP prompt slash commands
			mcpManager.setOnPromptsChanged(serverName => {
				const promptCommands = buildMCPPromptCommands(mcpManager);
				session.setMCPPromptCommands(promptCommands);
				logger.debug("MCP prompt commands refreshed", { path: `mcp:${serverName}` });
			});
			const notificationDebounceTimers = new Map<string, Timer>();
			const clearDebounceTimers = () => {
				for (const timer of notificationDebounceTimers.values()) clearTimeout(timer);
				notificationDebounceTimers.clear();
			};
			postmortem.register("mcp-notification-cleanup", clearDebounceTimers);
			mcpManager.setOnResourcesChanged((serverName, uri) => {
				logger.debug("MCP resources changed", { path: `mcp:${serverName}`, uri });
				if (!settings.get("mcp.notifications")) return;
				const debounceMs = settings.get("mcp.notificationDebounceMs");
				const key = `${serverName}:${uri}`;
				const existing = notificationDebounceTimers.get(key);
				if (existing) clearTimeout(existing);
				notificationDebounceTimers.set(
					key,
					setTimeout(() => {
						notificationDebounceTimers.delete(key);
						// Re-check: user may have disabled notifications during the debounce window
						if (!settings.get("mcp.notifications")) return;
						session.yieldQueue.enqueue<McpNotificationEntry>("mcp-notification", { serverName, uri });
					}, debounceMs),
				);
			});
		}

		if (mcpManager) {
			// Bridge server-initiated notifications to this session's extension
			// handlers. Multi-listener registration: fresh-manager and reused-manager
			// sessions both install their own listener here, so a subagent's
			// extensions get frames even though the parent owns the single-slot
			// tool/prompt/resource callbacks above. MCPManager fires known
			// list/update refreshes internally, then invokes all registered
			// listeners with (server, method, params) for every frame (including
			// server-custom methods). Two-layer buffering protects the startup
			// race: MCPManager buffers frames received before the first
			// `addNotificationListener` subscriber (drains here); ExtensionRunner
			// buffers frames received before `initialize()` and drains them on
			// init. Both drop-oldest under pressure at cap 100.
			unsubscribeMcpNotifications = mcpManager.addNotificationListener((server, method, params) => {
				void extensionRunner.emitMcpNotification({ server, method, params });
			});
			// postmortem.register returns a cancel function; capture it so explicit
			// session.dispose can remove this from the global list (see finally above).
			unregisterMcpPostmortem = postmortem.register("mcp-notification-listener-cleanup", () =>
				unsubscribeMcpNotifications?.(),
			);
		}

		startDeferredMCPDiscovery?.(session);

		// `session_start` fires HERE — the session is fully constructed, so an
		// extension handler sees a complete `ExtensionContext` (modelRegistry,
		// sessionManager, settings) rather than a half-built one.
		//
		// Nothing emitted this event before, even though the type existed and
		// `pi.on("session_start", …)` type-checked. The failure mode was silent:
		// the handler simply never ran, so a plugin had no way to reach the
		// context until a turn happened to fire a tool event.
		await emitSessionStartEvent(extensionRunner, { agentId: session.getAgentId(), source: "main" });
		// Session-scoped prompt contributions register in `session_start`; the
		// base prompt assembled during construction predates them, so rebuild it
		// once so the live session starts with every host section. The applied
		// tool signature stays unset: no activation has run through the tool
		// slate yet, and a later registration must still trigger its own rebuild.
		await session.refreshBaseSystemPrompt({ preserveToolSignature: true });
		return {
			session,
			extensionsResult,
			promptHost,
			setToolUIContext,
			setConnectorRequests,
			setClientIntrospect,
			setProjectPromptOverlay,
			mcpManager,
			modelFallbackMessage,
			lspServers,
			eventBus,
		};
	} catch (error) {
		// Release the subscription if the throw happened after install but before the
		// dispose-wrap took ownership. Idempotent with dispose() — Set.delete is a no-op
		// for already-removed listeners.
		unsubscribeCredentialDisabled?.();
		try {
			await unmountCordisPreset();
			if (hasSession) {
				await session.dispose();
				if (hasRegistered) unregisterUnlessParked();
			} else {
				// Reclaim the singleton first: registry teardown is best-effort and a
				// throw there must not strand a manager no session owns.
				if (asyncJobManager) {
					if (AsyncJobManager.instance() === asyncJobManager) {
						AsyncJobManager.setInstance(undefined);
					}
					await asyncJobManager.dispose({ timeoutMs: 3_000 });
				}
				if (hasRegistered) unregisterUnlessParked();
				await releaseComputerSessionsForOwner(evalKernelOwnerId);
				await disposeKernelSessionsByOwner(evalKernelOwnerId);
				await disposeRubyKernelSessionsByOwner(evalKernelOwnerId);
				await disposeJuliaKernelSessionsByOwner(evalKernelOwnerId);
				await disposeVmContextsByOwner(evalKernelOwnerId);
				if (ownsAuthStorage) authStorage.close();
			}
		} catch (cleanupError) {
			logger.warn("Failed to clean up createAgentSession resources after startup error", {
				error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
			});
		}
		// A failed startup must never leave a process-global manager that no live
		// session owns: the next top-level session would then skip creating one
		// (the instance() guard) and route its jobs into a dead owner.
		if (asyncJobManager && AsyncJobManager.instance() === asyncJobManager) {
			AsyncJobManager.setInstance(undefined);
		}
		throw error;
	}
}

/**
 * Best-effort preconnect to the model's API host. Bun's `fetch.preconnect`
 * primes DNS + TCP + TLS + H2 so the first real request reuses the warm
 * connection. Errors are swallowed: preconnect is an optimization, never a
 * hard dependency.
 */
function preconnectModelHost(baseUrl: string | undefined): void {
	if (!baseUrl) return;
	const preconnect = (globalThis.fetch as typeof fetch & { preconnect?: (url: string) => void }).preconnect;
	if (typeof preconnect !== "function") return;
	try {
		preconnect(baseUrl);
	} catch {
		// Best effort.
	}
}
