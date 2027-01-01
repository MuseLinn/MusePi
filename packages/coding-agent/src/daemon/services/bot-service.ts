/**
 * BotService — bot identity CRUD as an L2 daemon service.
 *
 * Seam:
 * - Input: `bot.list` (`{}`), `bot.get` / `bot.delete` (`{ id }`), `bot.upsert`
 *   (one `BotIdentity`-shaped object), `bot.flags` (the boolean marks).
 *   The methods forward to the bot store under `<agentDir>/bots/`
 *   (`listBots` / `readBot` / `writeBot` / `deleteBot` / `setBotFlags`). Only
 *   delete reaches the daemon session host, through the two calls
 *   {@link BotServiceDeps} declares — the bot's own session and the host's
 *   tear-down.
 * - Output: `BotIdentity[]` for list, `BotIdentity | null` for get, `{ ok: true }`
 *   for upsert, `{ ok: boolean }` for delete. A successful write also calls
 *   optional `onChanged`, which the daemon uses to broadcast `bots.changed` so
 *   the panel, manage pane and chat header can refresh without waiting for the
 *   list poll. `session.list`'s `botName` still reads the store (the name cache
 *   is dropped on write).
 * - Lifecycle: stateless. `agentDir` is a getter the host evaluates at call
 *   time, so whichever directory it returns then is the one used; the service
 *   caches nothing, and `start`/`stop` are unimplemented.
 *
 * `bot.upsert` **replaces the whole identity**. `writeBot` persists exactly the
 * fields it is handed, so a call that omits `preset`, `model` or `workspace`
 * clears them from `bot.json`. There is no field-level patch: a patch cannot
 * say "clear this one", and every omitted field would need a default decided
 * here, a second place that knows the identity's shape. Callers send the full
 * identity — read the current one with `bot.get` first when only one field
 * changes. The service validates the shape before writing: the id and name, the
 * same string-only optional fields the store reads back, and a `workspace` the
 * create path would accept (a relative or missing folder would mint a bot whose
 * session can never start).
 *
 * `bot.delete` removes the identity directory and the bot's own session, then
 * stops. The workspace is **left alone**: a bot may point `workspace` at a real
 * project directory, so deleting it would destroy the person's files, and a
 * default `<botWorkspaceRoot>/<id>` holds exactly the files the bot was told to
 * keep. A live session is the failure this must not orphan — it is resolved by
 * the host (the one owner of "which session belongs to this bot", matched on the
 * owner marking, never on a directory) and torn down through the host's own
 * tear-down (journal, materialized row, transcript, subagent children). That
 * tear-down already refuses a streaming session, so a running turn leaves both
 * the identity and its session intact.
 *
 * Without a host the service is identity-only and cannot see sessions; the
 * daemon always supplies one, so that mode exists for tests and for a future
 * surface that only edits `bot.json`.
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import { freeBotId } from "@musepi/pi-utils/bot-id";
import type { BotActivityKind, BotActivityListResult, SessionPresencePhase } from "@musepi/pi-wire";
import { BOT_ACTIVITY_KINDS } from "@musepi/pi-wire";
import { YAML } from "bun";
import { writeManagedSkill } from "../../autolearn/managed-skills";
import { type ActivitySessionEntry, aggregateBotActivity } from "../../bots/activity";
import {
	botSkillsDir,
	listBotSkillNames,
	parkPendingLearning,
	type PendingLearning,
	readBotSkills,
	readPendingLearnings,
	removePendingLearning,
} from "../../bots/learnings";
import {
	BOT_FACE_COLORS,
	BOT_MATERIALS,
	isLegalBotFaceColor,
	isLegalBotMaterial,
	parseBotAvatar,
} from "../../bots/look";
import { botOpeningKickoff } from "../../bots/opening";
import { type BotSection, nextBotSectionId, readBotSections, writeBotSections } from "../../bots/sections";
import {
	addBotAvatarLibraryPhoto,
	BOT_AVATAR_LIBRARY_NAME_RE,
	BOT_AVATAR_PHOTO_MAX_BYTES,
	BOT_AVATAR_PHOTO_MIMES,
	BOT_CODE_MODES,
	BOT_COMPUTER_LEVEL_SET,
	BOT_COMPUTER_LEVELS,
	BOT_DEFAULT_MOOD_SET,
	BOT_DEFAULT_MOODS,
	BOT_PERMISSIONS,
	BOT_WORK_SURFACE_SET,
	BOT_WORK_SURFACES,
	type BotAvatarLibraryEntry,
	type BotAvatarPhotoMime,
	type BotComputerLevel,
	type BotDefaultMood,
	type BotFlags,
	botHasAvatarPhoto,
	type BotIdentity,
	botWorkspaceDir,
	type BotWorkSurface,
	deleteBot,
	deleteBotAvatarLibraryPhoto,
	deleteBotAvatarPhoto,
	duplicateBot,
	invalidBotIdMessage,
	isValidBotId,
	listBotAvatarLibrary,
	listBots,
	nextDuplicateBotName,
	parseBotAvatarPhotoDataUrl,
	parseBotCodeMode,
	readBot,
	readBotAvatarLibraryPhoto,
	readBotAvatarPhoto,
	readBotBackgroundImage,
	readBotMcpToken,
	readBotPersona,
	readBotWebhookSecret,
	resolveBotExtraWorkspaces,
	resolveBotWorkspace,
	revokeBotMcpToken,
	revokeBotWebhookSecret,
	rotateBotMcpToken,
	rotateBotWebhookSecret,
	setBotFlags,
	setBotPinOrder,
	validateBotBackground,
	writeBot,
	writeBotAvatarPhoto,
	writeBotBackgroundImage,
	writeBotPersonaPart,
} from "../../bots/store";
import { type BotTemplate, listBotTemplates } from "../../bots/templates";
import { type BotWork, isValidWorkId, listBotWorks } from "../../bots/work";
import { bindableEngines, validateEngineBinding } from "../../local-agents/binding";
import { sanitizeCustomLocalAgents } from "../../local-agents/custom";
import type { LocalDiscoverySource } from "../../local-agents/local-discovery";
import { sanitizeLocalAgentProfiles } from "../../local-agents/profiles";
import { readApprovalGrants, removeApprovalGrant } from "../approval-grants-store";
import { createSpecOf, type CronRun, type CronTask, targetOf } from "../crons";
import type { DaemonService } from "./types";

/** The host surface delete needs; structural so the service stays unit-testable. */
export interface BotServiceDeps {
	/** Whole-footprint deletion, host-side: EVERY session the bot owns
	 *  (promoted branches included), its routines disabled, its memory
	 *  cleared, delegation records and dangling group references scrubbed,
	 *  its daemon-assigned workspace removed, then the identity. Throws on a
	 *  streaming session before mutating anything. When present this is the
	 *  delete path; absent, the single-session fallback below applies. */
	deleteBotEverywhere?(botId: string): Promise<void>;
	/** The bot's own session, resolved by the host (owner marking, not cwd). */
	botSession(botId: string): string | null;
	/** Host teardown: journal, materialized row, transcript, subagent children.
	 *  Refuses a streaming session — deleting under a live turn is the host's
	 *  rule, not a second check here. */
	deleteSession(sessionId: string): Promise<void>;
	/** One-line activity for the panel's rows: the bot's last message, or what
	 *  its session is doing right now. Absent = the list shows no preview.
	 *
	 *  `phase` and `tool` are the session's own presence, carried through
	 *  unchanged: the row's face draws a different expression for "calling a
	 *  tool" than for "waiting on your approval", and a boolean would have
	 *  thrown that away at the one place it is authoritative. */
	botActivity?(botId: string): {
		text: string;
		working: boolean;
		phase: SessionPresencePhase;
		tool: string | null;
		updatedAt: number;
		/** Bots this one is waiting on to hand back delegated work. */
		waitingFor: Array<{ botId: string; name: string; since: number }>;
	} | null;
	/** Fired after a successful identity, flag or persona write, so a listener
	 *  can refresh surfaces that still poll `bot.list` as a fallback. */
	onChanged?(): void;
	/** Fired after an upsert that CHANGED the bot's model selector, so the
	 *  host can re-apply it to the bot's already-open conversation (the
	 *  identity model otherwise only binds at session creation). */
	onBotModelWritten?(botId: string): void | Promise<void>;
	/** Called after `bot.upsert` writes a changed `codeMode` so an idle live
	 *  session can be closed and reactivated with the updated tool assembly. */
	onBotCodeModeWritten?(botId: string): void | Promise<void>;
	/** Called after `bot.upsert` writes a changed `permission` so live sessions
	 *  pick up the updated approval mode immediately without waiting for resume. */
	onBotPermissionWritten?(botId: string): void | Promise<void>;
	/** Called after `bot.upsert` writes a changed `workSurface` ("Works on") so
	 *  live sessions enforce the updated surface immediately. */
	onBotWorkSurfaceWritten?(botId: string): void | Promise<void>;
	/** Called after `bot.upsert` writes a changed `computer.level` so live
	 *  sessions and helpers enforce tightened desktop access immediately. */
	onBotComputerLevelWritten?(botId: string): void | Promise<void>;
	/** Called after `bot.personaWrite` updates SOUL/USER/IDENTITY so idle live
	 *  sessions pick up the fresh persona on the next turn. */
	onBotPersonaWritten?(botId: string): void | Promise<void>;
	/** Preset hard-check for `bot.duplicate` (dsbot checkedPreset parity):
	 *  whether a pinned preset id is in the authoritative usable set.
	 *  Injected by the host (presets enumeration); absent = no check, the
	 *  pre-enumeration behaviour. */
	presetUsable?(presetId: string): Promise<boolean>;
	/** Every scheduled task in the daemon, for `bot.exportPackage`'s
	 *  routine section (the service owns the owned-filter). Absent =
	 *  exports carry no routines (identity-only hosts). */
	listAllRoutines?(): readonly CronTask[];
	/** Create/upsert a scheduled task, used when `bot.duplicate` opts into
	 *  `copyRoutines: true`. Absent = identity-only hosts skip routine cloning. */
	upsertRoutine?(task: CronTask): CronTask;
	/** Full cron run history for `bot.activity.list`. */
	listAllRoutineRuns?(): readonly CronRun[];
	/** Every session owned by a bot (current + rolled parts + host lookup). */
	botSessionIds?(botId: string): readonly string[];
	/** Read entries for a bot-owned session (live memory first, viewStore fallback). */
	readSessionEntries?(sessionId: string): readonly ActivitySessionEntry[];
	/** Loopback MCP endpoint URL for the settings face; null when the MCP
	 *  listener could not bind. */
	mcpEndpoint?(): string | null;
	/** Loopback webhook base URL for the settings face; null when the
	 *  webhook listener could not bind. */
	webhookEndpoint?(): string | null;
	/**
	 * Start (or resume) the bot's one conversation. Required for
	 * {@link BotService.opening}; identity-only hosts leave it unset.
	 */
	ensureBotSession?(botId: string): Promise<string>;
	/** True when the session has not yet spoken — the opening may fire. */
	sessionIsFresh?(sessionId: string): boolean;
	/** Deliver the synthetic kickoff on the live session. */
	promptOpening?(sessionId: string, text: string): Promise<void>;
	/** UI language for the kickoff wording, when the host knows it. */
	uiLanguage?(): string | undefined;
	/** Begin the bot's next conversation part (archive current, mint a fresh
	 *  session under the same identity, seed it with a handoff pack). Absent
	 *  = identity-only mode refuses `bot.newPart`. */
	startBotPart?(
		botId: string,
	): Promise<{ ok: true; sessionId: string; archivedSessionId: string | null } | { ok: false; reason: string }>;
	/** Person-initiated delegation actions (the GUI's works surface): the host
	 *  owns live turns, so cancel/resume/abandon/nudge forward to it with the
	 *  work's own parties as the actor — the person operates, the record
	 *  keeps both-side consistency. Absent = identity-only mode refuses. */
	cancelBotWork?(workId: string): Promise<{ workId: string; status: string } | { error: string }>;
	resumeBotWork?(workId: string): Promise<{ workId: string; status: string } | { error: string }>;
	abandonBotWork?(workId: string): Promise<{ workId: string; status: string } | { error: string }>;
	nudgeBotWork?(workId: string, text: string): Promise<{ ok: true } | { error: string }>;
	/** Generate avatar candidates through the existing image-generation
	 *  tool face (#W245): the host builds the tool context from the bot's
	 *  own live session, so provider resolution, credentials and timeouts
	 *  are the tool's own — this seam only carries the prompt in and the
	 *  candidate data URLs out. Absent on identity-only hosts, where
	 *  generation refuses explicitly. */
	generateAvatarImage?(
		botId: string,
		prompt: string,
		count: number,
	): Promise<{ dataUrls: string[]; failures: string[] }>;
}

/** No host: identity-only mode. `bot.delete` then leaves sessions untouched,
 *  which is why every daemon registration supplies {@link BotServiceDeps}. */
const IDENTITY_ONLY: BotServiceDeps = {
	botSession: () => null,
	deleteSession: async () => {},
};

/** One row of the panel: the identity plus what it last did. */
export interface BotListView extends BotIdentity {
	activity: {
		text: string;
		working: boolean;
		phase: SessionPresencePhase;
		tool: string | null;
		updatedAt: number;
		/** Running outgoing delegations: who the bot waits on to hand back, and
		 *  since when. Empty while idle; the row suppresses it while working. */
		waitingFor: Array<{ botId: string; name: string; since: number }>;
	} | null;
	/**
	 * One line of what the bot is for: the `description` field's own sentence
	 * when set, else the identity note's first line.
	 *
	 * The lane's rows answer "which bot do I want", and a bot that has never
	 * spoken could only answer it with "no messages yet" — a placeholder where
	 * the person's own sentence about the bot belongs. `description` is that
	 * sentence's field; the note's first line only survives as the fallback
	 * for identities written before the field existed. Truncated here rather
	 * than in each client: the note is prompt material and may be long.
	 */
	purpose?: string;
}

/** A delegation as the GUI reads it: the record plus both parties' names. */
export interface BotWorkView extends BotWork {
	fromName: string;
	toName: string;
}

/** Validate a delegation reference at the RPC boundary (same grammar as the store). */
function assertWorkId(route: string, id: unknown): string {
	if (typeof id !== "string" || !isValidWorkId(id)) throw new Error(`${route}: invalid work id "${String(id)}"`);
	return id;
}

/** Split a managed SKILL.md into its frontmatter description and body. */
function splitSkillFrontmatter(raw: string): { description?: string; body: string } {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
	if (!match) return { body: raw };
	const description = /^description:[ \t]*(.+)$/m
		.exec(match[1] ?? "")?.[1]
		?.trim()
		.replace(/^["']|["']$/g, "");
	return { ...(description ? { description } : {}), body: match[2] ?? "" };
}

/** A routine as it may travel: definition fields only — run history, next-run
 *  stamps and session pointers are this machine's runtime state. */
function portableRoutine(task: CronTask): Record<string, unknown> {
	return {
		name: task.name,
		enabled: task.enabled,
		triggers: task.triggers,
		...(task.endsAt !== undefined ? { endsAt: task.endsAt } : {}),
		prompt: task.prompt,
		cwd: task.cwd,
		...(task.model ? { model: task.model } : {}),
		...(task.thinkingLevel ? { thinkingLevel: task.thinkingLevel } : {}),
		...(task.target ? { target: task.target } : {}),
		...(task.create ? { create: task.create } : {}),
		...(task.silent === true ? { silent: true } : {}),
		...(task.botId ? { botId: task.botId } : {}),
	};
}

/** First non-empty line of a note, trimmed to a row's worth. */
function purposeLine(text: string): string | undefined {
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		return trimmed.length > 120 ? `${trimmed.slice(0, 119)}…` : trimmed;
	}
	return undefined;
}

/** Validate at the RPC boundary: a bad id is a request error naming the route
 *  and carrying the store's own hint (`invalidBotIdMessage`), not a stack trace
 *  and not a second wording of the same rule. */
function assertBotId(route: string, id: unknown): string {
	if (typeof id !== "string" || !isValidBotId(id)) {
		throw new Error(`${route}: ${invalidBotIdMessage(String(id))}`);
	}
	return id;
}

/**
 * Read one machine setting the Settings surface owns (`localAgents.custom` /
 * `localAgents.profiles`). Current storage is `<agentDir>/config.yml` with
 * path segments nested (`localAgents: { custom: [...] }`); a legacy
 * `settings.json` carrying the flat dotted key is still accepted for older
 * installs and fixtures. Reading the legacy file alone missed every entry
 * written through Settings since the config.yml migration, so binding a
 * custom agent refused with "unknown local agent".
 */
function readLocalAgentSetting(agentDir: string, key: string): unknown {
	try {
		const parsed = YAML.parse(readFileSync(join(agentDir, "config.yml"), "utf8")) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const record = parsed as Record<string, unknown>;
			let nested: unknown = record;
			for (const segment of key.split(".")) {
				nested = nested && typeof nested === "object" ? (nested as Record<string, unknown>)[segment] : undefined;
			}
			if (nested !== undefined) return nested;
			if (record[key] !== undefined) return record[key];
		}
	} catch {
		// absent/unparseable config.yml falls through to the legacy file
	}
	try {
		const parsed = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")) as Record<string, unknown>;
		return parsed[key];
	} catch {
		return undefined;
	}
}

/** Custom local agents as stored in Settings (validation input for engine
 *  bindings). */
function readCustomAgents(agentDir: string) {
	return sanitizeCustomLocalAgents(readLocalAgentSetting(agentDir, "localAgents.custom"));
}

/** Named-account profiles as stored in Settings (binding validation). */
function readAgentProfiles(agentDir: string) {
	return sanitizeLocalAgentProfiles(readLocalAgentSetting(agentDir, "localAgents.profiles"));
}

/** Shape an upsert into a `BotIdentity`, refusing anything the store would
 *  silently drop on the next read. A `preset: 42` written as-is reappears as
 *  "no preset", which is a lost field the caller never hears about. */
function toUpsertIdentity(route: string, params: Record<string, unknown>, agentDir: string): BotIdentity {
	const id = assertBotId(route, params.id);
	if (typeof params.name !== "string" || !params.name.trim()) throw new Error(`${route}: name required`);
	const identity: BotIdentity = { id, name: params.name.trim() };
	const text = (key: string): string | undefined => {
		const value = params[key];
		if (value === undefined) return undefined;
		if (typeof value !== "string") throw new Error(`${route}: ${key} must be a string`);
		return value;
	};
	const avatar = text("avatar");
	if (avatar !== undefined) identity.avatar = avatar;
	// A `photo` face must have its image on disk: selecting it before any
	// upload would mint a bot whose face falls back silently everywhere.
	if (identity.avatar && parseBotAvatar(identity.avatar, id).preset === "photo" && !botHasAvatarPhoto(id, agentDir)) {
		throw new Error(`${route}: avatar is "photo" but no photo has been uploaded for this bot`);
	}
	// `defaultMood` is an enum like `permission`: refused, never dropped —
	// a silently-lost pin would read as "automatic" and nobody would know
	// the choice never landed. Absent = clear the pin (replace semantics).
	const defaultMood = text("defaultMood");
	if (defaultMood !== undefined) {
		if (!BOT_DEFAULT_MOOD_SET.has(defaultMood)) {
			throw new Error(`${route}: defaultMood must be one of ${BOT_DEFAULT_MOODS.join(", ")}`);
		}
		identity.defaultMood = defaultMood as BotDefaultMood;
	}
	const title = text("title");
	if (title !== undefined) identity.title = title;
	const description = text("description");
	if (description !== undefined) identity.description = description;
	const color = text("color");
	if (color !== undefined) identity.color = color;
	// Face ink / material: same refuse-don't-drop rule as permission below —
	// a value outside the enum never reaches the store (null/absent clears).
	const rawFaceColor = params.mascotFaceColor;
	if (rawFaceColor !== undefined && rawFaceColor !== null) {
		if (typeof rawFaceColor !== "string" || !isLegalBotFaceColor(rawFaceColor)) {
			throw new Error(`${route}: mascotFaceColor must be one of ${BOT_FACE_COLORS.join(", ")}`);
		}
		identity.mascotFaceColor = rawFaceColor;
	}
	const rawMaterial = params.material;
	if (rawMaterial !== undefined && rawMaterial !== null) {
		if (typeof rawMaterial !== "string" || !isLegalBotMaterial(rawMaterial)) {
			throw new Error(`${route}: material must be one of ${BOT_MATERIALS.join(", ")}`);
		}
		identity.material = rawMaterial;
	}
	const preset = text("preset");
	if (preset !== undefined) identity.preset = preset;
	const model = text("model");
	if (model !== undefined) identity.model = model;
	// `engine` binding (`local:<engineId>`): refused, never silently dropped
	// or fallen back — an unknown, undetected or not-yet-drivable engine
	// must not mint a bot that quietly runs on a built-in model. Absent =
	// unbind (the upsert replace semantics clear it, like other fields).
	const engine = text("engine");
	if (engine !== undefined) {
		try {
			validateEngineBinding(
				engine,
				bindableEngines({
					customEntries: readCustomAgents(agentDir),
					profileEntries: readAgentProfiles(agentDir),
				}),
			);
		} catch (error) {
			throw new Error(`${route}: ${error instanceof Error ? error.message : String(error)}`);
		}
		identity.engine = engine;
	}
	// Local thinking effort rides its own identity field; the values are the
	// engine's own advertised labels (DS Bot `model` + `effort` parity), so the
	// write boundary refuses blank/garbled strings and leaves real validation
	// of what the engine offers to its effort selector/probe.
	const effort = text("effort");
	if (effort !== undefined) {
		const trimmed = effort.trim();
		if (trimmed !== "") {
			if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/u.test(trimmed)) {
				throw new Error(`${route}: effort must be a short level name`);
			}
			identity.effort = trimmed;
		}
	}
	const workspace = text("workspace");
	if (workspace !== undefined) identity.workspace = workspace;
	// `extraWorkspaces`: undefined clears (replace semantics), an array is
	// validated with the same law as the primary folder (absolute, existing,
	// never agent data) and normalized/deduped; empty array clears.
	if (params.extraWorkspaces !== undefined) {
		if (!Array.isArray(params.extraWorkspaces)) {
			throw new Error(`${route}: extraWorkspaces must be an array of strings`);
		}
		const resolvedExtra = resolveBotExtraWorkspaces(params.extraWorkspaces, agentDir);
		if ("error" in resolvedExtra) throw new Error(`${route}: ${resolvedExtra.error}`);
		if (resolvedExtra.paths.length > 0) identity.extraWorkspaces = resolvedExtra.paths;
	}
	// `permission` 只能是四个档位之一。拒绝而不是丢弃：一个被静默丢掉的
	// 权限设置，用户会以为自己已经收紧了这个 bot。
	const permission = text("permission");
	if (permission !== undefined) {
		if (!BOT_PERMISSIONS.has(permission)) {
			throw new Error(`${route}: permission must be one of ${[...BOT_PERMISSIONS].join(", ")}`);
		}
		identity.permission = permission as BotIdentity["permission"];
	}
	// `computer.level` 五档，同 permission 的拒绝口径：写不进比静默退回
	// background 强（后者会让收紧意图落空）。缺席 = 不设（走 background 缺省）。
	const rawComputer = params.computer;
	if (rawComputer !== undefined) {
		if (typeof rawComputer !== "object" || rawComputer === null || Array.isArray(rawComputer)) {
			throw new Error(`${route}: computer must be an object with a level`);
		}
		const level = (rawComputer as { level?: unknown }).level;
		if (level !== undefined) {
			if (typeof level !== "string" || !BOT_COMPUTER_LEVEL_SET.has(level)) {
				throw new Error(`${route}: computer.level must be one of ${BOT_COMPUTER_LEVELS.join(", ")}`);
			}
			identity.computer = { level: level as BotComputerLevel };
		}
	}
	// `workSurface`（操作目标 / Works on，与所在主机 Lives on 正交）：
	// 拒绝非法枚举值，缺席 = auto。
	const rawWorkSurface = params.workSurface;
	if (rawWorkSurface !== undefined && rawWorkSurface !== null) {
		if (typeof rawWorkSurface !== "string" || !BOT_WORK_SURFACE_SET.has(rawWorkSurface)) {
			throw new Error(`${route}: workSurface must be one of ${BOT_WORK_SURFACES.join(", ")}`);
		}
		identity.workSurface = rawWorkSurface as BotWorkSurface;
	}
	// `codeMode` 四档（off / hybrid / script / code-only；缺席或 null = 跟随全局默认）。
	// 拒绝非法值而不是静默丢弃，同时兼容旧版布尔值迁移规则。
	const rawCodeMode = params.codeMode;
	if (rawCodeMode !== undefined && rawCodeMode !== null) {
		const parsedCodeMode = parseBotCodeMode(rawCodeMode);
		if (parsedCodeMode === undefined) {
			throw new Error(`${route}: codeMode must be one of ${BOT_CODE_MODES.join(", ")}`);
		}
		identity.codeMode = parsedCodeMode;
	}
	// Chat background （产品自选、无参考实现）: same refuse-don't-drop rule as
	// permission/computer. An image kind must name an asset that exists in
	// THIS bot's directory — another bot's file does not satisfy it.
	if (params.background !== undefined) {
		const background = validateBotBackground(params.background);
		if (!background.ok) throw new Error(`${route}: ${background.error}`);
		if (background.background) {
			if (
				background.background.kind === "image" &&
				readBotBackgroundImage(id, agentDir)?.assetId !== background.background.value
			) {
				throw new Error(
					`${route}: background image "${background.background.value}" has not been uploaded for this bot`,
				);
			}
			identity.background = background.background;
		}
	}
	// Checked here so a bot the create path would refuse is never minted: the
	// session lane resolves this path at create time and has no repair path.
	// Same resolver, same agent dir — the agent-data guard depends on both.
	if (identity.workspace !== undefined) {
		const resolved = resolveBotWorkspace(identity, agentDir);
		if ("error" in resolved) throw new Error(`${route}: ${resolved.error}`);
	}
	return identity;
}

export class BotService implements DaemonService {
	readonly key = "bots";
	readonly routes = {
		"bot.list": "list",
		"bot.get": "get",
		"bot.open": "open",
		"bot.upsert": "upsert",
		"bot.flags": "flags",
		"bot.pinOrder": "pinOrder",
		"bot.grants": "grants",
		"bot.grantRevoke": "grantRevoke",
		"bot.duplicate": "duplicate",
		"bot.persona": "persona",
		"bot.personaWrite": "personaWrite",
		"bot.avatarWrite": "avatarWrite",
		"bot.avatarRead": "avatarRead",
		"bot.avatarRemove": "avatarRemove",
		"bot.avatarLibraryList": "avatarLibraryList",
		"bot.avatarLibraryAdd": "avatarLibraryAdd",
		"bot.avatarLibraryRead": "avatarLibraryRead",
		"bot.avatarLibraryRemove": "avatarLibraryRemove",
		"bot.avatarLibrarySetCurrent": "avatarLibrarySetCurrent",
		"bot.avatarGenerate": "avatarGenerate",
		"bot.templates": "templates",
		"bot.opening": "opening",
		"bot.sections": "sections",
		"bot.sectionsSave": "sectionsSave",
		"bot.learnings": "learnings",
		"bot.learningDecide": "learningDecide",
		"bot.skills": "skills",
		"bot.exportPackage": "exportPackage",
		"bot.importSkills": "importSkills",
		"bot.mcpToken": "mcpToken",
		"bot.mcpTokenRotate": "mcpTokenRotate",
		"bot.mcpTokenRevoke": "mcpTokenRevoke",
		"bot.mcpEndpoint": "mcpEndpoint",
		"bot.webhookSecret": "webhookSecret",
		"bot.webhookSecretRotate": "webhookSecretRotate",
		"bot.webhookSecretRevoke": "webhookSecretRevoke",
		"bot.webhookEndpoint": "webhookEndpoint",
		"bot.localDiscovery": "localDiscovery",
		"bot.localDiscoveryPackage": "localDiscoveryPackage",
		"bot.works": "works",
		"bot.activity.list": "activityList",
		"bot.workCancel": "workCancel",
		"bot.workResume": "workResume",
		"bot.workAbandon": "workAbandon",
		"bot.workNudge": "workNudge",
		"bot.newPart": "newPart",
		"bot.delete": "delete",
	} as const;

	readonly #agentDir: string | (() => string);
	readonly #deps: BotServiceDeps;

	constructor(agentDir: string | (() => string) = getAgentDir, deps: BotServiceDeps = IDENTITY_ONLY) {
		this.#agentDir = agentDir;
		this.#deps = deps;
	}

	#dir(): string {
		return typeof this.#agentDir === "function" ? this.#agentDir() : this.#agentDir;
	}

	#notifyChanged(): void {
		this.#deps.onChanged?.();
	}

	/** Identities plus their activity, so a row can show what the bot last did
	 *  without a second round trip per bot. */
	list(): BotListView[] {
		const agentDir = this.#dir();
		return listBots(agentDir).map(identity => {
			// `description` is the field for this; the persona's first line is the
			// fallback for identities written before it existed. Deriving it from
			// prose made an editorial choice stand in for a piece of data.
			const purpose = identity.description?.trim() || purposeLine(readBotPersona(identity.id, agentDir).identity);
			return {
				...identity,
				activity: this.#deps.botActivity?.(identity.id) ?? null,
				...(purpose ? { purpose } : {}),
			};
		});
	}

	get(params: { id?: unknown } = {}): BotIdentity | null {
		return readBot(assertBotId("bot.get", params.id), this.#dir());
	}

	/** Open (or resume) the bot's conversation idempotently (`bot.open`). */
	async open(params: { botId?: unknown; id?: unknown } = {}): Promise<{ sessionId: string }> {
		const botId = assertBotId("bot.open", params.botId ?? params.id);
		if (!this.#deps.ensureBotSession) {
			throw new Error("bot.open: session host unavailable");
		}
		return { sessionId: await this.#deps.ensureBotSession(botId) };
	}

	/** Validate a newly-set or changed preset before `upsert` writes `bot.json`
	 *  so a bot that would fail preset resolution at session start is never
	 *  minted. Editing an existing bot while leaving an already-stored preset
	 *  unchanged is allowed (so users can rename or rebind a stale bot). */
	async checkUpsertPreset(params: Record<string, unknown> = {}): Promise<void> {
		const checkPreset = this.#deps.presetUsable;
		if (!checkPreset) return;
		const rawPreset = typeof params.preset === "string" ? params.preset.trim() : "";
		if (!rawPreset) return;
		const id = typeof params.id === "string" ? params.id.trim() : "";
		const stored = id ? readBot(id, this.#dir()) : null;
		if (stored?.preset?.trim() === rawPreset) return;
		if (!(await checkPreset(rawPreset))) {
			throw new Error(`bot.upsert: preset "${rawPreset}" is not available`);
		}
	}

	upsert(params: Record<string, unknown> = {}): { ok: true } {
		const agentDir = this.#dir();
		const identity = toUpsertIdentity("bot.upsert", params, agentDir);
		// Boolean marks belong to `bot.flags`, so an upsert carries the
		// stored ones over instead of clearing them: this route REPLACES the
		// identity's own fields, and a rename that dropped a star (or the main
		// mark, or "put away") would make two gestures silently interact.
		const stored = readBot(identity.id, agentDir);
		if (stored?.pinned === true) identity.pinned = true;
		if (stored?.main === true) identity.main = true;
		// `hidden` is the third flag of the same file and needs the same carry
		// over: hidden is a way to shorten the lane, not a mark the identity's
		// own fields express, so a rename or a model change must not pull the
		// bot back into the list as a side effect.
		if (stored?.hidden === true) identity.hidden = true;
		// Privacy is a flag of the same file: a rename must not quietly make a
		// private bot reachable again.
		if (stored?.private === true) identity.private = true;
		// Conversation parts are machine-managed facts (written only by the
		// part-switch route): an identity edit must never reset which
		// session is current or resurrect an archived part.
		if (stored?.currentSessionId !== undefined) identity.currentSessionId = stored.currentSessionId;
		if (stored?.parts !== undefined) identity.parts = stored.parts;
		writeBot(identity, agentDir);
		// A model, local-engine, or effort change must reach the already-open
		// conversation on its next turn, not just the next creation: notify
		// the host (fire-and-forget; the host compares-and-applies and never
		// throws into the write).
		if (
			stored?.model !== identity.model ||
			stored?.engine !== identity.engine ||
			stored?.effort !== identity.effort
		) {
			try {
				void Promise.resolve(this.#deps.onBotModelWritten?.(identity.id)).catch(() => {});
			} catch {
				// A synchronous throw from the dep must not fail the write.
			}
		}
		if (stored?.codeMode !== identity.codeMode) {
			try {
				void Promise.resolve(this.#deps.onBotCodeModeWritten?.(identity.id)).catch(() => {});
			} catch {
				// A synchronous throw from the dep must not fail the write.
			}
		}
		if (stored?.permission !== identity.permission) {
			try {
				void Promise.resolve(this.#deps.onBotPermissionWritten?.(identity.id)).catch(() => {});
			} catch {
				// A synchronous throw from the dep must not fail the write.
			}
		}
		if (stored?.workSurface !== identity.workSurface) {
			try {
				void Promise.resolve(this.#deps.onBotWorkSurfaceWritten?.(identity.id)).catch(() => {});
			} catch {
				// A synchronous throw from the dep must not fail the write.
			}
		}
		if (stored?.computer?.level !== identity.computer?.level) {
			try {
				void Promise.resolve(this.#deps.onBotComputerLevelWritten?.(identity.id)).catch(() => {});
			} catch {
				// A synchronous throw from the dep must not fail the write.
			}
		}
		// The lane keeps exactly one main bot, and a lane with none has no
		// default entry: a bot created while no main exists becomes it,
		// whichever door created it (the GUI re-derived this per door and
		// missed the first-run and import ones). An explicit mark sweeps
		// through the same setBotFlags rule instead of leaving two mains.
		const wantMain = params.main === true || identity.main === true;
		if (wantMain) {
			setBotFlags(identity.id, { main: true }, agentDir);
		} else if (stored === null && !listBots(agentDir).some(bot => bot.main === true)) {
			// First bot of a main-less lane: main by default, and pinned by
			// default — it is the bot the lane opens on. Unpinning it later
			// is a free choice; the marks are independent facts.
			setBotFlags(identity.id, { main: true, pinned: true }, agentDir);
		}
		this.#notifyChanged();
		return { ok: true };
	}

	/**
	 * Write the bot's boolean flags.
	 *
	 * One route for all three rather than one per flag: they are three fields of
	 * the same `bot.json`, and a rename that did not resend them would clear
	 * them — which is why none of them is a field on `bot.upsert`. The rules
	 * (one main bot, a hidden bot cannot be main) live in `setBotFlags`, the one
	 * place that writes the file.
	 *
	 * Each field is optional and an omitted one is left alone; `false` clears.
	 */
	flags(
		params: {
			id?: unknown;
			pinned?: unknown;
			pinOrder?: unknown;
			main?: unknown;
			hidden?: unknown;
			private?: unknown;
		} = {},
	): {
		ok: true;
		pinned: boolean;
		pinOrder?: number;
		main: boolean;
		hidden: boolean;
		private: boolean;
	} {
		const botId = assertBotId("bot.flags", params.id);
		const patch: BotFlags = {};
		for (const key of ["pinned", "main", "hidden", "private"] as const) {
			const value = params[key];
			if (value === undefined) continue;
			if (typeof value !== "boolean") throw new Error(`bot.flags: ${key} must be a boolean`);
			patch[key] = value;
		}
		if (params.pinOrder !== undefined) {
			if (params.pinOrder !== null && (typeof params.pinOrder !== "number" || !Number.isFinite(params.pinOrder))) {
				throw new Error("bot.flags: pinOrder must be a finite number or null");
			}
			patch.pinOrder = params.pinOrder as number | null;
		}
		try {
			const stored = setBotFlags(botId, patch, this.#dir());
			this.#notifyChanged();
			return {
				ok: true,
				pinned: stored.pinned === true,
				...(typeof stored.pinOrder === "number" ? { pinOrder: stored.pinOrder } : {}),
				main: stored.main === true,
				hidden: stored.hidden === true,
				private: stored.private === true,
			};
		} catch (error) {
			throw new Error(`bot.flags: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/**
	 * Rewrite the pinned zone's manual order (#W360 item 4): `orderedIds`
	 * must name every pinned bot exactly once. The store refuses partial
	 * or foreign lists rather than guessing at the rest.
	 */
	pinOrder(params: { orderedIds?: unknown } = {}): { ok: true; bots: Array<{ id: string; pinOrder?: number }> } {
		const orderedIds = params.orderedIds;
		if (!Array.isArray(orderedIds) || orderedIds.some(id => typeof id !== "string")) {
			throw new Error("bot.pinOrder: orderedIds must be an array of bot ids");
		}
		try {
			const bots = setBotPinOrder(orderedIds, this.#dir());
			this.#notifyChanged();
			return {
				ok: true,
				bots: bots
					.filter(bot => bot.pinned === true)
					.map(bot => ({ id: bot.id, ...(bot.pinOrder !== undefined ? { pinOrder: bot.pinOrder } : {}) })),
			};
		} catch (error) {
			throw new Error(`bot.pinOrder: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/**
	 * List one owner's persistent folder grants (#W360 item 1): the Bot
	 * settings approval face renders these with a revoke verb each.
	 * `kind: "group"` reads a room's grant file instead of a bot's.
	 */
	grants(params: { id?: unknown; kind?: unknown } = {}): {
		grants: Array<{ dir: string; scope: "bot" | "group"; roomId?: string; createdAt: number }>;
	} {
		const kind = params.kind === "group" ? "group" : "bot";
		const ownerId = assertBotId("bot.grants", params.id);
		return { grants: readApprovalGrants(this.#dir(), kind, ownerId) };
	}

	/** Revoke one folder grant by dir (the settings face's delete verb). */
	grantRevoke(params: { id?: unknown; kind?: unknown; dir?: unknown } = {}): {
		ok: true;
		grants: Array<{ dir: string; scope: "bot" | "group"; roomId?: string; createdAt: number }>;
	} {
		const kind = params.kind === "group" ? "group" : "bot";
		const ownerId = assertBotId("bot.grantRevoke", params.id);
		if (typeof params.dir !== "string" || !params.dir) throw new Error("bot.grantRevoke: dir required");
		const grants = removeApprovalGrant(this.#dir(), kind, ownerId, params.dir);
		this.#notifyChanged();
		return { ok: true, grants };
	}

	/**
	 * Read the bot's three persona notes.
	 *
	 * These are the bot's identity in its own words — `IDENTITY` says who it is,
	 * `SOUL` how it behaves, `USER` who it serves — and they are folded into the
	 * system prompt when its session starts. Reading them is part of the same
	 * surface: without it a person can only overwrite notes they cannot see.
	 */
	persona(params: { id?: unknown } = {}): { identity: string; soul: string; user: string } {
		const botId = assertBotId("bot.persona", params.id);
		const agentDir = this.#dir();
		if (!readBot(botId, agentDir)) throw new Error(`bot.persona: unknown bot "${botId}"`);
		return readBotPersona(botId, agentDir);
	}

	/**
	 * Write one persona note, leaving the other two untouched.
	 *
	 * Per-part rather than a whole-persona write: the three files answer three
	 * different questions, and a caller editing `SOUL` must not have to resend
	 * `IDENTITY` — the same reason `bot.flags` is not a field on `bot.upsert`.
	 */
	personaWrite(params: { id?: unknown; part?: unknown; text?: unknown } = {}): { ok: true } {
		const botId = assertBotId("bot.personaWrite", params.id);
		const part = params.part;
		if (part !== "identity" && part !== "soul" && part !== "user") {
			throw new Error('bot.personaWrite: part must be "identity", "soul" or "user"');
		}
		if (typeof params.text !== "string") throw new Error("bot.personaWrite: text must be a string");
		const agentDir = this.#dir();
		if (!readBot(botId, agentDir)) throw new Error(`bot.personaWrite: unknown bot "${botId}"`);
		writeBotPersonaPart(botId, part, params.text, agentDir);
		try {
			void Promise.resolve(this.#deps.onBotPersonaWritten?.(botId)).catch(() => {});
		} catch {
			// A synchronous throw from the dep must not fail the write.
		}
		this.#notifyChanged();
		return { ok: true };
	}

	/**
	 * Write the bot's uploaded photo face from a data URL. Unlike persona
	 * writes this tolerates a not-yet-written identity: the create dialog
	 * uploads while its draft id exists but `bot.json` does not yet, and the
	 * upsert that follows validates the file is there (see toUpsertIdentity).
	 */
	avatarWrite(params: { id?: unknown; dataUrl?: unknown; slot?: unknown } = {}): { token: string; dataUrl: string } {
		const botId = assertBotId("bot.avatarWrite", params.id);
		// The background slot （产品自选、无参考实现） reuses this upload surface —
		// same validation, same per-bot landing — under its own asset file, so
		// picking a background never clobbers the face.
		const slot = params.slot === undefined ? "avatar" : params.slot;
		if (slot !== "avatar" && slot !== "background") {
			throw new Error("bot.avatarWrite: slot must be avatar or background");
		}
		if (typeof params.dataUrl !== "string") throw new Error("bot.avatarWrite: dataUrl must be a string");
		const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(params.dataUrl.trim());
		if (!match) {
			throw new Error("bot.avatarWrite: dataUrl must be a png, jpeg, webp or gif image");
		}
		const mime = match[1] as BotAvatarPhotoMime;
		if (!(mime in BOT_AVATAR_PHOTO_MIMES)) throw new Error("bot.avatarWrite: unsupported image type");
		const bytes = Buffer.from(match[2] ?? "", "base64");
		if (bytes.length === 0) throw new Error("bot.avatarWrite: empty image");
		if (bytes.length > BOT_AVATAR_PHOTO_MAX_BYTES) {
			throw new Error(`bot.avatarWrite: image is too large (max ${BOT_AVATAR_PHOTO_MAX_BYTES / 1024} KiB)`);
		}
		const agentDir = this.#dir();
		let token: string;
		if (slot === "background") {
			token = writeBotBackgroundImage(botId, bytes, mime, agentDir);
		} else {
			writeBotAvatarPhoto(botId, bytes, mime, agentDir);
			token = "photo";
		}
		this.#notifyChanged();
		return { token, dataUrl: `data:${mime};base64,${bytes.toString("base64")}` };
	}

	/** The uploaded face as a data URL, or null when the bot has none (the
	 *  caller falls back to its procedural face). Fetched on demand only —
	 *  `bot.list` never carries image bytes. */
	avatarRead(params: { id?: unknown; slot?: unknown } = {}): { dataUrl: string | null } {
		const botId = assertBotId("bot.avatarRead", params.id);
		const slot = params.slot === undefined ? "avatar" : params.slot;
		if (slot !== "avatar" && slot !== "background") {
			throw new Error("bot.avatarRead: slot must be avatar or background");
		}
		const photo =
			slot === "background" ? readBotBackgroundImage(botId, this.#dir()) : readBotAvatarPhoto(botId, this.#dir());
		return { dataUrl: photo ? `data:${photo.mime};base64,${photo.bytes.toString("base64")}` : null };
	}

	/**
	 * The avatar library (#W245): per-bot saved photos beside the single
	 * slot. Owner check is the existing face — the identity must exist
	 * (the library tab lives in the manage pane of a saved bot, unlike
	 * `avatarWrite`'s create-draft tolerance) — so one bot's library is
	 * never readable through another bot's id.
	 */
	#libraryDir(botId: string, route: string): string {
		const agentDir = this.#dir();
		if (!readBot(botId, agentDir)) throw new Error(`${route}: unknown bot "${botId}"`);
		return agentDir;
	}

	#libraryName(name: unknown, route: string): string {
		if (typeof name !== "string" || !BOT_AVATAR_LIBRARY_NAME_RE.test(name)) {
			throw new Error(`${route}: unknown library entry`);
		}
		return name;
	}

	avatarLibraryList(params: { id?: unknown; offset?: unknown; limit?: unknown } = {}): {
		entries: BotAvatarLibraryEntry[];
		total: number;
	} {
		const botId = assertBotId("bot.avatarLibraryList", params.id);
		const agentDir = this.#libraryDir(botId, "bot.avatarLibraryList");
		const offset = typeof params.offset === "number" && Number.isFinite(params.offset) ? params.offset : 0;
		const limit = typeof params.limit === "number" && Number.isFinite(params.limit) ? params.limit : 24;
		return listBotAvatarLibrary(botId, agentDir, offset, limit);
	}

	/** Add one or a batch: each item stands alone — an invalid image is
	 *  reported by index, never silently dropped nor fatal to the batch. */
	avatarLibraryAdd(params: { id?: unknown; dataUrls?: unknown } = {}): {
		entries: BotAvatarLibraryEntry[];
		errors: Array<{ index: number; message: string }>;
	} {
		const botId = assertBotId("bot.avatarLibraryAdd", params.id);
		const agentDir = this.#libraryDir(botId, "bot.avatarLibraryAdd");
		if (!Array.isArray(params.dataUrls) || params.dataUrls.length === 0 || params.dataUrls.length > 50) {
			throw new Error("bot.avatarLibraryAdd: dataUrls must be an array of 1 to 50 data URLs");
		}
		const entries: BotAvatarLibraryEntry[] = [];
		const errors: Array<{ index: number; message: string }> = [];
		params.dataUrls.forEach((dataUrl, index) => {
			if (typeof dataUrl !== "string") {
				errors.push({ index, message: "bot.avatarLibraryAdd: dataUrl must be a string" });
				return;
			}
			const parsed = parseBotAvatarPhotoDataUrl(dataUrl);
			if (!parsed.ok) {
				errors.push({ index, message: `bot.avatarLibraryAdd: ${parsed.error}` });
				return;
			}
			entries.push(addBotAvatarLibraryPhoto(botId, parsed.bytes, parsed.mime, agentDir));
		});
		if (entries.length > 0) this.#notifyChanged();
		return { entries, errors };
	}

	avatarLibraryRead(params: { id?: unknown; name?: unknown } = {}): { dataUrl: string | null } {
		const botId = assertBotId("bot.avatarLibraryRead", params.id);
		const agentDir = this.#libraryDir(botId, "bot.avatarLibraryRead");
		const name = this.#libraryName(params.name, "bot.avatarLibraryRead");
		const photo = readBotAvatarLibraryPhoto(botId, name, agentDir);
		return { dataUrl: photo ? `data:${photo.mime};base64,${photo.bytes.toString("base64")}` : null };
	}

	avatarLibraryRemove(params: { id?: unknown; name?: unknown } = {}): { ok: true } {
		const botId = assertBotId("bot.avatarLibraryRemove", params.id);
		const agentDir = this.#libraryDir(botId, "bot.avatarLibraryRemove");
		const name = this.#libraryName(params.name, "bot.avatarLibraryRemove");
		deleteBotAvatarLibraryPhoto(botId, name, agentDir);
		this.#notifyChanged();
		return { ok: true };
	}

	/** Copy a library entry into the photo slot (the bytes land first, then
	 *  the picker switches the identity token to `photo` — the same order
	 *  `avatarWrite` + upsert uses for a fresh upload). */
	avatarLibrarySetCurrent(params: { id?: unknown; name?: unknown } = {}): { token: string; dataUrl: string } {
		const botId = assertBotId("bot.avatarLibrarySetCurrent", params.id);
		const agentDir = this.#libraryDir(botId, "bot.avatarLibrarySetCurrent");
		const name = this.#libraryName(params.name, "bot.avatarLibrarySetCurrent");
		const photo = readBotAvatarLibraryPhoto(botId, name, agentDir);
		if (!photo) throw new Error(`bot.avatarLibrarySetCurrent: unknown library entry "${name}"`);
		writeBotAvatarPhoto(botId, photo.bytes, photo.mime, agentDir);
		this.#notifyChanged();
		return { token: "photo", dataUrl: `data:${photo.mime};base64,${photo.bytes.toString("base64")}` };
	}

	/** Generate avatar candidates through the host's image-generation seam
	 *  (the existing `generate_image` tool face — provider resolution,
	 *  credentials and timeouts stay the tool's). Nothing is saved here:
	 *  candidates return for preview; the picker adds the chosen one to
	 *  the library explicitly. */
	async avatarGenerate(
		params: { id?: unknown; prompt?: unknown; count?: unknown } = {},
	): Promise<{ candidates: string[]; failures: string[] }> {
		const botId = assertBotId("bot.avatarGenerate", params.id);
		// Existence gate (#W364-3), aligned with the library routes'
		// #libraryDir owner check: generation runs on the bot's own session,
		// and the host seam mints one when none is live — for an unknown or
		// draft id that created a ghost session for a bot that does not
		// exist. Refuse before the seam runs; nothing is created.
		this.#libraryDir(botId, "bot.avatarGenerate");
		if (typeof params.prompt !== "string" || !params.prompt.trim()) {
			throw new Error("bot.avatarGenerate: prompt must be a non-empty string");
		}
		const rawCount = typeof params.count === "number" && Number.isFinite(params.count) ? params.count : 1;
		const count = Math.min(4, Math.max(1, Math.round(rawCount)));
		const generate = this.#deps.generateAvatarImage;
		if (!generate) throw new Error("bot.avatarGenerate: image generation is unavailable on this host");
		const { dataUrls, failures } = await generate(botId, params.prompt.trim(), count);
		if (dataUrls.length === 0) {
			throw new Error(`bot.avatarGenerate: generation failed${failures.length ? `: ${failures.join("; ")}` : ""}`);
		}
		return { candidates: dataUrls, failures };
	}

	/** The creation templates: built-ins plus the user's own files under
	 *  `<agentDir>/bot-templates/`. Full documents — the create dialog applies
	 *  one locally, and the list is short enough that a summary+get pair would
	 *  be ceremony without savings. */
	templates(): BotTemplate[] {
		return listBotTemplates(this.#dir());
	}

	/** Remove the uploaded face. The identity's `photo` token is left for the
	 *  caller's next write to change — removing the file alone would leave a
	 *  dangling selection, so callers pair this with picking another face. */
	avatarRemove(params: { id?: unknown } = {}): { ok: true } {
		const botId = assertBotId("bot.avatarRemove", params.id);
		const agentDir = this.#dir();
		if (!readBot(botId, agentDir)) throw new Error(`bot.avatarRemove: unknown bot "${botId}"`);
		deleteBotAvatarPhoto(botId, agentDir);
		this.#notifyChanged();
		return { ok: true };
	}

	/**
	 * Copy a bot: identity fields, avatar, and persona always travel; memory,
	 * knowledge, and scheduled routines are opt-in (all default false).
	 *
	 * The copy does NOT inherit the workspace: a shared folder would put two
	 * bots editing the same files, which is the contention the lane exists to
	 * avoid. External channels stay bound to the source bot so live tokens are
	 * never silently cloned. It also inherits no marks — a copy that arrived
	 * pinned or hidden would be a bot the person did not place.
	 */
	async duplicate(
		params: {
			id?: unknown;
			name?: unknown;
			copyMemory?: unknown;
			copyKnowledge?: unknown;
			copyRoutines?: unknown;
			copyChannels?: unknown;
		} = {},
	): Promise<BotIdentity & { photoDropped?: boolean }> {
		const botId = assertBotId("bot.duplicate", params.id);
		const agentDir = this.#dir();
		const source = readBot(botId, agentDir);
		if (!source) throw new Error(`bot.duplicate: unknown bot "${botId}"`);
		// Preset hard-check (checkedPreset parity): an explicit pin that is
		// not in the usable set refuses here, visibly, before anything is
		// minted — never a silent fall-back to the default preset, and
		// never a half-written copy. The predicate is injected by the host;
		// the store re-checks synchronously with the same verdict shape.
		const pinnedPreset = source.preset?.trim();
		const checkPreset = this.#deps.presetUsable;
		if (pinnedPreset && checkPreset && !(await checkPreset(pinnedPreset))) {
			throw new Error(
				`bot.duplicate: bot ${botId} is pinned to preset "${pinnedPreset}", which is not available; refusing to copy`,
			);
		}
		const existingBots = listBots(agentDir);
		const existingNames = existingBots.map(bot => bot.name);
		const taken = new Set(existingNames.map(n => n.trim().toLowerCase()).filter(Boolean));
		const explicit = typeof params.name === "string" ? params.name.trim().slice(0, 60).trim() : "";
		const name = explicit
			? taken.has(explicit.toLowerCase())
				? nextDuplicateBotName(explicit, existingNames)
				: explicit
			: nextDuplicateBotName(source.name, existingNames);
		const copyMemory = params.copyMemory === true;
		const copyKnowledge = params.copyKnowledge === true;
		const copyRoutines = params.copyRoutines === true;
		const copyChannels = params.copyChannels === true;
		// Mint a fresh globally unique id for the copy (sync-safe across devices,
		// decoupled from the display name, and guaranteed not to overwrite).
		const existingIds = existingBots.map(bot => bot.id);
		const newId = freeBotId(name, existingIds);
		try {
			const copy = duplicateBot(botId, newId, name, agentDir, {
				name,
				copyMemory,
				copyKnowledge,
				copyRoutines,
				copyChannels,
				// The async verdict was computed above; the store re-checks it
				// synchronously so a zero-write refusal holds even if a future
				// caller reaches duplicateBot directly.
				presetUsable: pinnedPreset && checkPreset ? () => true : undefined,
			});
			// Optionally clone bot-owned scheduled routines rebound to the copy.
			// Default is false to avoid surprise duplicate cron runs.
			if (copyRoutines && this.#deps.listAllRoutines && this.#deps.upsertRoutine) {
				const copyCwd = botWorkspaceDir(copy.id, agentDir);
				const owned = (task: CronTask): boolean => {
					if (createSpecOf(task).botId === botId || task.botId === botId) return true;
					const target = targetOf(task);
					return target.kind === "session" && target.sessionId === `bot:${botId}`;
				};
				for (const task of this.#deps.listAllRoutines().filter(owned)) {
					const cloned: CronTask = {
						...task,
						id: `cron-${randomBytes(4).toString("hex")}`,
						botId: copy.id,
						cwd: copyCwd,
						target: { kind: "session", sessionId: `bot:${copy.id}` },
						...(task.create ? { create: { ...task.create, botId: copy.id, cwd: copyCwd } } : {}),
						state: { createdAt: Date.now() },
					};
					this.#deps.upsertRoutine(cloned);
				}
			}
			// Inherit sidebar section membership (ds-bot parity): if the source
			// bot sits in a custom section, place the copy beside it instead of
			// dropping it into the ungrouped list.
			const sections = readBotSections(agentDir);
			const sourceSectionIdx = sections.findIndex(section => section.botIds.includes(botId));
			if (sourceSectionIdx !== -1) {
				const nextSections = sections.map((section, idx) => {
					if (idx !== sourceSectionIdx) return section;
					const at = section.botIds.indexOf(botId);
					const botIds = [...section.botIds];
					botIds.splice(at + 1, 0, copy.id);
					return { ...section, botIds };
				});
				writeBotSections(nextSections, agentDir);
			}
			this.#notifyChanged();
			return copy;
		} catch (error) {
			throw new Error(`bot.duplicate: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/**
	 * Begin the bot's next conversation part (`bot.newPart`): archive the
	 * current session whole, mint a fresh one under the same identity and
	 * seed it with a handoff pack. Refusals carry stable reasons (`busy`,
	 * `pending-approval`) — a switch happens between turns, never through
	 * one. Without a host that can mint sessions this refuses as unavailable
	 * rather than half-switching.
	 */
	async newPart(
		params: { id?: unknown } = {},
	): Promise<{ ok: true; sessionId: string; archivedSessionId: string | null } | { ok: false; reason: string }> {
		const botId = assertBotId("bot.newPart", params.id);
		const start = this.#deps.startBotPart;
		if (!start) return { ok: false, reason: "unavailable" };
		const result = await start(botId);
		if (result.ok) this.#notifyChanged();
		return result;
	}

	/**
	 * Start the bot's opening turn on an empty conversation.
	 *
	 * The kickoff is synthetic: it never appears as a user bubble, and the bot
	 * answers by greeting and asking where to begin. A session that already
	 * has messages is left alone (`started: false`) so reopening a bot does
	 * not replay the hello. Without a host that can prompt, this is a no-op.
	 */
	async opening(params: { id?: unknown; sessionId?: unknown } = {}): Promise<{
		ok: true;
		started: boolean;
		/** Why nothing started, when nothing did. `not-empty` is the normal
		 *  answer for a chat that already has content and is not a failure —
		 *  a caller must not show a warning for it. */
		reason?: "not-empty" | "unsupported";
		sessionId?: string;
	}> {
		const ensure = this.#deps.ensureBotSession;
		const prompt = this.#deps.promptOpening;
		const fresh = this.#deps.sessionIsFresh;
		if (!ensure || !prompt || !fresh) return { ok: true, started: false, reason: "unsupported" };

		let sessionId = typeof params.sessionId === "string" && params.sessionId.trim() ? params.sessionId.trim() : null;
		let botId: string | null = null;
		if (typeof params.id === "string" && params.id.trim()) {
			botId = assertBotId("bot.opening", params.id);
		}
		if (!sessionId) {
			if (!botId) throw new Error("bot.opening: id or sessionId is required");
			const identity = readBot(botId, this.#dir());
			if (!identity) throw new Error(`bot.opening: unknown bot "${botId}"`);
			sessionId = await ensure(botId);
		} else if (botId) {
			// Prefer the identity's own session when both are given, so a stale
			// sessionId cannot open someone else's chat.
			sessionId = await ensure(botId);
		}
		if (!fresh(sessionId)) return { ok: true, started: false, reason: "not-empty", sessionId };
		const identity = botId ? readBot(botId, this.#dir()) : null;
		const name = identity?.name ?? "the bot";
		const text = botOpeningKickoff({
			name,
			main: identity?.main === true,
			language: this.#deps.uiLanguage?.(),
		});
		await prompt(sessionId, text);
		return { ok: true, started: true, sessionId };
	}

	/** The lane's custom sections, in panel order (see bots/sections.ts). */
	sections(): BotSection[] {
		return readBotSections(this.#dir());
	}

	/**
	 * Replace the whole section arrangement. Whole-document like
	 * `bot.upsert`: the caller reads, edits, writes back. A section without
	 * an id gets one minted from its name; every named bot must exist —
	 * a section pointing at a ghost bot would group nothing, loudly.
	 */
	sectionsSave(params: { sections?: unknown } = {}): BotSection[] {
		const agentDir = this.#dir();
		if (!Array.isArray(params.sections)) throw new Error("bot.sectionsSave: sections must be an array");
		const taken = new Set<string>();
		const sections: BotSection[] = [];
		for (const raw of params.sections) {
			if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
				throw new Error("bot.sectionsSave: each section must be an object");
			}
			const row = raw as { id?: unknown; name?: unknown; botIds?: unknown };
			if (typeof row.name !== "string" || !row.name.trim()) {
				throw new Error("bot.sectionsSave: each section needs a non-empty name");
			}
			const name = row.name.trim();
			let id = typeof row.id === "string" && row.id.trim() ? row.id.trim() : "";
			if (!id) {
				id = nextBotSectionId(name, taken);
			}
			if (taken.has(id)) throw new Error(`bot.sectionsSave: duplicate section id "${id}"`);
			taken.add(id);
			const rawIds = row.botIds === undefined ? [] : row.botIds;
			if (!Array.isArray(rawIds)) throw new Error(`bot.sectionsSave: section "${name}" botIds must be an array`);
			const botIds: string[] = [];
			for (const rawId of rawIds) {
				if (typeof rawId !== "string" || !rawId) {
					throw new Error(`bot.sectionsSave: section "${name}" has a non-string bot id`);
				}
				if (!readBot(rawId, agentDir)) {
					throw new Error(`bot.sectionsSave: unknown bot "${rawId}" in section "${name}"`);
				}
				if (!botIds.includes(rawId)) botIds.push(rawId);
			}
			sections.push({ id, name, botIds });
		}
		const saved = writeBotSections(sections, agentDir);
		this.#notifyChanged();
		return saved;
	}

	/** A bot's pending learnings (managed-skill writes awaiting approval). */
	learnings(params: { id?: unknown } = {}): PendingLearning[] {
		const botId = assertBotId("bot.learnings", params.id);
		return readPendingLearnings(botId, this.#dir());
	}

	/**
	 * What a bot has learned, for the manage pane's library: approved skill
	 * names on disk in its own skills dir, plus the pending queue (ids,
	 * actions, names, descriptions — the decide surface stays the island /
	 * centre; this read only makes the approved half visible somewhere).
	 */
	skills(params: { id?: unknown } = {}): {
		approved: string[];
		pending: Array<Pick<PendingLearning, "id" | "action" | "name" | "description">>;
	} {
		const botId = assertBotId("bot.skills", params.id);
		return readBotSkills(botId, this.#dir());
	}

	/**
	 * Everything one bot's package carries, gathered daemon-side: identity,
	 * persona three-part texts, approved skills as name+full text (the
	 * pending queue is NOT exported — unapproved proposals are not the
	 * person's settled setup), and its routine definitions (runtime state
	 * stripped). No credentials, tokens or chat history exist in this shape.
	 */
	exportPackage(params: { id?: unknown } = {}): {
		identity: BotIdentity;
		persona: { identity: string; soul: string; user: string };
		skills: Array<{ name: string; description?: string; instructions: string }>;
		routines: Array<Record<string, unknown>>;
	} {
		const botId = assertBotId("bot.exportPackage", params.id);
		const agentDir = this.#dir();
		const identity = readBot(botId, agentDir);
		if (!identity) throw new Error(`bot.exportPackage: unknown bot "${botId}"`);
		const skills: Array<{ name: string; description?: string; instructions: string }> = [];
		const rootDir = botSkillsDir(botId, agentDir);
		if (rootDir) {
			for (const name of listBotSkillNames(botId, agentDir)) {
				try {
					const raw = readFileSync(join(rootDir, name, "SKILL.md"), "utf8");
					const { description, body } = splitSkillFrontmatter(raw);
					if (body.trim())
						skills.push({ name, ...(description ? { description } : {}), instructions: body.trim() });
				} catch {
					// An unreadable skill file is skipped rather than failing the
					// whole export; the person still gets the rest of the bot.
				}
			}
		}
		const owned = (task: CronTask): boolean => {
			if (createSpecOf(task).botId === botId || task.botId === botId) return true;
			const target = targetOf(task);
			return target.kind === "session" && target.sessionId === `bot:${botId}`;
		};
		const routines = (this.#deps.listAllRoutines?.() ?? []).filter(owned).map(task => portableRoutine(task));
		return { identity, persona: readBotPersona(botId, agentDir), skills, routines };
	}

	/**
	 * Park imported skills in the bot's pending-learning queue — the review
	 * surface. Imported skill text lands NOWHERE active: approval writes it
	 * into the bot's own skills dir, rejection drops it, exactly like a bot
	 * proposal. Per-row failures are reported, not fatal to the batch.
	 */
	importSkills(params: { id?: unknown; skills?: unknown } = {}): {
		parked: string[];
		skipped: Array<{ name: string; reason: string }>;
	} {
		const botId = assertBotId("bot.importSkills", params.id);
		const agentDir = this.#dir();
		if (!readBot(botId, agentDir)) throw new Error(`bot.importSkills: unknown bot "${botId}"`);
		if (!Array.isArray(params.skills)) throw new Error("bot.importSkills: skills must be an array");
		const approved = new Set(listBotSkillNames(botId, agentDir));
		const parked: string[] = [];
		const skipped: Array<{ name: string; reason: string }> = [];
		for (const row of params.skills) {
			const record = row !== null && typeof row === "object" ? (row as Record<string, unknown>) : {};
			const name = typeof record.name === "string" ? record.name.trim() : "";
			const body =
				typeof record.instructions === "string"
					? record.instructions
					: typeof record.content === "string"
						? record.content
						: typeof record.body === "string"
							? record.body
							: "";
			if (!name || !body.trim()) {
				skipped.push({ name: name || "(unnamed)", reason: "skill needs a name and instructions" });
				continue;
			}
			const description =
				typeof record.description === "string" && record.description.trim() ? record.description.trim() : name;
			try {
				const queued = parkPendingLearning(
					botId,
					{ action: approved.has(name) ? "update" : "create", name, description, body },
					agentDir,
				);
				parked.push(queued.name);
			} catch (error) {
				skipped.push({ name, reason: error instanceof Error ? error.message : String(error) });
			}
		}
		if (parked.length > 0) this.#notifyChanged();
		return { parked, skipped };
	}

	/** The bot's current MCP bearer token (settings face: visible so the
	 *  person can hand it to their MCP client; never logged, never exported). */
	mcpToken(params: { id?: unknown } = {}): { token: string | null } {
		const botId = assertBotId("bot.mcpToken", params.id);
		if (!readBot(botId, this.#dir())) throw new Error(`bot.mcpToken: unknown bot "${botId}"`);
		return { token: readBotMcpToken(botId, this.#dir()) };
	}

	/** Issue/rotate the bot's MCP bearer token. The previous token stops
	 *  working the moment the new file lands. */
	mcpTokenRotate(params: { id?: unknown } = {}): { token: string } {
		const botId = assertBotId("bot.mcpTokenRotate", params.id);
		if (!readBot(botId, this.#dir())) throw new Error(`bot.mcpTokenRotate: unknown bot "${botId}"`);
		return { token: rotateBotMcpToken(botId, this.#dir()) };
	}

	/** Names+counts scan of the local discovery sources.
	 *  Never returns content; an unavailable source says so explicitly. */
	async localDiscovery(): Promise<{ sources: LocalDiscoverySource[] }> {
		const { scanLocalDiscovery } = await import("../../local-agents/local-discovery");
		return { sources: await scanLocalDiscovery() };
	}

	/** The importable content of one local source, as the Grok-shaped
	 *  single-JSON fields `parseBotPackage` maps conservatively. Content
	 *  read happens only here, on the explicit import step. */
	async localDiscoveryPackage(params: { source?: unknown } = {}): Promise<Record<string, unknown>> {
		const { LOCAL_DISCOVERY_SOURCE_IDS, readLocalDiscoveryPackage } =
			await import("../../local-agents/local-discovery");
		const source = params.source;
		if (typeof source !== "string" || !(LOCAL_DISCOVERY_SOURCE_IDS as readonly string[]).includes(source)) {
			throw new Error(`bot.localDiscoveryPackage: source must be one of: ${LOCAL_DISCOVERY_SOURCE_IDS.join(", ")}`);
		}
		return readLocalDiscoveryPackage(source as (typeof LOCAL_DISCOVERY_SOURCE_IDS)[number]);
	}

	/** The loopback MCP endpoint the settings face shows next to the token. */
	mcpEndpoint(): { url: string | null } {
		return { url: this.#deps.mcpEndpoint?.() ?? null };
	}

	/** The bot's webhook secret + inbound paths (settings face: masked by
	 *  default, revealed on demand; never exported, never logged). */
	webhookSecret(params: { id?: unknown } = {}): { secret: string | null; path: string; githubPath: string } {
		const botId = assertBotId("bot.webhookSecret", params.id);
		if (!readBot(botId, this.#dir())) throw new Error(`bot.webhookSecret: unknown bot "${botId}"`);
		return {
			secret: readBotWebhookSecret(botId, this.#dir()),
			path: `/api/v1/bots/${botId}/webhook`,
			githubPath: `/api/v1/bots/${botId}/github`,
		};
	}

	/** Issue/rotate the bot's webhook secret. The previous secret stops
	 *  verifying on the very next delivery (read fresh per request). */
	webhookSecretRotate(params: { id?: unknown } = {}): { secret: string; path: string; githubPath: string } {
		const botId = assertBotId("bot.webhookSecretRotate", params.id);
		if (!readBot(botId, this.#dir())) throw new Error(`bot.webhookSecretRotate: unknown bot "${botId}"`);
		return {
			secret: rotateBotWebhookSecret(botId, this.#dir()),
			path: `/api/v1/bots/${botId}/webhook`,
			githubPath: `/api/v1/bots/${botId}/github`,
		};
	}

	/** Revoke the bot's webhook secret (idempotent). */
	webhookSecretRevoke(params: { id?: unknown } = {}): { ok: true } {
		const botId = assertBotId("bot.webhookSecretRevoke", params.id);
		if (!readBot(botId, this.#dir())) throw new Error(`bot.webhookSecretRevoke: unknown bot "${botId}"`);
		revokeBotWebhookSecret(botId, this.#dir());
		return { ok: true };
	}

	/** The loopback webhook base URL the settings face shows next to the path. */
	webhookEndpoint(): { url: string | null } {
		return { url: this.#deps.webhookEndpoint?.() ?? null };
	}

	/** Revoke the bot's MCP bearer token (idempotent). */
	mcpTokenRevoke(params: { id?: unknown } = {}): { ok: true } {
		const botId = assertBotId("bot.mcpTokenRevoke", params.id);
		if (!readBot(botId, this.#dir())) throw new Error(`bot.mcpTokenRevoke: unknown bot "${botId}"`);
		revokeBotMcpToken(botId, this.#dir());
		return { ok: true };
	}

	/**
	 * Decide one pending learning. Approve writes it into the bot's OWN
	 * skills dir (its workspace project skills — discovered in that bot's
	 * sessions and in rooms it belongs to); reject drops it. The queue
	 * entry is removed only after a successful write, so a failed approval
	 * stays decidable.
	 */
	async learningDecide(params: { id?: unknown; learningId?: unknown; approve?: unknown } = {}): Promise<{
		ok: true;
		learningId: string;
		approved: boolean;
	}> {
		const botId = assertBotId("bot.learningDecide", params.id);
		if (typeof params.learningId !== "string" || !params.learningId) {
			throw new Error("bot.learningDecide: learningId must be a non-empty string");
		}
		if (typeof params.approve !== "boolean") throw new Error("bot.learningDecide: approve must be a boolean");
		const agentDir = this.#dir();
		const pending = readPendingLearnings(botId, agentDir).find(entry => entry.id === params.learningId);
		if (!pending)
			throw new Error(`bot.learningDecide: no pending learning "${params.learningId}" for bot "${botId}"`);
		if (params.approve) {
			const rootDir = botSkillsDir(botId, agentDir);
			if (!rootDir) throw new Error(`bot.learningDecide: bot "${botId}" has no resolvable workspace for its skills`);
			await writeManagedSkill({
				action: pending.action,
				name: pending.name,
				description: pending.description,
				body: pending.body,
				rootDir,
			});
		}
		removePendingLearning(botId, pending.id, agentDir);
		this.#notifyChanged();
		return { ok: true, learningId: pending.id, approved: params.approve };
	}

	/**
	 * Delegations for the GUI's works surface: the records live under
	 * `<agentDir>/works/`, read straight from the store (no host needed to
	 * LIST them). With an `id`, only works that bot handed out or received;
	 * without, the newest 200 overall — wide enough that the team watcher's
	 * poll-to-poll transition diff cannot miss a settle pushed out of the
	 * window by newer works (the GUI slices for display itself). Names
	 * resolve from the identities so a client never joins ids itself.
	 */
	works(params: { id?: unknown } = {}): BotWorkView[] {
		const agentDir = this.#dir();
		const botId = params.id !== undefined ? assertBotId("bot.works", params.id) : undefined;
		const all = listBotWorks({}, agentDir);
		const involved = botId ? all.filter(work => work.fromBotId === botId || work.toBotId === botId) : all;
		return involved.slice(0, 200).map(work => ({
			...work,
			fromName: readBot(work.fromBotId, agentDir)?.name ?? work.fromBotId,
			toName: readBot(work.toBotId, agentDir)?.name ?? work.toBotId,
		}));
	}

	/** Read-only unified activity feed for one bot (`bot.activity.list`). */
	activityList(
		params: { botId?: unknown; limit?: unknown; kinds?: unknown; beforeTimestamp?: unknown } = {},
	): BotActivityListResult {
		const botId = assertBotId("bot.activity.list", params.botId);
		const limit = typeof params.limit === "number" && Number.isFinite(params.limit) ? params.limit : undefined;
		const beforeTimestamp =
			typeof params.beforeTimestamp === "number" && Number.isFinite(params.beforeTimestamp)
				? params.beforeTimestamp
				: undefined;
		let kinds: BotActivityKind[] | undefined;
		if (Array.isArray(params.kinds)) {
			const validSet = new Set<string>(BOT_ACTIVITY_KINDS);
			kinds = params.kinds.filter((item): item is BotActivityKind => typeof item === "string" && validSet.has(item));
		}
		return aggregateBotActivity(
			{
				botId,
				...(limit !== undefined ? { limit } : {}),
				...(kinds ? { kinds } : {}),
				...(beforeTimestamp !== undefined ? { beforeTimestamp } : {}),
			},
			{
				agentDir: this.#dir(),
				listAllRoutines: this.#deps.listAllRoutines,
				listAllRoutineRuns: this.#deps.listAllRoutineRuns,
				botSessionIds: this.#deps.botSessionIds,
				readSessionEntries: this.#deps.readSessionEntries,
			},
		);
	}

	async workCancel(params: { workId?: unknown } = {}): Promise<{ workId: string; status: string }> {
		const workId = assertWorkId("bot.workCancel", params.workId);
		const act = this.#deps.cancelBotWork;
		if (!act) throw new Error("bot.workCancel: no host can cancel work in this mode");
		const result = await act(workId);
		if ("error" in result) throw new Error(`bot.workCancel: ${result.error}`);
		return result;
	}

	async workResume(params: { workId?: unknown } = {}): Promise<{ workId: string; status: string }> {
		const workId = assertWorkId("bot.workResume", params.workId);
		const act = this.#deps.resumeBotWork;
		if (!act) throw new Error("bot.workResume: no host can resume work in this mode");
		const result = await act(workId);
		if ("error" in result) throw new Error(`bot.workResume: ${result.error}`);
		return result;
	}

	async workAbandon(params: { workId?: unknown } = {}): Promise<{ workId: string; status: string }> {
		const workId = assertWorkId("bot.workAbandon", params.workId);
		const act = this.#deps.abandonBotWork;
		if (!act) throw new Error("bot.workAbandon: no host can abandon work in this mode");
		const result = await act(workId);
		if ("error" in result) throw new Error(`bot.workAbandon: ${result.error}`);
		return result;
	}

	async workNudge(params: { workId?: unknown; text?: unknown } = {}): Promise<{ ok: true }> {
		const workId = assertWorkId("bot.workNudge", params.workId);
		if (typeof params.text !== "string" || !params.text.trim()) throw new Error("bot.workNudge: text required");
		const act = this.#deps.nudgeBotWork;
		if (!act) throw new Error("bot.workNudge: no host can message a working bot in this mode");
		const result = await act(workId, params.text.trim());
		if ("error" in result) throw new Error(`bot.workNudge: ${result.error}`);
		return { ok: true };
	}

	async delete(params: { id?: unknown } = {}): Promise<{ ok: boolean }> {
		const botId = assertBotId("bot.delete", params.id);
		const agentDir = this.#dir();
		// Nothing to delete is an answer, not an error: the panel may delete a
		// row another window already removed. Read before any teardown so an
		// unknown id never deletes a lookalike session.
		if (!readBot(botId, agentDir)) return { ok: false };
		// Refused before any teardown: deleting the main bot mid-flight would
		// strand the lane without its default entry (the store refuses too).
		if (readBot(botId, agentDir)?.main === true) throw new Error("bot.delete: the main bot cannot be deleted");
		if (this.#deps.deleteBotEverywhere) {
			// The host scrubs the whole footprint (all owned sessions, routines,
			// memory, works, group references, default workspace, identity) and
			// throws on a streaming session before mutating anything.
			await this.#deps.deleteBotEverywhere(botId);
			this.#notifyChanged();
			return { ok: true };
		}
		// Identity-only fallback: ONLY embedded/test hosts without a daemon
		// host land here — the product path (server.ts wiring) always supplies
		// `deleteBotEverywhere`, which scrubs the whole footprint above. The
		// host resolves the bot's session on the owner marking (never on a
		// directory, which a project session could share) and its own
		// tear-down refuses a streaming turn — so an in-flight delete
		// removes nothing. The bot-service delete suite asserts this
		// branch's observable behavior (session teardown happens here).
		const sessionId = this.#deps.botSession(botId);
		if (sessionId) await this.#deps.deleteSession(sessionId);
		deleteBot(botId, agentDir);
		this.#notifyChanged();
		return { ok: true };
	}
}
