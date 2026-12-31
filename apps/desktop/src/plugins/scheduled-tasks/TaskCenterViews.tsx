import { Segmented, t } from "@musepi/client-core";
import { orderedWeekdayKeys, weekStartIndex } from "@musepi/client-core/src/lib/appearance";
import { botFace } from "@musepi/client-core/src/lib/bot-face";
import { tintFromText } from "@musepi/client-core/src/lib/bot-tints";
import { AgentAvatar } from "@musepi/client-ui-composer/src/composer/AgentAvatar";
import { AVATAR_PRESETS } from "@musepi/client-ui-composer/src/composer/avatar-presets";
import { Checkbox, DialogFrame, Icon } from "@musepi/client-ui-primitives";
import { MenuPopup } from "@musepi/client-ui-primitives/client";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";

const BOT_FACE_IDS: readonly string[] = AVATAR_PRESETS.map(preset => preset.id);

export type TaskBotIdentity = { name: string; avatar?: string; color?: string };

const BOT_DIR_RE = /^bot-[0-9a-f-]{6,}$/i;

function extractBotIdFromCwd(cwd?: string): string | null {
	if (!cwd) return null;
	const leaf = boardProjectName(cwd);
	return leaf && BOT_DIR_RE.test(leaf) ? leaf : null;
}

function shortBotFallback(botId: string): string {
	const suffix = botId.startsWith("bot-") ? botId.slice(4, 10) : botId.slice(0, 6);
	return `Bot · ${suffix}`;
}

function TaskBotChip({
	botId,
	botIdentities,
	botNames,
	size = 14,
	className,
}: {
	botId: string;
	botIdentities?: Readonly<Record<string, TaskBotIdentity>>;
	botNames?: Readonly<Record<string, string>>;
	size?: number;
	className?: string;
}): ReactNode {
	const botInfo = botIdentities?.[botId];
	const label = botNames?.[botId] ?? botInfo?.name ?? shortBotFallback(botId);
	if (!botInfo) {
		return (
			<span className={className ? `gui-task-bot-chip ${className}` : "gui-task-bot-chip"}>
				<Icon name="robot-2" className="h-3 w-3 flex-shrink-0 opacity-75" />
				<span className="truncate">{label}</span>
			</span>
		);
	}
	const face = botFace({ id: botId, avatar: botInfo.avatar }, BOT_FACE_IDS);
	const tint = botInfo.color ?? tintFromText(botInfo.name);
	return (
		<span className={className ? `gui-task-bot-chip ${className}` : "gui-task-bot-chip"}>
			<AgentAvatar
				state="listening"
				size={size}
				preset={face.preset}
				seed={face.seed}
				style={face.style}
				tint={tint}
			/>
			<span className="truncate" style={{ color: tint }}>
				{label}
			</span>
		</span>
	);
}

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
		| { kind: "webhook"; contains?: string[]; regex?: string; where?: Record<string, string[]> }
	>;
	state: {
		lastStatus?: "idle" | "running" | "success" | "error" | "skipped";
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
										.join(" · ") || t("settings.scheduledTriggerByMail")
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

function taskTimeHint(task: TaskCenterTask): string | null {
	for (const trigger of task.triggers) {
		if (trigger.kind !== "schedule") continue;
		const s = trigger.schedule;
		if (s.times?.length) return s.times[0] ?? null;
		if (s.time) return s.time;
		if (s.kind === "cron" && s.cron) {
			const parts = s.cron.trim().split(/\s+/);
			if (parts.length === 5 && /^\d+$/.test(parts[0]!) && /^\d+$/.test(parts[1]!)) {
				return `${parts[1]!.padStart(2, "0")}:${parts[0]!.padStart(2, "0")}`;
			}
		}
	}
	return null;
}

function fmtRunClock(epoch: number): string {
	const d = new Date(epoch);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export interface TaskCalendarRun {
	id?: string;
	taskId: string;
	status?: string;
	startedAt?: number;
	sessionId?: string;
}

export interface TaskCalendarAgendaItem {
	id: string;
	title: string;
	date: string;
	time?: string;
	notes?: string;
	done: boolean;
	externalFeedId?: string;
	externalUid?: string;
}

export interface TaskCalendarExternalEvent {
	uid: string;
	feedId: string;
	title: string;
	date: string;
	startTime?: string;
	endTime?: string;
	allDay: boolean;
	location?: string;
	description?: string;
	readonly?: boolean;
}

export interface TaskCalendarFeed {
	id: string;
	kind?: "ics" | "caldav";
	name: string;
	url: string;
	username?: string;
	color?: string;
	enabled: boolean;
	lastSyncAt?: number;
	lastError?: string;
	events: TaskCalendarExternalEvent[];
}

interface ExternalEventWithFeed extends TaskCalendarExternalEvent {
	feedName: string;
	feedColor: string;
	writable: boolean;
}

/** Calendar month grid + live day inspector. Every date is interactive:
 *  cells preview personal agenda items, subscribed ICS / CalDAV events, and
 *  scheduled tasks, while the side inspector lets you quick-add/check off
 *  agenda items, push to CalDAV, promote one to a routine, manage calendars, or jump to runs. */
export function TaskCalendarView({
	tasks,
	runs,
	agendaItems = [],
	feeds = [],
	botNames,
	botIdentities,
	onSelectTask,
	onCreateForDate,
	onRunNow,
	onToggle,
	onOpenSession,
	onUpsertAgenda,
	onToggleAgenda,
	onDeleteAgenda,
	onPromoteAgendaToTask,
	onDelegateAgenda,
	onAddFeed,
	onDiscoverCaldav,
	onSyncFeeds,
	onDeleteFeed,
	onUpsertExternalEvent,
	onDeleteExternalEvent,
	onExportIcs,
}: {
	tasks: TaskCenterTask[];
	runs: TaskCalendarRun[];
	agendaItems?: TaskCalendarAgendaItem[];
	feeds?: TaskCalendarFeed[];
	botNames?: Readonly<Record<string, string>>;
	botIdentities?: Readonly<Record<string, TaskBotIdentity>>;
	onSelectTask?(id: string): void;
	onCreateForDate?(isoDate: string): void;
	onRunNow?(id: string): void;
	onToggle?(id: string): void;
	onOpenSession?(sessionId: string): void;
	onUpsertAgenda?(input: {
		id?: string;
		title: string;
		date: string;
		time?: string;
		notes?: string;
	}): void | Promise<void>;
	onToggleAgenda?(id: string, done?: boolean): void | Promise<void>;
	onDeleteAgenda?(id: string): void | Promise<void>;
	onPromoteAgendaToTask?(item: TaskCalendarAgendaItem): void;
	onDelegateAgenda?(item: TaskCalendarAgendaItem, botId?: string): void | Promise<void>;
	onAddFeed?(input: {
		kind?: "ics" | "caldav";
		name: string;
		url: string;
		color?: string;
		username?: string;
		password?: string;
	}): Promise<void>;
	onDiscoverCaldav?(input: {
		url: string;
		username: string;
		password: string;
	}): Promise<Array<{ name: string; url: string; color?: string }>>;
	onSyncFeeds?(id?: string): Promise<void>;
	onDeleteFeed?(id: string): Promise<void>;
	onUpsertExternalEvent?(input: {
		feedId: string;
		agendaId?: string;
		uid?: string;
		title: string;
		date: string;
		startTime?: string;
		endTime?: string;
		allDay?: boolean;
		location?: string;
		description?: string;
	}): Promise<void>;
	onDeleteExternalEvent?(feedId: string, uid: string): Promise<void>;
	onExportIcs?(): void | Promise<void>;
}): ReactNode {
	const today = new Date();
	const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
	const [selectedDay, setSelectedDay] = useState<number>(() => today.getDate());
	const [showTasks, setShowTasks] = useState(true);
	const [showAgenda, setShowAgenda] = useState(true);
	const [showFeeds, setShowFeeds] = useState(true);
	const [quickTitle, setQuickTitle] = useState("");
	const [quickTime, setQuickTime] = useState("");
	const [quickNotes, setQuickNotes] = useState("");
	const [showQuickNotes, setShowQuickNotes] = useState(false);
	const [editingAgendaId, setEditingAgendaId] = useState<string | null>(null);
	const [editTitle, setEditTitle] = useState("");
	const [editTime, setEditTime] = useState("");
	const [editNotes, setEditNotes] = useState("");
	const [delegateMenu, setDelegateMenu] = useState<{ item: TaskCalendarAgendaItem; anchor: HTMLElement } | null>(null);
	const [delegatingId, setDelegatingId] = useState<string | null>(null);
	const delegateBots = useMemo(
		() => Object.entries(botIdentities ?? {}).sort((a, b) => a[1].name.localeCompare(b[1].name)),
		[botIdentities],
	);
	const [feedsOpen, setFeedsOpen] = useState(false);
	const [feedKind, setFeedKind] = useState<"ics" | "caldav">("ics");
	const [caldavPreset, setCaldavPreset] = useState<"icloud" | "fastmail" | "nextcloud" | "custom">("icloud");
	const [feedName, setFeedName] = useState("");
	const [feedUrl, setFeedUrl] = useState("");
	const [feedUser, setFeedUser] = useState("");
	const [feedPass, setFeedPass] = useState("");
	const [feedBusy, setFeedBusy] = useState(false);
	const [feedError, setFeedError] = useState<string | null>(null);
	const [discovered, setDiscovered] = useState<Array<{ name: string; url: string; color?: string }>>([]);
	const [discovering, setDiscovering] = useState(false);
	const [pushingAgendaId, setPushingAgendaId] = useState<string | null>(null);
	const [confirmDeleteExtKey, setConfirmDeleteExtKey] = useState<string | null>(null);
	const writableFeed = useMemo(() => feeds.find(f => f.enabled && f.kind === "caldav"), [feeds]);
	const year = cursor.getFullYear();
	const month = cursor.getMonth();
	const startDow = (new Date(year, month, 1).getDay() - weekStartIndex() + 7) % 7;
	const daysInMonth = new Date(year, month + 1, 0).getDate();
	const isCurrentMonth = today.getFullYear() === year && today.getMonth() === month;
	const isToday = (d: number): boolean => isCurrentMonth && today.getDate() === d;
	const monthKey = `${year}-${month}`;
	const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}-`;
	const activeDay = Math.min(selectedDay, daysInMonth);
	const activeIso = `${monthPrefix}${String(activeDay).padStart(2, "0")}`;

	const jumpMonth = (nextYear: number, nextMonth: number): void => {
		const next = new Date(nextYear, nextMonth, 1);
		setCursor(next);
		if (next.getFullYear() === today.getFullYear() && next.getMonth() === today.getMonth()) {
			setSelectedDay(today.getDate());
		} else {
			setSelectedDay(1);
		}
	};

	const taskById = useMemo(() => new Map(tasks.map(task => [task.id, task])), [tasks]);

	// day → tasks scheduled that day
	const byDay = useMemo(() => {
		const map = new Map<number, TaskCenterTask[]>();
		for (const task of tasks) {
			for (const d of monthRunDays(task, year, month)) {
				const arr = map.get(d) ?? [];
				arr.push(task);
				map.set(d, arr);
			}
		}
		return map;
	}, [tasks, year, month]);

	// day → actual runs that happened on that date (newest first)
	const runsByDay = useMemo(() => {
		const map = new Map<number, TaskCalendarRun[]>();
		for (const run of runs) {
			if (!run.startedAt) continue;
			const d = new Date(run.startedAt);
			if (d.getFullYear() !== year || d.getMonth() !== month) continue;
			const day = d.getDate();
			const arr = map.get(day) ?? [];
			arr.push(run);
			map.set(day, arr);
		}
		for (const arr of map.values()) {
			arr.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
		}
		return map;
	}, [runs, year, month]);

	// day:taskId → latest run status that day
	const runStatusByDay = useMemo(() => {
		const map = new Map<string, string>();
		for (const [day, list] of runsByDay) {
			for (const run of list) {
				const key = `${day}:${run.taskId}`;
				if (!map.has(key)) map.set(key, run.status ?? "success");
			}
		}
		return map;
	}, [runsByDay]);

	// day → personal agenda items
	const agendaByDay = useMemo(() => {
		const map = new Map<number, TaskCalendarAgendaItem[]>();
		for (const item of agendaItems) {
			if (!item.date.startsWith(monthPrefix)) continue;
			const d = Number(item.date.slice(8, 10));
			if (!Number.isInteger(d) || d < 1 || d > daysInMonth) continue;
			const arr = map.get(d) ?? [];
			arr.push(item);
			map.set(d, arr);
		}
		return map;
	}, [agendaItems, monthPrefix, daysInMonth]);

	// day → subscribed external ICS / CalDAV calendar events
	const externalByDay = useMemo(() => {
		const map = new Map<number, ExternalEventWithFeed[]>();
		for (const feed of feeds) {
			if (!feed.enabled) continue;
			const feedColor = feed.color || "#3B82F6";
			for (const ev of feed.events ?? []) {
				if (!ev.date.startsWith(monthPrefix)) continue;
				const d = Number(ev.date.slice(8, 10));
				if (!Number.isInteger(d) || d < 1 || d > daysInMonth) continue;
				const arr = map.get(d) ?? [];
				arr.push({
					...ev,
					feedName: feed.name,
					feedColor,
					writable: feed.kind === "caldav" && ev.readonly !== true,
				});
				map.set(d, arr);
			}
		}
		for (const arr of map.values()) {
			arr.sort((a, b) => {
				if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
				return (a.startTime ?? "99:99").localeCompare(b.startTime ?? "99:99");
			});
		}
		return map;
	}, [feeds, monthPrefix, daysInMonth]);

	const submitQuickAgenda = (): void => {
		const title = quickTitle.trim();
		if (!title || !onUpsertAgenda) return;
		const time = /^\d{2}:\d{2}$/.test(quickTime.trim()) ? quickTime.trim() : undefined;
		const notes = quickNotes.trim() || undefined;
		void onUpsertAgenda({ title, date: activeIso, ...(time ? { time } : {}), ...(notes ? { notes } : {}) });
		setQuickTitle("");
		setQuickTime("");
		setQuickNotes("");
		setShowQuickNotes(false);
	};

	const startEditAgenda = (item: TaskCalendarAgendaItem): void => {
		setEditingAgendaId(item.id);
		setEditTitle(item.title);
		setEditTime(item.time ?? "");
		setEditNotes(item.notes ?? "");
	};

	const saveEditAgenda = (item: TaskCalendarAgendaItem): void => {
		const title = editTitle.trim();
		if (!title || !onUpsertAgenda) return;
		const time = /^\d{2}:\d{2}$/.test(editTime.trim()) ? editTime.trim() : undefined;
		const notes = editNotes.trim() || undefined;
		void onUpsertAgenda({
			id: item.id,
			title,
			date: item.date,
			...(time ? { time } : {}),
			...(notes ? { notes } : {}),
		});
		setEditingAgendaId(null);
	};

	const triggerDelegate = (item: TaskCalendarAgendaItem, botId?: string): void => {
		setDelegateMenu(null);
		if (!onDelegateAgenda) return;
		setDelegatingId(item.id);
		void Promise.resolve(onDelegateAgenda(item, botId)).finally(() =>
			setDelegatingId(prev => (prev === item.id ? null : prev)),
		);
	};

	const selectCaldavPreset = (preset: "icloud" | "fastmail" | "nextcloud" | "custom"): void => {
		setCaldavPreset(preset);
		setDiscovered([]);
		setFeedError(null);
		if (preset === "icloud") setFeedUrl("https://caldav.icloud.com");
		else if (preset === "fastmail") setFeedUrl("https://caldav.fastmail.com");
		else setFeedUrl("");
	};

	const switchFeedKind = (next: "ics" | "caldav"): void => {
		setFeedKind(next);
		setFeedError(null);
		setDiscovered([]);
		if (next === "caldav" && !feedUrl.trim()) {
			setCaldavPreset("icloud");
			setFeedUrl("https://caldav.icloud.com");
		} else if (
			next === "ics" &&
			(feedUrl === "https://caldav.icloud.com" || feedUrl === "https://caldav.fastmail.com")
		) {
			setFeedUrl("");
		}
	};

	const submitDiscoverCaldav = async (): Promise<void> => {
		if (!onDiscoverCaldav || !feedUrl.trim() || !feedUser.trim() || !feedPass || discovering) return;
		setDiscovering(true);
		setFeedError(null);
		setDiscovered([]);
		try {
			const list = await onDiscoverCaldav({
				url: feedUrl.trim(),
				username: feedUser.trim(),
				password: feedPass,
			});
			if (list.length === 0) {
				setFeedError(t("settings.taskCalFeedDiscoverEmpty"));
			} else {
				setDiscovered(list);
			}
		} catch (err) {
			setFeedError(err instanceof Error ? err.message : String(err));
		} finally {
			setDiscovering(false);
		}
	};

	const connectDiscoveredCaldav = async (cal: { name: string; url: string; color?: string }): Promise<void> => {
		if (!onAddFeed || feedBusy) return;
		setFeedBusy(true);
		setFeedError(null);
		try {
			await onAddFeed({
				kind: "caldav",
				name: cal.name,
				url: cal.url,
				...(cal.color ? { color: cal.color } : {}),
				username: feedUser.trim(),
				password: feedPass,
			});
		} catch (err) {
			setFeedError(err instanceof Error ? err.message : String(err));
		} finally {
			setFeedBusy(false);
		}
	};

	const submitAddFeed = async (): Promise<void> => {
		if (!onAddFeed || !feedUrl.trim() || feedBusy) return;
		setFeedBusy(true);
		setFeedError(null);
		try {
			await onAddFeed({
				kind: feedKind,
				name: feedName.trim(),
				url: feedUrl.trim(),
				...(feedKind === "caldav" && feedUser.trim() ? { username: feedUser.trim() } : {}),
				...(feedKind === "caldav" && feedPass ? { password: feedPass } : {}),
			});
			setFeedName("");
			setFeedUrl("");
			setFeedUser("");
			setFeedPass("");
			setDiscovered([]);
		} catch (err) {
			setFeedError(err instanceof Error ? err.message : String(err));
		} finally {
			setFeedBusy(false);
		}
	};

	const cells: ReactNode[] = [];
	for (let i = 0; i < startDow; i++) {
		cells.push(<div key={`pad-${i}`} className="gui-taskcal-cell gui-taskcal-cell--pad" aria-hidden="true" />);
	}
	for (let d = 1; d <= daysInMonth; d++) {
		const dayTasks = showTasks ? (byDay.get(d) ?? []) : [];
		const dayAgenda = showAgenda ? (agendaByDay.get(d) ?? []) : [];
		const dayExternal = showFeeds ? (externalByDay.get(d) ?? []) : [];
		const dayRuns = runsByDay.get(d) ?? [];
		const selected = activeDay === d;
		const previewChips: ReactNode[] = [];
		const MAX_CHIPS = 3;
		for (const item of dayAgenda) {
			if (previewChips.length >= MAX_CHIPS) break;
			previewChips.push(
				<span
					key={`ag-${item.id}`}
					className={`gui-taskcal-chip gui-taskcal-chip--agenda${item.done ? " gui-taskcal-chip--done" : ""}`}
				>
					<span className="gui-taskcal-chip-check" aria-hidden="true" />
					{item.time && <span className="gui-taskcal-chip-time">{item.time}</span>}
					<span className="gui-taskcal-chip-name">{item.title}</span>
				</span>,
			);
		}
		for (const ev of dayExternal) {
			if (previewChips.length >= MAX_CHIPS) break;
			previewChips.push(
				<span
					key={`ext-${ev.feedId}-${ev.uid}`}
					className="gui-taskcal-chip gui-taskcal-chip--external"
					style={{ borderLeftColor: ev.feedColor }}
				>
					{ev.startTime && <span className="gui-taskcal-chip-time">{ev.startTime}</span>}
					<span className="gui-taskcal-chip-name">{ev.title}</span>
				</span>,
			);
		}
		for (const task of dayTasks) {
			if (previewChips.length >= MAX_CHIPS) break;
			const runStatus = runStatusByDay.get(`${d}:${task.id}`);
			const tone = !task.enabled
				? "paused"
				: runStatus === "error" || runStatus === "failed"
					? "fail"
					: runStatus
						? "ok"
						: "scheduled";
			const clock = taskTimeHint(task);
			previewChips.push(
				<span key={`task-${task.id}`} className={`gui-taskcal-chip gui-taskcal-chip--${tone}`}>
					<span className="gui-taskcal-chip-dot" aria-hidden="true" />
					{clock && <span className="gui-taskcal-chip-time">{clock}</span>}
					<span className="gui-taskcal-chip-name">{task.name || t("settings.scheduledUntitled")}</span>
				</span>,
			);
		}
		const totalCount = dayTasks.length + dayAgenda.length + dayExternal.length;
		const overflow = totalCount - previewChips.length;
		cells.push(
			<button
				type="button"
				key={d}
				className={`gui-taskcal-cell${isToday(d) ? " gui-taskcal-cell--today" : ""}${selected ? " gui-taskcal-cell--selected" : ""}${totalCount === 0 && dayRuns.length === 0 ? " gui-taskcal-cell--empty" : ""}`}
				aria-pressed={selected}
				onClick={() => setSelectedDay(d)}
			>
				<span className="gui-taskcal-cell-top">
					<span className="gui-taskcal-day">{d}</span>
					{dayRuns.length > 0 && (
						<span
							className={`gui-taskcal-run-dot${dayRuns.some(r => r.status === "error" || r.status === "failed") ? " gui-taskcal-run-dot--fail" : " gui-taskcal-run-dot--ok"}`}
							aria-hidden="true"
						/>
					)}
				</span>
				{previewChips.length > 0 && (
					<span className="gui-taskcal-chips">
						{previewChips}
						{overflow > 0 && <span className="gui-taskcal-more">+{overflow}</span>}
					</span>
				)}
			</button>,
		);
	}

	const selectedTasks = showTasks ? (byDay.get(activeDay) ?? []) : [];
	const selectedAgenda = showAgenda ? (agendaByDay.get(activeDay) ?? []) : [];
	const selectedExternal = showFeeds ? (externalByDay.get(activeDay) ?? []) : [];
	const selectedRuns = runsByDay.get(activeDay) ?? [];
	const hasSelectedContent =
		selectedAgenda.length > 0 || selectedExternal.length > 0 || selectedTasks.length > 0 || selectedRuns.length > 0;

	return (
		<div className="gui-taskcal" data-month={monthKey}>
			<div className="gui-taskcal-head">
				<div className="gui-taskcal-head-nav">
					<button
						type="button"
						className="gui-taskcal-nav"
						onClick={() => jumpMonth(year, month - 1)}
						aria-label={t("settings.previousMonth")}
					>
						<Icon name="arrow-left-s" className="h-4 w-4" />
					</button>
					<span className="gui-taskcal-title">{t("settings.taskCalendarMonth", { year, month: month + 1 })}</span>
					<button
						type="button"
						className="gui-taskcal-nav"
						onClick={() => jumpMonth(year, month + 1)}
						aria-label={t("settings.nextMonth")}
					>
						<Icon name="arrow-right-s" className="h-4 w-4" />
					</button>
					{!isCurrentMonth && (
						<button
							type="button"
							className="gui-taskcal-today-btn"
							onClick={() => jumpMonth(today.getFullYear(), today.getMonth())}
						>
							{t("settings.today")}
						</button>
					)}
				</div>
				<div className="gui-taskcal-head-tools">
					<div className="gui-taskcal-layers" role="group">
						<button
							type="button"
							className={`gui-taskcal-layer-pill${showAgenda ? " is-active" : ""}`}
							aria-pressed={showAgenda}
							onClick={() => setShowAgenda(v => !v)}
						>
							<span className="gui-taskcal-legend-dot gui-taskcal-legend-dot--agenda" />
							<span>{t("settings.taskCalLayerAgenda")}</span>
						</button>
						<button
							type="button"
							className={`gui-taskcal-layer-pill${showFeeds ? " is-active" : ""}`}
							aria-pressed={showFeeds}
							onClick={() => setShowFeeds(v => !v)}
						>
							<span className="gui-taskcal-legend-dot gui-taskcal-legend-dot--feed" />
							<span>{t("settings.taskCalLayerFeeds")}</span>
						</button>
						<button
							type="button"
							className={`gui-taskcal-layer-pill${showTasks ? " is-active" : ""}`}
							aria-pressed={showTasks}
							onClick={() => setShowTasks(v => !v)}
						>
							<span className="gui-taskcal-legend-dot gui-taskcal-legend-dot--scheduled" />
							<span>{t("settings.taskCalLayerTasks")}</span>
						</button>
					</div>
					{onAddFeed && (
						<button type="button" className="gui-taskcal-today-btn" onClick={() => setFeedsOpen(true)}>
							{t("settings.taskCalSubscribeBtn")}
							{feeds.length > 0 ? ` (${feeds.length})` : ""}
						</button>
					)}
					{onExportIcs && (
						<button type="button" className="gui-taskcal-today-btn" onClick={() => void onExportIcs()}>
							{t("settings.taskCalExportIcs")}
						</button>
					)}
				</div>
			</div>
			<div className="gui-taskcal-layout">
				<div className="gui-taskcal-grid">
					{orderedWeekdayKeys().map(k => (
						<div key={k} className="gui-taskcal-weekday">
							{t(k as never)}
						</div>
					))}
					{cells}
				</div>
				<aside className="gui-taskcal-side" aria-label={activeIso}>
					<div className="gui-taskcal-side-head">
						<div className="gui-taskcal-side-date">
							<strong>{activeIso}</strong>
							{isToday(activeDay) && <span className="gui-taskcal-side-today">{t("settings.today")}</span>}
						</div>
						{onCreateForDate && (
							<button
								type="button"
								className="gui-btn gui-taskcal-side-new"
								onClick={() => onCreateForDate(activeIso)}
							>
								<Icon name="add" className="h-3.5 w-3.5" />
								<span>{t("settings.scheduledNew")}</span>
							</button>
						)}
					</div>
					<div className="gui-taskcal-side-scroll">
						{onUpsertAgenda && (
							<div className="gui-taskcal-quickadd-wrap">
								<div className="gui-taskcal-quickadd">
									<input
										type="text"
										className="gui-taskcal-quickadd-input"
										value={quickTitle}
										onChange={e => setQuickTitle(e.target.value)}
										onKeyDown={e => {
											if (e.key === "Enter" && !e.nativeEvent.isComposing) {
												e.preventDefault();
												submitQuickAgenda();
											}
										}}
										placeholder={t("settings.taskCalQuickAddPlaceholder")}
									/>
									<input
										type="time"
										className="gui-taskcal-quickadd-time"
										value={quickTime}
										onChange={e => setQuickTime(e.target.value)}
										aria-label={t("settings.taskCalQuickAddTime")}
									/>
									<button
										type="button"
										className={`gui-taskcal-icon-btn${showQuickNotes ? " gui-taskcal-icon-btn--synced" : ""}`}
										title={t("settings.taskCalNotesToggle")}
										aria-label={t("settings.taskCalNotesToggle")}
										aria-pressed={showQuickNotes}
										onClick={() => setShowQuickNotes(v => !v)}
									>
										<Icon name="sticky-note" className="h-3.5 w-3.5" />
									</button>
									<button
										type="button"
										className="gui-taskcal-icon-btn"
										disabled={!quickTitle.trim()}
										title={t("settings.taskCalQuickAddBtn")}
										aria-label={t("settings.taskCalQuickAddBtn")}
										onClick={submitQuickAgenda}
									>
										<Icon name="add" className="h-3.5 w-3.5" />
									</button>
								</div>
								{showQuickNotes && (
									<textarea
										className="gui-taskcal-quickadd-notes"
										rows={2}
										value={quickNotes}
										onChange={e => setQuickNotes(e.target.value)}
										placeholder={t("settings.taskCalQuickAddNotesPlaceholder")}
									/>
								)}
							</div>
						)}
						{!hasSelectedContent ? (
							<div className="gui-taskcal-side-empty">
								<p className="gui-taskcal-empty">{t("settings.taskCalDayEmptyHint")}</p>
								{onCreateForDate && (
									<button
										type="button"
										className="gui-btn gui-taskcal-side-cta"
										onClick={() => onCreateForDate(activeIso)}
									>
										<Icon name="add" className="h-3.5 w-3.5" />
										<span>{t("settings.scheduledNew")}</span>
									</button>
								)}
							</div>
						) : (
							<>
								{selectedAgenda.length > 0 && (
									<div className="gui-taskcal-side-group">
										<div className="gui-taskcal-side-label">
											<span>{t("settings.taskCalAgendaSection")}</span>
											<span className="gui-taskcal-side-count">{selectedAgenda.length}</span>
										</div>
										<div className="gui-taskcal-day-detail">
											{selectedAgenda.map(item => {
												const synced = Boolean(
													item.externalUid && writableFeed && item.externalFeedId === writableFeed.id,
												);
												const pushing = pushingAgendaId === item.id;
												const editing = editingAgendaId === item.id;
												const delegating = delegatingId === item.id;
												if (editing) {
													return (
														<div
															key={item.id}
															className="gui-agent-card gui-taskcal-day-card gui-taskcal-agenda-edit"
														>
															<div className="gui-taskcal-quickadd">
																<input
																	type="text"
																	className="gui-taskcal-quickadd-input"
																	value={editTitle}
																	onChange={e => setEditTitle(e.target.value)}
																	onKeyDown={e => {
																		if (e.key === "Enter" && !e.nativeEvent.isComposing) {
																			e.preventDefault();
																			saveEditAgenda(item);
																		} else if (e.key === "Escape") {
																			setEditingAgendaId(null);
																		}
																	}}
																	autoFocus
																/>
																<input
																	type="time"
																	className="gui-taskcal-quickadd-time"
																	value={editTime}
																	onChange={e => setEditTime(e.target.value)}
																	aria-label={t("settings.taskCalQuickAddTime")}
																/>
															</div>
															<textarea
																className="gui-taskcal-quickadd-notes"
																rows={2}
																value={editNotes}
																onChange={e => setEditNotes(e.target.value)}
																placeholder={t("settings.taskCalQuickAddNotesPlaceholder")}
															/>
															<div className="gui-taskcal-agenda-edit-actions">
																<button
																	type="button"
																	className="gui-btn"
																	onClick={() => setEditingAgendaId(null)}
																>
																	{t("settings.cancel")}
																</button>
																<button
																	type="button"
																	className="gui-btn gui-btn--primary"
																	disabled={!editTitle.trim()}
																	onClick={() => saveEditAgenda(item)}
																>
																	{t("settings.taskCalSaveAgenda")}
																</button>
															</div>
														</div>
													);
												}
												return (
													<div
														key={item.id}
														className={`gui-agent-card gui-agent-card--interactive gui-taskcal-day-card gui-taskcal-agenda-card${item.done ? " is-done" : ""}`}
													>
														<Checkbox
															checked={item.done}
															onChange={next => void onToggleAgenda?.(item.id, next)}
															aria-label={item.title}
														/>
														<button
															type="button"
															className="gui-taskcal-agenda-body gui-taskcal-agenda-edit-trigger"
															onClick={() => {
																if (onUpsertAgenda) startEditAgenda(item);
															}}
															title={onUpsertAgenda ? t("settings.taskCalEditAgenda") : undefined}
														>
															<span className="gui-taskcal-agenda-title">{item.title}</span>
															{(item.time || item.notes) && (
																<span className="gui-taskcal-agenda-meta">
																	{[item.time, item.notes].filter(Boolean).join(" · ")}
																</span>
															)}
														</button>
														<div className="gui-taskcal-day-actions">
															{onDelegateAgenda && (
																<button
																	type="button"
																	className="gui-taskcal-icon-btn"
																	disabled={delegating}
																	title={t("settings.taskCalDelegate")}
																	aria-label={t("settings.taskCalDelegate")}
																	onClick={e => {
																		const anchor = e.currentTarget;
																		setDelegateMenu(prev =>
																			prev?.item.id === item.id ? null : { item, anchor },
																		);
																	}}
																>
																	<Icon name="sparkling" className="h-3.5 w-3.5" />
																</button>
															)}
															{writableFeed && onUpsertExternalEvent && (
																<button
																	type="button"
																	className={`gui-taskcal-icon-btn${synced ? " gui-taskcal-icon-btn--synced" : ""}`}
																	disabled={pushing}
																	title={`${synced ? t("settings.taskCalPushedToCaldav") : t("settings.taskCalPushToCaldav")} (${writableFeed.name})`}
																	aria-label={`${synced ? t("settings.taskCalPushedToCaldav") : t("settings.taskCalPushToCaldav")} (${writableFeed.name})`}
																	onClick={() => {
																		setPushingAgendaId(item.id);
																		void onUpsertExternalEvent({
																			feedId: writableFeed.id,
																			agendaId: item.id,
																			...(synced && item.externalUid
																				? { uid: item.externalUid }
																				: {}),
																			title: item.title,
																			date: item.date,
																			...(item.time
																				? { startTime: item.time, allDay: false }
																				: { allDay: true }),
																			...(item.notes ? { description: item.notes } : {}),
																		}).finally(() =>
																			setPushingAgendaId(prev => (prev === item.id ? null : prev)),
																		);
																	}}
																>
																	<Icon
																		name={synced ? "check" : "calendar-schedule"}
																		className="h-3.5 w-3.5"
																	/>
																</button>
															)}
															{onPromoteAgendaToTask && (
																<button
																	type="button"
																	className="gui-taskcal-icon-btn"
																	title={t("settings.taskCalPromoteTask")}
																	aria-label={t("settings.taskCalPromoteTask")}
																	onClick={() => onPromoteAgendaToTask(item)}
																>
																	<Icon name="timer" className="h-3.5 w-3.5" />
																</button>
															)}
															{onDeleteAgenda && (
																<button
																	type="button"
																	className="gui-taskcal-icon-btn"
																	title={t("settings.taskCalDeleteAgenda")}
																	aria-label={t("settings.taskCalDeleteAgenda")}
																	onClick={() => void onDeleteAgenda(item.id)}
																>
																	<Icon name="delete-bin" className="h-3.5 w-3.5" />
																</button>
															)}
														</div>
													</div>
												);
											})}
										</div>
									</div>
								)}
								{selectedExternal.length > 0 && (
									<div className="gui-taskcal-side-group">
										<div className="gui-taskcal-side-label">
											<span>{t("settings.taskCalExternalSection")}</span>
											<span className="gui-taskcal-side-count">{selectedExternal.length}</span>
										</div>
										<div className="gui-taskcal-day-detail">
											{selectedExternal.map(ev => {
												const extKey = `${ev.feedId}-${ev.uid}`;
												const confirming = confirmDeleteExtKey === extKey;
												return (
													<div
														key={extKey}
														className="gui-taskcal-ext-row"
														style={{ borderLeftColor: ev.feedColor }}
													>
														<div className="gui-taskcal-ext-body">
															<div className="gui-taskcal-ext-title">{ev.title}</div>
															<div className="gui-taskcal-ext-meta">
																{[
																	ev.allDay
																		? t("settings.taskCalAllDay")
																		: ev.startTime
																			? `${ev.startTime}${ev.endTime ? `–${ev.endTime}` : ""}`
																			: null,
																	ev.feedName,
																	ev.location,
																]
																	.filter(Boolean)
																	.join(" · ")}
															</div>
														</div>
														{ev.writable &&
															onDeleteExternalEvent &&
															(confirming ? (
																<button
																	type="button"
																	className="gui-taskcal-confirm-del"
																	onBlur={() => setConfirmDeleteExtKey(null)}
																	onClick={() => {
																		setConfirmDeleteExtKey(null);
																		void onDeleteExternalEvent(ev.feedId, ev.uid);
																	}}
																>
																	{t("settings.taskCalConfirmDeleteEvent")}
																</button>
															) : (
																<button
																	type="button"
																	className="gui-taskcal-icon-btn"
																	title={t("settings.taskCalDeleteEvent")}
																	aria-label={t("settings.taskCalDeleteEvent")}
																	onClick={() => setConfirmDeleteExtKey(extKey)}
																>
																	<Icon name="delete-bin" className="h-3.5 w-3.5" />
																</button>
															))}
													</div>
												);
											})}
										</div>
									</div>
								)}
								{selectedTasks.length > 0 && (
									<div className="gui-taskcal-side-group">
										<div className="gui-taskcal-side-label">
											<span>{t("settings.taskList")}</span>
											<span className="gui-taskcal-side-count">{selectedTasks.length}</span>
										</div>
										<div className="gui-taskcal-day-detail">
											{selectedTasks.map(task => {
												const runStatus = runStatusByDay.get(`${activeDay}:${task.id}`);
												const dotTone = !task.enabled
													? "paused"
													: runStatus === "error" || runStatus === "failed"
														? "fail"
														: runStatus
															? "ok"
															: "scheduled";
												return (
													<div
														key={task.id}
														className="gui-agent-card gui-agent-card--interactive gui-taskcal-day-card"
													>
														<button
															type="button"
															className="gui-taskcal-day-task"
															onClick={() => onSelectTask?.(task.id)}
														>
															<span className="gui-taskcal-day-task-row">
																<span
																	className={`gui-taskcal-legend-dot gui-taskcal-legend-dot--${dotTone}`}
																	aria-hidden="true"
																/>
																<strong>{task.name || t("settings.scheduledUntitled")}</strong>
															</span>
															<span className="gui-taskcal-day-task-meta">
																{(() => {
																	const destBotId = task.create?.botId ?? task.botId;
																	return destBotId ? (
																		<TaskBotChip
																			botId={destBotId}
																			botIdentities={botIdentities}
																			botNames={botNames}
																			size={13}
																			className="gui-task-bot-chip--inline"
																		/>
																	) : null;
																})()}
																{taskTriggersLabel(task)}
															</span>
														</button>
														{(onRunNow || onToggle) && (
															<div className="gui-taskcal-day-actions">
																{onRunNow && (
																	<button
																		type="button"
																		className="gui-taskcal-icon-btn"
																		title={t("settings.scheduledRunNow")}
																		aria-label={t("settings.scheduledRunNow")}
																		onClick={() => onRunNow(task.id)}
																	>
																		<Icon name="play" className="h-3.5 w-3.5" />
																	</button>
																)}
																{onToggle && (
																	<button
																		type="button"
																		className="gui-taskcal-icon-btn"
																		title={
																			task.enabled
																				? t("settings.scheduledFilterPaused")
																				: t("settings.scheduledEnabled")
																		}
																		aria-label={
																			task.enabled
																				? t("settings.scheduledFilterPaused")
																				: t("settings.scheduledEnabled")
																		}
																		onClick={() => onToggle(task.id)}
																	>
																		<Icon
																			name={task.enabled ? "pause" : "play"}
																			className="h-3.5 w-3.5"
																		/>
																	</button>
																)}
															</div>
														)}
													</div>
												);
											})}
										</div>
									</div>
								)}
								{selectedRuns.length > 0 && (
									<div className="gui-taskcal-side-group">
										<div className="gui-taskcal-side-label">
											<span>{t("settings.taskCenterHistory")}</span>
											<span className="gui-taskcal-side-count">{selectedRuns.length}</span>
										</div>
										<div className="gui-taskcal-runs">
											{selectedRuns.map((run, idx) => {
												const owner = taskById.get(run.taskId);
												const isErr = run.status === "error" || run.status === "failed";
												return (
													<div key={run.id ?? `${run.taskId}-${idx}`} className="gui-taskcal-run-row">
														<span
															className={`gui-taskcal-legend-dot ${isErr ? "gui-taskcal-legend-dot--fail" : "gui-taskcal-legend-dot--ok"}`}
															aria-hidden="true"
														/>
														<span className="gui-taskcal-run-name">
															{owner?.name || t("settings.scheduledUntitled")}
														</span>
														{run.startedAt && (
															<span className="gui-taskcal-run-time">{fmtRunClock(run.startedAt)}</span>
														)}
														{onOpenSession && run.sessionId && (
															<button
																type="button"
																className="gui-taskcal-icon-btn"
																title={t("settings.scheduledOpenSession")}
																aria-label={t("settings.scheduledOpenSession")}
																onClick={() => onOpenSession(run.sessionId!)}
															>
																<Icon name="external-link" className="h-3.5 w-3.5" />
															</button>
														)}
													</div>
												);
											})}
										</div>
									</div>
								)}
							</>
						)}
					</div>
				</aside>
			</div>
			<DialogFrame
				open={feedsOpen}
				onClose={() => setFeedsOpen(false)}
				label={t("settings.taskCalFeedDialogTitle")}
				className="gui-taskcal-feed-frame"
			>
				<div className="gui-taskcal-feed-dialog">
					<div className="gui-taskcal-feed-head">
						<h3 className="gui-taskcal-feed-title">{t("settings.taskCalFeedDialogTitle")}</h3>
						<p className="gui-taskcal-feed-desc">{t("settings.taskCalFeedDialogDesc")}</p>
					</div>
					<div className="gui-taskcal-feed-form">
						<Segmented
							value={feedKind}
							onChange={next => switchFeedKind(next as "ics" | "caldav")}
							options={[
								{ value: "ics", label: t("settings.taskCalFeedModeIcs") },
								{ value: "caldav", label: t("settings.taskCalFeedModeCaldav") },
							]}
						/>
						{feedKind === "caldav" && (
							<>
								<p className="gui-taskcal-feed-desc">{t("settings.taskCalFeedCaldavHint")}</p>
								<div className="gui-taskcal-preset-row" role="group">
									{(
										[
											{ id: "icloud", label: t("settings.taskCalFeedPresetIcloud") },
											{ id: "fastmail", label: t("settings.taskCalFeedPresetFastmail") },
											{ id: "nextcloud", label: t("settings.taskCalFeedPresetNextcloud") },
											{ id: "custom", label: t("settings.taskCalFeedPresetCustom") },
										] as const
									).map(p => (
										<button
											key={p.id}
											type="button"
											className={`gui-taskcal-preset-pill${caldavPreset === p.id ? " is-active" : ""}`}
											onClick={() => selectCaldavPreset(p.id)}
										>
											{p.label}
										</button>
									))}
								</div>
							</>
						)}
						{feedKind === "ics" && (
							<label className="gui-taskcal-feed-field">
								<span>{t("settings.taskCalFeedNameLabel")}</span>
								<input
									type="text"
									className="gui-input"
									value={feedName}
									onChange={e => setFeedName(e.target.value)}
									placeholder={t("settings.taskCalFeedNamePlaceholder")}
								/>
							</label>
						)}
						<label className="gui-taskcal-feed-field">
							<span>
								{feedKind === "caldav"
									? t("settings.taskCalFeedCaldavUrlLabel")
									: t("settings.taskCalFeedUrlLabel")}
							</span>
							<input
								type="url"
								className="gui-input"
								value={feedUrl}
								onChange={e => setFeedUrl(e.target.value)}
								placeholder={
									feedKind === "caldav"
										? t("settings.taskCalFeedCaldavUrlPlaceholder")
										: t("settings.taskCalFeedUrlPlaceholder")
								}
							/>
						</label>
						{feedKind === "caldav" && (
							<div className="gui-taskcal-feed-auth">
								<label className="gui-taskcal-feed-field">
									<span>{t("settings.taskCalFeedUserLabel")}</span>
									<input
										type="text"
										className="gui-input"
										autoComplete="username"
										value={feedUser}
										onChange={e => setFeedUser(e.target.value)}
									/>
								</label>
								<label className="gui-taskcal-feed-field">
									<span>{t("settings.taskCalFeedPassLabel")}</span>
									<input
										type="password"
										className="gui-input"
										autoComplete="current-password"
										value={feedPass}
										onChange={e => setFeedPass(e.target.value)}
									/>
								</label>
							</div>
						)}
						{feedError && <div className="gui-taskcal-feed-err">{feedError}</div>}
						{feedKind === "caldav" && onDiscoverCaldav ? (
							<button
								type="button"
								className="gui-btn gui-btn--primary"
								disabled={discovering || feedBusy || !feedUrl.trim() || !feedUser.trim() || !feedPass}
								onClick={() => void submitDiscoverCaldav()}
							>
								{discovering ? t("settings.taskCalFeedDiscovering") : t("settings.taskCalFeedDiscoverBtn")}
							</button>
						) : (
							<button
								type="button"
								className="gui-btn gui-btn--primary"
								disabled={feedBusy || !feedUrl.trim()}
								onClick={() => void submitAddFeed()}
							>
								{t("settings.taskCalFeedAddBtn")}
							</button>
						)}
						{feedKind === "caldav" && discovered.length > 0 && (
							<div className="gui-taskcal-discovered">
								<span className="gui-taskcal-discovered-label">{t("settings.taskCalFeedDiscoverPick")}</span>
								{discovered.map(cal => {
									const already = feeds.some(f => f.url === cal.url);
									return (
										<div key={cal.url} className="gui-agent-card gui-taskcal-discovered-row">
											<span
												className="gui-taskcal-feed-swatch"
												style={{ background: cal.color || "#3B82F6" }}
												aria-hidden="true"
											/>
											<span className="gui-taskcal-discovered-name">{cal.name}</span>
											<button
												type="button"
												className={already ? "gui-btn" : "gui-btn gui-btn--primary"}
												disabled={already || feedBusy}
												onClick={() => void connectDiscoveredCaldav(cal)}
											>
												{already ? t("settings.taskCalFeedConnected") : t("settings.taskCalFeedConnectBtn")}
											</button>
										</div>
									);
								})}
							</div>
						)}
					</div>
					<div className="gui-taskcal-feed-list">
						{feeds.length === 0 ? (
							<p className="gui-taskcal-empty">{t("settings.taskCalFeedEmpty")}</p>
						) : (
							feeds.map(feed => (
								<div key={feed.id} className="gui-agent-card gui-taskcal-feed-row">
									<span
										className="gui-taskcal-feed-swatch"
										style={{ background: feed.color || "#3B82F6" }}
										aria-hidden="true"
									/>
									<div className="gui-taskcal-feed-info">
										<div className="gui-taskcal-feed-name-row">
											<strong>{feed.name}</strong>
											{feed.kind === "caldav" && (
												<span className="gui-taskcal-feed-badge">
													{t("settings.taskCalFeedBidirectional")}
												</span>
											)}
										</div>
										<span className="gui-taskcal-feed-meta">
											{t("settings.taskCalFeedEventsCount", { count: feed.events?.length ?? 0 })}
											{feed.lastError ? ` · ${feed.lastError}` : ""}
										</span>
									</div>
									<div className="gui-taskcal-day-actions">
										{onSyncFeeds && (
											<button
												type="button"
												className="gui-taskcal-icon-btn"
												disabled={feedBusy}
												title={t("settings.taskCalFeedSyncAll")}
												aria-label={t("settings.taskCalFeedSyncAll")}
												onClick={() => {
													setFeedBusy(true);
													void onSyncFeeds(feed.id).finally(() => setFeedBusy(false));
												}}
											>
												<Icon name="refresh" className="h-3.5 w-3.5" />
											</button>
										)}
										{onDeleteFeed && (
											<button
												type="button"
												className="gui-taskcal-icon-btn"
												disabled={feedBusy}
												title={t("settings.delete")}
												aria-label={t("settings.delete")}
												onClick={() => void onDeleteFeed(feed.id)}
											>
												<Icon name="delete-bin" className="h-3.5 w-3.5" />
											</button>
										)}
									</div>
								</div>
							))
						)}
					</div>
					<div className="gui-taskcal-feed-footer">
						{onSyncFeeds && feeds.length > 0 && (
							<button
								type="button"
								className="gui-btn"
								disabled={feedBusy}
								onClick={() => {
									setFeedBusy(true);
									void onSyncFeeds().finally(() => setFeedBusy(false));
								}}
							>
								{t("settings.taskCalFeedSyncAll")}
							</button>
						)}
						<button type="button" className="gui-btn" onClick={() => setFeedsOpen(false)}>
							{t("settings.taskCalClose")}
						</button>
					</div>
				</div>
			</DialogFrame>
			<MenuPopup
				open={delegateMenu !== null}
				portal
				anchor={delegateMenu?.anchor ?? null}
				align="right"
				className="gui-taskcal-delegate-menu"
				onOpenChange={next => {
					if (!next) setDelegateMenu(null);
				}}
			>
				{delegateMenu && (
					<div className="gui-taskcal-delegate-list">
						<button
							type="button"
							className="gui-taskcal-delegate-item"
							onClick={() => triggerDelegate(delegateMenu.item)}
						>
							<Icon name="sparkling" className="h-3.5 w-3.5 flex-shrink-0" />
							<span className="truncate">{t("settings.taskCalDelegateDefault")}</span>
						</button>
						{delegateBots.map(([botId, bot]) => {
							const face = botFace({ id: botId, avatar: bot.avatar }, BOT_FACE_IDS);
							const tint = bot.color ?? tintFromText(bot.name);
							return (
								<button
									key={botId}
									type="button"
									className="gui-taskcal-delegate-item"
									onClick={() => triggerDelegate(delegateMenu.item, botId)}
								>
									<AgentAvatar
										state="listening"
										size={16}
										preset={face.preset}
										seed={face.seed}
										style={face.style}
										tint={tint}
									/>
									<span className="truncate" style={{ color: tint }}>
										{botNames?.[botId] ?? bot.name}
									</span>
								</button>
							);
						})}
					</div>
				)}
			</MenuPopup>
		</div>
	);
}

/** Status board (看板): 待运行 / 已暂停 / 最近失败 columns. */
export interface BoardSessionItem {
	id: string;
	label: string;
	cwd?: string;
	botId?: string;
	updatedAt?: string;
	working: boolean;
	needsYou: boolean;
	pendingApprovals?: number;
	pendingQuestions?: number;
	failed: boolean;
	paused: boolean;
}

function boardSessionBotId(session: BoardSessionItem): string | null {
	return session.botId || extractBotIdFromCwd(session.cwd);
}

function boardSessionGroupKey(session: BoardSessionItem): string | null {
	const botId = boardSessionBotId(session);
	if (botId) return `bot:${botId}`;
	const proj = boardProjectName(session.cwd);
	return proj ? `proj:${proj}` : null;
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
	botNames,
	botIdentities,
	onSelectTask,
	onToggle,
	onDelete,
	onOpenSession,
	onArchiveSession,
}: {
	tasks: TaskCenterTask[];
	sessions?: BoardSessionItem[];
	botNames?: Readonly<Record<string, string>>;
	botIdentities?: Readonly<Record<string, TaskBotIdentity>>;
	onSelectTask?(id: string): void;
	onToggle?(id: string): void;
	onDelete?(id: string): void;
	onOpenSession?(sessionId: string): void;
	onArchiveSession?(sessionId: string, cwd?: string): void;
}): ReactNode {
	const [kindFilter, setKindFilter] = useState<"all" | "sessions" | "tasks">("all");
	const [projectFilter, setProjectFilter] = useState<string>("all");

	const filterGroups = useMemo(() => {
		const map = new Map<string, { key: string; botId?: string; label: string }>();
		for (const s of sessions) {
			const key = boardSessionGroupKey(s);
			if (!key || map.has(key)) continue;
			if (key.startsWith("bot:")) {
				const botId = key.slice(4);
				const label = botNames?.[botId] ?? botIdentities?.[botId]?.name ?? shortBotFallback(botId);
				map.set(key, { key, botId, label });
			} else {
				const label = key.slice(5);
				map.set(key, { key, label });
			}
		}
		return [...map.values()].sort((a, b) => {
			if (Boolean(a.botId) !== Boolean(b.botId)) return a.botId ? -1 : 1;
			return a.label.localeCompare(b.label);
		});
	}, [sessions, botNames, botIdentities]);

	const projectGroups = useMemo(() => filterGroups.filter(g => !g.botId), [filterGroups]);
	const botGroups = useMemo(() => filterGroups.filter(g => Boolean(g.botId)), [filterGroups]);
	const hasBothSources = projectGroups.length > 0 && botGroups.length > 0;

	const filteredSessions = useMemo(() => {
		if (kindFilter === "tasks") return [];
		if (projectFilter === "all") return sessions;
		return sessions.filter(s => boardSessionGroupKey(s) === projectFilter);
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
				{filterGroups.length >= 2 && kindFilter !== "tasks" && (
					<div className="gui-taskboard-proj-filters">
						<button
							type="button"
							className={`gui-taskboard-proj-pill${projectFilter === "all" ? " gui-taskboard-proj-pill--active" : ""}`}
							onClick={() => setProjectFilter("all")}
						>
							{hasBothSources ? t("settings.boardAllSources") : t("settings.boardAllProjects")}
						</button>
						{projectGroups.map(group => (
							<button
								key={group.key}
								type="button"
								className={`gui-taskboard-proj-pill${projectFilter === group.key ? " gui-taskboard-proj-pill--active" : ""}`}
								onClick={() => setProjectFilter(group.key)}
							>
								{group.label}
							</button>
						))}
						{hasBothSources && <span className="gui-taskboard-filter-sep" aria-hidden="true" />}
						{botGroups.map(group => (
							<button
								key={group.key}
								type="button"
								className={`gui-taskboard-proj-pill${projectFilter === group.key ? " gui-taskboard-proj-pill--active" : ""}`}
								onClick={() => setProjectFilter(group.key)}
							>
								<TaskBotChip botId={group.botId!} botIdentities={botIdentities} botNames={botNames} size={14} />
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
											const botId = boardSessionBotId(session);
											const proj = botId ? null : boardProjectName(session.cwd);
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
															{botId ? (
																<TaskBotChip
																	botId={botId}
																	botIdentities={botIdentities}
																	botNames={botNames}
																	size={13}
																	className="gui-taskboard-card-proj"
																/>
															) : proj ? (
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
													{onArchiveSession && !session.working && !botId ? (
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
													<span className="gui-taskboard-card-sched">
														{(() => {
															const destBotId = task.create?.botId ?? task.botId;
															return destBotId ? (
																<TaskBotChip
																	botId={destBotId}
																	botIdentities={botIdentities}
																	botNames={botNames}
																	size={13}
																	className="gui-task-bot-chip--inline"
																/>
															) : null;
														})()}
														{taskTriggersLabel(task)}
													</span>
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
