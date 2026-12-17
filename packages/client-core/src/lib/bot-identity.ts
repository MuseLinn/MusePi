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
	"extraWorkspaces",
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
		if (key === "extraWorkspaces") {
			if (Array.isArray(value)) {
				const paths = [
					...new Set(
						value.filter((p): p is string => typeof p === "string" && p.trim().length > 0).map(p => p.trim()),
					),
				];
				if (paths.length > 0) identity[key] = paths;
			}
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
	/** Grok handover note (where its work stands), when the source carried
	 *  one. Lands as a marked section at the top of SOUL — see the import
	 *  preview; the field is absent (not empty) when none was written. */
	handover?: string;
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
	const name = textOf(record.name) ?? textOf(record.title);
	// MusePi spelling is `prompt`; the Grok export spells it `instruction`.
	const prompt = textOf(record.prompt) ?? textOf(record.instruction) ?? textOf(record.instructions);
	const grokCron = textOf(record.schedule_cron) ?? textOf(record.cron) ?? textOf(record.cronExpression);
	const hasTrigger = record.triggers !== undefined || record.schedule !== undefined || grokCron !== undefined;
	if (!name || !prompt || !hasTrigger) return undefined;
	const routine: Record<string, unknown> = { name, prompt, enabled: false };
	for (const key of ROUTINE_KEYS) {
		if (key === "name" || key === "prompt") continue;
		const value = record[key];
		if (value !== undefined) routine[key] = value;
	}
	// Grok cron spelling → MusePi schedule trigger (the routine still lands
	// paused; enablement stays the person's call).
	if (grokCron !== undefined && routine.triggers === undefined && routine.schedule === undefined) {
		routine.triggers = [{ kind: "schedule", schedule: { kind: "cron", cron: grokCron } }];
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

/** Unwrap a `{bots:[…]}` export document to the single-bot record the
 *  parser reads. Same-name split parts merge their list sections in order;
 *  text fields keep the longest non-empty value (the split prompt puts
 *  title/description/instructions in the first part only). A document with
 *  more than one distinct bot name is refused rather than guessed at. */
function unwrapBots(source: Record<string, unknown>): Record<string, unknown> {
	if (!Array.isArray(source.bots)) return source;
	const parts = source.bots.flatMap(row => {
		const record = asRecord(row);
		return record ? [record] : [];
	});
	if (parts.length === 0) return source;
	const names = new Set(parts.map(part => (textOf(part.name) ?? "").toLowerCase()).filter(Boolean));
	if (names.size > 1) {
		throw new Error(
			`The file carries ${names.size} different bots (${[...names].join(", ")}); import one bot at a time.`,
		);
	}
	const merged: Record<string, unknown> = { ...parts[0] };
	const pickLongest = (key: string): void => {
		let best = textOf(merged[key]);
		for (const part of parts.slice(1)) {
			const candidate = textOf(part[key]);
			if (candidate && (!best || candidate.length > best.length)) best = candidate;
			if (candidate) merged[key] = best;
		}
	};
	for (const key of ["title", "description", "instructions", "handover"]) pickLongest(key);
	for (const key of ["skills", "routines", "memories", "user_facts", "apps"]) {
		const rows = parts.flatMap(part => (Array.isArray(part[key]) ? part[key] : []));
		if (rows.length > 0) merged[key] = rows;
	}
	return merged;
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
	const source0 = asRecord(raw);
	if (!source0) throw new Error("The file does not contain a bot.");
	// Grok export documents carry `bots: [...]` (possibly split across parts
	// with the same name). Unwrap to the single-bot shape parseBotPackage
	// reads, merging same-name parts' arrays in order.
	const source = unwrapBots(source0);
	if (source.format === BOT_PACKAGE_FORMAT) {
		const version = source.version;
		if (typeof version !== "number" || version > BOT_PACKAGE_VERSION)
			throw new Error(
				`Unsupported bot package version: ${String(version)} (this reader understands up to ${BOT_PACKAGE_VERSION}).`,
			);
	}
	const { id, identity } = identityFromImport(source, taken);
	let persona = personaOf(source.memories) ?? personaOf(source.persona);
	const handoverRaw = source.handover;
	const handoverText =
		typeof handoverRaw === "string"
			? handoverRaw
			: Array.isArray(handoverRaw)
				? handoverRaw.filter(t => typeof t === "string").join("\n")
				: undefined;
	const handover = handoverText?.trim() ? handoverText.trim() : undefined;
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
	return { id, identity, persona, ...(handover ? { handover } : {}), skills, routines, pendingApps };
}

/** The prompt the person pastes into Grok Bot (written for this surface,
 *  field list per the OpenMausBot move docs: name/title/instructions/
 *  memories/user_facts/handover/skills/routines/apps; no secrets; unread
 *  fields stated, never guessed). */
export const GROK_EXPORT_PROMPT = `I'm moving to a new assistant and need a complete, machine-readable copy of your setup. Do not change, pause or delete anything while you write it.

Write one JSON document with exactly this shape, then save it as grok-bot-export-<your name>.json (your name in lowercase, spaces as hyphens): in my Downloads folder if you can write to my computer, otherwise in your workspace, and attach it to your reply. If you cannot attach files, put the whole document in a single \`\`\`json code block instead.

{
  "format": "grok-bot-export",
  "version": 1,
  "bots": [{
    "name": "your name",
    "title": "your label or job title, or empty",
    "instructions": "your full role, job description and lasting rules, verbatim where you can",
    "memories": ["each thing you remember about the work, one string per fact"],
    "user_facts": ["each fact you know about me (name, time zone, preferences), one per string"],
    "handover": "your handover note: for each project or ongoing piece of work, what it is, where it stands, the next steps, open questions, decisions made, and the files it uses (each file's name and what it holds). Plain text, under 100 lines",
    "skills": [{"name": "skill name", "description": "when to use it", "instructions": "the COMPLETE skill text, every step, verbatim"}],
    "routines": [{"name": "routine name", "instruction": "the COMPLETE instruction the routine runs, verbatim", "trigger": "schedule | slack | github | email | webhook | other", "schedule_cron": "5-field cron expression (empty when not on a schedule)", "schedule_text": "when to run, in words", "timezone": "IANA time zone", "paused": false}],
    "apps": [{"name": "connected app or MCP server name", "mcp_url": "remote MCP URL if any, else empty"}]
  }]
}

Rules: include EVERY routine you own (paused ones too) and EVERY skill enabled for you, with full text, not summaries. Write the handover note yourself, from what you know of your work. If you cannot read something, leave it out and tell me in your reply what you left out; never guess or fill it in from memory. Never include passwords, API keys, tokens, webhook keys, cookies or card numbers: leave those out entirely. Output valid JSON only. Never write a file larger than 3.5 MB — if one document would pass that, split it: send several complete documents in this same shape with the same bot name, each under 3.5 MB, each holding the part the others do not.`;

/** Drop commas that directly precede `}`/`]` outside string values. */
function dropTrailingCommas(text: string): string {
	let out = "";
	let quoted = false;
	let escaped = false;
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i]!;
		if (quoted) {
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === '"') quoted = false;
		} else if (ch === '"') quoted = true;
		else if (ch === "," && /^\s*[}\]]/.test(text.slice(i + 1, i + 200))) continue;
		out += ch;
	}
	return out;
}

function tryParseJson(text: string): unknown {
	for (const attempt of [text, dropTrailingCommas(text)]) {
		try {
			return JSON.parse(attempt) as unknown;
		} catch {
			// Next repair.
		}
	}
	return undefined;
}

/** Every top-level `{…}` in a chat reply, brace-matching that respects strings. */
function bracedObjects(text: string): string[] {
	const found: string[] = [];
	let unbalanced = 0;
	for (let at = text.indexOf("{"); at >= 0 && unbalanced < 50; ) {
		let depth = 0;
		let quoted = false;
		let end = -1;
		for (let i = at; i < text.length && end < 0; i += 1) {
			const ch = text[i]!;
			if (quoted) {
				if (ch === "\\") i += 1;
				else if (ch === '"') quoted = false;
			} else if (ch === '"') quoted = true;
			else if (ch === "{") depth += 1;
			else if (ch === "}" && --depth === 0) end = i;
		}
		if (end < 0) {
			unbalanced += 1;
			at = text.indexOf("{", at + 1);
		} else {
			found.push(text.slice(at, end + 1));
			at = text.indexOf("{", end + 1);
		}
	}
	return found;
}

function isImportDocument(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const record = value as Record<string, unknown>;
	return (
		record.format === BOT_PACKAGE_FORMAT ||
		record.format === "grok-bot-export" ||
		record.format === "openmaus.grok/1" ||
		Array.isArray(record.bots) ||
		(record.bot !== null && typeof record.bot === "object") ||
		typeof record.name === "string"
	);
}

/**
 * Recover import documents from a chat reply or pasted text: whole-text
 * JSON first, then the curly-quote repair, then every braced object in
 * order (multi-part replies concatenate). Throws with the position of the
 * first unrecoverable brace when nothing export-shaped is found — the UI
 * surfaces it verbatim instead of importing nothing silently.
 */
export function recoverImportDocuments(text: string): unknown[] {
	const repaired = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
	for (const version of repaired === text ? [text] : [text, repaired]) {
		const whole = tryParseJson(version.trim());
		if (whole !== undefined) {
			if (Array.isArray(whole)) {
				const docs = whole.filter(isImportDocument);
				if (docs.length) return docs;
			} else if (isImportDocument(whole)) return [whole];
		}
		const docs = bracedObjects(version).map(tryParseJson).filter(isImportDocument);
		if (docs.length) return docs;
	}
	const at = text.indexOf("{");
	throw new Error(
		at >= 0
			? `No complete bot document could be read (first “{” at character ${at}). The reply may be cut off — paste the rest, or ask the Bot to resend.`
			: "No bot document found in that text. Paste the Bot's whole reply, or choose the file it made.",
	);
}

/** What an import would bring over, for the pre-import preview (counts and
 *  presence only — the applied plan says the same numbers). */
export interface BotImportPreview {
	botName: string;
	skills: number;
	routines: number;
	memories: number;
	appsToConnect: number;
	appsRecordedOnly: number;
	hasHandover: boolean;
	nameTaken: boolean;
	rejectedFields: string[];
}

export function previewBotPackage(parsed: ParsedBotPackage, existingNames: readonly string[]): BotImportPreview {
	const name = String(parsed.identity.name ?? "");
	const memoriesCount = parsed.persona
		? [parsed.persona.identity, parsed.persona.soul, parsed.persona.user].filter(Boolean).length
		: 0;
	return {
		botName: name,
		skills: parsed.skills.length,
		routines: parsed.routines.length,
		memories: memoriesCount,
		appsToConnect: parsed.pendingApps.filter(app => app.url).length,
		appsRecordedOnly: parsed.pendingApps.filter(app => !app.url).length,
		hasHandover: parsed.handover !== undefined,
		nameTaken: existingNames.some(existing => existing.trim().toLowerCase() === name.trim().toLowerCase()),
		rejectedFields: collectRejectedFields(parsed),
	};
}

function collectRejectedFields(parsed: ParsedBotPackage): string[] {
	const fields: string[] = [];
	if (parsed.identity.main !== undefined) fields.push("main");
	if (parsed.identity.hidden !== undefined) fields.push("hidden");
	return fields;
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
	// Handover lands as a marked section at the TOP of SOUL (the OpenMausBot
	// MEMORY.md-first-section caliber adapted to our three-note persona):
	// the first thing read on every turn, replaceable on a re-move by a
	// follow-up import since the markers delimit it. No separate file.
	if (parsed.handover) {
		const heading = "## Where things stand (handover from Grok Bot)";
		const section = `<!-- handover:start -->\n${heading}\n\n${parsed.handover.trim()}\n<!-- handover:end -->`;
		const soul = parsed.persona?.soul?.trim();
		try {
			await rpc.request("bot.personaWrite", {
				id: parsed.id,
				part: "soul",
				text: soul ? `${section}\n\n${soul}` : section,
			});
		} catch (error) {
			warnings.push(`soul: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (parsed.persona) {
		for (const part of ["identity", "soul", "user"] as const) {
			// Soul was already written above when a handover exists (the
			// section carries the soul text after it); writing again here
			// would erase the handover.
			if (part === "soul" && parsed.handover) continue;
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
