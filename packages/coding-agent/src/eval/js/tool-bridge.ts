import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { AgentTool, AgentToolContext, AgentToolResult } from "@musepi/pi-agent-core";
import { toolWireSchema } from "@musepi/pi-ai/utils/schema";
import { INTENT_FIELD } from "@musepi/pi-wire";
import type { ToolSession } from "../../tools";
import { redactInlineBase64 } from "../../tools/run-code-output";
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

const WRITE_BARRIER_TOOLS = new Set(["write", "edit", "apply_patch"]);
const SENSITIVE_ARG_KEY_RE = /(?:api[_-]?key|token|secret|password|authorization|cookie|credential)/i;
const ARGS_PREVIEW_MAX_CHARS = 400;
const OUTPUT_PREVIEW_MAX_CHARS = 500;
const FILE_DIFF_MAX_FILES = 10;
const FILE_DIFF_MAX_CHARS_PER_FILE = 8_000;
const FILE_DIFF_MAX_TOTAL_CHARS = 24_000;

/** Active write-barrier tails keyed by normalized absolute/realpath path so
 *  concurrent `Promise.all` mutations on the same file serialize safely. */
const activeFileWriteTails = new Map<string, Promise<unknown>>();

function extractWriteTargetPaths(name: string, args: unknown): string[] {
	if (!WRITE_BARRIER_TOOLS.has(name) || !args || typeof args !== "object" || Array.isArray(args)) return [];
	const record = args as Record<string, unknown>;
	const paths: string[] = [];
	const push = (value: unknown): void => {
		if (typeof value === "string" && value.trim().length > 0 && !paths.includes(value.trim())) {
			paths.push(value.trim());
		}
	};
	push(record.path);
	push(record.file_path);
	push(record.filePath);
	if (typeof record.input === "string") {
		const patchPathRe = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm;
		for (const match of record.input.matchAll(patchPathRe)) {
			push(match[1]);
		}
	}
	return paths;
}

async function normalizeBarrierPath(rawPath: string, cwd: string): Promise<string> {
	const resolved = path.resolve(cwd, rawPath);
	try {
		return await fs.realpath(resolved);
	} catch {
		return resolved;
	}
}

async function withWriteBarrier<T>(cwd: string, name: string, args: unknown, operation: () => Promise<T>): Promise<T> {
	const rawPaths = extractWriteTargetPaths(name, args);
	if (rawPaths.length === 0) return operation();
	const keys = [...new Set(await Promise.all(rawPaths.map(p => normalizeBarrierPath(p, cwd))))].sort();
	const prevs = keys.map(k => activeFileWriteTails.get(k)).filter((p): p is Promise<unknown> => p !== undefined);
	const settled = prevs.length > 0 ? Promise.allSettled(prevs) : undefined;
	const { promise: done, resolve } = Promise.withResolvers<void>();
	const tail = settled ? settled.then(() => done) : done;
	for (const key of keys) activeFileWriteTails.set(key, tail);
	try {
		if (settled) await settled;
		return await operation();
	} finally {
		resolve();
		for (const key of keys) {
			if (activeFileWriteTails.get(key) === tail) activeFileWriteTails.delete(key);
		}
	}
}

function sanitizeArgsForPreview(value: unknown, depth = 0): unknown {
	if (depth > 3) return "…";
	if (typeof value === "string") {
		const cleaned = redactInlineBase64(value);
		return cleaned.length > 160 ? `${cleaned.slice(0, 160)}…` : cleaned;
	}
	if (value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) {
		const slice = value.slice(0, 6).map(item => sanitizeArgsForPreview(item, depth + 1));
		return value.length > 6 ? [...slice, `…+${value.length - 6}`] : slice;
	}
	const out: Record<string, unknown> = {};
	const entries = Object.entries(value as Record<string, unknown>);
	for (let i = 0; i < Math.min(entries.length, 10); i++) {
		const [k, v] = entries[i]!;
		if (k === INTENT_FIELD) continue;
		out[k] = SENSITIVE_ARG_KEY_RE.test(k) ? "<hidden>" : sanitizeArgsForPreview(v, depth + 1);
	}
	if (entries.length > 10) out["…"] = `+${entries.length - 10}`;
	return out;
}

function buildArgsPreview(args: unknown): string | undefined {
	if (args === undefined || args === null) return undefined;
	try {
		const sanitized = sanitizeArgsForPreview(args);
		if (sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)) {
			if (Object.keys(sanitized).length === 0) return undefined;
		}
		const json = JSON.stringify(sanitized);
		if (!json || json === "{}") return undefined;
		return json.length > ARGS_PREVIEW_MAX_CHARS ? `${json.slice(0, ARGS_PREVIEW_MAX_CHARS)}…` : json;
	} catch {
		return undefined;
	}
}

function buildOutputPreview(text: string): string | undefined {
	const trimmed = redactInlineBase64(text).trim();
	if (!trimmed) return undefined;
	return trimmed.length > OUTPUT_PREVIEW_MAX_CHARS ? `${trimmed.slice(0, OUTPUT_PREVIEW_MAX_CHARS)}…` : trimmed;
}

function firstArgSummary(record: Record<string, unknown>): string | undefined {
	for (const key of [
		"path",
		"file_path",
		"filePath",
		"command",
		"pattern",
		"query",
		"url",
		"title",
		"prompt",
		"subject",
		"action",
		"name",
	]) {
		const value = record[key];
		if (typeof value === "string" && value.trim().length > 0) {
			const oneLine = value.replace(/\s+/g, " ").trim();
			return oneLine.length > 96 ? `${oneLine.slice(0, 96)}…` : oneLine;
		}
	}
	for (const [key, value] of Object.entries(record)) {
		if (key === INTENT_FIELD || SENSITIVE_ARG_KEY_RE.test(key)) continue;
		if (typeof value === "string" && value.trim().length > 0) {
			const oneLine = value.replace(/\s+/g, " ").trim();
			return oneLine.length > 96 ? `${oneLine.slice(0, 96)}…` : oneLine;
		}
	}
	return undefined;
}

function summarizeToolSummary(
	name: string,
	record: Record<string, unknown>,
	details: Record<string, unknown>,
): string | undefined {
	const oneLine = (value: unknown, max = 96): string | undefined => {
		if (typeof value !== "string") return undefined;
		const cleaned = value.replace(/\s+/g, " ").trim();
		if (!cleaned) return undefined;
		return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
	};
	switch (name) {
		case "read":
		case "read_image":
		case "write":
		case "edit":
		case "working_directory":
			return oneLine(record.path ?? record.file_path ?? record.filePath ?? details.path);
		case "apply_patch": {
			const targets = extractWriteTargetPaths(name, record);
			if (targets.length === 1) return oneLine(targets[0]);
			if (targets.length > 1) return `${oneLine(targets[0], 72)} +${targets.length - 1}`;
			return oneLine(details.path);
		}
		case "bash":
		case "pwsh": {
			const cmd = oneLine(record.command);
			const code = typeof details.exitCode === "number" ? details.exitCode : undefined;
			if (cmd && code !== undefined && code !== 0) return `${cmd} (exit ${code})`;
			return cmd;
		}
		case "grep": {
			const pattern = oneLine(record.pattern, 60);
			const count = typeof details.matchCount === "number" ? details.matchCount : undefined;
			if (pattern && count !== undefined) return `${pattern} (${count})`;
			return pattern;
		}
		case "glob": {
			const pattern = oneLine(record.pattern, 60);
			const count = typeof details.fileCount === "number" ? details.fileCount : undefined;
			if (pattern && count !== undefined) return `${pattern} (${count})`;
			return pattern;
		}
		case "web_fetch":
			return oneLine(record.url ?? details.url);
		case "web_search":
			return oneLine(record.query ?? record.q);
		case "browser": {
			const action = oneLine(details.action ?? record.action, 24);
			const url = oneLine(details.url ?? record.url, 72);
			return [action, url].filter(Boolean).join(" ") || undefined;
		}
		case "generate_image":
		case "generate_video":
		case "agnes_video_gen":
			return oneLine(record.prompt ?? record.subject);
		case "widget":
			return oneLine(details.title ?? record.title);
		case "present": {
			const count = Array.isArray(details.files) ? details.files.length : undefined;
			return count !== undefined ? `${count} files` : undefined;
		}
		default:
			return firstArgSummary(record);
	}
}

function extractFileDiffs(
	name: string,
	details: Record<string, unknown>,
): Array<{ path: string; diff: string }> | undefined {
	if (name !== "edit" && name !== "apply_patch") return undefined;
	const out: Array<{ path: string; diff: string }> = [];
	let totalChars = 0;
	const push = (rawPath: unknown, rawDiff: unknown): void => {
		if (out.length >= FILE_DIFF_MAX_FILES || totalChars >= FILE_DIFF_MAX_TOTAL_CHARS) return;
		if (typeof rawPath !== "string" || typeof rawDiff !== "string" || !rawDiff) return;
		const remaining = FILE_DIFF_MAX_TOTAL_CHARS - totalChars;
		const cap = Math.min(FILE_DIFF_MAX_CHARS_PER_FILE, remaining);
		const diff = rawDiff.length > cap ? rawDiff.slice(0, cap) : rawDiff;
		out.push({ path: rawPath, diff });
		totalChars += diff.length;
	};
	if (Array.isArray(details.perFileResults)) {
		for (const item of details.perFileResults) {
			if (!item || typeof item !== "object" || (item as { isError?: unknown }).isError === true) continue;
			const rec = item as Record<string, unknown>;
			push(rec.path, rec.diff);
		}
	} else if (typeof details.diff === "string") {
		push(details.path, details.diff);
	}
	return out.length > 0 ? out : undefined;
}

function extractBrowserMeta(name: string, details: Record<string, unknown>): Record<string, unknown> | undefined {
	if (name !== "browser") return undefined;
	const meta: Record<string, unknown> = {};
	if (typeof details.action === "string") meta.action = details.action;
	if (typeof details.url === "string") meta.url = details.url;
	if (details.pageText && typeof details.pageText === "object" && !Array.isArray(details.pageText)) {
		const pt = details.pageText as Record<string, unknown>;
		meta.pageText = {
			...(typeof pt.url === "string" ? { url: pt.url } : {}),
			...(typeof pt.title === "string" ? { title: pt.title } : {}),
		};
	}
	if (Array.isArray(details.operations)) {
		meta.operations = details.operations.slice(0, 40).map(op => {
			if (!op || typeof op !== "object" || Array.isArray(op)) return op;
			const rec = op as Record<string, unknown>;
			return {
				...(typeof rec.id === "string" ? { id: rec.id } : {}),
				...(typeof rec.action === "string" ? { action: rec.action } : {}),
				...(typeof rec.status === "string" ? { status: rec.status } : {}),
				...(typeof rec.pageUrl === "string" ? { pageUrl: rec.pageUrl } : {}),
				...(typeof rec.pageTitle === "string" ? { pageTitle: rec.pageTitle } : {}),
			};
		});
	}
	return Object.keys(meta).length > 0 ? meta : undefined;
}

function buildStatusStartEvent(name: string, args: unknown, toolCallId: string, startedAt: number): JsStatusEvent {
	const record = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
	const summary = summarizeToolSummary(name, record, {});
	const argsPreview = buildArgsPreview(args);
	return {
		op: name === "bash" ? "run" : name,
		tool: name,
		toolCallId,
		status: "running",
		ok: true,
		startedAt,
		...(summary ? { summary } : {}),
		...(argsPreview ? { argsPreview } : {}),
	};
}

function summarizeToolResult(
	name: string,
	args: unknown,
	result: AgentToolResult,
	text: string,
	hasError: boolean,
	meta?: { toolCallId: string; startedAt: number; durationMs: number },
): JsStatusEvent {
	const record = (args && typeof args === "object" ? (args as Record<string, unknown>) : {}) as Record<
		string,
		unknown
	>;
	const details = (
		result.details && typeof result.details === "object" ? (result.details as Record<string, unknown>) : {}
	) as Record<string, unknown>;
	const bashExitCode =
		(name === "bash" || name === "pwsh") && typeof details.exitCode === "number" ? details.exitCode : undefined;
	const ok = !hasError && (bashExitCode === undefined || bashExitCode === 0);
	const summary = summarizeToolSummary(name, record, details);
	const argsPreview = buildArgsPreview(args);
	const outputPreview = buildOutputPreview(text);
	const fileDiffs = ok ? extractFileDiffs(name, details) : undefined;
	const browserMeta = ok ? extractBrowserMeta(name, details) : undefined;
	const writePaths = WRITE_BARRIER_TOOLS.has(name) ? extractWriteTargetPaths(name, args) : [];
	const baseFields: Record<string, unknown> = {
		tool: name,
		status: ok ? "done" : "error",
		ok,
		...(meta ? { toolCallId: meta.toolCallId, startedAt: meta.startedAt, durationMs: meta.durationMs } : {}),
		...(summary ? { summary } : {}),
		...(argsPreview ? { argsPreview } : {}),
		...(outputPreview ? { outputPreview } : {}),
		...(writePaths.length > 0 ? { paths: writePaths } : {}),
		...(fileDiffs ? { fileDiffs } : {}),
		...(browserMeta ? { browserMeta } : {}),
	};
	const withError = (event: JsStatusEvent): JsStatusEvent =>
		!ok
			? {
					...event,
					hasError: true,
					error:
						buildOutputPreview(text) ??
						(bashExitCode !== undefined && bashExitCode !== 0 ? `Exit code ${bashExitCode}` : undefined),
				}
			: event;

	switch (name) {
		case "read":
			return withError({
				...baseFields,
				op: "read",
				path: record.path,
				chars: text.length,
				preview: text.slice(0, 500),
			});
		case "write":
			return withError({
				...baseFields,
				op: "write",
				path: record.path,
				chars: typeof record.content === "string" ? record.content.length : 0,
			});
		case "grep":
			return withError({
				...baseFields,
				op: "grep",
				pattern: record.pattern,
				path: record.path,
				count: details.matchCount ?? undefined,
			});
		case "glob":
			return withError({
				...baseFields,
				op: "glob",
				pattern: record.pattern,
				count: details.fileCount ?? undefined,
				matches: Array.isArray(details.files) ? details.files.slice(0, 20) : undefined,
			});
		case "bash":
			return withError({
				...baseFields,
				op: "run",
				cmd: record.command,
				code: bashExitCode,
				output: outputPreview ?? "",
			});
		case "generate_image":
			return withError({
				...baseFields,
				op: "generate_image",
				prompt: record.prompt ?? record.subject,
				aspectRatio: record.aspectRatio ?? record.aspect_ratio,
			});
		case "generate_video":
		case "agnes_video_gen":
			return withError({
				...baseFields,
				op: name,
				prompt: record.prompt,
			});
		case "widget": {
			const widgetTitle = typeof details.title === "string" && details.title.length > 0 ? details.title : undefined;
			return withError({
				...baseFields,
				op: "widget",
				...(widgetTitle ? { title: widgetTitle } : {}),
			});
		}
		case "present":
			return withError({
				...baseFields,
				op: "present",
				count: Array.isArray(details.files) ? details.files.length : undefined,
			});
		default:
			return withError({ ...baseFields, op: name, chars: text.length });
	}
}

/** Eval-internal bridge names: script machinery, never session tools. The
 *  code-only channel still refuses these (a session tool they spawn, like
 *  `task`, is reachable by its real name). */
export { EVAL_INTERNAL_BRIDGE_NAMES } from "../bridge-names";

export async function callSessionTool(name: string, args: unknown, options: ToolBridgeOptions): Promise<ToolValue> {
	if (options.toolAllowAll || options.toolAllowlist) {
		if (name === "run_code") {
			throw new ToolError('tool "run_code" cannot be called recursively inside run_code.');
		}
		if (name === "wait_for_script") {
			throw new ToolError('tool "wait_for_script" must be called directly instead of inside run_code.');
		}
	}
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
	options.emitStatus?.(buildStatusStartEvent(name, normalizedArgs, toolCallId, startedAt));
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
		const cwd = options.session.cwd ?? process.cwd();
		const result = await withBridgeTimeoutPause(options.emitStatus, () =>
			withWriteBarrier(cwd, name, normalizedArgs, () =>
				tool.execute(toolCallId, normalizedArgs, options.signal, onSubUpdate, nestedToolContext(options.context)),
			),
		);
		const textBlocks = result.content.filter(
			(content): content is { type: "text"; text: string } =>
				content.type === "text" && typeof content.text === "string",
		);
		const imageBlocks = extractToolResultImages(result);
		const text = textBlocks.map(block => block.text).join("");
		const hasError = toolResultHasError(result);
		options.emitStatus?.(
			summarizeToolResult(name, normalizedArgs, result, text, hasError, {
				toolCallId,
				startedAt,
				durationMs: Date.now() - startedAt,
			}),
		);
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
		const record =
			normalizedArgs && typeof normalizedArgs === "object" && !Array.isArray(normalizedArgs)
				? (normalizedArgs as Record<string, unknown>)
				: {};
		const summary = summarizeToolSummary(name, record, {});
		const argsPreview = buildArgsPreview(normalizedArgs);
		const writePaths = WRITE_BARRIER_TOOLS.has(name) ? extractWriteTargetPaths(name, normalizedArgs) : [];
		options.emitStatus?.({
			op: name === "bash" ? "run" : name,
			tool: name,
			toolCallId,
			status: "error",
			ok: false,
			startedAt,
			durationMs: Date.now() - startedAt,
			hasError: true,
			error: buildOutputPreview(baseMsg) ?? baseMsg,
			...(summary ? { summary } : {}),
			...(argsPreview ? { argsPreview } : {}),
			...(writePaths.length > 0 ? { paths: writePaths } : {}),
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
