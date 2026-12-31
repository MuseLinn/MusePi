import { archiveSession, type RpcClient, Segmented, t, useArchivedSessions } from "@musepi/client-core";
import { orderedWeekdayKeys, WEEKDAY_KEYS, weekStartIndex } from "@musepi/client-core/src/lib/appearance";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { useBotPhoto } from "@musepi/client-core/src/lib/bot-photo";
import { tintFromText } from "@musepi/client-core/src/lib/bot-tints";
import { pathBaseName, projectLabels } from "@musepi/client-core/src/lib/project-label";
import { clearTaskNav, publishTaskNav, subscribeTaskNavAction } from "@musepi/client-core/src/lib/scheduled-task-nav";
import type { TaskCenterView } from "@musepi/client-core/src/lib/scheduled-task-types";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { WorkspacePageHeader } from "@musepi/client-ui-layout/src/client/WorkspacePageHeader";
import { Checkbox, DialogFrame, Disclosure, GuiSelect, Icon } from "@musepi/client-ui-primitives";
import { MenuPopup } from "@musepi/client-ui-primitives/client";
import {
	Calendar as CalendarIcon,
	History as HistoryIcon,
	Kanban as KanbanIcon,
	ListChecks as ListChecksIcon,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { type ScheduleTargetChoice, targetChoiceOf, targetForChoice } from "../../lib/schedule-target";
import {
	type BoardSessionItem,
	TaskBoardView,
	type TaskCalendarAgendaItem,
	type TaskCalendarFeed,
	TaskCalendarView,
	TaskRunsView,
} from "./TaskCenterViews";

/**
 * Scheduled tasks (例行任务) — openchamber scheduled-task parity.
 * Tasks persist on the daemon (~/.musepi/crons.json); the daemon scans
 * every 30s and runs each due task's prompt in a fresh session bound to
 * its cwd. Layout mirrors openchamber: workspaces (by cwd) on the left,
 * a detail panel for the selected task on the right; the editor offers
 * multiple daily times, weekday multi-select, a calendar for one-off
 * runs, cron examples with next-run preview, timezone, model and
 * thinking level.
 */

interface CronSchedule {
	kind: "once" | "daily" | "weekly" | "monthly" | "cron";
	/** HH:mm — weekly / monthly / once fallback */
	time?: string;
	/** HH:mm list — daily (openchamber: multiple fire times) */
	times?: string[];
	/** YYYY-MM-DD — once */
	date?: string;
	/** 0 (Sun) .. 6 (Sat) — weekly */
	weekdays?: number[];
	/** 1..31 — monthly */
	dayOfMonth?: number;
	/** cron expression (5 fields) — kind=cron */
	cron?: string;
	/** Idle-run window (闲时任务): HH:mm–HH:mm; due runs outside defer. */
	idleWindow?: { start: string; end: string };
	timezone?: string;
}

/** Mirrors the wire WatchSpec (daemon/crons.ts is the authority). */
type WatchSpec =
	| { kind: "files"; paths: string[] }
	| { kind: "command"; command: string; cwd?: string; track?: string[] }
	| { kind: "tool"; toolName: string; args: Record<string, unknown>; track?: string[] }
	| { kind: "http"; url: string; track?: string[] };

/** Mirrors the wire ScheduleTrigger (daemon/crons.ts is the authority). */
type ScheduleTrigger =
	| { kind: "schedule"; schedule: CronSchedule }
	| { kind: "watch"; watch: WatchSpec; everyMinutes: number; suppressNote?: boolean }
	| { kind: "chat"; fromBotId?: string; channel?: string; contains?: string[]; where?: Record<string, string[]> }
	| {
			kind: "channel";
			channel?: string;
			chat?: string;
			sender?: string;
			contains?: string[];
			regex?: string;
			where?: Record<string, string[]>;
	  }
	| {
			kind: "mail";
			account?: string;
			mailbox?: string;
			from?: string;
			subject?: string;
			contains?: string[];
			regex?: string;
			where?: Record<string, string[]>;
			everyMinutes: number;
	  }
	| { kind: "git"; contains?: string[]; regex?: string; where?: Record<string, string[]> }
	| { kind: "webhook"; contains?: string[]; regex?: string; where?: Record<string, string[]> };

interface CronPreflight {
	command: string;
	mode?: "gate" | "only";
	timeoutMs?: number;
}

interface CronTask {
	id: string;
	name: string;
	enabled: boolean;
	triggers: ScheduleTrigger[];
	/** Epoch ms after which the task stops firing (ended state). */
	endsAt?: number;
	prompt: string;
	/** Optional zero-token shell precheck before waking the model. */
	preflight?: CronPreflight;
	cwd: string;
	/** The bot this routine belongs to; absent = a plain cwd-bound task. */
	botId?: string;
	/** Do not announce this task's runs (the run still happens). */
	silent?: boolean;
	/** Where each run lands. Absent on an older record, which means `new`. */
	target?: { kind: "session"; sessionId: string } | { kind: "new_once"; createdSessionId?: string } | { kind: "new" };
	/** Values a `new`/`new_once` target uses when it creates a conversation. */
	create?: { cwd?: string; model?: string; thinkingLevel?: "default" | "low" | "medium" | "high"; botId?: string };
	model?: string;
	thinkingLevel?: "default" | "low" | "medium" | "high";
	state: {
		createdAt: number;
		lastRunAt?: number;
		lastStatus?: "idle" | "running" | "success" | "error" | "skipped";
		lastError?: string;
		lastSessionId?: string;
		/** What the most recent run last said, recorded by the daemon. */
		lastResult?: string;
		nextRunAt?: number;
	};
}

/** Non-null fallback for dialog data props during DialogFrame's exit frame
 *  (draft/deleteTarget are already null then — same pattern as
 *  SaveImageDialog's `?? ""`). Must be a valid CronTask so CronEditor's
 *  useState initializers and task.name renders never see null. */
const EMPTY_TASK: CronTask = {
	id: "",
	name: "",
	enabled: true,
	triggers: [{ kind: "schedule", schedule: { kind: "cron", cron: "" } }],
	prompt: "",
	cwd: "",
	state: { createdAt: 0 },
};

/** An editable copy of a task for the editor. Triggers are normalized (a
 *  task without any gets one default schedule trigger) and their arrays
 *  cloned, so typing in the form never writes through to the source — the
 *  starter templates are module constants, and a shared `times`/`weekdays`
 *  array would leak one open into the next. */
function seedTask(task: CronTask): CronTask {
	const source = task.triggers?.length
		? task.triggers
		: [{ kind: "schedule" as const, schedule: { kind: "daily" as const, times: ["09:00"] } }];
	const triggers = source.map(t => {
		if (t.kind === "schedule") {
			const schedule: CronSchedule = { ...t.schedule };
			if (schedule.times) schedule.times = [...schedule.times];
			if (schedule.weekdays) schedule.weekdays = [...schedule.weekdays];
			return { ...t, schedule };
		}
		if (t.kind === "watch") {
			if (t.watch.kind === "files") return { ...t, watch: { ...t.watch, paths: [...t.watch.paths] } };
			if (t.watch.kind === "tool") {
				return {
					...t,
					watch: {
						...t.watch,
						args: { ...t.watch.args },
						...(t.watch.track ? { track: [...t.watch.track] } : {}),
					},
				};
			}
			return { ...t, watch: { ...t.watch, ...(t.watch.track ? { track: [...t.watch.track] } : {}) } };
		}
		// Chat/git/webhook (#W249): clone the filter arrays so typing in the
		// editor never writes through to the source record.
		const cloneFilter = <T extends { contains?: string[]; where?: Record<string, string[]> }>(trigger: T): T => ({
			...trigger,
			...(trigger.contains ? { contains: [...trigger.contains] } : {}),
			...(trigger.where
				? { where: Object.fromEntries(Object.entries(trigger.where).map(([k, v]) => [k, [...v]])) }
				: {}),
		});
		return cloneFilter(t);
	});
	return { ...task, triggers, ...(task.preflight ? { preflight: { ...task.preflight } } : {}) };
}

interface CronRun {
	id: string;
	taskId: string;
	startedAt: number;
	finishedAt?: number;
	status: string;
	error?: string;
	sessionId?: string;
	/** What the run last said, recorded by the daemon. */
	summary?: string;
	/** Which trigger fired this run: `schedule:<kind>` or `watch:<subkind>`. */
	trigger?: string;
	/** Watch runs: what was observed to change. */
	note?: string;
}

/** Starter templates for the empty state (KiroCrew 日程 parity): one click
 *  opens the editor prefilled; name/prompt resolve through locale at click
 *  time so the saved task carries the reader's language. */
function capitalize(value: string): string {
	return value.slice(0, 1).toUpperCase() + value.slice(1);
}

const TASK_TEMPLATES: Array<{
	key: "nightly" | "errors" | "standup" | "deploy";
	schedule: CronSchedule;
}> = [
	{ key: "nightly", schedule: { kind: "daily", times: ["02:00"] } },
	{ key: "errors", schedule: { kind: "cron", cron: "0 */6 * * *" } },
	{ key: "standup", schedule: { kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "08:45" } },
	{ key: "deploy", schedule: { kind: "cron", cron: "*/30 * * * *" } },
];

const TIMEZONES = [
	"Asia/Shanghai",
	"Asia/Tokyo",
	"Asia/Singapore",
	"Europe/London",
	"Europe/Berlin",
	"America/New_York",
	"America/Los_Angeles",
	"UTC",
];

const CRON_EXAMPLES: Array<{ expr: string; label: string }> = [
	{ expr: "*/5 * * * *", label: "scheduled cron ex every5" },
	{ expr: "0 * * * *", label: "scheduled cron ex hourly" },
	{ expr: "0 9 * * 1", label: "scheduled cron ex monday9" },
	{ expr: "0 9,17 * * *", label: "scheduled cron ex 9and17" },
	{ expr: "0 0 1 * *", label: "scheduled cron ex month1" },
];

function scheduleLabel(s: CronSchedule): string {
	// Any explicitly picked timezone is shown; unset → daemon host local.
	const tz = s.timezone ? ` (${s.timezone})` : "";
	switch (s.kind) {
		case "once":
			return `${s.date ?? "?"} ${s.time ?? ""}`.trim();
		case "daily": {
			const times = s.times?.length ? s.times : s.time ? [s.time] : [];
			return `${t("settings.scheduledDaily")} ${times.join(" / ")}${tz}`;
		}
		case "weekly":
			return `${t("settings.scheduledWeekly")} ${(s.weekdays ?? []).map(d => t(WEEKDAY_KEYS[d] as never)).join("")} ${s.time ?? ""}`;
		case "monthly":
			return `${t("settings.scheduledMonthly")} ${s.dayOfMonth ?? "?"} ${s.time ?? ""}`;
		case "cron":
			return `cron ${s.cron ?? ""}`;
	}
}

function watchTriggerLabel(w: WatchSpec): string {
	switch (w.kind) {
		case "files":
			return `${t("settings.scheduledWatchFiles")}: ${w.paths.join(", ")}`;
		case "command":
			return `${t("settings.scheduledWatchCommand")}: ${w.command}`;
		case "http":
			return `${t("settings.scheduledWatchHttp")}: ${w.url}`;
		case "tool":
			return `${t("settings.scheduledWatchTool")}: ${w.toolName}`;
	}
}

/** The bot facts the destination display needs: face + tint + name. */
export interface DestBotInfo {
	name: string;
	avatar?: string;
	color?: string;
}

const BOT_FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

/** The destination bot as the lane draws it: the same AgentAvatar face
 *  (preset/seed from the identity's avatar field, photo fetched the same
 *  way the bot settings preview does) beside the name in the bot's own
 *  tint — its chosen color, or the name-derived palette entry the tint
 *  shuffle starts from. */
function DestBotFace({
	botId,
	bot,
	rpc,
}: {
	botId: string;
	bot: DestBotInfo;
	rpc?: { request(method: string, params?: Record<string, unknown>): Promise<unknown> };
}): ReactNode {
	const face = botFace({ id: botId, avatar: bot.avatar }, BOT_FACE_IDS);
	const photoSrc = useBotPhoto(
		(rpc ?? null) as unknown as RpcClient | null,
		face.preset === "photo" ? botId : null,
		face.preset === "photo",
	);
	const tint = bot.color ?? tintFromText(bot.name);
	return (
		<span className="gui-scheduled-detail-bot">
			<AgentAvatar
				state="listening"
				size={20}
				preset={face.preset}
				seed={face.seed}
				style={face.style}
				tint={tint}
				photoSrc={photoSrc}
			/>
			<span className="gui-scheduled-detail-bot-name" style={{ color: tint }}>
				{bot.name}
			</span>
		</span>
	);
}

function triggersLabel(task: CronTask): string {
	const base = task.triggers
		.map(trigger =>
			trigger.kind === "schedule"
				? scheduleLabel(trigger.schedule)
				: trigger.kind === "watch"
					? `${watchTriggerLabel(trigger.watch)} · ${t("settings.scheduledEveryMinutes")} ${trigger.everyMinutes}`
					: trigger.kind === "chat"
						? [
								trigger.fromBotId ?? null,
								trigger.channel ?? null,
								...(trigger.contains?.length ? [trigger.contains.slice(0, 3).join(" · ")] : []),
							]
								.filter(Boolean)
								.join(" · ") || t("settings.scheduledTriggerByChat")
						: trigger.kind === "channel"
							? [
									trigger.channel ?? null,
									trigger.chat ? `chat ${trigger.chat}` : null,
									trigger.sender ? `from ${trigger.sender}` : null,
									...(trigger.contains?.length ? [trigger.contains.slice(0, 3).join(" · ")] : []),
									...(trigger.regex ? [`/${trigger.regex}/`] : []),
								]
									.filter(Boolean)
									.join(" · ") || t("settings.scheduledTriggerByChannel")
							: trigger.kind === "mail"
								? [
										trigger.mailbox ?? "INBOX",
										trigger.from ?? null,
										trigger.subject ?? null,
										...(trigger.contains?.length ? [trigger.contains.slice(0, 3).join(" · ")] : []),
										...(trigger.regex ? [`/${trigger.regex}/`] : []),
									]
										.filter(Boolean)
										.join(" · ")
								: trigger.kind === "git"
									? (trigger.contains?.join(" · ") ?? t("settings.scheduledTriggerByGit"))
									: trigger.kind === "webhook"
										? (trigger.contains?.join(" · ") ?? t("settings.scheduledTriggerByWebhook"))
										: "",
		)
		.join(" · ");
	return task.endsAt !== undefined && Date.now() > task.endsAt ? `${base} · ${t("settings.scheduledEnded")}` : base;
}

/** Ended = the end bound has passed. Distinct from disabled (paused): an
 *  ended task stays ended even when re-enabled, until endsAt is cleared. */
function taskEnded(task: Pick<CronTask, "endsAt">): boolean {
	return task.endsAt !== undefined && Date.now() > task.endsAt;
}

/** The bot a task's created conversations belong to (create.botId wins over
 *  the legacy owner field, matching the daemon's resolution order). */
function taskDestBotId(task: Pick<CronTask, "botId" | "create" | "target">): string | undefined {
	// Mirrors the daemon's targetBotIdOf precedence: a legacy `bot:<id>` target
	// first, then `create.botId` over the top-level `botId` field.
	if (
		task.target?.kind === "session" &&
		typeof task.target.sessionId === "string" &&
		task.target.sessionId.startsWith("bot:")
	) {
		const id = task.target.sessionId.slice("bot:".length).trim();
		if (id) return id;
	}
	const id = task.create?.botId?.trim() || task.botId?.trim();
	return id || undefined;
}

/** Human label for a run's recorded trigger source (`schedule:<kind>` /
 *  `watch:<subkind>` / `manual`); unknown values read as themselves. */
export function runSourceLabel(trigger: string | undefined): string | null {
	if (!trigger) return null;
	if (trigger === "manual") return t("settings.scheduledRunManual");
	if (trigger.startsWith("watch:")) {
		const sub = trigger.slice("watch:".length);
		if (sub === "files") return t("settings.scheduledWatchFiles");
		if (sub === "command") return t("settings.scheduledWatchCommand");
		if (sub === "http") return t("settings.scheduledWatchHttp");
		return trigger;
	}
	if (trigger.startsWith("channel:")) return t("settings.scheduledTriggerByChannel");
	if (trigger === "mail") return t("settings.scheduledTriggerByMail");
	if (trigger.startsWith("schedule")) return t("settings.scheduledTriggerBySchedule");
	return trigger;
}

/** Local-calendar `yyyy-mm-dd` for an epoch-ms instant (never UTC-shifted). */
function localDateOf(ms: number): string {
	const d = new Date(ms);
	const pad = (n: number): string => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local `HH:mm` for an epoch-ms instant. */
function localTimeOf(ms: number): string {
	const d = new Date(ms);
	const pad = (n: number): string => String(n).padStart(2, "0");
	return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtTime(ms?: number): string {
	if (!ms) return "—";
	const d = new Date(ms);
	return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Compact run-duration label: 42s / 3m05s / 1h12m. */
function fmtDuration(ms: number): string {
	const s = Math.max(1, Math.round(ms / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m${String(s % 60).padStart(2, "0")}s`;
	return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
}

/** Openchamber-style relative label: 刚刚 / N 分钟后 / HH:mm. */
function fmtRelative(ms: number): string {
	const diff = ms - Date.now();
	if (diff > -60_000 && diff < 90_000) return t("settings.scheduledSoon");
	const abs = Math.abs(diff);
	if (abs < 60 * 60_000) {
		const m = Math.max(1, Math.round(abs / 60_000));
		return diff >= 0 ? t("settings.scheduledMin", { count: m }) : t("settings.scheduledMinAgo", { count: m });
	}
	return fmtTime(ms);
}

const STATUS_CLASS: Record<string, string> = {
	success: "gui-cron-status--ok",
	error: "gui-cron-status--err",
	running: "gui-cron-status--run",
	skipped: "gui-cron-status--skip",
};

export function ScheduledTasksPage({
	rpc,
	onOpenSession,
	initialTaskId = null,
	newForBot = null,
}: {
	rpc?: {
		request(method: string, params?: Record<string, unknown>): Promise<unknown>;
		/** Daemon broadcast stream — crons.changed instant refresh. Absent
		 *  on mock/plain clients; the 30s poll keeps working without it. */
		addEventListener?(handler: (event: { payload?: unknown }) => void): () => void;
	};
	onBack(): void;
	/** Open a session by id (openchamber scheduled-task parity: the task
	 *  page jumps to the latest run's session). */
	onOpenSession?(id: string): void;
	/** Preselect this task on open — set when the chat's `schedule_task`
	 *  card jumps here (issue #11), so the editor is already on the task the
	 *  agent just created instead of the top of the list. */
	initialTaskId?: string | null;
	/** Open a fresh editor prefilled for this bot — set when a bot's own
	 *  surface (its settings routines) jumps here to create a routine. The
	 *  nonce makes a repeat click on the same bot reopen the editor. */
	newForBot?: { botId: string; nonce: number } | null;
}): ReactNode {
	const [view, setViewState] = useState<TaskCenterView>(() => {
		if (initialTaskId) return "tasks";
		try {
			const saved = localStorage.getItem("musepi-gui-task-view");
			if (saved === "tasks" || saved === "calendar" || saved === "history" || saved === "board") return saved;
		} catch {}
		return "tasks";
	});
	const setView = useCallback((next: TaskCenterView): void => {
		setViewState(next);
		try {
			localStorage.setItem("musepi-gui-task-view", next);
		} catch {}
	}, []);
	const [tasks, setTasks] = useState<CronTask[]>([]);
	const [runs, setRuns] = useState<CronRun[]>([]);
	const [agendaItems, setAgendaItems] = useState<TaskCalendarAgendaItem[]>([]);
	const [calendarFeeds, setCalendarFeeds] = useState<TaskCalendarFeed[]>([]);
	const [draft, setDraft] = useState<CronTask | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<CronTask | null>(null);
	const [busy, setBusy] = useState(false);
	/** Bot id → name, for the panel's owner headings. Read here because this is
	 *  where the RPC lives; the panel is a projection of this page. */
	const [botNames, setBotNames] = useState<Record<string, string>>({});
	const [botIdentities, setBotIdentities] = useState<Record<string, DestBotInfo>>({});
	const aliveRef = useRef(true);
	// DialogFrame keeps the dialog mounted through its exit animation —
	// hold the last non-null task so the closing frame still has content
	// (Pop/DialogFrame parity: host mounts unconditionally, `open` drives
	// enter/exit; conditional mount would drop the close animation).
	const draftRef = useRef<CronTask | null>(null);
	if (draft) draftRef.current = draft;
	const deleteTargetRef = useRef<CronTask | null>(null);
	if (deleteTarget) deleteTargetRef.current = deleteTarget;
	const editorTask = draft ?? draftRef.current;
	const deleteTask = deleteTarget ?? deleteTargetRef.current;

	const { ids: archivedSessionIds } = useArchivedSessions();
	const [boardSessions, setBoardSessions] = useState<BoardSessionItem[]>([]);

	const refresh = useCallback((): void => {
		if (!rpc) return;
		void rpc
			.request("cron.list")
			.then(res => {
				const r = res as { tasks?: CronTask[]; runs?: CronRun[] } | null;
				if (r?.tasks) setTasks(r.tasks);
				if (r?.runs) setRuns(r.runs);
			})
			.catch(() => {});
		void rpc
			.request("agenda.list")
			.then(res => {
				const r = res as { items?: TaskCalendarAgendaItem[]; feeds?: TaskCalendarFeed[] } | null;
				if (r?.items) setAgendaItems(r.items);
				if (r?.feeds) setCalendarFeeds(r.feeds);
			})
			.catch(() => {});
		void rpc
			.request("session.list")
			.then(raw => {
				if (!Array.isArray(raw)) return;
				const items: BoardSessionItem[] = [];
				for (const row of raw as Array<{
					id?: string;
					title?: string;
					label?: string;
					cwd?: string;
					botId?: string;
					updatedAt?: string;
					timestamp?: string;
					working?: boolean;
					paused?: boolean;
					subagent?: boolean;
					advisor?: boolean;
					presence?: { working?: boolean; pendingApprovals?: number; pendingQuestions?: number };
					read?: { failed?: boolean };
				}>) {
					if (!row?.id || row.subagent || row.advisor) continue;
					const pendingApprovals = row.presence?.pendingApprovals ?? 0;
					const pendingQuestions = row.presence?.pendingQuestions ?? 0;
					const needsYou = pendingApprovals > 0 || pendingQuestions > 0;
					items.push({
						id: row.id,
						label: row.title || row.label || "",
						cwd: row.cwd,
						...(typeof row.botId === "string" && row.botId ? { botId: row.botId } : {}),
						updatedAt: row.updatedAt ?? row.timestamp,
						working: Boolean(row.working || row.presence?.working),
						needsYou,
						pendingApprovals,
						pendingQuestions,
						failed: Boolean(row.read?.failed),
						paused: Boolean(row.paused),
					});
				}
				items.sort((a, b) => Date.parse(b.updatedAt ?? "") - Date.parse(a.updatedAt ?? ""));
				setBoardSessions(items);
			})
			.catch(() => {});
	}, [rpc]);

	const visibleBoardSessions = useMemo(
		() => boardSessions.filter(s => !archivedSessionIds.has(s.id)),
		[boardSessions, archivedSessionIds],
	);

	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		// No generic argument: this page's `rpc` prop is the narrow host shape,
		// not the full client, so the answer is narrowed here instead.
		void rpc
			.request("bot.list", {})
			.then(raw => {
				if (!alive) return;
				const list = (Array.isArray(raw) ? raw : []) as Array<{
					id?: unknown;
					name?: unknown;
					avatar?: unknown;
					color?: unknown;
				}>;
				setBotNames(
					Object.fromEntries(
						list.flatMap(bot =>
							typeof bot.id === "string" && typeof bot.name === "string" ? [[bot.id, bot.name]] : [],
						),
					),
				);
				// The same fetch also carries each bot's face + tint for the
				// destination display — one bot.list read, two projections.
				setBotIdentities(
					Object.fromEntries(
						list.flatMap(bot =>
							typeof bot.id === "string" && typeof bot.name === "string"
								? [
										[
											bot.id,
											{
												name: bot.name,
												...(typeof bot.avatar === "string" ? { avatar: bot.avatar } : {}),
												...(typeof bot.color === "string" ? { color: bot.color } : {}),
											},
										],
									]
								: [],
						),
					),
				);
			})
			// A daemon without bot RPCs leaves ids in the headings: still the
			// right grouping, just not yet the display name.
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);

	useEffect(() => {
		aliveRef.current = true;
		refresh();
		// Poll while the page is open so running tasks flip to success/error.
		const timer = setInterval(() => {
			if (aliveRef.current) refresh();
		}, 30_000);
		// crons.changed (upsert/delete/toggle/runNow/run finished) → instant
		// refresh instead of waiting for the next poll tick.
		const off = rpc?.addEventListener?.(event => {
			const payload = event.payload as { type?: string } | undefined;
			if ((payload?.type === "crons.changed" || payload?.type === "agenda.changed") && aliveRef.current) refresh();
		});
		return () => {
			aliveRef.current = false;
			clearInterval(timer);
			off?.();
		};
	}, [refresh]);

	// Default selection: first task (openchamber selects the top row).
	const selected = tasks.find(x => x.id === selectedId) ?? null;
	useEffect(() => {
		// A chat jump (schedule_task card) preselects its task once the list
		// has it — the task may still be in flight when the view swaps.
		if (initialTaskId && tasks.some(x => x.id === initialTaskId)) {
			setSelectedId(initialTaskId);
			return;
		}
		if (!selectedId && tasks.length > 0) setSelectedId(tasks[0]!.id);
		else if (selectedId && !tasks.some(x => x.id === selectedId)) setSelectedId(tasks[0]?.id ?? null);
	}, [tasks, selectedId, initialTaskId]);

	// Per-task run history (cron.runs — newest first). Reloads whenever the
	// task list refreshes (poll, crons.changed, mutations) so finished runs
	// and their session links stay current.
	const [history, setHistory] = useState<CronRun[]>([]);
	useEffect(() => {
		if (!rpc || !selectedId) {
			setHistory([]);
			return;
		}
		let alive = true;
		void rpc
			.request("cron.runs", { id: selectedId, limit: 20 })
			.then(res => {
				if (alive) setHistory((res as { runs?: CronRun[] } | null)?.runs ?? []);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc, selectedId, tasks]);

	/** Session ids a task ever ran (last run + run history). */
	const taskSessionIds = (task: CronTask): string[] => {
		const ids = new Set<string>();
		if (task.state.lastSessionId) ids.add(task.state.lastSessionId);
		for (const run of runs) {
			if (run.taskId === task.id && run.sessionId) ids.add(run.sessionId);
		}
		return [...ids];
	};

	/** One new-task draft for the empty state and the left panel. A template
	 *  supplies name/schedule/prompt; everything else defaults as before.
	 *  `botId` (the bot panel's 新建 jump) pins the destination bot via
	 *  `create.botId` — the conversation the task creates belongs to it. */
	const openNew = useCallback(
		(template?: { name: string; schedule: CronSchedule; prompt: string }, botId?: string): void => {
			setDraft({
				id: "",
				name: template?.name ?? "",
				enabled: true,
				triggers: [
					{
						kind: "schedule",
						schedule: template?.schedule ?? { kind: "daily", times: ["09:00"] },
					},
				],
				prompt: template?.prompt ?? "",
				cwd: "",
				thinkingLevel: "default",
				// A routine should build up somewhere rather than scatter across
				// anonymous sessions nobody opens twice. The model-facing tool makes the
				// same choice (it pins to the calling chat); the editor cannot know that
				// chat, so it starts the task's own one.
				target: { kind: "new_once" },
				...(botId ? { create: { botId } } : {}),
				state: { createdAt: Date.now() },
			});
		},
		[],
	);

	// A bot surface asked for a fresh routine owned by that bot: open the
	// editor once per jump nonce (a repeat click on the same bot reopens).
	const newForBotHandledRef = useRef(0);
	useEffect(() => {
		if (!newForBot || newForBot.nonce === newForBotHandledRef.current) return;
		newForBotHandledRef.current = newForBot.nonce;
		openNew(undefined, newForBot.botId);
	}, [newForBot, openNew]);

	// Two-tier shell: the destination's left panel lives in the app's sidebar
	// slot, not inside this page. Publish one projection of the page state and
	// accept actions from that panel — one cron.list source, one selection.
	const activePanelSessions = useMemo(
		() =>
			visibleBoardSessions
				.filter(s => s.working || s.needsYou || s.failed)
				.slice(0, 8)
				.map(s => ({
					id: s.id,
					label: s.label,
					cwd: s.cwd,
					working: s.working,
					needsYou: s.needsYou,
					failed: s.failed,
				})),
		[visibleBoardSessions],
	);
	useEffect(() => {
		publishTaskNav({
			tasks: tasks.map(task => ({
				id: task.id,
				name: task.name,
				enabled: task.enabled,
				cwd: task.cwd,
				lastStatus: task.state?.lastStatus,
				...(taskDestBotId(task) ? { botId: taskDestBotId(task) } : {}),
				...(task.endsAt !== undefined ? { endsAt: task.endsAt } : {}),
			})),
			activeSessions: activePanelSessions,
			botNames,
			selectedId,
			view,
			busy,
		});
	}, [tasks, activePanelSessions, botNames, selectedId, view, busy]);
	useEffect(
		() =>
			subscribeTaskNavAction(action => {
				if (action.type === "select") {
					setSelectedId(action.id);
					setView("tasks");
				} else if (action.type === "new") openNew();
				else if (action.type === "newTemplate") {
					const tpl = TASK_TEMPLATES.find(item => item.key === action.key);
					if (tpl) {
						openNew({
							name: t(`settings.taskTemplate${capitalize(tpl.key)}Name` as never),
							schedule: tpl.schedule,
							prompt: t(`settings.taskTemplate${capitalize(tpl.key)}Prompt` as never),
						});
					}
				} else if (action.type === "openSession") onOpenSession?.(action.id);
				else if (action.type === "view") setView(action.view);
				else if (action.type === "refresh") refresh();
			}),
		[openNew, onOpenSession, refresh, setView],
	);
	useEffect(() => () => clearTaskNav(), []);

	const save = (task: CronTask): void => {
		if (!rpc) return;
		setBusy(true);
		void rpc
			.request("cron.upsert", { task })
			.then(res => {
				const r = res as { tasks?: CronTask[] } | null;
				if (r?.tasks) {
					setTasks(r.tasks);
					setSelectedId(task.id || r.tasks[0]?.id || null);
				}
				setDraft(null);
			})
			.catch(() => {})
			.finally(() => setBusy(false));
	};

	const remove = (id: string, cleanup: "none" | "archive" | "delete"): void => {
		if (!rpc) return;
		const task = deleteTarget ?? tasks.find(t => t.id === id);
		// A bot's routine runs in that bot's ONE conversation, not in sessions
		// that belong to the routine: deleting/archiving those would erase the
		// bot's own chat. The daemon enforces this too; the GUI normalizes first
		// so no stale radio selection can ask for it.
		const safeCleanup = task && taskDestBotId(task) ? "none" : cleanup;
		// Archive is GUI-side: archived sessions live in the shared
		// session-archive store (peer-client), so the sidebar and the
		// peer/mobile shell see the same archive as this cleanup does.
		if (safeCleanup === "archive" && task) {
			const ids = taskSessionIds(task);
			for (const sid of ids) {
				archiveSession(sid, task.cwd || undefined);
			}
		}
		void rpc.request("cron.delete", safeCleanup === "delete" ? { id, cleanup: "delete" } : { id }).then(res => {
			const r = res as { tasks?: CronTask[] } | null;
			if (r?.tasks) setTasks(r.tasks);
			setDeleteTarget(null);
		});
	};

	const toggle = (task: CronTask): void => {
		if (!rpc) return;
		void rpc.request("cron.toggle", { id: task.id, enabled: !task.enabled }).then(res => {
			const r = res as { tasks?: CronTask[] } | null;
			if (r?.tasks) setTasks(r.tasks);
		});
	};

	const runNow = (id: string): void => {
		if (!rpc) return;
		void rpc.request("cron.runNow", { id }).then(res => {
			const r = res as { tasks?: CronTask[] } | null;
			if (r?.tasks) setTasks(r.tasks);
			// The run's session id lands on the task asynchronously
			// (createSession) — re-pull so the delete dialog's session
			// count reflects the run.
			refresh();
		});
	};

	const openTask = (id: string): void => {
		setSelectedId(id);
		setView("tasks");
	};

	const summaryStats = useMemo(() => {
		const cutoff = Date.now() - 24 * 60 * 60 * 1000;
		const activeSessions = visibleBoardSessions.filter(s => s.working || s.needsYou || s.failed).length;
		const enabledTasks = tasks.filter(task => task.enabled).length;
		let runs24h = 0;
		let failed24h = 0;
		for (const run of runs) {
			if (run.startedAt < cutoff) continue;
			runs24h++;
			if (run.status === "error" || run.status === "failed") failed24h++;
		}
		return { activeSessions, enabledTasks, totalTasks: tasks.length, runs24h, failed24h };
	}, [visibleBoardSessions, tasks, runs]);

	return (
		<div className="gui-scheduled">
			<WorkspacePageHeader
				icon="calendar-schedule"
				title={t("settings.scheduledTasks")}
				description={t("settings.scheduledTasksDesc")}
				tabs={
					<Segmented<TaskCenterView>
						value={view}
						onChange={setView}
						ariaLabel={t("settings.scheduledTasks")}
						className="gui-seg--compact"
						options={[
							{
								value: "tasks",
								label: t("settings.taskList"),
								icon: ListChecksIcon,
								badge: `${summaryStats.enabledTasks}/${summaryStats.totalTasks}`,
							},
							{
								value: "calendar",
								label: t("settings.taskCenterCalendar"),
								icon: CalendarIcon,
							},
							{
								value: "history",
								label: t("settings.taskCenterHistory"),
								icon: HistoryIcon,
								badge:
									summaryStats.failed24h > 0
										? `${summaryStats.runs24h} · ${summaryStats.failed24h}`
										: summaryStats.runs24h,
								badgeTone: summaryStats.failed24h > 0 ? "danger" : "default",
							},
							{
								value: "board",
								label: t("settings.taskCenterBoard"),
								icon: KanbanIcon,
								badge: summaryStats.activeSessions,
								badgeTone: summaryStats.activeSessions > 0 ? "live" : "default",
							},
						]}
					/>
				}
				actions={
					<button
						type="button"
						className="gui-btn"
						onClick={refresh}
						title={t("settings.boardRefresh")}
						aria-label={t("settings.boardRefresh")}
					>
						<Icon name="refresh" className="h-4 w-4 oc-icon-spin" />
					</button>
				}
			/>

			{view === "calendar" ? (
				<div className="gui-taskcenter-body">
					<TaskCalendarView
						tasks={tasks}
						runs={runs.map(r => ({
							id: r.id,
							taskId: r.taskId,
							status: r.status,
							startedAt: r.startedAt,
							sessionId: r.sessionId,
						}))}
						agendaItems={agendaItems}
						feeds={calendarFeeds}
						botNames={botNames}
						botIdentities={botIdentities}
						onSelectTask={openTask}
						onCreateForDate={date =>
							openNew({ name: "", schedule: { kind: "once", date, time: "09:00" }, prompt: "" })
						}
						onRunNow={runNow}
						onToggle={id => {
							const task = tasks.find(x => x.id === id);
							if (task) toggle(task);
						}}
						onOpenSession={onOpenSession}
						onUpsertAgenda={async input => {
							if (!rpc) return;
							const res = (await rpc.request("agenda.upsert", input)) as {
								items?: TaskCalendarAgendaItem[];
							} | null;
							if (res?.items) setAgendaItems(res.items);
						}}
						onToggleAgenda={async (id, done) => {
							if (!rpc) return;
							const res = (await rpc.request("agenda.toggle", {
								id,
								...(done !== undefined ? { done } : {}),
							})) as {
								items?: TaskCalendarAgendaItem[];
							} | null;
							if (res?.items) setAgendaItems(res.items);
						}}
						onDeleteAgenda={async id => {
							if (!rpc) return;
							const res = (await rpc.request("agenda.delete", { id })) as {
								items?: TaskCalendarAgendaItem[];
							} | null;
							if (res?.items) setAgendaItems(res.items);
						}}
						onPromoteAgendaToTask={item =>
							openNew({
								name: item.title,
								schedule: { kind: "once", date: item.date, time: item.time || "09:00" },
								prompt: item.notes ? `${item.title}\n${item.notes}` : item.title,
							})
						}
						onDelegateAgenda={async (item, botId) => {
							if (!rpc) return;
							const prompt = t("settings.taskCalDelegatePrompt", {
								date: item.date,
								time: item.time ? ` ${item.time}` : "",
								title: item.title,
								notes: item.notes ? `\n${item.notes}` : "",
							});
							let createdSessionId: string | undefined;
							try {
								const res = (await rpc.request("session.create", botId ? { botId } : {})) as {
									sessionId?: string;
								} | null;
								createdSessionId = res?.sessionId || undefined;
								if (createdSessionId) {
									await rpc.request("session.send", { sessionId: createdSessionId, text: prompt });
								}
							} catch {
								if (createdSessionId) {
									await rpc.request("session.delete", { sessionId: createdSessionId }).catch(() => {});
									createdSessionId = undefined;
								}
							}
							if (!createdSessionId) {
								// Fallback: open a prefilled welcome composer when direct creation or send fails.
								window.dispatchEvent(new CustomEvent("musepi-fix-plugin", { detail: { prompt } }));
								return;
							}
							onOpenSession?.(createdSessionId);
						}}
						onAddFeed={async input => {
							if (!rpc) return;
							const res = (await rpc.request("agenda.feedAdd", input)) as { feeds?: TaskCalendarFeed[] } | null;
							if (res?.feeds) setCalendarFeeds(res.feeds);
						}}
						onSyncFeeds={async id => {
							if (!rpc) return;
							const res = (await rpc.request("agenda.feedSync", id ? { id } : {})) as {
								feeds?: TaskCalendarFeed[];
							} | null;
							if (res?.feeds) setCalendarFeeds(res.feeds);
						}}
						onDeleteFeed={async id => {
							if (!rpc) return;
							const res = (await rpc.request("agenda.feedDelete", { id })) as {
								feeds?: TaskCalendarFeed[];
							} | null;
							if (res?.feeds) setCalendarFeeds(res.feeds);
						}}
						onDiscoverCaldav={async input => {
							if (!rpc) return [];
							const res = (await rpc.request("agenda.caldavDiscover", input)) as {
								calendars?: Array<{ name: string; url: string; color?: string }>;
							} | null;
							return res?.calendars ?? [];
						}}
						onUpsertExternalEvent={async input => {
							if (!rpc) return;
							const res = (await rpc.request("agenda.eventUpsert", input)) as {
								feeds?: TaskCalendarFeed[];
								items?: TaskCalendarAgendaItem[];
							} | null;
							if (res?.feeds) setCalendarFeeds(res.feeds);
							if (res?.items) setAgendaItems(res.items);
						}}
						onDeleteExternalEvent={async (feedId, uid) => {
							if (!rpc) return;
							const res = (await rpc.request("agenda.eventDelete", { feedId, uid })) as {
								feeds?: TaskCalendarFeed[];
								items?: TaskCalendarAgendaItem[];
							} | null;
							if (res?.feeds) setCalendarFeeds(res.feeds);
							if (res?.items) setAgendaItems(res.items);
						}}
						onExportIcs={async () => {
							if (!rpc) return;
							const res = (await rpc.request("agenda.exportIcs")) as { ics?: string; filename?: string } | null;
							if (!res?.ics) return;
							const blob = new Blob([res.ics], { type: "text/calendar;charset=utf-8" });
							const url = URL.createObjectURL(blob);
							const a = document.createElement("a");
							a.href = url;
							a.download = res.filename || "musepi-schedule.ics";
							a.click();
							URL.revokeObjectURL(url);
						}}
					/>
				</div>
			) : view === "history" ? (
				<div className="gui-taskcenter-body">
					<TaskRunsView
						tasks={tasks}
						runs={runs}
						botNames={botNames}
						botIdentities={botIdentities}
						onSelectTask={openTask}
						onOpenSession={onOpenSession}
					/>
				</div>
			) : view === "board" ? (
				<div className="gui-taskcenter-body">
					<TaskBoardView
						tasks={tasks}
						sessions={visibleBoardSessions}
						botNames={botNames}
						botIdentities={botIdentities}
						onSelectTask={openTask}
						onOpenSession={onOpenSession}
						onArchiveSession={(sessionId, cwd) => archiveSession(sessionId, cwd)}
						onToggle={id => {
							const task = tasks.find(x => x.id === id);
							if (task) toggle(task);
						}}
						onDelete={id => {
							const task = tasks.find(x => x.id === id);
							if (task) setDeleteTarget(task);
						}}
					/>
				</div>
			) : tasks.length === 0 ? (
				<div className="gui-scheduled-empty">
					<div className="gui-scheduled-empty-hero">
						<div className="gui-scheduled-empty-icon" aria-hidden="true">
							<Icon name="timer" className="h-5 w-5" />
						</div>
						<div className="gui-scheduled-empty-title">{t("settings.scheduledEmptyTitle")}</div>
						<div className="gui-scheduled-empty-desc">{t("settings.scheduledEmptyDesc")}</div>
						<button
							type="button"
							className="gui-btn gui-btn--primary gui-scheduled-new"
							onClick={() => openNew()}
						>
							<Icon name="add" className="h-4 w-4" />
							<span>{t("settings.scheduledNew")}</span>
						</button>
						<p className="gui-scheduled-empty-hint">{t("settings.scheduledEmptyChatHint")}</p>
					</div>
					<section className="gui-task-templates-section" aria-label={t("settings.taskTemplatesTitle")}>
						<div className="gui-task-templates-head">
							<Icon name="sparkling" className="h-3.5 w-3.5 shrink-0" />
							<span>{t("settings.taskTemplatesTitle")}</span>
						</div>
						<div className="gui-task-templates" role="group" aria-label={t("settings.taskTemplatesTitle")}>
							{TASK_TEMPLATES.map(template => (
								<button
									key={template.key}
									type="button"
									className="gui-agent-card gui-agent-card--interactive gui-task-template"
									data-task-template={template.key}
									onClick={() =>
										openNew({
											name: t(`settings.taskTemplate${capitalize(template.key)}Name` as never),
											schedule: template.schedule,
											prompt: t(`settings.taskTemplate${capitalize(template.key)}Prompt` as never),
										})
									}
								>
									<span className="gui-task-template-head">
										<span className="gui-task-template-icon" aria-hidden="true">
											<Icon
												name={
													template.key === "errors"
														? "notification-3"
														: template.key === "standup"
															? "chat-history"
															: "timer"
												}
												className="h-4 w-4"
											/>
										</span>
										<span className="gui-task-template-name">
											{t(`settings.taskTemplate${capitalize(template.key)}Name` as never)}
										</span>
										<span className="gui-task-template-add" aria-hidden="true">
											<Icon name="add" className="h-3.5 w-3.5" />
										</span>
									</span>
									<span className="gui-task-template-desc">
										{t(`settings.taskTemplate${capitalize(template.key)}Desc` as never)}
									</span>
									<span className="gui-task-template-sched">
										<Icon name="time" className="h-3 w-3 shrink-0 opacity-70" />
										<span>{scheduleLabel({ ...template.schedule, timezone: undefined })}</span>
									</span>
								</button>
							))}
						</div>
					</section>
				</div>
			) : (
				<div className="gui-scheduled-body">
					{/* Detail panel (openchamber parity) */}
					<div className="gui-scheduled-detail">
						{selected ? (
							<>
								<h3 className="gui-scheduled-detail-title">
									{selected.name || t("settings.scheduledUntitled")}
								</h3>
								<div className="gui-scheduled-detail-sched">{triggersLabel(selected)}</div>
								<div className="gui-scheduled-detail-sub">
									<span className="gui-scheduled-detail-id" title={selected.id}>
										{selected.id}
									</span>
									{taskEnded(selected) && (
										<span className="gui-scheduled-detail-ended">{t("settings.scheduledEnded")}</span>
									)}
								</div>
								<div className="gui-scheduled-detail-status">
									<span className="gui-scheduled-detail-status-item">
										<Icon name="time" className="h-3.5 w-3.5" />
										<span className="gui-scheduled-detail-status-key">{t("settings.scheduledNext")}</span>
										<span className="gui-scheduled-detail-status-val">
											{selected.state.nextRunAt ? fmtRelative(selected.state.nextRunAt) : "—"}
											{selected.state.nextRunAt ? ` · ${fmtTime(selected.state.nextRunAt)}` : ""}
										</span>
									</span>
									<span className="gui-scheduled-detail-status-item">
										<Icon name="check" className="h-3.5 w-3.5" />
										<span className="gui-scheduled-detail-status-key">{t("settings.scheduledLast")}</span>
										{selected.state.lastStatus ? (
											<span className={`gui-cron-status ${STATUS_CLASS[selected.state.lastStatus] ?? ""}`}>
												{t(`scheduled status ${selected.state.lastStatus}` as never)}
											</span>
										) : (
											<span className="gui-scheduled-detail-status-val">—</span>
										)}
										{selected.state.lastRunAt ? (
											<span className="gui-scheduled-detail-status-val">
												{" "}
												· {fmtRelative(selected.state.lastRunAt)}
											</span>
										) : null}
									</span>
								</div>
								{selected.state.lastStatus === "error" && selected.state.lastError && (
									<div className="gui-scheduled-detail-error">
										<span className="gui-scheduled-detail-status-key">
											{t("settings.scheduledLastError")}
										</span>
										<p className="gui-scheduled-detail-error-text">{selected.state.lastError}</p>
									</div>
								)}
								{taskDestBotId(selected) && (
									<div className="gui-scheduled-detail-status-item">
										<span className="gui-scheduled-detail-status-key">
											{t("settings.scheduledBotTarget")}
										</span>
										{botIdentities[taskDestBotId(selected)!] ? (
											<DestBotFace
												botId={taskDestBotId(selected)!}
												bot={botIdentities[taskDestBotId(selected)!]!}
												rpc={rpc}
											/>
										) : (
											<span className="gui-scheduled-detail-status-val">
												{botNames[taskDestBotId(selected)!] ?? taskDestBotId(selected)}
											</span>
										)}
									</div>
								)}
								{/* What the routine said last, so the answer is readable here
								 * instead of only in its conversation. Absent when the run
								 * ended on a tool call — then there is nothing to quote. */}
								{selected.state.lastResult && (
									<div className="gui-scheduled-detail-prompt">
										<span className="gui-scheduled-detail-status-key">
											{t("settings.scheduledLastResult")}
										</span>
										<p className="gui-scheduled-detail-prompt-text">{selected.state.lastResult}</p>
									</div>
								)}
								<div className="gui-scheduled-detail-enabled">
									<label className="gui-cron-toggle">
										<input type="checkbox" checked={selected.enabled} onChange={() => toggle(selected)} />
										<span className="gui-cron-toggle-track" />
									</label>
									<span>{t("settings.scheduledEnabled")}</span>
								</div>
								{selected.preflight?.command && (
									<div className="gui-scheduled-detail-prompt" data-cron-detail-preflight="">
										<span className="gui-scheduled-detail-status-key">
											{t("settings.scheduledPreflight")} (
											{selected.preflight.mode === "only"
												? t("settings.scheduledPreflightModeOnly")
												: t("settings.scheduledPreflightModeGate")}
											)
										</span>
										<p className="gui-scheduled-detail-prompt-text">
											<code>{selected.preflight.command}</code>
										</p>
									</div>
								)}
								<div className="gui-scheduled-detail-prompt">
									<span className="gui-scheduled-detail-status-key">{t("settings.scheduledPrompt")}</span>
									<p className="gui-scheduled-detail-prompt-text">{selected.prompt || "—"}</p>
								</div>
								<Disclosure
									className="gui-scheduled-runs"
									summaryClassName="gui-scheduled-runs-summary"
									summary={t("settings.taskRunHistory")}
								>
									{history.length === 0 ? (
										<p className="gui-scheduled-runs-empty">—</p>
									) : (
										<ul className="gui-scheduled-runs-list">
											{history.map(run => (
												<li key={run.id} className="gui-scheduled-run">
													{runSourceLabel(run.trigger) && (
														<span className="gui-scheduled-run-source">
															{runSourceLabel(run.trigger)}
														</span>
													)}
													<span className={`gui-cron-status ${STATUS_CLASS[run.status] ?? ""}`}>
														{t(`scheduled status ${run.status}` as never)}
													</span>
													<span className="gui-scheduled-run-when">
														{fmtRelative(run.startedAt)}
														{run.finishedAt ? ` · ${fmtDuration(run.finishedAt - run.startedAt)}` : ""}
													</span>
													{run.error && <span className="gui-scheduled-run-err">{run.error}</span>}
													{/* What changed (watch runs), ahead of what the run said. */}
													{run.note && <span className="gui-scheduled-run-note">{run.note}</span>}
													{/* One line of what the run said, so the history reads as a
													 *  log of answers rather than a list of timestamps. */}
													{run.summary && <span className="gui-scheduled-run-said">{run.summary}</span>}
													{run.sessionId && onOpenSession && (
														<button
															type="button"
															className="gui-tool-btn"
															onClick={() => onOpenSession(run.sessionId!)}
															title={t("settings.scheduledOpenSession")}
															aria-label={t("settings.scheduledOpenSession")}
														>
															<Icon name="external-link" className="h-3.5 w-3.5" />
														</button>
													)}
												</li>
											))}
										</ul>
									)}
								</Disclosure>
								<div className="gui-scheduled-detail-actions">
									<button
										type="button"
										className="gui-btn gui-scheduled-run-now"
										onClick={() => runNow(selected.id)}
									>
										<Icon name="play" className="h-4 w-4 oc-icon-nudge" />
										<span>{t("settings.scheduledRunNow")}</span>
									</button>
									{onOpenSession && selected.state.lastSessionId ? (
										<button
											type="button"
											className="gui-btn"
											onClick={() => onOpenSession(selected.state.lastSessionId!)}
											title={t("settings.scheduledOpenSession")}
										>
											<Icon name="external-link" className="h-4 w-4" />
											<span>{t("settings.scheduledOpenSession")}</span>
										</button>
									) : null}
									<button
										type="button"
										className="gui-btn"
										onClick={() =>
											setDraft({ ...selected, triggers: selected.triggers.map(t => ({ ...t })) })
										}
									>
										<Icon name="pencil" className="h-4 w-4" />
										<span>{t("settings.boardEdit")}</span>
									</button>
									<button
										type="button"
										className="gui-btn gui-scheduled-del"
										onClick={() => {
											// Pull the freshest task state first so the dialog's
											// session count includes just-finished runs.
											if (!rpc) {
												setDeleteTarget(selected);
												return;
											}
											void rpc.request("cron.list").then(res => {
												const r = res as { tasks?: CronTask[]; runs?: CronRun[] } | null;
												if (r?.tasks) setTasks(r.tasks);
												if (r?.runs) setRuns(r.runs);
												const fresh = (r?.tasks ?? []).find(t => t.id === selected.id);
												setDeleteTarget(fresh ?? selected);
											});
										}}
									>
										<Icon name="delete-bin" className="h-4 w-4" />
										<span>{t("settings.boardRemove")}</span>
									</button>
								</div>
							</>
						) : (
							<div className="gui-scheduled-empty gui-scheduled-detail-empty">
								<div className="gui-scheduled-empty-icon" aria-hidden="true">
									<Icon name="timer" className="h-4 w-4" />
								</div>
								<div className="gui-scheduled-empty-title">{t("settings.scheduledDetailEmpty")}</div>
							</div>
						)}
					</div>
				</div>
			)}

			{/* Always mounted — DialogFrame drives enter/exit via `open` (Pop
			 * parity); data falls back to the last non-null task during the
			 * exit frame. */}
			<CronEditor
				open={draft !== null}
				rpc={rpc}
				task={editorTask ?? EMPTY_TASK}
				busy={busy}
				botNames={botNames}
				onCancel={() => setDraft(null)}
				onSave={save}
			/>
			<DeleteConfirmDialog
				open={deleteTarget !== null}
				task={deleteTask ?? EMPTY_TASK}
				botOwned={taskDestBotId(deleteTask ?? EMPTY_TASK) !== undefined}
				sessionCount={taskSessionIds(deleteTask ?? EMPTY_TASK).length}
				busy={busy}
				onCancel={() => setDeleteTarget(null)}
				onConfirm={cleanup => remove((deleteTask ?? EMPTY_TASK).id, cleanup)}
			/>
		</div>
	);
}

/* ── Working-directory picker (openchamber project-menu parity) ──── */
function CwdPicker({ value, onChange }: { value: string; onChange(cwd: string): void }): ReactNode {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const anchorRef = useRef<HTMLButtonElement | null>(null);
	const projects = useMemo(() => {
		try {
			const raw = localStorage.getItem("musepi-gui-projects");
			const arr = raw ? (JSON.parse(raw) as string[]) : [];
			return [...new Set(arr.filter((x): x is string => typeof x === "string" && x.length > 0))];
		} catch {
			return [];
		}
	}, []);
	const matches = query.trim() ? projects.filter(p => p.toLowerCase().includes(query.trim().toLowerCase())) : projects;
	// The field shows the folder name (full path on the option's title) so the
	// picker reads like the project blocks it feeds; the cwd stays the value.
	const labels = useMemo(() => projectLabels(projects), [projects]);
	return (
		<div className="gui-calendar-wrap">
			<button
				ref={anchorRef}
				type="button"
				className="gui-calendar-field"
				onClick={() => setOpen(o => !o)}
				aria-expanded={open}
				title={value || undefined}
			>
				<Icon name="folder-3" className="h-4 w-4" />
				<span className="gui-calendar-field-text">
					{value ? (labels.get(value) ?? pathBaseName(value)) : t("settings.scheduledCwdPlaceholder")}
				</span>
				<Icon name="arrow-down-s" className="h-4 w-4" />
			</button>
			<MenuPopup
				open={open}
				className="gui-cwd-pop"
				portal
				anchor={anchorRef.current}
				align="left"
				onOpenChange={setOpen}
			>
				<input
					autoFocus
					className="gui-task-input"
					value={query}
					onChange={e => setQuery(e.target.value)}
					placeholder={t("settings.scheduledCwdSearch")}
				/>
				<div className="gui-cwd-list">
					{matches.map(p => (
						<button
							key={p}
							type="button"
							className={`gui-cwd-item${value === p ? " gui-cwd-item--active" : ""}`}
							title={p}
							onClick={() => {
								onChange(p);
								setOpen(false);
								setQuery("");
							}}
						>
							<Icon name="folder-3" className="h-3.5 w-3.5" />
							<span className="min-w-0 flex-1 truncate">{labels.get(p) ?? pathBaseName(p)}</span>
						</button>
					))}
					{matches.length === 0 && <span className="gui-cwd-empty">{t("settings.scheduledCwdEmpty")}</span>}
				</div>
			</MenuPopup>
		</div>
	);
}

/* ── Calendar picker (openchamber one-off parity) ────────────────── */

/** Floating date-picker input: a text-like field
 *  with calendar icon + chevron that opens a dropdown calendar; the
 *  calendar grid starts on the settings-page week start, not Sunday. */
function CalendarPicker({ value, onChange }: { value?: string; onChange(date: string): void }): ReactNode {
	const [open, setOpen] = useState(false);
	const anchorRef = useRef<HTMLButtonElement | null>(null);
	const selected = value ? new Date(`${value}T00:00:00`) : null;
	const [month, setMonth] = useState<Date>(() => {
		const base = selected ?? new Date();
		return new Date(base.getFullYear(), base.getMonth(), 1);
	});
	const today = new Date();
	const year = month.getFullYear();
	const mon = month.getMonth();
	const start = weekStartIndex();
	const firstWeekday = new Date(year, mon, 1).getDay();
	const leadDays = (firstWeekday - start + 7) % 7;
	const cells: Array<{ day: number; inMonth: boolean; date: Date }> = [];
	for (let i = 0; i < 42; i++) {
		const offset = i - leadDays + 1;
		const d = new Date(year, mon, offset);
		cells.push({ day: d.getDate(), inMonth: d.getMonth() === mon, date: d });
	}
	const iso = (d: Date): string =>
		`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
	const isSel = (d: Date): boolean => selected !== null && iso(d) === iso(selected);
	const isToday = (d: Date): boolean => iso(d) === iso(today);
	const fmt = (d: Date): string =>
		t("settings.scheduledDateFull", { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() });
	const pick = (date: string): void => {
		onChange(date);
		setOpen(false);
	};
	return (
		<div className="gui-calendar-wrap">
			<button
				ref={anchorRef}
				type="button"
				className="gui-calendar-field"
				onClick={() => setOpen(o => !o)}
				aria-expanded={open}
			>
				<Icon name="calendar-schedule" className="h-4 w-4" />
				<span className="gui-calendar-field-text">
					{selected ? fmt(selected) : t("settings.scheduledPickDate")}
				</span>
				<Icon name="arrow-down-s" className="h-4 w-4" />
			</button>
			<MenuPopup
				open={open}
				className="gui-calendar-pop"
				portal
				anchor={anchorRef.current}
				align="left"
				onOpenChange={setOpen}
			>
				<div className="gui-calendar">
					<div className="gui-calendar-head">
						<button
							type="button"
							className="gui-calendar-nav"
							onClick={() => setMonth(new Date(year, mon - 1, 1))}
							aria-label={t("settings.scheduledPrevMonth")}
						>
							<Icon name="arrow-left-s" className="h-4 w-4" />
						</button>
						<span className="gui-calendar-month">
							{t("settings.taskCalendarMonth", { year, month: mon + 1 })}
						</span>
						<button
							type="button"
							className="gui-calendar-nav"
							onClick={() => setMonth(new Date(year, mon + 1, 1))}
							aria-label={t("settings.scheduledNextMonth")}
						>
							<Icon name="arrow-right-s" className="h-4 w-4" />
						</button>
					</div>
					<div className="gui-calendar-grid">
						{orderedWeekdayKeys().map(k => (
							<span key={k} className="gui-calendar-dow">
								{t(k as never)}
							</span>
						))}
						{cells.map((c, i) => (
							<button
								key={i}
								type="button"
								className={`gui-calendar-day${c.inMonth ? "" : " gui-calendar-day--out"}${isSel(c.date) ? " gui-calendar-day--sel" : ""}${isToday(c.date) ? " gui-calendar-day--today" : ""}`}
								onClick={() => pick(iso(c.date))}
							>
								{c.day}
							</button>
						))}
					</div>
					<div className="gui-calendar-foot">
						<button type="button" className="gui-btn" onClick={() => pick(iso(today))}>
							{t("settings.scheduledToday")}
						</button>
						<button
							type="button"
							className="gui-btn"
							onClick={() => setMonth(new Date(today.getFullYear(), today.getMonth(), 1))}
						>
							{t("settings.scheduledJumpToday")}
						</button>
					</div>
				</div>
			</MenuPopup>
		</div>
	);
}

/* ── Editor dialog (openchamber two-column parity) ───────────────── */

/** Client-side mirror of the daemon's per-trigger validation (kept small on
 *  purpose: the daemon re-validates everything on upsert; this only drives
 *  the Save button and inline hints). */
function scheduleTriggerValid(s: CronSchedule): boolean {
	switch (s.kind) {
		case "once":
			return typeof s.date === "string" && s.date.trim() !== "";
		case "daily":
			return (s.times?.length ? s.times : s.time ? [s.time] : []).every(x => /^\d{1,2}:\d{2}$/.test(x));
		case "weekly":
			return Array.isArray(s.weekdays) && s.weekdays.length > 0 && typeof s.time === "string" && s.time !== "";
		case "monthly":
			return typeof s.dayOfMonth === "number" && typeof s.time === "string" && s.time !== "";
		case "cron":
			return typeof s.cron === "string" && s.cron.trim() !== "";
	}
}

function watchTrackValid(track: readonly string[] | undefined): boolean {
	return !track || (track.length >= 1 && track.length <= 5 && track.every(field => field.trim() !== ""));
}

function watchTriggerValid(t: ScheduleTrigger): boolean {
	if (t.kind !== "watch") return true;
	switch (t.watch.kind) {
		case "files":
			return t.watch.paths.length > 0;
		case "command":
			return t.watch.command.trim() !== "" && watchTrackValid(t.watch.track);
		case "tool":
			return t.watch.toolName.trim() !== "" && watchTrackValid(t.watch.track);
		case "http": {
			try {
				const url = new URL(t.watch.url);
				return url.protocol === "https:" && !url.username && !url.password && watchTrackValid(t.watch.track);
			} catch {
				return false;
			}
		}
	}
}

/** Track text (comma-separated) → field list; empty text → undefined. */
function parseWatchTrackText(text: string): string[] | undefined {
	const fields = text
		.split(",")
		.map(field => field.trim())
		.filter(Boolean);
	return fields.length ? fields : undefined;
}

/** Tool-args text → JSON record; empty text is the empty record, anything
 *  unparseable or non-record is undefined (the add button stays disabled /
 *  the edit reverts). */
function parseWatchToolArgsText(text: string): Record<string, unknown> | undefined {
	const trimmed = text.trim();
	if (!trimmed) return {};
	try {
		const parsed: unknown = JSON.parse(trimmed);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
		return parsed as Record<string, unknown>;
	} catch {
		return undefined;
	}
}

function chatTriggerValid(t: ScheduleTrigger): boolean {
	if (t.kind !== "chat") return true;
	// At least one condition must narrow the fire — an unconditional chat
	// trigger would run on every bot message in every room.
	return Boolean(
		t.fromBotId?.trim() ||
		t.channel?.trim() ||
		t.contains?.some(phrase => phrase.trim() !== "") ||
		(t.where && Object.keys(t.where).length > 0),
	);
}

function channelTriggerValid(t: ScheduleTrigger): boolean {
	if (t.kind !== "channel") return true;
	// At least one condition must narrow the fire — an unconditional channel
	// trigger would run on every message on every connected channel.
	const regexOk = !t.regex?.trim() || regexCompiles(t.regex);
	return (
		regexOk &&
		Boolean(
			t.channel?.trim() ||
			t.chat?.trim() ||
			t.sender?.trim() ||
			t.contains?.some(phrase => phrase.trim() !== "") ||
			t.regex?.trim() ||
			(t.where && Object.keys(t.where).length > 0),
		)
	);
}

function mailTriggerValid(t: ScheduleTrigger): boolean {
	if (t.kind !== "mail") return true;
	if (t.regex?.trim() && !regexCompiles(t.regex)) return false;
	return Number.isFinite(t.everyMinutes) && t.everyMinutes >= 5 && t.everyMinutes <= 1440;
}

function regexCompiles(source: string): boolean {
	try {
		new RegExp(source.trim(), "i");
		return true;
	} catch {
		return false;
	}
}

function inboundTriggerValid(t: ScheduleTrigger): boolean {
	if (t.kind !== "git" && t.kind !== "webhook") return true;
	// At least one condition must narrow the fire — an unconditional inbound
	// trigger would run on every verified delivery.
	return (
		(!t.regex?.trim() || regexCompiles(t.regex)) &&
		Boolean(
			t.contains?.some(phrase => phrase.trim() !== "") ||
			t.regex?.trim() ||
			(t.where && Object.values(t.where).some(values => values.some(v => v.trim() !== ""))),
		)
	);
}

function triggersValid(triggers: readonly ScheduleTrigger[]): boolean {
	if (triggers.length === 0) return false;
	const schedules = triggers.filter(t => t.kind === "schedule");
	// once rule (daemon-enforced too): a one-off may not sit beside a second
	// schedule trigger.
	if (schedules.length > 1 && schedules.some(t => t.schedule.kind === "once")) return false;
	return triggers.every(t =>
		t.kind === "schedule"
			? scheduleTriggerValid(t.schedule)
			: t.kind === "watch"
				? watchTriggerValid(t)
				: t.kind === "chat"
					? chatTriggerValid(t)
					: t.kind === "channel"
						? channelTriggerValid(t)
						: t.kind === "mail"
							? mailTriggerValid(t)
							: inboundTriggerValid(t),
	);
}

/** Field caption inside the routine editor. Native inputs take a real
 *  `<label htmlFor>`; custom controls (GuiSelect/Segmented) keep a span so
 *  the caption does not wrap a non-labelable element. Required fields show
 *  one asterisk next to the caption (and carry aria-required on the input). */
function CronLabel({
	children,
	required,
	htmlFor,
}: {
	children: ReactNode;
	required?: boolean;
	htmlFor?: string;
}): ReactNode {
	const content = (
		<>
			{children}
			{required ? (
				<span className="gui-cron-required" aria-hidden="true">
					{" "}
					*
				</span>
			) : null}
		</>
	);
	return htmlFor ? (
		<label className="gui-cron-label" htmlFor={htmlFor}>
			{content}
		</label>
	) : (
		<span className="gui-cron-label">{content}</span>
	);
}

export function CronEditor({
	open,
	rpc,
	task,
	busy,
	botNames = {},
	onCancel,
	onSave,
}: {
	open: boolean;
	rpc?: { request(method: string, params?: Record<string, unknown>): Promise<unknown> };
	task: CronTask;
	busy: boolean;
	/** Bot id → name for the destination-bot choice; absent hides that tier. */
	botNames?: Readonly<Record<string, string>>;
	onCancel(): void;
	onSave(task: CronTask): void;
}): ReactNode {
	const fieldId = useId();
	const [draft, setDraft] = useState<CronTask>(() => seedTask(task));
	const isNew = draft.id.trim() === "";
	const [selIdx, setSelIdx] = useState(0);
	const [addOpen, setAddOpen] = useState(false);
	const addAnchorRef = useRef<HTMLButtonElement | null>(null);
	const [watchKind, setWatchKind] = useState<WatchSpec["kind"]>("files");
	const [watchPathsText, setWatchPathsText] = useState("");
	const [watchCommand, setWatchCommand] = useState("");
	const [watchUrl, setWatchUrl] = useState("");
	const [watchToolName, setWatchToolName] = useState("");
	const [watchToolArgsText, setWatchToolArgsText] = useState("{}");
	const [watchTrackText, setWatchTrackText] = useState("");
	const [toolArgsText, setToolArgsText] = useState("{}");
	const [watchEvery, setWatchEvery] = useState("15");
	const [watchLoud, setWatchLoud] = useState(true);
	const [chatFromBot, setChatFromBot] = useState("");
	const [chatContainsText, setChatContainsText] = useState("");
	const [chatChannel, setChatChannel] = useState("");
	const [models, setModels] = useState<Array<{ id: string; provider: string; name?: string }>>([]);
	const [wbWebhook, setWbWebhook] = useState<{
		secret: string | null;
		url: string | null;
		path: string;
		githubPath: string;
	} | null>(null);
	const [wbWebhookRevealed, setWbWebhookRevealed] = useState(false);
	const [wbWebhookBusy, setWbWebhookBusy] = useState(false);
	// DialogFrame stays mounted so it can play its exit animation, so this
	// editor outlives a close and its `useState` seed only runs once. Every
	// open hands in a NEW task object (a template, a fresh draft, an edit
	// copy); without re-seeding, the second open — and the very first template
	// card — shows whatever the form held before. That is the "clicking a
	// template opens unrelated content" report. Seed whenever a new identity
	// arrives while open; a re-render of the SAME object (poll, list update)
	// keeps the reader's in-progress typing.
	const seededTask = useRef<CronTask | null>(null);
	useEffect(() => {
		if (!open || seededTask.current === task) return;
		seededTask.current = task;
		setDraft(seedTask(task));
	}, [open, task]);
	// Tool-args JSON draft for the selected trigger's edit surface: seeded
	// whenever the selection moves (commits on blur, reverts when invalid),
	// so re-rendering the draft mid-typing never reformats the text.
	const selToolArgsKey =
		draft.triggers[selIdx]?.kind === "watch" && draft.triggers[selIdx].watch.kind === "tool"
			? JSON.stringify(draft.triggers[selIdx].watch.args)
			: null;
	const toolArgsSeededFor = useRef<string | null>(null);
	useEffect(() => {
		const key = selIdx < 0 ? null : `${selIdx}:${selToolArgsKey ?? ""}`;
		if (toolArgsSeededFor.current === key) return;
		toolArgsSeededFor.current = key;
		if (selToolArgsKey !== null) setToolArgsText(JSON.stringify(JSON.parse(selToolArgsKey), null, 2));
	}, [selIdx, selToolArgsKey]);
	const [cronPreview, setCronPreview] = useState<string[]>([]);
	const patch = (p: Partial<CronTask>): void => setDraft(prev => ({ ...prev, ...p }));
	const triggers = draft.triggers;
	const sel = triggers[Math.min(selIdx, Math.max(0, triggers.length - 1))];
	const selSchedule: CronSchedule | undefined = sel?.kind === "schedule" ? sel.schedule : undefined;
	// Read fallback for the schedule-variant field blocks (they render only
	// when a schedule trigger is selected, so this only satisfies types).
	const schedule: CronSchedule = selSchedule ?? { kind: "daily" };
	const patchTriggerAt = (index: number, next: ScheduleTrigger): void =>
		setDraft(prev => ({ ...prev, triggers: prev.triggers.map((t, j) => (j === index ? next : t)) }));
	const patchSelSchedule = (p: Partial<CronSchedule>): void => {
		if (sel?.kind !== "schedule") return;
		patchTriggerAt(triggers.indexOf(sel), { kind: "schedule", schedule: { ...sel.schedule, ...p } });
	};
	const removeTrigger = (index: number): void => {
		setDraft(prev => ({ ...prev, triggers: prev.triggers.filter((_, j) => j !== index) }));
		setSelIdx(s => Math.max(0, Math.min(s, triggers.length - 2)));
	};
	const addTrigger = (trigger: ScheduleTrigger): void => {
		setDraft(prev => ({ ...prev, triggers: [...prev.triggers, trigger] }));
		setSelIdx(triggers.length);
		setAddOpen(false);
	};
	const kind = selSchedule?.kind;
	const times = selSchedule
		? selSchedule.times?.length
			? selSchedule.times
			: selSchedule.time
				? [selSchedule.time]
				: ["09:00"]
		: ["09:00"];

	// Model list (models.listAvailable — welcome-composer parity).
	useEffect(() => {
		if (!rpc) return;
		let alive = true;
		void rpc
			.request("models.listAvailable")
			.then(list => {
				const arr = (list ?? []) as Array<{ id: string; provider?: string; name?: string }>;
				if (alive) setModels(arr.map(m => ({ id: m.id, provider: m.provider ?? "", name: m.name ?? m.id })));
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [rpc]);

	const isBotOwned = Boolean(draft.botId || draft.create?.botId);
	const hasInboundWebhook = triggers.some(tr => tr.kind === "webhook" || tr.kind === "git");
	const isShellOnly = Boolean(draft.preflight?.command?.trim() && draft.preflight?.mode === "only");

	useEffect(() => {
		if (!open || !rpc || isBotOwned || !hasInboundWebhook) return;
		let alive = true;
		void rpc
			.request("cron.webhookSecret")
			.then(res => {
				if (!alive) return;
				const r = res as { secret?: string | null; url?: string | null; path?: string; githubPath?: string } | null;
				if (r) {
					setWbWebhook({
						secret: r.secret ?? null,
						url: r.url ?? null,
						path: r.path ?? "/api/v1/workbench/webhook",
						githubPath: r.githubPath ?? "/api/v1/workbench/github",
					});
				}
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [open, rpc, isBotOwned, hasInboundWebhook]);

	// Cron next-run preview: computed by the daemon's own parser via
	// cron.nextRuns (timezone + idle-window semantics included) so the
	// client never forks the scheduling logic. Debounced — typing an
	// expression must not spam RPCs; epochs render as wall time in the
	// picked timezone.
	useEffect(() => {
		const expr = (selSchedule?.cron ?? "").trim();
		if (kind !== "cron" || !expr || !selSchedule) {
			setCronPreview([]);
			return;
		}
		let alive = true;
		if (!rpc) return;
		const timer = setTimeout(() => {
			void rpc
				.request("cron.nextRuns", { schedule: { ...selSchedule, cron: expr }, count: 4 })
				.then(res => {
					if (!alive) return;
					const runs = (res as { runs?: number[] } | null)?.runs ?? [];
					setCronPreview(runs.map(at => formatRunAt(at, selSchedule.timezone)));
				})
				.catch(() => {
					if (alive) setCronPreview([]);
				});
		}, 300);
		return () => {
			alive = false;
			clearTimeout(timer);
		};
	}, [kind, selSchedule, rpc]);

	const setTimes = (next: string[]): void => {
		patchSelSchedule({ times: next, time: next[0] });
	};

	/** Destination-bot choices for the target field's fourth tier, name-sorted
	 *  so the list is stable regardless of daemon ordering. */
	const botOptions = Object.entries(botNames)
		.map(([value, label]) => ({ value, label }))
		.sort((a, b) => a.label.localeCompare(b.label));

	/** End bound from its date/time halves; an empty date clears the bound
	 *  (the task then never ends). Local wall time, like the once trigger. */
	const setEndsAt = (date: string, time: string): void => {
		if (!date) {
			patch({ endsAt: undefined });
			return;
		}
		const ms = new Date(`${date}T${time || "00:00"}`).getTime();
		patch({ endsAt: Number.isFinite(ms) ? ms : undefined });
	};

	return (
		<DialogFrame open={open} label={t("settings.scheduledEditor")} onClose={onCancel} className="gui-cron-dialog">
			<header className="gui-cron-head" data-cron-head="">
				<span className="gui-cron-head-icon" aria-hidden="true">
					<Icon name="timer" className="h-5 w-5" />
				</span>
				<div className="gui-cron-head-text">
					<h2 className="gui-cron-title" data-cron-title="">
						{isNew ? t("settings.scheduledEditorNew") : t("settings.scheduledEditorEdit")}
					</h2>
					<p className="gui-cron-desc" data-cron-desc="">
						{t("settings.scheduledEditorDesc")}
					</p>
				</div>
				<button
					type="button"
					className="gui-tool-btn gui-cron-close"
					onClick={onCancel}
					aria-label={t("settings.close")}
					title={t("settings.close")}
				>
					<Icon name="close" className="h-4 w-4" />
				</button>
			</header>
			<div className="gui-cron-form-scroll" data-cron-scroll="">
				<div className="gui-cron-form">
					<div className="gui-cron-form-grid" data-cron-layout="">
						<div className="gui-cron-form-col" data-cron-col="basics">
							<section className="gui-cron-section" data-cron-section="basics">
								<div className="gui-cron-section-head">
									<h3 className="gui-cron-section-title">{t("settings.scheduledSectionBasics")}</h3>
								</div>
								<div className="gui-cron-field">
									<CronLabel htmlFor={`${fieldId}-name`} required>
										{t("settings.scheduledName")}
									</CronLabel>
									<input
										id={`${fieldId}-name`}
										className="gui-task-input"
										value={draft.name}
										onChange={e => patch({ name: e.target.value })}
										placeholder={t("settings.scheduledNamePlaceholder")}
										aria-required="true"
									/>
								</div>
								<div className="gui-cron-field">
									<CronLabel htmlFor={`${fieldId}-prompt`} required={!isShellOnly}>
										{t("settings.scheduledPrompt")}
									</CronLabel>
									<textarea
										id={`${fieldId}-prompt`}
										className="gui-task-input gui-cron-textarea gui-cron-textarea--prompt"
										rows={5}
										value={draft.prompt}
										onChange={e => patch({ prompt: e.target.value })}
										placeholder={t("settings.scheduledPromptPlaceholder")}
										aria-required={!isShellOnly}
									/>
								</div>
								<Disclosure
									className="gui-cron-field"
									summaryClassName="gui-cron-label"
									defaultOpen={Boolean(draft.preflight?.command?.trim())}
									summary={t("settings.scheduledPreflight")}
								>
									<div className="gui-cron-field" style={{ marginTop: 6 }}>
										<input
											id={`${fieldId}-preflight-cmd`}
											className="gui-task-input"
											data-cron-preflight-command=""
											value={draft.preflight?.command ?? ""}
											onChange={e => {
												const command = e.target.value;
												patch({
													preflight: command
														? {
																command,
																mode: draft.preflight?.mode ?? "gate",
																...(draft.preflight?.timeoutMs
																	? { timeoutMs: draft.preflight.timeoutMs }
																	: {}),
															}
														: undefined,
												});
											}}
											placeholder={t("settings.scheduledPreflightCommandPlaceholder")}
											aria-label={t("settings.scheduledPreflightCommand")}
										/>
										{draft.preflight?.command?.trim() && (
											<div className="gui-cron-field-row" style={{ marginTop: 6 }}>
												<div className="gui-cron-field">
													<span className="gui-cron-label">{t("settings.scheduledPreflightMode")}</span>
													<GuiSelect
														className="gui-settings-select"
														value={draft.preflight.mode ?? "gate"}
														onChange={v =>
															patch({
																preflight: { ...draft.preflight!, mode: v as "gate" | "only" },
															})
														}
														ariaLabel={t("settings.scheduledPreflightMode")}
														options={[
															{ value: "gate", label: t("settings.scheduledPreflightModeGate") },
															{ value: "only", label: t("settings.scheduledPreflightModeOnly") },
														]}
													/>
												</div>
												<div className="gui-cron-field">
													<CronLabel htmlFor={`${fieldId}-preflight-timeout`}>
														{t("settings.scheduledPreflightTimeout")}
													</CronLabel>
													<input
														id={`${fieldId}-preflight-timeout`}
														className="gui-task-input"
														type="number"
														min={1}
														max={300}
														data-cron-preflight-timeout=""
														value={Math.round((draft.preflight.timeoutMs ?? 30_000) / 1000)}
														onChange={e => {
															const sec = Number(e.target.value);
															patch({
																preflight: {
																	...draft.preflight!,
																	timeoutMs:
																		Number.isFinite(sec) && sec > 0
																			? Math.min(300, Math.max(1, Math.round(sec))) * 1000
																			: undefined,
																},
															});
														}}
													/>
												</div>
											</div>
										)}
										<span className="gui-cron-hint">{t("settings.scheduledPreflightHint")}</span>
									</div>
								</Disclosure>
							</section>
							<section className="gui-cron-section" data-cron-section="run">
								<div className="gui-cron-section-head">
									<h3 className="gui-cron-section-title">{t("settings.scheduledSectionRun")}</h3>
								</div>
								<div className="gui-cron-field-row">
									<div className="gui-cron-field">
										<span className="gui-cron-label">{t("settings.scheduledModel")}</span>
										<GuiSelect
											className="gui-settings-select"
											value={draft.model ?? ""}
											onChange={v => patch({ model: v || undefined })}
											ariaLabel={t("settings.scheduledModel")}
											options={[
												{ value: "", label: t("settings.scheduledModelDefault") },
												...models.map(m => ({ value: m.id, label: m.name ?? m.id })),
											]}
										/>
									</div>
									<div className="gui-cron-field">
										<span className="gui-cron-label">{t("settings.scheduledThinking")}</span>
										<GuiSelect
											className="gui-settings-select"
											value={draft.thinkingLevel ?? "default"}
											onChange={v => patch({ thinkingLevel: v as CronTask["thinkingLevel"] })}
											ariaLabel={t("settings.scheduledThinking")}
											options={[
												{ value: "default", label: t("settings.scheduledThinkingDefault") },
												{ value: "low", label: t("settings.scheduledThinkingLow") },
												{ value: "medium", label: t("settings.scheduledThinkingMedium") },
												{ value: "high", label: t("settings.scheduledThinkingHigh") },
											]}
										/>
									</div>
								</div>
								<div className="gui-cron-field">
									<span className="gui-cron-label">{t("settings.scheduledCwd")}</span>
									<CwdPicker value={draft.cwd} onChange={cwd => patch({ cwd })} />
								</div>
								{/* Where each run lands is a separate decision from when it runs.
								 * A task pinned to one conversation accumulates there and the
								 * reader can scroll back through it; `new` is for work with no
								 * continuity. The fourth tier names a DESTINATION BOT: the
								 * conversation is still created fresh, but it belongs to that
								 * bot (`create.botId`) — beside `this_chat` it would be a
								 * second competing destination, so it never resolves there. */}
								<div className="gui-cron-field">
									<span className="gui-cron-label">{t("settings.scheduledTarget")}</span>
									<GuiSelect
										className="gui-settings-select"
										value={targetChoiceOf(draft.target, draft.create?.botId)}
										onChange={choice => {
											const picked = choice as ScheduleTargetChoice;
											const next = targetForChoice(picked, draft.target);
											// `this_chat` with nothing to pin to is refused rather than
											// written: a target that resolves to nothing would run
											// somewhere the editor never showed.
											if (!next) return;
											if (picked === "bot") {
												patch({
													target: next,
													create: { ...draft.create, botId: draft.create?.botId ?? botOptions[0]?.value },
												});
											} else {
												patch({
													target: next,
													create: draft.create ? { ...draft.create, botId: undefined } : undefined,
												});
											}
										}}
										ariaLabel={t("settings.scheduledTarget")}
										options={[
											{ value: "new_once", label: t("settings.scheduledTargetOnce") },
											{ value: "new", label: t("settings.scheduledTargetNew") },
											...(draft.target?.kind === "session"
												? [{ value: "this_chat", label: t("settings.scheduledTargetSession") }]
												: []),
											...(botOptions.length > 0
												? [{ value: "bot", label: t("settings.scheduledTargetBot") }]
												: []),
										]}
									/>
									{targetChoiceOf(draft.target, draft.create?.botId) === "bot" && (
										<>
											<GuiSelect
												className="gui-settings-select"
												value={draft.create?.botId ?? ""}
												onChange={v => patch({ create: { ...draft.create, botId: v || undefined } })}
												options={botOptions}
												ariaLabel={t("settings.scheduledTargetBot")}
											/>
											<span className="gui-cron-hint">{t("settings.scheduledTargetBotHint")}</span>
										</>
									)}
								</div>
								<div className="gui-cron-field">
									<span className="gui-cron-label">{t("settings.scheduledEndsAt")}</span>
									<div className="gui-cron-time-row">
										<CalendarPicker
											value={draft.endsAt !== undefined ? localDateOf(draft.endsAt) : ""}
											onChange={date =>
												setEndsAt(date, draft.endsAt !== undefined ? localTimeOf(draft.endsAt) : "")
											}
										/>
										<input
											className="gui-task-input gui-cron-time-input"
											type="time"
											value={draft.endsAt !== undefined ? localTimeOf(draft.endsAt) : ""}
											disabled={draft.endsAt === undefined}
											onChange={e =>
												setEndsAt(
													draft.endsAt !== undefined ? localDateOf(draft.endsAt) : "",
													e.target.value,
												)
											}
											aria-label={t("settings.scheduledEndsAt")}
										/>
									</div>
									<span className="gui-cron-hint">{t("settings.scheduledEndsHint")}</span>
								</div>
							</section>
						</div>
						<div className="gui-cron-form-col" data-cron-col="triggers">
							<section className="gui-cron-section" data-cron-section="triggers">
								<div className="gui-cron-section-head">
									<h3 className="gui-cron-section-title">{t("settings.scheduledTriggers")}</h3>
								</div>
								{/* Trigger list: every firing source is one row (type + summary +
								    delete); the selected row's edit surface follows below. */}
								<div className="gui-cron-trigger-list">
									{triggers.map((trigger, i) => (
										<div
											key={i}
											className={`gui-cron-trigger-row${i === selIdx ? " gui-cron-trigger-row--on" : ""}`}
										>
											<button
												type="button"
												className="gui-cron-trigger-main"
												aria-pressed={i === selIdx}
												onClick={() => setSelIdx(i)}
											>
												<span className="gui-cron-trigger-kind">
													{trigger.kind === "schedule"
														? t("settings.scheduledTriggerBySchedule")
														: trigger.kind === "chat"
															? t("settings.scheduledTriggerByChat")
															: trigger.kind === "channel"
																? t("settings.scheduledTriggerByChannel")
																: trigger.kind === "mail"
																	? t("settings.scheduledTriggerByMail")
																	: trigger.kind === "git"
																		? t("settings.scheduledTriggerByGit")
																		: trigger.kind === "webhook"
																			? t("settings.scheduledTriggerByWebhook")
																			: t("settings.scheduledTriggerByWatch")}
												</span>
												<span className="gui-cron-trigger-summary">
													{trigger.kind === "schedule"
														? scheduleLabel(trigger.schedule)
														: trigger.kind === "watch"
															? `${watchTriggerLabel(trigger.watch)} · ${t("settings.scheduledWatchChecksEvery", { minutes: String(trigger.everyMinutes) })}`
															: trigger.kind === "chat"
																? [
																		trigger.fromBotId
																			? (botNames[trigger.fromBotId] ?? trigger.fromBotId)
																			: null,
																		trigger.channel ?? null,
																		...(trigger.contains?.length
																			? [
																					`${trigger.contains.slice(0, 3).join(" · ")}${trigger.contains.length > 3 ? ` +${trigger.contains.length - 3}` : ""}`,
																				]
																			: []),
																	]
																		.filter(Boolean)
																		.join(" · ") || t("settings.scheduledTriggerByChat")
																: trigger.kind === "git" || trigger.kind === "webhook"
																	? [
																			...(trigger.contains?.length
																				? [trigger.contains.slice(0, 3).join(" · ")]
																				: []),
																			...Object.entries(trigger.where ?? {}).map(
																				([field, values]) => `${field}: ${values[0] ?? ""}`,
																			),
																		].join(" · ") ||
																		(trigger.kind === "git"
																			? t("settings.scheduledTriggerByGit")
																			: t("settings.scheduledTriggerByWebhook"))
																	: trigger.kind === "channel"
																		? [
																				trigger.channel ?? null,
																				trigger.chat ?? null,
																				trigger.sender ?? null,
																				...(trigger.contains?.length
																					? [trigger.contains.slice(0, 3).join(" · ")]
																					: []),
																				...(trigger.regex ? [`/${trigger.regex}/`] : []),
																			]
																				.filter(Boolean)
																				.join(" · ") || t("settings.scheduledTriggerByChannel")
																		: trigger.kind === "mail"
																			? [
																					trigger.mailbox ?? "INBOX",
																					trigger.from ?? null,
																					trigger.subject ?? null,
																					...(trigger.contains?.length
																						? [trigger.contains.slice(0, 3).join(" · ")]
																						: []),
																					...(trigger.regex ? [`/${trigger.regex}/`] : []),
																				]
																					.filter(Boolean)
																					.join(" · ") || t("settings.scheduledTriggerByMail")
																			: t("settings.scheduledTriggerByWatch")}
												</span>
											</button>
											<button
												type="button"
												className="gui-tool-btn"
												disabled={triggers.length <= 1}
												onClick={() => removeTrigger(i)}
												title={t("settings.scheduledTriggerRemove")}
												aria-label={t("settings.scheduledTriggerRemove")}
											>
												<Icon name="delete-bin" className="h-3.5 w-3.5" />
											</button>
										</div>
									))}
								</div>
								{!triggersValid(triggers) && (
									<span className="gui-field-hint gui-cron-trigger-error">
										{t("settings.scheduledTriggersInvalid")}
									</span>
								)}
								<button
									ref={addAnchorRef}
									type="button"
									className="gui-cron-add-time"
									data-cron-trigger-add=""
									aria-expanded={addOpen}
									onClick={() => setAddOpen(o => !o)}
								>
									<Icon name="add" className="h-3.5 w-3.5" />
									<span>{t("settings.scheduledTriggerAdd")}</span>
									<Icon name="arrow-down-s" className="h-3.5 w-3.5" />
								</button>
								<MenuPopup
									open={addOpen}
									className="gui-cron-trigger-menu"
									material={false}
									flipMode="overflow"
									portal
									anchor={addAnchorRef.current}
									align="left"
									onOpenChange={setAddOpen}
								>
									<div className="gui-cron-trigger-menu-group">{t("settings.scheduledTriggerBySchedule")}</div>
									<div className="gui-cron-trigger-presets">
										{(
											[
												{
													label: t("settings.scheduledTriggerHourly"),
													schedule: { kind: "cron", cron: "0 * * * *" },
												},
												{
													label: t("settings.scheduledTriggerDaily"),
													schedule: { kind: "daily", time: "09:00" },
												},
												{
													label: t("settings.scheduledTriggerWeekdays"),
													schedule: { kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "09:00" },
												},
												{
													label: t("settings.scheduledTriggerWeekly"),
													schedule: { kind: "weekly", weekdays: [1], time: "09:00" },
												},
												{
													label: t("settings.scheduledTriggerMonthly"),
													schedule: { kind: "monthly", dayOfMonth: 1, time: "09:00" },
												},
												{
													label: t("settings.scheduledTriggerInterval"),
													schedule: { kind: "cron", cron: "*/30 * * * *" },
												},
											] as Array<{ label: string; schedule: CronSchedule }>
										).map(preset => (
											<button
												key={preset.label}
												type="button"
												className="gui-cron-trigger-preset"
												onClick={() => addTrigger({ kind: "schedule", schedule: preset.schedule })}
											>
												{preset.label}
											</button>
										))}
									</div>
									<div className="gui-cron-trigger-menu-group">{t("settings.scheduledTriggerByWatch")}</div>
									<Segmented<WatchSpec["kind"]>
										className="gui-seg--compact"
										value={watchKind}
										onChange={setWatchKind}
										ariaLabel={t("settings.scheduledTriggerByWatch")}
										options={[
											{ value: "files", label: t("settings.scheduledWatchFiles") },
											{ value: "command", label: t("settings.scheduledWatchCommand") },
											{ value: "tool", label: t("settings.scheduledWatchTool") },
											{ value: "http", label: t("settings.scheduledWatchHttp") },
										]}
									/>
									{watchKind === "files" && (
										<textarea
											className="gui-task-input gui-cron-textarea gui-cron-textarea--code"
											rows={3}
											value={watchPathsText}
											onChange={e => setWatchPathsText(e.target.value)}
											placeholder={t("settings.scheduledWatchPathsPlaceholder")}
											aria-label={t("settings.scheduledWatchPaths")}
										/>
									)}
									{watchKind === "command" && (
										<input
											className="gui-task-input"
											value={watchCommand}
											onChange={e => setWatchCommand(e.target.value)}
											placeholder={t("settings.scheduledWatchCommandPlaceholder")}
											aria-label={t("settings.scheduledWatchCommandLabel")}
										/>
									)}
									{watchKind === "tool" && (
										<>
											<input
												className="gui-task-input"
												data-cron-watch-tool-name=""
												value={watchToolName}
												onChange={e => setWatchToolName(e.target.value)}
												placeholder={t("settings.scheduledWatchToolName")}
												aria-label={t("settings.scheduledWatchToolName")}
											/>
											<textarea
												className="gui-task-input gui-cron-textarea gui-cron-textarea--code"
												rows={2}
												data-cron-watch-tool-args=""
												value={watchToolArgsText}
												onChange={e => setWatchToolArgsText(e.target.value)}
												placeholder={t("settings.scheduledWatchToolArgsPlaceholder")}
												aria-label={t("settings.scheduledWatchToolArgs")}
											/>
											<span className="gui-cron-hint">{t("settings.scheduledWatchToolHint")}</span>
										</>
									)}
									{watchKind === "http" && (
										<input
											className="gui-task-input"
											value={watchUrl}
											onChange={e => setWatchUrl(e.target.value)}
											placeholder={t("settings.scheduledWatchUrlPlaceholder")}
											aria-label={t("settings.scheduledWatchUrl")}
										/>
									)}
									{watchKind !== "files" && (
										<input
											className="gui-task-input"
											data-cron-watch-track=""
											value={watchTrackText}
											onChange={e => setWatchTrackText(e.target.value)}
											placeholder={t("settings.scheduledWatchTrackPlaceholder")}
											aria-label={t("settings.scheduledWatchTrack")}
										/>
									)}
									<div className="gui-cron-trigger-watch-row">
										<label className="gui-cron-field gui-cron-every-field">
											<span className="gui-cron-label">{t("settings.scheduledEveryMinutes")}</span>
											<input
												className="gui-task-input"
												type="number"
												min={5}
												max={1440}
												value={watchEvery}
												onChange={e => setWatchEvery(e.target.value)}
											/>
										</label>
										<Checkbox
											className="gui-cron-enabled"
											checked={watchLoud}
											onChange={setWatchLoud}
											label={t("settings.scheduledWatchLoud")}
											title={t("settings.scheduledWatchSuppressHint")}
										/>
									</div>
									<button
										type="button"
										className="gui-btn gui-scheduled-new"
										disabled={
											watchKind === "files"
												? watchPathsText.trim() === ""
												: watchKind === "command"
													? watchCommand.trim() === ""
													: watchKind === "tool"
														? watchToolName.trim() === "" ||
															parseWatchToolArgsText(watchToolArgsText) === undefined
														: watchUrl.trim() === ""
										}
										onClick={() => {
											const everyMinutes = Number(watchEvery) || 15;
											const track = watchKind === "files" ? undefined : parseWatchTrackText(watchTrackText);
											const watch: WatchSpec =
												watchKind === "files"
													? {
															kind: "files",
															paths: watchPathsText
																.split("\n")
																.map(p => p.trim())
																.filter(Boolean)
																.slice(0, 20),
														}
													: watchKind === "command"
														? {
																kind: "command",
																command: watchCommand.trim(),
																...(track ? { track } : {}),
															}
														: watchKind === "tool"
															? {
																	kind: "tool",
																	toolName: watchToolName.trim(),
																	args: parseWatchToolArgsText(watchToolArgsText) ?? {},
																	...(track ? { track } : {}),
																}
															: {
																	kind: "http",
																	url: watchUrl.trim(),
																	...(track ? { track } : {}),
																};
											addTrigger({
												kind: "watch",
												watch,
												everyMinutes,
												...(watchLoud ? {} : { suppressNote: true }),
											});
										}}
									>
										{t("settings.scheduledTriggerAdd")}
									</button>
									<div className="gui-cron-trigger-menu-group">{t("settings.scheduledTriggerByChat")}</div>
									<GuiSelect
										className="gui-settings-select"
										value={chatFromBot}
										onChange={setChatFromBot}
										options={[{ value: "", label: t("settings.scheduledChatAnyBot") }, ...botOptions]}
										ariaLabel={t("settings.scheduledChatFromBot")}
									/>
									<textarea
										className="gui-task-input gui-cron-textarea gui-cron-textarea--code"
										rows={2}
										data-cron-chat-contains=""
										value={chatContainsText}
										onChange={e => setChatContainsText(e.target.value)}
										placeholder={t("settings.scheduledChatContains")}
										aria-label={t("settings.scheduledChatContains")}
									/>
									<input
										className="gui-task-input"
										data-cron-chat-channel=""
										value={chatChannel}
										onChange={e => setChatChannel(e.target.value)}
										placeholder={t("settings.scheduledChatChannel")}
										aria-label={t("settings.scheduledChatChannel")}
									/>
									<button
										type="button"
										className="gui-btn gui-scheduled-new"
										data-cron-chat-add=""
										disabled={
											!chatFromBot &&
											!chatChannel.trim() &&
											!chatContainsText.split("\n").some(line => line.trim() !== "")
										}
										onClick={() => {
											const contains = chatContainsText
												.split("\n")
												.map(line => line.trim())
												.filter(Boolean)
												.slice(0, 10);
											addTrigger({
												kind: "chat",
												...(chatFromBot ? { fromBotId: chatFromBot } : {}),
												...(chatChannel.trim() ? { channel: chatChannel.trim() } : {}),
												...(contains.length ? { contains } : {}),
											});
										}}
									>
										{t("settings.scheduledTriggerAdd")}
									</button>
									<div className="gui-cron-trigger-menu-group">{t("settings.scheduledTriggerByWebhook")}</div>
									<button
										type="button"
										className="gui-btn gui-scheduled-new"
										data-cron-webhook-add=""
										onClick={() => addTrigger({ kind: "webhook" })}
									>
										{t("settings.scheduledTriggerAdd")}
									</button>
									<div className="gui-cron-trigger-menu-group">{t("settings.scheduledTriggerByGit")}</div>
									<button
										type="button"
										className="gui-btn gui-scheduled-new"
										data-cron-git-add=""
										onClick={() => addTrigger({ kind: "git" })}
									>
										{t("settings.scheduledTriggerAdd")}
									</button>
									<div className="gui-cron-trigger-menu-group">{t("settings.scheduledTriggerByChannel")}</div>
									<button
										type="button"
										className="gui-btn gui-scheduled-new"
										data-cron-channel-add=""
										onClick={() => addTrigger({ kind: "channel" })}
									>
										{t("settings.scheduledTriggerAdd")}
									</button>
									<div className="gui-cron-trigger-menu-group">{t("settings.scheduledTriggerByMail")}</div>
									<button
										type="button"
										className="gui-btn gui-scheduled-new"
										data-cron-mail-add=""
										onClick={() => addTrigger({ kind: "mail", everyMinutes: 15 })}
									>
										{t("settings.scheduledTriggerAdd")}
									</button>
								</MenuPopup>
								{/* List above, selected trigger's edit surface below: the
								    divider is the group boundary the flat field stack lacked. */}
								<div className="gui-cron-trigger-divider" aria-hidden="true" />
								<div className="gui-cron-trigger-edit">
									{sel?.kind === "watch" && (
										<>
											<div className="gui-cron-field">
												<span className="gui-cron-label">{t("settings.scheduledTriggerByWatch")}</span>
												<Segmented<WatchSpec["kind"]>
													className="gui-seg--compact gui-cron-seg"
													value={sel.watch.kind}
													onChange={v => {
														const nextKind = v;
														const nextWatch: WatchSpec =
															nextKind === "files"
																? { kind: "files", paths: [] }
																: nextKind === "command"
																	? { kind: "command", command: "" }
																	: nextKind === "tool"
																		? { kind: "tool", toolName: "", args: {} }
																		: { kind: "http", url: "" };
														patchTriggerAt(triggers.indexOf(sel), { ...sel, watch: nextWatch });
													}}
													ariaLabel={t("settings.scheduledTriggerByWatch")}
													options={[
														{ value: "files", label: t("settings.scheduledWatchFiles") },
														{ value: "command", label: t("settings.scheduledWatchCommand") },
														{ value: "tool", label: t("settings.scheduledWatchTool") },
														{ value: "http", label: t("settings.scheduledWatchHttp") },
													]}
												/>
											</div>
											{sel.watch.kind === "files" && (
												<div className="gui-cron-field">
													<CronLabel htmlFor={`${fieldId}-watch-paths`}>
														{t("settings.scheduledWatchPaths")}
													</CronLabel>
													<textarea
														id={`${fieldId}-watch-paths`}
														className="gui-task-input gui-cron-textarea gui-cron-textarea--code"
														rows={3}
														value={sel.watch.paths.join("\n")}
														onChange={e =>
															patchTriggerAt(triggers.indexOf(sel), {
																...sel,
																watch: {
																	kind: "files",
																	paths: e.target.value
																		.split("\n")
																		.map(p => p.trim())
																		.filter(Boolean),
																},
															})
														}
													/>
												</div>
											)}
											{sel.watch.kind === "command" && (
												<div className="gui-cron-field">
													<CronLabel htmlFor={`${fieldId}-watch-command`}>
														{t("settings.scheduledWatchCommandLabel")}
													</CronLabel>
													<input
														id={`${fieldId}-watch-command`}
														className="gui-task-input gui-cron-expr"
														value={sel.watch.command}
														onChange={e =>
															patchTriggerAt(triggers.indexOf(sel), {
																...sel,
																watch: {
																	kind: "command",
																	command: e.target.value,
																	cwd: sel.watch.kind === "command" ? sel.watch.cwd : undefined,
																	...(sel.watch.kind === "command" && sel.watch.track
																		? { track: sel.watch.track }
																		: {}),
																},
															})
														}
													/>
												</div>
											)}
											{sel.watch.kind === "http" && (
												<div className="gui-cron-field">
													<CronLabel htmlFor={`${fieldId}-watch-url`}>
														{t("settings.scheduledWatchUrl")}
													</CronLabel>
													<input
														id={`${fieldId}-watch-url`}
														className="gui-task-input"
														value={sel.watch.url}
														onChange={e =>
															patchTriggerAt(triggers.indexOf(sel), {
																...sel,
																watch: {
																	kind: "http",
																	url: e.target.value,
																	...(sel.watch.kind === "http" && sel.watch.track
																		? { track: sel.watch.track }
																		: {}),
																},
															})
														}
													/>
												</div>
											)}
											{sel.watch.kind === "tool" && (
												<>
													<div className="gui-cron-field">
														<CronLabel htmlFor={`${fieldId}-watch-tool-name`}>
															{t("settings.scheduledWatchToolName")}
														</CronLabel>
														<input
															id={`${fieldId}-watch-tool-name`}
															className="gui-task-input"
															data-cron-watch-tool-name-edit=""
															value={sel.watch.toolName}
															onChange={e =>
																patchTriggerAt(triggers.indexOf(sel), {
																	...sel,
																	watch: {
																		kind: "tool",
																		toolName: e.target.value,
																		args: sel.watch.kind === "tool" ? sel.watch.args : {},
																		...(sel.watch.kind === "tool" && sel.watch.track
																			? { track: sel.watch.track }
																			: {}),
																	},
																})
															}
														/>
													</div>
													<div className="gui-cron-field">
														<CronLabel htmlFor={`${fieldId}-watch-tool-args`}>
															{t("settings.scheduledWatchToolArgs")}
														</CronLabel>
														<textarea
															id={`${fieldId}-watch-tool-args`}
															className="gui-task-input gui-cron-textarea gui-cron-textarea--code"
															rows={2}
															data-cron-watch-tool-args-edit=""
															value={toolArgsText}
															onChange={e => setToolArgsText(e.target.value)}
															onBlur={() => {
																const parsed = parseWatchToolArgsText(toolArgsText);
																if (parsed === undefined) {
																	setToolArgsText(
																		JSON.stringify(
																			sel.watch.kind === "tool" ? sel.watch.args : {},
																			null,
																			2,
																		),
																	);
																	return;
																}
																patchTriggerAt(triggers.indexOf(sel), {
																	...sel,
																	watch: {
																		kind: "tool",
																		toolName: sel.watch.kind === "tool" ? sel.watch.toolName : "",
																		args: parsed,
																		...(sel.watch.kind === "tool" && sel.watch.track
																			? { track: sel.watch.track }
																			: {}),
																	},
																});
															}}
														/>
														<span className="gui-cron-hint">{t("settings.scheduledWatchToolHint")}</span>
													</div>
												</>
											)}
											{sel.watch.kind !== "files" && (
												<div className="gui-cron-field">
													<CronLabel htmlFor={`${fieldId}-watch-track`}>
														{t("settings.scheduledWatchTrack")}
													</CronLabel>
													{/* Uncontrolled on purpose: the parsed-and-rejoined value would eat the
													    separator mid-typing ("id, " → "id"); the DOM text is the draft. */}
													<input
														id={`${fieldId}-watch-track`}
														key={`${triggers.indexOf(sel)}:${sel.watch.kind}`}
														className="gui-task-input"
														data-cron-watch-track-edit=""
														defaultValue={(sel.watch.track ?? []).join(", ")}
														onChange={e => {
															const track = parseWatchTrackText(e.target.value);
															const watch: WatchSpec =
																sel.watch.kind === "command"
																	? {
																			...sel.watch,
																			...(track ? { track } : { track: undefined }),
																		}
																	: sel.watch.kind === "tool"
																		? {
																				...sel.watch,
																				...(track ? { track } : { track: undefined }),
																			}
																		: sel.watch.kind === "http"
																			? {
																					...sel.watch,
																					...(track ? { track } : { track: undefined }),
																				}
																			: sel.watch;
															patchTriggerAt(triggers.indexOf(sel), { ...sel, watch });
														}}
													/>
												</div>
											)}
											<div className="gui-cron-field gui-cron-every-field">
												<CronLabel htmlFor={`${fieldId}-watch-every`}>
													{t("settings.scheduledEveryMinutes")}
												</CronLabel>
												<input
													id={`${fieldId}-watch-every`}
													className="gui-task-input"
													type="number"
													min={5}
													max={1440}
													value={sel.everyMinutes}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															everyMinutes: Number(e.target.value) || 15,
														})
													}
												/>
											</div>
											<Checkbox
												className="gui-cron-enabled"
												checked={sel.suppressNote !== true}
												onChange={next =>
													patchTriggerAt(triggers.indexOf(sel), {
														...sel,
														suppressNote: next ? undefined : true,
													})
												}
												label={t("settings.scheduledWatchLoud")}
												title={t("settings.scheduledWatchSuppressHint")}
											/>
										</>
									)}
									{sel?.kind === "chat" && (
										<>
											<div className="gui-cron-field">
												<span className="gui-cron-label">{t("settings.scheduledChatFromBot")}</span>
												<GuiSelect
													className="gui-settings-select"
													value={sel.fromBotId ?? ""}
													onChange={v =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															fromBotId: v || undefined,
														})
													}
													options={[
														{ value: "", label: t("settings.scheduledChatAnyBot") },
														...botOptions,
													]}
													ariaLabel={t("settings.scheduledChatFromBot")}
												/>
											</div>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-chat-contains`}>
													{t("settings.scheduledChatContains")}
												</CronLabel>
												<textarea
													id={`${fieldId}-chat-contains`}
													className="gui-task-input gui-cron-textarea gui-cron-textarea--code"
													rows={2}
													data-cron-chat-contains-edit=""
													value={(sel.contains ?? []).join("\n")}
													onChange={e => {
														const phrases = e.target.value
															.split("\n")
															.map(line => line.trim())
															.filter(Boolean)
															.slice(0, 10);
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															contains: phrases.length ? phrases : undefined,
														});
													}}
												/>
											</div>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-chat-channel`}>
													{t("settings.scheduledChatChannel")}
												</CronLabel>
												<input
													id={`${fieldId}-chat-channel`}
													className="gui-task-input"
													data-cron-chat-channel-edit=""
													value={sel.channel ?? ""}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															channel: e.target.value || undefined,
														})
													}
												/>
											</div>
										</>
									)}
									{sel?.kind === "channel" && (
										<>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-channel-kind`}>
													{t("settings.scheduledChannelKind")}
												</CronLabel>
												<input
													id={`${fieldId}-channel-kind`}
													className="gui-task-input"
													data-cron-channel-kind-edit=""
													value={sel.channel ?? ""}
													placeholder={t("settings.scheduledChannelKindPlaceholder")}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															channel: e.target.value || undefined,
														})
													}
												/>
											</div>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-channel-chat`}>
													{t("settings.scheduledChannelChat")}
												</CronLabel>
												<input
													id={`${fieldId}-channel-chat`}
													className="gui-task-input"
													data-cron-channel-chat-edit=""
													value={sel.chat ?? ""}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															chat: e.target.value || undefined,
														})
													}
												/>
											</div>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-channel-sender`}>
													{t("settings.scheduledChannelSender")}
												</CronLabel>
												<input
													id={`${fieldId}-channel-sender`}
													className="gui-task-input"
													data-cron-channel-sender-edit=""
													value={sel.sender ?? ""}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															sender: e.target.value || undefined,
														})
													}
												/>
											</div>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-channel-contains`}>
													{t("settings.scheduledChatContains")}
												</CronLabel>
												<textarea
													id={`${fieldId}-channel-contains`}
													className="gui-task-input gui-cron-textarea gui-cron-textarea--code"
													rows={2}
													data-cron-channel-contains-edit=""
													value={(sel.contains ?? []).join("\n")}
													onChange={e => {
														const phrases = e.target.value
															.split("\n")
															.map(line => line.trim())
															.filter(Boolean)
															.slice(0, 10);
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															contains: phrases.length ? phrases : undefined,
														});
													}}
												/>
											</div>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-channel-regex`}>
													{t("settings.scheduledChannelRegex")}
												</CronLabel>
												<input
													id={`${fieldId}-channel-regex`}
													className="gui-task-input"
													data-cron-channel-regex-edit=""
													value={sel.regex ?? ""}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															regex: e.target.value.trim() || undefined,
														})
													}
												/>
											</div>
										</>
									)}
									{sel?.kind === "mail" && (
										<>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-mail-account`}>
													{t("settings.scheduledMailAccount")}
												</CronLabel>
												<input
													id={`${fieldId}-mail-account`}
													className="gui-task-input"
													data-cron-mail-account-edit=""
													value={sel.account ?? ""}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															account: e.target.value || undefined,
														})
													}
												/>
											</div>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-mail-mailbox`}>
													{t("settings.scheduledMailMailbox")}
												</CronLabel>
												<input
													id={`${fieldId}-mail-mailbox`}
													className="gui-task-input"
													data-cron-mail-mailbox-edit=""
													placeholder={t("settings.scheduledMailMailboxPlaceholder")}
													value={sel.mailbox ?? ""}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															mailbox: e.target.value.trim() || undefined,
														})
													}
												/>
											</div>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-mail-from`}>
													{t("settings.scheduledMailFrom")}
												</CronLabel>
												<input
													id={`${fieldId}-mail-from`}
													className="gui-task-input"
													data-cron-mail-from-edit=""
													value={sel.from ?? ""}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															from: e.target.value || undefined,
														})
													}
												/>
											</div>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-mail-subject`}>
													{t("settings.scheduledMailSubject")}
												</CronLabel>
												<input
													id={`${fieldId}-mail-subject`}
													className="gui-task-input"
													data-cron-mail-subject-edit=""
													value={sel.subject ?? ""}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															subject: e.target.value || undefined,
														})
													}
												/>
											</div>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-mail-contains`}>
													{t("settings.scheduledChatContains")}
												</CronLabel>
												<textarea
													id={`${fieldId}-mail-contains`}
													className="gui-task-input gui-cron-textarea gui-cron-textarea--code"
													rows={2}
													data-cron-mail-contains-edit=""
													value={(sel.contains ?? []).join("\n")}
													onChange={e => {
														const phrases = e.target.value
															.split("\n")
															.map(line => line.trim())
															.filter(Boolean)
															.slice(0, 10);
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															contains: phrases.length ? phrases : undefined,
														});
													}}
												/>
											</div>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-mail-regex`}>
													{t("settings.scheduledChannelRegex")}
												</CronLabel>
												<input
													id={`${fieldId}-mail-regex`}
													className="gui-task-input"
													data-cron-mail-regex-edit=""
													value={sel.regex ?? ""}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															regex: e.target.value.trim() || undefined,
														})
													}
												/>
											</div>
											<div className="gui-cron-field gui-cron-every-field">
												<CronLabel htmlFor={`${fieldId}-mail-every`}>
													{t("settings.scheduledEveryMinutes")}
												</CronLabel>
												<input
													id={`${fieldId}-mail-every`}
													className="gui-task-input"
													type="number"
													min={5}
													max={1440}
													value={sel.everyMinutes}
													onChange={e =>
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															everyMinutes: Number(e.target.value) || 15,
														})
													}
												/>
											</div>
										</>
									)}
									{(sel?.kind === "webhook" || sel?.kind === "git") && (
										<>
											<div className="gui-cron-field">
												<CronLabel htmlFor={`${fieldId}-inbound-contains`}>
													{sel.kind === "git"
														? t("settings.scheduledTriggerByGit")
														: t("settings.scheduledTriggerByWebhook")}
												</CronLabel>
												<textarea
													id={`${fieldId}-inbound-contains`}
													className="gui-task-input gui-cron-textarea gui-cron-textarea--code"
													rows={2}
													data-cron-inbound-contains-edit=""
													value={(sel.contains ?? []).join("\n")}
													onChange={e => {
														const phrases = e.target.value
															.split("\n")
															.map(line => line.trim())
															.filter(Boolean)
															.slice(0, 10);
														patchTriggerAt(triggers.indexOf(sel), {
															...sel,
															contains: phrases.length ? phrases : undefined,
														});
													}}
													placeholder={t("settings.scheduledChatContains")}
													aria-label={t("settings.scheduledChatContains")}
												/>
											</div>
											<Disclosure
												className="gui-cron-field"
												summaryClassName="gui-cron-label"
												defaultOpen={Boolean(sel.regex || (sel.where && Object.keys(sel.where).length > 0))}
												summary={t("settings.scheduledAdvancedFilters")}
											>
												<div className="gui-cron-field" style={{ marginTop: 6 }}>
													<CronLabel htmlFor={`${fieldId}-inbound-regex`}>
														{t("settings.scheduledChannelRegex")}
													</CronLabel>
													<input
														id={`${fieldId}-inbound-regex`}
														className="gui-task-input"
														data-cron-inbound-regex-edit=""
														value={sel.regex ?? ""}
														onChange={e =>
															patchTriggerAt(triggers.indexOf(sel), {
																...sel,
																regex: e.target.value.trim() || undefined,
															})
														}
													/>
												</div>
												{sel.kind === "git" && (
													<div className="gui-cron-field-grid" style={{ marginTop: 6 }}>
														{(
															[
																"event",
																"action",
																"repository",
																"pull_request",
																"from",
																"branch",
																"result",
																"label",
															] as const
														).map(field => (
															<div className="gui-cron-field" key={field}>
																<CronLabel htmlFor={`${fieldId}-git-${field}`}>{field}</CronLabel>
																<input
																	id={`${fieldId}-git-${field}`}
																	className="gui-task-input"
																	data-cron-git-where={field}
																	value={sel.where?.[field]?.[0] ?? ""}
																	onChange={e => {
																		const value = e.target.value;
																		const where = { ...(sel.where ?? {}) };
																		if (value.trim()) where[field] = [value.trim()];
																		else delete where[field];
																		patchTriggerAt(triggers.indexOf(sel), {
																			...sel,
																			where: Object.keys(where).length > 0 ? where : undefined,
																		});
																	}}
																/>
															</div>
														))}
													</div>
												)}
											</Disclosure>
											{!isBotOwned && rpc && wbWebhook && (
												<div className="gui-cron-field" data-cron-workbench-webhook="">
													<span className="gui-cron-label">{t("settings.scheduledWorkbenchWebhook")}</span>
													{wbWebhook.url && (
														<div className="gui-cron-hint" data-cron-workbench-webhook-endpoint="">
															{t("settings.scheduledWebhookEndpoint")}:{" "}
															<code>
																{wbWebhook.url}
																{sel.kind === "git" ? wbWebhook.githubPath : wbWebhook.path}
															</code>
														</div>
													)}
													{wbWebhook.secret ? (
														<div
															style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}
														>
															<div className="gui-cron-hint">
																{t("settings.scheduledWebhookSecret")}:{" "}
																<code data-cron-workbench-webhook-secret="">
																	{wbWebhookRevealed ? wbWebhook.secret : "••••••••••••"}
																</code>
															</div>
															<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
																<button
																	type="button"
																	className="gui-btn gui-btn--sm"
																	onClick={() => setWbWebhookRevealed(v => !v)}
																>
																	{wbWebhookRevealed
																		? t("settings.scheduledWebhookHide")
																		: t("settings.scheduledWebhookReveal")}
																</button>
																<button
																	type="button"
																	className="gui-btn gui-btn--sm"
																	onClick={() =>
																		void navigator.clipboard
																			?.writeText(wbWebhook.secret ?? "")
																			.catch(() => {})
																	}
																>
																	{t("settings.scheduledWebhookCopy")}
																</button>
																<button
																	type="button"
																	className="gui-btn gui-btn--sm"
																	disabled={wbWebhookBusy}
																	onClick={() => {
																		setWbWebhookBusy(true);
																		void rpc
																			.request("cron.webhookSecretRotate")
																			.then(res => {
																				const r = res as {
																					secret?: string;
																					url?: string | null;
																				} | null;
																				if (r?.secret) {
																					setWbWebhook(prev =>
																						prev
																							? {
																									...prev,
																									secret: r.secret!,
																									url: r.url ?? prev.url,
																								}
																							: prev,
																					);
																					setWbWebhookRevealed(true);
																				}
																			})
																			.catch(() => {})
																			.finally(() => setWbWebhookBusy(false));
																	}}
																>
																	{t("settings.scheduledWebhookRotate")}
																</button>
																<button
																	type="button"
																	className="gui-btn gui-btn--sm"
																	disabled={wbWebhookBusy}
																	onClick={() => {
																		setWbWebhookBusy(true);
																		void rpc
																			.request("cron.webhookSecretRevoke")
																			.then(() => {
																				setWbWebhook(prev =>
																					prev ? { ...prev, secret: null } : prev,
																				);
																				setWbWebhookRevealed(false);
																			})
																			.catch(() => {})
																			.finally(() => setWbWebhookBusy(false));
																	}}
																>
																	{t("settings.scheduledWebhookRevoke")}
																</button>
															</div>
														</div>
													) : (
														<div style={{ marginTop: 4 }}>
															<button
																type="button"
																className="gui-btn gui-btn--sm"
																disabled={wbWebhookBusy}
																onClick={() => {
																	setWbWebhookBusy(true);
																	void rpc
																		.request("cron.webhookSecretRotate")
																		.then(res => {
																			const r = res as {
																				secret?: string;
																				url?: string | null;
																			} | null;
																			if (r?.secret) {
																				setWbWebhook(prev =>
																					prev
																						? {
																								...prev,
																								secret: r.secret!,
																								url: r.url ?? prev.url,
																							}
																						: prev,
																				);
																				setWbWebhookRevealed(true);
																			}
																		})
																		.catch(() => {})
																		.finally(() => setWbWebhookBusy(false));
																}}
															>
																{t("settings.scheduledWebhookIssue")}
															</button>
														</div>
													)}
													<span className="gui-cron-hint">
														{t("settings.scheduledWorkbenchWebhookHint")}
													</span>
												</div>
											)}
										</>
									)}
									{selSchedule && (
										<>
											<div className="gui-cron-field">
												<span className="gui-cron-label">{t("settings.scheduledType")}</span>
												<GuiSelect
													className="gui-settings-select"
													value={kind ?? "daily"}
													onChange={v => patchSelSchedule({ kind: v as CronSchedule["kind"] })}
													ariaLabel={t("settings.scheduledType")}
													options={[
														{ value: "once", label: t("settings.scheduledTypeOnce") },
														{ value: "daily", label: t("settings.scheduledTypeDaily") },
														{ value: "weekly", label: t("settings.scheduledTypeWeekly") },
														{ value: "monthly", label: t("settings.scheduledTypeMonthly") },
														{ value: "cron", label: t("settings.scheduledTypeCron") },
													]}
												/>
											</div>
											{kind === "daily" && (
												<div className="gui-cron-field">
													<span className="gui-cron-label">{t("settings.scheduledTimes")}</span>
													<div className="gui-cron-times">
														{times.map((tm, i) => (
															<div key={i} className="gui-cron-time-row">
																<input
																	className="gui-task-input"
																	type="time"
																	value={tm}
																	aria-label={t("settings.scheduledTimes")}
																	onChange={e => {
																		const next = [...times];
																		next[i] = e.target.value;
																		setTimes(next);
																	}}
																/>
																{times.length > 1 && (
																	<button
																		type="button"
																		className="gui-tool-btn"
																		onClick={() => setTimes(times.filter((_, j) => j !== i))}
																		title={t("settings.scheduledRemoveTime")}
																		aria-label={t("settings.scheduledRemoveTime")}
																	>
																		<Icon name="delete-bin" className="h-3.5 w-3.5" />
																	</button>
																)}
															</div>
														))}
														<button
															type="button"
															className="gui-cron-add-time"
															onClick={() => setTimes([...times, "12:00"])}
														>
															<Icon name="add" className="h-3.5 w-3.5" />
															<span>{t("settings.scheduledAddTime")}</span>
														</button>
													</div>
												</div>
											)}
											{(kind === "weekly" || kind === "monthly" || kind === "once") && (
												<div className="gui-cron-field-row">
													{kind === "once" && (
														<div className="gui-cron-field">
															<span className="gui-cron-label">{t("settings.scheduledDate")}</span>
															<CalendarPicker
																value={schedule.date}
																onChange={date => patchSelSchedule({ date })}
															/>
														</div>
													)}
													{kind === "monthly" && (
														<div className="gui-cron-field">
															<CronLabel htmlFor={`${fieldId}-day-of-month`}>
																{t("settings.scheduledDayMonth")}
															</CronLabel>
															<input
																id={`${fieldId}-day-of-month`}
																className="gui-task-input"
																type="number"
																min={1}
																max={31}
																value={schedule.dayOfMonth ?? 1}
																onChange={e => patchSelSchedule({ dayOfMonth: Number(e.target.value) })}
															/>
														</div>
													)}
													<div className="gui-cron-field">
														<CronLabel htmlFor={`${fieldId}-time`}>
															{t("settings.scheduledTime")}
														</CronLabel>
														<input
															id={`${fieldId}-time`}
															className="gui-task-input"
															type="time"
															value={selSchedule?.time ?? ""}
															onChange={e => patchSelSchedule({ time: e.target.value })}
														/>
													</div>
												</div>
											)}
											{kind === "weekly" && (
												<div className="gui-cron-field">
													<span className="gui-cron-label">{t("settings.scheduledWeekdays")}</span>
													<div className="gui-cron-weekdays">
														{orderedWeekdayKeys().map((key, i) => {
															const day = (weekStartIndex() + i) % 7;
															return (
																<button
																	key={key}
																	type="button"
																	aria-pressed={(schedule.weekdays ?? []).includes(day)}
																	className={`gui-cron-weekday${(schedule.weekdays ?? []).includes(day) ? " gui-cron-weekday--on" : ""}`}
																	onClick={() => {
																		const cur = new Set(schedule.weekdays ?? []);
																		if (cur.has(day)) cur.delete(day);
																		else cur.add(day);
																		patchSelSchedule({ weekdays: [...cur].sort() });
																	}}
																>
																	{t(key as never)}
																</button>
															);
														})}
													</div>
												</div>
											)}
											{kind === "cron" && (
												<>
													<div className="gui-cron-field">
														<CronLabel htmlFor={`${fieldId}-cron`} required>
															{t("settings.scheduledCron")}
														</CronLabel>
														<input
															id={`${fieldId}-cron`}
															className="gui-task-input gui-cron-expr"
															value={schedule.cron ?? ""}
															onChange={e => patchSelSchedule({ cron: e.target.value })}
															placeholder="*/5 * * * *"
															aria-required="true"
														/>
														<span className="gui-cron-hint">{t("settings.scheduledCronHint")}</span>
														{cronPreview.length > 0 && (
															<div className="gui-cron-preview">
																<span className="gui-cron-label">
																	{t("settings.scheduledNextRuns")}
																</span>
																<div className="gui-cron-preview-list">
																	{cronPreview.map((r, i) => (
																		<span key={i}>{r}</span>
																	))}
																</div>
															</div>
														)}
													</div>
													<div className="gui-cron-field">
														<span className="gui-cron-label">{t("settings.scheduledCronExamples")}</span>
														<div className="gui-cron-examples">
															{CRON_EXAMPLES.map(ex => (
																<button
																	key={ex.expr}
																	type="button"
																	className="gui-cron-example"
																	onClick={() => patchSelSchedule({ cron: ex.expr })}
																>
																	<code>{ex.expr}</code>
																	<span>{t(ex.label as never)}</span>
																</button>
															))}
														</div>
													</div>
												</>
											)}
											<div className="gui-cron-field">
												<span className="gui-cron-label">{t("settings.scheduledTimezone")}</span>
												<GuiSelect
													className="gui-settings-select"
													value={schedule.timezone ?? ""}
													onChange={v => patchSelSchedule({ timezone: v || undefined })}
													ariaLabel={t("settings.scheduledTimezone")}
													options={[
														{ value: "", label: t("settings.scheduledTzLocal") },
														...TIMEZONES.map(tz => ({ value: tz, label: tz })),
													]}
												/>
											</div>
											{/* Idle-run window (闲时任务, proma activeWindow parity): the
											 * task only executes inside HH:mm–HH:mm (crosses midnight
											 * allowed) — heavy jobs wait for a quiet machine. */}
											<div className="gui-cron-field">
												<span className="gui-cron-label">{t("settings.idleWindow")}</span>
												<div className="gui-cron-time-row">
													<input
														className="gui-task-input"
														type="time"
														value={schedule.idleWindow?.start ?? ""}
														onChange={e =>
															patchSelSchedule({
																idleWindow: {
																	start: e.target.value,
																	end: schedule.idleWindow?.end ?? "08:00",
																},
															})
														}
														aria-label={t("settings.idleWindowStart")}
													/>
													<span className="gui-cron-idle-sep">–</span>
													<input
														className="gui-task-input"
														type="time"
														value={schedule.idleWindow?.end ?? ""}
														onChange={e =>
															patchSelSchedule({
																idleWindow: {
																	start: schedule.idleWindow?.start ?? "22:00",
																	end: e.target.value,
																},
															})
														}
														aria-label={t("settings.idleWindowEnd")}
													/>
													{schedule.idleWindow && (
														<button
															type="button"
															className="gui-tool-btn"
															onClick={() => patchSelSchedule({ idleWindow: undefined })}
															title={t("settings.idleWindowClear")}
															aria-label={t("settings.idleWindowClear")}
														>
															<Icon name="delete-bin" className="h-3.5 w-3.5" />
														</button>
													)}
												</div>
												<span className="gui-cron-hint">{t("settings.idleWindowHint")}</span>
											</div>
										</>
									)}
								</div>
							</section>
						</div>
					</div>
				</div>
			</div>
			<footer className="gui-cron-form-foot" data-cron-foot="">
				{/* The two checkboxes are one group, not three things spread across the
				 *  footer: the actions are the other end of the same row. */}
				<div className="gui-cron-form-toggles">
					<Checkbox
						className="gui-cron-enabled"
						checked={draft.enabled}
						onChange={next => patch({ enabled: next })}
						label={t("settings.scheduledEnabled")}
						dataAttrs={{ "data-cron-enabled": "" }}
					/>
					{/* A routine that reports every run turns the notification center
					 *  into a ticker; silencing keeps the run and drops the announcement. */}
					<Checkbox
						className="gui-cron-enabled"
						checked={draft.silent === true}
						onChange={next => patch({ silent: next || undefined })}
						label={t("settings.scheduledSilent")}
						title={t("settings.scheduledSilentHint")}
						dataAttrs={{ "data-cron-silent": "" }}
					/>
				</div>
				<div className="gui-cron-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel}>
						{t("settings.cancel")}
					</button>
					<button
						type="button"
						className="gui-btn gui-btn--primary gui-scheduled-new"
						disabled={
							busy || !draft.name.trim() || (!isShellOnly && !draft.prompt.trim()) || !triggersValid(triggers)
						}
						onClick={() => {
							const cleaned = triggers.map(trigger => {
								if (trigger.kind === "chat") {
									const fromBotId = trigger.fromBotId?.trim() || undefined;
									const channel = trigger.channel?.trim() || undefined;
									const contains = trigger.contains
										?.map(s => s.trim())
										.filter(Boolean)
										.slice(0, 10);
									return {
										kind: "chat" as const,
										...(fromBotId ? { fromBotId } : {}),
										...(channel ? { channel } : {}),
										...(contains?.length ? { contains } : {}),
										...(trigger.where ? { where: trigger.where } : {}),
									};
								}
								if (trigger.kind !== "schedule") return trigger;
								const iw = trigger.schedule.idleWindow;
								const clean =
									iw?.start.trim() && iw.end.trim()
										? { start: iw.start.trim(), end: iw.end.trim() }
										: undefined;
								return { ...trigger, schedule: { ...trigger.schedule, idleWindow: clean } };
							});
							const preflightCmd = draft.preflight?.command.trim();
							const cleanedPreflight = preflightCmd
								? {
										command: preflightCmd,
										mode: draft.preflight?.mode ?? "gate",
										...(draft.preflight?.timeoutMs ? { timeoutMs: draft.preflight.timeoutMs } : {}),
									}
								: undefined;
							onSave({ ...draft, triggers: cleaned, preflight: cleanedPreflight });
						}}
					>
						{t("general.save")}
					</button>
				</div>
			</footer>
		</DialogFrame>
	);
}

/** Wall-clock "M月D日 HH:mm" (word-list formatted) of `epoch` viewed in
 *  `tz` — host-local when unset; unknown tz strings fall back the same way. */
function formatRunAt(epoch: number, tz: string | undefined): string {
	let month: number | undefined;
	let day: number | undefined;
	let hour: number | undefined;
	let minute: number | undefined;
	try {
		for (const p of new Intl.DateTimeFormat("en-US", {
			timeZone: tz,
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hourCycle: "h23",
		}).formatToParts(epoch)) {
			if (p.type === "month") month = Number(p.value);
			else if (p.type === "day") day = Number(p.value);
			else if (p.type === "hour") hour = Number(p.value);
			else if (p.type === "minute") minute = Number(p.value);
		}
	} catch {
		// invalid tz → fall through to host-local parts
	}
	if (month === undefined || day === undefined || hour === undefined || minute === undefined) {
		const d = new Date(epoch);
		month = d.getMonth() + 1;
		day = d.getDate();
		hour = d.getHours();
		minute = d.getMinutes();
	}
	return t("settings.scheduledNextRun", {
		month,
		day,
		time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
	});
}

/* ── Task-delete confirm with session disposition (delete / archive /
 *    keep) — the daemon removes sessions only on "delete". ───────── */
function DeleteConfirmDialog({
	open,
	task,
	botOwned,
	sessionCount,
	busy,
	onCancel,
	onConfirm,
}: {
	open: boolean;
	task: CronTask;
	/** A bot-owned routine runs in the bot's one conversation. Its sessions
	 *  belong to the bot, so there is no session disposition to choose. */
	botOwned: boolean;
	sessionCount: number;
	busy: boolean;
	onCancel(): void;
	onConfirm(cleanup: "none" | "archive" | "delete"): void;
}): ReactNode {
	const [cleanup, setCleanup] = useState<"none" | "archive" | "delete">("none");
	const effectiveCleanup = botOwned ? "none" : cleanup;
	return (
		<DialogFrame
			open={open}
			label={t("settings.scheduledDeleteTitle")}
			onClose={onCancel}
			className="gui-cron-delete-dialog"
		>
			<div className="gui-cron-delete">
				<p className="gui-cron-delete-desc">
					{t("settings.scheduledDeleteDesc", { name: task.name || t("settings.scheduledUntitled") })}
				</p>
				{!botOwned && sessionCount > 0 && (
					<p className="gui-cron-delete-sessions">
						{t("settings.scheduledDeleteSessions", { count: sessionCount })}
					</p>
				)}
				{!botOwned && (
					<div className="gui-cron-delete-opts">
						<label className="gui-cron-delete-opt">
							<input
								type="radio"
								name="cron-delete-cleanup"
								checked={cleanup === "none"}
								onChange={() => setCleanup("none")}
							/>
							<span>
								<strong>{t("settings.scheduledDeleteKeep")}</strong>
								<small>{t("settings.scheduledDeleteKeepDesc")}</small>
							</span>
						</label>
						<label className="gui-cron-delete-opt">
							<input
								type="radio"
								name="cron-delete-cleanup"
								checked={cleanup === "archive"}
								onChange={() => setCleanup("archive")}
							/>
							<span>
								<strong>{t("settings.scheduledDeleteArchive")}</strong>
								<small>{t("settings.scheduledDeleteArchiveDesc")}</small>
							</span>
						</label>
						<label className="gui-cron-delete-opt">
							<input
								type="radio"
								name="cron-delete-cleanup"
								checked={cleanup === "delete"}
								onChange={() => setCleanup("delete")}
							/>
							<span>
								<strong>{t("settings.scheduledDeleteDelete")}</strong>
								<small>{t("settings.scheduledDeleteDeleteDesc")}</small>
							</span>
						</label>
					</div>
				)}
				<div className="gui-cron-form-actions">
					<button type="button" className="gui-btn" onClick={onCancel}>
						{t("settings.cancel")}
					</button>
					<button
						type="button"
						className="gui-btn gui-scheduled-del"
						disabled={busy}
						onClick={() => onConfirm(effectiveCleanup)}
					>
						{t("settings.boardRemove")}
					</button>
				</div>
			</div>
		</DialogFrame>
	);
}
