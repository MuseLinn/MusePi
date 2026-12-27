/**
 * Full-install encrypted backup (#W350, OpenMausBot workspace-backup parity).
 *
 * Container (mirrors OMB `server/workspace-backup.ts`):
 *   MAGIC("MUSEBACKUP-1\n") || salt(16) || iv(12) || AES-256-GCM(ciphertext) || tag(16)
 * Key: scrypt(password, salt, 32, {N:131072, r:8, p:1, maxmem:256MiB});
 * password 12..1024 bytes enforced. The header is the GCM AAD, so header
 * tampering and wrong passwords surface as the same authentication
 * failure. Plaintext is a zip: `manifest.json` + `data/**` (the agentDir
 * tree) + optional `crons.json` (the config-root routines file, restored
 * paused). Credentials never enter: exclusion predicate below keeps auth
 * stores, provider keys, token files and runtime junk out by construction,
 * and the staged tree is re-validated against the same predicate.
 *
 * Capability seam:
 * - 输入：RPC backup.fullExport {password} / backup.fullPreview
 *   {base64, password} / backup.fullCommit {id}（FullBackupService）。
 * - 输出：导出文件落 `<agentDir>/.backups/exports/<id>.musebackup` 并回
 *   path+summary（UI 经 fs.readBytes 下载）；preview 回 manifest summary；
 *   commit 只落 pending 标记，替换在下次 daemon 启动、监听前由
 *   applyPendingFullRestore 完成（同 OMB：restore runs before store load）。
 * - 生命周期：export 只读扫描；preview 只写 `.backups/<id>/staged`；
 *   commit 写 pending 标记；apply 在启动时先把当前 agentDir 整份搬到
 *   `.backups/safety-<id>/` 再从 staging 换入，崩溃中途可回滚。
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scrypt } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { strFromU8, strToU8, Unzip, UnzipInflate, UnzipPassThrough, unzipSync, zipSync } from "fflate";

export const FULL_BACKUP_MAGIC = Buffer.from("MUSEBACKUP-1\n");
const HEADER_BYTES = FULL_BACKUP_MAGIC.length + 16 + 12;
const TAG_BYTES = 16;
/** Encrypted file ceiling (also the UI download path's fs.readBytes hard cap). */
export const MAX_FULL_BACKUP_FILE_BYTES = 32 * 1024 * 1024;
/** Plaintext zip ceiling. */
export const MAX_FULL_BACKUP_PLAINTEXT_BYTES = 16 * 1024 * 1024;
export const MAX_FULL_BACKUP_ENTRIES = 100_000;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface FullBackupSummary {
	format: "musepi.full-backup";
	version: 1;
	id: string;
	createdAt: string;
	appVersion: string;
	files: number;
	directories: number;
	bytes: number;
	bots: number;
	groups: number;
	routines: number;
	exclusions: string[];
	warnings: string[];
}

interface ManifestEntry {
	path: string;
	type: "file" | "directory";
	size: number;
	mode: number;
	sha256?: string;
}

export interface FullBackupManifest {
	summary: FullBackupSummary;
	sourceAgentDir: string;
	entries: ManifestEntry[];
}

export const FULL_BACKUP_EXCLUSIONS: string[] = [
	"Saved credentials and tokens are never included: auth stores, provider API keys (models.yml), OAuth/login files, per-bot MCP tokens and webhook secrets, and .env files stay behind. Reconnect accounts on the new device.",
	"Runtime and derived caches (journals, WAL/SHM sidecars, logs, report bundles, file-index.db, models.db, partial attachment uploads, dependency folders) are not transferred; they are recreated on use.",
	"Routines restore paused (enabled flags and next-run times are cleared); review them before re-enabling.",
];

const EXCLUDED_TOP_LEVEL = new Set([".backups", ".sync"]);
const EXCLUDED_SEGMENTS = new Set([
	"node_modules",
	".cache",
	"cache",
	"tmp",
	".tmp",
	"__pycache__",
	".venv",
	"venv",
	"dist",
	"build",
	"logs",
	"reports",
]);
const AUTH_BASENAMES = new Set([
	"models.yml",
	"auth.json",
	"oauth.json",
	"mcp-token",
	"webhook-secret",
	"github-token.json",
	"git-tokens.dpapi",
	"sync-config.json",
	"sync-state.json",
	"sync-secrets.enc",
	"sync-device.key",
]);
const AUTH_SEGMENTS = new Set(["auth", "credentials", "secrets", "oauth", "git-tokens.dpapi", ".sync"]);
/** Derived caches that must stay out of a backup wherever they live (their
 *  canonical home is `cache/`, already excluded by segment, but legacy root
 *  copies and pre-migration installs still exist). */
const DERIVED_CACHE_BASENAMES = ["file-index.db", "models.db"] as const;
const DERIVED_CACHE_SEGMENTS = new Set(["attachment-uploads"]);

/**
 * The exclusion predicate, applied identically at export collection and at
 * staged-restore validation, so a hand-crafted archive cannot smuggle a
 * credential file past review by naming.
 */
export function isFullBackupExcluded(relPath: string): boolean {
	const segments = relPath.split("/");
	const first = segments[0] ?? "";
	if (EXCLUDED_TOP_LEVEL.has(first)) return true;
	const base = segments[segments.length - 1] ?? "";
	if (AUTH_BASENAMES.has(base)) return true;
	if (base.startsWith("agent.db")) return true;
	if (DERIVED_CACHE_BASENAMES.some(name => base === name || base.startsWith(`${name}-`))) return true;
	if (base.startsWith(".env")) return true;
	if (
		/\.(db|sqlite)(-(wal|shm|journal))?$/.test(base) &&
		(base.endsWith("-wal") || base.endsWith("-shm") || base.endsWith("-journal"))
	)
		return true;
	if (
		segments.some(
			segment => EXCLUDED_SEGMENTS.has(segment) || AUTH_SEGMENTS.has(segment) || DERIVED_CACHE_SEGMENTS.has(segment),
		)
	)
		return true;
	return false;
}

function validRelative(p: string): boolean {
	if (!p || p.includes("\\") || p.includes("\0")) return false;
	if (p.startsWith("/") || /^[a-zA-Z]:/.test(p)) return false;
	return p.split("/").every(segment => segment !== "" && segment !== "." && segment !== "..");
}

function passwordKey(password: string, salt: Buffer): Promise<Buffer> {
	if (typeof password !== "string" || password.length < 12 || Buffer.byteLength(password) > 1024) {
		throw new Error("Use a backup password of at least 12 characters (at most 1024 bytes).");
	}
	return new Promise((resolveKey, reject) => {
		scrypt(password, salt, 32, { N: 131_072, r: 8, p: 1, maxmem: 256 * 1024 ** 2 }, (error, key) => {
			if (error) reject(error);
			else resolveKey(key as Buffer);
		});
	});
}

/** Encrypt a plaintext backup zip into the MAGIC||salt||iv||ciphertext||tag container. */
export async function encryptFullBackupArchive(zipBytes: Uint8Array, password: string): Promise<Uint8Array> {
	const salt = randomBytes(16);
	const iv = randomBytes(12);
	const key = await passwordKey(password, salt);
	try {
		const header = Buffer.concat([FULL_BACKUP_MAGIC, salt, iv]);
		const cipher = createCipheriv("aes-256-gcm", key, iv);
		cipher.setAAD(header);
		const ciphertext = Buffer.concat([cipher.update(Buffer.from(zipBytes)), cipher.final()]);
		return new Uint8Array(Buffer.concat([header, ciphertext, cipher.getAuthTag()]));
	} finally {
		key.fill(0);
	}
}

/** Decrypt a container; wrong password and any tampering fail authentication whole. */
export async function decryptFullBackupArchive(bytes: Uint8Array, password: string): Promise<Uint8Array> {
	if (bytes.byteLength < HEADER_BYTES + TAG_BYTES || bytes.byteLength > MAX_FULL_BACKUP_FILE_BYTES) {
		throw new Error("Invalid or oversized backup file.");
	}
	const buf = Buffer.from(bytes);
	const header = buf.subarray(0, HEADER_BYTES);
	if (!header.subarray(0, FULL_BACKUP_MAGIC.length).equals(FULL_BACKUP_MAGIC)) {
		throw new Error("This is not a supported encrypted MusePi backup.");
	}
	const salt = buf.subarray(FULL_BACKUP_MAGIC.length, FULL_BACKUP_MAGIC.length + 16);
	const iv = buf.subarray(FULL_BACKUP_MAGIC.length + 16, HEADER_BYTES);
	const key = await passwordKey(password, Buffer.from(salt));
	try {
		const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv));
		decipher.setAAD(Buffer.from(header));
		decipher.setAuthTag(buf.subarray(buf.length - TAG_BYTES));
		try {
			return new Uint8Array(
				Buffer.concat([decipher.update(buf.subarray(HEADER_BYTES, buf.length - TAG_BYTES)), decipher.final()]),
			);
		} catch {
			throw new Error("The backup password is incorrect, or the backup file is damaged. Nothing was restored.");
		}
	} finally {
		key.fill(0);
	}
}

function sha256Hex(data: Uint8Array): string {
	return createHash("sha256").update(data).digest("hex");
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function backupRoot(agentDir: string): string {
	return path.join(agentDir, ".backups");
}

function jobDir(agentDir: string, id: string): string {
	if (!ID_PATTERN.test(id)) throw new Error("Invalid backup id.");
	return path.join(backupRoot(agentDir), id);
}

function writeJsonFile(filePath: string, value: unknown): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, JSON.stringify(value, null, 2), { mode: 0o600 });
}

function readJsonFile(filePath: string): unknown {
	return JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
}

/** Pause every routine in a crons.json document (restore-side transform). */
export function pauseRoutinesInCronDocument(value: unknown): unknown {
	if (!record(value) || !Array.isArray(value.tasks)) return value;
	const tasks = value.tasks.map(task => {
		if (!record(task)) return task;
		const state: Record<string, unknown> = record(task.state) ? { ...task.state } : {};
		delete state.nextRunAt;
		delete state.lastChatFireAt;
		if (state.lastStatus === "running") delete state.lastStatus;
		return { ...task, enabled: false, state };
	});
	return { ...value, tasks };
}

interface CollectedFile {
	rel: string;
	absolute: string;
	size: number;
}

function collectTree(root: string): { files: CollectedFile[]; directories: string[]; skippedLinks: number } {
	const files: CollectedFile[] = [];
	const directories: string[] = [];
	let skippedLinks = 0;
	const walk = (dir: string, prefix: string): void => {
		const names = fs.readdirSync(dir).sort();
		for (const name of names) {
			const rel = prefix ? `${prefix}/${name}` : name;
			if (isFullBackupExcluded(rel)) continue;
			const absolute = path.join(dir, name);
			const stat = fs.lstatSync(absolute);
			if (stat.isSymbolicLink()) {
				skippedLinks += 1;
				continue;
			}
			if (stat.isDirectory()) {
				directories.push(rel);
				walk(absolute, rel);
			} else if (stat.isFile()) {
				files.push({ rel, absolute, size: stat.size });
			} else {
				throw new Error(`Cannot back up a special file: ${rel}`);
			}
		}
	};
	walk(root, "");
	return { files, directories, skippedLinks };
}

function countRosterDirs(root: string, markerFile: string): number {
	if (!fs.existsSync(root)) return 0;
	let count = 0;
	for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
		if (entry.isDirectory() && fs.existsSync(path.join(root, entry.name, markerFile))) count += 1;
	}
	return count;
}

export interface CreateFullBackupResult {
	id: string;
	path: string;
	summary: FullBackupSummary;
}

/**
 * Collect the agent tree (+ config-root crons.json), build manifest+zip,
 * encrypt, and write `<agentDir>/.backups/exports/<id>.musebackup`.
 * The plaintext never leaves memory; the staging snapshot dir is not kept.
 */
export async function createFullBackup(
	agentDir: string,
	configRoot: string,
	password: string,
	appVersion: string,
): Promise<CreateFullBackupResult> {
	const id = randomUUID();
	const { files, directories, skippedLinks } = collectTree(agentDir);
	let totalBytes = 0;
	const contents = new Map<string, Uint8Array>();
	for (const file of files) {
		totalBytes += file.size;
		if (totalBytes > MAX_FULL_BACKUP_PLAINTEXT_BYTES) {
			throw new Error(`The workspace exceeds the ${MAX_FULL_BACKUP_PLAINTEXT_BYTES}-byte backup limit.`);
		}
		if (files.length > MAX_FULL_BACKUP_ENTRIES) throw new Error("The workspace exceeds the entry backup limit.");
		contents.set(file.rel, new Uint8Array(fs.readFileSync(file.absolute)));
	}
	const cronsPath = path.join(configRoot, "crons.json");
	const hasCrons = fs.existsSync(cronsPath);
	const cronsBytes = hasCrons ? new Uint8Array(fs.readFileSync(cronsPath)) : null;
	if (cronsBytes) {
		totalBytes += cronsBytes.length;
		if (totalBytes > MAX_FULL_BACKUP_PLAINTEXT_BYTES) {
			throw new Error(`The workspace exceeds the ${MAX_FULL_BACKUP_PLAINTEXT_BYTES}-byte backup limit.`);
		}
	}
	let routines = 0;
	if (cronsBytes) {
		try {
			const parsed = JSON.parse(new TextDecoder().decode(cronsBytes)) as { tasks?: unknown };
			if (Array.isArray(parsed.tasks)) routines = parsed.tasks.length;
		} catch {
			// A malformed crons.json still travels byte-for-byte; the count just stays 0.
		}
	}
	const warnings: string[] = [];
	if (skippedLinks > 0)
		warnings.push(`${skippedLinks} symbolic link(s) were omitted; links are recreated by the app.`);
	const entries: ManifestEntry[] = [{ path: "data", type: "directory", size: 0, mode: 0o700 }];
	for (const dir of directories) entries.push({ path: `data/${dir}`, type: "directory", size: 0, mode: 0o700 });
	for (const file of files) {
		entries.push({
			path: `data/${file.rel}`,
			type: "file",
			size: file.size,
			mode: 0o600,
			sha256: sha256Hex(contents.get(file.rel) ?? new Uint8Array(0)),
		});
	}
	if (cronsBytes) {
		entries.push({
			path: "crons.json",
			type: "file",
			size: cronsBytes.length,
			mode: 0o600,
			sha256: sha256Hex(cronsBytes),
		});
	}
	entries.sort((a, b) => a.path.localeCompare(b.path));
	const summary: FullBackupSummary = {
		format: "musepi.full-backup",
		version: 1,
		id,
		createdAt: new Date().toISOString(),
		appVersion,
		files: entries.filter(e => e.type === "file").length,
		directories: entries.filter(e => e.type === "directory").length,
		bytes: totalBytes,
		bots: countRosterDirs(path.join(agentDir, "bots"), "bot.json"),
		groups: countRosterDirs(path.join(agentDir, "groups"), "group.json"),
		routines,
		exclusions: [...FULL_BACKUP_EXCLUSIONS],
		warnings,
	};
	const manifest: FullBackupManifest = { summary, sourceAgentDir: path.resolve(agentDir), entries };
	const zipEntries: Record<string, Uint8Array> = {
		"manifest.json": strToU8(JSON.stringify(manifest)),
		"data/": new Uint8Array(0),
	};
	for (const dir of directories) zipEntries[`data/${dir}/`] = new Uint8Array(0);
	for (const file of files) zipEntries[`data/${file.rel}`] = contents.get(file.rel) ?? new Uint8Array(0);
	if (cronsBytes) zipEntries["crons.json"] = cronsBytes;
	const zipBytes = zipSync(zipEntries, { level: 6 });
	const encrypted = await encryptFullBackupArchive(zipBytes, password);
	const exportsDir = path.join(backupRoot(agentDir), "exports");
	fs.mkdirSync(exportsDir, { recursive: true, mode: 0o700 });
	const filePath = path.join(exportsDir, `${id}.musebackup`);
	fs.writeFileSync(filePath, Buffer.from(encrypted), { mode: 0o600, flag: "wx" });
	return { id, path: filePath, summary };
}

export function fullBackupFileName(createdAt: string): string {
	return `MusePi-${createdAt.slice(0, 10)}.musebackup`;
}

function validateManifest(value: unknown): FullBackupManifest {
	const fail = (message: string): never => {
		throw new Error(message);
	};
	if (!record(value) || !record(value.summary)) fail("Invalid or unsupported backup metadata.");
	// Alias: the never-returning fail() above does not carry the narrowing
	// across the summary extraction for this compiler.
	const doc = value as Record<string, unknown>;
	const summary = doc.summary as Record<string, unknown>;
	if (
		summary.format !== "musepi.full-backup" ||
		summary.version !== 1 ||
		typeof summary.id !== "string" ||
		!ID_PATTERN.test(summary.id) ||
		typeof summary.createdAt !== "string" ||
		!Number.isFinite(Date.parse(summary.createdAt)) ||
		typeof summary.appVersion !== "string" ||
		typeof doc.sourceAgentDir !== "string" ||
		!path.isAbsolute(doc.sourceAgentDir) ||
		doc.sourceAgentDir.length > 4096 ||
		doc.sourceAgentDir.includes("\0") ||
		doc.sourceAgentDir.split(/[\\/]/).some(part => part === "." || part === "..") ||
		Object.keys(doc).some(key => !["summary", "sourceAgentDir", "entries"].includes(key)) ||
		Object.keys(summary).some(
			key =>
				![
					"format",
					"version",
					"id",
					"createdAt",
					"appVersion",
					"files",
					"directories",
					"bytes",
					"bots",
					"groups",
					"routines",
					"exclusions",
					"warnings",
				].includes(key),
		) ||
		!Array.isArray(doc.entries) ||
		doc.entries.length > MAX_FULL_BACKUP_ENTRIES
	) {
		fail("Invalid or unsupported backup metadata.");
	}
	for (const key of ["files", "directories", "bytes", "bots", "groups", "routines"] as const) {
		if (!Number.isSafeInteger(summary[key]) || (summary[key] as number) < 0) fail("Invalid backup summary.");
	}
	for (const key of ["exclusions", "warnings"] as const) {
		if (!Array.isArray(summary[key]) || !(summary[key] as unknown[]).every(item => typeof item === "string")) {
			fail("Invalid backup summary.");
		}
	}
	const names = new Map<string, string>();
	let bytes = 0;
	let files = 0;
	for (const raw of doc.entries as unknown[]) {
		if (
			!record(raw) ||
			typeof raw.path !== "string" ||
			!validRelative(raw.path) ||
			!(raw.path === "crons.json" || raw.path === "data" || raw.path.startsWith("data/")) ||
			isFullBackupExcluded(raw.path.startsWith("data/") ? raw.path.slice(5) : raw.path) ||
			Object.keys(raw).some(key => !["path", "type", "size", "mode", "sha256"].includes(key)) ||
			!["file", "directory"].includes(String(raw.type)) ||
			!Number.isSafeInteger(raw.size) ||
			(raw.size as number) < 0 ||
			![0o600, 0o700].includes(raw.mode as number) ||
			names.has(raw.path.toLowerCase())
		) {
			fail("Unsafe or duplicate backup entry.");
		}
		// The check above has established this shape; alias for the narrowing
		// the closure-returning fail() does not carry across statements.
		const entry = raw as Record<string, unknown>;
		names.set((entry.path as string).toLowerCase(), String(entry.type));
		if (entry.type === "file") {
			if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256))
				fail("A backup file has no valid checksum.");
			bytes += entry.size as number;
			files += 1;
		} else if (entry.size !== 0) {
			fail("A backup directory has an invalid size.");
		}
	}
	if (
		bytes > MAX_FULL_BACKUP_PLAINTEXT_BYTES ||
		bytes !== summary.bytes ||
		files !== summary.files ||
		names.size - files !== summary.directories
	) {
		fail("Backup contents do not match their summary or exceed the limit.");
	}
	for (const entryPath of names.keys()) {
		const parts = entryPath.split("/");
		for (let i = 1; i < parts.length; i++) {
			if (names.get(parts.slice(0, i).join("/")) !== "directory") fail("A backup entry has an unsafe parent.");
		}
	}
	return value as unknown as FullBackupManifest;
}

interface ZipInspection {
	names: Map<string, { type: "file" | "directory"; size: number }>;
	manifestBytes: Uint8Array;
}

/** Streaming first pass over the plaintext zip: names, declared sizes, caps — no extraction yet. */
function inspectFullBackupZip(zipBytes: Uint8Array): ZipInspection {
	const names = new Map<string, { type: "file" | "directory"; size: number }>();
	let manifestBytes: Uint8Array | null = null;
	let declaredTotal = 0;
	let actualTotal = 0;
	let problem = "";
	const unzip = new Unzip(stream => {
		if (problem) return;
		const name = stream.name;
		const isDir = name.endsWith("/");
		const plain = isDir ? name.slice(0, -1) : name;
		const validRoot =
			plain === "manifest.json" || plain === "crons.json" || plain === "data" || plain.startsWith("data/");
		if (
			!validRelative(plain) ||
			!validRoot ||
			names.has(plain.toLowerCase()) ||
			names.size >= MAX_FULL_BACKUP_ENTRIES + 2
		) {
			problem = "The archive contains unsafe, duplicate or unsupported entries.";
			stream.terminate();
			return;
		}
		names.set(plain.toLowerCase(), { type: isDir ? "directory" : "file", size: stream.originalSize ?? 0 });
		declaredTotal += stream.originalSize ?? 0;
		if (declaredTotal > MAX_FULL_BACKUP_PLAINTEXT_BYTES + MAX_MANIFEST_BYTES) {
			problem = "The archive exceeds the extracted size limit.";
			stream.terminate();
			return;
		}
		if (isDir) return;
		const chunks: Uint8Array[] = [];
		const captureManifest = plain === "manifest.json";
		if (captureManifest && (stream.originalSize ?? 0) > MAX_MANIFEST_BYTES) {
			problem = "Invalid backup metadata file.";
			stream.terminate();
			return;
		}
		stream.ondata = (err, chunk, final) => {
			if (err && !problem) problem = err instanceof Error ? err.message : String(err);
			if (chunk) {
				actualTotal += chunk.length;
				if (actualTotal > MAX_FULL_BACKUP_PLAINTEXT_BYTES + MAX_MANIFEST_BYTES) {
					problem = "The archive exceeds the extracted size limit.";
					stream.terminate();
					return;
				}
				if (captureManifest) chunks.push(chunk);
			}
			if (final && captureManifest && !problem) manifestBytes = concatBytes(chunks);
		};
		stream.start();
	});
	unzip.register(UnzipInflate);
	unzip.register(UnzipPassThrough);
	unzip.push(zipBytes, true);
	if (problem) throw new Error(problem);
	if (names.get("manifest.json")?.type !== "file" || manifestBytes === null) {
		throw new Error("The archive has no backup manifest.");
	}
	for (const entryPath of names.keys()) {
		const parts = entryPath.split("/");
		for (let i = 1; i < parts.length; i++) {
			if (names.get(parts.slice(0, i).join("/"))?.type !== "directory") {
				throw new Error("An archive entry has an unsafe parent.");
			}
		}
	}
	return { names: new Map([...names].map(([k, v]) => [k, v])), manifestBytes };
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
	const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out;
}

function validateStagedDirectory(stagedDir: string, inspection: ZipInspection): FullBackupManifest {
	const manifest = validateManifest(JSON.parse(strFromU8(inspection.manifestBytes)) as unknown);
	const declared = new Map(manifest.entries.map(entry => [entry.path.toLowerCase(), entry]));
	if (inspection.names.size !== manifest.entries.length + 1) {
		throw new Error("Archive entries do not match the backup manifest.");
	}
	for (const [name, info] of inspection.names) {
		if (name === "manifest.json") continue;
		const entry = declared.get(name);
		if (!entry || info.type !== (entry.type === "file" ? "file" : "directory") || info.size !== entry.size) {
			throw new Error("Archive contents do not match the backup manifest.");
		}
	}
	// Every staged file must be declared, regular, sized and checksummed as promised.
	const checkDir = (dir: string, prefix: string): void => {
		for (const name of fs.readdirSync(dir).sort()) {
			const rel = prefix ? `${prefix}/${name}` : name;
			const absolute = path.join(dir, name);
			const stat = fs.lstatSync(absolute);
			if (stat.isSymbolicLink()) throw new Error("Staged backup contains a symbolic link.");
			if (stat.isDirectory()) {
				if (!declared.has(rel.toLowerCase()))
					throw new Error("Staged backup contains files absent from its manifest.");
				checkDir(absolute, rel);
			} else if (stat.isFile()) {
				const entry = declared.get(rel.toLowerCase());
				if (entry?.type !== "file" || entry.size !== stat.size) {
					throw new Error("Staged backup files do not match the backup manifest.");
				}
				if (sha256Hex(new Uint8Array(fs.readFileSync(absolute))) !== entry.sha256) {
					throw new Error("A backup file failed its checksum.");
				}
			} else {
				throw new Error("Staged backup contains a special file.");
			}
		}
	};
	const dataDir = path.join(stagedDir, "data");
	if (fs.existsSync(dataDir)) checkDir(dataDir, "data");
	const bots = countRosterDirs(path.join(dataDir, "bots"), "bot.json");
	const groups = countRosterDirs(path.join(dataDir, "groups"), "group.json");
	if (bots !== manifest.summary.bots || groups !== manifest.summary.groups) {
		throw new Error("The backup roster does not match its summary.");
	}
	let routines = 0;
	const stagedCronsPath = path.join(stagedDir, "crons.json");
	const cronsEntry = declared.get("crons.json");
	if (cronsEntry) {
		if (!fs.existsSync(stagedCronsPath)) throw new Error("Staged backup is missing its crons.json.");
		const bytes = new Uint8Array(fs.readFileSync(stagedCronsPath));
		if (bytes.length !== cronsEntry.size || sha256Hex(bytes) !== cronsEntry.sha256) {
			throw new Error("Staged backup crons.json does not match the manifest.");
		}
		const parsed = readJsonFile(stagedCronsPath) as { tasks?: unknown };
		if (Array.isArray(parsed.tasks)) routines = parsed.tasks.length;
	}
	if (routines !== manifest.summary.routines) throw new Error("The backup routines do not match the backup summary.");
	return manifest;
}

function parseSemver(value: string): [number, number, number] | null {
	const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(value.trim());
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export interface StagedFullBackup {
	id: string;
	summary: FullBackupSummary;
}

/**
 * Decrypt + inspect + extract into `.backups/<id>/staged`, validate the
 * manifest against the staged tree, and gate on app version. Nothing in
 * the live tree is touched; the job dir is removed on any failure.
 */
export async function stageFullBackup(
	agentDir: string,
	encryptedBytes: Uint8Array,
	password: string,
	currentAppVersion: string,
): Promise<StagedFullBackup> {
	const id = randomUUID();
	const jobDirectory = jobDir(agentDir, id);
	const stagedDir = path.join(jobDirectory, "staged");
	try {
		const zipBytes = await decryptFullBackupArchive(encryptedBytes, password);
		const inspection = inspectFullBackupZip(zipBytes);
		const extracted = unzipSync(zipBytes);
		fs.mkdirSync(stagedDir, { recursive: true, mode: 0o700 });
		for (const [name, bytes] of Object.entries(extracted)) {
			const target = path.join(stagedDir, ...name.split("/"));
			if (name.endsWith("/")) {
				fs.mkdirSync(target, { recursive: true, mode: 0o700 });
			} else {
				fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
				fs.writeFileSync(target, Buffer.from(bytes), { mode: 0o600 });
			}
		}
		const manifest = validateStagedDirectory(stagedDir, inspection);
		const backupVersion = parseSemver(manifest.summary.appVersion);
		const currentVersion = parseSemver(currentAppVersion);
		if (backupVersion && currentVersion) {
			for (let i = 0; i < 3; i++) {
				if (backupVersion[i]! > currentVersion[i]!) {
					throw new Error("This backup was made by a newer MusePi version. Update the app before restoring it.");
				}
				if (backupVersion[i]! < currentVersion[i]!) break;
			}
		}
		writeJsonFile(path.join(jobDirectory, "ready.json"), { id, summary: manifest.summary });
		return { id, summary: manifest.summary };
	} catch (error) {
		fs.rmSync(jobDirectory, { recursive: true, force: true });
		throw error;
	}
}

export function readStagedFullBackup(agentDir: string, id: string): { id: string; summary: FullBackupSummary } {
	const directory = jobDir(agentDir, id);
	const ready = readJsonFile(path.join(directory, "ready.json")) as { id?: unknown; summary?: FullBackupSummary };
	if (!record(ready) || ready.id !== id || !record(ready.summary))
		throw new Error("This backup is not ready to restore.");
	validateManifest(readJsonFile(path.join(directory, "staged", "manifest.json")));
	return { id, summary: ready.summary };
}

interface RestoreJournal {
	id: string;
	phase: "prepared" | "applying" | "committed" | "rolled-back";
	/** Top-level agentDir names moved out to the safety copy. */
	existing: string[];
	/** Top-level names moved in from the staged tree. */
	incoming: string[];
	/** Whether a live crons.json existed before the swap. */
	cronsExisted: boolean;
}

function readRestoreJournal(filePath: string): RestoreJournal {
	const value = readJsonFile(filePath) as RestoreJournal;
	const namesOk = (names: unknown): names is string[] =>
		Array.isArray(names) &&
		names.every(
			name =>
				typeof name === "string" &&
				name.length > 0 &&
				!name.includes("/") &&
				!name.includes("\\") &&
				name !== "." &&
				name !== "..",
		) &&
		new Set(names).size === names.length;
	if (
		!record(value) ||
		typeof value.id !== "string" ||
		!ID_PATTERN.test(value.id) ||
		!["prepared", "applying", "committed", "rolled-back"].includes(String(value.phase)) ||
		!namesOk(value.existing) ||
		!namesOk(value.incoming) ||
		typeof value.cronsExisted !== "boolean"
	) {
		throw new Error("Invalid restore recovery journal. Original data was preserved; recovery needs attention.");
	}
	return value;
}

function writeRestoreJournal(filePath: string, journal: RestoreJournal): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, JSON.stringify(journal), { mode: 0o600 });
}

/**
 * Mark a staged backup as the pending restore. No data moves yet: the
 * swap happens in applyPendingFullRestore at the next daemon start,
 * before any session or settings load (the OMB ordering).
 */
export function commitFullRestore(
	agentDir: string,
	id: string,
): { id: string; restartRequired: true; summary: FullBackupSummary } {
	const root = backupRoot(agentDir);
	if (fs.existsSync(path.join(root, "pending-restore.json"))) {
		throw new Error("A full restore is already waiting for restart.");
	}
	if (fs.existsSync(path.join(root, `safety-${id}`))) {
		throw new Error(
			"This restore was already attempted. Preview the backup again to create a fresh restore attempt.",
		);
	}
	const { summary } = readStagedFullBackup(agentDir, id);
	writeRestoreJournal(path.join(jobDir(agentDir, id), "restore-journal.json"), {
		id,
		phase: "prepared",
		existing: [],
		incoming: [],
		cronsExisted: false,
	});
	writeJsonFile(path.join(root, "pending-restore.json"), { id });
	return { id, restartRequired: true, summary };
}

/**
 * Roll a partial swap back to the safety copy, per journaled top-level
 * names (the OMB existing/incoming shape): incoming names move aside into
 * the job dir (never deleted), safety originals move back. Names the swap
 * had not reached yet are already in place and are left alone.
 */
function rollbackFullRestore(agentDir: string, configRoot: string, journal: RestoreJournal): void {
	const { id } = journal;
	const root = backupRoot(agentDir);
	const safetyCurrent = path.join(root, `safety-${id}`, "current");
	const asideDir = path.join(jobDir(agentDir, id), "rolled-aside");
	fs.mkdirSync(asideDir, { recursive: true, mode: 0o700 });
	for (const name of journal.incoming) {
		const live = path.join(agentDir, name);
		if (!fs.existsSync(live)) continue;
		const aside = path.join(asideDir, name);
		fs.rmSync(aside, { recursive: true, force: true });
		fs.renameSync(live, aside);
	}
	for (const name of journal.existing) {
		const original = path.join(safetyCurrent, name);
		if (!fs.existsSync(original)) continue;
		const live = path.join(agentDir, name);
		if (fs.existsSync(live))
			throw new Error("Restore rollback found conflicting files. Both copies are preserved for recovery.");
		fs.renameSync(original, live);
	}
	const safetyCrons = path.join(root, `safety-${id}`, "crons.json");
	const liveCrons = path.join(configRoot, "crons.json");
	if (journal.cronsExisted) {
		if (!fs.existsSync(safetyCrons)) throw new Error("Restore rollback is missing its safety crons.json.");
		fs.mkdirSync(path.dirname(liveCrons), { recursive: true });
		fs.rmSync(liveCrons, { force: true });
		fs.renameSync(safetyCrons, liveCrons);
	} else if (fs.existsSync(liveCrons)) {
		fs.renameSync(liveCrons, path.join(jobDir(agentDir, id), "crons-rolled-aside.json"));
	}
	writeRestoreJournal(path.join(jobDir(agentDir, id), "restore-journal.json"), { ...journal, phase: "rolled-back" });
	fs.rmSync(path.join(root, "pending-restore.json"), { force: true });
}

/**
 * Startup application of a committed restore. No marker → no-op. A
 * committed journal means the swap finished in a previous boot and only
 * the marker cleanup was lost — keep the new tree. An applying/prepared
 * journal means the swap never completed here: roll back to the safety
 * copy so the daemon always boots a coherent tree.
 */
export function applyPendingFullRestore(agentDir: string, configRoot: string): { applied: boolean } {
	const root = backupRoot(agentDir);
	const markerPath = path.join(root, "pending-restore.json");
	if (!fs.existsSync(markerPath)) return { applied: false };
	const marker = readJsonFile(markerPath) as { id?: unknown };
	if (!record(marker) || typeof marker.id !== "string" || !ID_PATTERN.test(marker.id)) {
		throw new Error("Invalid pending restore marker. Original data was preserved; recovery needs attention.");
	}
	const id = marker.id;
	const journalPath = path.join(jobDir(agentDir, id), "restore-journal.json");
	const journal = readRestoreJournal(journalPath);
	if (journal.phase === "committed") {
		fs.rmSync(markerPath, { force: true });
		return { applied: true };
	}
	if (journal.phase === "rolled-back") {
		fs.rmSync(markerPath, { force: true });
		return { applied: false };
	}
	// prepared/applying: perform (or redo) the swap from safety, or roll back a partial one.
	const safetyDir = path.join(root, `safety-${id}`);
	const stagedDir = path.join(jobDir(agentDir, id), "staged");
	const liveCrons = path.join(configRoot, "crons.json");
	let activeJournal: RestoreJournal = journal;
	if (journal.phase === "applying") {
		rollbackFullRestore(agentDir, configRoot, journal);
		return { applied: false };
	}
	try {
		// prepared → applying: journal the exact top-level swap sets FIRST,
		// then move originals out (preserved names stay: destination
		// credentials survive a restore untouched, the OMB preserved rule),
		// then move the staged tree in. A crash anywhere between the moves
		// is recoverable from the journal + safety copy.
		const existing = fs
			.readdirSync(agentDir)
			.filter(name => name !== ".backups" && !isFullBackupExcluded(name))
			.sort();
		const incoming = fs.readdirSync(path.join(stagedDir, "data")).sort();
		const applying: RestoreJournal = {
			id,
			phase: "applying",
			existing,
			incoming,
			cronsExisted: fs.existsSync(liveCrons),
		};
		const safetyCurrent = path.join(safetyDir, "current");
		fs.mkdirSync(safetyCurrent, { recursive: true, mode: 0o700 });
		writeRestoreJournal(journalPath, applying);
		activeJournal = applying;
		for (const name of existing) {
			fs.renameSync(path.join(agentDir, name), path.join(safetyCurrent, name));
		}
		if (applying.cronsExisted) fs.renameSync(liveCrons, path.join(safetyDir, "crons.json"));
		for (const name of incoming) {
			fs.renameSync(path.join(stagedDir, "data", name), path.join(agentDir, name));
		}
		const stagedCrons = path.join(stagedDir, "crons.json");
		if (fs.existsSync(stagedCrons)) {
			const paused = pauseRoutinesInCronDocument(readJsonFile(stagedCrons));
			fs.mkdirSync(path.dirname(liveCrons), { recursive: true });
			fs.writeFileSync(liveCrons, JSON.stringify(paused, null, 2), { mode: 0o600 });
		}
		writeRestoreJournal(journalPath, { ...applying, phase: "committed" });
		fs.rmSync(markerPath, { force: true });
		return { applied: true };
	} catch (error) {
		// Best-effort rollback to the safety copy. A successful rollback boots
		// the old tree (marker cleared by rollbackFullRestore) rather than
		// trapping every later start on a restore that deterministically
		// fails; a failed rollback keeps both copies for manual recovery.
		try {
			rollbackFullRestore(agentDir, configRoot, activeJournal);
			return { applied: false };
		} catch {
			throw error;
		}
	}
}
