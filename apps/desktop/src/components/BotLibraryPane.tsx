/**
 * 「资料库」tab —— 这个 Bot 在对话里攒下来的内容（OpenMausBot/GrokBot 形态）。
 *
 * 不是记忆：注入提示的那份文本与记忆摘要归详情页的记忆行（DS 式弹窗）。
 * 这里只有它产出的东西：
 *
 * 1. **文件**：bot 工作区记忆目录里的文件（`memory.workspace`，带 mtime），
 *    按今天 / 更早分组，可搜索、可按日期或名称排序。
 * 2. **技能**：它提议并经批准落进自己技能目录的技能（`bot.skills`），
 *    附仍在排队等批准的提案——批准动作留在岛与通知中心，这里只读。
 *
 * 分类芯片与排序同 GrokBot 资料库：全部 / 文件 / 技能，先缩集合再看内容。
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { ChevronRight, RefreshCw, Search } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";

interface MemoryFile {
	name: string;
	size?: number;
	mtimeMs?: number;
}

interface BotSkillsView {
	approved?: string[];
	pending?: Array<{ id: string; action: "create" | "update"; name: string; description?: string }>;
}

interface BotLibraryPaneProps {
	rpc: RpcClient;
	botId: string;
	/** 打开某个文件的原文（外层负责换页，这里只发意图）。 */
	onOpenFile?(name: string): void;
}

type LibraryChip = "all" | "files" | "skills";
type LibrarySort = "date-desc" | "date-asc" | "name";

function isToday(mtimeMs: number | undefined): boolean {
	if (!mtimeMs) return false;
	const at = new Date(mtimeMs);
	const now = new Date();
	return at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
}

function formatDay(mtimeMs: number | undefined): string {
	if (!mtimeMs) return "";
	const at = new Date(mtimeMs);
	return `${at.getMonth() + 1}/${at.getDate()}`;
}

export function BotLibraryPane({ rpc, botId, onOpenFile }: BotLibraryPaneProps): ReactNode {
	const [files, setFiles] = useState<MemoryFile[] | null>(null);
	const [skills, setSkills] = useState<BotSkillsView | null>(null);
	const [loading, setLoading] = useState(true);
	const [query, setQuery] = useState("");
	const [chip, setChip] = useState<LibraryChip>("all");
	const [sort, setSort] = useState<LibrarySort>("date-desc");

	const load = useCallback(async (): Promise<void> => {
		setLoading(true);
		const [workspace, skillsView] = await Promise.all([
			rpc
				.request<{ files?: MemoryFile[]; supported?: boolean }>("memory.workspace", { botId })
				.catch(() => ({ supported: false, files: [] }) as { files?: MemoryFile[]; supported?: boolean }),
			rpc.request<BotSkillsView>("bot.skills", { id: botId }).catch(() => ({ approved: [], pending: [] })),
		]);
		setFiles(workspace?.supported === false ? [] : (workspace?.files ?? []));
		setSkills(skillsView ?? null);
		setLoading(false);
	}, [rpc, botId]);

	useEffect(() => {
		void load();
	}, [load]);

	const needle = query.trim().toLowerCase();
	const visibleFiles = useMemo(() => {
		const list = (files ?? []).filter(file => !needle || file.name.toLowerCase().includes(needle));
		switch (sort) {
			case "date-asc":
				return [...list].sort((a, b) => (a.mtimeMs ?? 0) - (b.mtimeMs ?? 0));
			case "name":
				return [...list].sort((a, b) => a.name.localeCompare(b.name));
			default:
				return [...list].sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));
		}
	}, [files, needle, sort]);
	const todayFiles = visibleFiles.filter(file => isToday(file.mtimeMs));
	const earlierFiles = visibleFiles.filter(file => !isToday(file.mtimeMs));
	const visibleSkills = (skills?.approved ?? []).filter(name => !needle || name.toLowerCase().includes(needle));
	const visiblePending = (skills?.pending ?? []).filter(item => !needle || item.name.toLowerCase().includes(needle));
	const showFiles = chip !== "skills";
	const showSkills = chip !== "files";
	const nothingAtAll =
		(files?.length ?? 0) === 0 && (skills?.approved?.length ?? 0) === 0 && (skills?.pending?.length ?? 0) === 0;
	const noMatch =
		!loading &&
		!nothingAtAll &&
		((showFiles && visibleFiles.length === 0) ||
			(showSkills && visibleSkills.length === 0 && visiblePending.length === 0));

	const fileGroup = (label: string, group: MemoryFile[]): ReactNode =>
		group.length === 0 ? null : (
			<section className="bm-section" key={label}>
				<div className="bm-section-label">{label}</div>
				<ul className="bm-list">
					{group.map(file => (
						<li key={file.name}>
							<button
								type="button"
								className="bm-row"
								data-library-file={file.name}
								onClick={() => onOpenFile?.(file.name)}
							>
								<span className="bm-row-label">{file.name}</span>
								<span className="bm-row-value">{formatDay(file.mtimeMs)}</span>
								<ChevronRight size={16} aria-hidden className="bm-row-go" />
							</button>
						</li>
					))}
				</ul>
			</section>
		);

	return (
		<div className="bm-page" data-bot-library={botId}>
			<label className="bm-library-search">
				<Search size={14} aria-hidden className="bm-row-icon" />
				<input
					className="bm-input"
					value={query}
					placeholder={t("agents.botLibrarySearch")}
					aria-label={t("agents.botLibrarySearch")}
					onChange={event => setQuery(event.target.value)}
				/>
			</label>

			<div className="bm-library-chips" role="radiogroup" aria-label={t("agents.botManageTabLibrary")}>
				{(
					[
						{ id: "all", labelKey: "agents.botLibraryAll" },
						{ id: "files", labelKey: "agents.botLibraryFiles" },
						{ id: "skills", labelKey: "agents.botLibrarySkills" },
					] as const
				).map(item => (
					<button
						key={item.id}
						type="button"
						role="radio"
						aria-checked={chip === item.id}
						className={`gui-skill-market-chip${chip === item.id ? " gui-skill-market-chip--on" : ""}`}
						data-library-chip={item.id}
						onClick={() => setChip(item.id)}
					>
						{t(item.labelKey)}
					</button>
				))}
				<select
					className="bm-input bm-library-sort"
					value={sort}
					aria-label={t("agents.botLibrarySort")}
					title={t("agents.botLibrarySort")}
					data-library-sort=""
					onChange={event => setSort(event.target.value as LibrarySort)}
				>
					<option value="date-desc">{t("agents.botLibrarySortDateDesc")}</option>
					<option value="date-asc">{t("agents.botLibrarySortDateAsc")}</option>
					<option value="name">{t("agents.botLibrarySortName")}</option>
				</select>
			</div>

			{loading ? (
				<p className="bm-empty">{t("agents.botsMemoryLoading")}</p>
			) : nothingAtAll ? (
				<p className="bm-empty">{t("agents.botLibraryEmpty")}</p>
			) : noMatch ? (
				<p className="bm-empty">{t("agents.botLibraryNoMatch")}</p>
			) : (
				<>
					{showFiles && fileGroup(t("agents.botLibraryGroupToday"), todayFiles)}
					{showFiles && fileGroup(t("agents.botLibraryGroupEarlier"), earlierFiles)}
					{showSkills && (visibleSkills.length > 0 || visiblePending.length > 0) ? (
						<section className="bm-section" data-library-section="skills">
							<div className="bm-section-label">{t("agents.botLibrarySkills")}</div>
							<ul className="bm-list">
								{visibleSkills.map(name => (
									<li key={`approved:${name}`} className="bm-row bm-row--static" data-library-skill={name}>
										<span className="bm-row-label">{name}</span>
									</li>
								))}
								{visiblePending.map(item => (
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
						</section>
					) : null}
				</>
			)}

			<div className="bm-actions">
				<button type="button" className="bm-action" onClick={() => void load()} disabled={loading}>
					<RefreshCw size={14} aria-hidden />
					{t("general.retry")}
				</button>
			</div>
		</div>
	);
}
