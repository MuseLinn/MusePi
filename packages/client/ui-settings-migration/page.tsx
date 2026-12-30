import { type RpcClient, t } from "@musepi/client-core";
import { hasBrandIcon, ModelBrandIcon } from "@musepi/client-core/src/components/model-brand-icon";
import {
	applyBotPackage,
	GROK_EXPORT_PROMPT,
	parseBotPackage,
	type ParsedBotPackage,
	previewBotPackage,
	recoverImportDocuments,
} from "@musepi/client-core/src/lib/bot-identity";
import { HeightMorph } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";

/** What this page renders with. Declared here rather than taken from the host's
 *  slot interface: a contribution depends on the members it uses. */
interface MigrationSettingsProps {
	rpc?: RpcClient | null;
}

/** Settings tab: 导入与导出. The daemon's
 *  agent has file tools, so packing/unpacking runs as a prompted workflow:
 *  copy the archive prompt into any MusePi session on the source machine,
 *  then the restore prompt on the target.
 *
 *  Data layout (dirs.ts / daemon server.ts facts):
 *  - agentDir (~/.musepi/agent): durable user data — sessions(+archive)/,
 *    skills/, managed-skills/, memory/, config.yml, prompts/, extensions/,
 *    agent.db (settings + auth credentials + memory DB), github-token.json.
 *  - daemonDir: RUNTIME-ONLY temp dir (os.tmpdir()/musepi-daemon) — socket,
 *    journal/, materialized.db, channels.json. Ephemeral; never a backup
 *    source except channels.json, which lives there too by design. */
interface LocalSourceSummary {
	id: string;
	name: string;
	root: string;
	available: boolean;
	unavailableReason?: string;
	contextFiles: string[];
	skills: string[];
	tools: string[];
	rulesCount?: number;
}

export default function MigrationSettingsPage({ rpc }: MigrationSettingsProps): ReactNode {
	const [dirs, setDirs] = useState<{ agentDir: string; daemonDir: string } | null>(null);
	const [copied, setCopied] = useState<string | null>(null);
	const [localSources, setLocalSources] = useState<LocalSourceSummary[] | null>(null);
	const [grokText, setGrokText] = useState("");
	const [grokPreview, setGrokPreview] = useState<ReturnType<typeof previewBotPackage> | null>(null);
	const [grokParsed, setGrokParsed] = useState<ParsedBotPackage | null>(null);
	const [grokError, setGrokError] = useState<string | null>(null);
	const [grokDone, setGrokDone] = useState<string | null>(null);
	const [downloads, setDownloads] = useState<Array<{ name: string; path: string }> | null>(null);
	// Wizard step focus: the current step expands, finished steps fold to
	// one summary line they can be reopened from. `null` = follow the
	// derived current step (copy → paste → preview → confirm/done).
	const [focusStep, setFocusStep] = useState<number | null>(null);
	const [promptOpen, setPromptOpen] = useState<boolean | "archive" | "restore">(false);
	const [dragOver, setDragOver] = useState(false);
	// Collapsed-first: the Grok card rests as one row; 开始 morphs it into
	// the wizard (HeightMorph), 收起/完成 morphs back. Unstarted, the page
	// is a clean card list — no stepper, no long copy (OpenMausBot parity).
	const [started, setStarted] = useState(false);
	const [backupError, setBackupError] = useState<string | null>(null);
	// Full encrypted backup (#W350): export password pair, import preview +
	// REPLACE confirmation. The single-bot zip path (#W346) is superseded by
	// the full-install backup on this page (OMB dual-track: full backup is
	// the primary surface; the bot zip entry was removed, not kept mixed).
	const [fullExportOpen, setFullExportOpen] = useState(false);
	const [fullPassword, setFullPassword] = useState("");
	const [fullPasswordConfirm, setFullPasswordConfirm] = useState("");
	const [fullBusy, setFullBusy] = useState(false);
	const [fullImportFile, setFullImportFile] = useState<File | null>(null);
	const [fullImportPassword, setFullImportPassword] = useState("");
	const [fullStagedId, setFullStagedId] = useState<string | null>(null);
	const [fullPreview, setFullPreview] = useState<{
		createdAt: string;
		appVersion: string;
		bots: number;
		groups: number;
		routines: number;
		files: number;
	} | null>(null);
	const [fullReplaceText, setFullReplaceText] = useState("");
	const [fullDone, setFullDone] = useState<string | null>(null);
	const currentStep = grokDone ? 3 : grokPreview ? 2 : grokText.trim() ? 1 : copied === "grok" ? 1 : 0;
	const shownStep = grokPreview && focusStep === null ? 2 : (focusStep ?? currentStep);
	const stepState = (step: number): "done" | "current" | "todo" =>
		step < currentStep || (step === 3 && Boolean(grokDone)) ? "done" : step === shownStep ? "current" : "todo";

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request<{ sources: LocalSourceSummary[] }>("bot.localDiscovery", {})
			.then(d => {
				if (alive) setLocalSources(d.sources);
			})
			.catch(() => {});
		void rpc
			.request<{ agentDir: string; daemonDir: string }>("migrate.dirs", {})
			.then(d => {
				if (alive) setDirs({ agentDir: d.agentDir, daemonDir: d.daemonDir });
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);

	const previewGrok = async (textOverride?: string): Promise<void> => {
		if (!rpc) return;
		setGrokError(null);
		setGrokDone(null);
		try {
			const docs = recoverImportDocuments(textOverride ?? grokText);
			const existing = await rpc.request<Array<{ id: string; name: string }>>("bot.list", {}).catch(() => []);
			const taken = (existing ?? []).map(bot => bot.id);
			const names = (existing ?? []).map(bot => bot.name);
			// Multi-part replies: parse each document, keep the first bot; a
			// second distinct name is surfaced by parseBotPackage's unwrap.
			const parsed = parseBotPackage(docs[0], taken);
			setGrokParsed(parsed);
			setGrokPreview(previewBotPackage(parsed, names));
			setFocusStep(2);
		} catch (error) {
			setGrokParsed(null);
			setGrokPreview(null);
			setGrokError(error instanceof Error ? error.message : String(error));
		}
	};

	const applyGrok = async (): Promise<void> => {
		if (!rpc || !grokParsed) return;
		try {
			const summary = await applyBotPackage(rpc, grokParsed);
			const parts = [
				`技能待审 ${summary.skillsParked}`,
				`例行暂停 ${summary.routinesCreated}`,
				`apps 草稿 ${summary.appDraftsCreated}`,
			];
			setGrokDone(`已导入 ${grokParsed.identity.name}：${parts.join("、")}。`);
			setGrokParsed(null);
			setGrokPreview(null);
			setGrokText("");
		} catch (error) {
			setGrokError(error instanceof Error ? error.message : String(error));
		}
	};

	const scanDownloads = async (): Promise<void> => {
		if (!rpc) return;
		try {
			const home = await rpc.request<{ path: string }>("fs.list", { path: "" }).then(
				res => res.path,
				() => "",
			);
			// fs.list with no path lists the daemon home; Downloads sits under it.
			const listed = await rpc.request<{
				entries: Array<{ name: string; path: string; isDir: boolean }>;
				error?: string;
			}>("fs.list", { path: home ? `${home}/Downloads` : "" });
			const found = (listed.entries ?? [])
				.filter(entry => !entry.isDir && /^grok-bot-export[^/\\]*\.(json|md|txt)$/i.test(entry.name))
				.map(entry => ({ name: entry.name, path: entry.path }));
			setDownloads(found);
		} catch {
			setDownloads([]);
		}
	};

	const selectDownload = async (filePath: string): Promise<void> => {
		if (!rpc) return;
		try {
			const read = await rpc.request<{ content: string | null }>("fs.read", { path: filePath });
			if (!read?.content) throw new Error("文件不可读");
			setGrokText(read.content);
			setGrokError(null);
			await previewGrok(read.content);
		} catch (error) {
			setGrokError(error instanceof Error ? error.message : String(error));
		}
	};

	const fullPasswordInvalid =
		fullPassword.length < 12 ||
		new TextEncoder().encode(fullPassword).length > 1024 ||
		fullPassword !== fullPasswordConfirm;

	const exportFullBackup = async (): Promise<void> => {
		if (!rpc || fullPasswordInvalid) return;
		setBackupError(null);
		setFullBusy(true);
		try {
			const created = await rpc.request<{ path: string; filename: string }>("backup.fullExport", {
				password: fullPassword,
			});
			const read = await rpc.request<{ base64?: string; error?: string }>("fs.readBytes", {
				path: created.path,
				maxBytes: 32 * 1024 * 1024,
			});
			if (read.error || typeof read.base64 !== "string") {
				throw new Error(read.error ?? "backup file could not be read for download");
			}
			const bytes = Uint8Array.from(atob(read.base64), c => c.charCodeAt(0));
			const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "application/octet-stream" });
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = created.filename;
			a.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
			setFullExportOpen(false);
			setFullPassword("");
			setFullPasswordConfirm("");
		} catch (error) {
			setBackupError(error instanceof Error ? error.message : String(error));
		} finally {
			setFullBusy(false);
		}
	};

	const previewFullBackup = async (): Promise<void> => {
		if (!rpc || !fullImportFile) return;
		setBackupError(null);
		setFullDone(null);
		setFullBusy(true);
		try {
			const bytes = new Uint8Array(await fullImportFile.arrayBuffer());
			let binary = "";
			for (let i = 0; i < bytes.length; i += 0x8000) {
				binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
			}
			const staged = await rpc.request<{ id: string; summary: NonNullable<typeof fullPreview> }>(
				"backup.fullPreview",
				{ base64: btoa(binary), password: fullImportPassword },
			);
			setFullStagedId(staged.id);
			setFullPreview(staged.summary);
			setFullReplaceText("");
		} catch (error) {
			setFullPreview(null);
			setFullStagedId(null);
			setBackupError(error instanceof Error ? error.message : String(error));
		} finally {
			setFullBusy(false);
		}
	};

	const commitFullBackup = async (): Promise<void> => {
		if (!rpc || !fullStagedId || fullReplaceText !== "REPLACE") return;
		setBackupError(null);
		setFullBusy(true);
		try {
			await rpc.request("backup.fullCommit", { id: fullStagedId });
			setFullDone(t("settings.backupRestartRequired"));
			setFullPreview(null);
			setFullStagedId(null);
			setFullImportFile(null);
			setFullImportPassword("");
			setFullReplaceText("");
		} catch (error) {
			setBackupError(error instanceof Error ? error.message : String(error));
		} finally {
			setFullBusy(false);
		}
	};

	const copy = async (text: string, key: string): Promise<void> => {
		try {
			await navigator.clipboard.writeText(text);
			setCopied(key);
			setTimeout(() => setCopied(null), 1500);
		} catch {
			// clipboard unavailable
		}
	};

	const archivePrompt = `把 MusePi 数据打包成迁移压缩包，用于在新电脑恢复：

1. 打开数据目录 ${dirs?.agentDir ?? "（先获取目录）"}
2. 确认范围后打成 zip（例如 musepi-backup.zip）：
   - 会话：agent 目录下的 sessions/ 与 archive/sessions/（每个会话是 jsonl）
   - 扩展/技能：agent 目录下的 skills、managed-skills、plugins 相关目录
   - 记忆：agent 目录下的 memory 相关文件
   - 配置：agent 目录下的 config.yml 等配置文件
   - 渠道配置：daemon 运行时目录（临时目录）下的 channels.json
3. 凭据处理：github-token.json 不要打进压缩包；注意 API Key/OAuth 登录凭据
   保存在 agent.db 内部，无法在打包层剥离——如实告知用户压缩包含凭据，
   提醒妥善保管，恢复后在目标机器检查并按需重新登录
4. 报告压缩包路径和大小；只读操作，不要修改任何原始数据`;

	const restorePrompt = `从迁移压缩包恢复 MusePi 数据：

1. 检查压缩包内容，确认只包含 musepi 数据（sessions/skills/memory/config/channels.json）
2. 恢复前先为当前数据目录建一个可恢复备份（例如 mv 成 .bak-时间戳）
3. 解压到数据目录：会话/技能/记忆/配置写入 agent 目录；channels.json 写入
   daemon 运行时目录（该目录是临时目录，daemon 重启可能重建）
4. 按当前版本核对数据结构，逐项确认写入成功
5. 提醒用户重新配置：GitHub token 已被排除；agent.db 内的 API Key/OAuth
   凭据与渠道密钥建议在目标机器重新登录或更新
6. 汇报恢复结果：会话数、技能数、配置项`;

	const availSources = (localSources ?? []).filter(source => source.available);
	const totalSkills = availSources.reduce((n, s) => n + s.skills.length, 0);
	const totalContexts = availSources.reduce((n, s) => n + s.contextFiles.length, 0);
	const sourceNames = availSources.map(s => s.name).join(" 和 ");
	const startMigration = (): void => {
		if (grokDone) {
			setGrokDone(null);
			setGrokText("");
			setGrokPreview(null);
			setGrokParsed(null);
			setFocusStep(null);
		}
		setStarted(true);
	};

	const stepDefs = [
		{ n: 0, label: "复制提示词" },
		{ n: 1, label: "粘贴或选文件" },
		{ n: 2, label: "预览清单" },
		{ n: 3, label: "确认导入" },
	];
	const stepSummary = (step: number): string => {
		if (step === 0) return "提示词已复制，去 Grok Bot 里发送";
		if (step === 1)
			return grokText.trim() ? `已收到回复（${grokText.trim().length} 字）` : "粘贴、拖放或从 Downloads 选取";
		if (step === 2)
			return grokPreview ? `${grokPreview.botName}：${grokPreview.skills} 技能 · ${grokPreview.routines} 例行` : "—";
		return grokDone ?? "—";
	};

	return (
		<div className="flex flex-col gap-4">
			{/* Compact export-package contents: definition rows, one line each;
			    the whole-machine migration sentence drops to a footnote. */}

			<div>
				<div className="gui-migration-section-label">导入内容</div>
				<div className="gui-migration-card">
					<HeightMorph morphKey={started ? "open" : "closed"} fade={false} className="gui-migration-grok-morph">
						{started ? (
							<>
								<div className="gui-migration-wizard-head">
									<span className="gui-migration-row-title">从 Grok Bot 迁移</span>
									<button type="button" className="gui-btn gui-btn--sm" onClick={() => setStarted(false)}>
										收起
									</button>
								</div>
								{/* Wizard stepper: current step expands below; finished steps fold
			    to one summary line that can be reopened. */}
								<ol className="gui-migration-steps" aria-label="从 Grok Bot 搬家步骤">
									{stepDefs.map(step => (
										<li
											key={step.n}
											className={`gui-migration-step gui-migration-step--${stepState(step.n)}`}
										>
											<button
												type="button"
												onClick={() => setFocusStep(step.n)}
												aria-current={step.n === shownStep ? "step" : undefined}
											>
												<span className="gui-migration-step-n">
													{stepState(step.n) === "done" ? "✓" : step.n + 1}
												</span>
												<span>{step.label}</span>
											</button>
										</li>
									))}
								</ol>
								{stepDefs
									.filter(step => step.n !== shownStep)
									.map(step => (
										<button
											key={step.n}
											type="button"
											className="gui-migration-step-summary"
											onClick={() => setFocusStep(step.n)}
											data-migration-summary={step.n}
										>
											<span className="gui-migration-step-n">
												{stepState(step.n) === "done" ? "✓" : step.n + 1}
											</span>
											<span className="gui-migration-step-summary-label">{step.label}</span>
											<span className="gui-migration-step-summary-text">{stepSummary(step.n)}</span>
										</button>
									))}

								<div className="rounded-lg border border-[var(--border)] p-3" hidden={shownStep !== 0}>
									<div className="mb-1 text-[13px] font-semibold">从 Grok Bot 搬家 · 第 1 步：复制提示词</div>
									<p className="mb-2 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
										Grok Bot 没有导出按钮。把提示词粘贴给你的 Grok Bot 发送，它会把设置写成 grok-bot-export
										文件（附件、JSON 代码块或 Downloads 文件）。
									</p>
									<div className="mb-2 flex items-center gap-2">
										<button
											type="button"
											className="gui-btn gui-btn-primary"
											onClick={() => void copy(GROK_EXPORT_PROMPT, "grok")}
										>
											{copied === "grok" ? "已复制，去粘贴吧" : "复制提示词"}
										</button>
										<button
											type="button"
											className="gui-btn"
											aria-expanded={promptOpen === true}
											onClick={() => setPromptOpen(current => !current)}
										>
											{promptOpen ? "收起全文" : "查看全文"}
										</button>
									</div>
									{promptOpen ? (
										<div className="rounded bg-[var(--color-surface-sunken)] p-2 text-[11px] leading-relaxed text-[var(--color-text-muted)]">
											<pre className="whitespace-pre-wrap font-mono text-[11px]" data-grok-prompt-full="">
												{GROK_EXPORT_PROMPT}
											</pre>
										</div>
									) : null}
								</div>

								<div className="rounded-lg border border-[var(--border)] p-3" hidden={shownStep !== 1}>
									<div className="mb-1 text-[13px] font-semibold">第 2 步：粘贴、拖放或选文件</div>
									<div className="mt-2 flex gap-2">
										<button
											type="button"
											className="gui-btn"
											disabled={!rpc}
											onClick={() => void scanDownloads()}
										>
											扫描 Downloads
										</button>
									</div>
									{downloads !== null ? (
										downloads.length > 0 ? (
											<ul className="gui-migration-download-chips" data-grok-downloads="">
												{downloads.map(file => (
													<li key={file.path}>
														<button
															type="button"
															className="gui-btn gui-btn--sm"
															onClick={() => void selectDownload(file.path)}
														>
															{file.name}
														</button>
													</li>
												))}
											</ul>
										) : (
											<p className="mt-2 text-[12px] text-[var(--color-text-faint)]">
												Downloads 里没有 grok-bot-export 文件。
											</p>
										)
									) : null}
									<div
										className={`gui-migration-dropzone${dragOver ? " gui-migration-dropzone--over" : ""}`}
										data-grok-dropzone=""
										onDragOver={event => {
											event.preventDefault();
											setDragOver(true);
										}}
										onDragLeave={() => setDragOver(false)}
										onDrop={event => {
											event.preventDefault();
											setDragOver(false);
											const file = event.dataTransfer.files?.[0];
											if (!file) return;
											void file.text().then(text => {
												setGrokText(text);
												setGrokError(null);
											});
										}}
									>
										<textarea
											className="gui-input w-full"
											data-grok-paste=""
											rows={5}
											value={grokText}
											onChange={event => setGrokText(event.target.value)}
											placeholder="把 Grok Bot 的整段回复粘贴到这里，或把文件拖进来（可含周围文本与多段 JSON）"
										/>
										<p className="gui-migration-dropzone-hint">
											拖放文件到此处也可填入 · 容忍周围文本与多段拼接
										</p>
									</div>
									{grokError ? (
										<p className="mt-2 text-[12px] text-[var(--color-danger, #b42318)]">{grokError}</p>
									) : null}
									{grokDone ? (
										<p className="mt-2 text-[12px] text-[var(--color-text-muted)]">{grokDone}</p>
									) : null}
									{!grokPreview ? (
										<div className="mt-2">
											<button
												type="button"
												className="gui-btn gui-btn-primary"
												data-grok-preview-btn=""
												disabled={!rpc || grokText.trim() === ""}
												onClick={() => void previewGrok()}
											>
												导入这些内容
											</button>
										</div>
									) : null}
								</div>

								<div className="rounded-lg border border-[var(--border)] p-3" hidden={shownStep !== 2}>
									<div className="mb-1 text-[13px] font-semibold">第 3 步：预览清单</div>
									{grokPreview ? (
										<div data-grok-preview="">
											<div className="gui-migration-preview-head">
												<span className="gui-migration-preview-bot">{grokPreview.botName}</span>
												{grokPreview.hasHandover ? (
													<span className="gui-migration-status gui-migration-status--ok">
														✓ 交接笔记将置于 SOUL 首段
													</span>
												) : (
													<span className="gui-migration-status">无交接笔记</span>
												)}
												{grokPreview.nameTaken ? (
													<span className="gui-migration-status gui-migration-status--warn">
														同名已存在，将以新 ID 导入不覆盖
													</span>
												) : null}
											</div>
											<div className="gui-migration-count-grid">
												<div className="gui-migration-count-cell">
													<span className="gui-migration-count-n">{grokPreview.skills}</span>
													<span className="gui-migration-count-label">技能 · 默认待审</span>
												</div>
												<div className="gui-migration-count-cell">
													<span className="gui-migration-count-n">{grokPreview.routines}</span>
													<span className="gui-migration-count-label">例行 · 默认暂停</span>
												</div>
												<div className="gui-migration-count-cell">
													<span className="gui-migration-count-n">{grokPreview.memories}</span>
													<span className="gui-migration-count-label">记忆段</span>
												</div>
												<div className="gui-migration-count-cell">
													<span className="gui-migration-count-n">{grokPreview.appsToConnect}</span>
													<span className="gui-migration-count-label">apps 待连草稿</span>
												</div>
											</div>
											{grokPreview.rejectedFields.length > 0 ? (
												<p className="gui-migration-status gui-migration-status--warn">
													不会带过来的字段：{grokPreview.rejectedFields.join("、")}
												</p>
											) : null}
											<div className="mt-2 flex gap-2">
												<button
													type="button"
													className="gui-btn"
													onClick={() => {
														setGrokPreview(null);
														setGrokParsed(null);
														setFocusStep(1);
													}}
												>
													返回换一份
												</button>
												<button
													type="button"
													className="gui-btn gui-btn-primary"
													onClick={() => {
														setFocusStep(3);
														void applyGrok();
													}}
												>
													确认导入
												</button>
											</div>
										</div>
									) : (
										<p className="text-[12px] text-[var(--color-text-faint)]">
											先在第 2 步粘贴内容并点「导入这些内容」。
										</p>
									)}
								</div>

								<div className="rounded-lg border border-[var(--border)] p-3" hidden={shownStep !== 3}>
									<div className="mb-1 text-[13px] font-semibold">第 4 步：确认导入</div>
									{grokDone ? (
										<p className="gui-migration-status gui-migration-status--ok" data-grok-done="">
											✓ {grokDone}
										</p>
									) : grokPreview ? (
										<p className="text-[12px] text-[var(--color-text-muted)]">
											将导入「{grokPreview.botName}」：{grokPreview.skills} 技能、{grokPreview.routines}{" "}
											例行、
											{grokPreview.memories} 记忆、{grokPreview.appsToConnect} apps 草稿。
										</p>
									) : (
										<p className="text-[12px] text-[var(--color-text-faint)]">预览后在这里确认。</p>
									)}
									{grokPreview && !grokDone ? (
										<div className="mt-2 flex gap-2">
											<button type="button" className="gui-btn" onClick={() => setFocusStep(2)}>
												返回预览
											</button>
											<button
												type="button"
												className="gui-btn gui-btn-primary"
												onClick={() => void applyGrok()}
											>
												确认导入
											</button>
										</div>
									) : null}
									{grokDone ? (
										<div className="mt-2">
											<button
												type="button"
												className="gui-btn gui-btn-primary"
												onClick={() => setStarted(false)}
											>
												完成
											</button>
										</div>
									) : null}
								</div>
							</>
						) : (
							<div className="gui-migration-grok-row" data-grok-collapsed="">
								<span className="gui-migration-row-icon" aria-hidden="true">
									<ModelBrandIcon provider="grokbot" modelId="" size={18} />
								</span>
								<span className="gui-migration-row-copy">
									<span className="gui-migration-row-title">从 Grok Bot 迁移</span>
									<span className="gui-migration-row-sub">
										{grokDone ?? "把一个机器人连同其技能、例行任务、记忆和应用草稿一起带过来。"}
									</span>
								</span>
								<button type="button" className="gui-btn" data-grok-start="" onClick={startMigration}>
									{grokDone ? "再次导入" : "开始"}
								</button>
							</div>
						)}
					</HeightMorph>
					<div className="gui-migration-divider" />
					<div className="gui-migration-local-block">
						<div className="gui-migration-subhead">从你的 AI 应用导入</div>
						<p className="gui-migration-local-desc">
							这台电脑上其他 AI 应用的技能与指令文件，只回名字与计数，不回内容。
						</p>
						{localSources ? (
							<>
								<div className="gui-migration-agg-row">
									<span className="gui-migration-row-copy">
										<span className="gui-migration-row-title">技能</span>
										<span className="gui-migration-row-sub">
											{availSources.length ? `${totalSkills} 项，来自 ${sourceNames}` : "未检测到可用来源"}
										</span>
									</span>
									<span className="gui-migration-count-badge">待审</span>
								</div>
								<div className="gui-migration-agg-row">
									<span className="gui-migration-row-copy">
										<span className="gui-migration-row-title">指令文件</span>
										<span className="gui-migration-row-sub">
											{availSources.length
												? `${totalContexts} 个文件，来自 ${sourceNames}`
												: "未检测到可用来源"}
										</span>
									</span>
									<span className="gui-migration-count-badge">进 IDENTITY</span>
								</div>
							</>
						) : null}
						<div className="gui-migration-subhead gui-migration-subhead--dim">来源明细</div>
						{localSources ? (
							<ul className="gui-migration-local-list">
								{localSources.map(source => (
									<li key={source.id} data-local-discovery={source.id} className="gui-migration-local-row">
										<span className="gui-migration-source-mark" aria-hidden="true">
											{hasBrandIcon(source.id, "") ? (
												<ModelBrandIcon provider={source.id} modelId="" size={13} />
											) : (
												<span className="gui-migration-source-mono">
													{source.id.slice(0, 2).toUpperCase()}
												</span>
											)}
										</span>
										<span className="gui-migration-local-name">{source.name}</span>
										{source.available ? (
											<>
												<span className="gui-migration-count-badge">{source.contextFiles.length} 文件</span>
												<span className="gui-migration-count-badge">{source.skills.length} 技能</span>
												{(source.tools?.length ?? 0) > 0 ? (
													<span className="gui-migration-count-badge">{source.tools.length} 工具</span>
												) : null}
												{source.rulesCount !== undefined && source.rulesCount > 0 ? (
													<span className="gui-migration-count-badge">规则 {source.rulesCount} 条</span>
												) : null}
												{source.skills.length > 0 ? (
													<span className="gui-migration-local-skills">{source.skills.join("、")}</span>
												) : null}
												{(source.tools?.length ?? 0) > 0 ? (
													<span className="gui-migration-local-skills">{source.tools.join("、")}</span>
												) : null}
											</>
										) : (
											<span className="gui-migration-status gui-migration-status--warn">
												不可用：{source.unavailableReason}
											</span>
										)}
									</li>
								))}
							</ul>
						) : (
							<p className="text-[12px] text-[var(--color-text-faint)]">正在扫描本机来源…</p>
						)}
						{backupError ? (
							<p className="mt-2 text-[12px] text-[var(--color-danger, #b42318)]" data-backup-error="">
								备份包错误：{backupError}
							</p>
						) : null}
					</div>

					<div className="gui-migration-divider" />
					<div className="gui-migration-backup-block">
						<div className="gui-migration-row gui-migration-row--backup">
							<span className="gui-migration-row-copy">
								<span className="gui-migration-row-title">{t("settings.backupFullExport")}</span>
								<span className="gui-migration-row-sub">
									把本机 MusePi 数据打成迁移压缩包（会话、扩展、技能、记忆、配置）
								</span>
							</span>
							<div className="flex items-center gap-2">
								<button
									type="button"
									className="gui-btn gui-btn-primary"
									data-full-backup-export-open=""
									disabled={!rpc}
									onClick={() => {
										setBackupError(null);
										setFullExportOpen(true);
									}}
								>
									{t("settings.backupExportAction")}
								</button>
								<button type="button" className="gui-btn" onClick={() => void copy(archivePrompt, "archive")}>
									{copied === "archive" ? "已复制" : "复制创建压缩包提示词"}
								</button>
								<button
									type="button"
									className="gui-btn"
									aria-expanded={promptOpen === "archive" ? true : false}
									onClick={() => setPromptOpen(current => (current === "archive" ? false : "archive"))}
								>
									{promptOpen === "archive" ? "收起全文" : "查看全文"}
								</button>
							</div>
						</div>
						{promptOpen === "archive" ? (
							<div className="mt-2 rounded bg-[var(--color-surface-sunken)] p-2 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
								<pre className="whitespace-pre-wrap font-mono text-[11px]">{archivePrompt}</pre>
							</div>
						) : null}
						{fullExportOpen ? (
							<div className="mt-2 flex flex-col gap-2" data-full-backup-export-dialog="">
								<p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
									{t("settings.backupPasswordHint")}
								</p>
								<label className="flex items-center gap-2 text-[12px]">
									<span className="w-28 shrink-0">{t("settings.backupPassword")}</span>
									<input
										type="password"
										className="gui-input flex-1"
										data-full-export-password=""
										value={fullPassword}
										onChange={e => setFullPassword(e.target.value)}
										autoComplete="new-password"
									/>
								</label>
								<label className="flex items-center gap-2 text-[12px]">
									<span className="w-28 shrink-0">{t("settings.backupConfirmPassword")}</span>
									<input
										type="password"
										className="gui-input flex-1"
										data-full-export-confirm=""
										value={fullPasswordConfirm}
										onChange={e => setFullPasswordConfirm(e.target.value)}
										autoComplete="new-password"
									/>
								</label>
								{fullPasswordConfirm.length > 0 && fullPassword !== fullPasswordConfirm ? (
									<p className="text-[12px] text-[var(--color-danger, #b42318)]">
										{t("settings.backupPasswordMismatch")}
									</p>
								) : null}
								<div className="flex items-center gap-2">
									<button
										type="button"
										className="gui-btn gui-btn-primary"
										data-full-backup-export=""
										disabled={!rpc || fullPasswordInvalid || fullBusy}
										onClick={() => void exportFullBackup()}
									>
										{fullBusy ? "…" : t("settings.backupExportAction")}
									</button>
									<button
										type="button"
										className="gui-btn"
										onClick={() => {
											setFullExportOpen(false);
											setFullPassword("");
											setFullPasswordConfirm("");
										}}
									>
										取消
									</button>
								</div>
							</div>
						) : null}
					</div>

					<div className="gui-migration-divider" />
					<div className="gui-migration-backup-block">
						<div className="gui-migration-row gui-migration-row--backup">
							<span className="gui-migration-row-copy">
								<span className="gui-migration-row-title">{t("settings.backupFullImport")}</span>
								<span className="gui-migration-row-sub">
									按提示词把压缩包解压回数据目录（恢复前先备份现数据）
								</span>
							</span>
							<div className="flex items-center gap-2">
								<label className="gui-btn gui-btn-primary" data-full-backup-choose="">
									{t("settings.backupChooseFile")}
									<input
										type="file"
										accept=".musebackup,.ombbackup,.zip,application/zip,application/octet-stream"
										className="hidden"
										onChange={e => {
											const file = e.target.files?.[0] ?? null;
											setFullImportFile(file);
											setFullPreview(null);
											setFullStagedId(null);
											setFullDone(null);
											e.target.value = "";
										}}
									/>
								</label>
								<span className="max-w-44 truncate text-[12px] text-[var(--color-text-faint)]">
									{fullImportFile ? fullImportFile.name : ""}
								</span>
								<input
									type="password"
									className="gui-input"
									data-full-import-password=""
									placeholder={t("settings.backupPassword")}
									value={fullImportPassword}
									onChange={e => setFullImportPassword(e.target.value)}
									autoComplete="current-password"
								/>
								<button
									type="button"
									className="gui-btn"
									data-full-backup-validate=""
									disabled={!rpc || !fullImportFile || fullImportPassword.length < 12 || fullBusy}
									onClick={() => void previewFullBackup()}
								>
									{t("settings.backupValidate")}
								</button>
								<button type="button" className="gui-btn" onClick={() => void copy(restorePrompt, "restore")}>
									{copied === "restore" ? "已复制" : "复制恢复提示词"}
								</button>
								<button
									type="button"
									className="gui-btn"
									aria-expanded={promptOpen === "restore" ? true : false}
									onClick={() => setPromptOpen(current => (current === "restore" ? false : "restore"))}
								>
									{promptOpen === "restore" ? "收起全文" : "查看全文"}
								</button>
							</div>
						</div>
						{promptOpen === "restore" ? (
							<div className="mt-2 rounded bg-[var(--color-surface-sunken)] p-2 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
								<pre className="whitespace-pre-wrap font-mono text-[11px]">{restorePrompt}</pre>
							</div>
						) : null}
						{fullPreview ? (
							<div className="mt-2 flex flex-col gap-2" data-full-backup-preview="">
								<dl className="gui-migration-dl">
									<div>
										<dt>{t("settings.backupCreatedAt")}</dt>
										<dd>{fullPreview.createdAt}</dd>
									</div>
									<div>
										<dt>{t("settings.backupVersion")}</dt>
										<dd>{fullPreview.appVersion}</dd>
									</div>
									<div>
										<dt>{t("settings.backupBots")}</dt>
										<dd>{fullPreview.bots}</dd>
									</div>
									<div>
										<dt>{t("settings.backupGroups")}</dt>
										<dd>{fullPreview.groups}</dd>
									</div>
									<div>
										<dt>{t("settings.backupRoutines")}</dt>
										<dd>{fullPreview.routines}</dd>
									</div>
									<div>
										<dt>{t("settings.backupFiles")}</dt>
										<dd>{fullPreview.files}</dd>
									</div>
								</dl>
								<p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
									{t("settings.backupReplaceWarning")}
								</p>
								<p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
									{t("settings.backupTrustWarning")}
								</p>
								<label className="flex items-center gap-2 text-[12px]">
									<span className="shrink-0">{t("settings.backupConfirmReplace")}</span>
									<input
										type="text"
										className="gui-input"
										data-full-backup-replace-input=""
										value={fullReplaceText}
										onChange={e => setFullReplaceText(e.target.value)}
									/>
								</label>
								<div>
									<button
										type="button"
										className="gui-btn gui-btn-primary"
										data-full-backup-replace=""
										disabled={!rpc || fullReplaceText !== "REPLACE" || fullBusy}
										onClick={() => void commitFullBackup()}
									>
										{t("settings.backupReplace")}
									</button>
								</div>
							</div>
						) : null}
						{fullDone ? (
							<p className="mt-2 text-[12px] text-[var(--color-text-muted)]" data-full-backup-done="">
								{fullDone}
							</p>
						) : null}
					</div>
				</div>
			</div>

			<div>
				<div className="gui-migration-section-label">导出内容</div>
				<div className="gui-migration-card gui-migration-card--pad">
					<dl className="gui-migration-dl">
						<div>
							<dt>身份</dt>
							<dd>名称、角色标签、介绍、头像、颜色、预设、模型、工作目录、置顶</dd>
						</div>
						<div>
							<dt>记忆三件</dt>
							<dd>IDENTITY / SOUL / USER 人格笔记原文</dd>
						</div>
						<div>
							<dt>技能</dt>
							<dd>已批准技能的名与全文（SKILL.md）</dd>
						</div>
						<div>
							<dt>例行任务</dt>
							<dd>定义全文（触发器、提示词、目标），不含运行历史</dd>
						</div>
					</dl>
					<p className="mt-2 text-[12px] text-[var(--color-text-muted)]">
						不包含：凭据与密钥、会话记录、运行状态、主 bot 标记。技能默认待审、例行默认暂停、新 ID 不覆盖既有。
					</p>
					<p className="mt-1 text-[11px] text-[var(--color-text-faint)]">
						整机迁移（会话、扩展、配置打包）由 Agent 提示词完成，见下方两段。
					</p>
				</div>
			</div>

			{dirs && (
				<div className="flex flex-col gap-1 text-[12px] text-[var(--color-text-faint)]">
					<div>
						数据目录：<code className="font-mono">{dirs.agentDir}</code>
					</div>
					<div>
						运行时目录：
						<code className="font-mono">{dirs.daemonDir}</code>
						（临时目录，不随备份迁移）
					</div>
				</div>
			)}

			<div className="gui-settings-warn-note">
				<span className="gui-settings-warn-note-icon" aria-hidden="true">
					⚠️
				</span>
				<span>
					<strong>凭据随包携带：</strong>
					API Key / OAuth 登录凭据保存在 agent.db、渠道密钥在 channels.json——它们会随数据目录进入压缩包， GitHub
					token（github-token.json）已被提示词排除。压缩包请妥善保管，恢复后在目标机器检查并按需重新登录。
				</span>
			</div>
		</div>
	);
}
