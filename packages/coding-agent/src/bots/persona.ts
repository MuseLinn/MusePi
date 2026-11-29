/**
 * A bot's persona, rendered as one prompt section.
 *
 * The three markdown files are the bot's identity, not decoration: `IDENTITY`
 * says who it is, `SOUL` how it behaves, `USER` who it serves. They are joined
 * into ONE section rather than three because they answer one question — "who am
 * I talking to" — and a lane that split them would let a preset's own sections
 * interleave between the parts of one identity.
 *
 * Order is the spec's: `SOUL` (behaviour) before `USER` (the person) before
 * `IDENTITY` (the name). Behaviour steers the reply, the person steers what it
 * assumes, and the name closes. A missing file contributes nothing rather than
 * a heading over an empty body.
 */
import { logger } from "@musepi/pi-utils";

import { readBot, readBotPersona } from "./store";

/** Heading + body for one part, or nothing when the file is empty. */
function part(heading: string, body: string): string | null {
	const trimmed = body.trim();
	return trimmed.length > 0 ? `## ${heading}\n\n${trimmed}` : null;
}

/**
 * The persona text for a bot, or `null` when it has none.
 *
 * `null` and "empty string" mean the same thing to the caller and are collapsed
 * here: a bot whose three files are all blank must not inject an empty section
 * that the prompt assembly then renders as a stray heading.
 */
export function renderBotPersona(id: string, agentDir?: string): string | null {
	let persona: { identity: string; soul: string; user: string };
	try {
		persona = readBotPersona(id, agentDir);
	} catch (error) {
		// A persona is an enhancement: a bot whose files cannot be read still
		// holds a conversation, and failing the session for it would turn a
		// damaged directory into an unusable bot.
		logger.warn("bot persona unreadable", { id, error: String(error) });
		return null;
	}
	const parts = [part("Soul", persona.soul), part("User", persona.user), part("Identity", persona.identity)];
	const text = parts.filter((entry): entry is string => entry !== null).join("\n\n");
	return text.length > 0 ? text : null;
}

/** The display name a persona section belongs under, used for the heading. */
export function botPersonaLabel(botId: string, agentDir?: string): string {
	const bot = readBot(botId, agentDir);
	return bot?.name ?? botId;
}
