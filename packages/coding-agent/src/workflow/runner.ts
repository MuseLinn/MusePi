/**
 * Workflow execution runner and production subagent adapter.
 */
import { isRecord } from "@musepi/pi-utils";
import { acquireHardBudgetLease } from "../task/budget-guard";
import { runStructuredSubagent } from "../task/structured-subagent";
import type { ToolSession } from "../tools/contract";
import { findWorkflowByName } from "./discovery";
import { createWorkflowContext, WorkflowAbortError } from "./primitives";
import { compileWorkflowSchema } from "./schema";
import type {
	RunWorkflowOptions,
	WorkflowAgentRunner,
	WorkflowDefinition,
	WorkflowGateHandler,
	WorkflowRunResult,
} from "./types";

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Execute a {@link WorkflowDefinition} with validated arguments, timeout/abort handling,
 * and structured lifecycle results (`status`, `output`, `phases`, `events`, `durationMs`, `error`).
 */
export async function runWorkflow<TArgs = Record<string, unknown>, TOutput = unknown>(
	definition: WorkflowDefinition<TArgs, TOutput>,
	options: RunWorkflowOptions<TArgs> = {},
): Promise<WorkflowRunResult<TOutput>> {
	const startedAt = Date.now();
	const ctx = createWorkflowContext({
		runId: options.runId,
		runner: options.runner,
		gateHandler: options.gateHandler,
		onEvent: options.onEvent,
		signal: options.signal,
		timeoutMs: options.timeoutMs,
		initialState: options.initialState,
	});

	const rawArgs = (options.args ?? {}) as TArgs;
	const eventArgs = isRecord(rawArgs) ? rawArgs : undefined;
	ctx.emitEvent({
		type: "workflow.start",
		runId: ctx.runId,
		workflowName: definition.name,
		timestamp: startedAt,
		...(eventArgs ? { args: eventArgs } : {}),
	});

	try {
		if (definition.argsSchema !== undefined) {
			const compiledArgs = compileWorkflowSchema(definition.argsSchema);
			const validation = compiledArgs.validate<TArgs>(rawArgs);
			if (!validation.ok) {
				const message = `Invalid arguments for workflow "${definition.name}": ${validation.summary}`;
				const durationMs = Math.max(0, Date.now() - startedAt);
				ctx.emitEvent({
					type: "workflow.end",
					runId: ctx.runId,
					workflowName: definition.name,
					status: "failed",
					durationMs,
					timestamp: Date.now(),
					error: message,
				});
				return {
					runId: ctx.runId,
					workflowName: definition.name,
					status: "failed",
					phases: ctx.getPhases(),
					events: ctx.getEvents(),
					durationMs,
					error: message,
				};
			}
		}

		if (ctx.signal.aborted) {
			const message = errorMessage(ctx.signal.reason ?? new WorkflowAbortError(ctx.signal));
			const durationMs = Math.max(0, Date.now() - startedAt);
			ctx.emitEvent({
				type: "workflow.end",
				runId: ctx.runId,
				workflowName: definition.name,
				status: "aborted",
				durationMs,
				timestamp: Date.now(),
				error: message,
			});
			return {
				runId: ctx.runId,
				workflowName: definition.name,
				status: "aborted",
				phases: ctx.getPhases(),
				events: ctx.getEvents(),
				durationMs,
				error: message,
			};
		}

		const output = await definition.run(ctx, rawArgs);
		const durationMs = Math.max(0, Date.now() - startedAt);

		if (ctx.signal.aborted) {
			const message = errorMessage(ctx.signal.reason ?? new WorkflowAbortError(ctx.signal));
			ctx.emitEvent({
				type: "workflow.end",
				runId: ctx.runId,
				workflowName: definition.name,
				status: "aborted",
				durationMs,
				timestamp: Date.now(),
				error: message,
			});
			return {
				runId: ctx.runId,
				workflowName: definition.name,
				status: "aborted",
				phases: ctx.getPhases(),
				events: ctx.getEvents(),
				durationMs,
				error: message,
			};
		}

		ctx.emitEvent({
			type: "workflow.end",
			runId: ctx.runId,
			workflowName: definition.name,
			status: "done",
			durationMs,
			timestamp: Date.now(),
		});
		return {
			runId: ctx.runId,
			workflowName: definition.name,
			status: "done",
			output,
			phases: ctx.getPhases(),
			events: ctx.getEvents(),
			durationMs,
		};
	} catch (error) {
		const durationMs = Math.max(0, Date.now() - startedAt);
		const aborted =
			ctx.signal.aborted ||
			error instanceof WorkflowAbortError ||
			(error instanceof Error && error.name === "AbortError");
		const status = aborted ? "aborted" : "failed";
		const message = errorMessage(error);
		ctx.emitEvent({
			type: "workflow.end",
			runId: ctx.runId,
			workflowName: definition.name,
			status,
			durationMs,
			timestamp: Date.now(),
			error: message,
		});
		return {
			runId: ctx.runId,
			workflowName: definition.name,
			status,
			phases: ctx.getPhases(),
			events: ctx.getEvents(),
			durationMs,
			error: message,
		};
	} finally {
		ctx.dispose();
	}
}

/**
 * Discover, load, and execute a project workflow from `<cwd>/.musepi/workflows/` by name.
 */
export async function runWorkflowByName<TArgs = Record<string, unknown>, TOutput = unknown>(
	cwd: string,
	name: string,
	options: RunWorkflowOptions<TArgs> = {},
): Promise<WorkflowRunResult<TOutput>> {
	const definition = await findWorkflowByName(cwd, name, { sandbox: options.sandbox });
	if (!definition) {
		throw new Error(`Unknown workflow "${name}". Place workflow modules in .musepi/workflows/*.ts.`);
	}
	return runWorkflow(definition as WorkflowDefinition<TArgs, TOutput>, options);
}

/**
 * Production {@link WorkflowAgentRunner} adapter wired to `coding-agent`'s
 * `runStructuredSubagent` executor.
 */
export function createSubagentWorkflowRunner(session: ToolSession): WorkflowAgentRunner {
	return {
		async run(invocation) {
			const budgetLease = acquireHardBudgetLease(session, {
				caller: "Workflow agent",
				signal: invocation.signal,
			});

			try {
				const settled = await runStructuredSubagent({
					session,
					invocationKind: "task",
					assignment: invocation.prompt,
					context: invocation.context,
					agent: invocation.agent,
					model: invocation.model,
					...(invocation.schema !== undefined ? { outputSchema: invocation.schema, schemaMode: "strict" } : {}),
					...(invocation.isolation ? { isolation: invocation.isolation } : {}),
					identity: invocation.name ? { label: invocation.name } : undefined,
					keepAlive: false,
					shareEvalSession: false,
					signal: budgetLease.signal ?? invocation.signal,
					onProgress: () => {
						budgetLease.checkMidFlight();
					},
				});

				const { result, policy, changesApplied, mergeSummary } = settled;
				if (result.aborted) {
					throw invocation.signal.aborted
						? new WorkflowAbortError(invocation.signal)
						: new Error(result.error || result.abortReason || "Subagent run aborted");
				}

				// Allow the workflow engine's 1-shot repair retry ONLY when the child
				// completed cleanly or failed strictly because of schema validation.
				// Never swallow non-zero process/tool errors when structuredOutput is valid or unrelated.
				const isPureSchemaFailure =
					invocation.schema !== undefined &&
					result.structuredOutput?.status === "invalid" &&
					(result.exitCode === 0 || !result.stderr);

				if ((result.exitCode !== 0 || result.error) && !isPureSchemaFailure) {
					throw new Error(result.error || result.stderr || `Subagent exited with code ${result.exitCode}`);
				}

				if (policy.isIsolated && changesApplied === false) {
					const summary = mergeSummary.replace(/<\/?system-notification>/g, "").trim();
					throw new Error(`Workflow agent isolated apply failed for ${result.id}${summary ? `: ${summary}` : ""}`);
				}

				if (invocation.schema !== undefined && result.structuredOutput) {
					return {
						data: result.structuredOutput.data,
						text: result.output,
						agentId: result.id,
					};
				}

				return {
					text: result.output,
					agentId: result.id,
				};
			} finally {
				budgetLease.release();
			}
		},
	};
}

/**
 * Build a {@link WorkflowGateHandler} backed by `session.uiContext.confirm` when an
 * interactive UI context is attached; returns `undefined` in headless sessions so
 * `ctx.gate()` falls back to its fail-closed `defaultDecision`.
 */
export function createSessionWorkflowGateHandler(
	session: Pick<ToolSession, "uiContext">,
): WorkflowGateHandler | undefined {
	const ui = session.uiContext;
	if (!ui) return undefined;
	return async request => {
		const approved = await ui.confirm(request.title, request.message, {
			signal: request.signal,
			...(request.timeoutMs !== undefined ? { timeout: request.timeoutMs } : {}),
		});
		return { approved };
	};
}
