import { type } from "@musepi/musepi-type";
import { prompt } from "@musepi/pi-utils";
import {
	type CronSchedule,
	type CronTask,
	describeTarget,
	isCronTaskEnded,
	parseCronTriggers,
	type ScheduleTrigger,
	targetOf,
} from "../daemon/crons";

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
		.enumerated("create", "list", "toggle", "runNow")
		.describe(
			'"create" adds or updates a task, "list" shows the existing ones, "toggle" enables/disables one task by id, "runNow" runs one task immediately',
		),
	"name?": type("string").describe('Task name, shown in the task center (required for action="create")'),
	"prompt?": type("string").describe(
		'What to run each time, written as an instruction to the agent (required for action="create")',
	),
	"schedule?": scheduleSchema.describe('When to run (required for action="create" unless `triggers` is given)'),
	"triggers?": type("unknown").describe(
		'Alternative to `schedule`: a trigger list — {kind:"schedule",schedule:{...}} and/or {kind:"watch",watch:{kind:"files",paths:[...]}|{kind:"command",command,track?}|{kind:"tool",toolName,args,track?}|{kind:"http",url,track?},everyMinutes?,suppressNote?} entries. A tool watch calls a read-only MCP tool already connected in the workspace with fixed literal args; `track` (command/tool/http) compares JSON result items by the listed fields only',
	),
	"endsAt?": type("string").describe(
		"ISO 8601 datetime after which the task stops firing (e.g. 2026-12-31T23:59:59+08:00); the task then reads as ended, distinct from disabled",
	),
	"enabled?": type("boolean").describe('action="toggle" only: new enabled state; omit to flip the current state'),
	"botId?": type("string").describe(
		'Destination bot for conversations this task CREATES (written as create.botId). Ignored when target is "this_chat" (the explicit target choice already pins the calling conversation; a botId there would be a second competing destination). Works with target "new"/"new_once" or no target',
	),
	"id?": type("string").describe("Existing task id to update instead of creating a new one"),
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
	}): Promise<CronTask>;
	list(): Promise<CronTask[]>;
	/** Enable/disable one task; omitted `enabled` flips the current state. */
	toggle(id: string, enabled?: boolean): Promise<CronTask>;
	/** Fire one occurrence now (fire-and-forget, source label `manual`). */
	runNow(id: string): Promise<CronTask>;
	/** Current workspace, used when the call omits `cwd`. */
	defaultCwd(): string;
}

interface ScheduleTaskDetails {
	readonly action: "create" | "list" | "toggle" | "runNow";
	readonly taskId?: string;
	readonly scheduleSummary?: string;
	readonly nextRunAt?: number;
	readonly idleWindow?: { start: string; end: string };
	readonly tasks?: Array<{ id: string; name: string; summary: string; nextRunAt?: number }>;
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

/** One-line summary per trigger, watch forms included — the string the GUI
 *  card and the tool result both render. */
export function describeCronTrigger(trigger: ScheduleTrigger): string {
	if (trigger.kind === "schedule") return describeCronSchedule(trigger.schedule);
	if (trigger.kind === "chat" || trigger.kind === "git" || trigger.kind === "webhook") {
		const parts: string[] = [];
		if (trigger.kind === "chat") {
			if (trigger.fromBotId) parts.push(`from ${trigger.fromBotId}`);
			if (trigger.channel) parts.push(`in ${trigger.channel}`);
		}
		if (trigger.contains?.length) parts.push(`contains ${trigger.contains.join(", ")}`);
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
		// Listing is harmless; creating a task makes the agent run unattended
		// prompts later, which the user should see before it is armed.
		return a.action === "list"
			? { tier: "read" }
			: { tier: "write", reason: "Creates a scheduled task that will run the given prompt unattended." };
	},
	formatApprovalDetails: (args: unknown) => {
		const a = (args ?? {}) as { action?: string; name?: string; schedule?: CronSchedule; triggers?: unknown };
		const lines = [`Action: ${a.action ?? "create"}`];
		if (a.name) lines.push(`Name: ${a.name}`);
		if (a.schedule) lines.push(`Schedule: ${describeCronSchedule(a.schedule)}`);
		else if (a.triggers !== undefined) {
			const parsed = parseCronTriggers(a.triggers);
			if ("triggers" in parsed) lines.push(`Triggers: ${describeCronTriggers(parsed.triggers)}`);
		}
		return lines;
	},
	description: prompt.render(
		'Create or list scheduled tasks — the same tasks the desktop 任务中心 (Scheduled tasks) page manages. Use this when the user asks in natural language for something to run later or repeatedly ("每天 22:00 检查分支并跑测试", "每周五 18:00 扫依赖漏洞", "夜里机器空闲时重构检查"). Put the actual work in `prompt`, written as an instruction to the agent; use `idleWindow` for 闲时任务 so a due run waits for the quiet window. After creating, report the task name, the schedule and the next run time to the user.',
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

		if (params.action === "toggle" || params.action === "runNow") {
			const id = params.id?.trim();
			if (!id) {
				return {
					content: [{ type: "text", text: `\`id\` is required for action="${params.action}".` }],
					details: { action: params.action },
					isError: true,
				};
			}
			try {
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
				return {
					content: [
						{
							type: "text",
							text: `Could not ${params.action === "toggle" ? "toggle" : "run"} the task: ${error instanceof Error ? error.message : String(error)}`,
						},
					],
					details: { action: params.action },
					isError: true,
				};
			}
		}

		// action === "create"
		const name = params.name?.trim();
		const taskPrompt = params.prompt?.trim();
		if (!name || !taskPrompt) {
			return {
				content: [{ type: "text", text: "`name` and `prompt` are required to create a scheduled task." }],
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
			});
			const summary = describeCronTriggers(task.triggers);
			const next = task.state.nextRunAt;
			const lines = [
				`Scheduled task "${task.name}" ${params.id ? "updated" : "created"}.`,
				`- id: ${task.id}`,
				`- schedule: ${summary}`,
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
