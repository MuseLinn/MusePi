import * as path from "node:path";
import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolContext, AgentToolResult, AgentToolUpdateCallback } from "@musepi/pi-agent-core";
import { prompt } from "@musepi/pi-utils";
import type { SandboxPolicy } from "@musepi/sandbox";
import {
	type AgentTerminalHandle,
	getDefaultSessionTerminals,
	type SessionTerminals,
	TerminalLimitError,
	TerminalUserControlError,
} from "../daemon/session-terminals";
import terminalCloseDescription from "../prompts/tools/terminal_close.md" with { type: "text" };
import terminalListDescription from "../prompts/tools/terminal_list.md" with { type: "text" };
import terminalOpenDescription from "../prompts/tools/terminal_open.md" with { type: "text" };
import terminalReadDescription from "../prompts/tools/terminal_read.md" with { type: "text" };
import terminalSendDescription from "../prompts/tools/terminal_send.md" with { type: "text" };
import terminalSignalDescription from "../prompts/tools/terminal_signal.md" with { type: "text" };
import userTerminalListDescription from "../prompts/tools/user_terminal_list.md" with { type: "text" };
import userTerminalReadDescription from "../prompts/tools/user_terminal_read.md" with { type: "text" };
import { resolveApprovalMode } from "./approval-mode";
import type { ToolSession } from "./contract";
import { ConfinementRequiredError, needsConfinement, resolveSandboxMode } from "./execution/confine";
import { confineArgv } from "./execution/sandbox-provider";
import { ToolAbortError } from "./tool-errors";

/**
 * Visible persistent terminals for the agent. `terminal_open` spawns a shell
 * that appears as a tab in the user's dock: the person can watch and type
 * into it (first real keystrokes take control; agent writes then fail until
 * hand-back), while `bash` remains the path for short commands and anything
 * needing approval. Agent terminals run under the session sandbox policy —
 * a confined session whose host cannot confine refuses to open one rather
 * than running loose.
 */

export interface TerminalToolDetails {
	terminalId?: string;
	title?: string;
	control?: string;
	state?: string;
	status?: string;
	truncated?: boolean;
	error?: string;
}

const MAX_RESULT_CHARS = 64 * 1024;
const OPEN_STARTUP_TIMEOUT_MS = 15_000;
const SEND_PROMPT_QUIET_MS = 300;
const SEND_UNKNOWN_QUIET_MS = 1000;
const SEND_DEFAULT_TIMEOUT_MS = 30_000;

function tailChars(text: string, cap: number): { text: string; truncated: boolean } {
	if (text.length <= cap) return { text, truncated: false };
	return { text: text.slice(text.length - cap), truncated: true };
}

function ok(text: string, details: TerminalToolDetails): AgentToolResult<TerminalToolDetails> {
	return { content: [{ type: "text", text }], details };
}

function fail(text: string, details: TerminalToolDetails = {}): AgentToolResult<TerminalToolDetails> {
	return { content: [{ type: "text", text: `Error: ${text}` }], details: { ...details, error: text }, isError: true };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(new ToolAbortError("cancelled"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

interface TerminalSurface {
	readonly core: SessionTerminals;
	readonly sessionId: string;
}

/** Resolve the shared core + this session's id, or an error result. */
function resolveSurface(session: ToolSession): TerminalSurface | AgentToolResult<TerminalToolDetails> {
	const core = getDefaultSessionTerminals();
	if (!core) {
		return fail("terminal surface is unavailable in this host (no terminal core is installed)");
	}
	const sessionId = session.getSessionId?.();
	if (!sessionId) {
		return fail("terminal tools need a session id; this session has none");
	}
	return { core, sessionId };
}

function isSubagent(session: ToolSession): boolean {
	return (session.taskDepth ?? 0) > 0;
}

/** The caller's own terminal handle, ownership-checked. */
function ownHandle(surface: TerminalSurface, id: string): AgentTerminalHandle | AgentToolResult<TerminalToolDetails> {
	return (
		surface.core.agentHandleFor(id, surface.sessionId) ??
		fail(`unknown terminal in this session: ${id}`, { terminalId: id })
	);
}

type SendOutcome = "idle" | "stdin_read" | "timeout" | "session_exit";

/** Wait for output to go quiet (or the terminal to exit / the deadline). */
async function waitForQuiet(
	handle: AgentTerminalHandle,
	options: { signal?: AbortSignal; timeoutMs: number; requireOutput: boolean },
): Promise<"quiet" | "timeout" | "exited"> {
	const deadline = Date.now() + options.timeoutMs;
	let lastSeq = handle.seq();
	let lastChangeAt = Date.now();
	let sawOutput = lastSeq > 0;
	for (;;) {
		if (options.signal?.aborted) throw new ToolAbortError("cancelled");
		const info = handle.info();
		if (info.state === "exited") return "exited";
		const seq = handle.seq();
		if (seq !== lastSeq) {
			lastSeq = seq;
			lastChangeAt = Date.now();
			sawOutput = true;
		}
		const quietFor = Date.now() - lastChangeAt;
		if (sawOutput && quietFor >= SEND_PROMPT_QUIET_MS) return "quiet";
		if (!options.requireOutput && quietFor >= SEND_PROMPT_QUIET_MS) return "quiet";
		if (Date.now() >= deadline) return "timeout";
		await sleep(40, options.signal);
	}
}

/** Sandbox-confine the shell argv for a confined session; {} when unconfined. */
async function confinedShellArgv(
	session: ToolSession,
	ctx: AgentToolContext,
	cwd: string,
	sessionId: string,
	signal?: AbortSignal,
): Promise<{ command?: string; args?: string[] }> {
	const settings = session.settings;
	const mode = resolveSandboxMode(
		resolveApprovalMode(settings).mode,
		settings.get("tools.sandboxMode") as string | undefined,
	);
	if (!needsConfinement(mode)) return {};
	const shell = process.env.SHELL || (process.platform === "win32" ? "powershell.exe" : "bash");
	const base = path.basename(shell).toLowerCase();
	const shellArgs = ["bash", "zsh", "sh", "dash", "ksh"].includes(base) ? ["-l"] : [];
	try {
		const confined = await confineArgv(
			{ sandbox: ctx.sandbox },
			[shell, ...shellArgs],
			{
				mode: mode as Exclude<typeof mode, "danger-full-access">,
				workspaceRoot: cwd,
				sessionId: sessionId as SandboxPolicy["sessionId"],
				...(session.additionalDirectories?.length
					? { additionalWritableRoots: session.additionalDirectories }
					: {}),
			},
			signal,
		);
		const argv = [...confined.argv];
		return { command: argv[0] as string, args: argv.slice(1) };
	} catch (error) {
		if (error instanceof ConfinementRequiredError) throw error;
		throw new ConfinementRequiredError(mode, error instanceof Error ? error.message : String(error));
	}
}

const terminalOpenSchema = type({
	"title?": type("string").describe("tab title shown to the user (1–120 chars)"),
	"cwd?": type("string").describe("working directory (defaults to the session cwd)"),
	"cols?": type("number").describe("initial columns"),
	"rows?": type("number").describe("initial rows"),
});

export class TerminalOpenTool implements AgentTool<typeof terminalOpenSchema, TerminalToolDetails> {
	readonly name = "terminal_open";
	readonly approval = "exec" as const;
	readonly label = "Open Terminal";
	readonly summary = "Open a visible persistent terminal in the user's dock";
	readonly description: string = prompt.render(terminalOpenDescription);
	readonly parameters = terminalOpenSchema;
	readonly concurrency = "exclusive" as const;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		params: typeof terminalOpenSchema.infer,
		signal?: AbortSignal,
		_onUpdate?: AgentToolUpdateCallback<TerminalToolDetails>,
		ctx?: AgentToolContext,
	): Promise<AgentToolResult<TerminalToolDetails>> {
		const surface = resolveSurface(this.session);
		if ("content" in surface) return surface;
		if (isSubagent(this.session)) {
			return fail("subagents cannot open terminals: they would not appear in the session the user is viewing");
		}
		const cwd = params.cwd ? path.resolve(this.session.cwd, params.cwd) : this.session.cwd;
		let confined: { command?: string; args?: string[] };
		try {
			confined = await confinedShellArgv(
				this.session,
				ctx ?? ({} as AgentToolContext),
				cwd,
				surface.sessionId,
				signal,
			);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			return fail(`${detail}. Run the command with bash instead, where approval can be requested.`);
		}
		let handle: AgentTerminalHandle;
		try {
			handle = await surface.core.openForAgent(surface.sessionId, {
				title: params.title?.trim() || surface.sessionId,
				cwd,
				cols: params.cols,
				rows: params.rows,
				command: confined.command,
				args: confined.args,
				extraEnv: { PAGER: "cat", GIT_PAGER: "cat" },
			});
		} catch (error) {
			if (error instanceof TerminalLimitError) return fail(error.message, { error: error.message });
			const detail = error instanceof Error ? error.message : String(error);
			return fail(detail);
		}
		await waitForQuiet(handle, { signal, timeoutMs: OPEN_STARTUP_TIMEOUT_MS, requireOutput: true }).catch(
			() => undefined,
		);
		const screen = tailChars(await handle.readScreen(), MAX_RESULT_CHARS);
		const info = handle.info();
		return ok(screen.text || "(terminal started with no output)", {
			terminalId: handle.id,
			title: info.title,
			control: info.control,
			state: info.state,
			truncated: screen.truncated,
		});
	}
}

const terminalSendSchema = type({
	id: type("string").describe("terminal id from terminal_open / terminal_list"),
	text: type("string").describe("text to type into the terminal"),
	"enter?": type("boolean").describe("submit with Enter after the text (default true)"),
	"timeoutMs?": type("number").describe("max wait for output to settle (default 30000)"),
});

export class TerminalSendTool implements AgentTool<typeof terminalSendSchema, TerminalToolDetails> {
	readonly name = "terminal_send";
	readonly approval = "exec" as const;
	readonly label = "Send To Terminal";
	readonly summary = "Type into a visible terminal and wait for its output";
	readonly description: string = prompt.render(terminalSendDescription);
	readonly parameters = terminalSendSchema;
	readonly concurrency = "exclusive" as const;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		params: typeof terminalSendSchema.infer,
		signal?: AbortSignal,
		_onUpdate?: AgentToolUpdateCallback<TerminalToolDetails>,
	): Promise<AgentToolResult<TerminalToolDetails>> {
		const surface = resolveSurface(this.session);
		if ("content" in surface) return surface;
		const handle = ownHandle(surface, params.id);
		if ("content" in handle) return handle;

		const mark = handle.mark();
		try {
			handle.write(params.text + (params.enter === false ? "" : "\r"));
		} catch (error) {
			if (error instanceof TerminalUserControlError) {
				return fail("the user is controlling this terminal; you can only read it until they hand it back", {
					terminalId: params.id,
					control: "user",
				});
			}
			throw error;
		}

		const timeoutMs = params.timeoutMs && params.timeoutMs > 0 ? params.timeoutMs : SEND_DEFAULT_TIMEOUT_MS;
		const deadline = Date.now() + timeoutMs;
		let outcome: SendOutcome = "timeout";
		let lastSeq = handle.seq();
		let lastChangeAt = Date.now();
		for (;;) {
			if (signal?.aborted) {
				// Interrupting the command this send started, then surfacing abort.
				try {
					handle.signal("SIGINT");
				} catch {
					// User-controlled mid-wait: nothing to interrupt.
				}
				throw new ToolAbortError("cancelled");
			}
			const info = handle.info();
			if (info.state === "exited") {
				outcome = "session_exit";
				break;
			}
			const seq = handle.seq();
			if (seq !== lastSeq) {
				lastSeq = seq;
				lastChangeAt = Date.now();
			}
			const quietFor = Date.now() - lastChangeAt;
			if (quietFor >= SEND_PROMPT_QUIET_MS) {
				const foreground = handle.inspectForeground();
				if (foreground === "other") {
					outcome = "stdin_read";
					break;
				}
				if (foreground === "shell" || quietFor >= SEND_UNKNOWN_QUIET_MS) {
					outcome = "idle";
					break;
				}
			}
			if (Date.now() >= deadline) {
				outcome = "timeout";
				break;
			}
			await sleep(40, signal).catch(() => undefined);
		}

		const since = handle.readSince(mark);
		const text = tailChars(since.text, MAX_RESULT_CHARS);
		const note =
			outcome === "stdin_read"
				? "[the terminal program is waiting for input]"
				: outcome === "timeout"
					? "[still running]"
					: outcome === "session_exit"
						? "[terminal exited]"
						: "";
		return ok([text.text, note].filter(Boolean).join("\n") || "(no output)", {
			terminalId: params.id,
			status: outcome,
			truncated: text.truncated || since.truncated,
		});
	}
}

const terminalReadSchema = type({
	id: type("string").describe("terminal id"),
	"lines?": type("number").describe("tail lines of the rendered screen to return (default 80)"),
});

export class TerminalReadTool implements AgentTool<typeof terminalReadSchema, TerminalToolDetails> {
	readonly name = "terminal_read";
	readonly approval = "read" as const;
	readonly label = "Read Terminal";
	readonly summary = "Read a terminal's rendered screen";
	readonly description: string = prompt.render(terminalReadDescription);
	readonly parameters = terminalReadSchema;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		params: typeof terminalReadSchema.infer,
	): Promise<AgentToolResult<TerminalToolDetails>> {
		const surface = resolveSurface(this.session);
		if ("content" in surface) return surface;
		const handle = ownHandle(surface, params.id);
		if ("content" in handle) return handle;
		const screen = await handle.readScreen();
		const lines = screen.split("\n");
		const wanted = params.lines && params.lines > 0 ? Math.floor(params.lines) : 80;
		const tail = lines.slice(-wanted).join("\n");
		const capped = tailChars(tail, MAX_RESULT_CHARS);
		const info = handle.info();
		return ok(capped.text || "(blank screen)", {
			terminalId: params.id,
			control: info.control,
			state: info.state,
			truncated: capped.truncated,
		});
	}
}

const terminalListSchema = type({});

export class TerminalListTool implements AgentTool<typeof terminalListSchema, TerminalToolDetails> {
	readonly name = "terminal_list";
	readonly approval = "read" as const;
	readonly label = "List Terminals";
	readonly summary = "List this session's terminals and who controls each";
	readonly description: string = prompt.render(terminalListDescription);
	readonly parameters = terminalListSchema;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		_params: typeof terminalListSchema.infer,
	): Promise<AgentToolResult<TerminalToolDetails>> {
		void _params;
		const surface = resolveSurface(this.session);
		if ("content" in surface) return surface;
		const mine = surface.core.list(surface.sessionId).filter(info => info.origin === "agent" && !info.agentReleased);
		if (mine.length === 0) return ok("(no terminals open)", {});
		const text = mine
			.map(info => `${info.id} ${info.title} control=${info.control} state=${info.state} cwd=${info.cwd}`)
			.join("\n");
		return ok(text, {});
	}
}

const terminalCloseSchema = type({
	id: type("string").describe("terminal id"),
});

export class TerminalCloseTool implements AgentTool<typeof terminalCloseSchema, TerminalToolDetails> {
	readonly name = "terminal_close";
	readonly approval = "exec" as const;
	readonly label = "Close Terminal";
	readonly summary = "Close one of this session's terminals";
	readonly description: string = prompt.render(terminalCloseDescription);
	readonly parameters = terminalCloseSchema;
	readonly concurrency = "exclusive" as const;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		params: typeof terminalCloseSchema.infer,
	): Promise<AgentToolResult<TerminalToolDetails>> {
		const surface = resolveSurface(this.session);
		if ("content" in surface) return surface;
		const handle = ownHandle(surface, params.id);
		if ("content" in handle) return handle;
		const wasUserControlled = handle.info().control === "user";
		await handle.close();
		return ok(
			wasUserControlled
				? "removed from your list; the shell keeps running for the user and can no longer be handed back"
				: "closed",
			{ terminalId: params.id, state: "closed" },
		);
	}
}

const terminalSignalSchema = type({
	id: type("string").describe("terminal id"),
	signal: type("string").describe("signal name: INT, TERM, HUP or QUIT"),
});

export class TerminalSignalTool implements AgentTool<typeof terminalSignalSchema, TerminalToolDetails> {
	readonly name = "terminal_signal";
	readonly approval = "exec" as const;
	readonly label = "Signal Terminal";
	readonly summary = "Send a signal to a terminal's foreground process";
	readonly description: string = prompt.render(terminalSignalDescription);
	readonly parameters = terminalSignalSchema;
	readonly concurrency = "exclusive" as const;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		params: typeof terminalSignalSchema.infer,
	): Promise<AgentToolResult<TerminalToolDetails>> {
		const surface = resolveSurface(this.session);
		if ("content" in surface) return surface;
		const handle = ownHandle(surface, params.id);
		if ("content" in handle) return handle;
		try {
			const delivered = handle.signal(params.signal);
			return ok(delivered ? `signal ${params.signal} delivered` : `signal ${params.signal} could not be delivered`, {
				terminalId: params.id,
				status: delivered ? "delivered" : "undelivered",
			});
		} catch (error) {
			if (error instanceof TerminalUserControlError) {
				return fail("the user is controlling this terminal", { terminalId: params.id, control: "user" });
			}
			throw error;
		}
	}
}

const userTerminalListSchema = type({});

export class UserTerminalListTool implements AgentTool<typeof userTerminalListSchema, TerminalToolDetails> {
	readonly name = "user_terminal_list";
	readonly approval = "read" as const;
	readonly label = "List User Terminals";
	readonly summary = "List the terminals the user controls in this session (read-only)";
	readonly description: string = prompt.render(userTerminalListDescription);
	readonly parameters = userTerminalListSchema;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		_params: typeof userTerminalListSchema.infer,
	): Promise<AgentToolResult<TerminalToolDetails>> {
		void _params;
		const surface = resolveSurface(this.session);
		if ("content" in surface) return surface;
		if (isSubagent(this.session)) {
			return fail("subagents cannot see the user's terminals");
		}
		const core = surface.core;
		// Foreground state is an async-ish probe on POSIX; the list reads it
		// per terminal through the handle-less core probe when available.
		const mine = core.list(surface.sessionId).filter(info => info.origin === "user" || info.control === "user");
		if (mine.length === 0) return ok("(no user terminals)", {});
		const lines: string[] = [];
		for (const info of mine) {
			const handle = core.agentHandleFor(info.id, surface.sessionId);
			const foreground = handle?.inspectForeground() ?? "unknown";
			const running = foreground === "other" ? "yes" : foreground === "shell" ? "no" : "unknown";
			lines.push(`${info.id} ${info.title} cwd=${info.cwd} command running: ${running}`);
		}
		return ok(lines.join("\n"), {});
	}
}

const userTerminalReadSchema = type({
	id: type("string").describe("terminal id from user_terminal_list"),
	"lines?": type("number").describe("tail lines to return (default 50)"),
});

export class UserTerminalReadTool implements AgentTool<typeof userTerminalReadSchema, TerminalToolDetails> {
	readonly name = "user_terminal_read";
	readonly approval = "read" as const;
	readonly label = "Read User Terminal";
	readonly summary = "Read the screen of a terminal the user controls";
	readonly description: string = prompt.render(userTerminalReadDescription);
	readonly parameters = userTerminalReadSchema;
	readonly strict = true;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		params: typeof userTerminalReadSchema.infer,
	): Promise<AgentToolResult<TerminalToolDetails>> {
		const surface = resolveSurface(this.session);
		if ("content" in surface) return surface;
		if (isSubagent(this.session)) {
			return fail("subagents cannot read the user's terminals");
		}
		const handle = ownHandle(surface, params.id);
		if ("content" in handle) return handle;
		const screen = await handle.readScreen();
		const allLines = screen.split("\n");
		const wanted = params.lines && params.lines > 0 ? Math.floor(params.lines) : 50;
		const begin = Math.max(1, allLines.length - wanted + 1);
		const tail = tailChars(allLines.slice(begin - 1).join("\n"), MAX_RESULT_CHARS);
		return ok(`${tail.text}\n[lines ${begin}-${allLines.length} of ${allLines.length}]`, {
			terminalId: params.id,
			truncated: tail.truncated,
		});
	}
}
