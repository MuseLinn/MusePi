/**
 * Per-turn usage and timing normalization for local coding engines.
 *
 * ACP agents report token usage on `PromptResponse.usage` and/or stream
 * `usage_update` notifications (occupied context `used`, window `size`, and
 * optional `cost`). Codex app-server emits `thread/tokenUsage/updated` with
 * per-turn `last` usage plus `modelContextWindow`; Claude's stream-json
 * `result` carries `usage`, `total_cost_usd`, `duration_ms` and
 * `modelUsage[*].contextWindow`. This module turns each engine's native
 * shape into one normalized record the pseudo-provider's `AssistantMessage`
 * can carry without guessing zeros where an engine reported nothing.
 */
import type { Usage as AcpUsage } from "@musepi/pi-utils/acp";

/**
 * Normalized turn usage. Token buckets follow MusePi's `Usage` semantics:
 * `input` is uncached input, `cacheRead`/`cacheWrite` are prompt-cache
 * buckets, `totalTokens` is the billed total reported by the engine (or the
 * bucket sum when the engine does not report one).
 */
export interface LocalTurnUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	/** Thinking tokens when reported separately (included in output). */
	reasoningTokens?: number;
	/** Engine-reported spend, in USD. */
	costUsd?: number;
	/** Engine-reported context-window size (tokens). */
	contextWindow?: number;
}

/** What a local driver returns for one prompt turn. */
export interface LocalPromptOutcome {
	stopReason: string;
	/** Engine-reported usage; absent when the engine reports none. */
	usage?: LocalTurnUsage | null;
	/** Engine-reported turn duration (ms); the provider measures when absent. */
	durationMs?: number;
}

/** Parsed ACP `usage_update` notification fields (all optional). */
export interface LocalUsageUpdate {
	size?: number;
	used?: number;
	costUsd?: number;
}

function nonNegative(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
	return value;
}

function positive(value: unknown): number | undefined {
	const n = nonNegative(value);
	return n !== undefined && n > 0 ? n : undefined;
}

function count(value: unknown): number {
	const n = nonNegative(value);
	return n !== undefined ? Math.round(n) : 0;
}

function field(record: Record<string, unknown>, ...keys: string[]): unknown {
	for (const key of keys) {
		if (record[key] !== undefined && record[key] !== null) return record[key];
	}
	return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * ACP `cost: { amount, currency }` → USD amount. Empty/absent currency is
 * treated as USD (the unit MusePi's spend display assumes); other currencies
 * are ignored rather than mislabelled as dollars.
 */
export function costUsdFromAcpCost(cost: unknown): number | undefined {
	if (!isRecord(cost)) return undefined;
	const amount = nonNegative(cost.amount);
	if (amount === undefined) return undefined;
	const currency = cost.currency;
	if (typeof currency === "string" && currency.trim() !== "" && currency.trim().toLowerCase() !== "usd") {
		return undefined;
	}
	return amount;
}

/** Parse one `usage_update` session update into its measurable fields. */
export function parseUsageUpdate(value: unknown): LocalUsageUpdate | undefined {
	if (!isRecord(value)) return undefined;
	const size = positive(field(value, "size", "contextWindow", "context_window", "window"));
	const used = nonNegative(field(value, "used", "usedTokens", "used_tokens", "contextTokens", "context_tokens"));
	const costRaw = field(value, "cost", "costUsd", "cost_usd");
	const costUsd = typeof costRaw === "number" ? nonNegative(costRaw) : costUsdFromAcpCost(costRaw);
	if (size === undefined && used === undefined && costUsd === undefined) return undefined;
	return {
		...(size !== undefined ? { size } : {}),
		...(used !== undefined ? { used } : {}),
		...(costUsd !== undefined ? { costUsd } : {}),
	};
}

/** Map ACP `PromptResponse.usage` (or `_meta.usage`) to the normalized usage shape. */
export function normalizeAcpPromptUsage(
	raw: AcpUsage | Record<string, unknown> | null | undefined,
): LocalTurnUsage | undefined {
	if (!isRecord(raw)) return undefined;
	const input = count(field(raw, "inputTokens", "input_tokens", "promptTokens", "prompt_tokens"));
	const output = count(field(raw, "outputTokens", "output_tokens", "completionTokens", "completion_tokens"));
	const cacheRead = count(
		field(raw, "cachedReadTokens", "cached_read_tokens", "cacheReadTokens", "cache_read_tokens"),
	);
	const cacheWrite = count(
		field(raw, "cachedWriteTokens", "cached_write_tokens", "cacheWriteTokens", "cache_write_tokens"),
	);
	const sum = input + output + cacheRead + cacheWrite;
	const reportedTotal = nonNegative(field(raw, "totalTokens", "total_tokens"));
	const totalTokens = Math.max(sum, reportedTotal !== undefined ? Math.round(reportedTotal) : 0);
	if (totalTokens <= 0) return undefined;
	const thought = positive(field(raw, "thoughtTokens", "thought_tokens", "reasoningTokens", "reasoning_tokens"));
	const costRaw = field(raw, "cost", "costUsd", "cost_usd");
	const costUsd = typeof costRaw === "number" ? nonNegative(costRaw) : costUsdFromAcpCost(costRaw);
	const contextWindow = positive(field(raw, "contextWindow", "context_window"));
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens,
		...(thought !== undefined ? { reasoningTokens: Math.round(thought) } : {}),
		...(costUsd !== undefined ? { costUsd } : {}),
		...(contextWindow !== undefined ? { contextWindow: Math.round(contextWindow) } : {}),
	};
}

interface CodexUsageRecord {
	usage?: LocalTurnUsage;
	/** Per-turn counter (`last`) when the wrapper carries one. */
	last?: LocalTurnUsage;
	/** Thread-cumulative counter (`total`) when the wrapper carries one. */
	total?: LocalTurnUsage;
	contextWindow?: number;
	/** `last` is this turn's usage; `total` is the thread's running total. */
	scope?: "last" | "total";
}

/** Read Codex's `TokenUsage` fields (camelCase or snake_case). */
function parseCodexCounter(raw: Record<string, unknown>): LocalTurnUsage | undefined {
	const rawInput = count(field(raw, "inputTokens", "input_tokens", "input"));
	const details = field(raw, "inputTokensDetails", "input_tokens_details");
	const nested = isRecord(details) ? details : undefined;
	const cachedRaw = field(raw, "cachedInputTokens", "cached_input_tokens", "cachedInput");
	const cached = count(cachedRaw ?? (nested ? field(nested, "cachedTokens", "cached_tokens") : undefined));
	const output = count(field(raw, "outputTokens", "output_tokens", "output"));
	const reasoning = count(
		field(raw, "reasoningOutputTokens", "reasoning_output_tokens", "reasoningTokens", "reasoning_tokens"),
	);
	const sum = Math.max(0, rawInput - cached) + cached + output;
	const reportedTotal = nonNegative(field(raw, "totalTokens", "total_tokens", "total"));
	const totalTokens = Math.max(sum, reportedTotal !== undefined ? Math.round(reportedTotal) : 0);
	if (totalTokens <= 0) return undefined;
	return {
		input: Math.max(0, rawInput - cached),
		cacheRead: cached,
		cacheWrite: 0,
		output,
		totalTokens,
		...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
	};
}

/**
 * Parse a Codex app-server token-usage payload. Accepts either a bare
 * `TokenUsage` object or the `ThreadTokenUsage { total, last, modelContextWindow }`
 * wrapper used by `thread/tokenUsage/updated`.
 */
export function readCodexTokenUsage(raw: unknown): CodexUsageRecord | undefined {
	if (!isRecord(raw)) return undefined;
	const window = positive(field(raw, "modelContextWindow", "model_context_window", "contextWindow", "context_window"));
	const nestedLast = field(raw, "last");
	const nestedTotal = field(raw, "total");
	if (isRecord(nestedLast) || isRecord(nestedTotal)) {
		const last = isRecord(nestedLast) ? parseCodexCounter(nestedLast) : undefined;
		const total = isRecord(nestedTotal) ? parseCodexCounter(nestedTotal) : undefined;
		const withWindow = (usage: LocalTurnUsage): LocalTurnUsage =>
			window !== undefined ? { ...usage, contextWindow: window } : usage;
		const chosen = last ?? total;
		if (!chosen) return window !== undefined ? { contextWindow: window } : undefined;
		return {
			usage: withWindow(chosen),
			...(last ? { last: withWindow(last) } : {}),
			...(total ? { total: withWindow(total) } : {}),
			...(window !== undefined ? { contextWindow: window } : {}),
			scope: last ? "last" : "total",
		};
	}
	const usage = parseCodexCounter(raw);
	if (!usage) return window !== undefined ? { contextWindow: window } : undefined;
	const withWindow = window !== undefined ? { ...usage, contextWindow: window } : usage;
	return {
		usage: withWindow,
		last: withWindow,
		...(window !== undefined ? { contextWindow: window } : {}),
		scope: "last",
	};
}

/** Subtract a prior thread-total usage snapshot from the current total. */
export function subtractCodexUsage(current: LocalTurnUsage, baseline: LocalTurnUsage | undefined): LocalTurnUsage {
	if (!baseline) return current;
	const input = Math.max(0, current.input - baseline.input);
	const output = Math.max(0, current.output - baseline.output);
	const cacheRead = Math.max(0, current.cacheRead - baseline.cacheRead);
	const cacheWrite = Math.max(0, current.cacheWrite - baseline.cacheWrite);
	const reasoning = Math.max(0, (current.reasoningTokens ?? 0) - (baseline.reasoningTokens ?? 0));
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens: input + output + cacheRead + cacheWrite,
		...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
		...(current.contextWindow !== undefined ? { contextWindow: current.contextWindow } : {}),
	};
}

export interface ClaudeResultMetrics {
	usage?: LocalTurnUsage;
	durationMs?: number;
}

/** Map a Claude stream-json `result` event to normalized usage + timing. */
export function normalizeClaudeResult(result: unknown): ClaudeResultMetrics {
	if (!isRecord(result)) return {};
	const durationMs = nonNegative(field(result, "duration_ms", "durationMs"));
	const costUsd = nonNegative(field(result, "total_cost_usd", "totalCostUsd"));
	let contextWindow: number | undefined;
	const modelUsage = field(result, "modelUsage", "model_usage");
	if (isRecord(modelUsage)) {
		let best: { contextWindow: number; weight: number } | undefined;
		for (const entry of Object.values(modelUsage)) {
			if (!isRecord(entry)) continue;
			const window = positive(field(entry, "contextWindow", "context_window"));
			if (window === undefined) continue;
			const weight =
				count(field(entry, "inputTokens", "input_tokens")) +
				count(field(entry, "outputTokens", "output_tokens")) +
				count(field(entry, "cacheReadInputTokens", "cache_read_input_tokens")) +
				count(field(entry, "cacheCreationInputTokens", "cache_creation_input_tokens"));
			if (!best || weight > best.weight) best = { contextWindow: window, weight };
		}
		contextWindow = best?.contextWindow;
	}
	const rawUsage = field(result, "usage");
	const usageRecord = isRecord(rawUsage) ? rawUsage : undefined;
	let usage: LocalTurnUsage | undefined;
	if (usageRecord) {
		const input = count(field(usageRecord, "input_tokens", "inputTokens"));
		const output = count(field(usageRecord, "output_tokens", "outputTokens"));
		const cacheRead = count(field(usageRecord, "cache_read_input_tokens", "cacheReadInputTokens"));
		const cacheWrite = count(field(usageRecord, "cache_creation_input_tokens", "cacheCreationInputTokens"));
		const sum = input + output + cacheRead + cacheWrite;
		const reportedTotal = nonNegative(field(usageRecord, "total_tokens", "totalTokens"));
		const totalTokens = Math.max(sum, reportedTotal !== undefined ? Math.round(reportedTotal) : 0);
		if (totalTokens > 0) {
			usage = {
				input,
				output,
				cacheRead,
				cacheWrite,
				totalTokens,
				...(costUsd !== undefined ? { costUsd } : {}),
				...(contextWindow !== undefined ? { contextWindow } : {}),
			};
		}
	}
	return {
		...(usage ? { usage } : {}),
		...(durationMs !== undefined ? { durationMs: Math.round(durationMs) } : {}),
	};
}
