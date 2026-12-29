/**
 * Codex driver: a stdio subprocess spoken to in the Codex app-server
 * protocol (phase three �� codex kind; the wire shape follows the
 * app-server 0.153.4 protocol, but the
 * lifecycle here is MusePi's own long-lived session driver, not a
 * one-shot subagent delegation seam).
 *
 * The driver implements the same structural surface as {@link AcpDriver}
 * (`start`/`prompt`/`cancel`/`dispose`, `sessionId`/`exited`) so the
 * pseudo-provider can route both kinds through one stream. Session
 * updates are translated into ACP-shaped `SessionNotification`s, which the
 * provider already folds into text/thinking stream events.
 *
 * Wire (JSON-RPC 2.0 over ndjson stdio, newline-delimited):
 * - `initialize` request → result, then `initialized` notification.
 * - `thread/start` {cwd, ephemeral?, model?, approvalPolicy,
 *   approvalsReviewer?, sandbox?} → {thread:{id}}.
 * - `turn/start` {threadId, input:[{type:"text",text,text_elements}]} →
 *   {turn:{id}}; notifications stream back on the same pipe:
 *   `turn/started`, `item/completed` (agentMessage with phase
 *   final_answer|partial_answer|commentary|null, commandExecution,
 *   fileChange, …), `turn/completed` {turn:{id,status,…}}.
 * - `turn/interrupt` {threadId, turnId} for cancellation.
 * - Server→client approval requests (`item/commandExecution/requestApproval`,
 *   `item/fileChange/requestApproval`, `item/permissions/requestApproval`,
 *   `item/tool/requestUserInput`, `mcpServer/elicitation/request`) are
 *   routed into the session's normal approval pipeline (`ClientBridge`)
 *   when one is present — the same gate ACP permission requests take —
 *   and declined/cancelled explicitly when none is wired. Never silently
 *   approved, never silently swallowed.
 *
 * Tool strategy: Codex runs its OWN tools inside its sandbox; MusePi tools
 * are NOT offered to it. The mapping is deliberate and explicit:
 * - Codex-native command/file tools map to the approval pipeline above
 *   (approve → Codex executes under its sandbox setting; decline → the
 *   item is declined and Codex continues without it).
 * - MusePi session tools (message_bot, post_to_group, …) are not bridged
 *   into Codex in this phase; the host's MCP bridge serves ACP agents
 *   only. A Codex-driven bot therefore cannot call team tools — recorded
 *   here so the limitation reads as a decision, not an omission.
 *
 * Permission posture: `approvalPolicy: "on-request"` with
 * `sandbox: "workspace-write"` — every command/file change Codex proposes
 * asks first, and Codex's own sandbox bounds what approval can do. This is
 * the only posture this driver sets; there is no bypass tier.
 *
 * Process discipline mirrors the ACP driver (planSpawn resolution, env
 * whitelist over the inherited environment, stderr tail into errors,
 * kill+await on dispose). Failures surface as {@link AcpDriverError} with
 * the same codes so the provider's error surface stays one shape.
 */
import { planSpawn } from "../connectors/cli";
import type { ClientBridge } from "../session/client-bridge";
import { type AcpAgentSpec, AcpDriverError } from "./acp-driver";
import { findExecutable } from "./detect";
import { defaultLocalAgentQuotaStore } from "./quota";
import { expandHome } from "./service";
import type { LocalSubagentUpdate } from "./subagent-bridge";
import { type LocalTurnUsage, readCodexTokenUsage, subtractCodexUsage } from "./usage";

export interface CodexDriverHooks {
	/** ACP-shaped session updates (translated wire notifications). */
	onUpdate?(update: never): void;
	/** Normalized external subagent lifecycle/progress updates. */
	onSubagentUpdate?(update: LocalSubagentUpdate): void;
	/** Session ClientBridge for approval requests. Absent = every
	 *  approval is declined/cancelled explicitly. */
	permissionBridge?: ClientBridge;
}

const HANDSHAKE_TIMEOUT_MS = 15_000;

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

function decisionFor(available: unknown): "cancel" | "decline" {
	if (Array.isArray(available)) {
		if (available.includes("cancel")) return "cancel";
		if (available.includes("decline")) return "decline";
	}
	return "decline";
}

function mapCodexSubagentStatus(status: unknown): "completed" | "failed" | "aborted" | undefined {
	const normalized = typeof status === "string" ? status.trim().toLowerCase() : "";
	if (normalized === "completed" || normalized === "success" || normalized === "done") return "completed";
	if (normalized === "failed" || normalized === "errored" || normalized === "error") return "failed";
	if (
		normalized === "interrupted" ||
		normalized === "cancelled" ||
		normalized === "canceled" ||
		normalized === "aborted" ||
		normalized === "shutdown" ||
		normalized === "closed"
	) {
		return "aborted";
	}
	return undefined;
}

export class CodexDriver {
	readonly #spec: AcpAgentSpec;
	readonly #hooks: CodexDriverHooks;
	#proc: ReturnType<typeof Bun.spawn> | undefined;
	#threadId: string | undefined;
	#turnId: string | undefined;
	#pendingTurnId: string | undefined;
	/** Active turn id per child subagent thread so `cancelSubagent` can target `turn/interrupt`. */
	readonly #childTurns = new Map<string, string>();
	#stderrTail = "";
	#nextId = 1;
	#buffer = "";
	readonly #pending = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void }>();
	#turnDone: { resolve(v: Record<string, unknown>): void; reject(e: unknown): void } | undefined;
	#reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	#closed = false;
	/** Per-turn usage/timing collected from app-server notifications. */
	#turnUsage: LocalTurnUsage | undefined;
	#turnTotalUsage: LocalTurnUsage | undefined;
	#turnBaselineTotal: LocalTurnUsage | undefined;
	#latestTotalUsage: LocalTurnUsage | undefined;
	#turnContextWindow: number | undefined;

	constructor(spec: AcpAgentSpec, hooks: CodexDriverHooks = {}) {
		this.#spec = spec;
		this.#hooks = hooks;
	}

	get sessionId(): string | undefined {
		return this.#threadId;
	}

	/** stderr tail (capped) for error messages — same surface as AcpDriver. */
	get stderrTail(): string {
		return this.#stderrTail.slice(-2_000);
	}

	get exited(): boolean {
		// After dispose the process handle is released; the driver is just
		// as exited as a crashed child.
		return this.#closed || (this.#proc !== undefined && this.#proc.exitCode !== null);
	}

	#fail(code: AcpDriverError["code"], message: string): AcpDriverError {
		const tail = this.stderrTail.trim() ? `\n${this.stderrTail.trim().slice(-500)}` : "";
		return new AcpDriverError(code, `local agent "${this.#spec.id}" (codex): ${message}${tail}`);
	}

	#assertAlive(): void {
		if (this.exited) {
			throw this.#fail("exited", `already exited (code ${this.#proc?.exitCode ?? "?"})`);
		}
	}

	#write(line: string): void {
		const sink = this.#proc?.stdin;
		if (!sink || typeof sink === "number") throw this.#fail("protocol", "spawned without a stdin pipe");
		sink.write(Buffer.from(`${line}\n`, "utf8"));
	}

	#request(method: string, params: Record<string, unknown>): Promise<unknown> {
		const id = this.#nextId++;
		this.#write(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
		return new Promise((resolve, reject) => {
			this.#pending.set(id, { resolve, reject });
		});
	}

	#notify(method: string, params?: Record<string, unknown>): void {
		this.#write(JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) }));
	}

	#respond(id: number | string | null, result: unknown): void {
		this.#write(JSON.stringify({ jsonrpc: "2.0", id, result }));
	}

	#emitUpdate(update: Record<string, unknown>): void {
		this.#hooks.onUpdate?.({
			sessionId: this.#threadId ?? "",
			update,
		} as never);
	}

	/** Spawn `codex app-server --stdio`, run initialize handshake, create
	 *  the thread (session). */
	async start(): Promise<{ sessionId: string }> {
		if (this.#threadId) throw this.#fail("unavailable", "codex driver is already started");
		const searchPath = process.env.PATH ?? "";
		const expanded = expandHome(this.#spec.command, undefined);
		const resolved = findExecutable(expanded, { pathEnv: searchPath }) ?? expanded;
		// The app-server subcommand is this driver's job, not the spec's:
		// a registry spec names the bare `codex` command. A spec whose args
		// already carry the subcommand (tests injecting a mock binary)
		// is taken verbatim.
		const args = this.#spec.args ?? [];
		// A spec whose first arg is already a script path (tests injecting a
		// mock via the interpreter) runs verbatim: Bun would mistake an
		// inserted subcommand token for the script. Real `codex` specs get
		// the subcommand appended and plan through planSpawn as usual.
		const verbatim = args[0] !== undefined && /[\\/]/.test(args[0]);
		const argv = verbatim ? [resolved, ...args] : [resolved, "app-server", "--stdio", ...args];
		const plan = planSpawn(argv, searchPath);
		let proc: ReturnType<typeof Bun.spawn>;
		try {
			proc = Bun.spawn({
				cmd: verbatim ? argv : plan.argv,
				windowsVerbatimArguments: verbatim ? false : plan.verbatim,
				stdin: "pipe",
				stdout: "pipe",
				stderr: "pipe",
				env: childEnv(this.#spec),
				cwd: this.#spec.cwd,
			});
		} catch (error) {
			throw this.#fail("not-found", `could not start: ${error instanceof Error ? error.message : String(error)}`);
		}
		this.#proc = proc;
		// Process exit is the authoritative crash signal: settle everything
		// pending immediately instead of waiting out handshake timeouts.
		void proc.exited.then(() => {
			if (this.#closed) return;
			for (const pending of this.#pending.values()) {
				pending.reject(this.#fail("exited", "app-server process exited"));
			}
			this.#pending.clear();
			this.#turnDone?.reject(this.#fail("exited", "app-server process exited"));
			this.#turnDone = undefined;
		});
		void new Response(proc.stderr as ReadableStream).text().then(
			text => {
				this.#stderrTail = text;
			},
			() => {},
		);
		this.#reader = (proc.stdout as ReadableStream<Uint8Array>).getReader() as never;
		void this.#pump();
		try {
			await this.#withTimeout(
				this.#request("initialize", {
					clientInfo: { name: "musepi-local-agent-driver", title: "MusePi", version: "1" },
					capabilities: { experimentalApi: false, requestAttestation: false },
				}),
				HANDSHAKE_TIMEOUT_MS,
				() => this.#fail("protocol", `initialize timed out after ${HANDSHAKE_TIMEOUT_MS}ms`),
			);
			this.#notify("initialized");
			const started = asRecord(
				await this.#withTimeout(
					this.#request("thread/start", {
						cwd: this.#spec.cwd ?? process.cwd(),
						// Enumerated selection only; absent keeps the CLI default.
						...(this.#spec.model ? { model: this.#spec.model } : {}),
						approvalPolicy: "on-request",
						sandbox: "workspace-write",
					}),
					HANDSHAKE_TIMEOUT_MS,
					() => this.#fail("protocol", `thread/start timed out after ${HANDSHAKE_TIMEOUT_MS}ms`),
				),
			);
			const thread = asRecord(started?.thread);
			const id = typeof thread?.id === "string" ? thread.id : undefined;
			if (!id) throw this.#fail("protocol", "thread/start returned no thread id");
			this.#threadId = id;
			return { sessionId: id };
		} catch (error) {
			await this.dispose();
			if (error instanceof AcpDriverError) throw error;
			throw this.#fail("protocol", `handshake failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Run one turn; resolves with the terminal stop reason and any reported
	 *  usage. Agent text streams through the onUpdate hook as ACP-shaped
	 *  updates. */
	async prompt(text: string): Promise<{ stopReason: string; usage?: LocalTurnUsage | null }> {
		if (!this.#threadId) throw this.#fail("unavailable", "codex driver is not started");
		this.#assertAlive();
		this.#turnUsage = undefined;
		this.#turnTotalUsage = undefined;
		this.#turnContextWindow = undefined;
		this.#turnBaselineTotal = this.#latestTotalUsage;
		const done = new Promise<Record<string, unknown>>((resolve, reject) => {
			this.#turnDone = { resolve, reject };
		});
		done.catch(() => {});
		try {
			const started = asRecord(
				await this.#withTimeout(
					this.#request("turn/start", {
						threadId: this.#threadId,
						input: [{ type: "text", text, text_elements: [] }],
					}),
					HANDSHAKE_TIMEOUT_MS,
					() =>
						this.exited
							? this.#fail("exited", "exited during turn/start")
							: this.#fail("protocol", "turn/start timed out"),
				),
			);
			const turn = asRecord(started?.turn);
			const turnId = typeof turn?.id === "string" ? turn.id : undefined;
			if (!turnId) throw this.#fail("protocol", "turn/start returned no turn id");
			if (this.#pendingTurnId !== undefined && this.#pendingTurnId !== turnId) {
				throw this.#fail("protocol", "turn/start response did not match the active turn");
			}
			this.#turnId = turnId;
		} catch (error) {
			this.#turnDone = undefined;
			if (error instanceof AcpDriverError) throw error;
			if (this.exited) throw this.#fail("exited", `exited during turn/start (code ${this.#proc?.exitCode ?? "?"})`);
			throw this.#fail("protocol", `turn/start failed: ${error instanceof Error ? error.message : String(error)}`);
		}
		try {
			const terminal = await done;
			const status = typeof terminal.status === "string" ? terminal.status : "failed";
			const usage = this.#resolvedTurnUsage();
			if (status === "completed") {
				return { stopReason: "stop", ...(usage ? { usage } : {}) };
			}
			if (status === "interrupted") {
				return { stopReason: "cancelled", ...(usage ? { usage } : {}) };
			}
			const detail = typeof terminal.error === "string" ? `: ${terminal.error}` : "";
			throw this.#fail("protocol", `turn ended with status ${status}${detail}`);
		} catch (error) {
			if (error instanceof AcpDriverError) throw error;
			if (this.exited) throw this.#fail("exited", `exited during the turn (code ${this.#proc?.exitCode ?? "?"})`);
			throw error;
		} finally {
			this.#turnDone = undefined;
			this.#turnId = undefined;
			this.#pendingTurnId = undefined;
			this.#turnUsage = undefined;
			this.#turnTotalUsage = undefined;
			this.#turnBaselineTotal = undefined;
			this.#turnContextWindow = undefined;
		}
	}

	/** The current turn's reported usage: prefer `last`, otherwise the delta
	 *  of the thread total against the snapshot taken when the turn began. */
	#resolvedTurnUsage(): LocalTurnUsage | undefined {
		let usage = this.#turnUsage;
		if (!usage && this.#turnTotalUsage) {
			usage = subtractCodexUsage(this.#turnTotalUsage, this.#turnBaselineTotal);
		}
		if (!usage || usage.totalTokens <= 0) return undefined;
		if (this.#turnContextWindow !== undefined) return { ...usage, contextWindow: this.#turnContextWindow };
		return usage;
	}

	/** Fold a token-usage notification (or turn payload) into the turn state. */
	#ingestCodexUsage(record: Record<string, unknown> | undefined, turnId?: string): void {
		if (!record) return;
		const activeTurn = this.#turnId ?? this.#pendingTurnId;
		if (turnId && activeTurn && turnId !== activeTurn) return;
		const parsed = readCodexTokenUsage(record);
		if (!parsed) return;
		if (parsed.contextWindow !== undefined) this.#turnContextWindow = parsed.contextWindow;
		if (parsed.total) this.#latestTotalUsage = parsed.total;
		if (parsed.last) {
			this.#turnUsage = parsed.last;
		} else if (parsed.total) {
			this.#turnTotalUsage = parsed.total;
		}
	}

	/** Interrupt the in-flight turn (turn/interrupt). */
	async cancel(): Promise<void> {
		if (!this.#threadId || !this.#turnId || this.#closed) return;
		try {
			await this.#request("turn/interrupt", { threadId: this.#threadId, turnId: this.#turnId });
		} catch {
			// Best-effort: local settlement in prompt() remains authoritative.
		}
	}

	/** Interrupt a single Codex child subagent thread via `turn/interrupt` without stopping the parent thread. */
	async cancelSubagent(externalId: string): Promise<boolean> {
		const childThreadId = externalId.trim();
		if (!childThreadId || childThreadId === this.#threadId || this.#closed) return false;
		const turnId = this.#childTurns.get(childThreadId);
		try {
			await this.#request("turn/interrupt", {
				threadId: childThreadId,
				...(turnId ? { turnId } : {}),
			});
			this.#childTurns.delete(childThreadId);
			return true;
		} catch {
			return false;
		}
	}

	/** Send a follow-up turn directly to a Codex child subagent thread via `turn/start`. */
	async sendSubagentMessage(externalId: string, text: string): Promise<boolean> {
		const childThreadId = externalId.trim();
		const trimmed = text.trim();
		if (!childThreadId || childThreadId === this.#threadId || !trimmed || this.#closed || this.exited) {
			return false;
		}
		try {
			const started = asRecord(
				await this.#withTimeout(
					this.#request("turn/start", {
						threadId: childThreadId,
						input: [{ type: "text", text: trimmed, text_elements: [] }],
					}),
					HANDSHAKE_TIMEOUT_MS,
					() => this.#fail("protocol", "child turn/start timed out"),
				),
			);
			const turn = asRecord(started?.turn);
			const turnId = typeof turn?.id === "string" ? turn.id : undefined;
			if (turnId) this.#childTurns.set(childThreadId, turnId);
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
		for (const pending of this.#pending.values()) {
			pending.reject(this.#fail("exited", "driver disposed"));
		}
		this.#pending.clear();
		this.#turnDone?.reject(this.#fail("exited", "driver disposed"));
		this.#turnDone = undefined;
		try {
			await this.#reader?.cancel();
		} catch {
			// already gone
		}
		this.#reader = undefined;
		if (!proc) return;
		try {
			proc.kill();
		} catch {
			// already gone
		}
		await proc.exited.catch(() => undefined);
	}

	async #withTimeout<T>(work: Promise<T>, ms: number, makeError: () => AcpDriverError): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(makeError()), ms);
		});
		try {
			return await Promise.race([work, timeout]);
		} finally {
			if (timer) clearTimeout(timer);
		}
	}

	async #pump(): Promise<void> {
		const decoder = new TextDecoder();
		try {
			for (;;) {
				const next = await this.#reader?.read();
				if (!next || next.done) break;
				this.#buffer += decoder.decode(next.value, { stream: true });
				let newline = this.#buffer.indexOf("\n");
				while (newline >= 0) {
					const line = this.#buffer.slice(0, newline).trim();
					this.#buffer = this.#buffer.slice(newline + 1);
					if (line) this.#handleFrame(line);
					newline = this.#buffer.indexOf("\n");
				}
			}
		} catch {
			// Transport ended; pending settlements fail through dispose/exit.
		} finally {
			if (this.#buffer.trim()) this.#handleFrame(this.#buffer.trim());
			this.#buffer = "";
			for (const pending of this.#pending.values()) {
				pending.reject(this.#fail("exited", "app-server stream closed"));
			}
			this.#pending.clear();
			this.#turnDone?.reject(this.#fail("exited", "app-server stream closed"));
			this.#turnDone = undefined;
		}
	}

	#handleFrame(line: string): void {
		let frame: Record<string, unknown>;
		try {
			frame = JSON.parse(line) as Record<string, unknown>;
		} catch {
			return; // Not JSON-RPC (banner noise on stdout): ignore.
		}
		const id = frame.id;
		if (typeof id === "number" && (frame.result !== undefined || frame.error !== undefined)) {
			const pending = this.#pending.get(id);
			if (pending) {
				this.#pending.delete(id);
				if (frame.error !== undefined) {
					const message = asRecord(frame.error)?.message;
					pending.reject(new Error(typeof message === "string" ? message : "app-server request failed"));
				} else {
					pending.resolve(frame.result);
				}
			}
			return;
		}
		const method = typeof frame.method === "string" ? frame.method : "";
		const params = asRecord(frame.params) ?? {};
		if (typeof id === "number" || typeof id === "string") {
			void this.#handleServerRequest(method, params, id);
			return;
		}
		this.#handleNotification(method, params);
	}

	async #handleServerRequest(method: string, params: Record<string, unknown>, id: number | string): Promise<void> {
		try {
			const approved = await this.#askApproval(method, params);
			if (method === "item/permissions/requestApproval") {
				this.#respond(id, approved ? { permissions: {}, scope: "turn" } : { permissions: {}, scope: "turn" });
				return;
			}
			if (method === "item/tool/requestUserInput") {
				this.#respond(id, { answers: {} });
				return;
			}
			if (method === "mcpServer/elicitation/request") {
				this.#respond(id, { action: approved ? "accept" : "decline", content: null, _meta: null });
				return;
			}
			if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
				this.#respond(id, { decision: approved ? "accept" : decisionFor(params.availableDecisions) });
				return;
			}
			this.#respond(id, { decision: "decline" });
		} catch {
			try {
				this.#respond(id, { decision: "decline" });
			} catch {
				// Socket already gone.
			}
		}
	}

	/** Route one server approval request into the session approval pipeline.
	 *  Returns true only on an explicit allow selection. */
	async #askApproval(method: string, params: Record<string, unknown>): Promise<boolean> {
		const bridge = this.#hooks.permissionBridge;
		if (!bridge?.requestPermission) return false;
		const itemId = typeof params.itemId === "string" ? params.itemId : method;
		const outcome = await bridge.requestPermission(
			{
				toolCallId: itemId,
				toolName: method.replace(/^item\//, "").replace(/\/requestApproval$/, ""),
				title: this.#approvalTitle(method, params),
				...(typeof params.cwd === "string" ? { locations: [{ path: params.cwd }] } : {}),
				rawInput: params,
			},
			[
				{ optionId: "allow", name: "Allow", kind: "allow_once" },
				{ optionId: "decline", name: "Decline", kind: "reject_once" },
				{ optionId: "cancel", name: "Cancel", kind: "reject_always" },
			],
		);
		return outcome.outcome === "selected" && outcome.optionId === "allow";
	}

	#approvalTitle(method: string, params: Record<string, unknown>): string {
		if (method === "item/commandExecution/requestApproval") {
			const command = params.command;
			const text = Array.isArray(command) ? command.join(" ") : typeof command === "string" ? command : "";
			return text ? `Run command: ${text}` : "Run a command";
		}
		if (method === "item/fileChange/requestApproval") return "Apply file changes";
		if (method === "item/permissions/requestApproval") return "Grant additional permissions";
		if (method === "item/tool/requestUserInput") return "Tool needs your input";
		if (method === "mcpServer/elicitation/request") return "MCP server asks for input";
		return "Codex requests approval";
	}

	#handleNotification(method: string, params: Record<string, unknown>): void {
		const threadId =
			typeof params.threadId === "string"
				? params.threadId
				: typeof params.thread_id === "string"
					? params.thread_id
					: undefined;
		if (threadId && this.#threadId && threadId !== this.#threadId) {
			this.#handleChildThreadNotification(threadId, method, params);
			return;
		}
		if (method === "turn/started") {
			const turn = asRecord(params.turn);
			if (typeof turn?.id === "string" && this.#turnDone && this.#turnId === undefined) {
				this.#pendingTurnId = turn.id;
			}
			return;
		}
		if (method === "item/started") {
			const item = asRecord(params.item);
			if (!item) return;
			const turnId = typeof params.turnId === "string" ? params.turnId : undefined;
			if (this.#turnId !== undefined && turnId !== undefined && turnId !== this.#turnId) return;
			this.#handleSubagentItem(item);
			return;
		}
		if (method === "item/completed") {
			const item = asRecord(params.item);
			if (!item) return;
			// Only the active turn's items stream to the user surface; items
			// arriving before turn/start resolves are held by turn id match.
			const turnId = typeof params.turnId === "string" ? params.turnId : undefined;
			if (this.#turnId !== undefined && turnId !== undefined && turnId !== this.#turnId) return;
			this.#handleItem(item);
			return;
		}
		if (method === "thread/tokenUsage/updated") {
			const raw = params.tokenUsage ?? params.token_usage ?? params.usage;
			const record = asRecord(raw) ?? params;
			const turnId =
				typeof params.turnId === "string"
					? params.turnId
					: typeof params.turn_id === "string"
						? params.turn_id
						: undefined;
			this.#ingestCodexUsage(record, turnId);
			return;
		}
		if (method === "account/rateLimits/updated") {
			try {
				defaultLocalAgentQuotaStore.ingestCodexLiveEvent(this.#spec.id, params);
			} catch {
				// Passive quota refresh must never disrupt an active turn.
			}
			return;
		}
		if (method === "turn/completed") {
			const turn = asRecord(params.turn);
			if (!turn) return;
			const id = typeof turn.id === "string" ? turn.id : undefined;
			if (this.#turnId !== undefined && id !== this.#turnId) return;
			if (!this.#turnUsage) {
				const raw =
					turn.usage ??
					turn.tokenUsage ??
					turn.token_usage ??
					params.usage ??
					params.tokenUsage ??
					params.token_usage;
				const record = asRecord(raw);
				if (record) this.#ingestCodexUsage(record);
			}
			if (this.#turnDone) {
				const done = this.#turnDone;
				this.#turnDone = undefined;
				done.resolve(turn);
			}
		}
	}

	#handleChildThreadNotification(childThreadId: string, method: string, params: Record<string, unknown>): void {
		if (method === "turn/started") {
			const turn = asRecord(params.turn);
			if (typeof turn?.id === "string" && turn.id) {
				this.#childTurns.set(childThreadId, turn.id);
			}
			return;
		}
		if (method === "item/started" || method === "item/completed") {
			const turnId = typeof params.turnId === "string" ? params.turnId : undefined;
			if (turnId) this.#childTurns.set(childThreadId, turnId);
		}
		if (method === "item/completed") {
			const item = asRecord(params.item);
			if (!item) return;
			const type = typeof item.type === "string" ? item.type : "";
			if (type === "agentMessage") {
				const text = typeof item.text === "string" ? item.text : "";
				if (!text) return;
				if (item.phase === "commentary") {
					this.#hooks.onSubagentUpdate?.({
						kind: "progress",
						externalId: childThreadId,
						thinkingDelta: text,
					});
				} else {
					this.#hooks.onSubagentUpdate?.({
						kind: "progress",
						externalId: childThreadId,
						textDelta: text,
					});
				}
				return;
			}
			if (type === "commandExecution" || type === "fileChange") {
				const command = Array.isArray(item.command)
					? item.command.join(" ")
					: typeof item.command === "string"
						? item.command
						: undefined;
				const status = typeof item.status === "string" ? item.status : "";
				this.#hooks.onSubagentUpdate?.({
					kind: "progress",
					externalId: childThreadId,
					completedTool: {
						tool: type === "commandExecution" ? "bash" : "edit",
						...(command ? { args: command } : {}),
						isError: status === "failed" || status === "declined",
					},
				});
			}
			return;
		}
		if (method === "turn/completed") {
			this.#childTurns.delete(childThreadId);
			const turn = asRecord(params.turn);
			const status = mapCodexSubagentStatus(turn?.status);
			if (status) {
				this.#hooks.onSubagentUpdate?.({
					kind: "finish",
					externalId: childThreadId,
					status,
				});
			}
		}
	}

	#handleSubagentItem(item: Record<string, unknown>): boolean {
		const type = typeof item.type === "string" ? item.type : "";
		if (type === "subAgentActivity") {
			const agentThreadId = typeof item.agentThreadId === "string" ? item.agentThreadId.trim() : "";
			if (!agentThreadId || agentThreadId === this.#threadId) return true;
			const rawPath = typeof item.agentPath === "string" ? item.agentPath.trim() : "";
			if (rawPath === "root" || rawPath === "/root") return true;
			const pathLabel = rawPath ? rawPath.split("/").filter(Boolean).at(-1) : undefined;
			const kind = typeof item.kind === "string" ? item.kind.trim().toLowerCase() : "";
			const model = typeof item.model === "string" && item.model.trim() ? item.model.trim() : undefined;
			if (kind === "started") {
				this.#hooks.onSubagentUpdate?.({
					kind: "spawn",
					externalId: agentThreadId,
					agent: pathLabel || "codex-subagent",
					task: pathLabel || "codex-subagent",
					...(model ? { model } : {}),
				});
			} else {
				const terminal = mapCodexSubagentStatus(kind);
				if (terminal) {
					this.#hooks.onSubagentUpdate?.({
						kind: "finish",
						externalId: agentThreadId,
						status: terminal,
					});
				}
			}
			return true;
		}
		if (type === "collabAgentToolCall" || type === "collab_agent_tool_call") {
			const tool = typeof item.tool === "string" ? item.tool.trim() : "";
			const callId = typeof item.id === "string" && item.id.trim() ? item.id.trim() : undefined;
			const prompt = typeof item.prompt === "string" && item.prompt.trim() ? item.prompt.trim() : undefined;
			const model = typeof item.model === "string" && item.model.trim() ? item.model.trim() : undefined;
			const receiverIds = Array.isArray(item.receiverThreadIds)
				? item.receiverThreadIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
				: [];
			const states = asRecord(item.agentsStates) ?? {};

			if (tool === "spawnAgent") {
				for (const receiverId of receiverIds) {
					if (receiverId === this.#threadId) continue;
					const snap = asRecord(states[receiverId]);
					if (snap?.status === "notFound") continue;
					this.#hooks.onSubagentUpdate?.({
						kind: "spawn",
						externalId: receiverId,
						agent: "codex-subagent",
						task: prompt ?? "codex-subagent",
						...(prompt ? { description: prompt.split("\n")[0]?.trim() } : {}),
						...(callId ? { parentToolCallId: callId } : {}),
						...(model ? { model } : {}),
					});
				}
			}

			const stateIds = new Set<string>([...receiverIds, ...Object.keys(states)]);
			for (const receiverId of stateIds) {
				if (!receiverId || receiverId === this.#threadId) continue;
				const snap = asRecord(states[receiverId]);
				if (!snap) continue;
				const msg = typeof snap.message === "string" && snap.message.trim() ? snap.message.trim() : undefined;
				const terminal = mapCodexSubagentStatus(snap.status);
				if (terminal) {
					this.#hooks.onSubagentUpdate?.({
						kind: "finish",
						externalId: receiverId,
						status: terminal,
						...(terminal === "completed" && msg ? { output: msg } : {}),
						...(terminal !== "completed" && msg ? { error: msg } : {}),
					});
				} else if (msg) {
					this.#hooks.onSubagentUpdate?.({
						kind: "progress",
						externalId: receiverId,
						lastIntent: msg,
					});
				}
			}
			return true;
		}
		return false;
	}

	#handleItem(item: Record<string, unknown>): void {
		if (this.#handleSubagentItem(item)) return;
		const type = typeof item.type === "string" ? item.type : "";
		if (type === "agentMessage") {
			const text = typeof item.text === "string" ? item.text : "";
			const phase = item.phase;
			if (!text) return;
			if (phase === "commentary") {
				this.#emitUpdate({
					sessionUpdate: "agent_thought_chunk",
					content: { type: "text", text },
				});
				return;
			}
			// final_answer / partial_answer / null phase all surface as the
			// answer text; unknown phases are not invented into UI.
			if (phase === "final_answer" || phase === "partial_answer" || phase === null || phase === undefined) {
				this.#emitUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
			}
			return;
		}
		if (type === "commandExecution" || type === "fileChange") {
			const status = typeof item.status === "string" ? item.status : undefined;
			this.#emitUpdate({
				sessionUpdate: status === "declined" ? "tool_call_update" : "tool_call",
				toolCallId: typeof item.id === "string" ? item.id : type,
				title: type === "commandExecution" ? "Command" : "File change",
				...(status ? { status } : {}),
			});
		}
	}
}
