/**
 * Minting the id an identity is stored under.
 *
 * An id is derived from a display name when someone creates or imports a bot:
 * letters, digits, dot, dash and underscore, never starting with a dot, and
 * never one that is already taken. The collision half is not cosmetic —
 * `bot.upsert` replaces the whole identity, so a mobile create that re-derived
 * the slug without looking at the lane would wipe the bot that already owned
 * it (its model, preset, folder and face).
 *
 * One author for the rule: the desktop lane, its first-run page, its import
 * path and the phone's session sheet all mint ids, and a second copy would let
 * one surface accept a name another rewrites.
 */
export function freeBotId(name: string, taken: readonly string[]): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/g, "-")
			.replace(/^[.-]+|-+$/g, "")
			.slice(0, 40) || "bot";
	let id = base;
	for (let suffix = 2; taken.includes(id); suffix += 1) id = `${base}-${suffix}`;
	return id;
}
