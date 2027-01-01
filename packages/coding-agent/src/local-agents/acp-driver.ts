/**
 * ACP driver: a stdio subprocess spoken to in the Agent Client Protocol
 * (phase two — acp kind only; codex/claude drivers are phase three).
 *
 * This is the client half of the pipe MusePi already ships as a server
 * (`modes/acp`, `@musepi/pi-utils/acp`): `ClientSideConnection` drives the
 * remote agent, session updates stream back through the `Client` callbacks,
 * and permission requests land in the host's normal approval pipeline via
 * the session's `ClientBridge` (`session/client-bridge.ts`) — the same
 * bridge the ACP server mode builds, here pointed the other way.
 *
 * Tool calls by the remote agent go through the MCP bridge
 * (`mcp-bridge.ts`): the agent is offered this bot's team tools as MCP
 * servers at `session/new`, and executes them by calling back over MCP.
 *
 * Process discipline reuses the connector spawn plan (`planSpawn`): bare
 * names resolve through PATH/PATHEXT, `.cmd`/`.bat` shims go through
 * cmd.exe, env is the inherited environment plus the entry's whitelist —
 * never a shell line. A crashed or hung agent surfaces as a thrown
 * {@link AcpDriverError}; callers turn it into a visible unavailable
 * message, never a silent fallback to a built-in model.
 */
import { logger } from "@musepi/pi-utils";
import {
	type Client,
	ClientSideConnection,
	type ContentBlock,
	type CreateElicitationRequest,
	type CreateElicitationResponse,
	flattenSessionConfigSelectOptions,
	type InitializeResponse,
	type McpServer,
	ndJsonStream,
	type SessionConfigOption,
	type SessionModeState,
	type SessionNotification,
	type Stream,
} from "@musepi/pi-utils/acp";
import { planSpawn } from "../connectors/cli";
import type { ClientBridge } from "../session/client-bridge";
import { classifyAcpError, resolveAcpDialect } from "./acp-dialect";
import type { AcpSharedServerPool, SharedAcpLease } from "./acp-shared-server";
import { findExecutable } from "./detect";
import {
	classifyAcpReportedPermissionMode,
	isDedicatedPermissionOption,
	matchAcpPermissionOptionValue,
	type NormalizedApprovalMode,
} from "./permission-bridge";
import { terminateChildProcess } from "./process-kill";
import { expandHome } from "./service";
import { type LocalTurnUsage, normalizeAcpPromptUsage } from "./usage";

export interface AcpMcpServerSpec {
	name: string;
	url: string;
	type?: "http" | "sse";
	/** Bearer token for loopback bridge or authenticated HTTP MCP server. */
	token?: string;
	headers?: Array<{ name: string; value: string }>;
}

export interface AcpAgentSpec {
	/** Engine id (registry id or custom entry id). */
	id: string;
	/** argv[0]: bare name, absolute path, or `~/` path (expanded here). */
	command: string;
	/** Fixed argv tail (custom entries only). */
	args?: readonly string[];
	/** Env whitelist merged over the inherited environment. */
	env?: Record<string, string>;
	/** MCP servers offered at session/new (spec-compliant http/sse entries). */
	mcpServers?: AcpMcpServerSpec[];
	cwd?: string;
	/** Optional additional workspace directories passed at session/new. */
	additionalDirectories?: readonly string[];
	/** Optional bot persona / session system instructions forwarded via
	 *  `session/new` `_meta` and attached once on the first prompt turn. */
	systemPrompt?: string;
	/** Enumerated model selected in the binding route's model segment
	 *  (`local:<engine>/<model>`); absent = the CLI's own default. Each
	 *  driver passes it in its native shape (codex thread/start `model`,
	 *  claude `--model`, ACP session config option / `session/set_model`). */
	model?: string;
	/** Optional ACP session mode id selected at start. */
	mode?: string;
	/** Thinking effort advertised by the engine's session config option
	 *  (e.g. OpenCode's `effort` / `thought_level`); absent = engine default. */
	effort?: string;
	/** Initial normalized MusePi approval mode to sync onto any matching CLI
	 *  permission selector during handshake (best-effort, fail-closed). */
	approvalMode?: NormalizedApprovalMode;
	/** Opt-in process pooling across concurrent sessions with identical launch keys. */
	sharedServer?: boolean;
	/** Optional account identity included in the shared-server pool key. */
	accountKey?: string;
	/** Optional login generation counter; bumping forces replacement servers. */
	loginRevision?: number;
	/** Optional previously persisted remote ACP session id to resume via `session/load` when supported. */
	resumeSessionId?: string;
}

export interface AcpInitializeInfo {
	protocolVersion: number;
	agentInfo?: InitializeResponse["agentInfo"];
	agentCapabilities?: Record<string, unknown>;
	meta?: Record<string, unknown>;
}

export interface AcpPromptImage {
	data: string;
	mimeType: string;
}

export type AcpSteerResult = { outcome: "injected" } | { outcome: "promptRequired" } | { outcome: "unavailable" };

export interface AcpModelFamily {
	/** Base model id (when folded) or original model id (when singleton). */
	id: string;
	/** Display label for the family. */
	label: string;
	/** Effort ladder values when 2+ effort-suffixed variants share this base id. */
	efforts?: string[];
	/** Map of effort value -> concrete wire model id. */
	variantIds?: Record<string, string>;
}

const MODEL_EFFORT_SUFFIX_RE = /^(.*?)(?:[-:]|\s*\()(minimal|low|medium|high|xhigh|max|none)\)?$/i;
const LABEL_EFFORT_SUFFIX_RE = /^(.*?)(?:[-:\s]+|\s*\()(minimal|low|medium|high|xhigh|max|none)\)?$/i;

/** Fold flat effort-suffixed model lists (`foo-low`, `foo-high`, ...) into base
 *  families with effort ladders when 2+ variants share the same base id.
 *  Singletons are preserved as-is so models with only one tier are never mangled. */
export function collapseAcpModelVariants(models: ReadonlyArray<{ id: string; label: string }>): AcpModelFamily[] {
	const parsed = models.map(model => {
		const match = MODEL_EFFORT_SUFFIX_RE.exec(model.id.trim());
		const base = match?.[1]?.trim();
		const effort = match?.[2]?.toLowerCase();
		return { model, base: base || undefined, effort };
	});
	const groups = new Map<string, Array<{ id: string; label: string; effort: string }>>();
	for (const item of parsed) {
		if (!item.base || !item.effort) continue;
		const list = groups.get(item.base) ?? [];
		list.push({ id: item.model.id, label: item.model.label, effort: item.effort });
		groups.set(item.base, list);
	}
	const emitted = new Set<string>();
	const out: AcpModelFamily[] = [];
	for (const item of parsed) {
		const family = item.base ? groups.get(item.base) : undefined;
		if (item.base && family && family.length >= 2) {
			if (emitted.has(item.base)) continue;
			emitted.add(item.base);
			const efforts: string[] = [];
			const variantIds: Record<string, string> = {};
			for (const variant of family) {
				if (!efforts.includes(variant.effort)) efforts.push(variant.effort);
				variantIds[variant.effort] = variant.id;
			}
			const firstLabelMatch = LABEL_EFFORT_SUFFIX_RE.exec(family[0]!.label.trim());
			const familyLabel = firstLabelMatch?.[1]?.trim() || item.base;
			out.push({ id: item.base, label: familyLabel, efforts, variantIds });
		} else {
			out.push({ id: item.model.id, label: item.model.label });
		}
	}
	return out;
}

/** Select-config identifier/category set engines use for thinking effort. */
const EFFORT_OPTION_IDS = new Set(["thought_level", "effort", "reasoning_effort", "thinking"]);
const EFFORT_OPTION_CATEGORIES = new Set(["thought_level", "thinking"]);

/** The session config option an ACP engine uses for thinking effort. */
export function findAcpEffortOption(
	options: readonly SessionConfigOption[] | null | undefined,
): Extract<SessionConfigOption, { type: "select" }> | undefined {
	const selects = (options ?? []).filter(
		(option): option is Extract<SessionConfigOption, { type: "select" }> => option.type === "select",
	);
	return (
		selects.find(option => EFFORT_OPTION_IDS.has(option.id.toLowerCase())) ??
		selects.find(option => EFFORT_OPTION_CATEGORIES.has((option.category ?? "").toLowerCase()))
	);
}

/** The session config option an ACP engine uses for model selection. */
export function findAcpModelOption(
	options: readonly SessionConfigOption[] | null | undefined,
	wantedModel?: string,
): Extract<SessionConfigOption, { type: "select" }> | undefined {
	const selects = (options ?? []).filter(
		(option): option is Extract<SessionConfigOption, { type: "select" }> => option.type === "select",
	);
	const modelish = selects.filter(
		option =>
			option.id.toLowerCase() === "model" ||
			option.id.toLowerCase().includes("model") ||
			(option.category?.toLowerCase().includes("model") ?? false),
	);
	if (wantedModel) {
		return modelish.find(option =>
			flattenSessionConfigSelectOptions(option.options).some(candidate => candidate.value === wantedModel),
		);
	}
	return (
		modelish.find(option => option.id.toLowerCase() === "model") ??
		modelish.find(option => option.category?.toLowerCase() === "model") ??
		modelish[0]
	);
}

/** The session config option an ACP engine uses for mode selection (when not using SessionModeState). */
export function findAcpModeOption(
	options: readonly SessionConfigOption[] | null | undefined,
): Extract<SessionConfigOption, { type: "select" }> | undefined {
	const selects = (options ?? []).filter(
		(option): option is Extract<SessionConfigOption, { type: "select" }> => option.type === "select",
	);
	return (
		selects.find(option => option.id.toLowerCase() === "mode") ??
		selects.find(option => option.category?.toLowerCase() === "mode")
	);
}

/** Dedicated permission-mode select option advertised by the ACP agent, if any. */
export function findAcpPermissionOption(
	options: readonly SessionConfigOption[] | null | undefined,
): Extract<SessionConfigOption, { type: "select" }> | undefined {
	const selects = (options ?? []).filter(
		(option): option is Extract<SessionConfigOption, { type: "select" }> => option.type === "select",
	);
	return selects.find(option => isDedicatedPermissionOption(option.id, option.category ?? undefined));
}

type AcpPermissionTarget =
	| { kind: "config"; configId: string; value: string; currentValue?: string }
	| { kind: "mode"; value: string; currentValue?: string };

/** Resolve which advertised ACP permission selector and value match `mode`,
 *  preferring a dedicated permission selector over generic `mode`. Returns null
 *  when the agent advertises no matching candidate (never guesses). */
function resolveAcpPermissionTarget(
	configOptions: readonly SessionConfigOption[],
	modes: SessionModeState | undefined,
	currentModeId: string | undefined,
	mode: NormalizedApprovalMode,
	opts: { allowGenericMode?: boolean } = {},
): AcpPermissionTarget | null {
	const dedicated = findAcpPermissionOption(configOptions);
	if (dedicated) {
		const matched = matchAcpPermissionOptionValue(
			mode,
			flattenSessionConfigSelectOptions(dedicated.options).map(candidate => candidate.value),
		);
		if (matched) {
			return {
				kind: "config",
				configId: dedicated.id,
				value: matched,
				...(dedicated.currentValue ? { currentValue: dedicated.currentValue } : {}),
			};
		}
		return null;
	}
	if (opts.allowGenericMode === false) return null;
	if (modes && modes.availableModes.length > 0) {
		const matched = matchAcpPermissionOptionValue(
			mode,
			modes.availableModes.map(candidate => candidate.id),
		);
		if (matched) {
			const current = currentModeId ?? modes.currentModeId;
			return { kind: "mode", value: matched, ...(current ? { currentValue: current } : {}) };
		}
		return null;
	}
	const modeOpt = findAcpModeOption(configOptions);
	if (modeOpt) {
		const matched = matchAcpPermissionOptionValue(
			mode,
			flattenSessionConfigSelectOptions(modeOpt.options).map(candidate => candidate.value),
		);
		if (matched) {
			return {
				kind: "config",
				configId: modeOpt.id,
				value: matched,
				...(modeOpt.currentValue ? { currentValue: modeOpt.currentValue } : {}),
			};
		}
	}
	return null;
}

/** The concrete effort values an ACP session advertises, excluding the
 *  engine's `default` reset marker (an unset effort represents it). */
export function acpEffortLevels(options: readonly SessionConfigOption[] | null | undefined): string[] {
	const option = findAcpEffortOption(options);
	if (!option) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const candidate of flattenSessionConfigSelectOptions(option.options)) {
		const value = candidate.value?.trim();
		if (!value || value === "default" || seen.has(value)) continue;
		seen.add(value);
		out.push(value);
	}
	return out;
}

/** Extract available models from a `session/new` response's legacy `models` block. */
function modelsFromSessionField(raw: unknown): {
	currentModelId?: string;
	availableModels: Array<{ id: string; label: string }>;
} {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { availableModels: [] };
	const record = raw as {
		currentModelId?: unknown;
		availableModels?: Array<{ modelId?: unknown; id?: unknown; name?: unknown }>;
	};
	const currentModelId = typeof record.currentModelId === "string" ? record.currentModelId : undefined;
	const availableModels: Array<{ id: string; label: string }> = [];
	const seen = new Set<string>();
	for (const entry of Array.isArray(record.availableModels) ? record.availableModels : []) {
		if (!entry || typeof entry !== "object") continue;
		const id =
			typeof entry.modelId === "string" ? entry.modelId.trim() : typeof entry.id === "string" ? entry.id.trim() : "";
		if (!id || seen.has(id)) continue;
		seen.add(id);
		const label = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : id;
		availableModels.push({ id, label });
	}
	return { ...(currentModelId ? { currentModelId } : {}), availableModels };
}

export interface AcpDriverHooks {
	/** Session update notifications (agent messages, tool calls, plans…). */
	onUpdate?(update: SessionNotification): void;
	/** Permission bridge (the session's ClientBridge). Absent = auto-allow
	 *  nothing: every permission request is rejected once. */
	permissionBridge?: ClientBridge;
	/** Optional shared-server pool for multiplexing multiple sessions onto one child process. */
	sharedPool?: AcpSharedServerPool;
}

export class AcpDriverError extends Error {
	readonly code:
		"not-found" | "exited" | "protocol" | "timeout" | "unavailable" | "auth" | "rate-limit" | "billing" | "provider";
	readonly resetsAt?: number;
	readonly retryAfterMs?: number;
	readonly transient?: boolean;
	constructor(
		code: AcpDriverError["code"],
		message: string,
		extra?: { resetsAt?: number; retryAfterMs?: number; transient?: boolean },
	) {
		super(message);
		this.name = "AcpDriverError";
		this.code = code;
		if (extra?.resetsAt !== undefined) this.resetsAt = extra.resetsAt;
		if (extra?.retryAfterMs !== undefined) this.retryAfterMs = extra.retryAfterMs;
		if (extra?.transient !== undefined) this.transient = extra.transient;
	}
}

const HANDSHAKE_TIMEOUT_MS = 15_000;
/** How long dispose() or an aborted prompt waits for an in-flight prompt to
 *  settle after sending session/cancel before it kills the child anyway. */
export const PROMPT_CANCEL_GRACE_MS = 1_500;
const STDERR_DRAIN_MS = 250;

function waitForSettle(promise: Promise<unknown> | undefined, timeoutMs: number): Promise<void> {
	if (!promise) return Promise.resolve();
	return new Promise(resolve => {
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (): void => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			resolve();
		};
		timer = setTimeout(finish, timeoutMs);
		promise.then(finish, finish);
	});
}

/**
 * Spawn-plan argv for an agent spec: resolve the executable (PATH search via
 * planSpawn's Windows handling), expand `~/`, then append the entry args.
 * Exported for tests; the driver itself spawns through it.
 */
export function acpSpawnPlan(spec: AcpAgentSpec, searchPath: string, homeDir?: string): string[] {
	const expanded = expandHome(spec.command, homeDir);
	const resolved = findExecutable(expanded, { pathEnv: searchPath, homeDir }) ?? expanded;
	const plan = planSpawn([resolved, ...(spec.args ?? [])], searchPath);
	return plan.argv;
}

function childEnv(spec: AcpAgentSpec): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) env[key] = value;
	}
	// Windows treats PATH case-insensitively; keep one canonical key.
	for (const key of Object.keys(env)) {
		if (key !== "PATH" && key.toLowerCase() === "path") delete env[key];
	}
	return { ...env, ...(spec.env ?? {}) };
}

function toWireMcpServers(servers: readonly AcpMcpServerSpec[] | undefined): McpServer[] {
	return (servers ?? []).map(server => {
		const headers =
			server.headers && server.headers.length > 0
				? [...server.headers]
				: server.token
					? [{ name: "Authorization", value: `Bearer ${server.token}` }]
					: [];
		return {
			type: server.type ?? "http",
			name: server.name,
			url: server.url,
			headers,
		};
	});
}

export class AcpDriver {
	readonly #spec: AcpAgentSpec;
	readonly #hooks: AcpDriverHooks;
	#proc: ReturnType<typeof Bun.spawn> | undefined;
	#lease: SharedAcpLease | undefined;
	#connection: ClientSideConnection | undefined;
	#sessionId: string | undefined;
	#initializeInfo: AcpInitializeInfo | undefined;
	#configOptions: SessionConfigOption[] = [];
	/** Per-session config version counter (ds-bot #2564 race guard): a newer
	 *  `config_option_update` notification bumps this so a stale in-flight
	 *  `setSessionConfigOption` reply cannot roll back newer live state. */
	#configGeneration = 0;
	#modes: SessionModeState | undefined;
	#sessionModels: Array<{ id: string; label: string }> = [];
	#initialModelId: string | undefined;
	#currentModelId: string | undefined;
	#currentModeId: string | undefined;
	#stderrTail = "";
	#stderrDone: Promise<void> | undefined;
	#instructionsSent = false;
	#resumed = false;
	#suppressingLoadReplay = false;
	/** The raw in-flight prompt request, so dispose() can let an in-flight
	 *  cancel settle before it kills the child. */
	#activePrompt: Promise<unknown> | undefined;
	/** Abort controller for the active prompt turn (also cancels pending
	 *  permission requests immediately when the turn aborts or disposes). */
	#activeTurnAbort: AbortController | undefined;
	/** Shared teardown promise so concurrent dispose() calls await the real child exit. */
	#disposing: Promise<void> | undefined;
	/** Monotonic permission-pick sequence (Orca `pickVersions` parity): prevents
	 *  stale or out-of-order writes from re-enabling looser modes. */
	#permissionPickVersion = 0;
	#permissionLatestPick: NormalizedApprovalMode | undefined;
	#permissionConfirmedMode: NormalizedApprovalMode | undefined;
	#permissionFailedMode: NormalizedApprovalMode | undefined;
	#permissionInFlightCount = 0;
	#permissionUnanswered = false;
	#permissionWriteChain: Promise<void> = Promise.resolve();
	#permissionTrackedConfigId: string | undefined;
	#permissionTrackedViaModes = false;

	constructor(spec: AcpAgentSpec, hooks: AcpDriverHooks = {}) {
		this.#spec = spec;
		this.#hooks = hooks;
	}

	get sessionId(): string | undefined {
		return this.#sessionId;
	}

	/** True when the active session was restored via `session/load`. */
	get resumed(): boolean {
		return this.#resumed;
	}

	get initializeInfo(): AcpInitializeInfo | undefined {
		return this.#initializeInfo;
	}

	/** True when the agent advertised `_session/steering` support in `initialize._meta.steering.supported`. */
	get supportsSteering(): boolean {
		const steering = this.#initializeInfo?.meta?.steering;
		return Boolean(
			steering && typeof steering === "object" && (steering as { supported?: unknown }).supported === true,
		);
	}

	/** True when the agent advertised `agentCapabilities.promptCapabilities.image === true`. */
	get supportsImagePrompts(): boolean {
		const caps = this.#initializeInfo?.agentCapabilities?.promptCapabilities;
		return Boolean(caps && typeof caps === "object" && (caps as { image?: unknown }).image === true);
	}

	/** True when the agent advertised `agentCapabilities.sessionCapabilities.close` (e.g. OpenCode child session stop). */
	get supportsChildSessionClose(): boolean {
		const caps = this.#initializeInfo?.agentCapabilities?.sessionCapabilities;
		return Boolean(caps && typeof caps === "object" && (caps as { close?: unknown }).close != null);
	}

	/** Latest config options the engine reported for this session (models,
	 *  efforts, mode), used by effort discovery and live updates. */
	get configOptions(): readonly SessionConfigOption[] {
		return this.#configOptions;
	}

	/** Effort values this session advertises (engine default marker excluded). */
	get effortLevels(): string[] {
		return acpEffortLevels(this.#configOptions);
	}

	/** Available models advertised via configOptions or `session.models`. */
	get availableModels(): Array<{ id: string; label: string }> {
		const opt = findAcpModelOption(this.#configOptions);
		if (opt) {
			const seen = new Set<string>();
			const out: Array<{ id: string; label: string }> = [];
			for (const candidate of flattenSessionConfigSelectOptions(opt.options)) {
				const id = candidate.value?.trim();
				if (!id || seen.has(id)) continue;
				seen.add(id);
				out.push({ id, label: candidate.name?.trim() || id });
			}
			if (out.length > 0) return out;
		}
		return [...this.#sessionModels];
	}

	get initialModelId(): string | undefined {
		return this.#initialModelId;
	}

	get currentModelId(): string | undefined {
		const opt = findAcpModelOption(this.#configOptions);
		if (opt?.currentValue) return opt.currentValue;
		return this.#currentModelId;
	}

	/** Available modes advertised via `session.modes` or a `mode` config option. */
	get availableModes(): Array<{ id: string; label: string; description?: string }> {
		if (this.#modes && this.#modes.availableModes.length > 0) {
			return this.#modes.availableModes.map(mode => ({
				id: mode.id,
				label: mode.name || mode.id,
				...(mode.description ? { description: mode.description } : {}),
			}));
		}
		const opt = findAcpModeOption(this.#configOptions);
		if (!opt) return [];
		return flattenSessionConfigSelectOptions(opt.options).map(candidate => ({
			id: candidate.value,
			label: candidate.name || candidate.value,
			...(candidate.description ? { description: candidate.description } : {}),
		}));
	}

	get currentModeId(): string | undefined {
		if (this.#currentModeId) return this.#currentModeId;
		const opt = findAcpModeOption(this.#configOptions);
		return opt?.currentValue;
	}

	/** Fail-closed host permission clamp (Orca `acpRunningPermission` parity).
	 *  Returns `undefined` when no CLI permission selector is managed; `null`
	 *  when a write is in-flight or unanswered (clamps `yolo` to `always-ask`). */
	get permissionGuardMode(): NormalizedApprovalMode | null | undefined {
		if (this.#permissionLatestPick === undefined && this.#permissionConfirmedMode === undefined) {
			return undefined;
		}
		if (this.#permissionUnanswered) {
			return null;
		}
		if (this.#permissionLatestPick !== undefined && this.#permissionLatestPick !== "yolo") {
			return this.#permissionLatestPick;
		}
		if (this.#permissionInFlightCount > 0 || this.#permissionFailedMode !== undefined) {
			return this.#permissionConfirmedMode ?? null;
		}
		return this.#permissionConfirmedMode;
	}

	get exited(): boolean {
		if (this.#lease) return this.#lease.exited;
		return this.#proc !== undefined && this.#proc.exitCode !== null;
	}

	/** stderr tail (capped) for error messages. */
	get stderrTail(): string {
		if (this.#lease) return this.#lease.stderrTail;
		return this.#stderrTail.slice(-2_000);
	}

	/** Spawn the agent (or acquire a pooled shared-server lease), run the ACP
	 *  handshake, open a session. MCP servers from the spec are offered at
	 *  session/new. */
	async start(
		options: {
			signal?: AbortSignal;
			timeoutMs?: number;
			skipNewSession?: boolean;
			sharedPool?: AcpSharedServerPool;
		} = {},
	): Promise<{
		sessionId: string;
		initializeInfo?: AcpInitializeInfo;
		resumed?: boolean;
	}> {
		if (this.#connection) throw new AcpDriverError("unavailable", `ACP agent ${this.#spec.id} is already started`);
		if (options.signal?.aborted) {
			throw new AcpDriverError("unavailable", `local agent "${this.#spec.id}" start aborted`);
		}
		const timeoutMs = options.timeoutMs ?? HANDSHAKE_TIMEOUT_MS;
		const sharedPool = options.sharedPool ?? this.#hooks.sharedPool;
		const extract = this.#hooks.permissionBridge;
		const handleSessionUpdate = (params: SessionNotification): void => {
			const update = params.update as
				| {
						sessionUpdate?: string;
						configOptions?: SessionConfigOption[];
						currentModeId?: string;
				  }
				| undefined;
			if (update?.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
				this.#configGeneration++;
				this.#configOptions = update.configOptions;
				const modelOpt = findAcpModelOption(this.#configOptions);
				if (modelOpt?.currentValue) this.#currentModelId = modelOpt.currentValue;
				const modeOpt = findAcpModeOption(this.#configOptions);
				if (modeOpt?.currentValue) this.#currentModeId = modeOpt.currentValue;
				if (this.#permissionTrackedConfigId && this.#permissionInFlightCount === 0) {
					const permOpt = this.#configOptions.find(
						(option): option is Extract<SessionConfigOption, { type: "select" }> =>
							option.type === "select" && option.id === this.#permissionTrackedConfigId,
					);
					const classified = classifyAcpReportedPermissionMode(permOpt?.currentValue);
					if (classified) this.#permissionConfirmedMode = classified;
				}
			} else if (update?.sessionUpdate === "current_mode_update" && typeof update.currentModeId === "string") {
				this.#currentModeId = update.currentModeId;
				if (this.#permissionTrackedViaModes && this.#permissionInFlightCount === 0) {
					const classified = classifyAcpReportedPermissionMode(update.currentModeId);
					if (classified) this.#permissionConfirmedMode = classified;
				}
			}
			if (this.#suppressingLoadReplay) return;
			this.#hooks.onUpdate?.(params);
		};
		const handlePermissionRequest = async (params: Parameters<Client["requestPermission"]>[0]) => {
			if (!extract?.requestPermission) {
				return { outcome: { outcome: "cancelled" } } as never;
			}
			const toolCall = params.toolCall;
			const outcome = await extract.requestPermission(
				{
					toolCallId: toolCall.toolCallId,
					toolName: toolCall.title ?? toolCall.toolCallId,
					title: toolCall.title ?? toolCall.toolCallId,
					...(toolCall.kind ? { kind: toolCall.kind } : {}),
					...(toolCall.status ? { status: toolCall.status } : {}),
					...(toolCall.rawInput !== undefined ? { rawInput: toolCall.rawInput } : {}),
					...(toolCall.content ? { content: toolCall.content as never } : {}),
					...(toolCall.locations
						? {
								locations: toolCall.locations.map(location => ({
									path: location.path,
									...(location.line != null ? { line: location.line } : {}),
								})),
							}
						: {}),
				},
				params.options.map(option => ({
					optionId: option.optionId,
					name: option.name,
					kind: option.kind,
				})),
				this.#activeTurnAbort?.signal,
			);
			if (outcome.outcome === "cancelled") return { outcome: { outcome: "cancelled" } } as never;
			return { outcome: { outcome: "selected", optionId: outcome.optionId } } as never;
		};
		const handleElicitationRequest = async (params: CreateElicitationRequest): Promise<CreateElicitationResponse> => {
			if (!extract?.requestElicitation) {
				return { action: "decline" };
			}
			return extract.requestElicitation(params, this.#activeTurnAbort?.signal);
		};
		const fail = async (error: unknown, codeOverride?: AcpDriverError["code"]): Promise<AcpDriverError> => {
			if (this.exited || (error instanceof Error && /connection closed/i.test(error.message))) {
				await waitForSettle(this.#stderrDone, STDERR_DRAIN_MS);
			}
			if (!codeOverride && !this.exited) {
				const classified = classifyAcpError(this.#spec.id, error);
				if (classified) {
					return new AcpDriverError(classified.code, classified.message, {
						...(classified.resetsAt !== undefined ? { resetsAt: classified.resetsAt } : {}),
						...(classified.retryAfterMs !== undefined ? { retryAfterMs: classified.retryAfterMs } : {}),
						...(classified.transient !== undefined ? { transient: classified.transient } : {}),
					});
				}
			}
			const message = error instanceof Error ? error.message : String(error);
			const tail = this.stderrTail.trim() ? `\n${this.stderrTail.trim().slice(-500)}` : "";
			const code = codeOverride ?? (this.exited ? "exited" : "protocol");
			return new AcpDriverError(code, `local agent "${this.#spec.id}" handshake failed: ${message}${tail}`);
		};

		let connection: ClientSideConnection;
		if (sharedPool && !options.skipNewSession) {
			try {
				const lease = await sharedPool.acquire(
					{
						id: this.#spec.id,
						command: this.#spec.command,
						args: this.#spec.args,
						env: this.#spec.env,
						cwd: this.#spec.cwd,
						accountKey: this.#spec.accountKey,
						loginRevision: this.#spec.loginRevision,
					},
					options.signal,
				);
				this.#lease = lease;
				this.#connection = lease.connection;
				this.#initializeInfo = lease.initializeInfo;
				connection = lease.connection;
			} catch (error) {
				const err = error instanceof AcpDriverError ? error : await fail(error);
				await this.dispose();
				throw err;
			}
		} else {
			const searchPath = process.env.PATH ?? "";
			const argv = acpSpawnPlan(this.#spec, searchPath);
			const plan = planSpawn(argv, searchPath);
			let proc: ReturnType<typeof Bun.spawn>;
			try {
				proc = Bun.spawn({
					cmd: plan.argv,
					windowsVerbatimArguments: plan.verbatim,
					windowsHide: true,
					stdin: "pipe",
					stdout: "pipe",
					stderr: "pipe",
					env: childEnv(this.#spec),
					cwd: this.#spec.cwd,
				});
			} catch (error) {
				throw new AcpDriverError(
					"not-found",
					`could not start local agent "${this.#spec.id}": ${error instanceof Error ? error.message : String(error)}`,
				);
			}
			this.#proc = proc;
			this.#stderrDone = new Response(proc.stderr as ReadableStream).text().then(
				text => {
					this.#stderrTail = text;
				},
				() => {},
			);
			if (!proc.stdin || typeof proc.stdin === "number") {
				await this.dispose();
				throw new AcpDriverError("protocol", `local agent "${this.#spec.id}" spawned without a stdin pipe`);
			}
			const sink = proc.stdin;
			const writable = new WritableStream<Uint8Array>({
				write(chunk) {
					sink.write(chunk);
					void sink.flush();
				},
				close() {
					sink.end();
				},
				abort() {
					sink.end();
				},
			});
			const stdoutReader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
			const readable = new ReadableStream<Uint8Array>({
				async pull(controller) {
					const next = await stdoutReader.read();
					if (next.done) controller.close();
					else controller.enqueue(next.value);
				},
				cancel() {
					void stdoutReader.cancel();
				},
			});
			const stream: Stream = ndJsonStream(writable, readable, {
				onInvalidLine: (line, error) => {
					logger.debug("ACP stdout non-JSON line ignored", {
						engineId: this.#spec.id,
						line: line.slice(0, 240),
						error: error instanceof Error ? error.message : String(error),
					});
				},
			});
			const client: Client = {
				sessionUpdate: handleSessionUpdate,
				requestPermission: handlePermissionRequest,
				unstable_createElicitation: handleElicitationRequest,
			};
			connection = new ClientSideConnection(() => client, stream);
			this.#connection = connection;
			try {
				const init = await withTimeoutAndAbort(
					connection.initialize({
						protocolVersion: 1,
						clientCapabilities: {
							fs: { readTextFile: false, writeTextFile: false },
							terminal: false,
							...(extract?.requestElicitation ? { elicitation: { form: {}, url: {} } } : {}),
						},
						clientInfo: { name: "musepi-local-agent-driver", version: "1" },
					} as never),
					timeoutMs,
					options.signal,
					() =>
						new AcpDriverError(
							"timeout",
							`local agent "${this.#spec.id}" initialize timed out after ${timeoutMs}ms`,
						),
					() => new AcpDriverError("unavailable", `local agent "${this.#spec.id}" start aborted`),
				);
				const initMeta = (init as { _meta?: unknown })._meta;
				this.#initializeInfo = {
					protocolVersion: init.protocolVersion,
					...(init.agentInfo !== undefined ? { agentInfo: init.agentInfo } : {}),
					...(init.agentCapabilities ? { agentCapabilities: init.agentCapabilities } : {}),
					...(initMeta && typeof initMeta === "object" && !Array.isArray(initMeta)
						? { meta: initMeta as Record<string, unknown> }
						: {}),
				};
			} catch (error) {
				const err = error instanceof AcpDriverError ? error : await fail(error);
				await this.dispose();
				throw err;
			}
		}
		if (options.skipNewSession) {
			return { sessionId: "", initializeInfo: this.#initializeInfo };
		}
		try {
			const meta: Record<string, unknown> = {};
			const systemPrompt = this.#spec.systemPrompt?.trim();
			if (systemPrompt) {
				meta.systemPrompt = systemPrompt;
				meta.instructions = systemPrompt;
			}
			const sessionCwd = this.#spec.cwd ?? process.cwd();
			const wireMcpServers = toWireMcpServers(this.#spec.mcpServers);
			const extraDirs =
				this.#spec.additionalDirectories && this.#spec.additionalDirectories.length > 0
					? { additionalDirectories: [...this.#spec.additionalDirectories] }
					: {};
			const sessionMeta = Object.keys(meta).length > 0 ? { _meta: meta } : {};
			const sessionHandlers = {
				onUpdate: handleSessionUpdate,
				onPermissionRequest: handlePermissionRequest,
				onElicitationRequest: handleElicitationRequest,
			};

			let session:
				| {
						sessionId: string;
						modes?: SessionModeState | null;
						configOptions?: SessionConfigOption[] | null;
				  }
				| undefined;
			const resumeId = this.#spec.resumeSessionId?.trim();
			const supportsLoad = this.#initializeInfo?.agentCapabilities?.loadSession === true;
			if (resumeId && supportsLoad) {
				const dialect = resolveAcpDialect(this.#spec.id);
				this.#suppressingLoadReplay = true;
				if (this.#lease) this.#lease.bindSession(resumeId, sessionHandlers);
				try {
					const loaded = await withTimeoutAndAbort(
						connection.loadSession({
							sessionId: resumeId,
							cwd: sessionCwd,
							mcpServers: wireMcpServers,
							...extraDirs,
							...sessionMeta,
						}),
						timeoutMs,
						options.signal,
						() =>
							new AcpDriverError(
								"timeout",
								`local agent "${this.#spec.id}" session load timed out after ${timeoutMs}ms`,
							),
						() => new AcpDriverError("unavailable", `local agent "${this.#spec.id}" start aborted`),
					);
					session = {
						sessionId: resumeId,
						modes: loaded?.modes ?? this.#modes ?? null,
						configOptions: loaded?.configOptions ?? (this.#configOptions.length > 0 ? this.#configOptions : null),
					};
					this.#resumed = true;
					this.#instructionsSent = true;
				} catch (loadError) {
					if (this.#lease) this.#lease.unbindSession(resumeId);
					if (options.signal?.aborted) throw loadError;
					// Fall back to a fresh session when the remote session is gone,
					// belongs to another folder, or the CLI refuses `session/load`.
					void dialect?.isSessionInOtherFolder?.(loadError, resumeId, sessionCwd);
					this.#resumed = false;
				} finally {
					this.#suppressingLoadReplay = false;
				}
			}

			if (!session) {
				const created = await withTimeoutAndAbort(
					connection.newSession({
						cwd: sessionCwd,
						mcpServers: wireMcpServers,
						...extraDirs,
						...sessionMeta,
					}),
					timeoutMs,
					options.signal,
					() =>
						new AcpDriverError(
							"timeout",
							`local agent "${this.#spec.id}" session creation timed out after ${timeoutMs}ms`,
						),
					() => new AcpDriverError("unavailable", `local agent "${this.#spec.id}" start aborted`),
				);
				session = created;
				this.#resumed = false;
				if (this.#lease) {
					this.#lease.bindSession(created.sessionId, sessionHandlers);
				}
			}
			this.#sessionId = session.sessionId;
			let configOptions: SessionConfigOption[] = Array.isArray(session.configOptions) ? session.configOptions : [];
			this.#configOptions = configOptions;
			if (session.modes) {
				this.#modes = session.modes;
				this.#currentModeId = session.modes.currentModeId;
			}
			const legacyModels = modelsFromSessionField((session as unknown as { models?: unknown }).models);
			this.#sessionModels = legacyModels.availableModels;
			const modelOpt = findAcpModelOption(configOptions);
			this.#initialModelId = modelOpt?.currentValue ?? legacyModels.currentModelId;
			this.#currentModelId = this.#initialModelId;

			// Enumerated selection (W339): apply via session config option or
			// legacy `session/set_model`. Absent option = refuse visibly, never
			// run the CLI default under a chosen-model binding.
			if (this.#spec.model) {
				const wanted = this.#spec.model;
				const target = findAcpModelOption(configOptions, wanted);
				const hasLegacyModel = this.#sessionModels.some(m => m.id === wanted);
				if (!target && !hasLegacyModel) {
					await this.dispose();
					throw new AcpDriverError(
						"unavailable",
						`local agent "${this.#spec.id}" does not offer model "${wanted}" as a session config option`,
					);
				}
				try {
					if (target) {
						const gen = this.#configGeneration;
						const selected = await withTimeoutAndAbort(
							connection.setSessionConfigOption({
								sessionId: session.sessionId,
								configId: target.id,
								value: wanted,
							}),
							timeoutMs,
							options.signal,
							() => new AcpDriverError("timeout", `setting model "${wanted}" timed out after ${timeoutMs}ms`),
							() => new AcpDriverError("unavailable", `local agent "${this.#spec.id}" start aborted`),
						);
						if (
							gen === this.#configGeneration &&
							Array.isArray(selected.configOptions) &&
							selected.configOptions.length > 0
						) {
							configOptions = selected.configOptions;
							this.#configOptions = configOptions;
						} else {
							configOptions = this.#configOptions;
						}
						this.#currentModelId = wanted;
					} else {
						await withTimeoutAndAbort(
							this.#sendSetModelRpc(connection, session.sessionId, wanted),
							timeoutMs,
							options.signal,
							() => new AcpDriverError("timeout", `setting model "${wanted}" timed out after ${timeoutMs}ms`),
							() => new AcpDriverError("unavailable", `local agent "${this.#spec.id}" start aborted`),
						);
						this.#currentModelId = wanted;
					}
				} catch (error) {
					const err = error instanceof AcpDriverError ? error : await fail(error);
					await this.dispose();
					throw err;
				}
			}
			// Optional initial mode selection.
			if (this.#spec.mode) {
				const applied = await this.setMode(this.#spec.mode, { timeoutMs, signal: options.signal });
				if (!applied) {
					await this.dispose();
					throw new AcpDriverError(
						"unavailable",
						`local agent "${this.#spec.id}" does not offer mode "${this.#spec.mode}"`,
					);
				}
			}
			// Initial permission-mode sync (best-effort when CLI advertises a matching
			// permission selector; skips generic `mode` if an explicit spec.mode won).
			if (this.#spec.approvalMode) {
				await this.setPermissionMode(this.#spec.approvalMode, {
					timeoutMs,
					signal: options.signal,
					allowGenericMode: !this.#spec.mode,
				});
			}
			// Thinking effort (W522): ACP engines advertise their effort ladder
			// as a select config option; send the bot's chosen level through it.
			// Some engines (OpenCode) only reveal a model's options after the
			// model switch above, so the latest configOptions answer for both.
			if (this.#spec.effort) {
				const wantedEffort = this.#spec.effort;
				const effortOption = findAcpEffortOption(this.#configOptions);
				if (!effortOption) {
					await this.dispose();
					throw new AcpDriverError(
						"unavailable",
						`local agent "${this.#spec.id}" does not offer a thinking effort option`,
					);
				}
				if (
					!flattenSessionConfigSelectOptions(effortOption.options).some(
						candidate => candidate.value === wantedEffort,
					)
				) {
					await this.dispose();
					throw new AcpDriverError(
						"unavailable",
						`local agent "${this.#spec.id}" does not offer effort "${wantedEffort}"`,
					);
				}
				try {
					const gen = this.#configGeneration;
					const selected = await withTimeoutAndAbort(
						connection.setSessionConfigOption({
							sessionId: session.sessionId,
							configId: effortOption.id,
							value: wantedEffort,
						}),
						timeoutMs,
						options.signal,
						() =>
							new AcpDriverError("timeout", `setting effort "${wantedEffort}" timed out after ${timeoutMs}ms`),
						() => new AcpDriverError("unavailable", `local agent "${this.#spec.id}" start aborted`),
					);
					if (
						gen === this.#configGeneration &&
						Array.isArray(selected.configOptions) &&
						selected.configOptions.length > 0
					) {
						this.#configOptions = selected.configOptions;
					}
				} catch (error) {
					const err = error instanceof AcpDriverError ? error : await fail(error);
					await this.dispose();
					throw err;
				}
			}
			return { sessionId: session.sessionId, initializeInfo: this.#initializeInfo, resumed: this.#resumed };
		} catch (error) {
			const err = error instanceof AcpDriverError ? error : await fail(error);
			await this.dispose();
			throw err;
		}
	}

	/** Send one prompt; resolves with the stop reason and any reported usage.
	 *  Updates stream via the hooks. A dead process mid-prompt rejects with
	 *  code "exited". If `options.signal` aborts, sends `session/cancel` and
	 *  bounds the wait so a hung child cannot trap the session in `working`. */
	async prompt(
		text: string,
		options: { signal?: AbortSignal; systemPrompt?: string; images?: readonly AcpPromptImage[] } = {},
	): Promise<{ stopReason: string; usage?: LocalTurnUsage | null }> {
		const connection = this.#requireConnection();
		const sessionId = this.#sessionId ?? "";
		this.#assertAlive();
		if (options.signal?.aborted) {
			return { stopReason: "cancelled" };
		}
		const blocks: ContentBlock[] = [{ type: "text", text }];
		if (options.images && options.images.length > 0 && this.supportsImagePrompts) {
			for (const image of options.images) {
				if (!image.data || !image.mimeType) continue;
				blocks.push({ type: "image", data: image.data, mimeType: image.mimeType });
			}
		}
		const instructions = (
			!this.#instructionsSent ? (options.systemPrompt ?? this.#spec.systemPrompt) : undefined
		)?.trim();
		if (instructions) {
			this.#instructionsSent = true;
			blocks.push({
				type: "text",
				text: `\n\n<system-instructions>\n${instructions}\n</system-instructions>`,
			});
		}
		const turnAbort = new AbortController();
		this.#activeTurnAbort = turnAbort;
		const pending = connection.prompt({
			sessionId,
			prompt: blocks,
		});
		this.#activePrompt = pending;
		let cancelGraceTimer: ReturnType<typeof setTimeout> | undefined;
		let forceCancelled = false;
		const { promise: abortGracePromise, resolve: resolveAbortGrace } = Promise.withResolvers<{
			stopReason: "cancelled";
		}>();
		const onAbort = (): void => {
			if (!turnAbort.signal.aborted) turnAbort.abort();
			void this.cancel();
			cancelGraceTimer = setTimeout(() => {
				forceCancelled = true;
				// Kill immediately and wait for process exit BEFORE settling the
				// aborted prompt so callers never race a still-living child.
				void this.dispose({ skipCancelGrace: true }).finally(() => {
					resolveAbortGrace({ stopReason: "cancelled" });
				});
			}, PROMPT_CANCEL_GRACE_MS);
		};
		options.signal?.addEventListener("abort", onAbort, { once: true });
		try {
			const response = options.signal ? await Promise.race([pending, abortGracePromise]) : await pending;
			if (forceCancelled) {
				return { stopReason: "cancelled" };
			}
			const rawMeta = (response as { _meta?: Record<string, unknown> })._meta;
			const usage = normalizeAcpPromptUsage(
				(response as { usage?: Record<string, unknown> | null }).usage ??
					(rawMeta && typeof rawMeta.usage === "object" ? (rawMeta.usage as Record<string, unknown>) : undefined),
			);
			return { stopReason: response.stopReason, ...(usage ? { usage } : {}) };
		} catch (error) {
			if (forceCancelled || options.signal?.aborted) {
				return { stopReason: "cancelled" };
			}
			// A dead process surfaces as the transport's "Connection closed"
			// rejection, often a beat before exitCode is observable — treat
			// either signal as the agent having exited.
			const closed = error instanceof Error && /connection closed/i.test(error.message);
			if (this.exited || closed) {
				await waitForSettle(this.#stderrDone, STDERR_DRAIN_MS);
				throw new AcpDriverError(
					"exited",
					`local agent "${this.#spec.id}" exited during the prompt (code ${this.#proc?.exitCode ?? "?"})${this.stderrTail.trim() ? `: ${this.stderrTail.trim().slice(-500)}` : ""}`,
				);
			}
			const classified = classifyAcpError(this.#spec.id, error);
			if (classified) {
				throw new AcpDriverError(classified.code, classified.message, {
					...(classified.resetsAt !== undefined ? { resetsAt: classified.resetsAt } : {}),
					...(classified.retryAfterMs !== undefined ? { retryAfterMs: classified.retryAfterMs } : {}),
					...(classified.transient !== undefined ? { transient: classified.transient } : {}),
				});
			}
			throw error;
		} finally {
			if (cancelGraceTimer !== undefined) clearTimeout(cancelGraceTimer);
			options.signal?.removeEventListener("abort", onAbort);
			if (!turnAbort.signal.aborted) turnAbort.abort();
			if (this.#activeTurnAbort === turnAbort) this.#activeTurnAbort = undefined;
			if (this.#activePrompt === pending) this.#activePrompt = undefined;
		}
	}

	/** Inject a live steering message into an active turn via `_session/steering`.
	 *  Returns `promptRequired` when the agent does not advertise steering support
	 *  or has no active turn to inject into. */
	async steer(text: string, options: { images?: readonly AcpPromptImage[] } = {}): Promise<AcpSteerResult> {
		const connection = this.#connection;
		const sessionId = this.#sessionId;
		if (!connection || !sessionId || this.exited) return { outcome: "unavailable" };
		if (!this.supportsSteering) return { outcome: "promptRequired" };
		const blocks: ContentBlock[] = [{ type: "text", text }];
		if (options.images && options.images.length > 0 && this.supportsImagePrompts) {
			for (const image of options.images) {
				if (!image.data || !image.mimeType) continue;
				blocks.push({ type: "image", data: image.data, mimeType: image.mimeType });
			}
		}
		try {
			const response = await connection.extMethod("_session/steering", {
				sessionId,
				prompt: blocks,
			});
			if (
				response &&
				typeof response === "object" &&
				(response as { outcome?: unknown }).outcome === "promptRequired"
			) {
				return { outcome: "promptRequired" };
			}
			return { outcome: "injected" };
		} catch (error) {
			const code =
				error && typeof error === "object" && typeof (error as { code?: unknown }).code === "number"
					? (error as { code: number }).code
					: undefined;
			if (code === -32601) return { outcome: "promptRequired" };
			throw error;
		}
	}

	/** Cancel the in-flight prompt (session/cancel notification). */
	async cancel(): Promise<void> {
		if (this.#activeTurnAbort && !this.#activeTurnAbort.signal.aborted) {
			this.#activeTurnAbort.abort();
		}
		if (!this.#connection || !this.#sessionId) return;
		await this.#connection.cancel({ sessionId: this.#sessionId }).catch(() => {});
	}

	/** True when this ACP subagent has an independent stop target (either a dialect
	 *  subagentStop RPC such as Grok's `_x.ai/subagent/cancel` or a distinct child session id).
	 *  When false, `cancelSubagent` refuses to cancel so the parent turn is never aborted by mistake. */
	canCancelSubagent(externalId: string, options?: { childSessionId?: string }): boolean {
		const dialect = resolveAcpDialect(this.#spec.id);
		if (dialect?.subagentStop && externalId.trim()) return true;
		const childId = options?.childSessionId?.trim();
		return Boolean(childId && childId !== this.#sessionId);
	}

	/** Cancel a single external ACP subagent without cancelling the parent session:
	 *  1. Dialect-specific subagentStop RPC (e.g. Grok `_x.ai/subagent/cancel`),
	 *  2. Distinct child session via `session/close` (when advertised, e.g. OpenCode) or `session/cancel`.
	 *  Never falls back to cancelling the parent session. */
	async cancelSubagent(externalId: string, options?: { childSessionId?: string }): Promise<boolean> {
		const connection = this.#connection;
		if (!connection || this.exited) return false;
		const subagentId = externalId.trim();
		const dialect = resolveAcpDialect(this.#spec.id);
		if (dialect?.subagentStop && this.#sessionId && subagentId) {
			const req = dialect.subagentStop.request(this.#sessionId, subagentId);
			try {
				const response = await connection.extMethod(req.method, req.params);
				const parsed = dialect.subagentStop.parseResponse(response, subagentId);
				return parsed.cancelled || parsed.alreadyFinished === true;
			} catch {
				return false;
			}
		}
		const childId = options?.childSessionId?.trim();
		if (!childId || childId === this.#sessionId) return false;
		if (this.supportsChildSessionClose) {
			try {
				await connection.extMethod("session/close", { sessionId: childId });
				return true;
			} catch (error) {
				const code =
					error && typeof error === "object" && typeof (error as { code?: unknown }).code === "number"
						? (error as { code: number }).code
						: undefined;
				if (code !== -32601) return false;
			}
		}
		await connection.cancel({ sessionId: childId }).catch(() => {});
		return true;
	}

	/** Change the live session's model via `session/set_config_option` or `session/set_model`. */
	async setModel(modelId: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<boolean> {
		const connection = this.#connection;
		const sessionId = this.#sessionId;
		const wanted = modelId.trim();
		if (!connection || !sessionId || !wanted) return false;
		const timeoutMs = options.timeoutMs ?? HANDSHAKE_TIMEOUT_MS;
		const option = findAcpModelOption(this.#configOptions, wanted);
		if (option) {
			const gen = this.#configGeneration;
			try {
				const selected = await withTimeoutAndAbort(
					connection.setSessionConfigOption({ sessionId, configId: option.id, value: wanted }),
					timeoutMs,
					options.signal,
					() => new AcpDriverError("timeout", `setting model "${wanted}" timed out`),
					() => new AcpDriverError("unavailable", `setting model "${wanted}" aborted`),
				);
				if (
					gen === this.#configGeneration &&
					Array.isArray(selected.configOptions) &&
					selected.configOptions.length > 0
				) {
					this.#configOptions = selected.configOptions;
				}
				this.#currentModelId = wanted;
				return true;
			} catch {
				return false;
			}
		}
		if (this.#sessionModels.some(m => m.id === wanted)) {
			try {
				await withTimeoutAndAbort(
					this.#sendSetModelRpc(connection, sessionId, wanted),
					timeoutMs,
					options.signal,
					() => new AcpDriverError("timeout", `setting model "${wanted}" timed out`),
					() => new AcpDriverError("unavailable", `setting model "${wanted}" aborted`),
				);
				this.#currentModelId = wanted;
				return true;
			} catch {
				return false;
			}
		}
		return false;
	}

	/** Change the live session's mode via `session/set_mode` or the `mode` config option. */
	async setMode(modeId: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<boolean> {
		const connection = this.#connection;
		const sessionId = this.#sessionId;
		const wanted = modeId.trim();
		if (!connection || !sessionId || !wanted) return false;
		const timeoutMs = options.timeoutMs ?? HANDSHAKE_TIMEOUT_MS;
		if (this.#modes?.availableModes.some(mode => mode.id === wanted)) {
			try {
				await withTimeoutAndAbort(
					connection.setSessionMode({ sessionId, modeId: wanted }),
					timeoutMs,
					options.signal,
					() => new AcpDriverError("timeout", `setting mode "${wanted}" timed out`),
					() => new AcpDriverError("unavailable", `setting mode "${wanted}" aborted`),
				);
				this.#currentModeId = wanted;
				return true;
			} catch {
				return false;
			}
		}
		const modeOption = findAcpModeOption(this.#configOptions);
		if (
			modeOption &&
			flattenSessionConfigSelectOptions(modeOption.options).some(candidate => candidate.value === wanted)
		) {
			const gen = this.#configGeneration;
			try {
				const selected = await withTimeoutAndAbort(
					connection.setSessionConfigOption({ sessionId, configId: modeOption.id, value: wanted }),
					timeoutMs,
					options.signal,
					() => new AcpDriverError("timeout", `setting mode "${wanted}" timed out`),
					() => new AcpDriverError("unavailable", `setting mode "${wanted}" aborted`),
				);
				if (
					gen === this.#configGeneration &&
					Array.isArray(selected.configOptions) &&
					selected.configOptions.length > 0
				) {
					this.#configOptions = selected.configOptions;
				}
				this.#currentModeId = wanted;
				return true;
			} catch {
				return false;
			}
		}
		return false;
	}

	/** Sync MusePi's normalized approval mode onto a matching CLI permission
	 *  selector with monotonic pick ordering and fail-closed guards (Orca
	 *  `acp-live-permission-mode` parity). Returns `false` when no matching
	 *  option is advertised, the write is superseded, or the CLI refuses/disagrees. */
	async setPermissionMode(
		mode: NormalizedApprovalMode,
		options: { timeoutMs?: number; signal?: AbortSignal; allowGenericMode?: boolean } = {},
	): Promise<boolean> {
		const version = ++this.#permissionPickVersion;
		this.#permissionLatestPick = mode;
		const connection = this.#connection;
		const sessionId = this.#sessionId;
		if (!connection || !sessionId) return false;
		const initialTarget = resolveAcpPermissionTarget(this.#configOptions, this.#modes, this.#currentModeId, mode, {
			allowGenericMode: options.allowGenericMode,
		});
		if (!initialTarget) {
			return false;
		}
		if (initialTarget.kind === "config") {
			this.#permissionTrackedConfigId = initialTarget.configId;
			this.#permissionTrackedViaModes = false;
		} else {
			this.#permissionTrackedViaModes = true;
			this.#permissionTrackedConfigId = undefined;
		}
		this.#permissionInFlightCount++;
		const timeoutMs = options.timeoutMs ?? HANDSHAKE_TIMEOUT_MS;
		let applied = false;
		const run = this.#permissionWriteChain
			.then(async () => {
				if (version !== this.#permissionPickVersion) return;
				const activeConnection = this.#connection;
				const activeSessionId = this.#sessionId;
				if (!activeConnection || !activeSessionId) return;
				const target = resolveAcpPermissionTarget(this.#configOptions, this.#modes, this.#currentModeId, mode, {
					allowGenericMode: options.allowGenericMode,
				});
				if (!target) return;
				if (target.currentValue === target.value && !this.#permissionUnanswered) {
					this.#permissionConfirmedMode = mode;
					this.#permissionFailedMode = undefined;
					applied = true;
					return;
				}
				try {
					if (target.kind === "config") {
						const gen = this.#configGeneration;
						const selected = await withTimeoutAndAbort(
							activeConnection.setSessionConfigOption({
								sessionId: activeSessionId,
								configId: target.configId,
								value: target.value,
							}),
							timeoutMs,
							options.signal,
							() => new AcpDriverError("timeout", `setting permission mode "${mode}" timed out`),
							() => new AcpDriverError("unavailable", `setting permission mode "${mode}" aborted`),
						);
						if (Array.isArray(selected.configOptions) && selected.configOptions.length > 0) {
							const echoed = selected.configOptions.find(
								(option): option is Extract<SessionConfigOption, { type: "select" }> =>
									option.type === "select" && option.id === target.configId,
							);
							if (!echoed || echoed.currentValue !== target.value) {
								this.#permissionUnanswered = true;
								if (version === this.#permissionPickVersion) {
									this.#permissionFailedMode = mode;
								}
								return;
							}
							if (gen === this.#configGeneration) {
								this.#configOptions = selected.configOptions;
							}
						}
						this.#permissionTrackedConfigId = target.configId;
						this.#permissionTrackedViaModes = false;
						if (target.configId.toLowerCase() === "mode") {
							this.#currentModeId = target.value;
						}
					} else {
						await withTimeoutAndAbort(
							activeConnection.setSessionMode({ sessionId: activeSessionId, modeId: target.value }),
							timeoutMs,
							options.signal,
							() => new AcpDriverError("timeout", `setting permission mode "${mode}" timed out`),
							() => new AcpDriverError("unavailable", `setting permission mode "${mode}" aborted`),
						);
						this.#currentModeId = target.value;
						this.#permissionTrackedViaModes = true;
						this.#permissionTrackedConfigId = undefined;
					}
					if (version !== this.#permissionPickVersion) {
						return;
					}
					this.#permissionUnanswered = false;
					this.#permissionFailedMode = undefined;
					this.#permissionConfirmedMode = mode;
					applied = true;
				} catch (error) {
					const isProtocolRefusal =
						!(error instanceof AcpDriverError) && typeof (error as { code?: unknown } | null)?.code === "number";
					if (!isProtocolRefusal) {
						// Transport / timeout failure: the write may still land later, stay fail-closed until restart.
						this.#permissionUnanswered = true;
					}
					if (version === this.#permissionPickVersion) {
						this.#permissionFailedMode = mode;
					}
				}
			})
			.finally(() => {
				if (this.#permissionInFlightCount > 0) this.#permissionInFlightCount--;
			});
		this.#permissionWriteChain = run.catch(() => undefined);
		await run;
		return applied;
	}

	/** Change the live session's effort; `undefined` resets the engine default
	 *  when the engine offers its `default` marker. Returns false when no
	 *  effort option exists or the value is not offered. */
	async setEffort(effort: string | undefined): Promise<boolean> {
		const connection = this.#connection;
		const sessionId = this.#sessionId;
		if (!connection || !sessionId) return false;
		const option = findAcpEffortOption(this.#configOptions);
		if (!option) return false;
		const flatOptions = flattenSessionConfigSelectOptions(option.options);
		const wanted =
			effort?.trim() || (flatOptions.some(candidate => candidate.value === "default") ? "default" : undefined);
		if (!wanted || !flatOptions.some(candidate => candidate.value === wanted)) return false;
		const gen = this.#configGeneration;
		try {
			const selected = await withTimeoutAndAbort(
				connection.setSessionConfigOption({ sessionId, configId: option.id, value: wanted }),
				HANDSHAKE_TIMEOUT_MS,
				undefined,
				() => new AcpDriverError("timeout", `setting effort "${wanted}" timed out`),
				() => new AcpDriverError("unavailable", `setting effort "${wanted}" aborted`),
			);
			if (
				gen === this.#configGeneration &&
				Array.isArray(selected.configOptions) &&
				selected.configOptions.length > 0
			) {
				this.#configOptions = selected.configOptions;
			}
			return true;
		} catch {
			return false;
		}
	}

	/** Close the session and release the pooled lease (or terminate the owned process). Never throws. */
	async dispose(options: { skipCancelGrace?: boolean } = {}): Promise<void> {
		if (this.#disposing) return this.#disposing;
		const proc = this.#proc;
		const lease = this.#lease;
		const activePrompt = this.#activePrompt;
		const connection = this.#connection;
		const sessionId = this.#sessionId;
		if (this.#activeTurnAbort && !this.#activeTurnAbort.signal.aborted) {
			this.#activeTurnAbort.abort();
		}
		this.#proc = undefined;
		this.#lease = undefined;
		this.#connection = undefined;
		this.#sessionId = undefined;
		this.#initializeInfo = undefined;
		this.#configOptions = [];
		this.#modes = undefined;
		this.#sessionModels = [];
		this.#initialModelId = undefined;
		this.#currentModelId = undefined;
		this.#currentModeId = undefined;
		this.#instructionsSent = false;
		this.#resumed = false;
		this.#suppressingLoadReplay = false;
		this.#activePrompt = undefined;
		this.#activeTurnAbort = undefined;
		this.#permissionPickVersion++;
		this.#permissionLatestPick = undefined;
		this.#permissionConfirmedMode = undefined;
		this.#permissionFailedMode = undefined;
		this.#permissionInFlightCount = 0;
		this.#permissionUnanswered = false;
		this.#permissionTrackedConfigId = undefined;
		this.#permissionTrackedViaModes = false;
		if (!proc && !lease) return;
		const run = (async () => {
			if (!options.skipCancelGrace && activePrompt && connection && sessionId) {
				await connection.cancel({ sessionId }).catch(() => {});
				await waitForSettle(activePrompt, PROMPT_CANCEL_GRACE_MS);
			}
			if (lease) {
				if (
					connection &&
					sessionId &&
					this.supportsChildSessionClose &&
					typeof connection.closeSession === "function"
				) {
					let closeTimer: ReturnType<typeof setTimeout> | undefined;
					await Promise.race([
						Promise.resolve(connection.closeSession({ sessionId })).catch(() => {}),
						new Promise<void>(resolve => {
							closeTimer = setTimeout(resolve, 500);
							closeTimer.unref?.();
						}),
					]).finally(() => {
						if (closeTimer !== undefined) clearTimeout(closeTimer);
					});
				}
				if (sessionId) lease.unbindSession(sessionId);
				await lease.release().catch(() => {});
				return;
			}
			if (!proc) return;
			if (proc.stdin && typeof proc.stdin !== "number") {
				try {
					proc.stdin.end();
				} catch {
					// already closed
				}
			}
			await terminateChildProcess(proc, 1_500);
		})().finally(() => {
			if (this.#disposing === run) this.#disposing = undefined;
		});
		this.#disposing = run;
		return run;
	}

	async #sendSetModelRpc(connection: ClientSideConnection, sessionId: string, modelId: string): Promise<void> {
		const connLike = connection as unknown as {
			request?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
			unstable_setSessionModel?: (params: { sessionId: string; modelId: string }) => Promise<unknown>;
		};
		if (typeof connLike.unstable_setSessionModel === "function") {
			await connLike.unstable_setSessionModel({ sessionId, modelId });
			return;
		}
		if (typeof connLike.request === "function") {
			await connLike.request("session/set_model", { sessionId, modelId });
			return;
		}
		throw new AcpDriverError("unavailable", `ACP connection does not support session/set_model`);
	}

	#requireConnection(): ClientSideConnection {
		if (!this.#connection) {
			throw new AcpDriverError("unavailable", `local agent "${this.#spec.id}" is not started`);
		}
		return this.#connection;
	}

	#assertAlive(): void {
		if (this.exited) {
			throw new AcpDriverError(
				"exited",
				`local agent "${this.#spec.id}" already exited (code ${this.#proc?.exitCode ?? "?"})${this.stderrTail.trim() ? `: ${this.stderrTail.trim().slice(-500)}` : ""}`,
			);
		}
	}
}

async function withTimeoutAndAbort<T>(
	work: Promise<T>,
	ms: number,
	signal: AbortSignal | undefined,
	makeTimeoutError: () => AcpDriverError,
	makeAbortError: () => AcpDriverError,
): Promise<T> {
	if (signal?.aborted) throw makeAbortError();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let onAbort: (() => void) | undefined;
	const race: Array<Promise<T>> = [work];
	race.push(
		new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(makeTimeoutError()), ms);
		}),
	);
	if (signal) {
		race.push(
			new Promise<never>((_resolve, reject) => {
				onAbort = () => reject(makeAbortError());
				signal.addEventListener("abort", onAbort, { once: true });
			}),
		);
	}
	try {
		return await Promise.race(race);
	} finally {
		if (timer) clearTimeout(timer);
		if (signal && onAbort) signal.removeEventListener("abort", onAbort);
	}
}
