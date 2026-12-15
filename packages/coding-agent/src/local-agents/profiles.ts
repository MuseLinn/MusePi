/**
 * Per-CLI named account profiles (dsbot `ProfileForm` / engines profile
 * caliber, W338).
 *
 * A profile is a second account of the same CLI, isolated by pointing the
 * CLI at its own config directory: route `local:<engineId>@<profileId>`,
 * spawn env per kind (dsbot `profileEnvFor`), credential files under the
 * profile dir. Only CLIs with a real isolation seam get profiles —
 * claude (`CLAUDE_CONFIG_DIR`), codex (`CODEX_HOME`), grok (`GROK_HOME`),
 * devin (APPDATA/XDG bundles), cursor (non-darwin store forcing), and
 * antigravity (`--gemini-dir` spawn args + file-token storage) — the
 * exact `supportsProfiles` set dsbot gates on. Everything else stays
 * route-only with no profile creation offered.
 *
 * Storage rides the settings surface (`localAgents.profiles` in
 * settings.json), same store as custom agents. Deleting a profile only
 * unregisters it — the user's config directory contents are never
 * touched (enforced by the delete guard in the service + by never
 * writing into a user-supplied directory at registration time).
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface LocalAgentProfile {
	/** Profile id slug (`^[a-z0-9][a-z0-9_-]{0,31}$`), unique per engine. */
	id: string;
	/** Base builtin engine id (never a custom id — customs have no isolation seam). */
	engineId: string;
	/** Display name the user picked ("Work"). */
	name: string;
	/** Absolute config directory this account lives in. */
	configDir: string;
}

export const PROFILE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function isValidProfileId(id: string): boolean {
	return PROFILE_ID_RE.test(id);
}

/** Slugify an account name into a profile id (dsbot `slugifyProfileId`). */
export function slugifyProfileId(name: string): string {
	const slug = name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^[-_]+|[-_]+$/g, "")
		.slice(0, 32);
	return slug || "account";
}

/** Split a `local:` engine segment (`claude`, `claude@work`) into parts. */
export function parseProfileEngineRef(engineRef: string): { engineId: string; profileId?: string } {
	const at = engineRef.indexOf("@");
	if (at <= 0) return { engineId: engineRef };
	return { engineId: engineRef.slice(0, at), profileId: engineRef.slice(at + 1) || undefined };
}

const ISOLATION_ENV_KEYS: Readonly<Record<string, string>> = {
	claude: "CLAUDE_CONFIG_DIR",
	codex: "CODEX_HOME",
	grok: "GROK_HOME",
};

/** Whether this engine may carry named accounts on this platform
 *  (dsbot `supportsProfiles`: a profile env key exists, or documented
 *  argument isolation for antigravity; cursor cannot isolate on darwin). */
export function supportsProfiles(engineId: string, platform: NodeJS.Platform = process.platform): boolean {
	if (engineId === "cursor") return platform !== "darwin";
	return engineId in ISOLATION_ENV_KEYS || engineId === "devin" || engineId === "antigravity";
}

/** Default config dir for a minted profile:
 *  `<configRoot>/local-agent-profiles/<engineId>-<profileId>`. */
export function defaultProfileDir(configRoot: string, engineId: string, profileId: string): string {
	return path.join(configRoot, "local-agent-profiles", `${engineId}-${profileId}`);
}

/** The global (unprofiled) config dirs a user-supplied profile dir must
 *  not simply re-point at — registering the live global dir as a profile
 *  would alias two accounts onto one credential store. */
function globalConfigDirs(engineId: string, home: string, platform: NodeJS.Platform): string[] {
	const home2 = home;
	switch (engineId) {
		case "claude":
			return [path.join(home2, ".claude")];
		case "codex":
			return [path.join(home2, ".codex")];
		case "grok":
			return [path.join(home2, ".grok")];
		case "devin":
			return platform === "win32"
				? [path.join(home2, "AppData", "Roaming", "devin")]
				: [path.join(home2, ".local", "share", "devin")];
		case "cursor":
			return platform === "darwin"
				? [path.join(home2, ".cursor")]
				: platform === "win32"
					? [path.join(home2, "AppData", "Roaming", "Cursor")]
					: [path.join(home2, ".config", "cursor")];
		case "antigravity":
			return [path.join(home2, ".gemini")];
		default:
			return [];
	}
}

function canonicalDir(dir: string): string {
	try {
		return fs.realpathSync(dir);
	} catch {
		return path.resolve(dir);
	}
}

/**
 * Validate + normalize a profile upsert. Throws with a field-named reason
 * (the write route refuses; nothing is persisted half-way).
 * `deps.dirStatus` is injectable for tests; production defaults to fs.
 */
export function validateProfileInput(
	input: { engineId?: unknown; name?: unknown; configDir?: unknown; id?: unknown },
	existing: readonly LocalAgentProfile[],
	deps: {
		configRoot: string;
		homeDir?: string;
		platform?: NodeJS.Platform;
		dirStatus?: (dir: string) => "missing" | "not-directory" | "unwritable" | "ok";
	} = { configRoot: os.homedir() },
): LocalAgentProfile {
	const platform = deps.platform ?? process.platform;
	const engineId = typeof input.engineId === "string" ? input.engineId.trim() : "";
	if (!engineId) throw new Error("profile engineId is required");
	if (!supportsProfiles(engineId, platform)) {
		throw new Error(`${engineId} does not support isolated account profiles`);
	}
	const name = typeof input.name === "string" ? input.name.trim() : "";
	if (!name) throw new Error("profile name is required");
	if (name.length > 32) throw new Error("profile name is at most 32 characters");
	let profileId = typeof input.id === "string" && input.id.trim() ? input.id.trim().toLowerCase() : "";
	if (!profileId) profileId = slugifyProfileId(name);
	if (!isValidProfileId(profileId)) {
		throw new Error(`profile id "${profileId}" must match ^[a-z0-9][a-z0-9_-]{0,31}$`);
	}
	const home = deps.homeDir ?? os.homedir();
	let configDir: string;
	const rawDir = typeof input.configDir === "string" ? input.configDir.trim() : "";
	if (rawDir) {
		if (/[\u0000-\u001f\u007f]/.test(rawDir)) throw new Error("profile configDir contains control characters");
		const expanded =
			rawDir === "~" || rawDir.startsWith("~/") || rawDir.startsWith("~\\")
				? path.join(home, rawDir.slice(2))
				: rawDir;
		if (!path.isAbsolute(expanded)) throw new Error("profile configDir must be an absolute path");
		configDir = path.resolve(expanded);
		const status =
			deps.dirStatus?.(configDir) ??
			(() => {
				try {
					if (!fs.statSync(configDir).isDirectory()) return "not-directory" as const;
				} catch {
					return "missing" as const;
				}
				try {
					fs.accessSync(configDir, fs.constants.W_OK);
					return "ok" as const;
				} catch {
					return "unwritable" as const;
				}
			})();
		if (status === "missing") throw new Error(`profile configDir does not exist: ${configDir}`);
		if (status === "not-directory") throw new Error(`profile configDir is not a directory: ${configDir}`);
		if (status === "unwritable") throw new Error(`profile configDir is not writable: ${configDir}`);
		const canonical = canonicalDir(configDir);
		for (const global of globalConfigDirs(engineId, home, platform)) {
			if (canonical === canonicalDir(global)) {
				throw new Error(`profile configDir cannot be ${engineId}'s default global directory`);
			}
		}
	} else {
		configDir = defaultProfileDir(deps.configRoot, engineId, profileId);
	}
	for (const other of existing) {
		if (other.engineId === engineId && other.id === profileId) {
			throw new Error(`profile "${profileId}" already exists for ${engineId}`);
		}
		if (canonicalDir(other.configDir) === canonicalDir(configDir)) {
			throw new Error(`profile configDir is already used by profile "${other.id}"`);
		}
	}
	return { id: profileId, engineId, name, configDir };
}

/** Read-back whitelist (sanitize): invalid entries drop, never fatal. */
export function sanitizeLocalAgentProfiles(raw: unknown): LocalAgentProfile[] {
	if (!Array.isArray(raw)) return [];
	const out: LocalAgentProfile[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const record = item as Record<string, unknown>;
		const id = typeof record.id === "string" ? record.id : "";
		const engineId = typeof record.engineId === "string" ? record.engineId : "";
		const name = typeof record.name === "string" ? record.name.trim() : "";
		const configDir = typeof record.configDir === "string" ? record.configDir : "";
		if (!isValidProfileId(id) || !engineId || !name || !path.isAbsolute(configDir)) continue;
		const key = `${engineId}@${id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ id, engineId, name, configDir });
	}
	return out;
}

/**
 * Isolation env for spawning this engine against a profile config dir
 * (dsbot `profileEnvFor` shapes; managed keys win over any inherited
 * values). Returns {} for engines without an env seam.
 */
export function profileEnvFor(
	engineId: string,
	configDir: string,
	platform: NodeJS.Platform = process.platform,
): Record<string, string> {
	if (!configDir) return {};
	if (engineId === "devin") {
		return platform === "win32"
			? { APPDATA: path.join(configDir, "roaming"), LOCALAPPDATA: path.join(configDir, "local") }
			: {
					XDG_DATA_HOME: path.join(configDir, "data"),
					XDG_CONFIG_HOME: path.join(configDir, "config"),
					XDG_CACHE_HOME: path.join(configDir, "cache"),
				};
	}
	if (engineId === "cursor") {
		return platform === "win32"
			? {
					APPDATA: path.join(configDir, "roaming"),
					CURSOR_CONFIG_DIR: configDir,
					CURSOR_DATA_DIR: configDir,
					AGENT_CLI_CREDENTIAL_STORE: "file",
				}
			: {
					XDG_CONFIG_HOME: path.join(configDir, "config"),
					CURSOR_CONFIG_DIR: configDir,
					CURSOR_DATA_DIR: configDir,
					AGENT_CLI_CREDENTIAL_STORE: "file",
				};
	}
	if (engineId === "antigravity") {
		return { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" };
	}
	const key = ISOLATION_ENV_KEYS[engineId];
	return key ? { [key]: configDir } : {};
}

/** Spawn-arg override for profiled engines whose isolation is by flag
 *  rather than env (antigravity's `--gemini-dir`); undefined = keep the
 *  registry args. */
export function profileSpawnArgs(
	engineId: string,
	configDir: string,
	baseArgs: readonly string[] | undefined,
): readonly string[] | undefined {
	if (engineId === "antigravity" && configDir) {
		return ["acp", "--gemini-dir", configDir, "--app-data-dir", "antigravity-acp"];
	}
	return baseArgs;
}

/** Absolute credential files a profiled engine's sign-in probe checks
 *  (the profile-dir counterparts of the registry's home-relative paths).
 *  Antigravity's global account lives in the OS keyring; profiled file
 *  tokens land under the profile's app-data dir. */
export function profileCredentialFiles(
	engineId: string,
	configDir: string,
	platform: NodeJS.Platform = process.platform,
): string[] {
	switch (engineId) {
		case "claude":
			return [path.join(configDir, ".credentials.json")];
		case "codex":
			return [path.join(configDir, "auth.json")];
		case "grok":
			return [path.join(configDir, "auth.json")];
		case "devin":
			return platform === "win32"
				? [path.join(configDir, "roaming", "devin", "credentials.toml")]
				: [path.join(configDir, "data", "devin", "credentials.toml")];
		case "cursor":
			return platform === "win32"
				? [path.join(configDir, "roaming", "Cursor", "auth.json"), path.join(configDir, "auth.json")]
				: [path.join(configDir, "config", "cursor", "auth.json"), path.join(configDir, "auth.json")];
		case "antigravity":
			return [
				path.join(configDir, "antigravity-acp", "antigravity-oauth-token"),
				path.join(configDir, "antigravity-acp", "acp_token.json"),
			];
		default:
			return [];
	}
}
