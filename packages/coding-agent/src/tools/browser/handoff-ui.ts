/**
 * Duck-typed UI context for `browser_handoff` (daemon approval bridge
 * implements it; the card is BrowserHandoffCard).
 */

export interface BrowserHandoffAsk {
	reason: string;
	/** Canonical origin to show on the card, when resolved. */
	origin?: string;
	botId?: string;
}

export type BrowserHandoffDecision = "done" | "decline";

export interface BrowserHandoffUIContext {
	requestBrowserHandoff?(ask: BrowserHandoffAsk): Promise<BrowserHandoffDecision>;
}
