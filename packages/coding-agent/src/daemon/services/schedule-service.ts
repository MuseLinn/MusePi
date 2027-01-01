import path from "node:path";
import type { ApprovalRunOrigin } from "../../approval/types";
import type { AgentSessionEvent } from "../../session/agent-session-events";
import type { ConfiguredThinkingLevel } from "../../thinking";
import type { ScheduledTaskHandle } from "../../tools/schedule-task";
import {
	type ChannelEventLike,
	channelTriggerMatches,
	type ChatEventLike,
	chatTriggerMatches,
	checkWatchTrigger,
	computeNextRun,
	createSpecOf,
	type CronRun,
	type CronSchedule,
	type CronStatus,
	type CronTask,
	defaultWatchDeps,
	gitTriggerMatches,
	type InboundEventLike,
	inboundSeenPath,
	isCronTaskEnded,
	loadCronPendingRuns,
	loadCronRuns,
	loadCronTasks,
	type MailCheckState,
	mailKey,
	mailTriggerMatches,
	mergeCronTask,
	nextCronScheduleRuns,
	type PreflightCommandExec,
	runPreflightCommand,
	saveCronPendingRuns,
	saveCronRuns,
	saveCronTasks,
	type ScheduleTarget,
	targetBotIdOf,
	targetOf,
	validateCronSchedule,
	validateCronTask,
	watchKey,
	type WatchToolPort,
	webhookTriggerMatches,
} from "../crons";
import { InboundSeenStore } from "../inbound-seen";

/** How many routines one inbound delivery may start (rakazo
 *  INBOUND_ROUTINE_MAX caliber): matched first, then capped, so routines
 *  this delivery does not start never crowd out one it does. */
export const INBOUND_ROUTINE_MAX = 5;

/** Per-task FIFO queue cap for inbound events arriving while a run is already in flight. */
export const MAX_QUEUED_RUNS_PER_TASK = 16;

interface CronRunOrigin {
	label: string;
	note?: string;
	promptExtra?: string;
	eventPayload?: Record<string, unknown>;
}

/** Map a scheduled/event-triggered task run to its unattended approval origin. */
export function approvalOriginForCronRun(
	task: { triggers?: ReadonlyArray<{ kind: string }> },
	originLabel?: string,
): ApprovalRunOrigin {
	const label = originLabel?.toLowerCase();
	if (label) {
		if (label === "webhook" || label === "git") return "webhook";
		if (label === "channel" || label.startsWith("channel:")) return "channel";
		return "routine";
	}
	const triggers = task.triggers ?? [];
	if (triggers.some(t => t.kind === "webhook" || t.kind === "git")) return "webhook";
	if (triggers.some(t => t.kind === "channel")) return "channel";
	return "routine";
}

import type { DaemonService } from "./types";

/** How much of a run's own answer the task record keeps. A routine's report can
 *  be long; the conversation holds the whole turn, and this is what the note and
 *  the task detail show without opening it. The note's row is an excerpt, so a
 *  long value costs storage rather than layout. */
const MAX_RESULT_SUMMARY = 8_000;

/**
 * Self-trigger window (#W249): after a chat-triggered fire, the target
 * bot's own posts inside this window never re-fire the same task — the
 * run's own output landing in the room it watched must not loop. A run
 * still in flight is covered separately by the running guard.
 */
export const CHAT_SELF_TRIGGER_WINDOW_MS = 10 * 60_000;

/** How long a channel message id stays remembered for replay suppression. */
export const CHANNEL_SEEN_TTL_MS = 24 * 60 * 60_000;

/** One recent mail summary the incremental mail check reads (wiring maps the
 *  mail service's search rows onto this). */
export interface MailMessageSummary {
	account?: string;
	mailbox: string;
	uid: number;
	from: string;
	subject: string;
	to?: string[];
	text?: string;
}

/**
 * The text a run's final assistant message carries.
 *
 * The event's messages are a union, so the shape is checked rather than
 * asserted: a turn that ended on a tool call has no text at all, and that is a
 * normal outcome, not an error.
 */
function assistantText(message: unknown): string {
	if (!message || typeof message !== "object") return "";
	const content = (message as { content?: unknown }).content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const part of content) {
		if (!part || typeof part !== "object") continue;
		const block = part as { type?: unknown; text?: unknown };
		if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
	}
	return parts.join("\n").trim();
}

/**
 * ScheduleService — 例行任务（cron）管理面（L2 宿主服务，P1 第十刀抽取）。
 *
 * 能力缝声明（M2-2.4）：
 * - 输入：RPC `cron.list` / `cron.upsert` / `cron.runs` / `cron.nextRuns` /
 *   `cron.delete` / `cron.toggle` / `cron.runNow`；另在每次会话创建时经
 *   宿主 setScheduledTaskProvider 领走 `schedule_task` 工具桥（taskHandle）。
 * - 输出：各 RPC 返回值原样；crons.json / cron-runs.json 落盘；任务状态
 *   变更广播经注入的 onCronsChanged 扇出（宿主侧接 EventService）。
 * - 生命周期：start 从磁盘加载任务与运行记录并启动 30s 扫描器（到期任务
 *   在新会话中执行，kimi cron parity）；stop 清除扫描器（加载/卸载可逆）。
 *
 * 范围边界（有意不包，P1 纪律）：
 * - 会话创建/寻址/删除仍归宿主（DaemonSessionHost），经 deps 结构接口注入，
 *   保持服务对宿主无传递依赖、可单测。
 * - crons.ts 工具函数本体与 `schedule_task` 工具实现（tools/schedule-task.ts）
 *   原地保留；#pushTaskCompletion 的渠道推送（host.onAgentEnd）不属于本服务。
 *
 * 从 server.ts 巨型 switch 的七个 case 与配套私有方法原样搬移（P1 纪律：
 * 纯搬移不改行为，docs/review/0.5.0-m2-daemon-host-layering.md §5）。
 */

/** 活跃会话的例行任务相关切面（结构类型，避免 import DaemonSessionHost）。 */
export interface ScheduleLiveSession {
	/** Active approval run origin for this session; routines mark "routine" while running. */
	approvalOrigin?: ApprovalRunOrigin;
	agentSession: {
		subscribe: (listener: (e: AgentSessionEvent) => void) => () => void;
		sendUserMessage: (text: string) => Promise<void>;
		abort?: () => Promise<void> | void;
	};
}

export interface ScheduleServiceDeps {
	/** `botId`, when the task belongs to a bot, resolves to that bot's ONE
	 *  continuous conversation — the same idempotent contract the bot lane
	 *  relies on, so a routine adds a turn rather than minting a session. */
	createSession(opts: {
		cwd?: string;
		modelPattern?: string;
		thinkingLevel?: ConfiguredThinkingLevel;
		botId?: string;
	}): Promise<{ sessionId: string }>;
	get(sessionId: string): ScheduleLiveSession | undefined;
	/** Reactivate an idle-closed session on disk before falling back to create. */
	activate?(sessionId: string): Promise<ScheduleLiveSession | undefined>;
	deleteSession(sessionId: string): Promise<void>;
	onCronsChanged(): void;
	/** Resolve the MCP tool port for a task cwd (tool watches, #W297).
	 *  Absent means tool checks fail as recorded watch errors. */
	watchToolPort?: (cwd: string) => Promise<WatchToolPort | undefined> | WatchToolPort | undefined;
	/** Recent mail summaries for one account/mailbox (mail triggers). When
	 *  absent, mail triggers are skipped without error. The daemon wires this
	 *  to the mail service's read-only IMAP search (incremental polling); an
	 *  event-push source can call `noteChannelMessage`-style hooks instead. */
	mailRecent?: (query: { account?: string; mailbox?: string; limit?: number }) => Promise<MailMessageSummary[]>;
	/** Optional command runner override for zero-token shell preflight (tests). */
	preflightExec?: PreflightCommandExec;
	/** Optional run deadline override (tests). */
	runTimeoutMs?: number;
}

/** Hung routine turns must not leave lastStatus=running forever. */
export const ROUTINE_RUN_TIMEOUT_MS = 30 * 60_000;

export class ScheduleService implements DaemonService {
	readonly key = "schedule";
	readonly routes = {
		"cron.list": "list",
		"cron.upsert": "upsert",
		"cron.runs": "runs",
		"cron.nextRuns": "nextRuns",
		"cron.delete": "deleteTask",
		"cron.toggle": "toggle",
		"cron.runNow": "runNow",
	} as const;

	readonly #deps: ScheduleServiceDeps;

	/** Scheduled tasks (cron): loaded from ~/.musepi/crons.json; a 30s
	 *  scanner runs due tasks in fresh sessions (kimi cron parity). */
	#cronTasks: CronTask[] = [];
	#cronRuns: CronRun[] = [];
	#cronTimer: ReturnType<typeof setInterval> | null = null;
	#cronStarting = new Set<string>();
	#cronWatchChecking = new Set<string>();
	#cronMailChecking = new Set<string>();
	#pendingRuns = new Map<string, CronRunOrigin[]>();
	#consecutiveFailures = new Map<string, number>();
	#channelSeen: InboundSeenStore | null = null;

	constructor(deps: ScheduleServiceDeps) {
		this.#deps = deps;
	}

	start(): void {
		this.#cronTasks = loadCronTasks();
		this.#cronRuns = loadCronRuns();
		this.#channelSeen = new InboundSeenStore({ file: inboundSeenPath(), ttlMs: CHANNEL_SEEN_TTL_MS });
		this.#pendingRuns = new Map(Object.entries(loadCronPendingRuns()));
		this.#repairInterruptedRuns();
		this.#cronTimer = setInterval(() => this.#cronScan(), 30_000);
		this.#cronTimer.unref?.();
		this.#cronScan();
		for (const taskId of this.#pendingRuns.keys()) this.#drainQueue(taskId);
	}

	stop(): void {
		if (this.#cronTimer) clearInterval(this.#cronTimer);
		this.#cronTimer = null;
		this.#persistPendingRuns();
	}

	#repairInterruptedRuns(): void {
		let dirtyTasks = false;
		let dirtyRuns = false;
		const interrupted = "routine interrupted by daemon restart";
		for (const task of this.#cronTasks) {
			if (task.state.lastStatus !== "running") continue;
			task.state.lastStatus = "error";
			task.state.lastError = interrupted;
			dirtyTasks = true;
		}
		for (const run of this.#cronRuns) {
			if (run.status !== "running" || run.finishedAt !== undefined) continue;
			run.status = "error";
			run.finishedAt = Date.now();
			run.error = interrupted;
			dirtyRuns = true;
		}
		if (dirtyTasks) saveCronTasks(this.#cronTasks);
		if (dirtyRuns) saveCronRuns(this.#cronRuns);
		if (dirtyTasks || dirtyRuns) this.#deps.onCronsChanged();
	}

	#persistPendingRuns(): void {
		const pending: Record<string, CronRunOrigin[]> = {};
		for (const [taskId, queue] of this.#pendingRuns) {
			if (queue.length > 0) pending[taskId] = queue;
		}
		saveCronPendingRuns(pending);
	}

	/** Session ids owned by scheduled tasks (run history + last run per
	 *  task) — the GUI groups them apart from regular sessions. */
	sessionIds(): Set<string> {
		const ids = new Set<string>();
		for (const task of this.#cronTasks) {
			const last = task.state?.lastSessionId;
			if (last) ids.add(last);
		}
		for (const run of this.#cronRuns) {
			if (run.sessionId) ids.add(run.sessionId);
		}
		return ids;
	}

	/** Scheduled-task scanner: fire every enabled task whose nextRunAt is
	 *  due (or missing before its first run). Runs are fire-and-forget; the
	 *  per-session agent subscription updates state when the turn finishes. */
	#cronScan(): void {
		const now = Date.now();
		for (const task of this.#cronTasks) {
			if (!task.enabled) continue;
			if (this.#cronStarting.has(task.id)) continue;
			// Ended tasks never fire again (and their stale nextRunAt clears
			// once, so the list stops promising a run that will not happen).
			if (isCronTaskEnded(task, now)) {
				if (task.state.nextRunAt !== undefined) {
					task.state.nextRunAt = undefined;
					saveCronTasks(this.#cronTasks);
					this.#deps.onCronsChanged();
				}
				continue;
			}
			const hasSchedule = task.triggers.some(trigger => trigger.kind === "schedule");
			if (!hasSchedule) continue;
			if (task.state.nextRunAt === undefined) {
				// Missing nextRunAt reads as due only until the first run (a
				// just-enabled task whose time has not been computed yet). After
				// a once task runs, computeNextRun stays null — its time is past
				// — so an ungated missing check would refire it every tick.
				if (task.state.lastRunAt === undefined) void this.#cronRun(task, { label: "schedule" });
			} else if (task.state.nextRunAt <= now) {
				void this.#cronRun(task, { label: "schedule" });
			}
		}
		void this.#cronWatchScan();
		void this.scanMailTriggers();
	}

	/**
	 * Watch triggers share the 30s scan surface: each watch trigger checks
	 * on its own everyMinutes cadence (throttled via persisted
	 * lastCheckedAt), and a fingerprint change fires the task through the
	 * same occurrence path as a due schedule (OR semantics). Check failures
	 * record on the watch state and never fire.
	 */
	async #cronWatchScan(): Promise<void> {
		const now = Date.now();
		let dirty = false;
		for (const task of this.#cronTasks) {
			if (!task.enabled || this.#cronStarting.has(task.id) || this.#cronWatchChecking.has(task.id)) continue;
			if (isCronTaskEnded(task, now)) continue;
			const watches = task.triggers.filter(t => t.kind === "watch");
			if (watches.length === 0) continue;
			this.#cronWatchChecking.add(task.id);
			try {
				task.state.watch ??= {};
				let fire: { label: string; note?: string } | null = null;
				for (const trigger of watches) {
					if (trigger.kind !== "watch") continue;
					const key = watchKey(trigger.watch);
					const prev = task.state.watch[key];
					if (prev?.lastCheckedAt !== undefined && now - prev.lastCheckedAt < trigger.everyMinutes * 60_000) {
						continue;
					}
					const outcome = await checkWatchTrigger(
						trigger.watch,
						prev,
						this.#deps.watchToolPort
							? { ...defaultWatchDeps, watchToolPort: this.#deps.watchToolPort }
							: defaultWatchDeps,
						task.cwd,
					);
					const next = { ...outcome.state, lastCheckedAt: now };
					if (!outcome.error) delete next.lastError;
					task.state.watch[key] = next;
					dirty = true;
					if (outcome.changed && !fire) {
						fire = {
							label: `watch:${trigger.watch.kind}`,
							...(trigger.suppressNote === true ? {} : outcome.note ? { note: outcome.note } : {}),
						};
					}
				}
				if (dirty) saveCronTasks(this.#cronTasks);
				if (fire) {
					this.#deps.onCronsChanged();
					void this.#cronRun(task, fire);
				}
			} finally {
				this.#cronWatchChecking.delete(task.id);
			}
		}
	}

	/** Run one incremental mail check pass now (the 30s scanner calls this;
	 *  the daemon may also call it right after a mailbox connects so the
	 *  first check seeds the high-water mark promptly instead of on the
	 *  next tick). No new matching mail means no run starts. */
	scanMailTriggers(): Promise<void> {
		return this.#cronMailScan();
	}

	/**
	 * Read-only incremental mail check: each mail trigger polls its mailbox
	 * on its own cadence (persisted `lastCheckedAt`), keeps the highest uid
	 * per `<account>:<mailbox>` stream, and fires only for messages above
	 * that high-water mark that match the filters. The first check of a
	 * stream only seeds the mark — existing mail never wakes the model, and
	 * an unchanged inbox starts no run.
	 */
	async #cronMailScan(): Promise<void> {
		if (!this.#deps.mailRecent) return;
		const now = Date.now();
		let dirty = false;
		for (const task of this.#cronTasks) {
			if (!task.enabled || this.#cronStarting.has(task.id) || this.#cronMailChecking.has(task.id)) continue;
			if (isCronTaskEnded(task, now)) continue;
			const mailTriggers = task.triggers.filter(t => t.kind === "mail");
			if (mailTriggers.length === 0) continue;
			this.#cronMailChecking.add(task.id);
			try {
				task.state.mail ??= {};
				let fire: { label: string; note?: string; promptExtra?: string } | null = null;
				for (const trigger of mailTriggers) {
					if (trigger.kind !== "mail") continue;
					const key = mailKey(trigger);
					const prev = task.state.mail[key];
					if (prev?.lastCheckedAt !== undefined && now - prev.lastCheckedAt < trigger.everyMinutes * 60_000) {
						continue;
					}
					const next: MailCheckState = { ...prev, lastCheckedAt: now };
					try {
						const messages: MailMessageSummary[] = await this.#deps.mailRecent({
							...(trigger.account ? { account: trigger.account } : {}),
							mailbox: trigger.mailbox ?? "INBOX",
							limit: 50,
						});
						const baseline = prev?.seen === undefined;
						const seen: Record<string, number> = { ...(prev?.seen ?? {}) };
						const fresh: MailMessageSummary[] = [];
						for (const message of messages) {
							const stream = `${message.account ?? ""}:${message.mailbox}`;
							const lastUid = seen[stream] ?? 0;
							if (message.uid > lastUid) {
								if (!baseline && mailTriggerMatches(trigger, message)) fresh.push(message);
								seen[stream] = Math.max(lastUid, message.uid);
							}
						}
						next.seen = seen;
						delete next.lastError;
						if (fresh.length > 0 && !fire) {
							const newest = fresh.reduce((a, b) => (b.uid > a.uid ? b : a));
							fire = {
								label: "mail",
								note: `mail from ${newest.from}: ${newest.subject}`,
								promptExtra: `Inbound mail (${newest.mailbox}${newest.account ? `, account ${newest.account}` : ""}) from ${newest.from}:\nSubject: ${newest.subject}`,
							};
						}
					} catch (err) {
						next.lastError = err instanceof Error ? err.message : String(err);
					}
					task.state.mail[key] = next;
					dirty = true;
				}
				if (dirty) saveCronTasks(this.#cronTasks);
				if (fire) {
					this.#deps.onCronsChanged();
					void this.#cronRun(task, fire);
				}
			} finally {
				this.#cronMailChecking.delete(task.id);
			}
		}
	}

	/**
	 * An inbound external channel message (Telegram/Discord/Feishu/WeChat)
	 * landed: fire every enabled task whose `channel` trigger matches,
	 * through the same occurrence path as a due schedule (OR semantics).
	 * Self-trigger guard: adapter-marked self messages never fire. Replay
	 * guard: a message id is claimed once (persisted TTL store), and a
	 * message older than the task's creation never fires, so a restart that
	 * re-fetches pending updates cannot re-run the task. Returns fired ids.
	 */
	noteChannelMessage(
		event: ChannelEventLike & {
			messageId?: string;
			fromSelf?: boolean;
			senderName?: string;
			at?: number;
		},
	): string[] {
		if (event.fromSelf) return [];
		const at = event.at ?? Date.now();
		const seenKey = event.messageId ? `channel:${event.channel}:${event.chatId}:${event.messageId}` : undefined;
		if (seenKey) {
			this.#channelSeen ??= new InboundSeenStore({ file: inboundSeenPath(), ttlMs: CHANNEL_SEEN_TTL_MS });
			if (this.#channelSeen.has(seenKey)) return [];
		}
		const fired: string[] = [];
		for (const task of this.#cronTasks) {
			if (fired.length >= INBOUND_ROUTINE_MAX) break;
			if (!task.enabled) continue;
			if (isCronTaskEnded(task, at)) continue;
			// A message that predates the task is history, not a new event.
			if (event.at !== undefined && event.at < task.state.createdAt) continue;
			const triggers = task.triggers.filter(t => t.kind === "channel");
			if (triggers.length === 0) continue;
			if (!triggers.some(t => t.kind === "channel" && channelTriggerMatches(t, event))) continue;
			saveCronTasks(this.#cronTasks);
			this.#deps.onCronsChanged();
			const excerpt = event.text.replace(/\s+/g, " ").trim().slice(0, 120);
			const origin: CronRunOrigin = {
				label: `channel:${event.channel}`,
				note: `channel ${event.channel} ${event.senderName ?? event.sender ?? event.chatId} in ${event.chatId}: ${excerpt}`,
				promptExtra: `Inbound ${event.channel} message in chat ${event.chatId}${event.sender ? ` from ${event.senderName ? `${event.senderName} (${event.sender})` : event.sender}` : ""}:\n${event.text}`,
			};
			if (this.#enqueueOrRun(task, origin)) fired.push(task.id);
		}
		if (seenKey) this.#channelSeen?.claim(seenKey);
		return fired;
	}

	/**
	 * A bot-to-bot room message landed (#W249): fire every enabled task
	 * whose chat trigger matches, through the same occurrence path as a
	 * due schedule (OR semantics). Self-trigger guards, in order: a task
	 * already running never re-fires; the target bot's own posts inside
	 * the window after its last chat fire never re-fire it. The fire
	 * instant persists on the task state before the run starts.
	 */
	noteChatMessage(event: ChatEventLike & { speakerName?: string; at?: number }): void {
		const at = event.at ?? Date.now();
		for (const task of this.#cronTasks) {
			if (!task.enabled) continue;
			if (isCronTaskEnded(task, at)) continue;
			const chatTriggers = task.triggers.filter(t => t.kind === "chat");
			if (chatTriggers.length === 0) continue;
			if (!chatTriggers.some(t => t.kind === "chat" && chatTriggerMatches(t, event))) continue;
			const targetBot = targetBotIdOf(task);
			const lastFire = task.state.lastChatFireAt;
			if (
				targetBot &&
				event.fromBotId === targetBot &&
				lastFire !== undefined &&
				at - lastFire < CHAT_SELF_TRIGGER_WINDOW_MS
			) {
				continue;
			}
			task.state.lastChatFireAt = at;
			saveCronTasks(this.#cronTasks);
			this.#deps.onCronsChanged();
			const excerpt = event.text.replace(/\s+/g, " ").trim().slice(0, 120);
			this.#enqueueOrRun(task, {
				label: "chat",
				note: `chat from ${event.speakerName ?? event.fromBotId} in ${event.channelName ?? event.channelId}: ${excerpt}`,
			});
		}
	}

	#enqueueOrRun(task: CronTask, origin: CronRunOrigin): boolean {
		if (this.#cronStarting.has(task.id) || task.state.lastStatus === "running") {
			const queue = this.#pendingRuns.get(task.id) ?? [];
			if (queue.length >= MAX_QUEUED_RUNS_PER_TASK) return false;
			queue.push(origin);
			this.#pendingRuns.set(task.id, queue);
			this.#persistPendingRuns();
			return true;
		}
		void this.#cronRun(task, origin);
		return true;
	}

	/**
	 * A verified webhook/git delivery for one bot (#W282): fire every
	 * enabled routine OF THAT BOT whose matching-kind trigger matches, in
	 * stored order, capped at INBOUND_ROUTINE_MAX after narrowing. The
	 * run record's note carries the source label + payload excerpt; the
	 * prompt sent into the conversation prepends the delivery context so
	 * the bot can see what arrived. Returns the fired task ids.
	 */
	deliverInbound(input: {
		botId?: string;
		kind: "git" | "webhook";
		event: InboundEventLike;
		note: string;
		promptExtra: string;
		eventPayload?: Record<string, unknown>;
	}): string[] {
		const fired: string[] = [];
		const now = Date.now();
		for (const task of this.#cronTasks) {
			if (fired.length >= INBOUND_ROUTINE_MAX) break;
			if (!task.enabled) continue;
			if (isCronTaskEnded(task, now)) continue;
			// Scoped routing: bot deliveries hit only that bot's routines;
			// workbench deliveries (`botId === undefined`) hit only non-bot routines.
			if (targetBotIdOf(task) !== input.botId) continue;
			const triggers = task.triggers.filter(t => t.kind === input.kind);
			if (triggers.length === 0) continue;
			const matches =
				input.kind === "git"
					? triggers.some(t => t.kind === "git" && gitTriggerMatches(t, input.event))
					: triggers.some(t => t.kind === "webhook" && webhookTriggerMatches(t, input.event));
			if (!matches) continue;
			const origin: CronRunOrigin = {
				label: input.kind,
				note: input.note,
				promptExtra: input.promptExtra,
				...(input.eventPayload ? { eventPayload: input.eventPayload } : {}),
			};
			if (this.#enqueueOrRun(task, origin)) fired.push(task.id);
		}
		return fired;
	}

	/** Drain the next queued inbound run for `taskId`, if any. */
	#drainQueue(taskId: string): void {
		const queue = this.#pendingRuns.get(taskId);
		if (!queue || queue.length === 0) {
			this.#pendingRuns.delete(taskId);
			return;
		}
		const task = this.#cronTasks.find(t => t.id === taskId);
		if (!task || !task.enabled || isCronTaskEnded(task, Date.now())) {
			this.#pendingRuns.delete(taskId);
			return;
		}
		if (this.#cronStarting.has(taskId) || task.state.lastStatus === "running") return;
		const next = queue.shift()!;
		if (queue.length === 0) this.#pendingRuns.delete(taskId);
		this.#persistPendingRuns();
		void this.#cronRun(task, next);
	}

	/**
	 * The conversation this occurrence runs in, honouring the task's target.
	 *
	 * `session` reuses a conversation the reader may already be working in, so
	 * an occurrence adds a turn rather than appearing from nowhere. `new_once`
	 * mints one and records it on the target, so later occurrences return to the
	 * same thread. `new` opens a fresh conversation each run — the original
	 * behaviour, kept because some work genuinely has no continuity.
	 *
	 * A bot target is the `session` kind over that bot's one continuous
	 * conversation: the host resolves `botId` idempotently, which is the contract
	 * the bot lane relies on.
	 */
	async #sessionFor(task: CronTask): Promise<{ sessionId: string }> {
		const target = targetOf(task);
		const spec = createSpecOf(task);
		const create = async (): Promise<{ sessionId: string }> =>
			await this.#deps.createSession({
				...(spec.cwd ? { cwd: spec.cwd } : {}),
				...(spec.model ? { modelPattern: spec.model } : {}),
				...(spec.thinkingLevel && spec.thinkingLevel !== "default"
					? { thinkingLevel: spec.thinkingLevel as unknown as ConfiguredThinkingLevel }
					: {}),
				...(spec.botId ? { botId: spec.botId } : {}),
			});

		if (target.kind === "session") {
			// `bot:` prefixes the legacy owner form; the host resolves a bot to its
			// one continuous conversation, so no session id is required here.
			if (target.sessionId.startsWith("bot:")) return await create();
			// A named conversation that is still alive is reused as it is. If it
			// was idle-closed on disk, reactivate it before falling back to a new
			// thread so workbench routines stay attached to their target chat.
			if (this.#deps.get(target.sessionId)) return { sessionId: target.sessionId };
			if (this.#deps.activate) {
				try {
					const resumed = await this.#deps.activate(target.sessionId);
					if (resumed) return { sessionId: target.sessionId };
				} catch {
					// Deleted or unreadable target session: fall back to create().
				}
			}
			return await create();
		}

		if (target.kind === "new_once") {
			if (target.createdSessionId && this.#deps.get(target.createdSessionId)) {
				return { sessionId: target.createdSessionId };
			}
			if (target.createdSessionId && this.#deps.activate) {
				try {
					const resumed = await this.#deps.activate(target.createdSessionId);
					if (resumed) return { sessionId: target.createdSessionId };
				} catch {
					// Deleted or unreadable target session: fall back to create().
				}
			}
			const created = await create();
			// Record it on the task so every later occurrence returns here.
			task.target = { kind: "new_once", createdSessionId: created.sessionId };
			saveCronTasks(this.#cronTasks);
			return created;
		}

		return await create();
	}

	/** Execute one scheduled task in a fresh session bound to its cwd.
	 *  `origin` stamps the firing trigger onto the run record. */
	async #cronRun(task: CronTask, origin?: CronRunOrigin): Promise<void> {
		if (
			this.#cronStarting.has(task.id) ||
			!task.enabled ||
			isCronTaskEnded(task, Date.now()) ||
			task.state.lastStatus === "running"
		) {
			return;
		}
		this.#cronStarting.add(task.id);
		const startedAt = Date.now();
		const run: CronRun = {
			id: `run-${task.id}-${startedAt}`,
			taskId: task.id,
			startedAt,
			status: "running",
			trigger: origin?.label,
			note: origin?.note,
		};
		this.#cronRuns.push(run);
		saveCronRuns(this.#cronRuns);
		task.state.lastRunAt = startedAt;
		task.state.lastStatus = "running";
		task.state.lastError = undefined;
		// Cleared with the error: a run that has not finished yet must not keep
		// showing the previous run's answer as if it were this one's.
		task.state.lastResult = undefined;
		task.state.nextRunAt = computeNextRun(task, startedAt) ?? undefined;
		saveCronTasks(this.#cronTasks);
		this.#deps.onCronsChanged();
		let live: ScheduleLiveSession | undefined;
		let priorOrigin: ApprovalRunOrigin | undefined;
		let originUpdated = false;
		let unsubscribe: (() => void) | undefined;
		let timeout: ReturnType<typeof setTimeout> | undefined;
		const restoreOrigin = (): void => {
			if (originUpdated && live) {
				live.approvalOrigin = priorOrigin;
				originUpdated = false;
			}
		};
		const finish = (status: CronStatus, error?: string, summary?: string): void => {
			if (run.finishedAt !== undefined) return; // already settled (abort raced agent_end)
			if (timeout !== undefined) clearTimeout(timeout);
			run.status = status;
			run.finishedAt = Date.now();
			run.error = error;
			// What the run said, so a reader who only sees the note learns the
			// outcome instead of having to open the conversation to find out.
			// The turn itself is the record; this is its headline.
			run.summary = summary;
			task.state.lastStatus = status;
			task.state.lastError = error;
			task.state.lastResult = summary;
			if (status === "success") {
				this.#consecutiveFailures.delete(task.id);
			} else if (status === "error" && task.enabled && !isCronTaskEnded(task, Date.now())) {
				const failures = (this.#consecutiveFailures.get(task.id) ?? 0) + 1;
				this.#consecutiveFailures.set(task.id, failures);
				const backoffMs = Math.min(300_000, 30_000 * 2 ** (failures - 1));
				task.state.nextRunAt = Math.max(task.state.nextRunAt ?? 0, Date.now() + backoffMs);
			}
			saveCronRuns(this.#cronRuns);
			saveCronTasks(this.#cronTasks);
			this.#cronStarting.delete(task.id);
			this.#deps.onCronsChanged();
			this.#drainQueue(task.id);
		};
		const timeoutMs = this.#deps.runTimeoutMs ?? ROUTINE_RUN_TIMEOUT_MS;
		timeout = setTimeout(() => {
			unsubscribe?.();
			restoreOrigin();
			try {
				void live?.agentSession.abort?.();
			} catch {
				// Abort is best-effort on timeout.
			}
			finish("error", `routine run timed out after ${timeoutMs}ms`);
		}, timeoutMs);
		timeout.unref?.();
		try {
			let effectivePromptExtra = origin?.promptExtra;
			if (task.preflight) {
				const pf = await runPreflightCommand(
					task.preflight,
					{
						taskId: task.id,
						taskName: task.name,
						trigger: origin?.label,
						note: origin?.note,
						now: startedAt,
						state: task.state.preflightState ?? null,
						...(origin?.eventPayload ? { event: origin.eventPayload } : {}),
					},
					task.cwd || process.cwd(),
					this.#deps.preflightExec,
				);
				if (pf.hasNextState) {
					task.state.preflightState = pf.nextState;
				}
				if (!pf.ok) {
					finish("error", pf.error ?? "preflight failed", pf.summary);
					return;
				}
				if (!pf.wake) {
					finish(task.preflight.mode === "only" ? "success" : "skipped", undefined, pf.summary);
					return;
				}
				if (pf.promptExtra) {
					effectivePromptExtra = effectivePromptExtra
						? `${effectivePromptExtra}\n\n${pf.promptExtra}`
						: pf.promptExtra;
				}
			}
			// A task owned by a bot runs IN that bot: same conversation, same
			// persona, same working folder. The other options are not sent beside
			// `botId` because the host refuses them there — the identity owns the
			// workspace, the preset and the model — so a task that named a bot
			// would otherwise fail on its own stored `cwd`.
			const { sessionId } = await this.#sessionFor(task);
			live = this.#deps.get(sessionId);
			if (!live) throw new Error("session not adopted");
			priorOrigin = live.approvalOrigin;
			live.approvalOrigin = approvalOriginForCronRun(task, origin?.label);
			originUpdated = true;
			run.sessionId = sessionId;
			task.state.lastSessionId = sessionId;
			saveCronTasks(this.#cronTasks);
			unsubscribe = live.agentSession.subscribe(e => {
				if (e.type !== "agent_end") return;
				unsubscribe?.();
				restoreOrigin();
				// A failed run is marked by the agent's final assistant message
				// (stopReason "aborted"/"error" + errorMessage); any other end
				// — including toolUse chain terminations — completed normally.
				const lastAssistant = [...e.messages].reverse().find(m => m.role === "assistant");
				const stop = lastAssistant?.stopReason;
				// The last thing the run said, capped the way the note's body is:
				// a routine's answer is often one line, and a long report is the
				// conversation's job to hold, not the task record's.
				const said = assistantText(lastAssistant).slice(0, MAX_RESULT_SUMMARY);
				if (stop === "aborted" || stop === "error") {
					finish("error", lastAssistant?.errorMessage || `agent run ${stop}`, said || undefined);
				} else {
					finish("success", undefined, said || undefined);
				}
			});
			await live.agentSession.sendUserMessage(
				effectivePromptExtra ? `${effectivePromptExtra}\n\n${task.prompt}` : task.prompt,
			);
		} catch (err) {
			restoreOrigin();
			finish("error", err instanceof Error ? err.message : String(err));
		}
	}

	/**
	 * Create/merge one scheduled task into the daemon-owned list and persist it
	 * (issue #11). Shared by the `cron.upsert` RPC and the in-session
	 * `schedule_task` tool — the daemon owns `#cronTasks` in memory, so a tool
	 * writing crons.json directly would be clobbered by the next save.
	 */
	#upsertCronTask(task: CronTask): CronTask {
		const now = Date.now();
		const existing = task.id ? this.#cronTasks.find(x => x.id === task.id) : undefined;
		const merged = mergeCronTask(existing, task, now, process.cwd());
		if (existing) this.#cronTasks = this.#cronTasks.map(x => (x.id === existing.id ? merged : x));
		else this.#cronTasks.push(merged);
		saveCronTasks(this.#cronTasks);
		this.#deps.onCronsChanged();
		return merged;
	}

	/** Bridge handed to the `schedule_task` tool on every session create.
	 *  `sessionCwd` is that session's workspace, which owns every `cwd` this
	 *  handle defaults — never the daemon's own launch directory (issue #30). */
	taskHandle(sessionCwd: string, botId?: string, currentSessionId?: () => string | undefined): ScheduledTaskHandle {
		// Resolve once, cross-platform-normalised: the GUI records projects
		// with native separators, so a task stored as `D:/x` would never
		// group under `D:\x` (issue #30, part 2).
		const fallbackCwd = path.resolve(sessionCwd || process.cwd());
		const resolveCwd = (raw: string | undefined): string => {
			const t = raw?.trim();
			// Blank means "the session's workspace" per the tool schema and the
			// task-center placeholder — not the daemon's cwd.
			return t ? path.resolve(t) : fallbackCwd;
		};
		return {
			upsert: async input => {
				// A task created from a chat reports back to that chat by default: the
				// obvious reading of "every day at 22:00" said to an agent is "and tell
				// me here", not "start a stranger conversation". `new_once`/`new` are
				// the explicit opt-outs.
				const choice = input.target ?? "this_chat";
				const callingSessionId = currentSessionId?.();
				const target: ScheduleTarget | undefined =
					choice === "this_chat"
						? botId
							? { kind: "session", sessionId: `bot:${botId}` }
							: callingSessionId
								? { kind: "session", sessionId: callingSessionId }
								: undefined
						: { kind: choice };
				const candidate = {
					id: input.id ?? "",
					name: input.name,
					enabled: true,
					...(input.triggers ? { triggers: input.triggers } : { schedule: input.schedule }),
					...(input.endsAt !== undefined ? { endsAt: input.endsAt } : {}),
					prompt: input.prompt,
					cwd: resolveCwd(input.cwd),
					// A task created from a bot's conversation is that bot's
					// routine. Without the owner it would fire in a fresh anonymous
					// session, which is the thing this attribution exists to avoid.
					...(botId ? { botId } : {}),
					...(target ? { target } : {}),
					// A caller-named destination bot (tool `botId` param) decides
					// where a CREATED conversation belongs. With `this_chat` it
					// is ignored by design: this_chat already pins the calling
					// conversation, so a botId beside it would be a second,
					// competing destination declaration — the explicit target
					// choice wins and the botId never silently overrides it.
					...(input.botId && choice !== "this_chat" ? { create: { botId: input.botId } } : {}),
					...(input.model ? { model: input.model } : {}),
					...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
					...(input.preflight ? { preflight: input.preflight } : {}),
					state: { createdAt: Date.now() },
				};
				// Same validator the RPC path uses — a bad schedule must fail
				// here with a clear message, not arm a task that never fires.
				const check = validateCronTask(candidate);
				if (!check.ok) throw new Error(check.error ?? "invalid schedule");
				return this.#upsertCronTask(candidate as CronTask);
			},
			list: async () => this.#cronTasks,
			toggle: async (id, enabled) => {
				const task = this.#cronTasks.find(t => t.id === id);
				if (!task) throw new Error(`unknown task "${id}"`);
				return this.#setTaskEnabled(task, enabled ?? !task.enabled);
			},
			runNow: async id => {
				const task = this.#cronTasks.find(t => t.id === id);
				if (!task) throw new Error(`unknown task "${id}"`);
				void this.#cronRun(task, { label: "manual" });
				return task;
			},
			delete: async id => {
				const task = this.#cronTasks.find(t => t.id === id);
				if (!task) throw new Error(`unknown task "${id}"`);
				await this.deleteTask({ id, cleanup: "none" });
				return task;
			},
			defaultCwd: () => fallbackCwd,
		};
	}

	/** Enable/disable one task in place (RPC + tool handle share this one
	 *  path): recomputes nextRunAt from the same computeNextRun the scanner
	 *  uses, so an ended task toggled back on stays ended. */
	#setTaskEnabled(task: CronTask, enabled: boolean): CronTask {
		task.enabled = enabled;
		task.state.nextRunAt = enabled ? (computeNextRun(task, Date.now()) ?? undefined) : undefined;
		if (!enabled) {
			this.#pendingRuns.delete(task.id);
			this.#consecutiveFailures.delete(task.id);
			this.#persistPendingRuns();
		}
		saveCronTasks(this.#cronTasks);
		this.#deps.onCronsChanged();
		return task;
	}

	/** RPC cron.list：任务全量 + 全局最近 20 条运行记录。 */
	list(): { tasks: CronTask[]; runs: CronRun[] } {
		return { tasks: this.#cronTasks, runs: this.#cronRuns.slice(-20) };
	}

	/** Full in-memory run history (read-only) for cross-source activity aggregation. */
	allRuns(): readonly CronRun[] {
		return this.#cronRuns;
	}

	/** RPC cron.upsert：校验并创建/合并一个例行任务。 */
	upsert(params: unknown): { tasks: CronTask[]; task: CronTask } {
		const { task } = (params ?? {}) as { task?: unknown };
		const check = validateCronTask(task);
		if (!check.ok) throw new Error(`cron.upsert: ${check.error}`);
		const merged = this.#upsertCronTask(task as CronTask);
		return { tasks: this.#cronTasks, task: merged };
	}

	/** RPC cron.runs：单任务运行历史（newest-first，受落盘 100 条窗口上限约束）。 */
	runs(params: unknown): { runs: CronRun[] } {
		// Per-task run history (cron.list only carries the global last
		// 20): newest-first, bounded by the on-disk 100-run window.
		const { id, limit } = (params ?? {}) as { id?: string; limit?: number };
		const cap = Math.min(Math.max(limit ?? 50, 1), 100);
		const runs = (id ? this.#cronRuns.filter(r => r.taskId === id) : this.#cronRuns).slice(-cap).reverse();
		return { runs };
	}

	/** RPC cron.nextRuns：编辑器预览——用 daemon 自己的解析器算未来触发点。 */
	nextRuns(params: unknown): { runs: number[] } {
		// Editor preview: the daemon's own parser (timezone +
		// idle-window semantics) so clients don't fork the logic.
		const { schedule, count } = (params ?? {}) as { schedule?: CronSchedule; count?: number };
		const check = validateCronSchedule(schedule);
		if (!check.ok) throw new Error(`cron.nextRuns: ${check.error}`);
		const runs = nextCronScheduleRuns(schedule as CronSchedule, Date.now(), Math.min(Math.max(count ?? 4, 1), 10));
		return { runs };
	}

	/** RPC cron.delete：删除任务；cleanup="delete" 时连带处置其全部会话。 */
	async deleteTask(params: unknown): Promise<{ tasks: CronTask[] }> {
		const { id, cleanup } = (params ?? {}) as { id?: string; cleanup?: "none" | "archive" | "delete" };
		if (!id) throw new Error("cron.delete: id required");
		this.#pendingRuns.delete(id);
		this.#consecutiveFailures.delete(id);
		this.#persistPendingRuns();
		const task = this.#cronTasks.find(t => t.id === id);
		// A bot-owned routine delivers into that bot's ONE conversation — its
		// sessions are the bot's chat, not the routine's own run sessions. Never
		// delete/archive them on routine removal, even if an old client still
		// sends cleanup:"delete". The GUI hides the option; this is the guard.
		const botOwned = task !== undefined && targetBotIdOf(task) !== undefined;
		const effectiveCleanup = botOwned ? "none" : cleanup;
		this.#cronTasks = this.#cronTasks.filter(t => t.id !== id);
		this.#cronStarting.delete(id);
		saveCronTasks(this.#cronTasks);
		// Task-scoped session disposal (GUI asks after the delete
		// confirm dialog): "delete" removes each session the task ever
		// ran — journal, materialized row AND the SDK transcript file
		// (deleteSession now removes the transcript too), so the
		// file-scan history cannot resurrect it.
		if (effectiveCleanup === "delete" && task) {
			const sessionIds = new Set<string>();
			if (task.state.lastSessionId) sessionIds.add(task.state.lastSessionId);
			for (const run of this.#cronRuns) {
				if (run.taskId === task.id && run.sessionId) sessionIds.add(run.sessionId);
			}
			for (const sid of sessionIds) {
				await this.#deps.deleteSession(sid);
			}
			this.#cronRuns = this.#cronRuns.filter(r => r.taskId !== task.id);
			saveCronRuns(this.#cronRuns);
		}
		this.#deps.onCronsChanged();
		return { tasks: this.#cronTasks };
	}

	/** RPC cron.toggle：启停任务并重算（或清空）下次触发时间。 */
	toggle(params: unknown): { tasks: CronTask[] } {
		const { id, enabled } = (params ?? {}) as { id?: string; enabled?: boolean };
		const task = this.#cronTasks.find(t => t.id === id);
		if (!task) throw new Error(`cron.toggle: unknown task "${id}"`);
		this.#setTaskEnabled(task, enabled !== false);
		return { tasks: this.#cronTasks };
	}

	/**
	 * Disable every routine owned by one bot. Called when the bot is deleted:
	 * the tasks stay visible in the task center (the person's record of what
	 * existed` — disabling is reversible, deleting is not), but they stop
	 * firing into a session that can never be created again.
	 */
	disableForBot(botId: string): number {
		let disabled = 0;
		for (const task of this.#cronTasks) {
			const target = targetOf(task);
			const owned =
				createSpecOf(task).botId === botId || (target.kind === "session" && target.sessionId === `bot:${botId}`);
			if (owned && task.enabled) {
				task.enabled = false;
				task.state.nextRunAt = undefined;
				this.#pendingRuns.delete(task.id);
				this.#consecutiveFailures.delete(task.id);
				disabled += 1;
			}
		}
		if (disabled > 0) {
			this.#persistPendingRuns();
			saveCronTasks(this.#cronTasks);
			this.#deps.onCronsChanged();
		}
		return disabled;
	}

	/**
	 * Disable every routine delivering into one of the given sessions
	 * (#W270, dsbot `stopRoomTasks` parity): called when their group is
	 * deleted, so a routine cannot silently mint a fresh session and keep
	 * firing into a room that no longer exists. Same reversible shape as
	 * disableForBot — tasks stay listed, stopped.
	 */
	disableForSessions(sessionIds: readonly string[]): number {
		const doomed = new Set(sessionIds);
		if (doomed.size === 0) return 0;
		let disabled = 0;
		for (const task of this.#cronTasks) {
			if (!task.enabled) continue;
			const target = targetOf(task);
			const hit =
				(target.kind === "session" && doomed.has(target.sessionId)) ||
				(target.kind === "new_once" &&
					target.createdSessionId !== undefined &&
					doomed.has(target.createdSessionId));
			if (!hit) continue;
			task.enabled = false;
			task.state.nextRunAt = undefined;
			this.#pendingRuns.delete(task.id);
			this.#consecutiveFailures.delete(task.id);
			disabled += 1;
		}
		if (disabled > 0) {
			this.#persistPendingRuns();
			saveCronTasks(this.#cronTasks);
			this.#deps.onCronsChanged();
		}
		return disabled;
	}

	/** RPC cron.runNow：立即在全新会话中执行一次任务（fire-and-forget）。 */
	runNow(params: unknown): { ok: true; tasks: CronTask[] } {
		const { id } = (params ?? {}) as { id?: string };
		const task = this.#cronTasks.find(t => t.id === id);
		if (!task) throw new Error(`cron.runNow: unknown task "${id}"`);
		void this.#cronRun(task, { label: "manual" });
		this.#deps.onCronsChanged();
		return { ok: true, tasks: this.#cronTasks };
	}
}
