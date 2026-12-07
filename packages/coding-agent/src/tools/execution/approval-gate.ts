/**
 * The per-tool approval gate.
 *
 * This is MusePi's own safety layer: `tools/approval-mode.ts` decides the mode,
 * `tools/approval.ts` decides the policy, this decides when to ask, what to ask, and
 * what a non-answer means. None of it is extension behaviour.
 *
 * It used to live inside `ExtensionToolWrapper` — the Track B wrapper — because that
 * wrapper is installed on every tool and was therefore a convenient place to run it.
 * The consequence is recorded in `sdk.ts`: the runner cannot be made optional without
 * removing tool approval with it, since the runner is where the UI context happened to
 * be reachable from.
 *
 * So the gate takes an {@link ApprovalHost} (four capabilities) instead of a runner.
 * A host with no extensions can still supply all four, which is what makes the runner
 * optional later.
 *
 * ORDER MATTERS and is the caller's responsibility: extension handlers run BEFORE this
 * gate so the gate judges the input that will actually execute. Approving one thing and
 * running another is the gap that ordering closes.
 */

import type { AgentTool, AgentToolContext } from "@musepi/pi-agent-core";
import type { ComputerSafetyCheck } from "@musepi/pi-ai";
import { sanitizeText } from "@musepi/pi-utils";
import { t } from "../../i18n";
import type { Settings } from "../../config/settings";
import {
	formatApprovalPrompt,
	type ApprovalMode,
	type ResolvedApproval,
	resolveApproval,
	truncateForPrompt,
} from "../approval";
import { resolveApprovalMode, resolveApprovalPolicies } from "../approval-mode";
import type { ApprovalHost } from "./approval-host";

/** What the gate decided, so the caller can report it without re-deriving. */
export type ApprovalOutcome =
	| { decision: "proceed"; params: unknown }
	| { decision: "deny"; reason: string };

/** Provider safety checks attached to a computer tool call, if any. */
export function computerSafetyChecks(context: AgentToolContext | undefined): ComputerSafetyCheck[] {
	const metadata = context?.toolCall?.providerMetadata;
	return metadata?.type === "computer" ? metadata.pendingSafetyChecks : [];
}

/**
 * The args the approval decision is about.
 *
 * A `computer` call's approval subject is its `actions`, not the wrapper's own
 * params: the person is shown the actions, so the policy must judge the actions.
 */
export function approvalArgs(params: unknown, context: AgentToolContext | undefined): unknown {
	const metadata = context?.toolCall?.providerMetadata;
	return metadata?.type === "computer" ? { actions: metadata.actions } : params;
}

/** The approval settings for one dispatch. */
export function approvalSettingsOf(context: AgentToolContext | undefined): {
	mode: ApprovalMode;
	policies: Record<string, unknown>;
} {
	const settings: Settings | undefined = context?.settings;
	const cliAutoApprove = context?.autoApprove === true;
	return {
		mode: resolveApprovalMode(settings, { autoApprove: cliAutoApprove }).mode,
		policies: resolveApprovalPolicies(settings),
	};
}

/** The first gate: a `deny` on the ORIGINAL input short-circuits before any handler
 *  runs, so an already-denied tool never emits `tool_call`. */
export function preApproval(
	tool: AgentTool,
	params: unknown,
	context: AgentToolContext | undefined,
): ResolvedApproval {
	const { mode, policies } = approvalSettingsOf(context);
	return resolveApproval(tool, approvalArgs(params, context), mode, policies);
}
