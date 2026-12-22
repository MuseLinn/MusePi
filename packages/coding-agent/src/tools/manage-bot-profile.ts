/**
 * `manage_bot_profile` — the model-facing way a bot changes its own name,
 * role label (title) and purpose sentence (description), face, colour and
 * model (and, optionally, one of its persona notes). Model and
 * photo-from-file follow the reference islands: a bot may move itself to
 * another model (preset stays the person's call) and wear a photo it
 * supplies as a data URL or a workspace image. `description` is the
 * sentence the lane row shows; IDENTITY.md's first line is only the
 * fallback for identities written before the field existed (see the
 * daemon's purpose derivation in bot-service).
 *
 * It is offered only in that bot's own session. Writes go through the same
 * store `bot.upsert` / `bot.personaWrite` use: the current identity is read,
 * only the requested fields are merged, and the whole identity is written so
 * preset, model, workspace and flags cannot be wiped or changed here.
 */
import { type } from "@musepi/musepi-type";
import {
	BOT_PROFILE_DESCRIPTION_MAX,
	BOT_PROFILE_NAME_MAX,
	BOT_PROFILE_TITLE_MAX,
	botLookCatalog,
	isLegalBotTint,
	matchingTint,
	validateBotAvatar,
} from "../bots/look";
import {
	type BotIdentity,
	botHasAvatarPhoto,
	isAvatarInlinePhotoInput,
	isAvatarPhotoFilePath,
	normalizeAndWriteBotAvatarPhotoFromFile,
	normalizeAndWriteBotAvatarPhotoFromInput,
	readBot,
	readBotAvatarPhoto,
	readBotPersona,
	resolveBotWorkspace,
	writeBot,
	writeBotPersonaPart,
} from "../bots/store";
import type { AgentToolResult, CustomTool, CustomToolContext } from "../extensibility/custom-tools/types";

const manageBotProfileSchema = type({
	action: type('"get" | "update"').describe(
		"get returns this bot's name, title, description, avatar, colour, model and the legal families, styles and colours; update writes only the fields you send",
	),
	"includeAvatarImage?": type("boolean").describe(
		"With action=get, set true to also attach this bot's current custom photo avatar as an image block so you can visually inspect it",
	),
	"name?": type("string").describe("new display name, 1 to 40 characters after trimming"),
	"title?": type("string").describe(
		"new short role label (e.g. Lead, 画师), at most 24 characters after trimming; an empty string clears it",
	),
	"description?": type("string").describe(
		"one sentence saying what this bot is for — the sentence the lane row shows; at most 80 characters after trimming; an empty string clears it",
	),
	"avatar?": type("string").describe(
		"face token from the catalogue: a family (orbs, pet, hex, spark, punk, aora) or aora/<shape>; or a photo: a data URL (png/jpeg/webp/gif/svg), raw <svg> markup, or a local image/SVG file path (.png/.jpg/.webp/.gif/.svg — oversized images are auto-resized and SVGs are rasterized to PNG)",
	),
	"color?": type("string").describe("one of the twelve catalogue hex colours"),
	"model?": type("string").describe(
		"your own model as provider/id, optionally with a :level suffix for the thinking level (see list_bot_models); an empty string clears back to the inherited default. Your preset stays the person's call",
	),
	"identity?": type("string").describe("replace IDENTITY.md, this bot's note about who it is"),
	"soul?": type("string").describe("replace SOUL.md, this bot's note about how it behaves"),
	"user?": type("string").describe("replace USER.md, this bot's note about who it serves"),
});

export type BotProfileParams = typeof manageBotProfileSchema.infer;

export interface ManageBotProfileHandle {
	/** The bot this session belongs to. */
	botId: string;
	/** Agent data directory, resolved at call time. */
	agentDir(): string;
	/** Fired after a successful update so the desktop can refresh immediately. */
	onChanged?(): void;
}

function jsonResult(value: unknown, image?: { bytes: Buffer; mime: string } | null): AgentToolResult<any, any> {
	const content: AgentToolResult<any, any>["content"] = [{ type: "text", text: JSON.stringify(value, null, 2) }];
	if (image) {
		content.push({
			type: "image",
			data: image.bytes.toString("base64"),
			mimeType: image.mime,
		});
	}
	return { content };
}

function profileSnapshot(bot: BotIdentity, agentDir: string) {
	const persona = readBotPersona(bot.id, agentDir);
	return {
		ok: true as const,
		id: bot.id,
		name: bot.name,
		title: bot.title ?? "",
		description: bot.description ?? "",
		avatar: bot.avatar ?? "",
		hasAvatarPhoto: botHasAvatarPhoto(bot.id, agentDir),
		color: bot.color ?? "",
		model: bot.model ?? "",
		persona,
		...botLookCatalog(),
	};
}

async function applyUpdate(
	bot: BotIdentity,
	params: BotProfileParams,
	agentDir: string,
): Promise<{ ok: true; bot: BotIdentity } | { ok: false; error: string }> {
	const next: BotIdentity = { ...bot };
	let changed = false;

	if (params.name !== undefined) {
		const name = params.name.trim();
		if (!name) return { ok: false, error: "name must not be empty" };
		if (name.length > BOT_PROFILE_NAME_MAX) {
			return { ok: false, error: `name must be at most ${BOT_PROFILE_NAME_MAX} characters` };
		}
		next.name = name;
		changed = true;
	}

	if (params.title !== undefined) {
		const title = params.title.trim();
		if (title.length > BOT_PROFILE_TITLE_MAX) {
			return { ok: false, error: `title must be at most ${BOT_PROFILE_TITLE_MAX} characters` };
		}
		if (title) next.title = title;
		else delete next.title;
		changed = true;
	}

	if (params.description !== undefined) {
		const description = params.description.trim();
		if (description.length > BOT_PROFILE_DESCRIPTION_MAX) {
			return {
				ok: false,
				error: `description must be at most ${BOT_PROFILE_DESCRIPTION_MAX} characters`,
			};
		}
		if (description) next.description = description;
		else delete next.description;
		changed = true;
	}

	if (params.avatar !== undefined) {
		const avatar = params.avatar.trim();
		// A photo supplied by the model itself (data URL, or an image file
		// already inside this bot's workspace) is stored first and worn as
		// the `photo` token — the same two shapes the reference islands
		// accept, bounded by the same mime/size rules as the picker upload.
		if (isAvatarInlinePhotoInput(avatar)) {
			const stored = await normalizeAndWriteBotAvatarPhotoFromInput(bot.id, avatar, agentDir);
			if (!stored.ok) return stored;
			next.avatar = "photo";
			changed = true;
		} else if (isAvatarPhotoFilePath(avatar)) {
			const workspace = resolveBotWorkspace(bot, agentDir);
			if ("error" in workspace) return { ok: false, error: workspace.error };
			const stored = await normalizeAndWriteBotAvatarPhotoFromFile(bot.id, avatar, {
				baseDir: workspace.path,
				agentDir,
				callerBotId: bot.id,
			});
			if (!stored.ok) return stored;
			next.avatar = "photo";
			changed = true;
		} else {
			const valid = validateBotAvatar(avatar, bot.id);
			if (!valid.ok) return valid;
			if ((avatar === "photo" || avatar.startsWith("photo:")) && !botHasAvatarPhoto(bot.id, agentDir)) {
				return {
					ok: false,
					error: "no photo has been uploaded for this bot yet; upload one from its appearance picker in the app first, or pass a data URL or workspace image path instead",
				};
			}
			if (avatar) next.avatar = avatar;
			else delete next.avatar;
			changed = true;
		}
	}

	if (params.model !== undefined) {
		const model = params.model.trim();
		if (model) next.model = model;
		else delete next.model;
		changed = true;
	}

	if (params.color !== undefined) {
		const color = params.color.trim();
		if (!color) {
			delete next.color;
			changed = true;
		} else if (!isLegalBotTint(color)) {
			return {
				ok: false,
				error: `unknown colour "${params.color}": use one of the twelve catalogue hex values`,
			};
		} else {
			next.color = matchingTint(color);
			changed = true;
		}
	}

	const personaParts = {
		identity: params.identity,
		soul: params.soul,
		user: params.user,
	} as const;
	let personaChanged = false;
	for (const [part, text] of Object.entries(personaParts) as Array<
		["identity" | "soul" | "user", string | undefined]
	>) {
		if (text === undefined) continue;
		writeBotPersonaPart(bot.id, part, text, agentDir);
		personaChanged = true;
	}

	if (!changed && !personaChanged) {
		return {
			ok: false,
			error: "update needs name, title, description, avatar, color, model, or a persona field",
		};
	}
	if (changed) writeBot(next, agentDir);
	const stored = readBot(bot.id, agentDir) ?? next;
	return { ok: true, bot: stored };
}

/**
 * Build the `manage_bot_profile` tool for one bot session.
 *
 * The bot id is closed over at session create/resume so the tool can never
 * point at a different bot, even if the model invents one in the arguments.
 */
export function createManageBotProfileTool(handle: ManageBotProfileHandle): CustomTool<typeof manageBotProfileSchema> {
	return {
		name: "manage_bot_profile",
		label: "Bot profile",
		loadMode: "essential",
		description:
			"Read or update this bot's display name, role label (title), purpose sentence (description), avatar, colour and model. get returns the current values (including title, description, model and hasAvatarPhoto) plus the families, Aora styles and colours you may legally set; pass includeAvatarImage: true to also attach your current custom photo avatar as an image block. update writes only the fields you send — you may change your own model (provider/id, optional :level thinking suffix; empty clears to the inherited default), but not your preset, workspace or flags, and never another bot. The avatar accepts a catalogue token, a photo data URL, raw <svg> markup, or a local image/SVG file path (oversized images are auto-resized and SVGs are rasterized to PNG). Optional identity, soul and user fields replace the matching persona note. Allowed in this bot's own session without a confirmation prompt; invalid values are rejected.",
		parameters: manageBotProfileSchema,
		approval: (args: unknown) => {
			const action =
				args !== null && typeof args === "object" && "action" in args
					? (args as { action?: unknown }).action
					: undefined;
			if (action === "get") return "read";
			return { tier: "write", policy: "allow" };
		},
		async execute(
			_toolCallId: string,
			params: BotProfileParams,
			_onUpdate,
			_ctx: CustomToolContext,
		): Promise<AgentToolResult<any, typeof manageBotProfileSchema.infer>> {
			const agentDir = handle.agentDir();
			const bot = readBot(handle.botId, agentDir);
			if (!bot) {
				return jsonResult({
					ok: false,
					error: `unknown bot "${handle.botId}": this tool only works in that bot's own session`,
				});
			}
			if (params.action === "get") {
				const photo = params.includeAvatarImage ? readBotAvatarPhoto(bot.id, agentDir) : null;
				return jsonResult(profileSnapshot(bot, agentDir), photo);
			}
			const result = await applyUpdate(bot, params, agentDir);
			if (!result.ok) return jsonResult(result);
			handle.onChanged?.();
			return jsonResult(profileSnapshot(result.bot, agentDir));
		},
	};
}
