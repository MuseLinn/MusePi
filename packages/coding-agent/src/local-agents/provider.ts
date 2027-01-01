/**
 * Local ACP agents as a pseudo-provider (dsbot `LlmAdapter` parity).
 *
 * A bot or workbench session bound to a local agent carries
 * `engine: "local:<engineId>[/<modelId>]"`. At session creation or runtime
 * switching the daemon synthesizes one Model per bound engine
 * (provider `local`, api `local-acp`, id `<engineId>`) and registers the
 * custom-API stream for it; the ordinary agent loop then talks to the
 * local CLI through the standard stream surface — session, transcript,
 * approvals (via the session ClientBridge) and tools (via the MCP bridge)
 * all stay on the normal pipeline. Unbound sessions never see this provider.
 *
 * Binding is refused at write time when the engine does not exist or is not
 * detected — a bound session whose CLI vanished fails loudly at entry
 * instead of silently continuing on a built-in model.
 */
import {
	type AssistantMessage,
	type AssistantMessageEvent,
	createAssistantMessageEventStream,
	type GenerateContext,
	type Model,
	registerCustomApi,
	type SimpleStreamOptions,
	type ToolCall as AiToolCall,
	type ToolResultMessage,
} from "@musepi/pi-ai";
import { kCursorExecResolved } from "@musepi/pi-ai/utils/block-symbols";
import type { PlanEntry, SessionNotification, ToolCall, ToolCallContent, ToolCallUpdate } from "@musepi/pi-utils/acp";
import { generateDiffString } from "../edit/diff";
import type { ClientBridge } from "../session/client-bridge";
import type { ToolSession } from "../tools";
import type { EventBus } from "../utils/event-bus";
import {
	type AcpDialect,
	type AcpSessionStatusNotice,
	extractAcpSubagentUpdates,
	resolveAcpDialect,
} from "./acp-dialect";
import {
	type AcpAgentSpec,
	AcpDriver,
	AcpDriverError,
	type AcpMcpServerSpec,
	type AcpPromptImage,
	type AcpSteerResult,
} from "./acp-driver";
import { defaultAcpSharedServerPool, type SharedAcpRetireMatch } from "./acp-shared-server";
import { ClaudeDriver } from "./claude-driver";
import { CodexDriver } from "./codex-driver";
import { findExecutable } from "./detect";
import { LOCAL_ACP_API, LOCAL_ENGINE_PREFIX, LOCAL_PROVIDER_ID } from "./identity";
import { bridgeToolSpecs, type McpBridgeHandle, startMcpBridge } from "./mcp-bridge";
import { clampApprovalModeForDriver, normalizeApprovalMode, type NormalizedApprovalMode } from "./permission-bridge";
import { ExternalSubagentBridge, type LiveExternalSubagentSummary, type LocalSubagentUpdate } from "./subagent-bridge";
import { type LocalPromptOutcome, parseUsageUpdate } from "./usage";

export { LOCAL_ACP_API, LOCAL_ENGINE_PREFIX, LOCAL_PROVIDER_ID };

export function localEngineIdOf(engine: string | undefined): string | undefined {
	if (!engine?.startsWith(LOCAL_ENGINE_PREFIX)) return undefined;
	// An enumerated model selection stores `local:<engineId>/<modelId>`; the
	// engine id is the first segment (ids never contain "/").
	const id = engine.slice(LOCAL_ENGINE_PREFIX.length).trim().split("/")[0]?.trim();
	return id || undefined;
}

/** The enumerated model id stored after the engine id, when present. */
export function localEngineModelOf(engine: string | undefined): string | undefined {
	if (!engine?.startsWith(LOCAL_ENGINE_PREFIX)) return undefined;
	const rest = engine.slice(LOCAL_ENGINE_PREFIX.length).trim();
	const slash = rest.indexOf("/");
	if (slash < 0) return undefined;
	const model = rest.slice(slash + 1).trim();
	return model || undefined;
}

/** The named-account profile id in `local:<engineId>@<profileId>[/<model>]`,
 *  when present (W338). */
export function localEngineProfileOf(engine: string | undefined): string | undefined {
	const id = localEngineIdOf(engine);
	if (!id) return undefined;
	const at = id.indexOf("@");
	if (at <= 0) return undefined;
	return id.slice(at + 1) || undefined;
}

export function isLocalEngineBinding(engine: string | undefined): boolean {
	return localEngineIdOf(engine) !== undefined;
}

/** The synthetic Model a bound engine streams as. */
export function localAgentModel(engineId: string, name?: string): Model<typeof LOCAL_ACP_API> {
	return {
		id: engineId,
		name: name ?? engineId,
		api: LOCAL_ACP_API,
		provider: LOCAL_PROVIDER_ID,
		baseUrl: "",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200_000,
		maxTokens: 0,
	} as unknown as Model<typeof LOCAL_ACP_API>;
}

/** Read-only tool lifecycle events forwarded from a remote ACP agent to the GUI/journal. */
export type RemoteLocalAgentEvent =
	| {
			type: "tool_execution_start";
			toolCallId: string;
			toolName: string;
			args: Record<string, unknown>;
			intent?: string;
	  }
	| {
			type: "tool_execution_update";
			toolCallId: string;
			toolName: string;
			args: Record<string, unknown>;
			partialResult: { content: Array<{ type: "text"; text: string }>; details?: Record<string, unknown> };
	  }
	| {
			type: "tool_execution_end";
			toolCallId: string;
			toolName: string;
			result: { content: Array<{ type: "text"; text: string }>; details?: Record<string, unknown> };
			isError: boolean;
	  }
	| {
			type: "session_status_notice";
			notice: AcpSessionStatusNotice;
	  };

/** Everything the stream needs to drive one bound engine for one session. */
export interface LocalDriverDeps {
	/** Resolve an engine id to its spawn spec (registry or custom entry). */
	resolveSpec(engineId: string): AcpAgentSpec | undefined;
	/** Engine kind for `engineId` (`acp` | `codex` | `claude`); routes the driver
	 *  factory. Absent = acp (the phase-two default). */
	resolveKind?(engineId: string): string | undefined;
	/** The session whose tools/approvals bridge through. */
	session: ToolSession;
	/** Session id used to route the custom-API stream back to this deps
	 *  entry. Matches `SimpleStreamOptions.sessionId` (AgentSession sets it
	 *  to the manager's session id); absent falls back to `session`. */
	sessionId?: string;
	/** Owning daemon EventBus for forwarding external-provider subagent lifecycle/progress. */
	eventBus?: EventBus;
	/** Parent session JSONL file path for persisting external subagent child transcripts. */
	sessionFile?: string;
	/** Working directory for child transcript headers. */
	cwd?: string;
	/** Session ClientBridge for permission/elicitation requests (approval pipeline). */
	permissionBridge?: ClientBridge;
	/** Forward read-only remote tool/plan updates to the host wire/journal stream. */
	onRemoteEvent?(event: RemoteLocalAgentEvent): void;
	/** Read a previously persisted remote ACP session id for `session/load` resume. */
	readPersistedSession?(engineId: string): { sessionId: string; cwd: string } | undefined;
	/** Persist the bound remote ACP session id so daemon restarts / idle evictions can resume it. */
	savePersistedSession?(info: { engineId: string; sessionId: string; cwd: string }): void;
	/** Additional eligible HTTP/SSE MCP servers to forward to ACP sessions. */
	extraMcpServers?(): AcpMcpServerSpec[];
	/** MCP bridge factory override (tests). */
	startBridge?: typeof startMcpBridge;
	/** Driver factory override (tests). */
	createDriver?: (
		spec: AcpAgentSpec,
		hooks: {
			onUpdate(u: SessionNotification): void;
			onSubagentUpdate?(u: LocalSubagentUpdate): void;
			permissionBridge?: ClientBridge;
		},
	) => AcpDriver;
}

/** Structural driver surface all kinds implement (see acp-driver/codex-driver/claude-driver). */
export interface LocalSessionDriver {
	readonly sessionId: string | undefined;
	start(options?: { signal?: AbortSignal }): Promise<{ sessionId: string }>;
	prompt(
		text: string,
		options?: { signal?: AbortSignal; systemPrompt?: string; images?: readonly AcpPromptImage[] },
	): Promise<LocalPromptOutcome>;
	/** Inject a live steering message into an active turn (`_session/steering`). */
	steer?(text: string, options?: { images?: readonly AcpPromptImage[] }): Promise<AcpSteerResult>;
	cancel(): Promise<void>;
	/** Whether this driver can cancel a specific external subagent without aborting its parent session. */
	canCancelSubagent?(externalId: string, options?: { childSessionId?: string }): boolean;
	/** Cancel a single external subagent without tearing down the parent session when supported. */
	cancelSubagent?(externalId: string, options?: { childSessionId?: string }): Promise<boolean>;
	/** Send a follow-up user turn directly to an external subagent when supported (e.g. Codex child thread). */
	sendSubagentMessage?(externalId: string, text: string, options?: { childSessionId?: string }): Promise<boolean>;
	dispose(): Promise<void>;
	/** ACP engines let a started session change its model live. */
	setModel?(modelId: string): Promise<boolean>;
	/** ACP engines let a started session change its mode live. */
	setMode?(modeId: string): Promise<boolean>;
	/** ACP engines let a started session change its thinking effort live. */
	setEffort?(effort: string | undefined): Promise<boolean>;
	/** ACP engines sync normalized approval mode onto any matching CLI permission selector. */
	setPermissionMode?(mode: NormalizedApprovalMode): Promise<boolean>;
	/** Fail-closed host guard mode reported by the driver (`null` = pending/unanswered). */
	readonly permissionGuardMode?: NormalizedApprovalMode | null | undefined;
	readonly availableModels?: Array<{ id: string; label: string }>;
	readonly initialModelId?: string;
	readonly currentModelId?: string;
	readonly availableModes?: Array<{ id: string; label: string; description?: string }>;
	readonly currentModeId?: string;
	readonly effortLevels?: string[];
	readonly supportsSteering?: boolean;
	readonly supportsImagePrompts?: boolean;
}

export interface LiveLocalSessionState {
	connected: boolean;
	currentModelId?: string;
	currentModeId?: string;
	availableModels?: Array<{ id: string; label: string }>;
	availableModes?: Array<{ id: string; label: string; description?: string }>;
	effortLevels?: string[];
	supportsSteering?: boolean;
	supportsImagePrompts?: boolean;
}

interface LiveDriver {
	driver: LocalSessionDriver;
	bridge?: McpBridgeHandle;
	subagentBridge?: ExternalSubagentBridge;
	/** Bind the current turn's stream sink; the driver is reused across turns
	 *  but its `onUpdate` hook was created once, so a second prompt must route
	 *  its updates to the new assistant stream instead of the settled first one. */
	setSink?: (sink: ((update: SessionNotification) => void) | undefined) => void;
}

const liveBySession = new Map<string, LiveDriver>();

/** Active in-flight turn tokens per base engine id (blocks CLI replacement mid-turn). */
const activeLocalTurns = new Map<string, Set<string>>();

/** Update gate per base engine id: while held, new turns wait for the binary swap to settle. */
const engineUpdateGates = new Map<string, { promise: Promise<void>; release: () => void }>();

function baseEngineIdOf(engineId: string): string {
	const at = engineId.indexOf("@");
	return at > 0 ? engineId.slice(0, at) : engineId;
}

/** Returns a human-readable busy reason when a turn is running on `engineId`, or null when idle. */
export function busyLocalAgentReason(engineId: string): string | null {
	const base = baseEngineIdOf(engineId);
	const turns = activeLocalTurns.get(base);
	if (!turns || turns.size === 0) return null;
	return turns.size === 1 ? "1 active turn" : `${turns.size} active turns`;
}

/** Wait until any active update gate for `engineId` opens. */
async function waitIfEngineUpdateGated(engineId: string, signal?: AbortSignal): Promise<void> {
	const base = baseEngineIdOf(engineId);
	while (true) {
		const gate = engineUpdateGates.get(base);
		if (!gate) return;
		if (signal?.aborted) return;
		await new Promise<void>(resolve => {
			let settled = false;
			const done = (): void => {
				if (settled) return;
				settled = true;
				signal?.removeEventListener("abort", done);
				resolve();
			};
			signal?.addEventListener("abort", done, { once: true });
			void gate.promise.then(done, done);
		});
	}
}

/**
 * Acquire an exclusive update gate for `engineId`. Resolves once no active turn
 * holds the engine and blocks new turns until the returned release callback runs.
 */
export async function acquireLocalAgentUpdateGate(engineId: string): Promise<() => void> {
	const base = baseEngineIdOf(engineId);
	while (engineUpdateGates.has(base)) {
		await engineUpdateGates.get(base)?.promise;
	}
	const deferred = Promise.withResolvers<void>();
	let released = false;
	const release = (): void => {
		if (released) return;
		released = true;
		if (engineUpdateGates.get(base)?.promise === deferred.promise) {
			engineUpdateGates.delete(base);
		}
		deferred.resolve();
	};
	engineUpdateGates.set(base, { promise: deferred.promise, release });
	return release;
}

/** Test/diagnostics helper: count active in-flight turns tracked for `engineId`. */
export function activeLocalTurnCount(engineId: string): number {
	return activeLocalTurns.get(baseEngineIdOf(engineId))?.size ?? 0;
}

/** Cancel a single external-provider subagent by MusePi agentId or raw externalId. */
export async function cancelExternalSubagent(
	agentId: string,
): Promise<{ ok: boolean; handled: boolean; error?: string }> {
	for (const live of liveBySession.values()) {
		if (!live.subagentBridge?.hasAgent(agentId)) continue;
		const info = live.subagentBridge.getInfo(agentId);
		if (info && !info.capabilities.canKill) {
			return { ok: false, handled: true, error: "external subagent does not support individual cancellation" };
		}
		const ok = await live.subagentBridge.cancelById(agentId);
		return { ok, handled: true };
	}
	return { ok: false, handled: false };
}

/** Send a follow-up message directly to a tracked external subagent when supported (e.g. Codex child thread). */
export async function sendExternalSubagentMessage(
	agentId: string,
	text: string,
): Promise<{ ok: boolean; handled: boolean; sessionId?: string; error?: string }> {
	for (const live of liveBySession.values()) {
		if (!live.subagentBridge?.hasAgent(agentId)) continue;
		return live.subagentBridge.sendMessageById(agentId, text);
	}
	return { ok: false, handled: false };
}

/** Look up live status for a running external-provider subagent (for `session.agents` roster). */
export function getExternalSubagentStatus(agentId: string): LiveExternalSubagentSummary | undefined {
	for (const live of liveBySession.values()) {
		const summary = live.subagentBridge?.getSummary(agentId);
		if (summary) return summary;
	}
	return undefined;
}

/** Look up status and control capabilities for any tracked external subagent (running or finished). */
export function getExternalSubagentInfo(agentId: string): LiveExternalSubagentSummary | undefined {
	for (const live of liveBySession.values()) {
		const info = live.subagentBridge?.getInfo(agentId);
		if (info) return info;
	}
	return undefined;
}

/** List all currently running external-provider subagents across active sessions (for `agents.list`). */
export function listRunningExternalSubagents(): LiveExternalSubagentSummary[] {
	const out: LiveExternalSubagentSummary[] = [];
	for (const live of liveBySession.values()) {
		if (!live.subagentBridge) continue;
		out.push(...live.subagentBridge.listRunning());
	}
	return out;
}
/** Per-session driver wiring. The custom API id is process-global, so the
 *  stream resolves its session from `SimpleStreamOptions.sessionId` here
 *  instead of a single captured deps closure (which sent every bound bot to
 *  the most recently created session). */
const depsBySession = new Map<string, LocalDriverDeps>();
let fallbackDeps: LocalDriverDeps | undefined;

function depsSessionId(deps: LocalDriverDeps): string | undefined {
	return deps.sessionId ?? deps.session.getSessionId?.() ?? undefined;
}

function sessionKey(session: ToolSession, model: Model<string>, explicitSessionId?: string): string {
	const id = explicitSessionId ?? sessionKeyId(session) ?? `${model.provider}/${model.id}`;
	return `${id}:${model.id}`;
}

function sessionKeyId(session: ToolSession): string | undefined {
	return session.getSessionId?.() ?? undefined;
}

const MAX_INLINE_INSTRUCTIONS_CHARS = 16_000;

function extractSystemPrompt(context: GenerateContext): string | undefined {
	const raw = context.systemPrompt as string | readonly string[] | undefined;
	let text = "";
	if (typeof raw === "string") {
		text = raw.trim();
	} else if (Array.isArray(raw)) {
		text = raw
			.filter((part): part is string => typeof part === "string" && part.trim().length > 0)
			.map(part => part.trim())
			.join("\n\n");
	}
	if (!text) return undefined;
	if (text.length <= MAX_INLINE_INSTRUCTIONS_CHARS) return text;
	// Bot persona and workspace overrides are appended at the tail of the
	// system prompt, so preserve the tail when capping inline instructions.
	return text.slice(-MAX_INLINE_INSTRUCTIONS_CHARS);
}

function lastUserText(context: GenerateContext): string {
	for (let i = context.messages.length - 1; i >= 0; i--) {
		const message = context.messages[i]!;
		// A background helper result (W514) converts from its hidden custom
		// message into a developer message: it is the current prompt for this
		// fresh parent turn, so the local driver must send it rather than an
		// older user message.
		if (message.role !== "user" && message.role !== "developer") continue;
		if (typeof message.content === "string") return message.content;
		return message.content
			.filter((part): part is { type: "text"; text: string } => part.type === "text")
			.map(part => part.text)
			.join("\n");
	}
	return "";
}

function lastUserImages(context: GenerateContext): AcpPromptImage[] {
	for (let i = context.messages.length - 1; i >= 0; i--) {
		const message = context.messages[i]!;
		if (message.role !== "user" && message.role !== "developer") continue;
		if (typeof message.content === "string") return [];
		const images: AcpPromptImage[] = [];
		for (const part of message.content) {
			if (
				part.type === "image" &&
				typeof (part as { data?: unknown }).data === "string" &&
				typeof (part as { mimeType?: unknown }).mimeType === "string"
			) {
				const { data, mimeType } = part as { data: string; mimeType: string };
				if (data && mimeType) images.push({ data, mimeType });
			}
		}
		return images;
	}
	return [];
}

function baseAssistant(model: Model<string>): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

/** Ensure the custom API id points at the dispatcher. Safe to call before
 *  `createAgentSession` (the registry factory then exists before any model
 *  metadata refresh or session setup touches it) and idempotent. */
export function ensureLocalAcpApiRegistered(sourceId = "local-acp"): void {
	registerCustomApi(
		LOCAL_ACP_API,
		(model, context, options) => {
			const sessionId = typeof options?.sessionId === "string" ? options.sessionId : undefined;
			const deps = sessionId ? depsBySession.get(sessionId) : fallbackDeps;
			if (!deps) {
				const stream = createAssistantMessageEventStream();
				const assistant = baseAssistant(model);
				stream.push({
					type: "error",
					reason: "error",
					error: {
						...assistant,
						stopReason: "error",
						errorMessage: sessionId
							? `local agent session "${sessionId}" is not registered for the local driver`
							: "local agent session is not registered for the local driver",
					},
				} as AssistantMessageEvent);
				stream.end();
				return stream;
			}
			return streamLocalAcp(model, context, options, deps, sessionId ?? depsSessionId(deps));
		},
		sourceId,
	);
}

/**
 * Register the `local-acp` custom API stream for one session. The registry is
 * process-global, so the entry is keyed by session id and the dispatcher
 * resolves the calling session from `options.sessionId`; the driver process
 * itself starts lazily on the first prompt and is reused for that session's
 * life.
 */
export function registerLocalAcpDriver(deps: LocalDriverDeps, sourceId = "local-acp"): void {
	const sessionId = depsSessionId(deps);
	if (sessionId) depsBySession.set(sessionId, deps);
	fallbackDeps = deps;
	ensureLocalAcpApiRegistered(sourceId);
}

interface AgentSessionToolAdapter {
	readonly sessionId?: string;
	getActiveToolNames?(): string[];
	getEnabledToolNames?(): string[];
	getToolByName?(name: string): { name: string; description?: string; parameters?: unknown } | undefined;
}

/**
 * Adapt either a real `ToolSession` (already carrying `toolRegistry`) or an
 * `AgentSession` (exposing `getActiveToolNames()` / `getToolByName()`) into a
 * `ToolSession` the loopback MCP bridge and `callSessionTool` can dispatch.
 */
function resolveBridgeToolSession(session: ToolSession): {
	toolSession: ToolSession;
	tools: Array<{ name: string; description?: string; parameters?: unknown }>;
} {
	if (session.toolRegistry && session.toolRegistry.size > 0) {
		const tools = [...session.toolRegistry.values()].filter(tool => session.isToolActive?.(tool.name) !== false);
		return { toolSession: session, tools };
	}
	const agentLike = session as unknown as AgentSessionToolAdapter;
	if (typeof agentLike.getToolByName === "function") {
		const activeNames = agentLike.getActiveToolNames?.() ?? agentLike.getEnabledToolNames?.() ?? [];
		const registry = new Map<string, { name: string; description?: string; parameters?: unknown }>();
		for (const name of activeNames) {
			const tool = agentLike.getToolByName(name);
			if (tool) registry.set(name, tool);
		}
		if (registry.size > 0) {
			const activeSet = new Set(registry.keys());
			const adapted = Object.assign(Object.create(session as object), {
				toolRegistry: registry,
				isToolActive: (name: string) => activeSet.has(name),
				getSessionId: () => agentLike.sessionId ?? session.getSessionId?.() ?? "",
			}) as ToolSession;
			return { toolSession: adapted, tools: [...registry.values()] };
		}
	}
	return { toolSession: session, tools: [] };
}

function streamLocalAcp(
	model: Model<string>,
	context: GenerateContext,
	options: SimpleStreamOptions | undefined,
	deps: LocalDriverDeps,
	sessionId?: string,
): ReturnType<typeof createAssistantMessageEventStream> {
	const stream = createAssistantMessageEventStream();
	const assistant = baseAssistant(model);
	const engineId = model.id;
	const key = sessionKey(deps.session, model, sessionId);
	void (async () => {
		let live = liveBySession.get(key);
		let pendingBridge: McpBridgeHandle | undefined;
		await waitIfEngineUpdateGated(engineId, options?.signal);
		try {
			if (options?.signal?.aborted) {
				stream.push({
					type: "error",
					reason: "aborted",
					error: { ...assistant, stopReason: "aborted", errorMessage: "aborted" },
				} as AssistantMessageEvent);
				stream.end();
				return;
			}
			const systemPrompt = extractSystemPrompt(context);
			if (!live) {
				const spec = deps.resolveSpec(engineId);
				if (!spec) {
					throw new AcpDriverError("unavailable", `local agent "${engineId}" is not registered`);
				}
				const executable = findExecutable(spec.command);
				if (!executable) {
					throw new AcpDriverError(
						"not-found",
						`local agent "${engineId}" executable "${spec.command}" was not found on this machine; sign in or install it, then retry`,
					);
				}
				const kind = deps.resolveKind?.(engineId);
				const mcpServers: AcpMcpServerSpec[] = [...(spec.mcpServers ?? [])];
				// The MCP bridge serves ACP agents only. Codex and Claude run
				// their own tools (see their drivers' tool strategies);
				// offering them the bridge would imply a tool surface they
				// cannot call back into.
				if (kind !== "codex" && kind !== "claude") {
					const { toolSession, tools: registryTools } = resolveBridgeToolSession(deps.session);
					const toolSpecs = bridgeToolSpecs(registryTools);
					if (toolSpecs.length > 0) {
						const startBridge = deps.startBridge ?? startMcpBridge;
						pendingBridge = await startBridge({ session: toolSession, tools: toolSpecs });
						mcpServers.push({
							name: pendingBridge.name,
							url: pendingBridge.url,
							type: "http",
							token: pendingBridge.token,
						});
					}
					for (const extra of deps.extraMcpServers?.() ?? []) {
						if (!mcpServers.some(existing => existing.name === extra.name)) {
							mcpServers.push(extra);
						}
					}
				}
				const bridgeEnv: Record<string, string> = pendingBridge
					? {
							MUSEPI_MCP_URL: pendingBridge.url,
							MUSEPI_MCP_TOKEN: pendingBridge.token,
						}
					: {};
				const dialect = kind !== "codex" && kind !== "claude" ? resolveAcpDialect(engineId) : undefined;
				const effectiveCwd = spec.cwd ?? process.cwd();
				const persisted = kind !== "codex" && kind !== "claude" ? deps.readPersistedSession?.(engineId) : undefined;
				const resumeSessionId =
					!spec.resumeSessionId && persisted && persisted.cwd === effectiveCwd && persisted.sessionId.trim()
						? persisted.sessionId.trim()
						: spec.resumeSessionId;
				const mergedEnv =
					dialect?.defaultEnv || spec.env || pendingBridge
						? { ...(dialect?.defaultEnv ?? {}), ...(spec.env ?? {}), ...bridgeEnv }
						: undefined;
				const fullSpec: AcpAgentSpec = {
					...spec,
					command: executable,
					...(mergedEnv ? { env: mergedEnv } : {}),
					...(mcpServers.length > 0 ? { mcpServers } : {}),
					...(spec.systemPrompt || systemPrompt ? { systemPrompt: spec.systemPrompt ?? systemPrompt } : {}),
					...(resumeSessionId ? { resumeSessionId } : {}),
				};
				const driverRef: { current?: LocalSessionDriver } = {};
				const subagentBridge =
					deps.eventBus || deps.sessionFile
						? new ExternalSubagentBridge({
								eventBus: deps.eventBus,
								sessionId: sessionId ?? depsSessionId(deps),
								parentSessionFile: deps.sessionFile,
								cwd: deps.cwd ?? effectiveCwd,
								engineId,
								onCancelSubagent: async (externalId, cancelOpts) =>
									(await driverRef.current?.cancelSubagent?.(externalId, cancelOpts)) ?? false,
								onSendSubagentMessage: async (externalId, text, sendOpts) =>
									(await driverRef.current?.sendSubagentMessage?.(externalId, text, sendOpts)) ?? false,
								resolveCapabilities: (externalId, capOpts) => {
									const d = driverRef.current;
									const canKill = d?.canCancelSubagent
										? d.canCancelSubagent(externalId, capOpts)
										: Boolean(d?.cancelSubagent);
									return {
										canKill,
										canRevive: false,
										canChat: Boolean(d?.sendSubagentMessage),
									};
								},
							})
						: undefined;
				const sink: { current?: (update: SessionNotification) => void } = {};
				const driverHooks = {
					onUpdate: (update: SessionNotification) => {
						sink.current?.(update);
					},
					onSubagentUpdate: (update: LocalSubagentUpdate) => {
						subagentBridge?.apply(update);
					},
					permissionBridge: deps.permissionBridge,
					...(fullSpec.sharedServer ? { sharedPool: defaultAcpSharedServerPool } : {}),
				};
				// Kind routing: codex engines drive the app-server protocol,
				// claude engines drive stream-json; everything else keeps
				// the ACP driver. A test-injected factory still wins.
				const driver: LocalSessionDriver =
					deps.createDriver?.(fullSpec, driverHooks) ??
					(kind === "codex"
						? new CodexDriver(fullSpec, driverHooks)
						: kind === "claude"
							? new ClaudeDriver(fullSpec, driverHooks)
							: new AcpDriver(fullSpec, driverHooks));
				driverRef.current = driver;
				live = {
					driver,
					bridge: pendingBridge,
					subagentBridge,
					setSink: next => {
						sink.current = next;
					},
				};
				pendingBridge = undefined;
				liveBySession.set(key, live);
			}
			if (options?.signal?.aborted) {
				stream.push({
					type: "error",
					reason: "aborted",
					error: { ...assistant, stopReason: "aborted", errorMessage: "aborted" },
				} as AssistantMessageEvent);
				stream.end();
				return;
			}
			if (!live.driver.sessionId) {
				const started = await live.driver.start({ signal: options?.signal });
				const kind = deps.resolveKind?.(engineId);
				if (started.sessionId && kind !== "codex" && kind !== "claude") {
					const specCwd = deps.resolveSpec(engineId)?.cwd ?? process.cwd();
					deps.savePersistedSession?.({ engineId, sessionId: started.sessionId, cwd: specCwd });
				}
			}
			if (options?.signal?.aborted) {
				stream.push({
					type: "error",
					reason: "aborted",
					error: { ...assistant, stopReason: "aborted", errorMessage: "aborted" },
				} as AssistantMessageEvent);
				stream.end();
				return;
			}
			stream.push({ type: "start", partial: assistant } as AssistantMessageEvent);
			const onAbort = (): void => {
				void live?.driver.cancel();
			};
			options?.signal?.addEventListener("abort", onAbort, { once: true });
			const turnDialect = resolveAcpDialect(engineId);
			const accounting: TurnAccounting = {
				assistant,
				stream,
				onToolResult: options?.cursorOnToolResult,
				toolCalls: new Map(),
				planCallId: `acp-plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
				planStarted: false,
				planSettled: false,
				onRemoteEvent: deps.onRemoteEvent,
				dialect: turnDialect,
				subagentBridge: live.subagentBridge,
			};
			const startedAt = performance.now();
			const baseEngine = baseEngineIdOf(engineId);
			const turnToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
			let engineTurns = activeLocalTurns.get(baseEngine);
			if (!engineTurns) {
				engineTurns = new Set<string>();
				activeLocalTurns.set(baseEngine, engineTurns);
			}
			engineTurns.add(turnToken);
			live.setSink?.(update => applyUpdate(assistant, stream, update, accounting, model));
			let turnAborted = false;
			try {
				const text = lastUserText(context);
				const images = lastUserImages(context);
				const result = await live.driver.prompt(text, {
					signal: options?.signal,
					...(systemPrompt ? { systemPrompt } : {}),
					...(images.length > 0 ? { images } : {}),
				});
				const finishedAt = performance.now();
				applyPromptOutcome(assistant, result, model);
				const measuredMs = Math.max(0, Math.round(finishedAt - startedAt));
				const durationMs =
					typeof result.durationMs === "number" && Number.isFinite(result.durationMs) && result.durationMs >= 0
						? Math.round(result.durationMs)
						: measuredMs;
				assistant.duration = durationMs;
				if (accounting.firstContentAt !== undefined) {
					assistant.ttft = Math.max(0, Math.min(durationMs, Math.round(accounting.firstContentAt - startedAt)));
				}
				const isTurnAborted = result.stopReason === "cancelled" || options?.signal?.aborted === true;
				if (isTurnAborted) turnAborted = true;
				// Settle open remote tools & plan BEFORE pushing `done`/`error` so
				// `Agent.#cursorToolResultBuffer` has every paired ToolResultMessage
				// buffered before `message_end` triggers history persistence.
				settleOpenRemoteToolCalls(accounting, isTurnAborted);
				if (isTurnAborted) {
					assistant.stopReason = "aborted";
					assistant.errorMessage = "aborted";
					stream.push({
						type: "error",
						reason: "aborted",
						error: assistant,
					} as AssistantMessageEvent);
				} else if (result.stopReason === "max_tokens") {
					assistant.stopReason = "length";
					stream.push({
						type: "done",
						reason: "length",
						message: assistant,
					} as AssistantMessageEvent);
				} else if (result.stopReason === "refusal") {
					assistant.stopReason = "error";
					assistant.errorMessage = "refusal";
					stream.push({
						type: "error",
						reason: "error",
						error: assistant,
					} as AssistantMessageEvent);
				} else {
					stream.push({
						type: "done",
						reason: "stop",
						message: assistant,
					} as AssistantMessageEvent);
				}
			} finally {
				engineTurns.delete(turnToken);
				if (engineTurns.size === 0 && activeLocalTurns.get(baseEngine) === engineTurns) {
					activeLocalTurns.delete(baseEngine);
				}
				settleOpenRemoteToolCalls(accounting, turnAborted || options?.signal?.aborted === true);
				live.setSink?.(undefined);
				options?.signal?.removeEventListener("abort", onAbort);
			}
		} catch (error) {
			if (pendingBridge) {
				await pendingBridge.close().catch(() => {});
				pendingBridge = undefined;
			}
			const isAborted = options?.signal?.aborted === true;
			const message = isAborted ? "aborted" : error instanceof Error ? error.message : String(error);
			stream.push({
				type: "error",
				reason: isAborted ? "aborted" : "error",
				error: { ...assistant, stopReason: isAborted ? "aborted" : "error", errorMessage: message },
			} as AssistantMessageEvent);
			if (live) {
				await live.driver.dispose().catch(() => {});
				await live.bridge?.close().catch(() => {});
				liveBySession.delete(key);
			}
		} finally {
			stream.end();
		}
	})();
	return stream;
}

interface TrackedRemoteToolCall {
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
	intent?: string;
	ended: boolean;
	lastText: string;
	lastDetails?: Record<string, unknown>;
	callBlock?: AiToolCall & { [kCursorExecResolved]?: true; intent?: string };
	contentIndex?: number;
}

interface TurnAccounting {
	/** `performance.now()` when the first content-bearing update arrived. */
	firstContentAt?: number;
	assistant?: AssistantMessage;
	stream?: ReturnType<typeof createAssistantMessageEventStream>;
	onToolResult?: SimpleStreamOptions["cursorOnToolResult"];
	toolCalls?: Map<string, TrackedRemoteToolCall>;
	planCallId?: string;
	planCallBlock?: AiToolCall & { [kCursorExecResolved]?: true; intent?: string };
	planContentIndex?: number;
	planStarted?: boolean;
	planSettled?: boolean;
	lastPlanText?: string;
	lastPlanDetails?: Record<string, unknown>;
	onRemoteEvent?: (event: RemoteLocalAgentEvent) => void;
	dialect?: AcpDialect;
	subagentBridge?: ExternalSubagentBridge;
}

function formatRemoteToolName(kind: string | null | undefined, title: string | null | undefined): string {
	switch (kind) {
		case "read":
			return "read";
		case "edit":
			return "edit";
		case "execute":
			return "bash";
		case "search":
			return "grep";
		case "fetch":
			return "web_fetch";
		default: {
			const trimmed = title?.trim();
			if (!trimmed) return "acp_tool";
			return trimmed.length > 48 ? `${trimmed.slice(0, 48)}…` : trimmed;
		}
	}
}

function buildRemoteToolArgs(update: ToolCall | ToolCallUpdate): Record<string, unknown> {
	const args: Record<string, unknown> = {};
	if (update.rawInput && typeof update.rawInput === "object" && !Array.isArray(update.rawInput)) {
		Object.assign(args, update.rawInput as Record<string, unknown>);
	} else if (typeof update.rawInput === "string" && update.rawInput.trim()) {
		args.input = update.rawInput;
	}
	if (Array.isArray(update.locations) && update.locations.length > 0 && args.path === undefined) {
		const firstPath = update.locations[0]?.path;
		if (firstPath) args.path = firstPath;
	}
	if (typeof update.title === "string" && update.title.trim() && args.title === undefined) {
		args.title = update.title.trim();
	}
	return args;
}

function formatToolCallContent(items: readonly ToolCallContent[] | null | undefined): string {
	if (!Array.isArray(items) || items.length === 0) return "";
	const parts: string[] = [];
	for (const item of items) {
		if (!item || typeof item !== "object") continue;
		if (item.type === "content" && item.content?.type === "text" && typeof item.content.text === "string") {
			if (item.content.text) parts.push(item.content.text);
		} else if (item.type === "diff" && typeof item.path === "string") {
			parts.push(`diff: ${item.path}`);
		} else if (item.type === "terminal" && typeof item.terminalId === "string") {
			parts.push(`terminal: ${item.terminalId}`);
		}
	}
	return parts.join("\n");
}

function formatRemoteToolResult(update: ToolCall | ToolCallUpdate): {
	text: string;
	details?: Record<string, unknown>;
} {
	const contentText = formatToolCallContent(update.content);
	const rawOutput = update.rawOutput;
	let rawText = "";
	let details: Record<string, unknown> | undefined;
	if (typeof rawOutput === "string") {
		rawText = rawOutput;
	} else if (rawOutput && typeof rawOutput === "object" && !Array.isArray(rawOutput)) {
		const rec = rawOutput as Record<string, unknown>;
		const stdout = typeof rec.stdout === "string" ? rec.stdout : "";
		const stderr = typeof rec.stderr === "string" ? rec.stderr : "";
		const exitCode =
			typeof rec.exitCode === "number"
				? rec.exitCode
				: typeof rec.exit_code === "number"
					? rec.exit_code
					: undefined;
		const combined = [stdout, stderr].filter(Boolean).join("\n");
		rawText = combined || (typeof rec.output_for_prompt === "string" ? rec.output_for_prompt : "");
		if (exitCode !== undefined || stdout || stderr) {
			details = {
				...(exitCode !== undefined ? { exitCode } : {}),
				...(stdout ? { stdout } : {}),
				...(stderr ? { stderr } : {}),
			};
		}
	}
	const text = contentText || rawText;
	const diffItems: Array<{ path: string; diff: string }> = [];
	if (Array.isArray(update.content)) {
		for (const item of update.content) {
			if (!item || typeof item !== "object" || item.type !== "diff" || typeof item.path !== "string") continue;
			const oldText = typeof item.oldText === "string" ? item.oldText : "";
			const newText = typeof item.newText === "string" ? item.newText : "";
			if (!oldText && !newText) continue;
			const computed = generateDiffString(oldText, newText, undefined, { path: item.path });
			if (computed.diff) diffItems.push({ path: item.path, diff: computed.diff });
		}
	}
	if (diffItems.length > 0) {
		details = {
			...(details ?? {}),
			path: diffItems[0].path,
			diff: diffItems.map(entry => entry.diff).join("\n"),
			...(diffItems.length > 1 ? { perFileResults: diffItems } : {}),
		};
	}
	return { text, ...(details ? { details } : {}) };
}

function emitPersistedToolResult(
	accounting: TurnAccounting,
	toolCallId: string,
	toolName: string,
	text: string,
	details: Record<string, unknown> | undefined,
	isError: boolean,
): void {
	if (!accounting.onToolResult) return;
	const message: ToolResultMessage = {
		role: "toolResult",
		toolCallId,
		toolName,
		content: text ? [{ type: "text", text }] : [],
		...(details ? { details } : {}),
		isError,
		timestamp: Date.now(),
	};
	void accounting.onToolResult(message);
}

function forwardRemoteToolUpdate(raw: ToolCall | ToolCallUpdate, accounting: TurnAccounting): void {
	const emit = accounting.onRemoteEvent;
	const map = accounting.toolCalls;
	if ((!emit && !accounting.onToolResult) || !map) return;
	const normalized = accounting.dialect?.normalizeToolUpdate ? accounting.dialect.normalizeToolUpdate(raw) : raw;
	const toolCallId = typeof normalized.toolCallId === "string" ? normalized.toolCallId.trim() : "";
	if (!toolCallId) return;

	let tracked = map.get(toolCallId);
	if (!tracked) {
		const toolName = formatRemoteToolName(normalized.kind, normalized.title);
		const args = buildRemoteToolArgs(normalized);
		const intent =
			typeof normalized.title === "string" && normalized.title.trim() ? normalized.title.trim() : undefined;
		tracked = { toolCallId, toolName, args, ...(intent ? { intent } : {}), ended: false, lastText: "" };
		if (accounting.assistant && accounting.onToolResult) {
			const callBlock: AiToolCall & { [kCursorExecResolved]?: true; intent?: string } = {
				type: "toolCall",
				id: toolCallId,
				name: toolName,
				arguments: args,
				...(intent ? { intent } : {}),
				[kCursorExecResolved]: true,
			};
			accounting.assistant.content.push(callBlock);
			const contentIndex = accounting.assistant.content.length - 1;
			tracked.callBlock = callBlock;
			tracked.contentIndex = contentIndex;
			// Emit toolcall_start so LeakedThinkingProjector preserves this block in done.message.content.
			accounting.stream?.push({
				type: "toolcall_start",
				contentIndex,
				partial: accounting.assistant,
			} as AssistantMessageEvent);
		}
		map.set(toolCallId, tracked);
		emit?.({
			type: "tool_execution_start",
			toolCallId,
			toolName,
			args,
			...(intent ? { intent } : {}),
		});
	} else if (normalized.rawInput !== undefined) {
		Object.assign(tracked.args, buildRemoteToolArgs(normalized));
	}

	const { text, details } = formatRemoteToolResult(normalized);
	if (text) tracked.lastText = text;
	if (details) tracked.lastDetails = details;

	const status = normalized.status;
	if (status === "completed" || status === "failed") {
		if (tracked.ended) return;
		tracked.ended = true;
		emit?.({
			type: "tool_execution_end",
			toolCallId,
			toolName: tracked.toolName,
			result: {
				content: tracked.lastText ? [{ type: "text", text: tracked.lastText }] : [],
				...(tracked.lastDetails ? { details: tracked.lastDetails } : {}),
			},
			isError: status === "failed",
		});
		if (tracked.callBlock) {
			if (tracked.contentIndex !== undefined && accounting.assistant) {
				accounting.stream?.push({
					type: "toolcall_end",
					contentIndex: tracked.contentIndex,
					toolCall: tracked.callBlock,
					partial: accounting.assistant,
				} as AssistantMessageEvent);
			}
			emitPersistedToolResult(
				accounting,
				toolCallId,
				tracked.toolName,
				tracked.lastText,
				tracked.lastDetails,
				status === "failed",
			);
		}
	} else if (text || details) {
		emit?.({
			type: "tool_execution_update",
			toolCallId,
			toolName: tracked.toolName,
			args: tracked.args,
			partialResult: {
				content: tracked.lastText ? [{ type: "text", text: tracked.lastText }] : [],
				...(tracked.lastDetails ? { details: tracked.lastDetails } : {}),
			},
		});
	}
}

function forwardRemotePlan(entries: readonly PlanEntry[], accounting: TurnAccounting): void {
	const emit = accounting.onRemoteEvent;
	const planCallId = accounting.planCallId;
	if ((!emit && !accounting.onToolResult) || !planCallId || !Array.isArray(entries) || entries.length === 0) return;
	const tasks = entries.map((entry, idx) => ({
		id: `plan-${idx + 1}`,
		content: entry.content,
		status: entry.status,
		...(entry.priority ? { priority: entry.priority } : {}),
	}));
	const details: Record<string, unknown> = {
		phases: [{ id: "acp-plan", name: "Plan", tasks }],
	};
	const text = entries
		.map(entry => {
			const mark = entry.status === "completed" ? "[x]" : entry.status === "in_progress" ? "[-]" : "[ ]";
			return `${mark} ${entry.content}`;
		})
		.join("\n");
	accounting.lastPlanText = text;
	accounting.lastPlanDetails = details;
	if (!accounting.planStarted) {
		accounting.planStarted = true;
		if (accounting.assistant && accounting.onToolResult) {
			const callBlock: AiToolCall & { [kCursorExecResolved]?: true; intent?: string } = {
				type: "toolCall",
				id: planCallId,
				name: "todo_write",
				arguments: { ops: [] },
				intent: "Plan",
				[kCursorExecResolved]: true,
			};
			accounting.assistant.content.push(callBlock);
			const contentIndex = accounting.assistant.content.length - 1;
			accounting.planCallBlock = callBlock;
			accounting.planContentIndex = contentIndex;
			accounting.stream?.push({
				type: "toolcall_start",
				contentIndex,
				partial: accounting.assistant,
			} as AssistantMessageEvent);
		}
		emit?.({
			type: "tool_execution_start",
			toolCallId: planCallId,
			toolName: "todo_write",
			args: { ops: [] },
			intent: "Plan",
		});
	}
	emit?.({
		type: "tool_execution_update",
		toolCallId: planCallId,
		toolName: "todo_write",
		args: { ops: [] },
		partialResult: {
			content: [{ type: "text", text }],
			details,
		},
	});
}

function settleOpenRemoteToolCalls(accounting: TurnAccounting, isAborted: boolean): void {
	accounting.subagentBridge?.settleActive(isAborted ? "aborted" : "completed");
	const emit = accounting.onRemoteEvent;
	if (!emit && !accounting.onToolResult) return;
	if (accounting.toolCalls) {
		for (const tracked of accounting.toolCalls.values()) {
			if (tracked.ended) continue;
			tracked.ended = true;
			emit?.({
				type: "tool_execution_end",
				toolCallId: tracked.toolCallId,
				toolName: tracked.toolName,
				result: {
					content: tracked.lastText ? [{ type: "text", text: tracked.lastText }] : [],
					...(tracked.lastDetails ? { details: tracked.lastDetails } : {}),
				},
				isError: isAborted,
			});
			if (tracked.callBlock) {
				if (tracked.contentIndex !== undefined && accounting.assistant) {
					accounting.stream?.push({
						type: "toolcall_end",
						contentIndex: tracked.contentIndex,
						toolCall: tracked.callBlock,
						partial: accounting.assistant,
					} as AssistantMessageEvent);
				}
				emitPersistedToolResult(
					accounting,
					tracked.toolCallId,
					tracked.toolName,
					tracked.lastText,
					tracked.lastDetails,
					isAborted,
				);
			}
		}
	}
	if (accounting.planStarted && !accounting.planSettled && accounting.planCallId) {
		accounting.planSettled = true;
		emit?.({
			type: "tool_execution_end",
			toolCallId: accounting.planCallId,
			toolName: "todo_write",
			result: {
				content: accounting.lastPlanText ? [{ type: "text", text: accounting.lastPlanText }] : [],
				...(accounting.lastPlanDetails ? { details: accounting.lastPlanDetails } : {}),
			},
			isError: isAborted,
		});
		if (accounting.assistant && accounting.onToolResult) {
			if (accounting.planCallBlock && accounting.planContentIndex !== undefined) {
				accounting.stream?.push({
					type: "toolcall_end",
					contentIndex: accounting.planContentIndex,
					toolCall: accounting.planCallBlock,
					partial: accounting.assistant,
				} as AssistantMessageEvent);
			}
			emitPersistedToolResult(
				accounting,
				accounting.planCallId,
				"todo_write",
				accounting.lastPlanText ?? "",
				accounting.lastPlanDetails,
				isAborted,
			);
		}
	}
}

/** Fold one ACP sessionUpdate into the assistant message + stream events. */
function applyUpdate(
	assistant: AssistantMessage,
	stream: ReturnType<typeof createAssistantMessageEventStream>,
	update: SessionNotification,
	accounting: TurnAccounting = {},
	model?: Model<string>,
): void {
	const value = update.update as
		| {
				sessionUpdate?: string;
				content?: { text?: string };
				entries?: PlanEntry[];
				size?: unknown;
				used?: unknown;
				cost?: unknown;
		  }
		| undefined;
	const kind = value?.sessionUpdate;
	if (accounting.subagentBridge && update.update) {
		const extracted = extractAcpSubagentUpdates(accounting.dialect, update.update);
		if (extracted.length > 0) {
			for (const item of extracted) accounting.subagentBridge.apply(item);
			if (kind === "subagent_spawned" || kind === "subagent_progress" || kind === "subagent_finished") {
				if (accounting.firstContentAt === undefined) accounting.firstContentAt = performance.now();
				return;
			}
		}
	}
	if (kind === "usage_update") {
		applyUsageUpdate(assistant, value ?? {}, model);
		return;
	}
	if (kind === "tool_call" || kind === "tool_call_update") {
		if (accounting.firstContentAt === undefined) accounting.firstContentAt = performance.now();
		forwardRemoteToolUpdate(value as unknown as ToolCall | ToolCallUpdate, accounting);
		return;
	}
	if (kind === "plan" && Array.isArray(value?.entries)) {
		if (accounting.firstContentAt === undefined) accounting.firstContentAt = performance.now();
		forwardRemotePlan(value.entries, accounting);
		return;
	}
	if (kind === "session_info_update") {
		const notice = accounting.dialect?.parseSessionInfoUpdate?.(update.update);
		if (notice) {
			accounting.onRemoteEvent?.({ type: "session_status_notice", notice });
		}
		return;
	}
	if (kind === "agent_message_chunk" && typeof value?.content?.text === "string") {
		const delta = value.content.text;
		if (delta.length > 0 && accounting.firstContentAt === undefined) {
			accounting.firstContentAt = performance.now();
		}
		let block = assistant.content[assistant.content.length - 1];
		if (block?.type !== "text") {
			block = { type: "text", text: "" };
			assistant.content.push(block);
			stream.push({
				type: "text_start",
				contentIndex: assistant.content.length - 1,
				partial: assistant,
			} as AssistantMessageEvent);
		}
		(block as { text: string }).text += delta;
		stream.push({
			type: "text_delta",
			contentIndex: assistant.content.length - 1,
			delta,
			partial: assistant,
		} as AssistantMessageEvent);
	}
	if (kind === "agent_thought_chunk" && typeof value?.content?.text === "string") {
		const delta = value.content.text;
		if (delta.length > 0 && accounting.firstContentAt === undefined) {
			accounting.firstContentAt = performance.now();
		}
		let block = assistant.content[assistant.content.length - 1];
		if (block?.type !== "thinking") {
			block = { type: "thinking", thinking: "" };
			assistant.content.push(block);
			stream.push({
				type: "thinking_start",
				contentIndex: assistant.content.length - 1,
				partial: assistant,
			} as AssistantMessageEvent);
		}
		(block as { thinking: string }).thinking += delta;
		stream.push({
			type: "thinking_delta",
			contentIndex: assistant.content.length - 1,
			delta,
			partial: assistant,
		} as AssistantMessageEvent);
	}
}

/** Fold one ACP `usage_update` notification into the turn's accounting. */
function applyUsageUpdate(
	assistant: AssistantMessage,
	value: { size?: unknown; used?: unknown; cost?: unknown },
	model?: Model<string>,
): void {
	const update = parseUsageUpdate(value);
	if (!update) return;
	// Occupied context tokens are authoritative for the context anchor
	// (`calculatePromptTokens` prefers `usage.contextTokens`).
	if (update.used !== undefined) assistant.usage.contextTokens = Math.round(update.used);
	if (update.size !== undefined) {
		assistant.contextWindow = update.size;
		if (model && model.provider === LOCAL_PROVIDER_ID && model.api === LOCAL_ACP_API) {
			model.contextWindow = update.size;
		}
	}
	if (update.costUsd !== undefined) assistant.usage.cost.total = update.costUsd;
}

/** Apply the driver's terminal prompt outcome (engine-reported usage). */
function applyPromptOutcome(assistant: AssistantMessage, outcome: LocalPromptOutcome, model?: Model<string>): void {
	const usage = outcome.usage;
	if (!usage) return;
	assistant.usage.input = usage.input;
	assistant.usage.output = usage.output;
	assistant.usage.cacheRead = usage.cacheRead;
	assistant.usage.cacheWrite = usage.cacheWrite;
	assistant.usage.totalTokens = usage.totalTokens;
	if (usage.reasoningTokens !== undefined) assistant.usage.reasoningTokens = usage.reasoningTokens;
	if (usage.costUsd !== undefined) assistant.usage.cost.total = usage.costUsd;
	if (usage.contextWindow !== undefined && usage.contextWindow > 0) {
		assistant.contextWindow = usage.contextWindow;
		if (model && model.provider === LOCAL_PROVIDER_ID && model.api === LOCAL_ACP_API) {
			model.contextWindow = usage.contextWindow;
		}
	}
}

function liveDriversForSession(sessionId: string): LiveDriver[] {
	const out: LiveDriver[] = [];
	const prefix = `${sessionId}:`;
	for (const [key, live] of liveBySession) {
		if (key === sessionId || key.startsWith(prefix)) out.push(live);
	}
	return out;
}

/** Push a changed model (or reset to the session's initial CLI default when
 *  `modelId` is undefined) to an already-running local session driver. */
export async function updateLocalSessionModel(sessionId: string, modelId: string | undefined): Promise<boolean> {
	let applied = false;
	for (const live of liveDriversForSession(sessionId)) {
		if (typeof live.driver.setModel !== "function") continue;
		const targetModel = modelId?.trim() || live.driver.initialModelId?.trim();
		if (!targetModel) continue;
		try {
			if (await live.driver.setModel(targetModel)) applied = true;
		} catch {
			// Best-effort live update
		}
	}
	return applied;
}

/** Push a changed mode to an already-running local session driver. */
export async function updateLocalSessionMode(sessionId: string, modeId: string): Promise<boolean> {
	let applied = false;
	for (const live of liveDriversForSession(sessionId)) {
		if (typeof live.driver.setMode !== "function") continue;
		try {
			if (await live.driver.setMode(modeId)) applied = true;
		} catch {
			// Best-effort live update
		}
	}
	return applied;
}

/** Push a changed effort to an already-running local session driver. The
 *  driver's session config option is the live truth; a driver that has not
 *  started yet picks the fresh effort when its first prompt runs. */
export async function updateLocalSessionEffort(sessionId: string, effort: string | undefined): Promise<boolean> {
	let applied = false;
	for (const live of liveDriversForSession(sessionId)) {
		if (typeof live.driver.setEffort !== "function") continue;
		try {
			if (await live.driver.setEffort(effort)) applied = true;
		} catch {
			// Best-effort live update: the stored identity is authoritative.
		}
	}
	return applied;
}

/** Push a changed MusePi approval mode to an already-running local session driver. */
export async function updateLocalSessionPermissionMode(sessionId: string, mode: unknown): Promise<boolean> {
	const normalized = normalizeApprovalMode(mode);
	let applied = false;
	for (const live of liveDriversForSession(sessionId)) {
		if (typeof live.driver.setPermissionMode !== "function") continue;
		try {
			if (await live.driver.setPermissionMode(normalized)) applied = true;
		} catch {
			// Best-effort live update: host permission bridge remains fail-closed.
		}
	}
	return applied;
}

/** Read the strictest fail-closed permission guard across live drivers for a session. */
export function getLocalSessionPermissionGuardMode(sessionId: string): NormalizedApprovalMode | null | undefined {
	let combined: NormalizedApprovalMode | undefined;
	for (const live of liveDriversForSession(sessionId)) {
		const guard = live.driver.permissionGuardMode;
		if (guard === undefined) continue;
		if (guard === null) return null;
		combined = combined === undefined ? guard : clampApprovalModeForDriver(combined, guard);
	}
	return combined;
}

/** Read live ACP driver state for a session snapshot (`session.getEngine` / `session.snapshot`). */
export function getLocalSessionState(sessionId: string): LiveLocalSessionState | null {
	const live = liveDriversForSession(sessionId)[0];
	if (!live) return null;
	const driver = live.driver;
	return {
		connected: Boolean(driver.sessionId),
		...(driver.currentModelId ? { currentModelId: driver.currentModelId } : {}),
		...(driver.currentModeId ? { currentModeId: driver.currentModeId } : {}),
		...(driver.availableModels && driver.availableModels.length > 0
			? { availableModels: [...driver.availableModels] }
			: {}),
		...(driver.availableModes && driver.availableModes.length > 0
			? { availableModes: [...driver.availableModes] }
			: {}),
		...(driver.effortLevels && driver.effortLevels.length > 0 ? { effortLevels: [...driver.effortLevels] } : {}),
		...(driver.supportsSteering !== undefined ? { supportsSteering: driver.supportsSteering } : {}),
		...(driver.supportsImagePrompts !== undefined ? { supportsImagePrompts: driver.supportsImagePrompts } : {}),
	};
}

/** Inject a live steering message into a running local session driver if it
 *  supports `_session/steering`. Returns `promptRequired` when unsupported or
 *  no active turn can be steered, `unavailable` when no live driver exists. */
export async function steerLocalSession(
	sessionId: string,
	text: string,
	options?: { images?: readonly AcpPromptImage[] },
): Promise<AcpSteerResult> {
	const live = liveDriversForSession(sessionId)[0];
	if (!live) return { outcome: "unavailable" };
	if (typeof live.driver.steer !== "function") return { outcome: "promptRequired" };
	return live.driver.steer(text, options);
}

/** Dispose every live driver (session teardown hook). */
export async function disposeLocalDrivers(): Promise<void> {
	const lives = [...liveBySession.values()];
	liveBySession.clear();
	depsBySession.clear();
	fallbackDeps = undefined;
	for (const live of lives) {
		await live.driver.dispose().catch(() => {});
		await live.bridge?.close().catch(() => {});
	}
}

/** Dispose one session's live drivers and drop its wiring. Called when the
 *  daemon closes a live session or switches its runtime so a fresh driver
 *  starts cleanly without reusing a disposed one. */
export async function disposeLocalDriversForSession(sessionId: string): Promise<void> {
	const removed = depsBySession.get(sessionId);
	depsBySession.delete(sessionId);
	if (fallbackDeps && (removed ? fallbackDeps === removed : depsSessionId(fallbackDeps) === sessionId)) {
		fallbackDeps = undefined;
	}
	const prefix = `${sessionId}:`;
	const doomed: Array<[string, LiveDriver]> = [];
	for (const [key, live] of liveBySession) {
		if (key === sessionId || key.startsWith(prefix)) doomed.push([key, live]);
	}
	for (const [key] of doomed) liveBySession.delete(key);
	for (const [, live] of doomed) {
		await live.driver.dispose().catch(() => {});
		await live.bridge?.close().catch(() => {});
	}
}

/** Drain pooled shared ACP servers matching an engine/account scope (new sessions spawn fresh). */
export function retireSharedAcpServers(match: SharedAcpRetireMatch): void {
	defaultAcpSharedServerPool.retire(match);
}

/** Stop all pooled shared ACP server processes (daemon shutdown / cleanup). */
export async function disposeSharedAcpServers(): Promise<void> {
	await defaultAcpSharedServerPool.closeAll();
}
