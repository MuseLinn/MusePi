import type { AgentTool, AgentToolContext, AgentToolResult } from "@musepi/pi-agent-core";
import { toolWireSchema } from "@musepi/pi-ai/utils/schema";
import { INTENT_FIELD } from "@musepi/pi-wire";
import type { ToolSession } from "../../tools";
import { jsonSchemaToTsType } from "../../tools/run-code-signatures";
import { ToolError } from "../../tools/tool-errors";
import { runEvalAgent } from "../agent-bridge";
import {
	EVAL_AGENT_BRIDGE_NAME,
	EVAL_BUDGET_BRIDGE_NAME,
	EVAL_COMPLETION_BRIDGE_NAME,
	EVAL_CONCURRENCY_BRIDGE_NAME,
	EVAL_INTERNAL_BRIDGE_NAMES,
} from "../bridge-names";
import { withBridgeTimeoutPause } from "../bridge-timeout";
import { type EvalBudgetResult, runEvalBudget } from "../budget-bridge";
import { runEvalCompletion } from "../completion-bridge";
import { type EvalConcurrencyResult, runEvalConcurrency } from "../concurrency-bridge";
import type { JsStatusEvent } from "./shared/types";

export type { JsStatusEvent } from "./shared/types";

interface ToolBridgeOptions {
	session: ToolSession;
	/**
	 * Authorization context of the `eval` call that owns the cell. Nested
	 * tool dispatches resolve approvals against it; absent for callers that
	 * never had one (the approval gate then keeps its own default).
	 */
	context?: AgentToolContext;
	/**
	 * Nested-dispatch allowlist (`run_code` channel): names outside the set
	 * are refused before lookup — `mcp__*` always passes. Internal bridges
	 * (`__agent__` etc.) are NOT exempt here; the channel decides.
	 */
	toolAllowlist?: ReadonlySet<string>;
	/**
	 * Code-only channel: every registered session tool passes; the internal
	 * bridges still refuse (they are eval machinery, not session tools).
	 */
	toolAllowAll?: boolean;
	/**
	 * The session's enabled tool names for this code-mode tier. When present,
	 * names outside it are refused even if still present in the registry
	 * (disabled tools, connector-allowlisted MCP tools, dormant plugins). The
	 * run_code signature declaration is derived from the same set.
	 */
	toolEnabledNames?: ReadonlySet<string>;
	signal?: AbortSignal;
	emitStatus?: (event: JsStatusEvent) => void;
}

type ToolValue =
	| string
	| EvalBudgetResult
	| EvalConcurrencyResult
	| {
			text: string;
			details?: unknown;
			images?: Array<{ mimeType: string; data: string }>;
			hasError?: boolean;
	  };
function toolResultHasError(result: AgentToolResult): boolean {
	if ((result as { isError?: unknown }).isError === true) {
		return true;
	}
	if (!(result.details && typeof result.details === "object")) {
		return false;
	}
	return (result.details as { isError?: unknown }).isError === true;
}

/** Collect image payloads from both `result.content` image blocks and out-of-context
 *  `result.details.images` (used by `generate_image` to keep base64 out of model context). */
function extractToolResultImages(result: AgentToolResult): Array<{ mimeType: string; data: string }> {
	const out: Array<{ mimeType: string; data: string }> = [];
	const seen = new Set<string>();
	for (const content of result.content) {
		if (content.type === "image" && typeof content.mimeType === "string" && typeof content.data === "string") {
			const key = `${content.mimeType}:${content.data.slice(0, 64)}:${content.data.length}`;
			if (!seen.has(key)) {
				seen.add(key);
				out.push({ mimeType: content.mimeType, data: content.data });
			}
		}
	}
	if (result.details && typeof result.details === "object") {
		const raw = (result.details as { images?: unknown }).images;
		if (Array.isArray(raw)) {
			for (const img of raw) {
				if (
					img &&
					typeof img === "object" &&
					typeof (img as { mimeType?: unknown }).mimeType === "string" &&
					typeof (img as { data?: unknown }).data === "string"
				) {
					const mimeType = (img as { mimeType: string }).mimeType;
					const data = (img as { data: string }).data;
					const key = `${mimeType}:${data.slice(0, 64)}:${data.length}`;
					if (!seen.has(key)) {
						seen.add(key);
						out.push({ mimeType, data });
					}
				}
			}
		}
	}
	return out;
}

function getTool(session: ToolSession, name: string): AgentTool {
	const tool = session.getToolByName?.(name);
	if (!tool) {
		throw new ToolError(`Unknown tool from js runtime: ${name}`);
	}
	return tool;
}

function normalizeArgs(args: unknown): unknown {
	if (!args || typeof args !== "object" || Array.isArray(args)) {
		return args;
	}
	const record = { ...(args as Record<string, unknown>) };
	if (record[INTENT_FIELD] === undefined) {
		record[INTENT_FIELD] = "js prelude";
	}
	return record;
}

/**
 * The context a nested `tool.<name>(...)` dispatch runs under.
 *
 * The enclosing `eval` call's context carries per-call markers that describe
 * *that* call: `toolCall` is the outer loop's scheduling entry, and
 * `xdevApproved` / `providerSafetyApproved` say that a particular outer call
 * was already cleared. A nested dispatch is its own call, so those markers are
 * dropped — forwarding them would let a script reach a tool with the outer
 * call's approval still in effect.
 */
function nestedToolContext(context: AgentToolContext | undefined): AgentToolContext | undefined {
	if (!context) return undefined;
	const { toolCall, xdevApproved, providerSafetyApproved, ...rest } = context;
	return rest;
}

/** Internal status op emitted by the JS tool bridge to stream full visual/artifact
 *  sub-tool lifecycles (`start` → `update` → `done`) into `run_code`'s `details.subCalls`. */
export const EVAL_SUBCALL_OP = "__subcall__";

/** Tools that render a dedicated live/progress or artifact card while executing,
 *  so we emit a `start` event immediately before `tool.execute()` runs. */
const LIVE_VISUAL_SUBTOOLS = new Set([
	"generate_image",
	"agnes_video_gen",
	"generate_video",
	"widget",
	"board",
	"library",
	"goal",
	"schedule_task",
	"notify_user",
	"message_bot",
	"message_user",
	"task",
	"ask",
	"request_secret",
	"request_login",
]);

function hasMcpAppUi(details: Record<string, unknown> | undefined): boolean {
	if (!details) return false;
	const ui = details.ui;
	if (!ui || typeof ui !== "object" || Array.isArray(ui)) return false;
	const uri = (ui as { resourceUri?: unknown }).resourceUri;
	return typeof uri === "string" && uri.trim().toLowerCase().startsWith("ui://");
}

function hasVisualSubcallResult(name: string, result: AgentToolResult): boolean {
	if (LIVE_VISUAL_SUBTOOLS.has(name) || name === "present") return true;
	if (extractToolResultImages(result).length > 0) return true;
	const details =
		result.details && typeof result.details === "object" && !Array.isArray(result.details)
			? (result.details as Record<string, unknown>)
			: undefined;
	if (!details) return false;
	if (typeof details.videoUrl === "string" && details.videoUrl.length > 0) return true;
	if (name === "computer" && Array.isArray(details.screenshots) && details.screenshots.length > 0) return true;
	if (hasMcpAppUi(details)) return true;
	return false;
}

export interface WireSubCallResult {
	role: "toolResult";
	toolCallId: string;
	toolName: string;
	content: AgentToolResult["content"];
	details?: unknown;
	isError?: boolean;
	timestamp: number;
}

function toWireToolResult(
	toolCallId: string,
	toolName: string,
	result: AgentToolResult,
	isError?: boolean,
): WireSubCallResult {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: result.content,
		...(result.details !== undefined ? { details: result.details } : {}),
		isError: isError ?? toolResultHasError(result),
		timestamp: Date.now(),
	};
}

function summarizeToolResult(
	name: string,
	args: unknown,
	result: AgentToolResult,
	text: string,
	hasError: boolean,
): JsStatusEvent {
	const record = (args && typeof args === "object" ? (args as Record<string, unknown>) : {}) as Record<
		string,
		unknown
	>;
	const details = (
		result.details && typeof result.details === "object" ? (result.details as Record<string, unknown>) : {}
	) as Record<string, unknown>;
	const withError = (event: JsStatusEvent): JsStatusEvent =>
		hasError ? { ...event, hasError: true, error: text.slice(0, 500) } : event;

	switch (name) {
		case "read":
			return withError({ op: "read", path: record.path, chars: text.length, preview: text.slice(0, 500) });
		case "write":
			return withError({
				op: "write",
				path: record.path,
				chars: typeof record.content === "string" ? record.content.length : 0,
			});
		case "grep":
			return withError({
				op: "grep",
				pattern: record.pattern,
				path: record.path,
				count: details.matchCount ?? undefined,
			});
		case "glob":
			return withError({
				op: "glob",
				pattern: record.pattern,
				count: details.fileCount ?? undefined,
				matches: Array.isArray(details.files) ? details.files.slice(0, 20) : undefined,
			});
		case "bash":
			return withError({
				op: "run",
				cmd: record.command,
				code: typeof details.exitCode === "number" ? details.exitCode : undefined,
				output: text.slice(0, 500),
			});
		case "generate_image":
			return withError({
				op: "generate_image",
				prompt: record.prompt ?? record.subject,
				aspectRatio: record.aspectRatio ?? record.aspect_ratio,
			});
		case "generate_video":
		case "agnes_video_gen":
			return withError({
				op: name,
				prompt: record.prompt,
			});
		case "widget": {
			const widgetTitle = typeof details.title === "string" && details.title.length > 0 ? details.title : undefined;
			return withError({
				op: "widget",
				...(widgetTitle ? { title: widgetTitle } : {}),
			});
		}
		case "present":
			return withError({
				op: "present",
				count: Array.isArray(details.files) ? details.files.length : undefined,
			});
		default:
			return withError({ op: name, chars: text.length });
	}
}

/** Eval-internal bridge names: script machinery, never session tools. The
 *  code-only channel still refuses these (a session tool they spawn, like
 *  `task`, is reachable by its real name). */
export { EVAL_INTERNAL_BRIDGE_NAMES } from "../bridge-names";

export async function callSessionTool(name: string, args: unknown, options: ToolBridgeOptions): Promise<ToolValue> {
	if (options.toolAllowAll) {
		if (EVAL_INTERNAL_BRIDGE_NAMES.has(name)) {
			throw new ToolError(
				`tool "${name}" is eval-internal machinery and is not callable inside run_code. Call the underlying session tool directly instead.`,
			);
		}
	} else if (options.toolAllowlist && !options.toolAllowlist.has(name) && !name.startsWith("mcp__")) {
		throw new ToolError(
			`tool "${name}" is not callable inside run_code. Callable from scripts: ${[...options.toolAllowlist].join(", ")}, plus mcp__* tools. Call it directly instead.`,
		);
	}
	if (options.toolEnabledNames && !options.toolEnabledNames.has(name)) {
		throw new ToolError(`tool "${name}" is not enabled in this session and is not callable inside run_code.`);
	}
	if (name === EVAL_COMPLETION_BRIDGE_NAME) {
		return await runEvalCompletion(args, options);
	}
	if (name === EVAL_AGENT_BRIDGE_NAME) {
		return await runEvalAgent(args, options);
	}
	if (name === EVAL_BUDGET_BRIDGE_NAME) {
		return await runEvalBudget(args, options);
	}
	if (name === EVAL_CONCURRENCY_BRIDGE_NAME) {
		return runEvalConcurrency(args, options);
	}
	const tool = getTool(options.session, name);
	const normalizedArgs = normalizeArgs(args);
	const toolCallId = `js-${name}-${crypto.randomUUID()}`;
	const startedAt = Date.now();
	let trackedSubcall = LIVE_VISUAL_SUBTOOLS.has(name);
	if (trackedSubcall) {
		options.emitStatus?.({
			op: EVAL_SUBCALL_OP,
			phase: "start",
			toolCallId,
			name,
			args: normalizedArgs,
			startedAt,
		});
	}
	const onSubUpdate = (partial: AgentToolResult): void => {
		if (!trackedSubcall && hasVisualSubcallResult(name, partial)) {
			trackedSubcall = true;
			options.emitStatus?.({
				op: EVAL_SUBCALL_OP,
				phase: "start",
				toolCallId,
				name,
				args: normalizedArgs,
				startedAt,
			});
		}
		if (trackedSubcall) {
			options.emitStatus?.({
				op: EVAL_SUBCALL_OP,
				phase: "update",
				toolCallId,
				name,
				args: normalizedArgs,
				startedAt,
				partialResult: toWireToolResult(toolCallId, name, partial, false),
			});
		}
	};
	try {
		const result = await withBridgeTimeoutPause(options.emitStatus, () =>
			tool.execute(toolCallId, normalizedArgs, options.signal, onSubUpdate, nestedToolContext(options.context)),
		);
		const textBlocks = result.content.filter(
			(content): content is { type: "text"; text: string } =>
				content.type === "text" && typeof content.text === "string",
		);
		const imageBlocks = extractToolResultImages(result);
		const text = textBlocks.map(block => block.text).join("");
		const hasError = toolResultHasError(result);
		options.emitStatus?.(summarizeToolResult(name, normalizedArgs, result, text, hasError));
		if (trackedSubcall || hasVisualSubcallResult(name, result)) {
			options.emitStatus?.({
				op: EVAL_SUBCALL_OP,
				phase: "done",
				toolCallId,
				name,
				args: normalizedArgs,
				startedAt,
				result: toWireToolResult(toolCallId, name, result, hasError),
			});
		}
		if (result.details === undefined && imageBlocks.length === 0 && !hasError) {
			return text;
		}
		const value: Exclude<ToolValue, string> = {
			text,
			details: result.details,
		};
		if (imageBlocks.length > 0) {
			value.images = imageBlocks.map(block => ({
				mimeType: block.mimeType,
				data: block.data,
			}));
		}
		if (hasError) {
			value.hasError = true;
		}
		return value;
	} catch (error) {
		const baseMsg = error instanceof Error ? error.message : String(error);
		options.emitStatus?.({
			op: name,
			hasError: true,
			error: baseMsg,
		});
		if (trackedSubcall) {
			options.emitStatus?.({
				op: EVAL_SUBCALL_OP,
				phase: "done",
				toolCallId,
				name,
				args: normalizedArgs,
				startedAt,
				result: {
					role: "toolResult",
					toolCallId,
					toolName: name,
					content: [{ type: "text", text: baseMsg }],
					isError: true,
					timestamp: Date.now(),
				},
			});
		}
		if (!baseMsg.includes("Expected signature:")) {
			try {
				const sig = jsonSchemaToTsType(toolWireSchema(tool), { maxDepth: 4, indent: 0 });
				if (sig && sig !== "unknown" && sig.length <= 600) {
					const hint = `${baseMsg}\nExpected signature: tools.${name}(args: ${sig})`;
					if (error instanceof ToolError) throw new ToolError(hint);
					const enriched = new Error(hint);
					if (error instanceof Error && error.stack) enriched.stack = error.stack;
					throw enriched;
				}
			} catch (inner) {
				if (inner !== error && inner instanceof Error && inner.message.includes("Expected signature:")) {
					throw inner;
				}
			}
		}
		throw error;
	}
}
