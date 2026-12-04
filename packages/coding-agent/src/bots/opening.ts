/**
 * The hidden prompt that makes a brand-new bot speak first.
 *
 * A bot chat that opens onto a blank transcript leaves the person waiting for
 * a conversation the bot was supposed to start. The opening is a synthetic
 * kickoff: it never appears as a user bubble, and it asks the bot to greet in
 * one short message and ask where to begin — the same kind of start the
 * reference implementations use, owned here in MusePi's own wording.
 *
 * Callers fire it once on an empty bot session. A session that already has
 * spoken messages must not get another opening; that gate lives with the
 * route that sends the prompt, not in this text helper.
 */

export interface BotOpeningInput {
	/** Display name, for the prompt to address the bot as itself. */
	name: string;
	/** Main bot: slightly different framing (runs the team). */
	main?: boolean;
	/** UI language hint, e.g. `zh-CN` or `en`. Absent = leave language to the model. */
	language?: string;
}

/** Build the synthetic kickoff text for a new bot session. */
export function botOpeningKickoff(input: BotOpeningInput): string {
	const name = input.name.trim() || "the bot";
	const writeIn =
		input.language && input.language.trim()
			? ` Write in the user's interface language (${input.language.trim()}).`
			: "";
	if (input.main === true) {
		return (
			`You were just set up as the user's Main Bot (${name}). ` +
			`Greet the user in one or two short messages: say you will help run their bot team and that they can come to you for decisions. ` +
			`Then ask in one short question what they want help with first.` +
			writeIn
		);
	}
	return (
		`The user just created you as ${name}. ` +
		`Greet the user in one short message, then ask in one short question what you should focus on. Keep it brief.` +
		writeIn
	);
}
