/**
 * `musepi doctor --data` — read-only diagnostics for the active agent data
 * directory.
 *
 * The scan never writes inside the data directory: directory sizes and
 * modification times come from `lstat`/`readdir`, and SQLite integrity checks
 * run on throwaway snapshots in the OS temp directory (SQLite creates `-shm`
 * / `-wal` sidecars even when a WAL database is opened read-only, which would
 * otherwise violate the read-only contract).
 *
 * Every top-level item is classified into one lifecycle category and checked
 * for anomalies: unreadable entries, corrupt SQLite databases, stale caches,
 * empty directories, `-tmp-*` session directories and WAL size / last-write
 * time. Derived caches still sitting at their pre-`cache/` location are
 * flagged as legacy so the next access can migrate them safely.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getAgentCacheDir, getAgentDir, getFileIndexDbPath, getModelDbPath } from "@musepi/pi-utils";
import { verifySqliteDatabase } from "@musepi/pi-utils/sqlite-verify";

export type DataCategory = "data" | "state" | "cache" | "config" | "credential" | "unknown";

export type DataDoctorSeverity = "info" | "warning" | "error";

export type DataDoctorAnomalyCode =
	| "agent-dir-missing"
	| "unreadable"
	| "corrupt-db"
	| "stale-cache"
	| "empty-directory"
	| "tmp-session"
	| "wal"
	| "orphan-sidecar"
	| "legacy-cache-location";

export interface DataDoctorAnomaly {
	code: DataDoctorAnomalyCode;
	severity: DataDoctorSeverity;
	message: string;
	/** Path relative to the data directory (or the data directory itself). */
	path?: string;
}

export interface DataDoctorSessionsSummary {
	totalEntries: number;
	tmpCount: number;
	tmpBytes: number;
	tmpNames: string[];
}

export interface DataDoctorEntry {
	name: string;
	kind: "file" | "directory" | "symlink" | "other";
	category: DataCategory;
	/** Total bytes on disk, including a database's `-wal`/`-shm`/`-journal` sidecars. */
	bytes: number;
	modifiedAt: string | null;
	fileCount: number;
	dirCount: number;
	/** SQLite `-wal` sidecar bytes (0 when there is none). */
	walBytes: number;
	/** Last write time of the SQLite `-wal` sidecar, when present. */
	walLastWriteAt: string | null;
	/** SQLite quick-check verdict for database files; null for non-databases. */
	sqlite: "ok" | "corrupt" | "unreadable" | null;
	/** Populated for the top-level `sessions` directory. */
	sessions?: DataDoctorSessionsSummary;
	anomalies: DataDoctorAnomaly[];
}

export interface DataDoctorReport {
	format: "musepi.data-doctor";
	version: 1;
	generatedAt: string;
	readOnly: true;
	agentDir: string;
	cacheDir: string;
	exists: boolean;
	totals: {
		entries: number;
		bytes: number;
		anomalies: number;
		byCategory: Record<DataCategory, number>;
	};
	entries: DataDoctorEntry[];
	anomalies: Array<DataDoctorAnomaly & { entry: string }>;
}

export interface DataDoctorOptions {
	now?: () => number;
}

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");
const SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"] as const;
const STALE_CACHE_MS = 30 * 24 * 60 * 60 * 1000;
const STALE_MODELS_CACHE_MS = 24 * 60 * 60 * 1000;
const LARGE_WAL_BYTES = 16 * 1024 * 1024;

const CREDENTIAL_NAMES = new Set([
	".master.key",
	"mcp-oauth.key",
	"connectors",
	"credentials",
	"credentials.json",
	"auth.json",
	"oauth.json",
	"secrets.json",
	"github-token.json",
	"git-tokens.dpapi",
]);
const CONFIG_NAMES = new Set([
	"config.yml",
	"config.yaml",
	"models.yml",
	"models.yaml",
	"bot-sections.json",
	"ssh.json",
	"reactions.json",
	"reaction-notes.json",
	"kimi-device-id",
	"mcp.json",
	"git-accounts.json",
	"keybindings.json",
	"settings.json",
]);
const DATA_NAMES = new Set([
	"sessions",
	"blobs",
	"bots",
	"groups",
	"memories",
	"notes",
	"voice",
	"workspace",
	"agent.db",
	"approval-audit.db",
	"archive",
	"data",
	"skills",
	"themes",
	"tools",
	"commands",
	"prompts",
	"modules",
	"archives",
	"helpers",
	"channels",
	"cli-connectors",
]);
const STATE_NAMES = new Set([
	"state",
	"history.db",
	"usage.db",
	"terminal-sessions",
	"last-changelog-version",
	"stt-history.jsonl",
	"hindsight-outbox",
	"logs",
	"reports",
	"omp-crash.log",
	"musepi-debug.log",
]);
const CACHE_NAMES = new Set(["cache", "file-index.db", "models.db", "attachment-uploads"]);
const LEGACY_CACHE_NAMES = new Set(["file-index.db", "models.db", "attachment-uploads"]);

const CATEGORY_ORDER: DataCategory[] = ["data", "state", "cache", "config", "credential", "unknown"];

/** Lifecycle classification for a top-level agent-dir item. */
export function classifyDataEntry(name: string): DataCategory {
	if (CREDENTIAL_NAMES.has(name) || name.startsWith(".env")) return "credential";
	if (CONFIG_NAMES.has(name)) return "config";
	if (DATA_NAMES.has(name)) return "data";
	if (STATE_NAMES.has(name)) return "state";
	if (CACHE_NAMES.has(name)) return "cache";
	return "unknown";
}

/** True for files that carry SQLite database contents (`*.db`, `*.sqlite`). */
export function isSqliteDatabaseName(name: string): boolean {
	const lower = name.toLowerCase();
	return (lower.endsWith(".db") || lower.endsWith(".sqlite")) && !SIDECAR_SUFFIXES.some(s => lower.endsWith(s));
}

function errorCode(error: unknown): string {
	return (error as NodeJS.ErrnoException | undefined)?.code ?? "ERROR";
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isoOrNull(ms: number | null): string | null {
	return ms === null || !Number.isFinite(ms) ? null : new Date(ms).toISOString();
}

/** Human-readable byte size (1024-based). */
export function formatDoctorBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
	const units = ["B", "KB", "MB", "GB", "TB"];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function formatDoctorTime(iso: string | null): string {
	if (!iso) return "—";
	return iso.replace("T", " ").slice(0, 16);
}

interface TreeWalk {
	bytes: number;
	files: number;
	dirs: number;
	latestMs: number | null;
	unreadable: Array<{ path: string; message: string }>;
}

function walkTree(root: string, relRoot: string): TreeWalk {
	const result: TreeWalk = { bytes: 0, files: 0, dirs: 0, latestMs: null, unreadable: [] };
	const bumpLatest = (ms: number): void => {
		if (!Number.isFinite(ms)) return;
		if (result.latestMs === null || ms > result.latestMs) result.latestMs = ms;
	};
	const visit = (dir: string, rel: string, depth: number): void => {
		if (depth > 32) {
			result.unreadable.push({ path: rel, message: "directory nesting exceeds depth limit" });
			return;
		}
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch (error) {
			result.unreadable.push({ path: rel, message: `${errorCode(error)}: ${errorText(error)}` });
			return;
		}
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			const relChild = `${rel}/${entry.name}`;
			let stat: fs.Stats;
			try {
				stat = fs.lstatSync(full);
			} catch (error) {
				result.unreadable.push({ path: relChild, message: `${errorCode(error)}: ${errorText(error)}` });
				continue;
			}
			bumpLatest(stat.mtimeMs);
			if (stat.isSymbolicLink()) {
				// Junctions/symlinks are followed for size accounting, but a broken link is an anomaly.
				try {
					const target = fs.statSync(full);
					if (target.isDirectory()) {
						result.dirs += 1;
						visit(full, relChild, depth + 1);
					} else if (target.isFile()) {
						result.files += 1;
						result.bytes += target.size;
						bumpLatest(target.mtimeMs);
					}
				} catch (error) {
					result.unreadable.push({ path: relChild, message: `${errorCode(error)}: ${errorText(error)}` });
				}
				continue;
			}
			if (stat.isDirectory()) {
				result.dirs += 1;
				visit(full, relChild, depth + 1);
			} else if (stat.isFile()) {
				result.files += 1;
				result.bytes += stat.size;
			}
		}
	};
	visit(root, relRoot, 0);
	return result;
}

function hasSqliteHeader(filePath: string): boolean {
	let fd: number | undefined;
	try {
		fd = fs.openSync(filePath, "r");
		const header = Buffer.alloc(SQLITE_HEADER.length);
		const read = fs.readSync(fd, header, 0, header.length, 0);
		return read === header.length && header.equals(SQLITE_HEADER);
	} catch {
		return false;
	} finally {
		if (fd !== undefined) {
			try {
				fs.closeSync(fd);
			} catch {
				// already closed
			}
		}
	}
}

/** Integrity-check a SQLite file via a temp snapshot so the data dir stays untouched. */
function checkSqliteIntegrity(filePath: string): "ok" | "corrupt" | "unreadable" {
	try {
		const header = hasSqliteHeader(filePath);
		if (!header) return "corrupt";
		const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-data-doctor-"));
		try {
			const snapshot = path.join(tempRoot, "snapshot.db");
			fs.copyFileSync(filePath, snapshot);
			// Copy the WAL so uncheckpointed rows are part of the snapshot; omit
			// `-shm` (SQLite rebuilds it from the WAL in the temp dir).
			const walPath = `${filePath}-wal`;
			if (fs.existsSync(walPath)) fs.copyFileSync(walPath, `${snapshot}-wal`);
			return verifySqliteDatabase(snapshot) ? "ok" : "corrupt";
		} finally {
			try {
				fs.rmSync(tempRoot, { recursive: true, force: true });
			} catch {
				// best-effort temp cleanup
			}
		}
	} catch {
		return "unreadable";
	}
}

function anomaly(
	code: DataDoctorAnomalyCode,
	severity: DataDoctorSeverity,
	message: string,
	relPath?: string,
): DataDoctorAnomaly {
	return { code, severity, message, ...(relPath ? { path: relPath } : {}) };
}

function sidecarFor(name: string): { main: string; suffix: string } | null {
	for (const suffix of SIDECAR_SUFFIXES) {
		if (name.endsWith(suffix) && name.length > suffix.length) {
			return { main: name.slice(0, -suffix.length), suffix };
		}
	}
	return null;
}

function scanSessionsSummary(sessionsDir: string, entries: DataDoctorEntry): void {
	const summary: DataDoctorSessionsSummary = { totalEntries: 0, tmpCount: 0, tmpBytes: 0, tmpNames: [] };
	let children: fs.Dirent[] = [];
	try {
		children = fs.readdirSync(sessionsDir, { withFileTypes: true });
	} catch {
		entries.anomalies.push(anomaly("unreadable", "error", "cannot list the sessions directory", "sessions"));
	}
	for (const child of children) {
		summary.totalEntries += 1;
		if (!child.name.startsWith("-tmp-")) continue;
		summary.tmpCount += 1;
		if (summary.tmpNames.length < 50) summary.tmpNames.push(child.name);
		const full = path.join(sessionsDir, child.name);
		let stat: fs.Stats;
		try {
			stat = fs.lstatSync(full);
		} catch {
			continue;
		}
		if (stat.isDirectory()) {
			summary.tmpBytes += walkTree(full, `sessions/${child.name}`).bytes;
		} else if (stat.isFile()) {
			summary.tmpBytes += stat.size;
		}
	}
	entries.sessions = summary;
	if (summary.tmpCount > 0) {
		entries.anomalies.push(
			anomaly(
				"tmp-session",
				"warning",
				`${summary.tmpCount} 个 -tmp-* 会话条目（${formatDoctorBytes(summary.tmpBytes)}）；可用 musepi gc --tmp-sessions --apply 归档非活跃旧目录`,
				"sessions",
			),
		);
	}
}

/** Inspect the canonical derived-cache children (`cache/models.db`,
 *  `cache/file-index.db`, `cache/attachment-uploads`) for staleness and
 *  corruption; anomalies attach to the top-level `cache` entry with a
 *  relative `path`. */
function scanCacheChildren(cacheDir: string, nowMs: number, entry: DataDoctorEntry): void {
	const databases: Array<{ rel: string; staleMs: number }> = [
		{ rel: "models.db", staleMs: STALE_MODELS_CACHE_MS },
		{ rel: "file-index.db", staleMs: STALE_CACHE_MS },
	];
	for (const probe of databases) {
		const full = path.join(cacheDir, probe.rel);
		let stat: fs.Stats;
		try {
			stat = fs.statSync(full);
		} catch {
			continue;
		}
		if (!stat.isFile()) continue;
		const verdict = checkSqliteIntegrity(full);
		if (verdict !== "ok") {
			entry.anomalies.push(
				anomaly(
					"corrupt-db",
					"error",
					verdict === "unreadable"
						? "cannot read SQLite database for integrity check"
						: "SQLite database failed quick integrity check",
					`cache/${probe.rel}`,
				),
			);
		}
		const age = nowMs - stat.mtimeMs;
		if (age > probe.staleMs) {
			const days = Math.floor(age / (24 * 60 * 60 * 1000));
			entry.anomalies.push(
				anomaly(
					"stale-cache",
					"warning",
					`cache has not changed for ${days} day(s) (threshold ${Math.round(probe.staleMs / (24 * 60 * 60 * 1000))} day(s)); safe to rebuild`,
					`cache/${probe.rel}`,
				),
			);
		}
	}
	const uploadsDir = path.join(cacheDir, "attachment-uploads");
	try {
		const stat = fs.statSync(uploadsDir);
		if (stat.isDirectory() && nowMs - stat.mtimeMs > STALE_CACHE_MS) {
			const days = Math.floor((nowMs - stat.mtimeMs) / (24 * 60 * 60 * 1000));
			entry.anomalies.push(
				anomaly(
					"stale-cache",
					"warning",
					`partial-upload temp directory has not changed for ${days} day(s) (threshold 30 day(s)); leftover uploads can be discarded`,
					"cache/attachment-uploads",
				),
			);
		}
	} catch {
		// no upload temp dir yet
	}
}

/** Build the read-only doctor report for an agent data directory. */
export function buildDataDoctorReport(agentDirOverride?: string, options: DataDoctorOptions = {}): DataDoctorReport {
	const nowMs = (options.now ?? Date.now)();
	const agentDir = agentDirOverride ?? getAgentDir();
	const cacheDir = getAgentCacheDir(agentDirOverride);
	const byCategory: Record<DataCategory, number> = {
		data: 0,
		state: 0,
		cache: 0,
		config: 0,
		credential: 0,
		unknown: 0,
	};
	const entries: DataDoctorEntry[] = [];
	const reportAnomalies: Array<DataDoctorAnomaly & { entry: string }> = [];

	let topNames: string[] = [];
	let exists = false;
	try {
		const stat = fs.statSync(agentDir);
		exists = stat.isDirectory();
		if (exists) topNames = fs.readdirSync(agentDir);
	} catch {
		exists = false;
	}
	if (!exists) {
		const missing = anomaly(
			"agent-dir-missing",
			"error",
			`data directory does not exist or is not a directory: ${agentDir}`,
		);
		return {
			format: "musepi.data-doctor",
			version: 1,
			generatedAt: new Date(nowMs).toISOString(),
			readOnly: true,
			agentDir,
			cacheDir,
			exists: false,
			totals: { entries: 0, bytes: 0, anomalies: 1, byCategory },
			entries: [],
			anomalies: [{ ...missing, entry: "" }],
		};
	}

	const nameSet = new Set(topNames);
	const groupedSidecars = new Map<string, string[]>();
	const standalone: string[] = [];
	for (const name of topNames) {
		const sidecar = sidecarFor(name);
		if (sidecar && nameSet.has(sidecar.main)) {
			const list = groupedSidecars.get(sidecar.main) ?? [];
			list.push(name);
			groupedSidecars.set(sidecar.main, list);
			continue;
		}
		standalone.push(name);
	}

	for (const name of standalone) {
		const full = path.join(agentDir, name);
		const category = classifyDataEntry(name);
		const sidecars = groupedSidecars.get(name) ?? [];
		const entry: DataDoctorEntry = {
			name,
			kind: "other",
			category,
			bytes: 0,
			modifiedAt: null,
			fileCount: 0,
			dirCount: 0,
			walBytes: 0,
			walLastWriteAt: null,
			sqlite: null,
			anomalies: [],
		};
		let stat: fs.Stats;
		try {
			stat = fs.lstatSync(full);
		} catch (error) {
			entry.kind = "other";
			entry.anomalies.push(
				anomaly("unreadable", "error", `cannot stat entry: ${errorCode(error)}: ${errorText(error)}`, name),
			);
			entries.push(entry);
			continue;
		}
		let latestMs: number | null = stat.mtimeMs;
		if (stat.isSymbolicLink()) {
			entry.kind = "symlink";
			let target: fs.Stats;
			try {
				target = fs.statSync(full);
			} catch (error) {
				entry.anomalies.push(
					anomaly("unreadable", "error", `broken symlink: ${errorCode(error)}: ${errorText(error)}`, name),
				);
				entries.push(entry);
				continue;
			}
			if (target.isDirectory()) {
				const walk = walkTree(full, name);
				entry.kind = "directory";
				entry.bytes = walk.bytes;
				entry.fileCount = walk.files;
				entry.dirCount = walk.dirs;
				if (walk.latestMs !== null) latestMs = Math.max(latestMs, walk.latestMs);
				pushUnreadable(entry, name, walk.unreadable);
			} else if (target.isFile()) {
				entry.kind = "file";
				entry.bytes = target.size;
				entry.fileCount = 1;
				latestMs = Math.max(latestMs, target.mtimeMs);
			}
		} else if (stat.isDirectory()) {
			entry.kind = "directory";
			const walk = walkTree(full, name);
			entry.bytes = walk.bytes;
			entry.fileCount = walk.files;
			entry.dirCount = walk.dirs;
			if (walk.latestMs !== null) latestMs = Math.max(latestMs, walk.latestMs);
			pushUnreadable(entry, name, walk.unreadable);
			let directChildren: fs.Dirent[] = [];
			try {
				directChildren = fs.readdirSync(full, { withFileTypes: true });
			} catch {
				// already reported through walkTree
			}
			if (directChildren.length === 0) {
				entry.anomalies.push(anomaly("empty-directory", "info", "directory is empty", name));
			}
		} else if (stat.isFile()) {
			entry.kind = "file";
			entry.bytes = stat.size;
			entry.fileCount = 1;
		}

		// Group this item's SQLite sidecars into the item's byte total + WAL fields.
		if (entry.kind === "file") {
			for (const sidecarName of sidecars) {
				let sidecarStat: fs.Stats;
				try {
					sidecarStat = fs.lstatSync(path.join(agentDir, sidecarName));
				} catch {
					continue;
				}
				entry.bytes += sidecarStat.size;
				latestMs = Math.max(latestMs, sidecarStat.mtimeMs);
				if (sidecarName.endsWith("-wal")) {
					entry.walBytes += sidecarStat.size;
					const iso = isoOrNull(sidecarStat.mtimeMs);
					if (entry.walLastWriteAt === null || iso! > entry.walLastWriteAt) entry.walLastWriteAt = iso;
				}
			}
		}

		// Orphan sidecar (`-wal`/`-shm`/`-journal` with no main database beside it).
		const orphanSidecar = sidecarFor(name);
		if (orphanSidecar && !nameSet.has(orphanSidecar.main)) {
			entry.anomalies.push(
				anomaly(
					"orphan-sidecar",
					"warning",
					`SQLite ${orphanSidecar.suffix} sidecar without ${orphanSidecar.main}`,
					name,
				),
			);
			if (orphanSidecar.suffix === "-wal") {
				entry.walBytes = entry.bytes;
				entry.walLastWriteAt = isoOrNull(stat.mtimeMs);
			}
		}

		// SQLite integrity check (temp snapshot; the data dir is never written).
		if (entry.kind === "file" && isSqliteDatabaseName(name)) {
			const verdict = checkSqliteIntegrity(full);
			entry.sqlite = verdict;
			if (verdict !== "ok") {
				entry.anomalies.push(
					anomaly(
						"corrupt-db",
						"error",
						verdict === "unreadable"
							? "cannot read SQLite database for integrity check"
							: "SQLite database failed quick integrity check",
						name,
					),
				);
			}
		}

		// WAL size + last write.
		if (entry.walBytes > 0) {
			const large = entry.walBytes >= LARGE_WAL_BYTES;
			entry.anomalies.push(
				anomaly(
					"wal",
					large ? "warning" : "info",
					`WAL ${formatDoctorBytes(entry.walBytes)} (last write ${formatDoctorTime(entry.walLastWriteAt)})${large ? "; exceeds 16 MB — checkpoint or let the database close cleanly" : ""}`,
					name,
				),
			);
		}

		// Stale derived-cache detection.
		if (category === "cache" && latestMs !== null) {
			const threshold = name === "models.db" ? STALE_MODELS_CACHE_MS : STALE_CACHE_MS;
			const age = nowMs - latestMs;
			if (age > threshold) {
				const days = Math.floor(age / (24 * 60 * 60 * 1000));
				entry.anomalies.push(
					anomaly(
						"stale-cache",
						"warning",
						`cache has not changed for ${days} day(s) (threshold ${Math.round(threshold / (24 * 60 * 60 * 1000))} day(s)); safe to rebuild`,
						name,
					),
				);
			}
		}

		// Legacy derived-cache location: still at the pre-cache/ root path.
		if (LEGACY_CACHE_NAMES.has(name) && category === "cache") {
			const target =
				name === "file-index.db"
					? getFileIndexDbPath(agentDirOverride)
					: name === "models.db"
						? getModelDbPath(agentDirOverride)
						: path.join(cacheDir, "attachment-uploads");
			const targetExists = fs.existsSync(target);
			entry.anomalies.push(
				anomaly(
					"legacy-cache-location",
					"info",
					targetExists
						? `legacy derived-cache copy; the new location already exists (${target}) and is preferred — remove after verifying`
						: `legacy derived-cache location; next use migrates it to ${target}`,
					name,
				),
			);
		}

		if (name === "sessions" && entry.kind === "directory") {
			scanSessionsSummary(full, entry);
		}
		if (name === "cache" && entry.kind === "directory") {
			scanCacheChildren(full, nowMs, entry);
		}

		entry.modifiedAt = isoOrNull(latestMs);
		entries.push(entry);
	}

	let totalBytes = 0;
	for (const entry of entries) {
		byCategory[entry.category] += entry.bytes;
		totalBytes += entry.bytes;
	}
	entries.sort((a, b) => {
		const order = CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category);
		if (order !== 0) return order;
		if (a.bytes !== b.bytes) return b.bytes - a.bytes;
		return a.name.localeCompare(b.name);
	});
	for (const entry of entries) {
		for (const item of entry.anomalies) reportAnomalies.push({ entry: entry.name, ...item });
	}

	return {
		format: "musepi.data-doctor",
		version: 1,
		generatedAt: new Date(nowMs).toISOString(),
		readOnly: true,
		agentDir,
		cacheDir,
		exists: true,
		totals: {
			entries: entries.length,
			bytes: totalBytes,
			anomalies: reportAnomalies.length,
			byCategory,
		},
		entries,
		anomalies: reportAnomalies,
	};
}

function pushUnreadable(
	entry: DataDoctorEntry,
	rootName: string,
	unreadable: Array<{ path: string; message: string }>,
): void {
	const limit = 8;
	for (const item of unreadable.slice(0, limit)) {
		entry.anomalies.push(anomaly("unreadable", "warning", `unreadable entry: ${item.message}`, item.path));
	}
	if (unreadable.length > limit) {
		entry.anomalies.push(
			anomaly("unreadable", "warning", `${unreadable.length - limit} more unreadable entries under ${rootName}`),
		);
	}
}

/** Render the readable table form of a doctor report. */
export function renderDataDoctorReport(report: DataDoctorReport): string {
	const lines: string[] = [];
	lines.push("MusePi data doctor (read-only)");
	lines.push(`Data dir:  ${report.agentDir}`);
	lines.push(`Cache dir: ${report.cacheDir}`);
	if (!report.exists) {
		lines.push("");
		for (const item of report.anomalies) lines.push(`[${item.severity}] ${item.code}: ${item.message}`);
		return lines.join("\n");
	}
	lines.push("");
	const headers = ["CATEGORY", "ITEM", "SIZE", "MODIFIED", "WAL", "NOTES"];
	const rows = report.entries.map(entry => {
		const notes: string[] = [];
		if (entry.sessions && entry.sessions.tmpCount > 0) {
			notes.push(`${entry.sessions.tmpCount} -tmp-* (${formatDoctorBytes(entry.sessions.tmpBytes)})`);
		}
		const codes = [...new Set(entry.anomalies.map(item => item.code))];
		if (codes.length > 0) notes.push(codes.join(","));
		else notes.push("ok");
		return [
			entry.category,
			entry.name,
			formatDoctorBytes(entry.bytes),
			formatDoctorTime(entry.modifiedAt),
			entry.walBytes > 0 ? formatDoctorBytes(entry.walBytes) : "—",
			notes.join(" "),
		];
	});
	const widths = headers.map((header, column) =>
		Math.max(header.length, ...rows.map(row => (row[column] ?? "").length)),
	);
	const formatRow = (row: string[]): string =>
		row
			.map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column] ?? 0)))
			.join("  ")
			.trimEnd();
	lines.push(formatRow(headers));
	lines.push(widths.map(width => "-".repeat(width)).join("  "));
	for (const row of rows) lines.push(formatRow(row));
	lines.push("");
	const byCategory = CATEGORY_ORDER.filter(category => report.totals.byCategory[category] > 0)
		.map(category => `${category} ${formatDoctorBytes(report.totals.byCategory[category])}`)
		.join(", ");
	lines.push(
		`Totals: ${report.totals.entries} item(s), ${formatDoctorBytes(report.totals.bytes)}${byCategory ? ` (${byCategory})` : ""}`,
	);
	lines.push("");
	if (report.anomalies.length === 0) {
		lines.push("No anomalies found.");
	} else {
		lines.push(`Anomalies (${report.anomalies.length}):`);
		for (const item of report.anomalies) {
			lines.push(`  [${item.severity}] ${item.code}${item.entry ? ` (${item.entry})` : ""}: ${item.message}`);
		}
	}
	return lines.join("\n");
}

export interface DoctorCommandOptions {
	data: boolean;
	json?: boolean;
	agentDir?: string;
}

export interface DoctorCommandResult {
	exitCode: number;
	report?: DataDoctorReport;
}

/** Entry point for `musepi doctor --data [--json]`. */
export function runDoctorCommand(options: DoctorCommandOptions): DoctorCommandResult {
	if (!options.data) {
		console.error("Usage: musepi doctor --data [--json]");
		console.error("  --data   inspect the MusePi data directory (read-only)");
		console.error("  --json   output one JSON document");
		return { exitCode: 2 };
	}
	const report = buildDataDoctorReport(options.agentDir);
	if (options.json === true) {
		console.log(JSON.stringify(report, null, 2));
	} else {
		console.log(renderDataDoctorReport(report));
	}
	return { exitCode: report.exists ? 0 : 1, report };
}
