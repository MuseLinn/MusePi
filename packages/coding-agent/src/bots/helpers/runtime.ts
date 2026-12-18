/**
 * Parent-session bridge for `run_subagent`.
 *
 * The tool is registered by a bundled plugin, which executes inside the
 * session runtime. The daemon session host owns hidden helper sessions,
 * persistence and result injection; it registers a host handle against the bot
 * chat's session id when that session is live. A tool call resolves the handle
 * from its own session id, so the plugin never reaches into daemon internals
 * and a non-bot session (or a closed host) simply has no handle.
 */
import type { HelperStatus } from "@musepi/pi-wire";

export interface HelperStartInput {
	/** Tool call id, the idempotency key for replay. */
	callId: string;
	name: string;
	task: string;
	instructions?: string;
}

export type HelperStartToolResult =
	| { ok: true; helperId: string; name: string; note: string }
	| { ok: false; error: string; code?: "cap" | "disabled" | "unavailable" };

export interface BotHelperParentHost {
	start(input: HelperStartInput): Promise<HelperStartToolResult>;
}

const hosts = new Map<string, BotHelperParentHost>();

export function registerBotHelperParentHost(sessionId: string, host: BotHelperParentHost): () => void {
	hosts.set(sessionId, host);
	return () => {
		if (hosts.get(sessionId) === host) hosts.delete(sessionId);
	};
}

export function getBotHelperParentHost(sessionId: string | null | undefined): BotHelperParentHost | undefined {
	return sessionId ? hosts.get(sessionId) : undefined;
}

export type { HelperStatus };
