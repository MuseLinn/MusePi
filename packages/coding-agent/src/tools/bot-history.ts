/**
 * `bot_history` — read back this bot's earlier conversation parts.
 *
 * A bot's one continuous conversation spans several archived sessions
 * (parts). Only the current part is in context; the handoff pack seeds a
 * boundary, but the raw record of earlier parts stays on disk. This tool
 * is the model's way back in: keyword search across every part (the
 * daemon's FTS5 message index, one scoped search per part, merged
 * newest-first) or a browse of one part's messages in reading order.
 *
 * Injected by the daemon host into bot sessions only (see
 * `DaemonSessionHost.#botProfileTools`); the deps are the host's own
 * part list and ViewStore reads, so the tool contains no store access of
 * its own and stays unit-testable with in-memory deps.
 */
import { type } from "@musepi/musepi-type";
import type { AgentToolResult, CustomTool } from "../extensibility/custom-tools/types";
import botHistoryDescription from "../prompts/tools/bot-history.md" with { type: "text" };

export interface BotHistoryPartRef {
	/** 1-based part number, oldest first. */
	index: number;
	sessionId: string;
	current: boolean;
}

export interface BotHistoryMessage {
	seq: number;
	role: string;
	content: string;
	timestamp: number;
}

export interface BotHistoryDeps {
	/** This bot's parts in order (archived oldest first, current last). */
	parts(): BotHistoryPartRef[];
	search(sessionId: string, query: string, limit: number): BotHistoryMessage[];
	browse(sessionId: string, limit: number, tail: boolean): BotHistoryMessage[];
}

const botHistorySchema = type({
	"query?": type("string").describe(
		"Keyword search across all parts (newest matches first). Omit to browse one part instead.",
	),
	"part?": type("number").describe(
		"1-based part number to browse (oldest part is 1). Omit for the current part. Ignored when query is set.",
	),
	"limit?": type("number").describe("Max messages returned (default 15 for search, 30 for browse; hard cap 50)."),
	"tail?": type("boolean").describe(
		"Browse mode only: true (default) reads the part's newest messages in reading order; false reads from its beginning.",
	),
});

const SEARCH_CAP = 50;
const SEARCH_SNIPPET_CHARS = 300;
const BROWSE_SNIPPET_CHARS = 500;

function clampLimit(value: number | undefined, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(SEARCH_CAP, Math.max(1, Math.floor(value)));
}

function snippet(text: string, cap: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > cap ? `${flat.slice(0, cap)}…` : flat;
}

function when(timestamp: number): string {
	return Number.isFinite(timestamp) && timestamp > 0
		? new Date(timestamp).toISOString().slice(0, 16).replace("T", " ")
		: "?";
}

function textResult(value: unknown): AgentToolResult<unknown, unknown> {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export function createBotHistoryTool(deps: BotHistoryDeps): CustomTool<typeof botHistorySchema> {
	return {
		name: "bot_history",
		label: "Bot history",
		loadMode: "essential" as const,
		description: botHistoryDescription.trim(),
		parameters: botHistorySchema,
		approval: () => "read",
		async execute(
			_toolCallId: string,
			params: { query?: string; part?: number; limit?: number; tail?: boolean },
		): Promise<AgentToolResult<unknown, unknown>> {
			const parts = deps.parts();
			if (parts.length === 0) {
				return textResult({ ok: false, error: "this bot has no conversation parts yet" });
			}
			const partView = parts.map(p => ({ part: p.index, current: p.current }));
			const query = typeof params.query === "string" ? params.query.trim() : "";
			if (query) {
				const limit = clampLimit(params.limit, 15);
				const perPart = Math.max(5, Math.ceil(limit / parts.length));
				const hits = parts
					.flatMap(p =>
						deps.search(p.sessionId, query, perPart).map(h => ({
							part: p.index,
							current: p.current,
							seq: h.seq,
							role: h.role,
							at: when(h.timestamp),
							content: snippet(h.content, SEARCH_SNIPPET_CHARS),
							timestamp: h.timestamp,
						})),
					)
					.sort((a, b) => b.timestamp - a.timestamp)
					.slice(0, limit)
					.map(({ timestamp: _ts, ...hit }) => hit);
				return textResult({ ok: true, mode: "search", query, parts: partView, hits });
			}
			const wanted =
				typeof params.part === "number" && Number.isFinite(params.part) ? Math.floor(params.part) : null;
			const target =
				wanted === null
					? (parts.find(p => p.current) ?? parts[parts.length - 1])
					: parts.find(p => p.index === wanted);
			if (!target) {
				return textResult({
					ok: false,
					error: `part ${wanted} does not exist; this bot has parts 1..${parts.length}`,
				});
			}
			const limit = clampLimit(params.limit, 30);
			const rows = deps.browse(target.sessionId, limit, params.tail !== false).map(h => ({
				seq: h.seq,
				role: h.role,
				at: when(h.timestamp),
				content: snippet(h.content, BROWSE_SNIPPET_CHARS),
			}));
			return textResult({
				ok: true,
				mode: "browse",
				parts: partView,
				browsing: { part: target.index, current: target.current },
				rows,
			});
		},
	};
}
