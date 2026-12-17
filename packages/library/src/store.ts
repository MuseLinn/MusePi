/**
 * App storage for the resource library: `<agentDir>/library/apps/<appId>/`.
 *
 * - `app.json` stores {@link LibraryApp} metadata only (never revision bodies).
 * - `revs/<rev>.json` stores one {@link LibraryAppDocument}.
 *
 * Every function is a pure filesystem operation with no process cache: the
 * daemon, a session tool and a test all read the same disk state, and a
 * restart cannot leave a stale in-memory copy behind. Writes use a temp file +
 * rename so a crash or concurrent reader never observes truncated JSON; a
 * revision document is written before the manifest that references it.
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "@musepi/pi-utils";
import {
	LIBRARY_APP_DOCUMENT_MAX_BYTES,
	LIBRARY_APP_ID,
	LIBRARY_APP_NAME_MAX,
	LIBRARY_APP_VERSIONS_MAX,
	LIBRARY_APPS_MAX,
	type LibraryApp,
	type LibraryAppDocument,
	type LibraryAppRevisionMeta,
	type LibraryAppSource,
	type LibraryArtifactKind,
	type LibraryArtifactRenderer,
} from "./types";

/** One revision snapshot passed to createApp / appendAppRevision. */
export interface LibraryRevisionSnapshot {
	content: string;
	artifactKind: LibraryArtifactKind;
	renderer: LibraryArtifactRenderer;
	title?: string;
	description?: string;
	truncated?: boolean;
	source?: LibraryAppSource;
	/** Epoch ms for the revision; defaults to the call time. */
	at?: number;
}

export interface LibraryAppCreateInput {
	/** Optional explicit id (must match LIBRARY_APP_ID and be unused); generated when omitted. */
	id?: string;
	name: string;
	description?: string;
	ownerBotId?: string;
	chat?: LibraryApp["chat"];
	createdBy?: "user" | "bot";
	source?: LibraryAppSource;
	snapshot: LibraryRevisionSnapshot;
	/** Epoch ms for createdAt/updatedAt; defaults to Date.now(). */
	now?: number;
}

export interface LibraryAppAppendOptions {
	name?: string;
	description?: string;
	source?: LibraryAppSource;
	chat?: LibraryApp["chat"];
	now?: number;
}

export interface LibraryAppRenamePatch {
	name?: string;
	description?: string;
}

function isEnoent(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | null | undefined)?.code === "ENOENT";
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate an app id against the contract pattern (also blocks path traversal). */
export function assertLibraryAppId(id: unknown): string {
	if (typeof id !== "string" || !LIBRARY_APP_ID.test(id)) {
		throw new Error(`Invalid app id: ${JSON.stringify(id)}`);
	}
	return id;
}

/** Trim and validate an app name (1..80 characters after trimming). */
export function normalizeLibraryAppName(name: unknown): string {
	if (typeof name !== "string") throw new Error("App name must be a string");
	const trimmed = name.trim();
	if (trimmed.length === 0) throw new Error("App name is required");
	if (trimmed.length > LIBRARY_APP_NAME_MAX) {
		throw new Error(`App name must be at most ${LIBRARY_APP_NAME_MAX} characters`);
	}
	return trimmed;
}

function normalizeDescription(description: unknown): string | undefined {
	if (description === undefined) return undefined;
	if (typeof description !== "string") throw new Error("App description must be a string");
	const trimmed = description.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeOptionalText(value: unknown, label: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new Error(`${label} must be a string`);
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeOwnerBotId(ownerBotId: unknown): string | undefined {
	if (ownerBotId === undefined) return undefined;
	if (typeof ownerBotId !== "string") throw new Error("ownerBotId must be a string");
	const trimmed = ownerBotId.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeRelDir(dir: string): string {
	const normalized = dir.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
	return normalized === "." ? "" : normalized;
}

function normalizeSource(source: unknown): LibraryAppSource | undefined {
	if (source === undefined) return undefined;
	if (!isRecord(source)) throw new Error("App source must be an object");
	const { cwd, dir, entry } = source;
	if (typeof cwd !== "string" || cwd.trim().length === 0) throw new Error("App source cwd is required");
	if (typeof dir !== "string") throw new Error("App source dir must be a string");
	if (typeof entry !== "string" || entry.trim().length === 0) throw new Error("App source entry is required");
	return { cwd: cwd.trim(), dir: normalizeRelDir(dir), entry: entry.trim() };
}

function normalizeChat(chat: unknown): LibraryApp["chat"] | undefined {
	if (chat === undefined) return undefined;
	if (!isRecord(chat)) throw new Error("App chat must be an object");
	const sessionId = normalizeOptionalText(chat.sessionId, "chat.sessionId");
	const messageId = normalizeOptionalText(chat.messageId, "chat.messageId");
	if (sessionId === undefined && messageId === undefined) return undefined;
	return { ...(sessionId !== undefined ? { sessionId } : {}), ...(messageId !== undefined ? { messageId } : {}) };
}

function mergeChat(existing: LibraryApp["chat"], patch: LibraryApp["chat"]): LibraryApp["chat"] | undefined {
	if (patch === undefined) return existing;
	const merged = {
		...(existing ?? {}),
		...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
	};
	return Object.keys(merged).length > 0 ? merged : undefined;
}

function newAppId(): string {
	return `la_${randomBytes(12).toString("base64url")}`;
}

/** Root directory of the app stores: `<agentDir>/library/apps`. */
export function appsRoot(agentDir: string = getAgentDir()): string {
	return path.join(agentDir, "library", "apps");
}

function appDirectory(id: string, agentDir?: string): string {
	const safeId = assertLibraryAppId(id);
	return path.join(appsRoot(agentDir), safeId);
}

function manifestPath(appDir: string): string {
	return path.join(appDir, "app.json");
}

function revisionPath(appDir: string, rev: number): string {
	return path.join(appDir, "revs", `${rev}.json`);
}

function atomicWriteJson(filePath: string, value: unknown): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
	try {
		fs.writeFileSync(tmpPath, `${JSON.stringify(value, null, "\t")}\n`, "utf8");
		fs.renameSync(tmpPath, filePath);
	} catch (error) {
		try {
			fs.rmSync(tmpPath, { force: true });
		} catch {
			// Best-effort cleanup; the original error is what callers need.
		}
		throw error;
	}
}

function parseRevisionMeta(raw: unknown, manifestFile: string): LibraryAppRevisionMeta {
	if (!isRecord(raw)) throw new Error(`Corrupt app manifest (${manifestFile}): revision is not an object`);
	const rev = raw.rev;
	if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) {
		throw new Error(`Corrupt app manifest (${manifestFile}): revision has invalid rev`);
	}
	const at = raw.at;
	if (typeof at !== "number" || !Number.isFinite(at)) {
		throw new Error(`Corrupt app manifest (${manifestFile}): revision ${rev} has invalid at`);
	}
	const artifactKind = raw.artifactKind;
	const renderer = raw.renderer;
	if (typeof artifactKind !== "string" || artifactKind.length === 0) {
		throw new Error(`Corrupt app manifest (${manifestFile}): revision ${rev} has invalid artifactKind`);
	}
	if (typeof renderer !== "string" || renderer.length === 0) {
		throw new Error(`Corrupt app manifest (${manifestFile}): revision ${rev} has invalid renderer`);
	}
	const bytes = raw.bytes;
	if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
		throw new Error(`Corrupt app manifest (${manifestFile}): revision ${rev} has invalid bytes`);
	}
	const title = normalizeOptionalText(raw.title, "revision.title");
	const description = normalizeOptionalText(raw.description, "revision.description");
	const source = normalizeSource(raw.source);
	return {
		rev,
		at,
		...(source !== undefined ? { source } : {}),
		artifactKind: artifactKind as LibraryArtifactKind,
		renderer: renderer as LibraryArtifactRenderer,
		...(title !== undefined ? { title } : {}),
		...(description !== undefined ? { description } : {}),
		bytes,
	};
}

function parseStoredApp(raw: unknown, manifestFile: string): LibraryApp {
	if (!isRecord(raw)) throw new Error(`Corrupt app manifest (${manifestFile}): expected an object`);
	const id = assertLibraryAppId(raw.id);
	const name = normalizeLibraryAppName(raw.name);
	const description = normalizeDescription(raw.description);
	const ownerBotId = normalizeOwnerBotId(raw.ownerBotId);
	const createdAt = raw.createdAt;
	const updatedAt = raw.updatedAt;
	const rev = raw.rev;
	if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) {
		throw new Error(`Corrupt app manifest (${manifestFile}): invalid createdAt`);
	}
	if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) {
		throw new Error(`Corrupt app manifest (${manifestFile}): invalid updatedAt`);
	}
	if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) {
		throw new Error(`Corrupt app manifest (${manifestFile}): invalid rev`);
	}
	if (!Array.isArray(raw.revisions) || raw.revisions.length === 0) {
		throw new Error(`Corrupt app manifest (${manifestFile}): revisions must be a non-empty array`);
	}
	const revisions = raw.revisions.map(entry => parseRevisionMeta(entry, manifestFile));
	const seen = new Set<number>();
	for (let i = 0; i < revisions.length; i++) {
		const entry = revisions[i]!;
		if (seen.has(entry.rev)) {
			throw new Error(`Corrupt app manifest (${manifestFile}): duplicate revision ${entry.rev}`);
		}
		seen.add(entry.rev);
		if (i > 0 && entry.rev <= revisions[i - 1]!.rev) {
			throw new Error(`Corrupt app manifest (${manifestFile}): revisions are not increasing`);
		}
	}
	if (revisions.length > LIBRARY_APP_VERSIONS_MAX || revisions.at(-1)!.rev !== rev) {
		throw new Error(`Corrupt app manifest (${manifestFile}): newest revision does not match rev`);
	}
	let pinnedRev: number | undefined;
	if (raw.pinnedRev !== undefined) {
		if (typeof raw.pinnedRev !== "number" || !Number.isInteger(raw.pinnedRev)) {
			throw new Error(`Corrupt app manifest (${manifestFile}): pinnedRev must be an integer`);
		}
		if (!seen.has(raw.pinnedRev)) {
			throw new Error(`Corrupt app manifest (${manifestFile}): pinnedRev ${raw.pinnedRev} does not exist`);
		}
		pinnedRev = raw.pinnedRev;
	}
	const source = normalizeSource(raw.source);
	const chat = normalizeChat(raw.chat);
	const createdBy = raw.createdBy;
	if (createdBy !== undefined && createdBy !== "user" && createdBy !== "bot") {
		throw new Error(`Corrupt app manifest (${manifestFile}): createdBy must be user or bot`);
	}
	return {
		id,
		name,
		...(description !== undefined ? { description } : {}),
		...(ownerBotId !== undefined ? { ownerBotId } : {}),
		createdAt,
		updatedAt,
		rev,
		...(pinnedRev !== undefined ? { pinnedRev } : {}),
		revisions,
		...(source !== undefined ? { source } : {}),
		...(chat !== undefined ? { chat } : {}),
		...(createdBy !== undefined ? { createdBy } : {}),
	};
}

function parseStoredDocument(raw: unknown, expectedRev: number, filePath: string): LibraryAppDocument {
	if (!isRecord(raw)) throw new Error(`Corrupt app document (${filePath}): expected an object`);
	if (raw.rev !== expectedRev) throw new Error(`Corrupt app document (${filePath}): rev mismatch`);
	if (typeof raw.content !== "string") throw new Error(`Corrupt app document (${filePath}): content must be a string`);
	if (typeof raw.bytes !== "number" || !Number.isFinite(raw.bytes) || raw.bytes < 0) {
		throw new Error(`Corrupt app document (${filePath}): bytes must be a number`);
	}
	if (raw.truncated !== undefined && typeof raw.truncated !== "boolean") {
		throw new Error(`Corrupt app document (${filePath}): truncated must be a boolean`);
	}
	return {
		rev: expectedRev,
		content: raw.content,
		bytes: raw.bytes,
		...(raw.truncated === true ? { truncated: true } : {}),
	};
}

function buildRevision(
	snapshot: LibraryRevisionSnapshot,
	rev: number,
	fallbackAt: number,
): {
	meta: LibraryAppRevisionMeta;
	document: LibraryAppDocument;
} {
	if (!isRecord(snapshot)) throw new Error("App snapshot is required");
	if (typeof snapshot.content !== "string") throw new Error("App snapshot content must be a string");
	if (typeof snapshot.artifactKind !== "string" || snapshot.artifactKind.length === 0) {
		throw new Error("App snapshot artifactKind is required");
	}
	if (typeof snapshot.renderer !== "string" || snapshot.renderer.length === 0) {
		throw new Error("App snapshot renderer is required");
	}
	if (snapshot.at !== undefined && (typeof snapshot.at !== "number" || !Number.isFinite(snapshot.at))) {
		throw new Error("App snapshot at must be a finite number");
	}
	const bytes = Buffer.byteLength(snapshot.content, "utf8");
	if (bytes > LIBRARY_APP_DOCUMENT_MAX_BYTES) {
		throw new Error(`App document exceeds ${LIBRARY_APP_DOCUMENT_MAX_BYTES} bytes`);
	}
	const at = snapshot.at ?? fallbackAt;
	const source = normalizeSource(snapshot.source);
	const title = normalizeOptionalText(snapshot.title, "snapshot.title");
	const description = normalizeOptionalText(snapshot.description, "snapshot.description");
	const meta: LibraryAppRevisionMeta = {
		rev,
		at,
		...(source !== undefined ? { source } : {}),
		artifactKind: snapshot.artifactKind,
		renderer: snapshot.renderer,
		...(title !== undefined ? { title } : {}),
		...(description !== undefined ? { description } : {}),
		bytes,
	};
	const document: LibraryAppDocument = {
		rev,
		content: snapshot.content,
		bytes,
		...(snapshot.truncated === true ? { truncated: true } : {}),
	};
	return { meta, document };
}

/** List every readable app, newest `updatedAt` first (unreadable manifests are skipped). */
export function listApps(agentDir?: string): LibraryApp[] {
	const root = appsRoot(agentDir);
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(root, { withFileTypes: true });
	} catch (error) {
		if (isEnoent(error)) return [];
		throw error;
	}
	const apps: LibraryApp[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory() || !LIBRARY_APP_ID.test(entry.name)) continue;
		const file = manifestPath(path.join(root, entry.name));
		try {
			apps.push(parseStoredApp(JSON.parse(fs.readFileSync(file, "utf8")), file));
		} catch {
			// A corrupt or half-written directory is not a library entry; keep
			// the rest of the listing usable instead of failing the panel.
		}
	}
	apps.sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
	return apps;
}

/** Read one app's metadata; throws when it does not exist or its manifest is corrupt. */
export function readApp(id: string, agentDir?: string): LibraryApp {
	const safeId = assertLibraryAppId(id);
	const file = manifestPath(appDirectory(safeId, agentDir));
	let raw: unknown;
	try {
		raw = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (error) {
		if (isEnoent(error)) throw new Error(`Unknown app: ${safeId}`);
		throw new Error(`Corrupt app manifest (${file}): ${error instanceof Error ? error.message : String(error)}`);
	}
	return parseStoredApp(raw, file);
}

/** Read one revision document (`revs/<rev>.json`). */
export function readAppDocument(id: string, rev: number, agentDir?: string): LibraryAppDocument {
	const safeId = assertLibraryAppId(id);
	if (!Number.isInteger(rev) || rev < 0) throw new Error(`Invalid app revision: ${String(rev)}`);
	const file = revisionPath(appDirectory(safeId, agentDir), rev);
	let raw: unknown;
	try {
		raw = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (error) {
		if (isEnoent(error)) throw new Error(`Unknown revision ${rev} for app ${safeId}`);
		throw new Error(`Corrupt app document (${file}): ${error instanceof Error ? error.message : String(error)}`);
	}
	return parseStoredDocument(raw, rev, file);
}

/** Create a new app with revision 0. */
export function createApp(input: LibraryAppCreateInput, agentDir?: string): LibraryApp {
	if (!isRecord(input)) throw new Error("createApp requires an input object");
	const root = appsRoot(agentDir);
	const name = normalizeLibraryAppName(input.name);
	const description = normalizeDescription(input.description);
	const ownerBotId = normalizeOwnerBotId(input.ownerBotId);
	const chat = normalizeChat(input.chat);
	if (input.createdBy !== undefined && input.createdBy !== "user" && input.createdBy !== "bot") {
		throw new Error("createdBy must be user or bot");
	}
	const now = input.now ?? Date.now();
	if (typeof now !== "number" || !Number.isFinite(now)) throw new Error("now must be a finite number");
	const source = normalizeSource(input.source);
	const { meta, document } = buildRevision(input.snapshot, 0, now);

	let id: string;
	if (input.id !== undefined) {
		id = assertLibraryAppId(input.id);
		if (fs.existsSync(path.join(root, id))) throw new Error(`App already exists: ${id}`);
	} else {
		let candidate = newAppId();
		while (fs.existsSync(path.join(root, candidate))) candidate = newAppId();
		id = candidate;
	}

	if (listApps(agentDir).length >= LIBRARY_APPS_MAX) {
		throw new Error(`Library is full: at most ${LIBRARY_APPS_MAX} apps are kept; remove one first`);
	}

	const app: LibraryApp = {
		id,
		name,
		...(description !== undefined ? { description } : {}),
		...(ownerBotId !== undefined ? { ownerBotId } : {}),
		createdAt: now,
		updatedAt: now,
		rev: 0,
		revisions: [meta],
		...(source !== undefined ? { source } : {}),
		...(chat !== undefined ? { chat } : {}),
		...(input.createdBy !== undefined ? { createdBy: input.createdBy } : {}),
	};
	const dir = path.join(root, id);
	fs.mkdirSync(path.join(dir, "revs"), { recursive: true });
	atomicWriteJson(revisionPath(dir, 0), document);
	atomicWriteJson(manifestPath(dir), app);
	return app;
}

/**
 * Append a new revision snapshot (`rev + 1`).
 *
 * The oldest revision is pruned when the app exceeds
 * {@link LIBRARY_APP_VERSIONS_MAX}; its file is removed and a `pinnedRev`
 * pointing at it is cleared so the viewer falls back to the newest revision.
 * Revision numbers keep increasing and are never reused.
 */
export function appendAppRevision(
	id: string,
	snapshot: LibraryRevisionSnapshot,
	opts: LibraryAppAppendOptions = {},
	agentDir?: string,
): LibraryApp {
	const existing = readApp(id, agentDir);
	const dir = appDirectory(existing.id, agentDir);
	const now = opts.now ?? Date.now();
	if (typeof now !== "number" || !Number.isFinite(now)) throw new Error("now must be a finite number");
	const newRev = existing.rev + 1;
	const fallbackSource = normalizeSource(opts.source);
	const { meta, document } = buildRevision(
		{
			...snapshot,
			...(fallbackSource !== undefined && snapshot.source === undefined ? { source: fallbackSource } : {}),
		},
		newRev,
		now,
	);

	const name = opts.name !== undefined ? normalizeLibraryAppName(opts.name) : existing.name;
	const description = opts.description !== undefined ? normalizeDescription(opts.description) : existing.description;
	const source = fallbackSource ?? existing.source;
	const chat = mergeChat(existing.chat, normalizeChat(opts.chat));

	const revisions = [...existing.revisions, meta];
	const pruned: number[] = [];
	let pinnedRev = existing.pinnedRev;
	while (revisions.length > LIBRARY_APP_VERSIONS_MAX) {
		const removed = revisions.shift()!;
		pruned.push(removed.rev);
		if (pinnedRev === removed.rev) pinnedRev = undefined;
	}

	const app: LibraryApp = {
		id: existing.id,
		name,
		...(description !== undefined ? { description } : {}),
		...(existing.ownerBotId !== undefined ? { ownerBotId: existing.ownerBotId } : {}),
		createdAt: existing.createdAt,
		updatedAt: now,
		rev: newRev,
		...(pinnedRev !== undefined ? { pinnedRev } : {}),
		revisions,
		...(source !== undefined ? { source } : {}),
		...(chat !== undefined ? { chat } : {}),
		...(existing.createdBy !== undefined ? { createdBy: existing.createdBy } : {}),
	};

	atomicWriteJson(revisionPath(dir, newRev), document);
	for (const oldRev of pruned) {
		try {
			fs.rmSync(revisionPath(dir, oldRev), { force: true });
		} catch {
			// A missing old document only wastes a little disk; the manifest is authoritative.
		}
	}
	atomicWriteJson(manifestPath(dir), app);
	return app;
}

/** Pin the revision the viewer opens (`null` follows the newest revision). */
export function setAppPinnedRev(id: string, rev: number | null, agentDir?: string): LibraryApp {
	const existing = readApp(id, agentDir);
	if (rev !== null && (!Number.isInteger(rev) || rev < 0)) {
		throw new Error(`Invalid pinned revision: ${String(rev)}`);
	}
	if (rev !== null && !existing.revisions.some(entry => entry.rev === rev)) {
		throw new Error(`Unknown revision ${rev} for app ${existing.id}`);
	}
	const next: LibraryApp = { ...existing };
	if (rev === null) delete next.pinnedRev;
	else next.pinnedRev = rev;
	atomicWriteJson(manifestPath(appDirectory(existing.id, agentDir)), next);
	return next;
}

/** Rename an app and/or change its description (empty description removes it). */
export function renameApp(id: string, patch: LibraryAppRenamePatch, agentDir?: string): LibraryApp {
	if (!isRecord(patch)) throw new Error("renameApp requires a patch object");
	if (patch.name === undefined && patch.description === undefined) {
		throw new Error("renameApp requires a name or description");
	}
	const existing = readApp(id, agentDir);
	const next: LibraryApp = { ...existing };
	if (patch.name !== undefined) next.name = normalizeLibraryAppName(patch.name);
	if (patch.description !== undefined) {
		const description = normalizeDescription(patch.description);
		if (description === undefined) delete next.description;
		else next.description = description;
	}
	atomicWriteJson(manifestPath(appDirectory(existing.id, agentDir)), next);
	return next;
}

/** Delete an app directory including every revision document. */
export function removeApp(id: string, agentDir?: string): void {
	const safeId = assertLibraryAppId(id);
	const dir = appDirectory(safeId, agentDir);
	if (!fs.existsSync(dir)) throw new Error(`Unknown app: ${safeId}`);
	fs.rmSync(dir, { recursive: true, force: false });
}

/**
 * Find the app that already snapshots this artifact for the same owner:
 * `source.cwd + source.dir` compared after path normalization, and
 * `ownerBotId` compared with absent/blank as the same no-owner scope.
 */
export function findAppBySource(
	apps: readonly LibraryApp[],
	source: Pick<LibraryAppSource, "cwd" | "dir">,
	ownerBotId?: string,
): LibraryApp | undefined {
	const cwd = path.resolve(source.cwd);
	const dir = normalizeRelDir(source.dir);
	const owner = ownerBotId?.trim() || undefined;
	return apps.find(app => {
		if (app.source === undefined) return false;
		if (path.resolve(app.source.cwd) !== cwd) return false;
		if (normalizeRelDir(app.source.dir) !== dir) return false;
		return (app.ownerBotId?.trim() || undefined) === owner;
	});
}
