/**
 * bot 的身份目录：`<agentDir>/bots/<id>/`。
 *
 * `bot.json` 是机器字段的唯一来源；人格拆成三份 markdown（`IDENTITY.md` /
 * `SOUL.md` / `USER.md`），逐份读、缺文件当空串，这样改一份不会牵动另外两份。
 * 工作目录不在这里 —— 理由见 {@link resolveBotWorkspace}。
 *
 * 目录名就是身份：读写都以调用方给的 id 为准，`bot.json` 里的 id 只是副本。
 */
import { randomBytes } from "node:crypto";
import {
	type Dirent,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { extname, isAbsolute, join, resolve } from "node:path";
import {
	type GeneratedProvider,
	getBundledModels,
	getBundledModelsDevCapabilities,
	getBundledProviders,
} from "@musepi/pi-catalog/models";
import { getAgentDir, isEisdir, isEnoent, isEnotdir, pathIsWithin, removeSyncWithRetries } from "@musepi/pi-utils";
import { type BotFaceColor, type BotMaterial, isLegalBotFaceColor, isLegalBotMaterial } from "./look";

/** bot 的机器字段。人格与工作目录不在这里，各有所属。 */
export interface BotIdentity {
	id: string;
	name: string;
	/**
	 * A short role label — "Lead", "画师", "Code reviewer".
	 *
	 * Separate from `name` because a name is who the person addresses and a title
	 * is what the bot is for; the panel shows both, and deriving the role from the
	 * first line of `IDENTITY.md` (which is what it did before this field existed)
	 * makes an editorial prose decision stand in for a piece of data.
	 */
	title?: string;
	/**
	 * One sentence describing what this bot does, shown in the panel row and in
	 * search results. This field IS the row's purpose sentence; the first
	 * line of `IDENTITY.md` is only the fallback for identities written
	 * before it existed (see `BotService.list`). Optional: an identity
	 * without one reads from its name, title and that fallback alone rather
	 * than inventing a description.
	 */
	description?: string;
	avatar?: string;
	/**
	 * The face this bot wears by default, pinned ahead of its live state
	 * (OpenMausBot `mascotExpression` parity): when set, every surface
	 * draws this expression instead of deriving one from the session.
	 * The vocabulary is the avatar renderers' own seven-state axis
	 * (client-core `OrbState`); absent = fully automatic, the historical
	 * behaviour. Illegal values are refused at the write boundary
	 * (`bot.upsert`) and read back as unset — never a silent mood swap.
	 */
	defaultMood?: BotDefaultMood;
	color?: string;
	/**
	 * Face ink (eyes/mouth colour drawn over the tinted shell/glyph):
	 * `white` / `black`; absent = the renderer's own ink. One enum for
	 * every face family — the renderer threads a single ink parameter
	 * through its shape branches instead of each shape deriving its own.
	 */
	mascotFaceColor?: BotFaceColor;
	/**
	 * Surface material for the built-in mascot (pet/companion) path only:
	 * `fluffy` / `matte` / `metallic`; absent = plane. Mapped to the
	 * companion gloss modulation at render time (CompanionArt `finish`).
	 */
	material?: BotMaterial;
	preset?: string;
	/** `provider/id:effort`；与预设同一套模型标识约定。 */
	model?: string;
	/**
	 * Local-agent binding (`local:<engineId>`): when present, this bot's
	 * sessions are driven by that local ACP agent instead of a built-in
	 * model. Deliberately NOT a `model` value — `model` keeps its
	 * provider/id grammar untouched (zero migration for existing bots);
	 * the session host synthesizes the pseudo-provider model at create
	 * time (local-agents/provider.ts). Absent = built-in engine.
	 */
	engine?: string;
	/**
	 * Thinking effort for a local-agent binding (`engine: "local:…"`), as the
	 * engine's own effort selector names it (e.g. `low`/`high`/`max`). Kept
	 * separate from `model` for the same reason `engine` is: a local route
	 * already owns its model segment, and DS Bot stores `model` + `effort`
	 * independently. Absent = the engine's own default.
	 */
	effort?: string;
	/** 绝对路径；缺席 = `<botWorkspaceRoot>/<id>`。 */
	workspace?: string;
	/**
	 * 额外工作目录（绝对、已存在、非 agent 数据目录），去重后保存。
	 *
	 * `workspace` 仍是主目录：会话 cwd、记忆与知识库继续用它，旧 bot 数据
	 * 无需迁移。这里的目录只是这个 bot 的附加工作区选择，空数组省略。
	 */
	extraWorkspaces?: string[];
	/**
	 * 这个 bot 自己的权限档位（`tools.approvalMode` 的四档）。
	 *
	 * 为什么放在身份上而不是只留在全局设置里：一个 bot 是**独立身份**，
	 * 它跑在什么权限下是它的一部分，而不是整台机器的属性。主号可能希望
	 * 自己随手 yolo，而让某个会碰生产环境的 bot 一直走 review。
	 *
	 * 缺席 = 跟随全局 `tools.approvalMode`（以及 `--auto-approve`）。
	 */
	permission?: BotPermission;
	/**
	 * 代码模式（DS-Bot parity）：这个 bot 的调用方式档位
	 * （off / hybrid / script / code-only，absent = 跟随全局 `bots.codeMode`）。
	 * 只管 run_code 通道与直调分档（见 tools/run-code.ts），与 lane 工具
	 * 解禁无关（W347 解耦，DS Bot 证据：bot-code-mode.js 仅装 run_code 并按
	 * 档门控直调）。旧盘面布尔 `true`/`false` 按迁移规则读作 hybrid/off
	 * （见 {@link parseBotCodeMode}）。
	 */
	codeMode?: BotCodeMode;
	/**
	 * Per-bot desktop-control tier (dsbot `bot.computer.level`, five tiers):
	 * off （电脑工具拒绝）/ view （只观察）/ background （后台操作）/ foreground
	 * （前台类）/ full （完全类）。缺席 = background（dsbot 缺省口径）。
	 *
	 * 与全局开关的叠加：全局 `computer.enabled` 关闭时本档完全无效（工具不
	 * 出现），显式 pin 在任何 tier 也绕不过全局开关。档位只在 bot 自己的
	 * 会话生效（经 lane-policy 折算成会话设置 `computer.level`，会话创建时
	 * 定档），workbench 与群会话从不读它。
	 */
	computer?: { level?: BotComputerLevel };
	/**
	 * Per-bot chat background for this bot's one-to-one conversation.
	 * 产品自选、无参考实现：dsbot 该版本源码无此字段与 UI，这是用户点名的自选
	 * 设计，按自选实现。`image` 的 value 是该 bot 目录内的资产文件名
	 * （`background.<ext>`，见 {@link writeBotBackgroundImage}）。
	 */
	background?: BotChatBackground;
	/** 面板把置顶的 bot 排在最前。缺席 = 未置顶。 */
	pinned?: boolean;
	/**
	 * Manual order inside the pinned zone (lower first). Absent on rows
	 * pinned before this field existed: the lane falls back to list order
	 * for those, and the first reorder writes explicit values for the
	 * whole zone. Written only by `bot.flags` reorders.
	 */
	pinOrder?: number;
	/** 主 bot：面板默认进入的那一个，也自动排在置顶之上。全库至多一个。
	 *  缺席 = 不是主 bot。 */
	main?: boolean;
	/**
	 * 从侧栏隐藏。
	 *
	 * 隐藏不是删除：身份、会话、工作目录全部保留，`bot.list` 照常返回它，
	 * 搜索也照常找得到 —— 参考实现的说法是 “Search still finds it.”。放这里
	 * 的原因和 `pinned` 一样：它是一个布尔事实，而 `bot.upsert` 整份替换，
	 * 改名时重发身份会把没重发的标记清掉。
	 */
	hidden?: boolean;
	/**
	 * Private to other bots.
	 *
	 * A private bot is invisible and unreachable FROM OTHER BOTS: it does not
	 * appear in their roster and they cannot message, delegate to, or route a
	 * group post to it. The person (every GUI surface) and the main bot are
	 * not other bots — both reach it normally, and a room the person speaks
	 * in still answers with it. The main bot cannot be private: privacy would
	 * hide the lane's own entry point from its teammates. Written only by its
	 * own flag route, like the other marks.
	 */
	private?: boolean;
	/**
	 * The bot's CURRENT conversation part (a session id). Machine-managed like
	 * the boolean flags — written only by {@link setBotCurrentPart}, carried
	 * over by `bot.upsert` — never by identity edits. Absent on bots written
	 * before parts existed: their current part is the legacy owner-scan pick.
	 */
	currentSessionId?: string;
	/**
	 * Archived conversation parts, oldest first, excluding the current one.
	 * A part is one underlying session of the bot's one continuous
	 * conversation; switching parts archives the outgoing session here (it
	 * stays in the session store, searchable) instead of deleting it.
	 * Machine-managed with `currentSessionId`.
	 */
	parts?: string[];
}

/** 一个 bot 可以自己选定的权限档位（与 `tools.approvalMode` 同名同义）。 */
export type BotPermission = "always-ask" | "write" | "review" | "yolo";

const BOT_PERMISSIONS: ReadonlySet<string> = new Set(["always-ask", "write", "review", "yolo"]);

export { BOT_PERMISSIONS };

/** 代码模式档位：off=现状直调（lane 名单限制）；hybrid=直调并存 run_code；
 *  script=程序工具只进脚本；code-only=直调只剩 run_code。缺席 = 跟随全局。 */
export type BotCodeMode = "off" | "hybrid" | "script" | "code-only";

export const BOT_CODE_MODES: readonly BotCodeMode[] = ["off", "hybrid", "script", "code-only"];

const BOT_CODE_MODE_SET: ReadonlySet<string> = new Set(BOT_CODE_MODES);

/**
 * Parse a stored/supplied code-mode value. Migration rule (written once,
 * used by identity read/write and the global setting read): legacy boolean
 * `true` → "hybrid", `false` → "off"; exact enum strings pass; anything
 * else is undefined (absent/invalid reads as "not pinned").
 */
/** 电脑操控五档（dsbot `bot.computer.level`）：off/view/background/foreground/full。 */
export type BotComputerLevel = "off" | "view" | "background" | "foreground" | "full";

export const BOT_COMPUTER_LEVELS: readonly BotComputerLevel[] = ["off", "view", "background", "foreground", "full"];

const BOT_COMPUTER_LEVEL_SET: ReadonlySet<string> = new Set(BOT_COMPUTER_LEVELS);

export { BOT_COMPUTER_LEVEL_SET };

/**
 * Parse a stored/supplied `computer.level` value. Exact enum strings pass;
 * anything else is undefined ("not pinned"). The effective tier then reads
 * as background ({@link effectiveBotComputerLevel}) — dsbot's missing-value
 * rule — but only inside a bot's own session: workbench sessions never
 * consult this field at all.
 */
export function parseBotComputerLevel(value: unknown): BotComputerLevel | undefined {
	if (typeof value === "string" && BOT_COMPUTER_LEVEL_SET.has(value)) return value as BotComputerLevel;
	return undefined;
}

/**
 * The pinned default expression's vocabulary: the avatar axis the orb,
 * pet and Aora presets all project from (client-core `OrbState`). Kept as
 * its own union here so the store never imports a renderer package; the
 * avatar validates again at render, so a future renderer-side rename
 * degrades to automatic instead of a blank face.
 */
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

const BOT_DEFAULT_MOOD_SET: ReadonlySet<string> = new Set(BOT_DEFAULT_MOODS);

export { BOT_DEFAULT_MOOD_SET };

/** Parse a stored/supplied `defaultMood` value. Exact enum strings pass;
 *  anything else is undefined ("not pinned" — automatic derivation). */
export function parseBotDefaultMood(value: unknown): BotDefaultMood | undefined {
	if (typeof value === "string" && BOT_DEFAULT_MOOD_SET.has(value)) return value as BotDefaultMood;
	return undefined;
}

/** 产品自选、无参考实现：per-bot 聊天背景的种类（见 {@link BotIdentity.background}）。 */
export type BotChatBackgroundKind = "none" | "color" | "gradient" | "image";

export interface BotChatBackground {
	kind: BotChatBackgroundKind;
	/** color 色值 / gradient 渐变串 / image 资产文件名；`none` 时缺席。 */
	value?: string;
}

/** 渐变串的长度上限：一行 CSS 里装得下的量，挡住把整段样式塞进身份文件。 */
const BOT_BACKGROUND_MAX_GRADIENT_LENGTH = 512;

const BOT_BACKGROUND_KINDS: ReadonlySet<string> = new Set(["none", "color", "gradient", "image"]);
const BOT_BACKGROUND_COLOR_RE =
	/^(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\([\d\s.,%/-]+\)|hsla?\([\d\s.,%/-]+\)|[a-z]{1,24})$/i;
const BOT_BACKGROUND_GRADIENT_RE = /^((repeating-)?(linear|radial|conic)-gradient\()/i;
const BOT_BACKGROUND_IMAGE_RE = /^background\.(png|jpe?g|webp|gif)$/i;

/**
 * Validate a chat-background value. Shape/value rules only — whether an
 * `image` asset actually exists in this bot's directory is the write
 * boundary's check (bot-service `toUpsertIdentity`), the same split as the
 * `photo` avatar token.
 */
export function validateBotBackground(
	value: unknown,
): { ok: true; background?: BotChatBackground } | { ok: false; error: string } {
	if (value === undefined) return { ok: true };
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return { ok: false, error: "background must be an object with a kind" };
	}
	const { kind, value: raw } = value as { kind?: unknown; value?: unknown };
	if (typeof kind !== "string" || !BOT_BACKGROUND_KINDS.has(kind)) {
		return { ok: false, error: "background.kind must be one of none, color, gradient, image" };
	}
	if (kind === "none") {
		if (raw !== undefined && raw !== "") return { ok: false, error: "background of kind none carries no value" };
		return { ok: true, background: { kind: "none" } };
	}
	if (typeof raw !== "string" || raw.trim() === "") {
		return { ok: false, error: `background of kind ${kind} needs a value` };
	}
	const text = raw.trim();
	if (kind === "color") {
		if (text.length > 64 || !BOT_BACKGROUND_COLOR_RE.test(text)) {
			return { ok: false, error: `background color "${text}" is not a CSS color` };
		}
		return { ok: true, background: { kind: "color", value: text } };
	}
	if (kind === "gradient") {
		if (text.length > BOT_BACKGROUND_MAX_GRADIENT_LENGTH) {
			return { ok: false, error: `background gradient exceeds ${BOT_BACKGROUND_MAX_GRADIENT_LENGTH} characters` };
		}
		if (!BOT_BACKGROUND_GRADIENT_RE.test(text) || !text.endsWith(")") || /url\(|;|{|}/i.test(text)) {
			return { ok: false, error: "background gradient must be a linear/radial/conic-gradient(...) string" };
		}
		return { ok: true, background: { kind: "gradient", value: text } };
	}
	if (!BOT_BACKGROUND_IMAGE_RE.test(text)) {
		return { ok: false, error: `background image "${text}" must name a background.<ext> asset` };
	}
	return { ok: true, background: { kind: "image", value: text } };
}

/** The effective tier for a bot identity: its pin, or background when unset. */
export function effectiveBotComputerLevel(identity: Pick<BotIdentity, "computer">): BotComputerLevel {
	return parseBotComputerLevel(identity.computer?.level) ?? "background";
}

export function parseBotCodeMode(value: unknown): BotCodeMode | undefined {
	if (value === true) return "hybrid";
	if (value === false) return "off";
	if (typeof value === "string" && BOT_CODE_MODE_SET.has(value)) return value as BotCodeMode;
	return undefined;
}

const BOT_FILE = "bot.json";
const IDENTITY_FILE = "IDENTITY.md";
const SOUL_FILE = "SOUL.md";
const USER_FILE = "USER.md";

/** 目录名允许的字符集；独立成常量是因为它同时是 id 校验与磁盘扫描的判据。 */
const BOT_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

/** 声明顺序即 `bot.json` 的字段顺序，读回时也只认这些键。导出供 RPC 面在同一份
 *  名单上校验形状——两份名单会让"能写进去"和"能读回来"分叉。 */
export const OPTIONAL_BOT_FIELDS = [
	"avatar",
	"color",
	"mascotFaceColor",
	"material",
	"preset",
	"model",
	"workspace",
	"extraWorkspaces",
	"permission",
] as const;

/** Boolean identity facts, kept apart from {@link OPTIONAL_BOT_FIELDS} because
 *  an upsert cannot tell `false` from "not sent" — these are written by their
 *  own route so a rename can never silently unpin a bot. */
export interface BotFlags {
	/** Offered first in the panel and pinned above the rest. */
	pinned?: boolean;
	/** Manual order inside the pinned zone (see {@link BotIdentity.pinOrder}):
	 *  a finite number writes it, `null` clears it back to the fallback. */
	pinOrder?: number | null;
	/** The bot the lane opens by default, listed above the pinned ones.
	 *  At most one in the whole store; {@link writeMainBot} enforces that. */
	main?: boolean;
	/** Kept out of the lane's list, still reachable by search and by its own
	 *  session. The main bot cannot be hidden — it is how the lane opens. */
	hidden?: boolean;
	/** Invisible and unreachable to other bots (the main bot and the person
	 *  are exempt). The main bot cannot be private. */
	private?: boolean;
}

/**
 * id 会成为目录名，所以只接受单段路径字符，且不许以 `.` 开头 —— 否则
 * `.`、`..` 这样的 id 就能指到别处。
 */
export function isValidBotId(id: string): boolean {
	return BOT_ID_PATTERN.test(id) && !id.startsWith(".");
}

/** 校验与报错共用一句话，避免"拒绝"和"抛出"两种出口各写一份措辞。 */
export function invalidBotIdMessage(id: string): string {
	return `Invalid bot id "${id}": use letters, digits, dot, dash and underscore, and do not start with a dot.`;
}

function assertBotId(id: string): void {
	if (!isValidBotId(id)) throw new Error(invalidBotIdMessage(id));
}

/** bot 身份的根目录：`<agentDir>/bots`。传 `agentDir` 让测试指向临时目录。 */
export function botsDir(agentDir: string = getAgentDir()): string {
	return join(agentDir, "bots");
}

function botDir(id: string, agentDir: string): string {
	assertBotId(id);
	return join(botsDir(agentDir), id);
}

/**
 * Per-bot MCP bearer token — its own file beside `bot.json`, never a
 * `BotIdentity` field: `pickIdentity` would carry it into every
 * whole-identity write (and anyone's export), while a sidecar file stays
 * exactly where the MCP gate reads it and nowhere else.
 */
const MCP_TOKEN_FILE = "mcp-token";

/** The bot's current MCP bearer token, or null when none was issued. */
export function readBotMcpToken(id: string, agentDir: string = getAgentDir()): string | null {
	try {
		const token = readFileSync(join(botDir(id, agentDir), MCP_TOKEN_FILE), "utf8").trim();
		return token || null;
	} catch {
		return null;
	}
}

/** Issue a fresh MCP token (rotation replaces the old one atomically-enough
 *  for a local file: write-then-swap is one write call). */
export function rotateBotMcpToken(id: string, agentDir: string = getAgentDir()): string {
	const token = `mp_${randomBytes(24).toString("base64url")}`;
	const dir = botDir(id, agentDir);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, MCP_TOKEN_FILE), `${token}\n`, { encoding: "utf8", mode: 0o600 });
	return token;
}

/** Revoke the bot's MCP token; the MCP gate then refuses it everywhere. */
export function revokeBotMcpToken(id: string, agentDir: string = getAgentDir()): void {
	try {
		rmSync(join(botDir(id, agentDir), MCP_TOKEN_FILE), { force: true });
	} catch {
		// Already gone (or never issued): revocation is idempotent.
	}
}

/**
 * Per-bot webhook secret — same sidecar discipline as the MCP token: its
 * own file beside `bot.json`, never a `BotIdentity` field, so whole-identity
 * writes and `musepi.package` exports can never carry it. The webhook gate
 * reads it fresh per delivery: rotation takes effect on the very next
 * request (the old secret stops verifying immediately) — the minimal
 * concurrent-rotation protection for a single-file store.
 */
const WEBHOOK_SECRET_FILE = "webhook-secret";

/** The bot's current webhook secret, or null when none was issued. */
export function readBotWebhookSecret(id: string, agentDir: string = getAgentDir()): string | null {
	try {
		const secret = readFileSync(join(botDir(id, agentDir), WEBHOOK_SECRET_FILE), "utf8").trim();
		return secret || null;
	} catch {
		return null;
	}
}

/** Issue/rotate the bot's webhook secret (one write call replaces it). */
export function rotateBotWebhookSecret(id: string, agentDir: string = getAgentDir()): string {
	const secret = `wh_${randomBytes(24).toString("base64url")}`;
	const dir = botDir(id, agentDir);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, WEBHOOK_SECRET_FILE), `${secret}\n`, { encoding: "utf8", mode: 0o600 });
	return secret;
}

/** Revoke the bot's webhook secret; deliveries then answer the unified 401. */
export function revokeBotWebhookSecret(id: string, agentDir: string = getAgentDir()): void {
	try {
		rmSync(join(botDir(id, agentDir), WEBHOOK_SECRET_FILE), { force: true });
	} catch {
		// Already gone (or never issued): revocation is idempotent.
	}
}

/** 只保留已知字段并丢掉 `undefined`，让盘上文件与接口一一对应。 */
function pickIdentity(identity: BotIdentity): BotIdentity {
	const picked: BotIdentity = { id: identity.id, name: identity.name };
	if (identity.title !== undefined) picked.title = identity.title;
	if (identity.description !== undefined) picked.description = identity.description;
	if (identity.avatar !== undefined) picked.avatar = identity.avatar;
	// `defaultMood` is an enum like `permission` below: an unknown value
	// must not rest on disk to be silently read as "automatic" later —
	// the upsert boundary refuses it, and this drop is the same rule for
	// anything that reaches the store by another path.
	const defaultMood = parseBotDefaultMood(identity.defaultMood);
	if (defaultMood !== undefined) picked.defaultMood = defaultMood;
	if (identity.color !== undefined) picked.color = identity.color;
	// Same refuse-by-drop rule as `permission` below: an illegal enum that
	// reaches the store (hand-edited file) reads back as unset instead of
	// poisoning the renderer; the write boundary (bot.upsert) refuses first.
	if (identity.mascotFaceColor !== undefined && isLegalBotFaceColor(identity.mascotFaceColor)) {
		picked.mascotFaceColor = identity.mascotFaceColor;
	}
	if (identity.material !== undefined && isLegalBotMaterial(identity.material)) {
		picked.material = identity.material;
	}
	if (identity.preset !== undefined) picked.preset = identity.preset;
	if (identity.model !== undefined) picked.model = identity.model;
	if (identity.engine !== undefined) picked.engine = identity.engine;
	if (identity.effort !== undefined) picked.effort = identity.effort;
	if (identity.workspace !== undefined) picked.workspace = identity.workspace;
	if (Array.isArray(identity.extraWorkspaces)) {
		const extra = identity.extraWorkspaces
			.filter((path): path is string => typeof path === "string" && path.trim().length > 0)
			.map(path => path.trim());
		const unique = [...new Set(extra)];
		if (unique.length > 0) picked.extraWorkspaces = unique;
	}
	// `permission` 是枚举而不是自由字符串：一个拼错的档位若原样落盘，
	// 它读回来时会被当成"没有设置"，于是悄悄退回全局默认——而用户的
	// 意图恰恰是给这个 bot 一个更严格的档位。写不进去比写错好。
	if (identity.permission !== undefined && BOT_PERMISSIONS.has(identity.permission)) {
		picked.permission = identity.permission;
	}
	// `codeMode` 三态（absent = 跟随全局默认），故每个合法档位都原样落盘——
	// unlike the true-only flags below,"off" here is a deliberate pin against
	// a global non-off default. 旧布尔经 parseBotCodeMode 按迁移规则入盘
	// （true→hybrid、false→off），读回永远是新枚举。
	const codeMode = parseBotCodeMode(identity.codeMode);
	if (codeMode !== undefined) picked.codeMode = codeMode;
	// `computer.level`: like permission, an illegal tier must never silently
	// rest at the background default — the write paths refuse outright
	// (bot-service `toUpsertIdentity`), and anything illegal that still
	// lands here (hand-edited file) reads back as unset.
	const computerLevel = parseBotComputerLevel(identity.computer?.level);
	if (computerLevel !== undefined) picked.computer = { level: computerLevel };
	// 产品自选背景：非法形状在这里丢弃（与 permission 同惯例——手改盘面读回当
	// 未设置），写边界（bot.upsert）先行拒绝，两处不各写一份规则。
	const background = validateBotBackground(identity.background);
	if (identity.background !== undefined && background.ok && background.background) {
		picked.background = background.background;
	}
	// Booleans are written as-is; only a real `true` is stored, so an old file
	// and an unpinned bot read the same.
	if (identity.pinned === true) picked.pinned = true;
	if (typeof identity.pinOrder === "number" && Number.isFinite(identity.pinOrder)) picked.pinOrder = identity.pinOrder;
	if (identity.main === true) picked.main = true;
	if (identity.hidden === true) picked.hidden = true;
	if (identity.private === true) picked.private = true;
	if (typeof identity.currentSessionId === "string" && identity.currentSessionId.trim().length > 0) {
		picked.currentSessionId = identity.currentSessionId;
	}
	if (Array.isArray(identity.parts)) {
		const parts = identity.parts.filter((p): p is string => typeof p === "string" && p.trim().length > 0);
		if (parts.length > 0) picked.parts = parts;
	}
	return picked;
}

/** 解析出来的对象转成身份；缺 id 或缺 name 的 JSON 不是 bot。 */
function toIdentity(value: Record<string, unknown>): BotIdentity | null {
	const { id, name } = value;
	if (typeof id !== "string" || typeof name !== "string") return null;
	const identity: BotIdentity = { id, name };
	const text = (
		key: "avatar" | "color" | "preset" | "model" | "engine" | "effort" | "workspace" | "title" | "description",
	): string | undefined => (typeof value[key] === "string" ? (value[key] as string) : undefined);
	const title = text("title");
	if (title !== undefined) identity.title = title;
	const description = text("description");
	if (description !== undefined) identity.description = description;
	const avatar = text("avatar");
	if (avatar !== undefined) identity.avatar = avatar;
	const storedDefaultMood = parseBotDefaultMood(value.defaultMood);
	if (storedDefaultMood !== undefined) identity.defaultMood = storedDefaultMood;
	const color = text("color");
	if (color !== undefined) identity.color = color;
	// Illegal stored enums read back as unset (same rule as permission):
	if (typeof value.mascotFaceColor === "string" && isLegalBotFaceColor(value.mascotFaceColor)) {
		identity.mascotFaceColor = value.mascotFaceColor;
	}
	if (typeof value.material === "string" && isLegalBotMaterial(value.material)) {
		identity.material = value.material;
	}
	const preset = text("preset");
	if (preset !== undefined) identity.preset = preset;
	const model = text("model");
	if (model !== undefined) identity.model = model;
	const engine = text("engine");
	if (engine !== undefined) identity.engine = engine;
	const effort = text("effort");
	if (effort !== undefined && effort.trim() !== "") identity.effort = effort.trim();
	const workspace = text("workspace");
	if (workspace !== undefined) identity.workspace = workspace;
	if (Array.isArray(value.extraWorkspaces)) {
		const extra = value.extraWorkspaces
			.filter((path): path is string => typeof path === "string" && path.trim().length > 0)
			.map(path => path.trim());
		const unique = [...new Set(extra)];
		if (unique.length > 0) identity.extraWorkspaces = unique;
	}
	// 盘上可能留着旧版本或手改写入的无效档位：读不出来的当"没有设置"，
	// 而不是让整份身份读失败。
	const permission = typeof value.permission === "string" ? value.permission : undefined;
	if (permission !== undefined && BOT_PERMISSIONS.has(permission)) identity.permission = permission as BotPermission;
	const storedCodeMode = parseBotCodeMode(value.codeMode);
	if (storedCodeMode !== undefined) identity.codeMode = storedCodeMode;
	const storedComputerLevel = parseBotComputerLevel(
		typeof value.computer === "object" && value.computer !== null
			? (value.computer as { level?: unknown }).level
			: undefined,
	);
	if (storedComputerLevel !== undefined) identity.computer = { level: storedComputerLevel };
	const storedBackground = validateBotBackground(value.background);
	if (value.background !== undefined && storedBackground.ok && storedBackground.background) {
		identity.background = storedBackground.background;
	}
	if (value.pinned === true) identity.pinned = true;
	if (typeof value.pinOrder === "number" && Number.isFinite(value.pinOrder)) identity.pinOrder = value.pinOrder;
	if (value.main === true) identity.main = true;
	if (value.hidden === true) identity.hidden = true;
	if (value.private === true) identity.private = true;
	// Part pointers are machine-managed facts: a malformed entry reads as
	// "no parts recorded" rather than failing the whole identity, matching
	// how a bad permission档位 degrades above.
	if (typeof value.currentSessionId === "string" && value.currentSessionId.trim().length > 0) {
		identity.currentSessionId = value.currentSessionId;
	}
	if (Array.isArray(value.parts)) {
		const parts = value.parts.filter((p): p is string => typeof p === "string" && p.trim().length > 0);
		if (parts.length > 0) identity.parts = parts;
	}
	return identity;
}

/**
 * 读一个 JSON 对象。路径上没有可读文件时返回 `null`（调用方按"没有"处理）：
 * 不存在、本身是个目录、或中间某段不是目录。内容坏掉同样返回 `null` ——
 * 一个解析不了的文件不是可读的身份，而让整份列表因为一条坏记录失败更糟。
 * 真正的 I/O 故障（权限等）照常抛出。
 */
function readJsonObject(file: string): Record<string, unknown> | null {
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch (err) {
		if (isEnoent(err) || isEisdir(err) || isEnotdir(err)) return null;
		throw err;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
		? (parsed as Record<string, unknown>)
		: null;
}

/** 读一份 markdown 原文；缺文件当空串，不做 trim —— 存成什么样就读成什么样。 */
function readTextFile(file: string): string {
	try {
		return readFileSync(file, "utf8");
	} catch (err) {
		if (isEnoent(err)) return "";
		throw err;
	}
}

/** 读一个 bot；不存在（或 `bot.json` 不可解析）返回 `null`。 */
export function readBot(id: string, agentDir: string = getAgentDir()): BotIdentity | null {
	const parsed = readJsonObject(join(botDir(id, agentDir), BOT_FILE));
	if (!parsed) return null;
	const identity = toIdentity(parsed);
	return identity ? { ...identity, id } : null;
}

/**
 * 列举路径上的 bot 名，带短 TTL：`session.list` 每次轮询都要给每个 bot 行取一次名，
 * 每次都读 `bot.json` 会把列表变成磁盘扫描。
 *
 * 缓存的是**名字**而不是身份对象：列表只需要这个名字，改名在 TTL 之后生效，
 * 够快而不至于让侧栏长期显示旧名。读不出来（null）同样缓存，免得每次轮询
 * 都为一个已删除的 bot 再失败一次。{@link readBot} 保持无缓存 —— 创建路径
 * 要的是当下的身份。
 */
const BOT_NAME_TTL_MS = 3_000;
const botNameCache = new Map<string, { name: string | null; at: number }>();

/** 列举时用的 bot 名（短 TTL 缓存）；没有这个 bot 时返回 null。
 *
 *  非法 id 同样返回 null 而不是抛出：列举路径上一行坏数据（被手改过的
 *  `bot.json` 之外的会话头）不该让整份列表失败，这与 {@link readBot} 把坏
 *  记录降级为「没有」是同一个约定。 */
export function botNameForListing(
	id: string,
	agentDir: string = getAgentDir(),
	now: number = Date.now(),
): string | null {
	if (!isValidBotId(id)) return null;
	const key = `${agentDir}\u0000${id}`;
	const hit = botNameCache.get(key);
	if (hit && now - hit.at < BOT_NAME_TTL_MS) return hit.name;
	const name = readBot(id, agentDir)?.name ?? null;
	botNameCache.set(key, { name, at: now });
	return name;
}

/**
 * 列出全部 bot，按 id 排序。
 *
 * 只看目录、只收能读出来的身份：`bots/` 下混进的文件或半成品目录不该让列举失败。
 */
export function listBots(agentDir: string = getAgentDir()): BotIdentity[] {
	let entries: Dirent[];
	try {
		entries = readdirSync(botsDir(agentDir), { withFileTypes: true });
	} catch (err) {
		if (isEnoent(err)) return [];
		throw err;
	}
	const bots: BotIdentity[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const id = entry.name;
		if (!isValidBotId(id)) continue;
		const bot = readBot(id, agentDir);
		if (bot) bots.push(bot);
	}
	return bots.sort((a, b) => a.id.localeCompare(b.id));
}

function forgetBotName(id: string, agentDir: string): void {
	botNameCache.delete(`${agentDir}\u0000${id}`);
}

/** 写一个 bot 的机器字段。人格文件是用户的地盘，这里不碰。
 *
 *  这是**整份替换**：`pickIdentity` 只保留这次给到的字段，缺席的可选字段
 *  随之从 `bot.json` 消失。增量更新要在调用方先把现值读回来合并。 */
export function writeBot(identity: BotIdentity, agentDir: string = getAgentDir()): void {
	const dir = botDir(identity.id, agentDir);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, BOT_FILE), `${JSON.stringify(pickIdentity(identity), null, 2)}\n`, "utf8");
	forgetBotName(identity.id, agentDir);
}

/**
 * Give a main-less lane its default entry: promote the first bot (id order,
 * the same order the lane lists in) when bots exist and none is main.
 * Creation doors call this after writing a new bot (the upsert route keeps
 * its own sweep for an explicit mark); a lane that already has a main, or
 * no bots at all, is left untouched. Returns the promoted identity.
 */
export function ensureMainBot(agentDir: string = getAgentDir()): BotIdentity | null {
	const bots = listBots(agentDir);
	if (bots.length === 0 || bots.some(bot => bot.main === true)) return null;
	const first = bots[0]!;
	// Promoted with its pin: the lane's default entry starts in the tile row
	// (unpinning it later is a free choice; the marks are independent).
	setBotFlags(first.id, { main: true, pinned: true }, agentDir);
	return readBot(first.id, agentDir);
}

/** 删掉一个 bot 的身份目录（`bot.json` 与人格 markdown）。
 *
 *  只动身份目录：工作目录可能指向用户自己的项目（{@link resolveBotWorkspace}
 *  明确允许），删它会毁掉用户文件。`removeSyncWithRetries` 是仓库统一的
 *  Windows 删除助手——刚关掉的句柄在 Windows 上会让 `unlink` 撞到
 *  `EPERM`/`EBUSY`，裸 `rmSync` 会把"删掉了"报成失败。 */
export function deleteBot(id: string, agentDir: string = getAgentDir()): void {
	// The store itself refuses: callers above this layer also check, but a
	// direct delete must never strand the lane without its main bot.
	if (readBot(id, agentDir)?.main === true) throw new Error(`bot ${id} is the main bot and cannot be deleted`);
	removeSyncWithRetries(botDir(id, agentDir));
	forgetBotName(id, agentDir);
}

/**
 * 写一个 bot 的布尔标记（置顶 / 主 bot / 隐藏）。
 *
 * 三个标记各自独立，但落盘是同一份 `bot.json`，所以写入收在**一处**：分开写
 * 就必然出现「设 A 为主」和「隐藏 B」互相覆盖读到的旧值。整目录列举 + 逐份读
 * 写在十几个 bot 的量级上足够快，换来的是不需要维护一份"谁是主"的索引文件
 * —— 索引会与 `bot.json` 分叉。
 *
 * 两条规则在这里而不是调用方：
 * - 主 bot 全库唯一。「设 A 为主」必然清掉 B 的标记，分两步做会让另一个窗口
 *   在一瞬间看到两个主 bot。
 * - 主 bot 不能隐藏。它是车道的默认入口，隐藏它等于让面板打开时没有落点；
 *   反过来，把一个隐藏的 bot 提为主 bot 会让它重新出现，因为「默认入口」和
 *   「从侧栏收起」是矛盾的。
 *
 * 只写真正给了值的标记，其余保持原样：这正是 `bot.upsert` 做不到的（它整份
 * 替换），也是这些事实有自己的路线的理由。
 */
export function setBotFlags(id: string, flags: BotFlags, agentDir: string = getAgentDir()): BotFlags {
	const target = readBot(id, agentDir);
	const clearingMain = flags.main === false;
	// Clearing a mark on an unknown bot is an answer, not an error: a panel can
	// drop a mark another window already removed. Anything else needs the bot.
	if (!target) {
		if (clearingMain && flags.pinned === undefined && flags.hidden === undefined && flags.private === undefined)
			return {};
		throw new Error(`unknown bot "${id}"`);
	}
	if (flags.hidden === true && (flags.main === true || (flags.main === undefined && target.main === true))) {
		throw new Error(`bot ${id} is the main bot and cannot be hidden`);
	}
	if (flags.private === true && (flags.main === true || (flags.main === undefined && target.main === true))) {
		throw new Error(`bot ${id} is the main bot and cannot be private`);
	}
	// The floor: the lane always keeps at least one main bot. Clearing the
	// mark hands it over by promoting another bot first (setBotFlags with
	// main:true on that bot), never by leaving none.
	if (
		flags.main === false &&
		target.main === true &&
		!listBots(agentDir).some(bot => bot.id !== id && bot.main === true)
	) {
		throw new Error(`bot ${id} is the only main bot; the lane needs at least one main bot`);
	}
	const next: BotIdentity = { ...target };
	if (flags.pinned !== undefined) {
		next.pinned = flags.pinned;
		// Unpinning clears the manual order in the same write: a stale order
		// must not resurrect when the bot is pinned again later.
		if (flags.pinned === false) delete next.pinOrder;
	}
	if (flags.pinOrder !== undefined) {
		if (flags.pinOrder === null) delete next.pinOrder;
		else next.pinOrder = flags.pinOrder;
	}
	if (flags.hidden !== undefined) next.hidden = flags.hidden;
	if (flags.private !== undefined) next.private = flags.private;
	// Promoting unhides in the same write: the two facts contradict each other.
	// Privacy goes too: the main bot is the teammate everyone else is told to ask.
	if (flags.main === true) {
		next.hidden = false;
		next.private = false;
	}
	writeBot(next, agentDir);
	if (flags.main === true) {
		for (const bot of listBots(agentDir)) {
			if (bot.id === id) continue;
			if (bot.main === true) writeBot({ ...bot, main: false }, agentDir);
		}
		writeBot({ ...next, main: true }, agentDir);
	} else if (flags.main === false && target.main === true) {
		writeBot({ ...next, main: false }, agentDir);
	}
	// Read back rather than echo the patch: `false` is written as absence, and
	// a caller that renders from the echo would show a flag the file lacks.
	const stored = readBot(id, agentDir);
	return {
		pinned: stored?.pinned,
		pinOrder: stored?.pinOrder,
		main: stored?.main,
		hidden: stored?.hidden,
		private: stored?.private,
	};
}

/**
 * Rewrite the pinned zone's manual order (#W360 item 4).
 *
 * `orderedIds` must name EVERY currently-pinned bot exactly once, in the
 * order the lane should show them: a partial list would silently drop the
 * unlisted from the zone's order, so it is refused rather than guessed at.
 * Each bot's `pinOrder` becomes its index; bots already holding that value
 * are not rewritten. Unpinned bots are rejected — ordering is a pinned-zone
 * fact, and an unpin clears the value (see {@link setBotFlags}).
 */
export function setBotPinOrder(orderedIds: readonly string[], agentDir: string = getAgentDir()): BotIdentity[] {
	const bots = listBots(agentDir);
	const byId = new Map(bots.map(bot => [bot.id, bot]));
	const seen = new Set<string>();
	for (const id of orderedIds) {
		if (typeof id !== "string" || !byId.has(id) || seen.has(id)) {
			throw new Error(`bot pin order: invalid or duplicate bot "${String(id)}"`);
		}
		seen.add(id);
		if (byId.get(id)!.pinned !== true) throw new Error(`bot pin order: bot "${id}" is not pinned`);
	}
	for (const bot of bots) {
		if (bot.pinned === true && !seen.has(bot.id)) {
			throw new Error(`bot pin order: pinned bot "${bot.id}" is missing from the order`);
		}
	}
	orderedIds.forEach((id, index) => {
		const bot = byId.get(id)!;
		if (bot.pinOrder !== index) writeBot({ ...bot, pinOrder: index }, agentDir);
	});
	return listBots(agentDir);
}

/**
 * Point the bot at a new current conversation part, archiving the outgoing
 * one. Its own route for the same reason as the flags: `bot.upsert` replaces
 * the whole identity, so a rename must never silently reset which session is
 * current (or resurrect an archived part as current).
 *
 * `archivedSessionId` is appended to `parts` once (oldest first); `null`
 * records a first-ever session without archiving anything. The new current
 * is dropped from `parts` if a retry ever listed it — parts are history,
 * the current pointer is not.
 */
export function setBotCurrentPart(
	id: string,
	archivedSessionId: string | null,
	newCurrentSessionId: string,
	agentDir: string = getAgentDir(),
): BotIdentity {
	const target = readBot(id, agentDir);
	if (!target) throw new Error(`unknown bot "${id}"`);
	if (!newCurrentSessionId.trim()) throw new Error(`bot ${id} needs a current session id`);
	const parts = [...(target.parts ?? [])].filter(p => p !== newCurrentSessionId);
	if (archivedSessionId && archivedSessionId !== newCurrentSessionId && !parts.includes(archivedSessionId)) {
		parts.push(archivedSessionId);
	}
	const next: BotIdentity = { ...target, currentSessionId: newCurrentSessionId };
	if (parts.length > 0) next.parts = parts;
	else delete next.parts;
	writeBot(next, agentDir);
	const stored = readBot(id, agentDir);
	if (!stored) throw new Error(`bot ${id} vanished while switching parts`);
	return stored;
}

/** Thinking-level suffixes the daemon's model-pattern grammar accepts after
 *  the last colon (mirrors the client picker's BOT_THINKING_SUFFIXES). */
const BOT_MODEL_LEVEL_SUFFIXES = ["off", "auto", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/**
 * Whether a stored bot model (`provider/id[:level]`) is still served by the
 * current catalog. The bundled catalog is the synchronous authority the
 * store can consult; a provider the bundle does not know (a custom gateway)
 * cannot be judged here and the model is left untouched. A known provider
 * whose id has vanished from both the bundle and the models.dev gap table
 * reads as not served.
 */
function botModelStillServed(model: string | undefined): boolean {
	if (!model) return true;
	const colon = model.lastIndexOf(":");
	const bare =
		colon > 0 && (BOT_MODEL_LEVEL_SUFFIXES as readonly string[]).includes(model.slice(colon + 1))
			? model.slice(0, colon)
			: model;
	const slash = bare.indexOf("/");
	if (slash <= 0) return true;
	const provider = bare.slice(0, slash);
	const id = bare.slice(slash + 1);
	if (!(getBundledProviders() as readonly string[]).includes(provider)) return true;
	if (getBundledModels(provider as GeneratedProvider).some(entry => entry.id === id)) return true;
	return getBundledModelsDevCapabilities().has(id);
}

/**
 * 复制一个 bot：身份字段与三份人格说明照抄，换一个 id。
 *
 * 不复制的是**记忆与工作目录**：记忆是这次对话的产物，副本应当从干净状态
 * 开始（参考实现的说法是 “fresh memory”）；工作目录若指向用户自己的项目，
 * 两个 bot 同时改同一个目录正是要避免的事，所以副本回到自己的默认目录。
 *
 * 私密 bot 拒绝复制（参考实现同一口径）：隐私是这个身份的立场，复制成一个
 * 公开副本等于未经同意把它介绍给了所有人。preset：源 bot 显式 pin 了 preset
 * 时默认原样带走（多源解析面是 daemon 的事，见 presets-service）；调用方
 * 注入 {@link DuplicateBotOptions.presetUsable} 谓词时按它硬检——不可用即抛
 * 可见错误、副本不落盘（dsbot `checkedPreset` 口径）。preset 缺席保持不用。
 *
 * 三份人格在同一个调用里写完，因为「有身份、没人格」的中间态一旦被别的窗口
 * 读到，就是一个刚建好就失忆的 bot。
 */
/** Optional hard-checks for {@link duplicateBot}, injected by the service
 *  layer (the store stays a pure file layer and never imports daemon
 *  enumeration). */
interface DuplicateBotOptions {
	/** Whether the source's pinned preset is in the authoritative usable
	 *  set. Absent = no check (current default). */
	presetUsable?: (presetId: string) => boolean;
}

export function duplicateBot(
	sourceId: string,
	newId: string,
	newName: string,
	agentDir: string = getAgentDir(),
	options: DuplicateBotOptions = {},
): BotIdentity & { photoDropped?: boolean } {
	const source = readBot(sourceId, agentDir);
	if (!source) throw new Error(`unknown bot "${sourceId}"`);
	if (source.private === true) throw new Error(`bot ${sourceId} is private and cannot be copied`);
	// Preset hard-check (dsbot checkedPreset parity): an explicit pin that
	// does not resolve must refuse HERE, visibly — never silently mint a
	// copy that runs on a different preset than the source. Checked before
	// any write, so a refusal leaves no half-minted bot behind.
	const pinnedPreset = source.preset?.trim();
	if (pinnedPreset && options.presetUsable && !options.presetUsable(pinnedPreset)) {
		throw new Error(
			`bot ${sourceId} is pinned to preset "${pinnedPreset}", which is not available; refusing to copy`,
		);
	}
	if (!isValidBotId(newId)) throw new Error(invalidBotIdMessage(newId));
	if (readBot(newId, agentDir)) throw new Error(`bot "${newId}" already exists`);
	const copy: BotIdentity = {
		...(source as BotIdentity),
		id: newId,
		name: newName,
		// Identity flags belong to the original: a copy is not the main bot, not
		// pinned, and not hidden — it just appeared, so it must be findable.
		pinned: undefined,
		pinOrder: undefined,
		main: undefined,
		hidden: undefined,
		private: undefined,
		// A copied workspace path would put two bots in one folder.
		workspace: undefined,
		extraWorkspaces: undefined,
		// Conversation pointers belong to the original's history: a copy
		// starts its own first part, never pointing at the source's sessions.
		currentSessionId: undefined,
		parts: undefined,
		// A model the current catalog no longer serves falls back to "no model
		// pinned" (the session resolves its default at start), effort suffix
		// dropped with it; a served model keeps its effort exactly as stored.
		model: botModelStillServed(source.model) ? source.model : undefined,
	};
	// An image background names an asset in the source's own directory: carry
	// the file to the copy, or degrade to none rather than name a missing file.
	if (copy.background?.kind === "image") {
		const asset = readBotBackgroundImage(sourceId, agentDir);
		try {
			if (asset && asset.assetId === copy.background.value) {
				writeBotBackgroundImage(newId, asset.bytes, asset.mime, agentDir);
			} else {
				copy.background = { kind: "none" };
			}
		} catch {
			copy.background = { kind: "none" };
		}
	}
	writeBot(copy, agentDir);
	const persona = readBotPersona(sourceId, agentDir);
	for (const part of ["identity", "soul", "user"] as const) {
		const text = persona[part];
		if (text) writeBotPersonaPart(newId, part, text, agentDir);
	}
	// The photo asset travels with the copy when it can. A failed copy must
	// not leave the `photo` token pointing at a missing file: drop the token
	// (the face falls back to the id-seeded preset) and say so on the result.
	const wantsPhoto = copy.avatar?.trim().split(":")[0] === "photo";
	let photoDropped = false;
	try {
		const photo = readBotAvatarPhoto(sourceId, agentDir);
		if (photo) writeBotAvatarPhoto(newId, photo.bytes, photo.mime, agentDir);
		else if (wantsPhoto) photoDropped = true;
	} catch {
		photoDropped = true;
	}
	if (photoDropped) {
		const stored = readBot(newId, agentDir);
		if (stored) writeBot({ ...stored, avatar: undefined }, agentDir);
	}
	const stored = readBot(newId, agentDir) ?? copy;
	return photoDropped ? { ...stored, photoDropped: true } : stored;
}

/** 读三份人格 markdown；每份独立，缺哪份哪份是空串。 */
export function readBotPersona(
	id: string,
	agentDir: string = getAgentDir(),
): { identity: string; soul: string; user: string } {
	const dir = botDir(id, agentDir);
	return {
		identity: readTextFile(join(dir, IDENTITY_FILE)),
		soul: readTextFile(join(dir, SOUL_FILE)),
		user: readTextFile(join(dir, USER_FILE)),
	};
}

/** 写一份人格 markdown。
 *
 *  三份文件是用户的地盘，所以写入是**逐份**的：改 `SOUL.md` 不会碰到
 *  `IDENTITY.md`。空串写出一个空文件而不是删除它——"这份是空的"和"这份
 *  不存在"读起来一样，删了反而让 `ls` 少一个提示。 */
export function writeBotPersonaPart(
	id: string,
	part: "identity" | "soul" | "user",
	text: string,
	agentDir: string = getAgentDir(),
): void {
	const dir = botDir(id, agentDir);
	mkdirSync(dir, { recursive: true });
	const file = part === "identity" ? IDENTITY_FILE : part === "soul" ? SOUL_FILE : USER_FILE;
	writeFileSync(join(dir, file), text, "utf8");
}

/**
 * A bot's uploaded photo face: one image file beside the identity
 * (`avatar.<ext>`), referenced by the `photo` avatar token. The bytes never
 * enter `bot.json` — list polls read identities constantly, and a tenth of a
 * megabyte of base64 in every poll is waste; surfaces fetch the image on
 * demand (`bot.avatarRead`) only for bots actually wearing it.
 */
export const BOT_AVATAR_PHOTO_MIMES = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
	"image/gif": "gif",
} as const;
export type BotAvatarPhotoMime = keyof typeof BOT_AVATAR_PHOTO_MIMES;

/** Decoded-size ceiling for an uploaded face (the picker downscales nothing;
 *  this bounds what a hand-picked file can make every surface carry). */
export const BOT_AVATAR_PHOTO_MAX_BYTES = 256 * 1024;

const PHOTO_EXT_TO_MIME: Readonly<Record<string, BotAvatarPhotoMime>> = {
	png: "image/png",
	jpg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
};

function botAvatarPhotoPath(id: string, mime: BotAvatarPhotoMime, agentDir: string = getAgentDir()): string {
	return join(botDir(id, agentDir), `avatar.${BOT_AVATAR_PHOTO_MIMES[mime]}`);
}

export function botHasAvatarPhoto(id: string, agentDir: string = getAgentDir()): boolean {
	try {
		return Object.keys(PHOTO_EXT_TO_MIME).some(ext => existsSync(join(botDir(id, agentDir), `avatar.${ext}`)));
	} catch {
		return false;
	}
}

const PHOTO_DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;

/**
 * Parse a photo data URL under the face ceilings (mime set + decoded size).
 * Shared by the data-URL writers and the avatar library so every landing
 * surface enforces the same budget (the picker downscales to it first).
 */
export function parseBotAvatarPhotoDataUrl(
	dataUrl: string,
): { ok: true; bytes: Buffer; mime: BotAvatarPhotoMime } | { ok: false; error: string } {
	const match = PHOTO_DATA_URL_RE.exec(dataUrl.trim());
	if (!match) return { ok: false, error: "photo data URL must be a png, jpeg, webp or gif image" };
	const mime = match[1] as BotAvatarPhotoMime;
	if (!(mime in BOT_AVATAR_PHOTO_MIMES)) return { ok: false, error: "unsupported photo image type" };
	const bytes = Buffer.from(match[2] ?? "", "base64");
	if (bytes.length === 0) return { ok: false, error: "photo image is empty" };
	if (bytes.length > BOT_AVATAR_PHOTO_MAX_BYTES) {
		return { ok: false, error: `photo image is too large (max ${BOT_AVATAR_PHOTO_MAX_BYTES / 1024} KiB)` };
	}
	return { ok: true, bytes, mime };
}

/**
 * Store a model-supplied photo from a data URL (the `manage_bot_profile` /
 * `update_bot` avatar field): same mime set and decoded-size ceiling as
 * the picker's `bot.avatarWrite`, so a tool-supplied face can never become
 * a payload the picker path would have refused.
 */
export function writeBotAvatarPhotoFromDataUrl(
	id: string,
	dataUrl: string,
	agentDir: string = getAgentDir(),
): { ok: true; mime: BotAvatarPhotoMime } | { ok: false; error: string } {
	const parsed = parseBotAvatarPhotoDataUrl(dataUrl);
	if (!parsed.ok) return parsed;
	writeBotAvatarPhoto(id, parsed.bytes, parsed.mime, agentDir);
	return { ok: true, mime: parsed.mime };
}

/**
 * Store a model-supplied photo from an image file inside the bot's own
 * workspace (`allowedRoot`): the reference shape where a bot sets its face
 * from a picture already on disk (generated, attached, or saved by the
 * user into the workspace). Containment is by real path, so a symlink out
 * of the workspace does not pass; relative paths start at the root.
 */
export function writeBotAvatarPhotoFromFile(
	id: string,
	filePath: string,
	allowedRoot: string,
	agentDir: string = getAgentDir(),
): { ok: true; mime: BotAvatarPhotoMime } | { ok: false; error: string } {
	const ext = extname(filePath).slice(1).toLowerCase();
	const mime = PHOTO_EXT_TO_MIME[ext];
	if (!mime) return { ok: false, error: "photo file must be a png, jpeg, webp or gif image" };
	let realFile: string;
	let realRoot: string;
	try {
		realFile = realpathSync(isAbsolute(filePath) ? filePath : resolve(allowedRoot, filePath));
		realRoot = realpathSync(allowedRoot);
	} catch {
		return { ok: false, error: `photo file not found: ${filePath}` };
	}
	if (!pathIsWithin(realRoot, realFile)) {
		return { ok: false, error: "photo file must be inside this bot's workspace" };
	}
	let bytes: Buffer;
	try {
		if (statSync(realFile).size > BOT_AVATAR_PHOTO_MAX_BYTES) {
			return { ok: false, error: `photo image is too large (max ${BOT_AVATAR_PHOTO_MAX_BYTES / 1024} KiB)` };
		}
		bytes = readFileSync(realFile);
	} catch {
		return { ok: false, error: `photo file could not be read: ${filePath}` };
	}
	if (bytes.length === 0) return { ok: false, error: "photo image is empty" };
	writeBotAvatarPhoto(id, bytes, mime, agentDir);
	return { ok: true, mime };
}

const BOT_AVATAR_TARGET_PX = 256;
const BOT_AVATAR_PASSTHROUGH_MAX_PX = 512;
const BOT_AVATAR_RAW_FILE_MAX_BYTES = 20 * 1024 * 1024;
const BOT_AVATAR_RAW_SVG_MAX_BYTES = 2 * 1024 * 1024;
const SVG_DATA_URL_RE = /^data:image\/svg\+xml(?:;charset=[^;,]+)?(;base64)?,([\s\S]+)$/i;
const RASTER_DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;
const AVATAR_FILE_EXT_RE = /\.(png|jpe?g|webp|gif|svg)$/i;
const RAW_SVG_START_RE = /^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i;

/** Whether `value` is a data URL or inline `<svg>` markup intended as a photo avatar. */
export function isAvatarInlinePhotoInput(value: string): boolean {
	const trimmed = value.trim();
	return trimmed.startsWith("data:") || RAW_SVG_START_RE.test(trimmed);
}

/** Whether `value` looks like a local image or SVG file path (not a URL or bare token). */
export function isAvatarPhotoFilePath(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed || trimmed.startsWith("data:")) return false;
	return AVATAR_FILE_EXT_RE.test(trimmed);
}

type SharpFactory = (
	input: Buffer | Uint8Array,
	options?: { density?: number; animated?: boolean },
) => {
	rotate(): ReturnType<SharpFactory>;
	resize(
		width: number,
		height: number,
		options?: {
			fit?: "cover" | "contain" | "inside" | "fill";
			position?: string;
			background?: { r: number; g: number; b: number; alpha: number };
		},
	): ReturnType<SharpFactory>;
	png(options?: { compressionLevel?: number; palette?: boolean }): { toBuffer(): Promise<Buffer> };
	webp(options?: { quality?: number }): { toBuffer(): Promise<Buffer> };
	jpeg(options?: { quality?: number }): { toBuffer(): Promise<Buffer> };
};

let sharpLoader: Promise<SharpFactory | null> | null = null;
async function loadSharp(): Promise<SharpFactory | null> {
	if (!sharpLoader) {
		const moduleName: string = "sharp";
		sharpLoader = (import(moduleName) as Promise<unknown>)
			.then(mod => ((mod as { default?: unknown }).default ?? mod) as SharpFactory)
			.catch(() => null);
	}
	return sharpLoader;
}

function sanitizeSvgForRaster(svgText: string): { ok: true; svg: string } | { ok: false; error: string } {
	const trimmed = svgText.trim();
	if (!trimmed) return { ok: false, error: "SVG avatar is empty" };
	if (Buffer.byteLength(trimmed, "utf8") > BOT_AVATAR_RAW_SVG_MAX_BYTES) {
		return { ok: false, error: `SVG avatar is too large (max ${BOT_AVATAR_RAW_SVG_MAX_BYTES / (1024 * 1024)} MiB)` };
	}
	if (!RAW_SVG_START_RE.test(trimmed)) {
		return { ok: false, error: "SVG avatar must start with an <svg> element" };
	}
	if (/<script[\s>]/i.test(trimmed)) {
		return { ok: false, error: "SVG avatar must not contain <script> elements" };
	}
	if (/\b(?:xlink:)?href\s*=\s*["']\s*https?:\/\//i.test(trimmed) || /url\(\s*["']?\s*https?:\/\//i.test(trimmed)) {
		return { ok: false, error: "SVG avatar must be self-contained and must not reference remote http(s) URLs" };
	}
	return { ok: true, svg: trimmed };
}

async function rasterizeSvgToAvatar(
	svgText: string,
): Promise<{ ok: true; bytes: Buffer; mime: BotAvatarPhotoMime } | { ok: false; error: string }> {
	const checked = sanitizeSvgForRaster(svgText);
	if (!checked.ok) return checked;
	const sharp = await loadSharp();
	if (!sharp) {
		return { ok: false, error: "SVG avatar rasterization is unavailable in this build; pass a PNG/JPEG/WebP image" };
	}
	try {
		const svgBuf = Buffer.from(checked.svg, "utf8");
		const png = await sharp(svgBuf, { density: 144 })
			.resize(BOT_AVATAR_TARGET_PX, BOT_AVATAR_TARGET_PX, {
				fit: "contain",
				background: { r: 0, g: 0, b: 0, alpha: 0 },
			})
			.png({ compressionLevel: 9 })
			.toBuffer();
		if (png.length > 0 && png.length <= BOT_AVATAR_PHOTO_MAX_BYTES) {
			return { ok: true, bytes: png, mime: "image/png" };
		}
		for (const quality of [86, 72, 56]) {
			const webp = await sharp(svgBuf, { density: 144 })
				.resize(BOT_AVATAR_TARGET_PX, BOT_AVATAR_TARGET_PX, {
					fit: "contain",
					background: { r: 0, g: 0, b: 0, alpha: 0 },
				})
				.webp({ quality })
				.toBuffer();
			if (webp.length > 0 && webp.length <= BOT_AVATAR_PHOTO_MAX_BYTES) {
				return { ok: true, bytes: webp, mime: "image/webp" };
			}
		}
		return { ok: false, error: `rasterized SVG avatar exceeded ${BOT_AVATAR_PHOTO_MAX_BYTES / 1024} KiB` };
	} catch (error) {
		return {
			ok: false,
			error: `SVG avatar could not be rasterized: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
}

async function normalizeRasterAvatar(
	bytes: Buffer,
	mime: BotAvatarPhotoMime,
): Promise<{ ok: true; bytes: Buffer; mime: BotAvatarPhotoMime } | { ok: false; error: string }> {
	if (bytes.length === 0) return { ok: false, error: "photo image is empty" };
	// Fast path: already within byte ceiling and reasonable pixel bounds
	// (preserves animated GIFs and small crisp PNGs without re-encoding).
	if (bytes.length <= BOT_AVATAR_PHOTO_MAX_BYTES) {
		try {
			const meta = await new Bun.Image(bytes).metadata();
			if (meta.width <= BOT_AVATAR_PASSTHROUGH_MAX_PX && meta.height <= BOT_AVATAR_PASSTHROUGH_MAX_PX) {
				return { ok: true, bytes, mime };
			}
		} catch {
			// Fall through to resize/re-encode or keep small valid bytes if decoder rejects exotic header.
			return { ok: true, bytes, mime };
		}
	}

	const sharp = await loadSharp();
	if (sharp) {
		try {
			const webp86 = await sharp(bytes)
				.rotate()
				.resize(BOT_AVATAR_TARGET_PX, BOT_AVATAR_TARGET_PX, { fit: "cover", position: "centre" })
				.webp({ quality: 86 })
				.toBuffer();
			if (webp86.length > 0 && webp86.length <= BOT_AVATAR_PHOTO_MAX_BYTES) {
				// Prefer PNG when the source was PNG/GIF and stays comfortably small & lossless.
				if (mime === "image/png") {
					const png = await sharp(bytes)
						.rotate()
						.resize(BOT_AVATAR_TARGET_PX, BOT_AVATAR_TARGET_PX, { fit: "cover", position: "centre" })
						.png({ compressionLevel: 9 })
						.toBuffer();
					if (png.length > 0 && png.length <= BOT_AVATAR_PHOTO_MAX_BYTES && png.length <= webp86.length * 1.5) {
						return { ok: true, bytes: png, mime: "image/png" };
					}
				}
				return { ok: true, bytes: webp86, mime: "image/webp" };
			}
			for (const quality of [72, 56, 42]) {
				const webp = await sharp(bytes)
					.rotate()
					.resize(BOT_AVATAR_TARGET_PX, BOT_AVATAR_TARGET_PX, { fit: "cover", position: "centre" })
					.webp({ quality })
					.toBuffer();
				if (webp.length > 0 && webp.length <= BOT_AVATAR_PHOTO_MAX_BYTES) {
					return { ok: true, bytes: webp, mime: "image/webp" };
				}
			}
		} catch {
			// Fall through to Bun.Image below.
		}
	}

	// Fallback when sharp is absent or fails on a specific input: Bun.Image native pipeline.
	try {
		for (const quality of [86, 72, 56]) {
			const encoded = await new Bun.Image(bytes)
				.resize(BOT_AVATAR_TARGET_PX, BOT_AVATAR_TARGET_PX, { fit: "inside" })
				.webp({ quality })
				.bytes();
			if (encoded.length > 0 && encoded.length <= BOT_AVATAR_PHOTO_MAX_BYTES) {
				return { ok: true, bytes: Buffer.from(encoded), mime: "image/webp" };
			}
		}
		const jpeg = await new Bun.Image(bytes)
			.resize(BOT_AVATAR_TARGET_PX, BOT_AVATAR_TARGET_PX, { fit: "inside" })
			.jpeg({ quality: 72 })
			.bytes();
		if (jpeg.length > 0 && jpeg.length <= BOT_AVATAR_PHOTO_MAX_BYTES) {
			return { ok: true, bytes: Buffer.from(jpeg), mime: "image/jpeg" };
		}
	} catch (error) {
		return {
			ok: false,
			error: `photo image could not be resized: ${error instanceof Error ? error.message : String(error)}`,
		};
	}

	return { ok: false, error: `photo image is too large (max ${BOT_AVATAR_PHOTO_MAX_BYTES / 1024} KiB after resize)` };
}

/**
 * Validate and normalize an inline avatar input (raster data URL, SVG data URL,
 * or raw `<svg>...</svg>` markup) into a ≤256 KiB raster image ready to store.
 */
export async function normalizeBotAvatarPhotoFromInput(
	input: string,
): Promise<{ ok: true; bytes: Buffer; mime: BotAvatarPhotoMime } | { ok: false; error: string }> {
	const trimmed = input.trim();
	if (RAW_SVG_START_RE.test(trimmed)) {
		return rasterizeSvgToAvatar(trimmed);
	}
	const svgMatch = SVG_DATA_URL_RE.exec(trimmed);
	if (svgMatch) {
		const isBase64 = Boolean(svgMatch[1]);
		const payload = svgMatch[2] ?? "";
		let svgText: string;
		try {
			svgText = isBase64 ? Buffer.from(payload, "base64").toString("utf8") : decodeURIComponent(payload);
		} catch {
			return { ok: false, error: "SVG data URL could not be decoded" };
		}
		return rasterizeSvgToAvatar(svgText);
	}
	const rasterMatch = RASTER_DATA_URL_RE.exec(trimmed);
	if (!rasterMatch) {
		return { ok: false, error: "photo data URL must be a png, jpeg, webp, gif, or svg image" };
	}
	const mime = rasterMatch[1].toLowerCase() as BotAvatarPhotoMime;
	if (!(mime in BOT_AVATAR_PHOTO_MIMES)) return { ok: false, error: "unsupported photo image type" };
	const bytes = Buffer.from(rasterMatch[2] ?? "", "base64");
	if (bytes.length === 0) return { ok: false, error: "photo image is empty" };
	if (bytes.length > BOT_AVATAR_RAW_FILE_MAX_BYTES) {
		return {
			ok: false,
			error: `photo image is too large (max ${BOT_AVATAR_RAW_FILE_MAX_BYTES / (1024 * 1024)} MiB)`,
		};
	}
	return normalizeRasterAvatar(bytes, mime);
}

/**
 * Validate and normalize a local image/SVG file into a ≤256 KiB raster avatar.
 *
 * Relative paths resolve against `options.baseDir` (typically the calling bot's
 * workspace). Absolute local paths are allowed (e.g. user attachments, desktop
 * folders, generated images) EXCEPT MusePi's internal agent data directory and
 * other private bots' workspaces.
 */
export async function normalizeBotAvatarPhotoFromFile(
	filePath: string,
	options: {
		baseDir: string;
		agentDir?: string;
		callerBotId?: string;
		targetBotId?: string;
	},
): Promise<{ ok: true; bytes: Buffer; mime: BotAvatarPhotoMime } | { ok: false; error: string }> {
	const value = filePath.trim();
	if (/^https?:\/\//i.test(value)) {
		return {
			ok: false,
			error: "remote http(s) URLs are not downloaded directly; save the image locally first or pass a data URL",
		};
	}
	if (/^[\\/]{2}/.test(value)) {
		return { ok: false, error: "network UNC paths are not read as avatar photos; copy the image locally first" };
	}
	const ext = extname(value).slice(1).toLowerCase();
	const isSvg = ext === "svg";
	const mime = PHOTO_EXT_TO_MIME[ext];
	if (!isSvg && !mime) {
		return { ok: false, error: "photo file must be a png, jpeg, webp, gif, or svg image" };
	}
	const dir = options.agentDir ?? getAgentDir();
	let realFile: string;
	try {
		realFile = realpathSync(isAbsolute(value) ? value : resolve(options.baseDir, value));
	} catch {
		return { ok: false, error: `photo file not found: ${filePath}` };
	}
	let info: ReturnType<typeof statSync>;
	try {
		info = statSync(realFile);
	} catch {
		return { ok: false, error: `photo file could not be read: ${filePath}` };
	}
	if (!info.isFile()) {
		return { ok: false, error: `photo path is not a file: ${filePath}` };
	}
	// Block MusePi internal data directories (bot identities, secrets, sessions, etc.).
	if (botAgentDataPath(realFile, dir)) {
		return { ok: false, error: "photo file cannot be read from MusePi internal data directory" };
	}
	// Block reading from another private bot's workspace.
	const allowedIds = new Set([options.callerBotId, options.targetBotId].filter((v): v is string => Boolean(v)));
	for (const other of listBots(dir)) {
		if (other.private !== true || allowedIds.has(other.id)) continue;
		const otherWs = resolveBotWorkspace(other, dir);
		if ("error" in otherWs) continue;
		try {
			const realOtherWs = realpathSync(otherWs.path);
			if (pathIsWithin(realOtherWs, realFile)) {
				return {
					ok: false,
					error: `"${other.name}" is a private bot and its files cannot be used as another bot's avatar`,
				};
			}
		} catch {
			// Uncreated private workspace cannot contain realFile.
		}
	}
	const sizeCap = isSvg ? BOT_AVATAR_RAW_SVG_MAX_BYTES : BOT_AVATAR_RAW_FILE_MAX_BYTES;
	if (info.size > sizeCap) {
		return { ok: false, error: `photo file is too large (max ${sizeCap / (1024 * 1024)} MiB)` };
	}
	let raw: Buffer;
	try {
		raw = readFileSync(realFile);
	} catch {
		return { ok: false, error: `photo file could not be read: ${filePath}` };
	}
	if (raw.length === 0) return { ok: false, error: "photo image is empty" };
	if (isSvg) {
		return rasterizeSvgToAvatar(raw.toString("utf8"));
	}
	return normalizeRasterAvatar(raw, mime!);
}

export async function normalizeAndWriteBotAvatarPhotoFromInput(
	id: string,
	input: string,
	agentDir: string = getAgentDir(),
): Promise<{ ok: true; mime: BotAvatarPhotoMime } | { ok: false; error: string }> {
	const normalized = await normalizeBotAvatarPhotoFromInput(input);
	if (!normalized.ok) return normalized;
	writeBotAvatarPhoto(id, normalized.bytes, normalized.mime, agentDir);
	return { ok: true, mime: normalized.mime };
}

export async function normalizeAndWriteBotAvatarPhotoFromFile(
	id: string,
	filePath: string,
	options: {
		baseDir: string;
		agentDir?: string;
		callerBotId?: string;
	},
): Promise<{ ok: true; mime: BotAvatarPhotoMime } | { ok: false; error: string }> {
	const agentDir = options.agentDir ?? getAgentDir();
	const normalized = await normalizeBotAvatarPhotoFromFile(filePath, {
		baseDir: options.baseDir,
		agentDir,
		callerBotId: options.callerBotId,
		targetBotId: id,
	});
	if (!normalized.ok) return normalized;
	writeBotAvatarPhoto(id, normalized.bytes, normalized.mime, agentDir);
	return { ok: true, mime: normalized.mime };
}

/** Write the photo, replacing any previous one (old extension removed). */
export function writeBotAvatarPhoto(
	id: string,
	bytes: Uint8Array,
	mime: BotAvatarPhotoMime,
	agentDir: string = getAgentDir(),
): void {
	const dir = botDir(id, agentDir);
	mkdirSync(dir, { recursive: true });
	for (const ext of Object.keys(PHOTO_EXT_TO_MIME)) {
		if (ext !== BOT_AVATAR_PHOTO_MIMES[mime]) removeSyncWithRetries(join(dir, `avatar.${ext}`));
	}
	writeFileSync(botAvatarPhotoPath(id, mime, agentDir), bytes);
}

export function readBotAvatarPhoto(
	id: string,
	agentDir: string = getAgentDir(),
): { bytes: Buffer; mime: BotAvatarPhotoMime } | null {
	assertBotId(id);
	const dir = botDir(id, agentDir);
	for (const [ext, mime] of Object.entries(PHOTO_EXT_TO_MIME)) {
		const path = join(dir, `avatar.${ext}`);
		if (!existsSync(path)) continue;
		try {
			return { bytes: readFileSync(path), mime };
		} catch {
			return null;
		}
	}
	return null;
}

/**
 * The per-bot avatar library (#W245): uploaded/generated faces kept beside
 * the single `avatar.<ext>` slot under `avatar-library/`, so picking from
 * the library never has to re-upload. Entries carry no sidecar metadata —
 * name, size and mtime all derive from the file itself, and the generated
 * filename (`photo-<base36 ts>-<random>.<ext>`) is the entry id. The slot
 * file stays the only thing the `photo` token reads; library picks copy
 * INTO the slot (`writeBotAvatarPhoto`), so deleting a library entry can
 * never strand the identity. Bot copy does not carry the library over
 * (same downgrade family as the photo slot: `duplicateBot` territory).
 */
const BOT_AVATAR_LIBRARY_DIR = "avatar-library";
export const BOT_AVATAR_LIBRARY_NAME_RE = /^photo-[a-z0-9]+-[a-f0-9]{8}\.(png|jpg|webp|gif)$/;

export interface BotAvatarLibraryEntry {
	name: string;
	mime: BotAvatarPhotoMime;
	bytes: number;
	modifiedAt: number;
}

function botAvatarLibraryDir(id: string, agentDir: string = getAgentDir()): string {
	return join(botDir(id, agentDir), BOT_AVATAR_LIBRARY_DIR);
}

function libraryEntryFor(dir: string, name: string): BotAvatarLibraryEntry | null {
	const ext = extname(name).slice(1).toLowerCase();
	const mime = PHOTO_EXT_TO_MIME[ext];
	if (!mime) return null;
	try {
		const stat = statSync(join(dir, name));
		if (!stat.isFile()) return null;
		return { name, mime, bytes: stat.size, modifiedAt: stat.mtimeMs };
	} catch {
		return null;
	}
}

/** Add one photo to the library. Bytes are pre-validated by the caller. */
export function addBotAvatarLibraryPhoto(
	id: string,
	bytes: Uint8Array,
	mime: BotAvatarPhotoMime,
	agentDir: string = getAgentDir(),
): BotAvatarLibraryEntry {
	const dir = botAvatarLibraryDir(id, agentDir);
	mkdirSync(dir, { recursive: true });
	const ext = BOT_AVATAR_PHOTO_MIMES[mime];
	let name = "";
	for (let attempt = 0; attempt < 8 && !name; attempt++) {
		const candidate = `photo-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}.${ext}`;
		if (!existsSync(join(dir, candidate))) name = candidate;
	}
	if (!name) throw new Error("bot avatar library: could not mint a unique filename");
	writeFileSync(join(dir, name), bytes);
	return libraryEntryFor(dir, name) ?? { name, mime, bytes: bytes.byteLength, modifiedAt: Date.now() };
}

/** One page of the library, newest first. `total` counts every entry. */
export function listBotAvatarLibrary(
	id: string,
	agentDir: string = getAgentDir(),
	offset = 0,
	limit = 24,
): { entries: BotAvatarLibraryEntry[]; total: number } {
	const dir = botAvatarLibraryDir(id, agentDir);
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return { entries: [], total: 0 };
	}
	const all = names
		.filter(name => BOT_AVATAR_LIBRARY_NAME_RE.test(name))
		.map(name => libraryEntryFor(dir, name))
		.filter((entry): entry is BotAvatarLibraryEntry => entry !== null)
		.sort((a, b) => b.modifiedAt - a.modifiedAt || (a.name < b.name ? 1 : -1));
	const start = Math.max(0, Math.floor(offset) || 0);
	const pageSize = Math.min(100, Math.max(1, Math.floor(limit) || 24));
	return { entries: all.slice(start, start + pageSize), total: all.length };
}

/** Read one library entry's bytes by its generated filename. */
export function readBotAvatarLibraryPhoto(
	id: string,
	name: string,
	agentDir: string = getAgentDir(),
): { bytes: Buffer; mime: BotAvatarPhotoMime } | null {
	if (!BOT_AVATAR_LIBRARY_NAME_RE.test(name)) return null;
	const dir = botAvatarLibraryDir(id, agentDir);
	const entry = libraryEntryFor(dir, name);
	if (!entry) return null;
	try {
		return { bytes: readFileSync(join(dir, name)), mime: entry.mime };
	} catch {
		return null;
	}
}

/** Remove one library entry. Returns whether one was there. */
export function deleteBotAvatarLibraryPhoto(id: string, name: string, agentDir: string = getAgentDir()): boolean {
	if (!BOT_AVATAR_LIBRARY_NAME_RE.test(name)) return false;
	const path = join(botAvatarLibraryDir(id, agentDir), name);
	if (!existsSync(path)) return false;
	removeSyncWithRetries(path);
	return true;
}

/** Remove the photo file if present. Returns whether one was there. */
export function deleteBotAvatarPhoto(id: string, agentDir: string = getAgentDir()): boolean {
	assertBotId(id);
	const dir = botDir(id, agentDir);
	let removed = false;
	for (const ext of Object.keys(PHOTO_EXT_TO_MIME)) {
		const path = join(dir, `avatar.${ext}`);
		if (existsSync(path)) {
			removeSyncWithRetries(path);
			removed = true;
		}
	}
	return removed;
}

/**
 * The chat-background image asset: `background.<ext>` beside the identity,
 * landed by the same surface as the avatar photo (same mime set and size
 * ceiling, {@link writeBotAvatarPhoto}) but a separate file — the face slot
 * must never be clobbered by a background pick. 产品自选、无参考实现。
 */
function botBackgroundImagePath(id: string, mime: BotAvatarPhotoMime, agentDir: string = getAgentDir()): string {
	return join(botDir(id, agentDir), `background.${BOT_AVATAR_PHOTO_MIMES[mime]}`);
}

/** Write the background image, replacing any previous one (old extension removed). Returns the asset id. */
export function writeBotBackgroundImage(
	id: string,
	bytes: Uint8Array,
	mime: BotAvatarPhotoMime,
	agentDir: string = getAgentDir(),
): string {
	const dir = botDir(id, agentDir);
	mkdirSync(dir, { recursive: true });
	for (const ext of Object.keys(PHOTO_EXT_TO_MIME)) {
		if (ext !== BOT_AVATAR_PHOTO_MIMES[mime]) removeSyncWithRetries(join(dir, `background.${ext}`));
	}
	writeFileSync(botBackgroundImagePath(id, mime, agentDir), bytes);
	return `background.${BOT_AVATAR_PHOTO_MIMES[mime]}`;
}

export function readBotBackgroundImage(
	id: string,
	agentDir: string = getAgentDir(),
): { bytes: Buffer; mime: BotAvatarPhotoMime; assetId: string } | null {
	assertBotId(id);
	const dir = botDir(id, agentDir);
	for (const [ext, mime] of Object.entries(PHOTO_EXT_TO_MIME)) {
		const path = join(dir, `background.${ext}`);
		if (!existsSync(path)) continue;
		try {
			return { bytes: readFileSync(path), mime, assetId: `background.${ext}` };
		} catch {
			return null;
		}
	}
	return null;
}

/** bot 工作目录的根：`MUSEPI_BOT_WORKSPACE` 优先（与 `MUSEPI_MODES_DIR` 同款覆盖），否则 `<agentDir>/workspace`。 */ /** bot 工作目录的根：`MUSEPI_BOT_WORKSPACE` 优先（与 `MUSEPI_MODES_DIR` 同款覆盖），否则 `<agentDir>/workspace`。 */
export function botWorkspaceRoot(agentDir: string = getAgentDir()): string {
	return process.env.MUSEPI_BOT_WORKSPACE?.trim() || join(agentDir, "workspace");
}

/** 一个 bot 的默认工作目录：`<botWorkspaceRoot>/<id>`。 */
export function botWorkspaceDir(id: string, agentDir?: string): string {
	return join(botWorkspaceRoot(agentDir), id);
}

/**
 * bot 的工作目录与身份目录分开。
 *
 * 身份目录里是 `bot.json` 与人格文件；会话若在那里跑，bot 就能改写自己的
 * 预设与工具权限。DS Bot 的 `guarded()` 拒绝把数据根当工作目录，KiroCrew 把
 * 每个成员放在 `<data home>/workspace-member-<slug>`——同一件事。
 *
 * 缺省落在 `<botWorkspaceRoot>/<id>`，这里只解析、不创建 —— 缺省目录由创建
 * 会话的一方建立。显式值必须是绝对路径，相对路径是配置错误而不是回退理由；
 * 显式目录必须已经存在，否则同样拒绝。落在 `getAgentDir()` 内却不在 bot 根
 * 下的，拒绝并报出那个路径。其余一律放行——包括用户自己的项目目录。
 *
 * 身份目录单独再拦一次：`MUSEPI_BOT_WORKSPACE` 指到 `bots/` 时，bot 根恰好
 * 包住身份目录，根例外会把它放行；id 校验也一样，`..` 之类的 id 能把缺省
 * 工作目录指回 agent 数据根。两处都在这里收口。
 */
export function resolveBotWorkspace(
	bot: Pick<BotIdentity, "id" | "workspace">,
	agentDir: string = getAgentDir(),
): { path: string } | { error: string } {
	if (!isValidBotId(bot.id)) return { error: invalidBotIdMessage(bot.id) };

	const explicit = bot.workspace?.trim();
	if (explicit && !isAbsolute(explicit)) return { error: `Give the full path of the folder, not ${explicit}` };
	if (explicit && !existsSync(explicit)) return { error: `The bot workspace ${explicit} does not exist` };
	const path = explicit || botWorkspaceDir(bot.id, agentDir);

	// 身份目录永远不许：bot 根被指到 `bots/` 时，下面的根例外会把它放行。
	const inAgentData = botAgentDataPath(path, agentDir);
	if (inAgentData) return { error: `${path} holds MusePi agent data, so a bot cannot work there` };
	return { path };
}

/** 这个目录是否是 bot 不能工作的 agent 数据目录。 */
function botAgentDataPath(path: string, agentDir: string): boolean {
	return (
		pathIsWithin(botsDir(agentDir), path) ||
		(pathIsWithin(agentDir, path) && !pathIsWithin(botWorkspaceRoot(agentDir), path))
	);
}

/**
 * 校验并规范化一个 bot 的附加工作目录列表。
 *
 * 与主目录同一套规矩：绝对路径、必须存在、拒绝 agent 数据目录；空白项
 * 忽略、重复项去重。空结果表示没有附加目录。
 */
export function resolveBotExtraWorkspaces(
	extra: readonly unknown[] | undefined,
	agentDir: string = getAgentDir(),
): { paths: string[] } | { error: string } {
	const paths: string[] = [];
	for (const raw of extra ?? []) {
		if (typeof raw !== "string") return { error: "Extra workspace paths must be strings" };
		const path = raw.trim();
		if (!path) continue;
		if (!isAbsolute(path)) return { error: `Give the full path of the folder, not ${path}` };
		if (!existsSync(path)) return { error: `The bot workspace ${path} does not exist` };
		if (botAgentDataPath(path, agentDir)) {
			return { error: `${path} holds MusePi agent data, so a bot cannot work there` };
		}
		if (!paths.includes(path)) paths.push(path);
	}
	return { paths };
}
