/**
 * ACP driver: a stdio subprocess spoken to in the Agent Client Protocol
 * (phase two — acp kind only; codex/claude drivers are phase three).
 *
 * This is the client half of the pipe MusePi already ships as a server
 * (`modes/acp`, `@musepi/pi-utils/acp`): `ClientSideConnection` drives the
 * remote agent, session updates stream back through the `Client` callbacks,
 * and permission requests land in the host's normal approval pipeline via
 * the session's `ClientBridge` (`session/client-bridge.ts`) — the same
 * bridge the ACP server mode builds, here pointed the other way.
 *
 * Tool calls by the remote agent go through the MCP bridge
 * (`mcp-bridge.ts`): the agent is offered this bot's team tools as MCP
 * servers at `session/new`, and executes them by calling back over MCP.
 *
 * Process discipline reuses the connector spawn plan (`planSpawn`): bare
 * names resolve through PATH/PATHEXT, `.cmd`/`.bat` shims go through
 * cmd.exe, env is the inherited environment plus the entry's whitelist —
 * never a shell line. A crashed or hung agent surfaces as a thrown
 * {@link AcpDriverError}; callers turn it into a visible unavailable
 * message, never a silent fallback to a built-in model.
 */
import {
	type Client,
	ClientSideConnection,
	ndJsonStream,
	type SessionNotification,
	type Stream,
} from "@musepi/pi-utils/acp";
import { planSpawn } from "../connectors/cli";
import type { ClientBridge } from "../session/client-bridge";
import { findExecutable } from "./detect";
import { expandHome } from "./service";

export interface AcpAgentSpec {
	/** Engine id (registry id or custom entry id). */
	id: string;
	/** argv[0]: bare name, absolute path, or `~/` path (expanded here). */
	command: string;
	/** Fixed argv tail (custom entries only). */
	args?: readonly string[];
	/** Env whitelist merged over the inherited environment. */
	env?: Record<string, string>;
	/** MCP servers offered at session/new (name/url). */
	mcpServers?: Array<{ name: string; url: string }>;
	cwd?: string;
	/** Enumerated model selected in the binding route's model segment
	 *  (`local:<engine>/<model>`); absent = the CLI's own default. Each
	 *  driver passes it in its native shape (codex thread/start `model`,
	 *  claude `--model`, ACP session config option). */
	model?: string;
}

export interface AcpDriverHooks {
	/** Session update notifications (agent messages, tool calls, plans…). */
	onUpdate?(update: SessionNotification): void;
	/** Permission bridge (the session's ClientBridge). Absent = auto-allow
	 *  nothing: every permission request is rejected once. */
	permissionBridge?: ClientBridge;
}

export class AcpDriverError extends Error {
	readonly code: "not-found" | "exited" | "protocol" | "timeout" | "unavailable";
	constructor(code: AcpDriverError["code"], message: string) {
		super(message);
		this.name = "AcpDriverError";
		this.code = code;
	}
}

const HANDSHAKE_TIMEOUT_MS = 15_000;

/**
 * Spawn-plan argv for an agent spec: resolve the executable (PATH search via
 * planSpawn's Windows handling), expand `~/`, then append the entry args.
 * Exported for tests; the driver itself spawns through it.
 */
export function acpSpawnPlan(spec: AcpAgentSpec, searchPath: string, homeDir?: string): string[] {
	const expanded = expandHome(spec.command, homeDir);
	const resolved = findExecutable(expanded, { pathEnv: searchPath, homeDir }) ?? expanded;
	const plan = planSpawn([resolved, ...(spec.args ?? [])], searchPath);
	return plan.argv;
}

function childEnv(spec: AcpAgentSpec): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) env[key] = value;
	}
	// Windows treats PATH case-insensitively; keep one canonical key.
	for (const key of Object.keys(env)) {
		if (key !== "PATH" && key.toLowerCase() === "path") delete env[key];
	}
	return { ...env, ...(spec.env ?? {}) };
}

export class AcpDriver {
	readonly #spec: AcpAgentSpec;
	readonly #hooks: AcpDriverHooks;
	#proc: ReturnType<typeof Bun.spawn> | undefined;
	#connection: ClientSideConnection | undefined;
	#sessionId: string | undefined;
	#stderrTail = "";

	constructor(spec: AcpAgentSpec, hooks: AcpDriverHooks = {}) {
		this.#spec = spec;
		this.#hooks = hooks;
	}

	get sessionId(): string | undefined {
		return this.#sessionId;
	}

	get exited(): boolean {
		return this.#proc !== undefined && this.#proc.exitCode !== null;
	}

	/** stderr tail (capped) for error messages. */
	get stderrTail(): string {
		return this.#stderrTail.slice(-2_000);
	}

	/** Spawn the agent, run the ACP handshake, open a session. MCP servers
	 *  from the spec are offered at session/new. */
	async start(): Promise<{ sessionId: string }> {
		if (this.#connection) throw new AcpDriverError("unavailable", `ACP agent ${this.#spec.id} is already started`);
		const searchPath = process.env.PATH ?? "";
		const argv = acpSpawnPlan(this.#spec, searchPath);
		const plan = planSpawn(argv, searchPath);
		let proc: ReturnType<typeof Bun.spawn>;
		try {
			proc = Bun.spawn({
				cmd: plan.argv,
				windowsVerbatimArguments: plan.verbatim,
				stdin: "pipe",
				stdout: "pipe",
				stderr: "pipe",
				env: childEnv(this.#spec),
				cwd: this.#spec.cwd,
			});
		} catch (error) {
			throw new AcpDriverError(
				"not-found",
				`could not start local agent "${this.#spec.id}": ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		this.#proc = proc;
		void new Response(proc.stderr as ReadableStream).text().then(
			text => {
				this.#stderrTail = text;
			},
			() => {},
		);
		if (!proc.stdin || typeof proc.stdin === "number") {
			throw new AcpDriverError("protocol", `local agent "${this.#spec.id}" spawned without a stdin pipe`);
		}
		// Bun's FileSink is not a web WritableStream (and not a node stream
		// either) — bridge it by hand: writes go to the sink, reads pump the
		// child's stdout reader into a ReadableStream.
		const sink = proc.stdin;
		const writable = new WritableStream<Uint8Array>({
			write(chunk) {
				sink.write(chunk);
			},
			close() {
				sink.end();
			},
			abort() {
				sink.end();
			},
		});
		const stdoutReader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
		const readable = new ReadableStream<Uint8Array>({
			async pull(controller) {
				const next = await stdoutReader.read();
				if (next.done) controller.close();
				else controller.enqueue(next.value);
			},
			cancel() {
				void stdoutReader.cancel();
			},
		});
		const stream: Stream = ndJsonStream(writable, readable);
		const extract = this.#hooks.permissionBridge;
		const client: Client = {
			sessionUpdate: params => {
				this.#hooks.onUpdate?.(params);
			},
			requestPermission: async params => {
				if (!extract?.requestPermission) {
					return { outcome: { outcome: "cancelled" } } as never;
				}
				const toolCall = params.toolCall;
				const outcome = await extract.requestPermission(
					{
						toolCallId: toolCall.toolCallId,
						toolName: toolCall.title ?? toolCall.toolCallId,
						title: toolCall.title ?? toolCall.toolCallId,
						...(toolCall.kind ? { kind: toolCall.kind } : {}),
						...(toolCall.status ? { status: toolCall.status } : {}),
						...(toolCall.rawInput !== undefined ? { rawInput: toolCall.rawInput } : {}),
						...(toolCall.content ? { content: toolCall.content as never } : {}),
						...(toolCall.locations
							? {
									locations: toolCall.locations.map(location => ({
										path: location.path,
										...(location.line != null ? { line: location.line } : {}),
									})),
								}
							: {}),
					},
					params.options.map(option => ({
						optionId: option.optionId,
						name: option.name,
						kind: option.kind,
					})),
					undefined,
				);
				if (outcome.outcome === "cancelled") return { outcome: { outcome: "cancelled" } } as never;
				return { outcome: { outcome: "selected", optionId: outcome.optionId } } as never;
			},
		};
		const connection = new ClientSideConnection(() => client, stream);
		this.#connection = connection;
		const fail = (error: unknown): AcpDriverError => {
			const message = error instanceof Error ? error.message : String(error);
			const tail = this.stderrTail.trim() ? `\n${this.stderrTail.trim().slice(-500)}` : "";
			return new AcpDriverError("protocol", `local agent "${this.#spec.id}" handshake failed: ${message}${tail}`);
		};
		try {
			await withTimeout(
				connection.initialize({
					protocolVersion: 1,
					clientCapabilities: {
						fs: { readTextFile: false, writeTextFile: false },
						terminal: false,
					},
					clientInfo: { name: "musepi-local-agent-driver", version: "1" },
				} as never),
				HANDSHAKE_TIMEOUT_MS,
				() => fail(new Error(`timed out after ${HANDSHAKE_TIMEOUT_MS}ms`)),
			);
		} catch (error) {
			await this.dispose();
			throw error instanceof AcpDriverError ? error : fail(error);
		}
		try {
			const session = await withTimeout(
				connection.newSession({
					cwd: this.#spec.cwd ?? process.cwd(),
					mcpServers: (this.#spec.mcpServers ?? []).map(server => ({
						name: server.name,
						transport: { type: "http", url: server.url },
					})),
				} as never),
				HANDSHAKE_TIMEOUT_MS,
				() => fail(new Error(`session creation timed out after ${HANDSHAKE_TIMEOUT_MS}ms`)),
			);
			this.#sessionId = session.sessionId;
			// Enumerated selection (W339): this ACP dialect has no model
			// field on session/new — the model rides a session config
			// option instead. Absent option = refuse visibly, never run
			// the CLI default under a chosen-model binding.
			if (this.#spec.model) {
				const wanted = this.#spec.model;
				const selects = (session.configOptions ?? []).filter(
					(option): option is Extract<typeof option, { type: "select" }> => option.type === "select",
				);
				const modelish = selects.filter(
					option =>
						option.id.toLowerCase().includes("model") ||
						(option.category?.toLowerCase().includes("model") ?? false),
				);
				const target =
					modelish.find(option => option.options.some(candidate => candidate.value === wanted)) ??
					(modelish.length === 1 && modelish[0].options.some(candidate => candidate.value === wanted)
						? modelish[0]
						: undefined);
				if (!target) {
					await this.dispose();
					throw new AcpDriverError(
						"unavailable",
						`local agent "${this.#spec.id}" does not offer model "${wanted}" as a session config option`,
					);
				}
				try {
					await withTimeout(
						connection.setSessionConfigOption({
							sessionId: session.sessionId,
							configId: target.id,
							value: wanted,
						}),
						HANDSHAKE_TIMEOUT_MS,
						() => fail(new Error(`setting model "${wanted}" timed out after ${HANDSHAKE_TIMEOUT_MS}ms`)),
					);
				} catch (error) {
					await this.dispose();
					throw error instanceof AcpDriverError ? error : fail(error);
				}
			}
			return { sessionId: session.sessionId };
		} catch (error) {
			await this.dispose();
			throw error instanceof AcpDriverError ? error : fail(error);
		}
	}

	/** Send one prompt; resolves with the stop reason. Updates stream via
	 *  the hooks. A dead process mid-prompt rejects with code "exited". */
	async prompt(text: string): Promise<{ stopReason: string }> {
		const connection = this.#requireConnection();
		const sessionId = this.#sessionId ?? "";
		this.#assertAlive();
		try {
			const response = await connection.prompt({
				sessionId,
				prompt: [{ type: "text", text }],
			} as never);
			return { stopReason: response.stopReason };
		} catch (error) {
			// A dead process surfaces as the transport's "Connection closed"
			// rejection, often a beat before exitCode is observable — treat
			// either signal as the agent having exited.
			const closed = error instanceof Error && /connection closed/i.test(error.message);
			if (this.exited || closed) {
				throw new AcpDriverError(
					"exited",
					`local agent "${this.#spec.id}" exited during the prompt (code ${this.#proc?.exitCode ?? "?"})${this.stderrTail.trim() ? `: ${this.stderrTail.trim().slice(-500)}` : ""}`,
				);
			}
			throw error;
		}
	}

	/** Cancel the in-flight prompt (session/cancel notification). */
	async cancel(): Promise<void> {
		if (!this.#connection || !this.#sessionId) return;
		await this.#connection.cancel({ sessionId: this.#sessionId }).catch(() => {});
	}

	/** Close the session and terminate the process. Never throws. */
	async dispose(): Promise<void> {
		const proc = this.#proc;
		this.#proc = undefined;
		this.#connection = undefined;
		this.#sessionId = undefined;
		if (!proc) return;
		try {
			proc.kill();
		} catch {
			// already gone
		}
		await proc.exited.catch(() => undefined);
	}

	#requireConnection(): ClientSideConnection {
		if (!this.#connection) {
			throw new AcpDriverError("unavailable", `local agent "${this.#spec.id}" is not started`);
		}
		return this.#connection;
	}

	#assertAlive(): void {
		if (this.exited) {
			throw new AcpDriverError(
				"exited",
				`local agent "${this.#spec.id}" already exited (code ${this.#proc?.exitCode ?? "?"})${this.stderrTail.trim() ? `: ${this.stderrTail.trim().slice(-500)}` : ""}`,
			);
		}
	}
}

async function withTimeout<T>(work: Promise<T>, ms: number, makeError: () => AcpDriverError): Promise<T> {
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
