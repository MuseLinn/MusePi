/**
 * `run_code` — the code-mode execution channel for bot sessions.
 *
 * A bot whose code mode resolves non-off (`bots.codeMode` tiers, see
 * bots/lane-policy.ts `resolveBotCodeMode`) gets this tool installed; the
 * script runs on the eval JS backend and calls session tools from inside
 * via `await tools.<name>(args)` (alias of the prelude's `tool` proxy).
 *
 * This is the hybrid channel: direct tool calls keep working exactly as
 * before. Tier assembly lives in session/session-tools.ts
 * (`directToolNamesForMode` below is the single source): hybrid = direct
 * set untouched; script = the allowlist tools leave the direct set;
 * code-only = direct set is run_code alone and the bridge lets every
 * registered tool through. Two mappings are kept deliberately separate (W347):
 * - the `bots.codeMode` tier is call shape only — this channel opens when
 *   the resolution is non-off, threaded into the session as `codeMode`
 *   by the daemon host;
 * - the bot-lane denylist is unconditional lane policy (lane-policy),
 *   unchanged by this tool's existence.
 *
 * Inner calls are NOT a side door: they dispatch through the same
 * session tool registry the agent loop uses, i.e. the same
 * ExtensionToolWrapper approval gate (with this call's context, outer
 * approval markers stripped — see eval/js/tool-bridge.ts), the same
 * in-tool sandbox/workspace boundaries (tools read session settings at
 * execute time), and the same result normalization. On top of that, this
 * channel adds an allowlist gate at the bridge: only the program tools
 * below (plus any `mcp__*`) are callable from scripts; everything else —
 * including the eval-internal bridges — must be called directly.
 *
 * Audit: every inner call emits a status event through the bridge; those
 * events land in this tool result's `details.statusEvents`, persisted
 * with the tool-result message in the session log.
 */

import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolContext, AgentToolResult, AgentToolUpdateCallback } from "@musepi/pi-agent-core";
import { toolWireSchema } from "@musepi/pi-ai/utils/schema";
import type { BotCodeMode } from "../bots/store";
import { jsBackend } from "../eval";
import type { ExecutorBackend, ExecutorBackendResult } from "../eval/backend";
import { EVAL_TIMEOUT_PAUSE_OP, EVAL_TIMEOUT_RESUME_OP } from "../eval/bridge-timeout";
import { IdleTimeout } from "../eval/idle-timeout";
import { EVAL_SUBCALL_OP, type WireSubCallResult } from "../eval/js/tool-bridge";
import { defaultEvalSessionId } from "../eval/session-id";
import type { EvalStatusEvent } from "../eval/types";
import runCodeDescription from "../prompts/tools/run_code.md" with { type: "text" };
import type { ToolSession } from "./contract";
import { resolveEvalBackends } from "./eval-backends";
import type { OutputMeta } from "./output-meta";
import { callableRunCodeToolNames, RUN_CODE_ALLOWLIST_SET } from "./run-code-callable";
import { renderRunCodeToolsDeclaration, type RunCodeToolSignatureSource } from "./run-code-signatures";
import { ToolAbortError, ToolError } from "./tool-errors";
import { toolResult } from "./tool-result";
import { clampTimeout, TOOL_TIMEOUTS } from "./tool-timeouts";

export { directToolNamesForMode, RUN_CODE_TOOL_ALLOWLIST } from "./run-code-callable";

export { RUN_CODE_ALLOWLIST_SET };

/** Model-facing result cap, in Unicode code points (not UTF-16 units, not
 *  bytes): astral characters count once. Keeps head + tail so trailing error
 *  stacks and final summaries survive truncation. */
export const RUN_CODE_MAX_CODEPOINTS = 8000;
/** Cap persisted statusEvents per run_code call so large loops never bloat session JSONL. */
export const RUN_CODE_MAX_STATUS_EVENTS = 250;
const RUN_CODE_STATUS_HEAD_KEEP = 50;
const RUN_CODE_STATUS_TAIL_KEEP = RUN_CODE_MAX_STATUS_EVENTS - RUN_CODE_STATUS_HEAD_KEEP;
const RUN_CODE_UPDATE_THROTTLE_MS = 100;

export function truncateRunCodeOutput(
	text: string,
	maxCodePoints: number = RUN_CODE_MAX_CODEPOINTS,
): { text: string; truncated: boolean; totalCodePoints: number } {
	const codePoints = [...text];
	if (codePoints.length <= maxCodePoints) {
		return { text, truncated: false, totalCodePoints: codePoints.length };
	}
	const headCount = Math.ceil(maxCodePoints * 0.6);
	const tailCount = Math.max(0, maxCodePoints - headCount);
	const head = codePoints.slice(0, headCount).join("");
	const tail = tailCount > 0 ? codePoints.slice(-tailCount).join("") : "";
	const omitted = codePoints.length - headCount - tailCount;
	return {
		text: `${head}\n…[run_code output truncated: omitted ${omitted} of ${codePoints.length} code points (showing head ${headCount} + tail ${tailCount})]…\n${tail}`,
		truncated: true,
		totalCodePoints: codePoints.length,
	};
}

function upsertStatusEventList(events: EvalStatusEvent[], event: EvalStatusEvent): void {
	const callId = typeof event.toolCallId === "string" ? event.toolCallId : "";
	if (callId) {
		const idx = events.findIndex(item => item.toolCallId === callId);
		if (idx >= 0) {
			events[idx] = { ...events[idx], ...event };
			return;
		}
	}
	events.push(event);
}

function capStatusEvents(events: readonly EvalStatusEvent[]): { events: EvalStatusEvent[]; total: number } {
	if (events.length <= RUN_CODE_MAX_STATUS_EVENTS) {
		return { events: [...events], total: events.length };
	}
	return {
		events: [...events.slice(0, RUN_CODE_STATUS_HEAD_KEEP), ...events.slice(-RUN_CODE_STATUS_TAIL_KEEP)],
		total: events.length,
	};
}

const runCodeSchema = type({
	code: type("string").describe(
		'JavaScript/TypeScript to run. Top-level await is available. Call session tools with await tools.<name>(<args>) — e.g. await tools.bash({ command: "ls" }). The callable tools for this session and their parameter signatures are declared at the end of this tool description. Inner calls go through the same approval prompts as direct calls.',
	),
	"title?": type("string").describe('short label shown in transcript (e.g. "scan repo")'),
	"timeout?": type("number").describe(
		`timeout for this run in seconds; 0 disables the timeout. Defaults to ${TOOL_TIMEOUTS.run_code.default}s.`,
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
	truncated?: boolean;
	totalCodePoints?: number;
	exitCode?: number;
	durationMs?: number;
	statusEvents?: EvalStatusEvent[];
	totalStatusEvents?: number;
	subCalls?: RunCodeSubCallRecord[];
	isError?: boolean;
};

export interface RunCodeToolOptions {
	/** Backend override for tests; defaults to the eval JS backend. */
	backend?: ExecutorBackend;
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

	constructor(
		private readonly session: ToolSession | null,
		options?: RunCodeToolOptions,
	) {
		this.#backend = options?.backend ?? jsBackend;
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
				? "[CODE-ONLY MODE] `run_code` is the ONLY direct tool in this session. Never emit direct tool calls for any other tool name — always invoke them inside `run_code` via `await tools.<name>(args)` using the exact signatures below.\n\n"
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

	#signatureSources(mode: BotCodeMode | undefined): RunCodeToolSignatureSource[] {
		const session = this.session;
		if (!session) return [];
		const callable = this.#callableNames(mode);
		if (!callable) return [];
		const sources: RunCodeToolSignatureSource[] = [];
		for (const name of callable) {
			const tool = session.getToolByName?.(name) ?? session.toolRegistry?.get(name);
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
		if (!this.session.codeMode || this.session.codeMode === "off") {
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

		const rawTimeout = params.timeout ?? TOOL_TIMEOUTS.run_code.default;
		const timeoutMs =
			rawTimeout === 0 ? 0 : clampTimeout("run_code", rawTimeout, session.settings.get("tools.maxTimeout")) * 1000;
		const idle = timeoutMs > 0 ? new IdleTimeout(timeoutMs) : undefined;
		const combinedSignal = signal && idle ? AbortSignal.any([signal, idle.signal]) : (signal ?? idle?.signal);
		const statusEvents: EvalStatusEvent[] = [];
		const collectedSubCalls: RunCodeSubCallRecord[] = [];
		const startedAt = Date.now();
		const callableNames = this.#callableNames(session.codeMode);
		let lastUpdateAt = 0;
		let updateTimer: NodeJS.Timeout | undefined;
		const emitProgress = (force = false): void => {
			if (!onUpdate) return;
			const now = Date.now();
			const dispatch = (): void => {
				lastUpdateAt = Date.now();
				const capped = capStatusEvents(statusEvents);
				onUpdate({
					content: [{ type: "text", text: "" }],
					details: {
						durationMs: Date.now() - startedAt,
						statusEvents: capped.events,
						...(capped.total > capped.events.length ? { totalStatusEvents: capped.total } : {}),
						subCalls: collectedSubCalls.map(item => ({ ...item })),
					},
				});
			};
			if (force || now - lastUpdateAt >= RUN_CODE_UPDATE_THROTTLE_MS) {
				if (updateTimer) {
					clearTimeout(updateTimer);
					updateTimer = undefined;
				}
				dispatch();
				return;
			}
			if (!updateTimer) {
				updateTimer = setTimeout(
					() => {
						updateTimer = undefined;
						dispatch();
					},
					Math.max(0, RUN_CODE_UPDATE_THROTTLE_MS - (now - lastUpdateAt)),
				);
				updateTimer.unref?.();
			}
		};
		let result: ExecutorBackendResult;
		try {
			result = await this.#backend.execute(params.code, {
				cwd: session.cwd,
				sessionId: session.getEvalSessionId?.() ?? defaultEvalSessionId(session),
				sessionFile: session.getSessionFile?.() ?? undefined,
				kernelOwnerId: session.getEvalKernelOwnerId?.() ?? undefined,
				signal: combinedSignal,
				session,
				context: ctx,
				// code-only: every enabled session tool callable from the script
				// (internal bridges still refuse in the bridge); hybrid/script:
				// the program-tools allowlist above.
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
						const idx = collectedSubCalls.findIndex(item => item.toolCallId === toolCallId);
						if (phase === "start") {
							const next: RunCodeSubCallRecord = {
								toolCallId,
								name,
								args: event.args,
								startedAt: subStartedAt,
								running: true,
							};
							if (idx >= 0) collectedSubCalls[idx] = next;
							else collectedSubCalls.push(next);
						} else if (phase === "update") {
							const partialResult = event.partialResult as WireSubCallResult | undefined;
							const existing = idx >= 0 ? collectedSubCalls[idx] : undefined;
							const next: RunCodeSubCallRecord = {
								toolCallId,
								name,
								args: existing?.args ?? event.args,
								startedAt: existing?.startedAt ?? subStartedAt,
								running: true,
								...(partialResult ? { partialResult } : {}),
							};
							if (idx >= 0) collectedSubCalls[idx] = next;
							else collectedSubCalls.push(next);
						} else if (phase === "done") {
							const subResult = event.result as WireSubCallResult | undefined;
							const existing = idx >= 0 ? collectedSubCalls[idx] : undefined;
							const next: RunCodeSubCallRecord = {
								toolCallId,
								name,
								args: existing?.args ?? event.args,
								startedAt: existing?.startedAt ?? subStartedAt,
								running: false,
								...(subResult ? { result: subResult } : {}),
							};
							if (idx >= 0) collectedSubCalls[idx] = next;
							else collectedSubCalls.push(next);
						}
						emitProgress(phase === "start" || phase === "done");
						return;
					}
					upsertStatusEventList(statusEvents, event);
					emitProgress(statusEvents.length === 1);
				},
			});
		} finally {
			if (updateTimer) {
				clearTimeout(updateTimer);
				updateTimer = undefined;
			}
			idle?.dispose();
		}

		const settledStatusEvents = statusEvents.map(event =>
			event.status === "running" ? { ...event, status: "done", ok: event.ok !== false } : event,
		);
		const cappedStatus = capStatusEvents(settledStatusEvents);
		const settledSubCalls = collectedSubCalls.map(item => (item.running ? { ...item, running: false } : item));
		const { text, truncated, totalCodePoints } = truncateRunCodeOutput(result.output);
		const failed = result.cancelled || (result.exitCode !== undefined && result.exitCode !== 0);
		const details: RunCodeToolDetails = {
			...(truncated ? { truncated } : {}),
			totalCodePoints,
			exitCode: result.exitCode,
			durationMs: Date.now() - startedAt,
			...(cappedStatus.events.length > 0 ? { statusEvents: cappedStatus.events } : {}),
			...(cappedStatus.total > cappedStatus.events.length ? { totalStatusEvents: cappedStatus.total } : {}),
			...(settledSubCalls.length > 0 ? { subCalls: settledSubCalls } : {}),
			...(failed ? { isError: true } : {}),
		};
		const builder = toolResult<RunCodeToolDetails>(details).content([{ type: "text", text }]);
		if (failed) builder.error(true);
		return builder.done();
	}
}
