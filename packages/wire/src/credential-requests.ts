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

/**
 * Per-use confirmation for a saved payment card or contact (W510).
 *
 * `fill_card` / `fill_contact` park here before typing anything; the card
 * answers via `credential.useAnswer`. There is no "always allow": every call
 * asks again. The payload carries no card number, CVC or contact field value —
 * only the non-sensitive summary and the labels of the fields to be typed.
 */
export interface CredentialUseRequestPayload {
	requestId: string;
	kind: "card" | "contact";
	/** The saved entry's name. */
	name: string;
	/** Exact page origin the values would be typed into (https://host[:port]). */
	origin: string;
	/** Non-sensitive summary, e.g. "Visa •••• 4242 · 12/2028" or "Home · address · phone". */
	summary: string;
	/** Labels of the fields that will be typed (never their values). */
	fields: string[];
	botId?: string;
}

/** Settlement broadcast so the confirmation card clears on every attached client. */
export interface CredentialUseRequestEndPayload {
	requestId: string;
}

export interface CredentialUseAnswerParams {
	requestId: string;
	decision: "allow" | "deny";
	/** Optional when request ids are unique across live sessions. */
	sessionId?: string;
}

export interface CredentialUseAnswerResult {
	ok: true;
}
