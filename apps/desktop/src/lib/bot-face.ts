/**
 * A bot's face, read from its identity.
 *
 * `BotIdentity.avatar` is one short string. It has always been documented as
 * "a built-in face id, or an image URL", but nothing ever read the face half:
 * every bot rendered the app-wide avatar preset with its own id only as the
 * seed, so two bots differed in expression but never in shape. A person who
 * chose a face saw nothing change.
 *
 * The grammar is `preset`, `preset:seed`, or `aora/shape` (optionally
 * `aora/shape:seed`):
 *   - `"aora"` — that face, seeded on the bot's own id (shape from the seed)
 *   - `"aora/blob"` — Aora with the concrete body `blob`, seeded on the id
 *   - `"punk:abc"` — that face, seeded on `abc`
 *   - `""` / absent — the app-wide preset, seeded on the id (the old behaviour)
 *
 * A value that names no shipped preset is used as a bare seed with no preset
 * override, which is exactly how every identity written before this split
 * behaves — no migration, and no bot turns into a blank box.
 */

/** The two facts a face needs: which shape, and which individual of it. */
export interface BotFace {
	/** The preset id, or undefined to follow the app-wide choice. */
	preset?: string;
	/** Aora body shape, when the person picked a concrete one. */
	style?: string;
	/** Seeds the deterministic faces (punk, unstyled Aora) and keeps individuals apart. */
	seed: string;
}

/** Split an identity's `avatar` into what the renderer needs. */
export function botFace(identity: { id: string; avatar?: string }, known: readonly string[]): BotFace {
	const raw = identity.avatar?.trim() ?? "";
	if (!raw) return { seed: identity.id };
	if (raw.startsWith("aora/")) {
		const rest = raw.slice("aora/".length);
		const at = rest.indexOf(":");
		const style = (at === -1 ? rest : rest.slice(0, at)).trim();
		const seed = (at === -1 ? "" : rest.slice(at + 1)).trim() || identity.id;
		return { preset: "aora", ...(style ? { style } : {}), seed };
	}
	const at = raw.indexOf(":");
	const head = at === -1 ? raw : raw.slice(0, at);
	if (known.includes(head)) return { preset: head, seed: (at === -1 ? "" : raw.slice(at + 1)).trim() || identity.id };
	// Not a preset this build ships: the whole string is a seed, and the
	// app-wide shape draws it.
	return { seed: raw };
}
