/**
 * A bot's tint palette: twelve colours in two rows of six, the same set the
 * create dialog, the settings form and the right-hand appearance editor share.
 *
 * The values are ordinary inks, not a character brand. A stored identity keeps
 * a hex string; these are the dots a person can pick, and the pool a name
 * hashes into until they pick one themselves.
 */

import { AORA_BODY_IDS } from "./aora-bodies";
import { PET_BODY_IDS } from "./pet-bodies";

/** Built-in pixel companion styles (`pixel:<id>`), matching `BUILTIN_PIXEL_PETS`. */
export const PIXEL_PET_STYLE_IDS = ["musepi", "deepy", "crab", "cat", "fox", "slime"] as const;

/** Twelve tints, laid out as two centred rows of six circular dots. */
export const BOT_TINTS = [
	"#ef4444",
	"#f97316",
	"#eab308",
	"#22c55e",
	"#14b8a6",
	"#0ea5e9",
	"#2563eb",
	"#7c3aed",
	"#d946ef",
	"#f43f5e",
	"#a16207",
	"#64748b",
] as const;

export type BotTint = (typeof BOT_TINTS)[number];

/** Compare two hex tints without caring about case or stray space. */
export function sameTint(left: string, right: string): boolean {
	return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/** The palette entry that matches a stored colour, if it is one of ours. */
export function matchingTint(color: string): BotTint | undefined {
	const raw = color.trim().toLowerCase();
	return BOT_TINTS.find(tint => tint === raw);
}

/**
 * A stable tint from a name (or an id, when the name is still empty).
 *
 * FNV-1a, then a step into the palette: the same name always lands on the same
 * dot, so the preview above the input moves as the person types and comes back
 * if they delete what they typed.
 */
export function tintFromText(text: string): BotTint {
	const raw = text.trim() || "bot";
	let hash = 2166136261;
	for (let index = 0; index < raw.length; index++) {
		hash = Math.imul(hash ^ raw.charCodeAt(index), 16777619);
	}
	return BOT_TINTS[(hash >>> 0) % BOT_TINTS.length]!;
}

/** A different palette entry than `avoid`, for the shuffle action. */
export function randomTint(avoid?: string): BotTint {
	const pool = BOT_TINTS.filter(tint => !sameTint(tint, avoid ?? ""));
	const list = pool.length > 0 ? pool : BOT_TINTS;
	return list[Math.floor(Math.random() * list.length)]!;
}

/** A different face id than `avoid`, for the shuffle action. */
export function randomPreset(known: readonly string[], avoid?: string): string {
	const pool = known.filter(id => id !== avoid);
	const list = pool.length > 0 ? pool : known;
	if (list.length === 0) return avoid ?? "";
	return list[Math.floor(Math.random() * list.length)]!;
}

/** Concrete styles a family may wear, or undefined when it has only one look. */
export function stylesForFamily(preset: string | undefined): readonly string[] | undefined {
	if (preset === "aora") return AORA_BODY_IDS;
	if (preset === "pet") return PET_BODY_IDS;
	if (preset === "pixel") return PIXEL_PET_STYLE_IDS;
	return undefined;
}

/** A different listed style than `avoid`, when that family has a style grid. */
export function randomStyleFor(preset: string | undefined, avoid?: string): string | undefined {
	const listed = stylesForFamily(preset);
	if (!listed) return undefined;
	return randomPreset(listed, avoid);
}

/**
 * The identity's `avatar` token: `preset`, `preset:seed` when the seed is
 * not just the bot's own id, or `family/style` (and `family/style:seed`) when
 * a concrete style was picked. Default styles (`pet/sphere`, `pixel/musepi`)
 * are written as the bare family id. An empty preset with a custom seed writes
 * the seed alone, which is how older identities already behave.
 */
export function encodeBotAvatar(preset: string | undefined, seed: string, fallbackId: string, style?: string): string {
	const trimmedSeed = seed.trim();
	const seedPart = !trimmedSeed || trimmedSeed === fallbackId ? "" : `:${trimmedSeed}`;
	const listed = stylesForFamily(preset);
	const trimmedStyle = style?.trim();
	const kept = trimmedStyle && listed?.includes(trimmedStyle) ? trimmedStyle : undefined;
	const tokenStyle =
		(preset === "pet" && kept === "sphere") || (preset === "pixel" && kept === "musepi") ? undefined : kept;
	if (preset && tokenStyle) return `${preset}/${tokenStyle}${seedPart}`;
	if (!preset) return seedPart ? trimmedSeed : "";
	return `${preset}${seedPart}`;
}
