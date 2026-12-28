/**
 * A bot's face, read from its identity.
 *
 * `BotIdentity.avatar` is one short string. It has always been documented as
 * "a built-in face id, or an image URL", but nothing ever read the face half:
 * every bot rendered the app-wide avatar preset with its own id only as the
 * seed, so two bots differed in expression but never in shape. A person who
 * chose a face saw nothing change.
 *
 * The grammar is `preset`, `preset:seed`, or `family/style` (optionally
 * `family/style:seed`):
 *   - `"aora"` — that face, seeded on the bot's own id (shape from the seed)
 *   - `"aora/blob"` — Aora with the concrete body `blob`, seeded on the id
 *   - `"pet"` — the r22 companion, default sphere, seeded on the id
 *   - `"pet/heart"` — the r22 companion with the concrete body `heart`
 *   - `"punk:abc"` — that face, seeded on `abc`
 *   - `""` / absent — the app-wide preset, seeded on the id (the old behaviour)
 *
 * A value that names no shipped preset is used as a bare seed with no preset
 * override, which is exactly how every identity written before this split
 * behaves — no migration, and no bot turns into a blank box.
 */

/** Face ink colour (`BotIdentity.mascotFaceColor`): absent = the
 *  renderer's own ink. Mirrors the write-side enum in coding-agent
 *  `bots/look.ts` — keep the two in step. */
export type BotFaceColor = "white" | "black";

/** Surface material (`BotIdentity.material`), pet/companion path only:
 *  absent = plane. Mirrors `BOT_MATERIALS` in `bots/look.ts`. */
export type BotMaterial = "fluffy" | "matte" | "metallic" | "bead";

/** The two facts a face needs: which shape, and which individual of it. */
export interface BotFace {
	/** The preset id, or undefined to follow the app-wide choice. */
	preset?: string;
	/** Concrete style (Aora body or r22 companion body), when the person picked one. */
	style?: string;
	/** Seeds the deterministic faces (punk, unstyled Aora) and keeps individuals apart. */
	seed: string;
	/** Face ink override; absent = the renderer's own ink. */
	faceColor?: BotFaceColor;
	/** Surface material for the companion (pet) renderer; absent = plane. */
	material?: BotMaterial;
}

/** Split an identity's `avatar` into what the renderer needs. */
export function botFace(
	identity: { id: string; avatar?: string; mascotFaceColor?: unknown; material?: unknown },
	known: readonly string[],
): BotFace {
	const faceColor: BotFaceColor | undefined =
		identity.mascotFaceColor === "white" || identity.mascotFaceColor === "black"
			? identity.mascotFaceColor
			: undefined;
	const material: BotMaterial | undefined =
		identity.material === "fluffy" ||
		identity.material === "matte" ||
		identity.material === "metallic" ||
		identity.material === "bead"
			? identity.material
			: undefined;
	const look = {
		...(faceColor ? { faceColor } : {}),
		...(material ? { material } : {}),
	};
	const raw = identity.avatar?.trim() ?? "";
	if (!raw) return { seed: identity.id, ...look };
	const at = raw.indexOf(":");
	const head = at === -1 ? raw : raw.slice(0, at);
	const seed = (at === -1 ? "" : raw.slice(at + 1)).trim() || identity.id;
	// An uploaded photo face: the image itself is fetched by the surface
	// (`bot.avatarRead`); this only names the preset it dresses.
	if (head === "photo") return { preset: "photo", seed, ...look };
	const slash = head.indexOf("/");
	if (slash > 0) {
		const preset = head.slice(0, slash);
		const style = head.slice(slash + 1).trim();
		if (known.includes(preset)) return { preset, ...(style ? { style } : {}), seed, ...look };
	}
	if (known.includes(head)) return { preset: head, seed, ...look };
	// Not a preset this build ships: the whole string is a seed, and the
	// app-wide shape draws it.
	return { seed: raw, ...look };
}
