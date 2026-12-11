/**
 * Shared command execution utilities for hooks and custom tools.
 *
 * Every non-shell command in the host goes through here, which makes it the one place the
 * process sandbox has to be applied: `bash` is the exception (it runs a persistent native
 * shell session, not a one-shot spawn), and is handled separately.
 */
import { ptree } from "@musepi/pi-utils";
import type { ConfinedArgv, SandboxMode, SessionId } from "@musepi/sandbox";
import { Settings } from "../config/settings";
import { resolveApprovalMode } from "../tools/approval-mode";
import {
	ConfinementRequiredError,
	needsConfinement,
	resolveSandboxMode,
} from "../tools/execution/confine";
import { type ConfinementHost, confineArgv } from "../tools/execution/sandbox-provider";

/**
 * Options for executing shell commands.
 */
export interface ExecOptions {
	/** AbortSignal to cancel the command */
	signal?: AbortSignal;
	/** Timeout in milliseconds */
	timeout?: number;
	/** Working directory */
	cwd?: string;
	/**
	 * Do not apply the process sandbox, whatever the approval level says.
	 *
	 * Only for calls that already run inside a boundary the caller owns — a confined child
	 * spawning its own helper, for instance. Re-wrapping would nest two policies and make
	 * the effective boundary depend on which one happened to be wider.
	 */
	noSandbox?: boolean;
	/**
	 * The `sandbox` service for this call, taken from the tool context.
	 *
	 * Passed in rather than resolved from a module-level registry: the service belongs to
	 * the host that mounted the plugin, and a capability a tool never received is a
	 * capability that host does not have.
	 */
	sandbox?: ConfinementHost["sandbox"];
	/**
	 * The calling session, when the caller has one. Threaded into the sandbox
	 * policy so the Windows ACL seam can materialize per-session temp
	 * capabilities instead of the runner's per-invocation self-managed path.
	 */
	sessionId?: SessionId;
	/**
	 * Extra writable roots beyond `cwd` (the session's additional workspace
	 * directories). Threaded into the sandbox policy so Windows ACL
	 * confinement grants them like the primary workspace; absent on hosts
	 * whose sessions have no extra roots.
	 */
	additionalWritableRoots?: readonly string[];
}

/**
 * Result of executing a shell command.
 */
export interface ExecResult {
	stdout: string;
	stderr: string;
	code: number;
	killed: boolean;
}

/**
 * Execute a shell command and return stdout/stderr/code.
 * Supports timeout, abort signal, and the process sandbox.
 */
export async function execCommand(
	command: string,
	args: string[],
	cwd: string,
	options?: ExecOptions,
): Promise<ExecResult> {
	const argv = await sandboxedArgv([command, ...args], cwd, options);
	const result = await ptree.exec(argv, {
		cwd,
		signal: options?.signal,
		timeout: options?.timeout,
		allowNonZero: true,
		allowAbort: true,
		stderr: "full",
	});

	return {
		stdout: result.stdout,
		stderr: result.stderr,
		code: result.exitCode ?? 0,
		killed: Boolean(result.exitError?.aborted),
	};
}

/**
 * The argv to actually spawn, after the sandbox has had its say.
 *
 * The approval level decides the file-effect mode (see `confine.ts`), and the sandbox
 * provider turns that into a runner invocation. Two deliberate failure directions:
 *
 * - a confined mode with no backend THROWS (`CONFINEMENT_REQUIRED`): running loose would
 *   remove the boundary the level promised;
 * - a level that needs no boundary returns the argv untouched, so the common case pays
 *   nothing and a host without a sandbox keeps working exactly as before.
 */
async function sandboxedArgv(
	argv: readonly string[],
	cwd: string,
	options: ExecOptions | undefined,
): Promise<string[]> {
	if (options?.noSandbox === true) return [...argv];

	let mode: SandboxMode;
	try {
		const settings = await Settings.init();
		mode = resolveSandboxMode(
			resolveApprovalMode(settings).mode,
			settings.get("tools.sandboxMode") as string | undefined,
		);
	} catch {
		// No settings resolvable (early boot, a bare embedding): the approval gate uses the
		// same fallback, and it is the strictest level — which needs no boundary.
		return [...argv];
	}
	if (!needsConfinement(mode)) return [...argv];

	let confined: ConfinedArgv;
	try {
		confined = await confineArgv(
			{ sandbox: options?.sandbox },
			argv,
			// Narrowed by the `needsConfinement` check above: everything it rejects is
			// exactly `danger-full-access`, which is not a confined mode.
			{
				mode: mode as Exclude<typeof mode, "danger-full-access">,
				workspaceRoot: cwd,
				...(options?.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
				...(options?.additionalWritableRoots !== undefined
					? { additionalWritableRoots: options.additionalWritableRoots }
					: {}),
			},
			options?.signal,
		);
	} catch (error) {
		if (error instanceof ConfinementRequiredError) throw error;
		throw new ConfinementRequiredError(mode, error instanceof Error ? error.message : String(error));
	}
	return [...confined.argv];
}
