/**
 * Child-process runner for external credential CLIs (`op`, `bw`).
 *
 * No shell is involved for ordinary executables. On Windows a `.cmd`/`.bat`
 * shim is unwrapped through `cmd.exe /d /s /c` with a strict argument allowlist
 * and `windowsVerbatimArguments`; secrets never belong in argv anyway (they
 * travel in the child's environment). The child gets a whitelisted environment
 * plus explicitly supplied variables, never the daemon's whole environment.
 */

import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface ProcessRunOptions {
	readonly file: string;
	readonly args?: readonly string[];
	readonly env: Record<string, string>;
	readonly timeoutMs: number;
	readonly maxOutputBytes?: number;
	readonly signal?: AbortSignal;
	readonly cwd?: string;
	readonly platform?: NodeJS.Platform;
	readonly hostEnv?: NodeJS.ProcessEnv;
}

export interface ProcessRunResult {
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
	readonly timedOut: boolean;
	readonly aborted: boolean;
	readonly overflowed: boolean;
	readonly errorCode?: string;
}

export interface ProcessRunner {
	run(options: ProcessRunOptions): Promise<ProcessRunResult>;
}

/** Environment keys a child may inherit; everything else must be explicit. */
export const WHITELISTED_ENV_KEYS: readonly string[] = [
	"PATH",
	"SystemRoot",
	"SYSTEMROOT",
	"SystemDrive",
	"ComSpec",
	"COMSPEC",
	"PATHEXT",
	"WINDIR",
	"NODE_EXTRA_CA_CERTS",
	"SSL_CERT_FILE",
	"SSL_CERT_DIR",
];

export const DEFAULT_PROCESS_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

const WINDOWS_CMD_SAFE = /^[\w\-.:/\\=@+,~ ]*$/u;

/**
 * Build a child environment from the host whitelist plus explicit extras.
 * Daemon secrets (`MUSEPI_AGENT_SECRET_KEY`, provider tokens in the parent
 * environment, model keys, …) are not in the whitelist and never inherited.
 */
export function buildProcessEnv(
	hostEnv: NodeJS.ProcessEnv = process.env,
	extras: Readonly<Record<string, string | undefined>> = {},
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const key of WHITELISTED_ENV_KEYS) {
		const value = hostEnv[key];
		if (typeof value === "string" && value !== "") env[key] = value;
	}
	for (const [key, value] of Object.entries(extras)) {
		if (typeof value === "string" && value !== "") env[key] = value;
	}
	return env;
}

function isFile(filePath: string): boolean {
	try {
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

/** Resolve a command on the child's PATH; returns the command unchanged when not found. */
export function resolveExecutable(
	command: string,
	env: Readonly<Record<string, string | undefined>>,
	platform: NodeJS.Platform = process.platform,
): string {
	if (command === "") return command;
	if (command.includes("/") || command.includes("\\")) return command;
	const pathValue = env.PATH ?? env.Path ?? "";
	if (pathValue === "") return command;
	const dirs = pathValue.split(platform === "win32" ? ";" : ":").filter(Boolean);
	if (platform !== "win32") {
		for (const dir of dirs) {
			const candidate = path.join(dir, command);
			if (isFile(candidate)) return candidate;
		}
		return command;
	}
	const windowsExt =
		typeof env.PATHEXT === "string" && env.PATHEXT !== ""
			? env.PATHEXT.split(";").filter(Boolean)
			: [".COM", ".EXE", ".BAT", ".CMD"];
	const hasExtension = path.win32.extname(command) !== "";
	const extensions = hasExtension ? [""] : ["", ...windowsExt];
	for (const dir of dirs) {
		for (const extension of extensions) {
			const candidate = path.win32.join(dir, `${command}${extension}`);
			if (isFile(candidate)) return candidate;
		}
	}
	return command;
}

export interface ResolvedLaunch {
	readonly file: string;
	readonly args: readonly string[];
	readonly windowsVerbatimArguments?: boolean;
}

/**
 * Translate one invocation into what `spawn` should launch. On Windows a
 * `.cmd`/`.bat` launcher is run through `cmd.exe /d /s /c`; arguments must be
 * shell-free (letters, digits, path/URL punctuation, spaces) or this throws.
 */
export function resolveLaunchCommand(
	file: string,
	args: readonly string[],
	platform: NodeJS.Platform = process.platform,
	hostEnv: NodeJS.ProcessEnv = process.env,
): ResolvedLaunch {
	if (platform !== "win32" || !/\.(?:cmd|bat)$/iu.test(file)) {
		return { file, args: [...args] };
	}
	for (const argument of [file, ...args]) {
		if (argument.length > 4096 || !WINDOWS_CMD_SAFE.test(argument)) {
			throw new Error("unsafe argument for a Windows command shim");
		}
	}
	const quote = (value: string): string => (value === "" || /[\s"]/u.test(value) ? `"${value}"` : value);
	const line = [file, ...args].map(quote).join(" ");
	const comspec = hostEnv.ComSpec ?? hostEnv.COMSPEC ?? "cmd.exe";
	return {
		file: comspec,
		args: ["/d", "/s", "/c", `"${line}"`],
		windowsVerbatimArguments: true,
	};
}

function appendCapped(chunks: Buffer[], used: { bytes: number }, chunk: Buffer, maxBytes: number): boolean {
	if (used.bytes >= maxBytes) return true;
	const remaining = maxBytes - used.bytes;
	if (chunk.length > remaining) {
		chunks.push(chunk.subarray(0, remaining));
		used.bytes = maxBytes;
		return true;
	}
	chunks.push(chunk);
	used.bytes += chunk.length;
	return false;
}

/** Run one child process with a timeout, abort support, capped output, and tree kill. */
export function runProcess(options: ProcessRunOptions): Promise<ProcessRunResult> {
	const {
		file,
		args = [],
		env,
		timeoutMs,
		maxOutputBytes = DEFAULT_PROCESS_MAX_OUTPUT_BYTES,
		signal,
		cwd,
		platform = process.platform,
		hostEnv = process.env,
	} = options;
	const cap = Math.max(1, Math.floor(maxOutputBytes));
	if (signal?.aborted) {
		return Promise.resolve({ code: null, stdout: "", stderr: "", timedOut: false, aborted: true, overflowed: false });
	}
	const resolved = resolveExecutable(file, env, platform);
	let launch: ResolvedLaunch;
	try {
		launch = resolveLaunchCommand(resolved, args, platform, hostEnv);
	} catch {
		return Promise.resolve({
			code: null,
			stdout: "",
			stderr: "",
			timedOut: false,
			aborted: false,
			overflowed: false,
			errorCode: "EINVAL",
		});
	}
	return new Promise<ProcessRunResult>(resolve => {
		let settled = false;
		let timedOut = false;
		let aborted = false;
		let overflowed = false;
		let child: ChildProcess | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];
		const stdoutUsed = { bytes: 0 };
		const stderrUsed = { bytes: 0 };

		const finish = (code: number | null, errorCode?: string): void => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve({
				code,
				stdout: Buffer.concat(stdoutChunks).toString("utf8"),
				stderr: Buffer.concat(stderrChunks).toString("utf8"),
				timedOut,
				aborted,
				overflowed,
				...(errorCode ? { errorCode } : {}),
			});
		};

		const killTree = (): void => {
			if (!child) return;
			if (platform === "win32" && typeof child.pid === "number" && child.pid > 0) {
				try {
					spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
						stdio: "ignore",
						windowsHide: true,
					}).unref();
				} catch {
					// best effort; the direct kill below still runs
				}
			}
			try {
				child.kill("SIGKILL");
			} catch {
				// already gone
			}
		};

		function onAbort(): void {
			if (settled) return;
			aborted = true;
			killTree();
		}

		try {
			child = spawn(launch.file, [...launch.args], {
				cwd,
				env,
				shell: false,
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
				...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
			});
		} catch (error) {
			finish(null, (error as NodeJS.ErrnoException).code ?? "ESPAWN");
			return;
		}

		child.stdout?.on("data", (chunk: Buffer) => {
			if (overflowed) return;
			if (appendCapped(stdoutChunks, stdoutUsed, chunk, cap)) {
				overflowed = true;
				killTree();
			}
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			if (overflowed) return;
			if (appendCapped(stderrChunks, stderrUsed, chunk, cap)) {
				overflowed = true;
				killTree();
			}
		});
		child.on("error", error => {
			finish(null, (error as NodeJS.ErrnoException).code ?? "ESPAWN");
		});
		child.on("close", code => {
			finish(code);
		});

		const effectiveTimeout = Number.isFinite(timeoutMs) ? Math.max(1, timeoutMs) : 1;
		timer = setTimeout(() => {
			if (settled) return;
			timedOut = true;
			killTree();
		}, effectiveTimeout);
		timer.unref?.();
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

export const nodeProcessRunner: ProcessRunner = {
	run: runProcess,
};
