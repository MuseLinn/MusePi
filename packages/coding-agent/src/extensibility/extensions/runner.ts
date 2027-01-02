/**
 * Extension runner - executes extensions and manages their lifecycle.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import * as fs from "node:fs";
import * as path from "node:path";
import { Context } from "@deepseek-ai/cordis";
import type {
	AgentMessage,
	AgentTool,
	AgentToolContext,
	AgentToolResult,
	AgentToolUpdateCallback,
} from "@musepi/pi-agent-core";
import type { CredentialDisabledEvent, ImageContent, Model, ProviderResponseMetadata } from "@musepi/pi-ai";
import type { KeyId } from "@musepi/pi-tui";
import { logger } from "@musepi/pi-utils";
import type { AsyncJobManager } from "../../async/job-manager";
import type { ModelRegistry } from "../../config/model-registry";
import type { Settings } from "../../config/settings";
import type { LocalProtocolOptions } from "../../internal-urls/local-protocol";
import type { MemoryRuntimeContext } from "../../memory-backend";
import type { PromptHostSurface, ScopedPromptHostLedger } from "../../prompts/host";
import { removeScopedPromptHostLedger, replayPromptHostLedger } from "../../prompts/host";
import { setExtensionThemeTokens, type Theme, theme } from "../../render/theme/theme";
import type { AsyncJobSnapshot } from "../../session/agent-session";
import type { SessionManager } from "../../session/session-manager";
import type { AgentDefinition } from "../../task/types";
import { addFileDeleteFallback, addFileWriteFallback } from "../../tools/file-write-fallback";
import { releaseSearchProviders as releaseSearchProvidersForOwner } from "../../web/search/registry";
import { pluginHostOwner } from "../plugin-runtime/plugin-api";
import { disposePluginPrimitives } from "../plugins/runtime/cordis-primitives";
import { updateVolatileValue } from "../plugins/runtime/declared-config";
import { isSharedSessionExtension } from "../plugins/runtime/session-loader";
import { PLUGIN_KEY } from "../plugins/services/plugin-carrier";
import type { BranchHandler, NavigateTreeHandler, NewSessionHandler } from "../session-handler-types";
import { hasCordisListeners } from "./bus-listeners";
import { loadExtensions } from "./loader";
import { ManagedTimers } from "./managed-timers";
import { type ExtensionMcpHost, ExtensionMcpRegistry } from "./mcp-servers";
import { createExtensionModelQuery } from "./model-api";
import {
	ExtensionScheduler,
	frameScheduledPrompt,
	type ScheduleCreate,
	type ScheduleRecord,
	type ScheduleUpdate,
} from "./schedule";
import { runInSessionScope, SESSION_SCOPE_TAG, sessionCarrier, tagRuntimeScope } from "./session-dispatch";
import { applyToolResultPatch } from "./tool-result-patch";
import type {
	AfterProviderResponseEvent,
	AssistantThinkingRenderer,
	BeforeAgentStartEvent,
	BeforeAgentStartEventResult,
	BeforeProviderRequestEvent,
	BeforeProviderRequestEventResult,
	CacheWarmingAction,
	CacheWarmingDecisionEvent,
	CompactOptions,
	ComposerShapeDefinition,
	ContextEvent,
	ContextUsage,
	Extension,
	ExtensionActions,
	ExtensionCommandContext,
	ExtensionCommandContextActions,
	ExtensionContext,
	ExtensionContextActions,
	ExtensionError,
	ExtensionEvent,
	ExtensionFlag,
	ExtensionMode,
	ExtensionModeDefinition,
	ExtensionMotionEffect,
	ExtensionNotificationChannel,
	ExtensionNotificationMessage,
	ExtensionRuntime,
	ExtensionScrollbarSkin,
	ExtensionSendFlightCurve,
	ExtensionSessionScope,
	ExtensionShortcut,
	ExtensionStatusBarSegment,
	ExtensionUIContext,
	ExtensionUIDialogOptions,
	ExtensionWidget,
	InputEvent,
	InputEventResult,
	McpNotificationEvent,
	MessageRenderer,
	RegisteredCommand,
	RegisteredTool,
	ResourcesDiscoverEvent,
	SessionBeforeBranchResult,
	SessionBeforeCompactResult,
	SessionBeforeSwitchResult,
	SessionBeforeTreeResult,
	SessionCompactingResult,
	SessionStopEvent,
	SessionStopEventResult,
	ToolCallEvent,
	ToolCallEventResult,
	ToolRegistrationListener,
	ToolResultEvent,
	ToolResultEventResult,
	UserBashEvent,
	UserBashEventResult,
	UserPythonEvent,
	UserPythonEventResult,
} from "./types";
import { type ExtensionUrlHost, ExtensionUrlRegistry, type UrlSchemeDefinition } from "./url-schemes";

/** Combined result from all before_agent_start handlers */
interface BeforeAgentStartCombinedResult {
	messages?: NonNullable<BeforeAgentStartEventResult["message"]>[];
	systemPrompt?: string[];
	/** A handler refused the prompt; `reason` is user-facing. */
	cancelled?: boolean;
	reason?: string;
}

export type ExtensionErrorListener = (error: ExtensionError) => void;

import {
	defaultExtensionHandlerTimeoutMs,
	EXECUTOR_WRAPPED_HOOK,
	handlerTimeoutForEvent,
	handlerTimeoutSignal,
	normalizeHandlerTimeout,
} from "./handler-timeout";

export {
	EXTENSION_HANDLER_TIMEOUT_MS,
	normalizeHandlerTimeout,
	SESSION_SHUTDOWN_HANDLER_TIMEOUT_MS,
	testSetExtensionHandlerTimeoutMs,
	testSetSessionShutdownHandlerTimeoutMs,
} from "./handler-timeout";

/**
 * Plugins that ship with the host: source-tree bundled plugins, the repo's
 * desktop plugin packages, and their staged release copies. Only these may
 * take over a built-in command name; an installed third-party plugin keeps
 * the collision warning because the user did not opt into losing `/memory`.
 */
function isHostOwnedExtension(ext: Extension): boolean {
	const normalized = ext.resolvedPath.replaceAll("\\", "/");
	return (
		normalized.includes("/plugins/") ||
		normalized.includes("/bundled-plugins/") ||
		normalized.includes("/desktop-plugins/") ||
		normalized.includes("/apps/desktop/src/plugins/")
	);
}

function throwUnsupportedServiceTierAction(): never {
	throw new Error("This extension host does not support service-tier actions");
}

const EXTENSION_HANDLER_TIMEOUT = Symbol("extensionHandlerTimeout");
const EXTENSION_HANDLER_ABORTED = Symbol("extensionHandlerAborted");

interface HandlerTimeoutBudget {
	pause(): void;
	resume(): void;
}

function attachHandlerSignal(
	dialogOptions: ExtensionUIDialogOptions | undefined,
	handlerSignal: AbortSignal,
): ExtensionUIDialogOptions {
	if (!dialogOptions) return { signal: handlerSignal };
	if (!dialogOptions.signal) return { ...dialogOptions, signal: handlerSignal };
	if (dialogOptions.signal === handlerSignal) return dialogOptions;
	return { ...dialogOptions, signal: AbortSignal.any([dialogOptions.signal, handlerSignal]) };
}

function createHandlerUIContext(
	ui: ExtensionUIContext,
	handlerSignal: AbortSignal,
	timeoutBudget?: HandlerTimeoutBudget,
): ExtensionUIContext {
	const askDialog = ui.askDialog;
	const runDialog = async <T>(dialog: () => Promise<T>): Promise<T> => {
		timeoutBudget?.pause();
		try {
			return await dialog();
		} finally {
			timeoutBudget?.resume();
		}
	};
	const dialogMethods = {
		select: (title, options, dialogOptions) =>
			runDialog(() => ui.select(title, options, attachHandlerSignal(dialogOptions, handlerSignal))),
		confirm: (title, message, dialogOptions) =>
			runDialog(() => ui.confirm(title, message, attachHandlerSignal(dialogOptions, handlerSignal))),
		input: (title, placeholder, dialogOptions) =>
			runDialog(() => ui.input(title, placeholder, attachHandlerSignal(dialogOptions, handlerSignal))),
		askDialog: askDialog
			? (questions, dialogOptions) =>
					runDialog(() => askDialog.call(ui, questions, attachHandlerSignal(dialogOptions, handlerSignal)))
			: undefined,
		custom: async (factory, options) => {
			let customSettled = false;
			let componentReady = false;
			try {
				return await ui.custom(
					async (...args) => {
						const component = await factory(...args);
						if (!customSettled) {
							timeoutBudget?.pause();
							componentReady = true;
						}
						return component;
					},
					{
						...options,
						signal: options?.signal ? AbortSignal.any([options.signal, handlerSignal]) : handlerSignal,
					},
				);
			} finally {
				customSettled = true;
				if (componentReady) timeoutBudget?.resume();
			}
		},
		editor: (title, prefill, dialogOptions, editorOptions) =>
			runDialog(() => ui.editor(title, prefill, attachHandlerSignal(dialogOptions, handlerSignal), editorOptions)),
	} satisfies Pick<ExtensionUIContext, "select" | "confirm" | "input" | "askDialog" | "custom" | "editor">;
	const delegatedMethods = new Map<PropertyKey, unknown>();

	return new Proxy(ui, {
		get(target, property) {
			if (Object.hasOwn(dialogMethods, property)) {
				return Reflect.get(dialogMethods, property, dialogMethods);
			}
			const cached = delegatedMethods.get(property);
			if (cached) return cached;
			const value: unknown = Reflect.get(target, property, target);
			if (typeof value !== "function") return value;
			const delegated: unknown = value.bind(target);
			delegatedMethods.set(property, delegated);
			return delegated;
		},
	});
}

/**
 * Scope `ctx` to a single handler run without spreading it: `{ ...ctx }` would
 * snapshot live accessors (notably the `model` getter), so a handler calling
 * `pi.setModel()` and then reading `ctx.model` would see a stale model.
 * Prototype delegation keeps every getter live while overriding `ui`.
 */
function createHandlerContext(
	ctx: ExtensionContext,
	handlerSignal: AbortSignal,
	timeoutBudget?: HandlerTimeoutBudget,
): ExtensionContext {
	const scoped: ExtensionContext = Object.create(ctx);
	Object.defineProperty(scoped, "ui", {
		value: createHandlerUIContext(ctx.ui, handlerSignal, timeoutBudget),
		enumerable: true,
		configurable: true,
	});
	return scoped;
}

/**
 * Race `work` against a `timeoutMs` budget and optional cancellation signal,
 * clearing the timer and abort listener as soon as one branch settles.
 *
 * We deliberately avoid `Bun.sleep(timeoutMs).then(...)` here: that leaves an
 * uncancellable timer registered with the event loop, so every successful
 * handler race leaks a timer that keeps the process alive until the deadline
 * fires — up to the default 30s cap, which stalls non-interactive CLI exit
 * after any subscribed `tool_call`/`tool_result` handler runs (issue #3948
 * review, `chatgpt-codex-connector[bot]`). `setTimeout` returns a handle we
 * can `clearTimeout` on the winning branch.
 */
async function raceHandlerWithTimeout<T>(
	work: (handlerSignal: AbortSignal, timeoutBudget: HandlerTimeoutBudget) => Promise<T> | T,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<T | typeof EXTENSION_HANDLER_TIMEOUT | typeof EXTENSION_HANDLER_ABORTED> {
	if (signal?.aborted) return EXTENSION_HANDLER_ABORTED;

	const timeoutController = new AbortController();
	const handlerSignal = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal;
	const { promise: interruptPromise, resolve: resolveInterrupt } = Promise.withResolvers<
		typeof EXTENSION_HANDLER_TIMEOUT | typeof EXTENSION_HANDLER_ABORTED
	>();
	const onAbort = () => resolveInterrupt(EXTENSION_HANDLER_ABORTED);
	signal?.addEventListener("abort", onAbort, { once: true });
	let timer: Timer | undefined;
	let remainingMs = timeoutMs;
	let activeSince = performance.now();
	let pauseDepth = 0;
	let settled = false;
	const clearTimer = () => {
		if (timer === undefined) return;
		clearTimeout(timer);
		timer = undefined;
	};
	const expire = () => {
		if (settled) return;
		settled = true;
		clearTimer();
		timeoutController.abort(new DOMException(`Handler timed out after ${timeoutMs}ms`, "TimeoutError"));
		resolveInterrupt(EXTENSION_HANDLER_TIMEOUT);
	};
	const armTimer = () => {
		if (settled || pauseDepth > 0) return;
		activeSince = performance.now();
		timer = setTimeout(expire, Math.max(0, remainingMs));
	};
	const settle = () => {
		if (settled) return;
		settled = true;
		clearTimer();
	};
	const timeoutBudget: HandlerTimeoutBudget = {
		pause: () => {
			if (settled) return;
			pauseDepth++;
			if (pauseDepth !== 1) return;
			remainingMs = Math.max(0, remainingMs - (performance.now() - activeSince));
			clearTimer();
			if (remainingMs <= 0) expire();
		},
		resume: () => {
			if (settled || pauseDepth === 0) return;
			pauseDepth--;
			if (pauseDepth === 0) armTimer();
		},
	};
	armTimer();
	try {
		if (signal?.aborted) return EXTENSION_HANDLER_ABORTED;
		const workPromise = Promise.resolve(work(handlerSignal, timeoutBudget));
		const result = await Promise.race([workPromise, interruptPromise]);
		if (result === EXTENSION_HANDLER_TIMEOUT) {
			await Promise.race([
				workPromise.then(
					() => undefined,
					() => undefined,
				),
				Bun.sleep(0),
			]);
		}
		return result;
	} finally {
		settle();
		signal?.removeEventListener("abort", onAbort);
	}
}

const MAX_PENDING_CREDENTIAL_DISABLED = 32;

/**
 * Buffer cap for `mcp_notification` events received before {@link ExtensionRunner.initialize}
 * has run. Sized to match the manager-side buffer in `MCPManager.NOTIFICATION_BUFFER_CAP` so
 * the two layers can't drop different amounts of the same burst — the pipe drains, or it
 * spills, but it does so consistently at both ends. Drop-oldest under pressure.
 */
const MAX_PENDING_MCP_NOTIFICATIONS = 100;

/**
 * Events handled by the generic emit() method.
 * Events with dedicated emitXxx() methods are excluded for stronger type safety.
 */
type RunnerEmitEvent = Exclude<
	ExtensionEvent,
	| ToolCallEvent
	| ToolResultEvent
	| UserBashEvent
	| UserPythonEvent
	| ContextEvent
	| CacheWarmingDecisionEvent
	| BeforeProviderRequestEvent
	| AfterProviderResponseEvent
	| BeforeAgentStartEvent
	| ResourcesDiscoverEvent
	| InputEvent
>;

type SessionBeforeEvent = Extract<
	RunnerEmitEvent,
	{ type: "session_before_switch" | "session_before_branch" | "session_before_compact" | "session_before_tree" }
>;

type SessionBeforeEventResult =
	SessionBeforeSwitchResult | SessionBeforeBranchResult | SessionBeforeCompactResult | SessionBeforeTreeResult;

type RunnerEmitResult<TEvent extends RunnerEmitEvent> = TEvent extends { type: "session_before_switch" }
	? SessionBeforeSwitchResult | undefined
	: TEvent extends { type: "session_before_branch" }
		? SessionBeforeBranchResult | undefined
		: TEvent extends { type: "session_before_compact" }
			? SessionBeforeCompactResult | undefined
			: TEvent extends { type: "session_before_tree" }
				? SessionBeforeTreeResult | undefined
				: TEvent extends { type: "session.compacting" }
					? SessionCompactingResult | undefined
					: TEvent extends { type: "session_stop" }
						? SessionStopEventResult | undefined
						: undefined;

/**
 * Dispatch mode per event, keyed by the event union so a new event cannot be
 * added without deciding how it is dispatched.
 *
 * `serial` keeps registration order and ignores results; `parallel` runs
 * concurrently (notification/streaming events whose order cannot change what
 * the agent does); `remember` runs serially, stops on a truthy result (cancel,
 * continued) and otherwise takes the last remembered result.
 *
 * The emit site picks the mode (`ctx.serial` (`ctx.serial` / `ctx.parallel` /
 * `ctx.bail`). MusePi declares it once here because the runner exposes a single
 * `emit(event)` entry: one declaration cannot drift between call sites, and the
 * record below makes the choice exhaustive at compile time.
 */
const EVENT_DISPATCH: Readonly<Record<RunnerEmitEvent["type"], "serial" | "parallel" | "remember">> = {
	session_start: "serial",
	session_shutdown: "parallel",
	session_before_switch: "remember",
	session_switch: "serial",
	session_before_branch: "remember",
	session_branch: "serial",
	session_before_compact: "remember",
	"session.compacting": "remember",
	session_compact: "serial",
	session_stop: "remember",
	session_before_tree: "remember",
	session_tree: "serial",
	goal_updated: "serial",
	agent_start: "serial",
	agent_end: "serial",
	message_start: "parallel",
	message_update: "parallel",
	message_end: "parallel",
	tool_execution_start: "parallel",
	tool_execution_update: "parallel",
	tool_execution_end: "parallel",
	turn_start: "parallel",
	turn_end: "parallel",
	auto_compaction_start: "serial",
	auto_compaction_end: "serial",
	auto_retry_start: "serial",
	auto_retry_end: "serial",
	retry_fallback_applied: "serial",
	retry_fallback_succeeded: "serial",
	ttsr_triggered: "serial",
	todo_reminder: "serial",
	credential_disabled: "serial",
	mcp_notification: "serial",
	tool_approval_requested: "serial",
	tool_approval_resolved: "serial",
};

// Session-lifecycle handler types live once in session-handler-types (imported
// above for local use); re-exported here to keep this module's public API stable.
export type { BranchHandler, NavigateTreeHandler, NewSessionHandler };

export type SwitchSessionHandler = (sessionPath: string) => Promise<{ cancelled: boolean }>;

export type ShutdownHandler = () => void;

/**
 * Emit `session_start` for a freshly constructed session.
 *
 * The counterpart to {@link emitSessionShutdownEvent}, and the hook a plugin
 * uses to capture the `ExtensionContext`: it is the FIRST place the session's
 * full context (including `modelRegistry`) is reachable, before any turn runs.
 *
 * Why this had to be added: `SessionStartEvent` existed in the event union and
 * `pi.on("session_start", …)` type-checked, but nothing ever dispatched it —
 * `agent-session.ts` emitted only the in-turn events. A plugin that registered
 * the handler simply never ran, which is a silent failure (no error, no log),
 * so the gap was invisible until a feature depended on it.
 *
 * Emissions are ordered and isolated: one throwing handler must not stop the
 * rest, and a failure is logged rather than failing session construction —
 * starting a session must never depend on an extension behaving.
 */
export async function emitSessionStartEvent(
	extensionRunner: ExtensionRunner | undefined,
	agent?: { agentId?: string; source?: "main" | "subagent" },
): Promise<boolean> {
	if (!extensionRunner) return false;
	// Open the session scope before the dispatch: listeners registered by a
	// `session_start` handler belong to this session and go away with it.
	await extensionRunner.openSessionScope();
	if (!extensionRunner.hasHandlers("session_start")) return false;
	try {
		await extensionRunner.emit({ type: "session_start", agentId: agent?.agentId, source: agent?.source });
		return true;
	} catch (error) {
		logger.warn("Failed to emit session_start event", { error: String(error) });
		return false;
	}
}

/**
 * Emit `session_shutdown` and clear timers owned by an extension runner.
 *
 * Returns whether any shutdown handlers were present. Fallback disposal and timer
 * cleanup run even when a handler fails so extension background work — and a
 * fallback bound to this session's context — cannot outlive its host.
 */
export async function emitSessionShutdownEvent(extensionRunner: ExtensionRunner | undefined): Promise<boolean> {
	if (!extensionRunner) return false;
	try {
		if (!extensionRunner.hasHandlers("session_shutdown")) return false;
		await extensionRunner.emit({
			type: "session_shutdown",
		});
		return true;
	} finally {
		extensionRunner.disposeFileFallbacks();
		extensionRunner.clearManagedTimers();
		await extensionRunner.stopServices();
		await extensionRunner.releaseMcpServers();
		extensionRunner.releaseUrlSchemes();
		extensionRunner.releaseSearchProviders();
		extensionRunner.releaseSettings();
	}
}

/** Run and clear the setting disposers an extension accumulated. */
function releaseExtensionSettings(extension: Extension): void {
	for (const dispose of extension.settingDisposers?.splice(0) ?? []) dispose();
}

const noOpUIContext: ExtensionUIContext = {
	select: async (_title, _options, _dialogOptions) => undefined,
	confirm: async (_title, _message, _dialogOptions) => false,
	input: async (_title, _placeholder, _dialogOptions) => undefined,
	notify: () => {},
	onTerminalInput: () => () => {},
	setStatus: () => {},
	setWorkingMessage: () => {},
	setWidget: () => {},
	setFooter: () => {},
	setHeader: () => {},
	setTitle: () => {},
	custom: async () => undefined as never,
	setEditorText: () => {},
	pasteToEditor: () => {},
	getEditorText: () => "",
	editor: async () => undefined,
	addAutocompleteProvider: () => {},
	setEditorComponent: () => {},
	get theme() {
		return theme;
	},
	getAllThemes: () => Promise.resolve([]),
	getTheme: () => Promise.resolve(undefined),
	setTheme: (_theme: string | Theme) => Promise.resolve({ success: false, error: "UI not available" }),
	getToolsExpanded: () => false,
	setToolsExpanded: () => {},
};

interface ToolRegistrationScope {
	pending: Set<Promise<void>>;
	signal?: AbortSignal;
	closed: boolean;
}

export class ExtensionRunner {
	#uiContext: ExtensionUIContext;
	#mode: ExtensionMode = "print";
	#toolApprovalPreviewWaiter?: (toolCallId: string) => Promise<void>;
	#errorListeners: Set<ExtensionErrorListener> = new Set();
	#getModel: () => Model | undefined = () => undefined;
	#isIdleFn: () => boolean = () => true;
	#waitForIdleFn: () => Promise<void> = async () => {};
	#abortFn: () => void = () => {};
	#hasPendingMessagesFn: () => boolean = () => false;
	#getContextUsageFn: () => ContextUsage | undefined = () => undefined;
	#compactFn: (instructionsOrOptions?: string | CompactOptions) => Promise<void> = async () => {};
	#runIdleCompactionFn: () => Promise<void> = async () => {};
	#runMemoryEnqueueFn?: () => Promise<void>;
	#hasDraftInputFn?: () => boolean;
	#runEphemeralTurnFn?: ExtensionContextActions["runEphemeralTurn"];
	#getGoalModeStateFn?: ExtensionContextActions["getGoalModeState"];
	#getTodoPhasesFn?: ExtensionContextActions["getTodoPhases"];
	#recordRecapFn?: ExtensionContextActions["recordRecap"];
	#showRecapFn?: ExtensionContextActions["showRecap"];
	#showSuggestionFn?: ExtensionContextActions["showSuggestion"];
	#isSettledFn?: ExtensionContextActions["isSettled"];
	#getSystemPromptFn: () => string[] = () => [];
	#getAsyncJobSnapshotFn: () => AsyncJobSnapshot | null = () => null;
	#getAsyncJobManagerFn: () => AsyncJobManager | undefined = () => undefined;
	#getAgentIdFn: () => string | undefined = () => undefined;
	#getMcpHostFn: () => ExtensionMcpHost | undefined = () => undefined;
	#getUrlRouterFn: () => ExtensionUrlHost | undefined = () => undefined;
	/**
	 * MCP servers registered through extension contexts on this runner.
	 * Session-scoped like everything else here: re-registering an identical
	 * config is a no-op (hot reload re-runs factories), and session shutdown
	 * disconnects whatever is still owned (see {@link releaseMcpServers}).
	 */
	readonly #mcpServers = new ExtensionMcpRegistry(() => this.#getMcpHostFn());
	readonly #urlSchemes = new ExtensionUrlRegistry(() => this.#getUrlRouterFn());
	#newSessionHandler: NewSessionHandler = async () => ({ cancelled: false });
	#branchHandler: BranchHandler = async () => ({ cancelled: false });
	#navigateTreeHandler: NavigateTreeHandler = async () => ({ cancelled: false });
	#switchSessionHandler: SwitchSessionHandler = async () => ({ cancelled: false });
	#reloadHandler: () => Promise<void> = async () => {};
	#shutdownHandler: ShutdownHandler = () => {};
	#getMemoryFn?: () => MemoryRuntimeContext | undefined;
	#commandDiagnostics: Array<{ type: string; message: string; path: string }> = [];
	/** Reserved command names taken over by a host-owned plugin on the last
	 *  `getRegisteredCommands(reserved)` pass. Built-in dispatch yields these
	 *  names to the plugin instead of running the core implementation. */
	#claimedReservedCommands: Set<string> = new Set();
	#toolRegistrationScope = new AsyncLocalStorage<ToolRegistrationScope>();
	#toolRegistrationBarrier: Promise<void> | undefined;
	/** The live session's Cordis fiber (the agent scope). Owned by the runner,
	 *  not the runtime: one runtime may serve several sessions once instances
	 *  are shared, and each keeps its own scope. */
	#sessionScope: ExtensionSessionScope | undefined;
	/** The runner's session identity, kept after the scope closes: a late
	 *  dispatch must still be filtered to this session instead of reaching
	 *  every listener on a shared bus. */
	#sessionKey: object | undefined;
	/** Scope key of the preset generation this session joined, if any. */
	#presetKey: object | undefined;
	/** Prompt host for the next session this runner opens. Set by the session
	 *  factory so a cached runtime never races two sessions for one field. */
	#promptHost?: PromptHostSurface;
	/** Leaves the cached plugin generation when this session ends. */
	#sessionRelease?: () => void;
	#sessionReleased = false;
	/**
	 * Live `onToolRegistered` subscriptions, keyed by the raw listener so a
	 * newly loaded extension (modes v2 `loadExtension` 启用方向) can have the
	 * owning session's registration wiring attached after its factory already
	 * ran (the factory executes inside {@link loadExtensions}, so the wrapped
	 * listeners must be attached and re-fired manually for the new tools).
	 */
	#toolRegistrationSubscriptions = new Map<
		(tool: RegisteredTool, signal?: AbortSignal) => void | Promise<void>,
		Array<{ extension: Extension; listener: ToolRegistrationListener }>
	>();
	/**
	 * Entry-file mtimes recorded when each extension instance was loaded,
	 * keyed by resolved entry path (P5 HMR). The daemon's watcher compares
	 * fresh stats against these to decide which loaded extensions changed
	 * without trusting fs.watch filenames (unreliable on Windows). Refreshed
	 * on {@link reloadExtension} so a reloaded instance is the new baseline.
	 */
	#extensionEntryMtimes = new Map<string, number>();
	#initialized = false;
	/**
	 * Buffer for `credential_disabled` events received via {@link emitCredentialDisabled}
	 * before {@link initialize} has run. Drained through {@link emit} once initialize sets
	 * up the runtime context, so extension handlers see a populated UI/runtime context
	 * rather than the constructor's no-op default. Bounded at
	 * {@link MAX_PENDING_CREDENTIAL_DISABLED}; oldest entries are dropped under pressure.
	 */
	#pendingCredentialDisabled: CredentialDisabledEvent[] = [];

	/**
	 * Buffer for `mcp_notification` events received via {@link emitMcpNotification} before
	 * {@link initialize} has run. Two-layer race: `MCPManager` also buffers frames until
	 * its first `addNotificationListener` subscriber attaches, but the sdk.ts bridge is
	 * registered inside `createAgentSession` — BEFORE the mode controller calls
	 * `ExtensionRunner.initialize()`. Without this second buffer, the manager's drain
	 * arrives at the bridge → the bridge calls `emitMcpNotification` → the runner drops
	 * the frame because `#initialized === false`, and the frame evaporates a second time.
	 * Bounded at {@link MAX_PENDING_MCP_NOTIFICATIONS}; oldest entries are dropped under
	 * pressure. Drained in {@link initialize} once the runtime/UI context is wired.
	 */
	#pendingMcpNotifications: Array<Omit<McpNotificationEvent, "type">> = [];

	/**
	 * Timers scheduled by extensions through the sanctioned `ctx.setInterval` /
	 * `ctx.setTimeout` helpers. Callbacks run with the same isolation as handler
	 * dispatch — a throw is logged and routed through {@link onError} instead of
	 * escaping to the process `uncaughtException` handler and tearing down the
	 * whole session (issue #5664). Handles are `unref`'d and every outstanding
	 * timer is cleared on session teardown via {@link clearManagedTimers}.
	 */
	#managedTimers = new ManagedTimers((event, error, stack) =>
		this.emitError({ extensionPath: "<timer>", event, error, stack }),
	);
	/**
	 * Session-scoped reminders (`ctx.schedule`). Live and die with this
	 * runner: records are never persisted (a session that ends has nowhere
	 * to deliver into), and the 1s driver timer rides the managed timers so
	 * session teardown stops it. Durable, cross-restart schedules belong to
	 * daemon cron, not here.
	 */
	readonly #schedules = new ExtensionScheduler();
	#scheduleTimer: ReturnType<ManagedTimers["setInterval"]> | null = null;

	/** Start the 1s schedule driver unless it already runs. */
	#ensureScheduleDriver(): void {
		if (this.#scheduleTimer !== null) return;
		this.#scheduleTimer = this.#managedTimers.setInterval(() => this.#driveSchedules(), 1000);
	}

	/** Stop the driver when nothing remains scheduled. */
	#maybeStopScheduleDriver(): void {
		if (this.#schedules.list().length === 0 && this.#scheduleTimer !== null) {
			this.#managedTimers.clear(this.#scheduleTimer);
			this.#scheduleTimer = null;
		}
	}

	/** Fire due schedules into the session as follow-up user turns. */
	#driveSchedules(): void {
		const send = this.runtime.sendUserMessage;
		this.#schedules.drive(Date.now(), record => {
			if (typeof send !== "function") return;
			send(frameScheduledPrompt(record), { deliverAs: "followUp" });
		});
		this.#maybeStopScheduleDriver();
	}
	/** Subscribers notified when an extension pushes a notification channel
	 *  message. The daemon host subscribes via {@link onNotification} and
	 *  forwards to the GUI; a subscriber throw is isolated. */
	readonly #notificationSubscribers = new Set<(channel: string, message: ExtensionNotificationMessage) => void>();
	/** Services whose `start` has already been invoked (dedup guard). */
	/**
	 * Disposers for the file-write/delete fallback trampolines installed in
	 * {@link initialize}. The registry behind them is PROCESS-WIDE, so a runner
	 * that never removes its entries would leak handlers across sessions — and
	 * worse, a handler whose owning session is gone would still fire for a later
	 * session's denied mutation with a dead `createContext()`. Trampolines are
	 * drained by {@link disposeFileFallbacks} on session shutdown (and before a
	 * re-initialize installs a fresh generation) so a handler from a torn-down
	 * session can never fire for a later one sharing the same process.
	 *
	 * Each trampoline re-reads its extension's handler list at call time rather
	 * than snapshotting it at install time.
	 */
	#fileFallbackDisposers: Array<() => void> = [];
	/**
	 * Dedup markers for `tool_call` emission, keyed `${toolCallId}:${toolName}`.
	 * The agent loop emits `tool_call` at arg-prep time (before scheduling and
	 * `tool_execution_start`) via the session's `beforeToolCall` wiring; the
	 * marker tells `ExtensionToolWrapper.execute` not to emit a second event for
	 * the same dispatch. Keyed by call id + tool name because a nested xd://
	 * device dispatch reuses the model's toolCallId under a different tool name
	 * and must still emit its own event. Bounded: markers for calls whose
	 * execute path never runs (policy deny, validation failure) would otherwise
	 * accumulate for the session's lifetime.
	 */
	#emittedToolCalls = new Set<string>();

	/** Records that the loop already emitted `tool_call` for this dispatch. */
	markToolCallEmitted(toolCallId: string, toolName: string): void {
		if (this.#emittedToolCalls.size >= 512) {
			const oldest = this.#emittedToolCalls.values().next().value;
			if (oldest !== undefined) this.#emittedToolCalls.delete(oldest);
		}
		this.#emittedToolCalls.add(`${toolCallId}:${toolName}`);
	}

	/** Consumes a {@link markToolCallEmitted} marker; true when the loop already emitted. */
	consumeToolCallEmitted(toolCallId: string, toolName: string): boolean {
		return this.#emittedToolCalls.delete(`${toolCallId}:${toolName}`);
	}

	/**
	 * Resolves a tool NAME to its native built-in implementation (the pre-extension-override,
	 * unwrapped tool) plus a factory for the `AgentToolContext` that native tool expects, or
	 * undefined when no native built-in of that name exists. Set by the SDK; backs same-tool
	 * `invokeTool`. The context factory is the same one the agent loop uses for tool execution, so a
	 * delegated native call sees the ordinary session tool context (ui, cwd, snapshot state, etc.).
	 */
	#nativeToolResolver?: (name: string) => { tool: AgentTool; makeContext: () => AgentToolContext } | undefined;

	/** Wires the native-tool resolver used by {@link invokeNativeTool}. */
	setNativeToolResolver(
		resolve: (name: string) => { tool: AgentTool; makeContext: () => AgentToolContext } | undefined,
	): void {
		this.#nativeToolResolver = resolve;
	}

	/** Whether a native built-in of `name` is available to delegate to. */
	hasNativeTool(name: string): boolean {
		return this.#nativeToolResolver?.(name) !== undefined;
	}

	/**
	 * Run the native built-in of `name` with `params` and return its result — the delegation target
	 * of a same-tool `ctx.invokeTool`. Calls the unwrapped native `execute` directly with the loop's
	 * ordinary tool context, so it inherits the caller's already-granted approval (the caller is the
	 * same tool) rather than re-running the gate. `depth` guards a wrapper that recurses into itself;
	 * it is per call chain (threaded from the caller), not session-global, so concurrent independent
	 * delegations do not interfere.
	 */
	async invokeNativeTool<TDetails = unknown>(
		name: string,
		params: Record<string, unknown>,
		options?: {
			signal?: AbortSignal;
			onUpdate?: AgentToolUpdateCallback<TDetails>;
			depth?: number;
			/**
			 * The caller tool's own context. Reused for the native call so metadata the native tool
			 * reads — `toolCall` (write/edit LSP batch flushing) and provider metadata /
			 * `providerSafetyApproved` (computer) — is preserved. Falls back to a fresh session tool
			 * context only when the caller had none.
			 */
			callerContext?: AgentToolContext;
		},
	): Promise<AgentToolResult<TDetails>> {
		const resolved = this.#nativeToolResolver?.(name);
		if (!resolved) throw new Error(`invokeTool: no native built-in named "${name}" to delegate to`);
		const depth = options?.depth ?? 0;
		if (depth >= 8) {
			throw new Error(`invokeTool: delegation depth exceeded 8 (recursive invokeTool for "${name}"?)`);
		}
		const toolCallId = `invoke-${name}-${Date.now().toString(36)}-${depth}`;
		return (await resolved.tool.execute(
			toolCallId,
			params as never,
			options?.signal,
			options?.onUpdate as never,
			options?.callerContext ?? resolved.makeContext(),
		)) as AgentToolResult<TDetails>;
	}

	constructor(
		private readonly extensions: Extension[],
		private readonly runtime: ExtensionRuntime,
		/** Ignored: `cwd` is always read live via the `cwd` getter below, not cached here. */
		_initialCwd: string,
		private readonly sessionManager: SessionManager,
		private readonly modelRegistry: ModelRegistry,
		getMemory?: () => MemoryRuntimeContext | undefined,
		private readonly settings?: Settings,
		private readonly localProtocolOptions?: LocalProtocolOptions,
		getAsyncJobSnapshot?: () => AsyncJobSnapshot | null,
		getAsyncJobManager?: () => AsyncJobManager | undefined,
		getAgentId?: () => string | undefined,
		getMcpHost?: () => ExtensionMcpHost | undefined,
		getUrlRouter?: () => ExtensionUrlHost | undefined,
	) {
		this.#uiContext = noOpUIContext;
		this.#getMemoryFn = getMemory;
		this.#getAsyncJobSnapshotFn = getAsyncJobSnapshot ?? (() => null);
		this.#getAsyncJobManagerFn = getAsyncJobManager ?? (() => undefined);
		this.#getAgentIdFn = getAgentId ?? (() => undefined);
		this.#getMcpHostFn = getMcpHost ?? (() => undefined);
		this.#getUrlRouterFn = getUrlRouter ?? (() => undefined);
		// The façade's `pi.getMcpServers()`/`pi.registerMcpServer()` read this runner's
		// registry, the same one the handler context writes: one ownership record, and
		// a rebound runtime (a later session) points at that session's runner.
		this.runtime.mcpServers = this.#mcpServers;
		for (const extension of extensions) {
			this.#recordExtensionEntryMtime(extension.resolvedPath);
		}
		// Migrated lifecycle listeners report through the same error channel the
		// legacy loops use, so a timed-out or throwing handler stays visible.
		this.runtime.eventErrorSink = error => {
			this.emitError(error);
		};
		this.runtime.awaitPendingRegistrations = () => this.#toolRegistrationBarrier;
		this.runtime.handlerExecutor = (handler, event, ctx, extension, timeoutMs, onFailure, signal) =>
			this.#runHandlerWithTimeout(
				handler as never,
				event as never,
				ctx,
				extension,
				timeoutMs,
				onFailure as never,
				signal,
			);
	}

	/** Snapshot the entry mtime of a loaded extension (best-effort; missing
	 *  files keep the entry absent so a later watcher tick sees a change). */
	#recordExtensionEntryMtime(resolvedPath: string): void {
		const key = path.resolve(resolvedPath);
		try {
			this.#extensionEntryMtimes.set(key, fs.statSync(key).mtimeMs);
		} catch {
			this.#extensionEntryMtimes.delete(key);
		}
	}

	/**
	 * Entry mtimes of currently loaded extensions, keyed by resolved path
	 * (P5 HMR). The daemon compares fresh stats against this map to decide
	 * which loaded sessions' extensions need a hot reload.
	 */
	getExtensionEntryMtimes(): ReadonlyMap<string, number> {
		return this.#extensionEntryMtimes;
	}

	/**
	 * Live session directory, not a session-start snapshot: `/move`
	 * (`SessionManager.moveTo()`) relocates the owning session by updating
	 * `sessionManager`'s own `#cwd`, not a process-global. Reading it here
	 * via the getter — instead of caching the constructor-time value in a
	 * field — keeps every `ExtensionContext` built below in sync with this
	 * session's actual, current directory. Deliberately `sessionManager.getCwd()`
	 * rather than `getProjectDir()`: the latter is a single process-wide value
	 * that only the interactive TUI's `/move` handler happens to also update
	 * (`InteractiveModeContext#applyCwdChange`) — an SDK/ACP host running
	 * several concurrent sessions each with their own `cwd` (see
	 * `CreateAgentSessionOptions.cwd`) must never have one session's move
	 * leak into another's `ctx.cwd` by reading a shared global.
	 */
	get cwd(): string {
		return this.sessionManager.getCwd();
	}

	/** Live session id, read through at dispatch time for the same reason as
	 *  {@link cwd}: the process-wide file-write/delete fallback registry names
	 *  the session that issued a denied mutation, and that name must track the
	 *  runner's actual session, not a construction-time snapshot. */
	get sessionId(): string {
		return this.sessionManager.getSessionId();
	}

	initialize(
		actions: ExtensionActions,
		contextActions: ExtensionContextActions,
		commandContextActions?: ExtensionCommandContextActions,
		uiContext?: ExtensionUIContext,
		mode: ExtensionMode = "print",
	): void {
		// Copy actions into the shared runtime (all extension APIs reference this)
		this.runtime.sendMessage = actions.sendMessage;
		this.runtime.sendUserMessage = actions.sendUserMessage;
		this.runtime.appendEntry = actions.appendEntry;
		this.runtime.getActiveTools = actions.getActiveTools;
		this.runtime.getAllTools = actions.getAllTools;
		this.runtime.setActiveTools = async toolNames => {
			const registrationBarrier = this.#toolRegistrationBarrier;
			if (registrationBarrier) await registrationBarrier;
			await actions.setActiveTools(toolNames);
		};
		this.runtime.getCommands = actions.getCommands;
		this.runtime.setModel = actions.setModel;
		this.runtime.getThinkingLevel = actions.getThinkingLevel;
		this.runtime.setThinkingLevel = actions.setThinkingLevel;
		this.runtime.getServiceTiers = actions.getServiceTiers ?? throwUnsupportedServiceTierAction;
		this.runtime.setServiceTier = actions.setServiceTier ?? throwUnsupportedServiceTierAction;
		this.runtime.getSessionName = actions.getSessionName;
		this.runtime.setSessionName = actions.setSessionName;
		this.runtime.emitNotification = (channel, message) => this.#dispatchNotification(channel, message);
		this.runtime.registerProvider = (name, config, sourceId) => {
			this.modelRegistry.registerProvider(name, config, sourceId);
		};
		this.runtime.unregisterProvider = name => {
			this.modelRegistry.unregisterProvider(name);
		};
		this.runtime.getSettings = () => this.settings?.getRawSettings() ?? {};

		// Context actions (required)
		this.#getModel = contextActions.getModel;
		this.#isIdleFn = contextActions.isIdle;
		this.#abortFn = contextActions.abort;
		this.#hasPendingMessagesFn = contextActions.hasPendingMessages;
		this.#shutdownHandler = contextActions.shutdown;
		this.#getSystemPromptFn = contextActions.getSystemPrompt;
		this.#runIdleCompactionFn = contextActions.runIdleCompaction ?? (async () => {});
		this.#runMemoryEnqueueFn = contextActions.runMemoryEnqueue;
		this.#hasDraftInputFn = contextActions.hasDraftInput;
		this.#runEphemeralTurnFn = contextActions.runEphemeralTurn;
		this.#getGoalModeStateFn = contextActions.getGoalModeState;
		this.#getTodoPhasesFn = contextActions.getTodoPhases;
		this.#recordRecapFn = contextActions.recordRecap;
		this.#showRecapFn = contextActions.showRecap;
		this.#showSuggestionFn = contextActions.showSuggestion;
		this.#isSettledFn = contextActions.isSettled;

		// Command context actions (optional, only for interactive mode)
		if (commandContextActions) {
			this.#waitForIdleFn = commandContextActions.waitForIdle;
			this.#newSessionHandler = commandContextActions.newSession;
			this.#branchHandler = commandContextActions.branch;
			this.#navigateTreeHandler = commandContextActions.navigateTree;
			this.#switchSessionHandler = commandContextActions.switchSession;
			this.#reloadHandler = commandContextActions.reload;
			this.#getContextUsageFn = commandContextActions.getContextUsage;
			this.#compactFn = commandContextActions.compact;
		}

		this.#uiContext = uiContext ?? noOpUIContext;
		this.#mode = mode;
		this.#initialized = true;

		// Re-initialize (e.g. a mode switch rewiring UI/runtime actions) must not
		// accumulate duplicate global registrations — drop the prior generation before
		// installing this one's trampolines.
		this.disposeFileFallbacks();
		for (const ext of this.extensions) {
			// Nothing registered by this extension means no trampoline, so a host with
			// no fallback-registering extension leaves the seam genuinely empty and
			// `hasFileWriteFallback()`/`hasFileDeleteFallback()` false — the invariant
			// the whole feature rests on. Each seam is checked separately, so an
			// extension that only brokers writes never appears in the delete registry.
			if (ext.fileWriteFallbackHandlers.length === 0 && ext.fileDeleteFallbackHandlers.length === 0) continue;
			if (ext.fileWriteFallbackHandlers.length > 0) {
				this.#fileFallbackDisposers.push(
					addFileWriteFallback(async req => {
						const ctx = this.createContext();
						for (const handler of ext.fileWriteFallbackHandlers) {
							try {
								if (await handler(req, ctx)) return true;
							} catch (error) {
								logger.warn("Extension file write fallback handler threw; trying next handler", {
									extension: ext.path,
									error: error instanceof Error ? error.message : String(error),
								});
							}
						}
						return false;
					}),
				);
			}
			if (ext.fileDeleteFallbackHandlers.length > 0) {
				this.#fileFallbackDisposers.push(
					addFileDeleteFallback(async req => {
						const ctx = this.createContext();
						for (const handler of ext.fileDeleteFallbackHandlers) {
							try {
								if (await handler(req, ctx)) return true;
							} catch (error) {
								logger.warn("Extension file delete fallback handler threw; trying next handler", {
									extension: ext.path,
									error: error instanceof Error ? error.message : String(error),
								});
							}
						}
						return false;
					}),
				);
			}
		}

		// Drain events buffered by emitCredentialDisabled() before initialize ran. The
		// spread adds the `type` discriminator — `event` is the pi-ai shape (no `type`).
		// Deferred by one microtask so callers that register an onError listener
		// synchronously after initialize() see handler errors routed through it.
		const pending = this.#pendingCredentialDisabled.splice(0);
		queueMicrotask(() => {
			for (const event of pending) {
				this.emit({ type: "credential_disabled", ...event }).catch((error: unknown) => {
					logger.warn("credential_disabled handler threw during initialize flush", {
						provider: event.provider,
						error: error instanceof Error ? error.message : String(error),
					});
				});
			}
		});

		// Drain events buffered by emitMcpNotification() before initialize ran, using the
		// same deferred-microtask ordering as the credential-disabled drain above so any
		// onError listener registered synchronously after initialize() still catches
		// handler errors during flush.
		const pendingMcp = this.#pendingMcpNotifications.splice(0);
		queueMicrotask(() => {
			for (const event of pendingMcp) {
				this.emit({ type: "mcp_notification", ...event }).catch((error: unknown) => {
					logger.warn("mcp_notification handler threw during initialize flush", {
						server: event.server,
						method: event.method,
						error: error instanceof Error ? error.message : String(error),
					});
				});
			}
		});

		// Extension services declared via `registerService` enter the running
		// state as soon as the session's runtime/UI context is wired, and theme
		// tokens contributed via `registerThemeToken` merge into the active theme.
		this.startServices();
		this.applyThemeTokens();
	}

	/**
	 * Forward a `credential_disabled` event from `AuthStorage` to extension handlers.
	 *
	 * If {@link initialize} has not yet run, the event is buffered and replayed once
	 * initialize wires the runtime/UI context. This matters because mode controllers
	 * (interactive, RPC, ACP, print, subagent) call `initialize()` AFTER `createAgentSession`
	 * returns, but `AuthStorage` can fire `credential_disabled` during startup model probes
	 * inside `createAgentSession()`. Without deferral, extension handlers would observe
	 * `hasUI=false`, an unset model, and no-op runtime actions on exactly the headline
	 * "OAuth invalid_grant during startup" path the event was designed to surface.
	 *
	 * Always returns; never throws. Errors from handlers are routed through
	 * {@link onError} via {@link emit}'s normal isolation.
	 */
	async emitCredentialDisabled(event: CredentialDisabledEvent): Promise<void> {
		if (!this.#initialized) {
			if (this.#pendingCredentialDisabled.length >= MAX_PENDING_CREDENTIAL_DISABLED) {
				this.#pendingCredentialDisabled.shift();
			}
			this.#pendingCredentialDisabled.push(event);
			return;
		}
		await this.emit({ type: "credential_disabled", ...event });
	}

	/**
	 * Forward an MCP server notification to extension handlers.
	 *
	 * If {@link initialize} has not yet run, the notification is buffered and replayed
	 * once initialize wires the runtime/UI context. Matches the credential-disabled
	 * deferral above: the sdk.ts bridge registers `MCPManager.addNotificationListener`
	 * inside `createAgentSession` — BEFORE the mode controller calls `initialize()` on
	 * this runner — so notification frames drained by the manager (either fresh
	 * arrivals or replay from its own startup buffer) can reach us pre-init. Without
	 * this buffer they would evaporate for a second time here.
	 *
	 * Bounded at {@link MAX_PENDING_MCP_NOTIFICATIONS}; oldest entries drop under
	 * pressure. Never throws; per-handler errors are routed through {@link onError}
	 * via {@link emit}'s normal isolation.
	 */
	async emitMcpNotification(event: Omit<McpNotificationEvent, "type">): Promise<void> {
		if (!this.#initialized) {
			if (this.#pendingMcpNotifications.length >= MAX_PENDING_MCP_NOTIFICATIONS) {
				this.#pendingMcpNotifications.shift();
			}
			this.#pendingMcpNotifications.push(event);
			return;
		}
		await this.emit({ type: "mcp_notification", ...event });
	}

	/** Emits a session stop pass that can be cancelled with the active settle signal. */
	async emitSessionStop(event: Omit<SessionStopEvent, "type">): Promise<SessionStopEventResult | undefined> {
		if (event.signal.aborted) return undefined;
		return await this.emit({ type: "session_stop", ...event });
	}

	/**
	 * Asks extensions to override a prompt-cache warming decision. The last
	 * handler returning an action wins; handler failures are reported through
	 * the extension error listeners and leave the warmer's decision standing.
	 */
	async emitCacheWarmingDecision(event: CacheWarmingDecisionEvent): Promise<CacheWarmingAction> {
		const bus = this.runtime.eventBus;
		if (!bus || !this.#hasListeners(event.type)) return event.action;
		const state = { action: event.action };
		await this.#serial(event.type, event, this.createContext(), state);
		return state.action;
	}

	/** Registers the interactive transcript gate that must settle before a tool approval is presented. */
	setToolApprovalPreviewWaiter(waiter: (toolCallId: string) => Promise<void>): () => void {
		this.#toolApprovalPreviewWaiter = waiter;
		return () => {
			if (this.#toolApprovalPreviewWaiter === waiter) this.#toolApprovalPreviewWaiter = undefined;
		};
	}

	/** Waits until the interactive transcript can show the tool call being approved. */
	async waitForToolApprovalPreview(toolCallId: string): Promise<void> {
		await this.#toolApprovalPreviewWaiter?.(toolCallId);
	}

	getUIContext(): ExtensionUIContext {
		return this.#uiContext;
	}

	/**
	 * Swap the UI context (approval select / interactive dialogs) at runtime.
	 * Used by non-interactive hosts (daemon) that attach a UI context after
	 * session construction; `hasUI()` reflects the swap.
	 */
	setUIContext(uiContext: ExtensionUIContext | undefined): void {
		this.#uiContext = uiContext ?? noOpUIContext;
	}

	hasUI(): boolean {
		return this.#uiContext !== noOpUIContext;
	}

	getExtensionPaths(): string[] {
		return this.extensions.map(e => e.path);
	}

	/** Presets declared by loaded extensions (registerMode, modes v2 §5.5),
	 *  in load order. Consumed by the mode resolver's extraModes lookup so
	 *  an extension-declared mode resolves like a file-based one (file wins
	 *  on id collision — user data layer beats extension code layer). */
	/** Whether this session holds scheduled reminders whose timers are armed. */
	hasArmedSchedules(): boolean {
		return this.#schedules.list().length > 0;
	}

	getExtensionModes(): Array<{ extensionId: string; mode: ExtensionModeDefinition }> {
		const out: Array<{ extensionId: string; mode: ExtensionModeDefinition }> = [];
		for (const extension of this.extensions) {
			for (const mode of extension.modes) out.push({ extensionId: extension.resolvedPath, mode });
		}
		return out;
	}

	/** Get all registered tools from all extensions. */
	getAllRegisteredTools(): RegisteredTool[] {
		const tools: RegisteredTool[] = [];
		for (const ext of this.extensions) {
			for (const tool of ext.tools.values()) {
				tools.push(tool);
			}
		}
		return tools;
	}

	/** Widget types declared by loaded extensions (registerWidget), in load
	 *  order. Tools merge these over the built-in table at call time so a
	 *  card type works even though its metadata never enters the static table. */
	getAllRegisteredWidgets(): ExtensionWidget[] {
		const widgets: ExtensionWidget[] = [];
		for (const ext of this.extensions) {
			for (const widget of ext.widgets) widgets.push(widget);
		}
		return widgets;
	}

	/** Scrollbar skins declared by loaded extensions (registerScrollbarSkin),
	 *  in load order; the GUI merges them over its built-in catalog by id. */
	getAllScrollbarSkins(): ExtensionScrollbarSkin[] {
		return this.extensions.flatMap(ext => ext.scrollbarSkins);
	}

	/** Send-flight curves declared by loaded extensions (registerSendFlightCurve). */
	getAllSendFlightCurves(): ExtensionSendFlightCurve[] {
		return this.extensions.flatMap(ext => ext.sendFlightCurves);
	}

	/** Landing effects declared by loaded extensions (registerMotionEffect). */
	getAllMotionEffects(): ExtensionMotionEffect[] {
		return this.extensions.flatMap(ext => ext.motionEffects);
	}

	/** Declarative GUI themes registered by loaded Cordis plugins (`ctx.ui.theme`). */
	getAllUiThemes() {
		return this.extensions.flatMap(ext => ext.uiThemes);
	}

	/** Get the effective registered tool for a name using normal last-extension-wins precedence. */
	getRegisteredTool(name: string): RegisteredTool | undefined {
		for (let index = this.extensions.length - 1; index >= 0; index -= 1) {
			const tool = this.extensions[index]?.tools.get(name);
			if (tool) return tool;
		}
		return undefined;
	}

	/** Whether an extension with the given resolved path is currently loaded. */
	isExtensionLoaded(entryPath: string): boolean {
		const resolvedTarget = path.resolve(entryPath);
		return this.extensions.some(ext => path.resolve(ext.resolvedPath) === resolvedTarget);
	}

	/** The loaded extension with the given resolved path, or undefined. */
	getExtensionByPath(entryPath: string): Extension | undefined {
		const resolvedTarget = path.resolve(entryPath);
		return this.extensions.find(ext => path.resolve(ext.resolvedPath) === resolvedTarget);
	}

	/**
	 * The loaded extension that registered `toolName`, or undefined.
	 *
	 * Both tracks register into the same `tools` map, so callers that must tell
	 * a Track A plugin from a Track B extension ask this and read `track`.
	 */
	getExtensionForTool(toolName: string): Extension | undefined {
		return this.extensions.find(ext => ext.tools.has(toolName));
	}

	/** Tool names registered by one loaded extension (modes v2 disable
	 *  direction: the caller drops them from the session registry). */
	getExtensionToolNames(entryPath: string): string[] {
		const resolvedTarget = path.resolve(entryPath);
		const extension = this.extensions.find(ext => path.resolve(ext.resolvedPath) === resolvedTarget);
		return extension ? [...extension.tools.keys()] : [];
	}

	/** Re-fire registration listeners for one already-loaded extension (modes
	 *  v2 re-enable direction: tools were dropped from the session registry
	 *  by an earlier mode switch while the extension stayed loaded). Returns
	 *  the tool names re-fired; a not-loaded path is a no-op. */
	async activateExtensionTools(entryPath: string): Promise<string[]> {
		const resolvedTarget = path.resolve(entryPath);
		const extension = this.extensions.find(ext => path.resolve(ext.resolvedPath) === resolvedTarget);
		if (!extension) return [];
		const names = [...extension.tools.keys()];
		for (const name of names) {
			for (const wrapped of extension.toolRegistrationListeners ?? []) wrapped(name);
		}
		return names;
	}

	/** Adopt an already-mounted Cordis plugin's registrations without importing its module again. */
	async adoptExtension(extension: Extension): Promise<string[]> {
		if (!this.getExtensionByPath(extension.resolvedPath)) this.extensions.push(extension);
		return this.activateExtensionTools(extension.resolvedPath);
	}

	/**
	 * Detach a pooled preset extension record from this runner without disposing
	 * its shared fiber or releasing cross-session registrations. The preset lease
	 * owns retiring and disposing the generation once its last user leaves.
	 */
	detachExtension(entryPath: string): string[] {
		const resolvedTarget = path.resolve(entryPath);
		const index = this.extensions.findIndex(ext => path.resolve(ext.resolvedPath) === resolvedTarget);
		if (index === -1) return [];
		const extension = this.extensions[index]!;
		const toolNames = [...extension.tools.keys()];
		this.extensions.splice(index, 1);
		this.#extensionEntryMtimes.delete(resolvedTarget);
		this.startServices();
		this.applyThemeTokens();
		return toolNames;
	}

	/**
	 * Detach one loaded extension without reloading it (preset teardown).
	 *
	 * Preset plugin records are synthetic: their fiber is disposed with the
	 * preset, so keeping the record in the runner leaves a zombie that the HMR
	 * watcher still sees (its entry mtime is recorded at load) and that
	 * {@link reloadExtension} can resurrect after the user switched away. The
	 * caller removes the returned tool names from the session registry.
	 */
	removeExtension(entryPath: string): string[] {
		const resolvedTarget = path.resolve(entryPath);
		const index = this.extensions.findIndex(ext => path.resolve(ext.resolvedPath) === resolvedTarget);
		if (index === -1) return [];
		const extension = this.extensions[index]!;
		const toolNames = [...extension.tools.keys()];
		releaseExtensionSettings(extension);
		this.extensions.splice(index, 1);
		releaseSearchProvidersForOwner(extension.path, extension);
		this.#extensionEntryMtimes.delete(resolvedTarget);
		// dsh disposes the fiber that owns the plugin; its listeners go with it. There is no
		// cross-session generation to hand off, so every instance is disposed here.
		void extension.fiber?.dispose();
		this.#stopServicesForExtension(extension, { full: true });
		this.startServices();
		this.applyThemeTokens();
		return toolNames;
	}

	/**
	 * Update one volatile config field in place: returns
	 * false when the field is not volatile, so the caller remounts instead.
	 */
	updateConfig(entryPath: string, key: string, value: unknown): boolean {
		const resolvedTarget = path.resolve(entryPath);
		const extension = this.extensions.find(ext => path.resolve(ext.resolvedPath) === resolvedTarget);
		return extension ? updateVolatileValue(extension, key, value) : false;
	}

	/**
	 * Hot-reload one extension entry (P5 session-level HMR v2).
	 *
	 * Locates the loaded {@link Extension} whose `resolvedPath` matches
	 * `entryPath`, loads the entry again via {@link loadExtensions} (the
	 * loader's `?mtime=` cache-bust yields a fresh module instance), and
	 * swaps it into `extensions[]` in place. Only on success: a failed load
	 * leaves the old instance untouched and reports the errors, so a broken
	 * edit never takes the extension down.
	 *
	 * Contract (see docs/extensions-dev.md §6):
	 * - Tools are name-keyed and pushed to listeners live: names the new
	 *   module re-registers replace the old definitions at dispatch; the
	 *   returned `removedTools` are the old names the caller should drop from
	 *   its own registry when the replacement did NOT re-register them.
	 * - Handlers of the old instance are removed from the event arrays before
	 *   the new module's factory runs, so a re-registered handler cannot
	 *   double-fire for a single event.
	 * - `toolRegistrationListeners` wired by the owning session are carried
	 *   onto the replacement so new registrations keep reaching the session
	 *   tool registry (tools by name overwrite in place).
	 * - In-memory state of the old instance is not migrated; submodule edits
	 *   do not hot-reload (Bun module cache: only the entry specifier is
	 *   re-keyed) — touch the entry to pick up submodule changes.
	 */
	async reloadExtension(entryPath: string, cwd?: string): Promise<{ removedTools: string[]; errors: string[] }> {
		const resolvedTarget = path.resolve(entryPath);
		const index = this.extensions.findIndex(ext => path.resolve(ext.resolvedPath) === resolvedTarget);
		if (index === -1) {
			return { removedTools: [], errors: [] };
		}
		const oldExt = this.extensions[index]!;
		// Release the old instance's prompt-host contributions before the
		// replacement factory runs — same-name re-registrations would only
		// shadow, and sections the new module drops must not linger.
		const hostOwner = pluginHostOwner(oldExt.path);
		const sessionHost = this.#sessionScope?.promptHost;
		const oldLedger = sessionHost ? this.#sessionScope?.promptHostLedgers.get(hostOwner) : undefined;
		if (sessionHost && oldLedger) removeScopedPromptHostLedger(sessionHost, hostOwner, oldLedger);
		else if (sessionHost) sessionHost.removeByOwner(hostOwner);
		// Track A reloads through its own mount pipeline so the inject gate, the
		// declared Config (validated and defaulted), and the fiber ledger apply
		// again; Track B keeps the legacy loader. `fresh: true` re-evaluates the
		// entry module — Bun caches ESM by specifier and a cached copy never sees
		// new bytes.
		let replacement: Extension | undefined;
		let reloadErrors: string[] = [];
		let replacementLedgers = this.runtime.promptHostLedgers;
		if (oldExt.track === "plugin") {
			const eventBus = this.runtime.sessionEventBus ?? oldExt.eventBus;
			if (!eventBus) {
				if (sessionHost && oldLedger) replayPromptHostLedger(sessionHost, hostOwner, oldLedger);
				return { removedTools: [], errors: ["Track A reload requires the session event bus"] };
			}
			const { reloadSessionPlugin } = await import("../plugins/runtime/session-loader");
			const reloaded = await reloadSessionPlugin({
				entryPath: oldExt.path,
				cwd: cwd ?? this.cwd,
				runtime: this.runtime,
				eventBus,
				settings: this.settings,
			});
			replacement = reloaded.extension ?? undefined;
			reloadErrors = reloaded.errors;
		} else {
			const loadResult = await loadExtensions([oldExt.path], cwd ?? this.cwd, undefined, {
				fresh: true,
				promptHost: sessionHost,
				// The replacement registers into the SAME runtime so migrated
				// lifecycle listeners land on the event bus this runner dispatches to.
				runtime: this.runtime,
			});
			replacement = loadResult.extensions[0];
			reloadErrors = loadResult.errors.map(e => e.error);
			replacementLedgers = loadResult.runtime.promptHostLedgers;
		}
		if (!replacement) {
			// Failed load: keep the old instance untouched (no rollback needed —
			// nothing was mutated yet), restore its prompt-host contributions from
			// the retained ledger, and surface the errors to the caller.
			if (sessionHost && oldLedger) replayPromptHostLedger(sessionHost, hostOwner, oldLedger);
			return { removedTools: [], errors: reloadErrors };
		}
		// Sync the replacement factory's ledger into the session runtime so a
		// later disable/enable replays the NEW registrations, not stale ones.
		// A runtime-loaded extension has no session ledger yet (its first load
		// ran before this sync existed for the dynamic path), so create one —
		// same pattern the loader uses when a factory first reaches the host.
		if (sessionHost) {
			let sessionLedger = this.#sessionScope?.promptHostLedgers.get(hostOwner);
			if (!sessionLedger) {
				sessionLedger = { entries: [] };
				this.#sessionScope?.promptHostLedgers.set(hostOwner, sessionLedger);
			}
			const freshLedger = replacementLedgers.get(hostOwner);
			sessionLedger.entries = freshLedger ? [...freshLedger.entries] : [];
		}
		const removedTools = [...oldExt.tools.keys()];
		// Carry the session's registration listeners onto the replacement so
		// newly registered tools keep reaching the session tool registry.
		if (oldExt.toolRegistrationListeners) {
			replacement.toolRegistrationListeners = oldExt.toolRegistrationListeners;
		}
		this.extensions[index] = replacement;
		if (!isSharedSessionExtension(oldExt)) releaseExtensionSettings(oldExt);
		// The replacement registered under the same owner with a new generation.
		// Releasing the old record drops only ids it did not re-register; a shared
		// generation is left for other sessions until it is disposed.
		if (!isSharedSessionExtension(oldExt)) releaseSearchProvidersForOwner(oldExt.path, oldExt);
		this.#recordExtensionEntryMtime(replacement.resolvedPath);
		// Full teardown of the old instance before the replacement is live, so
		// one emit cannot run both: effects, listeners, and state. The fiber owns the listeners,
		// so disposing it is what makes an old `session_start` handler stop re-registering the
		// prompt contribution the replacement just replaced.
		await disposePluginPrimitives(oldExt);
		await oldExt.fiber?.dispose();
		this.#stopServicesForExtension(oldExt, { full: true });
		this.startServices();
		this.applyThemeTokens();
		logger.info("Extension hot-reloaded", { extensionPath: oldExt.path, removedTools: removedTools.length });
		return { removedTools, errors: reloadErrors };
	}

	/**
	 * Observe tools registered after extension factories have loaded. Listener
	 * promises are drained before the lifecycle handler that registered them
	 * completes, keeping the model tool snapshot and system prompt coherent.
	 *
	 * The raw listener is retained in {@link #toolRegistrationSubscriptions}
	 * so extensions loaded later at runtime (modes v2 `loadExtension`) get the
	 * same registration wiring attached after their factory has run.
	 */
	onToolRegistered(listener: (tool: RegisteredTool, signal?: AbortSignal) => void | Promise<void>): () => void {
		// Record the subscription even when no extensions are loaded yet, so a
		// later modes-v2 loadExtension can attach + re-fire for new entries.
		if (!this.#toolRegistrationSubscriptions.has(listener)) {
			this.#toolRegistrationSubscriptions.set(listener, []);
		}
		for (const extension of this.extensions) {
			this.#attachToolRegistrationListener(extension, listener);
		}
		return () => {
			const subscriptions = this.#toolRegistrationSubscriptions.get(listener) ?? [];
			for (const subscription of subscriptions) {
				subscription.extension.toolRegistrationListeners?.delete(subscription.listener);
			}
			this.#toolRegistrationSubscriptions.delete(listener);
		};
	}

	/** Wrap one raw registration listener for one extension and attach it
	 *  (P5/modes-v2 shared path). */
	#attachToolRegistrationListener(
		extension: Extension,
		listener: (tool: RegisteredTool, signal?: AbortSignal) => void | Promise<void>,
	): void {
		const trackRegistration = (pending: Promise<void>): void => {
			const registrationBarrier = pending.then(
				() => undefined,
				() => undefined,
			);
			this.#toolRegistrationBarrier = registrationBarrier;
			void registrationBarrier.then(() => {
				if (this.#toolRegistrationBarrier === registrationBarrier) this.#toolRegistrationBarrier = undefined;
			});
			const scope = this.#toolRegistrationScope.getStore();
			if (scope && !scope.closed) {
				scope.pending.add(pending);
				void pending.then(
					() => scope.pending.delete(pending),
					() => {},
				);
				return;
			}
			void pending.catch(error => {
				this.emitError({
					extensionPath: extension.path,
					event: "tool_registration",
					error: error instanceof Error ? error.message : String(error),
					stack: error instanceof Error ? error.stack : undefined,
				});
			});
		};
		const wrapped: ToolRegistrationListener = toolName => {
			const tool = extension.tools.get(toolName);
			if (!tool) return;
			try {
				const scope = this.#toolRegistrationScope.getStore();
				// A detached registration has already left its handler scope, but it
				// still runs on the live default budget — the same one `sdk.ts` would
				// apply when no signal is supplied.
				const registrationSignal =
					scope && !scope.closed ? scope.signal : handlerTimeoutSignal(defaultExtensionHandlerTimeoutMs());
				const pending = listener(tool, registrationSignal);
				if (pending) trackRegistration(pending);
			} catch (error) {
				trackRegistration(Promise.reject(error));
			}
		};
		extension.toolRegistrationListeners ??= new Set();
		extension.toolRegistrationListeners.add(wrapped);
		const subscriptions = this.#toolRegistrationSubscriptions.get(listener) ?? [];
		subscriptions.push({ extension, listener: wrapped });
		this.#toolRegistrationSubscriptions.set(listener, subscriptions);
	}

	/**
	 * Load one not-yet-loaded extension at runtime (modes v2 启用方向).
	 *
	 * Idempotent: an entry whose resolved path is already in `extensions[]`
	 * is a no-op (`addedTools: []`). The factory executes inside
	 * {@link loadExtensions}, so after the load the extension is pushed with
	 * every live `onToolRegistered` subscription attached and each registered
	 * tool name is re-fired through them — the owning session's tool registry
	 * picks the new tools up the same way an initial load does.
	 *
	 * Contract (Modes v2 §1.2 / §6.2):
	 * - `addedTools` are the tool names the new module registered; the caller
	 *   does not need to activate them (the re-fired listeners already do).
	 * - A failed load returns `errors` and leaves `extensions[]` untouched.
	 */
	async loadExtension(entryPath: string, cwd?: string): Promise<{ addedTools: string[]; errors: string[] }> {
		const resolvedTarget = path.resolve(entryPath);
		if (this.extensions.some(ext => path.resolve(ext.resolvedPath) === resolvedTarget)) {
			return { addedTools: [], errors: [] };
		}
		// Bind into the session runtime: a runtime-loaded extension's
		// `session_start` registrations must dispatch on the same event bus and
		// see the open session scope, exactly like the initial load.
		const loadResult = await loadExtensions([resolvedTarget], cwd ?? this.cwd, undefined, {
			promptHost: this.runtime.promptHost,
			runtime: this.runtime,
		});
		const extension = loadResult.extensions[0];
		if (!extension) {
			return { addedTools: [], errors: loadResult.errors.map(e => e.error) };
		}
		// Sync the new factory's prompt-host ledger into the session runtime.
		// A first runtime load has no session ledger yet (the loader only
		// creates one when its own API first reaches the host), so create it
		// here — without it the disable→enable replay is a no-op and a failed
		// reload cannot restore the old contributions.
		const sessionHost = this.#sessionScope?.promptHost;
		if (sessionHost) {
			const owner = pluginHostOwner(resolvedTarget);
			let sessionLedger = this.#sessionScope?.promptHostLedgers.get(owner);
			if (!sessionLedger) {
				sessionLedger = { entries: [] };
				this.#sessionScope?.promptHostLedgers.set(owner, sessionLedger);
			}
			const freshLedger = loadResult.runtime.promptHostLedgers.get(owner);
			sessionLedger.entries = freshLedger ? [...freshLedger.entries] : [];
		}
		for (const listener of this.#toolRegistrationSubscriptions.keys()) {
			this.#attachToolRegistrationListener(extension, listener);
		}
		this.extensions.push(extension);
		this.#recordExtensionEntryMtime(extension.resolvedPath);
		this.startServices();
		this.applyThemeTokens();
		const addedTools = [...extension.tools.keys()];
		for (const name of addedTools) {
			for (const wrapped of extension.toolRegistrationListeners ?? []) wrapped(name);
		}
		logger.info("Extension loaded at runtime", { extensionPath: extension.path, addedTools: addedTools.length });
		return { addedTools, errors: loadResult.errors.map(e => e.error) };
	}

	async #flushToolRegistrations(pendingRegistrations: Set<Promise<void>>): Promise<void> {
		let firstFailure: PromiseRejectedResult | undefined;
		while (pendingRegistrations.size > 0) {
			const pending = Array.from(pendingRegistrations);
			const settled = await Promise.allSettled(pending);
			for (let index = 0; index < settled.length; index += 1) {
				pendingRegistrations.delete(pending[index]);
				const result = settled[index];
				if (!firstFailure && result?.status === "rejected") firstFailure = result;
			}
		}
		if (firstFailure) throw firstFailure.reason;
	}

	/** Composer shapes registered during extension load, with later extensions winning id collisions. */
	getComposerShapes(): ComposerShapeDefinition[] {
		const shapes = new Map<string, ComposerShapeDefinition>();
		for (const extension of this.extensions) {
			for (const [id, shape] of extension.composerShapes) shapes.set(id, shape);
		}
		return [...shapes.values()];
	}

	/**
	 * Aggregate the registered CLI flags across a set of extensions (last write
	 * wins on name collision). Static so callers that need the flag set before a
	 * runner exists — e.g. the CLI resolving `@file`/flag args before session
	 * creation — share this exact logic instead of duplicating it.
	 */
	static aggregateFlags(extensions: readonly Extension[]): Map<string, ExtensionFlag> {
		const allFlags = new Map<string, ExtensionFlag>();
		for (const ext of extensions) {
			for (const [name, flag] of ext.flags) {
				allFlags.set(name, flag);
			}
		}
		return allFlags;
	}

	getFlags(): Map<string, ExtensionFlag> {
		return ExtensionRunner.aggregateFlags(this.extensions);
	}

	getFlagValues(): Map<string, boolean | string> {
		return new Map(this.runtime.flagValues);
	}

	setFlagValue(name: string, value: boolean | string): void {
		this.runtime.flagValues.set(name, value);
	}

	static readonly #RESERVED_SHORTCUTS: Record<string, true> = {
		"ctrl+c": true,
		"ctrl+d": true,
		"ctrl+z": true,
		"ctrl+k": true,
		"ctrl+p": true,
		"ctrl+l": true,
		"ctrl+o": true,
		"ctrl+t": true,
		"ctrl+g": true,
		"alt+m": true,
		// Default chord for `app.message.followUp` (Windows Terminal can't deliver Ctrl+Enter; #1903).
		"ctrl+q": true,
		"shift+tab": true,
		"shift+ctrl+p": true,
		"alt+enter": true,
		escape: true,
		enter: true,
	};

	getShortcuts(): Map<KeyId, ExtensionShortcut> {
		const allShortcuts = new Map<KeyId, ExtensionShortcut>();
		for (const ext of this.extensions) {
			for (const [key, shortcut] of ext.shortcuts) {
				const normalizedKey = key.toLowerCase() as KeyId;

				if (ExtensionRunner.#RESERVED_SHORTCUTS[normalizedKey]) {
					logger.warn("Extension shortcut conflicts with built-in shortcut", {
						key,
						extensionPath: shortcut.extensionPath,
					});
					continue;
				}

				const existing = allShortcuts.get(normalizedKey);
				if (existing) {
					logger.warn("Extension shortcut conflict", {
						key,
						extensionPath: shortcut.extensionPath,
						existingExtensionPath: existing.extensionPath,
					});
				}
				allShortcuts.set(normalizedKey, shortcut);
			}
		}
		return allShortcuts;
	}

	onError(listener: ExtensionErrorListener): () => void {
		this.#errorListeners.add(listener);
		return () => this.#errorListeners.delete(listener);
	}

	emitError(error: ExtensionError): void {
		for (const listener of this.#errorListeners) {
			listener(error);
		}
	}

	/**
	 * Whether anything listens for `name`.
	 *
	 * Two registries can answer: the façade's counter (listeners registered through `pi.on`)
	 * and Cordis's own hook table (listeners registered through `ctx.on` on the real context).
	 * Checking only the counter would make a Cordis-registered listener invisible and skip the
	 * dispatch entirely — the event would look unhandled rather than unheard.
	 */
	#hasListeners(name: string): boolean {
		if ((this.runtime.eventHandlerCounts?.get(name) ?? 0) > 0) return true;
		return hasCordisListeners(this.runtime.eventBus, name, this.runtime.scopeKey ?? this.runtime);
	}

	hasHandlers(eventType: string): boolean {
		return this.#hasListeners(eventType);
	}

	getMessageRenderer(customType: string): MessageRenderer | undefined {
		for (const ext of this.extensions) {
			const renderer = ext.messageRenderers.get(customType);
			if (renderer) {
				return renderer;
			}
		}
		return undefined;
	}

	getAssistantThinkingRenderers(): AssistantThinkingRenderer[] {
		return this.extensions.flatMap(ext => ext.assistantThinkingRenderers);
	}

	getRegisteredCommands(reserved?: ReadonlySet<string>): RegisteredCommand[] {
		this.#commandDiagnostics = [];
		this.#claimedReservedCommands = new Set();

		const commands = new Map<string, RegisteredCommand>();
		for (const ext of this.extensions) {
			const hostOwned = isHostOwnedExtension(ext);
			for (const command of ext.commands.values()) {
				if (reserved?.has(command.name)) {
					if (hostOwned) {
						// A first-party plugin owns this name outright: the
						// built-in command is the fallback for sessions where
						// the plugin is absent, not a lock on the name.
						this.#claimedReservedCommands.add(command.name);
					} else {
						const message = `Extension command '${command.name}' from ${ext.path} conflicts with built-in commands. Skipping.`;
						this.#commandDiagnostics.push({ type: "warning", message, path: ext.path });
						if (!this.hasUI()) {
							logger.warn(message);
						}
						continue;
					}
				}

				commands.set(command.name, command);
			}
		}
		return [...commands.values()];
	}

	/**
	 * Built-in command names a host-owned plugin has taken over. Dispatch asks
	 * this before running the core implementation; an empty set keeps every
	 * built-in in charge.
	 */
	getClaimedReservedCommands(): ReadonlySet<string> {
		return this.#claimedReservedCommands;
	}

	getCommandDiagnostics(): Array<{ type: string; message: string; path: string }> {
		return this.#commandDiagnostics;
	}

	getCommand(name: string): RegisteredCommand | undefined {
		for (let index = this.extensions.length - 1; index >= 0; index -= 1) {
			const command = this.extensions[index]?.commands.get(name);
			if (command) {
				return command;
			}
		}
		return undefined;
	}

	/**
	 * Creates an extension context, optionally scoped to a provider request model.
	 *
	 * `delegation` wires the same-tool `ctx.invokeTool` for a re-registered built-in: when `toolName`
	 * names an existing native built-in, the context carries an `invokeTool` that runs it (see
	 * {@link invokeNativeTool}). The rest inherits the wrapper's own call so a bare
	 * `ctx.invokeTool(params)` behaves like the outer call — `context` preserves `toolCall`/provider
	 * metadata, `signal`/`onUpdate` default to the wrapper's own channels so aborting the outer tool
	 * call stops the native one and native progress still streams, and `depth` bounds recursion per
	 * call chain. Explicit options passed to `invokeTool` override the inherited `signal`/`onUpdate`.
	 */
	createContext(
		model?: Model,
		delegation?: {
			toolName: string;
			depth?: number;
			context?: AgentToolContext;
			signal?: AbortSignal;
			onUpdate?: AgentToolUpdateCallback;
		},
	): ExtensionContext {
		const getModel = model ? () => model : this.#getModel;
		return {
			ui: this.#uiContext,
			mode: this.#mode,
			getContextUsage: () => this.#getContextUsageFn(),
			compact: instructionsOrOptions => this.#compactFn(instructionsOrOptions),
			getAsyncJobSnapshot: () => this.#getAsyncJobSnapshotFn(),
			asyncJobManager: this.#getAsyncJobManagerFn(),
			agentId: this.#getAgentIdFn(),
			hasUI: this.hasUI(),
			cwd: this.cwd,
			sessionManager: this.sessionManager,
			settings: this.settings ?? { get: () => undefined },
			runIdleCompaction: () => this.#runIdleCompactionFn(),
			runMemoryEnqueue: this.#runMemoryEnqueueFn,
			hasDraftInput: this.#hasDraftInputFn,
			runEphemeralTurn: this.#runEphemeralTurnFn,
			getGoalModeState: this.#getGoalModeStateFn,
			getTodoPhases: this.#getTodoPhasesFn,
			recordRecap: this.#recordRecapFn,
			showRecap: this.#showRecapFn,
			showSuggestion: this.#showSuggestionFn,
			isSettled: this.#isSettledFn,
			appendCustomEntry: (customType, data) => this.sessionManager.appendCustomEntry(customType, data),
			ensureSessionOnDisk: () => this.sessionManager.ensureOnDisk(),
			flushSession: () => this.sessionManager.flush(),
			modelRegistry: this.modelRegistry,
			get model() {
				return getModel();
			},
			models: createExtensionModelQuery(this.modelRegistry, this.settings, getModel),
			isIdle: () => this.#isIdleFn(),
			abort: () => this.#abortFn(),
			hasPendingMessages: () => this.#hasPendingMessagesFn(),
			shutdown: () => this.#shutdownHandler(),
			getSystemPrompt: () => this.#getSystemPromptFn(),
			localProtocolOptions: this.localProtocolOptions,
			memory: this.#getMemoryFn?.(),
			setInterval: (callback, ms, ...args) => this.#managedTimers.setInterval(callback, ms, ...args),
			setTimeout: (callback, ms, ...args) => this.#managedTimers.setTimeout(callback, ms, ...args),
			clearTimer: timer => this.#managedTimers.clear(timer),
			registerMcpServer: (name, config) => this.#mcpServers.register(name, config),
			unregisterMcpServer: (name: string) => this.#mcpServers.unregister(name),
			registerUrlScheme: (def: UrlSchemeDefinition) => this.#urlSchemes.register(def),
			unregisterUrlScheme: (scheme: string) => this.#urlSchemes.unregister(scheme),
			schedule: {
				create: (input: ScheduleCreate) => {
					const record = this.#schedules.create(input);
					this.#ensureScheduleDriver();
					return record;
				},
				list: (): ScheduleRecord[] => this.#schedules.list(),
				update: (id: string, patch: ScheduleUpdate) => {
					const record = this.#schedules.update(id, patch);
					this.#ensureScheduleDriver();
					return record;
				},
				delete: (id: string): boolean => {
					const removed = this.#schedules.delete(id);
					this.#maybeStopScheduleDriver();
					return removed;
				},
			},
			invokeTool:
				delegation !== undefined && this.hasNativeTool(delegation.toolName)
					? (params, options) =>
							this.invokeNativeTool(delegation.toolName, params, {
								// Inherit the wrapper's own channels so a bare `ctx.invokeTool(params)` aborts
								// and streams with the outer call. Explicit options win.
								signal: options?.signal ?? delegation.signal,
								onUpdate: options?.onUpdate ?? delegation.onUpdate,
								depth: (delegation.depth ?? 0) + 1,
								callerContext: delegation.context,
							})
					: undefined,
		};
	}

	/**
	 * Request a graceful shutdown. Called by extension tools and event handlers.
	 */
	shutdown(): void {
		this.#shutdownHandler();
	}

	/**
	 * Clear every timer scheduled through `ctx.setInterval` / `ctx.setTimeout`.
	 * Called during session teardown so extension background work does not
	 * outlive the session (a self-scheduling interval would otherwise keep
	 * firing against a disposed session).
	 */
	clearManagedTimers(): void {
		this.#managedTimers.clearAll();
		// The schedule driver rides the managed timers; dropping the handle
		// lets it restart lazily. Records stay (a spurious clear must not eat
		// reminders) and die with the runner itself.
		this.#scheduleTimer = null;
	}

	/**
	 * Disconnect every MCP server still owned by this runner. Best-effort per
	 * server (the registry never throws); called on session shutdown so an
	 * extension's servers cannot outlive its session.
	 */
	async releaseMcpServers(): Promise<string[]> {
		return this.#mcpServers.releaseAll();
	}

	/**
	 * Remove every URL scheme still owned by this runner. Sync (all
	 * operations are in-memory map + sync router calls); called on session
	 * shutdown so an extension's schemes cannot outlive its session.
	 */
	releaseUrlSchemes(): string[] {
		return this.#urlSchemes.releaseAll();
	}

	/**
	 * Release every web-search provider still owned by a loaded extension.
	 * Called on session shutdown so a plugin's provider cannot outlive it.
	 * Shared plugin generations outlive one session, so their registrations are
	 * released when the generation itself is disposed instead.
	 */
	releaseSearchProviders(): string[] {
		const released: string[] = [];
		for (const extension of this.extensions) {
			if (isSharedSessionExtension(extension)) continue;
			released.push(...releaseSearchProvidersForOwner(extension.path, extension));
		}
		return released;
	}

	/**
	 * Drop every setting this runner's session extensions registered into the
	 * host settings registry. Shared (host) plugin generations outlive one
	 * session, so their settings stay until the generation is disposed.
	 */
	releaseSettings(): void {
		for (const extension of this.extensions) {
			if (isSharedSessionExtension(extension)) continue;
			releaseExtensionSettings(extension);
		}
	}

	/** Read loader-owned registrations live so adopt, reload, and removal need no shadow registry. */
	listRegisteredSubagents(): AgentDefinition[] {
		const agents = new Map<string, AgentDefinition>();
		for (const extension of this.extensions) {
			for (const [name, definition] of extension.subagents) agents.set(name, definition);
		}
		return [...agents.values()].map(def => ({ ...def }));
	}

	/**
	 * Remove this runner's file-write/delete fallback trampolines from the
	 * process-wide registries. Called on session shutdown and before each
	 * re-initialize so handlers never outlive (or duplicate across) the
	 * generation that installed them.
	 */
	disposeFileFallbacks(): void {
		for (const dispose of this.#fileFallbackDisposers.splice(0)) dispose();
	}

	/**
	 * Subscribe to extension notification-channel pushes. The daemon host wires
	 * this to the GUI plus the built-in notify pipeline; the returned function
	 * unsubscribes. A subscriber throw is isolated and never breaks the runner.
	 */
	onNotification(callback: (channel: string, message: ExtensionNotificationMessage) => void): () => void {
		this.#notificationSubscribers.add(callback);
		return () => this.#notificationSubscribers.delete(callback);
	}

	/** Notification channels contributed by all loaded extensions, in
	 *  registration order. */
	getNotificationChannels(): ExtensionNotificationChannel[] {
		return this.extensions.flatMap(ext => ext.notificationChannels);
	}
	/** Status-bar segments contributed by all loaded extensions to the status
	 *  line (registerStatusBarSegment), in registration order across extensions. */
	getStatusBarSegments(): ExtensionStatusBarSegment[] {
		return this.extensions.flatMap(ext => ext.statusBarSegments);
	}

	/** Start every extension service whose `start` is not yet running. Each
	 *  `start` is isolated: a throw/rejection is routed to onError and the
	 *  remaining services still start.
	 *
	 *  Services belong to the instance, not the session (the plugin fiber
	 *  owns them), so a shared instance starts them once even when several
	 *  sessions use it. */
	startServices(): void {
		for (const ext of this.extensions) {
			if (ext.servicesStarted) continue;
			ext.servicesStarted = true;
			for (const service of ext.services) {
				if (typeof service.start !== "function") continue;
				this.#invokeServiceLifecycle("service_start", ext.path, service.start);
			}
		}
	}

	/** This session's prompt host (undefined before `session_start`). */
	getSessionPromptHost(): PromptHostSurface | undefined {
		return this.#sessionScope?.promptHost;
	}

	/** Per-owner prompt replay records for this session. */
	getSessionPromptHostLedgers(): Map<string, ScopedPromptHostLedger> | undefined {
		return this.#sessionScope?.promptHostLedgers;
	}

	/** Bind the preset generation whose plugins this session joined. */
	setPresetScopeKey(key: object | undefined): void {
		this.#presetKey = key;
	}

	/** Bind this session's release from the shared plugin generation. */
	setSessionRelease(release: (() => void) | undefined): void {
		this.#sessionRelease = release;
		this.#sessionReleased = false;
	}

	/** Bind the prompt host of the session this runner is about to open. */
	setPromptHost(host: PromptHostSurface | undefined): void {
		this.#promptHost = host;
	}

	/**
	 * Open the live session's Cordis fiber (the agent-scoped context).
	 *
	 * The fiber's own disposal reclaims every listener registered through
	 * `ctx.session`, so session cleanup needs no parallel ledger. A new session
	 * never inherits listeners: the previous fiber is disposed first, which is
	 * also what makes `refreshSessionStart` (a re-emitted `session_start` after
	 * a plugin reload) re-register instead of stacking.
	 */
	async openSessionScope(): Promise<void> {
		await this.closeSessionScope();
		const bus = this.runtime.eventBus;
		if (!bus) return;
		const key = {};
		let context: Context | undefined;
		const fiber = (bus as unknown as Context).inject({}, scope => {
			// The tag is what the dispatch carrier filters on. `extend` keeps the
			// same fiber (one disposal) and the same event registry. The runtime
			// tag matters too: session listeners live on the shared root hook
			// table, so without it another runtime's hasHandlers counts them.
			context = tagRuntimeScope(
				(scope as Context).extend({ [SESSION_SCOPE_TAG]: key }),
				this.runtime.scopeKey ?? this.runtime,
			);
		});
		// Awaiting the fiber settles once its context is active; `ctx.session`
		// must be usable by the `session_start` listeners dispatched next.
		await fiber;
		if (!context) return;
		this.#sessionKey = key;
		this.#sessionScope = {
			key,
			// The live session's directory and identity resolve through this view, so a
			// service can answer "which directory does this session work in" the way dsh's
			// `workingDirectory.get(session)` does.
			sessionManager: this.sessionManager,
			// The host's session actions, so the `sessionActions` / `toolManagement` services
			// answer for THIS session — the same relation `sessionManager` already has here.
			actions: this.runtime as unknown as ExtensionActions,
			runtime: this.runtime,
			// The session's prompt host is per session, even when plugin
			// instances are shared: contributions register in `session_start`.
			promptHost: this.#promptHost ?? this.runtime.promptHost,
			// Replay records are per session; a shared runtime must not carry one
			// session's contributions into another.
			promptHostLedgers: new Map(),
			context: context as unknown as NonNullable<ExtensionSessionScope["context"]>,
			dispose: () => fiber.dispose(),
		};
	}

	/** Dispose the live session fiber; no-op when no session was open. */
	async closeSessionScope(): Promise<void> {
		const scope = this.#sessionScope;
		this.#sessionScope = undefined;
		await scope?.dispose();
	}

	async stopServices(): Promise<void> {
		// Session boundary only. Services, memory-backend providers, apply-time
		// effects, and instance listeners belong to the extension (the plugin
		// fiber) and stay alive for a shared instance; a plugin that needs
		// session cleanup registers it in `session_start` with `ctx.effect`.
		await this.closeSessionScope();
		if (!this.#sessionReleased) {
			this.#sessionReleased = true;
			this.#sessionRelease?.();
		}
	}

	#stopServicesForExtension(ext: Extension, options?: { full?: boolean }): void {
		// `full` is removal/unload, the only place the instance is torn down.
		// Services, memory-backend providers, listeners, and effects all drain
		// there, so every unload path reclaims them the same way.
		if (!options?.full) return;
		void disposePluginPrimitives(ext);
	}

	#dispatchNotification(channel: string, message: ExtensionNotificationMessage): void {
		for (const subscriber of [...this.#notificationSubscribers]) {
			try {
				subscriber(channel, message);
			} catch (error) {
				logger.warn("Extension notification subscriber threw", {
					channel,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	#invokeServiceLifecycle(
		event: "service_start" | "service_stop",
		extensionPath: string,
		fn: () => void | Promise<void>,
	): void {
		try {
			const result = fn();
			if (result instanceof Promise) {
				result.catch(error =>
					this.emitError({
						extensionPath,
						event,
						error: error instanceof Error ? error.message : String(error),
					}),
				);
			}
		} catch (error) {
			this.emitError({
				extensionPath,
				event,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/** Theme tokens aggregated across all loaded extensions (last-wins on a
	 *  duplicate key). The theme subsystem merges only *new* keys. */
	getThemeTokens(): Record<string, string> {
		const tokens: Record<string, string> = {};
		for (const ext of this.extensions) {
			for (const token of ext.themeTokens) {
				tokens[token.key] = token.value;
			}
		}
		return tokens;
	}

	/** Apply the current aggregate theme tokens to the theme subsystem, so the
	 *  active theme re-renders with (or without) extension tokens. */
	applyThemeTokens(): void {
		setExtensionThemeTokens(this.getThemeTokens());
	}

	createCommandContext(): ExtensionCommandContext {
		return {
			...this.createContext(),
			getContextUsage: () => this.#getContextUsageFn(),
			waitForIdle: () => this.#waitForIdleFn(),
			newSession: options => this.#newSessionHandler(options),
			branch: entryId => this.#branchHandler(entryId),
			navigateTree: (targetId, options) => this.#navigateTreeHandler(targetId, options),
			switchSession: sessionPath => this.#switchSessionHandler(sessionPath),
			reload: () => this.#reloadHandler(),
			compact: instructionsOrOptions => this.#compactFn(instructionsOrOptions),
		};
	}

	async #runHandlerWithTimeout<TEvent extends { type: string }, TResult>(
		handler: (event: TEvent, ctx: ExtensionContext) => Promise<TResult | undefined> | TResult | undefined,
		event: TEvent,
		ctx: ExtensionContext,
		ext: Extension,
		timeoutMs: number,
		onFailure?: (kind: "timeout" | "error", message: string) => TResult,
		outerSignal?: AbortSignal,
	): Promise<TResult | undefined> {
		// `session_stop` carries its own signal on the event; `tool_call` receives
		// the outer dispatch signal (loop request or wrapper execute) so an abort
		// while a handler awaits a human dialog cancels the dialog and settles the
		// gate without executing the underlying tool. Compose whichever apply.
		const sessionStopSignal =
			event.type === "session_stop" && "signal" in event && event.signal instanceof AbortSignal
				? event.signal
				: undefined;
		const signals = [outerSignal, sessionStopSignal].filter((s): s is AbortSignal => s !== undefined);
		const signal = signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);
		if (signal?.aborted) return undefined;
		const registrationScope: ToolRegistrationScope = { pending: new Set(), closed: false };
		let handlerResult: TResult | typeof EXTENSION_HANDLER_TIMEOUT | typeof EXTENSION_HANDLER_ABORTED | undefined;
		let handlerFailure: { error: unknown } | undefined;
		try {
			handlerResult = await raceHandlerWithTimeout(
				async (handlerSignal, budget) => {
					registrationScope.signal = handlerSignal;
					let result: TResult | undefined;
					try {
						result = await this.#toolRegistrationScope.run(registrationScope, () =>
							handler(
								event,
								createHandlerContext(ctx, handlerSignal, event.type === "tool_call" ? budget : undefined),
							),
						);
					} catch (error) {
						handlerFailure = { error };
					} finally {
						registrationScope.closed = true;
					}
					try {
						await this.#flushToolRegistrations(registrationScope.pending);
					} catch (error) {
						handlerFailure ??= { error };
					}
					return result;
				},
				timeoutMs,
				signal,
			);
		} catch (error) {
			handlerFailure = { error };
		} finally {
			registrationScope.closed = true;
		}
		if (handlerResult === EXTENSION_HANDLER_ABORTED) return undefined;
		if (handlerResult === EXTENSION_HANDLER_TIMEOUT) {
			const error = `handler timed out after ${timeoutMs}ms`;
			logger.warn("Extension handler timed out", {
				extensionPath: ext.path,
				event: event.type,
				timeoutMs,
			});
			this.emitError({
				extensionPath: ext.path,
				event: event.type,
				error,
			});
			return onFailure?.("timeout", error);
		}
		if (handlerFailure) {
			const message =
				handlerFailure.error instanceof Error ? handlerFailure.error.message : String(handlerFailure.error);
			const stack = handlerFailure.error instanceof Error ? handlerFailure.error.stack : undefined;
			this.emitError({
				extensionPath: ext.path,
				event: event.type,
				error: message,
				stack,
			});
			return onFailure?.("error", message);
		}
		return handlerResult as TResult | undefined;
	}

	/**
	 * Dispatch one serial event in the live session's scope.
	 *
	 * The carrier is what Cordis filters on: instance- and host-scope listeners
	 * (untagged) receive every event, session listeners only their own. The
	 * ambient scope makes `ctx.session` resolve correctly inside a handler even
	 * when one runtime serves several sessions.
	 *
	 * Listeners are enumerated through `events.dispatch` and awaited here instead of
	 * through `ctx.serial`. A Track A plugin registers with Cordis directly, so the
	 * facade's per-listener try/catch is gone — and a throwing handler must not starve
	 * the rest of the chain, which is the contract every dispatch site relies on. Bail
	 * semantics stay Cordis's: the first non-null/false/undefined result stops the chain.
	 */
	#serial(name: string, ...args: unknown[]): Promise<unknown> {
		return this.#dispatch("serial", name, args);
	}

	#parallel(name: string, ...args: unknown[]): Promise<unknown> {
		return this.#dispatch("parallel", name, args);
	}

	/** Report one listener failure without failing the dispatch. */
	#reportListenerFailure(event: string, error: unknown, extensionPath = "<listener>"): void {
		const message = error instanceof Error ? error.message : String(error);
		const report = this.runtime.eventErrorSink;
		if (report) report({ extensionPath, event, error: message });
		else logger.warn("extension lifecycle listener failed", { event, error: message });
	}

	/**
	 * Build the event a `ctx.on` listener sees for the two events whose payload lives in the
	 * dispatch state rather than in a prepared event object.
	 *
	 * `input` and `context` chain: each listener sees the previous listener's rewrite, which the
	 * facade's wrapper used to assemble per listener. Synthesizing it here gives a Track A
	 * listener the same `event.text` / `event.messages` and keeps the chain observable.
	 */
	#synthesizeEvent(name: string, args: unknown[]): void {
		if (name === "input") {
			const state = args[2] as { text?: unknown; images?: unknown; source?: unknown } | undefined;
			if (state && typeof state.text === "string") {
				args[0] = { type: "input", text: state.text, images: state.images, source: state.source };
			}
			return;
		}
		if (name === "context") {
			const state = args[2] as { messages?: unknown } | undefined;
			if (state && Array.isArray(state.messages)) args[0] = { type: "context", messages: state.messages };
		}
	}

	async #dispatch(mode: "serial" | "parallel", name: string, args: unknown[]): Promise<unknown> {
		const bus = this.runtime.eventBus as unknown as
			| {
					events?: { dispatch(type: string, args: unknown[]): Array<(...values: unknown[]) => unknown> };
			  }
			| undefined;
		if (!bus?.events) return undefined;
		const key = this.#sessionKey;
		// Always carry the filter: with one tree the event registry is shared, so a dispatch
		// that named nothing would reach every runtime's listeners.
		const carrier = sessionCarrier(key, this.#presetKey, this.runtime.scopeKey ?? this.runtime);
		const dispatchArgs: unknown[] = [carrier, name, ...args];
		// Snapshot the filtered hooks in dispatch order so a throwing listener can be
		// attributed to its extension (dispatch returns bare bound callbacks).
		const filter = (carrier as unknown as Record<symbol, (ctx: unknown) => boolean>)[Context.filter];
		const rawHooks = (bus.events as unknown as { _hooks?: Record<string, Array<{ ctx?: Record<symbol, unknown> }>> })
			._hooks?.[name];
		const hooks = (rawHooks ?? []).filter(hook => {
			try {
				return filter.call(carrier, hook.ctx);
			} catch {
				return true;
			}
		});
		const extensionPathOf = (hook: { ctx?: Record<symbol, unknown> } | undefined): string => {
			const ext = hook?.ctx?.[PLUGIN_KEY] as { resolvedPath?: string; path?: string } | undefined;
			return ext?.resolvedPath ?? ext?.path ?? "<listener>";
		};
		const extensionOf = (hook: { ctx?: Record<symbol, unknown> } | undefined): Extension =>
			(hook?.ctx?.[PLUGIN_KEY] as Extension | undefined) ?? ({ path: extensionPathOf(hook) } as Extension);
		// `dispatch` consumes the receiver and the name, leaving the payload arguments; the
		// returned callbacks are already bound to the dispatch receiver.
		const callbacks = bus.events.dispatch(mode, dispatchArgs);
		const run = async (callback: (...values: unknown[]) => unknown, hookIndex: number): Promise<unknown> => {
			try {
				this.#synthesizeEvent(name, dispatchArgs);
				const hookCallback = (hooks[hookIndex] as { callback?: unknown } | undefined)?.callback as
					Record<symbol, unknown> | undefined;
				const execute = this.runtime.handlerExecutor;
				if (execute === undefined || hookCallback?.[EXECUTOR_WRAPPED_HOOK] === true) {
					return await callback(...dispatchArgs);
				}
				// Raw Cordis listener (a Track A / inline-factory plugin holding
				// the real context): its registration never passed through the
				// façade wrapper, so it carries no timeout, tool-registration
				// drain, or error channel of its own. Route it through the same
				// executor the façade wrapper uses — bail/result semantics are
				// preserved because the executor returns the handler result.
				// The bound callback already carries its receiver (dispatch
				// bound it and consumed receiver+name from dispatchArgs), so
				// the bridge passes payload arguments only.
				const handler = (event: unknown, ctx: unknown): unknown => callback(event, ctx);
				const extension = extensionOf(hooks[hookIndex]);
				// `dispatch` above consumed (shifted) the receiver and the name
				// from dispatchArgs, so the payload now starts at index 0 —
				// the same post-shift layout #synthesizeEvent already relies on.
				const eventArg = dispatchArgs[0];
				const ctxArg = dispatchArgs[1];
				if (ctxArg === null || typeof ctxArg !== "object") {
					return await callback(...dispatchArgs);
				}
				if (name === "tool_call") {
					const opts = dispatchArgs[2] as { timeoutMs?: number; signal?: AbortSignal } | undefined;
					const timeoutMs = opts?.timeoutMs ?? handlerTimeoutForEvent(name);
					return await execute(
						handler as (event: unknown, ctx: ExtensionContext) => unknown,
						eventArg as { type: string },
						ctxArg as ExtensionContext,
						extension,
						timeoutMs,
						(kind, message) => ({
							block: true,
							reason:
								kind === "timeout"
									? `Extension ${extension.path} timed out after ${timeoutMs}ms`
									: `Extension ${extension.path} failed: ${message}`,
						}),
						opts?.signal,
					);
				}
				return await execute(
					handler as (event: unknown, ctx: ExtensionContext) => unknown,
					(eventArg ?? { type: name }) as { type: string },
					ctxArg as ExtensionContext,
					extension,
					handlerTimeoutForEvent(name),
					() => undefined,
				);
			} catch (error) {
				this.#reportListenerFailure(name, error, extensionPathOf(hooks[hookIndex]));
				return undefined;
			}
		};
		if (mode === "parallel") {
			await Promise.all(callbacks.map((callback, index) => run(callback, index)));
			return undefined;
		}
		const scope = this.#sessionScope;
		// `session_stop` and `tool_call` carry the dispatch's own signal. A listener registered
		// with `ctx.on` has no executor racing it, so the signal is honoured here: an abort settles
		// the pass instead of parking on a handler that is still awaiting.
		const signal = (dispatchArgs[0] as { signal?: unknown } | undefined)?.signal;
		const abortedSymbol = Symbol("aborted");
		const aborted =
			signal instanceof AbortSignal
				? new Promise<typeof abortedSymbol>(resolve => {
						if (signal.aborted) resolve(abortedSymbol);
						else signal.addEventListener("abort", () => resolve(abortedSymbol), { once: true });
					})
				: undefined;
		for (const [index, callback] of callbacks.entries()) {
			const work = runInSessionScope(scope, () => run(callback, index));
			const result = aborted === undefined ? await work : await Promise.race([work, aborted]);
			if (result === abortedSymbol) return undefined;
			if (result !== null && result !== false && result !== undefined) return result;
		}
		return undefined;
	}

	/**
	 * Dispatch a host-level event on this session's Cordis bus (the host names such
	 * events `domain/name`, e.g. `agent-preset/selected`). Delivery follows the
	 * session carrier, so preset-scoped listeners see it and unrelated sessions
	 * on a shared bus do not.
	 *
	 * The context travels with the payload: listeners registered through `pi.on`
	 * receive the same `(event, ctx)` arguments as lifecycle events, and the
	 * loader's handler wrapper builds its scoped context from that second
	 * argument.
	 */
	async emitHostEvent(name: string, payload: unknown): Promise<void> {
		await this.#serial(name, payload, this.createContext());
	}

	async emit<TEvent extends RunnerEmitEvent>(event: TEvent): Promise<RunnerEmitResult<TEvent>> {
		const bus = this.runtime.eventBus;
		// Zero listeners skip context allocation entirely.
		if (!bus || !this.#hasListeners(event.type)) {
			return undefined as RunnerEmitResult<TEvent>;
		}
		const mode = EVENT_DISPATCH[event.type];
		if (mode === "parallel") {
			// Notification/streaming events: order between listeners cannot change
			// what the agent does, so teardown never queues behind a hung handler.
			await this.#parallel(event.type, event, this.createContext());
			return undefined as RunnerEmitResult<TEvent>;
		}
		const result = await this.#serial(event.type, event, this.createContext());
		if (mode === "serial") return undefined as RunnerEmitResult<TEvent>;
		// `remember`: a truthy result (cancel / continued) stops the chain; any
		// other result was remembered by the listener, last one wins.
		if (result) return result as RunnerEmitResult<TEvent>;
		if (event.type === "session_stop" && event.signal.aborted) {
			return undefined as RunnerEmitResult<TEvent>;
		}
		const remembered = this.runtime.beforeEventResults?.get(event as object);
		this.runtime.beforeEventResults?.delete(event as object);
		return remembered as RunnerEmitResult<TEvent>;
	}

	async emitToolResult(event: ToolResultEvent): Promise<ToolResultEventResult | undefined> {
		const bus = this.runtime.eventBus;
		if (!bus || !this.#hasListeners("tool_result")) return undefined;
		const currentEvent: ToolResultEvent = { ...event };
		const state = { event: currentEvent, modified: false };
		const patch = (await this.#serial("tool_result", currentEvent, this.createContext(), state)) as
			ToolResultEventResult | undefined;
		// A `ctx.on` listener returns its patch; the facade's wrapper applied it to `state`. Both
		// paths must produce the same rewritten result.
		if (!state.modified && patch) {
			if (applyToolResultPatch(state.event, patch)) state.modified = true;
		}
		if (!state.modified) return undefined;
		return { content: state.event.content, details: state.event.details, isError: state.event.isError };
	}

	/**
	 * Emit a `tool_call` event to every subscribed extension before the tool executes.
	 *
	 * Each handler is bounded by `extensionHandlers.toolCallTimeoutMs` (default
	 * 30s). This matches the timeout policy already applied to `emitToolResult` and every
	 * other handler routed through `#runHandlerWithTimeout`; without it a single
	 * hung extension (unresolved `await`, network call with no timeout) would
	 * park `ExtensionToolWrapper.execute` indefinitely and freeze tool
	 * dispatch — see issue #3948.
	 *
	 * On-timeout policy: **fail-closed** (return `{ block: true }`). This is
	 * symmetric with the existing error path below and safer for a
	 * pre-execution gate — an unresponsive extension MUST NOT be treated as
	 * silent consent to run the tool.
	 */
	async emitToolCall(event: ToolCallEvent, signal?: AbortSignal): Promise<ToolCallEventResult | undefined> {
		const bus = this.runtime.eventBus;
		if (!bus || !this.#hasListeners("tool_call")) return undefined;
		const timeoutMs = normalizeHandlerTimeout(
			this.settings?.get("extensionHandlers.toolCallTimeoutMs") ?? defaultExtensionHandlerTimeoutMs(),
		);
		const blocked = await this.#serial("tool_call", event, this.createContext(), { timeoutMs, signal });
		if (blocked) return blocked as ToolCallEventResult;
		if (signal?.aborted) {
			return { block: true, reason: `Tool execution was cancelled while an extension handler was pending` };
		}
		const remembered = this.runtime.beforeEventResults?.get(event as object);
		this.runtime.beforeEventResults?.delete(event as object);
		return remembered as ToolCallEventResult | undefined;
	}

	async emitUserBash(event: UserBashEvent): Promise<UserBashEventResult | undefined> {
		return this.emitUserEvent<UserBashEventResult>(event, "user_bash");
	}

	async emitUserPython(event: UserPythonEvent): Promise<UserPythonEventResult | undefined> {
		return this.emitUserEvent<UserPythonEventResult>(event, "user_python");
	}

	private async emitUserEvent<R>(
		event: UserBashEvent | UserPythonEvent,
		eventName: "user_bash" | "user_python",
	): Promise<R | undefined> {
		const bus = this.runtime.eventBus;
		if (!bus || !this.#hasListeners(eventName)) return undefined;
		const result = await this.#serial(eventName, event, this.createContext());
		return (result as R | undefined) ?? undefined;
	}

	async emitResourcesDiscover(
		cwd: string,
		reason: ResourcesDiscoverEvent["reason"],
	): Promise<{
		skillPaths: Array<{ path: string; extensionPath: string }>;
		promptPaths: Array<{ path: string; extensionPath: string }>;
		themePaths: Array<{ path: string; extensionPath: string }>;
	}> {
		type Entry = { path: string; extensionPath: string };
		const state: { skillPaths: Entry[]; promptPaths: Entry[]; themePaths: Entry[] } = {
			skillPaths: [],
			promptPaths: [],
			themePaths: [],
		};
		const bus = this.runtime.eventBus;
		if (!bus || !this.#hasListeners("resources_discover")) return state;
		await this.#serial(
			"resources_discover",
			{ type: "resources_discover", cwd, reason },
			this.createContext(),
			state,
		);
		return state;
	}

	/** Emit input event. Transforms chain, "handled" short-circuits. */
	async emitInput(
		text: string,
		images: ImageContent[] | undefined,
		source: "interactive" | "rpc" | "extension",
	): Promise<InputEventResult> {
		const bus = this.runtime.eventBus;
		if (!bus || !this.#hasListeners("input")) return {};
		const state = { text, images, source };
		const result = (await this.#serial("input", null, this.createContext(), state)) as InputEventResult | undefined;
		// A listener registered through `ctx.on` returns its patch; the facade's wrapper wrote it
		// into `state` instead. Apply the returned fields here so both paths transform alike.
		if (result?.handled) return result;
		if (result?.text !== undefined) state.text = result.text;
		if (result?.images !== undefined) state.images = result.images;
		const transformed: InputEventResult = {};
		if (state.text !== text) transformed.text = state.text;
		if (state.images !== images) transformed.images = state.images as ImageContent[] | undefined;
		return transformed;
	}

	async emitContext(messages: AgentMessage[]): Promise<AgentMessage[]> {
		const bus = this.runtime.eventBus;
		if (!bus || !this.#hasListeners("context")) return messages;
		let currentMessages: AgentMessage[];
		try {
			currentMessages = structuredClone(messages);
		} catch {
			// Messages may contain non-cloneable objects (e.g. in ToolResultMessage.details
			// or ProviderPayload). Fall back to a shallow array clone — extensions should
			// return new message arrays rather than mutating in place.
			currentMessages = [...messages];
		}
		const state = { messages: currentMessages };
		const patch = (await this.#serial("context", null, this.createContext(), state)) as
			{ messages?: AgentMessage[] } | undefined;
		// A `ctx.on` listener returns the replacement array; the facade's wrapper wrote it into
		// `state`. Either way the caller sees the same chain result.
		if (patch?.messages !== undefined) state.messages = patch.messages;
		return state.messages;
	}

	/** Runs request payload hooks with the model used for that provider request. */
	async emitBeforeProviderRequest(payload: unknown, model?: Model): Promise<BeforeProviderRequestEventResult> {
		const bus = this.runtime.eventBus;
		if (!bus || !this.#hasListeners("before_provider_request")) return payload;
		const state = { payload };
		await this.#serial(
			"before_provider_request",
			{ type: "before_provider_request", payload },
			this.createContext(model),
			state,
		);
		return state.payload;
	}

	/** Runs response hooks with the model that produced that provider response. */
	async emitAfterProviderResponse(response: ProviderResponseMetadata, model?: Model): Promise<void> {
		const bus = this.runtime.eventBus;
		if (!bus || !this.#hasListeners("after_provider_response")) return;
		await this.#serial(
			"after_provider_response",
			{
				type: "after_provider_response",
				status: response.status,
				headers: response.headers,
				requestId: response.requestId,
				metadata: response.metadata,
			},
			this.createContext(model),
		);
	}

	async emitBeforeAgentStart(
		prompt: string,
		images: ImageContent[] | undefined,
		systemPrompt: string[],
	): Promise<BeforeAgentStartCombinedResult | undefined> {
		const bus = this.runtime.eventBus;
		if (!bus || !this.#hasListeners("before_agent_start")) return undefined;

		const state = {
			messages: [] as unknown[],
			systemPrompt,
			systemPromptModified: false,
			cancelled: false,
			reason: undefined as string | undefined,
		};
		const result = await this.#serial(
			"before_agent_start",
			{ type: "before_agent_start", prompt, images, systemPrompt },
			this.createContext(),
			state,
		);
		// A Track A listener registered with `ctx.on` returns its patch directly and the serial
		// chain stops on the first non-empty result. Interpret that refusal the same way the
		// facade's wrapper recorded it, so both registration paths cancel alike.
		if (!state.cancelled && (result as { cancel?: unknown } | undefined)?.cancel === true) {
			state.cancelled = true;
			const reason = (result as { reason?: unknown }).reason;
			if (typeof reason === "string" && reason.trim()) state.reason = reason.trim();
		}
		if (state.cancelled) {
			return {
				...(state.messages.length > 0
					? { messages: state.messages as NonNullable<BeforeAgentStartEventResult["message"]>[] }
					: {}),
				cancelled: true,
				...(state.reason ? { reason: state.reason } : {}),
			};
		}
		if (state.messages.length === 0 && !state.systemPromptModified) return undefined;
		return {
			messages:
				state.messages.length > 0
					? (state.messages as NonNullable<BeforeAgentStartEventResult["message"]>[])
					: undefined,
			systemPrompt: state.systemPromptModified ? state.systemPrompt : undefined,
		};
	}
}
