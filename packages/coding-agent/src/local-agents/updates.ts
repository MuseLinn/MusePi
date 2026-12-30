/**
 * Local-agent CLI version checks & turn-gated background updates.
 *
 * Design follows OpenMausBot (`server/cli-updates.ts`) and Orca
 * (`src/main/agent-cli-update/`):
 * - Bounded upstream lookups (npm registry, GitHub latest release, Google agy
 *   manifest) cached for 6h with a 15m fresh floor on explicit checks and 30m
 *   retry after lookup failure.
 * - Conservative install classification: `managed` (our isolated prefix),
 *   `self` (CLI's own update subcommand above any minimum safe version),
 *   `npm` (writable global npm prefix), `brew-cask` (macOS Homebrew cask with
 *   `HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK=1`), or `manual` (WinGet, Homebrew
 *   formula, Volta/pnpm/bun/yarn, read-only dir, custom unowned binary).
 * - One update runs at a time on a serial lock. Before replacing files, it
 *   waits until no turn is active on the base engine, acquires the update gate
 *   so new turns pause, retires pooled shared ACP servers, runs the update via
 *   `planSpawn`, re-probes `--version`, invalidates detection cache, and always
 *   releases the gate in `finally`.
 */

import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import * as path from "node:path";
import { compareVersions, getAgentDir, logger } from "@musepi/pi-utils";
import { planSpawn } from "../connectors/cli";
import { defaultAcpSharedServerPool } from "./acp-shared-server";
import { parseCliVersion } from "./detect";
import { acquireLocalAgentUpdateGate, busyLocalAgentReason } from "./provider";
import {
	BUILTIN_LOCAL_AGENTS,
	builtinLocalAgent,
	type LocalAgentEngine,
	type LocalAgentReleaseSource,
} from "./registry";

export const CLI_UPDATE_CHECK_EVERY_MS = 6 * 60 * 60_000;
export const CLI_UPDATE_OPEN_FLOOR_MS = 15 * 60_000;
export const CLI_UPDATE_RETRY_MS = 30 * 60_000;
export const CLI_UPDATE_SHOW_DONE_MS = 10 * 60_000;
export const MAX_REGISTRY_BODY_BYTES = 1_048_576;

const LOOKUP_TIMEOUT_MS = 5_000;
const SELF_UPDATE_TIMEOUT_MS = 5 * 60_000;
const PKG_UPDATE_TIMEOUT_MS = 10 * 60_000;
const VERSION_REPROBE_TIMEOUT_MS = 15_000;
const AFTER_EXIT_PIPE_GRACE_MS = 5_000;
const MAX_UPDATER_OUTPUT_BYTES = 64 * 1024;
const MAX_UPDATER_LINE_CHARS = 240;
const MAX_UPDATER_TAIL_LINES = 12;
const PROMPT_CARRY_CHARS = 64;
const BUSY_POLL_MS = 2_000;
const DRAIN_WAIT_MS = 2_000;

/** Interactive prompts that hang headless updaters forever (OpenCode 1.x / Kilo / npm). */
export const UNANSWERABLE_UPDATER_PROMPT_RE = /Install anyways\?|(?:^|\s)Proceed\?\s*\(y\/n\)|Continue\?\s*\[y\/N\]/i;
/** Vendor self-updater lock collision (e.g. Antigravity `agy update` while its own updater is running). */
export const UPDATER_ALREADY_RUNNING_RE =
	/update already in progress|another update(?:r)?(?: process)? is already running/i;
// eslint-disable-next-line no-control-regex
const BACK_TO_LINE_START_RE = /\x1b\[\d{3,}D/g;
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/** Strip ANSI escapes and resolve terminal carriage-return/cursor-back redraws to the latest visible frame. */
export function plainUpdaterLine(raw: string): string {
	const frames = raw.replace(BACK_TO_LINE_START_RE, "\r").replace(ANSI_ESCAPE_RE, "").split("\r");
	for (let i = frames.length - 1; i >= 0; i--) {
		const trimmed = frames[i]?.trim() ?? "";
		if (trimmed) return trimmed.length > MAX_UPDATER_LINE_CHARS ? trimmed.slice(0, MAX_UPDATER_LINE_CHARS) : trimmed;
	}
	return "";
}

/** Isolated prefix for MusePi-managed CLI installs (shared by `installer.ts` and `detect.ts`). */
export function managedLocalAgentsPrefix(agentDir: string = getAgentDir()): string {
	return path.join(agentDir, "local-agents", "packages");
}

/** Executable shim dirs inside the managed prefix (appended LAST in `detect.ts` so system wins). */
export function managedLocalAgentsBinDirs(
	agentDir: string = getAgentDir(),
	platform: NodeJS.Platform = process.platform,
): string[] {
	const prefix = managedLocalAgentsPrefix(agentDir);
	const joiner = platform === "win32" ? path.win32.join : path.join;
	return [joiner(prefix, "node_modules", ".bin"), joiner(prefix, "bin")];
}

export type CliInstallKind = "managed" | "self" | "npm" | "brew-cask" | "manual";

export type CliUpdatePlan =
	| {
			kind: "managed";
			program: string;
			args: readonly string[];
			pkg: string;
			prefix: string;
			command: string;
			env?: Record<string, string>;
	  }
	| {
			kind: "self";
			program: string;
			args: readonly string[];
			command: string;
			fallbackCommand?: string;
	  }
	| {
			kind: "npm";
			program: string;
			args: readonly string[];
			pkg: string;
			prefix: string;
			command: string;
	  }
	| {
			kind: "brew-cask";
			program: string;
			args: readonly string[];
			cask: string;
			command: string;
			env: Record<string, string>;
	  }
	| {
			kind: "manual";
			command: string;
	  };

export type CliUpdateState = "available" | "waiting" | "updating" | "updated" | "failed";
export type CliUpdatePhase = "waiting_turn" | "draining" | "running" | "verifying";

export interface CliUpdateRow {
	key: string;
	engineId: string;
	name: string;
	current: string;
	latest: string;
	state: CliUpdateState;
	phase?: CliUpdatePhase;
	startedAt?: number;
	lastLine?: string;
	outputTail?: readonly string[];
	waitingFor?: string;
	command: string;
	manual?: boolean;
	installKind: CliInstallKind;
	version?: string;
	reason?: string;
}

export interface InstallFacts {
	platform: NodeJS.Platform;
	managedPrefix: string;
	exists(filePath: string): boolean;
	writable(dirPath: string): boolean;
}

export interface CliCommandResult {
	ok: boolean;
	output: string;
}

export interface CliTargetInfo {
	engineId: string;
	name: string;
	foundPath: string;
	version: string;
}

function defaultHostFacts(): InstallFacts {
	return {
		platform: process.platform,
		managedPrefix: managedLocalAgentsPrefix(),
		exists: filePath => {
			try {
				return existsSync(filePath);
			} catch {
				return false;
			}
		},
		writable: dirPath => {
			try {
				accessSync(dirPath, constants.W_OK);
				return true;
			} catch {
				return false;
			}
		},
	};
}

function slash(value: string): string {
	return value.replaceAll("\\", "/");
}

function dirOf(filePath: string): string {
	const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
	return idx >= 0 ? filePath.slice(0, idx) : filePath;
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isNewerVersion(candidate: string, current: string): boolean {
	return compareVersions(candidate, current) > 0;
}

function tailLine(text: string): string {
	return (
		text
			.split(/\r?\n/)
			.map(line => line.trim())
			.filter(Boolean)
			.at(-1)
			?.slice(0, 300) ?? ""
	);
}

/** Pick the npm package matching the installed release (e.g. OpenCode 1.x vs 2.x). */
export function resolveReleasePackage(
	source: Extract<LocalAgentReleaseSource, { kind: "npm" }>,
	installedVersion: string,
	realPath: string,
): string {
	const normalized = slash(realPath);
	const candidates = [source.package, ...(source.formerPackages ?? [])];
	const byPath = candidates.find(pkg => normalized.includes(`/node_modules/${pkg}/`));
	if (byPath) return byPath;
	if (source.package === "@opencode/cli" && compareVersions(installedVersion, "2.0.0") < 0) {
		return "opencode-ai";
	}
	return source.package;
}

export function resolveEffectiveReleaseSource(
	engine: LocalAgentEngine,
	installedVersion: string,
	realPath: string,
): LocalAgentReleaseSource | null {
	const release = engine.release;
	if (!release) return null;
	if (release.kind === "npm") {
		const pkg = resolveReleasePackage(release, installedVersion, realPath);
		return { kind: "npm", package: pkg };
	}
	return release;
}

/** Classify how a detected CLI binary was installed and how it may be updated safely. */
export function classifyCliInstall(
	engine: LocalAgentEngine,
	foundPath: string,
	realPath: string,
	installedVersion: string,
	facts: InstallFacts = defaultHostFacts(),
): CliUpdatePlan {
	const normalizedReal = slash(realPath);
	const normalizedFound = slash(foundPath);
	const managedRoot = slash(facts.managedPrefix).replace(/\/+$/, "");
	const win = facts.platform === "win32";
	const sep = win ? "\\" : "/";
	const pkgFromRelease =
		engine.release?.kind === "npm"
			? resolveReleasePackage(engine.release, installedVersion, realPath)
			: engine.install?.managed?.package;
	const fallbackInstallCmd =
		engine.install?.commands?.[facts.platform as "win32" | "darwin" | "linux"] ??
		(pkgFromRelease ? `npm install -g ${pkgFromRelease}@latest` : `${engine.command} update`);

	// 1. MusePi-managed isolated prefix.
	const inManaged =
		normalizedReal === managedRoot ||
		normalizedReal.startsWith(`${managedRoot}/`) ||
		normalizedFound === managedRoot ||
		normalizedFound.startsWith(`${managedRoot}/`);
	if (inManaged && engine.install?.managed) {
		const pkg = engine.install.managed.package;
		const npmBin = win ? "npm.cmd" : "npm";
		return {
			kind: "managed",
			program: npmBin,
			args: ["install", "--prefix", facts.managedPrefix, `${pkg}@latest`],
			pkg,
			prefix: facts.managedPrefix,
			command: `npm install --prefix "${facts.managedPrefix}" ${pkg}@latest`,
		};
	}

	// 2. WinGet package — degrade to copyable manual upgrade.
	if (engine.wingetId) {
		const lower = normalizedReal.toLowerCase();
		if (lower.includes(`/winget/packages/${engine.wingetId.toLowerCase()}_`)) {
			return { kind: "manual", command: `winget upgrade --id ${engine.wingetId} -e` };
		}
	}

	// 3. Version-manager shims owned by the user's toolchain.
	if (pkgFromRelease) {
		if (/\/\.volta\//.test(normalizedReal)) {
			return { kind: "manual", command: `volta install ${pkgFromRelease}@latest` };
		}
		if (/\/pnpm\/global\//.test(normalizedReal)) {
			return { kind: "manual", command: `pnpm add -g ${pkgFromRelease}@latest` };
		}
		if (/\/\.bun\/install\/global\//.test(normalizedReal)) {
			return { kind: "manual", command: `bun add -g ${pkgFromRelease}@latest` };
		}
		if (/\/yarn\/global\//.test(normalizedReal)) {
			return { kind: "manual", command: `yarn global add ${pkgFromRelease}@latest` };
		}
	}

	// 4. Homebrew Cellar (formula -> manual) vs Caskroom (cask -> runnable upgrade).
	if (!win) {
		const brewMatch = /^(.*)\/(Cellar|Caskroom)\/([^/]+)\//.exec(normalizedReal);
		if (brewMatch) {
			const brewBin = `${realPath.slice(0, brewMatch[1]!.length)}/bin/brew`;
			const keg = brewMatch[3]!;
			if (brewMatch[2] === "Cellar") {
				return { kind: "manual", command: `brew upgrade ${keg}` };
			}
			if (facts.exists(brewBin)) {
				return {
					kind: "brew-cask",
					program: brewBin,
					args: ["upgrade", "--cask", keg],
					cask: keg,
					command: `brew upgrade --cask ${keg}`,
					env: { HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK: "1" },
				};
			}
			return { kind: "manual", command: `brew upgrade --cask ${keg}` };
		}
	}

	// 5. Writable npm global prefix (if package is known).
	let npmOwner: Extract<CliUpdatePlan, { kind: "npm" }> | null = null;
	if (pkgFromRelease) {
		const pkgPattern = escapeRegExp(pkgFromRelease);
		const npmMatch = new RegExp(
			win ? `^(.*)/node_modules/${pkgPattern}/` : `^(.*)/lib/node_modules/${pkgPattern}/`,
		).exec(normalizedReal);
		let prefix: string | null = null;
		if (npmMatch) {
			prefix = realPath.slice(0, npmMatch[1]!.length);
		} else if (win && facts.exists([dirOf(foundPath), "node_modules", ...pkgFromRelease.split("/")].join(sep))) {
			prefix = dirOf(foundPath);
		}
		if (prefix) {
			const modulesDir = win ? [prefix, "node_modules"].join(sep) : [prefix, "lib", "node_modules"].join(sep);
			const binDir = win ? prefix : [prefix, "bin"].join(sep);
			if (facts.writable(modulesDir) && facts.writable(binDir)) {
				const localNpm = win ? [prefix, "npm.cmd"].join(sep) : [prefix, "bin", "npm"].join(sep);
				npmOwner = {
					kind: "npm",
					program: facts.exists(localNpm) ? localNpm : win ? "npm.cmd" : "npm",
					args: ["install", "-g", "--prefix", prefix, `${pkgFromRelease}@latest`],
					pkg: pkgFromRelease,
					prefix,
					command: `npm install -g ${pkgFromRelease}@latest`,
				};
			} else {
				return { kind: "manual", command: `npm install -g ${pkgFromRelease}@latest` };
			}
		}
	}

	// 6. CLI's own self-update subcommand (respecting minimum safe version).
	if (engine.selfUpdateArgs && engine.selfUpdateArgs.length > 0) {
		const meetsMin =
			!engine.selfUpdateMinVersion || compareVersions(installedVersion, engine.selfUpdateMinVersion) >= 0;
		if (meetsMin) {
			return {
				kind: "self",
				program: foundPath,
				args: engine.selfUpdateArgs,
				command: `${engine.command} ${engine.selfUpdateArgs.join(" ")}`,
				...(npmOwner ? { fallbackCommand: npmOwner.command } : {}),
			};
		}
		return { kind: "manual", command: npmOwner?.command ?? fallbackInstallCmd };
	}

	// 7. Writable npm prefix owner.
	if (npmOwner) return npmOwner;

	// 8. Anything else degrades safely to manual copyable command.
	return { kind: "manual", command: fallbackInstallCmd };
}

/** Read a JSON response body up to `maxBytes`. */
export async function readBoundedJson(
	response: Response,
	maxBytes: number = MAX_REGISTRY_BODY_BYTES,
): Promise<unknown> {
	const contentLength = response.headers.get("content-length");
	if (contentLength !== null && /^\d+$/.test(contentLength.trim()) && Number(contentLength.trim()) > maxBytes) {
		await response.body?.cancel().catch(() => {});
		return undefined;
	}
	if (!response.body) {
		const text = await response.text();
		if (Buffer.byteLength(text, "utf8") > maxBytes) return undefined;
		return JSON.parse(text.replace(/^\uFEFF/, ""));
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				return undefined;
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
}

function cleanExactVersion(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim().replace(/^v/i, "");
	const parsed = parseCliVersion(trimmed);
	return parsed === trimmed ? parsed : null;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export async function fetchNpmLatest(pkg: string, fetchImpl: FetchLike = fetch): Promise<string | null> {
	try {
		const encoded = pkg.startsWith("@") ? pkg.replace("/", "%2f") : encodeURIComponent(pkg);
		const res = await fetchImpl(`https://registry.npmjs.org/${encoded}/latest`, {
			signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
			headers: { Accept: "application/json" },
		});
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			return null;
		}
		const body = await readBoundedJson(res);
		if (!body || typeof body !== "object") return null;
		return cleanExactVersion((body as { version?: unknown }).version);
	} catch {
		return null;
	}
}

export async function fetchGithubLatest(
	repo: string,
	tagPrefix = "",
	fetchImpl: FetchLike = fetch,
): Promise<string | null> {
	try {
		const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
			signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
			headers: { Accept: "application/vnd.github+json" },
		});
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			return null;
		}
		const body = await readBoundedJson(res);
		if (!body || typeof body !== "object") return null;
		const tag = (body as { tag_name?: unknown }).tag_name;
		if (typeof tag !== "string") return null;
		const stripped = tagPrefix && tag.startsWith(tagPrefix) ? tag.slice(tagPrefix.length) : tag;
		return cleanExactVersion(stripped);
	} catch {
		return null;
	}
}

export function agyManifestPlatform(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): string | null {
	const cpu = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : null;
	if (!cpu) return null;
	if (platform === "darwin") return `darwin_${cpu}`;
	if (platform === "win32") return `windows_${cpu}`;
	if (platform === "linux") return `linux_${cpu}`;
	return null;
}

const AGY_MANIFESTS_URL = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

export async function fetchAgyLatest(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
	fetchImpl: FetchLike = fetch,
): Promise<string | null> {
	const target = agyManifestPlatform(platform, arch);
	if (!target) return null;
	try {
		const res = await fetchImpl(`${AGY_MANIFESTS_URL}/${target}.json`, {
			signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
			headers: { Accept: "application/json" },
		});
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			return null;
		}
		const body = await readBoundedJson(res);
		if (!body || typeof body !== "object") return null;
		return cleanExactVersion((body as { version?: unknown }).version);
	} catch {
		return null;
	}
}

export async function fetchLatestRelease(
	source: LocalAgentReleaseSource,
	opts: { fetchImpl?: FetchLike; platform?: NodeJS.Platform; arch?: string } = {},
): Promise<string | null> {
	const fetchImpl = opts.fetchImpl ?? fetch;
	switch (source.kind) {
		case "npm":
			return fetchNpmLatest(source.package, fetchImpl);
		case "claude":
			return fetchNpmLatest("@anthropic-ai/claude-code", fetchImpl);
		case "github":
			return fetchGithubLatest(source.repo, source.tagPrefix, fetchImpl);
		case "agy":
			return fetchAgyLatest(opts.platform ?? process.platform, opts.arch ?? process.arch, fetchImpl);
	}
}

async function runPlanCommand(
	program: string,
	args: readonly string[],
	timeoutMs: number,
	extraEnv?: Readonly<Record<string, string>>,
	onLine?: (line: string) => void,
): Promise<CliCommandResult> {
	const env: Record<string, string | undefined> = { ...process.env, ...(extraEnv ?? {}) };
	const plan = planSpawn([program, ...args], env.PATH ?? "");
	let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
	try {
		proc = Bun.spawn({
			cmd: plan.argv,
			windowsVerbatimArguments: plan.verbatim,
			windowsHide: true,
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			env,
		});
	} catch (error) {
		return { ok: false, output: error instanceof Error ? error.message : String(error) };
	}
	let timedOut = false;
	let stoppedReason: string | null = null;
	let tailOutput = "";
	const readers: Array<{ cancel(): Promise<unknown> }> = [];
	const appendOutput = (line: string): void => {
		tailOutput = tailOutput ? `${tailOutput}\n${line}` : line;
		if (tailOutput.length > MAX_UPDATER_OUTPUT_BYTES) {
			tailOutput = tailOutput.slice(-MAX_UPDATER_OUTPUT_BYTES);
		}
	};
	const emitLine = (raw: string): void => {
		const clean = plainUpdaterLine(raw);
		if (!clean) return;
		appendOutput(clean);
		onLine?.(clean);
	};
	const killProc = (): void => {
		try {
			proc.kill();
		} catch {
			// process already exited
		}
	};
	const cancelReaders = (): void => {
		for (const reader of readers) {
			void reader.cancel().catch(() => {});
		}
	};
	const pump = async (stream: ReadableStream<Uint8Array> | null): Promise<void> => {
		if (!stream) return;
		const reader = stream.getReader();
		readers.push(reader);
		const decoder = new TextDecoder();
		let pending = "";
		let carry = "";
		let lastCrEmitted = "";
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				const chunk = decoder.decode(value, { stream: true });
				if (!chunk) continue;
				carry = `${carry}${chunk}`.slice(-PROMPT_CARRY_CHARS);
				if (stoppedReason === null && UNANSWERABLE_UPDATER_PROMPT_RE.test(carry)) {
					stoppedReason =
						"Updater prompted for interactive confirmation; run the update command in a terminal instead.";
					killProc();
					cancelReaders();
					return;
				}
				pending += chunk;
				let nl = pending.indexOf("\n");
				while (nl !== -1) {
					emitLine(pending.slice(0, nl));
					pending = pending.slice(nl + 1);
					lastCrEmitted = "";
					nl = pending.indexOf("\n");
				}
				if (pending.includes("\r")) {
					const frame = plainUpdaterLine(pending);
					if (frame && frame !== lastCrEmitted) {
						lastCrEmitted = frame;
						onLine?.(frame);
					}
				}
			}
			pending += decoder.decode();
			if (pending.trim()) emitLine(pending);
		} catch {
			// reader cancelled on exit grace / abort
		}
	};
	const timer = setTimeout(() => {
		timedOut = true;
		killProc();
		cancelReaders();
	}, timeoutMs);
	timer.unref?.();
	let afterExitTimer: ReturnType<typeof setTimeout> | undefined;
	try {
		const stdoutDone = pump(proc.stdout);
		const stderrDone = pump(proc.stderr);
		const exitCode = await proc.exited.catch(() => -1);
		afterExitTimer = setTimeout(() => {
			cancelReaders();
		}, AFTER_EXIT_PIPE_GRACE_MS);
		afterExitTimer.unref?.();
		await Promise.all([stdoutDone, stderrDone]);
		if (stoppedReason !== null) {
			return { ok: false, output: tailOutput ? `${tailOutput}\n${stoppedReason}` : stoppedReason };
		}
		if (timedOut) {
			return { ok: false, output: tailOutput || `Timed out after ${Math.round(timeoutMs / 1000)}s` };
		}
		return { ok: exitCode === 0, output: tailOutput.trim() };
	} finally {
		clearTimeout(timer);
		if (afterExitTimer !== undefined) clearTimeout(afterExitTimer);
	}
}

async function defaultReprobeVersion(foundPath: string, versionArgs: readonly string[]): Promise<string | null> {
	const res = await runPlanCommand(foundPath, versionArgs, VERSION_REPROBE_TIMEOUT_MS);
	if (!res.ok && !res.output) return null;
	return parseCliVersion(res.output) ?? null;
}

function defaultRealpath(filePath: string): string {
	try {
		return realpathSync(filePath);
	} catch {
		return filePath;
	}
}

function releaseCacheKey(source: LocalAgentReleaseSource): string {
	switch (source.kind) {
		case "npm":
			return `npm:${source.package}`;
		case "claude":
			return "claude";
		case "github":
			return `github:${source.repo}`;
		case "agy":
			return "agy";
	}
}

export interface UpdateLock {
	run<T>(work: () => Promise<T>): Promise<T>;
	held(): boolean;
}

export function createUpdateLock(): UpdateLock {
	let tail: Promise<unknown> = Promise.resolve();
	let holders = 0;
	return {
		run(work) {
			holders += 1;
			const result = tail.then(work);
			tail = result.catch(() => {});
			return result.finally(() => {
				holders -= 1;
			});
		},
		held: () => holders > 0,
	};
}

export interface LocalAgentUpdateManagerOptions {
	listTargets(): Promise<CliTargetInfo[]>;
	engines?: readonly LocalAgentEngine[];
	fetchLatest?: (source: LocalAgentReleaseSource) => Promise<string | null>;
	facts?: InstallFacts;
	realpath?: (filePath: string) => string;
	run?: (
		program: string,
		args: readonly string[],
		timeoutMs: number,
		env?: Readonly<Record<string, string>>,
		onLine?: (line: string) => void,
	) => Promise<CliCommandResult>;
	reprobeVersion?: (foundPath: string, versionArgs: readonly string[]) => Promise<string | null>;
	busyReason?: (engineId: string) => string | null;
	acquireGate?: (engineId: string) => Promise<() => void>;
	retireShared?: (engineId: string) => void;
	onUpdated?: () => void;
	lock?: UpdateLock;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
}

interface UpdateJob {
	target: CliTargetInfo;
	engine: LocalAgentEngine;
	plan: Exclude<CliUpdatePlan, { kind: "manual" }>;
	state: "waiting" | "updating" | "updated" | "failed";
	phase?: CliUpdatePhase;
	startedAt?: number;
	lastLine?: string;
	outputTail: string[];
	latest: string;
	waitingFor?: string;
	version?: string;
	reason?: string;
	endedAt?: number;
	done: Promise<void>;
}

function recordJobLine(job: UpdateJob, raw: string): void {
	const clean = plainUpdaterLine(raw);
	if (!clean) return;
	job.lastLine = clean;
	if (job.outputTail.at(-1) !== clean) {
		job.outputTail.push(clean);
		if (job.outputTail.length > MAX_UPDATER_TAIL_LINES) {
			job.outputTail.splice(0, job.outputTail.length - MAX_UPDATER_TAIL_LINES);
		}
	}
}

export class LocalAgentUpdateManager {
	readonly #listTargets: () => Promise<CliTargetInfo[]>;
	readonly #engines: Map<string, LocalAgentEngine>;
	readonly #fetchLatest: (source: LocalAgentReleaseSource) => Promise<string | null>;
	readonly #facts: InstallFacts;
	readonly #realpath: (filePath: string) => string;
	readonly #run: (
		program: string,
		args: readonly string[],
		timeoutMs: number,
		env?: Readonly<Record<string, string>>,
		onLine?: (line: string) => void,
	) => Promise<CliCommandResult>;
	readonly #reprobeVersion: (foundPath: string, versionArgs: readonly string[]) => Promise<string | null>;
	readonly #busyReason: (engineId: string) => string | null;
	readonly #acquireGate: (engineId: string) => Promise<() => void>;
	readonly #retireShared: (engineId: string) => void;
	readonly #onUpdated: () => void;
	readonly #lock: UpdateLock;
	readonly #sleep: (ms: number) => Promise<void>;
	readonly #now: () => number;

	readonly #answers = new Map<string, { at: number; version: string | null; failed: boolean }>();
	readonly #asking = new Map<string, Promise<void>>();
	readonly #jobs = new Map<string, UpdateJob>();
	readonly #installed = new Map<string, string>();
	readonly #unreached = new Map<string, string>();

	constructor(options: LocalAgentUpdateManagerOptions) {
		this.#listTargets = options.listTargets;
		this.#engines = new Map((options.engines ?? BUILTIN_LOCAL_AGENTS).map(e => [e.id, e]));
		this.#fetchLatest = options.fetchLatest ?? (source => fetchLatestRelease(source));
		this.#facts = options.facts ?? defaultHostFacts();
		this.#realpath = options.realpath ?? defaultRealpath;
		this.#run = options.run ?? runPlanCommand;
		this.#reprobeVersion = options.reprobeVersion ?? defaultReprobeVersion;
		this.#busyReason = options.busyReason ?? busyLocalAgentReason;
		this.#acquireGate = options.acquireGate ?? acquireLocalAgentUpdateGate;
		this.#retireShared = options.retireShared ?? (engineId => defaultAcpSharedServerPool.retire({ engineId }));
		this.#onUpdated = options.onUpdated ?? (() => {});
		this.#lock = options.lock ?? createUpdateLock();
		this.#sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms).unref?.()));
		this.#now = options.now ?? Date.now;
	}

	#ask(source: LocalAgentReleaseSource, fresh: boolean): Promise<void> {
		const cacheKey = releaseCacheKey(source);
		const answer = this.#answers.get(cacheKey);
		const age = answer ? this.#now() - answer.at : Number.POSITIVE_INFINITY;
		const due =
			age < 0 ||
			age >= CLI_UPDATE_CHECK_EVERY_MS ||
			(fresh && age >= CLI_UPDATE_OPEN_FLOOR_MS) ||
			(answer?.failed === true && age >= CLI_UPDATE_RETRY_MS);
		if (!due) return Promise.resolve();
		const pending = this.#asking.get(cacheKey);
		if (pending) return pending;
		const run = this.#fetchLatest(source)
			.catch(() => null)
			.then(version => {
				this.#answers.set(cacheKey, {
					at: this.#now(),
					version: version ?? answer?.version ?? null,
					failed: version === null,
				});
			})
			.finally(() => {
				this.#asking.delete(cacheKey);
			});
		this.#asking.set(cacheKey, run);
		return run;
	}

	#liveJob(key: string): UpdateJob | undefined {
		const job = this.#jobs.get(key);
		if (job?.endedAt !== undefined && this.#now() - job.endedAt >= CLI_UPDATE_SHOW_DONE_MS) {
			this.#jobs.delete(key);
			return undefined;
		}
		return job;
	}

	#buildRow(
		target: CliTargetInfo,
		engine: LocalAgentEngine,
		plan: CliUpdatePlan,
		latest: string,
	): CliUpdateRow | null {
		const key = target.engineId;
		let job = this.#liveJob(key);
		if (job?.state === "failed" && !isNewerVersion(job.latest, target.version)) {
			this.#jobs.delete(key);
			job = undefined;
		}
		const after = this.#installed.get(key);
		const current = after && isNewerVersion(after, target.version) ? after : target.version;
		if (!job && (!isNewerVersion(latest, current) || this.#unreached.get(key) === latest)) {
			return null;
		}
		const command =
			job?.state === "failed" && plan.kind === "self" && plan.fallbackCommand ? plan.fallbackCommand : plan.command;
		return {
			key,
			engineId: target.engineId,
			name: target.name || engine.name,
			current,
			latest: job?.latest ?? latest,
			state: job?.state ?? "available",
			command,
			installKind: plan.kind,
			...(plan.kind === "manual" ? { manual: true as const } : {}),
			...(job?.phase ? { phase: job.phase } : {}),
			...(job?.startedAt !== undefined ? { startedAt: job.startedAt } : {}),
			...(job?.lastLine ? { lastLine: job.lastLine } : {}),
			...(job?.outputTail.length ? { outputTail: [...job.outputTail] } : {}),
			...(job?.waitingFor ? { waitingFor: job.waitingFor } : {}),
			...(job?.version ? { version: job.version } : {}),
			...(job?.reason ? { reason: job.reason } : {}),
		};
	}

	async #resolveGroups(fresh: boolean): Promise<
		Array<{
			target: CliTargetInfo;
			engine: LocalAgentEngine;
			source: LocalAgentReleaseSource;
			plan: CliUpdatePlan;
		}>
	> {
		const targets = await this.#listTargets();
		const seen = new Set<string>();
		const groups: Array<{
			target: CliTargetInfo;
			engine: LocalAgentEngine;
			source: LocalAgentReleaseSource;
			plan: CliUpdatePlan;
		}> = [];
		for (const target of targets) {
			if (seen.has(target.engineId)) continue;
			const engine = this.#engines.get(target.engineId) ?? builtinLocalAgent(target.engineId);
			if (!engine || !target.foundPath || !target.version) continue;
			const realPath = this.#realpath(target.foundPath);
			const source = resolveEffectiveReleaseSource(engine, target.version, realPath);
			if (!source) continue;
			seen.add(target.engineId);
			const plan = classifyCliInstall(engine, target.foundPath, realPath, target.version, this.#facts);
			groups.push({ target, engine, source, plan });
		}
		await Promise.all(groups.map(group => this.#ask(group.source, fresh)));
		return groups;
	}

	/** List available or active CLI updates. `fresh` bypasses the 6h cache down to the 15m floor. */
	async list(options: { fresh?: boolean } = {}): Promise<CliUpdateRow[]> {
		const groups = await this.#resolveGroups(options.fresh === true);
		const rows: CliUpdateRow[] = [];
		for (const group of groups) {
			const latest = this.#answers.get(releaseCacheKey(group.source))?.version ?? null;
			if (!latest) continue;
			const row = this.#buildRow(group.target, group.engine, group.plan, latest);
			if (row) rows.push(row);
		}
		return rows;
	}

	async #waitUntilIdleAndGate(job: UpdateJob): Promise<() => void> {
		while (true) {
			const busy = this.#busyReason(job.target.engineId);
			if (busy === null) {
				const release = await this.#acquireGate(job.target.engineId);
				const busyAfter = this.#busyReason(job.target.engineId);
				if (busyAfter === null) {
					job.waitingFor = undefined;
					return release;
				}
				release();
				job.waitingFor = busyAfter;
			} else {
				job.waitingFor = busy;
			}
			await this.#sleep(BUSY_POLL_MS);
		}
	}

	#spawnJob(
		target: CliTargetInfo,
		engine: LocalAgentEngine,
		plan: Exclude<CliUpdatePlan, { kind: "manual" }>,
		latest: string,
	): UpdateJob {
		const deferred = Promise.withResolvers<void>();
		const job: UpdateJob = {
			target,
			engine,
			plan,
			state: this.#busyReason(target.engineId) ? "waiting" : "updating",
			phase: this.#busyReason(target.engineId) ? "waiting_turn" : "running",
			startedAt: this.#now(),
			outputTail: [],
			latest,
			done: deferred.promise,
		};
		this.#jobs.set(target.engineId, job);

		void this.#lock
			.run(async () => {
				let releaseGate: (() => void) | null = null;
				try {
					job.state = "waiting";
					job.phase = "waiting_turn";
					releaseGate = await this.#waitUntilIdleAndGate(job);
					job.state = "updating";
					job.phase = "draining";
					job.waitingFor = undefined;
					this.#retireShared(target.engineId);
					await this.#sleep(DRAIN_WAIT_MS);
					const timeoutMs = plan.kind === "self" ? SELF_UPDATE_TIMEOUT_MS : PKG_UPDATE_TIMEOUT_MS;
					const env = plan.kind === "brew-cask" || plan.kind === "managed" ? plan.env : undefined;
					job.phase = "running";
					logger.info("local-agent CLI update starting", {
						engineId: target.engineId,
						kind: plan.kind,
						latest,
					});
					const res = await this.#run(plan.program, plan.args, timeoutMs, env, line => recordJobLine(job, line));
					const versionArgs = engine.versionArgs ?? ["--version"];
					if (!res.ok) {
						if (job.outputTail.length === 0 && res.output) {
							for (const raw of res.output.split(/\r?\n/)) {
								recordJobLine(job, raw);
							}
						}
						if (UPDATER_ALREADY_RUNNING_RE.test(res.output)) {
							job.phase = "verifying";
							const probed = await this.#reprobeVersion(target.foundPath, versionArgs);
							if (probed && isNewerVersion(probed, target.version)) {
								this.#installed.set(target.engineId, probed);
								job.state = "updated";
								job.phase = undefined;
								job.version = probed;
								job.endedAt = this.#now();
								this.#onUpdated();
								return;
							}
							job.state = "failed";
							job.phase = undefined;
							job.reason = "another update is already in progress; wait a moment and check again";
							job.endedAt = this.#now();
							return;
						}
						job.state = "failed";
						job.phase = undefined;
						job.reason = plainUpdaterLine(tailLine(res.output)) || "update command exited with an error";
						job.endedAt = this.#now();
						return;
					}
					job.phase = "verifying";
					const probed = await this.#reprobeVersion(target.foundPath, versionArgs);
					if (probed && isNewerVersion(probed, target.version)) {
						this.#installed.set(target.engineId, probed);
						job.state = "updated";
						job.phase = undefined;
						job.version = probed;
						job.endedAt = this.#now();
						this.#onUpdated();
						return;
					}
					if (probed === target.version) {
						this.#unreached.set(target.engineId, latest);
						job.state = "failed";
						job.phase = undefined;
						job.reason = `still at ${probed}; package channel may not carry ${latest} yet`;
						job.endedAt = this.#now();
						return;
					}
					this.#installed.set(target.engineId, latest);
					job.state = "updated";
					job.phase = undefined;
					job.version = probed ?? latest;
					job.endedAt = this.#now();
					this.#onUpdated();
				} catch (error) {
					job.state = "failed";
					job.phase = undefined;
					job.reason = error instanceof Error ? error.message : String(error);
					job.endedAt = this.#now();
				} finally {
					releaseGate?.();
				}
			})
			.finally(() => {
				deferred.resolve();
			});
		return job;
	}

	/** Start updating one CLI by engine id/key. Returns the row, `"manual"`, or `null` if unavailable. */
	async start(key: string): Promise<CliUpdateRow | "manual" | null> {
		const groups = await this.#resolveGroups(false);
		const group = groups.find(g => g.target.engineId === key);
		if (!group) return null;
		const existing = this.#liveJob(key);
		if (existing && (existing.state === "waiting" || existing.state === "updating")) {
			const latest = existing.latest;
			return this.#buildRow(group.target, group.engine, group.plan, latest);
		}
		if (group.plan.kind === "manual") return "manual";
		const latest = this.#answers.get(releaseCacheKey(group.source))?.version ?? null;
		if (!latest || !isNewerVersion(latest, group.target.version)) return null;
		this.#spawnJob(group.target, group.engine, group.plan, latest);
		return this.#buildRow(group.target, group.engine, group.plan, latest);
	}

	/** Queue updates for every eligible non-manual outdated CLI. */
	async startAll(): Promise<CliUpdateRow[]> {
		const groups = await this.#resolveGroups(false);
		const started: CliUpdateRow[] = [];
		for (const group of groups) {
			if (group.plan.kind === "manual") continue;
			const key = group.target.engineId;
			const existing = this.#liveJob(key);
			if (existing && (existing.state === "waiting" || existing.state === "updating")) {
				const row = this.#buildRow(group.target, group.engine, group.plan, existing.latest);
				if (row) started.push(row);
				continue;
			}
			const latest = this.#answers.get(releaseCacheKey(group.source))?.version ?? null;
			if (!latest || !isNewerVersion(latest, group.target.version)) continue;
			this.#spawnJob(group.target, group.engine, group.plan, latest);
			const row = this.#buildRow(group.target, group.engine, group.plan, latest);
			if (row) started.push(row);
		}
		return started;
	}

	/** Wait for every active or queued update job to finish. */
	async settled(): Promise<void> {
		while (true) {
			const active = [...this.#jobs.values()].filter(job => job.state === "waiting" || job.state === "updating");
			if (active.length === 0) return;
			await Promise.all(active.map(job => job.done));
		}
	}
}
