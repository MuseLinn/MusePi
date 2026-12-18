/**
 * Duck-typed UI context for `request_one_time_code` (daemon approval bridge
 * implements it; other hosts simply lack it and the tool reports cancelled).
 */

export interface OneTimeCodeAsk {
	origin: string;
	purpose: string;
	/** Bot id when the asking session belongs to a bot. */
	botId?: string;
	/** Internal routing key: `bot:<id>` or `session:<id>`. */
	ownerKey: string;
}

export type OneTimeCodeAskResult = { status: "received"; expiresAt: number } | { status: "cancelled" };

export interface OneTimeCodeUIContext {
	requestOneTimeCode?(ask: OneTimeCodeAsk): Promise<OneTimeCodeAskResult>;
}
