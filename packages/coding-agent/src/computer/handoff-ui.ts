/**
 * The computer hand-off conversation, daemon-side view: a bot operating the
 * computer reaches a step only the person can finish (sign-in, a physical
 * device, a judgement call) and parks its run on this promise. The bridge
 * emits the request to the session's chat (and the notification centre
 * mirrors it); the person acts in the computer pane and hands back, or
 * declines. Duck-typed onto ToolSession.uiContext exactly like the secret
 * and mail bridges.
 */

/** What the bot asks the person to do, in its own words. */
export interface ComputerHandoffAsk {
	/** Why control is being handed over (shown on the card verbatim). */
	reason: string;
	/** The asking bot, when this runs in a bot conversation. */
	botId?: string;
}

export type ComputerHandoffDecision = "done" | "decline";

export interface ComputerHandoffUIContext {
	requestComputerHandoff?(ask: ComputerHandoffAsk): Promise<ComputerHandoffDecision>;
}
