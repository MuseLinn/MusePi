/**
 * The faces, colours and avatar tokens a bot may legally wear.
 *
 * The desktop look picker and the model-facing `manage_bot_profile` tool share this
 * catalogue so a value one side writes is a value the other side can read.
 * Aora body ids are listed here, rather than imported from `@aora-bot/react`,
 * because the plugin compile of the bot lane cannot resolve that package.
 */
export const BOT_FACE_FAMILIES = ["orbs", "pet", "pixel", "hex", "spark", "punk", "aora"] as const;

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

/** Concrete r22 companion bodies (25, r22 order), matching the desktop pet style picker. */
export const PET_BODY_IDS = [
	"sphere",
	"capsule",
	"pebble",
	"bean",
	"egg",
	"squircle",
	"tablet",
	"cylinder",
	"hex",
	"gem",
	"crystal",
	"wedge",
	"shield",
	"dome",
	"arch",
	"cloud",
	"teardrop",
	"leaf",
	"square",
	"sparkle",
	"clover",
	"flower",
	"heart",
	"house",
	"star",
] as const;

/** Built-in pixel companion styles (`pixel:<id>`), matching `BUILTIN_PIXEL_PETS`. */
export const PIXEL_PET_BODY_IDS = ["musepi", "deepy", "crab", "cat", "fox", "slime"] as const;

/** Concrete styles a family may wear, or undefined when it has only one look. */
export function stylesForFamily(preset: string | undefined): readonly string[] | undefined {
	if (preset === "aora") return AORA_BODY_IDS;
	if (preset === "pet") return PET_BODY_IDS;
	if (preset === "pixel") return PIXEL_PET_BODY_IDS;
	return undefined;
}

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

/** Face ink choices (`BotIdentity.mascotFaceColor`): the colour drawn for
 *  the face features on top of the tinted shell/glyph. Absent = the
 *  renderer's own ink (white on the companion shell, the tint itself on
 *  the glyph faces). One enum shared by the write boundary (bot-service
 *  upsert refuses anything else) and the picker. */
export const BOT_FACE_COLORS = ["white", "black"] as const;

export type BotFaceColor = (typeof BOT_FACE_COLORS)[number];

const BOT_FACE_COLOR_SET: ReadonlySet<string> = new Set(BOT_FACE_COLORS);

/** Whether a value is a legal mascot face colour. */
export function isLegalBotFaceColor(value: string): value is BotFaceColor {
	return BOT_FACE_COLOR_SET.has(value);
}

/** Surface materials for the built-in mascot path (`BotIdentity.material`):
 *  fluffy/matte/metallic; absent = the plane default. Only the pet
 *  (companion) rendering consumes it — see CompanionArt's `finish`. */
export const BOT_MATERIALS = ["fluffy", "matte", "metallic"] as const;

export type BotMaterial = (typeof BOT_MATERIALS)[number];

const BOT_MATERIAL_SET: ReadonlySet<string> = new Set(BOT_MATERIALS);

/** Whether a value is a legal bot material. */
export function isLegalBotMaterial(value: string): value is BotMaterial {
	return BOT_MATERIAL_SET.has(value);
}

/** Display-name cap shared with the create/settings name field. */
export const BOT_PROFILE_NAME_MAX = 40;

/**
 * Role-label cap, the settings title field's own caliber (`maxLength={24}`
 * there and in the template parser): a label the panel truncates anyway must
 * not be writable longer through the profile tool.
 */
export const BOT_PROFILE_TITLE_MAX = 24;

/**
 * One-sentence purpose cap, the settings description field's caliber
 * (`maxLength={80}` there; every bundled template description fits). The
 * description is the sentence the lane row shows, so it stays one sentence
 * rather than a paragraph a bot pasted out of a persona note.
 */
export const BOT_PROFILE_DESCRIPTION_MAX = 80;

interface ParsedBotAvatar {
	/** Family id, absent when the token is a bare seed. */
	preset?: string;
	/** Concrete style (Aora body or r22 companion body), when the token named one. */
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
 * `preset`, `preset:seed`, `family/style`, or `family/style:seed`.
 */
export function parseBotAvatar(avatar: string | undefined, fallbackId: string): ParsedBotAvatar {
	const raw = avatar?.trim() ?? "";
	if (!raw) return { seed: fallbackId };
	const at = raw.indexOf(":");
	const head = at === -1 ? raw : raw.slice(0, at);
	const seed = (at === -1 ? "" : raw.slice(at + 1)).trim() || fallbackId;
	// A photo face: the token is plain `photo`; the image itself lives beside
	// the identity (avatar.<ext> in the bot dir), never inside the token.
	if (head === "photo") return { preset: "photo", seed };
	const slash = head.indexOf("/");
	if (slash > 0) {
		const preset = head.slice(0, slash);
		const style = head.slice(slash + 1).trim();
		if ((BOT_FACE_FAMILIES as readonly string[]).includes(preset)) {
			return { preset, ...(style ? { style } : {}), seed };
		}
	}
	if ((BOT_FACE_FAMILIES as readonly string[]).includes(head)) {
		return { preset: head, seed };
	}
	return { seed: raw };
}

/**
 * Write the identity's `avatar` token. A seed that is just the bot's id is
 * omitted; a concrete style is stored as `family/style`. Default styles
 * (`pet/sphere`, `pixel/musepi`) are written as the bare family id.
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

/** Whether a colour is one of the twelve dots the picker offers. */
export function isLegalBotTint(color: string): color is BotTint {
	return matchingTint(color) !== undefined;
}

/**
 * Whether an avatar token is one this build will honour: a known family,
 * optionally a listed style (Aora body or r22 companion body), or empty
 * (the app-wide default).
 *
 * A bare unknown seed is how older identities still render, but the model is
 * not allowed to invent one — `get` lists every legal value.
 */
export function validateBotAvatar(avatar: string, fallbackId: string): { ok: true } | { ok: false; error: string } {
	const raw = avatar.trim();
	if (!raw) return { ok: true };
	// `photo` is a legal token shape; whether an image actually exists for
	// this bot is the write boundary's check (it owns the directory).
	if (raw === "photo" || raw.startsWith("photo:")) return { ok: true };
	const parsed = parseBotAvatar(raw, fallbackId);
	if (!parsed.preset) {
		return {
			ok: false,
			error: `unknown avatar "${raw}": use a family (${BOT_FACE_FAMILIES.join(", ")}) or family/<style>`,
		};
	}
	if (!(BOT_FACE_FAMILIES as readonly string[]).includes(parsed.preset)) {
		return { ok: false, error: `unknown avatar family "${parsed.preset}"` };
	}
	if (parsed.style) {
		const listed = stylesForFamily(parsed.preset);
		if (!listed) {
			return { ok: false, error: `the ${parsed.preset} family has no concrete styles` };
		}
		if (!listed.includes(parsed.style)) {
			return { ok: false, error: `unknown ${parsed.preset} style "${parsed.style}"` };
		}
	}
	return { ok: true };
}

/** The catalogue `manage_bot_profile` get returns, so the model does not invent ids. */
export function botLookCatalog(): {
	families: readonly string[];
	styles: { aora: readonly string[]; pet: readonly string[]; pixel: readonly string[] };
	colors: readonly string[];
	faceColors: readonly string[];
	materials: readonly string[];
	avatarGrammar: string;
} {
	return {
		families: BOT_FACE_FAMILIES,
		styles: { aora: AORA_BODY_IDS, pet: PET_BODY_IDS, pixel: PIXEL_PET_BODY_IDS },
		colors: BOT_TINTS,
		faceColors: BOT_FACE_COLORS,
		materials: BOT_MATERIALS,
		avatarGrammar:
			"family, family:seed, family/style, family/style:seed, or photo (an uploaded picture; upload one in the bot's appearance picker first)",
	};
}
