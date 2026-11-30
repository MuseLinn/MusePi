/**
 * bot 的身份目录：`<agentDir>/bots/<id>/`。
 *
 * `bot.json` 是机器字段的唯一来源；人格拆成三份 markdown（`IDENTITY.md` /
 * `SOUL.md` / `USER.md`），逐份读、缺文件当空串，这样改一份不会牵动另外两份。
 * 工作目录不在这里 —— 理由见 {@link resolveBotWorkspace}。
 *
 * 目录名就是身份：读写都以调用方给的 id 为准，`bot.json` 里的 id 只是副本。
 */
import { type Dirent, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { getAgentDir, isEisdir, isEnoent, isEnotdir, pathIsWithin, removeSyncWithRetries } from "@musepi/pi-utils";

/** bot 的机器字段。人格与工作目录不在这里，各有所属。 */
export interface BotIdentity {
	id: string;
	name: string;
	avatar?: string;
	color?: string;
	preset?: string;
	/** `provider/id:effort`；与预设同一套模型标识约定。 */
	model?: string;
	/** 绝对路径；缺席 = `<botWorkspaceRoot>/<id>`。 */
	workspace?: string;
	/** 面板把置顶的 bot 排在最前。缺席 = 未置顶。 */
	pinned?: boolean;
	/** 主 bot：面板默认进入的那一个，也自动排在置顶之上。全库至多一个。
	 *  缺席 = 不是主 bot。 */
	main?: boolean;
}

const BOT_FILE = "bot.json";
const IDENTITY_FILE = "IDENTITY.md";
const SOUL_FILE = "SOUL.md";
const USER_FILE = "USER.md";

/** 目录名允许的字符集；独立成常量是因为它同时是 id 校验与磁盘扫描的判据。 */
const BOT_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

/** 声明顺序即 `bot.json` 的字段顺序，读回时也只认这些键。导出供 RPC 面在同一份
 *  名单上校验形状——两份名单会让"能写进去"和"能读回来"分叉。 */
export const OPTIONAL_BOT_FIELDS = ["avatar", "color", "preset", "model", "workspace"] as const;

/** Boolean identity facts, kept apart from {@link OPTIONAL_BOT_FIELDS} because
 *  an upsert cannot tell `false` from "not sent" — these are written by their
 *  own route so a rename can never silently unpin a bot. */
export interface BotFlags {
	/** Offered first in the panel and pinned above the rest. */
	pinned?: boolean;
	/** The bot the lane opens by default, listed above the pinned ones.
	 *  At most one in the whole store; {@link writeMainBot} enforces that. */
	main?: boolean;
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

/** 只保留已知字段并丢掉 `undefined`，让盘上文件与接口一一对应。 */
function pickIdentity(identity: BotIdentity): BotIdentity {
	const picked: BotIdentity = { id: identity.id, name: identity.name };
	for (const key of OPTIONAL_BOT_FIELDS) {
		const value = identity[key];
		if (value !== undefined) picked[key] = value;
	}
	// Booleans are written as-is; only a real `true` is stored, so an old file
	// and an unpinned bot read the same.
	if (identity.pinned === true) picked.pinned = true;
	if (identity.main === true) picked.main = true;
	return picked;
}

/** 解析出来的对象转成身份；缺 id 或缺 name 的 JSON 不是 bot。 */
function toIdentity(value: Record<string, unknown>): BotIdentity | null {
	const { id, name } = value;
	if (typeof id !== "string" || typeof name !== "string") return null;
	const identity: BotIdentity = { id, name };
	for (const key of OPTIONAL_BOT_FIELDS) {
		const field = value[key];
		if (typeof field === "string") identity[key] = field;
	}
	if (value.pinned === true) identity.pinned = true;
	if (value.main === true) identity.main = true;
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

/** 写一个 bot 的机器字段。人格文件是用户的地盘，这里不碰。
 *
 *  这是**整份替换**：`pickIdentity` 只保留这次给到的字段，缺席的可选字段
 *  随之从 `bot.json` 消失。增量更新要在调用方先把现值读回来合并。 */
export function writeBot(identity: BotIdentity, agentDir: string = getAgentDir()): void {
	const dir = botDir(identity.id, agentDir);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, BOT_FILE), `${JSON.stringify(pickIdentity(identity), null, 2)}\n`, "utf8");
}

/** 删掉一个 bot 的身份目录（`bot.json` 与人格 markdown）。
 *
 *  只动身份目录：工作目录可能指向用户自己的项目（{@link resolveBotWorkspace}
 *  明确允许），删它会毁掉用户文件。`removeSyncWithRetries` 是仓库统一的
 *  Windows 删除助手——刚关掉的句柄在 Windows 上会让 `unlink` 撞到
 *  `EPERM`/`EBUSY`，裸 `rmSync` 会把"删掉了"报成失败。 */
export function deleteBot(id: string, agentDir: string = getAgentDir()): void {
	removeSyncWithRetries(botDir(id, agentDir));
}

/**
 * 把 `id` 设为主 bot，或清掉主 bot 标记。
 *
 * 主 bot 是**全库唯一**的事实：面板默认进入它，导流也从它出发。两次写入
 * 合并在这里而不是交给调用方，是因为「设 A 为主」必然要清掉 B 的标记，
 * 分两步做会让另一个窗口在一瞬间看到两个主 bot。
 *
 * 清标记（`main: false`）只动目标自己；设标记时其余每个带 `main` 的 bot
 * 都重写一次。整目录列举 + 逐份读写在十几个 bot 的量级上足够快，换来的是
 * 不需要维护一份"谁是主"的索引文件——索引会与 `bot.json` 分叉。
 */
export function setMainBot(id: string, main: boolean, agentDir: string = getAgentDir()): void {
	const target = readBot(id, agentDir);
	// Clearing an unknown bot is an answer, not an error: a panel can drop a
	// mark another window already removed. Only promoting needs a bot to exist.
	if (!target) {
		if (!main) return;
		throw new Error(`unknown bot "${id}"`);
	}
	if (!main) {
		if (target.main === true) writeBot({ ...target, main: false }, agentDir);
		return;
	}
	for (const bot of listBots(agentDir)) {
		if (bot.id === id) continue;
		if (bot.main === true) writeBot({ ...bot, main: false }, agentDir);
	}
	writeBot({ ...target, main: true }, agentDir);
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
	const inAgentData =
		pathIsWithin(botsDir(agentDir), path) ||
		(pathIsWithin(agentDir, path) && !pathIsWithin(botWorkspaceRoot(agentDir), path));
	if (inAgentData) return { error: `${path} holds MusePi agent data, so a bot cannot work there` };
	return { path };
}
