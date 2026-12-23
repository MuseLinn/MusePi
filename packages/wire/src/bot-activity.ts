/**
 * Cross-platform read-only contract for a bot's unified activity feed
 * (`bot.activity.list`).
 *
 * Aggregates five sources on the daemon side without any LLM call:
 *   - `helper`  — background `run_subagent` helpers (max 4 concurrent)
 *   - `turn`    — substantive settled private-chat turns (including rolled parts)
 *   - `work`    — cross-bot `delegate_bot` records (`<agentDir>/works/*.json`)
 *   - `routine` — scheduled / webhook / watch / mail / channel cron runs
 *   - `channel` — outbound external channel receipts (mail, Feishu/Lark, etc.)
 */

export type BotActivityKind = "helper" | "turn" | "work" | "routine" | "channel";

export const BOT_ACTIVITY_KINDS: readonly BotActivityKind[] = ["helper", "turn", "work", "routine", "channel"];

export type BotActivityStatus = "running" | "completed" | "failed" | "stopped";

/** Navigation anchor when clicking a row in the right-side Activity pane. */
export type BotActivityJumpTarget =
	| { type: "turn"; sessionId: string; entryId: string }
	| { type: "recap"; detail: string; artifactPaths?: readonly string[] };

export interface BotActivityItem {
	/** Stable deduplication key formatted as `${kind}:${sourceId}`. */
	id: string;
	botId: string;
	kind: BotActivityKind;
	status: BotActivityStatus;
	/** Concise intent-level title (<= 60 chars), zero LLM calls. */
	title: string;
	/** Single-line result or current progress summary (<= 140 chars). */
	summary: string;
	/** Local natural-day grouping and sort timestamp (epoch ms). */
	timestamp: number;
	/** Elapsed or recorded duration in ms, when known. */
	durationMs?: number;
	/** Present for running `run_subagent` items so the Activity pane can stop in place. */
	helperId?: string;
	/** Cross-bot delegation routing label (e.g. "Hagen → 缪灵"). */
	routeLabel?: string;
	/** Jump target or inline recap payload on click. */
	target?: BotActivityJumpTarget;
}

export interface BotActivityListParams {
	botId: string;
	/** Default 120, maximum 300. */
	limit?: number;
	/** Optional category filter; omitted or empty means all kinds. */
	kinds?: readonly BotActivityKind[];
	/** Pagination cursor: previous page's last item `timestamp` (epoch ms). */
	beforeTimestamp?: number;
}

export interface BotActivityListResult {
	/** Active items (`status === "running"`), newest first, pinned above history. */
	running: readonly BotActivityItem[];
	/** Settled history items sorted strictly by `timestamp` descending. */
	items: readonly BotActivityItem[];
	nextBeforeTimestamp?: number;
}

export const BOT_ACTIVITY_DEFAULT_LIMIT = 120;
export const BOT_ACTIVITY_MAX_LIMIT = 300;
