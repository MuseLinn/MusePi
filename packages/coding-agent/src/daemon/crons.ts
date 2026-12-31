import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { getConfigRootDir } from "@musepi/pi-utils";

/**
 * Scheduled tasks store + scheduler: tasks live in `<config root>/crons.json`
 * (default `~/.musepi/crons.json`), the daemon checks due runs on an interval
 * and executes each task's prompt in a fresh session bound to the task's cwd.
 * State (last run / next run / status) is persisted so the GUI list survives
 * restarts.
 *
 * The root is resolved through the shared dirs resolver rather than
 * `homedir() + ".musepi"` so `PI_CONFIG_DIR` (the dev GUI's data-root
 * isolation) and XDG relocation actually move the store: a task list written
 * outside the active root is invisible to the daemon that reads it, which
 * reads as "deleted tasks come back on restart".
 */

export interface CronSchedule {
	kind: "once" | "daily" | "weekly" | "monthly" | "cron";
	/** HH:mm — daily / weekly / monthly */
	time?: string;
	/** HH:mm list — daily (multiple fire times a day) */
	times?: string[];
	/** YYYY-MM-DD — once */
	date?: string;
	/** 0 (Sun) .. 6 (Sat) — weekly */
	weekdays?: number[];
	/** 1..31 — monthly */
	dayOfMonth?: number;
	/** cron expression (5 fields) — kind=cron */
	cron?: string;
	/**
	 * Idle-run window (proma activeWindow parity): HH:mm–HH:mm. A due run
	 * outside the window is deferred to the window's start (today if it
	 * hasn't opened yet, else tomorrow) — the "闲时任务" pattern where
	 * heavy jobs only run while the machine is quiet. Crosses midnight
	 * (22:00–08:00) supported.
	 */
	idleWindow?: { start: string; end: string };
	/**
	 * IANA timezone the schedule's wall-clock times are interpreted in.
	 * Unset/unknown → the daemon host's local timezone.
	 */
	timezone?: string;
}

export type CronStatus = "idle" | "running" | "success" | "error" | "skipped";

/**
 * What a watch trigger watches. `files` fingerprints name+size+mtime per
 * path; `command` fingerprints stdout of a shell_command run in the task
 * cwd; `tool` fingerprints the whole result of one read-only MCP tool
 * called with fixed literal arguments on a connected server; `http`
 * fingerprints status+body hash of a credential-free HTTPS GET.
 *
 * `track` (command/tool/http only, rakazo parity) narrows a JSON result to
 * its items: objects carrying the first field are items, compared by the
 * listed fields only — so a fetch time or a snippet does not count as a
 * change, and the note names new/updated/gone items.
 */
export type WatchSpec =
	| { kind: "files"; paths: string[] }
	| { kind: "command"; command: string; cwd?: string; track?: string[] }
	| { kind: "tool"; toolName: string; args: Record<string, unknown>; track?: string[] }
	| { kind: "http"; url: string; track?: string[] };

/**
 * Event-filter caps, rakazo `ROUTINE_EVENT_*` parity: at most ten contains
 * phrases (each a short phrase), at most five `where` fields of at most
 * fifty whole values each.
 */
export const ROUTINE_EVENT_CONTAINS_MAX = 10;
export const ROUTINE_EVENT_PHRASE_MAX_LENGTH = 200;
export const ROUTINE_EVENT_WHERE_MAX = 5;
export const ROUTINE_EVENT_FIELD_VALUES_MAX = 50;
export const ROUTINE_EVENT_FIELD_MAX_LENGTH = 100;

/** Named whole-value fields a chat event carries (rakazo `ROUTINE_EVENT_FIELDS.chat`). */
export const CHAT_EVENT_FIELDS = ["from", "channel"] as const;
/** Named whole-value fields an external channel event carries. */
export const CHANNEL_EVENT_FIELDS = ["channel", "chat", "sender"] as const;
/** Named whole-value fields a mail event carries. */
export const MAIL_EVENT_FIELDS = ["account", "mailbox", "from", "subject"] as const;
/** Named whole-value fields a git event carries (rakazo parity + event/label). */
export const GIT_EVENT_FIELDS = [
	"event",
	"action",
	"repository",
	"pull_request",
	"from",
	"branch",
	"result",
	"label",
] as const;
/** Regex source cap for event triggers (compiled with the `i` flag). */
export const ROUTINE_EVENT_REGEX_MAX_LENGTH = 500;

/**
 * A bot-to-bot chat message trigger (#W249): fires when a bot posts in a
 * DM/group room and every given condition passes. `fromBotId`/`channel`
 * are whole-value matches (channel accepts the room id or its name);
 * `contains` phrases match the message text (any one of them);
 * `where` narrows on the named event fields (`from` = sender bot id,
 * `channel` = room id/name), each list OR-ed, fields AND-ed.
 */
export interface ChatTrigger {
	kind: "chat";
	fromBotId?: string;
	channel?: string;
	contains?: string[];
	where?: Record<string, string[]>;
}

/**
 * Event-source triggers. `git`/`webhook` fire from the daemon's loopback
 * webhook endpoints (webhook-server.ts), `channel` fires from inbound IM
 * messages routed through the channel registry, and `mail` fires from the
 * incremental mail check (ScheduleService). Each carries its own filters;
 * `contains` phrases match the event text (any one of them), `where`
 * narrows on named fields (each list OR-ed, fields AND-ed), and `regex`
 * is a case-insensitive expression matched against the text.
 */
export interface GitTrigger {
	kind: "git";
	contains?: string[];
	regex?: string;
	where?: Record<string, string[]>;
}
export interface WebhookTrigger {
	kind: "webhook";
	contains?: string[];
	regex?: string;
	where?: Record<string, string[]>;
}
/**
 * An inbound external IM message (Telegram/Discord/Feishu/WeChat): `channel`
 * is the transport kind, `chat` the group/conversation id, `sender` the
 * sender id and `text` the message body. Absent filters match anything.
 */
export interface ChannelTrigger {
	kind: "channel";
	/** Transport kind to match, e.g. telegram | discord | feishu | lark | wechat. */
	channel?: string;
	/** Group or conversation id. */
	chat?: string;
	/** Sender id on the platform. */
	sender?: string;
	contains?: string[];
	regex?: string;
	where?: Record<string, string[]>;
}
/**
 * New mail observed by the incremental mail check. The first check of a
 * mailbox only seeds the high-water mark; later checks fire only for
 * messages newer than it that match the filters, so an unchanged inbox
 * never wakes the agent.
 */
export interface MailTrigger {
	kind: "mail";
	/** Account id (or kind, e.g. user/bot); absent watches every connected account. */
	account?: string;
	/** Sender address/name substring (case-folded). */
	from?: string;
	/** Subject substring (case-folded). */
	subject?: string;
	/** Mailbox/folder to watch; default INBOX. */
	mailbox?: string;
	contains?: string[];
	regex?: string;
	where?: Record<string, string[]>;
	/** Poll cadence in minutes (clamped 5..1440, default 15). */
	everyMinutes: number;
}
/** An inbound external IM message as a channel trigger's condition reads it. */
export interface ChannelEventLike {
	/** Transport kind, e.g. telegram | discord | feishu | lark | wechat. */
	channel: string;
	/** Group / conversation id. */
	chatId: string;
	/** Sender id on the platform. */
	sender?: string;
	text: string;
}
/** One new mail summary as a mail trigger's condition reads it. */
export interface MailEventLike {
	account?: string;
	mailbox: string;
	from: string;
	subject: string;
	to?: string[];
	text?: string;
}
/** Persisted check state for one mail trigger. */
export interface MailCheckState {
	/** Highest uid observed per `<account>:<mailbox>` stream. */
	seen?: Record<string, number>;
	lastCheckedAt?: number;
	lastError?: string;
}

/**
 * One way a task can fire. A task carries at least one trigger; all
 * triggers combine with OR semantics (any firing runs the task once).
 */
export type ScheduleTrigger =
	| { kind: "schedule"; schedule: CronSchedule }
	| {
			kind: "watch";
			watch: WatchSpec;
			/** Check interval in minutes (clamped 5..1440, default 15). */
			everyMinutes: number;
			/** True = watch-fired runs record NO change description in the run
			 *  note (the run still happens). Default/recorded when absent.
			 *  Renamed from the first-batch `loud` (loud:false meant the same);
			 *  the parse layer still maps a stored `loud:false`. */
			suppressNote?: boolean;
	  }
	| ChatTrigger
	| ChannelTrigger
	| MailTrigger
	| GitTrigger
	| WebhookTrigger;

/** A chat message as a chat trigger's condition reads it (#W249). */
export interface ChatEventLike {
	fromBotId: string;
	/** Room (DM/group) id the message landed in. */
	channelId: string;
	channelName?: string;
	text: string;
}

/**
 * Whether one chat trigger fires on one bot-to-bot message. Every given
 * condition must pass; `contains` is any-phrase substring (case-folded),
 * `where.from`/`where.channel` and the `fromBotId`/`channel` fields are
 * whole-value matches (case-folded) — so `bob` never matches `bobby`.
 */
export function chatTriggerMatches(trigger: ChatTrigger, event: ChatEventLike): boolean {
	if (trigger.fromBotId && event.fromBotId !== trigger.fromBotId) return false;
	const channelValues = [event.channelId, event.channelName].filter((v): v is string => !!v);
	if (trigger.channel && !channelValues.some(v => v.toLowerCase() === trigger.channel!.toLowerCase())) return false;
	if (trigger.contains?.length) {
		const haystack = event.text.toLowerCase();
		if (!trigger.contains.some(phrase => haystack.includes(phrase.toLowerCase()))) return false;
	}
	if (trigger.where) {
		for (const [field, values] of Object.entries(trigger.where)) {
			const actual = field === "from" ? [event.fromBotId] : field === "channel" ? channelValues : [];
			if (!values.some(want => actual.some(got => got.toLowerCase() === want.toLowerCase()))) return false;
		}
	}
	return true;
}

/** Whether one channel trigger fires on one inbound IM message. */
export function channelTriggerMatches(trigger: ChannelTrigger, event: ChannelEventLike): boolean {
	const eq = (want: string | undefined, got: string | undefined): boolean =>
		!want || (!!got && want.toLowerCase() === got.toLowerCase());
	if (!eq(trigger.channel, event.channel)) return false;
	if (!eq(trigger.chat, event.chatId)) return false;
	if (!eq(trigger.sender, event.sender)) return false;
	if (trigger.contains?.length) {
		const haystack = event.text.toLowerCase();
		if (!trigger.contains.some(phrase => haystack.includes(phrase.toLowerCase()))) return false;
	}
	if (trigger.regex && !new RegExp(trigger.regex, "i").test(event.text)) return false;
	if (trigger.where) {
		for (const [field, values] of Object.entries(trigger.where)) {
			const actual =
				field === "channel"
					? [event.channel]
					: field === "chat"
						? [event.chatId]
						: field === "sender"
							? event.sender
								? [event.sender]
								: []
							: [];
			if (!values.some(want => actual.some(got => got.toLowerCase() === want.toLowerCase()))) return false;
		}
	}
	return true;
}

/** Whether one mail trigger fires on one new mail summary. */
export function mailTriggerMatches(trigger: MailTrigger, event: MailEventLike): boolean {
	if (trigger.from && !event.from.toLowerCase().includes(trigger.from.toLowerCase())) return false;
	if (trigger.subject && !event.subject.toLowerCase().includes(trigger.subject.toLowerCase())) return false;
	if (trigger.mailbox && trigger.mailbox.toLowerCase() !== event.mailbox.toLowerCase()) return false;
	const text = event.text ?? `${event.subject}\n${event.from}`;
	if (trigger.contains?.length) {
		const haystack = text.toLowerCase();
		if (!trigger.contains.some(phrase => haystack.includes(phrase.toLowerCase()))) return false;
	}
	if (trigger.regex && !new RegExp(trigger.regex, "i").test(text)) return false;
	if (trigger.where) {
		for (const [field, values] of Object.entries(trigger.where)) {
			const actual =
				field === "account"
					? event.account
						? [event.account]
						: []
					: field === "mailbox"
						? [event.mailbox]
						: field === "from"
							? [event.from]
							: field === "subject"
								? [event.subject]
								: [];
			if (!values.some(want => actual.some(got => got.toLowerCase() === want.toLowerCase()))) return false;
		}
	}
	return true;
}

/**
 * A webhook/git delivery as an event trigger's condition reads it: the
 * text phrases are searched in, and the named fields a `where` clause
 * narrows on. Field values are whole-value matched, case-folded, like the
 * chat trigger's — a phrase in `contains` is the substring surface.
 */
export interface InboundEventLike {
	text: string;
	field(name: string): string | string[] | number | number[] | undefined;
}

function inboundTriggerMatches(
	trigger: { contains?: string[]; regex?: string; where?: Record<string, string[]> },
	event: InboundEventLike,
): boolean {
	if (trigger.contains?.length) {
		const haystack = event.text.toLowerCase();
		if (!trigger.contains.some(phrase => haystack.includes(phrase.toLowerCase()))) return false;
	}
	if (trigger.regex && !new RegExp(trigger.regex, "i").test(event.text)) return false;
	if (trigger.where) {
		for (const [field, values] of Object.entries(trigger.where)) {
			const raw = event.field(field);
			const actual = (Array.isArray(raw) ? raw : raw !== undefined ? [raw] : []).map(value => String(value));
			if (!values.some(want => actual.some(got => got.toLowerCase() === want.toLowerCase()))) return false;
		}
	}
	return true;
}

/** Whether one webhook trigger fires on one verified delivery. */
export function webhookTriggerMatches(trigger: WebhookTrigger, event: InboundEventLike): boolean {
	return inboundTriggerMatches(trigger, event);
}

/** Whether one git trigger fires on one verified GitHub delivery. */
export function gitTriggerMatches(trigger: GitTrigger, event: InboundEventLike): boolean {
	return inboundTriggerMatches(trigger, event);
}

/** The bot a task's occurrences run as, when its target names one. */
export function targetBotIdOf(
	task: Pick<CronTask, "target" | "create" | "cwd" | "model" | "thinkingLevel" | "botId">,
): string | undefined {
	const target = targetOf(task);
	if (target.kind === "session" && target.sessionId.startsWith("bot:")) return target.sessionId.slice(4);
	return createSpecOf(task).botId;
}

/**
 * The destination a task resolves to, reading an older record through the
 * legacy field.
 *
 * One reader, used by the runner, the validator and the editor's summary, so a
 * migrated record and a fresh one can never disagree about where they deliver.
 * An explicit `target` always wins; a bare `botId` resolves to that bot's
 * continuous conversation, which is exactly what it always meant; anything else
 * is the original behaviour, a fresh session per occurrence.
 */
export function targetOf(task: Pick<CronTask, "target" | "botId">): ScheduleTarget {
	if (task.target) return task.target;
	if (task.botId) return { kind: "session", sessionId: `bot:${task.botId}` };
	return { kind: "new" };
}

/** The creation values a task will use, with `botId` lifted from the legacy field. */
export function createSpecOf(
	task: Pick<CronTask, "create" | "cwd" | "model" | "thinkingLevel" | "botId">,
): ScheduleCreateSpec {
	const spec: ScheduleCreateSpec = {
		...((task.create?.cwd ?? task.cwd) ? { cwd: task.create?.cwd ?? task.cwd } : {}),
		...((task.create?.model ?? task.model) ? { model: task.create?.model ?? task.model } : {}),
		...((task.create?.thinkingLevel ?? task.thinkingLevel)
			? { thinkingLevel: task.create?.thinkingLevel ?? task.thinkingLevel }
			: {}),
	};
	const botId = task.create?.botId ?? task.botId;
	if (botId) spec.botId = botId;
	return spec;
}

/** A one-line description of where a task delivers, for the editor summary. */
export function describeTarget(target: ScheduleTarget): string {
	if (target.kind === "session")
		return target.sessionId.startsWith("bot:") ? "one bot conversation" : "one conversation";
	return target.kind === "new_once" ? "one new conversation, reused" : "a fresh conversation each run";
}

/**
 * Where a task's occurrences go.
 *
 * A schedule is timing; a target is destination, and they are independent — a
 * task that runs every hour can keep adding turns to one conversation, or open
 * a fresh one each time, or hand its result to a conversation the user already
 * works in. Conflating the two is what made the previous model a special case
 * (`botId`) instead of a choice: a routine could only ever mean "a new
 * anonymous session" or "that one bot's chat".
 *
 * `session` — every occurrence lands in the SAME existing conversation. This is
 *   what makes a routine read as ongoing work by one agent: the door it knocked
 *   on last night is the same door it knocks on tonight, and the reader can
 *   scroll back through everything the schedule has ever said.
 * `new_once` — the first occurrence creates one conversation and later ones
 *   reuse it. The task accumulates, but it never intrudes on a conversation the
 *   reader started.
 * `new` — every occurrence opens its own conversation. Right for work that is
 *   genuinely independent per run and wrong for anything meant to build up.
 */
export type ScheduleTarget =
	{ kind: "session"; sessionId: string } | { kind: "new_once"; createdSessionId?: string } | { kind: "new" };

/** Values used when a target creates a conversation. */
export interface ScheduleCreateSpec {
	cwd?: string;
	model?: string;
	thinkingLevel?: "default" | "low" | "medium" | "high";
	/** The bot whose one continuous conversation is the destination. */
	botId?: string;
}

/**
 * Zero-token shell preflight attached to a routine (OpenCode AutomationShell
 * pattern). Runs a fixed shell command before waking the model (`mode: "gate"`)
 * or instead of waking the model (`mode: "only"`). Event payloads and persisted
 * state travel on stdin JSON — never interpolated into the command string.
 */
export interface CronPreflight {
	/** Fixed shell command run in the task's cwd. */
	command: string;
	/** "gate" (default) wakes the model only when preflight passes; "only" never wakes the model. */
	mode?: "gate" | "only";
	/** Max execution duration in ms (clamped 1_000..300_000, default 30_000). */
	timeoutMs?: number;
}

export const PREFLIGHT_TIMEOUT_MIN_MS = 1_000;
export const PREFLIGHT_TIMEOUT_MAX_MS = 300_000;
export const PREFLIGHT_TIMEOUT_DEFAULT_MS = 30_000;
export const PREFLIGHT_MAX_COMMAND_LENGTH = 4_000;
export const PREFLIGHT_MAX_OUTPUT_BYTES = 32 * 1024;

export interface CronTask {
	id: string;
	name: string;
	enabled: boolean;
	/** At least one trigger (required). Replaces the legacy single
	 *  `schedule` field, which migration wraps as one schedule trigger and
	 *  writes back only in this form. */
	triggers: ScheduleTrigger[];
	/** Stop firing after this epoch-ms instant. Once the clock passes it the
	 *  task is ended: nextRunAt clears and summaries mark it 已结束, distinct
	 *  from disabled (已暂停). */
	endsAt?: number;
	prompt: string;
	cwd: string;
	/** Task-level model id; unset → session default. */
	model?: string;
	/** Task-level thinking effort; unset → session default. */
	thinkingLevel?: "default" | "low" | "medium" | "high";
	/**
	 * Where each occurrence goes. Omitted by an older record, which meant "a
	 * fresh session bound to `cwd`" — see `targetOf`.
	 */
	target?: ScheduleTarget;
	/** Values a `new`/`new_once` target uses when it creates a conversation. */
	create?: ScheduleCreateSpec;
	/** Do not announce this task's runs. The run still happens in its
	 *  conversation; only the notification, the companion bubble and the rail's
	 *  glow are skipped, so a chatty routine does not become a feed. */
	silent?: boolean;
	/** Optional zero-token shell preflight gate or shell-only action. */
	preflight?: CronPreflight;
	/**
	 * @deprecated Legacy owner field, kept readable so an existing crons.json
	 * keeps working. A record carrying it resolves to
	 * `{ kind: "session" }` over that bot's continuous conversation.
	 */
	botId?: string;
	state: {
		createdAt: number;
		lastRunAt?: number;
		lastStatus?: CronStatus;
		lastError?: string;
		lastSessionId?: string;
		/** The headline of the most recent run, so the task list can show what a
		 *  routine last said without opening its conversation. */
		lastResult?: string;
		/** Next run across all schedule-type triggers (watch triggers have no
		 * computable next time — they check on their own interval). */
		nextRunAt?: number;
		/** Per-watch-trigger check state, keyed by `watchKey(spec)`. */
		watch?: Record<string, WatchCheckState>;
		/** Per-mail-trigger check state, keyed by `mailKey(trigger)`. */
		mail?: Record<string, MailCheckState>;
		/** Last chat-triggered fire (epoch ms) — the self-trigger guard's
		 *  reference point (#W249): the target bot's own posts inside the
		 *  window after a chat fire never re-fire this task. */
		lastChatFireAt?: number;
		/** JSON state persisted across preflight runs (returned as `{ state }` from preflight stdout). */
		preflightState?: unknown;
	};
}

/** Persisted check state for one watch trigger. */
export interface WatchCheckState {
	/** Opaque fingerprint of the last observed value (command stdout hash,
	 *  tool-result hash, or http status+body hash); absent for files
	 *  fingerprints. */
	fingerprint?: string;
	/** Tracked watch (command/tool/http with `track`): item identity →
	 *  signature (`item:` + JSON of its tracked-field values and title),
	 *  kept so a change can be described, not just detected. */
	entries?: Record<string, string>;
	/** files watch: per-path size+mtime as last observed. */
	files?: Record<string, { size: number; mtimeMs: number }>;
	lastCheckedAt?: number;
	lastError?: string;
}

export interface CronRun {
	id: string;
	taskId: string;
	startedAt: number;
	finishedAt?: number;
	status: CronStatus;
	error?: string;
	sessionId?: string;
	/** What the run last said, capped. The note's body is this; the conversation
	 *  keeps the whole turn. Absent when the turn ended on a tool call. */
	summary?: string;
	/** Which trigger fired this run: `schedule:<kind>` or `watch:<subkind>`. */
	trigger?: string;
	/** Watch runs: what was observed to change. */
	note?: string;
}

const MAX_PROMPT = 20_000;

/** Watch check floor/ceiling in minutes (spec clamp); default cadence. */
export const WATCH_EVERY_MIN = 5;
export const WATCH_EVERY_MAX = 1440;
export const WATCH_EVERY_DEFAULT = 15;
/** Watch files paths cap (spec): more paths than this do not survive sanitize. */
export const WATCH_MAX_PATHS = 20;

export function clampWatchEveryMinutes(value: unknown): number {
	const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : WATCH_EVERY_DEFAULT;
	return Math.min(WATCH_EVERY_MAX, Math.max(WATCH_EVERY_MIN, n));
}

/** Stable identity of one watch spec — the state-map key. Sanitized specs
 *  are built in a fixed field order, so JSON is canonical here. */
export function watchKey(spec: WatchSpec): string {
	return JSON.stringify(spec);
}

/** Stable identity of one mail trigger — the state-map key (canonical key
 *  order, so equal filter sets share state regardless of authoring order). */
export function mailKey(trigger: MailTrigger): string {
	return JSON.stringify({
		account: trigger.account ?? null,
		mailbox: trigger.mailbox ?? null,
		from: trigger.from ?? null,
		subject: trigger.subject ?? null,
		contains: trigger.contains ?? null,
		regex: trigger.regex ?? null,
		where: trigger.where
			? Object.fromEntries(Object.entries(trigger.where).sort(([a], [b]) => a.localeCompare(b)))
			: null,
	});
}

type TriggerParse = { triggers: ScheduleTrigger[] } | { error: string };

function sanitizeScheduleFields(schedule: Record<string, unknown>): CronSchedule {
	const idle = schedule.idleWindow as Record<string, unknown> | undefined;
	return {
		kind: schedule.kind as CronSchedule["kind"],
		time: typeof schedule.time === "string" ? schedule.time : undefined,
		times: Array.isArray(schedule.times)
			? schedule.times.filter((x): x is string => typeof x === "string")
			: undefined,
		date: typeof schedule.date === "string" ? schedule.date : undefined,
		weekdays: Array.isArray(schedule.weekdays)
			? schedule.weekdays.filter((d): d is number => typeof d === "number")
			: undefined,
		dayOfMonth: typeof schedule.dayOfMonth === "number" ? schedule.dayOfMonth : undefined,
		cron: typeof schedule.cron === "string" ? schedule.cron : undefined,
		idleWindow:
			idle && typeof idle.start === "string" && typeof idle.end === "string"
				? { start: idle.start, end: idle.end }
				: undefined,
		timezone: typeof schedule.timezone === "string" ? schedule.timezone : undefined,
	};
}

/** Track-field caps (rakazo `ROUTINE_WATCH` schema parity): 1..5 fields. */
export const WATCH_TRACK_MAX_FIELDS = 5;
export const WATCH_TRACK_FIELD_MAX_LENGTH = 100;
/** Tool-watch literal args caps (rakazo MCP-argument budget parity). */
export const WATCH_TOOL_ARGS_MAX_BYTES = 16 * 1024;
const WATCH_TOOL_ARGS_MAX_DEPTH = 32;

/** Parse a `track` field list: 1..5 non-empty trimmed field names. */
function parseWatchTrack(raw: unknown): { track?: string[] } | { error: string } {
	if (raw === undefined) return {};
	if (!Array.isArray(raw) || raw.length === 0 || raw.length > WATCH_TRACK_MAX_FIELDS) {
		return { error: `track must list 1 to ${WATCH_TRACK_MAX_FIELDS} field names` };
	}
	const fields: string[] = [];
	for (const item of raw) {
		if (typeof item !== "string" || !item.trim() || item.trim().length > WATCH_TRACK_FIELD_MAX_LENGTH) {
			return {
				error: `track fields must be non-empty strings of at most ${WATCH_TRACK_FIELD_MAX_LENGTH} characters`,
			};
		}
		fields.push(item.trim());
	}
	return { track: fields };
}

function isJsonLiteral(value: unknown, depth: number): boolean {
	if (depth > WATCH_TOOL_ARGS_MAX_DEPTH) return false;
	if (value === null || typeof value === "string" || typeof value === "boolean") return true;
	if (typeof value === "number") return Number.isFinite(value);
	if (Array.isArray(value)) return value.every(item => isJsonLiteral(item, depth + 1));
	if (typeof value === "object") {
		const proto = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null) return false;
		return Object.values(value as Record<string, unknown>).every(item => isJsonLiteral(item, depth + 1));
	}
	return false;
}

/** Literal tool arguments: a JSON record within the size budget, rebuilt
 *  in canonical (sorted-key) order so `watchKey` is stable for equal
 *  argument sets written with different key orders. Template variables
 *  (rakazo's time templates) are deliberately out of scope: literals only. */
function parseWatchToolArgs(raw: unknown): { args: Record<string, unknown> } | { error: string } {
	if (raw === undefined) return { args: {} };
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { error: "tool watch args must be a JSON object" };
	}
	if (!isJsonLiteral(raw, 0)) {
		return { error: "tool watch args must be plain JSON literals" };
	}
	const canonical = stableWatchStringify(raw);
	if (new TextEncoder().encode(canonical).byteLength > WATCH_TOOL_ARGS_MAX_BYTES) {
		return { error: "tool watch args are too large" };
	}
	return { args: JSON.parse(canonical) as Record<string, unknown> };
}

function parseWatchSpec(raw: unknown): { spec: WatchSpec } | { error: string } {
	if (!raw || typeof raw !== "object") return { error: "watch trigger needs a watch object" };
	const w = raw as Record<string, unknown>;
	if (w.kind === "files") {
		if (w.track !== undefined) {
			return { error: "tracked fields apply to a command, tool, or http watch (not files)" };
		}
		const paths = Array.isArray(w.paths)
			? w.paths.filter((p): p is string => typeof p === "string" && p.trim() !== "").slice(0, WATCH_MAX_PATHS)
			: [];
		if (paths.length === 0) return { error: "files watch needs at least one path" };
		return { spec: { kind: "files", paths } };
	}
	if (w.kind === "command") {
		if (typeof w.command !== "string" || !w.command.trim())
			return { error: "command watch needs a non-empty command" };
		const track = parseWatchTrack(w.track);
		if ("error" in track) return track;
		return {
			spec: {
				kind: "command",
				command: w.command,
				...(typeof w.cwd === "string" && w.cwd.trim() ? { cwd: w.cwd } : {}),
				...track,
			},
		};
	}
	if (w.kind === "tool") {
		if (typeof w.toolName !== "string" || !w.toolName.trim()) {
			return { error: "tool watch needs a non-empty tool name" };
		}
		const toolName = w.toolName.trim();
		if (toolName.length > 256) return { error: "tool watch tool name is too long" };
		const args = parseWatchToolArgs(w.args);
		if ("error" in args) return args;
		const track = parseWatchTrack(w.track);
		if ("error" in track) return track;
		return { spec: { kind: "tool", toolName, args: args.args, ...track } };
	}
	if (w.kind === "http") {
		if (typeof w.url !== "string") return { error: "http watch needs a url" };
		let url: URL;
		try {
			url = new URL(w.url);
		} catch {
			return { error: `http watch url is not a URL: ${w.url}` };
		}
		if (url.protocol !== "https:") return { error: "http watch requires an https URL" };
		if (url.username || url.password) return { error: "http watch URL must not carry credentials" };
		const track = parseWatchTrack(w.track);
		if ("error" in track) return track;
		return { spec: { kind: "http", url: url.toString(), ...track } };
	}
	return { error: `unknown watch kind "${String(w.kind)}" (expected files | command | tool | http)` };
}

/** Parse a `contains` phrase list (rakazo caps). Absent → no phrases. */
function parseEventContains(raw: unknown): { contains?: string[] } | { error: string } {
	if (raw === undefined) return {};
	if (!Array.isArray(raw)) return { error: "contains must be an array of phrases" };
	if (raw.length > ROUTINE_EVENT_CONTAINS_MAX) {
		return { error: `contains takes at most ${ROUTINE_EVENT_CONTAINS_MAX} phrases` };
	}
	const phrases: string[] = [];
	for (const item of raw) {
		if (typeof item !== "string" || !item.trim()) return { error: "contains phrases must be non-empty strings" };
		const phrase = item.trim();
		if (phrase.length > ROUTINE_EVENT_PHRASE_MAX_LENGTH) {
			return { error: `contains phrases are at most ${ROUTINE_EVENT_PHRASE_MAX_LENGTH} characters` };
		}
		phrases.push(phrase);
	}
	return phrases.length ? { contains: phrases } : {};
}

/**
 * Parse a `where` whole-value field map. `allowed` is the trigger's named
 * field set (chat/git), or null for webhook (fields come from the body —
 * any name but `__proto__` within the length cap).
 */
function parseEventWhere(
	raw: unknown,
	allowed: readonly string[] | null,
	kindLabel: string,
): { where?: Record<string, string[]> } | { error: string } {
	if (raw === undefined) return {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw))
		return { error: "where must be an object of field values" };
	const record = raw as Record<string, unknown>;
	const keys = Object.keys(record);
	if (keys.length > ROUTINE_EVENT_WHERE_MAX) return { error: `where takes at most ${ROUTINE_EVENT_WHERE_MAX} fields` };
	const where: Record<string, string[]> = {};
	for (const key of keys) {
		if (!key.trim() || key === "__proto__" || key.length > ROUTINE_EVENT_FIELD_MAX_LENGTH) {
			return { error: `where has an invalid field name "${key}"` };
		}
		if (allowed && !allowed.includes(key)) {
			return { error: `a ${kindLabel} event's fields are ${allowed.join(", ")} (not "${key}")` };
		}
		const values = record[key];
		if (!Array.isArray(values) || values.length === 0 || values.length > ROUTINE_EVENT_FIELD_VALUES_MAX) {
			return { error: `where.${key} must list 1 to ${ROUTINE_EVENT_FIELD_VALUES_MAX} values` };
		}
		const cleaned: string[] = [];
		for (const value of values) {
			if (typeof value !== "string" || !value.trim())
				return { error: `where.${key} values must be non-empty strings` };
			const trimmed = value.trim();
			if (trimmed.length > ROUTINE_EVENT_PHRASE_MAX_LENGTH) {
				return { error: `where.${key} values are at most ${ROUTINE_EVENT_PHRASE_MAX_LENGTH} characters` };
			}
			cleaned.push(trimmed);
		}
		where[key] = cleaned;
	}
	return Object.keys(where).length ? { where } : {};
}

/** A filter with no event trigger to hang on is an authoring error, never a
 *  silently-ignored condition (rakazo `routineEventFiltersIssue` parity). */
function rejectOrphanFilter(t: Record<string, unknown>, kind: string): string | null {
	return t.contains !== undefined || t.where !== undefined || t.regex !== undefined
		? `contains/regex/where need a chat, channel, mail, git or webhook trigger (not ${kind})`
		: null;
}

function parseEventWhole(raw: unknown, field: string, kindLabel: string): string | undefined | { error: string } {
	if (raw === undefined) return undefined;
	if (typeof raw !== "string" || !raw.trim()) return { error: `${kindLabel} ${field} must be a non-empty string` };
	const trimmed = raw.trim();
	if (trimmed.length > ROUTINE_EVENT_FIELD_MAX_LENGTH) {
		return { error: `${kindLabel} ${field} is at most ${ROUTINE_EVENT_FIELD_MAX_LENGTH} characters` };
	}
	return trimmed;
}

/** Parse a case-insensitive regex source, validating it compiles. */
function parseEventRegex(raw: unknown, kindLabel: string): { regex?: string } | { error: string } {
	if (raw === undefined) return {};
	if (typeof raw !== "string" || !raw.trim()) return { error: `${kindLabel} regex must be a non-empty string` };
	const regex = raw.trim();
	if (regex.length > ROUTINE_EVENT_REGEX_MAX_LENGTH) {
		return { error: `${kindLabel} regex is at most ${ROUTINE_EVENT_REGEX_MAX_LENGTH} characters` };
	}
	try {
		new RegExp(regex, "i");
	} catch {
		return { error: `${kindLabel} regex is not a valid regular expression` };
	}
	return { regex };
}

function parseChatTrigger(t: Record<string, unknown>): { trigger: ChatTrigger } | { error: string } {
	const fromBotId = parseEventWhole(t.fromBotId, "fromBotId", "chat");
	if (typeof fromBotId === "object") return fromBotId;
	const channel = parseEventWhole(t.channel, "channel", "chat");
	if (typeof channel === "object") return channel;
	const contains = parseEventContains(t.contains);
	if ("error" in contains) return contains;
	const where = parseEventWhere(t.where, CHAT_EVENT_FIELDS, "chat");
	if ("error" in where) return where;
	if (!fromBotId && !channel && !contains.contains && !where.where) {
		return { error: "chat trigger needs a bot, a channel, a keyword, or a field condition" };
	}
	return {
		trigger: {
			kind: "chat",
			...(fromBotId ? { fromBotId } : {}),
			...(channel ? { channel } : {}),
			...contains,
			...where,
		},
	};
}

function parseChannelTrigger(t: Record<string, unknown>): { trigger: ChannelTrigger } | { error: string } {
	const channel = parseEventWhole(t.channel, "channel", "channel");
	if (typeof channel === "object") return channel;
	const chat = parseEventWhole(t.chat, "chat", "channel");
	if (typeof chat === "object") return chat;
	const sender = parseEventWhole(t.sender, "sender", "channel");
	if (typeof sender === "object") return sender;
	const contains = parseEventContains(t.contains);
	if ("error" in contains) return contains;
	const regex = parseEventRegex(t.regex, "channel");
	if ("error" in regex) return regex;
	const where = parseEventWhere(t.where, CHANNEL_EVENT_FIELDS, "channel");
	if ("error" in where) return where;
	if (!channel && !chat && !sender && !contains.contains && !regex.regex && !where.where) {
		return { error: "channel trigger needs a channel, chat, sender, keyword, regex, or field condition" };
	}
	return {
		trigger: {
			kind: "channel",
			...(channel ? { channel } : {}),
			...(chat ? { chat } : {}),
			...(sender ? { sender } : {}),
			...contains,
			...regex,
			...where,
		},
	};
}

function parseMailTrigger(t: Record<string, unknown>): { trigger: MailTrigger } | { error: string } {
	const account = parseEventWhole(t.account, "account", "mail");
	if (typeof account === "object") return account;
	const from = parseEventWhole(t.from, "from", "mail");
	if (typeof from === "object") return from;
	const subject = parseEventWhole(t.subject, "subject", "mail");
	if (typeof subject === "object") return subject;
	const mailbox = parseEventWhole(t.mailbox, "mailbox", "mail");
	if (typeof mailbox === "object") return mailbox;
	const contains = parseEventContains(t.contains);
	if ("error" in contains) return contains;
	const regex = parseEventRegex(t.regex, "mail");
	if ("error" in regex) return regex;
	const where = parseEventWhere(t.where, MAIL_EVENT_FIELDS, "mail");
	if ("error" in where) return where;
	return {
		trigger: {
			kind: "mail",
			...(account ? { account } : {}),
			...(from ? { from } : {}),
			...(subject ? { subject } : {}),
			...(mailbox ? { mailbox } : {}),
			...contains,
			...regex,
			...where,
			everyMinutes: clampWatchEveryMinutes(t.everyMinutes),
		},
	};
}

function parseInboundEventTrigger(
	t: Record<string, unknown>,
	kind: "git" | "webhook",
): { trigger: GitTrigger | WebhookTrigger } | { error: string } {
	const contains = parseEventContains(t.contains);
	if ("error" in contains) return contains;
	const regex = parseEventRegex(t.regex, kind);
	if ("error" in regex) return regex;
	const where = parseEventWhere(t.where, kind === "git" ? GIT_EVENT_FIELDS : null, kind);
	if ("error" in where) return where;
	return { trigger: { kind, ...contains, ...regex, ...where } as GitTrigger | WebhookTrigger };
}

/**
 * Parse + validate a trigger list from any caller shape. Legacy records
 * carry a bare `schedule`; those wrap into one schedule trigger. Anything
 * malformed fails the whole list with a readable error — sanitize drops the
 * task, upsert rejects the write; a partially-valid task never persists.
 */
export function parseCronTriggers(rawTriggers: unknown, legacySchedule?: unknown): TriggerParse {
	const list: unknown[] | null = Array.isArray(rawTriggers)
		? rawTriggers
		: legacySchedule !== undefined && legacySchedule !== null
			? [{ kind: "schedule", schedule: legacySchedule }]
			: null;
	if (!list || list.length === 0) return { error: "at least one trigger is required" };
	const triggers: ScheduleTrigger[] = [];
	for (const item of list) {
		if (!item || typeof item !== "object") return { error: "each trigger must be an object" };
		const t = item as Record<string, unknown>;
		if (t.kind === "schedule") {
			const orphan = rejectOrphanFilter(t, "schedule");
			if (orphan) return { error: orphan };
			const rawSchedule = (t.schedule ?? {}) as Record<string, unknown>;
			const check = validateCronSchedule(rawSchedule);
			if (!check.ok) return { error: check.error ?? "invalid schedule trigger" };
			triggers.push({ kind: "schedule", schedule: sanitizeScheduleFields(rawSchedule) });
			continue;
		}
		if (t.kind === "watch") {
			const orphan = rejectOrphanFilter(t, "watch");
			if (orphan) return { error: orphan };
			const parsed = parseWatchSpec(t.watch);
			if ("error" in parsed) return { error: parsed.error };
			triggers.push({
				kind: "watch",
				watch: parsed.spec,
				everyMinutes: clampWatchEveryMinutes(t.everyMinutes),
				// Compat: first-batch `loud:false` meant "don't note" — the
				// same fact the renamed suppressNote:true now states.
				...(t.suppressNote === true || t.loud === false ? { suppressNote: true as const } : {}),
			});
			continue;
		}
		if (t.kind === "chat") {
			const parsed = parseChatTrigger(t);
			if ("error" in parsed) return { error: parsed.error };
			triggers.push(parsed.trigger);
			continue;
		}
		if (t.kind === "channel") {
			const parsed = parseChannelTrigger(t);
			if ("error" in parsed) return { error: parsed.error };
			triggers.push(parsed.trigger);
			continue;
		}
		if (t.kind === "mail") {
			const parsed = parseMailTrigger(t);
			if ("error" in parsed) return { error: parsed.error };
			triggers.push(parsed.trigger);
			continue;
		}
		if (t.kind === "git" || t.kind === "webhook") {
			// The firing surface is the daemon's loopback webhook endpoints
			// (webhook-server.ts), matched by webhookTriggerMatches/gitTriggerMatches.
			const parsed = parseInboundEventTrigger(t, t.kind);
			if ("error" in parsed) return { error: parsed.error };
			triggers.push(parsed.trigger);
			continue;
		}
		return {
			error: `unknown trigger kind "${String(t.kind)}" (expected schedule | watch | chat | channel | mail | git | webhook)`,
		};
	}
	// once rule: a one-off schedule trigger may not sit beside a second
	// schedule-type trigger (watch triggers may still coexist).
	const scheduleTriggers = triggers.filter(t => t.kind === "schedule");
	if (scheduleTriggers.length > 1 && scheduleTriggers.some(t => t.schedule.kind === "once")) {
		return { error: "a once schedule cannot be combined with another schedule trigger" };
	}
	return { triggers };
}

/** Config-root subdir for one cron file, resolved on every call so a
 *  relocated data root (PI_CONFIG_DIR, XDG, test isolation) is honored. */
function cronFile(name: string): string {
	return join(getConfigRootDir(), name);
}

export function cronStoragePath(): string {
	const dir = cronFile("crons.json");
	mkdirSync(dirname(dir), { recursive: true });
	return dir;
}

/** Persisted inbound-message dedupe store (channel replay + webhook deliveries). */
export function inboundSeenPath(): string {
	const file = cronFile("inbound-seen.json");
	mkdirSync(dirname(file), { recursive: true });
	return file;
}

export function loadCronTasks(): CronTask[] {
	try {
		const raw = readFileSync(cronStoragePath(), "utf8");
		const parsed = JSON.parse(raw) as { tasks?: CronTask[] };
		if (!Array.isArray(parsed.tasks)) return [];
		return parsed.tasks.map(sanitizeCronTask).filter((t): t is CronTask => t !== null);
	} catch {
		return [];
	}
}

export function saveCronTasks(tasks: CronTask[]): void {
	// Write-back convergence: only `triggers` persists; a stray legacy
	// `schedule` key on an in-memory object never reaches disk again.
	const persistable = tasks.map(task => {
		const { schedule: _legacy, ...rest } = task as CronTask & { schedule?: unknown };
		return rest;
	});
	writeFileSync(cronStoragePath(), JSON.stringify({ tasks: persistable }, null, 2), "utf8");
}

/** Persist run history (bounded): crons.runs.json, newest 100 runs. */
export function loadCronRuns(): CronRun[] {
	try {
		const raw = readFileSync(cronFile("crons.runs.json"), "utf8");
		const parsed = JSON.parse(raw) as { runs?: CronRun[] };
		if (!Array.isArray(parsed.runs)) return [];
		return parsed.runs;
	} catch {
		return [];
	}
}

export function saveCronRuns(runs: CronRun[]): void {
	const bounded = runs.slice(-100);
	writeFileSync(cronFile("crons.runs.json"), JSON.stringify({ runs: bounded }, null, 2));
}

export interface CronPendingOrigin {
	label: string;
	note?: string;
	promptExtra?: string;
	eventPayload?: Record<string, unknown>;
}

/** Persist inbound deliveries queued while a routine is already running. */
export function loadCronPendingRuns(): Record<string, CronPendingOrigin[]> {
	try {
		const raw = readFileSync(cronFile("crons.pending.json"), "utf8");
		const parsed = JSON.parse(raw) as { pending?: Record<string, CronPendingOrigin[]> };
		if (!parsed.pending || typeof parsed.pending !== "object" || Array.isArray(parsed.pending)) return {};
		const out: Record<string, CronPendingOrigin[]> = {};
		for (const [taskId, queue] of Object.entries(parsed.pending)) {
			if (!Array.isArray(queue)) continue;
			out[taskId] = queue.filter(
				(item): item is CronPendingOrigin =>
					!!item && typeof item === "object" && typeof (item as CronPendingOrigin).label === "string",
			);
		}
		return out;
	} catch {
		return {};
	}
}

export function saveCronPendingRuns(pending: Record<string, CronPendingOrigin[]>): void {
	writeFileSync(cronFile("crons.pending.json"), JSON.stringify({ pending }, null, 2));
}

function sanitizeCronTask(t: unknown): CronTask | null {
	if (!t || typeof t !== "object") return null;
	const o = t as Record<string, unknown>;
	if (typeof o.id !== "string" || typeof o.name !== "string" || typeof o.prompt !== "string") return null;
	// Triggers are the persisted shape; a legacy bare `schedule` wraps into
	// one schedule trigger on read and is never written back. Unknown
	// trigger kinds drop the whole task (with a warning) rather than
	// silently re-arming a different task than the record describes.
	const parsed = parseCronTriggers(o.triggers, o.schedule);
	if ("error" in parsed) {
		console.warn(`[crons] dropping task ${o.id}: ${parsed.error}`);
		return null;
	}
	// endsAt present-but-invalid drops the whole task (same rule as a bad
	// trigger list): a silently ignored end bound would resurrect a routine
	// the record meant to stop.
	let endsAt: number | undefined;
	if (o.endsAt !== undefined) {
		if (typeof o.endsAt !== "number" || !Number.isFinite(o.endsAt) || o.endsAt <= 0) {
			console.warn(`[crons] dropping task ${o.id}: invalid endsAt`);
			return null;
		}
		endsAt = o.endsAt;
	}
	return {
		id: o.id,
		name: o.name,
		enabled: o.enabled !== false,
		triggers: parsed.triggers,
		...(endsAt !== undefined ? { endsAt } : {}),
		prompt: o.prompt,
		cwd: typeof o.cwd === "string" ? o.cwd : process.cwd(),
		model: typeof o.model === "string" && o.model ? o.model : undefined,
		// This whitelist is what a restart reads back through, so an owner
		// dropped here would turn a bot's routine into an anonymous session
		// after the first restart — silently, and only on a reloaded profile.
		botId: typeof o.botId === "string" && o.botId ? o.botId : undefined,
		// The destination survives restart too (#W270): a target dropped here
		// would silently re-home every occurrence to a fresh session — and
		// made group-delete routine disabling blind after a restart.
		target: sanitizeTarget(o.target),
		create: sanitizeCreateSpec(o.create),
		thinkingLevel: ["default", "low", "medium", "high"].includes(o.thinkingLevel as string)
			? (o.thinkingLevel as CronTask["thinkingLevel"])
			: undefined,
		silent: o.silent === true ? true : undefined,
		preflight: sanitizePreflight(o.preflight),
		state: (() => {
			const st = (o.state ?? {}) as Record<string, unknown>;
			return {
				createdAt: typeof st.createdAt === "number" ? st.createdAt : Date.now(),
				lastRunAt: typeof st.lastRunAt === "number" ? (st.lastRunAt as number) : undefined,
				lastStatus: typeof st.lastStatus === "string" ? (st.lastStatus as CronStatus) : undefined,
				lastError: typeof st.lastError === "string" ? (st.lastError as string) : undefined,
				lastSessionId: typeof st.lastSessionId === "string" ? (st.lastSessionId as string) : undefined,
				lastResult: typeof st.lastResult === "string" ? (st.lastResult as string) : undefined,
				nextRunAt: typeof st.nextRunAt === "number" ? (st.nextRunAt as number) : undefined,
				lastChatFireAt: typeof st.lastChatFireAt === "number" ? (st.lastChatFireAt as number) : undefined,
				watch: sanitizeWatchState(st.watch),
				mail: sanitizeMailState(st.mail),
				...(st.preflightState !== undefined && isJsonLiteral(st.preflightState, 0)
					? { preflightState: st.preflightState }
					: {}),
			};
		})(),
	};
}

export function sanitizePreflight(raw: unknown): CronPreflight | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const p = raw as Record<string, unknown>;
	if (typeof p.command !== "string" || !p.command.trim()) return undefined;
	const command = p.command.trim();
	if (command.length > PREFLIGHT_MAX_COMMAND_LENGTH) return undefined;
	const mode = p.mode === "only" ? "only" : "gate";
	const timeoutMs =
		typeof p.timeoutMs === "number" && Number.isFinite(p.timeoutMs)
			? Math.min(PREFLIGHT_TIMEOUT_MAX_MS, Math.max(PREFLIGHT_TIMEOUT_MIN_MS, Math.round(p.timeoutMs)))
			: undefined;
	return {
		command,
		...(mode === "only" ? { mode: "only" } : { mode: "gate" }),
		...(timeoutMs !== undefined ? { timeoutMs } : {}),
	};
}

export function validatePreflight(raw: unknown): { ok: boolean; error?: string } {
	if (raw === undefined || raw === null) return { ok: true };
	if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "preflight must be an object" };
	const p = raw as Record<string, unknown>;
	if (typeof p.command !== "string" || !p.command.trim()) {
		return { ok: false, error: "preflight.command required" };
	}
	if (p.command.trim().length > PREFLIGHT_MAX_COMMAND_LENGTH) {
		return { ok: false, error: `preflight.command too long (> ${PREFLIGHT_MAX_COMMAND_LENGTH})` };
	}
	if (p.mode !== undefined && p.mode !== "gate" && p.mode !== "only") {
		return { ok: false, error: "preflight.mode must be gate | only" };
	}
	if (
		p.timeoutMs !== undefined &&
		(typeof p.timeoutMs !== "number" || !Number.isFinite(p.timeoutMs) || p.timeoutMs <= 0)
	) {
		return { ok: false, error: "preflight.timeoutMs must be a positive number" };
	}
	return { ok: true };
}

/** Well-formed targets only (same shape rules as validateCronTask). */
function sanitizeTarget(raw: unknown): ScheduleTarget | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const t = raw as Record<string, unknown>;
	if (t.kind === "session") {
		return typeof t.sessionId === "string" && t.sessionId.trim()
			? { kind: "session", sessionId: t.sessionId }
			: undefined;
	}
	if (t.kind === "new_once") {
		return {
			kind: "new_once",
			...(typeof t.createdSessionId === "string" ? { createdSessionId: t.createdSessionId } : {}),
		};
	}
	return t.kind === "new" ? { kind: "new" } : undefined;
}

function sanitizeCreateSpec(raw: unknown): ScheduleCreateSpec | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const c = raw as Record<string, unknown>;
	const spec: ScheduleCreateSpec = {
		...(typeof c.cwd === "string" && c.cwd ? { cwd: c.cwd } : {}),
		...(typeof c.model === "string" && c.model ? { model: c.model } : {}),
		...(c.thinkingLevel === "low" || c.thinkingLevel === "medium" || c.thinkingLevel === "high"
			? { thinkingLevel: c.thinkingLevel }
			: {}),
		...(typeof c.botId === "string" && c.botId ? { botId: c.botId } : {}),
	};
	return Object.keys(spec).length ? spec : undefined;
}

/** Tracked-item caps for persisted watch state (rakazo parity): past this
 *  many items a reading keeps only its fingerprint. */
export const WATCH_MAX_TRACKED_ENTRIES = 2_000;
const WATCH_ENTRY_SIGNATURE_MAX_LENGTH = 4_096;

function sanitizeWatchState(raw: unknown): Record<string, WatchCheckState> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, WatchCheckState> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!value || typeof value !== "object") continue;
		const w = value as Record<string, unknown>;
		const entry: WatchCheckState = {};
		if (typeof w.fingerprint === "string") entry.fingerprint = w.fingerprint;
		if (w.entries && typeof w.entries === "object" && !Array.isArray(w.entries)) {
			const entries: Record<string, string> = {};
			for (const [id, sig] of Object.entries(w.entries as Record<string, unknown>)) {
				if (typeof sig !== "string" || sig.length > WATCH_ENTRY_SIGNATURE_MAX_LENGTH) continue;
				entries[id] = sig;
				if (Object.keys(entries).length >= WATCH_MAX_TRACKED_ENTRIES) break;
			}
			if (Object.keys(entries).length > 0) entry.entries = entries;
		}
		if (typeof w.lastCheckedAt === "number") entry.lastCheckedAt = w.lastCheckedAt;
		if (typeof w.lastError === "string") entry.lastError = w.lastError;
		if (w.files && typeof w.files === "object" && !Array.isArray(w.files)) {
			const files: Record<string, { size: number; mtimeMs: number }> = {};
			for (const [path, fv] of Object.entries(w.files as Record<string, unknown>)) {
				if (!fv || typeof fv !== "object") continue;
				const f = fv as Record<string, unknown>;
				if (typeof f.size === "number" && typeof f.mtimeMs === "number") {
					files[path] = { size: f.size, mtimeMs: f.mtimeMs };
				}
			}
			if (Object.keys(files).length > 0) entry.files = files;
		}
		out[key] = entry;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

const MAIL_SEEN_MAX_STREAMS = 64;

function sanitizeMailState(raw: unknown): Record<string, MailCheckState> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, MailCheckState> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!value || typeof value !== "object") continue;
		const m = value as Record<string, unknown>;
		const entry: MailCheckState = {};
		if (m.seen && typeof m.seen === "object" && !Array.isArray(m.seen)) {
			const seen: Record<string, number> = {};
			for (const [stream, uid] of Object.entries(m.seen as Record<string, unknown>)) {
				if (typeof uid !== "number" || !Number.isFinite(uid) || uid < 0) continue;
				seen[stream] = uid;
				if (Object.keys(seen).length >= MAIL_SEEN_MAX_STREAMS) break;
			}
			if (Object.keys(seen).length > 0) entry.seen = seen;
		}
		if (typeof m.lastCheckedAt === "number") entry.lastCheckedAt = m.lastCheckedAt;
		if (typeof m.lastError === "string") entry.lastError = m.lastError;
		out[key] = entry;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

const CRON_DOW_NAMES: Record<string, number> = {
	sun: 0,
	sunday: 0,
	mon: 1,
	monday: 1,
	tue: 2,
	tuesday: 2,
	wed: 3,
	wednesday: 3,
	thu: 4,
	thursday: 4,
	fri: 5,
	friday: 5,
	sat: 6,
	saturday: 6,
};

const CRON_MONTH_NAMES: Record<string, number> = {
	jan: 1,
	january: 1,
	feb: 2,
	february: 2,
	mar: 3,
	march: 3,
	apr: 4,
	april: 4,
	may: 5,
	jun: 6,
	june: 6,
	jul: 7,
	july: 7,
	aug: 8,
	august: 8,
	sep: 9,
	sept: 9,
	september: 9,
	oct: 10,
	october: 10,
	nov: 11,
	november: 11,
	dec: 12,
	december: 12,
};

function parseCronAtom(token: string, names?: Record<string, number>): number | null {
	if (/^\d+$/.test(token)) return Number(token);
	if (!names) return null;
	const named = names[token.toLowerCase()];
	return named === undefined ? null : named;
}

/**
 * Parse one cron field. `null` means wildcard (`*`); `undefined` means the
 * token is not a supported field expression.
 */
export function parseCronField(
	part: string,
	min: number,
	max: number,
	names?: Record<string, number>,
): number[] | null | undefined {
	if (part === "*") return null;
	const stepMatch = /^\*\/(\d+)$/.exec(part);
	if (stepMatch) {
		const step = Number(stepMatch[1]);
		if (!Number.isInteger(step) || step <= 0) return undefined;
		const values: number[] = [];
		for (let value = min; value <= max; value += step) values.push(value);
		return values.length > 0 ? values : undefined;
	}
	const rangeMatch = /^([A-Za-z]+|\d+)-([A-Za-z]+|\d+)$/.exec(part);
	if (rangeMatch) {
		const start = parseCronAtom(rangeMatch[1]!, names);
		const end = parseCronAtom(rangeMatch[2]!, names);
		if (start === null || end === null || start < min || end > max || end < start) return undefined;
		return Array.from({ length: end - start + 1 }, (_, i) => start + i);
	}
	if (part.includes(",")) {
		const values: number[] = [];
		for (const token of part.split(",")) {
			const value = parseCronAtom(token, names);
			if (value === null || value < min || value > max) return undefined;
			values.push(value);
		}
		return values.length > 0 ? values : undefined;
	}
	const single = parseCronAtom(part, names);
	if (single === null || single < min || single > max) return undefined;
	return [single];
}

export function parseCronExpression(expr: string): { ok: true } | { ok: false; error: string } {
	const fields = expr.trim().split(/\s+/);
	if (fields.length !== 5) return { ok: false, error: "cron expression must have 5 fields (min hour dom mon dow)" };
	const parsed = [
		parseCronField(fields[0]!, 0, 59),
		parseCronField(fields[1]!, 0, 23),
		parseCronField(fields[2]!, 1, 31),
		parseCronField(fields[3]!, 1, 12, CRON_MONTH_NAMES),
		parseCronField(fields[4]!, 0, 6, CRON_DOW_NAMES),
	];
	if (parsed.some(field => field === undefined)) {
		return { ok: false, error: `unsupported cron expression "${expr.trim()}"` };
	}
	return { ok: true };
}

export function validateCronSchedule(s: unknown): { ok: boolean; error?: string } {
	if (!s || typeof s !== "object") return { ok: false, error: "schedule required" };
	const kind = (s as Record<string, unknown>).kind;
	if (typeof kind !== "string" || !["once", "daily", "weekly", "monthly", "cron"].includes(kind)) {
		return { ok: false, error: `schedule.kind must be once|daily|weekly|monthly|cron` };
	}
	const o = s as Record<string, unknown>;
	if (kind === "once" && typeof o.date !== "string")
		return { ok: false, error: "once schedule needs date (YYYY-MM-DD)" };
	if (kind === "daily") {
		const times = Array.isArray(o.times) && o.times.length > 0 ? o.times : o.time ? [o.time] : null;
		if (!times || times.some(x => !parseTime(x as string))) {
			return { ok: false, error: "daily schedule needs time(s) (HH:mm)" };
		}
	}
	// `cron` carries a 5-field expression instead of a wall-clock time, so it
	// must not fall into the time-bearing branch below (issue #31: every
	// cron-expression upsert was rejected with "schedule needs time (HH:mm)"
	// even though the expression was valid).
	if (kind === "cron") {
		if (typeof o.cron !== "string" || !o.cron.trim()) {
			return { ok: false, error: "cron schedule needs cron expression" };
		}
		const parsed = parseCronExpression(o.cron);
		if (!parsed.ok) return parsed;
	} else if (kind !== "once" && kind !== "daily" && typeof o.time !== "string") {
		return { ok: false, error: "schedule needs time (HH:mm)" };
	}
	if (kind === "weekly" && !Array.isArray(o.weekdays)) return { ok: false, error: "weekly schedule needs weekdays" };
	if (kind === "monthly" && typeof o.dayOfMonth !== "number") {
		return { ok: false, error: "monthly schedule needs dayOfMonth" };
	}
	if (typeof o.timezone === "string" && o.timezone && !isValidTimeZone(o.timezone)) {
		return { ok: false, error: `unknown timezone "${o.timezone}"` };
	}
	return { ok: true };
}

export function validateCronTask(t: unknown): { ok: boolean; error?: string } {
	if (!t || typeof t !== "object") return { ok: false, error: "task required" };
	const o = t as Record<string, unknown>;
	if (typeof o.name !== "string" || !o.name.trim()) return { ok: false, error: "name required" };
	const pfCheck = validatePreflight(o.preflight);
	if (!pfCheck.ok) return pfCheck;
	const shellOnly = sanitizePreflight(o.preflight)?.mode === "only";
	if (!shellOnly && (typeof o.prompt !== "string" || !o.prompt.trim())) {
		return { ok: false, error: "prompt required" };
	}
	if (typeof o.prompt === "string" && o.prompt.length > MAX_PROMPT) {
		return { ok: false, error: `prompt too long (> ${MAX_PROMPT})` };
	}
	// A destination is optional (an older record has none), but a malformed one is
	// refused rather than stored: a task whose target cannot be read would run
	// somewhere the editor never showed.
	if (o.target !== undefined) {
		const target = o.target as Record<string, unknown>;
		const kind = target.kind;
		if (kind !== "session" && kind !== "new_once" && kind !== "new") {
			return { ok: false, error: "target.kind must be session | new_once | new" };
		}
		if (kind === "session" && (typeof target.sessionId !== "string" || !target.sessionId.trim())) {
			return { ok: false, error: "target.sessionId required for a session target" };
		}
		if (kind === "new_once" && target.createdSessionId !== undefined && typeof target.createdSessionId !== "string") {
			return { ok: false, error: "target.createdSessionId must be a string" };
		}
	}
	// Triggers are the persisted shape; a caller still sending the legacy
	// bare `schedule` is accepted and normalized at merge time (same
	// migration as the read path), so older clients keep working.
	const parsed = parseCronTriggers(o.triggers, o.schedule);
	if ("error" in parsed) return { ok: false, error: parsed.error };
	if (o.endsAt !== undefined && (typeof o.endsAt !== "number" || !Number.isFinite(o.endsAt) || o.endsAt <= 0)) {
		return { ok: false, error: "endsAt must be a positive epoch-ms timestamp" };
	}
	return { ok: true };
}

/**
 * Create/merge path shared by the daemon and collab-host cron.upsert RPCs.
 * NEW tasks use an explicit field whitelist — `model`/`thinkingLevel` must
 * be carried here or the editor's selections are silently dropped on
 * create; edits spread-merge over the stored task. `nextRunAt` is
 * recomputed from `now` (cleared when disabled).
 */
export function mergeCronTask(existing: CronTask | undefined, t: CronTask, now: number, defaultCwd: string): CronTask {
	// Normalize the incoming trigger list (legacy bare `schedule` wraps into
	// one schedule trigger; invalid input was already rejected by
	// validateCronTask upstream, so a parse failure here keeps the stored
	// triggers rather than arming an empty task).
	const incoming = t as CronTask & { schedule?: unknown };
	const parsedIncoming = parseCronTriggers(incoming.triggers, incoming.schedule);
	const incomingTriggers = "triggers" in parsedIncoming ? parsedIncoming.triggers : undefined;
	const merged: CronTask = existing
		? { ...existing, ...t, state: { ...existing.state, ...t.state } }
		: {
				// `_` is allowed (issue #31): externally-written crons.json uses
				// ids like `cron_za3ejcxj`, and silently rewriting them broke
				// the file↔UI correspondence.
				id: t.id && /^[a-z0-9_-]+$/i.test(t.id) ? t.id : `cron-${now.toString(36)}`,
				name: t.name,
				enabled: t.enabled !== false,
				triggers: incomingTriggers ?? [],
				endsAt: t.endsAt,
				prompt: t.prompt,
				cwd: t.cwd || defaultCwd,
				model: t.model,
				thinkingLevel: t.thinkingLevel,
				// The destination is part of the task's identity, so a create must
				// carry it: dropping it would turn "keep adding turns to this chat"
				// into "a new anonymous session every run".
				target: t.target,
				create: t.create,
				// `undefined` rather than an absent key: the editor sends the whole
				// task, and a create that dropped this would lose the owner.
				botId: t.botId,
				// Absent rather than false, so an existing record that never had
				// the field does not gain one on every save.
				silent: t.silent === true ? true : undefined,
				preflight: sanitizePreflight(t.preflight),
				state: { ...t.state, createdAt: now },
			};
	if ("preflight" in t) {
		merged.preflight = sanitizePreflight(t.preflight);
	}
	if (typeof merged.prompt !== "string") merged.prompt = "";
	if (incomingTriggers) merged.triggers = incomingTriggers;
	else if (existing) merged.triggers = existing.triggers;
	// Write-back convergence: a legacy `schedule` key carried in by the
	// spread above never survives a merge.
	delete (merged as { schedule?: unknown }).schedule;
	merged.state.nextRunAt = merged.enabled ? (computeNextRun(merged, now) ?? undefined) : undefined;
	return merged;
}

function parseTime(time: string): { h: number; m: number } | null {
	const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
	if (!match) return null;
	const h = Number(match[1]);
	const min = Number(match[2]);
	if (h < 0 || h > 23 || min < 0 || min > 59) return null;
	return { h, m: min };
}

/* ── Timezone helpers (DST-safe wall-clock ↔ epoch) ──────────────────── */

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function zonedFormat(tz: string): Intl.DateTimeFormat {
	let f = dtfCache.get(tz);
	if (!f) {
		f = new Intl.DateTimeFormat("en-US", {
			timeZone: tz,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hourCycle: "h23",
		});
		dtfCache.set(tz, f);
	}
	return f;
}

const validTzCache = new Map<string, boolean>();

/** True when the string is a timezone Intl can schedule in. */
export function isValidTimeZone(tz: string): boolean {
	const cached = validTzCache.get(tz);
	if (cached !== undefined) return cached;
	let ok = false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: tz });
		ok = true;
	} catch {
		ok = false;
	}
	validTzCache.set(tz, ok);
	return ok;
}

interface CalendarDay {
	y: number;
	m: number;
	d: number;
	dow: number;
}

/** Wall-clock Y/M/D + weekday of `at` in `tz` (host-local when undefined). */
function zonedDayParts(at: number, tz: string | undefined): CalendarDay {
	if (!tz) {
		const d = new Date(at);
		return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), dow: d.getDay() };
	}
	let y = 1970;
	let m = 1;
	let d = 1;
	for (const p of zonedFormat(tz).formatToParts(at)) {
		if (p.type === "year") y = Number(p.value);
		else if (p.type === "month") m = Number(p.value);
		else if (p.type === "day") d = Number(p.value);
	}
	// Weekday of the calendar date — zone-independent by definition.
	const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
	return { y, m, d, dow };
}

/** Offset (ms east of UTC) of `tz` at `epoch`, from its formatted wall clock. */
function zonedOffsetMs(epoch: number, tz: string): number {
	const second = Math.floor(epoch / 1000) * 1000;
	let y = 1970;
	let mo = 1;
	let d = 1;
	let h = 0;
	let mi = 0;
	let s = 0;
	for (const p of zonedFormat(tz).formatToParts(second)) {
		if (p.type === "year") y = Number(p.value);
		else if (p.type === "month") mo = Number(p.value);
		else if (p.type === "day") d = Number(p.value);
		else if (p.type === "hour") h = Number(p.value);
		else if (p.type === "minute") mi = Number(p.value);
		else if (p.type === "second") s = Number(p.value);
	}
	return Date.UTC(y, mo - 1, d, h, mi, s) - second;
}

/** Epoch ms of wall-clock Y-M-D h:mm in `tz` (host-local when undefined).
 *  Two-step offset correction survives DST transitions; wall times inside
 *  a spring-forward gap resolve to the nearest forward instant. */
function zonedTimeToEpoch(y: number, m: number, d: number, h: number, min: number, tz: string | undefined): number {
	if (!tz) return new Date(y, m - 1, d, h, min).getTime();
	const guess = Date.UTC(y, m - 1, d, h, min);
	const off1 = zonedOffsetMs(guess, tz);
	let at = guess - off1;
	const off2 = zonedOffsetMs(at, tz);
	if (off2 !== off1) at = guess - off2;
	return at;
}

/** Calendar day `i` days after the anchor day — a pure date computation
 *  (Date.UTC arithmetic), so day walks never repeat or skip around DST. */
function calendarDay(anchor: CalendarDay, i: number): CalendarDay {
	const t = new Date(Date.UTC(anchor.y, anchor.m - 1, anchor.d + i));
	return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), dow: t.getUTCDay() };
}

/* ── Next-run computation ───────────────────────────────────────────── */

/** Next run (epoch ms) after `from` across every schedule-type trigger;
 *  null when none of them ever fires again. Watch triggers carry no
 *  computable next time and never contribute. */
export function computeNextRun(task: Pick<CronTask, "triggers" | "endsAt">, from: number): number | null {
	let best: number | null = null;
	for (const trigger of task.triggers ?? []) {
		if (trigger.kind !== "schedule") continue;
		const raw = computeNextRunRaw(trigger.schedule, from);
		if (raw === null) continue;
		const at = constrainToIdleWindow(raw, trigger.schedule.idleWindow, from, trigger.schedule.timezone);
		if (best === null || at < best) best = at;
	}
	// Ended tasks never fire again: a next time past endsAt is no next time.
	if (best !== null && task.endsAt !== undefined && best > task.endsAt) return null;
	return best;
}

/** Whether the task's end bound has passed (distinct from disabled). */
export function isCronTaskEnded(task: Pick<CronTask, "endsAt">, now: number): boolean {
	return task.endsAt !== undefined && now > task.endsAt;
}

function computeNextRunRaw(s: CronSchedule, from: number): number | null {
	const tz = s.timezone && isValidTimeZone(s.timezone) ? s.timezone : undefined;
	if (s.kind === "once") {
		if (!s.date) return null;
		const dm = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s.date);
		const tm = parseTime(s.time ?? "00:00");
		if (!dm || !tm) return null;
		const target = zonedTimeToEpoch(Number(dm[1]), Number(dm[2]), Number(dm[3]), tm.h, tm.m, tz);
		return target > from ? target : null;
	}
	if (s.kind === "daily") {
		// Daily tasks fire at every configured time.
		const times = (s.times?.length ? s.times : s.time ? [s.time] : [])
			.map(parseTime)
			.filter((x): x is { h: number; m: number } => x !== null);
		if (times.length === 0) return null;
		const anchor = zonedDayParts(from, tz);
		for (let i = 0; i < 32; i++) {
			const day = calendarDay(anchor, i);
			for (const { h, m } of times) {
				const at = zonedTimeToEpoch(day.y, day.m, day.d, h, m, tz);
				if (at > from) return at;
			}
		}
		return null;
	}
	if (s.kind === "weekly") {
		const t = parseTime(s.time ?? "");
		if (!t || !Array.isArray(s.weekdays)) return null;
		const days = new Set(s.weekdays);
		const anchor = zonedDayParts(from, tz);
		for (let i = 0; i < 14; i++) {
			const day = calendarDay(anchor, i);
			if (days.has(day.dow)) {
				const at = zonedTimeToEpoch(day.y, day.m, day.d, t.h, t.m, tz);
				if (at > from) return at;
			}
		}
		return null;
	}
	if (s.kind === "monthly") {
		const t = parseTime(s.time ?? "");
		if (!t || typeof s.dayOfMonth !== "number") return null;
		const anchor = zonedDayParts(from, tz);
		for (let i = 0; i < 62; i++) {
			const day = calendarDay(anchor, i);
			if (day.d === s.dayOfMonth) {
				const at = zonedTimeToEpoch(day.y, day.m, day.d, t.h, t.m, tz);
				if (at > from) return at;
			}
		}
		return null;
	}
	if (s.kind === "cron") {
		// Minimal 5-field cron (min hour dom mon dow) — enough for the
		// common agent schedules. Unknown tokens are rejected at upsert
		// and never treated as wildcards. Expanded per calendar day in the
		// task's timezone (Vixie dom/dow AND/OR semantics preserved).
		const expr = (s.cron ?? "").trim().split(/\s+/);
		if (expr.length !== 5) return null;
		const mins = parseCronField(expr[0]!, 0, 59);
		const hours = parseCronField(expr[1]!, 0, 23);
		const doms = parseCronField(expr[2]!, 1, 31);
		const months = parseCronField(expr[3]!, 1, 12, CRON_MONTH_NAMES);
		const dows = parseCronField(expr[4]!, 0, 6, CRON_DOW_NAMES);
		if (
			mins === undefined ||
			hours === undefined ||
			doms === undefined ||
			months === undefined ||
			dows === undefined
		) {
			return null;
		}
		const allHours = Array.from({ length: 24 }, (_, i) => i);
		const allMins = Array.from({ length: 60 }, (_, i) => i);
		const anchor = zonedDayParts(from, tz);
		// Up to 4 years of days: Feb-29-only crons legitimately skip three.
		for (let i = 0; i < 1461; i++) {
			const day = calendarDay(anchor, i);
			if (months && !months.includes(day.m)) continue;
			const dowMatch = !dows || dows.includes(day.dow);
			const domMatch = !doms || doms.includes(day.d);
			// Vixie semantics: when BOTH dom and dow are constrained they
			// AND; a wildcard on either side turns it into OR.
			const dayMatch = !doms || !dows ? domMatch || dowMatch : domMatch && dowMatch;
			if (!dayMatch) continue;
			for (const h of hours ?? allHours) {
				for (const m of mins ?? allMins) {
					const at = zonedTimeToEpoch(day.y, day.m, day.d, h, m, tz);
					if (at > from) return at;
				}
			}
		}
		return null;
	}
	return null;
}

/**
 * Defer a due run into the task's idle window (闲时任务, proma
 * activeWindow parity): runs outside the window move to the window's
 * start — today if it hasn't opened yet, otherwise the next occurrence.
 * A window crossing midnight (22:00–08:00) is two intervals (start→24:00
 * and 00:00→end). No window → unchanged. Window times are wall-clock in
 * the schedule's timezone (host-local when undefined).
 */
export function constrainToIdleWindow(
	at: number,
	window: CronSchedule["idleWindow"] | undefined,
	from: number,
	tz?: string,
): number {
	if (!window) return at;
	const start = parseTime(window.start);
	const end = parseTime(window.end);
	if (!start || !end) return at;
	const atDay = zonedDayParts(at, tz);
	const startMs = zonedTimeToEpoch(atDay.y, atDay.m, atDay.d, start.h, start.m, tz);
	const endMs = zonedTimeToEpoch(atDay.y, atDay.m, atDay.d, end.h, end.m, tz);
	if (startMs <= endMs) {
		// Same-day window (09:00–18:00).
		if (at < startMs) return startMs;
		if (at <= endMs) return at;
		const nextDay = calendarDay(atDay, 1);
		return zonedTimeToEpoch(nextDay.y, nextDay.m, nextDay.d, start.h, start.m, tz);
	}
	// Crosses midnight (22:00–08:00).
	if (at >= startMs) return at; // 22:00–24:00 leg
	if (at <= endMs) return at; // 00:00–08:00 leg
	// In the daytime gap: the nearest window start measured from `from`
	// (today's opening if still ahead, else tomorrow's) — anchoring on
	// `at`'s date would skip a same-day opening that is closer.
	const fromDay = zonedDayParts(from, tz);
	const fromStartMs = zonedTimeToEpoch(fromDay.y, fromDay.m, fromDay.d, start.h, start.m, tz);
	if (fromStartMs > from) return fromStartMs;
	const nextDay = calendarDay(fromDay, 1);
	return zonedTimeToEpoch(nextDay.y, nextDay.m, nextDay.d, start.h, start.m, tz);
}

/** Next `count` fire times after `from` (epoch ms, ascending) — backs the
 *  cron.nextRuns RPC so clients preview the daemon's own parser (timezone
 *  + idle-window semantics included) instead of forking it. */
export function nextCronScheduleRuns(schedule: CronSchedule, from: number, count: number): number[] {
	const out: number[] = [];
	let cursor = from;
	const probe: Pick<CronTask, "triggers"> = { triggers: [{ kind: "schedule", schedule }] };
	for (let i = 0; i < 2000 && out.length < count; i++) {
		const next = computeNextRun(probe, cursor);
		if (next === null) break;
		out.push(next);
		cursor = next + 1;
	}
	return out;
}

/* ── Watch checks ─────────────────────────────────────────────────────── */

/** Command-watch execution bound (spec: the exec default; a watch check
 *  must never pin the scanner). */
export const WATCH_COMMAND_TIMEOUT_MS = 30_000;
const WATCH_HTTP_TIMEOUT_MS = 10_000;
const WATCH_HASH_INPUT_CAP = 1_000_000;

export function hashWatchText(text: string): string {
	return createHash("sha256").update(text.slice(0, WATCH_HASH_INPUT_CAP)).digest("hex").slice(0, 16);
}

/** JSON with sorted keys, so the same data always fingerprints the same
 *  (rakazo `stableStringify` parity). */
export function stableWatchStringify(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableWatchStringify).join(",")}]`;
	if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		return `{${Object.keys(record)
			.sort()
			.map(key => `${JSON.stringify(key)}:${stableWatchStringify(record[key])}`)
			.join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

/** Marks a tracked-item signature, so a note can name items by title. */
const WATCH_ITEM_SIGNATURE = "item:";
const WATCH_TITLE_FIELDS = ["name", "title", "subject", "summary", "filename", "snippet"];
const WATCH_ITEM_LISTED_MAX = 20;

interface TrackedReading {
	fingerprint: string;
	/** identity → signature; absent past {@link WATCH_MAX_TRACKED_ENTRIES}. */
	entries?: Record<string, string>;
	/** Every object that carried the identity field. */
	count: number;
}

/**
 * The items in a JSON result, compared by the tracked fields only
 * (rakazo `readJsonItems` parity, minus its secret redaction/filter —
 * neither exists on this watch surface): every object anywhere in the
 * result carrying the first track field is an item; that field is its
 * identity, the rest decide whether it was updated. Repeated identities
 * keep every occurrence's values, independent of order.
 */
function readTrackedItems(data: unknown, track: readonly string[]): TrackedReading {
	const [identity, ...fields] = track;
	const items = new Map<string, { fields: string[]; titles: string[] }>();
	let count = 0;
	const visit = (value: unknown): void => {
		if (Array.isArray(value)) {
			for (const item of value) visit(item);
			return;
		}
		if (!value || typeof value !== "object") return;
		const record = value as Record<string, unknown>;
		const id = identity ? record[identity] : undefined;
		if (typeof id === "string" || typeof id === "number") {
			const key = String(id);
			const item = items.get(key) ?? { fields: [], titles: [] };
			item.fields.push(stableWatchStringify(fields.map(field => record[field] ?? null)));
			const titleField = WATCH_TITLE_FIELDS.find(field => typeof record[field] === "string");
			if (titleField) item.titles.push(String(record[titleField]).slice(0, 120));
			items.set(key, item);
			count += 1;
		}
		for (const child of Object.values(record)) visit(child);
	};
	visit(data);
	const entries = Object.fromEntries(
		[...items].map(([id, item]) => [
			id,
			`${WATCH_ITEM_SIGNATURE}${stableWatchStringify({ fields: [...item.fields].sort(), title: [...item.titles].sort()[0] ?? null })}`,
		]),
	);
	const fingerprint = hashWatchText(
		stableWatchStringify(Object.fromEntries([...items].map(([id, item]) => [id, [...item.fields].sort()]))),
	);
	if (count > WATCH_MAX_TRACKED_ENTRIES) return { fingerprint, count };
	return { fingerprint, entries, count };
}

function watchItemFields(signature: string | undefined): string | undefined {
	if (!signature?.startsWith(WATCH_ITEM_SIGNATURE)) return signature;
	try {
		const parsed = JSON.parse(signature.slice(WATCH_ITEM_SIGNATURE.length)) as { fields?: unknown };
		return Array.isArray(parsed?.fields) ? stableWatchStringify(parsed.fields) : undefined;
	} catch {
		return undefined;
	}
}

function watchItemTitle(signature: string | undefined): string | null {
	if (!signature?.startsWith(WATCH_ITEM_SIGNATURE)) return null;
	try {
		const parsed = JSON.parse(signature.slice(WATCH_ITEM_SIGNATURE.length)) as { title?: unknown };
		return typeof parsed.title === "string" && parsed.title ? parsed.title : null;
	} catch {
		return null;
	}
}

/** New/updated/gone lines for one tracked change (rakazo
 *  `describeEntryChanges` parity). */
function describeTrackedChanges(before: Record<string, string>, after: Record<string, string>): string {
	const name = (key: string, signature: string | undefined) => watchItemTitle(signature) ?? key;
	const added: string[] = [];
	const updated: string[] = [];
	const gone: string[] = [];
	for (const [key, signature] of Object.entries(after)) {
		if (!Object.hasOwn(before, key)) added.push(name(key, signature));
		else if (watchItemFields(before[key]) !== watchItemFields(signature)) updated.push(name(key, signature));
	}
	for (const key of Object.keys(before)) {
		if (!Object.hasOwn(after, key)) gone.push(name(key, before[key]));
	}
	const lines: string[] = [];
	const list = (label: string, names: string[]) => {
		if (!names.length) return;
		const shown = names.sort().slice(0, WATCH_ITEM_LISTED_MAX);
		const more = names.length - shown.length;
		lines.push(`${label}: ${shown.join(", ")}${more > 0 ? ` (and ${more} more)` : ""}`);
	};
	list("New", added);
	list("Updated", updated);
	list("Gone", gone);
	return lines.join("\n") || "The watched items changed.";
}

/** A watched value as JSON: structured content wins over text parts in an
 *  MCP envelope; a bare string must parse. Tracked readings require JSON —
 *  anything else is a check failure, never a silent whole-text compare. */
function watchResultJson(data: unknown): unknown {
	if (typeof data === "string") {
		try {
			return JSON.parse(data);
		} catch {
			throw new Error("the result is not JSON, so its tracked fields cannot be read");
		}
	}
	if (data && typeof data === "object" && Array.isArray((data as { content?: unknown }).content)) {
		const envelope = data as { content: unknown[]; structuredContent?: unknown };
		const structured = envelope.structuredContent;
		if (structured && typeof structured === "object" && !Array.isArray(structured)) return structured;
		const texts = envelope.content
			.filter(
				(part): part is { type: "text"; text: string } =>
					!!part &&
					typeof part === "object" &&
					(part as { type?: unknown }).type === "text" &&
					typeof (part as { text?: unknown }).text === "string",
			)
			.map(part => part.text);
		if (texts.length === 1) return watchResultJson(texts[0]);
		if (texts.length > 1) {
			try {
				return texts.map(text => JSON.parse(text));
			} catch {
				return watchResultJson(texts.join("\n"));
			}
		}
		return structured ?? data;
	}
	return data;
}

/** Failure text of an MCP tool result envelope (`isError: true`), or null
 *  when the result carries no error marker. */
function watchToolErrorText(result: unknown): string | null {
	if (!result || typeof result !== "object") return null;
	const envelope = result as { isError?: unknown; content?: unknown };
	if (envelope.isError !== true) return null;
	if (Array.isArray(envelope.content)) {
		const texts = envelope.content
			.filter(
				(part): part is { type: "text"; text: string } =>
					!!part &&
					typeof part === "object" &&
					(part as { type?: unknown }).type === "text" &&
					typeof (part as { text?: unknown }).text === "string",
			)
			.map(part => part.text);
		const joined = texts.join("\n").trim();
		if (joined) return joined;
	}
	return stableWatchStringify(result);
}

/** Baseline/unchanged/changed for a value reading (whole-result hash or
 *  tracked items), the shared tail of the command/tool/http checks. The
 *  first good look only seeds; a fingerprint match never fires. */
function compareWatchReading(
	prev: WatchCheckState | undefined,
	fingerprint: string,
	entries: Record<string, string> | undefined,
	changedFallbackNote: string,
	trackedCount?: number,
): WatchCheckOutcome {
	const state: WatchCheckState = { ...prev, fingerprint, lastError: undefined };
	if (entries) state.entries = entries;
	else delete state.entries;
	if (!prev?.fingerprint) {
		return { state, changed: false, seeded: true };
	}
	if (prev.fingerprint === fingerprint) {
		return { state, changed: false, seeded: false };
	}
	const note =
		prev.entries && entries
			? describeTrackedChanges(prev.entries, entries)
			: trackedCount !== undefined && trackedCount > WATCH_MAX_TRACKED_ENTRIES
				? `${trackedCount} watched items; something among them changed.`
				: changedFallbackNote;
	return { state, changed: true, seeded: false, note };
}

/** The connected-MCP surface a tool watch checks through: list what is
 *  callable, then call one tool by server + name. Production wiring
 *  resolves this per tick from the host's shared MCP manager for the
 *  task cwd (`daemon/watch-tool-port.ts`); tests stub it directly. */
export interface WatchToolPort {
	listTools(): Promise<{ server: string; name: string; readOnly: boolean }[]>;
	callTool(server: string, toolName: string, args: Record<string, unknown>): Promise<unknown>;
}

export interface WatchCheckDeps {
	statFile: (absolutePath: string) => { size: number; mtimeMs: number } | null;
	runCommand: (command: string, cwd: string) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>;
	fetchHttp: (url: string) => Promise<{ status: number; body: string }>;
	/** Resolve the MCP tool port for a task cwd (tool watches only).
	 *  Absent/unresolvable makes a tool check fail as an error outcome —
	 *  never a silent fire or a guessed baseline. */
	watchToolPort?: (cwd: string) => Promise<WatchToolPort | undefined> | WatchToolPort | undefined;
}

export interface WatchCheckOutcome {
	state: WatchCheckState;
	/** Fingerprint differs from the baseline (never true on the seeding check). */
	changed: boolean;
	/** This check only established the baseline. */
	seeded: boolean;
	note?: string;
	error?: string;
}

/**
 * Observe one watch spec against its previous check state. The first
 * observation seeds the baseline and never fires — a watch answers
 * "changed since last look", not "exists". Command/http check FAILURES
 * (nonzero exit, fetch throw) keep the old fingerprint and report error,
 * so a transient failure cannot masquerade as a change (or a reset).
 */
export async function checkWatchTrigger(
	spec: WatchSpec,
	prev: WatchCheckState | undefined,
	deps: WatchCheckDeps,
	taskCwd: string,
): Promise<WatchCheckOutcome> {
	if (spec.kind === "files") {
		const files: Record<string, { size: number; mtimeMs: number }> = {};
		const missing: string[] = [];
		for (const p of spec.paths) {
			const absolute = resolvePath(taskCwd, p);
			const stat = deps.statFile(absolute);
			if (stat) files[p] = stat;
			else missing.push(p);
		}
		if (!prev?.files) {
			return { state: { ...prev, files }, changed: false, seeded: true };
		}
		const changedPaths: string[] = [];
		for (const p of spec.paths) {
			const before = prev.files[p];
			const now = files[p];
			if (!before && !now) continue;
			if (!before || !now || before.size !== now.size || before.mtimeMs !== now.mtimeMs) changedPaths.push(p);
		}
		if (changedPaths.length === 0) return { state: { ...prev, files }, changed: false, seeded: false };
		const shown = changedPaths.slice(0, 5).join(", ");
		const more = changedPaths.length > 5 ? ` (+${changedPaths.length - 5} more)` : "";
		return {
			state: { ...prev, files },
			changed: true,
			seeded: false,
			note: `files changed: ${shown}${more}`,
		};
	}

	if (spec.kind === "command") {
		const cwd = spec.cwd ? resolvePath(taskCwd, spec.cwd) : taskCwd;
		try {
			const res = await deps.runCommand(spec.command, cwd);
			if (res.exitCode !== 0) {
				const detail = (res.stderr.trim() || `exit ${res.exitCode}`).slice(0, 300);
				return {
					state: { ...prev, lastError: detail },
					changed: false,
					seeded: false,
					error: detail,
				};
			}
			if (spec.track?.length) {
				const reading = readTrackedItems(watchResultJson(res.stdout), spec.track);
				return compareWatchReading(
					prev,
					reading.fingerprint,
					reading.entries,
					"command output changed",
					reading.count,
				);
			}
			const fingerprint = hashWatchText(res.stdout);
			if (!prev?.fingerprint) {
				return { state: { ...prev, fingerprint, lastError: undefined }, changed: false, seeded: true };
			}
			const changed = prev.fingerprint !== fingerprint;
			return {
				state: { ...prev, fingerprint },
				changed,
				seeded: false,
				...(changed ? { note: "command output changed" } : {}),
			};
		} catch (err) {
			const detail = (err instanceof Error ? err.message : String(err)).slice(0, 300);
			return { state: { ...prev, lastError: detail }, changed: false, seeded: false, error: detail };
		}
	}

	if (spec.kind === "tool") {
		const fail = (detail: string): WatchCheckOutcome => ({
			state: { ...prev, lastError: detail },
			changed: false,
			seeded: false,
			error: detail,
		});
		try {
			const port = (await deps.watchToolPort?.(taskCwd)) ?? undefined;
			if (!port) {
				return fail(`no connected MCP integration is available in ${taskCwd} for tool watch ${spec.toolName}`);
			}
			const tools = await port.listTools();
			const found = tools.find(tool => tool.name === spec.toolName);
			if (!found) {
				return fail(`no connected integration has a tool named ${spec.toolName}`);
			}
			if (!found.readOnly) {
				return fail(
					`tool ${spec.toolName} is not marked read-only (annotations.readOnlyHint), so a watch cannot call it`,
				);
			}
			const result = await port.callTool(found.server, spec.toolName, spec.args);
			const failure = watchToolErrorText(result);
			if (failure !== null) {
				return fail(`${spec.toolName} failed: ${failure.slice(0, 300)}`);
			}
			if (spec.track?.length) {
				const reading = readTrackedItems(watchResultJson(result), spec.track);
				return compareWatchReading(
					prev,
					reading.fingerprint,
					reading.entries,
					"tool output changed",
					reading.count,
				);
			}
			const fingerprint = hashWatchText(stableWatchStringify(result ?? null));
			return compareWatchReading(prev, fingerprint, undefined, "tool output changed");
		} catch (err) {
			const detail = (err instanceof Error ? err.message : String(err)).slice(0, 300);
			return fail(detail);
		}
	}

	// http
	try {
		const res = await deps.fetchHttp(spec.url);
		if (res.status < 200 || res.status >= 300) {
			const detail = `http ${res.status}`;
			return { state: { ...prev, lastError: detail }, changed: false, seeded: false, error: detail };
		}
		if (spec.track?.length) {
			const reading = readTrackedItems(watchResultJson(res.body), spec.track);
			return compareWatchReading(
				prev,
				reading.fingerprint,
				reading.entries,
				`http changed (status ${res.status})`,
				reading.count,
			);
		}
		const fingerprint = `${res.status}:${hashWatchText(res.body)}`;
		if (!prev?.fingerprint) {
			return { state: { ...prev, fingerprint, lastError: undefined }, changed: false, seeded: true };
		}
		const changed = prev.fingerprint !== fingerprint;
		return {
			state: { ...prev, fingerprint },
			changed,
			seeded: false,
			...(changed ? { note: `http changed (status ${res.status})` } : {}),
		};
	} catch (err) {
		const detail = (err instanceof Error ? err.message : String(err)).slice(0, 300);
		return { state: { ...prev, lastError: detail }, changed: false, seeded: false, error: detail };
	}
}

/** Production watch deps: fs stat, shell spawn (the daemon's exec surface),
 *  and a credential-free manual-redirect HTTPS GET. */
export const defaultWatchDeps: WatchCheckDeps = {
	statFile: absolutePath => {
		try {
			const s = statSync(absolutePath);
			return { size: s.size, mtimeMs: s.mtimeMs };
		} catch {
			return null;
		}
	},
	runCommand: async (command, cwd) => {
		const proc = Bun.spawn({
			cmd: process.platform === "win32" ? ["pwsh", "-NoProfile", "-Command", command] : ["sh", "-c", command],
			cwd,
			stdout: "pipe",
			stderr: "pipe",
			windowsHide: true,
		});
		const guard = setTimeout(() => {
			try {
				proc.kill();
			} catch {
				// already exited
			}
		}, WATCH_COMMAND_TIMEOUT_MS);
		try {
			const [exitCode, stdout, stderr] = await Promise.all([
				proc.exited.catch(() => null),
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
			]);
			return { exitCode, stdout, stderr };
		} finally {
			clearTimeout(guard);
		}
	},
	fetchHttp: async url => {
		const res = await fetch(url, {
			redirect: "manual",
			signal: AbortSignal.timeout(WATCH_HTTP_TIMEOUT_MS),
			headers: { accept: "*/*" },
		});
		return { status: res.status, body: await res.text() };
	},
};

export interface PreflightInput {
	taskId: string;
	taskName: string;
	trigger?: string;
	note?: string;
	now: number;
	state: unknown;
	event?: Record<string, unknown>;
}

export interface PreflightResult {
	ok: boolean;
	/** Whether to proceed and wake the model session (`false` skips model execution). */
	wake: boolean;
	/** Optional extra context produced by preflight to prepend to the agent prompt. */
	promptExtra?: string;
	/** Optional one-line summary for run history (`skipped` / `only` / `error`). */
	summary?: string;
	/** Optional next JSON state persisted onto `task.state.preflightState`. */
	nextState?: unknown;
	hasNextState?: boolean;
	error?: string;
}

export type PreflightCommandExec = (params: {
	command: string;
	cwd: string;
	stdin: string;
	timeoutMs: number;
}) => Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean }>;

function truncateUtf8(text: string, maxBytes: number): string {
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	const encoded = Buffer.from(text, "utf8").subarray(0, maxBytes);
	return `${encoded.toString("utf8")}…`;
}

export const defaultPreflightExec: PreflightCommandExec = async ({ command, cwd, stdin, timeoutMs }) => {
	const shellCmd =
		process.platform === "win32"
			? [Bun.which("pwsh") ? "pwsh" : "powershell", "-NoProfile", "-Command", command]
			: ["sh", "-c", command];
	const proc = Bun.spawn({
		cmd: shellCmd,
		cwd,
		stdin: new TextEncoder().encode(stdin),
		stdout: "pipe",
		stderr: "pipe",
		windowsHide: true,
	});
	let timedOut = false;
	const guard = setTimeout(() => {
		timedOut = true;
		try {
			proc.kill();
		} catch {
			// already exited
		}
	}, timeoutMs);
	try {
		const [exitCode, stdout, stderr] = await Promise.all([
			proc.exited.catch(() => null),
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		return { exitCode, stdout, stderr, timedOut };
	} finally {
		clearTimeout(guard);
	}
};

/**
 * Execute a routine's zero-token shell preflight command.
 *
 * Protocol:
 * - Input JSON (`{ taskId, taskName, trigger, note, now, state, event }`) is fed via stdin.
 * - Non-zero exit or timeout fails the run without waking the model.
 * - `mode === "only"`: succeeds with zero model tokens; if stdout is a JSON object with `state`,
 *   persists it; `summary` comes from `obj.summary` or trimmed stdout.
 * - `mode === "gate"` (default):
 *   - If trimmed stdout parses as a JSON object with `typeof wake === "boolean"`, honours `wake`,
 *     optional `promptExtra`, optional `summary`, and optional `state`.
 *   - Otherwise: empty stdout ⇒ `wake: false` (skipped, 0 tokens); non-empty stdout ⇒ `wake: true`
 *     and passes stdout as `Preflight output:\n<stdout>`.
 */
export async function runPreflightCommand(
	preflight: CronPreflight,
	input: PreflightInput,
	cwd: string,
	exec: PreflightCommandExec = defaultPreflightExec,
): Promise<PreflightResult> {
	const mode = preflight.mode === "only" ? "only" : "gate";
	const timeoutMs = preflight.timeoutMs ?? PREFLIGHT_TIMEOUT_DEFAULT_MS;
	let stdinJson: string;
	try {
		stdinJson = JSON.stringify(input);
	} catch {
		stdinJson = JSON.stringify({
			taskId: input.taskId,
			taskName: input.taskName,
			trigger: input.trigger,
			note: input.note,
			now: input.now,
		});
	}
	try {
		const res = await exec({ command: preflight.command, cwd, stdin: stdinJson, timeoutMs });
		const stdout = truncateUtf8(res.stdout.trim(), PREFLIGHT_MAX_OUTPUT_BYTES);
		const stderr = truncateUtf8(res.stderr.trim(), 2_000);
		if (res.timedOut) {
			return { ok: false, wake: false, error: `preflight timed out after ${timeoutMs}ms` };
		}
		if (res.exitCode !== 0) {
			return {
				ok: false,
				wake: false,
				error: stderr || stdout || `preflight exited with code ${res.exitCode ?? "null"}`,
			};
		}

		let parsedObj: Record<string, unknown> | null = null;
		if (stdout.startsWith("{") && stdout.endsWith("}")) {
			try {
				const parsed: unknown = JSON.parse(stdout);
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					parsedObj = parsed as Record<string, unknown>;
				}
			} catch {
				// treat as plain text output
			}
		}

		const hasNextState = parsedObj !== null && "state" in parsedObj && isJsonLiteral(parsedObj.state, 0);
		const nextState = hasNextState ? parsedObj!.state : undefined;

		if (mode === "only") {
			const summary =
				typeof parsedObj?.summary === "string" && parsedObj.summary.trim()
					? parsedObj.summary.trim()
					: stdout || "preflight completed (0 tokens)";
			return {
				ok: true,
				wake: false,
				summary: summary.slice(0, 500),
				...(hasNextState ? { hasNextState: true, nextState } : {}),
			};
		}

		if (parsedObj && typeof parsedObj.wake === "boolean") {
			const promptExtra =
				typeof parsedObj.promptExtra === "string" && parsedObj.promptExtra.trim()
					? parsedObj.promptExtra.trim()
					: undefined;
			const summary =
				typeof parsedObj.summary === "string" && parsedObj.summary.trim()
					? parsedObj.summary.trim().slice(0, 500)
					: parsedObj.wake
						? undefined
						: "preflight skipped (wake=false)";
			return {
				ok: true,
				wake: parsedObj.wake,
				promptExtra,
				summary,
				...(hasNextState ? { hasNextState: true, nextState } : {}),
			};
		}

		if (!stdout) {
			return {
				ok: true,
				wake: false,
				summary: "preflight skipped (empty output)",
			};
		}

		return {
			ok: true,
			wake: true,
			promptExtra: `Preflight output:\n${stdout}`,
		};
	} catch (err) {
		return {
			ok: false,
			wake: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}
