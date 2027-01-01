/**
 * Pure, zero-LLM read-only aggregator backing `bot.activity.list`.
 *
 * Collects five sources for a single bot:
 *   1. `helper`  — background `run_subagent` records (`<agentDir>/helpers/*.json`)
 *   2. `work`    — cross-bot `delegate_bot` records (`<agentDir>/works/*.json`)
 *   3. `routine` — bot-owned `CronTask` runs
 *   4. `turn`    — substantive settled private-chat turns (current + rolled parts)
 *   5. `channel` — outbound external channel / mail delivery receipts
 */
import type {
	BotActivityItem,
	BotActivityKind,
	BotActivityListParams,
	BotActivityListResult,
	BotActivityStatus,
} from "@musepi/pi-wire";
import { BOT_ACTIVITY_DEFAULT_LIMIT, BOT_ACTIVITY_MAX_LIMIT } from "@musepi/pi-wire";
import { type CronRun, type CronTask, loadCronRuns, targetOf } from "../config/crons-store";
import { helpersForBot } from "./helpers/store";
import { readBot } from "./store";
import { listBotWorks } from "./work";

/** Minimal session-entry shape required for turn and channel extraction. */
export interface ActivitySessionEntry {
	id: string;
	type: string;
	timestamp?: string;
	message?: {
		role?: string;
		content?: unknown;
		synthetic?: boolean;
		stopReason?: string;
		errorMessage?: string;
		timestamp?: number;
		duration?: number;
		toolCallId?: string;
		toolName?: string;
		details?: unknown;
		isError?: boolean;
		startedAt?: number;
		durationMs?: number;
	};
}

export interface BotActivityDeps {
	agentDir: string;
	listAllRoutines?(): readonly CronTask[];
	listAllRoutineRuns?(): readonly CronRun[];
	botSessionIds?(botId: string): readonly string[];
	readSessionEntries?(sessionId: string): readonly ActivitySessionEntry[];
	resolveBotName?(botId: string): string;
}

const TITLE_LIMIT = 60;
const SUMMARY_LIMIT = 140;

const CHANNEL_TOOL_RE =
	/^(?:mail_(?:send|reply|forward|draft)|(?:lark|feishu|telegram|discord|wechat|channel)(?:_[a-z0-9_]+)?)$/i;
const LARK_CLI_SEND_RE = /\blark-cli\b.*\b(?:send|reply|post|forward|message)\b/i;

function compactText(raw: string | undefined | null): string {
	if (!raw) return "";
	return raw
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function truncateText(raw: string | undefined | null, max: number): string {
	const cleaned = compactText(raw);
	if (cleaned.length <= max) return cleaned;
	return `${cleaned.slice(0, Math.max(0, max - 1))}…`;
}

function extractTextContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const rec = block as { type?: unknown; text?: unknown };
		if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim()) {
			parts.push(rec.text.trim());
		}
	}
	return parts.join(" ");
}

function entryTs(entry: ActivitySessionEntry): number {
	const msgTs = entry.message?.timestamp;
	if (typeof msgTs === "number" && Number.isFinite(msgTs) && msgTs > 0) return msgTs;
	if (entry.timestamp) {
		const parsed = Date.parse(entry.timestamp);
		if (Number.isFinite(parsed) && parsed > 0) return parsed;
	}
	return 0;
}

function mapWorkStatus(status: string): BotActivityStatus {
	if (status === "running") return "running";
	if (status === "done") return "completed";
	if (status === "cancelled" || status === "abandoned") return "stopped";
	return "failed";
}

function mapRoutineStatus(status: string): BotActivityStatus {
	if (status === "running") return "running";
	if (status === "success" || status === "ok" || status === "completed") return "completed";
	if (status === "idle" || status === "skipped" || status === "cancelled" || status === "paused") return "stopped";
	return "failed";
}

function isChannelToolName(name: string): boolean {
	return CHANNEL_TOOL_RE.test(name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, ""));
}

function isChannelDeliveryCall(name: string, args: unknown): boolean {
	if (isChannelToolName(name)) return true;
	if ((name === "bash" || name === "shell" || name === "exec") && args && typeof args === "object") {
		const cmd = (args as { command?: unknown }).command;
		if (typeof cmd === "string" && LARK_CLI_SEND_RE.test(cmd)) return true;
	}
	return false;
}

function channelTargetTitle(toolName: string, args: unknown): string {
	if (args && typeof args === "object") {
		const rec = args as Record<string, unknown>;
		const subject = typeof rec.subject === "string" ? rec.subject.trim() : "";
		const to = typeof rec.to === "string" ? rec.to.trim() : "";
		if (subject) return truncateText(subject, TITLE_LIMIT);
		if (to) return truncateText(`${toolName} → ${to}`, TITLE_LIMIT);
		const chatId = typeof rec.chat_id === "string" ? rec.chat_id.trim() : "";
		if (chatId) return truncateText(`${toolName} → ${chatId}`, TITLE_LIMIT);
	}
	return truncateText(toolName, TITLE_LIMIT);
}

function routineBelongsToBot(task: CronTask, botId: string, ownedSessionIds: ReadonlySet<string>): boolean {
	if (task.botId === botId) return true;
	const target = targetOf(task);
	if (target.kind === "session" && ownedSessionIds.has(target.sessionId)) return true;
	if (task.state?.lastSessionId && ownedSessionIds.has(task.state.lastSessionId)) return true;
	return false;
}

function clampLimit(raw: number | undefined): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) return BOT_ACTIVITY_DEFAULT_LIMIT;
	return Math.min(BOT_ACTIVITY_MAX_LIMIT, Math.max(1, Math.floor(raw)));
}

/** Collect `turn` and `channel` activity items from one bot-owned session. */
function collectSessionActivity(
	botId: string,
	sessionId: string,
	entries: readonly ActivitySessionEntry[],
	out: BotActivityItem[],
): void {
	const callArgs = new Map<string, { name: string; args: unknown }>();
	let currentTurnAnchor: { entryId: string; title: string; startedAt: number } | null = null;
	let lastAssistant: {
		entryId: string;
		text: string;
		timestamp: number;
		stopReason?: string;
		errorMessage?: string;
		hasToolCalls: boolean;
		duration?: number;
	} | null = null;

	const flushTurn = (): void => {
		if (!currentTurnAnchor || !lastAssistant) return;
		const status: BotActivityStatus =
			lastAssistant.stopReason === "error"
				? "failed"
				: lastAssistant.stopReason === "aborted"
					? "stopped"
					: "completed";
		const summaryRaw =
			lastAssistant.text ||
			lastAssistant.errorMessage ||
			(status === "stopped" ? "Turn stopped" : status === "failed" ? "Turn failed" : "");
		if (!summaryRaw && !lastAssistant.hasToolCalls) return;
		const durationMs =
			typeof lastAssistant.duration === "number" && Number.isFinite(lastAssistant.duration)
				? lastAssistant.duration
				: currentTurnAnchor.startedAt > 0 && lastAssistant.timestamp >= currentTurnAnchor.startedAt
					? lastAssistant.timestamp - currentTurnAnchor.startedAt
					: undefined;
		out.push({
			id: `turn:${sessionId}:${currentTurnAnchor.entryId}`,
			botId,
			kind: "turn",
			status,
			title: truncateText(currentTurnAnchor.title, TITLE_LIMIT) || "Chat turn",
			summary: truncateText(summaryRaw, SUMMARY_LIMIT),
			timestamp: lastAssistant.timestamp || currentTurnAnchor.startedAt,
			...(durationMs !== undefined ? { durationMs } : {}),
			target: { type: "turn", sessionId, entryId: lastAssistant.entryId },
		});
	};

	for (const entry of entries) {
		if (entry.type !== "message" || !entry.message) continue;
		const msg = entry.message;

		if (msg.role === "user") {
			flushTurn();
			lastAssistant = null;
			if (msg.synthetic === true) {
				currentTurnAnchor = null;
				continue;
			}
			const text = extractTextContent(msg.content);
			if (!text.trim()) {
				currentTurnAnchor = null;
				continue;
			}
			currentTurnAnchor = { entryId: entry.id, title: text, startedAt: entryTs(entry) };
			continue;
		}

		if (msg.role === "assistant") {
			let hasToolCalls = false;
			if (Array.isArray(msg.content)) {
				for (const block of msg.content) {
					if (!block || typeof block !== "object") continue;
					const rec = block as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
					if (rec.type === "toolCall" && typeof rec.id === "string" && typeof rec.name === "string") {
						hasToolCalls = true;
						callArgs.set(rec.id, { name: rec.name, args: rec.arguments });
					}
				}
			}
			const text = extractTextContent(msg.content);
			lastAssistant = {
				entryId: entry.id,
				text,
				timestamp: entryTs(entry),
				stopReason: msg.stopReason,
				errorMessage: msg.errorMessage,
				hasToolCalls,
				duration: msg.duration,
			};
			continue;
		}

		if (msg.role === "toolResult" && typeof msg.toolCallId === "string" && typeof msg.toolName === "string") {
			const call = callArgs.get(msg.toolCallId);
			const ts = entryTs(entry);
			if (isChannelDeliveryCall(msg.toolName, call?.args)) {
				const resultText = extractTextContent(msg.content);
				out.push({
					id: `channel:${sessionId}:${msg.toolCallId}`,
					botId,
					kind: "channel",
					status: msg.isError ? "failed" : "completed",
					title: channelTargetTitle(msg.toolName, call?.args),
					summary: truncateText(resultText || (msg.isError ? "Delivery failed" : "Delivered"), SUMMARY_LIMIT),
					timestamp: ts,
					...(typeof msg.durationMs === "number" && Number.isFinite(msg.durationMs)
						? { durationMs: msg.durationMs }
						: {}),
					target: { type: "turn", sessionId, entryId: entry.id },
				});
				continue;
			}
			if (msg.toolName === "run_code" && msg.details && typeof msg.details === "object") {
				const subCalls = (msg.details as { subCalls?: unknown }).subCalls;
				if (!Array.isArray(subCalls)) continue;
				for (let s = 0; s < subCalls.length; s++) {
					const sub = subCalls[s];
					if (!sub || typeof sub !== "object") continue;
					const subRec = sub as {
						toolCallId?: unknown;
						name?: unknown;
						args?: unknown;
						result?: { content?: unknown; isError?: unknown };
					};
					if (typeof subRec.name !== "string" || !isChannelDeliveryCall(subRec.name, subRec.args)) continue;
					const subId = typeof subRec.toolCallId === "string" ? subRec.toolCallId : `${msg.toolCallId}:sub:${s}`;
					const subText = extractTextContent(subRec.result?.content);
					const subErr = subRec.result?.isError === true || msg.isError === true;
					out.push({
						id: `channel:${sessionId}:${subId}`,
						botId,
						kind: "channel",
						status: subErr ? "failed" : "completed",
						title: channelTargetTitle(subRec.name, subRec.args),
						summary: truncateText(subText || (subErr ? "Delivery failed" : "Delivered"), SUMMARY_LIMIT),
						timestamp: ts,
						target: { type: "turn", sessionId, entryId: entry.id },
					});
				}
			}
		}
	}

	flushTurn();
}

/**
 * Aggregate a bot's unified activity feed across all 5 sources with stable
 * `${kind}:${sourceId}` deduplication, pinned `running` separation, strict
 * descending timestamp order, kind filtering, and cursor pagination.
 */
export function aggregateBotActivity(params: BotActivityListParams, deps: BotActivityDeps): BotActivityListResult {
	const { botId, kinds, beforeTimestamp } = params;
	const limit = clampLimit(params.limit);
	const allowedKinds = kinds && kinds.length > 0 ? new Set<BotActivityKind>(kinds) : null;
	const resolveName = (id: string): string =>
		deps.resolveBotName ? deps.resolveBotName(id) : (readBot(id, deps.agentDir)?.name ?? id);

	const collected: BotActivityItem[] = [];

	// 1. Background helpers (`run_subagent`)
	for (const helper of helpersForBot(botId, deps.agentDir)) {
		const isRunning = helper.status === "running";
		const timestamp = isRunning
			? helper.updatedAt || helper.createdAt
			: helper.completedAt || helper.updatedAt || helper.createdAt;
		const detail = helper.result || helper.progress || helper.task;
		const durationMs =
			helper.completedAt !== undefined && helper.completedAt >= helper.createdAt
				? helper.completedAt - helper.createdAt
				: helper.updatedAt >= helper.createdAt
					? helper.updatedAt - helper.createdAt
					: undefined;
		collected.push({
			id: `helper:${helper.id}`,
			botId,
			kind: "helper",
			status: helper.status,
			title: truncateText(helper.name || helper.task, TITLE_LIMIT),
			summary: truncateText(
				isRunning ? helper.progress || helper.task : helper.result || helper.task,
				SUMMARY_LIMIT,
			),
			timestamp,
			...(durationMs !== undefined ? { durationMs } : {}),
			...(isRunning ? { helperId: helper.id } : {}),
			target: { type: "recap", detail },
		});
	}

	// 2. Cross-bot delegations (`delegate_bot`)
	for (const work of listBotWorks({}, deps.agentDir)) {
		if (work.fromBotId !== botId && work.toBotId !== botId) continue;
		const routeLabel = `${resolveName(work.fromBotId)} → ${resolveName(work.toBotId)}`;
		const durationMs = work.updatedAt >= work.createdAt ? work.updatedAt - work.createdAt : undefined;
		collected.push({
			id: `work:${work.id}`,
			botId,
			kind: "work",
			status: mapWorkStatus(work.status),
			title: truncateText(work.task, TITLE_LIMIT),
			summary: truncateText(work.reply || work.error || work.question || work.task, SUMMARY_LIMIT),
			timestamp: work.updatedAt || work.createdAt,
			...(durationMs !== undefined ? { durationMs } : {}),
			routeLabel,
			target: { type: "recap", detail: work.reply || work.error || work.task },
		});
	}

	// Resolve all owned sessions (current + rolled parts + host lookup)
	const bot = readBot(botId, deps.agentDir);
	const ownedSessions = new Set<string>();
	if (bot?.currentSessionId) ownedSessions.add(bot.currentSessionId);
	for (const partId of bot?.parts ?? []) {
		if (partId) ownedSessions.add(partId);
	}
	for (const sid of deps.botSessionIds?.(botId) ?? []) {
		if (sid) ownedSessions.add(sid);
	}

	// 3. Routines (cron / webhook / watch / mail / channel triggers)
	const routines = deps.listAllRoutines?.() ?? [];
	const botTasks = new Map<string, CronTask>();
	for (const task of routines) {
		if (routineBelongsToBot(task, botId, ownedSessions)) {
			botTasks.set(task.id, task);
		}
	}
	if (botTasks.size > 0) {
		const runs = deps.listAllRoutineRuns?.() ?? loadCronRuns();
		for (const run of runs) {
			const task = botTasks.get(run.taskId);
			if (!task) continue;
			const status = mapRoutineStatus(run.status);
			const ts = status === "running" ? run.startedAt : (run.finishedAt ?? run.startedAt);
			const durationMs =
				run.finishedAt !== undefined && run.finishedAt >= run.startedAt
					? run.finishedAt - run.startedAt
					: undefined;
			const detail = run.summary || run.error || run.note || task.prompt;
			collected.push({
				id: `routine:${run.id}`,
				botId,
				kind: "routine",
				status,
				title: truncateText(task.name || task.prompt, TITLE_LIMIT),
				summary: truncateText(detail, SUMMARY_LIMIT),
				timestamp: ts,
				...(durationMs !== undefined ? { durationMs } : {}),
				target: { type: "recap", detail },
			});
		}
	}

	// 4 & 5. Settled chat turns + outbound channel delivery receipts
	if (deps.readSessionEntries) {
		for (const sessionId of ownedSessions) {
			const entries = deps.readSessionEntries(sessionId);
			if (entries.length === 0) continue;
			collectSessionActivity(botId, sessionId, entries, collected);
		}
	}

	// Deduplicate by stable `${kind}:${sourceId}` key (latest timestamp wins on conflict)
	const deduped = new Map<string, BotActivityItem>();
	for (const item of collected) {
		if (allowedKinds && !allowedKinds.has(item.kind)) continue;
		const existing = deduped.get(item.id);
		if (!existing || item.timestamp >= existing.timestamp) {
			deduped.set(item.id, item);
		}
	}

	const running: BotActivityItem[] = [];
	const history: BotActivityItem[] = [];
	for (const item of deduped.values()) {
		if (item.status === "running") running.push(item);
		else history.push(item);
	}

	running.sort((a, b) => b.timestamp - a.timestamp || b.id.localeCompare(a.id));
	history.sort((a, b) => b.timestamp - a.timestamp || b.id.localeCompare(a.id));

	const pagedSource =
		typeof beforeTimestamp === "number" && Number.isFinite(beforeTimestamp)
			? history.filter(item => item.timestamp < beforeTimestamp)
			: history;
	const items = pagedSource.slice(0, limit);
	const hasMore = pagedSource.length > limit;
	const nextBeforeTimestamp = hasMore ? items[items.length - 1]?.timestamp : undefined;

	return {
		running,
		items,
		...(nextBeforeTimestamp !== undefined ? { nextBeforeTimestamp } : {}),
	};
}
