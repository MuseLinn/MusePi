/**
 * `shell` as a Cordis service — portable command execution capability for plugins.
 *
 * Implements the `resolve(request)` -> `execute(spec)` contract with
 * incremental output reads, deadline/abort handling, and automatic process
 * teardown when the owning plugin fiber disposes.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { getProjectDir } from "@musepi/pi-utils";
import { currentSessionScope } from "../../extensions/session-dispatch";

export type ShellDialect = "bash" | "sh" | "powershell" | "cmd";

export interface ShellProgram {
	readonly dialect: ShellDialect;
	readonly executable: string;
}

export type ShellExpiryPolicy = "kill" | "none";

export interface ShellExecRequest {
	readonly command: string;
	readonly cwd?: string;
	readonly env?: Record<string, string | undefined>;
	readonly timeoutMs?: number;
	readonly onExpiry?: ShellExpiryPolicy;
	readonly signal?: AbortSignal;
}

export interface ShellExecSpec {
	readonly command: string;
	readonly cwd: string;
	readonly env: Record<string, string>;
	readonly timeoutMs: number;
	readonly onExpiry: ShellExpiryPolicy;
	readonly signal?: AbortSignal;
}

export type ShellProcessStatus = "running" | "exited" | "killed";

export interface ShellProcessRead {
	readonly stdout: string;
	readonly stderr: string;
	readonly truncated: boolean;
}

export interface ShellRunResult {
	readonly exitCode: number | null;
	readonly signal: string | null;
	readonly stdout: string;
	readonly stderr: string;
	readonly timedOut: boolean;
	readonly aborted: boolean;
	readonly timeoutMs: number;
	readonly durationMs: number;
}

export interface ShellProcess {
	readonly pid: number;
	readonly status: ShellProcessStatus;
	readonly done: Promise<void>;
	readOutput(): ShellProcessRead;
	kill(signal?: number | NodeJS.Signals): void;
}

export interface ShellExecution {
	readonly process: ShellProcess;
	result(): Promise<ShellRunResult>;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;

function detectPlatformProgram(): ShellProgram {
	if (process.platform === "win32") {
		return {
			dialect: "powershell",
			executable: "powershell.exe",
		};
	}
	return {
		dialect: "bash",
		executable: "/bin/bash",
	};
}

function buildShellArgv(program: ShellProgram, command: string): string[] {
	if (program.dialect === "powershell") {
		return [program.executable, "-NoProfile", "-NonInteractive", "-Command", command];
	}
	if (program.dialect === "cmd") {
		return [program.executable, "/d", "/s", "/c", command];
	}
	return [program.executable, "-c", command];
}

function mergeEnv(extra?: Record<string, string | undefined>): Record<string, string> {
	const merged: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) merged[key] = value;
	}
	if (extra) {
		for (const [key, value] of Object.entries(extra)) {
			if (value === undefined) {
				delete merged[key];
			} else {
				merged[key] = value;
			}
		}
	}
	return merged;
}

async function pumpStream(
	stream: ReadableStream<Uint8Array> | number | null | undefined,
	onChunk: (chunk: string) => void,
): Promise<void> {
	if (!stream || typeof stream === "number") return;
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			if (value && value.byteLength > 0) {
				onChunk(decoder.decode(value, { stream: true }));
			}
		}
		const tail = decoder.decode();
		if (tail.length > 0) onChunk(tail);
	} catch {
		// Stream closed on kill/abort.
	} finally {
		reader.releaseLock();
	}
}

/** The `shell` Cordis service. */
export class ShellService extends Service {
	readonly defaultDirectory: string;
	private readonly shellProgram: ShellProgram;

	constructor(ctx: Context) {
		super(ctx, "shell");
		this.defaultDirectory = getProjectDir();
		this.shellProgram = detectPlatformProgram();
	}

	get sandboxMode(): string | undefined {
		return undefined;
	}

	get program(): ShellProgram {
		return this.shellProgram;
	}

	resolve(request: ShellExecRequest): ShellExecSpec {
		const cwd =
			request.cwd && request.cwd.length > 0
				? request.cwd
				: (currentSessionScope()?.sessionManager?.getCwd() ?? this.defaultDirectory);
		const requestedTimeout = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		const timeoutMs = Math.max(1, Math.min(MAX_TIMEOUT_MS, Math.trunc(requestedTimeout)));
		return {
			command: request.command,
			cwd,
			env: mergeEnv(request.env),
			timeoutMs,
			onExpiry: request.onExpiry ?? "kill",
			...(request.signal ? { signal: request.signal } : {}),
		};
	}

	async execute(spec: ShellExecSpec): Promise<ShellExecution> {
		spec.signal?.throwIfAborted();
		const startedAt = Date.now();
		const argv = buildShellArgv(this.shellProgram, spec.command);
		const child = Bun.spawn(argv, {
			cwd: spec.cwd,
			env: spec.env,
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
		});

		let status: ShellProcessStatus = "running";
		let timedOut = false;
		let aborted = false;
		let allStdout = "";
		let allStderr = "";
		let pendingStdout = "";
		let pendingStderr = "";
		let killSignal: string | null = null;

		const killProc = (sig?: number | NodeJS.Signals): void => {
			if (status !== "running") return;
			status = "killed";
			if (typeof sig === "string") killSignal = sig;
			try {
				child.kill(sig);
			} catch {
				// Process already exited.
			}
		};

		const stdoutPump = pumpStream(child.stdout, chunk => {
			allStdout += chunk;
			pendingStdout += chunk;
		});
		const stderrPump = pumpStream(child.stderr, chunk => {
			allStderr += chunk;
			pendingStderr += chunk;
		});

		let timer: ReturnType<typeof setTimeout> | undefined;
		if (spec.onExpiry === "kill") {
			timer = setTimeout(() => {
				if (status !== "running") return;
				timedOut = true;
				killProc("SIGKILL");
			}, spec.timeoutMs);
		}

		const onAbort = (): void => {
			if (status !== "running") return;
			aborted = true;
			killProc("SIGKILL");
		};
		spec.signal?.addEventListener("abort", onAbort, { once: true });

		// Bind cleanup to the calling fiber so unloading a plugin stops any stray subprocess.
		const releaseEffect = this.ctx.effect(
			() => () => {
				killProc("SIGKILL");
			},
			"shell.execute()",
		);

		const getStatus = (): ShellProcessStatus => status;

		const resultPromise: Promise<ShellRunResult> = (async () => {
			try {
				const exitCode = await child.exited;
				await Promise.all([stdoutPump, stderrPump]);
				const wasKilled = getStatus() === "killed";
				if (!wasKilled) {
					status = "exited";
				}
				return {
					exitCode: wasKilled ? (exitCode ?? null) : exitCode,
					signal: killSignal ?? (child.signalCode ? String(child.signalCode) : null),
					stdout: allStdout,
					stderr: allStderr,
					timedOut,
					aborted,
					timeoutMs: spec.timeoutMs,
					durationMs: Date.now() - startedAt,
				};
			} finally {
				if (timer !== undefined) clearTimeout(timer);
				spec.signal?.removeEventListener("abort", onAbort);
				releaseEffect();
			}
		})();

		const done = resultPromise.then(
			() => undefined,
			() => undefined,
		);

		const proc: ShellProcess = {
			pid: child.pid,
			get status() {
				return status;
			},
			done,
			readOutput(): ShellProcessRead {
				const out = pendingStdout;
				const err = pendingStderr;
				pendingStdout = "";
				pendingStderr = "";
				return { stdout: out, stderr: err, truncated: false };
			},
			kill: killProc,
		};

		return {
			process: proc,
			result: () => resultPromise,
		};
	}
}

export default ShellService;
