/**
 * One-time code + browser hand-off wire contract (daemon ↔ GUI).
 *
 * The code value travels only GUI → daemon on `code.answer`; it is held in
 * daemon memory and never rides a result, event, list, log or disk write.
 */

/** Push while `request_one_time_code` waits for the person to type a code. */
export interface OneTimeCodeRequestPayload {
	requestId: string;
	purpose: string;
	/** Canonical URL origin the code is bound to (scheme + host + port). */
	origin: string;
	/** Asking bot, when the session belongs to one. */
	botId?: string;
}

/** Settlement broadcast so the card clears on every attached client. */
export interface OneTimeCodeRequestEndPayload {
	requestId: string;
}

export interface OneTimeCodeAnswerParams {
	requestId: string;
	action: "save" | "cancel";
	/** Required for `save`; never echoed back, logged or persisted. */
	value?: string;
	/** Optional when request ids are unique across live sessions. */
	sessionId?: string;
}

export interface OneTimeCodeAnswerResult {
	ok: true;
}

/** Push while `browser_handoff` waits for the person to take over a tab. */
export interface BrowserHandoffRequestPayload {
	requestId: string;
	reason: string;
	/** Page origin to show on the card, when the daemon/tool resolved one. */
	origin?: string;
	botId?: string;
}

/** Settlement broadcast so the card clears on every attached client. */
export interface BrowserHandoffRequestEndPayload {
	requestId: string;
}

export interface BrowserHandoffAnswerParams {
	requestId: string;
	decision: "done" | "decline";
	/** Optional when request ids are unique across live sessions. */
	sessionId?: string;
}

export interface BrowserHandoffAnswerResult {
	ok: true;
}
