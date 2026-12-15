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
import { bridgeToolSpecs, type McpBridgeHandle, startMcpBridge } from "./mcp-bridge";

export const LOCAL_PROVIDER_ID = "local";
export const LOCAL_ACP_API = "local-acp";

/** Binding route prefix: `engine: "local:<engineId>"`. */
export const LOCAL_ENGINE_PREFIX = "local:";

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
	prompt(text: string): Promise<{ stopReason: string }>;
	cancel(): Promise<void>;
	dispose(): Promise<void>;
}

interface LiveDriver {
	driver: LocalSessionDriver;
	bridge?: McpBridgeHandle;
}

const liveBySession = new Map<string, LiveDriver>();

function sessionKey(session: ToolSession, model: Model<string>): string {
	return session.getSessionId?.() ?? `${model.provider}/${model.id}`;
}

function lastUserText(context: GenerateContext): string {
	for (let i = context.messages.length - 1; i >= 0; i--) {
		const message = context.messages[i]!;
		if (message.role !== "user") continue;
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

/**
 * Register the `local-acp` custom API stream bound to one bot session's
 * deps. One registration per process (the registry is keyed by api id);
 * the per-session routing happens inside the stream via the deps captured
 * here, so callers register once per session by re-registering with that
 * session's deps before its first turn. The driver process itself is
 * started lazily on the first prompt and reused for the session's life.
 */
export function registerLocalAcpDriver(deps: LocalDriverDeps, sourceId = "local-acp"): void {
	registerCustomApi(
		LOCAL_ACP_API,
		(model, context, options) => streamLocalAcp(model, context, options, deps),
		sourceId,
	);
}

function streamLocalAcp(
	model: Model<string>,
	context: GenerateContext,
	options: SimpleStreamOptions | undefined,
	deps: LocalDriverDeps,
): ReturnType<typeof createAssistantMessageEventStream> {
	const stream = createAssistantMessageEventStream();
	const assistant = baseAssistant(model);
	const engineId = model.id;
	const key = sessionKey(deps.session, model);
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
				const driverHooks = {
					onUpdate: (update: SessionNotification) => {
						applyUpdate(assistant, stream, update);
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
				live = { driver, bridge };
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
			try {
				const text = lastUserText(context);
				const result = await live.driver.prompt(text);
				stream.push({
					type: "done",
					reason: result.stopReason === "cancelled" ? "error" : "stop",
					message: assistant,
				} as AssistantMessageEvent);
			} finally {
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

/** Fold one ACP sessionUpdate into the assistant message + stream events. */
function applyUpdate(
	assistant: AssistantMessage,
	stream: ReturnType<typeof createAssistantMessageEventStream>,
	update: SessionNotification,
): void {
	const value = update.update as { sessionUpdate?: string; content?: { text?: string } } | undefined;
	const kind = value?.sessionUpdate;
	if (kind === "agent_message_chunk" && typeof value?.content?.text === "string") {
		const delta = value.content.text;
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

/** Dispose every live driver (session teardown hook). */
export async function disposeLocalDrivers(): Promise<void> {
	const lives = [...liveBySession.values()];
	liveBySession.clear();
	for (const live of lives) {
		await live.driver.dispose().catch(() => {});
		await live.bridge?.close().catch(() => {});
	}
}
