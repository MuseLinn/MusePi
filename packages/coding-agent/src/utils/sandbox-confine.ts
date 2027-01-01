/**
 * Where the sandbox meets tool execution.
 *
 * The port built the capability; this decides when it applies. Two questions, and they
 * are deliberately separate:
 *
 *   1. **Which mode does this execution run under?** `review` is the interesting one: it
 *      auto-approves up to `write` and hands `exec` calls to the approval model — and up to
 *      now the model's approval was the ONLY thing between a command and the filesystem.
 *      ds-bot pairs that decision with `setSandboxMode(workspace-write)`; this is the same
 *      pairing, so "the model said yes" means "yes inside the workspace" rather than
 *      "yes, everywhere".
 *   2. **What happens when confinement is unavailable?** It fails closed (see
 *      `SANDBOX_UNAVAILABLE` in @musepi/sandbox): running unconfined because the runner is
 *      missing would silently remove the boundary the mode promised.
 *
 * Deliberately NOT decided here: whether a tool needs approval. That is
 * `tools/execution/approval-gate.ts`, and it must keep working on a host with no sandbox
 * installed at all.
 */

import type { SandboxMode } from "@musepi/sandbox";
import type { ApprovalMode } from "../tools/approval";

/**
 * The file-effect mode an approval level implies.
 *
 * `always-ask` and `write` both stop before a write or an exec, so the process never
 * reaches the point where a boundary would matter; they run unconfined and are governed by
 * the approval gate alone. `review` lets writes through and sends exec to the model, which
 * is exactly the case that needs a boundary underneath the model's answer. `yolo` is the
 * explicit "no boundaries" choice.
 *
 * Returning `danger-full-access` rather than `undefined` is deliberate: the sandbox's own
 * vocabulary already has a word for "unconfined", so the caller never has to treat
 * `undefined` as a third state.
 */
export function sandboxModeFor(approvalMode: ApprovalMode): SandboxMode {
	switch (approvalMode) {
		case "review":
			return "workspace-write";
		case "yolo":
			return "danger-full-access";
		case "always-ask":
		case "write":
			// These prompt before the write/exec, so no process-level boundary is implied.
			return "danger-full-access";
		default:
			// An unrecognised level is treated as the strictest, matching how
			// `approval-tiers` reads unknown values: never wider than asked for.
			return "danger-full-access";
	}
}

/**
 * The effective sandbox mode for one execution: the independent
 * `tools.sandboxMode` knob when it names a concrete mode, otherwise the
 * mode the approval level implies ({@link sandboxModeFor}). "auto" and
 * unrecognised values fall back to the approval-derived mode, so an older
 * settings file can never widen confinement by typo alone — it can only
 * keep the level's own promise. This is the DSH-style knob split: sandbox
 * and approval resolve independently, and either can be pinned without
 * changing the other.
 * @param approvalMode - the resolved approval level for this call.
 * @param override - the raw `tools.sandboxMode` setting value, if any.
 * @returns the sandbox mode to enforce.
 */
export function resolveSandboxMode(approvalMode: ApprovalMode, override: string | undefined): SandboxMode {
	if (override === "read-only" || override === "workspace-write" || override === "danger-full-access") {
		return override;
	}
	return sandboxModeFor(approvalMode);
}

/** Whether a mode needs a provider at all. */
export function needsConfinement(mode: SandboxMode): boolean {
	return mode !== "danger-full-access";
}

/**
 * The argv to spawn for one execution.
 *
 * Kept as a function rather than inlined at the call site so the "no sandbox installed"
 * case has one home: a host without a provider runs the command unchanged under an
 * unconfined mode, and REFUSES a confined mode rather than quietly running it loose.
 */
export interface ConfineRequest {
	argv: readonly string[];
	mode: SandboxMode;
	workspaceRoot: string;
	sessionId?: string;
}

/** What the caller learns about the execution it is about to run. */
export interface ConfinedExecution {
	argv: readonly string[];
	/** `full` when the backend governs every promised effect, `partial` when it cannot. */
	enforcement: "full" | "partial" | "none";
}

/**
 * Thrown when a confined mode was requested and this host cannot enforce it.
 *
 * Separate from `SandboxUnavailableError` because this one is about the HOST being unable
 * to honour a decision the approval level already made, which is a configuration problem
 * worth naming rather than a backend failure.
 */
export class ConfinementRequiredError extends Error {
	readonly code = "CONFINEMENT_REQUIRED";

	constructor(mode: SandboxMode, reason: string) {
		super(`Sandbox mode "${mode}" cannot be enforced on this host: ${reason}`);
		this.name = "ConfinementRequiredError";
	}
}
