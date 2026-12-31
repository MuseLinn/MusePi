/**
 * `run_code` — the code-mode execution channel for bot sessions.
 *
 * A bot whose code mode resolves non-off (`bots.codeMode` tiers, see
 * bots/lane-policy.ts `resolveBotCodeMode`) gets this tool installed; the
 * script runs inside a pooled per-session QuickJS-ng WASM isolate under a
 * dedicated `:run_code` session key with zero host globals, calling session
 * tools via `await tools.<name>(args)`.
 *
 * Tier assembly lives in session/session-tools.ts (`directToolNamesForMode`
 * in run-code-callable.ts is the single source). The bot-lane denylist stays
 * unconditional lane policy (lane-policy), unchanged by this tool's existence.
 *
 * Inner calls dispatch through the same session tool registry the agent loop
 * uses (same ExtensionToolWrapper approval gate with outer approval markers
 * stripped, same in-tool sandbox boundaries, same result normalization). Every
 * inner call emits status events persisted in `details.statusEvents`.
 */

import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolContext, AgentToolResult, AgentToolUpdateCallback } from "@musepi/pi-agent-core";
import { toolWireSchema } from "@musepi/pi-ai/utils/schema";
import type { BotCodeMode } from "../bots/store";
import type { ExecutorBackend, ExecutorBackendResult } from "../eval/backend";
import { toExecutorBackendResult } from "../eval/backend-helpers";
import { EVAL_TIMEOUT_PAUSE_OP, EVAL_TIMEOUT_RESUME_OP } from "../eval/bridge-timeout";
import { IdleTimeout } from "../eval/idle-timeout";
import { namespaceSessionId } from "../eval/js";
import { executeQuickJs } from "../eval/js/quickjs-sandbox";
import { EVAL_SUBCALL_OP, type WireSubCallResult } from "../eval/js/tool-bridge";
import { defaultEvalSessionId } from "../eval/session-id";
import type { EvalStatusEvent } from "../eval/types";
import runCodeDescription from "../prompts/tools/run_code.md" with { type: "text" };
import type { ToolSession } from "./contract";
import { resolveEvalBackends } from "./eval-backends";
import type { OutputMeta } from "./output-meta";
import { callableRunCodeToolNames, RUN_CODE_ALLOWLIST_SET } from "./run-code-callable";
import { dryRunValidateRunCode } from "./run-code-dry-run";
import { getRunCodeJobRegistry, type RunCodeJobHandle } from "./run-code-jobs";
import { RUN_CODE_MAX_CODEPOINTS, spillRunCodeOutputLog, truncateRunCodeOutput } from "./run-code-output";
import { preflightRunCode } from "./run-code-preflight";
import {
	jsonSchemaToTsType,
	renderRunCodeToolsDeclaration,
	type RunCodeToolSignatureSource,
} from "./run-code-signatures";
import { ToolAbortError, ToolError } from "./tool-errors";
import { toolResult } from "./tool-result";
import { clampTimeout, TOOL_TIMEOUTS } from "./tool-timeouts";

export { directToolNamesForMode, RUN_CODE_TOOL_ALLOWLIST } from "./run-code-callable";
export { RUN_CODE_ALLOWLIST_SET, RUN_CODE_MAX_CODEPOINTS, truncateRunCodeOutput };

/** Cap persisted statusEvents per run_code call so large loops never bloat session JSONL. */
export const RUN_CODE_MAX_STATUS_EVENTS = 250;
const RUN_CODE_STATUS_HEAD_KEEP = 50;
const RUN_CODE_STATUS_TAIL_KEEP = RUN_CODE_MAX_STATUS_EVENTS - RUN_CODE_STATUS_HEAD_KEEP;
/** Cap persisted visual subCalls per run_code call (head + tail). */
export const RUN_CODE_MAX_SUBCALLS = 64;
const RUN_CODE_SUBCALL_HEAD_KEEP = 16;
const RUN_CODE_SUBCALL_TAIL_KEEP = RUN_CODE_MAX_SUBCALLS - RUN_CODE_SUBCALL_HEAD_KEEP;
const RUN_CODE_UPDATE_THROTTLE_MS = 100;
const MAX_EVICTED_ID_MEMORY = 1024;

/** Derive an isolated eval session key so `run_code` never shares globals with direct `eval`. */
export function runCodeEvalSessionId(baseSessionId: string): string {
	return baseSessionId.endsWith(":run_code") ? baseSessionId : `${baseSessionId}:run_code`;
}

class BoundedRecordList<T> {
	readonly #head: T[] = [];
	readonly #tail: T[] = [];
	readonly #headKeep: number;
	readonly #tailKeep: number;
	readonly #keyOf: (item: T) => string;
	readonly #evictedIds = new Set<string>();
	#dropped = 0;
	#snapshot: T[] = [];
	#dirty = true;

	constructor(headKeep: number, tailKeep: number, keyOf: (item: T) => string) {
		this.#headKeep = headKeep;
		this.#tailKeep = tailKeep;
		this.#keyOf = keyOf;
	}

	get total(): number {
		return this.#head.length + this.#tail.length + this.#dropped;
	}

	get dropped(): number {
		return this.#dropped;
	}

	get hasItems(): boolean {
		return this.#head.length > 0 || this.#tail.length > 0;
	}

	upsert(item: T, merge?: (existing: T, incoming: T) => T): void {
		const id = this.#keyOf(item);
		if (id) {
			for (let i = 0; i < this.#head.length; i++) {
				if (this.#keyOf(this.#head[i]!) === id) {
					this.#head[i] = merge ? merge(this.#head[i]!, item) : item;
					this.#dirty = true;
					return;
				}
			}
			for (let i = 0; i < this.#tail.length; i++) {
				if (this.#keyOf(this.#tail[i]!) === id) {
					this.#tail[i] = merge ? merge(this.#tail[i]!, item) : item;
					this.#dirty = true;
					return;
				}
			}
			if (this.#evictedIds.has(id)) return;
		}
		if (this.#head.length < this.#headKeep) {
			this.#head.push(item);
		} else {
			if (this.#tail.length >= this.#tailKeep) {
				const evicted = this.#tail.shift()!;
				const evictedId = this.#keyOf(evicted);
				if (evictedId) {
					this.#evictedIds.add(evictedId);
					if (this.#evictedIds.size > MAX_EVICTED_ID_MEMORY) {
						const oldest = this.#evictedIds.values().next().value;
						if (oldest !== undefined) this.#evictedIds.delete(oldest);
					}
				}
				this.#dropped++;
			}
			this.#tail.push(item);
		}
		this.#dirty = true;
	}

	mapInPlace(transform: (item: T) => T): void {
		let changed = false;
		for (let i = 0; i < this.#head.length; i++) {
			const next = transform(this.#head[i]!);
			if (next !== this.#head[i]) {
				this.#head[i] = next;
				changed = true;
			}
		}
		for (let i = 0; i < this.#tail.length; i++) {
			const next = transform(this.#tail[i]!);
			if (next !== this.#tail[i]) {
				this.#tail[i] = next;
				changed = true;
			}
		}
		if (changed) this.#dirty = true;
	}

	snapshot(): T[] {
		if (this.#dirty) {
			this.#snapshot = [...this.#head, ...this.#tail];
			this.#dirty = false;
		}
		return this.#snapshot;
	}
}

function finalizeSubCall(item: RunCodeSubCallRecord): RunCodeSubCallRecord {
	if (!item.running && item.partialResult === undefined) return item;
	const { partialResult: _stalePartial, ...rest } = item;
	return { ...rest, running: false };
}

const runCodeSchema = type({
	code: type("string").describe(
		'JavaScript/TypeScript to run. Top-level await is available. Call session tools with await tools.<name>(<args>) — e.g. await tools.bash({ command: "ls" }). The callable tools for this session and their parameter signatures are declared at the end of this tool description. Inner calls go through the same approval prompts as direct calls.',
	),
	"title?": type("string").describe('short label shown in transcript (e.g. "scan repo")'),
	"timeout?": type("number").describe(
		`timeout for this run in seconds; 0 disables the timeout. Defaults to ${TOOL_TIMEOUTS.run_code.default}s.`,
	),
	"background?": type("boolean").describe(
		"Run asynchronously and return immediately with a scriptId; manage with wait_for_script.",
	),
});

export type RunCodeToolParams = typeof runCodeSchema.infer;

export type RunCodeSubCallRecord = {
	toolCallId: string;
	name: string;
	args: unknown;
	startedAt: number;
	running?: boolean;
	partialResult?: WireSubCallResult;
	result?: WireSubCallResult;
};

export type RunCodeToolDetails = {
	meta?: OutputMeta;
	scriptId?: string;
	background?: boolean;
	outputLogPath?: string;
	truncated?: boolean;
	totalCodePoints?: number;
	exitCode?: number;
	durationMs?: number;
	statusEvents?: EvalStatusEvent[];
	totalStatusEvents?: number;
	subCalls?: RunCodeSubCallRecord[];
	totalSubCalls?: number;
	droppedSubCalls?: number;
	preflightError?: string;
	isError?: boolean;
};

const quickJsRunCodeBackend: ExecutorBackend = {
	id: "js",
	label: "JavaScript (QuickJS-ng)",
	highlightLang: "javascript",
	async isAvailable(): Promise<boolean> {
		return true;
	},
	async execute(code, opts): Promise<ExecutorBackendResult> {
		const result = await executeQuickJs(code, {
			cwd: opts.cwd,
			idleTimeoutMs: opts.idleTimeoutMs,
			signal: opts.signal,
			sessionId: namespaceSessionId(opts.sessionId),
			kernelOwnerId: opts.kernelOwnerId,
			sessionFile: opts.sessionFile,
			reset: opts.reset,
			onChunk: opts.onChunk,
			onStatus: opts.onStatus,
			session: opts.session,
			context: opts.context,
			toolAllowlist: opts.toolAllowlist,
			toolAllowAll: opts.toolAllowAll,
			toolEnabledNames: opts.toolEnabledNames,
			restrictHostAccess: opts.restrictHostAccess,
			allowToolBridge: opts.allowToolBridge,
		});
		return toExecutorBackendResult(result);
	},
};

export interface RunCodeToolOptions {
	/** Backend override for tests; defaults to the pooled QuickJS-ng WASM sandbox. */
	backend?: ExecutorBackend;
	/** Explicit spill-log directory override for tests. */
	logDir?: string;
	/** Override the 500ms taint-tracked dry-run oracle (defaults to true on QuickJS backend). */
	enableDryRun?: boolean;
}

interface RunExecutionOutcome {
	text: string;
	outputLogPath?: string;
	truncated: boolean;
	totalCodePoints: number;
	exitCode?: number;
	durationMs: number;
	statusEvents: EvalStatusEvent[];
	totalStatusEvents: number;
	subCalls: RunCodeSubCallRecord[];
	totalSubCalls: number;
	droppedSubCalls: number;
	failed: boolean;
	cancelled: boolean;
	error?: string;
}

export class RunCodeTool implements AgentTool<typeof runCodeSchema> {
	readonly name = "run_code";
	readonly label = "Run Code";
	/** Same tier as `eval`: arbitrary code execution, gated accordingly. */
	readonly approval = "exec" as const;
	readonly strict = true;
	readonly concurrency = "exclusive";
	readonly parameters = runCodeSchema;

	readonly #backend: ExecutorBackend;
	readonly #logDir: string | undefined;
	readonly #enableDryRun: boolean;

	constructor(
		private readonly session: ToolSession | null,
		options?: RunCodeToolOptions,
	) {
		this.#backend = options?.backend ?? quickJsRunCodeBackend;
		this.#logDir = options?.logDir;
		this.#enableDryRun = options?.enableDryRun ?? options?.backend === undefined;
	}

	/** Static prose plus this session's callable-tool signatures; recomputed
	 *  lazily so tool enable/disable and plugin/MCP changes show up on the next
	 *  request without rebuilding the tool instance. */
	get description(): string {
		const base = runCodeDescription.trim();
		const mode = this.session?.codeMode;
		if (!this.session || !mode || mode === "off") return base;
		const modeBanner =
			mode === "code-only"
				? "[CODE-ONLY MODE] `run_code` is the primary direct tool in this session (alongside `wait_for_script` for background scripts, and `orchestrator_handoff`/`orchestrator_replan` when Orchestrator mode is active). Never emit direct tool calls for any other tool name — always invoke them inside `run_code` via `await tools.<name>(args)` using the exact signatures below.\n\n"
				: "";
		const sources = this.#signatureSources(mode);
		if (sources.length === 0) return `${modeBanner}${base}`;
		const declaration = renderRunCodeToolsDeclaration(sources);
		return declaration ? `${modeBanner}${base}\n\n${declaration}` : `${modeBanner}${base}`;
	}

	#callableNames(mode: BotCodeMode | undefined): Set<string> | undefined {
		if (!mode || mode === "off") return undefined;
		const enabled = this.session?.getEnabledToolNames?.();
		if (enabled === undefined) return undefined;
		return new Set(callableRunCodeToolNames(enabled, mode));
	}

	#lookupTool(name: string) {
		return this.session?.getToolByName?.(name) ?? this.session?.toolRegistry?.get(name);
	}

	#signatureFor(name: string): string | undefined {
		const tool = this.#lookupTool(name);
		if (!tool) return undefined;
		try {
			const sig = jsonSchemaToTsType(toolWireSchema(tool), { maxDepth: 4, indent: 0 });
			return sig && sig !== "unknown" && sig.length <= 600 ? sig : undefined;
		} catch {
			return undefined;
		}
	}

	#signatureSources(mode: BotCodeMode | undefined): RunCodeToolSignatureSource[] {
		const session = this.session;
		if (!session) return [];
		const callable = this.#callableNames(mode);
		if (!callable) return [];
		const sources: RunCodeToolSignatureSource[] = [];
		for (const name of callable) {
			const tool = this.#lookupTool(name);
			if (!tool) continue;
			let parameters: unknown;
			try {
				parameters = toolWireSchema(tool);
			} catch {
				parameters = undefined;
			}
			sources.push({ name, parameters });
		}
		return sources;
	}

	async #runScript(options: {
		session: ToolSession;
		scriptId: string;
		code: string;
		timeoutMs: number;
		callableNames: Set<string> | undefined;
		signal: AbortSignal | undefined;
		onUpdate?: AgentToolUpdateCallback;
		ctx?: AgentToolContext;
		job?: RunCodeJobHandle;
	}): Promise<RunExecutionOutcome> {
		const { session, scriptId, code, timeoutMs, callableNames, signal, onUpdate, ctx, job } = options;
		const idle = timeoutMs > 0 ? new IdleTimeout(timeoutMs) : undefined;
		const combinedSignal = signal && idle ? AbortSignal.any([signal, idle.signal]) : (signal ?? idle?.signal);
		const statusEvents = new BoundedRecordList<EvalStatusEvent>(
			RUN_CODE_STATUS_HEAD_KEEP,
			RUN_CODE_STATUS_TAIL_KEEP,
			event => (typeof event.toolCallId === "string" ? event.toolCallId : ""),
		);
		const subCalls = new BoundedRecordList<RunCodeSubCallRecord>(
			RUN_CODE_SUBCALL_HEAD_KEEP,
			RUN_CODE_SUBCALL_TAIL_KEEP,
			item => item.toolCallId,
		);
		const startedAt = job?.startedAt ?? Date.now();
		let lastUpdateAt = 0;
		let updateTimer: NodeJS.Timeout | undefined;
		let dirty = false;

		const emitSnapshot = (): void => {
			if (!dirty) return;
			dirty = false;
			lastUpdateAt = Date.now();
			const statusSnapshot = statusEvents.snapshot();
			const totalStatusEvents = statusEvents.total;
			const subCallSnapshot = subCalls.snapshot();
			const totalSubCalls = subCalls.total;
			const droppedSubCalls = subCalls.dropped;
			if (job) {
				job.update({
					...(statusSnapshot.length > 0 ? { statusEvents: statusSnapshot } : {}),
					...(totalStatusEvents > statusSnapshot.length ? { totalStatusEvents } : {}),
					...(subCallSnapshot.length > 0 ? { subCalls: subCallSnapshot } : {}),
					...(totalSubCalls > subCallSnapshot.length ? { totalSubCalls, droppedSubCalls } : {}),
				});
			}
			if (!onUpdate) return;
			onUpdate({
				content: [{ type: "text", text: "" }],
				details: {
					scriptId,
					durationMs: Date.now() - startedAt,
					...(statusSnapshot.length > 0 ? { statusEvents: statusSnapshot } : {}),
					...(totalStatusEvents > statusSnapshot.length ? { totalStatusEvents } : {}),
					...(subCallSnapshot.length > 0 ? { subCalls: subCallSnapshot } : {}),
					...(totalSubCalls > subCallSnapshot.length ? { totalSubCalls, droppedSubCalls } : {}),
				},
			});
		};

		const scheduleProgress = (force = false): void => {
			dirty = true;
			if (!onUpdate && !job) return;
			const now = Date.now();
			if (force || now - lastUpdateAt >= RUN_CODE_UPDATE_THROTTLE_MS) {
				if (updateTimer) {
					clearTimeout(updateTimer);
					updateTimer = undefined;
				}
				emitSnapshot();
				return;
			}
			if (!updateTimer) {
				updateTimer = setTimeout(
					() => {
						updateTimer = undefined;
						emitSnapshot();
					},
					Math.max(0, RUN_CODE_UPDATE_THROTTLE_MS - (now - lastUpdateAt)),
				);
				updateTimer.unref?.();
			}
		};

		const baseSessionId = session.getEvalSessionId?.() ?? defaultEvalSessionId(session);
		let result: ExecutorBackendResult;
		try {
			result = await this.#backend.execute(code, {
				cwd: session.cwd,
				sessionId: job ? `${runCodeEvalSessionId(baseSessionId)}:${scriptId}` : runCodeEvalSessionId(baseSessionId),
				sessionFile: session.getSessionFile?.() ?? undefined,
				kernelOwnerId: session.getEvalKernelOwnerId?.() ?? undefined,
				signal: combinedSignal,
				session,
				context: ctx,
				restrictHostAccess: true,
				allowToolBridge: true,
				...(session.codeMode === "code-only" ? { toolAllowAll: true } : { toolAllowlist: RUN_CODE_ALLOWLIST_SET }),
				...(callableNames ? { toolEnabledNames: callableNames } : {}),
				idleTimeoutMs: timeoutMs > 0 ? timeoutMs : undefined,
				reset: false,
				onChunk: () => undefined,
				onStatus: event => {
					if (event.op === EVAL_TIMEOUT_PAUSE_OP) {
						idle?.pause();
						return;
					}
					if (event.op === EVAL_TIMEOUT_RESUME_OP) {
						idle?.resume();
						return;
					}
					if (event.op === EVAL_SUBCALL_OP) {
						const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
						const name = typeof event.name === "string" ? event.name : "";
						const phase = typeof event.phase === "string" ? event.phase : "";
						if (!toolCallId || !name) return;
						const subStartedAt = typeof event.startedAt === "number" ? event.startedAt : Date.now();
						if (phase === "start") {
							subCalls.upsert({
								toolCallId,
								name,
								args: event.args,
								startedAt: subStartedAt,
								running: true,
							});
						} else if (phase === "update") {
							const partialResult = event.partialResult as WireSubCallResult | undefined;
							subCalls.upsert(
								{
									toolCallId,
									name,
									args: event.args,
									startedAt: subStartedAt,
									running: true,
									...(partialResult ? { partialResult } : {}),
								},
								(existing, incoming) => {
									if (existing.running === false) return existing;
									return {
										toolCallId,
										name,
										args: existing.args ?? incoming.args,
										startedAt: existing.startedAt ?? incoming.startedAt,
										running: true,
										...(incoming.partialResult ? { partialResult: incoming.partialResult } : {}),
									};
								},
							);
						} else if (phase === "done") {
							const subResult = event.result as WireSubCallResult | undefined;
							subCalls.upsert(
								{
									toolCallId,
									name,
									args: event.args,
									startedAt: subStartedAt,
									running: false,
									...(subResult ? { result: subResult } : {}),
								},
								(existing, incoming) => ({
									toolCallId,
									name,
									args: existing.args ?? incoming.args,
									startedAt: existing.startedAt ?? incoming.startedAt,
									running: false,
									...(incoming.result ? { result: incoming.result } : {}),
								}),
							);
						} else {
							return;
						}
						scheduleProgress(phase === "start" || phase === "done");
						return;
					}
					statusEvents.upsert(event, (existing, incoming) => ({ ...existing, ...incoming }));
					scheduleProgress(statusEvents.total === 1);
				},
			});
		} finally {
			if (updateTimer) {
				clearTimeout(updateTimer);
				updateTimer = undefined;
			}
			idle?.dispose();
		}

		statusEvents.mapInPlace(event =>
			event.status === "running" ? { ...event, status: "done", ok: event.ok !== false } : event,
		);
		subCalls.mapInPlace(finalizeSubCall);
		const preTrunc = truncateRunCodeOutput(result.output);
		let outputLogPath: string | undefined;
		let text = preTrunc.text;
		if (preTrunc.truncated) {
			outputLogPath = await spillRunCodeOutputLog(result.output, {
				session,
				scriptId,
				logDir: this.#logDir,
			});
			if (outputLogPath) {
				text = truncateRunCodeOutput(result.output, RUN_CODE_MAX_CODEPOINTS, outputLogPath).text;
			}
		}
		const failed = result.cancelled || (result.exitCode !== undefined && result.exitCode !== 0);
		return {
			text,
			outputLogPath,
			truncated: preTrunc.truncated,
			totalCodePoints: preTrunc.totalCodePoints,
			exitCode: result.exitCode,
			durationMs: Date.now() - startedAt,
			statusEvents: statusEvents.snapshot(),
			totalStatusEvents: statusEvents.total,
			subCalls: subCalls.snapshot(),
			totalSubCalls: subCalls.total,
			droppedSubCalls: subCalls.dropped,
			failed,
			cancelled: result.cancelled,
			...(failed
				? {
						error: result.cancelled ? "Script cancelled." : `Script exited with code ${result.exitCode ?? 1}.`,
					}
				: {}),
		};
	}

	async execute(
		_toolCallId: string,
		params: RunCodeToolParams,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback,
		ctx?: AgentToolContext,
	): Promise<AgentToolResult<RunCodeToolDetails>> {
		if (!this.session) {
			throw new ToolError("run_code tool requires a session");
		}
		const mode = this.session.codeMode;
		if (!mode || mode === "off") {
			// Defense in depth: the factory only builds this tool for non-off
			// tiers, but a tool instance must never execute without the channel.
			throw new ToolError("run_code is not enabled for this session (code mode is off).");
		}
		if (!resolveEvalBackends(this.session).js) {
			throw new ToolError("JavaScript backend is disabled (PI_JS=0 or eval.js = false).");
		}
		const session = this.session;
		if (signal?.aborted) {
			throw new ToolAbortError();
		}
		session.assertEvalExecutionAllowed?.();

		const callableNames = this.#callableNames(mode);
		const preflight = await preflightRunCode(params.code, {
			mode,
			callableNames,
			getSignature: name => this.#signatureFor(name),
		});
		if (!preflight.ok) {
			const details: RunCodeToolDetails = {
				exitCode: 1,
				durationMs: 0,
				preflightError: preflight.error,
				isError: true,
			};
			return toolResult<RunCodeToolDetails>(details)
				.content([{ type: "text", text: preflight.error }])
				.error(true)
				.done();
		}

		if (this.#enableDryRun && /\btools?\b/.test(preflight.code)) {
			const schemas = new Map<string, unknown>();
			for (const source of this.#signatureSources(mode)) {
				if (source.parameters !== undefined) schemas.set(source.name, source.parameters);
			}
			const dryRun = await dryRunValidateRunCode(preflight.code, { schemas });
			if (!dryRun.ok) {
				const details: RunCodeToolDetails = {
					exitCode: 1,
					durationMs: 0,
					preflightError: dryRun.error,
					isError: true,
				};
				return toolResult<RunCodeToolDetails>(details)
					.content([{ type: "text", text: dryRun.error }])
					.error(true)
					.done();
			}
		}

		const rawTimeout = params.timeout ?? TOOL_TIMEOUTS.run_code.default;
		const timeoutMs =
			rawTimeout === 0 ? 0 : clampTimeout("run_code", rawTimeout, session.settings.get("tools.maxTimeout")) * 1000;
		const startInBackground = params.background ?? preflight.startInBackground;

		if (startInBackground) {
			const job = getRunCodeJobRegistry(session).register({ title: params.title });
			const execution = this.#runScript({
				session,
				scriptId: job.scriptId,
				code: preflight.code,
				timeoutMs,
				callableNames,
				signal: job.signal,
				ctx,
				job,
			})
				.then(outcome => {
					job.settle({
						status: outcome.failed ? "error" : "done",
						output: outcome.text,
						outputLogPath: outcome.outputLogPath,
						exitCode: outcome.exitCode,
						error: outcome.error,
						truncated: outcome.truncated,
						totalCodePoints: outcome.totalCodePoints,
						statusEvents: outcome.statusEvents,
						totalStatusEvents: outcome.totalStatusEvents,
						subCalls: outcome.subCalls,
						totalSubCalls: outcome.totalSubCalls,
						droppedSubCalls: outcome.droppedSubCalls,
					});
				})
				.catch(error => {
					const message = error instanceof Error ? error.message : String(error);
					job.settle({
						status: "error",
						output: message,
						exitCode: 1,
						error: message,
					});
				});
			void (session.trackEvalExecution?.(execution, new AbortController()) ?? execution);
			const details: RunCodeToolDetails = {
				scriptId: job.scriptId,
				background: true,
				durationMs: Math.max(0, Date.now() - job.startedAt),
			};
			const label = params.title ? ` (${params.title})` : "";
			return toolResult<RunCodeToolDetails>(details)
				.content([
					{
						type: "text",
						text: `Started background script ${job.scriptId}${label}. Use wait_for_script with scriptId "${job.scriptId}" to check status, wait for completion, or kill it.`,
					},
				])
				.done();
		}

		const scriptId = `sc-${crypto.randomUUID().slice(0, 12)}`;
		const outcome = await this.#runScript({
			session,
			scriptId,
			code: preflight.code,
			timeoutMs,
			callableNames,
			signal,
			onUpdate,
			ctx,
		});
		const details: RunCodeToolDetails = {
			scriptId,
			...(outcome.outputLogPath ? { outputLogPath: outcome.outputLogPath } : {}),
			...(outcome.truncated ? { truncated: outcome.truncated } : {}),
			totalCodePoints: outcome.totalCodePoints,
			exitCode: outcome.exitCode,
			durationMs: outcome.durationMs,
			...(outcome.statusEvents.length > 0 ? { statusEvents: outcome.statusEvents } : {}),
			...(outcome.totalStatusEvents > outcome.statusEvents.length
				? { totalStatusEvents: outcome.totalStatusEvents }
				: {}),
			...(outcome.subCalls.length > 0 ? { subCalls: outcome.subCalls } : {}),
			...(outcome.totalSubCalls > outcome.subCalls.length
				? { totalSubCalls: outcome.totalSubCalls, droppedSubCalls: outcome.droppedSubCalls }
				: {}),
			...(outcome.failed ? { isError: true } : {}),
		};
		const builder = toolResult<RunCodeToolDetails>(details).content([{ type: "text", text: outcome.text }]);
		if (outcome.failed) builder.error(true);
		return builder.done();
	}
}
