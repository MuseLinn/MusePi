/**
 * Centralized path helpers for musepi config directories.
 *
 * Uses PI_CONFIG_DIR (default ".musepi") for the config root and
 * PI_CODING_AGENT_DIR to override the agent directory.
 *
 * On Linux, if XDG_DATA_HOME / XDG_STATE_HOME / XDG_CACHE_HOME environment
 * variables are set, paths are redirected to XDG-compliant locations under
 * $XDG_*_HOME/musepi/. This requires running `musepi config init-xdg` first
 * to move data to the new locations. No filesystem existence checks are
 * performed — if the env var is set, musepi trusts that the migration has
 * been done.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { engines, version } from "../package.json" with { type: "json" };

/** App name (e.g. "musepi") */
export const APP_NAME: string = "musepi";

/** Config directory name (e.g. ".musepi") */
export const CONFIG_DIR_NAME: string = ".musepi";

/** Ordered main settings filenames: canonical write target first, legacy-compatible YAML fallback second. */
export const MAIN_CONFIG_FILENAMES = ["config.yml", "config.yaml"] as const;

/** Version (e.g. "1.0.0") */
export const VERSION: string = version;

/** Default User-Agent header string (e.g. "musepi/0.4.3") */
export const USER_AGENT = `musepi/${VERSION}`;

/** Minimum Bun version */
export const MIN_BUN_VERSION: string = engines.bun.replace(/[^0-9.]/g, "");

const PROFILE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/**
 * Environment keys that carry the ACTIVE STATE HOME.
 *
 * `MUSEPI_HOME` is the name; `MUSEPI_PROFILE` is the pre-rename spelling and is
 * still read so an existing shell, a saved script or a parent process keeps
 * working. Both are cleared together, so a process never inherits a stale one.
 */
const PROFILE_ENV_KEYS = ["MUSEPI_HOME", "MUSEPI_PROFILE"] as const;

/**
 * Names Windows treats as reserved device aliases. Matches the basename
 * itself as well as any `BASENAME.<anything>` form, because Windows reserves
 * `CON.foo`/`PRN.txt`/etc. too — using them as a profile name would let
 * `setProfile` accept the input only for directory creation to fail later
 * with a confusing `ENOENT`/`EINVAL`. Case-insensitive: NTFS treats `CON`
 * and `con` identically.
 */
const WINDOWS_RESERVED_BASENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$/i;

/**
 * Normalize and validate a profile name. Returns `undefined` for the implicit
 * default (empty string, whitespace, or the explicit "default" sentinel) and
 * throws for syntactically invalid or platform-reserved names.
 *
 * Exported so consumers of `@musepi/pi-utils/dirs` (CLI bootstrap, tests,
 * downstream tools) can validate user input without re-deriving the rules.
 */
export function normalizeProfileName(profile: string | undefined): string | undefined {
	const normalized = profile?.trim();
	if (!normalized || normalized === "default") return undefined;
	if (
		normalized === "." ||
		normalized === ".." ||
		normalized.endsWith(".") ||
		!PROFILE_NAME_RE.test(normalized) ||
		WINDOWS_RESERVED_BASENAME_RE.test(normalized)
	) {
		throw new Error(
			`Invalid profile "${profile}". Profile names must match ${PROFILE_NAME_RE.source}, ` +
				`cannot be "." or "..", cannot end with ".", and cannot be a Windows reserved device name ` +
				`(CON, PRN, AUX, NUL, COM0-9, LPT0-9, or any of those with an extension).`,
		);
	}
	return normalized;
}

/**
 * Resolve the active profile from the `MUSEPI_PROFILE` environment variable.
 * An explicitly-empty value selects the default profile. Delegates
 * validation/normalization to {@link normalizeProfileName} (which throws on a
 * syntactically invalid value).
 */
export function resolveProfileEnv(value: string | undefined): string | undefined {
	return normalizeProfileName(value);
}

function getProfileFromEnv(): string | undefined {
	return resolveProfileEnv(process.env.MUSEPI_PROFILE);
}

/**
 * Module-load profile resolution. Unlike {@link getProfileFromEnv}, an invalid
 * MUSEPI_PROFILE value does NOT throw here — a bad env var must not
 * crash a bare `import` of this module with an uncaught stack trace before the
 * CLI's error handling is in scope. The default profile is used instead; the
 * CLI re-validates the env (see `runCli` in coding-agent/src/cli.ts) so the
 * user still gets a clean "Invalid profile" message.
 */
function getBaseConfigRoot(): string {
	// An absolute PI_CONFIG_DIR is a full config-root override (the GUI's
	// data-root relocation passes e.g. /Volumes/Data/.musepi); path.join
	// would otherwise swallow it under the home directory.
	const dirName = getConfigDirName();
	return path.isAbsolute(dirName) ? dirName : path.join(os.homedir(), dirName);
}

function getProfileConfigRoot(profile: string | undefined): string {
	const root = getBaseConfigRoot();
	return profile ? path.join(root, "profiles", profile) : root;
}

/**
 * The state home named by the environment, if any.
 *
 * `MUSEPI_HOME` wins; `MUSEPI_PROFILE` is the pre-rename spelling and is still
 * honoured so an existing shell or a parent process keeps selecting the same
 * state. Reading them in one place is what keeps the two spellings from
 * disagreeing mid-process.
 */
function readStateHomeFromEnv(): string | undefined {
	return process.env.MUSEPI_HOME ?? process.env.MUSEPI_PROFILE;
}

function readProfileFromEnvSafe(): string | undefined {
	try {
		return normalizeProfileName(readStateHomeFromEnv());
	} catch {
		return undefined;
	}
}

function getProfileAgentDir(profile: string): string {
	return path.join(getProfileConfigRoot(profile), "agent");
}

function isProfileDerivedAgentDir(profile: string | undefined, agentDirEnv: string | undefined): boolean {
	return profile !== undefined && agentDirEnv === getProfileAgentDir(profile);
}
// =============================================================================
// Project directory
// =============================================================================

/**
 * On macOS, strip /private prefix only when both paths resolve to the same location.
 * This preserves aliases like /private/tmp -> /tmp without rewriting unrelated paths.
 */
function standardizeMacOSPath(p: string): string {
	if (process.platform !== "darwin" || !p.startsWith("/private/")) return p;
	const stripped = p.slice("/private".length);
	try {
		if (fs.realpathSync(p) === fs.realpathSync(stripped)) {
			return stripped;
		}
	} catch {}
	return p;
}

export function resolveEquivalentPath(inputPath: string): string {
	const resolvedPath = path.resolve(inputPath);
	try {
		return fs.realpathSync(resolvedPath);
	} catch {
		return resolvedPath;
	}
}

export function normalizePathForComparison(inputPath: string): string {
	const resolvedPath = resolveEquivalentPath(inputPath);
	return process.platform === "win32" ? resolvedPath.toLowerCase() : resolvedPath;
}

/**
 * Compare paths already normalized by {@link normalizePathForComparison}.
 *
 * Returns the relative path (an empty string when the paths are equal), or
 * `null` when the candidate is outside the root. Callers classifying one
 * candidate against several static roots can normalize each side once and
 * reuse the public helpers' containment semantics without repeating realpath
 * work.
 */
export function relativePathWithinNormalizedRoot(normalizedRoot: string, normalizedCandidate: string): string | null {
	const relative = path.relative(normalizedRoot, normalizedCandidate);
	if (relative !== "" && (relative.startsWith("..") || path.isAbsolute(relative))) return null;
	return relative;
}

export function pathIsWithin(root: string, candidate: string): boolean {
	const normalizedRoot = normalizePathForComparison(root);
	const normalizedCandidate = normalizePathForComparison(candidate);
	return relativePathWithinNormalizedRoot(normalizedRoot, normalizedCandidate) !== null;
}

export function relativePathWithinRoot(root: string, candidate: string): string | null {
	const normalizedRoot = normalizePathForComparison(root);
	const normalizedCandidate = normalizePathForComparison(candidate);
	return relativePathWithinNormalizedRoot(normalizedRoot, normalizedCandidate) || null;
}

let projectDir = standardizeMacOSPath(process.cwd());

/** Get the project directory. */
export function getProjectDir(): string {
	return projectDir;
}

/** Set the project directory. */
export function setProjectDir(dir: string): void {
	projectDir = standardizeMacOSPath(path.resolve(dir));
	process.chdir(projectDir);
}

/**
 * Whether `dir` resolves to an existing directory. Any stat failure — a deleted
 * path (ENOENT), permission error, or a non-directory — returns `false`, so
 * callers can decide whether a directory is safe to `chdir` into or adopt as a
 * working directory before {@link setProjectDir} throws on it.
 */
export async function directoryExists(dir: string): Promise<boolean> {
	try {
		return (await fs.promises.stat(dir)).isDirectory();
	} catch {
		return false;
	}
}

/** Get the config directory name relative to home (e.g. ".musepi" or PI_CONFIG_DIR override). */
export function getConfigDirName(): string {
	return process.env.PI_CONFIG_DIR || CONFIG_DIR_NAME;
}

/** Get the config agent directory name relative to home (e.g. ".musepi/agent" or PI_CONFIG_DIR + "/agent"). */
export function getConfigAgentDirName(): string {
	const profile = getActiveProfile();
	return profile ? path.join(getConfigDirName(), "profiles", profile, "agent") : `${getConfigDirName()}/agent`;
}

// =============================================================================
// DirResolver — cached, XDG-aware path resolution
// =============================================================================

type XdgCategory = "data" | "state" | "cache";

/**
 * Resolves and caches all musepi directory paths. On Linux, when XDG
 * environment variables are set, paths are redirected under
 * $XDG_*_HOME/musepi/. A new
 * instance is created whenever the agent directory changes, which naturally
 * invalidates all cached paths.
 */
class DirResolver {
	readonly configRoot: string;
	readonly agentDir: string;

	// Per-category base dirs. Without XDG, all three equal configRoot / agentDir.
	// With XDG on Linux, they point to $XDG_*_HOME/musepi/.
	readonly #rootDirs: Record<XdgCategory, string>;
	readonly #agentDirs: Record<XdgCategory, string>;

	readonly #rootCache = new Map<string, string>();
	readonly #agentCache = new Map<string, string>();

	constructor(options: { agentDirOverride?: string; profile?: string } = {}) {
		const profile = normalizeProfileName(options.profile);
		this.configRoot = getProfileConfigRoot(profile);

		const defaultAgent = path.join(this.configRoot, "agent");
		const agentDirOverride = profile ? undefined : options.agentDirOverride;
		this.agentDir = agentDirOverride ? path.resolve(agentDirOverride) : defaultAgent;
		const isDefault = this.agentDir === defaultAgent;

		// XDG is a Linux convention. On supported platforms, default profile state
		// resolves under $XDG_*_HOME/musepi once `musepi config init-xdg` has migrated
		// the user's data. Named profiles follow a stricter rule: the XDG choice
		// is keyed on the profile-specific XDG path, never the base app root.
		//
		// Why: if we consulted the base app root for named profiles too, the same
		// profile could resolve to `~/.musepi/profiles/<name>` on first activation
		// (when no $XDG_*_HOME/musepi exists yet) and then silently move to
		// `$XDG_*_HOME/musepi/profiles/<name>` the moment the base appeared,
		// orphaning
		// the earlier state. Pinning on the profile path means a profile's location
		// is decided at first activation and stays put until the user explicitly
		// migrates it (e.g. by mkdir'ing the XDG profile dir).
		let xdgData: string | undefined;
		let xdgState: string | undefined;
		let xdgCache: string | undefined;
		if ((process.platform === "linux" || process.platform === "darwin") && isDefault) {
			const resolveIf = (envVar: string) => {
				const value = process.env[envVar];
				if (!value) return undefined;
				try {
					const appRoot = path.join(value, APP_NAME);
					if (profile) {
						const profilePath = path.join(appRoot, "profiles", profile);
						if (fs.existsSync(profilePath)) {
							return profilePath;
						}
						return undefined;
					}
					if (fs.existsSync(appRoot)) {
						return appRoot;
					}
				} catch {}
				return undefined;
			};
			xdgData = resolveIf("XDG_DATA_HOME");
			xdgState = resolveIf("XDG_STATE_HOME");
			xdgCache = resolveIf("XDG_CACHE_HOME");
		}

		this.#rootDirs = {
			data: xdgData ?? this.configRoot,
			state: xdgState ?? this.configRoot,
			cache: xdgCache ?? this.configRoot,
		};
		// XDG flattens the agent/ prefix: ~/.musepi/agent/sessions → $XDG_DATA_HOME/musepi/sessions
		//
		// Without XDG (Windows, and any POSIX box with the vars unset) all three
		// categories resolve to the SAME `agent` dir, so data/state/cache are not
		// separated there. That is a real shortcoming and it is NOT an oversight
		// to "fix" in passing: changing the fallback to `agent/data`,
		// `agent/state`, `agent/cache` relocates every existing user's sessions,
		// blobs, agent.db and history.db, and the old paths would simply stop
		// being read — a silent data loss dressed as a cleanup. It needs a
		// migration that moves or aliases the existing tree first.
		this.#agentDirs = {
			data: xdgData ?? this.agentDir,
			state: xdgState ?? this.agentDir,
			cache: xdgCache ?? this.agentDir,
		};
	}

	/** Config-root subdirectory, with optional XDG override. */
	rootSubdir(subdir: string, xdg?: XdgCategory): string {
		const cached = this.#rootCache.get(subdir);
		if (cached) return cached;
		const base = xdg ? this.#rootDirs[xdg] : this.configRoot;
		const result = path.join(base, subdir);
		this.#rootCache.set(subdir, result);
		return result;
	}

	/** Agent subdirectory, with optional XDG override. */
	agentSubdir(userAgentDir: string | undefined, subdir: string, xdg?: XdgCategory): string {
		if (!userAgentDir || userAgentDir === this.agentDir) {
			const cached = this.#agentCache.get(subdir);
			if (cached) return cached;
			const base = xdg ? this.#agentDirs[xdg] : this.agentDir;
			const result = path.join(base, subdir);
			this.#agentCache.set(subdir, result);
			return result;
		}
		return path.join(userAgentDir, subdir);
	}
}

/**
 * Decide which `PI_CODING_AGENT_DIR` value to capture as the pre-profile
 * baseline. A value equal to a profile's derived agent dir is profile-derived
 * (propagated by a parent's `setProfile`), so it must NOT be snapshotted as the
 * default-mode baseline — otherwise default mode would resolve to the profile's
 * agent dir. The profile source can be the active profile or a lower-priority
 * profile that was bypassed because `MUSEPI_PROFILE` explicitly selected the
 * default profile. Returns `undefined` in those cases so reset falls back to the
 * standard `~/.musepi/agent`.
 */
function resolvePreProfileAgentDir(
	profile: string | undefined,
	agentDirEnv: string | undefined,
	profileAgentDirSource: string | undefined = profile,
): string | undefined {
	// An explicitly-present profile env (even empty = "default") means the
	// user declared their profile choice; any inherited profile-derived
	// PI_CODING_AGENT_DIR must not be adopted as a default-mode override.
	if (profileAgentDirSource !== undefined && profile === undefined) return undefined;
	return isProfileDerivedAgentDir(profile ?? profileAgentDirSource, agentDirEnv) ? undefined : agentDirEnv;
}

let activeProfile = readProfileFromEnvSafe();

/**
 * Resolve the agent-dir override for the current `activeProfile` from the live
 * environment. A named profile derives its own agent dir (no override); default
 * mode honors a non-profile `PI_CODING_AGENT_DIR` (see
 * {@link resolvePreProfileAgentDir}). Shared by the module-load resolver and
 * {@link refreshDirsFromEnv} so both apply identical logic.
 */
function resolveActiveAgentDirOverride(): string | undefined {
	return activeProfile
		? undefined
		: resolvePreProfileAgentDir(undefined, process.env.PI_CODING_AGENT_DIR, readStateHomeFromEnv());
}

let dirs = new DirResolver({
	agentDirOverride: resolveActiveAgentDirOverride(),
	profile: activeProfile,
});
/**
 * Snapshot of `PI_CODING_AGENT_DIR` from before the first named-profile
 * activation. Reset paths restore this value (or its absence) instead of
 * unconditionally deleting the env var. Without the snapshot, a process started
 * with `PI_CODING_AGENT_DIR=/custom` then `setProfile("work")` then
 * `setProfile(undefined)` would silently lose `/custom` and fall back to
 * `~/.musepi/agent`. Captured at module load — ignoring a profile-derived value
 * inherited from a parent's `setProfile` (see {@link resolvePreProfileAgentDir})
 * — and refreshed on `setAgentDir`, since that call is the user explicitly
 * redefining the baseline.
 */
let preProfileAgentDirEnv: string | undefined = resolvePreProfileAgentDir(
	activeProfile,
	process.env.PI_CODING_AGENT_DIR,
	activeProfile ?? process.env.MUSEPI_PROFILE,
);
// Anchor home for the resolver. Captured at module load to stay stable across
// test mocks of `os.homedir()`. `getPluginsDir(home)` compares against this so
// production callers (`home === RESOLVER_HOME`) hit the XDG-aware resolver while
// tests passing a temp HOME short-circuit to a deterministic path.
const RESOLVER_HOME = os.homedir();

/**
 * Rebuild the dirs resolver from the current environment, reusing the profile
 * resolved at module load. Directory-affecting keys (XDG_*_HOME and, in default
 * mode, `PI_CODING_AGENT_DIR`) loaded from a profile/agent `.env` only reach
 * `process.env` *after* this module froze the resolver at import time, so
 * `env.ts` calls this once after applying its `.env` files. The agent `.env`
 * location derives from the profile name + home before this runs, so the
 * rebuild re-reads only the directory vars, never the profile selection. The
 * `preProfileAgentDirEnv` snapshot is intentionally left untouched.
 */
export function refreshDirsFromEnv(): void {
	dirs = new DirResolver({
		agentDirOverride: resolveActiveAgentDirOverride(),
		profile: activeProfile,
	});
}

// =============================================================================
// Root directories
// =============================================================================

/** Get the config root directory (~/.musepi). */
export function getConfigRootDir(): string {
	return dirs.configRoot;
}

/** Set the coding agent directory. Creates a fresh resolver, invalidating all cached paths. */
export function setAgentDir(dir: string): void {
	activeProfile = undefined;
	dirs = new DirResolver({ agentDirOverride: dir });
	process.env.PI_CODING_AGENT_DIR = dir;
	preProfileAgentDirEnv = dir;
	for (const key of PROFILE_ENV_KEYS) {
		delete process.env[key];
	}
}

/**
 * Test-only: reset the pre-profile `PI_CODING_AGENT_DIR` snapshot to whatever
 * the current environment looks like. Cross-suite test pollution can otherwise
 * leak a stale snapshot through `setAgentDir` and corrupt `setProfile(undefined)`
 * restore semantics. Production code MUST NOT call this — the snapshot's
 * lifecycle is owned by `setAgentDir` / `setProfile` and a runtime caller has
 * no business clearing it.
 */
export function __resetProfileSnapshotForTests(): void {
	preProfileAgentDirEnv = resolvePreProfileAgentDir(
		activeProfile,
		process.env.PI_CODING_AGENT_DIR,
		activeProfile ?? process.env.MUSEPI_PROFILE,
	);
}

/**
 * Test-only: rebuild profile + directory state from the current process env.
 * Production code keeps the module-load profile stable; tests that mutate
 * `setAgentDir`/`setProfile` need an exact restore point after they put env vars
 * back.
 */
export function __resetDirsFromEnvForTests(): void {
	activeProfile = readProfileFromEnvSafe();
	__resetProfileSnapshotForTests();
	refreshDirsFromEnv();
}

/**
 * Activate a named STATE HOME: which directory holds this run's sessions,
 * settings and credentials.
 *
 * The name used to be "profile", which is now the word for something else — a
 * composition of plugins. The two are different axes: a state home says where
 * state lives, a profile says what is installed. This function only ever did the
 * first, so it is named for it.
 *
 * Passing undefined or "default" returns to the default home.
 */
export function setHome(home: string | undefined): void {
	const next = normalizeProfileName(home);
	if (next && !activeProfile) {
		// First activation of a named home in this process: snapshot the
		// current PI_CODING_AGENT_DIR so a later reset can restore the user's
		// explicit override. Subsequent switches keep the original snapshot — the
		// "pre-home" baseline is the state before homes entered the picture, not
		// the state between two activations.
		preProfileAgentDirEnv = resolvePreProfileAgentDir(
			undefined,
			process.env.PI_CODING_AGENT_DIR,
			readStateHomeFromEnv(),
		);
	}
	activeProfile = next;
	if (activeProfile) {
		dirs = new DirResolver({ profile: activeProfile });
		// Both spellings are written: the new one is what this host reads, the old
		// one keeps a child process (or a user's own script) that still says
		// MUSEPI_PROFILE pointed at the same state.
		process.env.MUSEPI_HOME = activeProfile;
		process.env.MUSEPI_PROFILE = activeProfile;
		process.env.PI_CODING_AGENT_DIR = dirs.agentDir;
	} else {
		for (const key of PROFILE_ENV_KEYS) {
			delete process.env[key];
		}
		if (preProfileAgentDirEnv === undefined) {
			delete process.env.PI_CODING_AGENT_DIR;
		} else {
			process.env.PI_CODING_AGENT_DIR = preProfileAgentDirEnv;
		}
		dirs = new DirResolver({ agentDirOverride: preProfileAgentDirEnv });
	}
}

/**
 * Activate a named state home.
 *
 * @deprecated Use {@link setHome}. "Profile" now means a plugin composition; this
 * alias exists so callers outside this package keep working, and it will be
 * removed once they move.
 */
export const setProfile = setHome;

/** Get the active state home. Undefined means the default home. */
export function getActiveHome(): string | undefined {
	return activeProfile;
}

/**
 * Get the active state home.
 *
 * @deprecated Use {@link getActiveHome}. Kept for the same reason as
 * {@link setProfile}.
 */
export const getActiveProfile = getActiveHome;

/** Resolve the config root that backs a profile without activating it. */
export function getProfileRootDir(profile: string | undefined): string {
	return getProfileConfigRoot(normalizeProfileName(profile));
}
/** Get the agent config directory (~/.musepi/agent). */
export function getAgentDir(): string {
	return dirs.agentDir;
}

/** Get the project-local config directory (.musepi). */
export function getProjectAgentDir(cwd: string = getProjectDir()): string {
	return path.join(cwd, CONFIG_DIR_NAME);
}

// =============================================================================
// Config-root subdirectories (~/.musepi/*)
// =============================================================================

/** Get the reports directory (~/.musepi/reports). */
export function getReportsDir(): string {
	return dirs.rootSubdir("reports", "state");
}

/** Get the logs directory (~/.musepi/logs). */
export function getLogsDir(): string {
	return dirs.rootSubdir("logs", "state");
}

/** Get this process's dated log path (~/.musepi/logs/musepi.YYYY-MM-DD.PID.log). */
export function getLogPath(date = new Date(), pid = process.pid): string {
	return path.join(getLogsDir(), `${APP_NAME}.${date.toISOString().slice(0, 10)}.${pid}.log`);
}

/**
 * Get the plugins directory (~/.musepi/plugins or its XDG equivalent).
 *
 * No-arg form (production callers) goes through the XDG-aware DirResolver so
 * reads and writes always agree. The optional `home` parameter is for test
 * isolation: when it differs from `os.homedir()` it short-circuits the resolver
 * and returns `<home>/<configDir>/plugins` so tests with a temp HOME get a
 * deterministic path. Passing `os.homedir()` explicitly is identical to the
 * no-arg form — XDG semantics are preserved.
 */
export function getPluginsDir(home?: string): string {
	if (home !== undefined && home !== RESOLVER_HOME) {
		return path.join(home, getConfigDirName(), "plugins");
	}
	return dirs.rootSubdir("plugins", "data");
}

/** Where npm installs packages (~/.musepi/plugins/node_modules). */
export function getPluginsNodeModules(home?: string): string {
	return path.join(getPluginsDir(home), "node_modules");
}

/** Plugin manifest (~/.musepi/plugins/package.json). */
export function getPluginsPackageJson(home?: string): string {
	return path.join(getPluginsDir(home), "package.json");
}

/** Plugin lock file (~/.musepi/plugins/musepi-plugins.lock.json). */
export function getPluginsLockfile(home?: string): string {
	return path.join(getPluginsDir(home), "musepi-plugins.lock.json");
}

/** Get the remote mount directory (~/.musepi/remote). */
export function getRemoteDir(): string {
	return dirs.rootSubdir("remote", "data");
}

/**
 * Expand a leading `~` and require an absolute result. Returns `undefined` for
 * empty/whitespace input or a path that is still relative after expansion.
 *
 * A worktree base is process-global and consumed by both creation
 * (PR checkout, task isolation) and cleanup (`omp worktree`). A relative value
 * would resolve against whatever cwd happened to launch `omp`, so checkout and
 * cleanup could disagree — we refuse it rather than silently bind it to cwd.
 */
function resolveWorktreeBase(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	if (!trimmed) return undefined;
	let p = trimmed;
	if (p === "~") p = os.homedir();
	else if (p.startsWith("~/") || p.startsWith("~\\")) p = os.homedir() + p.slice(1);
	return path.isAbsolute(p) ? path.normalize(p) : undefined;
}

let worktreesDirOverride: string | undefined;

/**
 * Relocate the base directory for agent-managed worktrees (PR checkouts, task
 * isolation, and `omp worktree` cleanup all read the same base). Driven by the
 * `worktree.base` setting in coding-agent; pass `undefined`/empty to clear and
 * fall back to `MUSEPI_WORKTREE_DIR` or the `~/.musepi/wt` default.
 *
 * `~` is expanded and a relative path is rejected (see {@link resolveWorktreeBase}).
 * Returns the absolute path that took effect, or `undefined` if the input was
 * cleared or rejected — callers can warn on a non-empty input that returns
 * `undefined`.
 */
export function setWorktreesDir(dir: string | undefined): string | undefined {
	worktreesDirOverride = resolveWorktreeBase(dir);
	return worktreesDirOverride;
}

/**
 * Get the agent-managed worktrees directory. Resolution order: the
 * `MUSEPI_WORKTREE_DIR` env var (falling back to the legacy `MUSEPI_WORKTREE_DIR`),
 * then the {@link setWorktreesDir} override (the `worktree.base` setting), then
 * the `~/.musepi/wt` default. The env var and the override are both
 * `~`-expanded and must be absolute; a relative value is ignored and resolution
 * falls through.
 */
export function getWorktreesDir(): string {
	return resolveWorktreeBase(process.env.MUSEPI_WORKTREE_DIR) ?? worktreesDirOverride ?? dirs.rootSubdir("wt", "data");
}

/** Get the SSH control socket directory (~/.musepi/ssh-control). */
export function getSshControlDir(): string {
	return dirs.rootSubdir("ssh-control", "state");
}

/** Get the remote host info directory (~/.musepi/remote-host). */
export function getRemoteHostDir(): string {
	return dirs.rootSubdir("remote-host", "data");
}

/** Get the managed Python venv directory (~/.musepi/python-env). */
export function getPythonEnvDir(): string {
	return dirs.rootSubdir("python-env", "data");
}

/** Get the shared Python gateway state directory (~/.musepi/agent/python-gateway; XDG default: $XDG_STATE_HOME/musepi/python-gateway). */
export function getPythonGatewayDir(): string {
	return dirs.agentSubdir(undefined, "python-gateway", "state");
}

/** Get the puppeteer sandbox directory (~/.musepi/puppeteer). */
export function getPuppeteerDir(): string {
	return dirs.rootSubdir("puppeteer", "cache");
}

/** Get DOCS_RS cache directory () */
/** Get the browser relay extension install directory (~/.musepi/browser-relay). */
export function getBrowserRelayDir(): string {
	return dirs.rootSubdir("browser-relay", "data");
}

export function getDocsRsCacheDir(): string {
	return dirs.rootSubdir("webcache", "cache");
}

/** Get the auto-QA grievances SQLite database path (~/.musepi/autoqa.db; XDG: $XDG_DATA_HOME/musepi/autoqa.db). */
export function getAutoQaDbPath(): string {
	return dirs.rootSubdir("autoqa.db", "data");
}
/**
 * Stable 7-character hex digest of an absolute filesystem path.
 *
 * Used to pack the project identity into a single short fs-safe segment
 * (e.g. PR-checkout and task-isolation worktree dirs under `~/.musepi/wt/`).
 * Bun.hash is non-cryptographic — collision space is ~2^28, which is fine
 * for naming a handful of repos on a single machine. Same input on the
 * same Bun runtime yields the same output.
 */
export function hashPath(absPath: string): string {
	return Bun.hash(path.resolve(absPath)).toString(16).padStart(16, "0").slice(-7);
}

/** Get the path to a single worktree directory (~/.musepi/wt/<segment>). */
export function getWorktreeDir(segment: string): string {
	return path.join(getWorktreesDir(), segment);
}

/** Get the GPU cache path (~/.musepi/gpu_cache.json). */
export function getGpuCachePath(): string {
	return dirs.rootSubdir("gpu_cache.json", "cache");
}

/**
 * Get the GitHub view cache database path (~/.musepi/cache/github-cache.db).
 * Honors the `MUSEPI_GITHUB_CACHE_DB` env var when set so tests can isolate the
 * cache file without touching the rest of the config root.
 */
export function getGithubCacheDbPath(): string {
	const override = process.env.MUSEPI_GITHUB_CACHE_DB;
	if (override) return override;
	return dirs.rootSubdir(path.join("cache", "github-cache.db"), "cache");
}

/**
 * Get the encrypted auth-broker snapshot cache path (~/.musepi/cache/auth-broker-snapshot.enc).
 * Honors the `MUSEPI_AUTH_BROKER_SNAPSHOT_CACHE` env var when set so tests and
 * operators can isolate or relocate the cache file.
 */
export function getAuthBrokerSnapshotCachePath(): string {
	const override = process.env.MUSEPI_AUTH_BROKER_SNAPSHOT_CACHE;
	if (override) return override;
	return dirs.rootSubdir(path.join("cache", "auth-broker-snapshot.enc"), "cache");
}

/** Get the local FastEmbed model cache directory (~/.musepi/cache/fastembed). */
export function getFastembedCacheDir(): string {
	return dirs.rootSubdir(path.join("cache", "fastembed"), "cache");
}

/** Get the on-demand fastembed runtime install root (~/.musepi/cache/fastembed-runtime). */
export function getFastembedRuntimeDir(): string {
	return dirs.rootSubdir(path.join("cache", "fastembed-runtime"), "cache");
}

/**
 * Get the compiled extension-component cache directory
 * (~/.musepi/cache/extension-artifacts). Honors
 * `MUSEPI_EXTENSION_ARTIFACT_CACHE` so tests can isolate it.
 */
export function getExtensionArtifactCacheDir(): string {
	const override = process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE;
	if (override) return override;
	return dirs.rootSubdir(path.join("cache", "extension-artifacts"), "cache");
}

/**
 * Get the port file of the loopback extension-artifact origin
 * (~/.musepi/run/artifacts.port). The port is reused across daemons so a
 * module URL survives a restart and the browser can revalidate it with its
 * ETag instead of re-downloading. Honors `MUSEPI_ARTIFACT_PORT_FILE`.
 */
export function getExtensionArtifactPortFile(): string {
	const override = process.env.MUSEPI_ARTIFACT_PORT_FILE;
	if (override) return override;
	return dirs.rootSubdir(path.join("run", "artifacts.port"), "state");
}

/**
 * Get the port file of the loopback bot-MCP endpoint
 * (~/.musepi/run/mcp.port), written by the daemon on start so external MCP
 * clients (and the settings face) can find the ephemeral listener.
 * Honors `MUSEPI_MCP_PORT_FILE`.
 */
export function getBotMcpPortFile(): string {
	const override = process.env.MUSEPI_MCP_PORT_FILE;
	if (override) return override;
	return dirs.rootSubdir(path.join("run", "mcp.port"), "state");
}

/**
 * Get the port file of the loopback bot-webhook endpoint
 * (~/.musepi/run/webhook.port), written by the daemon on start so tunnel
 * tooling (cloudflared/ngrok) and the settings face can find the listener.
 * Honors `MUSEPI_WEBHOOK_PORT_FILE`.
 */
export function getBotWebhookPortFile(): string {
	const override = process.env.MUSEPI_WEBHOOK_PORT_FILE;
	if (override) return override;
	return dirs.rootSubdir(path.join("run", "webhook.port"), "state");
}

/**
 * Get the port file of the unified external API gateway
 * (~/.musepi/run/api.port). Honors `MUSEPI_EXTERNAL_API_PORT_FILE`.
 */
export function getExternalApiPortFile(): string {
	const override = process.env.MUSEPI_EXTERNAL_API_PORT_FILE;
	if (override) return override;
	return dirs.rootSubdir(path.join("run", "api.port"), "state");
}

/**
 * Get the local auto-discovery file for the unified external API gateway
 * (~/.musepi/run/api-endpoint.json, mode 0600, never holds tokens).
 * Honors `MUSEPI_EXTERNAL_API_DISCOVERY_FILE`.
 */
export function getExternalApiDiscoveryFile(): string {
	const override = process.env.MUSEPI_EXTERNAL_API_DISCOVERY_FILE;
	if (override) return override;
	return dirs.rootSubdir(path.join("run", "api-endpoint.json"), "state");
}

/** Get the natives directory (~/.musepi/natives). */
export function getNativesDir(): string {
	return dirs.rootSubdir("natives", "cache");
}

/** Get the stats database path (~/.musepi/stats.db). */
export function getStatsDbPath(): string {
	return dirs.rootSubdir("stats.db", "data");
}

/** Get the autoresearch state directory (~/.musepi/autoresearch). */
export function getAutoresearchDir(): string {
	return dirs.rootSubdir("autoresearch", "state");
}

/** Get the per-project autoresearch state directory (~/.musepi/autoresearch/<encoded-project>). */
export function getAutoresearchProjectDir(encodedProject: string): string {
	return path.join(getAutoresearchDir(), encodedProject);
}

/** Get the per-project autoresearch SQLite database path (~/.musepi/autoresearch/<encoded-project>.db). */
export function getAutoresearchDbPath(encodedProject: string): string {
	return path.join(getAutoresearchDir(), `${encodedProject}.db`);
}

/** Get the per-run artifact directory (~/.musepi/autoresearch/<encoded-project>/runs/<runId>). */
export function getAutoresearchRunDir(encodedProject: string, runId: number): string {
	return path.join(getAutoresearchProjectDir(encodedProject), "runs", String(runId).padStart(4, "0"));
}

/** Get the security-analysis state directory (~/.musepi/security). */
export function getSecurityDir(): string {
	return dirs.rootSubdir("security", "state");
}

/** Get one project's security-analysis state directory (~/.musepi/security/<project-key>). */
export function getSecurityProjectDir(projectKey: string): string {
	return path.join(getSecurityDir(), projectKey);
}

// =============================================================================
// Agent subdirectories (~/.musepi/agent/*)
// =============================================================================

/** Get the path to agent.db (SQLite database for settings and auth storage). */
export function getAgentDbPath(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "agent.db", "data");
}

/** Get the last-seen-changelog-version marker file (~/.musepi/agent/last-changelog-version). */
export function getLastChangelogVersionPath(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "last-changelog-version", "state");
}

/** Get the path to history.db (SQLite database for session history). */
export function getHistoryDbPath(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "history.db", "data");
}

/** Get the canonical models.db (model catalog cache; lives under the derived-cache directory). */
export function getModelDbPath(agentDir?: string): string {
	return path.join(getAgentCacheDir(agentDir), "models.db");
}

/** Pre-cache-dir models.db location (`<agentDir>/models.db`, XDG data root when active); read/migrate fallback only. */
export function getLegacyModelDbPath(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "models.db", "data");
}

/**
 * Get the approval-audit ledger path (~/.musepi/agent/approval-audit.db).
 *
 * Deliberately NOT under the daemon's runtime dir. That directory lives in
 * `os.tmpdir()` because it holds a socket, a pid file and journals that must
 * never collide between two running daemons — but an audit ledger is not
 * runtime state. It answers "why did this action run without asking me", which
 * is a question asked days later, and a temp-directory sweep must not be able
 * to erase the answer. It is `data`, not `cache` and not `state`: the rows are
 * the record, not a resumable position.
 */
export function getApprovalAuditPath(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "approval-audit.db", "data");
}

/**
 * Get the local credential proxy usage ledger path (~/.musepi/agent/proxy-audit.db).
 * Kept separate from the approval ledger so high-volume HTTP uses never drown
 * out approval decisions; rows contain no values, headers, bodies or queries.
 */
export function getProxyAuditPath(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "proxy-audit.db", "data");
}

/** Get the tiny title model cache directory (~/.musepi/agent/cache/tiny-models). */
export function getTinyModelsCacheDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, path.join("cache", "tiny-models"), "cache");
}

/** Get the document conversion cache directory (~/.musepi/agent/cache/document-conversions; XDG default: $XDG_CACHE_HOME/omp/cache/document-conversions). */
export function getDocumentConversionCacheDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, path.join("cache", "document-conversions"), "cache");
}

/** Get the sessions directory (`<agentDir>/sessions`). */
export function getSessionsDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "sessions", "data");
}

/** Get the agent archive directory (`<agentDir>/archive`); sessions and recoverable cleanup live below it. */
export function getArchiveDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "archive", "data");
}

/** Get the archived sessions directory (`<agentDir>/archive/sessions`). */
export function getArchivedSessionsDir(agentDir?: string): string {
	return path.join(getArchiveDir(agentDir), "sessions");
}

/** Get the recoverable archive for cleaned `sessions/-tmp-*` directories (`<agentDir>/archive/tmp-sessions`). */
export function getArchivedTmpSessionsDir(agentDir?: string): string {
	return path.join(getArchiveDir(agentDir), "tmp-sessions");
}

/** Get the content-addressed blob store directory (~/.musepi/agent/blobs). */
export function getBlobsDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "blobs", "data");
}

// =============================================================================
// Derived cache paths + legacy relocation
// =============================================================================

/** Derived-cache root for an agent dir (`<agentDir>/cache`; XDG cache root when active). */
export function getAgentCacheDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "cache", "cache");
}

/** Canonical workspace file-index database (`<agentDir>/cache/file-index.db`). */
export function getFileIndexDbPath(agentDir?: string): string {
	return path.join(getAgentCacheDir(agentDir), "file-index.db");
}

/** Pre-cache-dir file-index database (`<agentDir>/file-index.db`); read/migrate fallback only. */
export function getLegacyFileIndexDbPath(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "file-index.db");
}

/** Canonical partial-upload temp directory (`<agentDir>/cache/attachment-uploads`). */
export function getAttachmentUploadsDir(agentDir?: string): string {
	return path.join(getAgentCacheDir(agentDir), "attachment-uploads");
}

/**
 * Pre-cache-dir partial-upload directory: the old code placed it next to the
 * blob store (`<agentDir>/attachment-uploads`, or `$XDG_DATA_HOME/musepi/attachment-uploads`
 * under XDG data). Read/migrate fallback only.
 */
export function getLegacyAttachmentUploadsDir(agentDir?: string): string {
	return path.join(path.dirname(getBlobsDir(agentDir)), "attachment-uploads");
}

export type DerivedCacheSource = "current" | "migrated" | "new" | "rebuilt" | "legacy-fallback";

export interface DerivedCacheResolution {
	/** Path the caller must use: the canonical cache path unless `source === "legacy-fallback"`. */
	path: string;
	currentPath: string;
	legacyPath: string;
	source: DerivedCacheSource;
	/** Diagnostic when migration failed or the legacy cache was rebuilt. */
	error?: string;
}

export interface DerivedCacheDatabaseOptions {
	currentPath: string;
	legacyPath: string;
	/** Validate a staged copy of the legacy database before it is placed at `currentPath`. */
	verify?: (stagedDbPath: string) => boolean;
	/** Wait budget for another process's migration lock (default 5000 ms). */
	lockTimeoutMs?: number;
}

const DERIVED_CACHE_SIDECARS = ["-wal", "-shm", "-journal"] as const;
const DERIVED_CACHE_LOCK_SUFFIX = ".migrate-lock";
const DERIVED_CACHE_LOCK_TIMEOUT_MS = 5_000;
const DERIVED_CACHE_LOCK_STALE_MS = 60_000;

function sleepSync(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function acquireCacheMigrationLock(lockDir: string, timeoutMs: number): { acquired: boolean; unavailable?: string } {
	const deadline = Date.now() + Math.max(0, timeoutMs);
	for (;;) {
		try {
			fs.mkdirSync(path.dirname(lockDir), { recursive: true });
			fs.mkdirSync(lockDir);
			return { acquired: true };
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "EEXIST") {
				try {
					if (!fs.statSync(path.dirname(lockDir)).isDirectory()) {
						return { acquired: false, unavailable: "cache path parent is not a directory" };
					}
				} catch {
					return { acquired: false, unavailable: `cannot access migration lock parent: ${errorMessage(error)}` };
				}
			}
			if (code !== "EEXIST") {
				return { acquired: false, unavailable: `cannot create migration lock: ${errorMessage(error)}` };
			}
		}
		try {
			const stat = fs.statSync(lockDir);
			if (Date.now() - stat.mtimeMs > DERIVED_CACHE_LOCK_STALE_MS) {
				fs.rmdirSync(lockDir);
				continue;
			}
		} catch {
			// The lock vanished between mkdir and stat; retry immediately.
			continue;
		}
		if (Date.now() >= deadline) return { acquired: false };
		sleepSync(25);
	}
}

function releaseCacheMigrationLock(lockDir: string): void {
	try {
		fs.rmdirSync(lockDir);
	} catch {
		// already released / stolen after becoming stale
	}
}

function derivedCacheResolution(
	currentPath: string,
	legacyPath: string,
	pathValue: string,
	source: DerivedCacheSource,
	error?: string,
): DerivedCacheResolution {
	return {
		path: pathValue,
		currentPath,
		legacyPath,
		source,
		...(error ? { error } : {}),
	};
}

/**
 * Resolve a derived SQLite cache database with two-phase compatibility.
 *
 * - The canonical location (`currentPath`, under `cache/`) wins whenever it exists.
 * - A fresh install (`neither exists`) returns the canonical path for creation.
 * - A legacy-only database is copied (with `-wal`/`-shm`/`-journal` sidecars)
 *   to a unique staging file, validated by `verify`, then renamed into the
 *   canonical path; the legacy files are removed only after that succeeds. On a
 *   verification failure the untouched legacy file stays behind and a fresh
 *   database is created at the canonical path (`source: "rebuilt"` — safe for
 *   rebuildable caches such as the file index and model catalog).
 * - When the cache directory cannot be written or another live migration holds
 *   the lock past the wait budget, callers keep using the legacy path
 *   (`source: "legacy-fallback"`) so the app never loses the cache to an IO error.
 *
 * Callers must invoke this BEFORE opening the database, so no connection is
 * held on either path in this process; the migration lock keeps concurrent
 * processes from copying into the same target.
 */
export function resolveDerivedCacheDatabase(options: DerivedCacheDatabaseOptions): DerivedCacheResolution {
	const { currentPath, legacyPath } = options;
	if (currentPath === legacyPath) return derivedCacheResolution(currentPath, legacyPath, currentPath, "current");
	if (fs.existsSync(currentPath)) return derivedCacheResolution(currentPath, legacyPath, currentPath, "current");
	if (!fs.existsSync(legacyPath)) return derivedCacheResolution(currentPath, legacyPath, currentPath, "new");
	const lockDir = `${currentPath}${DERIVED_CACHE_LOCK_SUFFIX}`;
	const lock = acquireCacheMigrationLock(lockDir, options.lockTimeoutMs ?? DERIVED_CACHE_LOCK_TIMEOUT_MS);
	if (!lock.acquired) {
		if (fs.existsSync(currentPath)) return derivedCacheResolution(currentPath, legacyPath, currentPath, "current");
		return derivedCacheResolution(
			currentPath,
			legacyPath,
			legacyPath,
			"legacy-fallback",
			lock.unavailable ?? "another migration is in progress",
		);
	}
	const stagingDb = `${currentPath}.migrating-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
	const cleanupStaging = (): void => {
		for (const suffix of ["", ...DERIVED_CACHE_SIDECARS]) {
			try {
				fs.rmSync(`${stagingDb}${suffix}`, { force: true });
			} catch {
				// best-effort cleanup
			}
		}
	};
	const movedSidecars: string[] = [];
	try {
		if (fs.existsSync(currentPath)) return derivedCacheResolution(currentPath, legacyPath, currentPath, "current");
		fs.copyFileSync(legacyPath, stagingDb);
		for (const suffix of DERIVED_CACHE_SIDECARS) {
			if (fs.existsSync(`${legacyPath}${suffix}`)) {
				fs.copyFileSync(`${legacyPath}${suffix}`, `${stagingDb}${suffix}`);
			}
		}
		let verified = true;
		if (options.verify) {
			try {
				verified = options.verify(stagingDb) === true;
			} catch {
				verified = false;
			}
		}
		if (!verified) {
			cleanupStaging();
			return derivedCacheResolution(
				currentPath,
				legacyPath,
				currentPath,
				"rebuilt",
				"legacy cache failed verification; a fresh cache will be created at the cache location",
			);
		}
		for (const suffix of DERIVED_CACHE_SIDECARS) {
			const from = `${stagingDb}${suffix}`;
			if (!fs.existsSync(from)) continue;
			// Verification opens can create empty sidecars; only promote real ones.
			if (fs.statSync(from).size === 0) continue;
			fs.renameSync(from, `${currentPath}${suffix}`);
			movedSidecars.push(`${currentPath}${suffix}`);
		}
		fs.renameSync(stagingDb, currentPath);
		cleanupStaging();
		for (const suffix of ["", ...DERIVED_CACHE_SIDECARS]) {
			try {
				fs.unlinkSync(`${legacyPath}${suffix}`);
			} catch {
				// Another process may still hold the legacy file open (Windows);
				// keeping it is harmless — readers already prefer `currentPath`.
			}
		}
		return derivedCacheResolution(currentPath, legacyPath, currentPath, "migrated");
	} catch (error) {
		cleanupStaging();
		if (fs.existsSync(currentPath)) return derivedCacheResolution(currentPath, legacyPath, currentPath, "current");
		for (const target of movedSidecars) {
			try {
				fs.rmSync(target, { force: true });
			} catch {
				// best-effort rollback
			}
		}
		return derivedCacheResolution(currentPath, legacyPath, legacyPath, "legacy-fallback", errorMessage(error));
	} finally {
		releaseCacheMigrationLock(lockDir);
	}
}

/**
 * Resolve a derived cache directory (e.g. `attachment-uploads`) with the same
 * current-first / legacy-fallback contract as {@link resolveDerivedCacheDatabase}:
 * a legacy-only directory is moved into the cache location (copy + size check
 * when rename crosses volumes), and on failure the legacy directory keeps
 * being used.
 */
export function resolveDerivedCacheDirectory(options: {
	currentPath: string;
	legacyPath: string;
	lockTimeoutMs?: number;
}): DerivedCacheResolution {
	const { currentPath, legacyPath } = options;
	if (currentPath === legacyPath) return derivedCacheResolution(currentPath, legacyPath, currentPath, "current");
	if (fs.existsSync(currentPath)) return derivedCacheResolution(currentPath, legacyPath, currentPath, "current");
	if (!fs.existsSync(legacyPath)) return derivedCacheResolution(currentPath, legacyPath, currentPath, "new");
	const lockDir = `${currentPath}${DERIVED_CACHE_LOCK_SUFFIX}`;
	const lock = acquireCacheMigrationLock(lockDir, options.lockTimeoutMs ?? DERIVED_CACHE_LOCK_TIMEOUT_MS);
	if (!lock.acquired) {
		if (fs.existsSync(currentPath)) return derivedCacheResolution(currentPath, legacyPath, currentPath, "current");
		return derivedCacheResolution(
			currentPath,
			legacyPath,
			legacyPath,
			"legacy-fallback",
			lock.unavailable ?? "another migration is in progress",
		);
	}
	try {
		if (fs.existsSync(currentPath)) return derivedCacheResolution(currentPath, legacyPath, currentPath, "current");
		const legacyEntries = fs.readdirSync(legacyPath, { withFileTypes: true });
		if (legacyEntries.some(entry => !entry.isFile())) {
			return derivedCacheResolution(
				currentPath,
				legacyPath,
				legacyPath,
				"legacy-fallback",
				"legacy cache directory contains non-file entries",
			);
		}
		try {
			fs.mkdirSync(path.dirname(currentPath), { recursive: true });
			fs.renameSync(legacyPath, currentPath);
			return derivedCacheResolution(currentPath, legacyPath, currentPath, "migrated");
		} catch (renameError) {
			// Cross-volume rename or a sharing violation: copy, verify sizes, then drop legacy.
			fs.mkdirSync(currentPath, { recursive: true });
			let verified = true;
			try {
				for (const entry of legacyEntries) {
					const from = path.join(legacyPath, entry.name);
					const to = path.join(currentPath, entry.name);
					if (!fs.existsSync(to)) fs.copyFileSync(from, to);
				}
				for (const entry of legacyEntries) {
					const from = path.join(legacyPath, entry.name);
					const to = path.join(currentPath, entry.name);
					if (!fs.existsSync(to) || fs.statSync(to).size !== fs.statSync(from).size) {
						verified = false;
						break;
					}
				}
			} catch {
				verified = false;
			}
			if (!verified) {
				try {
					fs.rmSync(currentPath, { recursive: true, force: true });
				} catch {
					// best-effort rollback of the partial copy
				}
				return derivedCacheResolution(
					currentPath,
					legacyPath,
					legacyPath,
					"legacy-fallback",
					errorMessage(renameError),
				);
			}
			try {
				fs.rmSync(legacyPath, { recursive: true, force: true });
			} catch {
				// another process may still hold a legacy file open; the cache path is authoritative now
			}
			return derivedCacheResolution(currentPath, legacyPath, currentPath, "migrated");
		}
	} catch (error) {
		if (fs.existsSync(currentPath)) return derivedCacheResolution(currentPath, legacyPath, currentPath, "current");
		return derivedCacheResolution(currentPath, legacyPath, legacyPath, "legacy-fallback", errorMessage(error));
	} finally {
		releaseCacheMigrationLock(lockDir);
	}
}

/** Get the custom themes directory (~/.musepi/agent/themes). */
export function getCustomThemesDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "themes");
}

/** Get the tools directory (~/.musepi/agent/tools). */
export function getToolsDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "tools");
}

/** Get the slash commands directory (~/.musepi/agent/commands). */
export function getCommandsDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "commands");
}

/** Get the prompts directory (~/.musepi/agent/prompts). */
export function getPromptsDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "prompts");
}

/** Get the user-level Python modules directory (~/.musepi/agent/modules). */
export function getAgentModulesDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "modules");
}

/** Get the memories directory (~/.musepi/agent/memories). */
export function getMemoriesDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "memories", "state");
}

/** Get the terminal sessions directory (~/.musepi/agent/terminal-sessions). */
export function getTerminalSessionsDir(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "terminal-sessions", "state");
}

/** Get the crash log path (~/.musepi/agent/omp-crash.log). */
export function getCrashLogPath(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, "omp-crash.log", "state");
}

/** Get the debug log path (~/.musepi/agent/omp-debug.log). */
export function getDebugLogPath(agentDir?: string): string {
	return dirs.agentSubdir(agentDir, `${APP_NAME}-debug.log`, "state");
}

/**
 * Best-effort one-time copy of a legacy config-root file to its redirected XDG
 * location. Existing installs that enable XDG after the file was created keep
 * their data (e.g. a placeholder key whose loss would break deobfuscation of
 * persisted transcripts). The legacy file is left in place for older omp
 * versions sharing the profile.
 */
function adoptLegacyFile(legacyPath: string, targetPath: string): void {
	if (targetPath === legacyPath) return;
	try {
		if (fs.existsSync(targetPath) || !fs.existsSync(legacyPath)) return;
		fs.mkdirSync(path.dirname(targetPath), { recursive: true });
		fs.copyFileSync(legacyPath, targetPath, fs.constants.COPYFILE_EXCL);
	} catch {
		// Opportunistic: a copy race or unwritable XDG dir falls back to a fresh
		// file at the new path — the pre-adoption behavior.
	}
}

/** Get the secret placeholder key path (~/.musepi/agent/secret-placeholder.key; XDG default: $XDG_STATE_HOME/omp/secret-placeholder.key). Adopts a legacy key on first XDG resolution. */
export function getSecretPlaceholderKeyPath(): string {
	const keyPath = dirs.agentSubdir(undefined, "secret-placeholder.key", "state");
	adoptLegacyFile(path.join(dirs.agentDir, "secret-placeholder.key"), keyPath);
	return keyPath;
}

/** Get the daemon runtime directory for a project (~/.musepi/run/daemons/<hash>; XDG default: $XDG_STATE_HOME/omp/run/daemons/<hash>). */
export function getDaemonRuntimeDir(projectDir: string): string {
	const key = Bun.hash.wyhash(path.resolve(projectDir)).toString(16).padStart(16, "0");
	return dirs.rootSubdir(path.join("run", "daemons", key), "state");
}

/** Get the provider in-flight root directory (~/.musepi/run/provider-inflight; XDG default: $XDG_STATE_HOME/omp/run/provider-inflight). */
/** Get a profile-independent runtime directory for a machine-global daemon service. */
export function getGlobalDaemonRuntimeDir(service: string): string {
	if (!/^[a-z0-9][a-z0-9._-]*$/i.test(service)) {
		throw new Error(`Invalid global daemon service name: ${JSON.stringify(service)}`);
	}
	return path.join(getBaseConfigRoot(), "run", "daemons", "global", service);
}

export function getProviderInFlightRoot(): string {
	return dirs.rootSubdir(path.join("run", "provider-inflight"), "state");
}

/** Get the marketplaces registry path (~/.musepi/marketplaces.json; XDG default: $XDG_DATA_HOME/omp/marketplaces.json). Adopts a legacy registry on first XDG resolution. */
export function getMarketplacesRegistryPath(): string {
	const registryPath = dirs.rootSubdir("marketplaces.json", "data");
	adoptLegacyFile(path.join(dirs.configRoot, "marketplaces.json"), registryPath);
	return registryPath;
}

// =============================================================================
// Project subdirectories (.musepi/*)
// =============================================================================

/** Get the project-level Python modules directory (.musepi/modules). */
export function getProjectModulesDir(cwd: string = getProjectDir()): string {
	return path.join(getProjectAgentDir(cwd), "modules");
}

/** Get the project-level prompts directory (.musepi/prompts). */
export function getProjectPromptsDir(cwd: string = getProjectDir()): string {
	return path.join(getProjectAgentDir(cwd), "prompts");
}

/** Get the project-level plugin overrides path (.musepi/plugin-overrides.json). */
export function getProjectPluginOverridesPath(cwd: string = getProjectDir()): string {
	return path.join(getProjectAgentDir(cwd), "plugin-overrides.json");
}

// =============================================================================
// MCP config paths
// =============================================================================

/** Get the primary MCP config file path (first candidate). */
export function getMCPConfigPath(scope: "user" | "project", cwd: string = getProjectDir()): string {
	if (scope === "user") {
		return path.join(getAgentDir(), "mcp.json");
	}
	return path.join(getProjectAgentDir(cwd), "mcp.json");
}

/** Get the SSH config file path. */
export function getSSHConfigPath(scope: "user" | "project", cwd: string = getProjectDir()): string {
	if (scope === "user") {
		return path.join(getAgentDir(), "ssh.json");
	}
	return path.join(getProjectAgentDir(cwd), "ssh.json");
}

// =============================================================================
// Install identity
// =============================================================================

let cachedInstallId: string | null = null;

const INSTALL_ID_FILE = "install-id";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Persistent per-install UUID stored at `~/.musepi/install-id`.
 *
 * Generated lazily on first call and persisted with `O_CREAT|O_EXCL` so
 * concurrent first-call races don't clobber each other (loser re-reads the
 * winner's id). Survives independently of agent state: deleting
 * `~/.musepi/agent/` does not regenerate it. Server-side dedup for grievance
 * pushes (and similar telemetry) keys on this id.
 *
 * Anchored to the base config root (`~/.musepi/install-id`) regardless of the
 * active profile: install identity is per-install, not per-profile, so every
 * profile shares one id and the global cache stays correct no matter the
 * profile / `getInstallId` call order.
 */
export function getInstallId(): string {
	if (cachedInstallId) return cachedInstallId;
	const filePath = path.join(getBaseConfigRoot(), INSTALL_ID_FILE);

	let observedInvalid = false;
	try {
		const existing = fs.readFileSync(filePath, "utf8").trim();
		if (UUID_RE.test(existing)) {
			cachedInstallId = existing;
			return existing;
		}
		// File present but unparseable — fall through and overwrite below.
		observedInvalid = existing.length > 0;
	} catch {}

	const next = crypto.randomUUID();
	try {
		fs.mkdirSync(path.dirname(filePath), { recursive: true });
		// If we already saw garbage in the file, unlink first so O_EXCL doesn't
		// trip on it. Ignored if the unlink races against another writer.
		if (observedInvalid) {
			try {
				fs.unlinkSync(filePath);
			} catch {}
		}
		const fd = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
		try {
			fs.writeSync(fd, `${next}\n`);
		} finally {
			fs.closeSync(fd);
		}
	} catch (err) {
		// Lost the create race — re-read whatever the winner wrote.
		if ((err as NodeJS.ErrnoException).code === "EEXIST") {
			try {
				const existing = fs.readFileSync(filePath, "utf8").trim();
				if (UUID_RE.test(existing)) {
					cachedInstallId = existing;
					return existing;
				}
			} catch {}
		}
		// Any other failure: keep the generated id in-memory so the rest of
		// this process has a stable value; future processes will retry.
	}

	cachedInstallId = next;
	return next;
}

/** Test-only: clear cached install id. Never call from production code. */
export function __resetInstallIdCacheForTests(): void {
	cachedInstallId = null;
}

/** Get the machine-shared mnemopi embedding server runtime directory. */
export function getMnemopiEmbedRuntimeDir(): string {
	return dirs.rootSubdir("run/mnemopi-embed", "state");
}
