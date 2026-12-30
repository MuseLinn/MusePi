import type { AgentToolContext } from "@musepi/pi-agent-core";
import { buildEvalUrlRoots, type LocalProtocolOptions } from "../internal-urls";
import type { ToolSession } from "../tools";
import type { EvalDisplayOutput, EvalLanguage, EvalStatusEvent } from "./types";

/** Per-cell execute() options. */
export interface ExecutorBackendExecOptions {
	cwd: string;
	sessionId: string;
	sessionFile: string | undefined;
	kernelOwnerId: string | undefined;
	signal?: AbortSignal;
	session: ToolSession;
	/**
	 * Tool-execution context carried through from the `eval` call that owns the
	 * cell. Nested `tool.<name>(...)` calls resolve approvals against this
	 * value, so a script cannot fall through to the wrapper's unconfigured
	 * default. Absent when the cell has no enclosing tool call.
	 */
	context?: AgentToolContext;
	/**
	 * Tool-name allowlist for nested dispatches (the `run_code` channel):
	 * names outside the set — `mcp__*` always passes — are refused before
	 * lookup. Undefined keeps the eval tool's unrestricted bridge.
	 */
	toolAllowlist?: ReadonlySet<string>;
	/**
	 * Code-only channel: every registered session tool is callable from the
	 * script; the eval-internal bridges (`__agent__` etc.) still refuse.
	 * Mutually exclusive with toolAllowlist in practice; both set = allowlist
	 * governs non-internal names and internal bridges refuse either way.
	 */
	toolAllowAll?: boolean;
	/**
	 * Enabled tool names for this session's tier. When present, nested calls to
	 * names outside it are refused even if still present in the registry
	 * (disabled tools, dormant plugins, connector-allowlisted MCP tools).
	 */
	toolEnabledNames?: ReadonlySet<string>;
	/**
	 * Restrict direct host access (fs, require, createRequire, import, env,
	 * prelude helpers, and bare process/Bun globals when paired with
	 * `allowToolBridge`) inside the JS runtime. Undefined/false keeps `eval`'s
	 * unrestricted runtime unchanged.
	 */
	restrictHostAccess?: boolean;
	/**
	 * When `restrictHostAccess` is true, keep `tool`/`tools` wired to the
	 * host-side approval-gated tool bridge (`run_code` mode). Browser sandboxes
	 * omit this so tools stay blocked too.
	 */
	allowToolBridge?: boolean;
	/**
	 * Runtime-work budget in milliseconds (the cell's `timeout`). Cancellation is
	 * driven entirely by `signal`, which the eval tool arms as a watchdog that
	 * pauses on bridge timeout-control status events and fires a `TimeoutError`
	 * reason only while the Python/JS runtime owns control. Backends use this
	 * value only for timeout-annotation text and as cold-start headroom; undefined
	 * disables the cell timeout. Backends MUST NOT derive a competing wall-clock timer from it.
	 */
	idleTimeoutMs?: number;
	reset: boolean;
	onChunk: (chunk: string) => void;
	/**
	 * Live status events (read/write/agent/…) delivered as they are emitted,
	 * before the cell finishes. The same events are also returned in
	 * `displayOutputs`; this channel exists so callers can stream long-running
	 * progress (e.g. `agent()` subagents) into the UI mid-execution.
	 */
	onStatus?: (event: EvalStatusEvent) => void;
}

/** Result returned by a backend's execute(). */
export interface ExecutorBackendResult {
	output: string;
	exitCode: number | undefined;
	cancelled: boolean;
	truncated: boolean;
	artifactId: string | undefined;
	totalLines: number;
	totalBytes: number;
	outputLines: number;
	outputBytes: number;
	displayOutputs: EvalDisplayOutput[];
}

/** Pluggable language backend for the eval tool. */
export interface ExecutorBackend {
	readonly id: EvalLanguage;
	readonly label: string;
	/** Source language identifier passed to the syntax highlighter (e.g. "python", "javascript"). */
	readonly highlightLang: string;
	/** Cheap availability check. Used by fallback resolution. */
	isAvailable(session: ToolSession): Promise<boolean>;
	/** Execute one cell. Caller invokes once per cell and aggregates results. */
	execute(code: string, opts: ExecutorBackendExecOptions): Promise<ExecutorBackendResult>;
}

/**
 * Resolve the on-disk roots that the eval helpers substitute for internal-URL
 * schemes (currently `local://`). Prefers the session's own
 * {@link LocalProtocolOptions} — the exact mapping `read local://…` uses — so an
 * eval `write("local://x")` and a later `read local://x` agree on the location.
 */
export function resolveEvalUrlRoots(session: ToolSession): Record<string, string> {
	const options: LocalProtocolOptions = session.localProtocolOptions ?? {
		getArtifactsDir: () => session.getArtifactsDir?.() ?? null,
		getSessionId: () => session.getSessionId?.() ?? null,
	};
	return buildEvalUrlRoots(options);
}
