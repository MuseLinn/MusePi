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
 * registered tool through. Two mappings are kept deliberately separate:
 * - `bots.codeMode` non-off also lifts the bot-lane denylist (lane-policy) —
 *   that relief is unchanged by this tool's existence;
 * - the channel itself opens only when the same resolution is non-off,
 *   threaded into the session as `codeMode` by the daemon host.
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
import type { BotCodeMode } from "../bots/store";
import { jsBackend } from "../eval";
import type { ExecutorBackend, ExecutorBackendResult } from "../eval/backend";
import { IdleTimeout } from "../eval/idle-timeout";
import { defaultEvalSessionId } from "../eval/session-id";
import type { EvalStatusEvent } from "../eval/types";
import type { ToolSession } from "./contract";
import { resolveEvalBackends } from "./eval-backends";
import type { OutputMeta } from "./output-meta";
import { ToolAbortError, ToolError } from "./tool-errors";
import { toolResult } from "./tool-result";
import { clampTimeout, TOOL_TIMEOUTS } from "./tool-timeouts";

/**
 * Tools callable from inside a `run_code` script (the DS-Bot PROGRAM_TOOLS
 * set, in MusePi names — `edit` presents on the wire as `apply_patch` in
 * patch mode, so both spellings are listed; the bridge resolves by the
 * name the script used). `mcp__*` tools pass alongside these.
 */
export const RUN_CODE_TOOL_ALLOWLIST: readonly string[] = [
	"bash",
	"pwsh",
	"read",
	"read_image",
	"write",
	"edit",
	"apply_patch",
	"glob",
	"grep",
	"working_directory",
	"web_fetch",
	"web_search",
];

const RUN_CODE_ALLOWLIST_SET: ReadonlySet<string> = new Set(RUN_CODE_TOOL_ALLOWLIST);

/**
 * The direct (model-facing) tool set for a code-mode tier — the single
 * source of the assembly split, applied by session/session-tools.ts:
 * - off/hybrid: untouched (hybrid = direct + script side by side).
 * - script: program tools leave the direct set; they remain callable
 *   inside run_code scripts, everything else stays direct.
 * - code-only: run_code is the only direct tool.
 * `apply_patch` is edit's wire alias, never a registry name, so it never
 * appears in `allNames`; removing `edit` covers it.
 */
export function directToolNamesForMode(allNames: readonly string[], mode: BotCodeMode): string[] {
	if (mode === "code-only") return allNames.includes("run_code") ? ["run_code"] : [];
	if (mode === "script") return allNames.filter(name => !RUN_CODE_ALLOWLIST_SET.has(name));
	return [...allNames];
}

/** Model-facing result cap, in Unicode code points (not UTF-16 units, not
 *  bytes): astral characters count once. Aligned with the reference
 *  harness's 8000-code-point result ceiling. */
export const RUN_CODE_MAX_CODEPOINTS = 8000;

export function truncateRunCodeOutput(
	text: string,
	maxCodePoints: number = RUN_CODE_MAX_CODEPOINTS,
): { text: string; truncated: boolean; totalCodePoints: number } {
	const codePoints = [...text];
	if (codePoints.length <= maxCodePoints) {
		return { text, truncated: false, totalCodePoints: codePoints.length };
	}
	return {
		text: `${codePoints.slice(0, maxCodePoints).join("")}\n…[run_code output truncated: showing ${maxCodePoints} of ${codePoints.length} code points]`,
		truncated: true,
		totalCodePoints: codePoints.length,
	};
}

const runCodeSchema = type({
	code: type("string").describe(
		'JavaScript/TypeScript to run. Top-level await is available. Call session tools with await tools.<name>(<args>) — e.g. await tools.bash({ command: "ls" }). Only the program tools are callable from scripts (bash, pwsh, read, read_image, write, edit, apply_patch, glob, grep, working_directory, web_fetch, web_search, any mcp__*); every other tool must be called directly. Inner calls go through the same approval prompts as direct calls.',
	),
	"title?": type("string").describe('short label shown in transcript (e.g. "scan repo")'),
	"timeout?": type("number").describe(
		`timeout for this run in seconds; 0 disables the timeout. Defaults to ${TOOL_TIMEOUTS.eval.default}s.`,
	),
});

export type RunCodeToolParams = typeof runCodeSchema.infer;

export type RunCodeToolDetails = {
	meta?: OutputMeta;
	truncated?: boolean;
	totalCodePoints?: number;
	exitCode?: number;
	durationMs?: number;
	statusEvents?: EvalStatusEvent[];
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
	readonly description =
		"Run a JavaScript/TypeScript script that orchestrates session tools: await tools.<name>(args) inside the script (bash, pwsh, read, read_image, write, edit, apply_patch, glob, grep, working_directory, web_fetch, web_search, and any mcp__* tool). Prefer this over many direct calls when the calls depend on each other's results. Inner calls are approval-gated and logged exactly like direct calls; other tools are not callable from scripts and must be called directly. The returned text is capped at 8000 code points.";

	readonly #backend: ExecutorBackend;

	constructor(
		private readonly session: ToolSession | null,
		options?: RunCodeToolOptions,
	) {
		this.#backend = options?.backend ?? jsBackend;
	}

	async execute(
		_toolCallId: string,
		params: RunCodeToolParams,
		signal?: AbortSignal,
		_onUpdate?: AgentToolUpdateCallback,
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

		const timeoutMs =
			clampTimeout("eval", params.timeout ?? TOOL_TIMEOUTS.eval.default, session.settings.get("tools.maxTimeout")) *
			1000;
		const idle = timeoutMs > 0 ? new IdleTimeout(timeoutMs) : undefined;
		const combinedSignal = signal && idle ? AbortSignal.any([signal, idle.signal]) : (signal ?? idle?.signal);
		const statusEvents: EvalStatusEvent[] = [];
		const startedAt = Date.now();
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
				// code-only: every registered tool callable from the script
				// (internal bridges still refuse in the bridge); hybrid/script:
				// the program-tools allowlist above.
				...(session.codeMode === "code-only" ? { toolAllowAll: true } : { toolAllowlist: RUN_CODE_ALLOWLIST_SET }),
				idleTimeoutMs: timeoutMs > 0 ? timeoutMs : undefined,
				reset: false,
				onChunk: () => undefined,
				onStatus: event => {
					statusEvents.push(event);
				},
			});
		} finally {
			idle?.dispose();
		}

		const { text, truncated, totalCodePoints } = truncateRunCodeOutput(result.output);
		const failed = result.cancelled || (result.exitCode !== undefined && result.exitCode !== 0);
		const details: RunCodeToolDetails = {
			...(truncated ? { truncated } : {}),
			totalCodePoints,
			exitCode: result.exitCode,
			durationMs: Date.now() - startedAt,
			...(statusEvents.length > 0 ? { statusEvents } : {}),
			...(failed ? { isError: true } : {}),
		};
		const builder = toolResult<RunCodeToolDetails>(details).content([{ type: "text", text }]);
		if (failed) builder.error(true);
		return builder.done();
	}
}
