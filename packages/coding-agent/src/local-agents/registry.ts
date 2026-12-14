/**
 * Built-in local coding-agent registry (DS-Bot `engines.js` parity, detection
 * half only — driving is a later phase).
 *
 * Each entry names a CLI the daemon detects on this machine: the real
 * executable name, the `--version` probe, and credential-file probes for the
 * sign-in tripwire. Entries were verified against the vendors' CLIs as
 * installed (version output shapes below are the evidence); an entry whose
 * probe could not be verified is marked `probe: "none"` / unknown sign-in
 * rather than inventing a command. `kind` registers what phase two may
 * drive: `acp` agents speak the Agent Client Protocol over stdio; `codex`
 * and `claude` need their own drivers (app-server / stream-json) and are
 * registered here for detection only.
 *
 * Sign-in detection is deliberate about its limits: `signedIn` reports the
 * existence of the CLI's own credential state (its auth file), which the
 * vendors write on sign-in. A stale file can outlive a revoked login —
 * the three-state result (`signedIn: true | false | null`) keeps "unknown"
 * distinct from "signed out" precisely for that reason.
 */

export type LocalAgentKind = "acp" | "codex" | "claude";

export interface LocalAgentEngine {
	/** Engine id (dsbot `local-` route prefix minus the prefix). */
	id: string;
	/** Display name. */
	name: string;
	kind: LocalAgentKind;
	/** Executable name to resolve through the three-way search. */
	command: string;
	/** Extra args for the version probe (`--version` by default). */
	versionArgs?: readonly string[];
	/** CLI subcommand that lists concrete model ids (acp kinds whose CLI
	 *  ships one, e.g. antigravity's `models`). Absent = no command probe;
	 *  the picker falls back to the CLI-default row. */
	modelsArgs?: readonly string[];
	/** Home-relative credential files; any existing file reads as signed in. */
	credentialPaths?: readonly string[];
	/** Common per-user install locations (besides PATH and the login shell). */
	installHints?: readonly string[];
	notes?: string;
}

export const BUILTIN_LOCAL_AGENTS: readonly LocalAgentEngine[] = [
	{
		id: "claude",
		name: "Claude Code",
		kind: "claude",
		command: "claude",
		// `claude --version` → "2.1.340 (Claude Code)".
		credentialPaths: [".claude/.credentials.json"],
		installHints: [".local/bin"],
	},
	{
		id: "codex",
		name: "Codex",
		kind: "codex",
		command: "codex",
		// `codex --version` → "codex-cli 0.x.y".
		credentialPaths: [".codex/auth.json"],
		// The desktop app's own layout (probed on this machine: ~/.codex holds
		// config/sessions but no CLI binary — the app-server ships with the
		// desktop bundle, not as a PATH command).
		installHints: [".local/bin", "AppData/Local/OpenAI/Codex/bin", ".codex/bin"],
		notes: "Driven over `codex app-server --stdio` when the CLI is installed; the desktop app's ~/.codex directory alone is not an executable.",
	},
	{
		id: "copilot",
		name: "Muse",
		kind: "acp",
		command: "copilot",
		// The VS Code shim prints its install hint when the real CLI is absent.
		credentialPaths: [".copilot/config.json"],
		installHints: [],
	},
	{
		id: "antigravity",
		name: "Antigravity",
		kind: "acp",
		command: "agy",
		// `agy --version` → "1.5.25". The vendor renamed the binary (agy);
		// `antigravity` as a command name was not verified anywhere reliable.
		credentialPaths: [],
		installHints: ["AppData/Local/agy/bin"],
		// `agy models` lists the same concrete ids the ACP session advertises;
		// the probe merges this with the session-advertised list when present.
		modelsArgs: ["models"],
		notes: "Credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		command: "opencode",
		// `opencode --version` → "opencode v2.4.6".
		credentialPaths: [".local/share/opencode/auth.json"],
		installHints: [],
	},
	{
		id: "kimi",
		name: "Kimi Code",
		kind: "acp",
		command: "kimi",
		// `kimi --version` → "2.5.3".
		credentialPaths: [".kimi-code/config.toml", ".kimi/credentials.json"],
		installHints: [".kimi-code/bin"],
		notes: "Two probe roots kept: the binary installs under .kimi-code/bin while older layouts used .kimi/.",
	},
	{
		id: "codebuddy",
		name: "CodeBuddy",
		kind: "acp",
		command: "codebuddy",
		// `codebuddy --version` → "2.189.0".
		credentialPaths: [".codebuddy/auth.json"],
		installHints: [],
		notes: "Credential path is the documented ~/.codebuddy layout; unverified in this environment.",
	},
];

export function builtinLocalAgent(id: string): LocalAgentEngine | undefined {
	return BUILTIN_LOCAL_AGENTS.find(engine => engine.id === id);
}
