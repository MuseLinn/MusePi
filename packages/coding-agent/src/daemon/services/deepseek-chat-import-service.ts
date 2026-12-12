/**
 * DeepSeek chat import service — bring chat.deepseek.com conversations in.
 *
 * Seam declaration (M2.4 discipline):
 *   name + ns   : `daemon/services/deepseek-chat-import-service` · service key
 *                 `deepseekChatImport`
 *   input       : RPC routes `deepseekChat.limits` / `deepseekChat.importFile`
 *                 / `deepseekChat.importAccount` / `deepseekChat.status` /
 *                 `deepseekChat.cancel` (start-then-poll, like `archive.*`).
 *                 The ZIP path is daemon-local, the same namespace every
 *                 `import.*` source already reads from.
 *   output      : limits snapshot; `{ jobId }` from a start; job snapshots
 *                 `{ state, phase, done, total, imported, failed, ... }`
 *                 from status. Imported sessions land in the session store
 *                 under the chosen workspace via `persistForeignSession`.
 *   lifecycle   : one job at a time (a second start is refused `busy`); the
 *                 job runs detached after the RPC returns, its staging
 *                 extraction and any account download are removed when it
 *                 settles, and the finished snapshot stays pollable until the
 *                 next start. `stop()` aborts a running job.
 *   enable/stop : always-on. The account source additionally needs the
 *                 `MUSEPI_DEEPSEEK_CHAT_TOKEN` environment credential;
 *                 without it `limits.accountAvailable` is false and an
 *                 account start refuses `signed-out` before any request.
 *   conflict    : `HostServices.register` rejects a duplicate key; route
 *                 ownership is enforced by route-coverage in both directions.
 *   inspection  : `bun test src/session/deepseek-chat-*.test.ts` for the
 *                 converter/archive/account seams and this file's test for
 *                 the job lifecycle.
 *
 * Re-importing the same export writes a second copy of every conversation —
 * there is deliberately no ledger dedupe here (unlike `import.session`):
 * the dialog says so up front, matching the reference importer's contract.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { logger } from "@musepi/pi-utils";
import { createDeepseekChatAccountClient, downloadAccountExport } from "../../session/deepseek-chat-account-export";
import {
	DEFAULT_DEEPSEEK_CHAT_LIMITS,
	type DeepseekChatLimits,
	extractDeepseekChatExport,
} from "../../session/deepseek-chat-archive";
import {
	DeepseekChatConversationError,
	DeepseekChatImportError,
	type DeepseekChatImportFailureReason,
} from "../../session/deepseek-chat-format";
import { DeepseekChatStore } from "../../session/deepseek-chat-store";
import { persistForeignSession } from "../../session/foreign-session-import";
import type { DaemonService } from "./types";

/** Dependencies the daemon host injects (cwd + account credential). */
export interface DeepseekChatImportServiceDeps {
	/** Daemon host working directory, the fallback import workspace. */
	hostCwd(): string | undefined;
	/** DeepSeek website account token, when one is configured. */
	accountToken(): string | undefined;
	/** Account API origin override (default chat.deepseek.com). */
	accountOrigin?: string;
	/** Fetch override for the account client and download (tests). */
	accountFetch?: typeof fetch;
	/** Session store directory override (tests keep imports out of the real store). */
	sessionDir?: string;
	/**
	 * The `musepi-deepseek-chat-import` host plugin's core, when mounted.
	 * The daemon-registered instance delegates to it so the plugin owns the
	 * live job; absent (plugin disabled/not yet mounted) this instance runs
	 * the job itself.
	 */
	hostedCore?: () => DeepseekChatImportService | undefined;
	/** Mount host plugins before resolving `hostedCore`. */
	prepare?: () => Promise<void>;
}

/** Limits snapshot reported to the import dialog. */
export interface DeepseekChatLimitsView extends DeepseekChatLimits {
	readonly accountAvailable: boolean;
}

/** Final tallies of one import job. */
export interface DeepseekChatImportResult {
	readonly imported: number;
	readonly failed: number;
	/** Conversations the export listed, before the write cap. */
	readonly listed: number;
	/** When a reused server-side export was generated, epoch ms. */
	readonly reusedExportAt?: number;
}

/** Pollable snapshot of the current (or most recent) import job. */
export interface DeepseekChatImportJobState {
	readonly jobId: string;
	readonly kind: "file" | "account";
	readonly state: "running" | "done" | "error" | "cancelled";
	/** Human-readable phase key for the dialog: extracting/importing/downloading… */
	readonly phase: string;
	/** Conversations attempted so far. */
	readonly done: number;
	/** Conversations the export listed. */
	readonly total: number;
	readonly imported: number;
	readonly failed: number;
	readonly result?: DeepseekChatImportResult;
	readonly errorReason?: DeepseekChatImportFailureReason;
	readonly error?: string;
}

interface RunningJob {
	snapshot: DeepseekChatImportJobState;
	readonly controller: AbortController;
}

let jobCounter = 0;

export class DeepseekChatImportService implements DaemonService {
	readonly key = "deepseekChatImport";
	readonly routes = {
		"deepseekChat.cancel": "cancel",
		"deepseekChat.importAccount": "importAccount",
		"deepseekChat.importFile": "importFile",
		"deepseekChat.limits": "limits",
		"deepseekChat.status": "status",
	} as const;

	readonly #deps: DeepseekChatImportServiceDeps;
	readonly #limits: DeepseekChatLimits;
	#job: RunningJob | undefined;

	constructor(deps: DeepseekChatImportServiceDeps, limits: DeepseekChatLimits = DEFAULT_DEEPSEEK_CHAT_LIMITS) {
		this.#deps = deps;
		this.#limits = limits;
	}

	/** Stop aborts a running import; its staging is removed by the job itself. */
	stop(): void {
		this.#job?.controller.abort();
	}

	/** The hosted plugin core when it differs from this instance. */
	#target(): DeepseekChatImportService {
		const hosted = this.#deps.hostedCore?.();
		return hosted !== undefined && hosted !== this ? hosted : this;
	}

	async #ensureHosted(): Promise<void> {
		await this.#deps.prepare?.().catch(() => {});
	}

	/** The dialog's limits, including whether the account source is usable. */
	limits(): DeepseekChatLimitsView {
		const target = this.#target();
		if (target !== this) return target.limits();
		return { ...this.#limits, accountAvailable: this.#deps.accountToken() !== undefined };
	}

	/** Start a ZIP-file import. Refusals (busy/bad workspace) throw before a job exists. */
	async importFile(params: { path?: string; cwd?: string }): Promise<{ jobId: string }> {
		await this.#ensureHosted();
		const target = this.#target();
		if (target !== this) return target.importFile(params);
		const archivePath = params?.path?.trim();
		if (!archivePath) throw new DeepseekChatImportError("unreadable-archive", "no export ZIP path was given");
		const workspace = await this.#resolveWorkspace(params?.cwd);
		return this.#start("file", async signal => {
			const extracted = await extractDeepseekChatExport(archivePath, this.#limits, signal);
			try {
				return await this.#importExtracted(extracted.dir, extracted.totalConversations, workspace, signal);
			} finally {
				await fs.rm(extracted.dir, { recursive: true, force: true }).catch(() => {});
			}
		});
	}

	/** Start an account import (export request → poll → download → import). */
	async importAccount(params: { cwd?: string }): Promise<{ jobId: string }> {
		await this.#ensureHosted();
		const target = this.#target();
		if (target !== this) return target.importAccount(params);
		const token = this.#deps.accountToken();
		if (token === undefined) {
			throw new DeepseekChatImportError(
				"signed-out",
				"no DeepSeek website account token is configured (MUSEPI_DEEPSEEK_CHAT_TOKEN)",
			);
		}
		const workspace = await this.#resolveWorkspace(params?.cwd);
		const origin = this.#deps.accountOrigin ?? "https://chat.deepseek.com";
		return this.#start("account", async (signal, setPhase) => {
			const client = createDeepseekChatAccountClient({
				origin,
				token,
				...(this.#deps.accountFetch ? { fetchFn: this.#deps.accountFetch } : {}),
			});
			const downloaded = await downloadAccountExport(
				client,
				{
					limits: this.#limits,
					onState: state => setPhase(state),
					onDownload: () => setPhase("downloading"),
					...(this.#deps.accountFetch ? { fetchFn: this.#deps.accountFetch } : {}),
				},
				signal,
			);
			try {
				setPhase("extracting");
				const extracted = await extractDeepseekChatExport(downloaded.archivePath, this.#limits, signal);
				try {
					const result = await this.#importExtracted(
						extracted.dir,
						extracted.totalConversations,
						workspace,
						signal,
						setPhase,
					);
					return downloaded.reused ? { ...result, reusedExportAt: downloaded.exportedAt } : result;
				} finally {
					await fs.rm(extracted.dir, { recursive: true, force: true }).catch(() => {});
				}
			} finally {
				await fs.rm(path.dirname(downloaded.archivePath), { recursive: true, force: true }).catch(() => {});
			}
		});
	}

	/** Snapshot of the current/last job; an unknown id is an error, not empty state. */
	status(params: { jobId?: string }): DeepseekChatImportJobState {
		const target = this.#target();
		if (target !== this) return target.status(params);
		const job = this.#job;
		if (!job || (params?.jobId !== undefined && params.jobId !== job.snapshot.jobId)) {
			throw new Error(`unknown DeepSeek chat import job: ${params?.jobId ?? ""}`);
		}
		return job.snapshot;
	}

	/** Abort the running job (its server-side account export, if any, continues). */
	cancel(params: { jobId?: string }): { ok: true } {
		const target = this.#target();
		if (target !== this) return target.cancel(params);
		const job = this.#job;
		if (job && (params?.jobId === undefined || params.jobId === job.snapshot.jobId)) {
			job.controller.abort();
		}
		return { ok: true };
	}

	async #resolveWorkspace(cwd: string | undefined): Promise<string> {
		const target = cwd?.trim() ? cwd : this.#deps.hostCwd();
		if (!target) {
			throw new DeepseekChatImportError(
				"workspace-not-found",
				"no import workspace was chosen and the daemon has no working directory",
			);
		}
		const resolved = path.resolve(target);
		let isDir = false;
		try {
			isDir = (await fs.stat(resolved)).isDirectory();
		} catch {
			isDir = false;
		}
		if (!isDir) {
			throw new DeepseekChatImportError("workspace-not-found", `import workspace does not exist: ${resolved}`);
		}
		return resolved;
	}

	#start(
		kind: "file" | "account",
		run: (signal: AbortSignal, setPhase: (phase: string) => void) => Promise<DeepseekChatImportResult>,
	): { jobId: string } {
		if (this.#job?.snapshot.state === "running") {
			throw new DeepseekChatImportError("busy", "a DeepSeek chat import is already running");
		}
		const controller = new AbortController();
		const jobId = `deepseek-chat-${++jobCounter}`;
		const job: RunningJob = {
			controller,
			snapshot: {
				jobId,
				kind,
				state: "running",
				phase: kind === "account" ? "requesting" : "extracting",
				done: 0,
				total: 0,
				imported: 0,
				failed: 0,
			},
		};
		this.#job = job;
		const setPhase = (phase: string) => {
			job.snapshot = { ...job.snapshot, phase };
		};
		void (async () => {
			try {
				const result = await run(controller.signal, setPhase);
				job.snapshot = { ...job.snapshot, state: "done", phase: "done", result };
			} catch (error) {
				if (controller.signal.aborted) {
					job.snapshot = { ...job.snapshot, state: "cancelled", phase: "cancelled" };
				} else if (error instanceof DeepseekChatImportError) {
					job.snapshot = {
						...job.snapshot,
						state: "error",
						phase: "error",
						errorReason: error.reason,
						error: error.message,
					};
				} else {
					const detail = error instanceof Error ? error.message : String(error);
					job.snapshot = { ...job.snapshot, state: "error", phase: "error", error: detail };
					logger.warn("deepseek chat import failed", { error: detail });
				}
			}
		})();
		return { jobId };
	}

	async #importExtracted(
		dir: string,
		totalConversations: number,
		workspace: string,
		signal: AbortSignal,
		setPhase?: (phase: string) => void,
	): Promise<DeepseekChatImportResult> {
		setPhase?.("importing");
		const job = this.#job;
		if (job) job.snapshot = { ...job.snapshot, total: totalConversations };
		const store = new DeepseekChatStore(dir, {
			maxSessions: Number.MAX_SAFE_INTEGER,
			maxTitleBytes: this.#limits.maxTitleBytes,
		});
		const listed = await store.list();
		let imported = 0;
		let failed = 0;
		let attempted = 0;
		for (const info of listed) {
			if (imported >= this.#limits.maxSessions) break;
			if (signal.aborted) {
				const error = new Error("DeepSeek chat import cancelled");
				error.name = "AbortError";
				throw error;
			}
			attempted++;
			try {
				const manager = await persistForeignSession(store, info, {
					fallbackCwd: workspace,
					suppressBreadcrumb: true,
					...(this.#deps.sessionDir ? { sessionDir: this.#deps.sessionDir } : {}),
				});
				await manager.close().catch(() => {});
				imported++;
			} catch (error) {
				if (error instanceof DeepseekChatConversationError) {
					failed++;
					logger.debug("deepseek chat conversation skipped", { id: info.id, error: error.message });
				} else {
					throw error;
				}
			} finally {
				if (job) {
					job.snapshot = { ...job.snapshot, done: attempted, imported, failed };
				}
			}
		}
		return { imported, failed, listed: totalConversations };
	}
}
