/**
 * A bot's model identity is `provider/id` and its thinking level rides the
 * same selector as a `:level` suffix — the daemon's own model-pattern grammar
 * (`parseModelPattern` → `splitThinkingSuffix`), which is what `createSession`
 * resolves when the bot's conversation starts.
 *
 * Storing the level INSIDE the model string is why the picker has to own this
 * split/join instead of keeping a second `effort` field: a bot's identity is one
 * string today (`bot.json` has no separate effort key), and inventing one here
 * would put the picker's format out of step with the daemon reading it.
 *
 * Only levels the resolver accepts are treated as a suffix. `off` and `auto` are
 * part of the grammar too (`:off` disables reasoning; `:auto` re-enables
 * per-turn classification), and every other trailing colon stays in the id —
 * real model ids end in `:max`, and the resolver resolves those literally first.
 */
export const BOT_THINKING_SUFFIXES = ["off", "auto", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type BotThinkingSuffix = (typeof BOT_THINKING_SUFFIXES)[number];

/** Split a stored bot model into its bare selector and its level suffix. */
export function splitBotModel(value: string | undefined | null): { model: string; level: BotThinkingSuffix | null } {
	const raw = value?.trim() ?? "";
	const colon = raw.lastIndexOf(":");
	if (colon <= 0) return { model: raw, level: null };
	const suffix = raw.slice(colon + 1);
	if ((BOT_THINKING_SUFFIXES as readonly string[]).includes(suffix)) {
		return { model: raw.slice(0, colon), level: suffix as BotThinkingSuffix };
	}
	return { model: raw, level: null };
}

/** Rebuild the selector the daemon reads: a level suffix is appended as-is. */
export function joinBotModel(model: string, level: BotThinkingSuffix | null | undefined): string {
	const bare = model.trim();
	if (!bare) return "";
	return level ? `${bare}:${level}` : bare;
}
