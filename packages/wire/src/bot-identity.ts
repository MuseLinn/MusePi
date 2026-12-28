/**
 * Dependency-free wire shapes for Bot identities (`bot.json` / `bot.list` / `bot.upsert`).
 *
 * Kept in `@musepi/pi-wire` so browser, mobile, and desktop UI shells share the
 * authoritative identity contract without depending on `@musepi/pi-coding-agent`.
 */

/** Face ink choices (`BotIdentity.mascotFaceColor`). */
export const BOT_FACE_COLORS = ["white", "black"] as const;

export type BotFaceColor = (typeof BOT_FACE_COLORS)[number];

/** Surface materials for the built-in mascot path (`BotIdentity.material`). */
export const BOT_MATERIALS = ["fluffy", "matte", "metallic", "bead"] as const;

export type BotMaterial = (typeof BOT_MATERIALS)[number];

/** Per-bot tool approval tier (`tools.approvalMode` parity). */
export type BotPermission = "always-ask" | "write" | "review" | "yolo";

/** Per-bot code mode tier (`run_code` channel & direct tool gating). */
export type BotCodeMode = "off" | "hybrid" | "script" | "code-only";

export const BOT_CODE_MODES: readonly BotCodeMode[] = ["off", "hybrid", "script", "code-only"];

/** Per-bot desktop-control tier (`bot.computer.level`, five tiers). */
export type BotComputerLevel = "off" | "view" | "background" | "foreground" | "full";

export const BOT_COMPUTER_LEVELS: readonly BotComputerLevel[] = ["off", "view", "background", "foreground", "full"];

/**
 * Per-bot execution surface ("Works on", orthogonal to which daemon host the
 * bot "Lives on"). Absent normalizes to `"auto"`.
 *
 * - `"auto"`: pick by task (built-in browser for web, host desktop when needed).
 * - `"browser"`: built-in browser only; `computer` calls are refused.
 * - `"local"`: host desktop allowed (with built-in browser beside it when on).
 * - `"off"`: both `computer` and `browser` calls are refused.
 */
export type BotWorkSurface = "auto" | "browser" | "local" | "off";

export const BOT_WORK_SURFACES: readonly BotWorkSurface[] = ["auto", "browser", "local", "off"];

/** Pinned default expression vocabulary (`OrbState` seven-state axis). */
export type BotDefaultMood = "working" | "searching" | "solving" | "listening" | "composing" | "shaping" | "waiting";

export const BOT_DEFAULT_MOODS: readonly BotDefaultMood[] = [
	"working",
	"searching",
	"solving",
	"listening",
	"composing",
	"shaping",
	"waiting",
];

/** Per-bot 1:1 chat background kind. */
export type BotChatBackgroundKind = "none" | "color" | "gradient" | "image";

export interface BotChatBackground {
	kind: BotChatBackgroundKind;
	/** CSS color / gradient string / `background.<ext>` asset name; absent when `none`. */
	value?: string;
}

/** Machine-persisted Bot identity fields (`bot.json`). */
export interface BotIdentity {
	id: string;
	name: string;
	/** Short role label ("Lead", "画师", "Code reviewer"). */
	title?: string;
	/** One-sentence purpose summary shown in panel rows and search results. */
	description?: string;
	avatar?: string;
	/** Pinned default face expression ahead of live session state. */
	defaultMood?: BotDefaultMood;
	color?: string;
	/** Face ink (`white` / `black`); absent = renderer default. */
	mascotFaceColor?: BotFaceColor;
	/** Built-in mascot surface material (`fluffy` / `matte` / `metallic`). */
	material?: BotMaterial;
	preset?: string;
	/** `provider/id:effort` model binding. */
	model?: string;
	/** Local ACP agent binding (`local:<engineId>`). */
	engine?: string;
	/** Thinking effort for a local-agent binding. */
	effort?: string;
	/** Primary workspace absolute path; absent = `<botWorkspaceRoot>/<id>`. */
	workspace?: string;
	/** Additional workspace roots (deduplicated absolute paths). */
	extraWorkspaces?: string[];
	/** Per-bot approval tier; absent = follow global `tools.approvalMode`. */
	permission?: BotPermission;
	/** Per-bot code mode tier; absent = follow global `bots.codeMode`. */
	codeMode?: BotCodeMode;
	/** Per-bot desktop-control tier; absent = `background`. */
	computer?: { level?: BotComputerLevel };
	/** Per-bot execution surface ("Works on"); orthogonal to which daemon host
	 *  owns this bot ("Lives on"). Absent = `"auto"`. */
	workSurface?: BotWorkSurface;
	/** Per-bot 1:1 chat background. */
	background?: BotChatBackground;
	/** Pinned to top of lane. */
	pinned?: boolean;
	/** Manual order inside the pinned zone (lower first). */
	pinOrder?: number;
	/** Primary bot entered by default (at most one per store). */
	main?: boolean;
	/** Hidden from sidebar while remaining searchable and returned by `bot.list`. */
	hidden?: boolean;
	/** Invisible and unreachable from other bots. */
	private?: boolean;
	/** Current conversation part (session id). */
	currentSessionId?: string;
	/** Archived conversation parts, oldest first, excluding `currentSessionId`. */
	parts?: string[];
}
