/**
 * Reading bot identities from files.
 *
 * The import rule used to exist three times — the bot lane's panel, the
 * first-run page and the settings dialog each had their own copy — which meant
 * an import could be accepted by one entry point and rejected by another. It
 * lives here so a field the store gains is added once.
 *
 * The id grammar is not desktop-only: the phone's session sheet mints ids with
 * the same rule, so it lives in `@musepi/pi-utils/bot-id` and is re-exported
 * here for the desktop callers that already import from this module.
 *
 * Why `lib/` and not the plugin: a host component must not reach into a plugin,
 * and the first-run page is a host component. `lib/` is the seam both sides may
 * depend on.
 */
import { freeBotId } from "@musepi/pi-utils/bot-id";

export { freeBotId };

/** The fields an imported file may set. Everything else is dropped: a file is
 *  input, and an identity carries exactly what `bot.upsert` accepts. */
const IMPORTABLE: ReadonlySet<string> = new Set([
	"name",
	"title",
	"description",
	"avatar",
	"color",
	"preset",
	"model",
	"workspace",
	"pinned",
	"hidden",
]);

/**
 * A bot identity read from a file, ready to be written.
 *
 * Accepts either a bare identity (`{ name, model, … }`, what export writes) or
 * the whole `bot.upsert` request wrapped in `{ bot: … }`, so a hand-written file
 * and an exported one both work. The id is never taken from the file: an
 * imported identity must not be able to overwrite an existing bot, and the
 * file's id may be from another profile — a fresh slug from the name is the
 * safe reading of "import".
 *
 * `main` is deliberately not importable: there is at most one, and a file
 * claiming it would silently re-order somebody's fleet.
 */
export function identityFromImport(
	raw: unknown,
	taken: readonly string[],
): { id: string; identity: Record<string, unknown> } {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw))
		throw new Error("The file does not contain a bot.");
	const source = raw as Record<string, unknown>;
	const record =
		source.bot !== null && typeof source.bot === "object" && !Array.isArray(source.bot)
			? (source.bot as Record<string, unknown>)
			: source;
	const name = typeof record.name === "string" ? record.name.trim() : "";
	if (!name) throw new Error("The file has no bot name.");
	const identity: Record<string, unknown> = { name };
	for (const key of IMPORTABLE) {
		const value = record[key];
		// Only the declared shapes: a `model: 42` would be accepted by JSON and
		// then dropped by the store's own read-back, which reads as "imported".
		if (key === "pinned" || key === "hidden") {
			if (typeof value === "boolean") identity[key] = value;
			continue;
		}
		if (typeof value === "string" && value.trim()) identity[key] = value.trim();
	}
	return { id: freeBotId(name, taken), identity };
}

/**
 * The portable bot package (`musepi.package`, openmaus.package口径): one
 * plain-text JSON document carrying identity + persona notes + skills +
 * routines. Pure text — no login state, no credentials, no chat history —
 * so it can travel by file, paste, or QR-carried text. `version` is the
 * package schema version, bumped only when a reader must refuse a file.
 */
export const BOT_PACKAGE_FORMAT = "musepi.package";
export const BOT_PACKAGE_VERSION = 1;

/** One skill in a package: name + full text. Enablement never travels —
 *  import always lands skills parked for review (see {@link parseBotPackage}). */
export interface BotPackageSkill {
	name: string;
	description?: string;
	instructions: string;
}

/** A parsed import, ready to apply conservatively: the identity to upsert,
 *  persona notes to write, skills to park for review, and routines to
 *  create paused. Nothing here is applied yet — parsing never writes. */
export interface ParsedBotPackage {
	id: string;
	identity: Record<string, unknown>;
	persona?: { identity?: string; soul?: string; user?: string };
	skills: Array<BotPackageSkill & { enabled: false; review: true }>;
	routines: Array<Record<string, unknown>>;
	/** Connector app declarations seen in a source file (e.g. Grok `apps`).
	 *  Entries carrying an `mcp_url` land as disabled pending-review connector
	 *  drafts (daemon-side, `connectors.importAppDrafts`); entries without a
	 *  URL stay recorded names only. Nothing auto-connects either way. */
	pendingApps: Array<{ name: string; url?: string }>;
}

const SECRET_KEY_PATTERNS: readonly RegExp[] = [
	/apikey|api[-_]key/i,
	/secret|password|passwd|credential/i,
	/authorization|bearer/i,
	/private[-_]?key/i,
	/(^|[^a-z])token([^a-z]|$)/i,
	/access[-_]?token|auth[-_]?token/i,
];

/**
 * Find a credential-shaped KEY anywhere in the document (values are text and
 * may legitimately discuss tokens). Returns its dotted path, or null. The
 * import refuses the whole package on a hit: a file carrying key material
 * is not a bot package, whatever else it also contains — silently dropping
 * the key would let a credential leak look like a clean import.
 */
export function findSecretKey(value: unknown, at = ""): string | null {
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			const hit = findSecretKey(value[i], `${at}[${i}]`);
			if (hit) return hit;
		}
		return null;
	}
	if (value === null || typeof value !== "object") return null;
	for (const [key, child] of Object.entries(value)) {
		if (SECRET_KEY_PATTERNS.some(pattern => pattern.test(key))) return at ? `${at}.${key}` : key;
		const hit = findSecretKey(child, at ? `${at}.${key}` : key);
		if (hit) return hit;
	}
	return null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function textOf(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** One imported skill row, or undefined when the row cannot name/body a skill. */
function packageSkillOf(raw: unknown): (BotPackageSkill & { enabled: false; review: true }) | undefined {
	const record = asRecord(raw);
	if (!record) return undefined;
	const name = textOf(record.name);
	const instructions =
		textOf(record.instructions) ?? textOf(record.content) ?? textOf(record.body) ?? textOf(record.text);
	if (!name || !instructions) return undefined;
	const description = textOf(record.description);
	// Conservative import, encoded here so no caller can forget it: skills
	// land parked for the person's review (`review: true`), never active.
	return { name, ...(description ? { description } : {}), instructions, enabled: false, review: true };
}

const ROUTINE_KEYS = [
	"name",
	"triggers",
	"schedule",
	"endsAt",
	"prompt",
	"cwd",
	"model",
	"thinkingLevel",
	"target",
	"create",
	"silent",
] as const;

/**
 * One imported routine, remapped onto the freshly minted bot id and forced
 * paused, or undefined when the row cannot become a task (no name/prompt/
 * trigger). Runtime state (last run, next run, session pointers) never
 * travels: the daemon mints fresh state on upsert.
 */
function packageRoutineOf(raw: unknown, newBotId: string): Record<string, unknown> | undefined {
	const record = asRecord(raw);
	if (!record) return undefined;
	const name = textOf(record.name);
	const prompt = textOf(record.prompt);
	const hasTrigger = record.triggers !== undefined || record.schedule !== undefined;
	if (!name || !prompt || !hasTrigger) return undefined;
	const routine: Record<string, unknown> = { name, prompt, enabled: false };
	for (const key of ROUTINE_KEYS) {
		if (key === "name" || key === "prompt") continue;
		const value = record[key];
		if (value !== undefined) routine[key] = value;
	}
	const target = asRecord(routine.target);
	if (target) {
		const remapped: Record<string, unknown> = { ...target };
		if (
			remapped.kind === "session" &&
			typeof remapped.sessionId === "string" &&
			remapped.sessionId.startsWith("bot:")
		)
			remapped.sessionId = `bot:${newBotId}`;
		if (remapped.kind === "new_once") delete remapped.createdSessionId;
		routine.target = remapped;
	}
	const create = asRecord(routine.create);
	if (create) routine.create = { ...create, botId: newBotId };
	if (record.botId !== undefined || target !== undefined || create) routine.botId = newBotId;
	return routine;
}

function personaOf(raw: unknown): { identity?: string; soul?: string; user?: string } | undefined {
	const record = asRecord(raw);
	if (!record) return undefined;
	const persona: { identity?: string; soul?: string; user?: string } = {};
	for (const part of ["identity", "soul", "user"] as const) {
		const text = typeof record[part] === "string" ? (record[part] as string) : undefined;
		if (text?.trim()) persona[part] = text;
	}
	return Object.keys(persona).length > 0 ? persona : undefined;
}

/**
 * Parse one import file into its conservative apply-plan.
 *
 * Two source shapes:
 * - `musepi.package` v1 (our export): `{format, version, bot, skills?,
 *   routines?, memories?}` — `memories` holds the persona three-part texts.
 * - A Grok-style single JSON (`{name, title, instructions, memories,
 *   user_facts, skills, routines, apps}`): instructions → IDENTITY,
 *   user_facts → USER, memories → SOUL; `apps` are recorded as pending
 *   review only (their `mcp_url`s never become connectors from a file).
 *
 * A bare legacy `{bot:{…}}` identity file also parses (identity only).
 * The whole package is refused when any key is credential-shaped, when the
 * package version is newer than this reader, or when no bot name exists.
 * The id is always minted fresh via {@link freeBotId} — a file can never
 * overwrite an existing bot.
 */
export function parseBotPackage(raw: unknown, taken: readonly string[]): ParsedBotPackage {
	const secretAt = findSecretKey(raw);
	if (secretAt)
		throw new Error(
			`The file carries a credential-shaped key ("${secretAt}") and was refused whole — remove credential fields and try again.`,
		);
	const source = asRecord(raw);
	if (!source) throw new Error("The file does not contain a bot.");
	if (source.format === BOT_PACKAGE_FORMAT) {
		const version = source.version;
		if (typeof version !== "number" || version > BOT_PACKAGE_VERSION)
			throw new Error(
				`Unsupported bot package version: ${String(version)} (this reader understands up to ${BOT_PACKAGE_VERSION}).`,
			);
	}
	const { id, identity } = identityFromImport(raw, taken);
	let persona = personaOf(source.memories) ?? personaOf(source.persona);
	const skills: ParsedBotPackage["skills"] = [];
	const skillRows = Array.isArray(source.skills) ? source.skills : [];
	for (const row of skillRows) {
		const skill = packageSkillOf(row);
		if (skill) skills.push(skill);
	}
	const routines: ParsedBotPackage["routines"] = [];
	const routineRows = Array.isArray(source.routines) ? source.routines : [];
	for (const row of routineRows) {
		const routine = packageRoutineOf(row, id);
		if (routine) routines.push(routine);
	}
	const pendingApps: ParsedBotPackage["pendingApps"] = [];
	if (Array.isArray(source.apps)) {
		for (const row of source.apps) {
			const record = asRecord(row);
			const url = textOf(record?.mcp_url) ?? textOf(record?.url);
			const name = textOf(record?.name) ?? url;
			if (name) pendingApps.push({ name, ...(url ? { url } : {}) });
		}
	}
	// Grok single-JSON field spellings (only when the package sections above
	// did not already supply a persona): instructions are the identity note,
	// user_facts who the bot serves, memories how it behaves.
	if (!persona) {
		const grok: { identity?: string; soul?: string; user?: string } = {};
		const instructions = textOf(source.instructions);
		if (instructions) grok.identity = instructions;
		const userFacts = source.user_facts;
		const userText =
			typeof userFacts === "string"
				? userFacts
				: Array.isArray(userFacts)
					? userFacts.filter(t => typeof t === "string").join("\n")
					: undefined;
		if (userText?.trim()) grok.user = userText;
		const memories = source.memories;
		const soulText =
			typeof memories === "string"
				? memories
				: Array.isArray(memories)
					? memories.filter(t => typeof t === "string").join("\n")
					: undefined;
		if (soulText?.trim()) grok.soul = soulText;
		if (Object.keys(grok).length > 0) persona = grok;
	}
	return { id, identity, persona, skills, routines, pendingApps };
}

/** The structural RPC surface the import apply needs; the daemon arrives via
 *  the caller's client, so tests pass a recording stub. */
export interface BotPackageRpc {
	request<T>(method: string, params?: unknown): Promise<T>;
}

/**
 * Apply a parsed package, conservatively and in order: identity upsert →
 * persona notes → skills parked for review (`bot.importSkills`) → routines
 * created paused (`cron.upsert`, each already `enabled: false` from the
 * parser). Per-routine and per-persona-part failures are collected into
 * `warnings`, not fatal: the bot exists and its core identity landed even
 * when one routine's schedule shape is refused by the target daemon.
 */
export async function applyBotPackage(
	rpc: BotPackageRpc,
	parsed: ParsedBotPackage,
): Promise<{ skillsParked: number; routinesCreated: number; appDraftsCreated: number; warnings: string[] }> {
	const warnings: string[] = [];
	await rpc.request("bot.upsert", { id: parsed.id, ...parsed.identity });
	if (parsed.persona) {
		for (const part of ["identity", "soul", "user"] as const) {
			const text = parsed.persona[part];
			if (!text) continue;
			try {
				await rpc.request("bot.personaWrite", { id: parsed.id, part, text });
			} catch (error) {
				warnings.push(`${part}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	}
	let skillsParked = 0;
	if (parsed.skills.length > 0) {
		const result = await rpc.request<{ parked: string[]; skipped: Array<{ name: string }> }>("bot.importSkills", {
			id: parsed.id,
			skills: parsed.skills,
		});
		skillsParked = result.parked.length;
		for (const skipped of result.skipped) warnings.push(`skill ${skipped.name}: not parked`);
	}
	let appDraftsCreated = 0;
	const appDrafts = parsed.pendingApps.filter(app => app.url);
	if (appDrafts.length > 0) {
		try {
			const result = await rpc.request<{ created: string[] }>("connectors.importAppDrafts", { apps: appDrafts });
			appDraftsCreated = result.created.length;
		} catch (error) {
			warnings.push(`apps: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	let routinesCreated = 0;
	for (const routine of parsed.routines) {
		try {
			await rpc.request("cron.upsert", { task: routine });
			routinesCreated += 1;
		} catch (error) {
			warnings.push(`routine ${String(routine.name)}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return { skillsParked, routinesCreated, appDraftsCreated, warnings };
}
