import { Segmented, t } from "@musepi/client-core";
import { orderedWeekdayKeys, weekStartIndex } from "@musepi/client-core/src/lib/appearance";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { tintFromText } from "@musepi/client-core/src/lib/bot-tints";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { Icon } from "@musepi/client-ui-primitives";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";

const BOT_FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

/**
 * Task-center views (proma automation-calendar absorption): a calendar
 * month grid and a status board for scheduled tasks, plus the shared
 * schedule-label helper. Both consume the same CronTask list the list
 * view shows — no extra data path.
 */

export interface TaskScheduleShape {
	kind: "once" | "daily" | "weekly" | "monthly" | "cron";
	time?: string;
	times?: string[];
	date?: string;
	weekdays?: number[];
	dayOfMonth?: number;
	cron?: string;
	idleWindow?: { start: string; end: string };
}

export interface TaskCenterTask {
	id: string;
	name: string;
	enabled: boolean;
	/** Owning bot when the routine runs as one; absent = plain cwd task. */
	botId?: string;
	/** Values a `new`/`new_once` target uses when it creates a conversation. */
	create?: { botId?: string };
	triggers: Array<
		| { kind: "schedule"; schedule: TaskScheduleShape }
		| { kind: "watch"; watch: { kind: string }; everyMinutes: number; suppressNote?: boolean }
		| { kind: "chat"; fromBotId?: string; channel?: string; contains?: string[]; where?: Record<string, string[]> }
		| { kind: "git"; contains?: string[]; where?: Record<string, string[]> }
		| { kind: "webhook"; contains?: string[]; where?: Record<string, string[]> }
	>;
	state: {
		lastStatus?: "idle" | "running" | "success" | "error";
		lastError?: string;
		nextRunAt?: number;
	};
}

/** Human schedule label (list/detail/board share one source). */
export function taskScheduleLabel(s: TaskScheduleShape): string {
	switch (s.kind) {
		case "once":
			return `${s.date ?? "?"} ${s.time ?? ""}`.trim();
		case "daily":
			return `${t("settings.scheduledDaily")} ${(s.times?.length ? s.times : s.time ? [s.time] : ["09:00"]).join(" / ")}`;
		case "weekly": {
			const names = [
				t("settings.scheduledSun"),
				t("settings.scheduledMon"),
				t("settings.scheduledTue"),
				t("settings.scheduledWed"),
				t("settings.scheduledThu"),
				t("settings.scheduledFri"),
				t("settings.scheduledSat"),
			];
			return `${t("settings.scheduledWeekly")} ${(s.weekdays ?? []).map(d => names[d] ?? d).join("、")} ${s.time ?? ""}`;
		}
		case "monthly":
			return `${t("settings.scheduledMonthly")} ${s.dayOfMonth ?? 1} ${s.time ?? ""}`;
		case "cron":
			return `${t("settings.scheduledCron")} ${s.cron ?? ""}`;
		default:
			return "";
	}
}

/** Label across all of a task's triggers (calendar/board share one source). */
export function taskTriggersLabel(task: TaskCenterTask): string {
	return task.triggers
		.map(trigger =>
			trigger.kind === "schedule"
				? taskScheduleLabel(trigger.schedule)
				: trigger.kind === "watch"
					? `watch:${trigger.watch.kind} · ${trigger.everyMinutes}m`
					: trigger.kind === "chat"
						? [
								trigger.fromBotId ?? null,
								trigger.channel ?? null,
								...(trigger.contains?.length ? [trigger.contains.slice(0, 3).join(" · ")] : []),
							]
								.filter(Boolean)
								.join(" · ") || t("settings.scheduledTriggerByChat")
						: trigger.kind === "git"
							? (trigger.contains?.join(" · ") ?? t("settings.scheduledTriggerByGit"))
							: (trigger.contains?.join(" · ") ?? t("settings.scheduledTriggerByWebhook")),
		)
		.join(" · ");
}

/** "M月D日 HH:mm" (zh) via the word list — never a hardcoded locale. */
function fmtNextRunAt(epoch: number): string {
	const d = new Date(epoch);
	return t("settings.scheduledNextRun", {
		month: d.getMonth() + 1,
		day: d.getDate(),
		time: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
	});
}

/** Days of a month (1-based) a task is scheduled to run on: the union over
 *  its schedule triggers (watch triggers mark no calendar days). */
function monthRunDays(task: TaskCenterTask, year: number, month: number): number[] {
	const days = new Set<number>();
	for (const trigger of task.triggers) {
		if (trigger.kind !== "schedule") continue;
		for (const day of scheduleRunDays(trigger.schedule, year, month)) days.add(day);
	}
	return [...days].sort((a, b) => a - b);
}

function scheduleRunDays(s: TaskScheduleShape, year: number, month: number): number[] {
	const daysInMonth = new Date(year, month + 1, 0).getDate();
	switch (s.kind) {
		case "daily":
			return Array.from({ length: daysInMonth }, (_, i) => i + 1);
		case "weekly": {
			const wd = new Set(s.weekdays ?? []);
			const out: number[] = [];
			for (let d = 1; d <= daysInMonth; d++) if (wd.has(new Date(year, month, d).getDay())) out.push(d);
			return out;
		}
		case "monthly":
			return s.dayOfMonth !== undefined && s.dayOfMonth <= daysInMonth ? [s.dayOfMonth] : [];
		case "once": {
			if (!s.date) return [];
			const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.date);
			if (!m) return [];
			const y = Number(m[1]);
			const mo = Number(m[2]);
			const d = Number(m[3]);
			return y === year && mo === month + 1 ? [d] : [];
		}
		case "cron":
			// 5-field cron on a month grid: mark days whose dow matches the
			// cron's dow field when it is a plain list (best effort).
			return cronDowDays(s.cron ?? "", year, month);
		default:
			return [];
	}
}

function cronDowDays(exprText: string, year: number, month: number): number[] {
	const expr = exprText.trim().split(/\s+/);
	if (expr.length !== 5) return [];
	const dow = expr[4]!;
	if (dow === "*") return Array.from({ length: new Date(year, month + 1, 0).getDate() }, (_, i) => i + 1);
	if (/^\d+$/.test(dow)) {
		const target = Number(dow) % 7;
		const out: number[] = [];
		for (let d = 1; d <= new Date(year, month + 1, 0).getDate(); d++) {
			if (new Date(year, month, d).getDay() === target) out.push(d);
		}
		return out;
	}
	return [];
}

/** Calendar month grid (proma automation-calendar parity). The grid and
 *  weekday headers follow the settings-page week start — same rotation the
 *  editor's CalendarPicker uses, never a hardcoded Sunday. */
export function TaskCalendarView({
	tasks,
	runs,
	onSelectTask,
}: {
	tasks: TaskCenterTask[];
	runs: { taskId: string; status?: string; startedAt?: number }[];
	onSelectTask?(id: string): void;
}): ReactNode {
	const [cursor, setCursor] = useState(new Date());
	const [selectedDay, setSelectedDay] = useState<number | null>(null);
	const year = cursor.getFullYear();
	const month = cursor.getMonth();
	const startDow = (new Date(year, month, 1).getDay() - weekStartIndex() + 7) % 7;
	const daysInMonth = new Date(year, month + 1, 0).getDate();
	const today = new Date();
	const isToday = (d: number): boolean =>
		today.getFullYear() === year && today.getMonth() === month && today.getDate() === d;
	const monthKey = `${year}-${month}`;

	// day → tasks scheduled that day
	const byDay = new Map<number, TaskCenterTask[]>();
	for (const task of tasks) {
		for (const d of monthRunDays(task, year, month)) {
			const arr = byDay.get(d) ?? [];
			arr.push(task);
			byDay.set(d, arr);
		}
	}
	// day → last run status per task (from run history, newest wins)
	const runStatusByDay = new Map<string, string>();
	for (const run of runs) {
		if (!run.startedAt) continue;
		const d = new Date(run.startedAt);
		if (d.getFullYear() !== year || d.getMonth() !== month) continue;
		runStatusByDay.set(`${d.getDate()}:${run.taskId}`, run.status ?? "success");
	}

	const cells: ReactNode[] = [];
	for (let i = 0; i < startDow; i++)
		cells.push(<div key={`pad-${i}`} className="gui-taskcal-cell gui-taskcal-cell--pad" />);
	for (let d = 1; d <= daysInMonth; d++) {
		const dayTasks = byDay.get(d) ?? [];
		const failed = dayTasks.some(task => runStatusByDay.get(`${d}:${task.id}`) === "error");
		const ran = dayTasks.some(task => runStatusByDay.has(`${d}:${task.id}`));
		cells.push(
			<button
				type="button"
				key={d}
				className={`gui-taskcal-cell${isToday(d) ? " gui-taskcal-cell--today" : ""}${selectedDay === d ? " gui-taskcal-cell--selected" : ""}`}
				disabled={dayTasks.length === 0}
				aria-pressed={selectedDay === d}
				onClick={() => setSelectedDay(d)}
			>
				<span className="gui-taskcal-day">{d}</span>
				{dayTasks.length > 0 && (
					<span
						className={`gui-taskcal-dots${failed ? " gui-taskcal-dots--fail" : ran ? " gui-taskcal-dots--done" : ""}`}
					>
						{dayTasks.slice(0, 3).map(task => (
							<span key={task.id} className="gui-taskcal-dot" />
						))}
						{dayTasks.length > 3 && <span className="gui-taskcal-more">+{dayTasks.length - 3}</span>}
					</span>
				)}
			</button>,
		);
	}

	const isCurrentMonth = today.getFullYear() === year && today.getMonth() === month;

	return (
		<div className="gui-taskcal" data-month={monthKey}>
			<div className="gui-taskcal-head">
				<div className="gui-taskcal-head-nav">
					<button
						type="button"
						className="gui-taskcal-nav"
						onClick={() => setCursor(new Date(year, month - 1, 1))}
						aria-label={t("settings.previousMonth")}
					>
						<Icon name="arrow-left-s" className="h-4 w-4" />
					</button>
					<span className="gui-taskcal-title">{t("settings.taskCalendarMonth", { year, month: month + 1 })}</span>
					<button
						type="button"
						className="gui-taskcal-nav"
						onClick={() => setCursor(new Date(year, month + 1, 1))}
						aria-label={t("settings.nextMonth")}
					>
						<Icon name="arrow-right-s" className="h-4 w-4" />
					</button>
				</div>
				{!isCurrentMonth && (
					<button type="button" className="gui-taskcal-today-btn" onClick={() => setCursor(new Date())}>
						{t("settings.today")}
					</button>
				)}
			</div>
			<div className="gui-taskcal-grid">
				{orderedWeekdayKeys().map(k => (
					<div key={k} className="gui-taskcal-weekday">
						{t(k as never)}
					</div>
				))}
				{cells}
			</div>
			{selectedDay !== null && (
				<div className="gui-taskcal-day-detail">
					{(byDay.get(selectedDay) ?? []).map(task => (
						<button
							type="button"
							key={task.id}
							className="gui-taskcal-day-task"
							onClick={() => onSelectTask?.(task.id)}
						>
							<strong>{task.name || t("settings.scheduledUntitled")}</strong>
							<span>{taskTriggersLabel(task)}</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
}

/** Status board (看板): 待运行 / 已暂停 / 最近失败 columns. */
export interface BoardSessionItem {
	id: string;
	label: string;
	cwd?: string;
	updatedAt?: string;
	working: boolean;
	needsYou: boolean;
	pendingApprovals?: number;
	pendingQuestions?: number;
	failed: boolean;
	paused: boolean;
}

function boardProjectName(cwd?: string): string | null {
	if (!cwd) return null;
	const parts = cwd.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
	return parts[parts.length - 1] || cwd;
}

function boardSessionAge(ts?: string): string {
	if (!ts) return "";
	const ms = Date.parse(ts);
	if (Number.isNaN(ms)) return "";
	const mins = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
	if (mins < 1) return "<1m";
	if (mins < 60) return `${mins}m`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h`;
	const days = Math.floor(hours / 24);
	if (days < 7) return `${days}d`;
	return `${Math.floor(days / 7)}w`;
}

/** Unified 4-column board joining live sessions and scheduled tasks under one
 *  lifecycle model: Running · Needs you · Scheduled · Idle & recent. */
export function TaskBoardView({
	tasks,
	sessions = [],
	onSelectTask,
	onToggle,
	onDelete,
	onOpenSession,
	onArchiveSession,
}: {
	tasks: TaskCenterTask[];
	sessions?: BoardSessionItem[];
	onSelectTask?(id: string): void;
	onToggle?(id: string): void;
	onDelete?(id: string): void;
	onOpenSession?(sessionId: string): void;
	onArchiveSession?(sessionId: string, cwd?: string): void;
}): ReactNode {
	const [kindFilter, setKindFilter] = useState<"all" | "sessions" | "tasks">("all");
	const [projectFilter, setProjectFilter] = useState<string>("all");

	const projectNames = useMemo(() => {
		const set = new Set<string>();
		for (const s of sessions) {
			const name = boardProjectName(s.cwd);
			if (name) set.add(name);
		}
		return [...set].sort((a, b) => a.localeCompare(b));
	}, [sessions]);

	const filteredSessions = useMemo(() => {
		if (kindFilter === "tasks") return [];
		if (projectFilter === "all") return sessions;
		return sessions.filter(s => boardProjectName(s.cwd) === projectFilter);
	}, [sessions, kindFilter, projectFilter]);

	const filteredTasks = useMemo(() => {
		if (kindFilter === "sessions") return [];
		return tasks;
	}, [tasks, kindFilter]);

	const runningSessions = filteredSessions.filter(s => s.working);
	const needsYouSessions = filteredSessions.filter(s => !s.working && (s.needsYou || s.failed));
	const idleSessions = filteredSessions.filter(s => !s.working && !s.needsYou && !s.failed).slice(0, 20);
	const runningTasks = filteredTasks.filter(task => task.state.lastStatus === "running");
	const failedTasks = filteredTasks.filter(task => task.state.lastStatus === "error");
	const scheduledTasks = filteredTasks.filter(
		task => task.state.lastStatus !== "running" && task.state.lastStatus !== "error",
	);

	const columns: Array<{
		key: string;
		title: string;
		tone: string;
		sessions: BoardSessionItem[];
		tasks: TaskCenterTask[];
	}> = [
		{
			key: "running",
			title: t("settings.boardRunning"),
			tone: "gui-taskboard-col--accent",
			sessions: runningSessions,
			tasks: runningTasks,
		},
		{
			key: "needsYou",
			title: t("settings.boardNeedsYou"),
			tone: "gui-taskboard-col--fail",
			sessions: needsYouSessions,
			tasks: failedTasks,
		},
		{
			key: "scheduled",
			title: t("settings.boardScheduled"),
			tone: "",
			sessions: [],
			tasks: scheduledTasks,
		},
		{
			key: "idle",
			title: t("settings.boardIdle"),
			tone: "gui-taskboard-col--muted",
			sessions: idleSessions,
			tasks: [],
		},
	];

	return (
		<div className="gui-taskboard-wrap">
			<div className="gui-taskboard-toolbar">
				<Segmented<"all" | "sessions" | "tasks">
					className="gui-seg--compact"
					value={kindFilter}
					onChange={setKindFilter}
					ariaLabel={t("settings.view")}
					options={[
						{ value: "all", label: t("settings.boardFilterAll") },
						{ value: "sessions", label: t("settings.boardFilterSessions") },
						{ value: "tasks", label: t("settings.boardFilterTasks") },
					]}
				/>
				{projectNames.length >= 2 && kindFilter !== "tasks" && (
					<div className="gui-taskboard-proj-filters">
						<button
							type="button"
							className={`gui-taskboard-proj-pill${projectFilter === "all" ? " gui-taskboard-proj-pill--active" : ""}`}
							onClick={() => setProjectFilter("all")}
						>
							{t("settings.boardAllProjects")}
						</button>
						{projectNames.map(name => (
							<button
								key={name}
								type="button"
								className={`gui-taskboard-proj-pill${projectFilter === name ? " gui-taskboard-proj-pill--active" : ""}`}
								onClick={() => setProjectFilter(name)}
							>
								{name}
							</button>
						))}
					</div>
				)}
			</div>
			<div className="gui-taskboard">
				{columns.map(col => {
					const total = col.sessions.length + col.tasks.length;
					return (
						<div key={col.key} className={`gui-taskboard-col ${col.tone}`}>
							<div className="gui-taskboard-col-head">
								<span>{col.title}</span>
								<span className="gui-taskboard-count">{total}</span>
							</div>
							<div className="gui-taskboard-col-body">
								{total === 0 ? (
									<div className="gui-taskboard-empty">{t("settings.boardEmpty")}</div>
								) : (
									<>
										{col.sessions.map(session => {
											const proj = boardProjectName(session.cwd);
											const age = boardSessionAge(session.updatedAt);
											const reasonBadge =
												col.key === "needsYou"
													? (session.pendingApprovals ?? 0) > 0
														? { text: t("settings.boardNeedsApproval"), tone: "warn" }
														: (session.pendingQuestions ?? 0) > 0
															? { text: t("settings.boardNeedsAnswer"), tone: "warn" }
															: session.failed
																? { text: t("settings.boardRunFailed"), tone: "fail" }
																: null
													: null;
											return (
												<div
													key={`sess:${session.id}`}
													className="gui-taskboard-card gui-taskboard-card--session"
												>
													<button
														type="button"
														className="gui-taskboard-card-main"
														onClick={() => onOpenSession?.(session.id)}
													>
														<span className="gui-taskboard-card-title-row">
															{session.working ? (
																<span className="gui-taskboard-live-dot" aria-hidden />
															) : null}
															<span className="gui-taskboard-card-name">
																{session.label || t("transcript.untitledSession")}
															</span>
														</span>
														<span className="gui-taskboard-card-meta">
															{proj ? (
																<span className="gui-taskboard-card-proj">
																	<Icon name="folder-3" className="h-3 w-3 flex-shrink-0" />
																	<span className="truncate">{proj}</span>
																</span>
															) : null}
															{reasonBadge ? (
																<span
																	className={`gui-taskboard-badge gui-taskboard-badge--${reasonBadge.tone}`}
																>
																	{reasonBadge.text}
																</span>
															) : null}
															{age ? <span className="gui-taskboard-card-age">{age}</span> : null}
														</span>
													</button>
													{onArchiveSession && !session.working ? (
														<div className="gui-taskboard-card-actions">
															<button
																type="button"
																onClick={() => onArchiveSession(session.id, session.cwd)}
																title={t("settings.archive")}
																aria-label={t("settings.archive")}
															>
																<Icon name="archive" className="h-3.5 w-3.5" />
															</button>
														</div>
													) : null}
												</div>
											);
										})}
										{col.tasks.map(task => (
											<div key={`task:${task.id}`} className="gui-taskboard-card">
												<button
													type="button"
													className="gui-taskboard-card-main"
													onClick={() => onSelectTask?.(task.id)}
												>
													<span className="gui-taskboard-card-title-row">
														<Icon name="time" className="h-3 w-3 flex-shrink-0 opacity-60" />
														<span className="gui-taskboard-card-name">
															{task.name || t("settings.scheduledUntitled")}
														</span>
													</span>
													<span className="gui-taskboard-card-sched">{taskTriggersLabel(task)}</span>
													{task.state.nextRunAt && task.enabled && (
														<span className="gui-taskboard-card-next">
															{t("settings.scheduledNext")} {fmtNextRunAt(task.state.nextRunAt)}
														</span>
													)}
													{col.key === "needsYou" && task.state.lastError && (
														<span className="gui-taskboard-card-err">{task.state.lastError}</span>
													)}
												</button>
												<div className="gui-taskboard-card-actions">
													<button
														type="button"
														onClick={() => onToggle?.(task.id)}
														title={task.enabled ? t("settings.boardPause") : t("settings.boardResume")}
														aria-label={
															task.enabled ? t("settings.boardPause") : t("settings.boardResume")
														}
													>
														{task.enabled ? (
															<Icon name="pause" className="h-3.5 w-3.5" />
														) : (
															<Icon name="play" className="h-3.5 w-3.5" />
														)}
													</button>
													<button
														type="button"
														onClick={() => onDelete?.(task.id)}
														title={t("settings.boardDelete")}
														aria-label={t("settings.boardDelete")}
													>
														<Icon name="delete-bin" className="h-3.5 w-3.5" />
													</button>
												</div>
											</div>
										))}
									</>
								)}
							</div>
						</div>
					);
				})}
			</div>
		</div>
	);
}

/** One finished (or running) run, newest first — the shape cron.list carries. */
export interface TaskRunLite {
	id: string;
	taskId: string;
	startedAt: number;
	finishedAt?: number;
	status: string;
	error?: string;
	sessionId?: string;
	summary?: string;
	/** Which trigger fired this run: `schedule:<kind>` or `watch:<subkind>`. */
	trigger?: string;
	/** Watch runs: what was observed to change. */
	note?: string;
}

/** Human label for a run's recorded trigger source. Mirrors the detail
 *  panel's copy (same locale keys) — kept local because the page component
 *  imports this module, not the other way round. */
function runSourceLabel(trigger: string | undefined): string | null {
	if (!trigger) return null;
	if (trigger === "manual") return t("settings.scheduledRunManual");
	if (trigger.startsWith("watch:")) {
		const sub = trigger.slice("watch:".length);
		if (sub === "files") return t("settings.scheduledWatchFiles");
		if (sub === "command") return t("settings.scheduledWatchCommand");
		if (sub === "http") return t("settings.scheduledWatchHttp");
		return trigger;
	}
	if (trigger.startsWith("schedule")) return t("settings.scheduledTriggerBySchedule");
	return trigger;
}

/**
 * Execution history across every task (the 日程「执行记录」view): newest runs
 * first with what each run said, jumping to its task or its run session.
 * Runs come from the same cron.list payload the calendar already consumes —
 * no extra data path; the per-task disclosure in the detail panel remains
 * the deep view.
 */
export function TaskRunsView({
	tasks,
	runs,
	botNames,
	botIdentities,
	onSelectTask,
	onOpenSession,
}: {
	tasks: TaskCenterTask[];
	runs: TaskRunLite[];
	botNames?: Record<string, string>;
	/** Bot face facts (avatar/tint) for the owner chip; absent = text only. */
	botIdentities?: Readonly<Record<string, { name: string; avatar?: string; color?: string }>>;
	onSelectTask?(id: string): void;
	onOpenSession?(id: string): void;
}): ReactNode {
	const byId = new Map(tasks.map(task => [task.id, task]));
	const ordered = [...runs].sort((a, b) => b.startedAt - a.startedAt);
	if (ordered.length === 0) {
		return <div className="gui-scheduled-empty">{t("settings.taskHistoryEmpty")}</div>;
	}
	return (
		<div className="gui-scheduled-runs-list" role="list">
			{ordered.map(run => {
				const task = byId.get(run.taskId);
				const duration =
					run.finishedAt && run.finishedAt >= run.startedAt
						? `${Math.round((run.finishedAt - run.startedAt) / 1000)}s`
						: null;
				return (
					<div key={run.id} className="gui-scheduled-run" role="listitem">
						<button type="button" className="gui-scheduled-run-main" onClick={() => onSelectTask?.(run.taskId)}>
							<strong>{task?.name || t("settings.scheduledUntitled")}</strong>
							{(() => {
								const destBotId = task?.create?.botId ?? task?.botId;
								const botInfo = destBotId ? botIdentities?.[destBotId] : undefined;
								if (!destBotId) return null;
								if (!botInfo) {
									return <span className="gui-scheduled-run-bot">{botNames?.[destBotId] ?? destBotId}</span>;
								}
								const face = botFace({ id: destBotId, avatar: botInfo.avatar }, BOT_FACE_IDS);
								const tint = botInfo.color ?? tintFromText(botInfo.name);
								return (
									<span className="gui-scheduled-run-bot">
										<AgentAvatar
											state="listening"
											size={16}
											preset={face.preset}
											seed={face.seed}
											style={face.style}
											tint={tint}
										/>
										<span style={{ color: tint }}>{botNames?.[destBotId] ?? botInfo.name}</span>
									</span>
								);
							})()}
							<span className={`gui-cron-status gui-cron-status--${run.status}`}>
								{t(`scheduled status ${run.status}` as never)}
							</span>
							{runSourceLabel(run.trigger) && (
								<span className="gui-scheduled-run-source">{runSourceLabel(run.trigger)}</span>
							)}
							<span className="gui-scheduled-run-when">
								{fmtNextRunAt(run.startedAt)}
								{duration ? ` · ${duration}` : ""}
							</span>
							{run.note && <span className="gui-scheduled-run-note">{run.note}</span>}
							{(run.summary || run.error) && (
								<span className="gui-scheduled-run-said">{run.summary || run.error}</span>
							)}
						</button>
						{run.sessionId && onOpenSession && (
							<button
								type="button"
								className="gui-btn-ghost gui-scheduled-run-open"
								title={t("settings.scheduledOpenSession")}
								onClick={() => onOpenSession(run.sessionId!)}
							>
								<Icon name="external-link" className="h-4 w-4" />
							</button>
						)}
					</div>
				);
			})}
		</div>
	);
}
