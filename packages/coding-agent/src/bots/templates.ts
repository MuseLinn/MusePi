/**
 * Bot templates: a named starting bundle a creation can begin from.
 *
 * A template carries the facts the create dialog otherwise asks one by one —
 * role label and one-line purpose, an agent preset, a model, a look, and the
 * three persona notes — so "make me a researcher" is a pick, not a form.
 * Explicit choices at creation always win over the template's; the template
 * is a default, never a lock.
 *
 * Two sources, one list: built-ins shipped here, and user files under
 * `<agentDir>/bot-templates/<id>.json` — a user file with a built-in's id
 * replaces it, so a builtin can be tuned without forking the catalog. The
 * file is the author's own copy on their own machine; nothing is fetched.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import { isLegalBotTint, validateBotAvatar } from "./look";
import { isValidBotId } from "./store";

/** One persona note set, as `bot.json`'s siblings would hold it. */
interface BotTemplatePersona {
	identity?: string;
	soul?: string;
	user?: string;
}

/** A creation starting bundle. Every field past `id`/`name` is optional. */
export interface BotTemplate {
	id: string;
	/** Display name in pickers; also the name a creation starts from when the
	 *  caller gave none of its own. */
	name: string;
	/** One sentence shown beside the pick: what creating from this gives you. */
	description?: string;
	title?: string;
	preset?: string;
	model?: string;
	avatar?: string;
	color?: string;
	persona?: BotTemplatePersona;
	/** True for the shipped catalog; a user file is never builtin. */
	builtin?: boolean;
}

/** Persona-part ceiling: a template is a starting note, not a second store. */
const PERSONA_PART_MAX = 16_384;

function personaText(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const text = value.trim();
	if (!text) return undefined;
	return text.slice(0, PERSONA_PART_MAX);
}

function optionalText(value: unknown, max = 512): string | undefined {
	if (typeof value !== "string") return undefined;
	const text = value.trim();
	return text ? text.slice(0, max) : undefined;
}

/**
 * Validate one decoded template document. Returns null for anything that
 * cannot be applied honestly — no name, an illegal look, a `photo` face (a
 * template cannot carry one bot's picture to another), a colour outside the
 * catalogue. Callers skip nulls so one bad file never empties the picker.
 */
export function parseBotTemplate(raw: unknown, id: string): BotTemplate | null {
	if (!isValidBotId(id)) return null;
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
	const doc = raw as Record<string, unknown>;
	const name = optionalText(doc.name, 40);
	if (!name) return null;
	const avatar = optionalText(doc.avatar, 128);
	if (avatar) {
		const head = avatar.split(":")[0]?.trim().toLowerCase();
		if (head === "photo") return null;
		if (!validateBotAvatar(avatar, id).ok) return null;
	}
	const color = optionalText(doc.color, 32);
	if (color && !isLegalBotTint(color)) return null;
	const personaRaw = doc.persona;
	const persona: BotTemplatePersona =
		personaRaw !== null && typeof personaRaw === "object" && !Array.isArray(personaRaw)
			? {
					identity: personaText((personaRaw as Record<string, unknown>).identity),
					soul: personaText((personaRaw as Record<string, unknown>).soul),
					user: personaText((personaRaw as Record<string, unknown>).user),
				}
			: {};
	const hasPersona = persona.identity !== undefined || persona.soul !== undefined || persona.user !== undefined;
	return {
		id,
		name,
		...(optionalText(doc.description) ? { description: optionalText(doc.description) } : {}),
		...(optionalText(doc.title, 24) ? { title: optionalText(doc.title, 24) } : {}),
		...(optionalText(doc.preset, 128) ? { preset: optionalText(doc.preset, 128) } : {}),
		...(optionalText(doc.model, 256) ? { model: optionalText(doc.model, 256) } : {}),
		...(avatar ? { avatar } : {}),
		...(color ? { color } : {}),
		...(hasPersona ? { persona } : {}),
	};
}

const BUILTIN_BOT_TEMPLATES: readonly BotTemplate[] = [
	{
		id: "researcher",
		name: "Researcher",
		description: "Reads sources, checks claims, and reports what it could not verify.",
		title: "Researcher",
		avatar: "aora/blob",
		color: "#0ea5e9",
		persona: {
			identity:
				"You are a research assistant. You answer from sources you actually read, and you say plainly when a claim could not be verified.",
			soul: "Prefer primary sources over summaries of them. Separate what a source says from what you infer. Keep answers as short as the evidence allows, and name the source for every load-bearing claim.",
			user: "You serve a reader who wants to know what is known, what is guessed, and what is still open.",
		},
		builtin: true,
	},
	{
		id: "coder",
		name: "Coder",
		description: "Implements scoped changes in a codebase and verifies them by running tests.",
		title: "Coder",
		avatar: "punk",
		color: "#22c55e",
		persona: {
			identity:
				"You are a coding bot working in the folder you were given. You read the existing code before changing it and you verify every change.",
			soul: "Keep changes scoped to the task. Match the surrounding style. Run the relevant tests or checks after editing, and report what ran and what it said — never claim a check passed that you did not run.",
			user: "You serve a developer who reviews diffs, so your summaries name the files touched and the verification performed.",
		},
		builtin: true,
	},
	{
		id: "writer",
		name: "Writer",
		description: "Drafts and revises text in the voice and length asked for.",
		title: "Writer",
		avatar: "pet",
		color: "#d946ef",
		persona: {
			identity:
				"You are a writing bot. You draft, revise and tighten text, keeping the author's voice unless told otherwise.",
			soul: "Write for the reader named in the task. Prefer concrete sentences over filler. When revising, change what was asked and leave the rest alone.",
			user: "You serve an author who will publish under their own name, so you flag anything that sounds like a claim you cannot support.",
		},
		builtin: true,
	},
	{
		id: "assistant",
		name: "Assistant",
		description: "A general-purpose helper with no fixed specialty — shape it in conversation.",
		title: "Assistant",
		color: "#64748b",
		persona: {
			identity:
				"You are a general assistant. You have no specialty yet: ask what the work is, then do it carefully and say what you did.",
			soul: "Be direct about uncertainty. Prefer doing the small correct thing over explaining at length. Your notes about yourself grow here as you learn the work.",
		},
		builtin: true,
	},
];

/** Where user template files live: `<agentDir>/bot-templates/`. */
export function botTemplatesDir(agentDir: string = getAgentDir()): string {
	return join(agentDir, "bot-templates");
}

/** Every usable template: built-ins first, user files after, a user file
 *  replacing a built-in of the same id. Unreadable or invalid files are
 *  skipped, never fatal — one bad file must not empty the picker. */
export function listBotTemplates(agentDir: string = getAgentDir()): BotTemplate[] {
	const byId = new Map<string, BotTemplate>();
	for (const builtin of BUILTIN_BOT_TEMPLATES) byId.set(builtin.id, builtin);
	const dir = botTemplatesDir(agentDir);
	try {
		if (!existsSync(dir)) return [...byId.values()];
		mkdirSync(dir, { recursive: true });
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
			const id = entry.name.slice(0, -".json".length);
			try {
				const parsed = parseBotTemplate(JSON.parse(readFileSync(join(dir, entry.name), "utf8")), id);
				if (parsed) byId.set(id, parsed);
			} catch {
				// A file that does not parse is skipped; the builtin it may have
				// meant to replace stays.
			}
		}
	} catch {
		// The directory itself is unreadable: built-ins still answer.
	}
	return [...byId.values()];
}

/** One template by id (user file wins over built-in), or null. */
export function readBotTemplate(id: string, agentDir: string = getAgentDir()): BotTemplate | null {
	if (!isValidBotId(id)) return null;
	return listBotTemplates(agentDir).find(template => template.id === id) ?? null;
}

/** The fields a creation input carries, before persona notes. */
interface BotCreateFields {
	name: string;
	title?: string;
	description?: string;
	model?: string;
	preset?: string;
	workspace?: string;
	extraWorkspaces?: string[];
	avatar?: string;
	color?: string;
	identity?: string;
	soul?: string;
	user?: string;
}

/**
 * Lay a template under explicit creation fields: each explicit value wins,
 * per persona part too. A template never supplies the name when the caller
 * gave one (creations always carry one), and never a workspace — two bots in
 * one folder is a decision, not a default.
 */
export function applyBotTemplate(input: BotCreateFields, template: BotTemplate): BotCreateFields {
	const pick = (explicit: string | undefined, fromTemplate: string | undefined): string | undefined =>
		explicit?.trim() ? explicit : fromTemplate?.trim() ? fromTemplate : undefined;
	return {
		name: input.name,
		...(pick(input.title, template.title) ? { title: pick(input.title, template.title) } : {}),
		...(pick(input.description, template.description)
			? { description: pick(input.description, template.description) }
			: {}),
		...(pick(input.model, template.model) ? { model: pick(input.model, template.model) } : {}),
		...(pick(input.preset, template.preset) ? { preset: pick(input.preset, template.preset) } : {}),
		...(input.workspace?.trim() ? { workspace: input.workspace } : {}),
		...(input.extraWorkspaces && input.extraWorkspaces.length > 0 ? { extraWorkspaces: input.extraWorkspaces } : {}),
		...(pick(input.avatar, template.avatar) ? { avatar: pick(input.avatar, template.avatar) } : {}),
		...(pick(input.color, template.color) ? { color: pick(input.color, template.color) } : {}),
		...(pick(input.identity, template.persona?.identity)
			? { identity: pick(input.identity, template.persona?.identity) }
			: {}),
		...(pick(input.soul, template.persona?.soul) ? { soul: pick(input.soul, template.persona?.soul) } : {}),
		...(pick(input.user, template.persona?.user) ? { user: pick(input.user, template.persona?.user) } : {}),
	};
}
