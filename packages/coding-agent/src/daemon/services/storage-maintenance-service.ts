/**
 * Storage maintenance service — disk usage breakdown, manual/automatic GC, and
 * targeted session cold compression.
 *
 * Seam declaration (M2.4 discipline):
 *   name + ns   : `daemon/services/storage-maintenance-service` · service key
 *                 `storageMaintenance`
 *   input       : RPC routes `storage.usage`, `storage.gc`, and
 *                 `session.compress`
 *   output      : `StorageUsageSnapshot`, `{ result, errors, usage }`, and
 *                 `{ result, errors }`; background auto-GC writes its last-run
 *                 stamp to `<agentDir>/gc-auto.stamp`
 *   lifecycle   : `start()` schedules a throttled, non-destructive background
 *                 GC pass (`unref()`'d timeout + interval) unless disabled by
 *                 `autoRun: false`, `MUSEPI_DISABLE_AUTO_GC=1`, or
 *                 `gc.autoRun: false`; `stop()` clears both timers
 *   enable/stop : governed by `gc.autoRun` (default `true`) and
 *                 `gc.autoIntervalHours` (default `24`) for automatic passes;
 *                 RPCs stay available so users can inspect and clean on demand
 *   conflict    : `HostServices.register` rejects a duplicate key; route
 *                 ownership is enforced by route-coverage in both directions;
 *                 concurrent GC passes serialize via `gc.lock`
 *   inspection  : `bun test src/daemon/services/storage-maintenance-service.test.ts`
 *                 and `bun test src/daemon/services/route-coverage.test.ts`
 */
import type { Dirent, Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
	getAgentDir,
	getArchivedSessionsDir,
	getArchivedTmpSessionsDir,
	getBlobsDir,
	getHistoryDbPath,
	getLegacyModelDbPath,
	getLogsDir,
	getModelDbPath,
	getReportsDir,
	getSessionsDir,
	getStatsDbPath,
	isEnoent,
	logger,
	resolveDerivedCacheDatabase,
} from "@musepi/pi-utils";
import { verifySqliteDatabase } from "@musepi/pi-utils/sqlite-verify";
import {
	type CompressGcResult,
	collectGcErrors,
	compressSessionsByIds,
	type GcCommandFlags,
	type GcResult,
	runGc,
} from "../../cli/gc-cli";
import { Settings } from "../../config/settings";
import { getDefault } from "../../config/settings-schema";
import { isCompressedPath } from "../../session/session-compression";
import type { DaemonService } from "./types";

const USAGE_CACHE_TTL_MS = 15_000;
const DEFAULT_INITIAL_DELAY_MS = 2 * 60_000;
const DEFAULT_POLL_INTERVAL_MS = 6 * 3_600_000;
const HOUR_MS = 3_600_000;
const AUTO_GC_STAMP_FILE = "gc-auto.stamp";
const SPILL_LOG_RE = /^\d+\..*\.log(?:\.zst)?$/;

export interface StorageCategoryStats {
	bytes: number;
	files: number;
}

export interface SessionStorageStats extends StorageCategoryStats {
	compressedFiles: number;
	plainFiles: number;
}

export interface ArtifactStorageStats extends StorageCategoryStats {
	spillFiles: number;
	compressedFiles: number;
}

export interface DatabaseStorageStats extends StorageCategoryStats {
	walBytes: number;
}

export interface StorageUsageSnapshot {
	agentDir: string;
	scannedAt: number;
	totalBytes: number;
	sessions: SessionStorageStats;
	artifacts: ArtifactStorageStats;
	blobs: StorageCategoryStats;
	databases: DatabaseStorageStats;
	archives: StorageCategoryStats;
	logsAndReports: StorageCategoryStats;
	lastAutoGcAt: number | null;
}

export interface StorageGcParams {
	apply?: boolean;
	blobs?: boolean;
	compress?: boolean;
	spills?: boolean;
	archive?: boolean;
	wal?: boolean;
	reports?: boolean;
	logs?: boolean;
	tmpSessions?: boolean;
	compressAfterDays?: number;
	compressMinBytes?: number;
	spillRetentionDays?: number;
	coldArchiveAfterDays?: number;
	retainNewestGlobal?: number;
	retainNewestPerCwd?: number;
}

export interface StorageGcResponse {
	result: GcResult;
	errors: string[];
	usage: StorageUsageSnapshot;
}

export interface SessionCompressResponse {
	result: CompressGcResult;
	errors: string[];
}

export interface StorageMaintenanceServiceDeps {
	agentDir?: () => string;
	autoRun?: boolean;
	initialDelayMs?: number;
	pollIntervalMs?: number;
}

function isSessionTranscriptName(name: string): boolean {
	return name.endsWith(".jsonl") || name.endsWith(".jsonl.zst");
}

async function lstatIfPresent(target: string): Promise<Stats | null> {
	try {
		return await fs.lstat(target);
	} catch (err) {
		if (isEnoent(err)) return null;
		throw err;
	}
}

async function walkDirectory(
	root: string,
	visitFile: (fullPath: string, name: string, stat: Stats, depth: number) => void,
	depth = 0,
): Promise<void> {
	let entries: Dirent[];
	try {
		entries = await fs.readdir(root, { withFileTypes: true });
	} catch (err) {
		if (isEnoent(err)) return;
		throw err;
	}
	for (const entry of entries) {
		const fullPath = path.join(root, entry.name);
		const stat = await lstatIfPresent(fullPath);
		if (!stat || stat.isSymbolicLink()) continue;
		if (stat.isDirectory()) {
			await walkDirectory(fullPath, visitFile, depth + 1);
			continue;
		}
		if (stat.isFile()) {
			visitFile(fullPath, entry.name, stat, depth);
		}
	}
}

async function readStamp(stampPath: string): Promise<number | null> {
	try {
		const raw = (await Bun.file(stampPath).text()).trim();
		const parsed = Number(raw);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
	} catch {
		return null;
	}
}

async function writeStamp(stampPath: string, timestampMs: number): Promise<void> {
	await fs.mkdir(path.dirname(stampPath), { recursive: true });
	await Bun.write(stampPath, `${Math.floor(timestampMs)}\n`);
}

function hasExplicitPassFlag(params: StorageGcParams): boolean {
	return (
		params.blobs !== undefined ||
		params.compress !== undefined ||
		params.spills !== undefined ||
		params.archive !== undefined ||
		params.wal !== undefined ||
		params.reports !== undefined ||
		params.logs !== undefined ||
		params.tmpSessions !== undefined
	);
}

export class StorageMaintenanceService implements DaemonService {
	readonly key = "storageMaintenance";
	readonly routes = {
		"storage.usage": "usage",
		"storage.gc": "gc",
		"session.compress": "compressSessions",
	} as const;

	readonly #agentDir: () => string;
	readonly #autoRun: boolean;
	readonly #initialDelayMs: number;
	readonly #pollIntervalMs: number;
	#cachedUsage: { at: number; agentDir: string; snapshot: StorageUsageSnapshot } | null = null;
	#initialTimer: ReturnType<typeof setTimeout> | null = null;
	#pollTimer: ReturnType<typeof setInterval> | null = null;
	#autoGcInFlight = false;
	#stopped = false;

	constructor(deps: StorageMaintenanceServiceDeps = {}) {
		this.#agentDir = deps.agentDir ?? (() => getAgentDir());
		this.#autoRun = deps.autoRun ?? true;
		this.#initialDelayMs = deps.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
		this.#pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
	}

	start(): void {
		this.#stopped = false;
		if (!this.#autoRun || process.env.MUSEPI_DISABLE_AUTO_GC === "1") return;
		this.#initialTimer = setTimeout(() => {
			this.#initialTimer = null;
			void this.#maybeRunAutoGc();
		}, this.#initialDelayMs);
		this.#initialTimer.unref?.();
		this.#pollTimer = setInterval(() => {
			void this.#maybeRunAutoGc();
		}, this.#pollIntervalMs);
		this.#pollTimer.unref?.();
	}

	stop(): void {
		this.#stopped = true;
		if (this.#initialTimer) {
			clearTimeout(this.#initialTimer);
			this.#initialTimer = null;
		}
		if (this.#pollTimer) {
			clearInterval(this.#pollTimer);
			this.#pollTimer = null;
		}
	}

	async usage(params?: { refresh?: boolean }): Promise<StorageUsageSnapshot> {
		const agentDir = path.resolve(this.#agentDir());
		if (
			params?.refresh !== true &&
			this.#cachedUsage &&
			this.#cachedUsage.agentDir === agentDir &&
			Date.now() - this.#cachedUsage.at < USAGE_CACHE_TTL_MS
		) {
			return this.#cachedUsage.snapshot;
		}

		const activeProfileDirs = agentDir === path.resolve(getAgentDir());
		const sessions: SessionStorageStats = { bytes: 0, files: 0, compressedFiles: 0, plainFiles: 0 };
		const artifacts: ArtifactStorageStats = { bytes: 0, files: 0, spillFiles: 0, compressedFiles: 0 };
		const blobs: StorageCategoryStats = { bytes: 0, files: 0 };
		const databases: DatabaseStorageStats = { bytes: 0, files: 0, walBytes: 0 };
		const archives: StorageCategoryStats = { bytes: 0, files: 0 };
		const logsAndReports: StorageCategoryStats = { bytes: 0, files: 0 };

		const seenInodes = new Set<string>();
		const recordPhysicalBytes = (stat: Stats): { bytes: number; isUnique: boolean } => {
			if (stat.nlink > 1 && stat.ino > 0) {
				const key = `${stat.dev}:${stat.ino}`;
				if (seenInodes.has(key)) return { bytes: 0, isUnique: false };
				seenInodes.add(key);
			}
			return { bytes: stat.size, isUnique: true };
		};

		await walkDirectory(getSessionsDir(agentDir), (_fullPath, name, stat) => {
			const { bytes } = recordPhysicalBytes(stat);
			if (isSessionTranscriptName(name)) {
				sessions.bytes += bytes;
				sessions.files += 1;
				if (isCompressedPath(name)) sessions.compressedFiles += 1;
				else sessions.plainFiles += 1;
			} else {
				artifacts.bytes += bytes;
				artifacts.files += 1;
				if (SPILL_LOG_RE.test(name)) artifacts.spillFiles += 1;
				if (isCompressedPath(name)) artifacts.compressedFiles += 1;
			}
		});

		await walkDirectory(getBlobsDir(agentDir), (_fullPath, _name, stat) => {
			const { bytes, isUnique } = recordPhysicalBytes(stat);
			blobs.bytes += bytes;
			if (isUnique) blobs.files += 1;
		});

		for (const archiveRoot of [getArchivedSessionsDir(agentDir), getArchivedTmpSessionsDir(agentDir)]) {
			await walkDirectory(archiveRoot, (_fullPath, _name, stat) => {
				const { bytes } = recordPhysicalBytes(stat);
				archives.bytes += bytes;
				archives.files += 1;
			});
		}

		const modelDbPath = resolveDerivedCacheDatabase({
			currentPath: getModelDbPath(agentDir),
			legacyPath: getLegacyModelDbPath(agentDir),
			verify: verifySqliteDatabase,
		}).path;
		const statsDbPath = activeProfileDirs ? getStatsDbPath() : path.join(agentDir, "stats.db");
		const dbPaths = new Set([
			getHistoryDbPath(agentDir),
			modelDbPath,
			statsDbPath,
			path.join(agentDir, "views.db"),
			path.join(agentDir, "journal", "views.db"),
		]);
		for (const dbPath of dbPaths) {
			for (const suffix of ["", "-wal", "-shm"]) {
				const stat = await lstatIfPresent(`${dbPath}${suffix}`);
				if (!stat?.isFile()) continue;
				databases.bytes += stat.size;
				databases.files += 1;
				if (suffix === "-wal") databases.walBytes += stat.size;
			}
		}

		if (activeProfileDirs) {
			for (const dir of [getLogsDir(), getReportsDir()]) {
				await walkDirectory(dir, (_fullPath, _name, stat) => {
					const { bytes } = recordPhysicalBytes(stat);
					logsAndReports.bytes += bytes;
					logsAndReports.files += 1;
				});
			}
		}

		const lastAutoGcAt = await readStamp(path.join(agentDir, AUTO_GC_STAMP_FILE));
		const totalBytes =
			sessions.bytes + artifacts.bytes + blobs.bytes + databases.bytes + archives.bytes + logsAndReports.bytes;
		const snapshot: StorageUsageSnapshot = {
			agentDir,
			scannedAt: Date.now(),
			totalBytes,
			sessions,
			artifacts,
			blobs,
			databases,
			archives,
			logsAndReports,
			lastAutoGcAt,
		};
		this.#cachedUsage = { at: snapshot.scannedAt, agentDir, snapshot };
		return snapshot;
	}

	async gc(params: StorageGcParams = {}): Promise<StorageGcResponse> {
		const agentDir = path.resolve(this.#agentDir());
		const explicit = hasExplicitPassFlag(params);
		const flags: GcCommandFlags = {
			agentDir,
			apply: params.apply ?? true,
			compress: explicit ? params.compress === true : true,
			spills: explicit ? params.spills === true : true,
			blobs: explicit ? params.blobs === true : true,
			wal: explicit ? params.wal === true : true,
			reports: explicit ? params.reports === true : true,
			logs: explicit ? params.logs === true : true,
			tmpSessions: explicit ? params.tmpSessions === true : true,
			archive: explicit ? params.archive === true : false,
			compressAfterDays: params.compressAfterDays,
			compressMinBytes: params.compressMinBytes,
			spillRetentionDays: params.spillRetentionDays,
			coldArchiveAfterDays: params.coldArchiveAfterDays,
			retainNewestGlobal: params.retainNewestGlobal,
			retainNewestPerCwd: params.retainNewestPerCwd,
		};
		const result = await runGc(flags);
		this.#cachedUsage = null;
		const usage = await this.usage({ refresh: true });
		return { result, errors: collectGcErrors(result), usage };
	}

	async compressSessions(params: { sessionIds?: string[] } = {}): Promise<SessionCompressResponse> {
		const agentDir = path.resolve(this.#agentDir());
		const sessionIds = Array.isArray(params.sessionIds)
			? params.sessionIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
			: [];
		const result = await compressSessionsByIds(agentDir, sessionIds);
		this.#cachedUsage = null;
		return { result, errors: result.errors };
	}

	async #maybeRunAutoGc(): Promise<void> {
		if (this.#stopped || this.#autoGcInFlight) return;
		const agentDir = path.resolve(this.#agentDir());
		const stampPath = path.join(agentDir, AUTO_GC_STAMP_FILE);
		this.#autoGcInFlight = true;
		try {
			const settings = await Settings.loadReadOnly({ agentDir });
			const enabled = settings.get("gc.autoRun") ?? getDefault("gc.autoRun");
			if (!enabled) return;
			const rawIntervalHours = Number(settings.get("gc.autoIntervalHours") ?? getDefault("gc.autoIntervalHours"));
			const intervalHours = Number.isFinite(rawIntervalHours) && rawIntervalHours > 0 ? rawIntervalHours : 24;
			const intervalMs = intervalHours * HOUR_MS;
			const lastRun = await readStamp(stampPath);
			if (lastRun !== null && Date.now() - lastRun < intervalMs) return;

			const result = await runGc({
				agentDir,
				apply: true,
				compress: true,
				spills: true,
				blobs: true,
				wal: true,
				reports: true,
				logs: true,
				tmpSessions: true,
				archive: false,
			});
			await writeStamp(stampPath, Date.now());
			this.#cachedUsage = null;
			logger.info("Background storage maintenance completed", {
				savedBytes: result.compress?.savedBytes ?? 0,
				compressedSessions: result.compress?.compressedSessions ?? 0,
				compressedArtifacts: result.compress?.compressedArtifacts ?? 0,
				deletedSpills: result.spills?.deleted ?? 0,
				deletedOrphanDirs: result.spills?.deletedOrphanDirs ?? 0,
				deletedBlobs: result.blobs?.deleted ?? 0,
				errors: collectGcErrors(result).length,
			});
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			if (message.includes("GC already running")) {
				logger.debug("Skipped background storage maintenance; lock held", { message });
			} else {
				logger.warn("Background storage maintenance failed", { error: message });
			}
		} finally {
			this.#autoGcInFlight = false;
		}
	}
}
