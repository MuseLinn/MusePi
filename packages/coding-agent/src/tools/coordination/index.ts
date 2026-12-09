/**
 * Hub tool — the single agent-coordination surface: peer messaging over the
 * IrcBus, lifecycle control for async background jobs, and supervision of
 * project-scoped long-running processes (launch).
 *
 * Op families:
 * - messaging: `send` (with `to`), `inbox`, `list`, `wait` (with `from`);
 * - processes: `start`, `ps`, `logs`, `stop`, `restart`, `describe`, plus
 *   `send`/`wait` when they carry a process `name`.
 *
 * Background-job control used to live here as `jobs`/`cancel`. It is now the
 * standalone `job_list` / `job_kill` / `job_output` tools, named the way dsh
 * names them: the `op` switch hid three unrelated domains behind one word, and
 * `task.md` had to teach the model to call `hub jobs` to collect a subagent.
 * `wait` stays because it still races a job against a peer message.
 *
 * The unified `wait` blocks until the FIRST of: a matching peer message, a
 * watched job settling, the wait window elapsing, or a steering interrupt.
 * Job results always deliver themselves when they finish — `wait` exists for
 * when the agent has nothing else to do.
 */

import { type } from "@musepi/musepi-type";
import type {
	AgentTool,
	AgentToolContext,
	AgentToolResult,
	AgentToolUpdateCallback,
	ToolApprovalDecision,
} from "@musepi/pi-agent-core";
import type { ToolExample } from "@musepi/pi-ai";
import type { Component } from "@musepi/pi-tui";
import { prompt } from "@musepi/pi-utils";
import type { RenderResultOptions } from "../../extensibility/custom-tools/types";
import processDescription from "../../prompts/tools/process.md" with { type: "text" };
import type { AgentRegistry } from "../../registry/agent-registry";
import type { Theme } from "../../render/theme/theme";
import type { ToolSession } from "..";
import { jobsRenderCall, jobsRenderResult } from "./jobs";
import {
	executeLaunch,
	type LaunchParams,
	type LaunchRenderArgs,
	type LaunchToolDetails,
	launchRenderCall,
	launchRenderResult,
} from "./launch";
import { messagingRenderCall, messagingRenderResult } from "./messaging";
import {
	type CoordinationDetails,
	type CoordinationRenderArgs,
	type CoordinationToolDetails,
	hubErrorResult,
} from "./types";
import { executeWait } from "./wait";

export { isWaitingPollDetails } from "./jobs";
export type { LaunchParams, LaunchToolDetails } from "./launch";
export { createIrcMessageCard, isIrcEnabled } from "./messaging";
export * from "./names";
export { CheckInboxTool, ListAgentsTool } from "./peer-tools";
export { SendMessageTool } from "./send-message";
export * from "./types";

const hubSchema = type({
	// `send` here means "write to a process's stdin" — NOT peer messaging, which is
	// `send_message`. Kept in the op set because a REPL/debugger needs it, and named
	// `send` only because the launch broker's operation is called that.
	op: type("'send' | 'wait' | 'start' | 'ps' | 'logs' | 'stop' | 'restart' | 'describe'").describe(
		"process operation",
	),
	"from?": type("string").describe("wait without name: only accept a message from this agent id"),
	"timeoutMs?": type("number").describe("wait without name: message timeout in milliseconds (0 waits indefinitely)"),
	"name?": type("string <= 48").describe("process ops: stable project-scoped launch name"),
	"application?": type("string > 0").describe("start: executable or application path"),
	"args?": type("string[]").describe("start: argv passed directly to the application"),
	"env?": type({ "[string]": "string" }).describe("start: extra environment variables"),
	"cwd?": type("string").describe("start: working directory; defaults to the session directory"),
	"pty?": type("boolean").describe("start: allocate an interactive PTY; default true"),
	"ready?": type({
		"log?": type("string > 0").describe("regex matched against output"),
		"port?": type("number").describe("TCP port that must accept connections"),
		"host?": type("string > 0").describe("TCP readiness host; default 127.0.0.1"),
		"timeout?": type("number > 0").describe("seconds to wait; default 30"),
	}).describe("start: readiness conditions; all supplied conditions must pass"),
	"restart?": type("'no' | 'on-failure' | 'always'").describe("start: restart policy; default no"),
	"persist?": type("boolean").describe("start: survive the last musepi client exiting; default false"),
	"detached?": type("boolean").describe(
		"start: survive every musepi and broker exit; implies persist and disables PTY input",
	),
	"lines?": type("number > 0").describe("logs: output lines; default 100, max 1000"),
	"head?": type("boolean").describe("logs: read from the beginning instead of the tail"),
	"grep?": type("string > 0").describe("logs: regex filter"),
	"follow?": type("boolean").describe("logs: wait for output newer than cursor"),
	"cursor?": type("number >= 0").describe("logs: output cursor returned by an earlier call"),
	"for?": type("'ready' | 'exit'").describe("wait with name: lifecycle condition; default exit"),
	"pattern?": type("string > 0").describe("wait with name: output regex; takes precedence over for"),
	"text?": type("string > 0").describe("send with name: stdin text"),
	"enter?": type("boolean").describe("send with name: append Enter after text; default true"),
	"keys?": type("string[]").describe("send with name: terminal keys after text"),
	"signal?": type("'SIGINT' | 'SIGTERM' | 'SIGHUP' | 'SIGQUIT' | 'SIGKILL'").describe(
		"send with name: process-tree signal",
	),
	"timeout?": type("number > 0").describe("logs/stop/wait with name: max seconds; default 30 (stop: 5)"),
});

type HubParams = typeof hubSchema.infer;

interface MessagingDeps {
	registry: AgentRegistry;
	senderId: string;
	settings: ToolSession["settings"];
}

const PROGRESS_INTERVAL_MS = 500;

/** Mutating process ops require exec approval; messaging and inspection are read-only. */
function hubApproval(params: unknown): ToolApprovalDecision {
	if (typeof params !== "object" || params === null || !("op" in params)) return "exec";
	const op = params.op;
	switch (op) {
		case "wait":
		case "inbox":
		case "list":
		case "ps":
		case "logs":
		case "describe":
			return "read";
		case "send": {
			// Peer DMs are read-tier; writing to a process stdin is exec-tier.
			const name = "name" in params ? params.name : undefined;
			const to = "to" in params ? params.to : undefined;
			return typeof name === "string" && name.length > 0 && !to ? "exec" : "read";
		}
		default:
			// start / stop / restart and anything unrecognized.
			return "exec";
	}
}

export class ProcessTool implements AgentTool<typeof hubSchema, CoordinationToolDetails> {
	readonly name = "process";
	readonly approval = hubApproval;
	readonly label = "Process";
	readonly summary = "Supervise project-scoped long-running processes, and wait on peer messages";
	readonly description: string;
	readonly parameters = hubSchema;
	readonly strict = true;
	readonly interruptible = (params: Partial<HubParams>): boolean => {
		if (params.op === "wait") return true;
		return params.op === "logs" && params.follow === true;
	};
	readonly loadMode = "essential";

	readonly examples: readonly ToolExample<typeof hubSchema.infer>[] = [
		{
			caption: "Start a dev server and wait for its log banner and port",
			call: {
				op: "start",
				name: "web",
				application: "bun",
				args: ["run", "dev"],
				ready: { log: "Local:.*http", port: 5173, timeout: 30 },
			},
		},
		{
			caption: "Follow process output after a cursor",
			call: { op: "logs", name: "web", follow: true, cursor: 1842, timeout: 30 },
		},
		{
			caption: "Drive a REPL/debugger over stdin",
			call: { op: "send", name: "debugger", text: "breakpoint set --name main" },
		},
		{
			caption: "Interrupt a process",
			call: { op: "send", name: "debugger", keys: ["CTRL_C"] },
		},
		{
			caption: "Block until a process is ready",
			call: { op: "wait", name: "web", for: "ready", timeout: 30 },
		},
	];

	constructor(private readonly session: ToolSession) {
		this.description = prompt.render(processDescription);
	}

	/** Messaging deps when this session can address peers; null otherwise. */
	#messaging(): MessagingDeps | null {
		const registry = this.session.agentRegistry;
		const senderId = this.session.getAgentId?.() ?? null;
		if (!registry || !senderId) return null;
		return { registry, senderId, settings: this.session.settings };
	}

	async execute(
		_toolCallId: string,
		params: HubParams,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<CoordinationToolDetails>,
		_context?: AgentToolContext,
	): Promise<AgentToolResult<CoordinationToolDetails>> {
		switch (params.op) {
			case "send":
				// Writes a process's stdin; `name` is required and peer `to` is gone.
				if (!params.name?.trim()) {
					return hubErrorResult(
						'op="send" writes to a process stdin and needs `name`. To message a peer, use the `send_message` tool.',
					);
				}
				return this.#launch(params, "send", signal);
			case "wait":
				if (params.name?.trim()) return this.#launch(params, "wait", signal);
				return this.#executeWait(params, signal, onUpdate);
			case "start":
			case "ps":
			case "logs":
			case "stop":
			case "restart":
			case "describe":
				return this.#launch(params, params.op === "ps" ? "list" : params.op, signal);
			default: {
				// Ops that moved to their own tools. A model that learned them from an
				// old transcript (or a stale prompt) gets pointed at the replacement
				// instead of a bare "unknown op".
				const raw = (params as { op?: string }).op;
				switch (raw) {
					case "jobs":
						return hubErrorResult('op="jobs" moved out of hub: use the `job_list` tool.');
					case "cancel":
						return hubErrorResult('op="cancel" moved out of hub: use the `job_kill` tool.');
					case "send":
					case "inbox":
					case "list":
						return hubErrorResult(`op="${raw}" moved out of hub: use the \`send_message\` tool.`);
					default:
						return hubErrorResult("Unknown process op.");
				}
			}
		}
	}

	/** Job visibility scope: everything the calling agent owns (tests/SDK without an agent id see all). */
	#ownerId(): string | undefined {
		return this.session.getAgentId?.() ?? undefined;
	}

	/** Route a process-supervision op to the launch broker, honoring `launch.enabled`. */
	async #launch(
		params: HubParams,
		op: LaunchParams["op"],
		signal?: AbortSignal,
	): Promise<AgentToolResult<CoordinationToolDetails>> {
		if (!this.session.settings.get("launch.enabled")) {
			// Launch-shaped details: the frame the caller expects for a process op.
			return hubErrorResult("Process supervision is disabled (launch.enabled=false).", { op });
		}
		const { op: _hubOp, ...rest } = params;
		return executeLaunch(this.session, { ...rest, op }, signal);
	}

	/**
	 * Unified wait, delegated to the extracted `executeWait` so `job_output`
	 * shares the exact same race instead of re-implementing it.
	 */
	/**
	 * Peer wait, delegated to the shared race.
	 *
	 * `manager: undefined` on purpose: `job_output` owns waiting on jobs, and a
	 * `process` wait that also watched them would be a second, quietly different way
	 * to do the same thing. With no job leg the race degrades to a pure message wait.
	 */
	async #executeWait(
		params: HubParams,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<CoordinationDetails>,
	): Promise<AgentToolResult<CoordinationDetails>> {
		return executeWait(
			this.session,
			{ messaging: this.#messaging(), ownerId: this.#ownerId(), manager: undefined },
			params,
			signal,
			onUpdate,
		);
	}
}

// =============================================================================
// TUI Renderer — dispatches to the preserved messaging/job/launch renderings.
// =============================================================================

const LAUNCH_OPS: Record<string, true> = {
	start: true,
	ps: true,
	logs: true,
	stop: true,
	restart: true,
	describe: true,
};

/** Launch-style call: an explicit process op, or `send`/`wait` targeting a process `name`. */
function isLaunchStyleArgs(args: CoordinationRenderArgs | undefined): boolean {
	if (!args?.op) return false;
	if (LAUNCH_OPS[args.op]) return true;
	return (args.op === "send" || args.op === "wait") && !!args.name && !args.to && !args.from;
}

/** Launch details carry process/broker state; coordination details never define these keys. */
function isLaunchDetails(details: CoordinationToolDetails): details is LaunchToolDetails {
	// `state`/`cursor` cover logs results, which may carry neither a daemon
	// snapshot nor terminal rows; coordination details never define these keys.
	return (
		"daemon" in details ||
		"daemons" in details ||
		"terminalRows" in details ||
		"spec" in details ||
		"state" in details ||
		"cursor" in details
	);
}

/** Hub args → launch renderer args: `ps` is the broker's `list`; everything else is verbatim. */
function toLaunchArgs(args: CoordinationRenderArgs | undefined): LaunchRenderArgs {
	if (!args) return {};
	const { op, ...rest } = args;
	return { ...rest, op: op === "ps" ? "list" : op };
}

/**
 * `process` renderer — every op is a launch/broker operation or a peer-only wait.
 *
 * The old `hub` renderer had to sniff which family a result belonged to because one
 * tool served three. Now the tool name says it, so this one only has to keep the
 * launch frames and fall back to the messaging frame for the bare `wait` op that
 * still lives here.
 */
export const processToolRenderer = {
	inline: true,
	mergeCallAndResult: true,
	// Launch pending frames consume the spinner (broker RPC in flight); a bare
	// peer wait is a static frame.
	animatedPendingPreview: (args: unknown): boolean => isLaunchStyleArgs(args as CoordinationRenderArgs | undefined),

	renderCall(args: CoordinationRenderArgs, options: RenderResultOptions, uiTheme: Theme): Component {
		if (isLaunchStyleArgs(args)) return launchRenderCall(toLaunchArgs(args), options, uiTheme);
		return messagingRenderCall(args, options, uiTheme);
	},

	renderResult(
		result: { content: Array<{ type: string; text?: string }>; details?: CoordinationToolDetails; isError?: boolean },
		options: RenderResultOptions,
		uiTheme: Theme,
		args?: CoordinationRenderArgs,
	): Component {
		const details = result.details;
		if (details && isLaunchDetails(details)) {
			return launchRenderResult({ ...result, details }, options, uiTheme, toLaunchArgs(args));
		}
		// A bare `wait` produces message-shaped coordination details, or none at all
		// when it validates early; both go to the messaging frame.
		if (isLaunchStyleArgs(args)) {
			return launchRenderResult({ ...result, details: undefined }, options, uiTheme, toLaunchArgs(args));
		}
		return messagingRenderResult(
			{ ...result, details: details as CoordinationDetails | undefined },
			options,
			uiTheme,
			args,
		);
	},
};

/**
 * `send_message` renderer — a send, in the messaging frame.
 *
 * Kept separate from `process` because the two tools no longer share an op switch:
 * a messaging result must never be able to reach a launch frame.
 */
export const sendMessageToolRenderer = {
	inline: true,
	mergeCallAndResult: true,
	// Peer messaging frames are static; nothing animates while a send is in flight.
	animatedPendingPreview: (): boolean => false,

	renderCall(args: CoordinationRenderArgs, options: RenderResultOptions, uiTheme: Theme): Component {
		return messagingRenderCall({ ...args, op: "send" }, options, uiTheme);
	},

	renderResult(
		result: { content: Array<{ type: string; text?: string }>; details?: CoordinationDetails; isError?: boolean },
		options: RenderResultOptions,
		uiTheme: Theme,
		args?: CoordinationRenderArgs,
	): Component {
		return messagingRenderResult(result, options, uiTheme, { ...args, op: "send" });
	},
};

/**
 * Renderer for the two peer tools whose frame the messaging renderer picks by op.
 *
 * A TUI renderer only receives the call args, never the tool name, so `list_agents` and
 * `check_inbox` cannot share one object: each closes over the op its frame expects.
 */
function peerToolRendererFor(op: "list" | "inbox") {
	return {
		inline: true,
		mergeCallAndResult: true,
		animatedPendingPreview: (): boolean => false,

		renderCall(args: CoordinationRenderArgs, options: RenderResultOptions, uiTheme: Theme): Component {
			return messagingRenderCall({ ...args, op }, options, uiTheme);
		},

		renderResult(
			result: { content: Array<{ type: string; text?: string }>; details?: CoordinationDetails; isError?: boolean },
			options: RenderResultOptions,
			uiTheme: Theme,
			args?: CoordinationRenderArgs,
		): Component {
			return messagingRenderResult(result, options, uiTheme, { ...args, op });
		},
	};
}

export const listAgentsToolRenderer = peerToolRendererFor("list");
export const checkInboxToolRenderer = peerToolRendererFor("inbox");

/**
 * Renderers for the split-out `job_list` / `job_kill` tools.
 *
 * The job frame dispatches on `hub`'s `op`, and a TUI renderer is only handed
 * the call args — never the tool name — so the two tools cannot share one
 * renderer object: each closes over the op its own frame expects.
 * `job_output` is not here yet; its wait still lives inside `HubTool`.
 *
 * Untyped return, like `hubToolRenderer`: the registry casts, and annotating
 * here would force `unknown` params that the frame helpers cannot take.
 */
function jobsToolRendererFor(op: "jobs" | "cancel" | "wait") {
	return {
		inline: true,
		mergeCallAndResult: true,
		// Job frames are static until the result lands; nothing animates in flight.
		animatedPendingPreview: (): boolean => false,

		renderCall(args: CoordinationRenderArgs, options: RenderResultOptions, uiTheme: Theme): Component {
			return jobsRenderCall({ ...args, op }, options, uiTheme);
		},

		renderResult(
			result: {
				content: Array<{ type: string; text?: string }>;
				details?: CoordinationToolDetails;
				isError?: boolean;
			},
			options: RenderResultOptions,
			uiTheme: Theme,
			args?: CoordinationRenderArgs,
		): Component {
			// Results already carry the tag the frame dispatches on; the args op is
			// only the fallback for framework-generated errors with no details.
			return jobsRenderResult(
				result as {
					content: Array<{ type: string; text?: string }>;
					details?: CoordinationDetails;
					isError?: boolean;
				},
				options,
				uiTheme,
				{ ...args, op },
			);
		},
	};
}

export const jobListToolRenderer = jobsToolRendererFor("jobs");
export const jobKillToolRenderer = jobsToolRendererFor("cancel");
export const jobOutputToolRenderer = jobsToolRendererFor("wait");
