/**
 * Lightweight per-engine ACP dialect hooks (Orca `src/main/acp/acp-dialects/`
 * parity, scoped to high-value normalization without a heavy 20-CLI matrix).
 *
 * Unknown engines fall back to default no-op behavior; dialects only patch
 * documented vendor quirks (tool output normalization, cross-folder load
 * refusals, launch environment guards, error classification, and
 * `session_info_update` status notices).
 */

import type { SessionUpdate, ToolCall, ToolCallUpdate } from "@musepi/pi-utils/acp";
import { parseProfileEngineRef } from "./profiles";
import type { LocalSubagentUpdate } from "./subagent-bridge";

export const ACP_AUTH_REQUIRED_CODE = -32000;

export interface AcpClassifiedError {
	code: "auth" | "rate-limit" | "billing" | "provider";
	message: string;
	/** Epoch ms when a rate-limit / quota window resets, when reported. */
	resetsAt?: number;
	/** Retry delay in ms, when reported. */
	retryAfterMs?: number;
	/** True when an auth `-32000` error looks like a transient OAuth/network refresh failure. */
	transient?: boolean;
}

export type AcpSessionStatusNotice =
	| {
			kind: "retry";
			attempt?: number;
			status?: number;
			cause?: string;
			error?: string;
	  }
	| { kind: "retry_clear" }
	| {
			kind: "compaction";
			compactionId: string;
			status: "in_progress" | "completed" | "failed" | "cancelled";
			error?: string;
	  };

export interface AcpSubagentStopDialect {
	/** Build the vendor extension RPC used to cancel a single subagent without cancelling the parent turn. */
	request(sessionId: string, subagentId: string): { method: string; params: Record<string, unknown> };
	/** Interpret the vendor extension response. */
	parseResponse(value: unknown, subagentId: string): { cancelled: boolean; alreadyFinished?: boolean };
}

export interface AcpDialect {
	/** Default launch env applied before profile/user overrides. */
	readonly defaultEnv?: Readonly<Record<string, string>>;
	/** Normalize vendor-specific `rawOutput` shapes onto shared `stdout`/`stderr`/`exitCode` fields. */
	normalizeToolUpdate?<T extends ToolCall | ToolCallUpdate>(update: T): T;
	/** Identify a `session/load` refusal caused by the saved session belonging to another folder. */
	isSessionInOtherFolder?(error: unknown, sessionId: string, cwd: string): boolean;
	/** Classify vendor-structured prompt/session RPC errors into actionable categories. */
	classifyPromptError?(error: unknown, atMs?: number): AcpClassifiedError | undefined;
	/** Extract background retry or compaction status notices from `session_info_update._meta`. */
	parseSessionInfoUpdate?(update: SessionUpdate): AcpSessionStatusNotice | undefined;
	/** Extract normalized external subagent lifecycle/progress updates from vendor-specific ACP updates. */
	extractSubagentUpdates?(update: SessionUpdate): LocalSubagentUpdate[] | undefined;
	/** Vendor-specific RPC to stop a single subagent without cancelling the parent session (e.g. Grok `_x.ai/subagent/cancel`). */
	subagentStop?: AcpSubagentStopDialect;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

const TRANSIENT_AUTH_RE =
	/\b(econnreset|etimedout|enotfound|eai_again|socket hang up|network|fetch failed|temporar(?:y|ily)|timeout|502|503|504)\b/i;

const BILLING_REFUSAL_RE =
	/\b(insufficient[_ ]?(?:balance|credits?|funds)|billing|payment required|quota exceeded.*plan)\b/i;

const OPENCODE_PROVIDER_ERROR_NAMES = new Set([
	"APIError",
	"provider.error",
	"provider.rate-limit",
	"provider.quota",
	"provider.chatgpt-limit",
	"provider.free-limit",
	"provider.budget-limit",
	"provider.model-budget-limit",
	"provider.go-limit",
	"provider.transport",
	"provider.internal",
	"provider.invalid-output",
	"provider.invalid-request",
	"provider.unknown",
	"provider.timeout",
]);

const CANCELLED_COMPACTION_ERRORS = new Set(["aborted", "compaction.interrupted"]);

function classifyAuthRequiredError(error: unknown): AcpClassifiedError | undefined {
	const rec = asRecord(error);
	if (!rec || rec.code !== ACP_AUTH_REQUIRED_CODE) return undefined;
	const rawMessage = typeof rec.message === "string" ? rec.message.trim() : "Authentication required";
	const data = asRecord(rec.data);
	const detail = typeof data?.message === "string" ? data.message : typeof data?.error === "string" ? data.error : "";
	const combined = [rawMessage, detail].filter(Boolean).join(" — ");
	const transient = TRANSIENT_AUTH_RE.test(combined);
	return {
		code: "auth",
		message: transient
			? `Temporary authentication refresh error (retryable): ${combined}`
			: `Authentication required: ${combined}`,
		transient,
	};
}

/**
 * OpenCode ACP dialect:
 * - `OPENCODE_ENABLE_QUESTION_TOOL=false`: OpenCode 1.x cannot answer ACP
 *   question prompts; OpenCode 2.x ignores this guard and negotiates form
 *   elicitation normally.
 * - `normalizeToolUpdate`: lifts `rawOutput.output` / `rawOutput.metadata.output`
 *   and `rawOutput.metadata.exit` onto shared `stdout` / `exitCode` fields.
 * - `isSessionInOtherFolder`: recognizes OpenCode 2.x `-32602` load refusals
 *   carrying `{ sessionId, cwd }`.
 * - `classifyPromptError`: extracts rate-limit (`resetsAt` / `retryAfterMs`),
 *   402 billing refusals, and provider errors from `error.data`.
 * - `parseSessionInfoUpdate`: extracts `opencode/retry` and `opencode/compaction`
 *   background notices from `session_info_update._meta`.
 */
const OPENCODE_DIALECT: AcpDialect = {
	defaultEnv: {
		OPENCODE_CLIENT: "acp",
		OPENCODE_ENABLE_QUESTION_TOOL: "false",
	},
	normalizeToolUpdate<T extends ToolCall | ToolCallUpdate>(update: T): T {
		const rawOutput = asRecord(update.rawOutput);
		if (!rawOutput) return update;
		const metadata = asRecord(rawOutput.metadata);
		const output =
			typeof rawOutput.output === "string"
				? rawOutput.output
				: typeof metadata?.output === "string"
					? metadata.output
					: undefined;
		const hasSharedOutput =
			rawOutput.stdout !== undefined || rawOutput.stderr !== undefined || rawOutput.output_for_prompt !== undefined;
		const hasSharedExitCode = rawOutput.exitCode !== undefined || rawOutput.exit_code !== undefined;
		const exitCode =
			typeof metadata?.exit === "number" && Number.isInteger(metadata.exit) ? metadata.exit : undefined;
		if ((output === undefined || hasSharedOutput) && (exitCode === undefined || hasSharedExitCode)) {
			return update;
		}
		return {
			...update,
			rawOutput: {
				...rawOutput,
				...(output !== undefined && !hasSharedOutput ? { stdout: output } : {}),
				...(exitCode !== undefined && !hasSharedExitCode ? { exitCode } : {}),
			},
		};
	},
	isSessionInOtherFolder(error: unknown, sessionId: string, cwd: string): boolean {
		const err = asRecord(error);
		if (!err || err.code !== -32602) return false;
		const data = asRecord(err.data);
		return data?.sessionId === sessionId && data?.cwd === cwd;
	},
	classifyPromptError(error: unknown, atMs = Date.now()): AcpClassifiedError | undefined {
		const auth = classifyAuthRequiredError(error);
		if (auth) return auth;
		const rec = asRecord(error);
		if (!rec) return undefined;
		const message = typeof rec.message === "string" ? rec.message.trim() : "Provider request failed";
		const data = asRecord(rec.data);
		if (!data) return undefined;
		const errorName = typeof data.errorName === "string" ? data.errorName : "";
		const status = typeof data.status === "number" && Number.isFinite(data.status) ? data.status : undefined;
		if (status === 402 || BILLING_REFUSAL_RE.test(message)) {
			return { code: "billing", message };
		}
		if (errorName === "provider.rate-limit" || errorName === "provider.quota") {
			const retryAfterMs =
				typeof data.retryAfterMs === "number" && Number.isFinite(data.retryAfterMs) && data.retryAfterMs >= 0
					? data.retryAfterMs
					: undefined;
			const rawResetsAt =
				typeof data.resetsAt === "number" && Number.isFinite(data.resetsAt) ? data.resetsAt : undefined;
			const resetsAt = rawResetsAt ?? (retryAfterMs !== undefined ? atMs + retryAfterMs : undefined);
			const suffix =
				retryAfterMs !== undefined ? ` (retry after ${Math.max(1, Math.ceil(retryAfterMs / 1000))}s)` : "";
			return {
				code: "rate-limit",
				message: `${message}${suffix}`,
				...(resetsAt !== undefined ? { resetsAt } : {}),
				...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
			};
		}
		if (data.service === "session" && OPENCODE_PROVIDER_ERROR_NAMES.has(errorName)) {
			return { code: "provider", message };
		}
		return undefined;
	},
	parseSessionInfoUpdate(update: SessionUpdate): AcpSessionStatusNotice | undefined {
		if (update.sessionUpdate !== "session_info_update") return undefined;
		const meta = asRecord(update._meta);
		if (!meta) return undefined;

		if (Object.hasOwn(meta, "opencode/retry")) {
			const rawRetry = meta["opencode/retry"];
			if (rawRetry === null) return { kind: "retry_clear" };
			const retryRec = asRecord(rawRetry);
			if (retryRec) {
				const errRec = asRecord(retryRec.error);
				const attempt = typeof retryRec.attempt === "number" ? retryRec.attempt : undefined;
				const status = typeof errRec?.status === "number" ? errRec.status : undefined;
				const cause = typeof errRec?.message === "string" ? errRec.message : undefined;
				const rawType = typeof errRec?.type === "string" ? errRec.type : undefined;
				const error = rawType === "provider.rate-limit" ? "rate_limit" : rawType;
				return {
					kind: "retry",
					...(attempt !== undefined ? { attempt } : {}),
					...(status !== undefined ? { status } : {}),
					...(cause ? { cause } : {}),
					...(error ? { error } : {}),
				};
			}
		}

		const marker = asRecord(meta["opencode/compaction"]);
		if (marker && typeof marker.messageId === "string" && marker.reason === "manual") {
			const status = marker.status;
			if (status === "started" || status === "completed") {
				return {
					kind: "compaction",
					compactionId: marker.messageId,
					status: status === "started" ? "in_progress" : "completed",
				};
			}
			if (status === "failed") {
				const errRec = asRecord(marker.error);
				const errType = typeof errRec?.type === "string" ? errRec.type : undefined;
				const errMsg = typeof errRec?.message === "string" ? errRec.message : undefined;
				if (errType && CANCELLED_COMPACTION_ERRORS.has(errType)) {
					return { kind: "compaction", compactionId: marker.messageId, status: "cancelled" };
				}
				const isMultilineDefect = errType === "compaction.failed" && Boolean(errMsg?.includes("\n"));
				return {
					kind: "compaction",
					compactionId: marker.messageId,
					status: "failed",
					...(errMsg && !isMultilineDefect ? { error: errMsg } : {}),
				};
			}
		}
		return undefined;
	},
};

const GROK_MACHINE_BLOCKS = /<subagent_(meta|result)>[\s\S]*?<\/subagent_\1>/g;
const ACP_INTERRUPTED_RE = /^(?:Tool execution (?:cancelled by user|was interrupted)|cancelled|aborted)$/i;
const SUBAGENT_TOOL_TITLE_RE = /^(?:task|agent|subagent|delegate)\b/i;

function mapGrokSubagentStatus(status: unknown): "completed" | "failed" | "aborted" {
	const normalized = typeof status === "string" ? status.trim().toLowerCase() : "";
	if (normalized === "completed" || normalized === "success") return "completed";
	if (normalized === "cancelled" || normalized === "killed" || normalized === "stopped") return "aborted";
	return "failed";
}

function extractAcpToolOutputText(update: Record<string, unknown>): string | undefined {
	const rawOutput = update.rawOutput;
	if (typeof rawOutput === "string" && rawOutput.trim()) return rawOutput.trim();
	const outRec = asRecord(rawOutput);
	if (outRec) {
		for (const key of ["output", "text", "stdout", "result", "output_for_prompt"]) {
			const val = outRec[key];
			if (typeof val === "string" && val.trim()) return val.trim();
		}
		const meta = asRecord(outRec.metadata);
		if (typeof meta?.output === "string" && meta.output.trim()) return meta.output.trim();
	}
	if (Array.isArray(update.content)) {
		const parts: string[] = [];
		for (const item of update.content) {
			const rec = asRecord(item);
			const inner = asRecord(rec?.content);
			if (rec?.type === "content" && inner?.type === "text" && typeof inner.text === "string" && inner.text.trim()) {
				parts.push(inner.text.trim());
			}
		}
		if (parts.length > 0) return parts.join("\n");
	}
	return undefined;
}

/**
 * Generic ACP subagent extractor for OpenCode, Droid, and other ACP engines
 * that report subagents on `tool_call` / `tool_call_update` payloads.
 */
export function extractGenericAcpSubagentUpdates(update: SessionUpdate): LocalSubagentUpdate[] | undefined {
	const rec = asRecord(update);
	if (!rec) return undefined;
	const kind = typeof rec.sessionUpdate === "string" ? rec.sessionUpdate : "";
	if (kind !== "tool_call" && kind !== "tool_call_update") return undefined;

	const rawOutput = asRecord(rec.rawOutput);
	if (
		rawOutput?.type === "SubagentCompleted" &&
		typeof rawOutput.subagent_id === "string" &&
		rawOutput.subagent_id.trim()
	) {
		const output =
			typeof rawOutput.output === "string"
				? rawOutput.output.replace(GROK_MACHINE_BLOCKS, "").trim() || undefined
				: undefined;
		return [
			{
				kind: "finish",
				externalId: rawOutput.subagent_id.trim(),
				status: "completed",
				...(output ? { output } : {}),
			},
		];
	}

	const toolCallId = typeof rec.toolCallId === "string" ? rec.toolCallId.trim() : "";
	if (!toolCallId) return undefined;
	const rawInput = asRecord(rec.rawInput);
	const meta = asRecord(rec._meta);
	const title = typeof rec.title === "string" ? rec.title.trim() : "";
	const subagentType =
		(typeof rawInput?.subagent_type === "string" && rawInput.subagent_type.trim()) ||
		(typeof rawInput?.agent === "string" && rawInput.agent.trim()) ||
		undefined;
	const subagentSessionInfo = asRecord(meta?.subagent_session_info);
	const subagentMeta = asRecord(meta?.subagent);
	const childSessionId =
		(typeof subagentSessionInfo?.sessionId === "string" && subagentSessionInfo.sessionId.trim()) ||
		(typeof subagentSessionInfo?.session_id === "string" && subagentSessionInfo.session_id.trim()) ||
		(typeof subagentMeta?.sessionId === "string" && subagentMeta.sessionId.trim()) ||
		(typeof subagentMeta?.session_id === "string" && subagentMeta.session_id.trim()) ||
		undefined;
	const hasSubagentMeta = Boolean(subagentSessionInfo || subagentMeta);
	const looksLikeSubagentTool =
		Boolean(subagentType) ||
		hasSubagentMeta ||
		(SUBAGENT_TOOL_TITLE_RE.test(title) &&
			Boolean(
				(typeof rawInput?.prompt === "string" && rawInput.prompt.trim()) ||
					(typeof rawInput?.description === "string" && rawInput.description.trim()) ||
					(typeof rawInput?.task === "string" && rawInput.task.trim()),
			));
	if (!looksLikeSubagentTool) return undefined;

	const status = typeof rec.status === "string" ? rec.status.trim().toLowerCase() : "";
	const agent = subagentType || "subagent";
	const description =
		(typeof rawInput?.description === "string" && rawInput.description.trim()) ||
		(title && !SUBAGENT_TOOL_TITLE_RE.test(title) ? title : undefined);
	const task =
		(typeof rawInput?.prompt === "string" && rawInput.prompt.trim()) ||
		(typeof rawInput?.task === "string" && rawInput.task.trim()) ||
		description ||
		agent;
	const output = extractAcpToolOutputText(rec);

	if (status === "completed") {
		return [
			{
				kind: "finish",
				externalId: toolCallId,
				status: "completed",
				...(output ? { output } : {}),
			},
		];
	}
	if (status === "failed") {
		const aborted = Boolean(output && ACP_INTERRUPTED_RE.test(output));
		return [
			{
				kind: "finish",
				externalId: toolCallId,
				status: aborted ? "aborted" : "failed",
				...(output ? { error: output } : {}),
			},
		];
	}
	if (status === "pending" || status === "in_progress" || status === "") {
		return [
			{
				kind: "spawn",
				externalId: toolCallId,
				agent,
				task,
				...(description ? { description } : {}),
				parentToolCallId: toolCallId,
				...(childSessionId ? { childSessionId } : {}),
			},
		];
	}
	return undefined;
}

const GROK_DIALECT: AcpDialect = {
	extractSubagentUpdates(update: SessionUpdate): LocalSubagentUpdate[] | undefined {
		const rec = asRecord(update);
		if (!rec) return undefined;
		const kind = typeof rec.sessionUpdate === "string" ? rec.sessionUpdate : "";
		const subagentId = typeof rec.subagent_id === "string" ? rec.subagent_id.trim() : "";
		if (kind === "subagent_spawned" && subagentId) {
			const agent = (typeof rec.subagent_type === "string" && rec.subagent_type.trim()) || "subagent";
			const description =
				typeof rec.description === "string" && rec.description.trim() ? rec.description.trim() : undefined;
			const parentToolCallId =
				typeof rec.parent_prompt_id === "string" && rec.parent_prompt_id.trim()
					? rec.parent_prompt_id.trim()
					: undefined;
			const childSessionId =
				typeof rec.child_session_id === "string" && rec.child_session_id.trim()
					? rec.child_session_id.trim()
					: subagentId;
			return [
				{
					kind: "spawn",
					externalId: subagentId,
					agent,
					task: description ?? agent,
					...(description ? { description } : {}),
					...(parentToolCallId ? { parentToolCallId } : {}),
					childSessionId,
				},
			];
		}
		if (kind === "subagent_progress" && subagentId) {
			const tokens =
				typeof rec.tokens_used === "number" && Number.isFinite(rec.tokens_used) ? rec.tokens_used : undefined;
			return [
				{
					kind: "progress",
					externalId: subagentId,
					...(tokens !== undefined ? { tokens } : {}),
				},
			];
		}
		if (kind === "subagent_finished" && subagentId) {
			const status = mapGrokSubagentStatus(rec.status);
			const rawOut = typeof rec.output === "string" ? rec.output.replace(GROK_MACHINE_BLOCKS, "").trim() : "";
			const tokens =
				typeof rec.tokens_used === "number" && Number.isFinite(rec.tokens_used) ? rec.tokens_used : undefined;
			return [
				{
					kind: "finish",
					externalId: subagentId,
					status,
					...(status === "completed" && rawOut ? { output: rawOut } : {}),
					...(status !== "completed" && rawOut ? { error: rawOut } : {}),
					...(tokens !== undefined ? { tokens } : {}),
				},
			];
		}
		return extractGenericAcpSubagentUpdates(update);
	},
	subagentStop: {
		request(sessionId: string, subagentId: string) {
			return {
				method: "_x.ai/subagent/cancel",
				params: { sessionId, subagentId },
			};
		},
		parseResponse(value: unknown, subagentId: string) {
			const top = asRecord(value);
			const payload = asRecord(top?.result) ?? top;
			if (!payload) return { cancelled: false };
			if (typeof payload.subagentId === "string" && payload.subagentId !== subagentId) {
				return { cancelled: false };
			}
			const outcome = asRecord(payload.outcome);
			const kind = typeof outcome?.kind === "string" ? outcome.kind : undefined;
			if (kind === "not_found") return { cancelled: false };
			if (kind === "already_finished") return { cancelled: false, alreadyFinished: true };
			return { cancelled: kind === "cancelled" || payload.cancelled === true };
		},
	},
};

const DIALECTS: Readonly<Record<string, AcpDialect>> = {
	opencode: OPENCODE_DIALECT,
	grok: GROK_DIALECT,
};

/** Resolve the dialect for a base engine id or `engine@profile` reference. */
export function resolveAcpDialect(engineId: string | undefined): AcpDialect | undefined {
	if (!engineId) return undefined;
	const baseId = parseProfileEngineRef(engineId.trim()).engineId;
	return DIALECTS[baseId];
}

/** Extract normalized external subagent updates via the engine dialect or generic ACP tool heuristics. */
export function extractAcpSubagentUpdates(
	dialect: AcpDialect | undefined,
	update: SessionUpdate,
): LocalSubagentUpdate[] {
	return dialect?.extractSubagentUpdates?.(update) ?? extractGenericAcpSubagentUpdates(update) ?? [];
}

/** Classify a prompt/session RPC error using the engine dialect first, then generic ACP `-32000` auth handling. */
export function classifyAcpError(
	engineId: string | undefined,
	error: unknown,
	atMs = Date.now(),
): AcpClassifiedError | undefined {
	const dialect = resolveAcpDialect(engineId);
	return dialect?.classifyPromptError?.(error, atMs) ?? classifyAuthRequiredError(error);
}
