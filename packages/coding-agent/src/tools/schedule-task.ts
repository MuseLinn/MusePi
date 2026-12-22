import { type } from "@musepi/musepi-type";
import { prompt } from "@musepi/pi-utils";
import {
	type CronPreflight,
	type CronSchedule,
	type CronTask,
	describeTarget,
	isCronTaskEnded,
	parseCronTriggers,
	type ScheduleTrigger,
	sanitizePreflight,
	targetOf,
	validatePreflight,
} from "../daemon/crons";
import type { AgendaItem, CalendarFeed } from "../daemon/services/agenda-service";

/** Task-level thinking effort (matches CronTask.thinkingLevel). */
export type CronThinkingLevel = NonNullable<CronTask["thinkingLevel"]>;

import type { CustomTool } from "../extensibility/custom-tools/types";

/**
 * Scheduled-task tool (issue #11) — lets the agent create and inspect the
 * daemon's scheduled tasks (the same store the desktop 任务中心 edits), so the
 * user can say "每天 22:00 跑一次测试" in the conversation instead of leaving the
 * session to fill a form.
 *
 * The handle (`ctx.scheduledTasks`) is injected by the daemon, because the
 * daemon OWNS the task list in memory and rewrites `~/.musepi/crons.json` on
 * every change: a tool writing that file directly would be silently clobbered
 * by the next daemon save. Standalone TUI/CLI sessions have no daemon to
 * schedule through and say so.
 */

const scheduleSchema = type({
	kind: type
		.enumerated("once", "daily", "weekly", "monthly", "cron")
		.describe(
			'"once" needs `date`; "daily"/"weekly"/"monthly" need `time` (and `weekdays` / `dayOfMonth`); "cron" needs a 5-field `cron` expression',
		),
	"time?": type("string").describe('HH:mm, 24h — required for daily/weekly/monthly (e.g. "22:00")'),
	"times?": type("string[]").describe("Several HH:mm fire times in one day (daily only)"),
	"date?": type("string").describe('YYYY-MM-DD — required for kind="once"'),
	"weekdays?": type("number[]").describe("0 (Sunday) .. 6 (Saturday) — required for weekly"),
	"dayOfMonth?": type("number").describe("1..31 — required for monthly"),
	"cron?": type("string").describe('5-field cron expression — required for kind="cron" (e.g. "0 22 * * *")'),
	"idleWindow?": type({
		start: type("string").describe('HH:mm — window opens (e.g. "23:00")'),
		end: type("string").describe("HH:mm — window closes; may be before start for a cross-midnight window"),
	}).describe("Run only inside this quiet-hours window (闲时任务); a due run outside is deferred to its start"),
	"timezone?": type("string").describe("IANA timezone for the wall-clock times (default: the machine's local zone)"),
});

const scheduleTaskSchema = type({
	action: type
		.enumerated(
			"create",
			"list",
			"toggle",
			"runNow",
			"delete",
			"agenda_list",
			"agenda_add",
			"agenda_toggle",
			"agenda_delete",
			"agenda_event_upsert",
		)
		.describe(
			'"create" adds or updates a scheduled task, "list" shows tasks, "toggle" enables/disables a task, "runNow" runs one immediately, "delete" permanently removes a task; "agenda_list" reads calendar agenda items & external calendar events, "agenda_add" adds/updates a personal agenda item, "agenda_toggle" marks an agenda item done/undone, "agenda_delete" removes an agenda item, "agenda_event_upsert" creates/updates an event on a writable CalDAV calendar',
		),
	"name?": type("string").describe('Task name, shown in the task center (required for action="create")'),
	"title?": type("string").describe("Agenda item or calendar event title"),
	"date?": type("string").describe('YYYY-MM-DD local date (optional filter for action="agenda_list")'),
	"time?": type("string").describe("Optional HH:mm start time for agenda_add or agenda_event_upsert"),
	"endTime?": type("string").describe('Optional HH:mm end time for action="agenda_event_upsert"'),
	"location?": type("string").describe('Optional location for action="agenda_event_upsert"'),
	"feedId?": type("string").describe('Target CalDAV calendar feedId for action="agenda_event_upsert"'),
	"notes?": type("string").describe("Optional notes/description for agenda_add or agenda_event_upsert"),
	"done?": type("boolean").describe('Optional completion state for action="agenda_toggle" or "agenda_add"'),
	"prompt?": type("string").describe(
		'What to run each time, written as an instruction to the agent (required for action="create")',
	),
	"schedule?": scheduleSchema.describe('When to run (required for action="create" unless `triggers` is given)'),
	"triggers?": type("unknown").describe(
		'Alternative to `schedule`: a trigger list, any of: {kind:"schedule",schedule:{...}}; {kind:"watch",watch:{kind:"files",paths:[...]}|{kind:"command",command,track?}|{kind:"tool",toolName,args,track?}|{kind:"http",url,track?},everyMinutes?,suppressNote?} (a tool watch calls a read-only MCP tool already connected in the workspace with fixed literal args; `track` (command/tool/http) compares JSON result items by the listed fields only); {kind:"chat",fromBotId?,channel?,contains?,where?} (bot-to-bot room message); {kind:"channel",channel?,chat?,sender?,contains?,regex?,where?} (external IM message on telegram/discord/feishu/lark/wechat — channel is the transport kind, chat the group/conversation id, sender the sender id; at least one filter); {kind:"mail",account?,mailbox?,from?,subject?,contains?,regex?,where?,everyMinutes?} (new mail in a mailbox via incremental check; from/subject are substrings, mailbox defaults to INBOX); {kind:"git",contains?,regex?,where?} and {kind:"webhook",contains?,regex?,where?} (verified webhook deliveries). `contains` is any-of substrings, `regex` is a case-insensitive regular expression, `where` is AND-ed whole-value field lists',
	),
	"endsAt?": type("string").describe(
		"ISO 8601 datetime after which the task stops firing (e.g. 2026-12-31T23:59:59+08:00); the task then reads as ended, distinct from disabled",
	),
	"enabled?": type("boolean").describe('action="toggle" only: new enabled state; omit to flip the current state'),
	"botId?": type("string").describe(
		'Destination bot for conversations this task CREATES (written as create.botId). Ignored when target is "this_chat" (the explicit target choice already pins the calling conversation; a botId there would be a second competing destination). Works with target "new"/"new_once" or no target',
	),
	"id?": type("string").describe("Existing task or agenda item id"),
	"cwd?": type("string").describe("Workspace the task runs in (default: the current session's workspace)"),
	"model?": type("string").describe("Model id for the task (default: the session default)"),
	"thinkingLevel?": type
		.enumerated("default", "low", "medium", "high")
		.describe("Thinking effort for the task's runs"),
	"target?": type
		.enumerated("this_chat", "new_once", "new")
		.describe(
			'Where each run lands. "this_chat" keeps adding turns to THIS conversation (default: a routine that reports back here); "new_once" opens one conversation for the task and reuses it; "new" opens a fresh one each run',
		),
	"preflight?": type({
		command: type("string").describe(
			"Fixed shell command run with 0 model tokens before waking the agent (event + state JSON arrive on stdin)",
		),
		"mode?": type
			.enumerated("gate", "only")
			.describe(
				'"gate" (default) wakes the model only when preflight outputs text or {"wake":true}; "only" runs the shell command without ever waking the model',
			),
		"timeoutMs?": type("number").describe("Optional timeout in ms (1000..300000, default 30000)"),
	}).describe("Optional zero-token shell preflight gate or shell-only action"),
});

/**
 * What a caller may ask for, in the caller's own words.
 *
 * The tool cannot name a session id itself — the model has no idea which id its
 * conversation has — so `this_chat` is resolved by the handle from the calling
 * session. That also keeps the choice honest: a schedule created in a chat
 * reports back to that chat unless the user asks otherwise.
 */
export type ScheduleTargetChoice = "this_chat" | "new_once" | "new";

export interface ScheduledTaskHandle {
	upsert(input: {
		id?: string;
		name: string;
		prompt: string;
		schedule?: CronSchedule;
		triggers?: ScheduleTrigger[];
		endsAt?: number;
		botId?: string;
		cwd?: string;
		model?: string;
		thinkingLevel?: CronThinkingLevel;
		/** Destination for each run; `this_chat` uses the calling session's id. */
		target?: ScheduleTargetChoice;
		/** The calling conversation, used when `target` is `this_chat`. */
		sessionId?: string;
		/** Optional zero-token shell preflight gate or shell-only action. */
		preflight?: CronPreflight;
	}): Promise<CronTask>;
	list(): Promise<CronTask[]>;
	/** Enable/disable one task; omitted `enabled` flips the current state. */
	toggle(id: string, enabled?: boolean): Promise<CronTask>;
	/** Fire one occurrence now (fire-and-forget, source label `manual`). */
	runNow(id: string): Promise<CronTask>;
	/** Permanently remove one task without deleting its conversation history. */
	delete?(id: string): Promise<CronTask | void>;
	/** Current workspace, used when the call omits `cwd`. */
	defaultCwd(): string;
	/** Optional personal calendar agenda & subscribed ICS feeds bridge. */
	agenda?: {
		list(): Promise<{ items: AgendaItem[]; feeds: CalendarFeed[] }>;
		upsert(input: {
			id?: string;
			title: string;
			date: string;
			time?: string;
			notes?: string;
			done?: boolean;
		}): Promise<AgendaItem>;
		toggle(id: string, done?: boolean): Promise<AgendaItem>;
		delete(id: string): Promise<void>;
		upsertEvent?(input: {
			feedId: string;
			uid?: string;
			title: string;
			date: string;
			startTime?: string;
			endTime?: string;
			location?: string;
			description?: string;
		}): Promise<{ uid: string; title: string; date: string; startTime?: string }>;
	};
}

interface ScheduleTaskDetails {
	readonly action:
		| "create"
		| "list"
		| "toggle"
		| "runNow"
		| "delete"
		| "agenda_list"
		| "agenda_add"
		| "agenda_toggle"
		| "agenda_delete"
		| "agenda_event_upsert";
	readonly taskId?: string;
	readonly scheduleSummary?: string;
	readonly nextRunAt?: number;
	readonly idleWindow?: { start: string; end: string };
	readonly tasks?: Array<{ id: string; name: string; summary: string; nextRunAt?: number }>;
	readonly agendaItemId?: string;
}

const WEEKDAYS_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/**
 * Human-readable schedule summary — also the string the GUI card renders, so
 * the tool result and the card can never drift. Pure: the tool tests cover it
 * directly instead of asserting on a whole agent turn.
 */
export function describeCronSchedule(schedule: CronSchedule): string {
	const parts: string[] = [];
	const times = schedule.times?.length ? schedule.times : schedule.time ? [schedule.time] : [];
	switch (schedule.kind) {
		case "once":
			parts.push(schedule.date ? `once on ${schedule.date}` : "once");
			if (schedule.time) parts.push(`at ${schedule.time}`);
			break;
		case "daily":
			parts.push(times.length > 1 ? `daily at ${times.join(", ")}` : `daily at ${times[0] ?? "—"}`);
			break;
		case "weekly": {
			const days = (schedule.weekdays ?? []).map(d => WEEKDAYS_ZH[d] ?? String(d));
			parts.push(`weekly on ${days.length ? days.join("/") : "—"} at ${times[0] ?? "—"}`);
			break;
		}
		case "monthly":
			parts.push(`monthly on day ${schedule.dayOfMonth ?? "—"} at ${times[0] ?? "—"}`);
			break;
		case "cron":
			parts.push(`cron ${schedule.cron ?? "—"}`);
			break;
		default:
			parts.push("unscheduled");
	}
	if (schedule.idleWindow) parts.push(`idle window ${schedule.idleWindow.start}–${schedule.idleWindow.end}`);
	if (schedule.timezone) parts.push(schedule.timezone);
	return parts.join(" · ");
}

/** One-line summary per trigger, every source included — the string the GUI
 *  card and the tool result both render. */
export function describeCronTrigger(trigger: ScheduleTrigger): string {
	if (trigger.kind === "schedule") return describeCronSchedule(trigger.schedule);
	if (trigger.kind === "channel") {
		const parts: string[] = [];
		if (trigger.channel) parts.push(trigger.channel);
		if (trigger.chat) parts.push(`chat ${trigger.chat}`);
		if (trigger.sender) parts.push(`from ${trigger.sender}`);
		if (trigger.contains?.length) parts.push(`contains ${trigger.contains.join(", ")}`);
		if (trigger.regex) parts.push(`regex /${trigger.regex}/`);
		if (trigger.where) {
			for (const [field, values] of Object.entries(trigger.where)) parts.push(`${field}=${values.join("|")}`);
		}
		return parts.length ? `channel ${parts.join(" · ")}` : "channel";
	}
	if (trigger.kind === "mail") {
		const parts: string[] = [];
		if (trigger.account) parts.push(`account ${trigger.account}`);
		parts.push(trigger.mailbox ?? "INBOX");
		if (trigger.from) parts.push(`from ${trigger.from}`);
		if (trigger.subject) parts.push(`subject ${trigger.subject}`);
		if (trigger.contains?.length) parts.push(`contains ${trigger.contains.join(", ")}`);
		if (trigger.regex) parts.push(`regex /${trigger.regex}/`);
		if (trigger.where) {
			for (const [field, values] of Object.entries(trigger.where)) parts.push(`${field}=${values.join("|")}`);
		}
		return `mail ${parts.join(" · ")} (every ${trigger.everyMinutes}m)`;
	}
	if (trigger.kind === "chat" || trigger.kind === "git" || trigger.kind === "webhook") {
		const parts: string[] = [];
		if (trigger.kind === "chat") {
			if (trigger.fromBotId) parts.push(`from ${trigger.fromBotId}`);
			if (trigger.channel) parts.push(`in ${trigger.channel}`);
		}
		if (trigger.contains?.length) parts.push(`contains ${trigger.contains.join(", ")}`);
		if (trigger.kind !== "chat" && trigger.regex) parts.push(`regex /${trigger.regex}/`);
		if (trigger.where) {
			for (const [field, values] of Object.entries(trigger.where)) parts.push(`${field}=${values.join("|")}`);
		}
		return parts.length ? `${trigger.kind} ${parts.join(" · ")}` : trigger.kind;
	}
	const spec =
		trigger.watch.kind === "files"
			? `files ${trigger.watch.paths.join(", ")}`
			: trigger.watch.kind === "command"
				? `command \`${trigger.watch.command}\`${trigger.watch.track ? ` (track ${trigger.watch.track.join(", ")})` : ""}`
				: trigger.watch.kind === "tool"
					? `tool ${trigger.watch.toolName}${trigger.watch.track ? ` (track ${trigger.watch.track.join(", ")})` : ""}`
					: `http ${trigger.watch.url}${trigger.watch.track ? ` (track ${trigger.watch.track.join(", ")})` : ""}`;
	return `watch ${spec} every ${trigger.everyMinutes}m`;
}

export function describeCronTriggers(triggers: readonly ScheduleTrigger[]): string {
	return triggers.map(describeCronTrigger).join(" · ");
}

export const scheduleTaskTool: CustomTool<typeof scheduleTaskSchema, ScheduleTaskDetails> = {
	name: "schedule_task",
	label: "ScheduleTask",
	strict: false,
	approval: (args: unknown) => {
		const a = (args ?? {}) as { action?: string };
		// Listing tasks or reading calendar agenda/feeds is harmless.
		if (a.action === "list" || a.action === "agenda_list") return { tier: "read" };
		if (a.action === "delete") {
			return { tier: "write", reason: "Permanently deletes a scheduled task from the task center." };
		}
		if (a.action?.startsWith("agenda_")) {
			return { tier: "write", reason: "Modifies personal calendar agenda items in the task center." };
		}
		return { tier: "write", reason: "Creates a scheduled task that will run the given prompt unattended." };
	},
	formatApprovalDetails: (args: unknown) => {
		const a = (args ?? {}) as {
			action?: string;
			name?: string;
			title?: string;
			date?: string;
			time?: string;
			schedule?: CronSchedule;
			triggers?: unknown;
			preflight?: { command?: string; mode?: string; timeoutMs?: number };
		};
		const lines = [`Action: ${a.action ?? "create"}`];
		if ((a as { id?: string }).id) lines.push(`ID: ${(a as { id?: string }).id}`);
		if (a.name) lines.push(`Name: ${a.name}`);
		if (a.title) lines.push(`Title: ${a.title}`);
		if (a.date) lines.push(`Date: ${a.date}${a.time ? ` ${a.time}` : ""}`);
		if (a.schedule) lines.push(`Schedule: ${describeCronSchedule(a.schedule)}`);
		else if (a.triggers !== undefined) {
			const parsed = parseCronTriggers(a.triggers);
			if ("triggers" in parsed) lines.push(`Triggers: ${describeCronTriggers(parsed.triggers)}`);
		}
		if (a.preflight?.command?.trim()) {
			const mode = a.preflight.mode === "only" ? "shell-only (0 tokens)" : "gate (0-token precheck)";
			lines.push(`Preflight (${mode}): ${a.preflight.command.trim()}`);
		}
		return lines;
	},
	description: prompt.render(
		"Create, update, list, toggle, run, or delete scheduled tasks and manage personal calendar agenda items / read subscribed ICS calendar events in the desktop 任务中心 (Task Center). Use `create`/`list`/`toggle`/`runNow`/`delete` for automated agent routines; use `agenda_list`/`agenda_add`/`agenda_toggle`/`agenda_delete` for user to-dos, reminders, and checking calendar events. A routine can be time-driven (`schedule`) or event-driven: `watch` (files/command/tool/http content changes), `chat` (bot room messages), `channel` (incoming Telegram/Discord/Feishu/WeChat messages), `mail` (new mail in a mailbox), `git`/`webhook` (verified webhook deliveries).",
	),
	parameters: scheduleTaskSchema,
	async execute(_toolCallId, params, _onUpdate, ctx) {
		// Daemon-injected handle; carried on CustomToolContext since the
		// #25 fix (createCustomToolContext passes it through).
		const handle = ctx.scheduledTasks;
		if (!handle) {
			return {
				content: [
					{
						type: "text",
						text: "Scheduled tasks are unavailable in this environment (no daemon). Use the task center in the desktop GUI instead.",
					},
				],
				details: { action: params.action },
				isError: true,
			};
		}
		if (params.action === "list") {
			const tasks = await handle.list();
			if (tasks.length === 0) {
				return {
					content: [{ type: "text", text: "No scheduled tasks yet." }],
					details: { action: "list", tasks: [] },
				};
			}
			const rows = tasks.map(t => ({
				id: t.id,
				name: t.name,
				summary: describeCronTriggers(t.triggers),
				ended: isCronTaskEnded(t, Date.now()),
				nextRunAt: t.state.nextRunAt,
				...((t.create?.botId ?? t.botId) ? { botId: t.create?.botId ?? t.botId } : {}),
			}));
			const lines = rows.map(
				r =>
					`- ${r.name} (${r.id}): ${r.summary}${r.ended ? " · ended" : ""}${r.nextRunAt ? ` → next ${new Date(r.nextRunAt).toLocaleString()}` : ""}`,
			);
			return {
				content: [{ type: "text", text: `Scheduled tasks:\n${lines.join("\n")}` }],
				details: { action: "list", tasks: rows },
			};
		}

		if (
			params.action === "agenda_list" ||
			params.action === "agenda_add" ||
			params.action === "agenda_toggle" ||
			params.action === "agenda_delete" ||
			params.action === "agenda_event_upsert"
		) {
			if (!handle.agenda) {
				return {
					content: [{ type: "text", text: "Calendar agenda is unavailable in this daemon." }],
					details: { action: params.action },
					isError: true,
				};
			}
			try {
				if (params.action === "agenda_list") {
					const { items, feeds } = await handle.agenda.list();
					const dateFilter = params.date?.trim();
					const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
					const fmtAnchor = (iso: string): string => {
						const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
						if (!m) return iso;
						const dow = WEEKDAYS_ZH[new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()] ?? "";
						return `${iso} (${dow})`;
					};
					const filteredItems = dateFilter ? items.filter(i => i.date === dateFilter) : items;
					const externalEvents = feeds
						.filter(f => f.enabled)
						.flatMap(f =>
							f.events
								.filter(e => (!dateFilter ? true : e.date === dateFilter))
								.map(e => ({ ...e, feedName: f.name, writable: f.kind === "caldav" })),
						);
					const lines: string[] = [`Timezone: ${tz}`];
					const writableFeeds = feeds.filter(f => f.kind === "caldav");
					if (writableFeeds.length > 0) {
						lines.push(
							`Writable CalDAV calendars: ${writableFeeds.map(f => `${f.name} (feedId=${f.id})`).join(", ")}`,
						);
					}
					if (filteredItems.length > 0) {
						lines.push("Agenda items:");
						for (const item of filteredItems) {
							lines.push(
								`- [${item.done ? "x" : " "}] ${fmtAnchor(item.date)}${item.time ? ` ${item.time}` : ""} ${item.title} (${item.id})${item.notes ? ` — ${item.notes}` : ""}`,
							);
						}
					}
					if (externalEvents.length > 0) {
						lines.push("External calendar events:");
						for (const ev of externalEvents.slice(0, 50)) {
							const when = ev.allDay ? "all-day" : `${ev.startTime ?? ""}${ev.endTime ? `-${ev.endTime}` : ""}`;
							lines.push(
								`- ${fmtAnchor(ev.date)}${when ? ` ${when}` : ""} ${ev.title} [${ev.feedName}]${ev.location ? ` @ ${ev.location}` : ""}`,
							);
						}
					}
					return {
						content: [
							{
								type: "text",
								text:
									filteredItems.length > 0 || externalEvents.length > 0
										? lines.join("\n")
										: dateFilter
											? `No agenda items or calendar events on ${fmtAnchor(dateFilter)} [${tz}].`
											: `No agenda items or calendar events yet [${tz}].`,
							},
						],
						details: { action: "agenda_list" },
					};
				}
				if (params.action === "agenda_event_upsert") {
					if (!handle.agenda.upsertEvent) {
						return {
							content: [{ type: "text", text: "External CalDAV event write is unavailable in this daemon." }],
							details: { action: "agenda_event_upsert" },
							isError: true,
						};
					}
					const feedId = params.feedId?.trim();
					const title = (params.title ?? params.name)?.trim();
					const date = params.date?.trim();
					if (!feedId || !title || !date) {
						return {
							content: [
								{
									type: "text",
									text: '`feedId`, `title`, and `date` (YYYY-MM-DD) are required for action="agenda_event_upsert".',
								},
							],
							details: { action: "agenda_event_upsert" },
							isError: true,
						};
					}
					const ev = await handle.agenda.upsertEvent({
						feedId,
						uid: params.id,
						title,
						date,
						startTime: params.time,
						endTime: params.endTime,
						location: params.location,
						description: params.notes,
					});
					return {
						content: [
							{
								type: "text",
								text: `Calendar event "${ev.title}" synced to CalDAV on ${ev.date}${ev.startTime ? ` ${ev.startTime}` : ""} (${ev.uid}).`,
							},
						],
						details: { action: "agenda_event_upsert", agendaItemId: ev.uid },
					};
				}
				if (params.action === "agenda_add") {
					const title = (params.title ?? params.name)?.trim();
					const date = params.date?.trim();
					if (!title || !date) {
						return {
							content: [
								{ type: "text", text: '`title` and `date` (YYYY-MM-DD) are required for action="agenda_add".' },
							],
							details: { action: "agenda_add" },
							isError: true,
						};
					}
					const item = await handle.agenda.upsert({
						id: params.id,
						title,
						date,
						time: params.time,
						notes: params.notes,
						done: params.done,
					});
					return {
						content: [
							{
								type: "text",
								text: `Agenda item "${item.title}" saved for ${item.date}${item.time ? ` ${item.time}` : ""} (${item.id}).`,
							},
						],
						details: { action: "agenda_add", agendaItemId: item.id },
					};
				}
				const id = params.id?.trim();
				if (!id) {
					return {
						content: [{ type: "text", text: `\`id\` is required for action="${params.action}".` }],
						details: { action: params.action },
						isError: true,
					};
				}
				if (params.action === "agenda_toggle") {
					const item = await handle.agenda.toggle(id, params.done);
					return {
						content: [
							{
								type: "text",
								text: `Agenda item "${item.title}" (${item.id}) marked ${item.done ? "done" : "undone"}.`,
							},
						],
						details: { action: "agenda_toggle", agendaItemId: item.id },
					};
				}
				await handle.agenda.delete(id);
				return {
					content: [{ type: "text", text: `Agenda item ${id} deleted.` }],
					details: { action: "agenda_delete", agendaItemId: id },
				};
			} catch (error) {
				return {
					content: [
						{
							type: "text",
							text: `Agenda action failed: ${error instanceof Error ? error.message : String(error)}`,
						},
					],
					details: { action: params.action },
					isError: true,
				};
			}
		}

		if (params.action === "toggle" || params.action === "runNow" || params.action === "delete") {
			const id = params.id?.trim();
			if (!id) {
				return {
					content: [{ type: "text", text: `\`id\` is required for action="${params.action}".` }],
					details: { action: params.action },
					isError: true,
				};
			}
			try {
				if (params.action === "delete") {
					if (!handle.delete) {
						return {
							content: [{ type: "text", text: "Deleting scheduled tasks is unavailable in this daemon." }],
							details: { action: "delete" },
							isError: true,
						};
					}
					const removed = await handle.delete(id);
					const label = removed ? `"${removed.name}" (${removed.id})` : `(${id})`;
					return {
						content: [{ type: "text", text: `Deleted scheduled task ${label}.` }],
						details: { action: "delete", taskId: id },
					};
				}
				if (params.action === "toggle") {
					const task = await handle.toggle(id, params.enabled);
					const ended = isCronTaskEnded(task, Date.now());
					return {
						content: [
							{
								type: "text",
								text: `Scheduled task "${task.name}" (${task.id}) is now ${task.enabled ? "enabled" : "disabled"}${ended ? " (ended)" : ""}.`,
							},
						],
						details: {
							action: "toggle",
							taskId: task.id,
							enabled: task.enabled,
							nextRunAt: task.state.nextRunAt,
							ended,
						},
					};
				}
				const task = await handle.runNow(id);
				return {
					content: [{ type: "text", text: `Scheduled task "${task.name}" (${task.id}) triggered now.` }],
					details: { action: "runNow", taskId: task.id },
				};
			} catch (error) {
				const verb = params.action === "toggle" ? "toggle" : params.action === "delete" ? "delete" : "run";
				return {
					content: [
						{
							type: "text",
							text: `Could not ${verb} the task: ${error instanceof Error ? error.message : String(error)}`,
						},
					],
					details: { action: params.action },
					isError: true,
				};
			}
		}

		// action === "create"
		const name = params.name?.trim();
		const pfCheck = validatePreflight(params.preflight);
		if (!pfCheck.ok) {
			return {
				content: [{ type: "text", text: `Invalid preflight: ${pfCheck.error}` }],
				details: { action: "create" },
				isError: true,
			};
		}
		const preflight = sanitizePreflight(params.preflight);
		const taskPrompt = params.prompt?.trim() ?? "";
		if (!name || (!taskPrompt && preflight?.mode !== "only")) {
			return {
				content: [
					{
						type: "text",
						text: "`name` and `prompt` are required to create a scheduled task (prompt may be omitted when preflight.mode is 'only').",
					},
				],
				details: { action: "create" },
				isError: true,
			};
		}
		if (!params.schedule && params.triggers === undefined) {
			return {
				content: [{ type: "text", text: "`schedule` is required to create a scheduled task." }],
				details: { action: "create" },
				isError: true,
			};
		}
		const parsedTriggers = parseCronTriggers(params.triggers, params.schedule);
		if ("error" in parsedTriggers) {
			return {
				content: [{ type: "text", text: `Could not schedule the task: ${parsedTriggers.error}` }],
				details: { action: "create" },
				isError: true,
			};
		}
		let endsAt: number | undefined;
		if (params.endsAt !== undefined) {
			const parsed = Date.parse(params.endsAt);
			if (!Number.isFinite(parsed) || parsed <= 0) {
				return {
					content: [
						{ type: "text", text: "`endsAt` must be an ISO 8601 datetime (e.g. 2026-12-31T23:59:59+08:00)." },
					],
					details: { action: "create" },
					isError: true,
				};
			}
			endsAt = parsed;
		}
		try {
			const task = await handle.upsert({
				id: params.id,
				name,
				prompt: taskPrompt,
				triggers: parsedTriggers.triggers,
				endsAt,
				botId: params.botId,
				cwd: params.cwd ?? handle.defaultCwd(),
				model: params.model,
				thinkingLevel: params.thinkingLevel,
				// Defaults to this chat: "every night at 22:00" said to an agent
				// means "and tell me here", not "start a stranger conversation".
				target: params.target ?? "this_chat",
				...(preflight ? { preflight } : {}),
			});
			const summary = describeCronTriggers(task.triggers);
			const next = task.state.nextRunAt;
			const lines = [
				`Scheduled task "${task.name}" ${params.id ? "updated" : "created"}.`,
				`- id: ${task.id}`,
				`- schedule: ${summary}`,
				...(task.preflight ? [`- preflight (${task.preflight.mode ?? "gate"}): ${task.preflight.command}`] : []),
				next ? `- next run: ${new Date(next).toLocaleString()}` : "- next run: not scheduled (disabled)",
				...(task.endsAt !== undefined ? [`- ends: ${new Date(task.endsAt).toLocaleString()}`] : []),
				...((task.create?.botId ?? task.botId) ? [`- bot: ${task.create?.botId ?? task.botId}`] : []),
				`- reports to: ${describeTarget(targetOf(task))}`,
			];
			return {
				content: [{ type: "text", text: lines.join("\n") }],
				details: {
					action: "create",
					taskId: task.id,
					scheduleSummary: summary,
					nextRunAt: next,
					idleWindow: task.triggers.find(t => t.kind === "schedule")?.schedule.idleWindow,
				},
			};
		} catch (error) {
			return {
				content: [
					{
						type: "text",
						text: `Could not schedule the task: ${error instanceof Error ? error.message : String(error)}`,
					},
				],
				details: { action: "create" },
				isError: true,
			};
		}
	},
};
