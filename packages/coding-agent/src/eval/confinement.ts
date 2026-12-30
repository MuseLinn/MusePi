/**
 * Shared OS-level sandbox confinement helpers for eval subprocess workers
 * (JS, Python, Julia, Ruby). Keeps mode resolution and fail-closed error
 * wrapping in one place so every eval runtime matches `bash`/`terminal`.
 */

import type { AgentToolContext } from "@musepi/pi-agent-core";
import type { SandboxMode, SandboxPolicy } from "@musepi/sandbox";
import type { ToolSession } from "../tools";
import { resolveApprovalMode } from "../tools/approval-mode";
import type { SandboxSurface } from "../tools/context";
import { ConfinementRequiredError, needsConfinement, resolveSandboxMode } from "../tools/execution/confine";
import { confineArgv } from "../tools/execution/sandbox-provider";

export interface EvalConfinementSpec {
	mode: SandboxMode;
	sandbox: SandboxSurface;
	sessionId: string;
}

/** Resolve the effective sandbox mode for an eval execution.
 *  Hosts without a mounted `sandbox` plugin keep `"danger-full-access"` so
 *  standalone SDK/test callers continue to run unchanged. */
export function resolveEvalConfinementMode(session: ToolSession | undefined, context?: AgentToolContext): SandboxMode {
	if (!context?.sandbox) return "danger-full-access";
	return resolveSandboxMode(
		resolveApprovalMode(session?.settings).mode,
		session?.settings?.get("tools.sandboxMode") as string | undefined,
	);
}

/** Build an optional confinement spec for non-JS eval kernels when needed. */
export function resolveEvalConfinementSpec(
	session: ToolSession | undefined,
	context: AgentToolContext | undefined,
	sessionId: string,
): EvalConfinementSpec | undefined {
	const mode = resolveEvalConfinementMode(session, context);
	if (!needsConfinement(mode) || !context?.sandbox) return undefined;
	return { mode, sandbox: context.sandbox, sessionId };
}

/** Session-key suffix isolating confined kernels from unconfined kernels. */
export function confinementSessionKeySuffix(mode: SandboxMode): string {
	return needsConfinement(mode) ? `\0sb:${mode}` : "";
}

/** Wrap an eval subprocess argv with the mounted OS sandbox provider, failing
 *  closed with {@link ConfinementRequiredError} when confinement cannot apply. */
export async function confineEvalCommand(
	cmd: readonly string[],
	options: {
		mode: SandboxMode;
		sandbox?: SandboxSurface;
		cwd: string;
		sessionId: string;
	},
): Promise<string[]> {
	if (!needsConfinement(options.mode)) return [...cmd];
	if (!options.sandbox) {
		throw new ConfinementRequiredError(options.mode, "the musepi-sandbox plugin is not mounted on this host");
	}
	try {
		const confined = await confineArgv({ sandbox: options.sandbox }, cmd, {
			mode: options.mode as Exclude<SandboxMode, "danger-full-access">,
			workspaceRoot: options.cwd,
			sessionId: options.sessionId as SandboxPolicy["sessionId"],
		});
		return [...confined.argv];
	} catch (error) {
		if (error instanceof ConfinementRequiredError) throw error;
		throw new ConfinementRequiredError(options.mode, error instanceof Error ? error.message : String(error));
	}
}
