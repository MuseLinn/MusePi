/**
 * Extension system types.
 *
 * Extensions are TypeScript modules that can:
 * - Subscribe to agent lifecycle events
 * - Register LLM-callable tools
 * - Register commands, keyboard shortcuts, and CLI flags
 * - Interact with the user via UI primitives
 *
 * 能力缝声明（M2-2.4，索引：docs/capability-seams.md「扩展 API（register* 面）」）：
 * - 名称+ns：`ExtensionAPI`（pi 对象，extension-module 加载期注入；新增面
 *   `config`（manifest 声明式配置读取，2026-09-30，extensions-dev.md §13））。
 * - 输入：扩展 factory 的注册调用。规范入口是 `ctx.*` 命名空间
 *   （`ctx.tools.register` / `ctx.commands.register` / `ctx.slots.register` /
 *   `ctx.systemPrompt.section` / `ctx.rpc.register` / `ctx.settings.register` 等）；
 *   平铺的 `registerTool/registerCommand/registerComponent/...` 只作为 legacy
 *   兼容别名保留。运行时查询走 `getFlag/config.get/config.getAll`。
 * - 输出：进程内注册表（extension 对象的 Map/数组）+ `extensions.list` /
 *   会话工具/命令/GUI 槽位挂载/声明式配置管理页（config+resources 经
 *   extensions.list 下发）。
 * - 生命周期：随扩展加载注册、reload/unload 按来源整源清除；config 读面
 *   每次现读存储（restart=none 立即可见），清单 meta 按 API 实例缓存。
 * - 启停：默认走覆盖层（disabledExtensions）；`--no-extensions` 全关。
 * - 冲突：同 kind 同名 last-wins 或抛错（各 register* 自带防撞契约）；
 *   config 键空间与 disabledExtensions 一致（包名，见 pluginEntryId），
 *   未声明键写入被 extensions.setConfig 拒绝。
 * - 检视入口：docs/extensions-dev.md（开发规范，§13 = 插件清单配置）。
 */

import type { Context as CordisContext } from "@deepseek-ai/cordis";
import type { type as ArkType } from "@musepi/musepi-type";
import type * as TypeBox from "@musepi/musepi-type/typebox";
import type * as zod from "@musepi/musepi-type/zod";
import type {
	AgentMessage,
	AgentToolResult,
	AgentToolUpdateCallback,
	ThinkingLevel,
	ToolApproval,
	ToolLoadMode,
} from "@musepi/pi-agent-core";
import type { CompactionResult } from "@musepi/pi-agent-core/compaction";
import type {
	Api,
	AssistantMessageEvent,
	AssistantMessageEventStream,
	GenerateContext,
	ImageContent,
	Model,
	ModelSpec,
	ProviderResponseMetadata,
	ServiceTier,
	ServiceTierByFamily,
	ServiceTierFamily,
	SimpleStreamOptions,
	Static,
	TextContent,
	TSchema,
	VideoContent,
} from "@musepi/pi-ai";
import type { OAuthCredentials, OAuthLoginCallbacks } from "@musepi/pi-ai/oauth/types";
import type {
	AutocompleteItem,
	AutocompleteProvider,
	Component,
	ComposerStyle,
	EditorTheme,
	KeyId,
	OverlayHandle,
	OverlayOptions,
	TUI,
} from "@musepi/pi-tui";
import type { logger as PiLogger } from "@musepi/pi-utils";
import type { AsyncJobManager } from "../../async/job-manager";
import type { KeybindingsManager } from "../../config/keybindings";
import type { ModelRegistry } from "../../config/model-registry";
import type { SettingCondition } from "../../config/settings-registry";
import type { EditToolDetails } from "../../edit";
import type { PythonResult } from "../../eval/py/executor";
import type { BashResult } from "../../exec/bash-executor";
import type { ExecOptions, ExecResult } from "../../exec/exec";
import type { GoalModeState } from "../../goals/state";
import type * as PiCodingAgent from "../../index";
import type { LocalProtocolOptions } from "../../internal-urls/local-protocol";
import type { MCPServerConfig } from "../../mcp/types";
import type { MemoryRuntimeContext } from "../../memory-backend";
import type { MemoryBackendProvider } from "../../memory-backend/providers";
import type { CustomEditor } from "../../modes/components/custom-editor";
import type { PresetPluginRow } from "../../presets/resolve";
import type { PromptHostSurface, ScopedPromptHostLedger } from "../../prompts/host";
import type { PromptText } from "../../prompts/registry";
import type { Theme } from "../../render/theme/theme";
import type { AsyncJobSnapshot } from "../../session/agent-session";
import type { CompactMode } from "../../session/compact-modes";
import type { CompactionMethodProvider } from "../../session/compaction-method-provider";
import type { CompactionThresholdStrategy } from "../../session/compaction-threshold-strategy";
import type { CustomMessage, CustomMessagePayload } from "../../session/messages";
import type { ReadonlySessionManager, SessionManager } from "../../session/session-manager";
import type { AgentDefinition, SubagentDefinition } from "../../task/types";
import type {
	BashToolDetails,
	BashToolInput,
	GlobToolDetails,
	GlobToolInput,
	GrepToolDetails,
	GrepToolInput,
	ReadToolDetails,
	ReadToolInput,
	WriteToolInput,
} from "../../tools";
import type { ApprovalMode } from "../../tools/approval";
import type { FileDeleteFallbackHandler, FileWriteFallbackHandler } from "../../tools/file-write-fallback";
import type { TodoPhase } from "../../tools/todo";
import type { EventBus } from "../../utils/event-bus";
import type { SearchProviderDescriptor } from "../../web/search/registry";
import type { ExtensionDestination } from "../destinations";
import type { PluginAPI } from "../plugins/api";
import type { HmrChange, HmrRestartRequirement } from "../plugins/hmr/service";
import type { SessionServiceLedger } from "../plugins/runtime/session-loader";
import type {
	AgentEndEvent,
	AgentStartEvent,
	AutoCompactionEndEvent,
	AutoCompactionStartEvent,
	AutoRetryEndEvent,
	AutoRetryStartEvent,
	CacheWarmingDecisionEvent,
	CacheWarmingDecisionEventResult,
	ContextEvent,
	GoalUpdatedEvent,
	RetryFallbackAppliedEvent,
	RetryFallbackSucceededEvent,
	SessionBeforeBranchEvent,
	SessionBeforeBranchResult,
	SessionBeforeCompactEvent,
	SessionBeforeCompactResult,
	SessionBeforeSwitchEvent,
	SessionBeforeSwitchResult,
	SessionBeforeTreeEvent,
	SessionBeforeTreeResult,
	SessionBranchEvent,
	SessionCompactEvent,
	SessionCompactingEvent,
	SessionCompactingResult,
	SessionEvent,
	SessionShutdownEvent,
	SessionStartEvent,
	SessionStopEvent,
	SessionStopEventResult,
	SessionSwitchEvent,
	SessionTreeEvent,
	TodoReminderEvent,
	ToolCallEventResult,
	ToolResultEventResult,
	TtsrTriggeredEvent,
	TurnEndEvent,
	TurnStartEvent,
} from "../shared-events";
import type { SlashCommandInfo } from "../slash-commands";
import type { ScheduleCreate, ScheduleRecord, ScheduleUpdate } from "./schedule";
import type { UrlSchemeDefinition } from "./url-schemes";
import type { PluginWebRouteRequest, ScopedWebRoute } from "./web-route-scope";
import type { ExtensionMarkdownBlock, ExtensionWidget } from "./widget-types";

export type { OverlayHandle, OverlayOptions } from "@musepi/pi-tui";
export type { AppKeybinding, KeybindingsManager } from "../../config/keybindings";
export type { ExecOptions, ExecResult } from "../../exec/exec";
export type { AgentToolResult, AgentToolUpdateCallback };

// ============================================================================
// UI GenerateContext
// ============================================================================

export interface ExtensionUISelectOption {
	label: string;
	description?: string;
}

export type ExtensionUISelectItem = string | ExtensionUISelectOption;

export interface ExtensionAskDialogOption {
	label: string;
	description?: string;
	preview?: string;
}

export interface ExtensionAskDialogQuestion {
	id: string;
	question: string;
	header?: string;
	options: ExtensionAskDialogOption[];
	multi?: boolean;
	recommended?: number;
}

export interface ExtensionAskDialogResultItem {
	id: string;
	question: string;
	options: string[];
	multi: boolean;
	selectedOptions: string[];
	customInput?: string;
	note?: string;
	timedOut?: boolean;
}

export interface ExtensionAskDialogSubmitResult {
	kind: "submit";
	results: ExtensionAskDialogResultItem[];
}

/** Chat-redirect result: the user chose "Chat about this" instead of
 *  answering. Distinct from `undefined` (cancel) so AskTool can hand off to
 *  the chat loop rather than aborting. */
export interface ExtensionAskDialogChatResult {
	kind: "chat";
}

export type ExtensionAskDialogResult = ExtensionAskDialogSubmitResult | ExtensionAskDialogChatResult;

export function getExtensionUISelectOptionLabel(option: ExtensionUISelectItem): string {
	return typeof option === "string" ? option : option.label;
}

/**
 * UI dialog options for extensions.
 */
export interface ExtensionUIDialogOptions {
	signal?: AbortSignal;
	timeout?: number;
	/**
	 * What this dialog is FOR, when the caller knows.
	 *
	 * A host used to tell an approval apart from any other select by looking for
	 * the labels "Approve"/"Deny". That made the localisation of those labels a
	 * breaking change: the same dialog, translated, became an "ask" and the
	 * approval never resolved. The purpose is data, not text.
	 */
	purpose?: "approval";
	/** Invoked when the UI times out while waiting for a selection/input */
	onTimeout?: () => void;
	/** Invoked when the UI-managed timeout countdown starts */
	onTimeoutStart?: () => void;
	/** Invoked when user input resets a UI-managed timeout countdown */
	onTimeoutReset?: () => void;
	/** Initial cursor position for select dialogs (0-indexed) */
	initialIndex?: number;
	/** Render an outlined list for select dialogs */
	outline?: boolean;
	/** Invoked when user presses left arrow in select dialogs */
	onLeft?: () => void;
	/** Invoked when user presses right arrow in select dialogs */
	onRight?: () => void;
	/** Invoked when user presses the external editor shortcut in select dialogs */
	onExternalEditor?: () => void;
	/** Optional footer hint text rendered by interactive selector */
	helpText?: string;
	/** Render a leading radio/checkbox marker before each markable option in
	 *  select dialogs (matches the ask transcript). "radio" fills the cursor row
	 *  for single-choice; "checkbox" reflects `checkedIndices` per row for
	 *  multi-select. Options beyond `markableCount` keep the plain cursor. */
	selectionMarker?: "radio" | "checkbox";
	/** For `selectionMarker: "checkbox"`: option indices currently checked. */
	checkedIndices?: readonly number[];
	/** Number of leading options that receive a selection marker; the remaining
	 *  trailing options (e.g. "Other"/"Done" actions) keep the plain cursor.
	 *  Defaults to all options when `selectionMarker` is set. */
	markableCount?: number;
}

/** Raw terminal input listener for extensions. */
export type TerminalInputHandler = (data: string) => { consume?: boolean; data?: string } | undefined;

export type WidgetPlacement = "aboveEditor" | "belowEditor";

export interface ExtensionWidgetOptions {
	placement?: WidgetPlacement;
}

export type ExtensionUiComponent = Component & { dispose?(): void };
export type ExtensionUiComponentFactory = (tui: TUI, theme: Theme) => ExtensionUiComponent;
export type ExtensionWidgetContent = string[] | ExtensionUiComponentFactory | undefined;

/** Options for `ExtensionUIContext.custom()` (overlay rendering of a custom component). */
export interface ExtensionCustomOptions {
	/** Render the component as an overlay over the transcript instead of replacing the editor area. */
	overlay?: boolean;
	/** Static or lazily resolved overlay positioning/sizing options forwarded to `showOverlay`. */
	overlayOptions?: OverlayOptions | (() => OverlayOptions);
	/** Invoked with the overlay handle once the overlay is created (overlay mode only). */
	onHandle?: (handle: OverlayHandle) => void;
	/** Abort the custom UI and reject its promise. */
	signal?: AbortSignal;
}

/** Wrap the current autocomplete provider with additional behavior (pi-compatible). */
export type AutocompleteProviderFactory = (current: AutocompleteProvider) => AutocompleteProvider;

/**
 * UI context for extensions to request interactive UI.
 * Each mode (interactive, RPC, print) provides its own implementation.
 */
// fallow-ignore-next-line code-duplication
// Parallel to HookUIContext: extensions expose a strictly larger UI surface
// (custom editor component, header/footer, widgets, theming, terminal input)
// and may be invoked from event handlers that have already taken the agent
// loop's lock — hooks intentionally cannot.
export interface ExtensionUIContext {
	/** True when selector timeouts start only after the dialog is presented. */
	timeoutStartsOnPresentation?: boolean;
	/** This host can answer a held `widget` page through `widget.answer`
	 *  (the desktop/web GUI). Absent in the TUI, which cannot render a page. */
	widgetAnswers?: boolean;
	/**
	 * Let the host's approval model grade a tool call before it becomes a card.
	 *
	 * Only the daemon bridge implements this, and the wrapper only asks when the
	 * session runs `tools.approvalMode: review`. `allow` and `reject` are the
	 * host's own verdicts (the model proposes, the risk matrix decides);
	 * `manual` means the review could not conclude and the ordinary card must
	 * open. A host that cannot review simply omits the method, which reads as
	 * `manual` — the wrapper never treats a missing reviewer as an approval.
	 */
	reviewApproval?(input: {
		tool: string;
		args: unknown;
		/** The rendered approval prompt body, for the reviewer's context. */
		prompt: string;
		reason?: string;
		signal?: AbortSignal;
	}): Promise<{ decision: "allow" | "reject" | "manual"; reasonCode: string; reason: string }>;
	/** Show a selector and return the selected label, even when an option also includes a description. */
	select(
		title: string,
		options: ExtensionUISelectItem[],
		dialogOptions?: ExtensionUIDialogOptions,
	): Promise<string | undefined>;

	/** Show a confirmation dialog. */
	confirm(title: string, message: string, dialogOptions?: ExtensionUIDialogOptions): Promise<boolean>;

	/** Show a text input dialog. */
	input(title: string, placeholder?: string, dialogOptions?: ExtensionUIDialogOptions): Promise<string | undefined>;

	/** Show the rich ask dialog when the interactive TUI surface is available. */
	askDialog?(
		questions: ExtensionAskDialogQuestion[],
		dialogOptions?: ExtensionUIDialogOptions,
	): Promise<ExtensionAskDialogResult | undefined>;

	/** Show a notification to the user. */
	notify(message: string, type?: "info" | "warning" | "error"): void;

	/** Publish a notification that can carry a headline, technical details and
	 *  a retraction key. Hosts that only render plain notices fall back to
	 *  `notify`'s shape. */
	notifyRich?(notice: {
		level: "info" | "warning" | "error";
		title?: string;
		message: string;
		details?: string;
		key?: string;
		/** WHO raised it, when the producer can say. Hosts that know the origin
		 *  from the key leave it out and derive it themselves. */
		origin?: string;
		/** Urgency tier, independent of `level` (which is severity). */
		priority?: "critical" | "default" | "passive";
		/** Notes sharing this collapse together in the feed. */
		group?: string;
		/** In-app deep link the note offers; hosts validate it before use. */
		url?: string;
		/** Inline buttons the note offers. */
		actions?: { id: string; label: string; url?: string }[];
	}): void;

	/** Retract a notice published with `notifyRich(…, { key })`. */
	dismissNotice?(key: string): void;

	/** Listen to raw terminal input (interactive mode only). Returns an unsubscribe function. */
	onTerminalInput(handler: TerminalInputHandler): () => void;

	/** Set status text in the footer/status bar. Pass undefined to clear. */
	setStatus(key: string, text: string | undefined): void;

	/** Set the working/loading message shown during streaming. Call with no argument to restore default. */
	setWorkingMessage(message?: string): void;

	/** Set a widget to display above or below the editor. Accepts string array or component factory. */
	setWidget(key: string, content: ExtensionWidgetContent, options?: ExtensionWidgetOptions): void;

	/** Set a custom footer component, or undefined to restore the built-in footer. */
	setFooter(factory: ExtensionUiComponentFactory | undefined): void;

	/** Set a custom header component, or undefined to restore the built-in header. */
	setHeader(factory: ExtensionUiComponentFactory | undefined): void;

	/** Set the terminal window/tab title. */
	setTitle(title: string): void;

	/** Show a custom component with keyboard focus. */
	custom<T>(
		factory: (
			tui: TUI,
			theme: Theme,
			keybindings: KeybindingsManager,
			done: (result: T) => void,
		) => ExtensionUiComponent | Promise<ExtensionUiComponent>,
		options?: ExtensionCustomOptions,
	): Promise<T>;

	/** Set the text in the core input editor. */
	setEditorText(text: string): void;

	/**
	 * Paste text into the core input editor.
	 *
	 * Interactive mode should route through the editor's paste handling (e.g. large paste markers).
	 * Non-interactive modes may fall back to replacing the editor text.
	 */
	pasteToEditor(text: string): void;

	/** Get the current text from the core input editor. */
	getEditorText(): string;

	/** Show a multi-line editor for text editing. */
	editor(
		title: string,
		prefill?: string,
		dialogOptions?: ExtensionUIDialogOptions,
		editorOptions?: { promptStyle?: boolean },
	): Promise<string | undefined>;

	/**
	 * Stack additional autocomplete behavior on top of the built-in provider
	 * (pi-compatible). Interactive mode rebuilds the editor's provider through
	 * every registered factory, in registration order; headless modes (print,
	 * RPC, ACP, subagents) accept and ignore the factory.
	 */
	addAutocompleteProvider(factory: AutocompleteProviderFactory): void;

	/**
	 * Set a custom editor component via factory function, or `undefined` to restore the default editor.
	 *
	 * The factory must return a {@link CustomEditor} subclass. Plain `EditorComponent`/`Editor`
	 * instances do not implement the action-keys, escape callbacks, and custom-key-handler surface
	 * required by interactive mode.
	 */
	setEditorComponent(
		factory: ((tui: TUI, theme: EditorTheme, keybindings: KeybindingsManager) => CustomEditor) | undefined,
	): void;

	/** Get the current theme for styling. */
	readonly theme: Theme;

	/** Get all available themes with names and paths. */
	getAllThemes(): Promise<{ name: string; path: string | undefined }[]>;

	/** Load a theme by name without switching to it. */
	getTheme(name: string): Promise<Theme | undefined>;

	/** Set the current theme by name or Theme object. */
	setTheme(theme: string | Theme): Promise<{ success: boolean; error?: string }>;

	/** Get current tool output expansion state. */
	getToolsExpanded(): boolean;

	/** Set tool output expansion state. */
	setToolsExpanded(expanded: boolean): void;
}

/** Visual composer style and selector copy registered by an extension. */
export interface ComposerShapeDefinition {
	/** User-facing name shown in composer-shape selectors. */
	label: string;
	/** Optional detail shown under the selector label. */
	description?: string;
	/** Renderer contract; its id becomes the persisted `composer.shape` value. */
	style: ComposerStyle;
}

// ============================================================================
// Extension GenerateContext
// ============================================================================

export interface ContextUsage {
	/** Estimated context tokens. */
	tokens: number;
	contextWindow: number;
	/** GenerateContext usage as percentage of context window. */
	percent: number;
}

export interface CompactOptions {
	onComplete?: (result: CompactionResult) => void;
	onError?: (error: Error) => void;
	/**
	 * Force a one-off compaction mode for this invocation, overriding the
	 * configured `compaction.strategy` / `remoteEnabled` (the `/compact`
	 * subcommands: `soft` | `remote` | `snapcompact`). Omitted = configured behavior.
	 */
	mode?: CompactMode;
	/**
	 * Internal summarizer guidance — piped only to native summarization, never
	 * exposed as `customInstructions` on the `session_before_compact` extension
	 * hook. Used by plan-mode "Approve and compact context" so extensions that
	 * treat `customInstructions` as user focus don't mistake plan-mode
	 * boilerplate for the operator's intent (issue #4359).
	 *
	 * When both `customInstructions` and `internalGuidance` are set, the
	 * summarizer uses `internalGuidance`; the hook still sees only the public
	 * `customInstructions`.
	 */
	internalGuidance?: string;
	/**
	 * Opt out of the post-compaction continuation for this invocation.
	 *
	 * A manual compaction aborts whatever turn is running, so a long tool loop
	 * would otherwise be silently cut in half; the default is therefore to
	 * auto-resume the interrupted turn once the summary commits (matching the
	 * automatic context-full path). Plan mode's "Approve and compact" is the
	 * one caller that wants the turn to stay stopped — it exits plan mode and
	 * hands control back to the user. oh-my-pi #11873.
	 */
	suppressContinuation?: boolean;
}

/**
 * GenerateContext passed to extension event handlers.
 */
// fallow-ignore-next-line code-duplication
// Parallel to HookContext: extensions expose a strictly larger runtime
// surface (model registry, system prompt, shutdown, full session manager
// access). Field overlap is incidental; merging into a base would require
// hooks to widen their public contract.
/**
 * Read-only model query facade exposed at `ctx.models`. Lets an extension select a
 * model the same way core does — list authenticated models, read the session model,
 * resolve a model string or role alias, and compare model families — without reaching
 * into the mutable registry or re-implementing matching/family heuristics.
 */
export interface ExtensionModelQuery {
	/** Authenticated models available this session (the same set `--model` selection sees). */
	list(): Model[];
	/** The current session model, if one is set. */
	current(): Model | undefined;
	/**
	 * Resolve a model string (`provider/id`, bare id) or role alias (`@slow`, a
	 * configured role) to a Model, using the same settings-backed aliases and match
	 * preferences as core selection. Thinking/routing suffixes are accepted and resolved
	 * to the base model (pass effort separately). Returns undefined when nothing matches.
	 */
	resolve(spec: string): Model | undefined;
	/**
	 * Opaque lineage token for "are these the same family?" comparisons — every Claude
	 * point release shares a token, Claude and GPT differ. Backed by catalog canonical
	 * identity. Compare it; do not persist it (the vocabulary tracks new releases).
	 */
	family(model: Model): string;
}

/** Runtime host mode exposed to Pi-compatible extensions. */
export type ExtensionMode = "tui" | "rpc" | "json" | "print";

export interface ExtensionContext {
	/** UI methods for user interaction */
	ui: ExtensionUIContext;
	/** Current run mode. Use `"tui"` to guard terminal-only UI such as custom components. */
	mode: ExtensionMode;
	/** Get current context usage for the active model. */
	getContextUsage(): ContextUsage | undefined;
	/** Get a read-only snapshot of async jobs owned by this session. */
	getAsyncJobSnapshot(): AsyncJobSnapshot | null;
	/**
	 * Live async job manager for registering background jobs. Results route back
	 * to this session's async-result channel when the job is registered with
	 * {@link ExtensionContext.agentId} as ownerId. Undefined when the session has
	 * no job manager (e.g. restricted/headless SDK sessions).
	 */
	asyncJobManager?: AsyncJobManager;
	/** Registry identity of the owning agent (e.g. "Main"), for job ownership. */
	agentId?: string;
	/** Compact the session context (interactive mode shows UI). */
	compact(instructionsOrOptions?: string | CompactOptions): Promise<void>;
	/** Whether UI is available (false in print/RPC mode) */
	hasUI: boolean;
	/** Current working directory */
	cwd: string;
	/** Session manager (read-only) */
	sessionManager: ReadonlySessionManager;
	/** Session settings, for components that gate themselves. */
	settings: { get(key: string): unknown };
	/** Run the idle-maintenance compaction pass for this session. */
	runIdleCompaction?: () => Promise<void>;
	/** Force the active memory backend's consolidation (the `/memory enqueue` pass). */
	runMemoryEnqueue?: () => Promise<void>;
	/** Whether the host's composer holds unsubmitted text (terminal hosts only). */
	hasDraftInput?: () => boolean;
	/** Run one ephemeral side-channel turn over the current conversation. */
	runEphemeralTurn?: (options: {
		promptText: string;
		signal?: AbortSignal;
		modelSource?: "sideChannel" | "session";
	}) => Promise<{ replyText: string }>;
	/** Live goal state, when the host runs goal mode. */
	getGoalModeState?: () => GoalModeState | undefined;
	/** Live todo phases, used as recap anchors. */
	getTodoPhases?: () => TodoPhase[];
	/** Persist an idle recap outside the transcript and model context. */
	recordRecap?: (reply: string) => void;
	/** Present an idle recap; formatting and truncation belong to the host. */
	showRecap?: (reply: string) => void;
	/** Offer a predicted next message in the host's composer. Hosts without a
	 *  composer (print/RPC/TUI) omit it, and the suggestion path then stays idle. */
	showSuggestion?: (suggestion: string) => void;
	/** True when no turn, compaction, queued message, or background delivery is pending. */
	isSettled?: () => boolean;
	/** Append one durable custom entry to the session journal. */
	appendCustomEntry?: (customType: string, data?: unknown) => string;
	/** Materialize the journal before writing so the entry has a file to land in. */
	ensureSessionOnDisk?: () => Promise<void>;
	/** Flush the journal after a durable write. */
	flushSession?: () => Promise<void>;
	/** Model registry for API key resolution */
	modelRegistry: ModelRegistry;
	/** Calling session's `local://` root mapping for external tool bridges. */
	localProtocolOptions?: LocalProtocolOptions;
	/** Current model (may be undefined) */
	model: Model | undefined;
	/** Read-only model query facade: list / current / resolve / family. */
	models: ExtensionModelQuery;
	/** Whether the agent is idle (not streaming) */
	isIdle(): boolean;
	/** Abort the current agent operation */
	abort(): void;
	/** Whether there are queued messages waiting */
	hasPendingMessages(): boolean;
	/** Widget types contributed by loaded extensions (registerWidget). Tools
	 *  that validate card types merge these over the built-in table. */
	getRegisteredWidgets?(): ExtensionWidget[];

	getRegisteredMarkdownBlocks?(): ExtensionMarkdownBlock[];
	/** Gracefully shutdown and exit. */
	shutdown(): void;
	/** Get the current effective system prompt. */
	getSystemPrompt(): string[];
	/** Structured memory runtime for status/search/save across the configured backend. */
	memory?: MemoryRuntimeContext;
	/**
	 * Schedule a repeating callback whose throws are contained. Unlike raw
	 * `setInterval`, a synchronous throw or rejected promise from `callback` is
	 * logged and surfaced through the extension error channel instead of
	 * escaping as a process-fatal `uncaughtException` — one misbehaving timer
	 * can no longer take down the whole session. The handle is `unref`'d and
	 * cleared automatically on `session_shutdown`. Prefer this over raw
	 * `setInterval` for any extension background work.
	 */
	setInterval(callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]): Timer;
	/**
	 * Schedule a one-shot callback whose throws are contained, mirroring
	 * {@link setInterval}. Cleared automatically on `session_shutdown` if it has
	 * not yet fired.
	 */
	setTimeout(callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]): Timer;
	/** Clear a timer scheduled via {@link setInterval} or {@link setTimeout}. */
	clearTimer(timer: Timer): void;
	/**
	 * Register an MCP server with the session (one plugin per server
	 * parity at session scope).
	 *
	 * The config passes the manager's own validation; tools from the server
	 * arrive through the normal refresh and inherit the session's MCP
	 * approval machinery. Names must be non-empty; a name already connected
	 * with an identical config re-registers as a no-op (hot reload is safe),
	 * while a differently-configured live name fails as a conflict instead
	 * of hijacking it. Unload with {@link unregisterMcpServer}; whatever is
	 * still owned disconnects on session shutdown.
	 */
	registerMcpServer(name: string, config: MCPServerConfig): Promise<{ name: string }>;
	/** Disconnect a server registered through {@link registerMcpServer}.
	 * Resolves false for names this session never registered. */
	unregisterMcpServer(name: string): Promise<boolean>;
	/**
	 * Register a subagent type for this session's task tool.
	 *
	 * The definition is everything an agent markdown file carries minus
	 * provenance (`source` is always `"extension"`). Resolution consults
	 * registered types before filesystem discovery, so an explicit
	 * registration wins over a same-named file; re-registering a name
	 * replaces it (hot reload safe). Unload with
	 * {@link unregisterSubagent}; the map dies with the session.
	 */
	registerSubagent(def: SubagentDefinition): { name: string };
	/** Remove a type registered through {@link registerSubagent}.
	 * Resolves false for unknown names. */
	unregisterSubagent(name: string): boolean;
	/**
	 * Register an internal-URL scheme for this session: new `scheme://`
	 * namespaces for read, write and completion.
	 *
	 * Schemes already handled — built-ins or another party's — fail instead
	 * of hijacking; re-registering our own installed handler replaces it
	 * (hot reload safe). Unload with {@link unregisterUrlScheme}; whatever
	 * is still owned is removed on session shutdown, but only while it is
	 * still ours (a slot someone else overwrote is left alone).
	 */
	registerUrlScheme(def: UrlSchemeDefinition): { scheme: string };
	/** Remove a scheme registered through {@link registerUrlScheme}.
	 * Resolves false for names this session never registered. */
	unregisterUrlScheme(scheme: string): boolean;
	/**
	 * Session-scoped reminders.
	 *
	 * One-shots (`afterSeconds`/`at`) fire once and are consumed; `everySeconds`
	 * recurs until deleted. Firing delivers the prompt into this session as a
	 * follow-up user turn. Records live and die with the session — they are
	 * never persisted, so a closed session drops its reminders. Durable,
	 * cross-restart schedules belong to daemon cron, not here.
	 */
	schedule: {
		create(input: ScheduleCreate): ScheduleRecord;
		list(): ScheduleRecord[];
		update(id: string, patch: ScheduleUpdate): ScheduleRecord;
		delete(id: string): boolean;
	};
	/**
	 * Run the NATIVE built-in implementation of the tool this handler re-registered, with `params`,
	 * and return its result. Lets a tool that re-registers a built-in (e.g. wrapping `write` to add
	 * logging or a policy check) delegate to the original instead of reimplementing it — the native
	 * tool performs its own side effects and internal bookkeeping.
	 *
	 * Delegation is same-tool only: it invokes the built-in of the SAME name as the registering tool,
	 * never an arbitrary target, so it cannot escalate past the approval already granted for this
	 * call. Present only when a native built-in of that name exists (undefined otherwise, e.g. for a
	 * net-new tool that shadows no built-in). Recursion is depth-guarded per call chain.
	 */
	invokeTool?<TDetails = unknown>(
		params: Record<string, unknown>,
		options?: { signal?: AbortSignal; onUpdate?: AgentToolUpdateCallback<TDetails> },
	): Promise<AgentToolResult<TDetails>>;
}

/**
 * Extended context for command handlers.
 * Includes session control methods only safe in user-initiated commands.
 */
// fallow-ignore-next-line code-duplication
// Parallel to HookCommandContext: same method names, different invariants —
// extension commands additionally permit `switchSession` and `reload`,
// which hooks must not call to avoid deadlocking the agent loop.
export interface ExtensionCommandContext extends ExtensionContext {
	/** Get current context usage for the active model. */
	getContextUsage(): ContextUsage | undefined;

	/** Wait for the agent to finish streaming */
	waitForIdle(): Promise<void>;

	/** Start a new session, optionally with initialization. */
	newSession(options?: {
		parentSession?: string;
		setup?: (sessionManager: SessionManager) => Promise<void>;
	}): Promise<{ cancelled: boolean }>;

	/** Branch from a specific entry, creating a new session file. */
	branch(entryId: string): Promise<{ cancelled: boolean }>;

	/** Navigate to a different point in the session tree. */
	navigateTree(targetId: string, options?: { summarize?: boolean }): Promise<{ cancelled: boolean }>;

	/** Switch to a different session file. */
	switchSession(sessionPath: string): Promise<{ cancelled: boolean }>;

	/** Reload the current session/runtime state. */
	reload(): Promise<void>;

	/** Compact the session context (interactive mode shows UI). */
	compact(instructionsOrOptions?: string | CompactOptions): Promise<void>;
}

// ============================================================================
// Tool Types
// ============================================================================

/** Rendering options for tool results */
export interface ToolRenderResultOptions {
	/** Whether the result view is expanded */
	expanded: boolean;
	/** Whether this is a partial/streaming result */
	isPartial: boolean;
	/** Current spinner frame index for animated elements (optional) */
	spinnerFrame?: number;
}

/** Session event for tool onSession lifecycle */
export interface ToolSessionEvent {
	/** Reason for the session event */
	reason: "start" | "switch" | "branch" | "tree" | "shutdown";
	/** Previous session file path, or undefined for "start" and "shutdown" */
	previousSessionFile: string | undefined;
}

/**
 * Settings surface a registered tool may consult.
 *
 * Deliberately narrow: a tool decides whether it belongs in a session, not how
 * settings work. The real `Settings` object satisfies it structurally.
 */
export interface ToolEnablementSettings {
	get(key: string): unknown;
}

/** What a tool's {@link ToolDefinition.enabled} gate receives. */
export interface ToolEnablementContext {
	settings: ToolEnablementSettings;
}

/**
 * Tool definition for registerTool().
 */
export interface ToolDefinition<TParams extends TSchema = TSchema, TDetails = unknown> {
	/** Tool name (used in LLM tool calls) */
	name: string;
	/** Human-readable label for UI */
	label: string;
	/** Description for LLM */
	description: string;
	/** Parameter schema (Zod, or TypeBox for legacy/extension compat). */
	parameters: TParams;
	/** If true, tool is excluded unless explicitly listed in --tools or agent's tools field */
	hidden?: boolean;
	/** If true, tool is registered but not auto-included in the initial active set.
	 *  The registering extension is responsible for activating/deactivating it via setActiveTools(). */
	defaultInactive?: boolean;
	/** How this tool is presented when enabled. See {@link ToolLoadMode}. Extension tools default to `"discoverable"`; set `"essential"` to stay top-level. */
	loadMode?: ToolLoadMode;
	/** If true, tool may stage deferred changes that require explicit resolve/discard. */
	deferrable?: boolean;
	/**
	 * Session gate, consulted where a session assembles its registered tools.
	 * Return `false` to leave this tool out of that session's slate entirely —
	 * a plugin that ships an on/off switch keeps honouring it now that its tool
	 * is an extension registration rather than a built-in factory.
	 */
	enabled?(context: ToolEnablementContext): boolean;
	/** Tool approval tier. Defaults to `"exec"` when omitted.
	 *  `"read"`: read-only operations. `"write"`: mutations. `"exec"`: code execution. */
	approval?: ToolApproval;
	/** Structured-output strict grammar opt-in/out. `false` is meaningful: OpenAI-family
	 *  serializers preserve an explicit `strict: false` on the wire (#4336/#4340). */
	strict?: boolean;
	/** MCP server name for discovery/search metadata when this tool fronts an MCP server. */
	mcpServerName?: string;
	/** Original MCP tool name for discovery/search metadata. */
	mcpToolName?: string;
	/** Execute the tool. */
	execute(
		toolCallId: string,
		params: Static<TParams>,
		signal: AbortSignal | undefined,
		onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
		ctx: ExtensionContext,
	): Promise<AgentToolResult<TDetails>>;

	/** Called on session lifecycle events - use to reconstruct state or cleanup resources */
	onSession?: (event: ToolSessionEvent, ctx: ExtensionContext) => void | Promise<void>;

	/** Custom rendering for tool call display */
	renderCall?: (args: Static<TParams>, options: ToolRenderResultOptions, theme: Theme) => Component;

	/** Custom rendering for tool result display */
	renderResult?: (
		result: AgentToolResult<TDetails>,
		options: ToolRenderResultOptions,
		theme: Theme,
		args?: Static<TParams>,
	) => Component;
}

/** Whether a tool's source is scoped to the user, the project, or a transient runtime session. */
export type SourceScope = "user" | "project" | "temporary";

/** Whether a tool's source came from an installed package or a top-level (loose) file. */
export type SourceOrigin = "package" | "top-level";

/**
 * Provenance metadata describing where a registered tool came from. Mirrors the
 * `@earendil-works/pi-coding-agent` `SourceInfo` contract so extensions authored
 * against upstream pi (e.g. gentle-pi) can read `sourceInfo.source` unchanged.
 */
export interface SourceInfo {
	/** Synthetic or on-disk identifier for the tool's origin (e.g. `<builtin:read>`). */
	path: string;
	/** Origin class: `"builtin"`, `"sdk"`, `"mcp"`, or `"extension"`. */
	source: string;
	scope: SourceScope;
	origin: SourceOrigin;
	baseDir?: string;
}

/** Tool metadata returned by {@link ExtensionAPI.getAllTools}: identity, schema, and source provenance. */
export interface ToolInfo {
	name: string;
	description: string;
	parameters: TSchema;
	promptGuidelines?: string[];
	sourceInfo: SourceInfo;
}

// ============================================================================
// Resource Events
// ============================================================================

/** Fired after session_start to allow extensions to provide additional resource paths. */
export interface ResourcesDiscoverEvent {
	type: "resources_discover";
	cwd: string;
	reason: "startup" | "reload";
}

/** Result from resources_discover event handler */
export interface ResourcesDiscoverResult {
	skillPaths?: string[];
	promptPaths?: string[];
	themePaths?: string[];
}

// ============================================================================
// Session Events (shared with hooks subsystem)
// ============================================================================

export type {
	SessionBeforeBranchEvent,
	SessionBeforeCompactEvent,
	SessionBeforeSwitchEvent,
	SessionBeforeTreeEvent,
	SessionBranchEvent,
	SessionCompactEvent,
	SessionCompactingEvent,
	SessionEvent,
	SessionShutdownEvent,
	SessionStartEvent,
	SessionSwitchEvent,
	SessionTreeEvent,
	TreePreparation,
} from "../shared-events";

// ============================================================================
// Agent Events
// ============================================================================

export type { ContextEvent } from "../shared-events";

// ============================================================================
// Cache Warming Events
// ============================================================================

export type {
	CacheWarmingAction,
	CacheWarmingDecision,
	CacheWarmingMode,
	CacheWarmingStatus,
} from "../../session/cache-warmer";
export type { CacheWarmingDecisionEvent, CacheWarmingDecisionEventResult } from "../shared-events";

/** Fired before a provider request is sent. Can replace the payload. */
export interface BeforeProviderRequestEvent {
	type: "before_provider_request";
	payload: unknown;
}

/** Fired after a provider response is received, before its stream body is consumed. */
export interface AfterProviderResponseEvent extends ProviderResponseMetadata {
	type: "after_provider_response";
}

/** Fired after user submits prompt but before agent loop. */
export interface BeforeAgentStartEvent {
	type: "before_agent_start";
	prompt: string;
	images?: ImageContent[];
	systemPrompt: string[];
}

export type {
	AgentEndEvent,
	AgentStartEvent,
	SessionStopEvent,
	SessionStopEventResult,
	TurnEndEvent,
	TurnStartEvent,
} from "../shared-events";

/** Fired when a message starts (user, assistant, or toolResult) */
export interface MessageStartEvent {
	type: "message_start";
	message: AgentMessage;
}

/** Fired during assistant message streaming with token-by-token updates */
export interface MessageUpdateEvent {
	type: "message_update";
	message: AgentMessage;
	assistantMessageEvent: AssistantMessageEvent;
}

/**
 * Fired when a message ends. Notification-only: the message is a detached
 * snapshot, so in-place changes do not rewrite agent or provider context.
 */
export interface MessageEndEvent {
	type: "message_end";
	message: AgentMessage;
}

/** Fired when a tool starts executing */
export interface ToolExecutionStartEvent {
	type: "tool_execution_start";
	toolCallId: string;
	toolName: string;
	args: unknown;
	intent?: string;
}

/** Fired during tool execution with partial/streaming output */
export interface ToolExecutionUpdateEvent {
	type: "tool_execution_update";
	toolCallId: string;
	toolName: string;
	args: unknown;
	partialResult: unknown;
}

/** Fired when a tool finishes executing */
export interface ToolExecutionEndEvent {
	type: "tool_execution_end";
	toolCallId: string;
	toolName: string;
	result: unknown;
	isError: boolean;
}

export type {
	AutoCompactionEndEvent,
	AutoCompactionStartEvent,
	AutoRetryEndEvent,
	AutoRetryStartEvent,
	RetryFallbackAppliedEvent,
	RetryFallbackSucceededEvent,
	TodoReminderEvent,
	TtsrTriggeredEvent,
} from "../shared-events";

/** Fired when AuthStorage automatically soft-disables a credential (e.g. OAuth `invalid_grant`). Not fired for user-initiated `remove()` or duplicate-credential dedup. */
export interface CredentialDisabledEvent {
	type: "credential_disabled";
	/** Provider id whose credential was disabled (e.g. "anthropic"). */
	provider: string;
	/** Verbatim error captured for forensics (truncated upstream). */
	disabledCause: string;
}

// ============================================================================
// MCP Events
// ============================================================================

/**
 * Fired for every JSON-RPC notification received from a connected MCP server,
 * AFTER the runtime's own handling of known list/update methods. Unknown or
 * server-custom methods are delivered too — extensions can bridge them into
 * session behavior by inspecting `method`/`params` and injecting a follow-up
 * via `pi.sendMessage(..., { deliverAs })` or `pi.sendUserMessage(...)`.
 */
export interface McpNotificationEvent {
	type: "mcp_notification";
	/**
	 * Server name as declared in the MCP config (raw, unsanitized). Note this
	 * differs from the sanitized prefix used in `mcp__<sanitized_server>_<tool>`
	 * tool names — filter by this raw name, not by tool-name prefix matching.
	 */
	server: string;
	/** JSON-RPC method (e.g. `notifications/tools/list_changed`, or server-custom). */
	method: string;
	/** JSON-RPC params, opaque to the runtime. */
	params: unknown;
}

// ============================================================================
// User Bash Events
// ============================================================================

/** Fired when user executes a bash command via ! or !! prefix */
export interface UserBashEvent {
	type: "user_bash";
	/** The command to execute */
	command: string;
	/** True if !! prefix was used (excluded from LLM context) */
	excludeFromContext: boolean;
	/** Current working directory */
	cwd: string;
}

// ============================================================================
// User Python Events
// ============================================================================

/** Fired when user executes Python code via $ or $$ prefix */
export interface UserPythonEvent {
	type: "user_python";
	/** The Python code to execute */
	code: string;
	/** True if $$ prefix was used (excluded from LLM context) */
	excludeFromContext: boolean;
	/** Current working directory */
	cwd: string;
}

// ============================================================================
// Input Events
// ============================================================================

/** Fired when the user submits input (interactive mode only). */
export interface InputEvent {
	type: "input";
	text: string;
	images?: ImageContent[];
	source: "interactive" | "rpc" | "extension";
}

// ============================================================================
// Tool Events
// ============================================================================

export interface ToolApprovalRequestedEvent {
	type: "tool_approval_requested";
	sessionId: string;
	toolCallId: string;
	toolName: string;
	reason?: string;
	approvalMode: ApprovalMode;
}

export interface ToolApprovalResolvedEvent {
	type: "tool_approval_resolved";
	sessionId: string;
	toolCallId: string;
	toolName: string;
	approved: boolean;
	reason?: string;
}

interface ToolCallEventBase {
	type: "tool_call";
	toolCallId: string;
}

export interface BashToolCallEvent extends ToolCallEventBase {
	toolName: "bash";
	input: BashToolInput;
}

export interface ReadToolCallEvent extends ToolCallEventBase {
	toolName: "read";
	input: ReadToolInput;
}

export interface EditToolCallEvent extends ToolCallEventBase {
	toolName: "edit";
	input: Record<string, unknown>;
}

export interface WriteToolCallEvent extends ToolCallEventBase {
	toolName: "write";
	input: WriteToolInput;
}

export interface GrepToolCallEvent extends ToolCallEventBase {
	toolName: "grep";
	input: GrepToolInput;
}

export interface GlobToolCallEvent extends ToolCallEventBase {
	toolName: "glob";
	input: GlobToolInput;
}

export interface CustomToolCallEvent extends ToolCallEventBase {
	toolName: string;
	input: Record<string, unknown>;
}

/** Fired before a tool executes. Can block. */
export type ToolCallEvent =
	| BashToolCallEvent
	| ReadToolCallEvent
	| EditToolCallEvent
	| WriteToolCallEvent
	| GrepToolCallEvent
	| GlobToolCallEvent
	| CustomToolCallEvent;

interface ToolResultEventBase {
	type: "tool_result";
	toolCallId: string;
	input: Record<string, unknown>;
	content: (TextContent | ImageContent | VideoContent)[];
	isError: boolean;
}

export interface BashToolResultEvent extends ToolResultEventBase {
	toolName: "bash";
	details: BashToolDetails | undefined;
}

export interface ReadToolResultEvent extends ToolResultEventBase {
	toolName: "read";
	details: ReadToolDetails | undefined;
}

export interface EditToolResultEvent extends ToolResultEventBase {
	toolName: "edit";
	details: EditToolDetails | undefined;
}

export interface WriteToolResultEvent extends ToolResultEventBase {
	toolName: "write";
	details: undefined;
}

export interface GrepToolResultEvent extends ToolResultEventBase {
	toolName: "grep";
	details: GrepToolDetails | undefined;
}

export interface GlobToolResultEvent extends ToolResultEventBase {
	toolName: "glob";
	details: GlobToolDetails | undefined;
}

export interface CustomToolResultEvent extends ToolResultEventBase {
	toolName: string;
	details: unknown;
}

/** Fired after a tool executes. Can modify result. */
export type ToolResultEvent =
	| BashToolResultEvent
	| ReadToolResultEvent
	| EditToolResultEvent
	| WriteToolResultEvent
	| GrepToolResultEvent
	| GlobToolResultEvent
	| CustomToolResultEvent;

/**
 * Type guard for narrowing ToolCallEvent by tool name.
 *
 * Built-in tools narrow automatically (no type params needed):
 * ```ts
 * if (isToolCallEventType("bash", event)) {
 *   event.input.command;  // string
 * }
 * ```
 *
 * Custom tools require explicit type parameters:
 * ```ts
 * if (isToolCallEventType<"my_tool", MyToolInput>("my_tool", event)) {
 *   event.input.action;  // typed
 * }
 * ```
 *
 * Note: Direct narrowing via `event.toolName === "bash"` doesn't work because
 * CustomToolCallEvent.toolName is `string` which overlaps with all literals.
 */
export function isToolCallEventType(toolName: "bash", event: ToolCallEvent): event is BashToolCallEvent;
export function isToolCallEventType(toolName: "read", event: ToolCallEvent): event is ReadToolCallEvent;
export function isToolCallEventType(toolName: "edit", event: ToolCallEvent): event is EditToolCallEvent;
export function isToolCallEventType(toolName: "write", event: ToolCallEvent): event is WriteToolCallEvent;
export function isToolCallEventType(toolName: "grep", event: ToolCallEvent): event is GrepToolCallEvent;
export function isToolCallEventType(toolName: "glob", event: ToolCallEvent): event is GlobToolCallEvent;
export function isToolCallEventType<TName extends string, TInput extends Record<string, unknown>>(
	toolName: TName,
	event: ToolCallEvent,
): event is ToolCallEvent & { toolName: TName; input: TInput };
export function isToolCallEventType(toolName: string, event: ToolCallEvent): boolean {
	return event.toolName === toolName;
}

/** Union of all event types */
export type ExtensionEvent =
	| ResourcesDiscoverEvent
	| SessionEvent
	| ContextEvent
	| CacheWarmingDecisionEvent
	| BeforeProviderRequestEvent
	| AfterProviderResponseEvent
	| BeforeAgentStartEvent
	| AgentStartEvent
	| AgentEndEvent
	| SessionStopEvent
	| TurnStartEvent
	| TurnEndEvent
	| MessageStartEvent
	| MessageUpdateEvent
	| MessageEndEvent
	| ToolExecutionStartEvent
	| ToolExecutionUpdateEvent
	| ToolExecutionEndEvent
	| AutoCompactionStartEvent
	| AutoCompactionEndEvent
	| AutoRetryStartEvent
	| AutoRetryEndEvent
	| RetryFallbackAppliedEvent
	| RetryFallbackSucceededEvent
	| TtsrTriggeredEvent
	| TodoReminderEvent
	| GoalUpdatedEvent
	| CredentialDisabledEvent
	| McpNotificationEvent
	| UserBashEvent
	| UserPythonEvent
	| InputEvent
	| ToolCallEvent
	| ToolResultEvent
	| ToolApprovalRequestedEvent
	| ToolApprovalResolvedEvent;

// ============================================================================
// Event Results
// ============================================================================

export interface ContextEventResult {
	messages?: AgentMessage[];
}

export type BeforeProviderRequestEventResult = unknown;

export type { ToolCallEventResult } from "../shared-events";

/** Result from input event handler */
export interface InputEventResult {
	/** If true, the input was handled and should not continue through normal flow */
	handled?: boolean;
	/** Replace the input text */
	text?: string;
	/** Replace any pending images */
	images?: ImageContent[];
}

/** Result from user_bash event handler */
export interface UserBashEventResult {
	/** Full replacement: extension handled execution, use this result */
	result?: BashResult;
}

/** Result from user_python event handler */
export interface UserPythonEventResult {
	/** Full replacement: extension handled execution, use this result */
	result?: PythonResult;
}

export type { ToolResultEventResult } from "../shared-events";

export interface BeforeAgentStartEventResult {
	message?: CustomMessagePayload;
	/** Replace the system prompt for this turn. If multiple extensions return this, they are chained. */
	systemPrompt?: string[];
	/**
	 * Refuse this prompt before it is sent. Command hooks need the same gate as
	 * a tool call: a `UserPromptSubmit` hook that exits 2 must stop the prompt and
	 * show its reason, not merely inject context.
	 *
	 * The first `cancel: true` wins; later handlers still run (they may release
	 * their own resources) but the prompt is not sent. `reason` is for the user —
	 * it is not part of the model context.
	 */
	cancel?: boolean;
	/** User-facing reason for a cancelled prompt. */
	reason?: string;
}

export type {
	SessionBeforeBranchResult,
	SessionBeforeCompactResult,
	SessionBeforeSwitchResult,
	SessionBeforeTreeResult,
	SessionCompactingResult,
} from "../shared-events";

// ============================================================================
// Message Rendering
// ============================================================================

export interface MessageRenderOptions {
	expanded: boolean;
}

export type MessageRenderer<T = unknown> = (
	message: CustomMessage<T>,
	options: MessageRenderOptions,
	theme: Theme,
) => Component | undefined;

export interface AssistantThinkingRenderContext {
	contentIndex: number;
	thinkingIndex: number;
	text: string;
	requestRender(): void;
}

export type AssistantThinkingRenderer = (
	context: AssistantThinkingRenderContext,
	theme: Theme,
) => Component | undefined;

// ============================================================================
// Command Registration
// ============================================================================

// fallow-ignore-next-line code-duplication
// Parallel to HookAPI's RegisteredCommand: extensions add
// `getArgumentCompletions` and bind handlers to ExtensionCommandContext.
export interface RegisteredCommand {
	name: string;
	description?: string;
	getArgumentCompletions?: (argumentPrefix: string) => AutocompleteItem[] | null;
	handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
}

// ============================================================================
// Extension API
// ============================================================================

/** Handler function type for events */
export type ExtensionHandler<E, R = undefined> = (event: E, ctx: ExtensionContext) => Promise<R | void> | R | void;

/** Service tiers accepted by each provider family. */
export type ExtensionServiceTier<Family extends ServiceTierFamily> = Family extends "anthropic"
	? "priority"
	: Family extends "google"
		? "flex" | "priority"
		: ServiceTier;

/**
 * ExtensionAPI passed to extension factory functions.
 */
/**
 * Track A context namespaces. New plugins receive the same object
 * as `pi` and should program against these services; the flat `pi.*` methods
 * remain as legacy aliases.
 */
export interface PluginContextNamespaces {
	readonly tools: {
		register: ExtensionAPI["registerTool"];
		registerView: ExtensionAPI["registerToolView"];
	};
	readonly commands: {
		register: ExtensionAPI["registerCommand"];
		registerShortcut: ExtensionAPI["registerShortcut"];
	};
	readonly settings: { register: ExtensionAPI["registerSetting"] };
	/**
	 * Prompt contribution as a Cordis service, using dsh's name for this seam.
	 *
	 * The old façade spelling (`prompts.register`) is gone from the Track A surface; a plugin
	 * reads `ctx.systemPrompt.section(...)`. Both wrote the same record while the migration was
	 * running, so the change never needed a flag day.
	 */
	readonly systemPrompt: {
		section: ExtensionAPI["registerPrompt"];
		/**
		 * The live session's prompt host, scoped to this plugin.
		 *
		 * Undefined outside a session, so a contribution belongs in a `session_start` handler —
		 * the same rule `ctx.promptHost` has, reached through the service instead.
		 */
		readonly host?: PromptHostSurface;
	};
	/**
	 * The plugin's own secret slots, namespaced to it.
	 *
	 * dsh exposes this as `ctx.credentials`; the store is per plugin, so the namespace comes
	 * from the calling fiber's record and a plugin never names itself. Slots are stored as the
	 * id's `scope`, and filtering happens in the service, so an extension cannot enumerate
	 * another one's secrets by naming them.
	 */
	readonly credentials: ExtensionCredentialStore;
	readonly slots: {
		register: ExtensionAPI["registerComponent"];
		registerWidget: ExtensionAPI["registerWidget"];
		registerMarkdownBlock: ExtensionAPI["registerMarkdownBlock"];
		/**
		 * Ride a seat for its whole declaration lifetime.
		 *
		 * `register` runs when the seat is declared (immediately if it already
		 * is), is undone when the seat collapses, and runs again if it returns.
		 * A seat is declared by the component that renders it (`provides`) or by
		 * the app shell for root seats; `cordis_inspect { provider: "slots",
		 * method: "catalog" }` names both. The returned disposer stops the ride.
		 */
		inject(slot: string, register: () => () => void): () => void;
	};
	readonly rpc: {
		register: ExtensionAPI["registerRpc"];
		webRoute: ExtensionAPI["registerWebRoute"];
	};
	readonly subagents: {
		/**
		 * Contribute one agent definition. `dispose` removes exactly this registration
		 * (dsh's `registerProvider` shape); `unregister` stays for the flat legacy verb.
		 */
		register(def: SubagentDefinition): { name: string; dispose: () => void };
		/** Retire one definition this plugin contributed. */
		unregister(name: string): boolean;
	};
	/**
	 * The directory the active session works in, as a Cordis service.
	 *
	 * dsh's seam for this is `ctx.workingDirectory`; every path-taking capability resolves
	 * through it. `cwd` on the façade is the launch directory, which is wrong for a session that
	 * recorded its own directory, so a plugin that resolves a path should read this instead.
	 */
	readonly workingDirectory: {
		/** The session's directory; the deployment default outside a session. */
		get(): string;
		/** The same directory, validated to exist on disk. */
		ensure(): Promise<string>;
		/** Deployment default for sessions that recorded no directory of their own. */
		readonly defaultDirectory: string;
	};
	readonly magicKeywords: { register: ExtensionAPI["registerMagicKeyword"] };
	readonly memory: { registerBackendProvider: ExtensionAPI["registerMemoryBackendProvider"] };
	/**
	 * CLI flags a plugin declares. Same service the Context exposes as `ctx.flags`, so a
	 * Track A plugin and a Track B extension reach one registry.
	 */
	readonly flags: {
		register: ExtensionAPI["registerFlag"];
		/** The effective value of a flag this plugin declared; `undefined` for an undeclared name. */
		get(name: string): boolean | string | undefined;
	};
	/** Model-provider contributions (the loader drains the queue after the factory). */
	readonly providers: {
		register: ExtensionAPI["registerProvider"];
		unregister: ExtensionAPI["unregisterProvider"];
	};
	/** Web-search providers; `register` answers the id the registry assigned. */
	readonly search: {
		register: ExtensionAPI["registerSearchProvider"];
		unregister: ExtensionAPI["unregisterSearchProvider"];
	};
	/** Plugin-contributed skills. */
	readonly skills: { register: ExtensionAPI["registerSkill"] };
	/** Compaction seams: threshold strategies and method providers. */
	readonly compaction: {
		registerThresholdStrategy: ExtensionAPI["registerCompactionThresholdStrategy"];
		registerMethodProvider: ExtensionAPI["registerCompactionMethodProvider"];
	};
	/** Floating-rail skins (registerScrollbarSkin): a theme bundle owns the
	 *  catalog without shipping renderer code. */
	readonly skins: { register: ExtensionAPI["registerScrollbarSkin"] };
	/** Rail destinations (registerDestination): the plugin contributes the
	 *  data, the host's rail renders it. */
	readonly destinations: { register: ExtensionAPI["registerDestination"] };
	/**
	 * The live session's registration scope (the agent-scoped context).
	 *
	 * Undefined outside a session: a plugin wires per-session listeners in
	 * `session_start`, and they are disposed when the session ends, so they
	 * never reach the next one. `ctx.on` stays instance-scoped — it lives until
	 * the plugin unloads.
	 */
	readonly session?: {
		on: ExtensionAPI["on"];
	};
	/**
	 * Host-level hot reload (`ctx.hmr`). False when the host started no
	 * watcher (print mode, tests): subscriptions still return a disposer so a
	 * plugin does not branch at registration time.
	 */
	readonly hmr: HmrSurface;
	/**
	 * Session actions — the namespaced home for what Track B exposes as flat
	 * methods (`appendEntry`, `sendMessage`, `sendUserMessage`). A plugin writes
	 * `ctx.sessionActions.appendEntry(...)`; the flat names stay on
	 * `ExtensionAPI` for old extensions. Named `sessionActions` because
	 * `ctx.session` already carries the session event subscriptions.
	 */
	readonly sessionActions: {
		appendEntry<T = unknown>(customType: string, data?: T): void;
		sendMessage<T = unknown>(
			message: CustomMessagePayload<T>,
			options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
		): void;
		sendUserMessage(
			content: string | (TextContent | ImageContent)[],
			options?: { deliverAs?: "steer" | "followUp" },
		): void;
	};
	/**
	 * Tool-slate actions — the namespaced home for Track B's flat
	 * `getActiveTools` / `setActiveTools` / `getAllTools` / `getCommands`.
	 */
	readonly toolManagement: {
		getActiveTools(): string[];
		setActiveTools(toolNames: string[]): Promise<void>;
		getAllTools(): ToolInfo[];
		getCommands(): SlashCommandInfo[];
	};
	/**
	 * Renderer-shaped UI contributions: a custom message type's renderer, the
	 * assistant-thinking renderer, a composer shape, a notification channel, a
	 * theme token and a status-bar segment. `slots` owns structural UI; this seam
	 * owns what a host renders around the conversation.
	 */
	readonly ui: {
		message<T = unknown>(customType: string, renderer: MessageRenderer<T>): void;
		assistantThinking(renderer: AssistantThinkingRenderer): void;
		composerShape(definition: ComposerShapeDefinition): void;
		notificationChannel(
			channel: string,
			options?: { label?: string },
		): (message: ExtensionNotificationMessage) => void;
		themeToken(key: string, value: string): void;
		statusBarSegment(id: string, options: { label: string; order?: number; renderKey?: string }): void;
	};
	/** Write/delete fallbacks for files the direct layer cannot handle. */
	readonly files: {
		onWrite(handler: FileWriteFallbackHandler): void;
		onDelete(handler: FileDeleteFallbackHandler): void;
	};
	/** Background services driven by the plugin lifecycle (`start` / `stop`). */
	readonly services: { register(name: string, service: ExtensionService): void };
	/** Agent modes (preset rows) a plugin contributes. */
	readonly modes: { register(mode: ExtensionModeDefinition): void };
	/** Design-system catalogs; `unregister` retires one by id. */
	readonly designSystems: {
		register(config: DesignSystemConfig): void;
		unregister(id: string): void;
	};
	/** Media providers; `unregister` retires one by id. */
	readonly mediaProviders: {
		register(config: MediaProviderConfig): void;
		unregister(id: string): void;
	};
	/**
	 * Agent knobs: model, thinking level, service tier, session name.
	 *
	 * These are actions, not registrations, and they need the live agent — a
	 * plugin calls them from a handler or a tool, where the session exists.
	 */
	readonly agent: {
		setModel(model: Model): Promise<boolean>;
		getThinkingLevel(): ThinkingLevel | undefined;
		setThinkingLevel(level: ThinkingLevel, persist?: boolean): void;
		getServiceTiers(): Readonly<ServiceTierByFamily>;
		setServiceTier(family: ServiceTierFamily, tier: ServiceTier | undefined): void;
		getSessionName(): string | undefined;
		setSessionName(name: string): Promise<void>;
	};
	/**
	 * The plugin's own Cordis context — the real one its fiber was mounted under.
	 *
	 * dsh plugins are written `class Foo extends Service` and publish with
	 * `super(ctx, 'name')`, which needs a genuine Cordis `GenerateContext`. This host has
	 * always mounted plugins in a fiber (so that context existed), but handed the
	 * entry a facade instead, which is why no MusePi plugin could publish that way.
	 *
	 * Exposing it does not change any existing plugin: the facade and this
	 * context coexist, and a plugin that wants native services reaches for this.
	 * `undefined` in hosts that mount without a Cordis application (print mode,
	 * some tests) — a plugin must handle that rather than assume a service bus.
	 */
	readonly cordis?: CordisContext;
	/**
	 * Resolve a service this plugin declared in `inject`.
	 *
	 * This is dsh's delivery half: the mount gate refuses a plugin whose `inject` names
	 * something nothing provides, and this hands the object over — both read the same
	 * registry, so a dependency that passed the gate is reachable at use time.
	 *
	 * Returns `undefined` for a name that was never declared rather than throwing: a
	 * provider can unload mid-session, and a plugin that declared the dependency must be
	 * able to notice and degrade instead of crashing.
	 */
	service?<T = unknown>(name: string): T | undefined;
}

/** The `ctx.hmr` service surface a plugin sees. */
export interface HmrSurface {
	readonly enabled: boolean;
	/** Subscribe to a named event (`hmr/change` per file batch, `hmr/reload`
	 *  when a reload pass starts for that batch). Returns a disposer. */
	on(
		event: "hmr/change" | "hmr/reload",
		listener: (change: HmrChange) => void | Promise<void>,
		options?: { prepend?: boolean },
	): () => void;
	/** Alias for `on("hmr/change", …)`. */
	onChange(listener: (change: HmrChange) => void | Promise<void>): () => void;
	/** Ask the host to restart for a change that cannot be applied in place. */
	requestRestart(requirement: HmrRestartRequirement): void;
	/** The outstanding restart request, if any. */
	readonly restartRequired: HmrRestartRequirement | null;
	/** Subscribe to host restart requests. Returns a disposer. */
	onRestartRequired(listener: (requirement: HmrRestartRequirement) => void): () => void;
	/** Run the current listeners as if the watched files had just changed. */
	reload(): Promise<void>;
	/** Serialize work against reload batches (`runExclusive`). */
	runExclusive<T>(transaction: () => Promise<T> | T): Promise<T>;
	/** Entries that own `file`; empty when no graph is attached. */
	getLinked(file: string): readonly string[];
	/** Importer chain from `file` to its entry; empty when unmanaged. */
	getOuterStack(file: string): readonly string[];
}

/** A live session's Cordis fiber. `ctx.session` registers through its context,
 *  so disposing the fiber reclaims every listener the session owns — the same
 *  ownership the agent context gives. */
export interface ExtensionSessionScope {
	/** Identity the dispatch carrier filters on. */
	readonly key: object;
	/** The live session's read-only view: identity, directory, and log entries.
	 *
	 *  Dispatch already injects the same object as `ctx.sessionManager`; keeping it on the scope
	 *  lets services resolve the session-oriented seams (`workingDirectory`) outside a handler,
	 *  the way dsh passes the Session explicitly to `workingDirectory.get(session)`. */
	readonly sessionManager?: ReadonlySessionManager;
	/** The host's session actions (send, append, tool activation).
	 *
	 *  `runner.initialize` copies these into the shared runtime; keeping the same object on the
	 *  scope is what lets the `sessionActions` / `toolManagement` services answer for the live
	 *  session instead of a per-plugin wrapper. */
	readonly actions?: ExtensionActions;
	/** The shared runtime for this session's plugin set.
	 *
	 *  Host capabilities that are registries rather than actions (model providers, flags) live
	 *  here, so their services can write the same queues the loader drains instead of keeping a
	 *  second copy. */
	readonly runtime?: ExtensionRuntime;
	/** This session's prompt host; `ctx.promptHost` is only available inside a
	 *  session, so contributions register per session instead of at apply. */
	readonly promptHost?: PromptHostSurface;
	/** Per-owner replay records for this session's prompt host. Kept on the
	 *  scope, not the runtime: concurrent sessions sharing an instance set must
	 *  not replay each other's contributions. */
	readonly promptHostLedgers: Map<string, ScopedPromptHostLedger>;
	readonly context: ExtensionEventBusSurface & {
		/** Cordis `ctx.effect`: the cleanup is owned by the session fiber. */
		effect(execute: () => void | (() => void)): () => void;
	};
	/** Dispose the fiber; resolves once every session listener is gone. */
	dispose(): Promise<void>;
}

export type { PluginAPI };

export interface ExtensionAPI extends PluginContextNamespaces {
	// =========================================================================
	// Module Access
	// =========================================================================

	/** File logger for error/warning/debug messages */
	logger: typeof PiLogger;

	/** Mounting root this plugin was loaded for (exposed as part of
	 *  the plugin context). */
	readonly cwd: string;

	/** Injected TypeBox shim for legacy `Type.Object(...)` parameter authoring. */
	typebox: typeof TypeBox;

	/** Injected omptype schema builder for extension tools. */
	arktype: typeof ArkType;

	/** Injected Zod-compatible omptype builder for extension tools. */
	zod: typeof zod;

	/** Injected pi-coding-agent exports for accessing SDK utilities */
	pi: typeof PiCodingAgent;

	// =========================================================================
	// Event Subscription
	// =========================================================================

	on(
		event: "resources_discover",
		handler: ExtensionHandler<ResourcesDiscoverEvent, ResourcesDiscoverResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "session_start",
		handler: ExtensionHandler<SessionStartEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "session_before_switch",
		handler: ExtensionHandler<SessionBeforeSwitchEvent, SessionBeforeSwitchResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "session_switch",
		handler: ExtensionHandler<SessionSwitchEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "session_before_branch",
		handler: ExtensionHandler<SessionBeforeBranchEvent, SessionBeforeBranchResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "session_branch",
		handler: ExtensionHandler<SessionBranchEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "session_before_compact",
		handler: ExtensionHandler<SessionBeforeCompactEvent, SessionBeforeCompactResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "session.compacting",
		handler: ExtensionHandler<SessionCompactingEvent, SessionCompactingResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "cache_warming_decision",
		handler: ExtensionHandler<CacheWarmingDecisionEvent, CacheWarmingDecisionEventResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "session_compact",
		handler: ExtensionHandler<SessionCompactEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "session_shutdown",
		handler: ExtensionHandler<SessionShutdownEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "session_before_tree",
		handler: ExtensionHandler<SessionBeforeTreeEvent, SessionBeforeTreeResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(event: "session_tree", handler: ExtensionHandler<SessionTreeEvent>, options?: { prepend?: boolean }): () => void;
	on(
		event: "context",
		handler: ExtensionHandler<ContextEvent, ContextEventResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "before_provider_request",
		handler: ExtensionHandler<BeforeProviderRequestEvent, BeforeProviderRequestEventResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "after_provider_response",
		handler: ExtensionHandler<AfterProviderResponseEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "before_agent_start",
		handler: ExtensionHandler<BeforeAgentStartEvent, BeforeAgentStartEventResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(event: "agent_start", handler: ExtensionHandler<AgentStartEvent>, options?: { prepend?: boolean }): () => void;
	on(event: "agent_end", handler: ExtensionHandler<AgentEndEvent>, options?: { prepend?: boolean }): () => void;
	on(
		event: "session_stop",
		handler: ExtensionHandler<SessionStopEvent, SessionStopEventResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(event: "turn_start", handler: ExtensionHandler<TurnStartEvent>, options?: { prepend?: boolean }): () => void;
	on(event: "turn_end", handler: ExtensionHandler<TurnEndEvent>, options?: { prepend?: boolean }): () => void;
	on(
		event: "message_start",
		handler: ExtensionHandler<MessageStartEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "message_update",
		handler: ExtensionHandler<MessageUpdateEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(event: "message_end", handler: ExtensionHandler<MessageEndEvent>, options?: { prepend?: boolean }): () => void;
	on(
		event: "tool_execution_start",
		handler: ExtensionHandler<ToolExecutionStartEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "tool_execution_update",
		handler: ExtensionHandler<ToolExecutionUpdateEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "tool_execution_end",
		handler: ExtensionHandler<ToolExecutionEndEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "auto_compaction_start",
		handler: ExtensionHandler<AutoCompactionStartEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "auto_compaction_end",
		handler: ExtensionHandler<AutoCompactionEndEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "auto_retry_start",
		handler: ExtensionHandler<AutoRetryStartEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "auto_retry_end",
		handler: ExtensionHandler<AutoRetryEndEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "retry_fallback_applied",
		handler: ExtensionHandler<RetryFallbackAppliedEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "retry_fallback_succeeded",
		handler: ExtensionHandler<RetryFallbackSucceededEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "ttsr_triggered",
		handler: ExtensionHandler<TtsrTriggeredEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "todo_reminder",
		handler: ExtensionHandler<TodoReminderEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(event: "goal_updated", handler: ExtensionHandler<GoalUpdatedEvent>, options?: { prepend?: boolean }): () => void;
	on(
		event: "credential_disabled",
		handler: ExtensionHandler<CredentialDisabledEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "input",
		handler: ExtensionHandler<InputEvent, InputEventResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "tool_approval_requested",
		handler: ExtensionHandler<ToolApprovalRequestedEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "tool_approval_resolved",
		handler: ExtensionHandler<ToolApprovalResolvedEvent>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "tool_call",
		handler: ExtensionHandler<ToolCallEvent, ToolCallEventResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "tool_result",
		handler: ExtensionHandler<ToolResultEvent, ToolResultEventResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "user_bash",
		handler: ExtensionHandler<UserBashEvent, UserBashEventResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "user_python",
		handler: ExtensionHandler<UserPythonEvent, UserPythonEventResult>,
		options?: { prepend?: boolean },
	): () => void;
	on(
		event: "mcp_notification",
		handler: ExtensionHandler<McpNotificationEvent>,
		options?: { prepend?: boolean },
	): () => void;

	// =========================================================================
	// Tool Registration
	// =========================================================================

	/** Register a tool that the LLM can call. */
	registerTool<TParams extends TSchema = TSchema, TDetails = unknown>(tool: ToolDefinition<TParams, TDetails>): void;
	/**
	 * Register a session-scoped local or external agent for the task tool.
	 *
	 * @deprecated MusePi's own verb, not an upstream Pi/omp API: foreign plugins never
	 * call it. Write `ctx.subagents.register(def)` instead — that is the service, and it
	 * returns the disposer for this exact registration.
	 */
	registerSubagent(def: SubagentDefinition): { name: string };
	/**
	 * Remove an agent registered by this extension.
	 *
	 * @deprecated Use the disposer `ctx.subagents.register` returns, or
	 * `ctx.subagents.unregister(name)`.
	 */
	unregisterSubagent(name: string): boolean;
	/**
	 * Register a web-search provider for this session's `web_search` tool.
	 *
	 * The descriptor's `id` must be non-empty, must not use the `auto`/`none`
	 * sentinels, and must not collide with a built-in or another party's
	 * registration; a collision throws instead of overwriting. Re-registering
	 * this extension's own id replaces it, so hot reload is safe. Registered
	 * providers join the fallback chain after the built-in order, and a
	 * per-request `provider: "<id>"` selects them explicitly. Unload with
	 * {@link unregisterSearchProvider}; whatever is still owned is released when
	 * the extension unloads (a shared plugin generation releases on disposal).
	 */
	registerSearchProvider(provider: SearchProviderDescriptor): { id: string };
	/** Remove a provider registered through {@link registerSearchProvider}.
	 * Resolves false for built-ins and for ids another party owns. */
	unregisterSearchProvider(id: string): boolean;
	/**
	 * Register a compaction method for `compaction.methodOrder`.
	 *
	 * The method joins the same registry the five built-ins use, so it appears in
	 * the ordered picker and in every availability scan without a second
	 * selection path. Its `id` must not collide with a built-in or another
	 * party's registration; a collision throws instead of overwriting, and
	 * re-registering this extension's own id replaces it so hot reload is safe.
	 * An id with no registered provider is dropped from the configured order, so
	 * unloading degrades to the built-in order rather than breaking every pass.
	 *
	 * The provider owns only the condensation step: committing the compaction
	 * entry, journaling spend and re-anchoring context stay in the host.
	 */
	registerCompactionMethodProvider(provider: CompactionMethodProvider): () => void;
	/**
	 * Register a compaction threshold strategy: one rule that rewrites the
	 * trigger for the models it applies to.
	 *
	 * Strategies are consulted in `priority` order (lowest first) and the first
	 * one to return a policy wins. The built-in per-model rule
	 * (`compaction.modelThresholds`) runs at priority `0`, so a plugin strategy
	 * sees only models that rule left alone — add a per-directory or
	 * per-subscription-tier rule there instead of asking the host for a field.
	 *
	 * A strategy may only rewrite threshold fields. Compaction on/off, the
	 * method order and the keep-recent budget stay the user's configuration,
	 * or the settings page would describe a policy that is not in force. The
	 * `id` must not collide with another strategy; a collision throws.
	 */
	registerCompactionThresholdStrategy(strategy: CompactionThresholdStrategy): () => void;
	/**
	 * Register a fallback writer consulted when a native `write`/`edit` byte-write is
	 * denied with a permission error (`EPERM`/`EACCES`/`EROFS`). Every other write
	 * error is unaffected. Handlers run in registration order; the first one to
	 * resolve `true` counts as the bytes being durably on disk, and the native tool
	 * continues as if its own write had succeeded — including recording its file
	 * snapshot under the real destination path, so a later hashline `edit` on that
	 * path keeps working. Intended for a host embedding the agent inside a sandbox
	 * that denies direct filesystem writes but exposes a privileged write channel.
	 *
	 * A denial that `Bun.write` masks as `ENOENT` — a write into a directory the host
	 * may not create — also diverts here, with `req.dst`'s parent absent and the
	 * handler responsible for creating it.
	 *
	 * `req.dst` is symlink-RESOLVED: the path the failed write itself acted on, not
	 * the one the tool was given. A link anywhere in a lexical path redirects the
	 * bytes while still passing a prefix allowlist, so treat `req.dst` as
	 * authoritative. A destination that cannot be resolved is never brokered.
	 *
	 * Call this during extension load, like the other `register*` methods: handlers
	 * are installed when the runner initializes, so an extension that has registered
	 * none by then is skipped and a first registration made later never takes effect.
	 *
	 * The underlying registry is process-wide, so a handler may be consulted for a
	 * denied write from any session in the process, not only its own.
	 * `req.sessionId` names the session that issued the write and
	 * `ctx.sessionManager.getSessionId()` names the handler's own; compare them
	 * before prompting, because `ctx.ui` belongs to the latter. See
	 * `docs/extensions.md`.
	 */
	registerFileWriteFallback(handler: FileWriteFallbackHandler): void;

	/**
	 * Register a fallback deleter consulted when a native `edit`/`apply_patch` unlink is
	 * denied with a permission error (`EPERM`/`EACCES`/`EROFS`). Covers `edit`'s `REM`,
	 * the source side of a hashline `MV`, and `apply_patch`'s delete op. Return `true`
	 * once `dst` is gone from disk.
	 *
	 * A handler MUST remove `dst` with a plain unlink and MUST NOT fall back to a
	 * recursive removal. `unlink` on a directory reports `EPERM` on Darwin, so the seam
	 * checks the target before diverting — but when the target's own metadata is behind
	 * the same boundary that denied the unlink, which is the common sandbox case, that
	 * check cannot be resolved and `dst` may be a directory. `req.confirmedFile` says
	 * which situation the handler is in.
	 *
	 * `req.dst` resolves every component ABOVE the last, for the same reason the
	 * write seam resolves all of them; the last is left alone because `unlink`
	 * removes a link rather than its target, so `req.dst` may name a link.
	 *
	 * Separate from {@link registerFileWriteFallback} on purpose. A write handler
	 * brokers `req.content` to `req.dst`, so a delete request reaching it with no
	 * content invites brokering an empty write and truncating the file instead of
	 * removing it. Registering for deletes is therefore an explicit opt-in, and the
	 * same load-time and process-wide notes above apply.
	 */
	registerFileDeleteFallback(handler: FileDeleteFallbackHandler): void;

	// =========================================================================
	// Command, Shortcut, Flag Registration
	// =========================================================================

	/** Register a custom command. */
	registerCommand(
		name: string,
		options: {
			description?: string;
			getArgumentCompletions?: RegisteredCommand["getArgumentCompletions"];
			handler: RegisteredCommand["handler"];
		},
	): void;

	/** Contribute a setting to the settings panel (schema-driven GUI/TUI).
	 *  The setting shows only while this extension is enabled, and its
	 *  stored value lives under `key` like any static setting. */
	registerSetting(setting: ExtensionSetting): void;

	/**
	 * Store and read the extension's own secrets, encrypted at rest.
	 *
	 * Separate from the provider keys a plugin registers through
	 * `registerProvider`, and from `AuthStorage` in general: those belong to the
	 * model gateway, are keyed by `provider/id`, and are managed by the settings
	 * UI. This slot belongs to the extension, is namespaced by its own id, and
	 * carries a free-form `name` so one extension can hold several — an account
	 * per upstream service, a token per workspace.
	 *
	 * Nothing is written until the extension writes it, and reading an unset
	 * slot returns `null` rather than an empty credential, so "has no account
	 * here yet" stays distinguishable from "the account is blank".
	 *
	 * The store is encrypted (AES-256-GCM, key derived from a machine id) and
	 * written 0600. An extension that needs to keep a secret out of the
	 * filesystem entirely can set `MUSPI_PLUGIN_CRED_<PLUGIN_ID>_<NAME>` in the
	 * environment instead, which takes precedence over the file.
	 */
	credentials: ExtensionCredentialStore;

	/** Contribute a renderer-side component to a GUI slot (e.g.
	 *  "settings.extensions"). The daemon compiles `moduleUrl` to ESM and
	 *  serves the code via extensions.list; the GUI dynamically imports and
	 *  mounts it. Enable/disable takes effect on the next slot refresh. */
	registerComponent(component: ExtensionComponent): void;

	/** Register a daemon-side JSON-RPC method. The GUI slot component calls it through the daemon
	 *  `ext.call` RPC, giving the component a callback channel into this
	 *  extension's own daemon-side logic (computation, exec, external
	 *  services). Handler ctx: `{ cwd, sessionId }`. Runs in the daemon's
	 *  extension-load context — `pi.exec`/`pi.logger`/pure computation are
	 *  available, session-bound actions are not wired there. */
	registerRpc(method: string, handler: ExtensionRpcHandler): void;

	/**
	 * Contribute an HTTP route on the daemon's loopback web server.
	 *
	 * `path` is RELATIVE to this extension's own namespace (`/summary`,
	 * `/events`, or `/` for the namespace root); the daemon mounts it at
	 * `/api/<extension-namespace>/<path>`. A plugin therefore cannot name an
	 * absolute path, so it cannot take over the renderer entry (`/`) or its
	 * assets — that is a structural fact, not a convention to remember.
	 *
	 * Use `kind: "prefix"` to own a subtree (your JSON API) and `kind: "exact"`
	 * for a path that must not be swallowed by it (an event stream): exact
	 * outranks prefix in the router.
	 *
	 * The returned disposer removes the route; the daemon also drops every route
	 * on unload/reload, so a plugin rarely needs to call it.
	 */
	registerWebRoute(route: PluginWebRouteRequest): () => void;

	/** Declare a virtual skill, merged
	 *  into the daemon skills.list and the extension center alongside
	 *  file-discovered skills; skills.read serves `content`. There is no
	 *  backing SKILL.md file. */
	registerSkill(skill: ExtensionSkillDeclaration): void;

	/**
	 * Declare a magic keyword: a standalone word typed in the composer that,
	 * when submitted, appends a hidden notice nudging the model. The three
	 * first-party keywords (ultrathink / orchestrate / workflow) are built in;
	 * this is how an extension contributes one of its own on the same terms.
	 *
	 * Detection is prose-delimited and case-sensitive (lowercase), so
	 * "planning", "Plan" or "plan.ts" never trigger it — the same boundary rule
	 * the built-ins use. The keyword is disabled when the matching
	 * `magicKeywords.<name>` setting is off, so it lands in the extension
	 * center with a working toggle like any built-in keyword.
	 */
	registerMagicKeyword(keyword: ExtensionMagicKeyword): void;

	/** Contribute a renderer-side per-tool view: the daemon compiles `moduleUrl` to ESM and serves it via
	 *  extensions.list `toolViews`; the GUI transcript dispatches it by
	 *  tool name, replacing the built-in renderer for that tool. The
	 *  module default export must be a `ToolRenderer`-shaped object
	 *  (`{ label?, Icon?, Summary, Body?, Card? }`). `label` replaces the wire
	 *  name in the shared card chrome; `Icon` adds a glyph beside it. */
	registerToolView(tool: string, options: { moduleUrl: string; label?: string }): void;

	/**
	 * Contribute a widget type: daemon-side metadata (payload validation, the
	 * agent-facing schema, the board editor) plus a renderer module the GUI
	 * compiles and registers under the same type key. `moduleUrl`'s default
	 * export receives `{ data, update, sendPrompt?, preview?, annotateCapture? }`.
	 */
	registerWidget(widget: ExtensionWidget): void;

	/** Contribute a markdown block renderer. A kind the host already renders is
	 *  replaced; a new kind is routed once a fence renderer emits it. */
	registerMarkdownBlock(block: ExtensionMarkdownBlock): void;

	/** Contribute a named, ordered prompt section. Sections compose into every session prompt the extension
	 *  participates in, ordered by `order` against the core template, mode and
	 *  user sections. Dropped and re-added on extension reload (modes v2 §5.5). */
	registerPrompt(section: ExtensionPromptSection): void;

	/**
	 * Session prompt host, when the running session wires one.
	 *
	 * Session-scoped: it is only present inside a session (`session_start` and
	 * later), never in `apply`, so contributions register per session and a
	 * shared instance cannot send one session's sections into another. Absent
	 * in hosts that still assemble prompts through the legacy composer only,
	 * so guard before use.
	 */
	readonly promptHost?: PromptHostSurface;

	/** Declare a preset (mode) contributed by this extension (modes v2 §5.5).
	 *  The mode appears in modes.list and can be selected like a file-based
	 *  preset; the extension's own `registerPrompt` sections carry
	 *  source `mode:<id>` when the mode id matches. */
	registerMode(mode: ExtensionModeDefinition): void;

	/** Register a keyboard shortcut. */
	registerShortcut(
		shortcut: KeyId,
		options: {
			description?: string;
			handler: (ctx: ExtensionContext) => Promise<void> | void;
		},
	): void;

	/** Register a CLI flag. */
	registerFlag(
		name: string,
		options: {
			description?: string;
			type: "boolean" | "string";
			default?: boolean | string;
		},
	): void;

	/** Set the display label for this extension, or set a label on a specific entry. */
	setLabel(entryIdOrLabel: string, label?: string | undefined): void;

	/** Get the value of a registered CLI flag. */
	getFlag(name: string): boolean | string | undefined;

	// =========================================================================
	// Plugin Config (manifest-declared, surfaced in the management page)
	// =========================================================================

	/** Manifest-declared plugin configuration. The extension's package.json
	 *  `omp`/`pi` block declares a `config` field table (ConfigFieldDesc in
	 *  @musepi/pi-wire); the extension center renders the management form and
	 *  persists writes through `extensions.setConfig` into the plugin config
	 *  store. Reads here merge stored values over declared defaults with
	 *  per-field coercion — an undeclared key reads as undefined, a corrupt
	 *  stored value falls back to the declared default. Restart semantics:
	 *  `none` fields are read fresh on every call (latest write wins);
	 *  `session` fields are snapshot at extension load (new sessions pick up
	 *  changes); `daemon` fields are documented as requiring a daemon
	 *  restart. */
	readonly config: {
		/** Coerced value of one declared field (default when never written). */
		get<T = unknown>(key: string): Promise<T | undefined>;
		/** The full coerced value table for this extension's declared fields. */
		getAll(): Promise<Record<string, unknown>>;
	};

	// =========================================================================
	// Message Rendering
	// =========================================================================

	/** Register a custom renderer for CustomMessageEntry. */
	registerMessageRenderer<T = unknown>(customType: string, renderer: MessageRenderer<T>): void;

	/** Register a renderer for assistant thinking blocks. Rendered after the original thinking text. */
	registerAssistantThinkingRenderer(renderer: AssistantThinkingRenderer): void;
	/**
	 * Register a composer shape for the interactive editor.
	 *
	 * Registration happens during extension load. Built-in ids cannot be
	 * replaced; when extensions reuse an id, the later extension wins.
	 */
	registerComposerShape(definition: ComposerShapeDefinition): void;

	// Notification / Service / Theme Contribution
	// =========================================================================

	/** Register a notification channel. Returns a `send` function bound to the
	 *  channel: each call routes through the runner's `onNotification` sink to
	 *  the GUI, which renders it alongside its built-in notify events. The
	 *  channel is dropped on unload, so a re-added extension re-registers it. */
	registerNotificationChannel(
		channel: string,
		options?: { label?: string },
	): (message: ExtensionNotificationMessage) => void;

	/** Declare a long-lived background service. `start` runs once when the
	 *  extension instance loads; `stop` runs when that instance unloads or
	 *  reloads — not at session end, because a shared instance may still serve
	 *  other sessions (the plugin fiber owns its services). The runner
	 *  isolates a throw, and the service must not leave residual processes. */
	registerService(
		name: string,
		service: { start?: () => void | Promise<void>; stop?: () => void | Promise<void> },
	): void;

	/** Replace one memory backend implementation for this process. The returned
	 *  disposer restores the built-in backend and is also run automatically when
	 *  the extension unloads or reloads. Only one provider per backend id may be
	 *  registered at a time. */
	registerMemoryBackendProvider(provider: MemoryBackendProvider): () => void;

	/** Contribute a theme token (a *new* key, never overriding a built-in theme
	 *  color/background/symbol). The runner aggregates these and hands them to
	 *  the theme subsystem; deleting the extension removes the token and
	 *  re-renders the theme. */
	registerThemeToken(key: string, value: string): void;
	/** Contribute a status-bar segment. The segment renders statically
	 *  (`label`), placed after the built-in model/mode/context segments and
	 *  ordered by `order` (ascending; registration order otherwise).
	 *  `renderKey` is a forward-compat hint for hosts that register named
	 *  renderers for a segment id. Dropped on unload so a re-added extension
	 *  re-registers it. */
	registerStatusBarSegment(id: string, options: { label: string; order?: number; renderKey?: string }): void;
	/** Contribute a floating-rail skin (the horizontal/vertical scroll progress
	 *  overlay). Skins are data, not renderer code: the GUI merges contributed
	 *  ids over the built-in catalog, so a theme bundle can own the rail's look
	 *  without shipping a component. Dropped on unload so a re-added extension
	 *  re-registers it. */
	registerScrollbarSkin(skin: ExtensionScrollbarSkin): void;
	/** Contribute a rail destination on the left destination column.
	 *
	 *  A destination is data (label, icon, the pair it morphs between, the
	 *  panel it owns), not renderer code: the host's rail draws the button, so
	 *  band alignment and the hover peek stay in one place. `label` is literal
	 *  display text, shown as written. A contributed id that matches a built-in
	 *  takes it over, which is how a plugin reshapes the column instead of
	 *  appending to it. Dropped on unload so a re-added extension re-registers
	 *  it. */
	registerDestination(destination: ExtensionDestination): void;

	// Effect ledger (every tracked plugin)
	// =========================================================================

	/**
	 * Register a cleanup for ANY side effect, not just a registration.
	 *
	 * The `register*` verbs are already undone on unload, but a plugin that
	 * opens something itself — a `setInterval`, a socket, a file watcher, an
	 * `AbortController` — had no way to have it reclaimed. Those leaks survived
	 * reload and accumulated: a plugin reloaded five times left four orphaned
	 * timers.
	 *
	 * The cleanup belongs to the scope the call was made in:
	 * called from `apply`, it lives with the extension's fiber and runs on
	 * unload or reload; called inside a session handler (`session_start`), it
	 * lives with the session fiber and runs when the session ends. A throw
	 * inside it is isolated so one bad cleanup cannot strand the rest.
	 *
	 * Returns a disposer that removes this one cleanup without unloading. When
	 * a plugin runs without a fiber (legacy mount), the per-instance ledger is
	 * still used and the cleanup runs on unload and session shutdown.
	 */
	effect(cleanup: () => void | Promise<void>, label?: string): () => void;

	/**
	 * Fiber-scoped state for this plugin.
	 *
	 * Module-level variables are the wrong home for plugin state: the same
	 * module can be instantiated more than once per process (the session loader,
	 * the `ext.call` compiler and the cordis runtime each hold their own), so a
	 * module variable is silently split into several values — a plugin that
	 * captured the session context in one saw `null` through its own RPC.
	 *
	 * State here is per-plugin-instance (shared across every face of one plugin)
	 * and cleared on unload (so a reload does not inherit the previous life).
	 *
	 * ⚠️ **Track A (cordis plugins) only**, for the same reason as
	 * {@link effect}.
	 */
	readonly state?: {
		get<T>(key: string): T | undefined;
		set<T>(key: string, value: T): void;
		has(key: string): boolean;
		delete(key: string): boolean;
		keys(): string[];
	};

	/**
	 * Read a service another plugin `provide`s — the delivery half of `inject`.
	 *
	 * Declaring the name in `inject` is what makes a missing service a LOAD-time
	 * error; this returns `undefined` at runtime when the provider has since
	 * unloaded, so a plugin must handle that case anyway (a provider can go away
	 * at any moment). Host service names (`credentials`, `llm`, …) resolve to
	 * `undefined` here — those are capabilities you already hold as
	 * `pi.credentials` etc.
	 *
	 * ⚠️ **Track A (cordis plugins) only**, for the same reason as
	 * {@link effect}.
	 */
	service?<T = unknown>(name: string): T | undefined;

	// Actions
	// =========================================================================

	/**
	 * Send a custom message to the session.
	 *
	 * `deliverAs: "nextTurn"` keeps the message hidden from the editable pending-message UI.
	 * If `triggerTurn` is also true while the current turn is still unwinding, the session schedules
	 * an internal continuation that consumes the message on the next turn.
	 */
	sendMessage<T = unknown>(
		message: CustomMessagePayload<T>,
		options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
	): void;

	/** Send a user prompt: idle starts a turn; streaming queues as steer unless deliverAs is set. */
	sendUserMessage(
		content: string | (TextContent | ImageContent)[],
		options?: { deliverAs?: "steer" | "followUp" },
	): void;

	/** Append a custom entry to the session for state persistence (not sent to LLM). */
	appendEntry<T = unknown>(customType: string, data?: T): void;

	/** Execute a shell command. */
	exec(command: string, args: string[], options?: ExecOptions): Promise<ExecResult>;

	/** Get the list of currently active tool names. */
	getActiveTools(): string[];

	/** Get all configured tools (built-in + extension tools) with schema and source metadata. */
	getAllTools(): ToolInfo[];

	/** Set the active tools by name. */
	setActiveTools(toolNames: string[]): Promise<void>;

	/** Get available slash commands in the current session. */
	getCommands(): SlashCommandInfo[];

	/** Set the current model. Returns false if no API key available. */
	setModel(model: Model): Promise<boolean>;

	/** Get current thinking level. */
	getThinkingLevel(): ThinkingLevel | undefined;

	/** Set thinking level for the current session. */
	setThinkingLevel(level: ThinkingLevel): void;

	/** Get a snapshot of the current session's per-family service tiers. */
	getServiceTiers(): Readonly<ServiceTierByFamily>;

	/**
	 * Set one provider family's service tier for subsequent requests, or clear
	 * its session override with `undefined`.
	 */
	setServiceTier<Family extends ServiceTierFamily>(
		family: Family,
		tier: ExtensionServiceTier<Family> | undefined,
	): void;

	/** Get the current session name. */
	getSessionName(): string | undefined;

	/** Set the session name. Persists to the session file. */
	setSessionName(name: string): Promise<void>;

	// =========================================================================
	// Provider Registration
	// =========================================================================

	/**
	 * Register or override a model provider.
	 *
	 * If `models` is provided: replaces all existing models for this provider.
	 * If only `baseUrl` is provided: overrides the URL for existing models.
	 * If `streamSimple` is provided: registers a custom API stream handler.
	 *
	 * @example
	 * // Register a new provider with custom models and streaming
	 * pi.providers.register("google-vertex-claude", {
	 *   baseUrl: "https://us-east5-aiplatform.googleapis.com",
	 *   apiKey: "GOOGLE_CLOUD_PROJECT",
	 *   api: "vertex-claude-api",
	 *   streamSimple: myStreamFunction,
	 *   models: [
	 *     {
	 *       id: "claude-sonnet-4@20250514",
	 *       name: "Claude Sonnet 4 (Vertex)",
	 *       reasoning: true,
	 *       thinking: { mode: "anthropic-adaptive", efforts: ["minimal", "low", "medium", "high"] },
	 *       input: ["text", "image"],
	 *       cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
	 *       contextWindow: 200000,
	 *       maxTokens: 64000,
	 *   ]
	 * });
	 *
	 * @example
	 * // Override baseUrl for an existing provider
	 * pi.providers.register("anthropic", {
	 *   baseUrl: "https://proxy.example.com"
	 * });
	 */
	registerProvider(name: string, config: ProviderConfig): void;

	/**
	 * Unregister a provider previously registered by an extension.
	 *
	 * Removes extension-provided models and restores overridden built-in models.
	 * Has no effect when the provider is not registered.
	 */
	unregisterProvider(name: string): void;

	/**
	 * Register a media generation provider (image or video backend) contributed
	 * by an extension. The entry appears in the media settings UI (credential
	 * status, key entry, model picker) and becomes selectable by the matching
	 * generation tool. Built-in providers are registered separately; extension
	 * ids must not collide with them (registration throws).
	 */
	registerMediaProvider(config: MediaProviderConfig): void;

	/**
	 * Unregister a media provider previously registered by this extension.
	 * Has no effect when the id is unknown or owned by another source.
	 */
	unregisterMediaProvider(id: string): void;

	/**
	 * Register a named design system (style asset bundle: palette swatches,
	 * GUI token overrides, and a prompt brief) contributed by an extension.
	 * The entry appears in the `design.systems.list` RPC and becomes
	 * selectable via `projectMetadata.designSystemId` at session creation;
	 * its promptSection is injected into the session prompt (order 40, after
	 * mode preset sections). Built-in ids are reserved — registration throws
	 * on collision, and ids must be kebab-case.
	 */
	registerDesignSystem(system: DesignSystemConfig): void;

	/**
	 * Unregister a design system previously registered by this extension.
	 * Has no effect when the id is unknown or owned by another source.
	 */
	unregisterDesignSystem(id: string): void;
	/** Shared event bus for extension communication. */
	events: EventBus;
}

// ============================================================================
// Provider Registration Types
// ============================================================================
/** Configuration for registering a provider via pi.providers.register(). */
export interface ProviderConfig {
	/** Base URL for the API endpoint. Required when defining models. */
	baseUrl?: string;
	/** API key or environment variable name. Required when defining models unless oauth is provided. */
	apiKey?: string;
	/** API type identifier. Required when registering streamSimple or when models don't specify one. */
	api?: Api;
	/** Custom streaming function for non-built-in APIs. */
	streamSimple?: (
		model: Model<Api>,
		context: GenerateContext,
		options?: SimpleStreamOptions,
	) => AssistantMessageEventStream;
	/** Custom headers to include in requests. */
	headers?: Record<string, string>;
	/** If true, adds Authorization: Bearer header with the resolved API key. */
	authHeader?: boolean;
	/** Models to register. If provided, replaces all existing models for this provider. */
	models?: ProviderModelConfig[];
	/** OAuth provider for /login support. */
	oauth?: {
		/** Display name in login UI. */
		name: string;
		/** Run the provider login flow and return credentials (or a plain API key) to persist. */
		login(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials | string>;
		/** Refresh expired credentials. */
		refreshToken?(credentials: OAuthCredentials): Promise<OAuthCredentials>;
		/** Convert credentials to an API key string for requests. */
		getApiKey?(credentials: OAuthCredentials): string;
		/** Optional model rewrite hook for credential-aware routing (e.g., enterprise URLs). */
		modifyModels?(models: Model<Api>[], credentials: OAuthCredentials): Model<Api>[];
	};
	/**
	 * Async factory that fetches the live model list from the provider endpoint.
	 * Runs through the same SQLite model-cache as built-in providers (keyed by
	 * provider name, default 24 h TTL). Receives the resolved API key (undefined
	 * when unauthenticated). Mutually exclusive with `models`.
	 */
	fetchDynamicModels?: (apiKey: string | undefined) => Promise<readonly ProviderModelConfig[]>;
	/**
	 * Cache lifetime for this provider's dynamic-model discovery, in ms.
	 *
	 * The default is the host's 24 h built-in TTL — right for providers whose
	 * catalog is effectively static, too slow for one that serves per-model
	 * PRICING through the same endpoint (a credit multiplier that changed
	 * yesterday would keep showing in the selector all day). Jet-hub's own
	 * cadence for a tiered catalog is 5 minutes; pass that here.
	 */
	discoveryTtlMs?: number;
	/**
	 * Human-readable provider name for the model selector and settings UI.
	 *
	 * Without it the UI shows the raw registration id, which for a plugin that
	 * registers several channels of one vendor is indistinguishable noise
	 * (`auth-hub-codebuddy`, `auth-hub-workbuddy`, …).
	 */
	label?: string;
	/**
	 * Per-request credential resolution.
	 *
	 * Picks the credential for THIS request instead of using one fixed `apiKey` —
	 * the whole point of a multi-account pool, where the account that answers may
	 * differ per request and per session.
	 *
	 * Returning `undefined` means "no credential for this request"; the host
	 * then reports the provider as unavailable rather than sending an
	 * unauthenticated request.
	 *
	 * Async, and carries the abort signal so a slow credential lookup is
	 * cancelled with the request it belongs to.
	 */
	resolveApiKey?: (context: {
		model: Model<Api>;
		sessionId?: string;
		signal?: AbortSignal;
	}) => Promise<string | undefined>;
}

/** Media generation backends an extension contributes via registerMediaProvider. */
export type MediaProviderKind = "image" | "video";

/** How a media provider resolves its credential. */
export type MediaProviderAuth =
	| {
			type: "apiKey" /** Env var name surfaced in the settings UI hint (e.g. "STABILITY_API_KEY"). */;
			envVar?: string;
	  }
	| { type: "oauth" };

/** One generation model offered by a media provider. */
export interface MediaProviderModel {
	id: string;
	label?: string;
}

/** Configuration for registering a media provider via pi.registerMediaProvider(). */
export interface MediaProviderConfig {
	/** Stable id in settings/tool vocabulary (kebab-case, must not collide with a built-in). */
	id: string;
	/** Display name in the media settings UI. */
	label: string;
	kind: MediaProviderKind;
	auth: MediaProviderAuth;
	/** Generation models this backend offers (first entry is the default). */
	models: MediaProviderModel[];
	/** API endpoint used for generation requests and connection tests. */
	baseUrl?: string;
	/** Credential check + request execution. Receives the resolved key (undefined when unset). */
	execute?: (input: {
		apiKey?: string;
		prompt: string;
		signal?: AbortSignal;
	}) => Promise<{ url?: string; error?: string }>;
}

/** Internal: one registered media provider tagged with its owning extension source. */
export interface RegisteredMediaProvider {
	config: MediaProviderConfig;
	sourceId: string;
}

/**
 * One secret an extension owns, as the extension side sees it.
 *
 * The OAuth fields exist because a plugin that logs in on the extension's
 * behalf has the same problem a provider does — a token that expires and a
 * refresh token that renews it — and re-deriving those names per plugin is how
 * the two halves drift apart.
 */
export interface ExtensionCredential {
	/** Bearer token, API key, or OAuth access token. */
	value: string;
	refreshToken?: string;
	/** Unix epoch ms; lets a caller refresh before a request fails rather than after. */
	expiresAt?: number;
	clientId?: string;
	clientSecret?: string;
	/** Anything the plugin needs to remember alongside the secret. */
	metadata?: Record<string, string>;
}

/**
 * An extension's credential slots, already namespaced to that extension.
 *
 * Every method takes the slot's `name` rather than a full identifier: the
 * extension's own id is supplied by the host, so an extension cannot read or
 * overwrite another one's secrets by guessing its id.
 */
export interface ExtensionCredentialStore {
	/** The unset slot is `null`, never a blank credential. */
	get(name: string): Promise<ExtensionCredential | null>;
	set(name: string, credential: ExtensionCredential): Promise<void>;
	/** Returns whether any backend held it, so "already gone" is distinguishable. */
	delete(name: string): Promise<boolean>;
	/** This extension's slot names. Never another extension's. */
	list(): Promise<string[]>;
	/**
	 * Whether the store is usable at all.
	 *
	 * Distinct from "the slot is empty": a corrupt or unwritable store means
	 * every subsequent `set` will fail, which a caller should learn about
	 * before it tries to log someone in rather than after.
	 */
	health(): Promise<{ healthy: boolean; issues: readonly { message: string }[] }>;
}

/**
 * A named design system contributed by an extension via pi.registerDesignSystem()
 * (M3 §3). Mirrors the built-in preset table in `presets/design-systems.ts`;
 * the daemon registry merges both for `design.systems.list` and prompt injection.
 */
export interface DesignSystemConfig {
	/** Stable kebab-case id. Built-in ids (minimal/glass/editorial/neubrutalism/darkneon) are reserved. */
	id: string;
	/** Display name for the preview rail. */
	label: string;
	/** One-line description surfaced in the hover card. */
	description: string;
	/** Palette swatches (hex) for the rail color strip — at most 6. */
	swatches: readonly string[];
	/** GUI token override fragment (existing token ladder keys only, no new tokens). */
	tokens: Record<string, string>;
	/** Prompt brief injected into the session prompt when this system is selected. */
	promptSection: {
		/** Section name in the composer; "design-system" by convention. */
		name: string;
		/** Slot order — 40 places the brief right after mode preset sections. */
		order: number;
		/** 给 agent 的设计简报(色彩/材质/排版基调)。 */
		text: string;
	};
	/** Optional session templates bundled with this system (preview rail / template rail). */
	templates?: unknown[];
}

/** Internal: one registered design system tagged with its owning extension source. */
export interface RegisteredDesignSystem {
	config: DesignSystemConfig;
	sourceId: string;
}

/** Configuration for a model within a provider. */
export interface ProviderModelConfig {
	/** Model ID (e.g., "claude-sonnet-4@20250514"). */
	id: string;
	/** Display name (e.g., "Claude Sonnet 4 (Vertex)"). */
	name: string;
	/** API type override for this model. */
	api?: Api;
	/** Whether the model supports extended thinking at all. */
	reasoning: boolean;
	/** Optional canonical thinking capability metadata for per-model effort support. */
	thinking?: Model["thinking"];
	/**
	 * Whether this model accepts native tool calls on the wire.
	 *
	 * `tools.format=auto` reads it: `false` makes the host inject an inband
	 * dialect prompt instead of sending provider-side `tools`, `true`/omitted
	 * keeps native tool calling. A provider that routes to a backend which
	 * silently drops `tools` (leaving the model to improvise markup) must
	 * declare `false` here — without it the model's own invented format leaks
	 * into the transcript and the turn stops with no tool result.
	 */
	supportsTools?: boolean;
	/** Supported input types. */
	input: ("text" | "image" | "video")[];
	/** Cost per million tokens. */
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
	/** Premium Copilot requests charged per user-initiated request. */
	premiumMultiplier?: number;
	/** Maximum context window size in tokens. */
	contextWindow: number;
	/** Maximum output tokens. */
	maxTokens: number;
	/** Custom headers for this model. */
	headers?: Record<string, string>;
	/** OpenAI compatibility settings. */
	compat?: ModelSpec<Api>["compat"];
}

/** Extension factory function type. Supports both sync and async initialization. */
export type ExtensionFactory = (
	pi: PluginAPI,
	/** Coerced values of the plugin's declared config fields
	 *  `apply(ctx, config)`). Empty for a plugin that declares none. */
	config?: Record<string, unknown>,
) => void | Promise<void>;

// ============================================================================
// Loaded Extension Types
// ============================================================================

export interface RegisteredTool<TParams extends TSchema = TSchema, TDetails = unknown> {
	definition: ToolDefinition<TParams, TDetails>;
	extensionPath: string;
}

/** Internal observer invoked when an already-loaded extension registers or replaces a tool. */
export type ToolRegistrationListener = (toolName: string) => void;

export interface ExtensionFlag {
	name: string;
	description?: string;
	type: "boolean" | "string";
	default?: boolean | string;
	extensionPath: string;
}

/** A notification a plugin pushes through a registered notification channel.
 *  The daemon (via the runner's `onNotification` sink) forwards it to the GUI,
 *  which renders it alongside its built-in notify events. */
export interface ExtensionNotificationMessage {
	/** Human-readable body text. */
	text: string;
	/** Optional title shown as the notification headline. */
	title?: string;
	/** Severity hint; the GUI maps it onto its notify palette. */
	kind?: "info" | "success" | "warning" | "error";
}

/** One notification channel contributed by an extension via
 *  `registerNotificationChannel`. The extension object holds the channel +
 *  its bound `send` so unloading (or reload) detaches every channel atomically. */
export interface ExtensionNotificationChannel {
	/** Channel id (`notification.channel.<id>` slot key). */
	channel: string;
	/** Display name shown in the GUI notification prefs. */
	label?: string;
	/** Push a message on this channel. */
	send: (message: ExtensionNotificationMessage) => void;
}

/** A long-lived background service declared by an extension via
 *  `registerService`. `start` runs when the extension loads; `stop` runs on
 *  unload / session shutdown / rollback and is guarded — it is always called,
 *  its throw is isolated, and the service must not leave residual processes. */
export interface ExtensionService {
	/** Unique service name (namespaced); typically `service.<id>`. */
	name: string;
	/** Optional lifecycle; `start` runs on load, `stop` on teardown. */
	start?: () => void | Promise<void>;
	stop?: () => void | Promise<void>;
}

/** A theme token contributed by an extension via `registerThemeToken`. The
 *  runner aggregates these and hands them to the theme subsystem, which adds
 *  ONLY new keys (never overriding a built-in theme color/background/symbol).
 *  On unload the token is dropped and the theme re-renders with it removed. */
export interface ExtensionThemeToken {
	/** Token key (namespaced, e.g. `ext.my-plugin.accent`). */
	key: string;
	/** Token value (a theme color hex, or any string the renderer reads). */
	value: string;
}

/** One status-bar segment contributed by an extension via
 *  `registerStatusBarSegment`. The segment renders statically (`label`),
 *  placed after the built-in model/mode/context segments and ordered by
 *  `order` (ascending; registration order otherwise). Dropped on unload so a
 *  re-added extension re-registers it. */
export interface ExtensionStatusBarSegment {
	/** Unique segment id (`statusbar.seg.<id>` slot key). */
	id: string;
	/** Static display label. */
	label: string;
	/** Order among daemon-contributed segments (ascending; registration order otherwise). */
	order?: number;
	/** Forward-compat renderer hint for hosts that register named renderers. */
	renderKey?: string;
}

/** One scrollbar skin contributed by an extension (registerScrollbarSkin).
 *  The bar is native, so a skin is data, not renderer code: the daemon
 *  validates the shape, `extensions.list` carries it, and the GUI merges
 *  contributed ids over the built-in catalog. Only `colors.accent` and `size`
 *  reach the bar; the palette is written as CSS variables on `<html>`. */
export interface ExtensionScrollbarSkin {
	/** Registry id; a contributed id replaces the built-in with the same id. */
	id: string;
	/** Picker label (plugin-owned plain text, not a host i18n key). */
	displayName: string;
	/** Legacy geometry field kept for wire compatibility; the native bar
	 *  renders one capsule and selects a built-in recipe by skin id. */
	base: "gummy" | "pacman";
	/** Theme-bound CSS colours (a raw colour, `var(...)` or `color-mix(...)`). */
	colors: {
		accent: string;
		track: string;
		eaten: string;
	};
	/** Bar width in px (clamped to 6–16). */
	size: number;
	/** Legacy glyph field kept for wire compatibility; unused natively. */
	pacGlyph?: string | null;
}

type HandlerFn = (...args: unknown[]) => Promise<unknown>;

export type SendMessageHandler = <T = unknown>(
	message: CustomMessagePayload<T>,
	/**
	 * `deliverAs: "nextTurn"` queues hidden custom context for the next turn.
	 * When paired with `triggerTurn: true` during prompt teardown, the session schedules
	 * an internal continuation without surfacing the message in the editable pending queue.
	 */
	options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
) => void;

export type SendUserMessageHandler = (
	content: string | (TextContent | ImageContent)[],
	options?: { deliverAs?: "steer" | "followUp" },
) => void;

export type AppendEntryHandler = <T = unknown>(customType: string, data?: T) => void;

export type GetActiveToolsHandler = () => string[];

export type GetAllToolsHandler = () => ToolInfo[];

export type GetCommandsHandler = () => SlashCommandInfo[];

export type SetActiveToolsHandler = (toolNames: string[]) => Promise<void>;

export type SetModelHandler = (model: Model) => Promise<boolean>;

export type GetThinkingLevelHandler = () => ThinkingLevel | undefined;

export type SetThinkingLevelHandler = (level: ThinkingLevel, persist?: boolean) => void;

export type GetServiceTiersHandler = () => ServiceTierByFamily;
/** Route one extension notification to the runner's sink (daemon → GUI). */
export type EmitNotificationHandler = (channel: string, message: ExtensionNotificationMessage) => void;

/** Shared state created by loader, used during registration and runtime. */
export interface ExtensionRuntimeState {
	flagValues: Map<string, boolean | string>;
	/** Provider registrations queued during extension loading, processed during session initialization */
	pendingProviderRegistrations: Array<{ name: string; config: ProviderConfig; sourceId: string }>;
	/** Queue a provider registration until initialization, then apply it immediately. */
	registerProvider(name: string, config: ProviderConfig, sourceId: string): void;
	/** Remove a queued or initialized provider registration. */
	unregisterProvider(name: string, sourceId: string): void;
	/**
	 * Session prompt host, set by a session before extension factories run.
	 * Factories reach it through `pi.promptHost`; a session also replays and
	 * clears per-owner ledgers on enable/disable/reload. Absent when no
	 * session is wiring one (host-level loads, CLI preload).
	 */
	promptHost?: PromptHostSurface;
	/** Per-owner registration ledgers for {@link ExtensionRuntime.promptHost} replay. */
	readonly promptHostLedgers: Map<string, ScopedPromptHostLedger>;
}

/** Shared state created by loader (media registry seam). */
export interface ExtensionMediaRegistryState {
	/** Media provider registrations queued during extension loading, processed during session initialization. */
	pendingMediaProviderRegistrations: RegisteredMediaProvider[];
	/** Queue a media provider registration until initialization, then apply it immediately. */
	registerMediaProvider(config: MediaProviderConfig, sourceId: string): void;
	/** Remove a queued or initialized media provider registration. */
	unregisterMediaProvider(id: string, sourceId: string): void;
}

/** Shared state created by loader (design system registry seam, M3 §3). */
export interface ExtensionDesignRegistryState {
	/** Design system registrations queued during extension loading, processed during session initialization. */
	pendingDesignSystemRegistrations: RegisteredDesignSystem[];
	/** Queue a design system registration until initialization, then apply it immediately. */
	registerDesignSystem(config: DesignSystemConfig, sourceId: string): void;
	/** Remove a queued or initialized design system registration. */
	unregisterDesignSystem(id: string, sourceId: string): void;
}

/**
 * One magic keyword as held after registration — the declaration plus the
 * extension that contributed it, so a keyword can be attributed and dropped.
 */
export interface RegisteredMagicKeyword extends ExtensionMagicKeyword {
	/** Extension path that declared this keyword (identity for unload). */
	sourceId: string;
}

/**
 * Shared state created by loader (magic keyword registry seam).
 *
 * Keywords are queued during extension loading and read by the session that
 * builds notices. A session reads the live list rather than a snapshot taken at
 * load: an extension enabled or reloaded mid-life must start (or stop)
 * contributing its keyword without a restart.
 */
/** Action implementations for ExtensionAPI methods. */
export interface ExtensionActions {
	sendMessage: SendMessageHandler;
	sendUserMessage: SendUserMessageHandler;
	appendEntry: AppendEntryHandler;
	setLabel: (targetId: string, label: string | undefined) => void;
	getActiveTools: GetActiveToolsHandler;
	getAllTools: GetAllToolsHandler;
	setActiveTools: SetActiveToolsHandler;
	getCommands: GetCommandsHandler;
	setModel: SetModelHandler;
	getThinkingLevel: GetThinkingLevelHandler;
	setThinkingLevel: SetThinkingLevelHandler;
	getServiceTiers?: GetServiceTiersHandler;
	setServiceTier?: SetServiceTierHandler;
	getSessionName: () => string | undefined;
	setSessionName: (name: string) => Promise<void>;
	/** Route an extension notification to the configured sink (runner → GUI). */
	emitNotification?: EmitNotificationHandler;
}

/** Actions for ExtensionContext (ctx.* in event handlers). */
export interface ExtensionContextActions {
	getModel: () => Model | undefined;
	isIdle: () => boolean;
	abort: () => void;
	hasPendingMessages: () => boolean;
	shutdown: () => void;
	getContextUsage: () => ContextUsage | undefined;
	compact: (instructionsOrOptions?: string | CompactOptions) => Promise<void>;
	runIdleCompaction?: () => Promise<void>;
	runMemoryEnqueue?: () => Promise<void>;
	hasDraftInput?: () => boolean;
	runEphemeralTurn?: (options: {
		promptText: string;
		signal?: AbortSignal;
		modelSource?: "sideChannel" | "session";
	}) => Promise<{ replyText: string }>;
	getGoalModeState?: () => GoalModeState | undefined;
	getTodoPhases?: () => TodoPhase[];
	recordRecap?: (reply: string) => void;
	showRecap?: (reply: string) => void;
	showSuggestion?: (suggestion: string) => void;
	isSettled?: () => boolean;
	getSystemPrompt: () => string[];
}

/** Actions for ExtensionCommandContext (ctx.* in command handlers). */
export interface ExtensionCommandContextActions {
	getContextUsage: () => ContextUsage | undefined;
	waitForIdle: () => Promise<void>;
	newSession: (options?: {
		parentSession?: string;
		setup?: (sessionManager: SessionManager) => Promise<void>;
	}) => Promise<{ cancelled: boolean }>;
	branch: (entryId: string) => Promise<{ cancelled: boolean }>;
	navigateTree: (targetId: string, options?: { summarize?: boolean }) => Promise<{ cancelled: boolean }>;
	compact: (instructionsOrOptions?: string | CompactOptions) => Promise<void>;
	switchSession: (sessionPath: string) => Promise<{ cancelled: boolean }>;
	reload: () => Promise<void>;
}

/** Full runtime = state + actions, including host-compatible service-tier fallbacks. */
export type SetServiceTierHandler = (family: ServiceTierFamily, tier: ServiceTier | undefined) => void;

/**
 * The Cordis event surface used for lifecycle events that are already migrated.
 * Structural on purpose: the loader/runtime live in loader.ts, and importing
 * the concrete GenerateContext type here would tie the contract to one implementation.
 */
export interface ExtensionEventBusSurface {
	on(name: string, listener: (...args: unknown[]) => unknown, options?: { prepend?: boolean }): () => boolean;
	serial(name: string, ...args: unknown[]): Promise<unknown>;
	parallel(name: string, ...args: unknown[]): Promise<unknown>;
}

export interface ExtensionRuntime
	extends ExtensionRuntimeState,
		ExtensionMediaRegistryState,
		ExtensionDesignRegistryState,
		ExtensionActions {
	/** The plugin generation these registrations belong to (the agent scope).
	 *  A session copies it onto its ToolSession so scoped tool providers shadow
	 *  the process-global default. */
	pluginScope?: string;
	/** Service names this session's plugins publish to each other. First load
	 *  and hot reload both mount through it, so a dependency that resolved at
	 *  load time still resolves after a reload. */
	sessionServices?: SessionServiceLedger;
	/** Cordis event context owning the migrated lifecycle listeners. */
	eventBus?: ExtensionEventBusSurface;
	/** The host EventBus this runtime's session plugins were created with. */
	sessionEventBus?: EventBus;
	/** Live listener counts per migrated event, so `hasHandlers` stays exact. */
	eventHandlerCounts?: Map<string, number>;
	/** The runner's error channel for migrated listeners (timeout / throw). */
	eventErrorSink?: (error: { extensionPath: string; event: string; error: string }) => void;
	/** Tool-registration promises started inside a handler, drained within the
	 *  same timeout budget (the runner owns the barrier). */
	awaitPendingRegistrations?: () => Promise<void> | undefined;
	/** Non-cancel results from `session_before_*` listeners, keyed by the event
	 *  object of the current dispatch (last one wins, matching the old loop). */
	beforeEventResults?: WeakMap<object, unknown>;
	/** The runner's handler executor: timeout, signal, tool-registration drain
	 *  and error reporting for one listener. Cordis dispatch calls this so the
	 *  fail-closed gate keeps exactly the legacy semantics. */
	handlerExecutor?: (
		handler: (event: unknown, ctx: ExtensionContext) => unknown,
		event: { type: string },
		ctx: ExtensionContext,
		extension: Extension,
		timeoutMs: number,
		onFailure: (kind: "timeout" | "error", message: string) => unknown,
		signal?: AbortSignal,
	) => Promise<unknown>;
	getServiceTiers: GetServiceTiersHandler;
	setServiceTier: SetServiceTierHandler;
}

/** One prompt section contributed by an extension (registerPrompt).
 *  Composed into
 *  the session prompt alongside mode + user sections by source.
 *  `text` may be a function, rendered on every prompt rebuild; returning
 *  undefined/null omits the section for that build. */
export interface ExtensionPromptSection {
	name: string;
	order: number;
	text: PromptText;
}

/** A preset declared by an extension (registerMode — v2 candidate §5.5).
 *  Merged into modes.list alongside file-based presets; the extension's own
 *  prompt sections use source `mode:<id>` so a mode switch swaps them atomically. */
export interface ExtensionShortcut {
	shortcut: KeyId;
	description?: string;
	handler: (ctx: ExtensionContext) => Promise<void> | void;
	extensionPath: string;
}

export interface ExtensionModeDefinition {
	id: string;
	label?: string;
	description?: string;
	extends?: string[];
	/** 创建会话时的默认模型档位(settings.modelRoles 键或内置角色;§6.1)。 */
	modelRole?: string;
	extensions?: string[];
	/**
	 * Cordis plugins this preset composes, in order.
	 *
	 * Same shape a file-declared preset carries (`presets/resolve.ts`), because a
	 * preset is a composition wherever it is declared — an extension that ships one
	 * must be able to state the same thing a file can, or the two sources would
	 * produce presets with different powers.
	 */
	plugins?: PresetPluginRow[];
	prompt?: ExtensionPromptSection[];
	promptComplete?: boolean;
	runtimeContext?: boolean;
	settings?: Record<string, unknown>;
}

/** Loaded extension with all registered items. */
export interface Extension {
	path: string;
	resolvedPath: string;
	/**
	 * Which plugin track loaded this entry.
	 *
	 * `plugin` is Track A (a Cordis package: named `name`/`inject`/`provide`/
	 * `apply`, `ctx.*` surfaces). `extension` is Track B (the legacy
	 * `export default (pi)` shape kept for other agents' formats). The two
	 * register tools into the same `tools` map, so this is the only reliable
	 * way to tell whose registration a name is.
	 */
	track?: "plugin" | "extension";
	label?: string;
	/** Host EventBus this instance was created with; a reload remounts on it. */
	eventBus?: EventBus;
	/** The validated config object `apply` received (volatile fields are refs). */
	config?: Record<string, unknown>;
	tools: Map<string, RegisteredTool<any, any>>;
	toolRegistrationListeners?: Set<ToolRegistrationListener>;
	assistantThinkingRenderers: AssistantThinkingRenderer[];
	fileWriteFallbackHandlers: FileWriteFallbackHandler[];
	fileDeleteFallbackHandlers: FileDeleteFallbackHandler[];
	messageRenderers: Map<string, MessageRenderer>;
	composerShapes: Map<string, ComposerShapeDefinition>;
	commands: Map<string, RegisteredCommand>;
	flags: Map<string, ExtensionFlag>;
	shortcuts: Map<KeyId, ExtensionShortcut>;
	/** Settings contributed by the extension (registerSetting). Merged into
	 *  the settings.schema surface so the GUI/TUI settings panel shows them
	 *  only while the extension is enabled (swarm style extension). */
	settings: Map<string, ExtensionSetting>;
	/** Disposers for the settings registered into the host registry. */
	settingDisposers?: Array<() => void>;
	/** Renderer-side components contributed by the extension
	 *  (registerComponent), in registration order. */
	components: ExtensionComponent[];
	/** Prompt sections contributed by the extension (registerPrompt), in
	 *  registration order. Composed with source `ext:<path>` at session
	 *  build and dropped on extension reload (modes v2 §5.5). */
	promptSections: ExtensionPromptSection[];
	/** Presets declared by the extension (registerMode), in registration order. */
	modes: ExtensionModeDefinition[];
	/** Daemon-side JSON-RPC methods contributed by the extension
	 *  (registerRpc): the GUI invokes them
	 *  via the `ext.call` daemon RPC, giving slot components a callback
	 *  channel into their own daemon-side logic. */
	rpcs: Map<string, ExtensionRpcHandler>;
	/**
	 * HTTP routes contributed by the extension (registerWebRoute).
	 *
	 * The daemon mounts them on its loopback web server under the extension's own
	 * `/api/<namespace>/` prefix, so a plugin can serve its own API and event
	 * streams instead of polling `ext.call`. Paths here are the ABSOLUTE ones the
	 * router uses (the namespace is applied at registration); a plugin never
	 * names the site root.
	 */
	webRoutes: ScopedWebRoute[];
	/** Skills declared by the extension (registerSkill): virtual skills
	 *  merged into the daemon skills.list / extensions center alongside
	 *  file-discovered skills. */
	skills: ExtensionSkillDeclaration[];
	/** Session-scoped task agents declared through registerSubagent. */
	subagents: Map<string, AgentDefinition>;
	/** Renderer-side per-tool views contributed by the extension
	 *  (registerToolView): compiled to ESM by the daemon and dispatched by
	 *  tool name in the transcript. */
	toolViews: ExtensionToolView[];
	/** Widget types contributed by the extension (registerWidget): the
	 *  daemon-side metadata validates payloads and drives the agent schema;
	 *  `moduleUrl` is compiled for the GUI renderer registry. */
	widgets: ExtensionWidget[];
	/** Markdown block kinds contributed by the extension
	 *  (registerMarkdownBlock): the GUI routes a message's blocks by kind, so a
	 *  contribution replaces or adds one renderer without touching the parser. */
	markdownBlocks: ExtensionMarkdownBlock[];
	/** Notification channels registered by the extension
	 *  (registerNotificationChannel): the runner routes every `send` call
	 *  through its `onNotification` sink, and drops the whole list on unload. */
	notificationChannels: ExtensionNotificationChannel[];
	/** Background services declared by the extension (registerService): the
	 *  runner calls each `start` on load and each `stop` on unload/shutdown. */
	services: ExtensionService[];
	/** Disposers for memory backend providers registered by the extension;
	 *  run on unload/reload before another provider may take the same id. */
	memoryBackendProviders: Array<() => void>;
	/** Disposers for Cordis event listeners registered by the extension.
	 *  Kept apart from the effect ledger: a session stop drains effects but the
	 *  runner may be reused, so listeners stay until an actual reload/unload.
	 *  With a fiber they are also fiber-owned; this list keeps the count exact
	 *  for diagnostics and covers loaders that run without one. */
	eventListenerDisposers?: Array<() => void>;
	/** The extension's own Cordis fiber (a plugin is a fiber). `pi.on`
	 *  registers inside it, so disposal — reload, unload, rollback — is one
	 *  `fiber.dispose()` instead of a second ownership mechanism. `state` and
	 *  `getEffects` are live reads for diagnostics (extension center, host
	 *  runtime inspection); disposal stays the only mutation. */
	fiber?: {
		dispose(): Promise<void>;
		readonly state?: number;
		getEffects?(): ReadonlyArray<{ label: string }>;
	};
	/** Releases the seat declarations this instance made (`provides`), so a
	 *  contribution riding one of its seats stops while the plugin code is still
	 *  loaded. Run before the fiber disposes. */
	seatDeclarations?: Array<() => void>;
	/** Magic keywords this extension declared (`ctx.magicKeywords.register`).
	 *  They live on the record, not in a loader queue, so unloading the plugin
	 *  removes its words with it. */
	magicKeywords: RegisteredMagicKeyword[];
	/** Services were started for this instance. They belong to the instance
	 *  (not the session), so a shared instance starts them once. */
	servicesStarted?: boolean;
	/** Theme tokens contributed by the extension (registerThemeToken), merged
	 *  into the theme as *new* keys only; dropped on unload so the theme
	 *  re-renders with them removed. */
	themeTokens: ExtensionThemeToken[];
	/** Media providers registered by the extension (registerMediaProvider),
	 *  in registration order; dropped on unload/reload. */
	mediaProviders: RegisteredMediaProvider[];
	/** Design systems registered by the extension (registerDesignSystem),
	 *  in registration order; dropped on unload/reload (M3 §3). */
	designSystems: RegisteredDesignSystem[];
	/** Status-bar segments contributed by the extension (registerStatusBarSegment),
	 *  rendered after the built-ins by `order`; dropped on unload. */
	statusBarSegments: ExtensionStatusBarSegment[];
	/** Scrollbar skins contributed by the extension (registerScrollbarSkin),
	 *  merged over the built-in catalog by id; dropped on unload. */
	scrollbarSkins: ExtensionScrollbarSkin[];
	/** Rail destinations contributed by the extension (registerDestination),
	 *  merged over the built-in column by id; dropped on unload. */
	destinations: ExtensionDestination[];
}

/** One setting contributed by an extension via registerSetting. Mirrors the
 *  static settings-schema item shape (key, type, default, ui metadata). */
export interface ExtensionSetting {
	key: string;
	type: "boolean" | "enum" | "string" | "number";
	default: unknown;
	ui: {
		tab: string;
		group: string;
		label: string;
		description?: string;
		options?: readonly { value: string; label: string; description?: string }[];
		/** Declarative gate: show only while another setting has the stated value. */
		condition?: SettingCondition;
		/** Config-only setting: readable/writable but never listed. */
		hidden?: boolean;
		/** Only affects the terminal surface; the GUI lists it muted. */
		tuiOnly?: boolean;
	};
	/** Write-time guard :
	 *  invoked by the daemon `settings.set` RPC before persisting a value for
	 *  this key. Return an error message to refuse the write; return `void`
	 *  (or `undefined`) to accept it. Runs on the host side, so constraints
	 *  the schema cannot express (endpoint reachability, cross-key
	 *  consistency, …) can refuse the write instead of failing at use time. */
	validate?: (value: unknown) => string | void;
	/** Never echo this value back to a UI or export it without an explicit request. */
	credential?: boolean;
}

/**
 * A renderer-side component contributed by an extension: the GUI mounts
 * it into a named slot by dynamically importing
 * the compiled module. The daemon compiles `moduleUrl` to ESM JavaScript
 * (bun.build) and serves the code through `extensions.list`, so the
 * renderer never touches the extension's source tree.
 */
export interface ExtensionComponent {
	/** Slot id the renderer exposes (e.g. "settings.extensions"). */
	slot: string;
	/** Extension-relative module path (e.g. "./ui/greeting.tsx"). */
	moduleUrl: string;
	/** Display label (settings list, load errors). */
	label?: string;
	/** List-slot render order (ascending; registration order otherwise). */
	order?: number;
	/** Entry identity within its slot. A list seat can hold several entries from
	 *  one plugin (one dock entry per pill); an `id` lets another plugin replace
	 *  or address exactly that entry instead of the plugin's whole contribution. */
	id?: string;
	/** panel.tab.*: always shows a rail launcher; on-demand tabs are opened by
	 * session content or an explicit tool panel request. */
	availability?: "always" | "on-demand";
	/** conversation.chat.node seat: the node kinds (transcriptNodeKind entryKey)
	 *  this renderer owns. A component with no entryKinds does not
	 *  participate in per-kind node dispatch (it targets other exact slots).
	 *  DSH `conversation.chat.node` entryKey analog. */
	entryKinds?: string[];
	/** Nav glyph for settings pages (IconName or short label). DSH
	 *  `settings.section` owner option: the registrant, not the shell, names the
	 *  icon its section renders with. */
	icon?: string;
	/** Extra search terms for the settings search (owner-provided, like the
	 *  shell's built-in section keywords). */
	keywords?: readonly string[];
	/**
	 * Seats this component renders, so they are live exactly while it is.
	 *
	 * `cordis_inspect { provider: "slots", method: "catalog" }` lists every seat;
	 * a hub component (the composer, the settings shell) names the children it
	 * renders here. A contributor targeting a seat that no component declares
	 * waits instead of rendering into nothing; `ctx.slots.inject` is that wait.
	 * Root seats the app shell always renders are declared at startup and need
	 * no entry here.
	 */
	provides?: readonly string[];
}

/**
 * Daemon-side JSON-RPC handler.
 * Registered via {@link ExtensionAPI.registerRpc}; the GUI slot component
 * invokes it through the daemon `ext.call` RPC with
 * `{ extensionId, method, params, sessionId }`.
 *
 * Runs in the daemon's extension-load context (the same factory invocation
 * that serves slot components), so the handler receives a bare runtime:
 * `pi.exec`, `pi.logger`, and pure computation are available; session-bound
 * actions (sendMessage/setModel/…) are not wired in that context.
 */
export type ExtensionRpcHandler = (
	params: unknown,
	ctx: { cwd: string; sessionId?: string },
) => unknown | Promise<unknown>;

/** One virtual skill declared by an extension (registerSkill). Merged
 *  into the daemon skills.list alongside file-discovered
 *  skills; there is no backing SKILL.md file. */
export interface ExtensionSkillDeclaration {
	name: string;
	description: string;
	/** SKILL.md-style markdown body (served by skills.read). */
	content: string;
	/** Hide from listings (mirrors SKILL.md frontmatter `hide`). */
	hide?: boolean;
}

/**
 * One magic keyword contributed by an extension (registerMagicKeyword).
 *
 * The notice is appended as a hidden custom message attributed to the user, the
 * same shape the built-in keywords use, so the model sees it while the
 * transcript does not.
 */
export interface ExtensionMagicKeyword {
	/** The keyword's identity, lowercase (e.g. "deepdive"). Also its setting key:
	 *  `magicKeywords.<name>`. This need not be the typed word — see `trigger`. */
	name: string;
	/**
	 * The word the composer matches, lowercase. Defaults to `name`.
	 *
	 * Separated from `name` because a trigger word and its identity can differ:
	 * the built-in `workflow` keyword triggers on the word "workflowz" (the
	 * extra z keeps it from colliding with ordinary prose about workflows), and
	 * its setting key stays `magicKeywords.workflow`.
	 */
	trigger?: string;
	/** Human-readable one-liner, shown in the extension center. */
	description: string;
	/**
	 * The static notice appended when the keyword fires.
	 *
	 * Used as-is unless `renderNotice` is also declared, in which case the
	 * static text serves as the fallback when the hook declines to render.
	 */
	notice: string;
	/** Custom message type carrying the notice (e.g. "deepdive-notice"). */
	noticeType?: string;
	/**
	 * Per-submission notice rendering, for keywords whose notice depends on
	 * turn context (the built-in orchestrate renders the active tool list,
	 * workflow the task-batch setting).
	 *
	 * Return a string to use it as the notice; return `undefined` to DECLINE —
	 * the keyword does not fire this turn (orchestrate declines when the task
	 * tool is absent, because a notice demanding subagent dispatch would ask
	 * for a capability the session does not have). Declining is how a keyword
	 * expresses "conditions not met", distinct from an empty notice.
	 */
	renderNotice?: (ctx: MagicKeywordNoticeContext) => string | undefined;
	/**
	 * Editor gradient, the same affordance the built-in keywords have: typing
	 * the word paints it with a swept hue so it reads as active, not as prose.
	 *
	 * A hue RANGE rather than a callback — an extension declaring a keyword
	 * should not need to know the host's color-mode machinery, and a range
	 * covers every gradient the built-ins use (ultrathink sweeps 0..330,
	 * orchestrate 150..280, workflow 30..150).
	 *
	 * Absent → the keyword still works, it just is not painted. Omitting it is
	 * a legitimate choice for a keyword that should stay visually quiet.
	 */
	highlight?: {
		/** Hue in degrees at the first character. */
		from: number;
		/** Hue in degrees swept to by the last character. */
		to: number;
		/** Color stops across the sweep. Defaults to 14, as the built-ins use. */
		stops?: number;
	};
}

/**
 * The turn context a keyword's `renderNotice` sees.
 *
 * Plain data on purpose: an extension rendering a notice does not need — and
 * does not get — a live session handle. The fields are the ones the built-in
 * keyword notices actually consume; the shape grows with a real consumer, not
 * speculatively.
 */
export interface MagicKeywordNoticeContext {
	/** Tool names available in the submitting session. */
	tools: readonly string[];
	/** Whether task calls are batched (the workflow notice's fork). */
	taskBatch: boolean;
	/** Whether the scout subagent is available (the workflow notice's fork). */
	scoutAvailable: boolean;
}

/** One renderer-side per-tool view declared by an extension
 *  (registerToolView). The daemon compiles `moduleUrl` to ESM
 *  (same pipeline as registerComponent) and serves it via extensions.list
 *  `toolViews`; the GUI dispatches by tool name in the transcript. */
export interface ExtensionToolView {
	/** Wire tool name this renderer replaces (e.g. "my_custom_tool"). */
	tool: string;
	/** Extension-relative module path (e.g. "./views/my-tool.tsx"). */
	moduleUrl: string;
	/** Display label (load errors, diagnostics). */
	label?: string;
}

export type { ExtensionDestination } from "../destinations";
export type { ExtensionMarkdownBlock, ExtensionWidget, ExtensionWidgetField } from "./widget-types";
/** Result of loading extensions. */
export interface LoadExtensionsResult {
	extensions: Extension[];
	errors: Array<{ path: string; error: string }>;
	runtime: ExtensionRuntime;
}

// ============================================================================
// Extension Error
// ============================================================================

export interface ExtensionError {
	extensionPath: string;
	event: string;
	error: string;
	stack?: string;
}
