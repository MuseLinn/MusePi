import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import type { RpcClient } from "@musepi/client-core";
import {
	applyBotPackage,
	GROK_EXPORT_PROMPT,
	parseBotPackage,
	type ParsedBotPackage,
	previewBotPackage,
	recoverImportDocuments,
} from "@musepi/client-core/src/lib/bot-identity";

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

	const previewGrok = async (): Promise<void> => {
		if (!rpc) return;
		setGrokError(null);
		setGrokDone(null);
		try {
			const docs = recoverImportDocuments(grokText);
			const existing = await rpc.request<Array<{ id: string; name: string }>>("bot.list", {}).catch(() => []);
			const taken = (existing ?? []).map(bot => bot.id);
			const names = (existing ?? []).map(bot => bot.name);
			// Multi-part replies: parse each document, keep the first bot; a
			// second distinct name is surfaced by parseBotPackage's unwrap.
			const parsed = parseBotPackage(docs[0], taken);
			setGrokParsed(parsed);
			setGrokPreview(previewBotPackage(parsed, names));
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

	const useDownload = async (filePath: string): Promise<void> => {
		if (!rpc) return;
		try {
			const read = await rpc.request<{ content: string | null }>("fs.read", { path: filePath });
			if (!read?.content) throw new Error("文件不可读");
			setGrokText(read.content);
			setGrokError(null);
			await previewGrok();
		} catch (error) {
			setGrokError(error instanceof Error ? error.message : String(error));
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

	return (
		<div className="flex flex-col gap-4">
			<p className="text-[13px] text-[var(--color-text-faint)]">
				导入与导出有两层：单个 bot 的导出包（bot 面板菜单导出/导入，见下方清单），以及整台电脑的数据迁移（会话、扩展、记忆、技能、配置，打包/解包由
				Agent 完成——在源机器粘贴「创建压缩包」提示词，目标机器粘贴「恢复」提示词）。
			</p>

			<div className="rounded-lg border border-[var(--border)] p-3">
				<div className="mb-1 text-[13px] font-semibold">Bot 导出包包含什么</div>
				<ul className="mb-2 list-disc pl-5 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
					<li>身份：名称、角色标签、一句介绍、头像、颜色、预设、模型、工作目录、置顶。</li>
					<li>记忆三件全文：IDENTITY / SOUL / USER 三份人格笔记原文。</li>
					<li>技能：该 bot 已批准技能的名与全文（SKILL.md 正文）。</li>
					<li>例行任务：定义全文（触发器、提示词、目标），不含运行历史与状态。</li>
				</ul>
				<div className="mb-1 text-[13px] font-semibold">不包含什么</div>
				<ul className="mb-2 list-disc pl-5 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
					<li>登录信息与凭据：API 密钥、OAuth 登录态、连接器密钥、令牌一律不进导出包。</li>
					<li>会话记录与对话历史、运行状态、主 bot 标记。</li>
				</ul>
				<p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
					导入口径：技能默认待审阅（先进待批队列）、例行任务默认暂停、文件里出现密钥键整包拒绝；新 bot
					ID 重新分配，不覆盖本机已有 bot。导出文件就是单个 JSON，可直接转发或粘贴传递；口令保护为后续可选层，
					本页不提供未生效（无实现背书）的密码开关。
				</p>
			</div>

			<div className="rounded-lg border border-[var(--border)] p-3">
				<div className="mb-1 text-[13px] font-semibold">从 Grok Bot 搬家</div>
				<p className="mb-2 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
					Grok Bot 没有导出按钮。复制下面的提示消息粘贴到你的 Grok Bot 里发送，它会把自己的设置写成
					grok-bot-export 文件（附件、JSON 代码块或 Downloads 文件）；把它的整段回复粘回来先预览再导入。
					容忍周围文本、弯引号、尾随逗号与多段拼接；带密钥键的文档整包拒绝。
				</p>
				<div className="mb-2 flex gap-2">
					<button type="button" className="gui-btn" onClick={() => void copy(GROK_EXPORT_PROMPT, "grok")}>
						{copied === "grok" ? "已复制" : "复制提示消息"}
					</button>
				</div>
				<div className="rounded bg-[var(--color-surface-sunken)] p-2 text-[11px] leading-relaxed text-[var(--color-text-muted)]">
					<pre className="whitespace-pre-wrap font-mono text-[11px]">{GROK_EXPORT_PROMPT}</pre>
				</div>
				<div className="mt-2 flex gap-2">
					<button type="button" className="gui-btn" disabled={!rpc} onClick={() => void scanDownloads()}>
						扫描 Downloads 里的 grok-bot-export 文件
					</button>
				</div>
				{downloads !== null ? (
					downloads.length > 0 ? (
						<ul className="mt-2 flex flex-col gap-1 text-[12px] text-[var(--color-text-muted)]" data-grok-downloads="">
							{downloads.map(file => (
								<li key={file.path}>
									<button type="button" className="gui-btn gui-btn--sm" onClick={() => void useDownload(file.path)}>
										{file.name}
									</button>
								</li>
							))}
						</ul>
					) : (
						<p className="mt-2 text-[12px] text-[var(--color-text-faint)]">Downloads 里没有 grok-bot-export 文件。</p>
					)
				) : null}
				<textarea
					className="gui-input mt-2 w-full"
					data-grok-paste=""
					rows={6}
					value={grokText}
					onChange={event => setGrokText(event.target.value)}
					placeholder="把 Grok Bot 的整段回复粘贴到这里（可含周围文本与多段 JSON）"
				/>
				{grokError ? <p className="mt-2 text-[12px] text-[var(--color-danger, #b42318)]">{grokError}</p> : null}
				{grokDone ? <p className="mt-2 text-[12px] text-[var(--color-text-muted)]">{grokDone}</p> : null}
				{grokPreview ? (
					<div className="mt-2" data-grok-preview="">
						<div className="mb-1 text-[13px] font-semibold">将要导入的内容</div>
						<ul className="list-disc pl-5 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
							<li>
								{grokPreview.botName}：{grokPreview.skills} 个技能（默认关待审）、{grokPreview.routines}{" "}
								条例行（暂停）、{grokPreview.memories} 段记忆
							</li>
							<li>{grokPreview.appsToConnect} 个 apps 将生成待审连接器草稿</li>
							<li>{grokPreview.hasHandover ? "带交接笔记（handover 将置于 SOUL 首段）" : "无交接笔记"}</li>
							{grokPreview.nameTaken ? <li>已有同名 bot，本次将以新 ID 导入不覆盖既有</li> : null}
							{grokPreview.rejectedFields.length > 0 ? (
								<li>不会带过来的字段：{grokPreview.rejectedFields.join("、")}</li>
							) : null}
						</ul>
						<div className="mt-2 flex gap-2">
							<button
								type="button"
								className="gui-btn"
								onClick={() => {
									setGrokPreview(null);
									setGrokParsed(null);
								}}
							>
								返回换一份
							</button>
							<button type="button" className="gui-btn gui-btn-primary" onClick={() => void applyGrok()}>
								确认导入
							</button>
						</div>
					</div>
				) : (
					<div className="mt-2">
						<button type="button" className="gui-btn" disabled={!rpc || grokText.trim() === ""} onClick={() => void previewGrok()}>
							预览将要导入的内容
						</button>
					</div>
				)}
			</div>

			<div className="rounded-lg border border-[var(--border)] p-3">
				<div className="mb-1 text-[13px] font-semibold">从本机其他应用导入</div>
				<p className="mb-2 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
					扫描本机 Claude Code / Codex 的已有配置（只回名字与计数，不回内容）；选中后在 bot
					面板经「导入」入口按保守口径落地：指令进 IDENTITY、技能默认待审、例行强制停。扫描仅复用
					既有发现层（运行时加载与搬进 bot 包是两回事），与连接器面无涉。
				</p>
				{localSources ? (
					<ul className="flex flex-col gap-1 text-[12px] text-[var(--color-text-muted)]">
						{localSources.map(source => (
							<li key={source.id} data-local-discovery={source.id}>
								<span className="font-semibold">{source.name}</span>
								{source.available ? (
									<>
										{" — "}
										{source.contextFiles.length} 个上下文文件、{source.skills.length} 个技能
										{source.skills.length > 0 ? `（${source.skills.join("、")}）` : ""}
									</>
								) : (
									<span> — 不可用：{source.unavailableReason}</span>
								)}
							</li>
						))}
					</ul>
				) : (
					<p className="text-[12px] text-[var(--color-text-faint)]">正在扫描本机来源…</p>
				)}
			</div>

			<div className="rounded-lg border border-[var(--border)] p-3">
				<div className="mb-1 text-[13px] font-semibold">① 源机器：创建压缩包</div>
				<div className="mb-2 flex gap-2">
					<button type="button" className="gui-btn" onClick={() => void copy(archivePrompt, "archive")}>
						{copied === "archive" ? "已复制" : "复制创建压缩包提示词"}
					</button>
				</div>
				<div className="rounded bg-[var(--color-surface-sunken)] p-2 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
					<pre className="whitespace-pre-wrap font-mono text-[11px]">{archivePrompt}</pre>
				</div>
			</div>

			<div className="rounded-lg border border-[var(--border)] p-3">
				<div className="mb-1 text-[13px] font-semibold">② 目标机器：恢复</div>
				<div className="mb-2 flex gap-2">
					<button type="button" className="gui-btn" onClick={() => void copy(restorePrompt, "restore")}>
						{copied === "restore" ? "已复制" : "复制恢复提示词"}
					</button>
				</div>
				<div className="rounded bg-[var(--color-surface-sunken)] p-2 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
					<pre className="whitespace-pre-wrap font-mono text-[11px]">{restorePrompt}</pre>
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
