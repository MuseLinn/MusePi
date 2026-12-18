/**
 * Local ACP agents as a pseudo-provider (dsbot `LlmAdapter` parity).
 *
 * A bot bound to a local agent carries `engine: "local:<engineId>"`. At
 * session creation the daemon synthesizes one Model per bound engine
 * (provider `local`, api `local-acp`, id `<engineId>`) and registers the
 * custom-API stream for it; the ordinary agent loop then talks to the
 * local CLI through the standard stream surface — session, transcript,
 * approvals (via the session ClientBridge) and tools (via the MCP bridge)
 * all stay on the normal pipeline. Unbound bots never see this provider.
 *
 * Binding is refused at write time (bot.upsert) when the engine does not
 * exist or is not detected — a bound bot whose CLI vanished fails loudly
 * at session entry instead of silently continuing on a built-in model.
 */
import {
	type AssistantMessage,
	type AssistantMessageEvent,
	createAssistantMessageEventStream,
	type GenerateContext,
	type Model,
	registerCustomApi,
	type SimpleStreamOptions,
} from "@musepi/pi-ai";
import type { SessionNotification } from "@musepi/pi-utils/acp";
import type { ClientBridge } from "../session/client-bridge";
import type { ToolSession } from "../tools";
import { type AcpAgentSpec, AcpDriver, AcpDriverError } from "./acp-driver";
import { ClaudeDriver } from "./claude-driver";
import { CodexDriver } from "./codex-driver";
import { findExecutable } from "./detect";
import { LOCAL_ACP_API, LOCAL_ENGINE_PREFIX, LOCAL_PROVIDER_ID } from "./identity";
import { bridgeToolSpecs, type McpBridgeHandle, startMcpBridge } from "./mcp-bridge";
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

/** Everything the stream needs to drive one bound engine for one session. */
export interface LocalDriverDeps {
	/** Resolve an engine id to its spawn spec (registry or custom entry). */
	resolveSpec(engineId: string): AcpAgentSpec | undefined;
	/** Engine kind for `engineId` (`acp` | `codex`); routes the driver
	 *  factory. Absent = acp (the phase-two default). */
	resolveKind?(engineId: string): string | undefined;
	/** The session whose tools/approvals bridge through. */
	session: ToolSession;
	/** Session id used to route the custom-API stream back to this deps
	 *  entry. Matches `SimpleStreamOptions.sessionId` (AgentSession sets it
	 *  to the manager's session id); absent falls back to `session`. */
	sessionId?: string;
	/** Session ClientBridge for permission requests (approval pipeline). */
	permissionBridge?: ClientBridge;
	/** MCP bridge factory override (tests). */
	startBridge?: typeof startMcpBridge;
	/** Driver factory override (tests). */
	createDriver?: (
		spec: AcpAgentSpec,
		hooks: { onUpdate(u: SessionNotification): void; permissionBridge?: ClientBridge },
	) => AcpDriver;
}

/** Structural driver surface both kinds implement (see acp-driver/codex-driver). */
export interface LocalSessionDriver {
	readonly sessionId: string | undefined;
	start(): Promise<{ sessionId: string }>;
	prompt(text: string): Promise<LocalPromptOutcome>;
	cancel(): Promise<void>;
	dispose(): Promise<void>;
	/** ACP engines let a started session change its thinking effort live. */
	setEffort?(effort: string | undefined): Promise<boolean>;
}

interface LiveDriver {
	driver: LocalSessionDriver;
	bridge?: McpBridgeHandle;
	/** Bind the current turn's stream sink; the driver is reused across turns
	 *  but its `onUpdate` hook was created once, so a second prompt must route
	 *  its updates to the new assistant stream instead of the settled first one. */
	setSink?: (sink: ((update: SessionNotification) => void) | undefined) => void;
}

const liveBySession = new Map<string, LiveDriver>();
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
 * Register the `local-acp` custom API stream for one bot session. The
 * registry is process-global, so the entry is keyed by session id and the
 * dispatcher resolves the calling session from `options.sessionId`; the
 * driver process itself starts lazily on the first prompt and is reused for
 * that session's life.
 */
export function registerLocalAcpDriver(deps: LocalDriverDeps, sourceId = "local-acp"): void {
	const sessionId = depsSessionId(deps);
	if (sessionId) depsBySession.set(sessionId, deps);
	fallbackDeps = deps;
	ensureLocalAcpApiRegistered(sourceId);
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
		try {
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
				let bridge: McpBridgeHandle | undefined;
				// The MCP bridge serves ACP agents only. Codex and Claude run
				// their own tools (see their drivers' tool strategies);
				// offering them the bridge would imply a tool surface they
				// cannot call back into.
				if (kind !== "codex" && kind !== "claude") {
					const registryTools = [...(deps.session.toolRegistry?.values() ?? [])].filter(
						tool => deps.session.isToolActive?.(tool.name) !== false,
					);
					const toolSpecs = bridgeToolSpecs(registryTools);
					if (toolSpecs.length > 0) {
						const startBridge = deps.startBridge ?? startMcpBridge;
						bridge = await startBridge({ session: deps.session, tools: toolSpecs });
					}
				}
				const fullSpec = {
					...spec,
					command: executable,
					...(bridge ? { mcpServers: [{ name: bridge.name, url: bridge.url }] } : {}),
				};
				const sink: { current?: (update: SessionNotification) => void } = {};
				const driverHooks = {
					onUpdate: (update: SessionNotification) => {
						sink.current?.(update);
					},
					permissionBridge: deps.permissionBridge,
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
				live = {
					driver,
					bridge,
					setSink: next => {
						sink.current = next;
					},
				};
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
			if (!live.driver.sessionId) await live.driver.start();
			stream.push({ type: "start", partial: assistant } as AssistantMessageEvent);
			const onAbort = (): void => {
				void live?.driver.cancel();
			};
			options?.signal?.addEventListener("abort", onAbort, { once: true });
			const accounting: { firstContentAt?: number } = {};
			const startedAt = performance.now();
			live.setSink?.(update => applyUpdate(assistant, stream, update, accounting, model));
			try {
				const text = lastUserText(context);
				const result = await live.driver.prompt(text);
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
				stream.push({
					type: "done",
					reason: result.stopReason === "cancelled" ? "error" : "stop",
					message: assistant,
				} as AssistantMessageEvent);
			} finally {
				live.setSink?.(undefined);
				options?.signal?.removeEventListener("abort", onAbort);
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			stream.push({
				type: "error",
				reason: "error",
				error: { ...assistant, stopReason: "error", errorMessage: message },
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

interface TurnAccounting {
	/** `performance.now()` when the first content-bearing update arrived. */
	firstContentAt?: number;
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
				size?: unknown;
				used?: unknown;
				cost?: unknown;
		  }
		| undefined;
	const kind = value?.sessionUpdate;
	if (kind === "usage_update") {
		applyUsageUpdate(assistant, value ?? {}, model);
		return;
	}
	if (kind === "tool_call" || kind === "tool_call_update") {
		if (accounting.firstContentAt === undefined) accounting.firstContentAt = performance.now();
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

/** Push a changed bot effort to an already-running local session driver. The
 *  driver's session config option is the live truth; a driver that has not
 *  started yet picks the identity's fresh effort when its first prompt runs. */
export async function updateLocalSessionEffort(sessionId: string, effort: string | undefined): Promise<boolean> {
	let applied = false;
	for (const [key, live] of liveBySession) {
		if (key !== sessionId && !key.startsWith(`${sessionId}:`)) continue;
		if (typeof live.driver.setEffort !== "function") continue;
		try {
			if (await live.driver.setEffort(effort)) applied = true;
		} catch {
			// Best-effort live update: the stored identity is authoritative.
		}
	}
	return applied;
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
 *  daemon closes a live session so a resumed session with the same id
 *  starts a fresh driver instead of reusing a disposed one. */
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
