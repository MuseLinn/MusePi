/**
 * Shared ACP server process pool & session-scoped lease router.
 *
 * Clean-room design modeled after Orca's `src/main/acp/shared-server/`:
 * - Deterministic pool key over command, args, normalized shared env (per-chat
 *   identity & loopback MCP env stripped), optional accountKey/loginRevision,
 *   and binary mtime generation. Never pins a chat's worktree `cwd`.
 * - Single spawned child process + single `ClientSideConnection` per pool key;
 *   concurrent cold opens coalesce onto one spawn promise.
 * - Routes `sessionUpdate` and `requestPermission` strictly by `params.sessionId`
 *   to the owning lease, with a bounded TTL-swept early-frame buffer for
 *   notifications arriving before `session/new` settles.
 * - Safe retirement (`retire`): marks matching servers draining so active turns
 *   finish undisturbed while new sessions spawn a replacement server.
 * - Idle shutdown (`unref()`'d timer) releases unleased server processes cleanly.
 */

import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { logger } from "@musepi/pi-utils";
import {
	type Client,
	ClientSideConnection,
	type CreateElicitationRequest,
	type CreateElicitationResponse,
	type InitializeResponse,
	ndJsonStream,
	type RequestPermissionRequest,
	type RequestPermissionResponse,
	type SessionNotification,
	type Stream,
} from "@musepi/pi-utils/acp";
import { planSpawn } from "../connectors/cli";
import { findExecutable } from "./detect";
import { terminateChildProcess } from "./process-kill";
import { expandHome } from "./service";

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const DEFAULT_IDLE_STOP_MS = 60_000;
const MAX_EARLY_NOTIFICATIONS_PER_SESSION = 64;
const MAX_EARLY_SESSIONS = 16;
const UNROUTED_TTL_MS = 30_000;
const STDERR_TAIL_MAX = 2_000;

/** Per-session environment variables excluded from shared-server pool keys. */
const PER_SESSION_ENV_KEYS = new Set([
	"MUSEPI_MCP_URL",
	"MUSEPI_MCP_TOKEN",
	"MUSEPI_SESSION_ID",
	"OPENCODE_SESSION_ID",
	"SESSION_ID",
]);

export interface SharedAcpLaunchSpec {
	readonly id: string;
	readonly command: string;
	readonly args?: readonly string[];
	readonly env?: Readonly<Record<string, string>>;
	readonly cwd?: string;
	readonly version?: string;
	readonly accountKey?: string;
	readonly loginRevision?: number;
}

export interface SharedAcpInitializeInfo {
	protocolVersion: number;
	agentInfo?: InitializeResponse["agentInfo"];
	agentCapabilities?: Record<string, unknown>;
	meta?: Record<string, unknown>;
}

export interface SharedAcpSessionHandlers {
	onUpdate(params: SessionNotification): void;
	onPermissionRequest(params: RequestPermissionRequest): Promise<RequestPermissionResponse>;
	onElicitationRequest?(params: CreateElicitationRequest): Promise<CreateElicitationResponse>;
}

export interface SharedAcpLease {
	readonly poolKey: string;
	readonly connection: ClientSideConnection;
	readonly initializeInfo: SharedAcpInitializeInfo | undefined;
	readonly exited: boolean;
	readonly stderrTail: string;
	readonly spawnId: number;
	bindSession(sessionId: string, handlers: SharedAcpSessionHandlers): void;
	unbindSession(sessionId: string): void;
	release(): Promise<void>;
}

export interface AcpSharedServerPoolOptions {
	idleStopMs?: number;
	handshakeTimeoutMs?: number;
	/** Optional override for tests to inspect spawn counts. */
	onSpawn?: (spec: SharedAcpLaunchSpec, poolKey: string, spawnId: number) => void;
}

export type SharedAcpRetireMatch =
	| string
	| {
			engineId?: string;
			accountKey?: string;
			poolKey?: string;
	  };

function binaryMtimes(command: string, args: readonly string[]): Array<number | null> {
	const candidates = [command, ...args].filter(part => isAbsolute(part));
	return candidates.map(candidate => {
		try {
			const info = statSync(candidate);
			return info.isFile() ? info.mtimeMs : null;
		} catch {
			return null;
		}
	});
}

function normalizedSharedEnv(raw: Readonly<Record<string, string>> | undefined): Record<string, string> {
	const merged: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) merged[key] = value;
	}
	for (const key of Object.keys(merged)) {
		if (key !== "PATH" && key.toLowerCase() === "path") delete merged[key];
	}
	if (raw) {
		for (const [key, value] of Object.entries(raw)) {
			if (PER_SESSION_ENV_KEYS.has(key.toUpperCase())) continue;
			merged[key] = value;
		}
	}
	for (const key of Object.keys(merged)) {
		if (PER_SESSION_ENV_KEYS.has(key.toUpperCase())) delete merged[key];
	}
	return merged;
}

/** Deterministic SHA-256 pool key excluding per-session env and worktree `cwd`. */
export function buildSharedAcpServerKey(spec: SharedAcpLaunchSpec): {
	key: string;
	resolvedCommand: string;
	args: string[];
	env: Record<string, string>;
} {
	const searchPath = process.env.PATH ?? "";
	const expanded = expandHome(spec.command);
	const resolvedCommand = findExecutable(expanded, { pathEnv: searchPath }) ?? expanded;
	const args = [...(spec.args ?? [])];
	const env = normalizedSharedEnv(spec.env);
	const sortedEnv = Object.keys(env)
		.sort()
		.map(k => [k, env[k]] as const);
	const payload = {
		command: resolvedCommand,
		args,
		version: spec.version ?? null,
		mtimes: binaryMtimes(resolvedCommand, args),
		accountKey: spec.accountKey ?? null,
		loginRevision: spec.loginRevision ?? null,
		env: sortedEnv,
	};
	const key = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
	return { key, resolvedCommand, args, env };
}

class SharedAcpServer {
	readonly key: string;
	readonly engineId: string;
	readonly accountKey: string | undefined;
	readonly spawnId: number;
	readonly proc: ReturnType<typeof Bun.spawn>;
	readonly connection: ClientSideConnection;
	initializeInfo: SharedAcpInitializeInfo | undefined;
	closed = false;
	draining = false;

	private readonly sessions = new Map<string, SharedAcpSessionHandlers>();
	private readonly earlyUpdates = new Map<string, { since: number; frames: SessionNotification[] }>();
	private readonly activeLeases = new Set<object>();
	private earlySweepTimer: ReturnType<typeof setTimeout> | null = null;
	private stderrTailBuf = "";
	private readonly stderrDone: Promise<void>;
	private disposing: Promise<void> | null = null;
	private readonly onEmpty: (server: SharedAcpServer) => void;
	private readonly onExit: (server: SharedAcpServer) => void;

	constructor(params: {
		key: string;
		engineId: string;
		accountKey: string | undefined;
		spawnId: number;
		resolvedCommand: string;
		args: string[];
		env: Record<string, string>;
		cwd: string;
		onEmpty: (server: SharedAcpServer) => void;
		onExit: (server: SharedAcpServer) => void;
	}) {
		this.key = params.key;
		this.engineId = params.engineId;
		this.accountKey = params.accountKey;
		this.spawnId = params.spawnId;
		this.onEmpty = params.onEmpty;
		this.onExit = params.onExit;

		const searchPath = process.env.PATH ?? "";
		const plan = planSpawn([params.resolvedCommand, ...params.args], searchPath);
		const proc = Bun.spawn({
			cmd: plan.argv,
			windowsVerbatimArguments: plan.verbatim,
			windowsHide: true,
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
			env: params.env,
			cwd: params.cwd,
		});
		this.proc = proc;
		this.stderrDone = new Response(proc.stderr as ReadableStream).text().then(
			text => {
				this.stderrTailBuf = text;
			},
			() => {},
		);
		if (!proc.stdin || typeof proc.stdin === "number") {
			throw new Error(`shared ACP server "${params.engineId}" spawned without a stdin pipe`);
		}
		const sink = proc.stdin;
		const writable = new WritableStream<Uint8Array>({
			write(chunk) {
				sink.write(chunk);
				void sink.flush();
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
		const stream: Stream = ndJsonStream(writable, readable, {
			onInvalidLine: (line, error) => {
				logger.debug("shared ACP server stdout non-JSON line ignored", {
					engineId: params.engineId,
					line: line.slice(0, 240),
					error: error instanceof Error ? error.message : String(error),
				});
			},
		});
		const client: Client = {
			sessionUpdate: update => this.routeUpdate(update),
			requestPermission: req => this.routePermission(req),
			unstable_createElicitation: req => this.routeElicitation(req),
		};
		this.connection = new ClientSideConnection(() => client, stream);
		void proc.exited.finally(() => {
			this.closed = true;
			this.clearEarlyTimer();
			this.earlyUpdates.clear();
			this.onExit(this);
		});
	}

	get exited(): boolean {
		return this.closed || this.proc.exitCode !== null;
	}

	get leaseCount(): number {
		return this.activeLeases.size;
	}

	get stderrTail(): string {
		return this.stderrTailBuf.slice(-STDERR_TAIL_MAX);
	}

	async initialize(timeoutMs: number, signal?: AbortSignal): Promise<void> {
		if (signal?.aborted) throw new Error(`shared ACP server "${this.engineId}" start aborted`);
		let timer: ReturnType<typeof setTimeout> | undefined;
		let onAbort: (() => void) | undefined;
		const races: Array<Promise<InitializeResponse>> = [
			this.connection.initialize({
				protocolVersion: 1,
				clientCapabilities: {
					fs: { readTextFile: false, writeTextFile: false },
					terminal: false,
					elicitation: { form: {}, url: {} },
				},
				clientInfo: { name: "musepi-local-agent-driver", version: "1" },
			} as never),
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(
					() =>
						reject(new Error(`shared ACP server "${this.engineId}" initialize timed out after ${timeoutMs}ms`)),
					timeoutMs,
				);
			}),
		];
		if (signal) {
			races.push(
				new Promise<never>((_resolve, reject) => {
					onAbort = () => reject(new Error(`shared ACP server "${this.engineId}" start aborted`));
					signal.addEventListener("abort", onAbort, { once: true });
				}),
			);
		}
		try {
			const init = await Promise.race(races);
			this.initializeInfo = {
				protocolVersion: init.protocolVersion,
				...(init.agentInfo !== undefined ? { agentInfo: init.agentInfo } : {}),
				...(init.agentCapabilities ? { agentCapabilities: init.agentCapabilities } : {}),
				...(init._meta && typeof init._meta === "object" ? { meta: init._meta } : {}),
			};
		} finally {
			if (timer) clearTimeout(timer);
			if (signal && onAbort) signal.removeEventListener("abort", onAbort);
		}
	}

	private routeUpdate(params: SessionNotification): void {
		const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
		if (!sessionId) return;
		const handler = this.sessions.get(sessionId);
		if (handler) {
			handler.onUpdate(params);
			return;
		}
		// Buffer early updates arriving before session/new returns the sessionId.
		let bucket = this.earlyUpdates.get(sessionId);
		if (!bucket) {
			if (this.earlyUpdates.size >= MAX_EARLY_SESSIONS) {
				const oldestKey = this.earlyUpdates.keys().next();
				if (!oldestKey.done) this.earlyUpdates.delete(oldestKey.value);
			}
			bucket = { since: Date.now(), frames: [] };
			this.earlyUpdates.set(sessionId, bucket);
		}
		if (bucket.frames.length < MAX_EARLY_NOTIFICATIONS_PER_SESSION) {
			bucket.frames.push(params);
		}
		if (!this.earlySweepTimer) {
			this.earlySweepTimer = setTimeout(() => this.sweepEarly(), UNROUTED_TTL_MS);
			this.earlySweepTimer.unref?.();
		}
	}

	private async routePermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
		const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
		const handler = sessionId ? this.sessions.get(sessionId) : undefined;
		if (!handler) {
			return { outcome: { outcome: "cancelled" } } as never;
		}
		return handler.onPermissionRequest(params);
	}

	private async routeElicitation(params: CreateElicitationRequest): Promise<CreateElicitationResponse> {
		const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
		const handler = sessionId ? this.sessions.get(sessionId) : undefined;
		if (!handler?.onElicitationRequest) {
			return { action: "decline" };
		}
		return handler.onElicitationRequest(params);
	}

	private sweepEarly(): void {
		this.earlySweepTimer = null;
		const cutoff = Date.now() - UNROUTED_TTL_MS;
		for (const [sid, bucket] of this.earlyUpdates) {
			if (bucket.since <= cutoff) this.earlyUpdates.delete(sid);
		}
		if (this.earlyUpdates.size > 0) {
			this.earlySweepTimer = setTimeout(() => this.sweepEarly(), UNROUTED_TTL_MS);
			this.earlySweepTimer.unref?.();
		}
	}

	private clearEarlyTimer(): void {
		if (this.earlySweepTimer) {
			clearTimeout(this.earlySweepTimer);
			this.earlySweepTimer = null;
		}
	}

	createLease(): SharedAcpLease {
		const self = this;
		const token = {};
		this.activeLeases.add(token);
		let released = false;
		const boundIds = new Set<string>();
		return {
			poolKey: this.key,
			connection: this.connection,
			get initializeInfo() {
				return self.initializeInfo;
			},
			get exited() {
				return self.exited;
			},
			get stderrTail() {
				return self.stderrTail;
			},
			spawnId: this.spawnId,
			bindSession: (sessionId, handlers) => {
				boundIds.add(sessionId);
				this.sessions.set(sessionId, handlers);
				const early = this.earlyUpdates.get(sessionId);
				if (early) {
					this.earlyUpdates.delete(sessionId);
					for (const frame of early.frames) handlers.onUpdate(frame);
				}
			},
			unbindSession: sessionId => {
				boundIds.delete(sessionId);
				this.sessions.delete(sessionId);
			},
			release: async () => {
				if (released) return;
				released = true;
				for (const sid of boundIds) this.sessions.delete(sid);
				boundIds.clear();
				this.activeLeases.delete(token);
				if (this.activeLeases.size === 0) {
					if (this.draining) await this.dispose();
					else this.onEmpty(this);
				}
			},
		};
	}

	drain(): void {
		this.draining = true;
	}

	async dispose(): Promise<void> {
		if (this.disposing) return this.disposing;
		this.closed = true;
		this.draining = true;
		this.clearEarlyTimer();
		this.earlyUpdates.clear();
		this.sessions.clear();
		this.disposing = (async () => {
			if (this.proc.stdin && typeof this.proc.stdin !== "number") {
				try {
					this.proc.stdin.end();
				} catch {
					// already closed
				}
			}
			await terminateChildProcess(this.proc, 1_500);
			await Promise.race([
				this.stderrDone,
				new Promise<void>(resolve => {
					const timer = setTimeout(resolve, 250);
					timer.unref?.();
				}),
			]);
		})();
		return this.disposing;
	}
}

export class AcpSharedServerPool {
	private readonly servers = new Map<string, SharedAcpServer>();
	private readonly starting = new Map<string, Promise<SharedAcpServer>>();
	private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly idleStopMs: number;
	private readonly handshakeTimeoutMs: number;
	private readonly onSpawn?: (spec: SharedAcpLaunchSpec, poolKey: string, spawnId: number) => void;
	private nextSpawnId = 1;

	constructor(options: AcpSharedServerPoolOptions = {}) {
		this.idleStopMs = options.idleStopMs ?? DEFAULT_IDLE_STOP_MS;
		this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
		this.onSpawn = options.onSpawn;
	}

	async acquire(spec: SharedAcpLaunchSpec, signal?: AbortSignal): Promise<SharedAcpLease> {
		const built = buildSharedAcpServerKey(spec);
		this.clearIdleTimer(built.key);

		const existing = this.servers.get(built.key);
		if (existing && !existing.closed && !existing.draining && !existing.exited) {
			return existing.createLease();
		}

		let startPromise = this.starting.get(built.key);
		if (!startPromise) {
			const spawnId = this.nextSpawnId++;
			// Never pin a chat's worktree directory on the shared server process.
			const sharedCwd = homedir() || spec.cwd || process.cwd();
			const server = new SharedAcpServer({
				key: built.key,
				engineId: spec.id,
				accountKey: spec.accountKey,
				spawnId,
				resolvedCommand: built.resolvedCommand,
				args: built.args,
				env: built.env,
				cwd: sharedCwd,
				onEmpty: s => this.scheduleIdleStop(s),
				onExit: s => {
					if (this.servers.get(s.key) === s) this.servers.delete(s.key);
					this.clearIdleTimer(s.key);
				},
			});
			this.onSpawn?.(spec, built.key, spawnId);
			startPromise = server
				.initialize(this.handshakeTimeoutMs, signal)
				.then(() => {
					if (!server.draining && !server.closed) {
						this.servers.set(built.key, server);
					}
					return server;
				})
				.catch(async err => {
					await server.dispose();
					throw err;
				})
				.finally(() => {
					if (this.starting.get(built.key) === startPromise) {
						this.starting.delete(built.key);
					}
				});
			this.starting.set(built.key, startPromise);
		}

		const server = await startPromise;
		if (server.draining || server.closed || server.exited) {
			// Retired while starting — transparently spawn a fresh replacement.
			return this.acquire(spec, signal);
		}
		this.clearIdleTimer(server.key);
		return server.createLease();
	}

	/** Drain matching servers so in-flight turns finish undisturbed while new opens spawn fresh. */
	retire(match: SharedAcpRetireMatch): void {
		const predicate = (server: SharedAcpServer): boolean => {
			if (typeof match === "string") return server.key === match;
			if (match.poolKey && server.key !== match.poolKey) return false;
			if (match.engineId && server.engineId !== match.engineId) return false;
			if (match.accountKey !== undefined && server.accountKey !== match.accountKey) return false;
			return true;
		};
		for (const [key, server] of [...this.servers.entries()]) {
			if (!predicate(server)) continue;
			this.clearIdleTimer(key);
			this.servers.delete(key);
			server.drain();
			if (server.leaseCount === 0) void server.dispose();
		}
	}

	activeServerCount(): number {
		return this.servers.size;
	}

	async closeAll(): Promise<void> {
		for (const timer of this.idleTimers.values()) clearTimeout(timer);
		this.idleTimers.clear();
		const servers = [...this.servers.values()];
		this.servers.clear();
		await Promise.all(servers.map(s => s.dispose()));
	}

	private clearIdleTimer(key: string): void {
		const timer = this.idleTimers.get(key);
		if (timer) {
			clearTimeout(timer);
			this.idleTimers.delete(key);
		}
	}

	private scheduleIdleStop(server: SharedAcpServer): void {
		if (server.leaseCount > 0 || server.closed) return;
		this.clearIdleTimer(server.key);
		const timer = setTimeout(() => {
			this.idleTimers.delete(server.key);
			if (server.leaseCount === 0 && this.servers.get(server.key) === server) {
				this.servers.delete(server.key);
				void server.dispose();
			}
		}, this.idleStopMs);
		timer.unref?.();
		this.idleTimers.set(server.key, timer);
	}
}

export const defaultAcpSharedServerPool = new AcpSharedServerPool();
