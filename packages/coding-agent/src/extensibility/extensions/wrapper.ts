/**
 * Tool wrappers for extensions.
 */
import type {
	AgentTool,
	AgentToolContext,
	AgentToolResult,
	AgentToolUpdateCallback,
	ToolLoadMode,
} from "@musepi/pi-agent-core";
import type { ComputerSafetyCheck, ImageContent, Static, TextContent, TSchema, VideoContent } from "@musepi/pi-ai";
import { sanitizeText, untilAborted } from "@musepi/pi-utils";
import { t } from "../../i18n";
import type { Theme } from "../../render/theme/theme";
import { formatApprovalPrompt, resolveApproval, truncateForPrompt } from "../../tools/approval";
import { defaultLoadModeForToolName } from "../../tools/essential-tools";
import {
	approvalArgs,
	approvalSettingsOf,
	computerSafetyChecks,
	preApproval,
} from "../../tools/execution/approval-gate";
import { applyToolProxy } from "../../tools/execution/tool-proxy";
import { normalizeToolResult } from "../../tools/execution/tool-result";
import { withFileMutationSession } from "../../tools/file-write-fallback";
import { normalizeToolEventInput, resolveToolEventInput } from "../tool-event-input";
import type { ExtensionRunner } from "./runner";
import type { RegisteredTool, ToolCallEventResult } from "./types";

/**
 * Adapts a RegisteredTool into an AgentTool.
 */
export class RegisteredToolAdapter implements AgentTool<any, any, any> {
	declare name: string;
	declare description: string;
	declare parameters: any;
	declare label: string;
	declare strict: boolean;

	renderCall?: (args: any, options: any, theme: any) => any;
	renderResult?: (result: any, options: any, theme: any, args?: any) => any;
	readonly loadMode: ToolLoadMode;

	constructor(
		private registeredTool: RegisteredTool,
		private runner: ExtensionRunner,
	) {
		applyToolProxy(registeredTool.definition, this);
		this.loadMode = defaultLoadModeForToolName(registeredTool.definition.name, registeredTool.definition.loadMode);

		// Only define render methods when the underlying definition provides them.
		// If these exist unconditionally on the prototype, ToolExecutionComponent
		// enters the custom-renderer path, gets undefined back, and silently
		// discards tool result text (extensions without renderers show blank).
		if (registeredTool.definition.renderCall) {
			this.renderCall = (args: any, options: any, theme: any) =>
				registeredTool.definition.renderCall!(args, options, theme as Theme);
		}
		if (registeredTool.definition.renderResult) {
			this.renderResult = (result: any, options: any, theme: any, args?: any) =>
				registeredTool.definition.renderResult!(
					result,
					{ expanded: options.expanded, isPartial: options.isPartial, spinnerFrame: options.spinnerFrame },
					theme as Theme,
					args,
				);
		}
	}

	async execute(
		toolCallId: string,
		params: any,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<any>,
		context?: AgentToolContext,
	) {
		// Bind the extension context to this tool's own name so `ctx.invokeTool` delegates to the
		// native built-in of the same name (present only when this tool re-registers a built-in). The
		// wrapper's own context, abort signal, and progress callback are inherited by the delegated
		// call, so a bare `ctx.invokeTool(params)` keeps the caller's `toolCall`/provider metadata
		// (write/edit LSP batching, computer safety acknowledgement), stops when the outer call is
		// aborted, and still streams native progress.
		return this.registeredTool.definition.execute(
			toolCallId,
			params,
			signal,
			onUpdate,
			this.runner.createContext(undefined, {
				toolName: this.registeredTool.definition.name,
				context,
				signal,
				onUpdate,
			}),
		);
	}
}

/**
 * Backward-compatible factory function wrapper.
 */
export function wrapRegisteredTool(registeredTool: RegisteredTool, runner: ExtensionRunner): AgentTool {
	return new RegisteredToolAdapter(registeredTool, runner);
}

/**
 * Wrap all registered tools into AgentTools.
 */
export function wrapRegisteredTools(registeredTools: RegisteredTool[], runner: ExtensionRunner): AgentTool[] {
	return registeredTools.map(rt => wrapRegisteredTool(rt, runner));
}

function toolEventArgs(params: unknown, context: AgentToolContext | undefined): Record<string, unknown> {
	const metadata = context?.toolCall?.providerMetadata;
	if (metadata?.type === "computer") {
		return {
			actions: metadata.actions,
			pendingSafetyChecks: metadata.pendingSafetyChecks,
		};
	}
	return params as Record<string, unknown>;
}

function approvalData(value: string): string {
	const sanitized = sanitizeText(value)
		.replace(/[\r\n\t]+/g, " ")
		.trim();
	const truncated = truncateForPrompt(sanitized, 500);
	return truncated.replace(/([\\`*_{}[\]()<>#+\-.!|])/g, "\\$1");
}

function safetyCheckLines(checks: readonly ComputerSafetyCheck[]): string[] {
	return checks.map((check, index) => {
		const value = check.message || check.code || check.id;
		return `${index + 1}. ${approvalData(value)}`;
	});
}

/**
 * Wraps a tool with extension callbacks for interception.
 * - Emits tool_call event before execution (can block)
 * - Emits tool_result event after execution (can modify result)
 */
export class ExtensionToolWrapper<TParameters extends TSchema = TSchema, TDetails = unknown> implements AgentTool<
	TParameters,
	TDetails
> {
	declare name: string;
	declare description: string;
	declare parameters: TParameters;
	declare label: string;
	declare strict: boolean;

	constructor(
		private tool: AgentTool<TParameters, TDetails>,
		private runner: ExtensionRunner,
		/** Live session id for the file-mutation scope. Supplied by the host rather
		 *  than read through the runner: the session is the host's fact, and a tool
		 *  pipeline concern should not depend on the extension layer to name it. */
		private sessionId: () => string | undefined = () => runner.sessionId,
	) {
		applyToolProxy(tool, this);
	}

	/**
	 * Forward browser mode changes when available.
	 */
	restartForModeChange(): Promise<void> {
		const target = this.tool as { restartForModeChange?: () => Promise<void> };
		if (!target.restartForModeChange) return Promise.resolve();
		return target.restartForModeChange();
	}

	async execute(
		toolCallId: string,
		params: Static<TParameters>,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<TDetails, TParameters>,
		context?: AgentToolContext,
	): Promise<AgentToolResult<TDetails, TParameters>> {
		// The agent loop emits `tool_call` at arg-prep time (session
		// `beforeToolCall` wiring) so a handler revision lands before concurrency
		// scheduling and `tool_execution_start`. Consume the marker
		// unconditionally so it cannot go stale; emit here only for dispatches
		// the loop never saw — nested xd:// device dispatches and direct
		// (non-loop) execution such as Cursor exec handlers.
		const loopEmittedToolCall = this.runner.consumeToolCallEmitted(toolCallId, this.tool.name);
		// Resolve approval settings up front. A `deny` on the original input short-circuits before the
		// runner is touched — an already-denied tool never emits `tool_call` — while the full gate below
		// re-resolves against the (possibly revised) input so a handler cannot rewrite into a denied or
		// newly prompt-gated command and have it run unapproved.
		const { mode: approvalMode, policies: userPolicies } = approvalSettingsOf(context);
		const preResolved = preApproval(this.tool, params, context);
		if (preResolved.policy === "deny") {
			throw new Error(
				`Tool "${preResolved.policyKey ?? this.tool.name}" is blocked by user policy.\n` +
					`To allow: remove "tools.approval.${preResolved.policyKey ?? this.tool.name}: deny" from config.`,
			);
		}

		// 1. Emit tool_call event first - extensions can block execution or revise the input the tool
		// runs with. Doing this BEFORE the approval gate means approval (below) resolves against the
		// input that actually executes, closing the "approve one thing, run another" gap: the prompt
		// text, policy resolution, and provider safety checks all see `effectiveParams`.
		let effectiveParams = params;
		if (!loopEmittedToolCall && this.runner.hasHandlers("tool_call")) {
			try {
				const callResult = (await this.runner.emitToolCall(
					{
						type: "tool_call",
						toolName: this.tool.name,
						toolCallId,
						input: normalizeToolEventInput(
							this.tool.name,
							resolveToolEventInput(this.tool, toolEventArgs(params, context)),
						),
					},
					signal,
				)) as ToolCallEventResult | undefined;

				if (callResult?.block) {
					const reason = callResult.reason || "Tool execution was blocked by an extension";
					throw new Error(reason);
				}
				// A non-blocking handler may replace the execution input. The returned object is the raw
				// input passed to `execute` (handler-owned; not re-normalized). Skipped for `computer`
				// tool calls, whose event input is a synthetic {actions,pendingSafetyChecks} view
				// (see toolEventArgs) rather than the real execution params.
				if (callResult?.input !== undefined && context?.toolCall?.providerMetadata?.type !== "computer") {
					effectiveParams = callResult.input as typeof params;
				}
			} catch (err) {
				if (err instanceof Error) {
					throw err;
				}
				throw new Error(`Extension failed, blocking execution: ${String(err)}`);
			}
		}

		// 2. Full approval gate against the (possibly revised) input that will actually run — resolves
		// policy and prompts on `effectiveParams`, so the user approves exactly what executes. A revised
		// input that newly resolves to `deny` is caught here even though the original passed the
		// short-circuit above.
		const resolvedArgs = approvalArgs(effectiveParams, context);
		const resolved = resolveApproval(
			this.tool,
			resolvedArgs,
			approvalMode,
			userPolicies as Record<string, "allow" | "deny" | "prompt">,
		);
		context?.xdevTierResolved?.(resolved.tier);
		if (resolved.policy === "deny") {
			throw new Error(
				`Tool "${resolved.policyKey ?? this.tool.name}" is blocked by user policy.\n` +
					`To allow: remove "tools.approval.${resolved.policyKey ?? this.tool.name}: deny" from config.`,
			);
		}
		const pendingSafetyChecks = computerSafetyChecks(context);
		// An xd:// device dispatch already cleared the write tool's outer gate at
		// this tool's tier — re-prompting would double-ask for one action. The
		// bypass only holds while the input is exactly what that outer gate
		// approved: a handler revision here may have raised the tier, so revised
		// input always faces the full gate. Explicit per-tool "prompt" policies
		// and tool-demanded overrides still prompt. Provider safety checks are
		// stronger: yolo, per-tool allow, and xdev approval never acknowledge
		// them on the user's behalf.
		const explicitPrompt = resolved.override || Object.hasOwn(userPolicies, resolved.policyKey ?? this.tool.name);
		const xdevBypass = context?.xdevApproved === true && effectiveParams === params;
		const approvalCheck = {
			required: pendingSafetyChecks.length > 0 || (resolved.policy === "prompt" && (explicitPrompt || !xdevBypass)),
			reason: resolved.reason,
		};

		if (approvalCheck.required) {
			const scheduledCall = context?.toolCall?.toolCalls[context.toolCall.index];
			if (
				scheduledCall?.id === toolCallId &&
				(scheduledCall.name === this.tool.name || scheduledCall.name === this.tool.customWireName)
			) {
				await untilAborted(signal, () => this.runner.waitForToolApprovalPreview(toolCallId));
			}

			const hasApprovalHandlers =
				this.runner.hasHandlers("tool_approval_requested") || this.runner.hasHandlers("tool_approval_resolved");
			const sessionId = context?.sessionManager?.getSessionId() ?? "";
			if (hasApprovalHandlers) {
				await this.runner.emit({
					type: "tool_approval_requested",
					sessionId,
					toolName: this.tool.name,
					toolCallId,
					...(approvalCheck.reason ? { reason: approvalCheck.reason } : {}),
					approvalMode,
				});
			}

			const emitApprovalResolved = async (approved: boolean, reason?: string) => {
				if (!hasApprovalHandlers) return;
				await this.runner.emit({
					type: "tool_approval_resolved",
					sessionId,
					toolName: this.tool.name,
					toolCallId,
					approved,
					...(reason ? { reason } : {}),
				});
			};

			// Provider safety checks fail closed without an interactive prompt. Unlike
			// ordinary tier approval, no setting or yolo mode may bypass this gate.
			if (!this.runner.hasUI()) {
				const reason = "no interactive UI available";
				await emitApprovalResolved(false, reason);
				if (pendingSafetyChecks.length > 0) {
					throw new Error(
						`Tool "${this.tool.name}" has pending provider safety checks but no interactive UI is available.`,
					);
				}
				throw new Error(
					`Tool "${this.tool.name}" requires approval but no interactive UI available.\n` +
						`Options:\n` +
						`  1. Set tools.approvalMode: yolo in /settings\n` +
						`  2. Add tools.approval.${this.tool.name}: allow to config\n` +
						`  3. Use an interactive UI to approve the tool call`,
				);
			}

			const uiContext = this.runner.getUIContext();
			const basePrompt = formatApprovalPrompt(this.tool, resolvedArgs, approvalCheck.reason);
			const safetyPrompt =
				pendingSafetyChecks.length > 0
					? `${basePrompt}\nProvider safety checks:\n${safetyCheckLines(pendingSafetyChecks).join("\n")}`
					: basePrompt;

			// Review mode: let the host's approval model grade this call before it
			// becomes a card. Three properties matter and are enforced below, not
			// assumed:
			//   1. The reviewer can only ever settle the call — `manual` falls
			//      through to the ordinary card, so a reviewer that cannot decide
			//      never becomes an approval.
			//   2. A provider safety check is never graded away. Those checks are
			//      the provider telling us the action needs a human acknowledgement;
			//      a model is not that human.
			//   3. A rejection is a rejection: the agent reads the host's reason,
			//      which is keyed by the diagnostic code and never the model's
			//      rationale.
			let settledByReview = false;
			let reviewSummary:
				| {
						decision: "manual" | "reject";
						reasonCode: string;
						reason: string;
						riskLevel?: "low" | "medium" | "high" | "critical" | null;
						model?: string;
				  }
				| undefined;
			if (
				approvalMode === "review" &&
				pendingSafetyChecks.length === 0 &&
				typeof uiContext.reviewApproval === "function"
			) {
				let reviewed:
					| {
							decision: "allow" | "reject" | "manual";
							reasonCode: string;
							reason: string;
							riskLevel?: "low" | "medium" | "high" | "critical" | null;
							model?: string;
							hardFloor?: boolean;
					  }
					| undefined;
				try {
					reviewed = await uiContext.reviewApproval({
						tool: this.tool.name,
						args: resolvedArgs,
						prompt: basePrompt,
						...(approvalCheck.reason ? { reason: approvalCheck.reason } : {}),
						...(signal ? { signal } : {}),
					});
				} catch {
					// A reviewer that throws is a reviewer that could not decide. The
					// card below is the fallback, never an implicit approval.
					reviewed = undefined;
				}
				if (reviewed?.decision === "reject") {
					if (reviewed.hardFloor === true || reviewed.reasonCode === "hard-denied") {
						await emitApprovalResolved(false, reviewed.reason);
						throw new Error(`Tool call denied by review: ${this.tool.name}\n\n${reviewed.reason}`);
					}
					// Non-hard-floor model rejections escalate to a warning card so the user
					// retains final override authority.
					reviewSummary = {
						decision: "reject",
						reasonCode: reviewed.reasonCode,
						reason: reviewed.reason,
						...(reviewed.riskLevel !== undefined ? { riskLevel: reviewed.riskLevel } : {}),
						...(reviewed.model ? { model: reviewed.model } : {}),
					};
				} else if (reviewed?.decision === "allow") {
					await emitApprovalResolved(true, `approved by review: ${reviewed.reasonCode}`);
					settledByReview = true;
				} else if (reviewed?.decision === "manual") {
					reviewSummary = {
						decision: "manual",
						reasonCode: reviewed.reasonCode,
						reason: reviewed.reason,
						...(reviewed.riskLevel !== undefined ? { riskLevel: reviewed.riskLevel } : {}),
						...(reviewed.model ? { model: reviewed.model } : {}),
					};
				}
			}
			// The two answers are display text, so they follow the interface language.
			// The host learns what this dialog is from `purpose`, not from the labels —
			// it used to sniff "Approve"/"Deny", which would have turned every
			// translated approval into an ordinary ask.
			const approveLabel = t("Approve");
			const denyLabel = t("Deny");
			let choice: string | undefined;
			if (!settledByReview) {
				try {
					choice = await uiContext.select(safetyPrompt, [approveLabel, denyLabel], {
						purpose: "approval",
						toolName: this.tool.name,
						toolArgs: resolvedArgs,
						...(resolved.onceOnly ? { onceOnly: true } : {}),
						...(reviewSummary ? { review: reviewSummary } : {}),
					});
				} catch (err) {
					await emitApprovalResolved(false, err instanceof Error ? err.message : "approval aborted");
					throw err;
				}
				const approved = choice === approveLabel;
				await emitApprovalResolved(approved, approved ? undefined : "denied by user");
				if (!approved) {
					throw new Error(`Tool call denied by user: ${this.tool.name}`);
				}
			}
			if (pendingSafetyChecks.length > 0) {
				if (!context) throw new Error("Provider safety approval context is unavailable");
				context.providerSafetyApproved = true;
			}
		}

		// Execute the actual tool
		let result: AgentToolResult<TDetails, TParameters>;
		let executionError: Error | undefined;

		try {
			// A denied file write or delete inside this tool can be brokered to a
			// handler, and that registry is PROCESS-WIDE — so the session is named
			// here, the one place where every tool's execution happens. Inert with no
			// fallback registered: no scope is entered.
			const raw = await withFileMutationSession(this.sessionId(), () =>
				this.tool.execute(toolCallId, effectiveParams, signal, onUpdate, context),
			);
			// Shaped by the pipeline module: a bare string / null / contentless object
			// becomes the standard result so the handler's message reaches the model
			// instead of being reported as an invalid result.
			result = normalizeToolResult<TDetails, TParameters>(raw);
		} catch (err) {
			executionError = err instanceof Error ? err : new Error(String(err));
			result = {
				content: [{ type: "text", text: executionError.message }],
				details: undefined as TDetails,
			};
		}

		// Emit tool_result event - extensions can modify the result and error status
		if (this.runner.hasHandlers("tool_result")) {
			const resultResult = await this.runner.emitToolResult({
				type: "tool_result",
				toolName: this.tool.name,
				toolCallId,
				input: normalizeToolEventInput(
					this.tool.name,
					resolveToolEventInput(this.tool, toolEventArgs(effectiveParams, context)),
				),
				content: result.content,
				details: result.details,
				isError: !!executionError,
			});

			if (resultResult) {
				const modifiedContent: (TextContent | ImageContent | VideoContent)[] =
					resultResult.content ?? result.content;
				const modifiedDetails = (resultResult.details ?? result.details) as TDetails;

				// Effective error state. Three cases, not two:
				//
				//   - a handler set the flag      → that value, including `false`
				//   - a handler cleared it        → absent, and that is not the same
				//                                    as saying it was not an error
				//   - no handler spoke to it      → the original outcome stands
				//
				// Collapsing "cleared" into "not an error" would lose a distinction
				// a handler can actually observe: `isError: false` says *this is not
				// an error*, while omitting the field says *I have no opinion*.
				// `AgentToolResult.isError` is optional precisely so the second is
				// expressible — coercing it to `false` makes the field carry no
				// information the agent loop did not already have.
				const effectiveError =
					resultResult.isError !== undefined ? resultResult.isError : executionError ? true : undefined;

				// Return the (possibly modified) result carrying the error flag rather than
				// rethrowing the original exception. The agent loop honors
				// `AgentToolResult.isError` and surfaces it as a tool error on the wire (see
				// `coerceToolResult` in agent-loop), so replacement failure content reaches
				// the model while the call remains an error — the original exception text is
				// no longer forced through, which previously discarded the replacement.
				//
				// Written as a conditional spread so a cleared flag stays absent. The event
				// type above declares `isError` required and does write it unconditionally;
				// this return is an `AgentToolResult`, a different type where the field is
				// optional, and forcing it there would break the contract the type states.
				return {
					content: modifiedContent,
					details: modifiedDetails,
					providerMetadata: result.providerMetadata,
					...(effectiveError === undefined ? {} : { isError: effectiveError }),
				};
			}
		}

		// No extension modification
		if (executionError) {
			throw executionError;
		}
		return result;
	}
}
