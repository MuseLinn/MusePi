/**
 * 「资料库」tab —— 这个 Bot 自己攒下来的东西。
 *
 * 五段，从"它记住了什么"到"它产出过什么"：
 *
 * 1. **记忆**：注入系统提示的那份文本（`memory.view`）。这是它真正带着
 *    上场的东西，不是"记忆条数"这种抽象计数。
 * 2. **记忆摘要**：`memory_summary.md` / `MEMORY.md` 那份人写的摘要——
 *    用户要看的是"它对我了解多少"，一段话比一堆文件路径有用。
 * 3. **资料库文件**：`memory.workspace` 列出的文件，点进去看原文。
 * 4. **学会的技能**：它提议并经批准落进自己技能目录的技能（`bot.skills`），
 *    附仍在排队等批准的提案——批准动作留在岛与通知中心，这里只读。
 * 5. **例行事项**：这个 Bot 的定时任务（行点击跳任务中心并选中该任务；
 *    管理仍只有一个编辑器，入口的「管理」按钮开未过滤的中心）。
 *
 * 为什么不把每段都做成一行"打开设置"：资料库的全部价值是**就地可读**。
 * 一行带你去别处看的链接，等于这一页什么都没说。
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { ChevronRight, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { openScheduledTask } from "../lib/scheduled-task-nav";

interface MemoryFile {
	name: string;
	/** 有的后端带摘要行；没有就是纯文件名。 */
	summary?: string | null;
}

interface MemoryView {
	supported?: boolean;
	files?: MemoryFile[];
	/** 文件所在的绝对目录（只用于展示，不写回）。 */
	dir?: string;
}

interface BotSkillsView {
	approved?: string[];
	pending?: Array<{ id: string; action: "create" | "update"; name: string; description?: string }>;
}

interface RoutineRow {
	id: string;
	name: string;
	enabled?: boolean;
	schedule?: unknown;
	state?: { nextRunAt?: number; lastRunAt?: number; lastStatus?: string };
	/** 旧记录用 botId 归属；新记录用 target。两条都要认。 */
	botId?: string;
	target?: { kind?: string; botId?: string };
}

interface BotLibraryPaneProps {
	rpc: RpcClient;
	botId: string;
	/** 打开某个记忆文件的原文（外层负责换页，这里只发意图）。 */
	onOpenFile?(name: string): void;
	/** 打开任务中心。 */
	onOpenRoutines?(): void;
}

/** 一段可折叠的只读文本。默认收起：这里是"可以查"，不是"必须读"。 */
function TextBlock({
	text,
	loading,
	empty,
	limit = 480,
}: {
	text: string | null;
	loading: boolean;
	empty: string;
	limit?: number;
}): ReactNode {
	const [open, setOpen] = useState(false);
	if (loading) return <p className="bm-empty">{t("agents.botsMemoryLoading")}</p>;
	if (!text?.trim()) return <p className="bm-empty">{empty}</p>;
	const trimmed = text.trim();
	const long = trimmed.length > limit;
	return (
		<div className="bm-text-block">
			<pre className="bm-text-pre">{open || !long ? trimmed : `${trimmed.slice(0, limit)}…`}</pre>
			{long ? (
				<button type="button" className="bm-text-more" onClick={() => setOpen(value => !value)}>
					{open ? t("transcript.trajectoryCollapseAll") : t("transcript.ircShowMore")}
				</button>
			) : null}
		</div>
	);
}

export function BotLibraryPane({ rpc, botId, onOpenFile, onOpenRoutines }: BotLibraryPaneProps): ReactNode {
	const [memory, setMemory] = useState<MemoryView | null>(null);
	const [injected, setInjected] = useState<string | null>(null);
	const [summary, setSummary] = useState<string | null>(null);
	const [routines, setRoutines] = useState<RoutineRow[] | null>(null);
	const [skills, setSkills] = useState<BotSkillsView | null>(null);
	const [loading, setLoading] = useState(true);

	const load = useCallback(async (): Promise<void> => {
		setLoading(true);
		const [memoryView, injectedView, routineList, skillsView] = await Promise.all([
			rpc
				.request<MemoryView>("memory.workspace", { botId })
				.catch(() => ({ supported: false, files: [] }) as MemoryView),
			rpc.request<{ text?: string }>("memory.view", {}).catch(() => ({ text: "" })),
			rpc.request<{ tasks?: RoutineRow[] }>("cron.list").catch(() => ({ tasks: [] })),
			rpc.request<BotSkillsView>("bot.skills", { id: botId }).catch(() => ({ approved: [], pending: [] })),
		]);
		setSkills(skillsView ?? null);
		setMemory(memoryView ?? null);
		setInjected(injectedView?.text ?? "");
		// 摘要优先读两个众所周知的文件名；后端换了文件名时退回记忆文件列表，
		// 不编造内容。
		const files = memoryView?.files ?? [];
		const summaryFile =
			files.find(file => /^memory_summary\.md$/i.test(file.name)) ??
			files.find(file => /^MEMORY\.md$/i.test(file.name));
		if (summaryFile) {
			const read = await rpc
				.request<{ content?: string | null }>("memory.workspaceRead", { botId, name: summaryFile.name })
				.catch(() => ({ content: "" }));
			setSummary(read?.content ?? "");
		} else {
			setSummary("");
		}
		// 只挑属于这个 bot 的任务：cron 记录用 botId 或 target 指向它。
		const mine = (routineList?.tasks ?? []).filter(task => routineBelongsToBot(task, botId));
		setRoutines(mine);
		setLoading(false);
	}, [rpc, botId]);

	useEffect(() => {
		void load();
	}, [load]);

	const files = useMemo(() => memory?.files ?? [], [memory]);
	const supported = memory?.supported !== false;

	return (
		<div className="bm-page" data-bot-library={botId}>
			<section className="bm-section" data-library-section="memory">
				<div className="bm-section-label">{t("agents.botsMemory")}</div>
				<TextBlock text={injected} loading={loading} empty={t("agents.botLibraryMemoryEmpty")} />
			</section>

			<section className="bm-section" data-library-section="summary">
				<div className="bm-section-label">{t("agents.botLibrarySummary")}</div>
				<TextBlock text={summary} loading={loading} empty={t("agents.botLibrarySummaryEmpty")} limit={640} />
			</section>

			<section className="bm-section" data-library-section="files">
				<div className="bm-section-label">{t("agents.botManageLibrary")}</div>
				{loading ? (
					<p className="bm-empty">{t("agents.botsMemoryLoading")}</p>
				) : !supported ? (
					<p className="bm-empty">{t("agents.botsMemoryUnsupported")}</p>
				) : files.length === 0 ? (
					<p className="bm-empty">{t("agents.botsMemoryEmpty")}</p>
				) : (
					<ul className="bm-list">
						{files.map(file => (
							<li key={file.name}>
								<button
									type="button"
									className="bm-row"
									data-library-file={file.name}
									onClick={() => onOpenFile?.(file.name)}
								>
									<span className="bm-row-label">{file.name}</span>
									<ChevronRight size={16} aria-hidden className="bm-row-go" />
								</button>
							</li>
						))}
					</ul>
				)}
			</section>

			<section className="bm-section" data-library-section="skills">
				<div className="bm-section-label">{t("agents.botLibrarySkills")}</div>
				{loading ? (
					<p className="bm-empty">{t("agents.botsMemoryLoading")}</p>
				) : (skills?.approved?.length ?? 0) === 0 && (skills?.pending?.length ?? 0) === 0 ? (
					<p className="bm-empty">{t("agents.botLibrarySkillsEmpty")}</p>
				) : (
					<ul className="bm-list">
						{(skills?.approved ?? []).map(name => (
							<li key={`approved:${name}`} className="bm-row bm-row--static" data-library-skill={name}>
								<span className="bm-row-label">{name}</span>
							</li>
						))}
						{(skills?.pending ?? []).map(item => (
							<li
								key={`pending:${item.id}`}
								className="bm-row bm-row--static"
								data-library-skill-pending={item.id}
							>
								<span className="bm-row-label">
									{item.name} ·{" "}
									{item.action === "create" ? t("agents.learningNew") : t("agents.learningUpdate")}
								</span>
								<span className="bm-row-value">{t("agents.botLibrarySkillsPending")}</span>
							</li>
						))}
					</ul>
				)}
			</section>

			<section className="bm-section" data-library-section="routines">
				<div className="bm-section-label">{t("agents.botRoutines")}</div>
				{loading ? (
					<p className="bm-empty">{t("agents.botsMemoryLoading")}</p>
				) : (routines ?? []).length === 0 ? (
					<p className="bm-empty">{t("agents.botRoutinesEmpty")}</p>
				) : (
					<ul className="bm-list">
						{(routines ?? []).map(task => (
							<li key={task.id}>
								<button
									type="button"
									className="bm-row"
									data-library-routine={task.id}
									onClick={() => openScheduledTask(task.id)}
								>
									<span className="bm-row-label">{task.name}</span>
									<span className="bm-row-value">
										{task.state?.nextRunAt ? formatWhen(task.state.nextRunAt) : t("agents.botRoutinePaused")}
									</span>
								</button>
							</li>
						))}
					</ul>
				)}
				{onOpenRoutines ? (
					<button type="button" className="bm-action" onClick={onOpenRoutines}>
						{t("agents.botLibraryManageRoutines")}
					</button>
				) : null}
			</section>

			<div className="bm-actions">
				<button type="button" className="bm-action" onClick={() => void load()} disabled={loading}>
					<RefreshCw size={14} aria-hidden />
					{t("general.retry")}
				</button>
			</div>
		</div>
	);
}

/**
 * 这个定时任务属于哪个 Bot。
 *
 * 两条判据都必要：新记录用 `target` 指向 bot 的会话，旧记录只有 `botId`。
 * 只认一条会让另一批任务在这个列表里凭空消失。
 */
function routineBelongsToBot(task: RoutineRow, botId: string): boolean {
	if (task.botId === botId) return true;
	if (task.target?.kind === "bot" && task.target.botId === botId) return true;
	return false;
}

/** "3h" / "2d" —— 下一次什么时候跑，人读得懂的那种。 */
function formatWhen(at: number): string {
	const delta = at - Date.now();
	if (delta <= 0) return "<1m";
	const minutes = Math.floor(delta / 60_000);
	if (minutes < 60) return `${Math.max(minutes, 1)}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.floor(hours / 24)}d`;
}
