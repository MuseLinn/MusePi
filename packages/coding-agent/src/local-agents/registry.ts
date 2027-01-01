/**
 * Built-in local coding-agent registry (DS-Bot `engines.js` / AGENT_BADGES
 * parity: the same 24 CLIs, absorbed as registry shape + test caliber —
 * drivers stay our own three lines: ACP, Codex app-server, Claude
 * stream-json).
 *
 * Each entry names a CLI the daemon detects on this machine: the real
 * executable name, the `--version` probe, and credential-file probes for
 * the sign-in tripwire. `driver` is the driving attribution per entry:
 * `native` (claude/codex own drivers), `acp` (every long-tail CLI rides
 * the one ACP seam with its ACP server-mode `args`), or `none`
 * (detection/display only — binding refuses). Entries verified against a
 * real binary on this machine say so; the rest carry their probe layouts
 * from the vendors' documented homes and are marked unverified rather
 * than invented.
 *
 * Sign-in detection is deliberate about its limits: `signedIn` reports the
 * existence of the CLI's own credential state (its auth file), which the
 * vendors write on sign-in. A stale file can outlive a revoked login —
 * the three-state result (`signedIn: true | false | null`) keeps "unknown"
 * distinct from "signed out" precisely for that reason. Where the file
 * probe misses, entries that declare `loginArgs` fall back to the CLI's
 * own status command (dsbot `signedIn.args` caliber: claude/codex/devin/
 * cursor) — only an explicit verdict counts, never a bare failure.
 */

export type LocalAgentKind = "acp" | "codex" | "claude";

/** Which driver line drives an entry: its own native protocol, the shared
 *  ACP seam, or none (detection/display only, binding refuses). */
export type LocalAgentDriver = "acp" | "native" | "none";

/** Badge ink as one of OUR design tokens (never a copied palette);
 *  the client maps the name to its token variable. */
export type AgentBadgeInk = "accent" | "success" | "warning" | "danger" | "muted";

/** Two-letter monogram + token ink (dsbot AGENT_BADGES field shape). */
export interface AgentBadge {
	glyph: string;
	ink: AgentBadgeInk;
}

/** Where upstream releases are published for version checking. */
export type LocalAgentReleaseSource =
	| { kind: "npm"; package: string; formerPackages?: readonly string[] }
	| { kind: "github"; repo: string; tagPrefix?: string }
	| { kind: "claude" }
	| { kind: "agy" };

/** How a CLI can be installed (managed isolated prefix and/or copyable shell command). */
export interface LocalAgentInstallSpec {
	managed?: { kind: "npm"; package: string; bin?: string };
	commands?: Partial<Record<"win32" | "darwin" | "linux", string>>;
	docsUrl?: string;
}

export interface LocalAgentEngine {
	/** Engine id (dsbot `local-` route prefix minus the prefix). */
	id: string;
	/** Display name. */
	name: string;
	kind: LocalAgentKind;
	/** Driving attribution: native (own protocol driver), acp (shared ACP
	 *  seam), or none (detection/display only — binding refuses). */
	driver: LocalAgentDriver;
	/** Monogram badge (glyph + our ink token) for picker/pane rows. */
	badge: AgentBadge;
	/** Executable name to resolve through the three-way search. */
	command: string;
	/** ACP server-mode spawn args for the shared driver (acp entries).
	 *  Native entries leave this unset — their drivers insert their own
	 *  protocol flags. */
	args?: readonly string[];
	/** Default launch env merged under profile/user overrides (e.g. OpenCode 1.x question-tool guard). */
	env?: Readonly<Record<string, string>>;
	/** Extra args for the version probe (`--version` by default). */
	versionArgs?: readonly string[];
	/** CLI subcommand that lists concrete model ids (acp kinds whose CLI
	 *  ships one, e.g. antigravity's `models`). Absent = no command probe;
	 *  the picker falls back to the CLI-default row. */
	modelsArgs?: readonly string[];
	/** Login-state subcommand run when the credential-file probe misses
	 *  (e.g. claude's `auth status`, whose JSON verdict covers stores the
	 *  file probe cannot see — the OS credential manager). Absent = file
	 *  probe only. Only an explicit signed-in/signed-out verdict from the
	 *  command overrides the file result; anything else reads unknown. */
	loginArgs?: readonly string[];
	/** OpenCode 2.x login probe (dsbot `openCodeAuth`): the `opencode.db`
	 *  `credential` table speaks for 2.x installs; the v1 `auth.json` is read
	 *  only when the database is 1.x (no `credential` table) or absent. */
	openCodeAuth?: boolean;
	/** Antigravity login probe (dsbot keyring chain): OS credential store
	 *  (macOS Keychain / Windows Credential Manager `gemini:antigravity`)
	 *  first, then the file-backed token stores under `~/.gemini`. */
	antigravityAuth?: boolean;
	/** Copyable one-line sign-in command (dsbot `engines.js` `signIn`
	 *  verbatim, qualified per engine): the picker/pane copy button puts
	 *  exactly this on the clipboard for the user to run in a terminal.
	 *  Absent = no safe one-line form, and the copy affordance is not
	 *  rendered (fail-closed, dsbot `signInFor` caliber). */
	signIn?: string;
	/** Home-relative credential files; any existing file reads as signed in. */
	credentialPaths?: readonly string[];
	/** Common per-user install locations (besides PATH and the login shell). */
	installHints?: readonly string[];
	/** Opt-in process pooling across concurrent sessions with identical launch keys.
	 *  Only set true after verifying the CLI supports multiplexed `session/new`. */
	sharedServer?: boolean;
	/** Upstream release feed used by CLI version checks. */
	release?: LocalAgentReleaseSource;
	/** Native self-update subcommand (e.g. `["update"]`, `["upgrade"]`). */
	selfUpdateArgs?: readonly string[];
	/** Minimum installed version required before `selfUpdateArgs` is safe to invoke. */
	selfUpdateMinVersion?: string;
	/** WinGet package id when distributed via WinGet (emits safe manual upgrade). */
	wingetId?: string;
	/** Homebrew cask/formula names when applicable. */
	homebrew?: { casks?: readonly string[]; formulae?: readonly string[] };
	/** Managed one-click install descriptor and copyable platform install commands. */
	install?: LocalAgentInstallSpec;
	notes?: string;
}

export const BUILTIN_LOCAL_AGENTS: readonly LocalAgentEngine[] = [
	{
		id: "claude",
		name: "Claude Code",
		kind: "claude",
		driver: "native",
		badge: { glyph: "CC", ink: "accent" },
		command: "claude",
		signIn: "claude",
		// `claude --version` → "2.1.340 (Claude Code)" (verified on this machine).
		// `claude auth status` prints JSON with `loggedIn` (verified: exit 0,
		// `{"loggedIn": true, ...}` while no credential file exists — Windows
		// keeps the token in the OS credential manager).
		loginArgs: ["auth", "status"],
		credentialPaths: [".claude/.credentials.json"],
		installHints: [".local/bin"],
		release: { kind: "claude" },
		selfUpdateArgs: ["update"],
		wingetId: "Anthropic.ClaudeCode",
		homebrew: { casks: ["claude-code", "claude-code@latest"] },
		install: {
			managed: { kind: "npm", package: "@anthropic-ai/claude-code", bin: "claude" },
			commands: {
				darwin: "curl -fsSL https://claude.ai/install.sh | bash",
				linux: "curl -fsSL https://claude.ai/install.sh | bash",
				win32: 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"',
			},
			docsUrl: "https://docs.anthropic.com/en/docs/claude-code",
		},
	},
	{
		id: "codex",
		name: "Codex",
		kind: "codex",
		driver: "native",
		badge: { glyph: "CX", ink: "success" },
		command: "codex",
		signIn: "codex login",
		// `codex --version` → "codex-cli 0.x.y".
		// `login status` is dsbot's signed-in command for codex; unverified
		// here (no codex binary on this machine).
		loginArgs: ["login", "status"],
		credentialPaths: [".codex/auth.json"],
		// The desktop app's own layout (probed on this machine: ~/.codex holds
		// config/sessions but no CLI binary — the app-server ships with the
		// desktop bundle, not as a PATH command).
		installHints: [".local/bin", "AppData/Local/OpenAI/Codex/bin", ".codex/bin"],
		release: { kind: "github", repo: "openai/codex", tagPrefix: "rust-v" },
		selfUpdateArgs: ["update"],
		selfUpdateMinVersion: "0.126.0",
		wingetId: "OpenAI.Codex",
		homebrew: { casks: ["codex"] },
		install: {
			managed: { kind: "npm", package: "@openai/codex", bin: "codex" },
			commands: {
				darwin: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
				linux: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
				win32: 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://chatgpt.com/codex/install.ps1 | iex"',
			},
			docsUrl: "https://github.com/openai/codex",
		},
		notes: "Driven over `codex app-server --stdio` when the CLI is installed; the desktop app's ~/.codex directory alone is not an executable.",
	},
	{
		id: "devin",
		name: "Devin CLI",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "DV", ink: "accent" },
		command: "devin",
		signIn: "devin auth login",
		args: ["acp"],
		// Documented layouts (unverified here): %APPDATA%\devin\credentials.toml
		// on Windows, ~/.local/share/devin/credentials.toml elsewhere.
		// `auth status` is dsbot's signed-in command for devin (it can be slow
		// offline — the probe timeout keeps it inconclusive rather than wrong).
		loginArgs: ["auth", "status"],
		credentialPaths: ["AppData/Roaming/devin/credentials.toml", ".local/share/devin/credentials.toml"],
		installHints: [],
		homebrew: { casks: ["devin-cli"] },
		install: {
			commands: {
				darwin: "curl -fsSL https://cli.devin.ai/install.sh | bash",
				linux: "curl -fsSL https://cli.devin.ai/install.sh | bash",
				win32: 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://cli.devin.ai/install.ps1 | iex"',
			},
			docsUrl: "https://docs.devin.ai/cli",
		},
		notes: "Probe layout unverified on this machine.",
	},
	{
		id: "cursor",
		name: "Cursor CLI",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "CU", ink: "accent" },
		command: "cursor-agent",
		signIn: "cursor-agent login",
		args: ["acp"],
		// `status` is dsbot's signed-in command for cursor-agent (it validates
		// over the network and can take seconds — probe timeout applies).
		loginArgs: ["status"],
		credentialPaths: [".cursor/auth.json", "AppData/Roaming/Cursor/auth.json", ".config/cursor/auth.json"],
		installHints: [],
		install: {
			commands: {
				darwin: "curl https://cursor.com/install -fsS | bash",
				linux: "curl https://cursor.com/install -fsS | bash",
			},
			docsUrl: "https://cursor.com/docs/cli/overview",
		},
		notes: "Probe layout unverified on this machine.",
	},
	{
		id: "copilot",
		name: "Muse",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "GH", ink: "muted" },
		command: "copilot",
		signIn: "copilot",
		args: ["--acp"],
		// The VS Code shim prints its install hint when the real CLI is absent.
		credentialPaths: [".copilot/config.json"],
		installHints: [],
		release: { kind: "npm", package: "@github/copilot" },
		selfUpdateArgs: ["update"],
		install: {
			managed: { kind: "npm", package: "@github/copilot", bin: "copilot" },
			commands: {
				darwin: "curl -fsSL https://gh.io/copilot-install | bash",
				linux: "curl -fsSL https://gh.io/copilot-install | bash",
				win32: "npm install -g @github/copilot",
			},
			docsUrl: "https://docs.github.com/en/copilot/how-tos/copilot-cli",
		},
	},
	{
		id: "gemini",
		name: "Gemini CLI",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "GM", ink: "warning" },
		command: "gemini",
		signIn: "gemini",
		args: ["--acp"],
		credentialPaths: [".gemini/oauth_creds.json"],
		installHints: [],
		release: { kind: "npm", package: "@google/gemini-cli" },
		install: {
			managed: { kind: "npm", package: "@google/gemini-cli", bin: "gemini" },
			commands: {
				darwin: "npm install -g @google/gemini-cli",
				linux: "npm install -g @google/gemini-cli",
				win32: "npm install -g @google/gemini-cli",
			},
			docsUrl: "https://github.com/google-gemini/gemini-cli",
		},
		notes: "Probe layout unverified on this machine.",
	},
	{
		id: "antigravity",
		name: "Antigravity",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "AG", ink: "accent" },
		command: "agy",
		signIn: "agy acp --login",
		args: ["acp"],
		// `agy --version` → "1.5.25" (verified). The vendor renamed the binary
		// (agy); `antigravity` as a command name was not verified anywhere reliable.
		// dsbot's signedIn chain: macOS Keychain `gemini`/`antigravity`, Windows
		// Credential Manager `gemini:antigravity`, then the token files under
		// `~/.gemini/antigravity-cli` / `~/.gemini/antigravity-acp`.
		antigravityAuth: true,
		installHints: ["AppData/Local/agy/bin"],
		// `agy models` lists the same concrete ids the ACP session advertises;
		// one model per line: `<id>\t<display name>`.
		modelsArgs: ["models"],
		release: { kind: "agy" },
		selfUpdateArgs: ["update"],
		install: {
			commands: {
				darwin: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
				linux: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
				win32: 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://antigravity.google/cli/install.ps1 | iex"',
			},
			docsUrl: "https://github.com/agentclientprotocol/registry/tree/main/antigravity-acp",
		},
		notes: "Sign-in from the OS credential store, then the antigravity token files.",
	},
	{
		id: "opencode",
		name: "OpenCode",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "OC", ink: "accent" },
		command: "opencode",
		signIn: "opencode auth login",
		args: ["acp"],
		// 1.x cannot answer ACP question prompts; 2.x ignores this guard and
		// negotiates form elicitation support normally.
		env: { OPENCODE_CLIENT: "acp", OPENCODE_ENABLE_QUESTION_TOOL: "false" },
		// `opencode --version` → "opencode v2.4.6" (verified).
		// 2.x keeps its login in `<data dir>/opencode.db` table `credential`
		// (dsbot probeOpenCodeAuth); only 1.x databases/absent DBs fall back to
		// the v1 `auth.json` leftover.
		openCodeAuth: true,
		modelsArgs: ["models"],
		// Verified live against opencode v2.4.6: concurrent session/new calls
		// multiplex cleanly over one `opencode acp` stdio process.
		sharedServer: true,
		installHints: [],
		release: { kind: "npm", package: "@opencode/cli", formerPackages: ["opencode-ai"] },
		selfUpdateArgs: ["upgrade"],
		homebrew: { formulae: ["opencode"] },
		install: {
			managed: { kind: "npm", package: "@opencode/cli", bin: "opencode" },
			commands: {
				darwin: "curl -fsSL https://opencode.ai/install | bash",
				linux: "curl -fsSL https://opencode.ai/install | bash",
				win32: "npm install -g @opencode/cli",
			},
			docsUrl: "https://opencode.ai/docs/",
		},
	},
	{
		id: "cline",
		name: "Cline",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "CL", ink: "accent" },
		command: "cline",
		signIn: "cline auth",
		args: ["--acp"],
		credentialPaths: [],
		installHints: [],
		release: { kind: "npm", package: "cline" },
		install: {
			managed: { kind: "npm", package: "cline", bin: "cline" },
			commands: {
				darwin: "npm install -g cline",
				linux: "npm install -g cline",
				win32: "npm install -g cline",
			},
			docsUrl: "https://docs.cline.bot/usage/acp",
		},
		notes: "Credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "kilo",
		name: "Kilo CLI",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "KL", ink: "warning" },
		command: "kilo",
		signIn: "kilo auth",
		args: ["acp"],
		credentialPaths: [],
		installHints: [],
		release: { kind: "npm", package: "@kilocode/cli" },
		selfUpdateArgs: ["upgrade"],
		install: {
			managed: { kind: "npm", package: "@kilocode/cli", bin: "kilo" },
			commands: {
				darwin: "curl -fsSL https://kilo.ai/cli/install | bash",
				linux: "curl -fsSL https://kilo.ai/cli/install | bash",
				win32: "npm install -g @kilocode/cli",
			},
			docsUrl: "https://kilo.ai/cli",
		},
		notes: "Also installs as `kilocode`; credential location unverified identical-name binaries may shadow.",
	},
	{
		id: "goose",
		name: "Goose",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "GS", ink: "accent" },
		command: "goose",
		signIn: "goose configure",
		args: ["acp"],
		credentialPaths: [],
		installHints: [],
		release: { kind: "github", repo: "aaif-goose/goose", tagPrefix: "v" },
		selfUpdateArgs: ["update"],
		install: {
			commands: {
				darwin: "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash",
				linux: "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash",
				win32: 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1 | iex"',
			},
			docsUrl: "https://github.com/aaif-goose/goose",
		},
		notes: "Credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "grok",
		name: "Grok CLI",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "GX", ink: "muted" },
		command: "grok",
		signIn: "grok",
		args: ["agent", "stdio"],
		credentialPaths: [".grok/auth.json"],
		installHints: [],
		selfUpdateArgs: ["update"],
		wingetId: "xAI.GrokBuild",
		homebrew: { casks: ["grok-build"] },
		install: {
			commands: {
				darwin: "curl -fsSL https://x.ai/cli/install.sh | bash",
				linux: "curl -fsSL https://x.ai/cli/install.sh | bash",
			},
			docsUrl: "https://x.ai/cli",
		},
		notes: "Probe layout unverified on this machine.",
	},
	{
		id: "kimi",
		name: "Kimi Code",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "KM", ink: "muted" },
		command: "kimi",
		signIn: "kimi login",
		args: ["acp"],
		// `kimi --version` → "2.5.3" (verified).
		credentialPaths: [".kimi-code/config.toml", ".kimi/credentials.json"],
		installHints: [".kimi-code/bin"],
		release: { kind: "npm", package: "@moonshot-ai/kimi-code" },
		selfUpdateArgs: ["update", "--yes"],
		selfUpdateMinVersion: "2.0.0",
		homebrew: { formulae: ["kimi-code"] },
		install: {
			managed: { kind: "npm", package: "@moonshot-ai/kimi-code", bin: "kimi" },
			commands: {
				darwin: "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
				linux: "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
				win32: "npm install -g @moonshot-ai/kimi-code",
			},
			docsUrl: "https://moonshotai.github.io/kimi-code/en/guides/getting-started.html",
		},
		notes: "Two probe roots kept: the binary installs under .kimi-code/bin while older layouts used .kimi/.",
	},
	{
		id: "qwen",
		name: "Qwen Code",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "QW", ink: "accent" },
		command: "qwen",
		signIn: "qwen",
		args: ["--acp"],
		credentialPaths: [".qwen/oauth_creds.json"],
		installHints: [],
		release: { kind: "npm", package: "@qwen-code/qwen-code" },
		selfUpdateArgs: ["update"],
		selfUpdateMinVersion: "0.20.0",
		homebrew: { formulae: ["qwen-code"] },
		install: {
			managed: { kind: "npm", package: "@qwen-code/qwen-code", bin: "qwen" },
			commands: {
				darwin:
					"curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash",
				linux: "curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash",
				win32: 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1 | iex"',
			},
			docsUrl: "https://qwenlm.github.io/qwen-code-docs/en/users/overview/",
		},
		notes: "Probe layout unverified on this machine.",
	},
	{
		id: "codebuddy",
		name: "CodeBuddy",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "CB", ink: "accent" },
		command: "codebuddy",
		signIn: "codebuddy",
		args: ["--acp"],
		// `codebuddy --version` → "2.189.0" (verified).
		credentialPaths: [".codebuddy/auth.json"],
		installHints: [],
		release: { kind: "npm", package: "@tencent-ai/codebuddy-code" },
		selfUpdateArgs: ["update"],
		install: {
			managed: { kind: "npm", package: "@tencent-ai/codebuddy-code", bin: "codebuddy" },
			commands: {
				darwin: "npm install -g @tencent-ai/codebuddy-code",
				linux: "npm install -g @tencent-ai/codebuddy-code",
				win32: "npm install -g @tencent-ai/codebuddy-code",
			},
			docsUrl: "https://www.npmjs.com/package/@tencent-ai/codebuddy-code",
		},
		notes: "Credential path is the documented ~/.codebuddy layout; unverified in this environment.",
	},
	{
		id: "qoder",
		name: "Qoder CLI",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "QD", ink: "success" },
		command: "qodercli",
		signIn: "qodercli",
		args: ["--acp"],
		credentialPaths: [],
		installHints: [],
		release: { kind: "npm", package: "@qoder-ai/qodercli" },
		install: {
			managed: { kind: "npm", package: "@qoder-ai/qodercli", bin: "qodercli" },
			commands: {
				darwin: "npm install -g @qoder-ai/qodercli",
				linux: "npm install -g @qoder-ai/qodercli",
				win32: "npm install -g @qoder-ai/qodercli",
			},
			docsUrl: "https://www.npmjs.com/package/@qoder-ai/qodercli",
		},
		notes: "Also installs as `qoder` and regional variants; credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "minimax",
		name: "MiniMax Code",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "MM", ink: "accent" },
		command: "mcode",
		signIn: "mcode",
		args: ["acp"],
		credentialPaths: [],
		installHints: [],
		release: { kind: "npm", package: "@minimax-ai/code" },
		install: {
			commands: {
				darwin: "npm install -g @minimax-ai/code --allow-scripts=@minimax-ai/code,better-sqlite3",
				linux: "npm install -g @minimax-ai/code --allow-scripts=@minimax-ai/code,better-sqlite3",
				win32: "npm install -g @minimax-ai/code --allow-scripts=@minimax-ai/code,better-sqlite3",
			},
			docsUrl: "https://github.com/MiniMax-AI/minimax-code",
		},
		notes: "Credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "glm",
		name: "GLM Agent",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "GL", ink: "accent" },
		command: "glm-acp-agent",
		signIn: "glm-acp-agent --setup",
		args: [],
		credentialPaths: [],
		installHints: [],
		install: {
			docsUrl: "https://github.com/agentclientprotocol/registry",
		},
		notes: "Credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "kiro",
		name: "Kiro CLI",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "KR", ink: "accent" },
		command: "kiro-cli",
		signIn: "kiro-cli login",
		args: ["acp"],
		credentialPaths: [],
		installHints: [],
		install: {
			commands: {
				darwin: "curl -fsSL https://cli.kiro.dev/install | bash",
				linux: "curl -fsSL https://cli.kiro.dev/install | bash",
				win32: "irm 'https://cli.kiro.dev/install.ps1' | iex",
			},
			docsUrl: "https://kiro.dev/docs/getting-started/installation/",
		},
		notes: "Credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "factory-droid",
		name: "Factory Droid",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "DR", ink: "accent" },
		command: "droid",
		signIn: "droid",
		args: ["exec", "--output-format", "acp-daemon"],
		credentialPaths: [],
		installHints: [],
		install: {
			commands: {
				darwin: "curl -fsSL https://app.factory.ai/cli | sh",
				linux: "curl -fsSL https://app.factory.ai/cli | sh",
				win32: "irm https://app.factory.ai/cli/windows | iex",
			},
			docsUrl: "https://docs.factory.ai/droid-cli/quickstart",
		},
		notes: "Credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "auggie",
		name: "Auggie CLI",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "AU", ink: "accent" },
		command: "auggie",
		signIn: "auggie login",
		args: ["--acp"],
		credentialPaths: [],
		installHints: [],
		release: { kind: "npm", package: "@augmentcode/auggie" },
		install: {
			managed: { kind: "npm", package: "@augmentcode/auggie", bin: "auggie" },
			commands: {
				darwin: "npm install -g @augmentcode/auggie",
				linux: "npm install -g @augmentcode/auggie",
				win32: "npm install -g @augmentcode/auggie",
			},
			docsUrl: "https://www.npmjs.com/package/@augmentcode/auggie",
		},
		notes: "Credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "mistral-vibe",
		name: "Mistral Vibe",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "MV", ink: "accent" },
		command: "vibe-acp",
		signIn: "vibe",
		args: [],
		credentialPaths: [],
		installHints: [],
		install: {
			commands: {
				darwin: "curl -LsSf https://mistral.ai/vibe/install.sh | bash",
				linux: "curl -LsSf https://mistral.ai/vibe/install.sh | bash",
				win32: 'powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex; uv tool install mistral-vibe"',
			},
			docsUrl: "https://github.com/mistralai/mistral-vibe/releases",
		},
		notes: "Credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "junie",
		name: "Junie",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "JN", ink: "success" },
		command: "junie",
		signIn: "junie",
		args: ["--acp=true"],
		credentialPaths: [],
		installHints: [],
		install: {
			docsUrl: "https://www.jetbrains.com/junie/",
		},
		notes: "Credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "iflow",
		name: "iFlow CLI",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "IF", ink: "accent" },
		command: "iflow",
		signIn: "iflow",
		args: ["--experimental-acp"],
		credentialPaths: [],
		installHints: [],
		install: {
			docsUrl: "https://github.com/agentclientprotocol/registry",
		},
		notes: "Credential location unverified — sign-in state stays unknown.",
	},
	{
		id: "dsh",
		name: "DeepSeek Harness",
		kind: "acp",
		driver: "acp",
		badge: { glyph: "DS", ink: "accent" },
		command: "dsh",
		signIn: "dsh web",
		args: ["--profile", "acp"],
		credentialPaths: [".dsh/credentials.yaml"],
		installHints: [".local/bin"],
		release: { kind: "npm", package: "@deepseek-ai/dsh" },
		install: {
			managed: { kind: "npm", package: "@deepseek-ai/dsh", bin: "dsh" },
			commands: {
				darwin: "npm install -g @deepseek-ai/dsh",
				linux: "npm install -g @deepseek-ai/dsh",
				win32: "npm install -g @deepseek-ai/dsh",
			},
			docsUrl: "https://deepseek-harness.github.io/deepseek-harness/",
		},
		notes: "Driven over `dsh --profile acp` (ACP stdio server).",
	},
];

export function builtinLocalAgent(id: string): LocalAgentEngine | undefined {
	return BUILTIN_LOCAL_AGENTS.find(engine => engine.id === id);
}

/** The badge a picker/pane row shows for an engine id (mirrors dsbot
 *  `badgeOf` caliber over our own registry). */
export function badgeOf(engineId: string): AgentBadge | undefined {
	return builtinLocalAgent(engineId)?.badge;
}
