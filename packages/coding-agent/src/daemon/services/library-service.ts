/**
 * LibraryService — the unified resource library data plane.
 *
 * Seam:
 * - Input: `library.list` / `library.read` and the `library.app.*` mutation
 *   routes; dependencies supply the agent dir, bot list/workspaces, the
 *   existing `bot.skills` data source (approved skills + pending learnings),
 *   the existing memory `workspace` / `workspaceRead` data source, and the
 *   board store.
 * - Output: normalized {@link LibraryItem} rows with post-scope/post-query
 *   category counts, app mutation results, and read payloads for apps,
 *   artifacts and files (text previews, small `data:` previews, soft errors
 *   shaped like `artifact.read`).
 * - Lifecycle: stateless. Apps persist under `<agentDir>/library/apps` through
 *   `@musepi/library/store`; listings scan live on every call (no persistent
 *   index) and degrade per source when one scan or bot workspace fails.
 *
 * Identity notes:
 * - Every id is derived from resolved absolute paths so the same workspace
 *   reached through `cwd` or a bot workspace dedupes to one row (a bot owner
 *   wins over the plain workspace owner).
 * - Memory file ids carry the bot scope: `file:memory:<botId>::<rel>`. The
 *   contract's `file:<root>::<rel>` cannot name a bot's memory file because
 *   `file.root` is the shared marker `"memory"` and two bots commonly keep
 *   same-named files (`memory_summary.md`); encoding the owner keeps
 *   `library.read` from guessing which bot's memory it is allowed to open.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
	LIBRARY_APP_DOCUMENT_MAX_BYTES,
	LIBRARY_APP_NAME_MAX,
	LIBRARY_CATEGORIES,
	type LibraryApp,
	type LibraryAppMutationResult,
	type LibraryAppPinParams,
	type LibraryAppRef,
	type LibraryAppRenameParams,
	type LibraryAppSaveParams,
	type LibraryAppSaveResult,
	type LibraryAppSource,
	type LibraryAppUpdateParams,
	type LibraryArtifactRef,
	type LibraryCategory,
	type LibraryCounts,
	type LibraryFileRef,
	type LibraryItem,
	type LibraryListParams,
	type LibraryListResult,
	type LibraryOwner,
	type LibraryReadParams,
	type LibraryReadResult,
	type LibrarySkillRef,
	libraryCategoryOf,
} from "@musepi/library";
import {
	LIBRARY_FILE_IMAGE_MAX_BYTES,
	LIBRARY_FILE_MEDIA_MAX_BYTES,
	LIBRARY_FILE_TEXT_MAX_BYTES,
	libraryFileExt,
	libraryFileIsText,
	libraryFileMime,
	libraryLimitUtf8Bytes,
} from "@musepi/library/files";
import {
	appendAppRevision,
	createApp,
	findAppBySource,
	type LibraryRevisionSnapshot,
	listApps,
	readApp,
	readAppDocument,
	removeApp,
	renameApp,
	setAppPinnedRev,
} from "@musepi/library/store";
import { getAgentDir } from "@musepi/pi-utils";
import { type BoardRecord, boardsFile, readBoards } from "../../board/store";
import { readBotSkills } from "../../bots/learnings";
import { type BotIdentity, listBots, resolveBotWorkspace } from "../../bots/store";
import { validateArtifactManifestFile } from "../../presets/artifact-manifest";
import { readArtifactEntryText, scanWorkspaceArtifacts, type WorkspaceArtifact } from "../artifact-scan";
import type { DaemonService } from "./types";

/** The subset of `bot.skills` / `readBotSkills` the catalogue consumes. */
export interface LibraryBotSkills {
	approved: string[];
	pending: Array<{ name: string }>;
}

/** The subset of `memory.workspace` the catalogue consumes. */
export interface LibraryMemoryWorkspace {
	root?: string;
	slug?: string;
	workspaces?: string[];
	files?: Array<{ name: string; size?: number; mtimeMs?: number }>;
	supported?: boolean;
}

/** The subset of `memory.workspaceRead` the file reader consumes. */
export interface LibraryMemoryFileRead {
	name?: string;
	content: string;
	mtimeMs?: number;
}

export interface LibraryServiceDeps {
	agentDir?: () => string;
	/** Fallback cwd for memory workspace resolution when a bot is listed. */
	cwd?: () => string;
	listBots?: (agentDir: string) => BotIdentity[];
	botSkills?: (botId: string, agentDir: string) => LibraryBotSkills;
	memoryWorkspace?: (params: { botId: string; cwd?: string }) => Promise<LibraryMemoryWorkspace | null | undefined>;
	memoryRead?: (params: {
		botId: string;
		cwd?: string;
		name: string;
	}) => Promise<LibraryMemoryFileRead | null | undefined>;
	readBoards?: () => BoardRecord[];
}

const FILE_SCAN_MAX_DEPTH = 3;
const FILE_SCAN_MAX_FILES = 300;
const APP_DIR_NAME = "artifact.manifest.json";
const BOARD_TITLE_FALLBACK = "Untitled";

function isEnoent(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | null | undefined)?.code === "ENOENT";
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Whether `child` is `parent` itself or lies inside it (after resolution). */
function isWithin(parent: string, child: string): boolean {
	const relative = path.relative(parent, child);
	return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function safeMtime(filePath: string): number | undefined {
	try {
		return fs.statSync(filePath).mtimeMs;
	} catch {
		return undefined;
	}
}

function normalizeCwdInput(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? path.resolve(trimmed) : undefined;
}

function normalizeRelDirInput(value: string): string {
	const normalized = value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
	return normalized === "." ? "" : normalized;
}

/** Reject absolute/dot-dot paths inside an id before any filesystem join. */
function safeRelSegments(raw: string, label: string): string[] {
	const replaced = raw.replace(/\\/g, "/");
	if (replaced.includes("\0") || path.isAbsolute(raw) || path.win32.isAbsolute(replaced) || replaced.startsWith("/")) {
		throw new Error(`${label} must be a relative path`);
	}
	if (replaced === "") return [];
	const segments = replaced.split("/");
	if (segments.some(segment => segment === "" || segment === "." || segment === "..")) {
		throw new Error(`${label} escapes its root`);
	}
	return segments;
}

function botOwner(bot: Pick<BotIdentity, "id" | "name" | "color">): LibraryOwner {
	return {
		kind: "bot",
		id: bot.id,
		...(bot.name ? { name: bot.name } : {}),
		...(bot.color ? { color: bot.color } : {}),
	};
}

function workspaceOwner(root: string): LibraryOwner {
	const name = path.basename(root);
	return { kind: "workspace", path: root, ...(name ? { name } : {}) };
}

function ownerName(owner: LibraryOwner): string {
	if (owner.kind === "bot") return owner.name ?? owner.id;
	if (owner.kind === "workspace") return owner.name ?? owner.path;
	return "";
}

function truncateName(value: string): string {
	const trimmed = value.trim();
	const chars = Array.from(trimmed);
	return (
		(chars.length > LIBRARY_APP_NAME_MAX ? chars.slice(0, LIBRARY_APP_NAME_MAX).join("").trim() : trimmed) || "App"
	);
}

function isLibraryCategory(value: unknown): value is LibraryCategory {
	return typeof value === "string" && (LIBRARY_CATEGORIES as readonly string[]).includes(value);
}

export class LibraryService implements DaemonService {
	readonly key = "library";
	readonly routes = {
		"library.list": "list",
		"library.read": "read",
		"library.app.save": "appSave",
		"library.app.update": "appUpdate",
		"library.app.setPinnedRev": "appSetPinnedRev",
		"library.app.rename": "appRename",
		"library.app.remove": "appRemove",
	} as const;

	private readonly agentDir: () => string;
	private readonly fallbackCwd: () => string;
	private readonly listBotsFor: (agentDir: string) => BotIdentity[];
	private readonly botSkillsFor: (botId: string, agentDir: string) => LibraryBotSkills;
	private readonly readBoardsFor: () => BoardRecord[];

	constructor(private readonly deps: LibraryServiceDeps = {}) {
		this.agentDir = deps.agentDir ?? (() => getAgentDir());
		this.fallbackCwd = deps.cwd ?? (() => process.cwd());
		this.listBotsFor = deps.listBots ?? (agentDir => listBots(agentDir));
		this.botSkillsFor = deps.botSkills ?? ((botId, agentDir) => readBotSkills(botId, agentDir));
		this.readBoardsFor = deps.readBoards ?? (() => readBoards());
	}

	// ── shared lookups ────────────────────────────────────────────────────────

	#bots(): BotIdentity[] {
		try {
			return this.listBotsFor(this.agentDir());
		} catch {
			return [];
		}
	}

	#workspaceForBot(bot: BotIdentity, agentDir: string): string | null {
		try {
			const resolved = resolveBotWorkspace(bot, agentDir);
			return "path" in resolved ? path.resolve(resolved.path) : null;
		} catch {
			return null;
		}
	}

	#botOwner(botId: string, bots: readonly BotIdentity[]): LibraryOwner {
		const bot = bots.find(candidate => candidate.id === botId);
		return bot ? botOwner(bot) : { kind: "bot", id: botId };
	}

	#appOwner(app: LibraryApp, bots: readonly BotIdentity[]): LibraryOwner {
		if (app.ownerBotId !== undefined) return this.#botOwner(app.ownerBotId, bots);
		if (app.source !== undefined) return workspaceOwner(path.resolve(app.source.cwd));
		return { kind: "global" };
	}

	#appItem(app: LibraryApp, bots: readonly BotIdentity[]): LibraryItem {
		const pinnedRev = app.pinnedRev;
		const latest = app.revisions.at(-1);
		const artifact: LibraryArtifactRef | undefined =
			app.source !== undefined && latest !== undefined
				? {
						cwd: app.source.cwd,
						dir: app.source.dir,
						entry: app.source.entry,
						kind: latest.artifactKind,
						renderer: latest.renderer,
					}
				: undefined;
		const appRef: LibraryAppRef = {
			appId: app.id,
			rev: app.rev,
			...(pinnedRev !== undefined ? { pinnedRev } : {}),
			openRev: pinnedRev ?? app.rev,
			versionCount: app.revisions.length,
		};
		return {
			id: `app:${app.id}`,
			kind: "app",
			category: "app",
			title: app.name,
			...(app.description !== undefined ? { description: app.description } : {}),
			owner: this.#appOwner(app, bots),
			...(artifact !== undefined ? { artifact } : {}),
			app: appRef,
			createdAt: app.createdAt,
			updatedAt: app.updatedAt,
		};
	}

	#artifactItem(cwd: string, artifact: WorkspaceArtifact, owner: LibraryOwner): LibraryItem {
		const errors = artifact.errors;
		const ref: LibraryArtifactRef = {
			cwd,
			dir: artifact.dir,
			entry: artifact.entry,
			kind: artifact.kind,
			renderer: artifact.renderer,
			...(artifact.exports !== undefined ? { exports: artifact.exports } : {}),
			...(errors !== undefined && errors.length > 0 ? { errors } : {}),
		};
		const updatedAt = safeMtime(path.join(path.resolve(cwd, artifact.dir), APP_DIR_NAME));
		return {
			id: `artifact:${cwd}::${artifact.dir}`,
			kind: "artifact",
			category: "artifact",
			title: artifact.title,
			...(artifact.description !== undefined && artifact.description.trim().length > 0
				? { description: artifact.description }
				: {}),
			owner,
			artifact: ref,
			...(errors !== undefined && errors.length > 0 ? { errors } : {}),
			...(updatedAt !== undefined ? { updatedAt } : {}),
		};
	}

	#skillItem(bot: BotIdentity, name: string, state: "approved" | "pending"): LibraryItem {
		const skill: LibrarySkillRef = { name, state };
		return {
			id: `skill:${bot.id}:${name}`,
			kind: "skill",
			category: "skill",
			title: name,
			owner: botOwner(bot),
			skill,
		};
	}

	#workspaceFileItem(root: string, rel: string, owner: LibraryOwner): LibraryItem | null {
		const name = rel.split("/").pop() ?? rel;
		const ext = libraryFileExt(name);
		const mime = libraryFileMime(name, ext);
		const abs = path.join(root, ...rel.split("/"));
		let size: number | undefined;
		let mtimeMs: number | undefined;
		try {
			const stat = fs.statSync(abs);
			if (!stat.isFile()) return null;
			size = stat.size;
			mtimeMs = stat.mtimeMs;
		} catch {
			return null;
		}
		const file: LibraryFileRef = {
			root,
			rel,
			name,
			path: abs,
			ext,
			size,
			mtimeMs,
			...(mime !== undefined ? { mime } : {}),
			scope: "workspace",
		};
		return {
			id: `file:${root}::${rel}`,
			kind: "file",
			category: libraryCategoryOf("file", file),
			title: name,
			owner,
			file,
			...(mtimeMs !== undefined ? { updatedAt: mtimeMs } : {}),
		};
	}

	#memoryFileItem(
		botId: string,
		rel: string,
		owner: LibraryOwner,
		meta?: { size?: number; mtimeMs?: number },
	): LibraryItem {
		const name = rel.split("/").pop() ?? rel;
		const ext = libraryFileExt(name);
		const mime = libraryFileMime(name, ext);
		const file: LibraryFileRef = {
			root: "memory",
			rel,
			name,
			ext,
			...(meta?.size !== undefined ? { size: meta.size } : {}),
			...(meta?.mtimeMs !== undefined ? { mtimeMs: meta.mtimeMs } : {}),
			...(mime !== undefined ? { mime } : {}),
			scope: "memory",
		};
		return {
			id: `file:memory:${botId}::${rel}`,
			kind: "file",
			category: libraryCategoryOf("file", file),
			title: name,
			owner,
			file,
			...(meta?.mtimeMs !== undefined ? { updatedAt: meta.mtimeMs } : {}),
		};
	}

	#scanWorkspaceFiles(root: string, artifactDirs: ReadonlySet<string>, owner: LibraryOwner): LibraryItem[] {
		const items: LibraryItem[] = [];
		const skipDirs = new Set(["node_modules", ".git", ".musepi"]);
		if (artifactDirs.has("")) return items;
		const walk = (dir: string, relDir: string, depth: number): void => {
			if (items.length >= FILE_SCAN_MAX_FILES) return;
			let dirents: fs.Dirent[];
			try {
				dirents = fs.readdirSync(dir, { withFileTypes: true });
			} catch {
				return;
			}
			dirents.sort((left, right) => left.name.localeCompare(right.name));
			for (const entry of dirents) {
				if (items.length >= FILE_SCAN_MAX_FILES) return;
				if (entry.name.startsWith(".")) continue;
				const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
				if (entry.isDirectory()) {
					if (skipDirs.has(entry.name)) continue;
					if (artifactDirs.has(rel)) continue;
					if (depth + 1 < FILE_SCAN_MAX_DEPTH) walk(path.join(dir, entry.name), rel, depth + 1);
					continue;
				}
				if (!entry.isFile()) continue;
				// A file directly inside a manifest directory belongs to that artifact.
				if (artifactDirs.has(relDir)) continue;
				const item = this.#workspaceFileItem(root, rel, owner);
				if (item) items.push(item);
			}
		};
		walk(root, "", 0);
		return items;
	}

	// ── RPC: list ─────────────────────────────────────────────────────────────

	async list(params: LibraryListParams = {}): Promise<LibraryListResult> {
		const p = (params ?? {}) as LibraryListParams;
		const botFilter = typeof p.botId === "string" && p.botId.trim().length > 0 ? p.botId.trim() : undefined;
		const cwd = normalizeCwdInput(p.cwd);
		const agentDir = this.agentDir();
		const bots = this.#bots();
		const botsById = new Map(bots.map(bot => [bot.id, bot]));
		const botWorkspaces = bots.map(bot => ({ bot, workspace: this.#workspaceForBot(bot, agentDir) }));
		const items: LibraryItem[] = [];

		// 1. Apps — bot mode keeps only apps owned by that bot; global keeps all.
		try {
			for (const app of listApps(agentDir)) {
				if (botFilter !== undefined && app.ownerBotId !== botFilter) continue;
				items.push(this.#appItem(app, bots));
			}
		} catch {
			// A broken app root must not take the rest of the catalogue down.
		}

		// 2. Artifacts — bot mode scans that bot's workspace; global scans every
		// bot workspace plus the caller-provided cwd. Dedupe by absolute artifact
		// directory, bot owner winning because bot scans are registered first.
		const artifactScans: Array<{ root: string; botId?: string }> = [];
		const seenRoots = new Map<string, string>();
		if (botFilter !== undefined) {
			const info = botWorkspaces.find(entry => entry.bot.id === botFilter);
			if (info?.workspace) artifactScans.push({ root: info.workspace, botId: info.bot.id });
		} else {
			for (const info of botWorkspaces) {
				if (!info.workspace) continue;
				if (seenRoots.has(info.workspace)) continue;
				seenRoots.set(info.workspace, info.bot.id);
				artifactScans.push({ root: info.workspace, botId: info.bot.id });
			}
			if (cwd !== undefined && !seenRoots.has(cwd)) artifactScans.push({ root: cwd });
		}
		const artifactsByRoot = new Map<string, WorkspaceArtifact[]>();
		const seenArtifactDirs = new Set<string>();
		for (const scan of artifactScans) {
			let artifacts: WorkspaceArtifact[] = [];
			try {
				artifacts = scanWorkspaceArtifacts(scan.root).artifacts;
			} catch {
				artifacts = [];
			}
			artifactsByRoot.set(scan.root, artifacts);
			const owner = scan.botId !== undefined ? botOwner(botsById.get(scan.botId)!) : workspaceOwner(scan.root);
			for (const artifact of artifacts) {
				const absDir = path.resolve(scan.root, artifact.dir);
				if (seenArtifactDirs.has(absDir)) continue;
				seenArtifactDirs.add(absDir);
				items.push(this.#artifactItem(scan.root, artifact, owner));
			}
		}

		// 3. Boards — global mode only.
		if (botFilter === undefined) {
			try {
				const mtime = safeMtime(boardsFile());
				for (const board of this.readBoardsFor()) {
					const boardId = typeof board.id === "string" ? board.id.trim() : "";
					if (!boardId) continue;
					const title =
						typeof board.title === "string" && board.title.trim().length > 0
							? board.title.trim()
							: BOARD_TITLE_FALLBACK;
					const widgets = Array.isArray(board.widgets) ? board.widgets : [];
					items.push({
						id: `board:${boardId}`,
						kind: "board",
						category: "board",
						title,
						owner: { kind: "global" },
						board: {
							boardId,
							widgetCount: widgets.length,
							...(board.builtin === true ? { builtin: true } : {}),
						},
						...(mtime !== undefined ? { updatedAt: mtime } : {}),
					});
				}
			} catch {
				// Unreadable board store: skip boards, keep the catalogue.
			}
		}

		// 4. Files — bot workspace files + memory files. Workspace scans are
		// synchronous and bounded; memory listings are async and fetched in
		// parallel for every selected bot.
		const fileBots =
			botFilter !== undefined ? botWorkspaces.filter(entry => entry.bot.id === botFilter) : botWorkspaces;
		const seenFilePaths = new Set<string>();
		for (const info of fileBots) {
			if (!info.workspace) continue;
			const root = info.workspace;
			const artifacts = artifactsByRoot.get(root) ?? [];
			const artifactDirs = new Set(artifacts.map(artifact => artifact.dir));
			const owner = botOwner(info.bot);
			for (const item of this.#scanWorkspaceFiles(root, artifactDirs, owner)) {
				const abs = item.file?.path;
				if (abs !== undefined) {
					if (seenFilePaths.has(abs)) continue;
					seenFilePaths.add(abs);
				}
				items.push(item);
			}
		}
		if (typeof this.deps.memoryWorkspace === "function") {
			const memoryWorkspace = this.deps.memoryWorkspace;
			const memoryResults = await Promise.all(
				fileBots.map(async info => {
					try {
						return {
							bot: info.bot,
							workspace: await memoryWorkspace({ botId: info.bot.id, cwd: this.fallbackCwd() }),
						};
					} catch {
						return { bot: info.bot, workspace: null };
					}
				}),
			);
			for (const result of memoryResults) {
				const workspace = result.workspace;
				if (!workspace || workspace.supported === false || !Array.isArray(workspace.files)) continue;
				const owner = botOwner(result.bot);
				for (const file of workspace.files) {
					if (!file || typeof file.name !== "string" || file.name.length === 0) continue;
					const name = file.name;
					if (name.includes("/") || name.includes("\\") || name.includes("..")) continue;
					const mtimeMs = typeof file.mtimeMs === "number" ? file.mtimeMs : undefined;
					const size = typeof file.size === "number" ? file.size : undefined;
					items.push(
						this.#memoryFileItem(result.bot.id, name, owner, {
							...(size !== undefined ? { size } : {}),
							...(mtimeMs !== undefined ? { mtimeMs } : {}),
						}),
					);
				}
			}
		}

		// 5. Skills — the existing bot.skills data source, one source per bot.
		const skillBots = botFilter !== undefined ? bots.filter(bot => bot.id === botFilter) : bots;
		for (const bot of skillBots) {
			let source: LibraryBotSkills;
			try {
				source = this.botSkillsFor(bot.id, agentDir);
			} catch {
				continue;
			}
			const seen = new Set<string>();
			for (const name of source.approved ?? []) {
				if (typeof name !== "string" || name.length === 0 || seen.has(name)) continue;
				seen.add(name);
				items.push(this.#skillItem(bot, name, "approved"));
			}
			for (const pending of source.pending ?? []) {
				const name = typeof pending?.name === "string" ? pending.name : "";
				if (name.length === 0 || seen.has(name)) continue;
				seen.add(name);
				items.push(this.#skillItem(bot, name, "pending"));
			}
		}

		// Query first, then counts, then category filter (contract order).
		const query = typeof p.query === "string" ? p.query.trim().toLowerCase() : "";
		const matchesQuery = (item: LibraryItem): boolean => {
			if (query.length === 0) return true;
			const haystack = [
				item.title,
				item.description ?? "",
				item.file?.rel ?? "",
				item.artifact?.dir ?? "",
				ownerName(item.owner),
			]
				.join("\n")
				.toLowerCase();
			return haystack.includes(query);
		};
		const scoped = items.filter(matchesQuery);
		const counts = Object.fromEntries(LIBRARY_CATEGORIES.map(category => [category, 0])) as unknown as LibraryCounts;
		counts.all = scoped.length;
		for (const item of scoped) counts[item.category] += 1;

		const requestedCategory = isLibraryCategory(p.category) ? p.category : "all";
		const filtered =
			requestedCategory === "all" ? scoped : scoped.filter(item => item.category === requestedCategory);
		filtered.sort(
			(left, right) =>
				(right.updatedAt ?? right.createdAt ?? 0) - (left.updatedAt ?? left.createdAt ?? 0) ||
				left.title.localeCompare(right.title),
		);
		return { items: filtered, counts };
	}

	// ── RPC: read ─────────────────────────────────────────────────────────────

	async read(params: LibraryReadParams): Promise<LibraryReadResult> {
		const p = (params ?? {}) as Partial<LibraryReadParams>;
		const id = typeof p.id === "string" ? p.id : "";
		if (id.length === 0) throw new Error("library.read: id is required");
		if (id.startsWith("app:")) return this.#readApp(id.slice("app:".length), p.rev);
		if (id.startsWith("artifact:")) return this.#readArtifact(id.slice("artifact:".length));
		if (id.startsWith("file:")) return this.#readFile(id);
		throw new Error(`library.read: unsupported item id "${id}"`);
	}

	#readApp(appId: string, rev: number | undefined): LibraryReadResult {
		if (appId.length === 0) throw new Error("library.read: invalid app id");
		const agentDir = this.agentDir();
		const app = readApp(appId, agentDir);
		const targetRev = rev !== undefined ? rev : (app.pinnedRev ?? app.rev);
		if (!Number.isInteger(targetRev) || targetRev < 0) {
			throw new Error(`library.read: rev must be a non-negative integer (got ${String(targetRev)})`);
		}
		const meta = app.revisions.find(entry => entry.rev === targetRev);
		if (!meta) throw new Error(`Unknown revision ${targetRev} for app ${app.id}`);
		const document = readAppDocument(app.id, targetRev, agentDir);
		const bots = this.#bots();
		const description = meta.description ?? app.description;
		return {
			kind: "app",
			item: this.#appItem(app, bots),
			app,
			rev: targetRev,
			content: document.content,
			renderer: meta.renderer,
			artifactKind: meta.artifactKind,
			title: meta.title ?? app.name,
			...(description !== undefined ? { description } : {}),
			...(document.truncated === true ? { truncated: true } : {}),
		};
	}

	#readArtifact(rest: string): LibraryReadResult {
		const sep = rest.lastIndexOf("::");
		if (sep <= 0) throw new Error(`library.read: invalid artifact id`);
		const cwdRaw = rest.slice(0, sep);
		const dirRaw = rest.slice(sep + 2);
		const cwd = path.resolve(cwdRaw);
		const dir = normalizeRelDirInput(dirRaw);
		const segments = safeRelSegments(dir, "artifact dir");
		const absDir = segments.length === 0 ? cwd : path.resolve(cwd, ...segments);
		if (!isWithin(cwd, absDir)) throw new Error("library.read: artifact dir escapes workspace");
		const manifestFile = path.join(absDir, APP_DIR_NAME);
		const validation = validateArtifactManifestFile(manifestFile);
		const bots = this.#bots();
		const owner = this.#ownerForRoot(cwd, bots);
		if (!validation.value) {
			const errors = validation.errors.length > 0 ? validation.errors : ["manifest is invalid"];
			const dirName = path.basename(absDir);
			const updatedAt = safeMtime(manifestFile);
			const item: LibraryItem = {
				id: `artifact:${cwd}::${dir}`,
				kind: "artifact",
				category: "artifact",
				title: dirName,
				owner,
				artifact: { cwd, dir, entry: "", kind: "", renderer: "", errors },
				errors,
				...(updatedAt !== undefined ? { updatedAt } : {}),
			};
			return { kind: "artifact", item, error: errors.join("; ") };
		}
		const { manifest } = validation.value;
		const title = manifest.title?.trim() || path.basename(manifest.entry) || path.basename(absDir);
		const artifact: WorkspaceArtifact = {
			dir,
			dirName: path.basename(absDir),
			title,
			entry: manifest.entry,
			kind: manifest.kind,
			renderer: manifest.renderer,
			...(manifest.exports !== undefined ? { exports: manifest.exports } : {}),
			...(manifest.description !== undefined ? { description: manifest.description } : {}),
		};
		const item = this.#artifactItem(cwd, artifact, owner);
		const content = readArtifactEntryText(cwd, dir, manifest.entry);
		if ("error" in content) return { kind: "artifact", item, error: content.error };
		return {
			kind: "artifact",
			item,
			content: content.text,
			renderer: manifest.renderer,
			artifactKind: manifest.kind,
			...(content.truncated ? { truncated: true } : {}),
		};
	}

	#ownerForRoot(root: string, bots: readonly BotIdentity[]): LibraryOwner {
		const agentDir = this.agentDir();
		const resolvedRoot = path.resolve(root);
		for (const bot of bots) {
			const workspace = this.#workspaceForBot(bot, agentDir);
			if (workspace !== null && workspace === resolvedRoot) return botOwner(bot);
		}
		return workspaceOwner(resolvedRoot);
	}

	async #readFile(id: string): Promise<LibraryReadResult> {
		if (id.startsWith("file:memory:")) {
			const rest = id.slice("file:memory:".length);
			const sep = rest.indexOf("::");
			if (sep <= 0) {
				throw new Error("library.read: memory file ids must name their bot scope (file:memory:<botId>::<rel>)");
			}
			const botId = rest.slice(0, sep);
			const rel = rest.slice(sep + 2);
			if (!rel || rel.includes("/") || rel.includes("\\") || rel.includes("..") || rel.includes("\0")) {
				throw new Error("library.read: invalid memory file id");
			}
			return this.#readMemoryFile(botId, rel);
		}
		const rest = id.slice("file:".length);
		const sep = rest.lastIndexOf("::");
		if (sep <= 0) throw new Error("library.read: invalid file id");
		const rootRaw = rest.slice(0, sep);
		const relRaw = rest.slice(sep + 2);
		if (rootRaw === "memory") {
			throw new Error("library.read: memory file ids must name their bot scope (file:memory:<botId>::<rel>)");
		}
		if (!path.isAbsolute(rootRaw)) throw new Error("library.read: file root must be an absolute path");
		const root = path.resolve(rootRaw);
		const segments = safeRelSegments(relRaw, "file path");
		if (segments.length === 0) throw new Error("library.read: file path is required");
		const rel = segments.join("/");
		const target = path.resolve(root, ...segments);
		if (!isWithin(root, target)) throw new Error("library.read: file path escapes workspace");
		const name = segments[segments.length - 1]!;
		const ext = libraryFileExt(name);
		const mime = libraryFileMime(name, ext);
		const bots = this.#bots();
		const owner = this.#ownerForRoot(root, bots);

		let stat: fs.Stats;
		try {
			const realRoot = fs.realpathSync(root);
			const realTarget = fs.realpathSync(target);
			if (!isWithin(realRoot, realTarget)) throw new Error("library.read: file escapes workspace");
			stat = fs.statSync(realTarget);
		} catch (error) {
			if (isEnoent(error)) {
				const item = this.#workspaceItemForMissingFile(root, rel, name, ext, mime, owner);
				return { kind: "file", item, error: "File not found" };
			}
			throw error;
		}
		if (!stat.isFile()) {
			const item = this.#workspaceItemForMissingFile(root, rel, name, ext, mime, owner, stat);
			return { kind: "file", item, error: "Not a file" };
		}
		const file: LibraryFileRef = {
			root,
			rel,
			name,
			path: target,
			ext,
			size: stat.size,
			mtimeMs: stat.mtimeMs,
			...(mime !== undefined ? { mime } : {}),
			scope: "workspace",
		};
		const category = libraryCategoryOf("file", file);
		const item: LibraryItem = {
			id: `file:${root}::${rel}`,
			kind: "file",
			category,
			title: name,
			owner,
			file,
			updatedAt: stat.mtimeMs,
		};

		if (category === "image" || category === "audio" || category === "video") {
			const cap = category === "image" ? LIBRARY_FILE_IMAGE_MAX_BYTES : LIBRARY_FILE_MEDIA_MAX_BYTES;
			if (stat.size > cap) return { kind: "file", item, tooLarge: true, ...(mime !== undefined ? { mime } : {}) };
			try {
				const buffer = fs.readFileSync(target);
				const resolvedMime = mime ?? `image/${ext}`;
				return {
					kind: "file",
					item,
					dataUrl: `data:${resolvedMime};base64,${buffer.toString("base64")}`,
					mime: resolvedMime,
				};
			} catch (error) {
				return { kind: "file", item, error: messageOf(error) };
			}
		}
		if (libraryFileIsText(name, ext)) {
			if (stat.size > LIBRARY_FILE_TEXT_MAX_BYTES) {
				return { kind: "file", item, tooLarge: true, ...(mime !== undefined ? { mime } : {}) };
			}
			try {
				return {
					kind: "file",
					item,
					text: fs.readFileSync(target, "utf8"),
					...(mime !== undefined ? { mime } : {}),
				};
			} catch (error) {
				return { kind: "file", item, error: messageOf(error) };
			}
		}
		// Binary document / unknown binary: metadata only, the viewer shows the row.
		return { kind: "file", item, ...(mime !== undefined ? { mime } : {}) };
	}

	#workspaceItemForMissingFile(
		root: string,
		rel: string,
		name: string,
		ext: string,
		mime: string | undefined,
		owner: LibraryOwner,
		stat?: fs.Stats,
	): LibraryItem {
		const file: LibraryFileRef = {
			root,
			rel,
			name,
			path: path.join(root, ...rel.split("/")),
			ext,
			...(stat !== undefined ? { size: stat.size, mtimeMs: stat.mtimeMs } : {}),
			...(mime !== undefined ? { mime } : {}),
			scope: "workspace",
		};
		return {
			id: `file:${root}::${rel}`,
			kind: "file",
			category: libraryCategoryOf("file", file),
			title: name,
			owner,
			file,
			...(stat !== undefined ? { updatedAt: stat.mtimeMs } : {}),
		};
	}

	async #readMemoryFile(botId: string, rel: string): Promise<LibraryReadResult> {
		const bots = this.#bots();
		const bot = bots.find(candidate => candidate.id === botId);
		const owner: LibraryOwner = bot ? botOwner(bot) : { kind: "bot", id: botId };
		const baseItem = this.#memoryFileItem(botId, rel, owner);
		if (!bot) return { kind: "file", item: baseItem, error: `Unknown bot: ${botId}` };
		const memoryRead = this.deps.memoryRead;
		if (typeof memoryRead !== "function") {
			return { kind: "file", item: baseItem, error: "Memory workspace is unavailable" };
		}
		try {
			const result = await memoryRead({ botId, cwd: this.fallbackCwd(), name: rel });
			if (!result) return { kind: "file", item: baseItem, error: "Memory workspace is unavailable" };
			const content = typeof result.content === "string" ? result.content : "";
			const mtimeMs = typeof result.mtimeMs === "number" ? result.mtimeMs : undefined;
			const item = this.#memoryFileItem(botId, rel, owner, {
				size: Buffer.byteLength(content, "utf8"),
				...(mtimeMs !== undefined ? { mtimeMs } : {}),
			});
			const mime = libraryFileMime(rel) ?? "text/markdown";
			return { kind: "file", item, text: content, mime };
		} catch (error) {
			return { kind: "file", item: baseItem, error: messageOf(error) };
		}
	}

	// ── RPC: app mutations ────────────────────────────────────────────────────

	#snapshotArtifact(
		cwdInput: string,
		dirInput: string,
	): {
		cwd: string;
		dir: string;
		source: LibraryAppSource;
		snapshot: LibraryRevisionSnapshot;
		defaultName: string;
		defaultDescription?: string;
	} {
		const cwd = path.resolve(cwdInput);
		const dir = normalizeRelDirInput(dirInput);
		const segments = safeRelSegments(dir, "artifact dir");
		const absDir = segments.length === 0 ? cwd : path.resolve(cwd, ...segments);
		if (!isWithin(cwd, absDir)) throw new Error("Artifact dir escapes workspace");
		const { errors, value } = validateArtifactManifestFile(path.join(absDir, APP_DIR_NAME));
		if (!value) {
			throw new Error(`Artifact manifest is missing or invalid: ${errors.join("; ") || "manifest is invalid"}`);
		}
		const { manifest } = value;
		const entryResult = readArtifactEntryText(cwd, dir, manifest.entry);
		if ("error" in entryResult) throw new Error(`Cannot read artifact entry: ${entryResult.error}`);
		const limited = libraryLimitUtf8Bytes(entryResult.text, LIBRARY_APP_DOCUMENT_MAX_BYTES);
		const truncated = entryResult.truncated || limited.truncated;
		const manifestTitle = manifest.title?.trim() || undefined;
		const manifestDescription = manifest.description?.trim() || undefined;
		const source: LibraryAppSource = { cwd, dir, entry: manifest.entry };
		const snapshot: LibraryRevisionSnapshot = {
			content: limited.content,
			artifactKind: manifest.kind,
			renderer: manifest.renderer,
			...(manifestTitle !== undefined ? { title: manifestTitle } : {}),
			...(manifestDescription !== undefined ? { description: manifestDescription } : {}),
			...(truncated ? { truncated: true } : {}),
			source,
		};
		return {
			cwd,
			dir,
			source,
			snapshot,
			defaultName: truncateName(manifestTitle ?? (path.basename(absDir) || "App")),
			...(manifestDescription !== undefined ? { defaultDescription: manifestDescription } : {}),
		};
	}

	#ownerBotIdForSave(explicitBotId: unknown, cwd: string, bots: readonly BotIdentity[]): string | undefined {
		if (explicitBotId !== undefined) {
			if (typeof explicitBotId !== "string") throw new Error("botId must be a string");
			const trimmed = explicitBotId.trim();
			if (trimmed.length > 0) return trimmed;
		}
		const agentDir = this.agentDir();
		const resolvedCwd = path.resolve(cwd);
		for (const bot of bots) {
			const workspace = this.#workspaceForBot(bot, agentDir);
			if (workspace !== null && workspace === resolvedCwd) return bot.id;
		}
		return undefined;
	}

	async appSave(params: LibraryAppSaveParams): Promise<LibraryAppSaveResult> {
		const p = (params ?? {}) as Partial<LibraryAppSaveParams>;
		if (typeof p.cwd !== "string" || p.cwd.trim().length === 0) {
			throw new Error("library.app.save: cwd is required");
		}
		if (typeof p.dir !== "string") throw new Error("library.app.save: dir is required");
		if (p.createdBy !== undefined && p.createdBy !== "user" && p.createdBy !== "bot") {
			throw new Error("library.app.save: createdBy must be user or bot");
		}
		const snap = this.#snapshotArtifact(p.cwd.trim(), p.dir);
		const agentDir = this.agentDir();
		const bots = this.#bots();
		const ownerBotId = this.#ownerBotIdForSave(p.botId, snap.cwd, bots);
		const chat =
			(typeof p.sessionId === "string" && p.sessionId.trim().length > 0) ||
			(typeof p.messageId === "string" && p.messageId.trim().length > 0)
				? {
						...(typeof p.sessionId === "string" && p.sessionId.trim().length > 0
							? { sessionId: p.sessionId.trim() }
							: {}),
						...(typeof p.messageId === "string" && p.messageId.trim().length > 0
							? { messageId: p.messageId.trim() }
							: {}),
					}
				: undefined;

		const existing = findAppBySource(listApps(agentDir), { cwd: snap.cwd, dir: snap.dir }, ownerBotId);
		if (existing) {
			const app = appendAppRevision(
				existing.id,
				snap.snapshot,
				{
					...(p.name !== undefined ? { name: p.name } : {}),
					...(p.description !== undefined ? { description: p.description } : {}),
					source: snap.source,
					...(chat !== undefined ? { chat } : {}),
				},
				agentDir,
			);
			return { app, created: false };
		}

		const app = createApp(
			{
				name: p.name !== undefined ? p.name : snap.defaultName,
				...(p.description !== undefined
					? { description: p.description }
					: snap.defaultDescription !== undefined
						? { description: snap.defaultDescription }
						: {}),
				...(ownerBotId !== undefined ? { ownerBotId } : {}),
				...(chat !== undefined ? { chat } : {}),
				...(p.createdBy !== undefined ? { createdBy: p.createdBy } : {}),
				source: snap.source,
				snapshot: snap.snapshot,
			},
			agentDir,
		);
		return { app, created: true };
	}

	async appUpdate(params: LibraryAppUpdateParams): Promise<LibraryAppMutationResult> {
		const p = (params ?? {}) as Partial<LibraryAppUpdateParams>;
		if (typeof p.id !== "string" || p.id.trim().length === 0) {
			throw new Error("library.app.update: id is required");
		}
		if (p.cwd !== undefined && typeof p.cwd !== "string") throw new Error("library.app.update: cwd must be a string");
		if (p.dir !== undefined && typeof p.dir !== "string") throw new Error("library.app.update: dir must be a string");
		const agentDir = this.agentDir();
		const existing = readApp(p.id.trim(), agentDir);
		const cwd = typeof p.cwd === "string" && p.cwd.trim().length > 0 ? p.cwd.trim() : existing.source?.cwd;
		const dir = typeof p.dir === "string" ? p.dir : existing.source?.dir;
		if (cwd === undefined || dir === undefined) {
			throw new Error("library.app.update: app has no recorded artifact source; pass cwd and dir");
		}
		const snap = this.#snapshotArtifact(cwd, dir);
		const app = appendAppRevision(
			existing.id,
			snap.snapshot,
			{
				...(p.name !== undefined ? { name: p.name } : {}),
				...(p.description !== undefined ? { description: p.description } : {}),
				source: snap.source,
			},
			agentDir,
		);
		return { app };
	}

	async appSetPinnedRev(params: Partial<LibraryAppPinParams>): Promise<LibraryAppMutationResult> {
		const p = (params ?? {}) as Partial<LibraryAppPinParams>;
		if (typeof p.id !== "string" || p.id.trim().length === 0) {
			throw new Error("library.app.setPinnedRev: id is required");
		}
		if (p.rev !== null && p.rev !== undefined && typeof p.rev !== "number") {
			throw new Error("library.app.setPinnedRev: rev must be a number or null");
		}
		if (p.rev === undefined) throw new Error("library.app.setPinnedRev: rev is required (number or null)");
		const app = setAppPinnedRev(p.id.trim(), p.rev, this.agentDir());
		return { app };
	}

	async appRename(params: LibraryAppRenameParams): Promise<LibraryAppMutationResult> {
		const p = (params ?? {}) as Partial<LibraryAppRenameParams>;
		if (typeof p.id !== "string" || p.id.trim().length === 0) {
			throw new Error("library.app.rename: id is required");
		}
		const app = renameApp(
			p.id.trim(),
			{
				...(p.name !== undefined ? { name: p.name } : {}),
				...(p.description !== undefined ? { description: p.description } : {}),
			},
			this.agentDir(),
		);
		return { app };
	}

	async appRemove(params: { id?: unknown }): Promise<{ ok: true }> {
		const p = (params ?? {}) as { id?: unknown };
		if (typeof p.id !== "string" || p.id.trim().length === 0) {
			throw new Error("library.app.remove: id is required");
		}
		removeApp(p.id.trim(), this.agentDir());
		return { ok: true };
	}
}
