/**
 * Guided login runner for local agents (dsbot `accounts.js` caliber).
 *
 * Spawns the CLI's own official login command (no shell, argv verbatim),
 * streams its stdout/stderr through the challenge parser, and serves
 * sanitized snapshots (URL, user code, state) to the polling UI. The
 * runner never sees a token: the CLI owns its credential store, login
 * output never reaches model context, and anything credential-shaped in
 * the output is redacted before it can surface in a snapshot or message.
 *
 * Safety shape mirrors dsbot: per-engine mutex serializing
 * begin/submit/cancel/logout; output flooded past 64 KiB fails the run;
 * lines capped at 4096 chars; 10-minute timeout kills the child;
 * terminal states linger 5 minutes for the polling UI; a previous run
 * whose child cannot be proven dead blocks a retry outright.
 */
import { planSpawn } from "../connectors/cli";
import { classifyLoginProbe, type DetectDeps, defaultRunVersion, findExecutable } from "./detect";
import { type LocalAgentProfile, profileEnvFor } from "./profiles";
import { builtinLocalAgent, type LocalAgentEngine } from "./registry";

export const LOGIN_TIMEOUT_MS = 10 * 60_000;
const LOGIN_LINGER_MS = 5 * 60_000;
const LOGIN_SETTLE_GRACE_MS = 3_000;
const LOGOUT_TIMEOUT_MS = 60_000;
export const MAX_LOGIN_OUTPUT_BYTES = 64 * 1024;
export const MAX_LOGIN_LINE_LENGTH = 4096;

const TERMINAL_STATES = new Set(["completed", "failed", "cancelled", "expired"]);

const CREDENTIAL_PARAM_KEYS = new Set([
	"code",
	"access_token",
	"refresh_token",
	"id_token",
	"token",
	"auth_code",
	"authorization_code",
]);
const USER_CODE_PATTERNS = [
	/enter (?:the|this)(?:\s+(?:one-time|verification|device))?\s+code:?\s*([A-Z0-9][A-Z0-9-]{2,23})\s*$/i,
	/enter code:?\s*([A-Z0-9][A-Z0-9-]{2,23})\s*$/i,
	/and enter code ([A-Z0-9][A-Z0-9-]{2,23})/i,
	/^code:\s*([A-Za-z0-9][A-Za-z0-9-]{2,23})/i,
	/\bcode:\s*([A-Z0-9][A-Z0-9-]{2,23})\s*$/i,
];
const EXPECT_CODE_PROMPT_RE = /\benter\s+(?:the|this)(?:\s+(?:one-time|verification|device))?\s+code\b/i;
const BARE_TOKEN_RE = /^[A-Z0-9][A-Z0-9-]{3,23}$/;
const EXPIRES_RE = /expires in (\d+)\s*(minutes?|mins?|seconds?|secs?|hours?)/i;
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

function stripAnsi(text: string): string {
	return text.replace(ANSI_RE, "");
}

function isLoopbackHost(hostname: string): boolean {
	const host = hostname.toLowerCase();
	if (host === "localhost" || host === "[::1]" || host === "::1") return true;
	return /^127(?:\.\d{1,3}){3}$/.test(host);
}

function isLinkLocalOrWildcard(hostname: string): boolean {
	const host = hostname.toLowerCase();
	if (/^169\.254(?:\.\d{1,3}){2}$/.test(host)) return true;
	if (host === "0.0.0.0") return true;
	if (/^\[(?:0{0,4}:){2,7}0{0,4}\]$/.test(host) || host === "[::]") return true;
	return host.startsWith("[fe80:");
}

function isAllowedAuthHost(hostname: string, hosts: readonly string[]): boolean {
	const host = hostname.toLowerCase();
	return hosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`));
}

function urlCarriesCredentialParams(parsed: URL): boolean {
	const scan = (params: URLSearchParams | null): boolean => {
		if (params === null) return false;
		for (const key of params.keys()) {
			if (CREDENTIAL_PARAM_KEYS.has(key.toLowerCase())) return true;
		}
		return false;
	};
	if (scan(parsed.searchParams)) return true;
	const fragment = parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash;
	if (fragment === "") return false;
	try {
		return scan(new URLSearchParams(fragment));
	} catch {
		return true;
	}
}

/** The only URLs a challenge may carry (dsbot `sanitizeLoginUrl`): an
 *  HTTPS page on the CLI's own documented auth hosts (or subdomains), or
 *  plain HTTP strictly on loopback. Userinfo, credential params (query or
 *  fragment, percent-decoded), link-local/wildcard hosts, and loopback
 *  HTTPS all fail closed. */
export function sanitizeLoginUrl(raw: unknown, hosts: readonly string[]): string | undefined {
	if (typeof raw !== "string") return undefined;
	let parsed: URL;
	try {
		parsed = new URL(raw.trim());
	} catch {
		return undefined;
	}
	if (parsed.username !== "" || parsed.password !== "") return undefined;
	if (isLinkLocalOrWildcard(parsed.hostname)) return undefined;
	if (parsed.protocol === "https:") {
		if (isLoopbackHost(parsed.hostname)) return undefined;
		if (!isAllowedAuthHost(parsed.hostname, hosts)) return undefined;
	} else if (parsed.protocol === "http:") {
		if (!isLoopbackHost(parsed.hostname)) return undefined;
	} else {
		return undefined;
	}
	if (urlCarriesCredentialParams(parsed)) return undefined;
	return parsed.href;
}

export function scanLoginUrls(line: string, hosts: readonly string[]): { url: string; loopback: boolean }[] {
	const matches = line.match(/https?:\/\/[^\s"'<>\]}{()]+/gi) ?? [];
	const urls: { url: string; loopback: boolean }[] = [];
	for (const match of matches) {
		const clean = match.replace(/[.,;:!?]+$/, "");
		const url = sanitizeLoginUrl(clean, hosts);
		if (url !== undefined) urls.push({ url, loopback: isLoopbackHost(new URL(url).hostname) });
	}
	return urls;
}

export function parseUserCode(line: string): string | undefined {
	for (const pattern of USER_CODE_PATTERNS) {
		const match = pattern.exec(line);
		if (match?.[1]) return match[1].toUpperCase();
	}
	return undefined;
}

/** Diagnostic text never surfaces raw (dsbot `sanitizeOutputText` shape):
 *  URLs, credential params/JSON, and anything the user submitted are
 *  redacted whole before a line can become a snapshot message. */
function sanitizeOutputText(text: string, secrets: ReadonlySet<string>): string {
	let clean = text
		.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>\]}{()]+/gi, "<redacted>")
		.replace(/\bjavascript:[^\s"'<>\]}{()]*/gi, "<redacted>")
		.replace(/[?&#](?:access_token|refresh_token|id_token|code|client_secret)=[^\s&"']*/gi, "<redacted>")
		.replace(/"(?:access_token|refresh_token|id_token|api_key|client_secret|code)"\s*:\s*"[^"]*"/gi, "<redacted>")
		.replace(
			/\b(?:access_token|refresh_token|id_token|api_key|client_secret|authorization_code|auth_code)\s*[=:]\s*\S+/gi,
			"<redacted>",
		);
	for (const secret of secrets) {
		if (secret.length >= 4) clean = clean.split(secret).join("<redacted>");
	}
	return clean.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
}

function tailMessage(text: string, secrets: ReadonlySet<string>): string {
	const clean = sanitizeOutputText(text, secrets);
	return clean.length <= 400 ? clean : `…${clean.slice(-400)}`;
}

export type LoginFlowKind = "browser" | "device";

export interface LoginFlowDef {
	flow: LoginFlowKind;
	/** Official login argv after the executable (run verbatim, no shell). */
	args: readonly string[];
	/** The CLI accepts a manually pasted authorization code on stdin. */
	acceptsCode: boolean;
	/** Documented auth hosts a challenge URL may live on. */
	authHosts: readonly string[];
	statusArgs?: readonly string[];
	/** Official logout argv; null = the CLI has none (no logout offered). */
	logoutArgs?: readonly string[] | null;
	extraEnv?: Readonly<Record<string, string>>;
	/** Interactive terminal prompt required (devin): refused on win32. */
	pty?: boolean;
}

/** Guided flows by our engine id (dsbot `LOGIN_FLOWS` caliber; grok's
 *  profile leader-socket insertion and devin's PTY bridge have no MusePi
 *  counterpart — devin is refused on win32 and falls back to the manual
 *  copy command, same as dsbot's capability claim). */
export const LOGIN_FLOWS: Readonly<Record<string, LoginFlowDef>> = {
	claude: {
		flow: "browser",
		args: ["auth", "login"],
		acceptsCode: true,
		statusArgs: ["auth", "status"],
		authHosts: ["claude.ai", "console.anthropic.com"],
		logoutArgs: ["auth", "logout"],
	},
	codex: {
		flow: "device",
		args: ["login", "--device-auth"],
		acceptsCode: false,
		statusArgs: ["login", "status"],
		authHosts: ["auth.openai.com"],
		logoutArgs: ["logout"],
	},
	grok: {
		flow: "device",
		args: ["login", "--device-auth"],
		acceptsCode: false,
		authHosts: ["accounts.x.ai", "auth.x.ai", "x.ai", "grok.com"],
		logoutArgs: ["logout"],
	},
	copilot: {
		flow: "device",
		args: ["login", "--device-code"],
		acceptsCode: false,
		authHosts: ["github.com", "ghe.com"],
		logoutArgs: ["logout"],
	},
	kimi: {
		flow: "device",
		args: ["login"],
		acceptsCode: false,
		authHosts: ["kimi.com", "kimi.ai"],
		logoutArgs: null,
	},
	minimax: {
		flow: "device",
		args: ["login"],
		acceptsCode: false,
		authHosts: ["minimax.io", "minimax.cn", "minimaxi.com"],
		logoutArgs: null,
	},
	kiro: {
		flow: "device",
		args: ["login", "--use-device-flow"],
		acceptsCode: false,
		authHosts: ["awsapps.com", "amazonaws.com", "kiro.dev"],
		logoutArgs: null,
	},
	devin: {
		flow: "browser",
		args: ["auth", "login"],
		acceptsCode: true,
		pty: true,
		statusArgs: ["auth", "status"],
		authHosts: ["app.devin.ai", "devin.ai"],
		logoutArgs: ["auth", "logout", "--process-model", "in-process"],
	},
	cursor: {
		flow: "browser",
		args: ["login"],
		extraEnv: { NO_OPEN_BROWSER: "1" },
		acceptsCode: false,
		statusArgs: ["status"],
		authHosts: ["cursor.com", "authenticator.cursor.sh"],
		logoutArgs: ["logout"],
	},
	antigravity: {
		flow: "browser",
		args: ["acp", "--login"],
		acceptsCode: true,
		authHosts: ["accounts.google.com", "antigravity.google"],
		logoutArgs: null,
	},
};

/** The flow a detection row may offer guided login for, or undefined:
 *  no flow table entry, or a PTY flow on win32 (explicit refusal lives
 *  in `beginLogin`'s error so the user sees why, via the manual path). */
export function guidedLoginFlow(engineId: string, platform: NodeJS.Platform): LoginFlowDef | undefined {
	const flow = LOGIN_FLOWS[engineId];
	if (!flow) return undefined;
	if (flow.pty === true && platform === "win32") return undefined;
	return flow;
}

/** Whether the row may offer guided logout: a flow exists and declares
 *  logout argv (antigravity's global account shares the OS keyring and
 *  has no CLI logout — dsbot caliber). */
export function guidedLogoutAvailable(engineId: string): boolean {
	return LOGIN_FLOWS[engineId]?.logoutArgs != null;
}

/** Detection-row guided fields for a builtin engine on this platform. */
export function guidedRowFields(
	engineId: string,
	platform: NodeJS.Platform,
): { loginFlow?: LoginFlowKind; logoutGuided?: boolean } {
	const flow = guidedLoginFlow(engineId, platform);
	return {
		...(flow ? { loginFlow: flow.flow } : {}),
		...(guidedLogoutAvailable(engineId) ? { logoutGuided: true } : {}),
	};
}

export type LoginRunState =
	| "idle"
	| "starting"
	| "waiting"
	| "submitting"
	| "completed"
	| "failed"
	| "cancelled"
	| "expired";

/** Snapshot as served to the polling UI. State spelling follows dsbot's
 *  snapshotOf: a completed round reads `complete`; `error` carries the
 *  terminal failure text; `verified` is the post-login sign-in probe
 *  verdict when one ran; challenge fields appear together once a URL has
 *  been seen (device codes/expiry announced earlier ride along then). */
export interface LoginRunSnapshot {
	engineId: string;
	/** Named-account profile id when this run targets one (keyed runs). */
	profileId?: string;
	flow?: LoginFlowKind;
	state: LoginRunState | "complete";
	runId?: string;
	url?: string;
	userCode?: string;
	expiresAt?: number;
	acceptsCode?: boolean;
	error?: string;
	verified?: boolean | null;
	waitingInput?: boolean;
	startedAt?: number;
	endedAt?: number;
}

export interface LoginChildHandle {
	kill(): void;
	writeStdin(text: string): void;
	exited: Promise<number | null>;
}

export type LoginSpawnFn = (
	argv: readonly string[],
	opts: { env: Record<string, string>; onLine: (line: string) => void },
) => LoginChildHandle;

/** Login env: the process env minus anything credential-shaped, plus the
 *  flow's own additions. A login flow must never receive unrelated keys
 *  the shell happens to hold. */
export function loginEnv(extra?: Readonly<Record<string, string>>): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value === undefined) continue;
		if (/(TOKEN|SECRET|PASSWORD|API[_-]?KEY|CREDENTIAL)/i.test(key)) continue;
		env[key] = value;
	}
	return { ...env, ...(extra ?? {}) };
}

function defaultLoginSpawn(
	argv: readonly string[],
	opts: { env: Record<string, string>; onLine: (line: string) => void },
): LoginChildHandle {
	const env = { ...process.env, ...opts.env } as Record<string, string | undefined>;
	const plan = planSpawn([...argv], env.PATH ?? "");
	const proc = Bun.spawn({
		cmd: plan.argv,
		windowsVerbatimArguments: plan.verbatim,
		stdout: "pipe",
		stderr: "pipe",
		stdin: "pipe",
		env: env as Record<string, string>,
		windowsHide: true,
	});
	const pump = async (stream: ReadableStream<Uint8Array> | null) => {
		if (!stream) return;
		const reader = stream.getReader();
		const decoder = new TextDecoder();
		let pending = "";
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				pending += decoder.decode(value, { stream: true });
				let at = pending.indexOf("\n");
				while (at !== -1) {
					opts.onLine(pending.slice(0, at));
					pending = pending.slice(at + 1);
					at = pending.indexOf("\n");
				}
			}
			pending += decoder.decode();
			if (pending) opts.onLine(pending);
		} catch {
			// stream torn down with the process; exit handles the rest
		}
	};
	void pump(proc.stdout as ReadableStream<Uint8Array>);
	void pump(proc.stderr as ReadableStream<Uint8Array>);
	return {
		kill: () => {
			try {
				proc.kill();
			} catch {
				// already exited
			}
		},
		writeStdin: text => {
			try {
				const sink = proc.stdin as { write(data: string): number; flush?: () => Promise<unknown> };
				sink.write(text);
				void sink.flush?.();
			} catch {
				// child gone; the exit path reports the run's state
			}
		},
		exited: proc.exited.catch(() => null),
	};
}

export class LoginFlowError extends Error {
	readonly code: "bot/not-found" | "bot/unsupported" | "bot/invalid";
	constructor(code: LoginFlowError["code"], message: string) {
		super(`${code}: ${message}`);
		this.code = code;
	}
}

interface LoginRun {
	id: string;
	/** Map/mutex key: bare engine id, or `<engineId>@<profileId>` (W338). */
	key: string;
	engineId: string;
	profileId?: string;
	/** Spawn env merged for this run (profile isolation env included). */
	env: Record<string, string>;
	engineName: string;
	flow: LoginFlowDef;
	executable: string;
	state: LoginRunState;
	challengeSeen: boolean;
	url?: string;
	pendingUserCode?: string;
	pendingExpiry?: number;
	expectCodeLines: number;
	error?: string;
	verified?: boolean | null;
	waitingInput: boolean;
	startedAt: number;
	expiresAt: number;
	child?: LoginChildHandle;
	childGone: boolean;
	cancelRequested: boolean;
	outputBytes: number;
	lines: string[];
	secrets: Set<string>;
	terminalAt?: number;
	timer?: ReturnType<typeof setTimeout>;
	killTimer?: ReturnType<typeof setTimeout>;
}

export interface LocalLoginRunnerDeps {
	detectDeps?: DetectDeps;
	spawnLogin?: LoginSpawnFn;
	now?: () => number;
	loginTimeoutMs?: number;
	/** Budget for proving a killed child is dead before cancel/retry
	 *  proceeds (dsbot settleRun budget, 30s). */
	settleTimeoutMs?: number;
}

export class LocalLoginRunner {
	readonly #detectDeps: DetectDeps;
	readonly #spawn: LoginSpawnFn;
	readonly #now: () => number;
	readonly #timeoutMs: number;
	readonly #settleMs: number;
	readonly #runs = new Map<string, LoginRun>();
	readonly #locks = new Map<string, Promise<unknown>>();
	#runSeq = 0;

	constructor(deps: LocalLoginRunnerDeps = {}) {
		this.#detectDeps = deps.detectDeps ?? {};
		this.#spawn = deps.spawnLogin ?? defaultLoginSpawn;
		this.#now = deps.now ?? Date.now;
		this.#timeoutMs = deps.loginTimeoutMs ?? LOGIN_TIMEOUT_MS;
		this.#settleMs = deps.settleTimeoutMs ?? 30_000;
	}

	async #withLock<T>(engineId: string, fn: () => Promise<T>): Promise<T> {
		const prev = this.#locks.get(engineId) ?? Promise.resolve();
		const next = prev.then(fn);
		const stored = next.then(
			() => undefined,
			() => undefined,
		);
		this.#locks.set(engineId, stored);
		void stored.then(() => {
			if (this.#locks.get(engineId) === stored) this.#locks.delete(engineId);
		});
		return next;
	}

	#engine(engineId: string): LocalAgentEngine {
		const engine = builtinLocalAgent(engineId);
		if (!engine) throw new LoginFlowError("bot/not-found", `unknown local agent ${engineId}`);
		return engine;
	}

	#platform(): NodeJS.Platform {
		return this.#detectDeps.platform ?? process.platform;
	}

	#prune(run: LoginRun): boolean {
		// A run whose child is still alive never drops: its record is the
		// only handle a cancel/retry has to wait the process out with
		// (dsbot linger semantics).
		if (!run.childGone) return false;
		if (run.terminalAt !== undefined && this.#now() - run.terminalAt > LOGIN_LINGER_MS) {
			this.#runs.delete(run.key);
			return true;
		}
		return false;
	}

	#snapshot(run: LoginRun): LoginRunSnapshot {
		return {
			engineId: run.engineId,
			...(run.profileId !== undefined ? { profileId: run.profileId } : {}),
			flow: run.flow.flow,
			state: run.state === "completed" ? "complete" : run.state,
			runId: run.id,
			...(run.challengeSeen
				? {
						...(run.url !== undefined ? { url: run.url } : {}),
						...(run.pendingUserCode !== undefined ? { userCode: run.pendingUserCode } : {}),
						expiresAt: run.pendingExpiry ?? run.expiresAt,
						acceptsCode: run.flow.acceptsCode,
					}
				: {}),
			...(run.error !== undefined ? { error: run.error } : {}),
			...(run.verified !== undefined ? { verified: run.verified } : {}),
			waitingInput: run.waitingInput,
			startedAt: run.startedAt,
			...(run.terminalAt !== undefined ? { endedAt: run.terminalAt } : {}),
		};
	}

	#idle(engineId: string, profile?: LocalAgentProfile): LoginRunSnapshot {
		return { engineId, ...(profile ? { profileId: profile.id } : {}), state: "idle" };
	}

	#key(engineId: string, profile?: LocalAgentProfile): string {
		return profile ? `${engineId}@${profile.id}` : engineId;
	}

	status(engineId: string, profile?: LocalAgentProfile): LoginRunSnapshot {
		this.#engine(engineId);
		const run = this.#runs.get(this.#key(engineId, profile));
		if (!run || this.#prune(run)) return this.#idle(engineId, profile);
		return this.#snapshot(run);
	}

	#feedLine(run: LoginRun, rawLine: string): void {
		const line = stripAnsi(rawLine);
		run.outputBytes += Buffer.byteLength(line, "utf8") + 1;
		if (run.outputBytes > MAX_LOGIN_OUTPUT_BYTES) {
			this.#finish(run, "failed", "login output exceeded the safety limit");
			run.child?.kill();
			this.#scheduleForceKill(run);
			return;
		}
		const text = line.length > MAX_LOGIN_LINE_LENGTH ? line.slice(0, MAX_LOGIN_LINE_LENGTH) : line;
		const trimmed = text.trim();
		if (trimmed) {
			run.lines.push(trimmed);
			if (run.lines.length > 8) run.lines.shift();
		}
		// Challenge fields assemble independently of print order: the
		// snapshot only grows a challenge once a URL has been seen, so a
		// code/expiry announced first ride along when it lands.
		for (const found of scanLoginUrls(text, run.flow.authHosts)) {
			if (run.url === undefined || (found.loopback === false && run.url.startsWith("http://"))) {
				run.url = found.url;
				run.challengeSeen = true;
			}
		}
		if (run.pendingUserCode === undefined) {
			const code = parseUserCode(text);
			if (code !== undefined) {
				run.pendingUserCode = code;
			} else if (EXPECT_CODE_PROMPT_RE.test(trimmed)) {
				run.expectCodeLines = 2;
				run.waitingInput = true;
			} else if (run.expectCodeLines > 0) {
				run.expectCodeLines -= 1;
				if (BARE_TOKEN_RE.test(trimmed)) run.pendingUserCode = trimmed;
			}
		}
		if (run.pendingExpiry === undefined) {
			const expires = EXPIRES_RE.exec(trimmed);
			if (expires) {
				const amount = Number(expires[1]);
				const unit = (expires[2] ?? "").toLowerCase();
				const ms = unit.startsWith("hour")
					? amount * 3_600_000
					: unit.startsWith("min")
						? amount * 60_000
						: amount * 1_000;
				if (ms > 0) run.pendingExpiry = this.#now() + ms;
			}
		}
		if (run.challengeSeen && run.state === "starting") run.state = "waiting";
	}

	#finish(run: LoginRun, state: "completed" | "failed" | "cancelled" | "expired", error?: string): void {
		if (TERMINAL_STATES.has(run.state)) return;
		run.state = state;
		run.waitingInput = false;
		run.terminalAt = this.#now();
		if (run.timer) {
			clearTimeout(run.timer);
			run.timer = undefined;
		}
		if (error !== undefined) run.error = tailMessage(error, run.secrets);
	}

	#scheduleForceKill(run: LoginRun): void {
		if (run.killTimer) return;
		run.killTimer = setTimeout(() => {
			run.killTimer = undefined;
			if (!run.childGone) {
				try {
					run.child?.kill();
				} catch {
					// already exited
				}
			}
		}, LOGIN_SETTLE_GRACE_MS);
		run.killTimer.unref?.();
	}

	async #settleRun(run: LoginRun, budgetMs?: number): Promise<boolean> {
		if (run.childGone || !run.child) return true;
		this.#scheduleForceKill(run);
		const exited = run.child.exited;
		return Promise.race([
			exited.then(() => true),
			new Promise<false>(resolve => setTimeout(() => resolve(false), budgetMs ?? this.#settleMs)),
		]);
	}

	#onChildExit(run: LoginRun, exitCode: number | null): void {
		run.childGone = true;
		if (run.killTimer) {
			clearTimeout(run.killTimer);
			run.killTimer = undefined;
		}
		if (TERMINAL_STATES.has(run.state)) return;
		if (run.cancelRequested) {
			this.#finish(run, "cancelled");
			return;
		}
		if (exitCode !== 0) {
			const detail = tailMessage(run.lines.slice(-8).join(" · "), run.secrets);
			const why = exitCode !== null ? ` (exit ${exitCode})` : "";
			this.#finish(run, "failed", `${run.engineName} login failed${why}${detail !== "" ? `: ${detail}` : ""}`);
			return;
		}
		// Exit 0 is the CLI's claim; where a status verb exists, a still
		// signed-out verdict turns the completion into an honest failure.
		void this.#verify(run);
	}

	async #verify(run: LoginRun): Promise<void> {
		const statusArgs = run.flow.statusArgs;
		if (statusArgs?.length) {
			try {
				const runProbe = this.#detectDeps.runVersion ?? defaultRunVersion;
				const result = await runProbe([run.executable, ...statusArgs], { env: run.env });
				const verdict = classifyLoginProbe(result.stdout, result.stderr);
				run.verified = verdict;
				if (verdict === false) {
					this.#finish(run, "failed", `${run.engineName} reported success but no sign-in was found`);
					run.verified = undefined;
					return;
				}
			} catch {
				// verification is best-effort; exit 0 stands
			}
		}
		this.#finish(run, "completed");
	}

	async beginLogin(engineId: string, profile?: LocalAgentProfile): Promise<LoginRunSnapshot> {
		const engine = this.#engine(engineId);
		const key = this.#key(engineId, profile);
		return this.#withLock(key, async () => {
			const existing = this.#runs.get(key);
			if (existing && !this.#prune(existing)) {
				if (!TERMINAL_STATES.has(existing.state)) return this.#snapshot(existing);
				const settled = await this.#settleRun(existing);
				if (!settled) {
					throw new LoginFlowError(
						"bot/invalid",
						"the previous login process did not stop in time; cancel it again before retrying",
					);
				}
			}
			const flow = LOGIN_FLOWS[engineId];
			if (!flow) {
				throw new LoginFlowError(
					"bot/unsupported",
					`${engine.name} has no guided login flow yet; use its manual sign-in command instead${engine.signIn ? `: ${engine.signIn}` : ""}`,
				);
			}
			if (flow.pty === true && this.#platform() === "win32") {
				throw new LoginFlowError(
					"bot/unsupported",
					`${engine.name} guided login requires a POSIX terminal; use its manual sign-in command instead${engine.signIn ? `: ${engine.signIn}` : ""}`,
				);
			}
			const executable = findExecutable(engine.command, this.#detectDeps);
			if (executable === undefined) {
				throw new LoginFlowError("bot/not-found", `${engine.name} is not installed`);
			}
			const startedAt = this.#now();
			const profileEnv = profile ? profileEnvFor(engineId, profile.configDir, this.#platform()) : {};
			const run: LoginRun = {
				id: `login-${++this.#runSeq}`,
				key,
				engineId,
				...(profile ? { profileId: profile.id } : {}),
				env: { ...loginEnv(flow.extraEnv), ...profileEnv },
				engineName: engine.name,
				flow,
				executable,
				state: "starting",
				challengeSeen: false,
				expectCodeLines: 0,
				waitingInput: false,
				startedAt,
				expiresAt: startedAt + this.#timeoutMs,
				childGone: false,
				cancelRequested: false,
				outputBytes: 0,
				lines: [],
				secrets: new Set(),
			};
			this.#runs.set(key, run);
			const loginArgs =
				profile && engineId === "antigravity"
					? ["acp", "--gemini-dir", profile.configDir, "--app-data-dir", "antigravity-acp", "--login"]
					: flow.args;
			try {
				run.child = this.#spawn([executable, ...loginArgs], {
					env: run.env,
					onLine: line => {
						if (!TERMINAL_STATES.has(run.state)) this.#feedLine(run, line);
					},
				});
			} catch {
				this.#finish(run, "failed", `could not start ${engine.name} login`);
				run.childGone = true;
				return this.#snapshot(run);
			}
			run.timer = setTimeout(() => {
				if (TERMINAL_STATES.has(run.state)) return;
				if (run.challengeSeen) {
					this.#finish(run, "expired", "the login challenge expired before it was completed");
				} else {
					this.#finish(run, "failed", `${engine.name} produced no login challenge in time`);
				}
				run.child?.kill();
				this.#scheduleForceKill(run);
			}, this.#timeoutMs);
			run.timer.unref?.();
			void run.child.exited.then(code => this.#onChildExit(run, code));
			return this.#snapshot(run);
		});
	}

	async submitLogin(
		engineId: string,
		profile: LocalAgentProfile | undefined,
		value: string,
	): Promise<LoginRunSnapshot> {
		const engine = this.#engine(engineId);
		const key = this.#key(engineId, profile);
		// Code validation first (dsbot order): shape before state.
		// eslint-disable-next-line no-control-regex
		if (typeof value !== "string" || value.trim() === "" || value.length > 2048 || /[\u0000-\u001f]/.test(value)) {
			throw new LoginFlowError("bot/invalid", "a valid authorization code is required");
		}
		const trimmed = value.trim();
		return this.#withLock(key, async () => {
			const run = this.#runs.get(key);
			if (!run || TERMINAL_STATES.has(run.state) || run.cancelRequested) {
				throw new LoginFlowError("bot/invalid", "no login is waiting for a code on this route");
			}
			if (run.state === "submitting") {
				throw new LoginFlowError("bot/invalid", "a code is already being submitted for this login");
			}
			if (!run.flow.acceptsCode) {
				throw new LoginFlowError(
					"bot/unsupported",
					`${engine.name}'s ${run.flow.flow} login does not accept a pasted code`,
				);
			}
			if (!run.child || run.childGone) {
				throw new LoginFlowError("bot/invalid", "the login process is no longer running");
			}
			run.secrets.add(trimmed);
			try {
				run.child.writeStdin(`${trimmed}\n`);
			} catch {
				throw new LoginFlowError("bot/invalid", `could not pass the code to ${engine.name}`);
			}
			run.waitingInput = false;
			run.state = "submitting";
			return this.#snapshot(run);
		});
	}

	async cancelLogin(engineId: string, profile?: LocalAgentProfile): Promise<LoginRunSnapshot> {
		this.#engine(engineId);
		const key = this.#key(engineId, profile);
		return this.#withLock(key, async () => {
			const run = this.#runs.get(key);
			if (!run || this.#prune(run)) return this.#idle(engineId, profile);
			if (!TERMINAL_STATES.has(run.state)) {
				run.cancelRequested = true;
				run.child?.kill();
				this.#scheduleForceKill(run);
			}
			// Every path — live, expired, failed — waits for proof the
			// child is down before reporting. Unproven means the cancel
			// itself failed and the run stays for a retry (dsbot).
			if (!(await this.#settleRun(run))) {
				throw new LoginFlowError(
					"bot/invalid",
					"the login process did not stop in time; retry the cancel before continuing",
				);
			}
			if (!TERMINAL_STATES.has(run.state)) this.#finish(run, "cancelled");
			return this.#snapshot(run);
		});
	}

	async logout(engineId: string, profile?: LocalAgentProfile): Promise<{ ok: true; engineId: string }> {
		const engine = this.#engine(engineId);
		const key = this.#key(engineId, profile);
		return this.#withLock(key, async () => {
			const flow = LOGIN_FLOWS[engineId];
			if (!flow?.logoutArgs) {
				throw new LoginFlowError(
					"bot/unsupported",
					`${engine.name} has no guided logout; use its manual sign-in command instead${engine.signIn ? `: ${engine.signIn}` : ""}`,
				);
			}
			const existing = this.#runs.get(key);
			if (existing && !TERMINAL_STATES.has(existing.state)) {
				existing.cancelRequested = true;
				existing.child?.kill();
				this.#scheduleForceKill(existing);
				if (!(await this.#settleRun(existing))) {
					throw new LoginFlowError(
						"bot/invalid",
						"the running login process did not stop in time; retry the logout",
					);
				}
				this.#finish(existing, "cancelled");
			}
			const executable = findExecutable(engine.command, this.#detectDeps);
			if (executable === undefined) {
				throw new LoginFlowError("bot/not-found", `${engine.name} is not installed`);
			}
			let lastLine = "";
			const profileEnv = profile ? profileEnvFor(engineId, profile.configDir, this.#platform()) : {};
			const child = this.#spawn([executable, ...flow.logoutArgs], {
				env: { ...loginEnv(flow.extraEnv), ...profileEnv },
				onLine: line => {
					const trimmed = line.trim();
					if (trimmed) lastLine = trimmed;
				},
			});
			const code = await Promise.race([
				child.exited,
				new Promise<null>(resolve =>
					setTimeout(() => {
						child.kill();
						resolve(null);
					}, LOGOUT_TIMEOUT_MS),
				),
			]);
			if (code === null) throw new LoginFlowError("bot/invalid", `${engine.name} logout timed out`);
			if (code !== 0) {
				throw new LoginFlowError(
					"bot/invalid",
					`${engine.name} logout failed${lastLine ? `: ${tailMessage(lastLine, new Set())}` : ""}`,
				);
			}
			this.#runs.delete(key);
			return { ok: true as const, engineId };
		});
	}
}
