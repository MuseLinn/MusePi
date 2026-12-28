/**
 * Unified subagent bridge for external local-agent providers (Claude Code,
 * Codex, and ACP dialects such as Grok / OpenCode).
 *
 * Translates normalized {@link LocalSubagentUpdate} events emitted by any
 * local-agent driver or ACP dialect into the exact two surfaces MusePi's
 * daemon and UI already consume for native `task` subagents:
 *
 * 1. Daemon EventBus channels (`TASK_SUBAGENT_LIFECYCLE_CHANNEL` and
 *    `TASK_SUBAGENT_PROGRESS_CHANNEL`), stamped with the owning `sessionId` so
 *    multi-session daemons route updates only to that session's subscribers.
 * 2. Standard v3 subagent JSONL transcripts inside the parent session's product
 *    directory (`<parentSessionBase>/<agentId>.jsonl`), carrying a `session`
 *    header and `session_init.agent` record so `listSubagentSessions`,
 *    `session.tree`, and remote/WSL sidebars discover and render the child
 *    sessions identically to native MusePi subagents.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { sessionProductDir } from "../daemon/subagent-transcripts";
import {
	type AgentProgress,
	oneLineLabel,
	type SubagentLifecyclePayload,
	type SubagentProgressPayload,
	TASK_SUBAGENT_LIFECYCLE_CHANNEL,
	TASK_SUBAGENT_PROGRESS_CHANNEL,
} from "../task/types";
import type { EventBus } from "../utils/event-bus";

/** Normalized subagent lifecycle / progress event from any external local agent. */
export type LocalSubagentUpdate =
	| {
			kind: "spawn";
			/** Provider-side stable id (Claude tool_use id, ACP subagent/toolCall id, Codex item/thread id). */
			externalId: string;
			/** Agent role / type name (e.g. "Explore", "researcher", "subagent"). */
			agent: string;
			/** Full task prompt or title assigned to the subagent. */
			task?: string;
			/** Short human-readable description shown in progress cards & sidebar. */
			description?: string;
			parentToolCallId?: string;
			/** Provider-side child session id when distinct from parent (e.g. Grok/Droid ACP child session). */
			childSessionId?: string;
			model?: string;
			detached?: boolean;
	  }
	| {
			kind: "progress";
			externalId: string;
			agent?: string;
			task?: string;
			description?: string;
			childSessionId?: string;
			textDelta?: string;
			thinkingDelta?: string;
			currentTool?: string;
			currentToolArgs?: string;
			completedTool?: { tool: string; args?: string; isError?: boolean; output?: string };
			lastIntent?: string;
			tokens?: number;
			cost?: number;
			resolvedModel?: string;
	  }
	| {
			kind: "finish";
			externalId: string;
			status: "completed" | "failed" | "aborted";
			output?: string;
			error?: string;
			resolvedModel?: string;
			tokens?: number;
			cost?: number;
	  };

export interface ExternalSubagentCapabilities {
	canKill: boolean;
	canRevive: boolean;
	canChat: boolean;
}

export interface ExternalSubagentBridgeOptions {
	eventBus?: EventBus;
	sessionId?: string;
	parentSessionFile?: string;
	cwd?: string;
	engineId?: string;
	/** Minimum interval (ms) between pure text/thinking progress broadcasts. */
	textEmitThrottleMs?: number;
	/** Driver-level cancellation callback for stopping a single external subagent. */
	onCancelSubagent?: (externalId: string, options?: { childSessionId?: string }) => Promise<boolean>;
	/** Driver-level follow-up message callback for continuing a single external subagent (e.g. Codex child thread). */
	onSendSubagentMessage?: (
		externalId: string,
		text: string,
		options?: { childSessionId?: string },
	) => Promise<boolean>;
	/** Compute per-subagent UI control capabilities. */
	resolveCapabilities?: (externalId: string, options?: { childSessionId?: string }) => ExternalSubagentCapabilities;
}

export interface LiveExternalSubagentSummary {
	id: string;
	externalId: string;
	displayName: string;
	agent: string;
	parentSessionId?: string;
	status: "running" | "idle" | "aborted";
	activity?: string;
	lastActivity: number;
	capabilities: ExternalSubagentCapabilities;
}

const MAX_RECENT_TOOLS = 8;
const MAX_RECENT_OUTPUT = 8;
const DEFAULT_TEXT_EMIT_THROTTLE_MS = 120;

interface TrackedSubagent {
	externalId: string;
	id: string;
	transcriptSessionId: string;
	providerChildSessionId?: string;
	index: number;
	agent: string;
	task: string;
	description?: string;
	parentToolCallId?: string;
	detached?: boolean;
	startedAtMs: number;
	lastActivityMs: number;
	finished: boolean;
	status: AgentProgress["status"];
	sessionFile?: string;
	lastEntryId: string | null;
	currentTool?: string;
	currentToolArgs?: string;
	currentToolStartMs?: number;
	recentTools: Array<{ tool: string; args: string; endMs: number }>;
	recentOutput: string[];
	toolCount: number;
	requests: number;
	tokens: number;
	cost: number;
	lastIntent?: string;
	resolvedModel?: string;
	bufferedText: string;
	bufferedThinking: string;
	emittedTranscriptText: string;
	lastProgressEmitMs: number;
}

function shortId(): string {
	return crypto.randomBytes(4).toString("hex");
}

function sanitizeStem(raw: string, fallbackIndex: number): string {
	const cleaned = raw
		.trim()
		.replace(/[^A-Za-z0-9._-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
	const base = cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : `subagent-${fallbackIndex + 1}`;
	// Never collide with the reserved `__advisor` transcript namespace.
	return base.startsWith("__advisor") ? `ext-${base}` : base;
}

function appendRecentLines(target: string[], text: string): void {
	const lines = text
		.split(/\r?\n/)
		.map(line => line.trim())
		.filter(Boolean);
	if (lines.length === 0) return;
	for (const line of lines) {
		const clipped = oneLineLabel(line, 160);
		if (!clipped) continue;
		if (target[target.length - 1] === clipped) continue;
		target.push(clipped);
		if (target.length > MAX_RECENT_OUTPUT) {
			target.shift();
		}
	}
}

export class ExternalSubagentBridge {
	readonly #eventBus?: EventBus;
	readonly #sessionId?: string;
	readonly #parentSessionFile?: string;
	readonly #cwd: string;
	readonly #engineId?: string;
	readonly #textEmitThrottleMs: number;
	readonly #onCancelSubagent?: (externalId: string, options?: { childSessionId?: string }) => Promise<boolean>;
	readonly #onSendSubagentMessage?: (
		externalId: string,
		text: string,
		options?: { childSessionId?: string },
	) => Promise<boolean>;
	readonly #resolveCapabilities?: (
		externalId: string,
		options?: { childSessionId?: string },
	) => ExternalSubagentCapabilities;
	readonly #byExternalId = new Map<string, TrackedSubagent>();
	readonly #byAgentId = new Map<string, TrackedSubagent>();
	readonly #usedIds = new Set<string>();
	#nextIndex = 0;

	constructor(options: ExternalSubagentBridgeOptions = {}) {
		this.#eventBus = options.eventBus;
		this.#sessionId = options.sessionId;
		this.#parentSessionFile = options.parentSessionFile;
		this.#cwd = options.cwd ?? process.cwd();
		this.#engineId = options.engineId;
		this.#textEmitThrottleMs = options.textEmitThrottleMs ?? DEFAULT_TEXT_EMIT_THROTTLE_MS;
		this.#onCancelSubagent = options.onCancelSubagent;
		this.#onSendSubagentMessage = options.onSendSubagentMessage;
		this.#resolveCapabilities = options.resolveCapabilities;
	}

	/** Number of currently active (non-finished) subagents tracked by this bridge. */
	get activeCount(): number {
		let count = 0;
		for (const item of this.#byExternalId.values()) {
			if (!item.finished) count++;
		}
		return count;
	}

	/** Return the persisted transcript path for a tracked external subagent id, if any. */
	getSessionFile(externalId: string): string | undefined {
		return this.#byExternalId.get(externalId)?.sessionFile;
	}

	/** Return the MusePi agent id allocated for an external id, if tracked. */
	getAgentId(externalId: string): string | undefined {
		return this.#byExternalId.get(externalId)?.id;
	}

	/** Whether this bridge tracks an agent by either its MusePi agentId or raw externalId. */
	hasAgent(idOrExternalId: string): boolean {
		return this.#byAgentId.has(idOrExternalId) || this.#byExternalId.has(idOrExternalId);
	}

	#capabilitiesFor(item: TrackedSubagent): ExternalSubagentCapabilities {
		const opts = item.providerChildSessionId ? { childSessionId: item.providerChildSessionId } : undefined;
		if (this.#resolveCapabilities) {
			return this.#resolveCapabilities(item.externalId, opts);
		}
		return {
			canKill: Boolean(this.#onCancelSubagent),
			canRevive: false,
			canChat: Boolean(this.#onSendSubagentMessage),
		};
	}

	#summaryFor(item: TrackedSubagent): LiveExternalSubagentSummary {
		return {
			id: item.id,
			externalId: item.externalId,
			displayName: item.description || item.id,
			agent: item.agent,
			...(this.#sessionId ? { parentSessionId: this.#sessionId } : {}),
			status: item.finished ? (item.status === "aborted" ? "aborted" : "idle") : "running",
			activity: item.currentTool
				? `${item.currentTool}${item.currentToolArgs ? `: ${item.currentToolArgs}` : ""}`
				: (item.lastIntent ?? item.description),
			lastActivity: item.lastActivityMs,
			capabilities: this.#capabilitiesFor(item),
		};
	}

	/** Snapshot of all currently running external subagents for daemon roster/list RPCs. */
	listRunning(): LiveExternalSubagentSummary[] {
		const out: LiveExternalSubagentSummary[] = [];
		for (const item of this.#byExternalId.values()) {
			if (item.finished) continue;
			out.push(this.#summaryFor(item));
		}
		return out;
	}

	/** Look up a single tracked agent's live summary by MusePi agentId or externalId (running only). */
	getSummary(idOrExternalId: string): LiveExternalSubagentSummary | undefined {
		const item = this.#byAgentId.get(idOrExternalId) ?? this.#byExternalId.get(idOrExternalId);
		if (!item || item.finished) return undefined;
		return this.#summaryFor(item);
	}

	/** Look up any tracked external subagent's status and control capabilities (running or finished). */
	getInfo(idOrExternalId: string): LiveExternalSubagentSummary | undefined {
		const item = this.#byAgentId.get(idOrExternalId) ?? this.#byExternalId.get(idOrExternalId);
		if (!item) return undefined;
		return this.#summaryFor(item);
	}

	/** Request driver-level cancellation for one external subagent and mark it aborted. */
	async cancelById(idOrExternalId: string): Promise<boolean> {
		const tracked = this.#byAgentId.get(idOrExternalId) ?? this.#byExternalId.get(idOrExternalId);
		if (!tracked) return false;
		if (tracked.finished) return true;
		if (!this.#capabilitiesFor(tracked).canKill || !this.#onCancelSubagent) return false;
		let cancelled = false;
		try {
			cancelled = await this.#onCancelSubagent(tracked.externalId, {
				...(tracked.providerChildSessionId ? { childSessionId: tracked.providerChildSessionId } : {}),
			});
		} catch {
			return false;
		}
		if (!cancelled) return false;
		this.#handleFinish({
			kind: "finish",
			externalId: tracked.externalId,
			status: "aborted",
			error: "Cancelled by user",
		});
		return true;
	}

	/** Send a follow-up user message to a tracked external subagent when the provider supports it (e.g. Codex child thread). */
	async sendMessageById(
		idOrExternalId: string,
		text: string,
	): Promise<{ ok: boolean; handled: boolean; sessionId?: string; error?: string }> {
		const tracked = this.#byAgentId.get(idOrExternalId) ?? this.#byExternalId.get(idOrExternalId);
		if (!tracked) return { ok: false, handled: false };
		const trimmed = text.trim();
		if (!trimmed) return { ok: false, handled: true, error: "empty message" };
		if (!this.#capabilitiesFor(tracked).canChat || !this.#onSendSubagentMessage) {
			return { ok: false, handled: true, error: "external subagent does not support follow-up chat" };
		}
		let sent = false;
		try {
			sent = await this.#onSendSubagentMessage(tracked.externalId, trimmed, {
				...(tracked.providerChildSessionId ? { childSessionId: tracked.providerChildSessionId } : {}),
			});
		} catch (error) {
			return {
				ok: false,
				handled: true,
				error: error instanceof Error ? error.message : String(error),
			};
		}
		if (!sent) {
			return { ok: false, handled: true, error: `failed to message external subagent ${tracked.id}` };
		}
		const nowMs = Date.now();
		tracked.finished = false;
		tracked.status = "running";
		tracked.lastActivityMs = nowMs;
		tracked.lastIntent = oneLineLabel(trimmed, 120);
		if (tracked.sessionFile) {
			const msgId = shortId();
			try {
				fs.appendFileSync(
					tracked.sessionFile,
					`${JSON.stringify({
						type: "message",
						id: msgId,
						parentId: tracked.lastEntryId,
						timestamp: new Date(nowMs).toISOString(),
						message: {
							role: "user",
							content: [{ type: "text", text: trimmed }],
							timestamp: nowMs,
						},
					})}\n`,
					"utf-8",
				);
				tracked.lastEntryId = msgId;
			} catch {
				// Best-effort transcript append.
			}
		}
		this.#emitLifecycle(tracked, "started");
		this.#emitProgress(tracked, true);
		return { ok: true, handled: true, sessionId: tracked.transcriptSessionId };
	}

	/** Apply one normalized external subagent update. */
	apply(update: LocalSubagentUpdate): void {
		const externalId = update.externalId.trim();
		if (!externalId) return;
		if (update.kind === "spawn") {
			this.#handleSpawn({ ...update, externalId });
			return;
		}
		if (update.kind === "progress") {
			this.#handleProgress({ ...update, externalId });
			return;
		}
		this.#handleFinish({ ...update, externalId });
	}

	/** Settle any still-running non-detached subagents when the parent turn ends or aborts. */
	settleActive(status: "completed" | "aborted"): void {
		for (const tracked of this.#byExternalId.values()) {
			if (tracked.finished) continue;
			if (tracked.detached && status === "completed") continue;
			this.#handleFinish({
				kind: "finish",
				externalId: tracked.externalId,
				status,
			});
		}
	}

	#allocateId(agent: string, externalId: string, index: number): string {
		const agentPart = sanitizeStem(agent, index);
		const suffix = sanitizeStem(externalId, index).slice(-8);
		let candidate = `${agentPart}-${suffix}`;
		if (candidate.length > 64) candidate = candidate.slice(0, 64);
		let attempt = 1;
		while (this.#usedIds.has(candidate)) {
			attempt++;
			candidate = `${agentPart}-${suffix}-${attempt}`;
		}
		this.#usedIds.add(candidate);
		return candidate;
	}

	#initTranscript(tracked: TrackedSubagent): void {
		const productDir = sessionProductDir(this.#parentSessionFile);
		if (!productDir) return;
		const filePath = path.join(productDir, `${tracked.id}.jsonl`);
		const nowIso = new Date(tracked.startedAtMs).toISOString();
		const title = oneLineLabel(tracked.description || tracked.task || tracked.agent, 80);
		const initId = shortId();
		const lines: string[] = [
			JSON.stringify({
				type: "session",
				version: 3,
				id: tracked.transcriptSessionId,
				timestamp: nowIso,
				cwd: this.#cwd,
				parentSession: this.#parentSessionFile,
				title,
			}),
			JSON.stringify({
				type: "session_init",
				id: initId,
				parentId: null,
				timestamp: nowIso,
				systemPrompt: "",
				agent: tracked.agent,
			}),
		];
		tracked.lastEntryId = initId;
		if (tracked.task.trim()) {
			const msgId = shortId();
			lines.push(
				JSON.stringify({
					type: "message",
					id: msgId,
					parentId: initId,
					timestamp: nowIso,
					message: {
						role: "user",
						content: [{ type: "text", text: tracked.task }],
						timestamp: tracked.startedAtMs,
					},
				}),
			);
			tracked.lastEntryId = msgId;
		}
		try {
			fs.mkdirSync(productDir, { recursive: true });
			fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf-8");
			tracked.sessionFile = filePath;
		} catch {
			// Transcript persistence is best-effort; never fail the parent turn.
		}
	}

	#appendTranscriptMessage(
		tracked: TrackedSubagent,
		content: Array<{ type: "text"; text: string } | { type: "thinking"; thinking: string }>,
		stopReason: "stop" | "error" | "aborted" = "stop",
		errorMessage?: string,
	): void {
		if (!tracked.sessionFile || content.length === 0) return;
		const nowMs = Date.now();
		const msgId = shortId();
		const entry = {
			type: "message",
			id: msgId,
			parentId: tracked.lastEntryId,
			timestamp: new Date(nowMs).toISOString(),
			message: {
				role: "assistant",
				content,
				api: "local-acp",
				provider: "local",
				model: tracked.resolvedModel ?? this.#engineId ?? "external",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: tracked.tokens,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: tracked.cost },
				},
				stopReason,
				...(errorMessage ? { errorMessage } : {}),
				timestamp: nowMs,
			},
		};
		try {
			fs.appendFileSync(tracked.sessionFile, `${JSON.stringify(entry)}\n`, "utf-8");
			tracked.lastEntryId = msgId;
		} catch {
			// Best-effort transcript append.
		}
	}

	#flushBufferedAssistant(
		tracked: TrackedSubagent,
		stopReason: "stop" | "error" | "aborted" = "stop",
		errorMessage?: string,
	): void {
		const blocks: Array<{ type: "text"; text: string } | { type: "thinking"; thinking: string }> = [];
		const thinking = tracked.bufferedThinking.trim();
		const text = tracked.bufferedText.trim();
		if (thinking) blocks.push({ type: "thinking", thinking });
		if (text) {
			blocks.push({ type: "text", text });
			tracked.emittedTranscriptText = tracked.emittedTranscriptText
				? `${tracked.emittedTranscriptText}\n${text}`
				: text;
		}
		tracked.bufferedThinking = "";
		tracked.bufferedText = "";
		if (blocks.length > 0) {
			tracked.requests++;
			this.#appendTranscriptMessage(tracked, blocks, stopReason, errorMessage);
		}
	}

	#ensureTracked(
		externalId: string,
		defaults: {
			agent?: string;
			task?: string;
			description?: string;
			parentToolCallId?: string;
			childSessionId?: string;
			model?: string;
			detached?: boolean;
		},
	): { tracked: TrackedSubagent; created: boolean } {
		const existing = this.#byExternalId.get(externalId);
		if (existing) return { tracked: existing, created: false };
		const index = this.#nextIndex++;
		const agent = defaults.agent?.trim() || "subagent";
		const task = defaults.task?.trim() || defaults.description?.trim() || agent;
		const description = defaults.description?.trim() || oneLineLabel(task, 80);
		const id = this.#allocateId(agent, externalId, index);
		const nowMs = Date.now();
		const tracked: TrackedSubagent = {
			externalId,
			id,
			transcriptSessionId: crypto.randomUUID(),
			providerChildSessionId: defaults.childSessionId?.trim() || undefined,
			index,
			agent,
			task,
			description,
			parentToolCallId: defaults.parentToolCallId,
			detached: defaults.detached,
			startedAtMs: nowMs,
			lastActivityMs: nowMs,
			finished: false,
			status: "running",
			lastEntryId: null,
			recentTools: [],
			recentOutput: [],
			toolCount: 0,
			requests: 0,
			tokens: 0,
			cost: 0,
			resolvedModel: defaults.model ?? this.#engineId,
			bufferedText: "",
			bufferedThinking: "",
			emittedTranscriptText: "",
			lastProgressEmitMs: 0,
		};
		this.#byExternalId.set(externalId, tracked);
		this.#byAgentId.set(id, tracked);
		this.#initTranscript(tracked);
		this.#emitLifecycle(tracked, "started");
		this.#emitProgress(tracked, true);
		return { tracked, created: true };
	}

	#handleSpawn(update: Extract<LocalSubagentUpdate, { kind: "spawn" }>): void {
		const { tracked, created } = this.#ensureTracked(update.externalId, update);
		if (created) return;
		tracked.lastActivityMs = Date.now();
		// Refresh metadata if a follow-up spawn carries richer task/description/model.
		if (update.agent.trim()) tracked.agent = update.agent.trim();
		if (update.task?.trim()) tracked.task = update.task.trim();
		if (update.description?.trim()) tracked.description = update.description.trim();
		if (update.model?.trim()) tracked.resolvedModel = update.model.trim();
		if (update.parentToolCallId) tracked.parentToolCallId = update.parentToolCallId;
		if (update.childSessionId?.trim()) tracked.providerChildSessionId = update.childSessionId.trim();
		this.#emitProgress(tracked, true);
	}

	#handleProgress(update: Extract<LocalSubagentUpdate, { kind: "progress" }>): void {
		const { tracked } = this.#ensureTracked(update.externalId, {
			agent: update.agent,
			task: update.task,
			description: update.description,
			childSessionId: update.childSessionId,
			model: update.resolvedModel,
		});
		if (tracked.finished) return;
		tracked.lastActivityMs = Date.now();
		if (update.childSessionId?.trim()) tracked.providerChildSessionId = update.childSessionId.trim();

		let significant = false;
		if (update.agent?.trim() && update.agent.trim() !== tracked.agent) {
			tracked.agent = update.agent.trim();
			significant = true;
		}
		if (update.task?.trim() && update.task.trim() !== tracked.task) {
			tracked.task = update.task.trim();
			significant = true;
		}
		if (update.description?.trim()) {
			tracked.description = update.description.trim();
			significant = true;
		}
		if (update.resolvedModel?.trim()) {
			tracked.resolvedModel = update.resolvedModel.trim();
		}
		if (typeof update.tokens === "number" && Number.isFinite(update.tokens) && update.tokens >= 0) {
			tracked.tokens = Math.round(update.tokens);
		}
		if (typeof update.cost === "number" && Number.isFinite(update.cost) && update.cost >= 0) {
			tracked.cost = update.cost;
		}
		if (update.lastIntent?.trim()) {
			tracked.lastIntent = oneLineLabel(update.lastIntent, 120);
			significant = true;
		}
		if (update.thinkingDelta) {
			tracked.bufferedThinking += update.thinkingDelta;
		}
		if (update.textDelta) {
			tracked.bufferedText += update.textDelta;
			appendRecentLines(tracked.recentOutput, update.textDelta);
		}
		if (update.currentTool !== undefined) {
			const nextTool = update.currentTool.trim() || undefined;
			if (nextTool !== tracked.currentTool || update.currentToolArgs !== tracked.currentToolArgs) {
				tracked.currentTool = nextTool;
				tracked.currentToolArgs = update.currentToolArgs ? oneLineLabel(update.currentToolArgs, 120) : undefined;
				tracked.currentToolStartMs = nextTool ? Date.now() : undefined;
				significant = true;
			}
		}
		if (update.completedTool) {
			// Flush any assistant text preceding this tool completion to keep transcript chronology readable.
			this.#flushBufferedAssistant(tracked, "stop");
			tracked.toolCount++;
			const toolName = update.completedTool.tool.trim() || "tool";
			const toolArgs = update.completedTool.args ? oneLineLabel(update.completedTool.args, 120) : "";
			tracked.recentTools.push({ tool: toolName, args: toolArgs, endMs: Date.now() });
			if (tracked.recentTools.length > MAX_RECENT_TOOLS) {
				tracked.recentTools.shift();
			}
			if (tracked.currentTool === toolName) {
				tracked.currentTool = undefined;
				tracked.currentToolArgs = undefined;
				tracked.currentToolStartMs = undefined;
			}
			significant = true;
		}

		this.#emitProgress(tracked, significant);
	}

	#handleFinish(update: Extract<LocalSubagentUpdate, { kind: "finish" }>): void {
		const { tracked } = this.#ensureTracked(update.externalId, {
			model: update.resolvedModel,
		});
		if (tracked.finished) return;
		tracked.finished = true;
		tracked.status = update.status;
		tracked.currentTool = undefined;
		tracked.currentToolArgs = undefined;
		tracked.currentToolStartMs = undefined;
		if (update.resolvedModel?.trim()) tracked.resolvedModel = update.resolvedModel.trim();
		if (typeof update.tokens === "number" && Number.isFinite(update.tokens) && update.tokens >= 0) {
			tracked.tokens = Math.round(update.tokens);
		}
		if (typeof update.cost === "number" && Number.isFinite(update.cost) && update.cost >= 0) {
			tracked.cost = update.cost;
		}

		const finalText = update.output?.trim() || update.error?.trim() || "";
		if (finalText) {
			appendRecentLines(tracked.recentOutput, finalText);
			// Avoid duplicating text if it was already streamed verbatim into bufferedText or emittedTranscriptText.
			const alreadyStreamed =
				tracked.bufferedText.trim() === finalText || tracked.emittedTranscriptText.trim().endsWith(finalText);
			if (!alreadyStreamed) {
				tracked.bufferedText = tracked.bufferedText.trim()
					? `${tracked.bufferedText.trim()}\n\n${finalText}`
					: finalText;
			}
		}

		const stopReason = update.status === "failed" ? "error" : update.status === "aborted" ? "aborted" : "stop";
		this.#flushBufferedAssistant(tracked, stopReason, update.error);
		this.#emitProgress(tracked, true);
		this.#emitLifecycle(tracked, update.status);
	}

	#buildProgress(tracked: TrackedSubagent): AgentProgress {
		return {
			index: tracked.index,
			id: tracked.id,
			agent: tracked.agent,
			agentSource: "extension",
			status: tracked.status,
			task: tracked.task,
			...(tracked.description ? { description: tracked.description } : {}),
			...(tracked.lastIntent ? { lastIntent: tracked.lastIntent } : {}),
			...(tracked.currentTool ? { currentTool: tracked.currentTool } : {}),
			...(tracked.currentToolArgs ? { currentToolArgs: tracked.currentToolArgs } : {}),
			...(tracked.currentToolStartMs !== undefined ? { currentToolStartMs: tracked.currentToolStartMs } : {}),
			recentTools: [...tracked.recentTools],
			recentOutput: [...tracked.recentOutput],
			toolCount: tracked.toolCount,
			requests: tracked.requests,
			tokens: tracked.tokens,
			cost: tracked.cost,
			durationMs: Math.max(0, Date.now() - tracked.startedAtMs),
			...(tracked.resolvedModel ? { resolvedModel: tracked.resolvedModel } : {}),
		};
	}

	#emitLifecycle(tracked: TrackedSubagent, status: SubagentLifecyclePayload["status"]): void {
		if (!this.#eventBus) return;
		const payload: SubagentLifecyclePayload = {
			id: tracked.id,
			agent: tracked.agent,
			agentSource: "extension",
			...(tracked.description ? { description: tracked.description } : {}),
			status,
			...(tracked.sessionFile ? { sessionFile: tracked.sessionFile } : {}),
			...(tracked.parentToolCallId ? { parentToolCallId: tracked.parentToolCallId } : {}),
			index: tracked.index,
			...(this.#sessionId ? { sessionId: this.#sessionId } : {}),
			...(tracked.detached ? { detached: true } : {}),
		};
		this.#eventBus.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, payload);
	}

	#emitProgress(tracked: TrackedSubagent, force: boolean): void {
		if (!this.#eventBus) return;
		const now = Date.now();
		if (!force && this.#textEmitThrottleMs > 0 && now - tracked.lastProgressEmitMs < this.#textEmitThrottleMs) {
			return;
		}
		tracked.lastProgressEmitMs = now;
		const payload: SubagentProgressPayload = {
			index: tracked.index,
			agent: tracked.agent,
			agentSource: "extension",
			task: tracked.task,
			...(tracked.parentToolCallId ? { parentToolCallId: tracked.parentToolCallId } : {}),
			progress: this.#buildProgress(tracked),
			...(this.#sessionId ? { sessionId: this.#sessionId } : {}),
			...(tracked.sessionFile ? { sessionFile: tracked.sessionFile } : {}),
			...(tracked.detached ? { detached: true } : {}),
		};
		this.#eventBus.emit(TASK_SUBAGENT_PROGRESS_CHANNEL, payload);
	}
}
