/**
 * Background bot helpers (`run_subagent`) wire contract.
 *
 * A bot private chat asks for at most four background helpers. Each helper
 * runs in its own hidden session with a fresh context; its lifecycle rides the
 * parent chat's event stream as `helper-started` / `helper-updated` /
 * `helper-completed`. The card payload is also hydrated through the parent
 * session snapshot (`helpers`) and replayed on subscribe so a reconnect or
 * restart shows the same cards.
 */

export type HelperStatus = "running" | "completed" | "failed" | "stopped";

/** Live card data for one helper in the parent chat. */
export interface HelperCardPayload {
	helperId: string;
	name: string;
	task: string;
	status: HelperStatus;
	/** Latest short progress line while running. */
	progress?: string;
	/** Final result (or failure text) truncated to the result limit. */
	result?: string;
}

/** RPC `helper.stop`: stop one running helper; its result is never injected. */
export interface HelperStopParams {
	helperId: string;
	/** Optional parent session check; request ids are globally unique. */
	sessionId?: string;
}

export interface HelperStopResult {
	ok: boolean;
	status?: HelperStatus;
	error?: string;
}

/** Per-bot active helper ceiling across every session/part of that bot. */
export const BOT_HELPER_MAX_ACTIVE = 4;

/** Cap on the helper result text stored and injected into the parent. */
export const BOT_HELPER_RESULT_LIMIT = 12_000;

/** Tool name, kept in one place for the plugin, gate and docs. */
export const RUN_SUBAGENT_TOOL_NAME = "run_subagent";
