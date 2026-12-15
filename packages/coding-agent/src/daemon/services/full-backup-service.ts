/**
 * Full-backup service — encrypted whole-installation backup (#W350).
 *
 * Seam declaration (M2.4 discipline):
 *   name + ns   : `daemon/services/full-backup-service` · service key `backup`
 *   input       : RPC routes `backup.fullExport` {password} ·
 *                 `backup.fullPreview` {base64, password} ·
 *                 `backup.fullCommit` {id}
 *   output      : export writes `<agentDir>/.backups/exports/<id>.musebackup`
 *                 and returns its path+summary (the UI downloads it through
 *                 the existing `fs.readBytes` binary path, 32MiB cap — the
 *                 container caps plaintext at 16MiB so exports always fit);
 *                 preview stages under `.backups/<id>/staged` and returns the
 *                 manifest summary; commit only writes the pending marker —
 *                 the data swap runs at the next daemon start
 *                 (`applyPendingFullRestore`, before any store loads) and
 *                 the caller is told a restart is required, never that the
 *                 restore already happened
 *   lifecycle   : stateless; export is read-only collection, preview writes
 *                 only its own job dir, commit writes only marker+journal.
 *                 Passwords are never logged.
 *   inspection  : `test/daemon/full-backup.test.ts` (container round-trip,
 *                 exclusions, staged restore) ·
 *                 `services/route-coverage.test.ts` (route ownership)
 */
import { getAgentDir, getConfigRootDir, VERSION } from "@musepi/pi-utils";
import {
	commitFullRestore,
	createFullBackup,
	fullBackupFileName,
	MAX_FULL_BACKUP_FILE_BYTES,
	stageFullBackup,
} from "../full-backup";
import type { DaemonService } from "./types";

export interface FullBackupServiceDeps {
	agentDir?: () => string;
	configRoot?: () => string;
	appVersion?: () => string;
}

export class FullBackupService implements DaemonService {
	readonly key = "backup";
	readonly routes = {
		"backup.fullExport": "fullExport",
		"backup.fullPreview": "fullPreview",
		"backup.fullCommit": "fullCommit",
	} as const;

	readonly #agentDir: () => string;
	readonly #configRoot: () => string;
	readonly #appVersion: () => string;

	constructor(deps: FullBackupServiceDeps = {}) {
		this.#agentDir = deps.agentDir ?? (() => getAgentDir());
		this.#configRoot = deps.configRoot ?? (() => getConfigRootDir());
		this.#appVersion = deps.appVersion ?? (() => process.env.MUSEPI_VERSION ?? VERSION);
	}

	async fullExport(params: { password?: unknown } = {}) {
		if (typeof params.password !== "string") throw new Error("backup.fullExport: password required");
		const created = await createFullBackup(this.#agentDir(), this.#configRoot(), params.password, this.#appVersion());
		return {
			id: created.id,
			path: created.path,
			filename: fullBackupFileName(created.summary.createdAt),
			summary: created.summary,
		};
	}

	async fullPreview(params: { base64?: unknown; password?: unknown } = {}) {
		if (typeof params.base64 !== "string" || typeof params.password !== "string") {
			throw new Error("backup.fullPreview: base64 and password required");
		}
		const bytes = Buffer.from(params.base64, "base64");
		if (bytes.byteLength > MAX_FULL_BACKUP_FILE_BYTES) {
			throw new Error(`Backup file is too large (${bytes.byteLength} bytes; limit ${MAX_FULL_BACKUP_FILE_BYTES}).`);
		}
		return stageFullBackup(this.#agentDir(), new Uint8Array(bytes), params.password, this.#appVersion());
	}

	fullCommit(params: { id?: unknown } = {}) {
		if (typeof params.id !== "string") throw new Error("backup.fullCommit: id required");
		return commitFullRestore(this.#agentDir(), params.id);
	}
}
