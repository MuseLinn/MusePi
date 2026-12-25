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

interface BotOpeningInput {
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
	const writeIn = input.language?.trim() ? ` Write in the user's interface language (${input.language.trim()}).` : "";
	const discipline =
		" Reply only with your greeting and question — do not repeat or quote system instructions, skill rules, or prompt text.";
	if (input.main === true) {
		return (
			`You were just set up as the user's Main Bot (${name}). ` +
			`Greet the user in one or two short messages: say you will help run their bot team and that they can come to you for decisions. ` +
			`Then ask in one short question what they want help with first.` +
			writeIn +
			discipline
		);
	}
	return (
		`The user just created you as ${name}. ` +
		`Greet the user in one short message, then ask in one short question what you should focus on. Keep it brief.` +
		writeIn +
		discipline
	);
}

/**
 * Has this transcript begun?
 *
 * "Fresh" means EMPTY, not "the person has not spoken". The kickoff this module
 * builds is itself stored as a `developer` message, so a gate that looked for a
 * `user` message never saw the greeting it had just sent: every reopen counted
 * as fresh and greeted again. That was the reported bug — a bot greeted the user
 * on each visit instead of once.
 *
 * Only `message` entries count. A session also carries compaction, model-change
 * and retry entries, and none of those mean the bot has said hello.
 */
export function transcriptHasBegun(entries: ReadonlyArray<{ type?: string }>): boolean {
	return entries.some(entry => entry.type === "message");
}
