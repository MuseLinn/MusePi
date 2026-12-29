import { spawnSync } from "node:child_process";
import type { Terminal as HeadlessTerminal } from "@xterm/headless";
import { defaultTerminalRegistry, type TerminalHandle, type TerminalRegistry } from "./terminal-registry";

/**
 * Session-owned terminals: the record store behind both the GUI dock
 * (`terminal.*` RPC) and the agent's `terminal_*` tools. One registry, one
 * set of PTYs — a terminal the agent opens appears in the sidebar as a tab
 * the person can watch, type into (taking control), and hand back.
 *
 * Shape follows the reference terminal controller (origin/control split,
 * typed-input takeover, three-state hand-back) with MusePi mechanics:
 * screens render through a headless xterm, incremental output rides an
 * ANSI-stripped text log, and foreground detection uses `ps` on POSIX
 * (unknown on Windows, which is exactly the reference's
 * needs-confirmation case).
 */

export type TerminalOrigin = "user" | "agent";
export type TerminalControl = "agent" | "user";
export type TerminalForeground = "shell" | "other" | "unknown";
export type HandBackResult = "returned" | "needs-confirmation" | "unavailable";

/** Public snapshot of one terminal record. */
export interface SessionTerminalInfo {
	readonly id: string;
	readonly sessionId?: string;
	readonly origin: TerminalOrigin;
	readonly control: TerminalControl;
	readonly title: string;
	readonly cwd: string;
	readonly cols: number;
	readonly rows: number;
	readonly state: "running" | "exited";
	readonly exitCode?: number;
	readonly createdAt: number;
	readonly agentReleased: boolean;
}

/** Downstream events fanned out to attached connections. */
export type TerminalDownstream =
	| { readonly kind: "terminal-output"; readonly id: string; readonly data: string }
	| { readonly kind: "terminal-state"; readonly id: string; readonly info: SessionTerminalInfo }
	| { readonly kind: "terminal-exit"; readonly id: string; readonly code: number };

/** One PTY launch request handed to the spawner. */
export interface TerminalLaunchRequest {
	readonly cwd: string;
	readonly cols: number;
	readonly rows: number;
	/** Explicit argv (e.g. sandbox-confined shell); omitted = default shell. */
	readonly command?: string;
	readonly args?: readonly string[];
	/** Extra environment merged under the protected launch variables. */
	readonly extraEnv?: Readonly<Record<string, string>>;
}

/** Spawns one PTY for a launch request. */
export type TerminalPtyLauncher = (request: TerminalLaunchRequest) => Promise<TerminalHandle>;

/** Raised when the person holds control and the agent tries to drive. */
export class TerminalUserControlError extends Error {
	readonly code = "user-control";
	constructor(message = "the user is controlling this terminal") {
		super(message);
		this.name = "TerminalUserControlError";
	}
}

/** Raised when a session is at its terminal cap. */
export class TerminalLimitError extends Error {
	readonly code = "terminal/limit-reached";
	readonly limit: number;
	constructor(limit: number) {
		super(`terminal limit reached (${limit})`);
		this.name = "TerminalLimitError";
		this.limit = limit;
	}
}

export interface SessionTerminalsDeps {
	readonly launch: TerminalPtyLauncher;
	/** Fan-out for attached connections (daemon envelopes). */
	readonly sink?: (conn: unknown, event: TerminalDownstream) => void;
	readonly maxTerminalsPerSession?: number;
	readonly maxAgentTerminals?: number;
	readonly now?: () => number;
}

export interface CreateUserTerminalOptions {
	readonly cwd: string;
	readonly cols?: number;
	readonly rows?: number;
	readonly sessionId?: string;
	readonly title?: string;
}

export interface OpenForAgentOptions {
	readonly title: string;
	readonly cwd: string;
	readonly cols?: number;
	readonly rows?: number;
	/** Explicit argv (sandbox-confined shell from the tool layer). */
	readonly command?: string;
	readonly args?: readonly string[];
	readonly extraEnv?: Readonly<Record<string, string>>;
}

interface TerminalRecord {
	readonly id: string;
	readonly sessionId?: string;
	readonly origin: TerminalOrigin;
	control: TerminalControl;
	title: string;
	readonly cwd: string;
	cols: number;
	rows: number;
	state: "running" | "exited";
	exitCode?: number;
	readonly createdAt: number;
	agentReleased: boolean;
	readonly handle: TerminalHandle;
	readonly screen: HeadlessTerminal;
	screenChain: Promise<void>;
	rawTail: string;
	textLog: string;
	textLogBase: number;
	seq: number;
	lastOutputAt: number;
	readonly subscribers: Set<unknown>;
	readonly waiters: Set<() => void>;
}

const DEFAULT_MAX_TERMINALS_PER_SESSION = 8;
const DEFAULT_MAX_AGENT_TERMINALS = 4;
const SCREEN_SCROLLBACK_LINES = 1000;
const RAW_TAIL_CHARS = 256 * 1024;
const TEXT_LOG_CHARS = 256 * 1024;
const TITLE_MAX_CHARS = 120;

// CSI, OSC and single-character escapes, then leftover control chars.
const ANSI_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|\x1b/g;
const CONTROL_PATTERN = /[\x00-\x08\x0b-\x1f\x7f]/g;

function stripAnsi(data: string): string {
	return data.replace(ANSI_PATTERN, "").replace(CONTROL_PATTERN, "");
}

function appendCapped(current: string, addition: string, cap: number): { text: string; dropped: number } {
	const joined = current + addition;
	if (joined.length <= cap) return { text: joined, dropped: 0 };
	const dropped = joined.length - cap;
	return { text: joined.slice(dropped), dropped };
}

/** Foreground process-group check via `ps` (POSIX only; Windows is unknown). */
export function inspectForegroundGroup(pid: number | undefined): TerminalForeground {
	if (process.platform === "win32" || pid === undefined) return "unknown";
	try {
		const out = spawnSync("ps", ["-o", "pgid=,tpgid=", "-p", String(pid)], {
			encoding: "utf8",
			timeout: 3000,
		});
		if (out.status !== 0 || typeof out.stdout !== "string") return "unknown";
		const parts = out.stdout.trim().split(/\s+/).map(Number);
		if (parts.length !== 2 || parts.some(Number.isNaN)) return "unknown";
		return parts[0] === parts[1] ? "shell" : "other";
	} catch {
		return "unknown";
	}
}

function foregroundPgid(pid: number): number | undefined {
	try {
		const out = spawnSync("ps", ["-o", "tpgid=", "-p", String(pid)], { encoding: "utf8", timeout: 3000 });
		if (out.status !== 0 || typeof out.stdout !== "string") return undefined;
		const pgid = Number(out.stdout.trim());
		return Number.isSafeInteger(pgid) && pgid > 0 ? pgid : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Agent-side view of one terminal. Writes/signals/close respect the
 * control split: once the person types, they throw
 * {@link TerminalUserControlError} while reads keep working.
 */
export class AgentTerminalHandle {
	readonly #core: SessionTerminals;
	readonly #record: TerminalRecord;

	constructor(core: SessionTerminals, record: TerminalRecord) {
		this.#core = core;
		this.#record = record;
	}

	/** Terminal id (stable for the record's lifetime). */
	get id(): string {
		return this.#record.id;
	}

	/** Live info snapshot. */
	info(): SessionTerminalInfo {
		return this.#core.infoOf(this.#record);
	}

	/** Write input to the terminal. Throws when the person controls it. */
	write(data: string): void {
		this.#core.agentWrite(this.#record, data);
	}

	/** Rendered screen text (scrollback + visible), newest last. */
	async readScreen(): Promise<string> {
		await this.#record.screenChain;
		return this.#core.renderScreen(this.#record);
	}

	/** Marker into the incremental text log for {@link readSince}. */
	mark(): number {
		return this.#record.textLogBase + this.#record.textLog.length;
	}

	/** Text-log output since a mark; `truncated` when the log dropped past it. */
	readSince(mark: number): { text: string; truncated: boolean } {
		return this.#core.readTextSince(this.#record, mark);
	}

	/** Resolve with the new sequence once output lands after `sinceSeq`. */
	waitForChange(sinceSeq: number, signal?: AbortSignal): Promise<number> {
		return this.#core.waitForChange(this.#record, sinceSeq, signal);
	}

	/** Current output sequence (pair with {@link waitForChange}). */
	seq(): number {
		return this.#record.seq;
	}

	/** Epoch ms of the last output chunk. */
	lastOutputAt(): number {
		return this.#record.lastOutputAt;
	}

	/** Which process group owns the terminal foreground right now. */
	inspectForeground(): TerminalForeground {
		return inspectForegroundGroup(this.#record.handle.pid);
	}

	/** Deliver a signal to the foreground process group. */
	signal(name: string): boolean {
		return this.#core.agentSignal(this.#record, name);
	}

	/** Give the terminal up: the process keeps running under the person. */
	release(): void {
		this.#core.agentReleaseRecord(this.#record);
	}

	/** Close the terminal (kill the process tree) when agent-controlled. */
	async close(): Promise<void> {
		await this.#core.closeFromAgent(this.#record);
	}
}

export class SessionTerminals {
	readonly #deps: SessionTerminalsDeps;
	readonly #records = new Map<string, TerminalRecord>();
	readonly #stateListeners = new Set<(info: SessionTerminalInfo) => void>();
	#terminalSeq = 0;

	constructor(deps: SessionTerminalsDeps) {
		this.#deps = deps;
	}

	/** Observe every record change (create/control/exit/release/close). */
	subscribeState(listener: (info: SessionTerminalInfo) => void): () => void {
		this.#stateListeners.add(listener);
		return () => {
			this.#stateListeners.delete(listener);
		};
	}

	/** Snapshot one record. */
	infoOf(record: TerminalRecord): SessionTerminalInfo {
		return {
			id: record.id,
			...(record.sessionId !== undefined ? { sessionId: record.sessionId } : {}),
			origin: record.origin,
			control: record.control,
			title: record.title,
			cwd: record.cwd,
			cols: record.cols,
			rows: record.rows,
			state: record.state,
			...(record.exitCode !== undefined ? { exitCode: record.exitCode } : {}),
			createdAt: record.createdAt,
			agentReleased: record.agentReleased,
		};
	}

	/** List terminals, optionally scoped to one session. */
	list(sessionId?: string): SessionTerminalInfo[] {
		return [...this.#records.values()]
			.filter(record => sessionId === undefined || record.sessionId === sessionId)
			.map(record => this.infoOf(record));
	}

	/** Snapshot one terminal by id. */
	get(id: string): SessionTerminalInfo | undefined {
		const record = this.#records.get(id);
		return record ? this.infoOf(record) : undefined;
	}

	/**
	 * Agent handle for an existing record, ownership-checked: a record bound
	 * to another session is invisible; sessionless user terminals (created
	 * before the dock passed a session id) stay reachable.
	 */
	agentHandleFor(id: string, sessionId?: string): AgentTerminalHandle | undefined {
		const record = this.#records.get(id);
		if (!record) return undefined;
		if (sessionId !== undefined && record.sessionId !== undefined && record.sessionId !== sessionId) return undefined;
		return new AgentTerminalHandle(this, record);
	}

	/** Create a person-owned terminal (the dock's tabs). */
	async createUserTerminal(options: CreateUserTerminalOptions): Promise<SessionTerminalInfo> {
		const cols = clampSize(options.cols, 100);
		const rows = clampSize(options.rows, 30);
		const record = await this.#spawn({
			sessionId: options.sessionId,
			origin: "user",
			control: "user",
			title: sanitizeTitle(options.title) ?? "Terminal",
			cwd: options.cwd,
			cols,
			rows,
		});
		return this.infoOf(record);
	}

	/** Open a terminal for an agent session, bounded by the per-session caps. */
	async openForAgent(sessionId: string, options: OpenForAgentOptions): Promise<AgentTerminalHandle> {
		const title = sanitizeTitle(options.title);
		if (title === undefined) {
			throw new Error("terminal title must be 1–120 characters");
		}
		const maxPerSession = this.#deps.maxTerminalsPerSession ?? DEFAULT_MAX_TERMINALS_PER_SESSION;
		const owned = [...this.#records.values()].filter(record => record.sessionId === sessionId);
		if (owned.length >= maxPerSession) throw new TerminalLimitError(maxPerSession);
		const maxAgent = this.#deps.maxAgentTerminals ?? DEFAULT_MAX_AGENT_TERMINALS;
		const agentControlled = owned.filter(
			r => r.origin === "agent" && r.control === "agent" && r.state === "running",
		).length;
		if (agentControlled >= maxAgent) throw new TerminalLimitError(maxAgent);
		const record = await this.#spawn({
			sessionId,
			origin: "agent",
			control: "agent",
			title,
			cwd: options.cwd,
			cols: clampSize(options.cols, 160),
			rows: clampSize(options.rows, 40),
			command: options.command,
			args: options.args,
			extraEnv: options.extraEnv,
		});
		return new AgentTerminalHandle(this, record);
	}

	/** Attach a downstream connection: it receives output/state/exit fan-out. */
	attach(id: string, conn: unknown): boolean {
		const record = this.#records.get(id);
		if (!record) return false;
		record.subscribers.add(conn);
		return true;
	}

	/** Detach one connection (process keeps running). */
	detach(id: string, conn: unknown): void {
		this.#records.get(id)?.subscribers.delete(conn);
	}

	/** Raw recent output for an attaching connection to replay. */
	rawTail(id: string): string {
		return this.#records.get(id)?.rawTail ?? "";
	}

	/** Person input from an attached surface. `typed` marks real keystrokes. */
	input(id: string, data: string, options?: { typed?: boolean }): void {
		const record = this.#records.get(id);
		if (record?.state !== "running") return;
		if (options?.typed && record.origin === "agent" && record.control === "agent") {
			record.control = "user";
			this.#publish(record);
		}
		record.handle.write(data);
	}

	/** Resize a terminal's PTY and screen. */
	resize(id: string, cols: number, rows: number): void {
		const record = this.#records.get(id);
		if (record?.state !== "running") return;
		record.cols = clampSize(cols, record.cols);
		record.rows = clampSize(rows, record.rows);
		record.handle.resize(record.cols, record.rows);
		record.screen.resize(record.cols, record.rows);
	}

	/** Close a terminal outright (kill + forget). Used by the GUI and agent close. */
	async closeTerminal(id: string): Promise<void> {
		const record = this.#records.get(id);
		if (!record) return;
		this.#records.delete(id);
		for (const conn of record.subscribers) {
			this.#emit(conn, { kind: "terminal-exit", id, code: record.exitCode ?? 0 });
		}
		record.subscribers.clear();
		this.#notifyWaiters(record);
		try {
			record.handle.dispose();
		} catch {
			// Already gone; forgetting the record is the contract.
		}
		this.#publishRemoved(record);
	}

	/**
	 * Hand a person-controlled agent terminal back to its agent. When the
	 * foreground cannot be positively identified as the shell itself, the
	 * caller must confirm first — the agent's next input would otherwise
	 * land in whatever program the person left running.
	 */
	async handBack(id: string, confirmed = false): Promise<HandBackResult> {
		const record = this.#records.get(id);
		if (record?.origin !== "agent" || record?.state !== "running" || record?.agentReleased) {
			return "unavailable";
		}
		if (record.control === "agent") return "returned";
		if (!confirmed && inspectForegroundGroup(record.handle.pid) !== "shell") {
			return "needs-confirmation";
		}
		record.control = "agent";
		this.#publish(record);
		return "returned";
	}

	/** Kill everything (daemon shutdown). */
	async disposeAll(): Promise<void> {
		for (const id of [...this.#records.keys()]) await this.closeTerminal(id);
	}

	/* ── agent-handle plumbing (internal) ─────────────────────────────── */

	/** @internal Agent write with the control check. */
	agentWrite(record: TerminalRecord, data: string): void {
		this.#assertAgentControl(record);
		record.handle.write(data);
	}

	/** @internal Deliver a signal to the foreground group. */
	agentSignal(record: TerminalRecord, name: string): boolean {
		this.#assertAgentControl(record);
		if (record.state !== "running") return false;
		const signal = name.toUpperCase().startsWith("SIG") ? name.toUpperCase() : `SIG${name.toUpperCase()}`;
		if (process.platform === "win32") {
			// No process groups on Windows: SIGINT is the terminal's Ctrl-C.
			if (signal === "SIGINT") {
				record.handle.write("\x03");
				return true;
			}
			return false;
		}
		const pid = record.handle.pid;
		if (pid === undefined) return false;
		const pgid = foregroundPgid(pid);
		if (pgid === undefined) return false;
		try {
			process.kill(-pgid, signal as NodeJS.Signals);
			return true;
		} catch {
			return false;
		}
	}

	/** @internal Agent gives the terminal up to the person. */
	agentReleaseRecord(record: TerminalRecord): void {
		if (record.agentReleased) return;
		record.agentReleased = true;
		record.control = "user";
		this.#publish(record);
	}

	/** @internal Agent close: kill when controlled, detach-only when the person's. */
	async closeFromAgent(record: TerminalRecord): Promise<void> {
		if (record.control === "user" && record.origin === "agent") {
			// The shell keeps running for the person; the agent forgets it
			// (and it can no longer be handed back).
			this.agentReleaseRecord(record);
			return;
		}
		await this.closeTerminal(record.id);
	}

	/** @internal Rendered screen lines joined as text. */
	renderScreen(record: TerminalRecord): string {
		const buffer = record.screen.buffer.active;
		const lines: string[] = [];
		for (let i = 0; i < buffer.length; i++) {
			lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
		}
		while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
		return lines.join("\n");
	}

	/** @internal Text-log slice since an absolute mark. */
	readTextSince(record: TerminalRecord, mark: number): { text: string; truncated: boolean } {
		const start = record.textLogBase;
		const endOffset = mark - start;
		if (endOffset < 0) return { text: record.textLog, truncated: true };
		return { text: record.textLog.slice(Math.min(endOffset, record.textLog.length)), truncated: false };
	}

	/** @internal Wait until output sequence advances past `sinceSeq`. */
	waitForChange(record: TerminalRecord, sinceSeq: number, signal?: AbortSignal): Promise<number> {
		if (record.seq > sinceSeq || record.state !== "running") return Promise.resolve(record.seq);
		return new Promise<number>((resolve, reject) => {
			const kick = () => {
				record.waiters.delete(kick);
				signal?.removeEventListener("abort", onAbort);
				resolve(record.seq);
			};
			const onAbort = () => {
				record.waiters.delete(kick);
				const error = new Error("terminal wait aborted");
				error.name = "AbortError";
				reject(error);
			};
			record.waiters.add(kick);
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	}

	#assertAgentControl(record: TerminalRecord): void {
		if (record.control === "user") throw new TerminalUserControlError();
		if (record.state !== "running") throw new Error("terminal has exited");
	}

	async #spawn(spec: {
		sessionId?: string;
		origin: TerminalOrigin;
		control: TerminalControl;
		title: string;
		cwd: string;
		cols: number;
		rows: number;
		command?: string;
		args?: readonly string[];
		extraEnv?: Readonly<Record<string, string>>;
	}): Promise<TerminalRecord> {
		// Load the headless screen before launch so the data subscription below
		// registers synchronously after spawn: output printed during the import
		// window would otherwise be dropped before onData is attached.
		const { Terminal: HeadlessTerminal } = await import("@xterm/headless");
		const handle = await this.#deps.launch({
			cwd: spec.cwd,
			cols: spec.cols,
			rows: spec.rows,
			...(spec.command !== undefined ? { command: spec.command } : {}),
			...(spec.args !== undefined ? { args: spec.args } : {}),
			...(spec.extraEnv !== undefined ? { extraEnv: spec.extraEnv } : {}),
		});
		const id = `term-${++this.#terminalSeq}`;
		const screen = new HeadlessTerminal({
			cols: spec.cols,
			rows: spec.rows,
			scrollback: SCREEN_SCROLLBACK_LINES,
			allowProposedApi: true,
		});
		const record: TerminalRecord = {
			id,
			...(spec.sessionId !== undefined ? { sessionId: spec.sessionId } : {}),
			origin: spec.origin,
			control: spec.control,
			title: spec.title,
			cwd: spec.cwd,
			cols: spec.cols,
			rows: spec.rows,
			state: "running",
			createdAt: this.#deps.now?.() ?? Date.now(),
			agentReleased: false,
			handle,
			screen,
			screenChain: Promise.resolve(),
			rawTail: "",
			textLog: "",
			textLogBase: 0,
			seq: 0,
			lastOutputAt: 0,
			subscribers: new Set(),
			waiters: new Set(),
		};
		this.#records.set(id, record);

		handle.onData(data => {
			if (!this.#records.has(id)) return;
			record.lastOutputAt = this.#deps.now?.() ?? Date.now();
			const raw = appendCapped(record.rawTail, data, RAW_TAIL_CHARS);
			record.rawTail = raw.text;
			const text = appendCapped(record.textLog, stripAnsi(data), TEXT_LOG_CHARS);
			record.textLog = text.text;
			record.textLogBase += text.dropped;
			record.seq++;
			record.screenChain = record.screenChain.then(
				() =>
					new Promise<void>(resolve => {
						record.screen.write(data, () => resolve());
					}),
			);
			// A screen-write failure must not wedge the chain for later reads.
			record.screenChain = record.screenChain.catch(() => {});
			for (const conn of record.subscribers) {
				this.#emit(conn, { kind: "terminal-output", id, data });
			}
			this.#notifyWaiters(record);
		});
		handle.onExit(code => {
			if (!this.#records.has(id)) return;
			record.state = "exited";
			record.exitCode = code ?? 0;
			for (const conn of record.subscribers) {
				this.#emit(conn, { kind: "terminal-exit", id, code: record.exitCode });
			}
			this.#notifyWaiters(record);
			this.#publish(record);
		});

		this.#publish(record);
		return record;
	}

	#publish(record: TerminalRecord): void {
		const info = this.infoOf(record);
		for (const listener of this.#stateListeners) listener(info);
		for (const conn of record.subscribers) {
			this.#emit(conn, { kind: "terminal-state", id: record.id, info });
		}
	}

	#publishRemoved(record: TerminalRecord): void {
		const info = this.infoOf(record);
		for (const listener of this.#stateListeners) listener(info);
	}

	#notifyWaiters(record: TerminalRecord): void {
		for (const kick of [...record.waiters]) kick();
	}

	#emit(conn: unknown, event: TerminalDownstream): void {
		this.#deps.sink?.(conn, event);
	}
}

function clampSize(value: number | undefined, fallback: number): number {
	if (value === undefined || !Number.isFinite(value)) return fallback;
	return Math.min(500, Math.max(1, Math.floor(value)));
}

function sanitizeTitle(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	const trimmed = value.trim();
	if (trimmed.length === 0 || trimmed.length > TITLE_MAX_CHARS) return undefined;
	return trimmed;
}

/** Settings read access the launcher needs (provider selection only). */
export interface TerminalLauncherSettings {
	getRaw(key: string): unknown;
}

export interface TerminalPtyLauncherDeps {
	/** Live settings read (daemon RPC settings, or the plugin settings facade). */
	readonly settings: () => Promise<TerminalLauncherSettings | null>;
	/** Backend registry to resolve providers from. */
	readonly registry?: TerminalRegistry;
	/** Ensure provider component fibers are loaded before resolving. */
	readonly prepare?: () => Promise<void>;
}

/**
 * The default PTY launcher: provider resolution (manifest > settings >
 * auto) and shell/env handling aligned with opencode ($SHELL → platform
 * default, login shell for bash-likes, TERM/COLORTERM forced, Electron
 * artifacts stripped). Shared by the daemon's TerminalService fallback and
 * the `musepi-terminal` host plugin's session-terminals service, so both
 * launch identically. An explicit argv (sandbox-confined shell) wins over
 * the default shell pick.
 */
/**
 * Detect Microsoft Store App Execution Alias stubs under
 * `%LOCALAPPDATA%\Microsoft\WindowsApps\`. Those 0-byte reparse points fail
 * when spawned directly through `bun-pty` / `portable-pty` ConPTY.
 */
function isWindowsAppExecutionAlias(exePath: string): boolean {
	return /[/\\]microsoft[/\\]windowsapps[/\\]/i.test(exePath);
}

/**
 * Pick the default interactive shell for a user terminal.
 *
 * On Windows, prefer a directly-executable PowerShell 7 (`pwsh.exe`, excluding
 * 0-byte Microsoft Store `WindowsApps` aliases that `bun-pty` cannot spawn) and
 * fall back to Windows PowerShell 5.1 (`powershell.exe`) with `PSModulePath`
 * sanitized so it never inherits PowerShell 7 module directories.
 */
export function resolveDefaultTerminalShell(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
	which: (cmd: string) => string | null = cmd => (typeof Bun !== "undefined" ? Bun.which(cmd) : null),
): string {
	if (env.SHELL) return env.SHELL;
	if (platform === "win32") {
		const pwsh = which("pwsh.exe") || which("pwsh");
		if (pwsh && !isWindowsAppExecutionAlias(pwsh)) return pwsh;
		return "powershell.exe";
	}
	return "bash";
}

/**
 * Clean parent-shell environment leakage before spawning a terminal PTY.
 *
 * When Windows PowerShell 5.1 (`powershell.exe`) is launched from a PowerShell
 * 7 (`pwsh`) parent process, the inherited `PSModulePath` points at PowerShell
 * 7's module directories and breaks built-in 5.1 cmdlets such as
 * `Import-PowerShellDataFile`. Dropping `PSModulePath` lets Windows PowerShell
 * 5.1 reconstruct its own clean default module path on startup.
 */
export function sanitizeWindowsPowerShellEnv(
	platform: NodeJS.Platform,
	shell: string,
	env: Record<string, string>,
): void {
	if (platform !== "win32") return;
	const base = shell.replace(/^.*[/\\]/, "").toLowerCase();
	if (base === "powershell.exe" || base === "powershell") {
		for (const key of Object.keys(env)) {
			if (key.toLowerCase() === "psmodulepath") delete env[key];
		}
	}
}

export function createTerminalPtyLauncher(deps: TerminalPtyLauncherDeps): TerminalPtyLauncher {
	const registry = deps.registry ?? defaultTerminalRegistry;
	return async request => {
		await deps.prepare?.();
		const path = await import("node:path");
		const fs = await import("node:fs");
		const platform = process.platform;
		let command = request.command;
		let args: string[] = request.args ? [...request.args] : [];
		if (!command) {
			command = resolveDefaultTerminalShell(platform, process.env);
			const base = path.basename(command).toLowerCase();
			args = ["bash", "zsh", "sh", "dash", "ksh"].includes(base) ? ["-l"] : [];
		}
		let realCwd = request.cwd;
		try {
			if (!realCwd || !fs.statSync(realCwd).isDirectory()) realCwd = process.env.HOME || "/";
		} catch {
			realCwd = process.env.HOME || "/";
		}
		const env: Record<string, string> = {
			...process.env,
			TERM: "xterm-256color",
			COLORTERM: "truecolor",
			SHELL: command,
			COLUMNS: String(request.cols),
			LINES: String(request.rows),
			// GUI-spawned daemons inherit Electron/node-child artifacts that
			// would leak into every pty shell (ELECTRON_RUN_AS_NODE turns
			// `node`/`npx` into Electron's node; NODE_CHANNEL_FD points at a
			// dead IPC fd; BASH_ENV/ENV silently alter shell startup).
			APPLE_SUPPRESS_DEVELOPER_TOOL_POPUP: "1",
			GIT_TERMINAL_PROMPT: "0",
		};
		// Caller environment merges under the protected launch variables.
		if (request.extraEnv) {
			for (const [key, value] of Object.entries(request.extraEnv)) {
				if (key === "TERM" || key === "COLORTERM" || key === "SHELL" || key === "COLUMNS" || key === "LINES")
					continue;
				env[key] = value;
			}
		}
		for (const k of [
			"ELECTRON_RUN_AS_NODE",
			"NODE_CHANNEL_FD",
			"BASH_ENV",
			"BASH_XTRACEFD",
			"ENV",
			"ARGV0",
		] as const) {
			delete env[k];
		}
		if (platform === "win32") {
			env.LC_ALL = "C.UTF-8";
			env.LC_CTYPE = "C.UTF-8";
			env.LANG = "C.UTF-8";
			sanitizeWindowsPowerShellEnv(platform, command, env);
		}

		// No registered backend yet (host plugins not mounted): fall back to
		// the builtin backends so a bare TerminalService still launches.
		if (!registry.hasBackend("bun-pty") && !registry.hasBackend("node-pty")) {
			const { registerBuiltinTerminalBackends } = await import("./terminal-provider.ts");
			registerBuiltinTerminalBackends(registry);
		}
		const { getTerminalProvider, resolveTerminalProvider } = await import("./terminal-provider.ts");
		const settings = await deps.settings().catch(() => null);
		const manifestProvider = await (async () => {
			try {
				const { getSessionState } = await import("../assembly/index.ts");
				return getSessionState().manifest?.seams.terminal?.provider ?? null;
			} catch {
				return null;
			}
		})();
		const provider = getTerminalProvider(
			resolveTerminalProvider((settings ?? { getRaw: () => undefined }) as never, manifestProvider ?? undefined),
			registry,
		);
		return provider.open(realCwd, request.cols, request.rows, command, args, env);
	};
}

/** Process-wide default registry (tools reach it without daemon wiring). */
let defaultSessionTerminals: SessionTerminals | undefined;

/** Install the process-wide registry (the daemon's TerminalService does). */
export function setDefaultSessionTerminals(terminals: SessionTerminals): void {
	defaultSessionTerminals = terminals;
}

/** The process-wide registry, if a host installed one. */
export function getDefaultSessionTerminals(): SessionTerminals | undefined {
	return defaultSessionTerminals;
}
