/**
 * The faces, colours and avatar tokens a bot may legally wear.
 *
 * The desktop look picker and the model-facing `bot_profile` tool share this
 * catalogue so a value one side writes is a value the other side can read.
 * Aora body ids are listed here, rather than imported from `@aora-bot/react`,
 * because the plugin compile of the bot lane cannot resolve that package.
 */
export const BOT_FACE_FAMILIES = ["orbs", "pet", "hex", "spark", "punk", "aora"] as const;

export type BotFaceFamily = (typeof BOT_FACE_FAMILIES)[number];

/** Concrete Aora 0.2.0 listed bodies, matching the desktop picker. */
export const AORA_BODY_IDS = [
	"circle",
	"mochi",
	"blob",
	"pebble",
	"egg",
	"bun",
	"tofu",
	"pill",
	"hex",
	"onigiri",
	"gem",
	"cloud",
	"drop",
	"leaf",
	"flower",
	"clover",
	"sprout",
	"mushroom",
	"acorn",
	"cactus",
	"eggplant",
	"pear",
	"apple",
	"strawberry",
	"cherry",
	"avocado",
	"melon",
	"pudding",
	"toast",
	"icecream",
	"cupcake",
	"fries",
	"candy",
	"burger",
	"star",
	"heart",
	"flame",
	"bell",
	"ghost",
	"bot",
	"crescent",
	"boba",
	"planet",
	"cottage",
	"chat",
	"gift",
	"bulb",
	"fish",
	"octopus",
	"seal",
	"puffer",
	"cat",
	"bunny",
	"bear",
	"chick",
	"penguin",
	"pig",
	"fox",
	"lion",
	"hamster",
	"hedgehog",
	"koala",
	"bat",
	"bob",
	"topknot",
	"spiky",
	"curly",
	"twinbuns",
	"chunk",
	"lump",
	"fluff",
] as const;

export type AoraBodyId = (typeof AORA_BODY_IDS)[number];

/** Twelve tints, the same set the desktop colour dots offer. */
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

/** Display-name cap shared with the create/settings name field. */
export const BOT_PROFILE_NAME_MAX = 40;

export interface ParsedBotAvatar {
	/** Family id, absent when the token is a bare seed. */
	preset?: string;
	/** Concrete Aora body, when the token named one. */
	style?: string;
	seed: string;
}

/** Compare two hex tints without caring about case or stray space. */
export function sameTint(left: string, right: string): boolean {
	return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/** The palette entry that matches a colour, if it is one of ours. */
export function matchingTint(color: string): BotTint | undefined {
	const raw = color.trim().toLowerCase();
	return BOT_TINTS.find(tint => tint === raw);
}

/**
 * Split an identity's `avatar` token the way the desktop renderer does:
 * `preset`, `preset:seed`, `aora/shape`, or `aora/shape:seed`.
 */
export function parseBotAvatar(avatar: string | undefined, fallbackId: string): ParsedBotAvatar {
	const raw = avatar?.trim() ?? "";
	if (!raw) return { seed: fallbackId };
	if (raw.startsWith("aora/")) {
		const rest = raw.slice("aora/".length);
		const at = rest.indexOf(":");
		const style = (at === -1 ? rest : rest.slice(0, at)).trim();
		const seed = (at === -1 ? "" : rest.slice(at + 1)).trim() || fallbackId;
		return { preset: "aora", ...(style ? { style } : {}), seed };
	}
	const at = raw.indexOf(":");
	const head = at === -1 ? raw : raw.slice(0, at);
	if ((BOT_FACE_FAMILIES as readonly string[]).includes(head)) {
		return { preset: head, seed: (at === -1 ? "" : raw.slice(at + 1)).trim() || fallbackId };
	}
	return { seed: raw };
}

/**
 * Write the identity's `avatar` token. A seed that is just the bot's id is
 * omitted; a concrete Aora body is stored as `aora/shape`.
 */
export function encodeBotAvatar(preset: string | undefined, seed: string, fallbackId: string, style?: string): string {
	const trimmedSeed = seed.trim();
	const seedPart = !trimmedSeed || trimmedSeed === fallbackId ? "" : `:${trimmedSeed}`;
	if (preset === "aora" && style?.trim()) return `aora/${style.trim()}${seedPart}`;
	if (!preset) return seedPart ? trimmedSeed : "";
	return `${preset}${seedPart}`;
}

/** Whether a colour is one of the twelve dots the picker offers. */
export function isLegalBotTint(color: string): color is BotTint {
	return matchingTint(color) !== undefined;
}

/**
 * Whether an avatar token is one this build will honour: a known family,
 * optionally a listed Aora body, or empty (the app-wide default).
 *
 * A bare unknown seed is how older identities still render, but the model is
 * not allowed to invent one — `get` lists every legal value.
 */
export function validateBotAvatar(avatar: string, fallbackId: string): { ok: true } | { ok: false; error: string } {
	const raw = avatar.trim();
	if (!raw) return { ok: true };
	const parsed = parseBotAvatar(raw, fallbackId);
	if (!parsed.preset) {
		return {
			ok: false,
			error: `unknown avatar "${raw}": use a family (${BOT_FACE_FAMILIES.join(", ")}) or aora/<shape>`,
		};
	}
	if (!(BOT_FACE_FAMILIES as readonly string[]).includes(parsed.preset)) {
		return { ok: false, error: `unknown avatar family "${parsed.preset}"` };
	}
	if (parsed.style) {
		if (parsed.preset !== "aora") {
			return { ok: false, error: `only the aora family has concrete styles; "${parsed.preset}" has none` };
		}
		if (!(AORA_BODY_IDS as readonly string[]).includes(parsed.style)) {
			return { ok: false, error: `unknown aora style "${parsed.style}"` };
		}
	}
	return { ok: true };
}

/** The catalogue `bot_profile` get returns, so the model does not invent ids. */
export function botLookCatalog(): {
	families: readonly string[];
	styles: { aora: readonly string[] };
	colors: readonly string[];
	avatarGrammar: string;
} {
	return {
		families: BOT_FACE_FAMILIES,
		styles: { aora: AORA_BODY_IDS },
		colors: BOT_TINTS,
		avatarGrammar: "family, family:seed, aora/shape, or aora/shape:seed",
	};
}
