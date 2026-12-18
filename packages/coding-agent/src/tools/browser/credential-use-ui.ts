/**
 * Duck-typed UI context for the per-use confirmation of `fill_card` /
 * `fill_contact` (daemon approval bridge implements it; the card is
 * CredentialUseCard). Every call asks again — there is no "always allow".
 */

export interface CredentialUseAsk {
	kind: "card" | "contact";
	/** The saved entry's name. */
	name: string;
	/** Exact page origin the values will be typed into. */
	origin: string;
	/** Non-sensitive summary, e.g. "Visa •••• 4242 · 12/2028". */
	summary: string;
	/** Labels of the fields that will be typed (never their values). */
	fields: string[];
	/** Bot id when the asking session belongs to a bot. */
	botId?: string;
}

export type CredentialUseDecision = "allow" | "deny";

export interface CredentialUseUIContext {
	requestCredentialUse?(ask: CredentialUseAsk): Promise<CredentialUseDecision>;
}
