/**
 * DeepSeek 官网会话导入区块（`import.deepseek` 槽位贡献）。
 *
 * 输入：daemon 的 deepseekChat.* job 服务（limits/importFile/importAccount/
 * status/cancel）；ZIP 路径是 daemon 本机文件，与其它 import.* 同一命名空间；
 * 账号令牌只在 daemon 侧（环境变量），本组件不接触。
 * 输出：导入进度与最终计数；会话文件由 daemon 经 persistForeignSession 落盘。
 * 生命周期：job 状态轮询随组件卸载停止（不取消导入）。
 */
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { Check, TriangleAlert } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { SourceGlyph } from "@musepi/client-core/src/components/source-glyph";

interface SlotProps {
	rpc?: RpcClient | null;
}

interface DeepseekChatLimits {
	maxSessions: number;
	maxUploadBytes: number;
	accountAvailable: boolean;
}

interface DeepseekChatJob {
	jobId: string;
	kind: string;
	state: string;
	phase: string;
	done: number;
	total: number;
	imported: number;
	failed: number;
	result?: { imported: number; failed: number; listed: number; reusedExportAt?: number };
	error?: string;
	errorReason?: string;
}

const DEEPSEEK_PHASE_KEYS = {
	requesting: "settings.deepseekChatPhaseRequesting",
	waiting: "settings.deepseekChatPhaseWaiting",
	downloading: "settings.deepseekChatPhaseDownloading",
	extracting: "settings.deepseekChatPhaseExtracting",
	importing: "settings.deepseekChatPhaseImporting",
} as const;

type DeepseekPhaseKey = (typeof DEEPSEEK_PHASE_KEYS)[keyof typeof DEEPSEEK_PHASE_KEYS];

function electronPickZipFile(): (() => Promise<string | null>) | undefined {
	if (typeof window === "undefined") return undefined;
	const api = (window as unknown as { electronAPI?: { pickZipFile?: () => Promise<string | null> } }).electronAPI;
	return typeof api?.pickZipFile === "function" ? api.pickZipFile : undefined;
}

/**
 * DeepSeek 官网会话导入区块：ZIP 路径（daemon 本机文件，与其它 import.* 同一
 * 命名空间）或账号导出，导入到所选工作区。启动后轮询 job 状态，关闭对话框
 * 不取消导入（轮询随组件卸载停止）。
 */
export default function DeepseekChatImportBlock({ rpc }: SlotProps): ReactNode {
	const [limits, setLimits] = useState<DeepseekChatLimits | null>(null);
	const [mode, setMode] = useState<"file" | "account">("file");
	const [zipPath, setZipPath] = useState("");
	const [cwd, setCwd] = useState("");
	const [job, setJob] = useState<DeepseekChatJob | null>(null);
	const [error, setError] = useState<string | null>(null);
	const pickZipFile = electronPickZipFile();
	const running = job?.state === "running";
	const jobId = job?.jobId;
	const jobState = job?.state;

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<DeepseekChatLimits>("deepseekChat.limits", {})
			.then(value => {
				if (alive) setLimits(value ?? null);
			})
			.catch(() => {
				if (alive) setLimits(null);
			});
		return () => {
			alive = false;
		};
	}, [rpc]);

	useEffect(() => {
		if (!rpc || !jobId || jobState !== "running") return;
		let alive = true;
		const timer = setInterval(() => {
			void rpc
				.request<DeepseekChatJob>("deepseekChat.status", { jobId })
				.then(state => {
					if (alive) setJob(state);
				})
				.catch(() => {});
		}, 400);
		return () => {
			alive = false;
			clearInterval(timer);
		};
	}, [rpc, jobId, jobState]);

	const pickFile = async (): Promise<void> => {
		if (!pickZipFile) return;
		const picked = await pickZipFile().catch(() => null);
		if (picked) setZipPath(picked);
	};

	const start = async (): Promise<void> => {
		if (!rpc || running) return;
		setError(null);
		setJob(null);
		try {
			const res =
				mode === "file"
					? await rpc.request<{ jobId: string }>("deepseekChat.importFile", {
							path: zipPath.trim(),
							cwd: cwd.trim() || undefined,
						})
					: await rpc.request<{ jobId: string }>("deepseekChat.importAccount", {
							cwd: cwd.trim() || undefined,
						});
			setJob({
				jobId: res.jobId,
				kind: mode,
				state: "running",
				phase: mode === "account" ? "requesting" : "extracting",
				done: 0,
				total: 0,
				imported: 0,
				failed: 0,
			});
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	const cancel = async (): Promise<void> => {
		if (!rpc || !jobId) return;
		await rpc.request("deepseekChat.cancel", { jobId }).catch(() => {});
	};

	const phaseKey: DeepseekPhaseKey | undefined = job
		? DEEPSEEK_PHASE_KEYS[job.phase as keyof typeof DEEPSEEK_PHASE_KEYS]
		: undefined;
	const phaseLabel = phaseKey ? t(phaseKey) : (job?.phase ?? "");
	const pct = job && job.total > 0 ? Math.round((job.done / job.total) * 100) : 0;
	const accountUnavailable = limits !== null && !limits.accountAvailable;

	return (
		<section className="gui-import-deepseek" aria-label={t("settings.deepseekChatTitle")}>
			<div className="gui-import-deepseek-head">
				<SourceGlyph source="deepseek" size={12} />
				<span className="gui-import-group-name">{t("settings.deepseekChatTitle")}</span>
				<span className="gui-import-deepseek-modes">
					<button
						type="button"
						className={`gui-import-deepseek-mode${mode === "file" ? " is-on" : ""}`}
						aria-pressed={mode === "file"}
						disabled={running}
						onClick={() => setMode("file")}
					>
						{t("settings.deepseekChatModeFile")}
					</button>
					<button
						type="button"
						className={`gui-import-deepseek-mode${mode === "account" ? " is-on" : ""}`}
						aria-pressed={mode === "account"}
						disabled={running}
						onClick={() => setMode("account")}
					>
						{t("settings.deepseekChatModeAccount")}
					</button>
				</span>
			</div>
			{mode === "file" ? (
				<div className="gui-import-deepseek-row">
					<input
						className="gui-import-deepseek-input"
						value={zipPath}
						placeholder={t("settings.deepseekChatZipPlaceholder")}
						disabled={running}
						onChange={event => setZipPath(event.target.value)}
					/>
					{pickZipFile && (
						<button
							type="button"
							className="gui-btn gui-btn-ghost"
							disabled={running}
							onClick={() => void pickFile()}
						>
							{t("settings.deepseekChatPickFile")}
						</button>
					)}
				</div>
			) : accountUnavailable ? (
				<div className="gui-import-hint">
					<MorphIcon icon={TriangleAlert} size={12} />
					<span>{t("settings.deepseekChatAccountUnavailable")}</span>
				</div>
			) : null}
			<div className="gui-import-deepseek-row">
				<input
					className="gui-import-deepseek-input"
					value={cwd}
					placeholder={t("settings.deepseekChatWorkspacePlaceholder")}
					disabled={running}
					onChange={event => setCwd(event.target.value)}
				/>
				{running ? (
					<button type="button" className="gui-btn gui-btn-ghost" onClick={() => void cancel()}>
						{t("settings.cancel")}
					</button>
				) : (
					<button
						type="button"
						className="gui-btn gui-btn-primary"
						disabled={
							!rpc || (mode === "file" ? zipPath.trim().length === 0 : limits === null || accountUnavailable)
						}
						onClick={() => void start()}
					>
						{t("settings.deepseekChatImport")}
					</button>
				)}
			</div>
			<p className="gui-import-deepseek-note">{t("settings.deepseekChatDuplicateNote")}</p>
			{job && running && (
				<div className="gui-import-progress" role="status">
					<span className="gui-import-progress-track">
						<span className="gui-import-progress-fill" style={{ width: `${pct}%` }} />
					</span>
					<span className="gui-import-progress-text">
						{phaseLabel}
						{job.total > 0
							? ` · ${t("settings.importProgress", { done: String(job.done), total: String(job.total) })}`
							: ""}
					</span>
				</div>
			)}
			{job?.state === "done" && job.result && (
				<span className="gui-import-status-line gui-import-status-line--ok">
					<MorphIcon icon={Check} size={12} />
					<span>
						{t("settings.deepseekChatDone", { count: job.result.imported })}
						{job.result.failed > 0 ? ` · ${t("settings.importFailed", { count: job.result.failed })}` : ""}
						{job.result.reusedExportAt
							? ` · ${t("settings.deepseekChatReused", {
									time: new Date(job.result.reusedExportAt).toLocaleString(),
								})}`
							: ""}
					</span>
				</span>
			)}
			{job?.state === "cancelled" && (
				<span className="gui-import-status-line">
					<span>{t("settings.deepseekChatCancelled")}</span>
				</span>
			)}
			{(job?.state === "error" || error) && (
				<span
					className="gui-import-status-line gui-import-status-line--error"
					title={job?.error ?? error ?? undefined}
				>
					<MorphIcon icon={TriangleAlert} size={12} />
					<span>{job?.error ?? error}</span>
				</span>
			)}
		</section>
	);
}
