/**
 * Claude driver: a stdio subprocess spoken to in Claude Code's stream-json
 * protocol (phase three — claude kind). One process per driven session:
 * user turns go in as stream-json lines, events stream back on the same
 * pipe, and each turn ends with a `result` event.
 *
 * Wire (verified against claude 2.1.340 on this machine):
 * - Spawn: `claude -p --verbose --input-format stream-json
 *   --output-format stream-json --include-partial-messages
 *   --permission-mode default` (print mode is where stream-json exists;
 *   `--verbose` is required alongside it).
 * - Ready signal is the first `system/init` event (carries `session_id`);
 *   there is no initialize request in this protocol.
 * - Turn input: one ndjson line
 *   `{type:"user",message:{role:"user",content:[{type:"text",text}]},parent_tool_use_id:null}`.
 * - Turn events: `stream_event` partials (`content_block_start/delta/stop`,
 *   `message_start/delta/stop`, `ping`), `assistant` snapshots carrying the
 *   full content blocks (text/thinking/tool_use), `user` tool-result
 *   echoes, and a terminal `result` (`subtype:"success"|"error_*"`) with
 *   NO per-turn correlation id — turns are strictly sequential.
 * - Approvals arrive as `control_request` `{subtype:"can_use_tool",
 *   tool_name, input}` and are answered with `control_response`
 *   (`behavior:"allow"` + `updatedInput`, or `"deny"` + message). Reads
 *   route into the session's ClientBridge approval pipeline when wired;
 *   unwired or AskUserQuestion requests are denied explicitly (headless
 *   has no question surface — the bot asks in plain text instead).
 * - Cancellation has no wire-level turn abort that settles cleanly, so it
 *   sends the SDK `interrupt` control request and falls back to killing
 *   the process after a grace window; the session then restarts fresh on
 *   the next prompt (a killed process loses the in-process session, the
 *   same restart the ACP driver recovers from).
 *
 * Tool strategy mirrors the Codex driver: Claude runs its OWN tools under
 * `--permission-mode default` (every non-read tool asks first); MusePi
 * session tools are NOT offered to it — the MCP bridge serves ACP agents
 * only. A Claude-driven bot therefore cannot call team tools; recorded
 * here so the limitation reads as a decision, not an omission.
 *
 * The driver implements the same structural surface as {@link AcpDriver}
 * (`start`/`prompt`/`cancel`/`dispose`, `sessionId`/`exited`) emitting
 * ACP-shaped `SessionNotification`s the pseudo-provider already folds.
 * Process exit settles everything pending immediately (code `exited`);
 * failures never fall back to a built-in model.
 *
 * Transport is node:child_process, deliberately not Bun.spawn: Bun's
 * stdin sink buffers small writes, and Claude (verified on 2.1.340)
 * emits nothing until stdin flushes/EOF — with a buffered sink the
 * handshake starves. Node spawn writes go straight to the pipe.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { planSpawn } from "../connectors/cli";
import type { ClientBridge } from "../session/client-bridge";
import { type AcpAgentSpec, AcpDriverError } from "./acp-driver";
import { findExecutable } from "./detect";
import { defaultLocalAgentQuotaStore } from "./quota";
import { expandHome } from "./service";
import type { LocalSubagentUpdate } from "./subagent-bridge";
import { type ClaudeResultMetrics, type LocalTurnUsage, normalizeClaudeResult } from "./usage";

export interface ClaudeDriverHooks {
	/** ACP-shaped session updates (translated wire events). */
	onUpdate?(update: never): void;
	/** Normalized external subagent lifecycle/progress updates. */
	onSubagentUpdate?(update: LocalSubagentUpdate): void;
	/** Session ClientBridge for can_use_tool approvals. Absent = deny. */
	permissionBridge?: ClientBridge;
}

const CANCEL_GRACE_MS = 3_000;

function childEnv(spec: AcpAgentSpec): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) env[key] = value;
	}
	for (const key of Object.keys(env)) {
		if (key !== "PATH" && key.toLowerCase() === "path") delete env[key];
	}
	return { ...env, ...(spec.env ?? {}) };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function isClaudeSubagentToolName(name: string): boolean {
	const normalized = name.trim().toLowerCase();
	return normalized === "task" || normalized === "agent";
}

function extractToolResultText(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const item of content) {
		if (typeof item === "string") {
			if (item.trim()) parts.push(item.trim());
			continue;
		}
		const rec = asRecord(item);
		if (rec?.type === "text" && typeof rec.text === "string" && rec.text.trim()) {
			parts.push(rec.text.trim());
		}
	}
	return parts.join("\n");
}

function summarizeClaudeToolInput(input: unknown): string | undefined {
	const rec = asRecord(input);
	if (!rec) return typeof input === "string" && input.trim() ? input.trim() : undefined;
	for (const key of ["command", "file_path", "path", "pattern", "query", "url", "description"]) {
		const val = rec[key];
		if (typeof val === "string" && val.trim()) return val.trim();
	}
	return undefined;
}

export class ClaudeDriver {
	readonly #spec: AcpAgentSpec;
	readonly #hooks: ClaudeDriverHooks;
	#proc: ChildProcess | undefined;
	#exitCode: number | null = null;
	#sessionId: string | undefined;
	#stderrTail = "";
	#buffer = "";
	#ready: { resolve(v: string): void; reject(e: unknown): void } | undefined;
	#turn: { resolve(v: Record<string, unknown>): void; reject(e: unknown): void } | undefined;
	#cancelled = false;
	#cancelTimer: ReturnType<typeof setTimeout> | undefined;
	#closed = false;
	/** Usage/timing carried by the turn's terminal `result` event. */
	#turnMetrics: ClaudeResultMetrics | undefined;
	/** Text/thinking already streamed per content-block index this turn. */
	readonly #streamed = new Map<number, { text: number; thinking: number }>();
	/** Active Claude Task/Agent subagent invocations keyed by their parent `tool_use.id`. */
	readonly #subagents = new Map<
		string,
		{
			agent: string;
			streamed: Map<number, { text: number; thinking: number }>;
			tools: Map<string, { name: string; args?: string }>;
		}
	>();

	constructor(spec: AcpAgentSpec, hooks: ClaudeDriverHooks = {}) {
		this.#spec = spec;
		this.#hooks = hooks;
	}

	get sessionId(): string | undefined {
		return this.#sessionId;
	}

	/** stderr tail (capped) for error messages — same surface as AcpDriver. */
	get stderrTail(): string {
		return this.#stderrTail.slice(-2_000);
	}

	get exited(): boolean {
		return this.#closed || this.#exitCode !== null;
	}

	#fail(code: AcpDriverError["code"], message: string): AcpDriverError {
		const tail = this.stderrTail.trim() ? `\n${this.stderrTail.trim().slice(-500)}` : "";
		return new AcpDriverError(code, `local agent "${this.#spec.id}" (claude): ${message}${tail}`);
	}

	#assertAlive(): void {
		if (this.exited) {
			throw this.#fail("exited", `already exited (code ${this.#exitCode ?? "?"})`);
		}
	}

	#write(line: string): void {
		const sink = this.#proc?.stdin;
		if (!sink) throw this.#fail("protocol", "spawned without a stdin pipe");
		sink.write(`${line}\n`, "utf8");
	}

	#emitUpdate(update: Record<string, unknown>): void {
		this.#hooks.onUpdate?.({ sessionId: this.#sessionId ?? "", update } as never);
	}

	#slot(index: number): { text: number; thinking: number } {
		let slot = this.#streamed.get(index);
		if (!slot) {
			slot = { text: 0, thinking: 0 };
			this.#streamed.set(index, slot);
		}
		return slot;
	}

	/** Spawn `claude -p …stream-json…` and wait for system/init. */
	async start(): Promise<{ sessionId: string }> {
		if (this.#proc && !this.exited) throw this.#fail("unavailable", "claude driver is already started");
		this.#sessionId = undefined;
		this.#closed = false;
		const searchPath = process.env.PATH ?? "";
		const expanded = expandHome(this.#spec.command, undefined);
		const resolved = findExecutable(expanded, { pathEnv: searchPath }) ?? expanded;
		const args = this.#spec.args ?? [];
		// An absolute interpreter path with a script first arg (test mocks)
		// runs verbatim: inserting claude flags between the interpreter and
		// the script would make them the interpreter's own flags. Real
		// `claude` specs (bare name) get the print-mode flags appended and
		// plan through planSpawn as usual.
		const verbatim = args[0] !== undefined && /[\\/]/.test(args[0]);
		const argv = verbatim
			? [resolved, ...args]
			: args[0] === "-p" || args.includes("--print")
				? [resolved, ...args]
				: [
						resolved,
						"-p",
						"--verbose",
						"--input-format",
						"stream-json",
						"--output-format",
						"stream-json",
						"--include-partial-messages",
						"--permission-mode",
						"default",
						"--permission-prompt-tool",
						"stdio",
						...args,
					];
		// Enumerated selection (spec.model): `--model` after the flags, never
		// duplicating a caller-supplied one, never in verbatim interpreter
		// argv (test mocks run their script first). Absent = CLI default.
		const modelArgs =
			this.#spec.model && !verbatim && !argv.includes("--model") && !argv.some(arg => arg.startsWith("--model="))
				? ["--model", this.#spec.model]
				: [];
		const plan = planSpawn([...argv, ...modelArgs], searchPath);
		const spawnArgv = verbatim ? argv : plan.argv;
		let proc: ChildProcess;
		try {
			proc = spawn(spawnArgv[0]!, spawnArgv.slice(1), {
				stdio: ["pipe", "pipe", "pipe"],
				env: childEnv(this.#spec),
				cwd: this.#spec.cwd,
				windowsHide: true,
			});
		} catch (error) {
			throw this.#fail("not-found", `could not start: ${error instanceof Error ? error.message : String(error)}`);
		}
		this.#proc = proc;
		this.#exitCode = null;
		proc.once("error", error => {
			this.#exitCode = 1;
			this.#ready?.reject(
				this.#fail("not-found", `could not start: ${error instanceof Error ? error.message : String(error)}`),
			);
			this.#ready = undefined;
			this.#turn?.reject(this.#fail("exited", "claude process failed to start"));
			this.#turn = undefined;
		});
		proc.once("exit", code => {
			this.#exitCode = code ?? 1;
			if (this.#closed) return;
			this.#ready?.reject(this.#fail("exited", "claude process exited during startup"));
			this.#ready = undefined;
			this.#turn?.reject(this.#fail("exited", "claude process exited"));
			this.#turn = undefined;
		});
		proc.stderr?.on("data", (chunk: Buffer) => {
			this.#stderrTail = (this.#stderrTail + chunk.toString("utf8")).slice(-4_000);
		});
		proc.stdout?.on("data", (chunk: Buffer) => {
			this.#buffer += chunk.toString("utf8");
			let newline = this.#buffer.indexOf("\n");
			while (newline >= 0) {
				const line = this.#buffer.slice(0, newline).trim();
				this.#buffer = this.#buffer.slice(newline + 1);
				if (line) this.#handleFrame(line);
				newline = this.#buffer.indexOf("\n");
			}
		});
		// No handshake wait: verified on 2.1.340, claude emits system/init
		// only after the first input line arrives, so start() just spawns.
		// The session id lands on the init frame during the first prompt;
		// `sessionId` reads undefined until then. Spawn failure surfaces on
		// the first prompt/exit settlement instead of a startup hang.
		return { sessionId: this.#sessionId ?? "" };
	}

	/** Run one turn; resolves when its `result` event lands. */
	async prompt(text: string): Promise<{ stopReason: string; usage?: LocalTurnUsage | null; durationMs?: number }> {
		if (this.exited || !this.#proc) {
			// A killed/restarted process starts a fresh Claude session.
			await this.start();
		}
		this.#assertAlive();
		this.#cancelled = false;
		this.#streamed.clear();
		this.#subagents.clear();
		this.#turnMetrics = undefined;
		const done = new Promise<Record<string, unknown>>((resolve, reject) => {
			this.#turn = { resolve, reject };
		});
		done.catch(() => {});
		try {
			this.#write(
				JSON.stringify({
					type: "user",
					message: { role: "user", content: [{ type: "text", text }] },
					parent_tool_use_id: null,
				}),
			);
		} catch (error) {
			this.#turn = undefined;
			throw error instanceof AcpDriverError
				? error
				: this.#fail("protocol", `turn submit failed: ${error instanceof Error ? error.message : String(error)}`);
		}
		try {
			const result = await done;
			const metrics = this.#takeTurnMetrics();
			const extra = {
				...(metrics?.usage ? { usage: metrics.usage } : {}),
				...(metrics?.durationMs !== undefined ? { durationMs: metrics.durationMs } : {}),
			};
			if (this.#cancelled) return { stopReason: "cancelled", ...extra };
			const subtype = typeof result.subtype === "string" ? result.subtype : "";
			if (subtype === "success" && result.is_error !== true) return { stopReason: "stop", ...extra };
			const detail =
				typeof result.result === "string" && result.result.trim()
					? `: ${result.result.trim().slice(0, 300)}`
					: typeof result.error === "string"
						? `: ${result.error.slice(0, 300)}`
						: "";
			throw this.#fail("protocol", `turn ended with ${subtype || "error"}${detail}`);
		} catch (error) {
			if (this.#cancelled) return { stopReason: "cancelled" };
			if (error instanceof AcpDriverError) throw error;
			if (this.exited) throw this.#fail("exited", `exited during the turn (code ${this.#exitCode ?? "?"})`);
			throw error;
		} finally {
			this.#turn = undefined;
			this.#turnMetrics = undefined;
			if (this.#cancelTimer) clearTimeout(this.#cancelTimer);
			this.#cancelTimer = undefined;
		}
	}

	/** Read and clear the metrics captured by the terminal `result` frame. */
	#takeTurnMetrics(): ClaudeResultMetrics | undefined {
		const metrics = this.#turnMetrics;
		this.#turnMetrics = undefined;
		return metrics;
	}

	/** Interrupt the in-flight turn; kills the process after a grace window
	 *  if no result settles (the next prompt restarts a fresh session). */
	async cancel(): Promise<void> {
		if (!this.#turn || this.#closed) return;
		this.#cancelled = true;
		try {
			this.#write(
				JSON.stringify({
					type: "control_request",
					request_id: `interrupt-${Date.now()}`,
					request: { subtype: "interrupt" },
				}),
			);
		} catch {
			// Fall through to the kill timer below.
		}
		this.#cancelTimer ??= setTimeout(() => {
			this.#cancelTimer = undefined;
			if (this.#turn) void this.dispose();
		}, CANCEL_GRACE_MS);
		this.#cancelTimer.unref?.();
	}

	/** Stop a single Claude Task/Agent subagent via Claude Code's `stop_task` control request. */
	async cancelSubagent(externalId: string): Promise<boolean> {
		const taskId = externalId.trim();
		if (!taskId || this.#closed || !this.#proc) return false;
		try {
			this.#write(
				JSON.stringify({
					type: "control_request",
					request_id: `stop-task-${Date.now()}`,
					request: { subtype: "stop_task", task_id: taskId },
				}),
			);
			return true;
		} catch {
			return false;
		}
	}

	/** Terminate the process and settle everything pending. Never throws. */
	async dispose(): Promise<void> {
		const proc = this.#proc;
		this.#proc = undefined;
		this.#closed = true;
		this.#sessionId = undefined;
		if (this.#cancelTimer) clearTimeout(this.#cancelTimer);
		this.#cancelTimer = undefined;
		this.#ready?.reject(this.#fail("exited", "driver disposed"));
		this.#ready = undefined;
		this.#turn?.reject(this.#fail("exited", "driver disposed"));
		this.#turn = undefined;
		if (!proc) return;
		try {
			proc.kill();
		} catch {
			// already gone
		}
		if (this.#exitCode === null) {
			await new Promise<void>(resolve => {
				proc.once("exit", () => resolve());
				setTimeout(resolve, 2_000).unref?.();
			});
		}
	}

	#handleFrame(line: string): void {
		let frame: Record<string, unknown>;
		try {
			frame = JSON.parse(line) as Record<string, unknown>;
		} catch {
			return; // Banner noise on stdout: ignore.
		}
		const type = typeof frame.type === "string" ? frame.type : "";
		if (type === "system" && frame.subtype === "init") {
			const id = typeof frame.session_id === "string" ? frame.session_id : undefined;
			if (id) {
				this.#sessionId = id;
				this.#ready?.resolve(id);
				this.#ready = undefined;
			}
			return;
		}
		if (type === "control_request") {
			void this.#handleControl(frame);
			return;
		}
		if (type === "rate_limit_event") {
			try {
				defaultLocalAgentQuotaStore.ingestClaudeLiveEvent(
					this.#spec.id,
					asRecord(frame.rate_limit_info) ?? asRecord(frame.rateLimitInfo) ?? frame,
				);
			} catch {
				// Passive quota refresh must never disrupt an active turn.
			}
			return;
		}
		const parentToolUseId =
			typeof frame.parent_tool_use_id === "string" && frame.parent_tool_use_id.trim()
				? frame.parent_tool_use_id.trim()
				: undefined;
		if (type === "stream_event") {
			if (parentToolUseId) {
				this.#handleSubagentStreamEvent(parentToolUseId, asRecord(frame.event) ?? {});
			} else {
				this.#handleStreamEvent(asRecord(frame.event) ?? {});
			}
			return;
		}
		if (type === "assistant") {
			if (parentToolUseId) {
				this.#handleSubagentAssistant(parentToolUseId, asRecord(frame.message) ?? {});
			} else {
				this.#handleAssistant(asRecord(frame.message) ?? {});
			}
			return;
		}
		if (type === "user") {
			if (parentToolUseId) {
				this.#handleSubagentUserEcho(parentToolUseId, asRecord(frame.message) ?? {});
			} else {
				this.#handleUserEcho(asRecord(frame.message) ?? {});
			}
			return;
		}
		if (type === "result") {
			this.#turnMetrics = normalizeClaudeResult(frame);
			if (this.#turn) {
				const turn = this.#turn;
				this.#turn = undefined;
				turn.resolve(frame);
			}
		}
	}

	#handleStreamEvent(event: Record<string, unknown>): void {
		if (event.type !== "content_block_delta") return;
		const index = typeof event.index === "number" ? event.index : 0;
		const delta = asRecord(event.delta) ?? {};
		if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
			this.#slot(index).text += delta.text.length;
			this.#emitUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: delta.text } });
		} else if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
			this.#slot(index).thinking += delta.thinking.length;
			this.#emitUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: delta.thinking } });
		}
	}

	#handleAssistant(message: Record<string, unknown>): void {
		const content = Array.isArray(message.content) ? message.content : [];
		content.forEach((raw, position) => {
			const block = asRecord(raw);
			if (!block) return;
			const slot = this.#slot(position);
			if (block.type === "text" && typeof block.text === "string") {
				// Emit only what partial deltas have not already streamed.
				const fresh = block.text.slice(slot.text);
				if (fresh) {
					slot.text = block.text.length;
					this.#emitUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: fresh } });
				}
			} else if (block.type === "thinking" && typeof block.thinking === "string") {
				const fresh = block.thinking.slice(slot.thinking);
				if (fresh) {
					slot.thinking = block.thinking.length;
					this.#emitUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: fresh } });
				}
			} else if (block.type === "tool_use") {
				const toolCallId = typeof block.id === "string" ? block.id : `tool-${position}`;
				const toolName = typeof block.name === "string" ? block.name : "Tool";
				const input = asRecord(block.input);
				this.#emitUpdate({
					sessionUpdate: "tool_call",
					toolCallId,
					title: toolName,
					kind: "other",
					status: "pending",
					...(input ? { rawInput: input } : {}),
				});
				if (isClaudeSubagentToolName(toolName)) {
					const agent =
						(typeof input?.subagent_type === "string" && input.subagent_type.trim()) ||
						(typeof input?.name === "string" && input.name.trim()) ||
						"subagent";
					const description =
						typeof input?.description === "string" && input.description.trim()
							? input.description.trim()
							: undefined;
					const task = (typeof input?.prompt === "string" && input.prompt.trim()) || description || agent;
					const model = typeof input?.model === "string" && input.model.trim() ? input.model.trim() : undefined;
					const detached = input?.run_in_background === true;
					this.#ensureSubagentState(toolCallId, agent);
					this.#hooks.onSubagentUpdate?.({
						kind: "spawn",
						externalId: toolCallId,
						agent,
						task,
						...(description ? { description } : {}),
						parentToolCallId: toolCallId,
						...(model ? { model } : {}),
						...(detached ? { detached: true } : {}),
					});
				}
			}
		});
	}

	#handleUserEcho(message: Record<string, unknown>): void {
		const content = Array.isArray(message.content) ? message.content : [];
		for (const raw of content) {
			const block = asRecord(raw);
			if (block?.type !== "tool_result") continue;
			const toolCallId = typeof block.tool_use_id === "string" ? block.tool_use_id : "tool";
			const isError = block.is_error === true;
			const resultText = extractToolResultText(block.content);
			this.#emitUpdate({
				sessionUpdate: "tool_call_update",
				toolCallId,
				status: isError ? "failed" : "completed",
				...(resultText ? { rawOutput: resultText } : {}),
			});
			if (this.#subagents.has(toolCallId)) {
				this.#subagents.delete(toolCallId);
				this.#hooks.onSubagentUpdate?.({
					kind: "finish",
					externalId: toolCallId,
					status: isError ? "failed" : "completed",
					...(isError ? { error: resultText || "Subagent failed" } : resultText ? { output: resultText } : {}),
				});
			}
		}
	}

	#ensureSubagentState(parentToolUseId: string, agent = "subagent") {
		let state = this.#subagents.get(parentToolUseId);
		if (!state) {
			state = { agent, streamed: new Map(), tools: new Map() };
			this.#subagents.set(parentToolUseId, state);
		}
		return state;
	}

	#subagentSlot(parentToolUseId: string, index: number): { text: number; thinking: number } {
		const state = this.#ensureSubagentState(parentToolUseId);
		let slot = state.streamed.get(index);
		if (!slot) {
			slot = { text: 0, thinking: 0 };
			state.streamed.set(index, slot);
		}
		return slot;
	}

	#handleSubagentStreamEvent(parentToolUseId: string, event: Record<string, unknown>): void {
		if (event.type !== "content_block_delta") return;
		const index = typeof event.index === "number" ? event.index : 0;
		const delta = asRecord(event.delta) ?? {};
		if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
			this.#subagentSlot(parentToolUseId, index).text += delta.text.length;
			this.#hooks.onSubagentUpdate?.({
				kind: "progress",
				externalId: parentToolUseId,
				textDelta: delta.text,
			});
		} else if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
			this.#subagentSlot(parentToolUseId, index).thinking += delta.thinking.length;
			this.#hooks.onSubagentUpdate?.({
				kind: "progress",
				externalId: parentToolUseId,
				thinkingDelta: delta.thinking,
			});
		}
	}

	#handleSubagentAssistant(parentToolUseId: string, message: Record<string, unknown>): void {
		const state = this.#ensureSubagentState(parentToolUseId);
		const content = Array.isArray(message.content) ? message.content : [];
		content.forEach((raw, position) => {
			const block = asRecord(raw);
			if (!block) return;
			const slot = this.#subagentSlot(parentToolUseId, position);
			if (block.type === "text" && typeof block.text === "string") {
				const fresh = block.text.slice(slot.text);
				if (fresh) {
					slot.text = block.text.length;
					this.#hooks.onSubagentUpdate?.({
						kind: "progress",
						externalId: parentToolUseId,
						textDelta: fresh,
					});
				}
			} else if (block.type === "thinking" && typeof block.thinking === "string") {
				const fresh = block.thinking.slice(slot.thinking);
				if (fresh) {
					slot.thinking = block.thinking.length;
					this.#hooks.onSubagentUpdate?.({
						kind: "progress",
						externalId: parentToolUseId,
						thinkingDelta: fresh,
					});
				}
			} else if (block.type === "tool_use") {
				const toolCallId = typeof block.id === "string" ? block.id : `tool-${position}`;
				const toolName = typeof block.name === "string" ? block.name : "Tool";
				const toolArgs = summarizeClaudeToolInput(block.input);
				state.tools.set(toolCallId, { name: toolName, ...(toolArgs ? { args: toolArgs } : {}) });
				this.#hooks.onSubagentUpdate?.({
					kind: "progress",
					externalId: parentToolUseId,
					currentTool: toolName,
					...(toolArgs ? { currentToolArgs: toolArgs } : {}),
				});
			}
		});
	}

	#handleSubagentUserEcho(parentToolUseId: string, message: Record<string, unknown>): void {
		const state = this.#ensureSubagentState(parentToolUseId);
		const content = Array.isArray(message.content) ? message.content : [];
		for (const raw of content) {
			const block = asRecord(raw);
			if (block?.type !== "tool_result") continue;
			const toolCallId = typeof block.tool_use_id === "string" ? block.tool_use_id : "tool";
			const tracked = state.tools.get(toolCallId);
			state.tools.delete(toolCallId);
			const resultText = extractToolResultText(block.content);
			this.#hooks.onSubagentUpdate?.({
				kind: "progress",
				externalId: parentToolUseId,
				completedTool: {
					tool: tracked?.name ?? "tool",
					...(tracked?.args ? { args: tracked.args } : {}),
					isError: block.is_error === true,
					...(resultText ? { output: resultText } : {}),
				},
			});
		}
	}

	async #handleControl(frame: Record<string, unknown>): Promise<void> {
		const requestId = frame.request_id;
		const request = asRecord(frame.request) ?? {};
		if (request.subtype !== "can_use_tool") return;
		const toolName = typeof request.tool_name === "string" ? request.tool_name : "tool";
		const input = request.input;
		const respond = (response: Record<string, unknown>): void => {
			try {
				this.#write(
					JSON.stringify({
						type: "control_response",
						response: { subtype: "success", request_id: requestId, response },
					}),
				);
			} catch {
				// Socket already gone; the turn settles through exit.
			}
		};
		// Headless has no question surface: AskUserQuestion is denied with a
		// plain-text direction instead of hanging on an unanswerable prompt.
		if (toolName === "AskUserQuestion") {
			respond({ behavior: "deny", message: "AskUserQuestion is unavailable headless. Ask in plain text instead." });
			return;
		}
		if (this.#cancelled) {
			respond({ behavior: "deny", message: "The turn was interrupted." });
			return;
		}
		const bridge = this.#hooks.permissionBridge;
		if (!bridge?.requestPermission) {
			respond({ behavior: "deny", message: "No approval surface is wired for this session." });
			return;
		}
		try {
			const outcome = await bridge.requestPermission(
				{
					toolCallId:
						typeof request.tool_use_id === "string" ? request.tool_use_id : String(requestId ?? toolName),
					toolName,
					title: `Run ${toolName}`,
					rawInput: input,
				},
				[
					{ optionId: "allow", name: "Allow", kind: "allow_once" },
					{ optionId: "deny", name: "Deny", kind: "reject_once" },
				],
			);
			if (outcome.outcome === "selected" && outcome.optionId === "allow") {
				respond({ behavior: "allow", updatedInput: input ?? {} });
			} else {
				respond({ behavior: "deny", message: "The user denied this action." });
			}
		} catch {
			respond({ behavior: "deny", message: "The approval surface failed." });
		}
	}
}
