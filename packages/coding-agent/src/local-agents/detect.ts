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

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { planSpawn } from "../connectors/cli";
import type { LocalAgentEngine } from "./registry";

/** Version-probe budget (dsbot discover discipline: 5 s, then kill). */
export const VERSION_PROBE_TIMEOUT_MS = 5_000;
/** Version-probe output cap in characters (matches the connector artifact cap order). */
export const VERSION_OUTPUT_MAX_CHARS = 8_192;
/** Login-probe budget: status commands are network-backed on some CLIs
 *  (dsbot allows 6 s for the same reason); 5 s matches the version probe. */
export const LOGIN_PROBE_TIMEOUT_MS = 5_000;

/** One captured probe run: argv in, stdout/stderr (already truncated) and
 *  the exit-code verdict out. `ok` is exit code 0. */
export type ProbeRunResult = { stdout: string; stderr: string; ok: boolean };
export type ProbeRunner = (argv: readonly string[], opts?: { env?: Record<string, string> }) => Promise<ProbeRunResult>;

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
	/** Where `models` came from ("config" | "command"), for the fallback
	 *  row's source label. Absent with `models`. */
	modelsSource?: "config" | "command";
	/** Driving attribution from the registry entry (acp/native/none). */
	driver?: string;
	/** Monogram badge from the registry entry, for picker/pane rows. */
	badge?: { glyph: string; ink: string };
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
	/** Login-probe timeout in ms (defaults to {@link LOGIN_PROBE_TIMEOUT_MS}). */
	loginProbeTimeoutMs?: number;
	/** Extra environment merged over the inherited env for spaws in this
	 *  detection (profile isolation, W338). Absent = inherited env only. */
	env?: Record<string, string>;
	platform?: NodeJS.Platform;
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
	const seen = new Set<string>();
	for (const dir of dirs) {
		if (seen.has(dir)) continue;
		seen.add(dir);
		// Candidate joins follow the TARGET platform: a win32 probe on a POSIX
		// host must still produce backslash candidates (the credential FS and
		// real Windows PATH entries are win32-shaped) — host path.join would
		// splice "/" separators into "C:\tools/claude.cmd" and never match.
		const joiner = platform === "win32" ? path.win32.join : path.join;
		const candidates =
			platform === "win32"
				? [
						joiner(dir, `${command}.exe`),
						joiner(dir, `${command}.cmd`),
						joiner(dir, `${command}.bat`),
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

export function truncateProbeOutput(text: string): string {
	return text.length > VERSION_OUTPUT_MAX_CHARS ? text.slice(0, VERSION_OUTPUT_MAX_CHARS) : text;
}

/** Default version runner: the connector spawn discipline via planSpawn. */
export async function defaultRunVersion(
	argv: readonly string[],
	opts?: { env?: Record<string, string> },
): Promise<{ stdout: string; stderr: string; ok: boolean }> {
	const env = { ...process.env, ...(opts?.env ?? {}) } as Record<string, string | undefined>;
	const searchPath = env.PATH ?? "";
	const plan = planSpawn([...argv], searchPath);
	let timedOut = false;
	let proc: ReturnType<typeof Bun.spawn> | undefined;
	const timer = setTimeout(() => {
		timedOut = true;
		proc?.kill();
	}, VERSION_PROBE_TIMEOUT_MS);
	try {
		proc = Bun.spawn({
			cmd: plan.argv,
			windowsVerbatimArguments: plan.verbatim,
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
		return {
			stdout: truncateProbeOutput(stdout),
			stderr: truncateProbeOutput(stderr),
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
 * Sign-in tripwire: any known credential file existing → true; known paths
 * all missing → false; no known paths (or no home) → null (unknown).
 */
export function detectSignIn(
	engine: Pick<LocalAgentEngine, "credentialPaths">,
	homeDir: string | undefined,
	fileExists: (candidate: string) => boolean = defaultFileExists,
): SignInState {
	if (!homeDir || !engine.credentialPaths || engine.credentialPaths.length === 0) return null;
	// Absolute entries (profile credential files, W338) are used verbatim;
	// home-relative paths resolve under the home dir as before.
	return !!engine.credentialPaths.some(rel => fileExists(path.isAbsolute(rel) ? rel : path.join(homeDir, rel)));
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

/**
 * Merged sign-in verdict for a detected executable. The credential-file
 * probe decides when it hits (short-circuit: no command is spawned). When
 * it misses and the entry declares `loginArgs`, the CLI's own status
 * command is asked: an explicit signed-in/signed-out verdict wins, and
 * anything inconclusive (noise output, spawn failure, timeout) reads
 * unknown — for an entry with a status command, a missing file alone no
 * longer asserts signed-out. Entries without `loginArgs` keep the
 * file-only result. Never throws. */
async function probeLoginCommand(
	engine: Pick<LocalAgentEngine, "credentialPaths" | "loginArgs">,
	executable: string,
	deps: DetectDeps = {},
): Promise<{ state: SignInState; output: string }> {
	const home = deps.homeDir ?? os.homedir();
	const fileExists = deps.fileExists ?? defaultFileExists;
	const fileState = detectSignIn(engine, home, fileExists);
	if (fileState === true) return { state: true, output: "" };
	const loginArgs = engine.loginArgs;
	if (!loginArgs?.length) return { state: fileState, output: "" };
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
	engine: Pick<LocalAgentEngine, "credentialPaths" | "loginArgs">,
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
export async function detectEngineModels(
	engine: LocalAgentEngine,
	executable: string,
	deps: DetectDeps & { homeDir?: string } = {},
): Promise<{ models: Array<{ id: string; label: string }>; source: "config" | "command" } | undefined> {
	try {
		if (engine.kind === "codex") {
			const home = deps.homeDir ?? os.homedir();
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
			if (typeof parsed.model === "string" && parsed.model.trim()) {
				const id = parsed.model.trim();
				byId.set(id, id);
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
				return { models: [...byId].map(([id, label]) => ({ id, label })), source: "config" };
			}
			return undefined;
		}
		if (engine.kind === "acp" && engine.modelsArgs?.length) {
			const run = deps.runVersion ?? defaultRunVersion;
			const result = await run([executable, ...engine.modelsArgs], { env: deps.env });
			const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
			const ids = new Set<string>();
			for (const line of text.split(/\r?\n/)) {
				const id = line.trim().replace(/^-+\s*/, "");
				if (/^[A-Za-z0-9][A-Za-z0-9._/-]{1,80}$/.test(id)) ids.add(id);
			}
			if (ids.size > 0) {
				return { models: [...ids].map(id => ({ id, label: id })), source: "command" };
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
	const fileExists = deps.fileExists ?? defaultFileExists;
	const executable = findExecutable(engine.command, deps);
	const signedIn = detectSignIn(engine, home, fileExists);
	if (!executable) {
		return {
			id: engine.id,
			name: engine.name,
			kind: engine.kind,
			detected: false,
			signedIn,
			loginState: signedIn,
			driver: engine.driver,
			badge: engine.badge,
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
		...(enumerated ? { models: enumerated.models, modelsSource: enumerated.source } : {}),
	};
}
