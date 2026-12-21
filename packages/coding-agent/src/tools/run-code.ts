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
import { defaultEvalSessionId } from "../eval/session-id";
import type { EvalStatusEvent } from "../eval/types";
import runCodeDescription from "../prompts/tools/run_code.md" with { type: "text" };
import type { ToolSession } from "./contract";
import { resolveEvalBackends } from "./eval-backends";
import type { OutputMeta } from "./output-meta";
import { callableRunCodeToolNames, RUN_CODE_ALLOWLIST_SET } from "./run-code-callable";
import { type RunCodeToolSignatureSource, renderRunCodeToolsDeclaration } from "./run-code-signatures";
import { ToolAbortError, ToolError } from "./tool-errors";
import { toolResult } from "./tool-result";
import { clampTimeout, TOOL_TIMEOUTS } from "./tool-timeouts";

export { directToolNamesForMode, RUN_CODE_TOOL_ALLOWLIST } from "./run-code-callable";

export { RUN_CODE_ALLOWLIST_SET };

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
		'JavaScript/TypeScript to run. Top-level await is available. Call session tools with await tools.<name>(<args>) — e.g. await tools.bash({ command: "ls" }). The callable tools for this session and their parameter signatures are declared at the end of this tool description. Inner calls go through the same approval prompts as direct calls.',
	),
	"title?": type("string").describe('short label shown in transcript (e.g. "scan repo")'),
	"timeout?": type("number").describe(
		`timeout for this run in seconds; 0 disables the timeout. Defaults to ${TOOL_TIMEOUTS.run_code.default}s.`,
	),
});

export type RunCodeToolParams = typeof runCodeSchema.infer;

export type RunCodeImageSlot = {
	id: string;
	state: "queued" | "generating" | "done" | "error";
	src?: string;
	alt?: string;
	prompt?: string;
	error?: string;
	aspectRatio?: string;
};

export type RunCodeWidgetPayload = {
	type: string;
	data: Record<string, unknown>;
	title?: string;
};

export type RunCodePresentedFile = {
	path: string;
	description?: string;
};

export type RunCodeToolDetails = {
	meta?: OutputMeta;
	truncated?: boolean;
	totalCodePoints?: number;
	exitCode?: number;
	durationMs?: number;
	statusEvents?: EvalStatusEvent[];
	images?: Array<{ data: string; mimeType: string }>;
	imageSlots?: RunCodeImageSlot[];
	widgets?: RunCodeWidgetPayload[];
	presentedFiles?: RunCodePresentedFile[];
	videoUrl?: string;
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

		const timeoutMs =
			clampTimeout(
				"run_code",
				params.timeout ?? TOOL_TIMEOUTS.run_code.default,
				session.settings.get("tools.maxTimeout"),
			) * 1000;
		const idle = timeoutMs > 0 ? new IdleTimeout(timeoutMs) : undefined;
		const combinedSignal = signal && idle ? AbortSignal.any([signal, idle.signal]) : (signal ?? idle?.signal);
		const statusEvents: EvalStatusEvent[] = [];
		const collectedImages: Array<{ data: string; mimeType: string }> = [];
		const collectedSlots: RunCodeImageSlot[] = [];
		const collectedWidgets: RunCodeWidgetPayload[] = [];
		const collectedPresentedFiles: RunCodePresentedFile[] = [];
		let collectedVideoUrl: string | undefined;
		const startedAt = Date.now();
		const callableNames = this.#callableNames(session.codeMode);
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
					// Strip heavy display payloads from statusEvents so trace rows stay compact
					// while aggregating images/slots/widgets/presentedFiles/videoUrl into dedicated fields.
					const {
						images: eventImages,
						videoUrl: eventVideoUrl,
						widget: eventWidget,
						files: eventFiles,
						...rest
					} = event;
					const isGeneratingPlaceholder = event.op === "generate_image" && event.state === "generating";
					if (!isGeneratingPlaceholder) {
						statusEvents.push(rest);
					}
					let mediaChanged = false;
					if (event.op === "generate_image") {
						const slotId = typeof event.slotId === "string" && event.slotId ? event.slotId : undefined;
						const prompt = typeof event.prompt === "string" ? event.prompt : undefined;
						const aspectRatio = typeof event.aspectRatio === "string" ? event.aspectRatio : undefined;
						const errMsg = typeof event.error === "string" ? event.error : undefined;
						const existingIdx = slotId ? collectedSlots.findIndex(slot => slot.id === slotId) : -1;
						if (isGeneratingPlaceholder) {
							const placeholder: RunCodeImageSlot = {
								id: slotId ?? `img-${collectedSlots.length}`,
								state: "generating",
								...(prompt ? { prompt, alt: prompt } : {}),
								...(aspectRatio ? { aspectRatio } : {}),
							};
							if (existingIdx >= 0) collectedSlots[existingIdx] = placeholder;
							else collectedSlots.push(placeholder);
							mediaChanged = true;
						} else {
							const imgs = Array.isArray(eventImages)
								? eventImages.filter(
										(img): img is { data: string; mimeType: string } =>
											Boolean(img) &&
											typeof img === "object" &&
											typeof (img as { data?: unknown }).data === "string" &&
											typeof (img as { mimeType?: unknown }).mimeType === "string",
									)
								: [];
							if (imgs.length > 0) {
								const nextSlots: RunCodeImageSlot[] = imgs.map((img, idx) => {
									collectedImages.push(img);
									return {
										id: slotId
											? imgs.length === 1
												? slotId
												: `${slotId}-${idx}`
											: `img-${collectedSlots.length + idx}`,
										state: "done",
										src: `data:${img.mimeType};base64,${img.data}`,
										...(prompt ? { prompt, alt: prompt } : {}),
										...(aspectRatio ? { aspectRatio } : {}),
									};
								});
								if (existingIdx >= 0) {
									collectedSlots.splice(existingIdx, 1, ...nextSlots);
								} else {
									collectedSlots.push(...nextSlots);
								}
								mediaChanged = true;
							} else if (event.hasError) {
								const errorSlot: RunCodeImageSlot = {
									id: slotId ?? `img-${collectedSlots.length}`,
									state: "error",
									...(prompt ? { prompt, alt: prompt } : {}),
									...(errMsg ? { error: errMsg } : {}),
									...(aspectRatio ? { aspectRatio } : {}),
								};
								if (existingIdx >= 0) collectedSlots[existingIdx] = errorSlot;
								else collectedSlots.push(errorSlot);
								mediaChanged = true;
							}
						}
					} else if (
						(event.op === "generate_video" || event.op === "agnes_video_gen") &&
						typeof eventVideoUrl === "string" &&
						eventVideoUrl
					) {
						collectedVideoUrl = eventVideoUrl;
						mediaChanged = true;
					} else if (event.op === "widget" && eventWidget && typeof eventWidget === "object") {
						const rec = eventWidget as { type?: unknown; data?: unknown; title?: unknown };
						if (typeof rec.type === "string" && rec.type && rec.data && typeof rec.data === "object") {
							collectedWidgets.push({
								type: rec.type,
								data: rec.data as Record<string, unknown>,
								...(typeof rec.title === "string" && rec.title.length > 0 ? { title: rec.title } : {}),
							});
							mediaChanged = true;
						}
					} else if (event.op === "present" && Array.isArray(eventFiles)) {
						for (const file of eventFiles) {
							if (file && typeof file === "object" && typeof (file as { path?: unknown }).path === "string") {
								const f = file as { path: string; description?: unknown };
								collectedPresentedFiles.push({
									path: f.path,
									...(typeof f.description === "string" && f.description
										? { description: f.description }
										: {}),
								});
								mediaChanged = true;
							}
						}
					}
					if (mediaChanged && onUpdate) {
						onUpdate({
							content: [{ type: "text", text: "" }],
							details: {
								durationMs: Date.now() - startedAt,
								statusEvents: [...statusEvents],
								...(collectedImages.length > 0 ? { images: [...collectedImages] } : {}),
								...(collectedSlots.length > 0 ? { imageSlots: [...collectedSlots] } : {}),
								...(collectedWidgets.length > 0 ? { widgets: [...collectedWidgets] } : {}),
								...(collectedPresentedFiles.length > 0 ? { presentedFiles: [...collectedPresentedFiles] } : {}),
								...(collectedVideoUrl ? { videoUrl: collectedVideoUrl } : {}),
							},
						});
					}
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
			...(collectedImages.length > 0 ? { images: collectedImages } : {}),
			...(collectedSlots.length > 0 ? { imageSlots: collectedSlots } : {}),
			...(collectedWidgets.length > 0 ? { widgets: collectedWidgets } : {}),
			...(collectedPresentedFiles.length > 0 ? { presentedFiles: collectedPresentedFiles } : {}),
			...(collectedVideoUrl ? { videoUrl: collectedVideoUrl } : {}),
			...(failed ? { isError: true } : {}),
		};
		const builder = toolResult<RunCodeToolDetails>(details).content([{ type: "text", text }]);
		if (failed) builder.error(true);
		return builder.done();
	}
}
