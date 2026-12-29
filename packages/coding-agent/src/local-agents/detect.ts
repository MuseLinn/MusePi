/**
 * Local-agent detection: find the executable, read its version, probe its
 * sign-in state. Daemon-side only (the CLIs live on this machine).
 *
 * Three search paths, in order (dsbot `discover.js` parity):
 * 1. the inherited PATH,
 * 2. the login shell's PATH (a GUI-launched daemon inherits a stripped PATH;
 *    the login shell rebuilds the user's real one),
 * 3. well-known per-user install directories.
 *
 * Version probes reuse the connector CLI runner (`connectors/cli.ts`
 * `runCliCommand`): argv tokenization, Windows `.cmd`/`.bat` shimming,
 * timeout-kill and PATH handling are already solved there — this module
 * never spawns bare. The 5 s probe budget and the output cap are enforced
 * on top (the runner bounds time only; output is truncated here, and a
 * truncated-to-empty tail never invents a version).
 *
 * Sign-in state is three-state: the credential file existing reads
 * signed-in, its known location missing reads signed-out, and no known
 * location (or an unresolvable home) reads unknown. Entries that declare
 * `loginArgs` add a command-probe fallback (dsbot `signedIn.args` caliber)
 * when the file probe misses — some CLIs keep the token outside any file
 * (claude on Windows uses the OS credential manager, so the file probe
 * alone reports a signed-in user as signed out). Only an explicit verdict
 * from the status command counts; an inconclusive, failed, or timed-out
 * probe reads unknown for those entries (a missing file in one store
 * proves nothing once a status command exists to ask), while entries
 * without `loginArgs` keep the file-only caliber above.
 */

import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { planSpawn } from "../connectors/cli";
import { engineSupportsQuota } from "./quota";
import type { LocalAgentEngine } from "./registry";
import { managedLocalAgentsBinDirs, managedLocalAgentsPrefix } from "./updates";

/** ACP session fallback budget when the CLI listing command already failed:
 *  bounded on its own so a hung handshake cannot stall the engine row. */
const PROBE_FALLBACK_TIMEOUT_MS = 20_000;

/** Version-probe budget (dsbot discover discipline: 5 s, then kill). */
export const VERSION_PROBE_TIMEOUT_MS = 5_000;
/** Output cap in characters for ordinary version probes. */
export const VERSION_OUTPUT_MAX_CHARS = 8_192;
/** Model listings are long (`opencode models` on this machine is ~12 KB, 336
 *  lines, and grows with providers) — the version cap truncated the tail. */
export const MODEL_PROBE_OUTPUT_MAX_CHARS = 262_144;
/** Model-listing budget in ms (DS allows a 10 s listing; OpenCode cold start
 *  plus DB read stays inside it). Each engine is bounded independently. */
export const MODEL_PROBE_TIMEOUT_MS = 10_000;
/** Login-probe budget: status commands are network-backed on some CLIs
 *  (dsbot allows 6 s for the same reason); 5 s matches the version probe. */
export const LOGIN_PROBE_TIMEOUT_MS = 5_000;

/** One captured probe run: argv in, stdout/stderr (already truncated) and
 *  the exit-code verdict out. `ok` is exit code 0. */
export type ProbeRunResult = { stdout: string; stderr: string; ok: boolean };
export type ProbeRunner = (
	argv: readonly string[],
	opts?: { env?: Record<string, string>; timeoutMs?: number; maxOutputChars?: number },
) => Promise<ProbeRunResult>;

export type SignInState = boolean | null;

export interface LocalAgentDetection {
	id: string;
	name: string;
	kind: string;
	/** Resolved executable path (absolute), when found. */
	command?: string;
	/** True when the executable was found on this machine. The picker rows
	 *  render undetected engines as greyed placeholders, so this is spelled
	 *  out rather than left to infer from `command`. */
	detected: boolean;
	/** Sign-in probe result, spelled for the picker: the merged file +
	 *  login-command verdict (`detectLoginState`). */
	signedIn: SignInState;
	/** Login-state spell-out for picker rows (same merged verdict as
	 *  `signedIn`). */
	loginState: SignInState;
	/** Copyable sign-in command for this row, generated from the registry
	 *  entry's `signIn` against the resolved executable path (quoted when
	 *  the path needs it). Absent when the entry declares no safe one-line
	 *  form — the copy affordance is then not rendered (fail-closed). */
	signIn?: string;
	/** Guided login flow kind (`login.ts` LOGIN_FLOWS) when this platform
	 *  can run one; absent = manual copy-command path only. */
	loginFlow?: string;
	/** Guided logout is available for this engine (flow declares argv). */
	logoutGuided?: boolean;
	/** Account subtitle ("email · Plan") from the CLI's own status output
	 *  or credential file, when signed in; absent otherwise. */
	accountLabel?: string;
	/** Named-account profile this row detects (`local:<engine>@<profile>`),
	 *  when the row comes from the profile registry (W338). */
	profileId?: string;
	profileName?: string;
	version?: string;
	/** Version probe failed or timed out (executable found, `--version` unusable). */
	versionUnknown?: boolean;
	/** Concrete models this CLI serves, enumerated at detect time: codex
	 *  reads its local `config.toml` + `model_catalog_json` routing catalog;
	 *  acp kinds run their `models` listing command when the registry
	 *  declares one. `id` is the wire value passed to the driver; `label`
	 *  is the picker display (catalog display names, else the id). Absent =
	 *  nothing enumerable — the picker falls back to a CLI-default row. */
	models?: Array<{ id: string; label: string }>;
	/** Default model configured or advertised by this CLI, when detectable. */
	defaultModel?: { id: string; label?: string };
	/** Where `models` came from ("config" | "command" | "session"), for the fallback
	 *  row's source label. Absent with `models`. */
	modelsSource?: "config" | "command" | "session";
	/** The engine declares a model-listing source whose empty cached result
	 *  the picker may re-probe on open (detected rows only). */
	modelsCapable?: boolean;
	/** Driving attribution from the registry entry (acp/native/none). */
	driver?: string;
	/** Monogram badge from the registry entry, for picker/pane rows. */
	badge?: { glyph: string; ink: string };
	/** True when this engine ships an official read-only quota probe. */
	supportsQuota?: boolean;
	/** Origin of the detected binary: system PATH/common dirs or MusePi's isolated prefix. */
	installOrigin?: "system" | "managed";
	/** Install options surfaced for undetected built-in engines. */
	installSpec?: { canManagedInstall: boolean; command?: string; unixCommand?: string; docsUrl?: string };
}

export interface DetectDeps {
	/** Inherited PATH string (defaults to process.env.PATH). */
	pathEnv?: string;
	/** Login-shell PATH, when resolvable on this platform. */
	loginShellPath?: () => string | undefined;
	homeDir?: string;
	/** Executable existence+readability probe (tests inject a virtual FS). */
	fileExists?: (candidate: string) => boolean;
	/** Run the version probe; argv in, captured output out. */
	runVersion?: ProbeRunner;
	/** Run the login-state probe; falls back to `runVersion`, then the
	 *  default connector runner. */
	runLoginProbe?: ProbeRunner;
	/** Run an OS credential-store probe (`cmdkey`, `security`); falls back to
	 *  `runVersion` then the default runner. */
	runSystemProbe?: ProbeRunner;
	/** Login-probe timeout in ms (defaults to {@link LOGIN_PROBE_TIMEOUT_MS}). */
	loginProbeTimeoutMs?: number;
	/** Model-listing probe budget in ms (defaults to {@link MODEL_PROBE_TIMEOUT_MS}). */
	modelProbeTimeoutMs?: number;
	/** Test seam: ACP session catalog probe used when a CLI's model command fails. */
	acpCatalogProbe?: (
		spec: { id: string; command: string; args?: readonly string[]; env?: Record<string, string>; model?: string },
		options: { timeoutMs: number },
	) => Promise<{
		models: Array<{ id: string; label: string }>;
		efforts: string[];
		defaultModel?: { id: string; label?: string };
	} | null>;
	/** Extra environment merged over the inherited env for spaws in this
	 *  detection (profile isolation, W338). Absent = inherited env only. */
	env?: Record<string, string>;
	platform?: NodeJS.Platform;
	/** OpenCode credential-table reader override (tests). Returns the row
	 *  count, `"no-table"` for 1.x databases, or undefined when unreadable. */
	readOpenCodeCredentials?: (file: string) => number | "no-table" | undefined;
	/** File text reader override for credential JSON probes (tests). */
	readFileText?: (file: string) => string | undefined;
	/** Managed local-agents bin dirs override (tests). Appended LAST so system always wins. */
	managedBinDirs?: readonly string[];
	/** Managed local-agents prefix override (tests) for `installOrigin` classification. */
	managedPrefix?: string;
}

/** Split a PATH value into directories, dropping empties and duplicates. */
export function splitPathDirs(value: string | undefined, delimiter: string = path.delimiter): string[] {
	if (!value) return [];
	const seen = new Set<string>();
	const dirs: string[] = [];
	for (const dir of value.split(delimiter)) {
		if (!dir || seen.has(dir)) continue;
		seen.add(dir);
		dirs.push(dir);
	}
	return dirs;
}

/** Per-user install directories a GUI-launched daemon's PATH often misses. */
export function commonInstallDirs(homeDir: string, platform: NodeJS.Platform): string[] {
	const dirs = [
		path.join(homeDir, ".local", "bin"),
		path.join(homeDir, ".cargo", "bin"),
		path.join(homeDir, ".bun", "bin"),
	];
	if (platform === "darwin") {
		dirs.push("/opt/homebrew/bin", "/usr/local/bin", path.join(homeDir, ".volta", "bin"));
	} else if (platform === "win32") {
		const localAppData = process.env.LOCALAPPDATA ?? path.join(homeDir, "AppData", "Local");
		dirs.push(
			path.join(localAppData, "Programs"),
			path.join(localAppData, "Microsoft", "WindowsApps"),
			path.join(homeDir, "scoop", "shims"),
		);
	} else {
		dirs.push(path.join(homeDir, ".volta", "bin"), "/usr/local/bin");
	}
	return dirs;
}

function defaultFileExists(candidate: string): boolean {
	try {
		return fs.statSync(candidate).isFile();
	} catch {
		return false;
	}
}

/**
 * Resolve `command` to an absolute executable path across the three search
 * paths, or undefined. A command already carrying a separator is treated as
 * a direct path and only accepted when that file exists.
 */
export function findExecutable(command: string, deps: DetectDeps = {}): string | undefined {
	const fileExists = deps.fileExists ?? defaultFileExists;
	const platform = deps.platform ?? process.platform;
	if (/[/\\]/.test(command)) {
		const direct = path.isAbsolute(command) ? command : path.resolve(command);
		return fileExists(direct) ? direct : undefined;
	}
	// PATH splitting follows the TARGET platform, same as the candidate joins
	// below: a win32 PATH entry carries a drive-letter ":" ("C:\tools"), so
	// splitting it with a POSIX host's ":" delimiter shreds it into
	// ["C", "\\tools"] and no candidate ever matches. Production never
	// overrides `platform` (it defaults to the host), so this only changes
	// cross-platform probes, never a real host's own PATH handling.
	const delimiter = platform === "win32" ? path.win32.delimiter : path.posix.delimiter;
	const dirs: string[] = [
		...splitPathDirs(deps.pathEnv ?? process.env.PATH, delimiter),
		...(deps.loginShellPath?.() ? splitPathDirs(deps.loginShellPath(), delimiter) : []),
	];
	const home = deps.homeDir ?? os.homedir();
	dirs.push(...commonInstallDirs(home, platform));
	// Managed prefix always goes LAST so a system install takes precedence.
	dirs.push(...(deps.managedBinDirs ?? managedLocalAgentsBinDirs(undefined, platform)));
	const seen = new Set<string>();
	for (const dir of dirs) {
		if (seen.has(dir)) continue;
		seen.add(dir);
		// Candidate joins follow the TARGET platform: a win32 probe on a POSIX
		// host must still produce backslash candidates (the credential FS and
		// real Windows PATH entries are win32-shaped) — host path.join would
		// splice "/" separators into "C:\tools/claude.cmd" and never match.
		const joiner = platform === "win32" ? path.win32.join : path.join;
		// Windows shims (.cmd/.bat) win over a sibling .exe: npm/bun global
		// installs write the shim users actually invoke in PowerShell/cmd, and
		// a stale native binary left beside it can be an older, incompatible
		// CLI (observed: opencode.exe 1.19.5 shadowing opencode.cmd 2.4.6,
		// whose `models` command failed while the shim enumerated 300+ models).
		const candidates =
			platform === "win32"
				? [
						joiner(dir, `${command}.cmd`),
						joiner(dir, `${command}.bat`),
						joiner(dir, `${command}.exe`),
						joiner(dir, command),
					]
				: [joiner(dir, command)];
		for (const candidate of candidates) {
			if (fileExists(candidate)) return candidate;
		}
	}
	return undefined;
}

/** Version strings the CLIs print: semver-ish, optionally `v`-prefixed. */
export function parseCliVersion(text: string): string | undefined {
	const match = /\bv?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/.exec(text);
	return match?.[1];
}

export function truncateProbeOutput(text: string, maxChars: number = VERSION_OUTPUT_MAX_CHARS): string {
	return text.length > maxChars ? text.slice(0, maxChars) : text;
}

/** Default version runner: the connector spawn discipline via planSpawn. */
export async function defaultRunVersion(
	argv: readonly string[],
	opts?: { env?: Record<string, string>; timeoutMs?: number; maxOutputChars?: number },
): Promise<{ stdout: string; stderr: string; ok: boolean }> {
	const env = { ...process.env, ...(opts?.env ?? {}) } as Record<string, string | undefined>;
	const searchPath = env.PATH ?? "";
	const plan = planSpawn([...argv], searchPath);
	let timedOut = false;
	let proc: ReturnType<typeof Bun.spawn> | undefined;
	const timer = setTimeout(() => {
		timedOut = true;
		proc?.kill();
	}, opts?.timeoutMs ?? VERSION_PROBE_TIMEOUT_MS);
	try {
		proc = Bun.spawn({
			cmd: plan.argv,
			windowsVerbatimArguments: plan.verbatim,
			windowsHide: true,
			stdout: "pipe",
			stderr: "pipe",
			env: env as Record<string, string>,
		});
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout as ReadableStream).text(),
			new Response(proc.stderr as ReadableStream).text(),
			proc.exited,
		]);
		if (timedOut) return { stdout: "", stderr: "version probe timed out", ok: false };
		const cap = opts?.maxOutputChars ?? VERSION_OUTPUT_MAX_CHARS;
		return {
			stdout: truncateProbeOutput(stdout, cap),
			stderr: truncateProbeOutput(stderr, cap),
			ok: exitCode === 0,
		};
	} catch (error) {
		return {
			stdout: "",
			stderr: timedOut ? "version probe timed out" : error instanceof Error ? error.message : String(error),
			ok: false,
		};
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Sign-in tripwire from credential files (DS `probeFile` caliber): an existing
 * credential file proves signed-in (`true`); a known location being missing
 * proves nothing (`null`, unknown). Only a CLI's own status command may say
 * signed-out (`false`) — a token kept in the OS keyring or a database leaves
 * every file absent while the CLI is logged in.
 */
export function detectSignIn(
	engine: Pick<LocalAgentEngine, "credentialPaths">,
	homeDir: string | undefined,
	fileExists: (candidate: string) => boolean = defaultFileExists,
): SignInState {
	if (!homeDir || !engine.credentialPaths || engine.credentialPaths.length === 0) return null;
	// Absolute entries (profile credential files, W338) are used verbatim;
	// home-relative paths resolve under the home dir as before.
	return engine.credentialPaths.some(rel => fileExists(path.isAbsolute(rel) ? rel : path.join(homeDir, rel)))
		? true
		: null;
}

/** Signed-in verdict from a login-probe run, or null when the output does
 *  not explicitly say either way (dsbot `classifySignIn` caliber, which is
 *  also the only place a probe may say false — a missing credential in one
 *  store proves nothing). JSON first (`claude auth status` →
 *  `{"loggedIn": true}`), then the signed-out phrasings, then signed-in.
 *  The exit code alone never decides: status commands disagree on whether
 *  "logged out" is an error exit, so only the words count. */
export function classifyLoginProbe(stdout: string, stderr: string): boolean | null {
	const fromJson = parseJsonSignIn(stdout);
	if (fromJson !== null) return fromJson;
	const text = `${stdout ?? ""}\n${stderr ?? ""}`;
	if (
		/not (?:logged|signed) in|not authenticated|unauthenticated|partially authenticated|no (?:active )?(?:account|credentials|token)|please (?:log ?in|sign ?in|authenticate)/i.test(
			text,
		)
	) {
		return false;
	}
	if (/(?:logged|signed) in/i.test(text) || /^authenticated(?:\s|$|[:.,])/im.test(text)) return true;
	return null;
}

function parseJsonSignIn(stdout: string): boolean | null {
	const trimmed = String(stdout ?? "").trim();
	if (trimmed === "") return null;
	const candidate = trimmed.startsWith("{") ? trimmed : trimmed.match(/\{[\s\S]*\}$/)?.[0];
	if (!candidate) return null;
	try {
		const parsed = JSON.parse(candidate) as Record<string, unknown> | null;
		if (parsed === null || typeof parsed !== "object") return null;
		for (const key of ["loggedIn", "logged_in", "authenticated", "signedIn", "signed_in"]) {
			if (typeof parsed[key] === "boolean") return parsed[key] as boolean;
		}
	} catch {
		return null;
	}
	return null;
}

/** Race a probe run against its timeout; null on timeout or throw. The
 *  losing run keeps its own kill timer in the default runner, so a timed-out
 *  probe never leaves a stray process behind beyond the runner's budget. */
async function runProbeWithTimeout(
	run: () => Promise<ProbeRunResult>,
	timeoutMs: number,
): Promise<ProbeRunResult | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<null>(resolve => {
		timer = setTimeout(() => resolve(null), timeoutMs);
	});
	try {
		return await Promise.race([run(), timeout]);
	} catch {
		return null;
	} finally {
		if (timer) clearTimeout(timer);
	}
}

/** Login-status spawns are capped tighter than detection concurrency:
 *  each one launches the vendor CLI, and a cold picker open must not
 *  fire every engine's status command at once. */
const LOGIN_PROBE_CONCURRENCY = 2;
let loginProbeActive = 0;
const loginProbeWaiters: Array<() => void> = [];

async function runLoginProbeLimited<T>(fn: () => Promise<T>): Promise<T> {
	if (loginProbeActive >= LOGIN_PROBE_CONCURRENCY) {
		await new Promise<void>(resolve => loginProbeWaiters.push(resolve));
	} else {
		loginProbeActive++;
	}
	try {
		return await fn();
	} finally {
		const next = loginProbeWaiters.shift();
		if (next) next();
		else loginProbeActive--;
	}
}

// ── Sign-in probe helpers (DS discover.js parity) ───────────────────────
function envValue(env: Record<string, string | undefined>, name: string, platform: NodeJS.Platform): string {
	if (platform === "win32") {
		const upper = name.toUpperCase();
		for (const key of Object.keys(env)) if (key.toUpperCase() === upper) return String(env[key] ?? "");
		return "";
	}
	return String(env[name] ?? "");
}

const isAbsoluteFor = (value: string, platform: NodeJS.Platform): boolean =>
	platform === "win32" ? path.win32.isAbsolute(value) : path.posix.isAbsolute(value);

const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function readJsonText(text: string | undefined): unknown | undefined {
	if (text === undefined) return undefined;
	try {
		return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
	} catch {
		return undefined;
	}
}

function defaultReadFileText(file: string): string | undefined {
	try {
		return fs.readFileSync(file, "utf8");
	} catch {
		return undefined;
	}
}

/** `{ provider: { type, access, refresh } }`: only an entry holding a real
 *  string credential counts (DS `isCredentialMap` caliber — logout can leave
 *  provider keys behind, and `type` is metadata, not a secret). */
function isCredentialMap(data: unknown): boolean {
	if (data === null || typeof data !== "object" || Array.isArray(data)) return false;
	return Object.values(data).some(
		entry =>
			entry !== null &&
			typeof entry === "object" &&
			!Array.isArray(entry) &&
			Object.entries(entry).some(([key, value]) => key !== "type" && isNonEmptyString(value)),
	);
}

// ── OpenCode auth (DS probeOpenCodeAuth) ────────────────────────────────
//
// OpenCode 2.x keeps its login in `<data dir>/opencode.db`, table
// `credential`; `auth.json` is a v1 leftover 2.x neither writes nor deletes.
// A 2.x install answers from its database, and the leftover file is not
// consulted at all — a migrated user who signed out in 2.x would otherwise
// look signed in forever. Only 1.x databases (or none) fall back to the file.

const OPENCODE_DB_FILE_RE = /^opencode(?:-.+)?\.db$/u;

function openCodeDataDir(
	home: string,
	platform: NodeJS.Platform,
	env: Record<string, string | undefined>,
	isolated: boolean,
): string | null | undefined {
	const override = envValue(env, "XDG_DATA_HOME", platform).trim();
	if (override !== "" && !isAbsoluteFor(override, platform)) return null;
	if (override !== "") return path.join(override, "opencode");
	return isolated ? undefined : path.join(home, ".local", "share", "opencode");
}

function openCodeDatabaseFiles(
	home: string,
	platform: NodeJS.Platform,
	env: Record<string, string | undefined>,
	isolated: boolean,
): string[] | null {
	const override = envValue(env, "OPENCODE_DB", platform).trim();
	if (override !== "") {
		if (override === ":memory:") return null;
		if (isAbsoluteFor(override, platform)) return [override];
		// A drive-relative Windows name (C:x.db) depends on the CLI's working
		// directory, which the inventory cannot know.
		if (/^[A-Za-z]:(?![\\/])/u.test(override)) return null;
		const dir = openCodeDataDir(home, platform, env, isolated);
		return dir === undefined || dir === null ? null : [path.join(dir, override)];
	}
	const dir = openCodeDataDir(home, platform, env, isolated);
	if (dir === null) return null;
	if (dir === undefined) return [];
	try {
		return fs
			.readdirSync(dir)
			.filter(name => OPENCODE_DB_FILE_RE.test(name))
			.sort()
			.map(name => path.join(dir, name));
	} catch {
		return [];
	}
}

/** Read the OpenCode `credential` table read-only without waiting for the
 *  CLI's lock: a row count (0 = signed out in 2.x), `"no-table"` for a 1.x
 *  database, or undefined when unreadable. */
function readOpenCodeCredentialsFromDisk(file: string): number | "no-table" | undefined {
	let db: Database | undefined;
	try {
		db = new Database(file, { readonly: true });
		db.exec("PRAGMA busy_timeout = 0");
		const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'credential'").get() as {
			name?: string;
		} | null;
		if (table === null || table === undefined) return "no-table";
		const row = db.prepare("SELECT COUNT(*) AS n FROM credential").get() as { n?: number | bigint } | null;
		return Number(row?.n ?? 0);
	} catch {
		return undefined;
	} finally {
		try {
			db?.close();
		} catch {
			// close failure must not mask the answer
		}
	}
}

function openCodeCredentialState(
	home: string,
	platform: NodeJS.Platform,
	env: Record<string, string | undefined>,
	isolated: boolean,
	deps: DetectDeps,
): SignInState {
	const databases = openCodeDatabaseFiles(home, platform, env, isolated);
	if (databases === null) return null;
	const readCredentials = deps.readOpenCodeCredentials ?? readOpenCodeCredentialsFromDisk;
	let sawCredentialTable = false;
	let sawLoginDatabase = false;
	let sawUnreadableDatabase = false;
	for (const file of databases) {
		const stored = readCredentials(file);
		if (stored === "no-table") {
			// A 1.x database holds sessions; its login stayed in auth.json.
			sawLoginDatabase = true;
			continue;
		}
		if (stored === undefined) {
			sawUnreadableDatabase = true;
			continue;
		}
		sawCredentialTable = true;
		if (stored > 0) return true;
	}
	// A database that knows about credentials speaks for the install, even
	// when it holds none (that is what a 2.x logout leaves behind).
	if (sawCredentialTable) return null;
	// An unreadable database might be the 2.x one; the v1 file must not answer.
	if (sawUnreadableDatabase) return null;
	// Only 1.x databases (or none at all): the login is the v1 file.
	if (databases.length > 0 && !sawLoginDatabase) return null;
	const xdg = envValue(env, "XDG_DATA_HOME", platform).trim();
	let authFile: string | undefined;
	if (xdg !== "") authFile = isAbsoluteFor(xdg, platform) ? path.join(xdg, "opencode", "auth.json") : undefined;
	else if (!isolated) authFile = path.join(home, ".local", "share", "opencode", "auth.json");
	if (authFile === undefined) return null;
	const readText = deps.readFileText ?? defaultReadFileText;
	const data = readJsonText(readText(authFile));
	return isCredentialMap(data) ? true : null;
}

// ── Antigravity auth (DS antigravity signedIn chain) ────────────────────
//
// OAuth credentials live in the OS keyring (macOS Keychain `gemini` /
// `antigravity`, Windows Credential Manager `gemini:antigravity`); when the
// keyring is unavailable or locked the CLI falls back to file-backed token
// stores under `~/.gemini/antigravity-cli` and `~/.gemini/antigravity-acp`.

const ANTIGRAVITY_KEYCHAIN = { service: "gemini", account: "antigravity" };
const ANTIGRAVITY_WIN_CRED = "gemini:antigravity";
const ANTIGRAVITY_TOKEN_FILES = [
	path.join(".gemini", "antigravity-cli", "antigravity-oauth-token"),
	path.join(".gemini", "antigravity-acp", "acp_token.json"),
];

/** Modeled on DS `cmdkeyHasTarget`: each credential is an indented block whose
 *  first line carries the target after a localized label (`Target: ...`,
 *  `目标: ...`), optionally typed (`LegacyGeneric:target=...`). */
export function cmdkeyHasTarget(stdout: string, target: string): boolean {
	const wanted = String(target ?? "")
		.trim()
		.toLowerCase();
	if (wanted === "") return false;
	let prevIndented = false;
	for (const rawLine of String(stdout ?? "").split(/\r?\n/u)) {
		const trimmed = rawLine.trim();
		if (trimmed === "") {
			prevIndented = false;
			continue;
		}
		const indented = /^[ \t]/u.test(rawLine);
		const isEntryFirstLine = indented && !prevIndented;
		prevIndented = indented;
		if (!isEntryFirstLine) continue;
		const typed = /(?:^|[\s:：\ufffd])(?:[A-Za-z]+:)?target=(.+)$/u.exec(trimmed);
		let entryTarget: string;
		if (typed !== null) {
			entryTarget = typed[1].trim().toLowerCase();
		} else {
			const sep = trimmed.search(/[:：]/u);
			if (sep === -1) continue;
			entryTarget = trimmed
				.slice(sep + 1)
				.trim()
				.toLowerCase();
		}
		if (entryTarget === wanted) return true;
	}
	return false;
}

function antigravityTokenFile(file: string, readText: (candidate: string) => string | undefined): boolean {
	const parsed = readJsonText(readText(file));
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false;
	const record = parsed as Record<string, unknown>;
	const nonEmpty = (key: string): boolean => isNonEmptyString(record[key]);
	// DS stringGroups: [[['refresh_token']], [['token', 'refresh_token']]]
	return nonEmpty("refresh_token") || (nonEmpty("token") && nonEmpty("refresh_token"));
}

async function probeWinCred(targets: readonly string[], deps: DetectDeps): Promise<SignInState> {
	if (targets.length === 0) return null;
	const env = (deps.env ?? process.env) as Record<string, string | undefined>;
	const root = envValue(env, "SystemRoot", "win32").trim();
	const primary =
		root !== "" && isAbsoluteFor(root, "win32") ? path.win32.join(root, "System32", "cmdkey.exe") : "cmdkey.exe";
	const candidates = primary === "cmdkey.exe" ? [primary] : [primary, "cmdkey.exe"];
	const run = deps.runSystemProbe ?? deps.runVersion ?? defaultRunVersion;
	for (const file of candidates) {
		let result: ProbeRunResult | null;
		try {
			result = await runProbeWithTimeout(() => run([file, "/list"], { env: deps.env, timeoutMs: 2_000 }), 2_000);
		} catch {
			result = null;
		}
		if (result === null || !result.ok) continue;
		return targets.every(target => cmdkeyHasTarget(result.stdout, target)) ? true : null;
	}
	return null;
}

async function probeMacKeychain(deps: DetectDeps): Promise<SignInState> {
	const run = deps.runSystemProbe ?? deps.runVersion ?? defaultRunVersion;
	try {
		const result = await runProbeWithTimeout(
			() =>
				run(
					[
						"/usr/bin/security",
						"find-generic-password",
						"-s",
						ANTIGRAVITY_KEYCHAIN.service,
						"-a",
						ANTIGRAVITY_KEYCHAIN.account,
					],
					{ env: deps.env, timeoutMs: 2_000 },
				),
			2_000,
		);
		return result?.ok === true ? true : null;
	} catch {
		return null;
	}
}

async function antigravityAuthState(
	home: string,
	platform: NodeJS.Platform,
	_depsEnv: Record<string, string | undefined>,
	deps: DetectDeps,
): Promise<SignInState> {
	if (platform === "darwin") {
		if ((await probeMacKeychain(deps)) === true) return true;
	} else if (platform === "win32") {
		if ((await probeWinCred([ANTIGRAVITY_WIN_CRED], deps)) === true) return true;
	}
	const readText = deps.readFileText ?? defaultReadFileText;
	for (const rel of ANTIGRAVITY_TOKEN_FILES) {
		if (antigravityTokenFile(path.join(home, rel), readText)) return true;
	}
	return null;
}

/**
 * Merged sign-in verdict for a detected executable. Entries with a dedicated
 * credential-store probe (`openCodeAuth`, `antigravityAuth`) answer from that
 * store first — the OS keyring or database may hold the login while every
 * known file is absent. Otherwise the credential-file probe decides when it
 * hits (short-circuit: no command is spawned). When it misses and the entry
 * declares `loginArgs`, the CLI's own status command is asked: an explicit
 * signed-in/signed-out verdict wins, and anything inconclusive (noise output,
 * spawn failure, timeout) reads unknown. Entries without `loginArgs` read
 * unknown on a file miss (a missing file proves nothing). Never throws.
 */
async function probeLoginCommand(
	engine: Pick<LocalAgentEngine, "credentialPaths" | "loginArgs" | "openCodeAuth" | "antigravityAuth">,
	executable: string,
	deps: DetectDeps = {},
): Promise<{ state: SignInState; output: string }> {
	const home = deps.homeDir ?? os.homedir();
	const platform = deps.platform ?? process.platform;
	const env = (deps.env ?? process.env) as Record<string, string | undefined>;
	if (engine.openCodeAuth === true) {
		return { state: openCodeCredentialState(home, platform, env, false, deps), output: "" };
	}
	if (engine.antigravityAuth === true) {
		return { state: await antigravityAuthState(home, platform, env, deps), output: "" };
	}
	const fileExists = deps.fileExists ?? defaultFileExists;
	const fileState = detectSignIn(engine, home, fileExists);
	if (fileState === true) return { state: true, output: "" };
	const loginArgs = engine.loginArgs;
	if (!loginArgs?.length) return { state: null, output: "" };
	const run = deps.runLoginProbe ?? deps.runVersion ?? defaultRunVersion;
	const timeoutMs = deps.loginProbeTimeoutMs ?? LOGIN_PROBE_TIMEOUT_MS;
	const result = await runLoginProbeLimited(() =>
		runProbeWithTimeout(() => run([executable, ...loginArgs], { env: deps.env }), timeoutMs),
	);
	if (result === null) return { state: null, output: "" };
	const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
	return { state: classifyLoginProbe(result.stdout, result.stderr) ?? null, output };
}

export async function detectLoginState(
	engine: Pick<LocalAgentEngine, "credentialPaths" | "loginArgs" | "openCodeAuth" | "antigravityAuth">,
	executable: string,
	deps: DetectDeps = {},
): Promise<SignInState> {
	return (await probeLoginCommand(engine, executable, deps)).state;
}

// ── Account identity subtitle (dsbot readFileAccountIdentity caliber) ────
// Strictly non-secret identity (email/handle + plan) from the CLI's own
// status output or credential file. Anything unparseable stays absent —
// the row simply shows no subtitle rather than a guessed one.

const SECRET_LIKE_IDENTITY_RE = /^(?:sk-|gho_|ghp_|github_pat_|xai-|eyJ|Bearer\s|AIza)/i;

function sanitizeIdentityValue(raw: unknown, maxLen = 120): string | null {
	if (typeof raw !== "string") return null;
	const value = raw.trim();
	// eslint-disable-next-line no-control-regex
	if (value === "" || value.length > maxLen || /[\u0000-\u001f\u007f]/.test(value)) return null;
	if (SECRET_LIKE_IDENTITY_RE.test(value)) return null;
	return value;
}

function formatPlan(raw: unknown): string | null {
	const clean = sanitizeIdentityValue(raw, 32);
	if (clean === null) return null;
	return /^[a-z]+$/.test(clean) ? `${clean[0].toUpperCase()}${clean.slice(1)}` : clean;
}

function decodeJwtPayload(token: unknown): Record<string, unknown> | null {
	if (typeof token !== "string") return null;
	const parts = token.split(".");
	if (parts.length < 2 || parts[1] === "") return null;
	try {
		const parsed: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function readJsonSilent(file: string): Record<string, unknown> | null {
	try {
		const raw = fs.readFileSync(file, "utf8");
		const parsed: unknown = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

/** Identity from a status command's output (dsbot `extractAccountIdentity`). */
export function extractAccountIdentity(
	engineId: string,
	text: string,
): { accountLabel: string | null; plan: string | null } {
	const clean = text.replace(/\x1b\[[0-9;]*m/g, "");
	if (engineId === "devin") {
		const email = /^\s*Email:\s+([^\s]+@[^\s]+)\s*$/im.exec(clean)?.[1];
		const plan = /^\s*Plan:\s+([A-Za-z0-9][A-Za-z0-9 ._-]{0,30})\s*$/im.exec(clean)?.[1];
		return { accountLabel: sanitizeIdentityValue(email), plan: formatPlan(plan) };
	}
	if (engineId === "claude") {
		const trimmed = clean.trim();
		if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
			try {
				const parsed = JSON.parse(trimmed) as Record<string, unknown>;
				const account = parsed.account as Record<string, unknown> | undefined;
				const label = sanitizeIdentityValue(parsed.email ?? account?.email ?? parsed.accountEmail);
				const plan = formatPlan(parsed.subscriptionType ?? parsed.plan ?? account?.plan);
				if (label !== null || plan !== null) return { accountLabel: label, plan };
			} catch {
				// fall through to the generic scan
			}
		}
	}
	const asMatch = /\b(?:logged in|signed in) as\s+([^\s·,]+)/i.exec(clean);
	const email = asMatch ?? /\b([\w.+-]+@[\w-]+(?:\.[\w-]+)+)\b/.exec(clean);
	return { accountLabel: sanitizeIdentityValue(email?.[1]), plan: null };
}

/** Identity from the CLI's local credential file (global account only —
 *  MusePi has no profile isolation surface). */
export function readFileAccountIdentity(
	engine: Pick<LocalAgentEngine, "id">,
	homeDir: string,
): { accountLabel: string | null; plan: string | null } {
	const none = { accountLabel: null, plan: null };
	if (engine.id === "codex") {
		const data = readJsonSilent(path.join(homeDir, ".codex", "auth.json"));
		const tokens = data?.tokens as Record<string, unknown> | undefined;
		const payload = decodeJwtPayload(tokens?.id_token);
		if (payload === null) return none;
		const authClaim = payload["https://api.openai.com/auth"] as Record<string, unknown> | undefined;
		return {
			accountLabel: sanitizeIdentityValue(payload.email ?? payload.preferred_username),
			plan: formatPlan(authClaim?.chatgpt_plan_type),
		};
	}
	if (engine.id === "antigravity") {
		const candidates = [
			path.join(homeDir, ".gemini", "antigravity-cli", "antigravity-oauth-token"),
			path.join(homeDir, ".gemini", "antigravity-acp", "acp_token.json"),
		];
		for (const file of candidates) {
			const data = readJsonSilent(file);
			if (data === null) continue;
			const token = data.token as Record<string, unknown> | undefined;
			const direct = sanitizeIdentityValue(data.id_token_email ?? data.email ?? token?.email);
			if (direct !== null) return { accountLabel: direct, plan: null };
			const jwtEmail = sanitizeIdentityValue(decodeJwtPayload(data.id_token ?? token?.id_token)?.email);
			if (jwtEmail !== null) return { accountLabel: jwtEmail, plan: null };
		}
		return none;
	}
	if (engine.id === "grok") {
		const data = readJsonSilent(path.join(homeDir, ".grok", "auth.json"));
		if (data !== null) {
			for (const session of Object.values(data)) {
				const record = session as Record<string, unknown> | null;
				const label = sanitizeIdentityValue(record?.email ?? record?.username);
				if (label !== null) return { accountLabel: label, plan: null };
			}
		}
	}
	return none;
}

/** The row subtitle ("email · Plan") when the CLI itself vouches for an
 *  identity; empty string when it does not. */
export function formatAccountLabel(identity: { accountLabel: string | null; plan: string | null }): string {
	return [identity.accountLabel, identity.plan].filter((part): part is string => !!part).join(" · ");
}

/**
 * Parse a CLI's plain model-listing output (`agy models`, `opencode models`):
 * one model per line, the wire id first, its display name after a tab or two
 * spaces (DS `parseModelListing` caliber). Header and progress lines have no
 * id-shaped first token and drop out; ids carry a digit or a separator, which
 * keeps words like "Fetching" from turning into fake models. ANSI color is
 * stripped so a terminal-formatted listing still reads.
 */
export function parseModelListing(stdout: string): Array<{ id: string; label: string }> {
	const entries: Array<{ id: string; label: string }> = [];
	const seen = new Set<string>();
	for (const raw of String(stdout ?? "").split(/\r?\n|\r/u)) {
		// eslint-disable-next-line no-control-regex
		const trimmed = raw
			.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/gu, "")
			.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/gu, "")
			.trim();
		if (trimmed === "") continue;
		const match = /^(\S+)(?:[\t ]{2,}|\t)(.+)$/u.exec(trimmed) ?? /^(\S+)$/u.exec(trimmed);
		if (match === null) continue;
		const id = match[1];
		// Provider-namespaced ids (`opencode/claude-sonnet-4-6`,
		// `magpie/auto/auto`, `agy`'s `group/model:max` effort variants) are
		// model-shaped on the slash/punctuation; plain words like "Fetching"
		// or "Error:" (colon only) still drop out.
		if (!/^[\w][\w./:-]*$/u.test(id) || !/[\d._/-]/u.test(id) || seen.has(id)) continue;
		seen.add(id);
		entries.push({ id, label: (match[2] ?? "").trim() || id });
	}
	return entries;
}

/** Concrete models a CLI serves, for the picker's expanded sub-rows.
 *
 *  - codex: its local `~/.codex/config.toml` may pin routing groups under
 *    `[model_providers.*]`, a top-level `model`, and — the user-handmade
 *    routing surface — a `model_catalog_json` file (magpie-style gateway
 *    catalogs: `{models:[{slug, display_name}]}`), whose slugs are the
 *    wire model ids and display names the picker labels. All sources
 *    merge, deduped by id.
 *  - acp kinds: the registry's `modelsArgs` listing command, when declared
 *    (e.g. antigravity's `agy models`); one id per line, deduped.
 *  Anything unreadable yields undefined (the picker falls back to its
 *  CLI-default row and labels the source) — enumeration never throws. */
function readOpenCodeDefaultModel(
	home: string,
	platform: NodeJS.Platform,
	env: Record<string, string | undefined> | undefined,
): string | undefined {
	const dirs: string[] = [];
	const xdg = env ? envValue(env, "XDG_CONFIG_HOME", platform).trim() : "";
	if (xdg && isAbsoluteFor(xdg, platform)) dirs.push(path.join(xdg, "opencode"));
	dirs.push(path.join(home, ".config", "opencode"));
	const seen = new Set<string>();
	for (const dir of dirs) {
		if (seen.has(dir)) continue;
		seen.add(dir);
		for (const name of ["opencode.json", "opencode.jsonc"]) {
			try {
				const raw = fs.readFileSync(path.join(dir, name), "utf8");
				const clean = name.endsWith(".jsonc")
					? raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
					: raw;
				const parsed = JSON.parse(clean) as Record<string, unknown>;
				if (typeof parsed.model === "string" && parsed.model.trim()) return parsed.model.trim();
			} catch {
				// File missing or unreadable: continue to next candidate.
			}
		}
	}
	return undefined;
}

export async function detectEngineModels(
	engine: LocalAgentEngine,
	executable: string,
	deps: DetectDeps & { homeDir?: string } = {},
): Promise<
	| {
			models: Array<{ id: string; label: string }>;
			source: "config" | "command" | "session";
			defaultModel?: { id: string; label?: string };
	  }
	| undefined
> {
	try {
		const home = deps.homeDir ?? os.homedir();
		const platform = deps.platform ?? process.platform;
		if (engine.kind === "codex") {
			// Profile rows carry CODEX_HOME in deps.env: their config lives
			// in the profile dir, not the global ~/.codex (W338).
			const codexHome = deps.env?.CODEX_HOME ?? path.join(home, ".codex");
			const text = fs.readFileSync(path.join(codexHome, "config.toml"), "utf8");
			const parsed = Bun.TOML.parse(text) as Record<string, unknown>;
			const byId = new Map<string, string>();
			const providers = parsed.model_providers;
			if (providers !== null && typeof providers === "object" && !Array.isArray(providers)) {
				for (const name of Object.keys(providers)) byId.set(name, name);
			}
			const configuredDefault =
				typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : undefined;
			if (configuredDefault) {
				byId.set(configuredDefault, configuredDefault);
			}
			const catalogRel = typeof parsed.model_catalog_json === "string" ? parsed.model_catalog_json.trim() : "";
			if (catalogRel) {
				const catalogPath = path.isAbsolute(catalogRel) ? catalogRel : path.join(codexHome, catalogRel);
				try {
					const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8")) as Record<string, unknown>;
					const entries = Array.isArray(catalog.models) ? catalog.models : [];
					for (const entry of entries) {
						if (!entry || typeof entry !== "object") continue;
						const record = entry as Record<string, unknown>;
						const slug = typeof record.slug === "string" ? record.slug.trim() : "";
						if (!slug) continue;
						const label =
							typeof record.display_name === "string" && record.display_name.trim()
								? record.display_name.trim()
								: slug;
						byId.set(slug, label);
					}
				} catch {
					// Catalog unreadable: the config.toml sources above stand.
				}
			}
			if (byId.size > 0) {
				const defaultModel = configuredDefault
					? { id: configuredDefault, label: byId.get(configuredDefault) ?? configuredDefault }
					: undefined;
				return {
					models: [...byId].map(([id, label]) => ({ id, label })),
					source: "config",
					...(defaultModel ? { defaultModel } : {}),
				};
			}
			return undefined;
		}
		if (engine.kind === "acp" && engine.modelsArgs?.length) {
			const run = deps.runVersion ?? defaultRunVersion;
			// DS allows the listing 10s (agy can spend a few seconds fetching);
			// the generic version probe's 5s budget clipped slow listings.
			const timeoutMs = deps.modelProbeTimeoutMs ?? MODEL_PROBE_TIMEOUT_MS;
			const result = await runProbeWithTimeout(
				() =>
					run([executable, ...engine.modelsArgs!], {
						env: deps.env,
						timeoutMs,
						// Version-sized 8 KB cap cut long listings (OpenCode's 336
						// models are ~12 KB) — give listings their own budget.
						maxOutputChars: MODEL_PROBE_OUTPUT_MAX_CHARS,
					}),
				timeoutMs + 500,
			);
			const models = parseModelListing(result?.stdout ?? "");
			if (models.length > 0) {
				const configDefaultId =
					engine.openCodeAuth === true || engine.id === "opencode"
						? readOpenCodeDefaultModel(home, platform, deps.env)
						: undefined;
				const matched = configDefaultId ? models.find(m => m.id === configDefaultId) : undefined;
				const defaultModel = configDefaultId
					? { id: configDefaultId, ...(matched?.label ? { label: matched.label } : {}) }
					: undefined;
				return {
					models,
					source: "command",
					...(defaultModel ? { defaultModel } : {}),
				};
			}
			// The listing command failed/timed out/was empty: ask the engine's
			// own ACP session for the model config option. This works for
			// OpenCode 2.x and never waits for a bot turn to warm anything up.
			const probeTimeoutMs = deps.modelProbeTimeoutMs ?? PROBE_FALLBACK_TIMEOUT_MS;
			const spec = {
				id: engine.id,
				command: executable,
				...(engine.args ? { args: engine.args } : {}),
				...(deps.env ? { env: deps.env } : {}),
			};
			let probed: {
				models: Array<{ id: string; label: string }>;
				efforts: string[];
				defaultModel?: { id: string; label?: string };
			} | null = null;
			try {
				if (deps.acpCatalogProbe) {
					probed = await deps.acpCatalogProbe(spec, { timeoutMs: probeTimeoutMs });
				} else {
					const probe = await import("./probe");
					probed = await probe.probeAcpCatalog(spec, { timeoutMs: probeTimeoutMs });
				}
			} catch {
				probed = null;
			}
			if (probed && probed.models.length > 0) {
				return {
					models: probed.models,
					source: "session",
					...(probed.defaultModel ? { defaultModel: probed.defaultModel } : {}),
				};
			}
		}
	} catch {
		return undefined;
	}
	return undefined;
}

/** Copyable sign-in command for one engine (dsbot `signInFor` caliber,
 *  minimal form): the registry `signIn` string with its leading command
 *  name replaced by the resolved executable path. A path containing
 *  whitespace is quoted — PowerShell gets the `&` call operator, other
 *  shells a plain quoted path. Profile/env prefixes (dsbot's named-account
 *  isolation) are out of scope: MusePi has no profile surface here.
 *  Undefined when the entry declares no `signIn`. */
export function signInCommandFor(
	engine: Pick<LocalAgentEngine, "command" | "signIn">,
	executable: string | undefined,
	platform: NodeJS.Platform = process.platform,
): string | undefined {
	const base = engine.signIn;
	if (!base) return undefined;
	if (!executable) return base;
	const rest = base.startsWith(engine.command) ? base.slice(engine.command.length) : "";
	if (!/[\s"']/.test(executable)) return `${executable}${rest}`;
	const quoted = `"${executable.replace(/"/g, "")}"`;
	return platform === "win32" ? `& ${quoted}${rest}` : `${quoted}${rest}`;
}

/** Detect one engine end to end. Never throws: probe failures degrade to
 *  `versionUnknown` / unknown sign-in rather than failing the whole scan. */
export async function detectLocalAgent(engine: LocalAgentEngine, deps: DetectDeps = {}): Promise<LocalAgentDetection> {
	const home = deps.homeDir ?? os.homedir();
	const platform = deps.platform ?? process.platform;
	const fileExists = deps.fileExists ?? defaultFileExists;
	const executable = findExecutable(engine.command, deps);
	const signedIn = detectSignIn(engine, home, fileExists);
	if (!executable) {
		const command = engine.install?.commands?.[platform as "win32" | "darwin" | "linux"];
		const unixCommand =
			platform === "win32" && !command
				? (engine.install?.commands?.linux ?? engine.install?.commands?.darwin)
				: undefined;
		const docsUrl = engine.install?.docsUrl;
		const installSpec = engine.install
			? {
					canManagedInstall: engine.install.managed?.kind === "npm",
					...(command ? { command } : {}),
					...(unixCommand ? { unixCommand } : {}),
					...(docsUrl ? { docsUrl } : {}),
				}
			: undefined;
		return {
			id: engine.id,
			name: engine.name,
			kind: engine.kind,
			detected: false,
			signedIn,
			loginState: signedIn,
			driver: engine.driver,
			badge: engine.badge,
			supportsQuota: engineSupportsQuota(engine.id),
			...(installSpec ? { installSpec } : {}),
		};
	}
	const runVersion = deps.runVersion ?? defaultRunVersion;
	let version: string | undefined;
	let versionUnknown = false;
	try {
		const result = await runVersion([executable, ...(engine.versionArgs ?? ["--version"])], { env: deps.env });
		version = parseCliVersion(`${result.stdout}\n${result.stderr}`);
		versionUnknown = !version;
	} catch {
		versionUnknown = true;
	}
	const [enumerated, loginProbe] = await Promise.all([
		detectEngineModels(engine, executable, deps).catch(() => undefined),
		probeLoginCommand(engine, executable, deps),
	]);
	let mergedSignIn = loginProbe.state;
	// The VS Code copilot shim resolves as an executable but only prints
	// its install hint: a version-less copilot is the shim, not a signed-out
	// CLI — unknown until a file/command verdict actually proves one.
	if (engine.id === "copilot" && versionUnknown && mergedSignIn === false) mergedSignIn = null;
	const signIn = signInCommandFor(engine, executable, deps.platform ?? process.platform);
	const identityFromStatus = extractAccountIdentity(engine.id, loginProbe.output);
	const accountLabel =
		mergedSignIn === true
			? formatAccountLabel(
					identityFromStatus.accountLabel !== null || identityFromStatus.plan !== null
						? identityFromStatus
						: readFileAccountIdentity(engine, home),
				)
			: "";
	const normalizedExec = executable.replaceAll("\\", "/").toLowerCase();
	const managedPrefixNorm = (deps.managedPrefix ?? managedLocalAgentsPrefix())
		.replaceAll("\\", "/")
		.replace(/\/+$/, "")
		.toLowerCase();
	const managedBinsNorm = (deps.managedBinDirs ?? managedLocalAgentsBinDirs(undefined, platform)).map(dir =>
		dir.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase(),
	);
	const isManaged =
		normalizedExec.startsWith(`${managedPrefixNorm}/`) ||
		managedBinsNorm.some(dir => normalizedExec.startsWith(`${dir}/`));
	const installOrigin: "system" | "managed" = isManaged ? "managed" : "system";
	return {
		id: engine.id,
		name: engine.name,
		kind: engine.kind,
		command: executable,
		detected: true,
		driver: engine.driver,
		badge: engine.badge,
		...(version ? { version } : {}),
		signedIn: mergedSignIn,
		loginState: mergedSignIn,
		...(signIn !== undefined ? { signIn } : {}),
		...(accountLabel !== "" ? { accountLabel } : {}),
		...(versionUnknown ? { versionUnknown: true } : {}),
		...(enumerated
			? {
					models: enumerated.models,
					modelsSource: enumerated.source,
					...(enumerated.defaultModel ? { defaultModel: enumerated.defaultModel } : {}),
				}
			: {}),
		modelsCapable: engine.kind === "codex" || Boolean(engine.modelsArgs?.length),
		supportsQuota: engineSupportsQuota(engine.id),
		installOrigin,
	};
}
