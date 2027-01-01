/**
 * Core dynamic workflow primitives: `phase`, `parallel`, `pipeline`, and `agent`.
 *
 * Uses `AsyncLocalStorage` for phase nesting so concurrent sibling phases inside
 * `parallel()` retain accurate parent links and depths without shared-stack races.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { logger, Snowflake, untilAborted } from "@musepi/pi-utils";
import { mapWithConcurrencyLimit, mapWithConcurrencyLimitAllSettled } from "../task/parallel";
import {
	buildSchemaRepairPrompt,
	compileWorkflowSchema,
	extractJsonFromAgentOutput,
	formatWorkflowSchemaIssues,
	WorkflowSchemaValidationError,
} from "./schema";
import type {
	WorkflowAgentInvocation,
	WorkflowAgentRepairFeedback,
	WorkflowAgentRunOutput,
	WorkflowAgentSpec,
	WorkflowContextHandle,
	WorkflowContextOptions,
	WorkflowEvent,
	WorkflowParallelOptions,
	WorkflowPhaseRecord,
	WorkflowSchemaIssue,
	WorkflowStageEntry,
} from "./types";

/** Default bounded concurrency for `ctx.parallel()` when `concurrency` is omitted. */
export const DEFAULT_PARALLEL_CONCURRENCY = 4;

/** Error thrown when a workflow primitive is cancelled via `AbortSignal` or timeout. */
export class WorkflowAbortError extends Error {
	constructor(signal: AbortSignal) {
		const reason = signal.reason;
		const detail =
			reason instanceof Error ? reason.message : typeof reason === "string" && reason ? reason : "Cancelled";
		super(`Aborted: ${detail}`, { cause: reason });
		this.name = "AbortError";
	}
}

/** Error wrapping a failed `parallel()` item with its exact 0-based input index. */
export class WorkflowParallelItemError extends Error {
	readonly itemIndex: number;
	readonly item: unknown;

	constructor(itemIndex: number, item: unknown, cause: unknown) {
		const detail = cause instanceof Error ? cause.message : String(cause);
		super(`Parallel item #${itemIndex} failed: ${detail}`, { cause });
		this.name = "WorkflowParallelItemError";
		this.itemIndex = itemIndex;
		this.item = item;
	}
}

interface ActivePhaseFrame {
	readonly id: string;
	readonly depth: number;
}

interface CombinedSignalHandle {
	readonly signal: AbortSignal;
	dispose(): void;
}

function createCombinedSignal(parent?: AbortSignal, timeoutMs?: number): CombinedSignalHandle {
	const controller = new AbortController();
	let timer: NodeJS.Timeout | undefined;
	let onParentAbort: (() => void) | undefined;

	if (parent) {
		if (parent.aborted) {
			controller.abort(parent.reason ?? new Error("Workflow aborted"));
		} else {
			onParentAbort = () => {
				controller.abort(parent.reason ?? new Error("Workflow aborted"));
			};
			parent.addEventListener("abort", onParentAbort, { once: true });
		}
	}

	if (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0 && !controller.signal.aborted) {
		timer = setTimeout(() => {
			controller.abort(new Error(`Timed out after ${timeoutMs}ms`));
		}, timeoutMs);
	} else if (timeoutMs !== undefined && timeoutMs <= 0 && !controller.signal.aborted) {
		controller.abort(new Error(`Timed out after ${timeoutMs}ms`));
	}

	return {
		signal: controller.signal,
		dispose: () => {
			if (timer !== undefined) {
				clearTimeout(timer);
				timer = undefined;
			}
			if (parent && onParentAbort) {
				parent.removeEventListener("abort", onParentAbort);
				onParentAbort = undefined;
			}
		},
	};
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isAbortFailure(error: unknown, signal: AbortSignal): boolean {
	if (signal.aborted) return true;
	if (error instanceof WorkflowAbortError) return true;
	return error instanceof Error && error.name === "AbortError";
}

function throwIfAborted(signal: AbortSignal): void {
	if (signal.aborted) {
		throw new WorkflowAbortError(signal);
	}
}

/**
 * Create an execution context exposing `phase`, `parallel`, `pipeline`, `agent`,
 * `emit`, `log`, `signal`, and `state`.
 */
export function createWorkflowContext<TState extends Record<string, unknown> = Record<string, unknown>>(
	options: WorkflowContextOptions<TState> = {},
): WorkflowContextHandle<TState> {
	const runId = options.runId ?? `wf-${Snowflake.next()}`;
	const signalHandle = createCombinedSignal(options.signal, options.timeoutMs);
	const { signal } = signalHandle;
	const state = { ...(options.initialState ?? ({} as TState)) } as TState;
	const phases: WorkflowPhaseRecord[] = [];
	const events: WorkflowEvent[] = [];
	const phaseStorage = new AsyncLocalStorage<ActivePhaseFrame>();
	let phaseSeq = 0;
	let agentCallSeq = 0;

	const emitEvent = (event: WorkflowEvent): void => {
		events.push(event);
		if (!options.onEvent) return;
		try {
			options.onEvent(event);
		} catch (err) {
			logger.warn("workflow onEvent listener threw", {
				runId,
				eventType: event.type,
				error: errorMessage(err),
			});
		}
	};

	const phase = async <T>(name: string, fn: () => Promise<T> | T): Promise<T> => {
		throwIfAborted(signal);
		const parent = phaseStorage.getStore();
		const phaseId = `${runId}:phase-${++phaseSeq}`;
		const depth = (parent?.depth ?? -1) + 1;
		const startedAt = Date.now();
		const record: WorkflowPhaseRecord = {
			id: phaseId,
			name,
			...(parent ? { parentId: parent.id } : {}),
			depth,
			status: "running",
			startedAt,
		};
		phases.push(record);
		emitEvent({
			type: "workflow.phase.start",
			runId,
			phaseId,
			...(parent ? { parentPhaseId: parent.id } : {}),
			name,
			depth,
			timestamp: startedAt,
		});

		try {
			const value = await phaseStorage.run({ id: phaseId, depth }, () => fn());
			const endedAt = Date.now();
			const durationMs = Math.max(0, endedAt - startedAt);
			record.status = "done";
			record.endedAt = endedAt;
			record.durationMs = durationMs;
			emitEvent({
				type: "workflow.phase.end",
				runId,
				phaseId,
				...(parent ? { parentPhaseId: parent.id } : {}),
				name,
				depth,
				status: "done",
				durationMs,
				timestamp: endedAt,
			});
			return value;
		} catch (error) {
			const endedAt = Date.now();
			const durationMs = Math.max(0, endedAt - startedAt);
			const status = isAbortFailure(error, signal) ? "aborted" : "failed";
			const message = errorMessage(error);
			record.status = status;
			record.endedAt = endedAt;
			record.durationMs = durationMs;
			record.error = message;
			emitEvent({
				type: "workflow.phase.end",
				runId,
				phaseId,
				...(parent ? { parentPhaseId: parent.id } : {}),
				name,
				depth,
				status,
				durationMs,
				timestamp: endedAt,
				error: message,
			});
			throw error;
		}
	};

	async function parallel<I, O>(
		items: readonly I[],
		fn: (item: I, index: number, signal: AbortSignal) => Promise<O>,
		opts?: { concurrency?: number; settle?: "fail-fast" },
	): Promise<O[]>;
	async function parallel<I, O>(
		items: readonly I[],
		fn: (item: I, index: number, signal: AbortSignal) => Promise<O>,
		opts: { concurrency?: number; settle: "all-settled" },
	): Promise<PromiseSettledResult<O>[]>;
	async function parallel<I, O>(
		items: readonly I[],
		fn: (item: I, index: number, signal: AbortSignal) => Promise<O>,
		opts?: WorkflowParallelOptions,
	): Promise<O[] | PromiseSettledResult<O>[]>;
	async function parallel<I, O>(
		items: readonly I[],
		fn: (item: I, index: number, signal: AbortSignal) => Promise<O>,
		opts?: WorkflowParallelOptions,
	): Promise<O[] | PromiseSettledResult<O>[]> {
		throwIfAborted(signal);
		if (items.length === 0) return [];

		const concurrency = opts?.concurrency ?? DEFAULT_PARALLEL_CONCURRENCY;
		const settle = opts?.settle ?? "fail-fast";
		const itemList = [...items];

		const runItem = async (item: I, index: number, workerSignal: AbortSignal): Promise<O> => {
			try {
				return await fn(item, index, workerSignal);
			} catch (error) {
				if (isAbortFailure(error, signal)) throw error;
				if (error instanceof WorkflowParallelItemError) throw error;
				throw new WorkflowParallelItemError(index, item, error);
			}
		};

		if (settle === "all-settled") {
			const settled = await untilAborted(signal, () =>
				mapWithConcurrencyLimitAllSettled(itemList, concurrency, runItem, signal),
			);
			if (settled.aborted || signal.aborted) {
				throw new WorkflowAbortError(signal);
			}
			return settled.results as PromiseSettledResult<O>[];
		}

		const outcome = await untilAborted(signal, () => mapWithConcurrencyLimit(itemList, concurrency, runItem, signal));
		if (outcome.aborted || signal.aborted) {
			throw new WorkflowAbortError(signal);
		}
		return outcome.results as O[];
	}

	async function pipeline<I, O>(
		items: readonly I[],
		fn: (item: I, index: number, prev: O | undefined, signal: AbortSignal) => Promise<O> | O,
	): Promise<O[]>;
	async function pipeline<T>(stages: readonly WorkflowStageEntry<T, T>[], initial: T): Promise<T>;
	async function pipeline<TOut = unknown>(
		stages: readonly WorkflowStageEntry<never, unknown>[],
		initial: unknown,
	): Promise<TOut>;
	async function pipeline(itemsOrStages: readonly unknown[], fnOrInitial: unknown): Promise<unknown> {
		throwIfAborted(signal);

		if (typeof fnOrInitial === "function") {
			const stepFn = fnOrInitial as (
				item: unknown,
				index: number,
				prev: unknown,
				signal: AbortSignal,
			) => Promise<unknown> | unknown;
			const outputs: unknown[] = [];
			let prev: unknown;
			for (let index = 0; index < itemsOrStages.length; index++) {
				throwIfAborted(signal);
				const out = await untilAborted(signal, () =>
					Promise.resolve(stepFn(itemsOrStages[index], index, prev, signal)),
				);
				outputs.push(out);
				prev = out;
			}
			return outputs;
		}

		const stages = itemsOrStages as readonly WorkflowStageEntry<unknown, unknown>[];
		let current = fnOrInitial;
		for (let index = 0; index < stages.length; index++) {
			throwIfAborted(signal);
			const stage = stages[index];
			const stageFn = typeof stage === "function" ? stage : stage.run;
			const stageName = typeof stage === "function" ? undefined : stage.name?.trim();
			const execStage = () => untilAborted(signal, () => Promise.resolve(stageFn(current, index, signal)));
			current = stageName ? await phase(stageName, execStage) : await execStage();
		}
		return current;
	}

	const agent = async <T = unknown>(spec: WorkflowAgentSpec<T>): Promise<T> => {
		throwIfAborted(signal);
		if (!options.runner) {
			throw new Error("Workflow agent runner is not configured");
		}
		const compiled = spec.schema !== undefined ? compileWorkflowSchema(spec.schema) : undefined;
		const maxRepairRetries = compiled ? Math.max(0, Math.trunc(spec.schemaRepairRetries ?? 1)) : 0;
		const callId = `${runId}:agent-${++agentCallSeq}`;
		const activePhaseId = phaseStorage.getStore()?.id;
		const callSignalHandle = createCombinedSignal(signal, spec.timeoutMs);

		try {
			let currentPrompt = spec.prompt;
			let repairFeedback: WorkflowAgentRepairFeedback | undefined;

			for (let attempt = 1; attempt <= 1 + maxRepairRetries; attempt++) {
				throwIfAborted(callSignalHandle.signal);
				const startedAt = Date.now();
				emitEvent({
					type: "workflow.agent.start",
					runId,
					...(activePhaseId ? { phaseId: activePhaseId } : {}),
					callId,
					...(spec.name ? { name: spec.name } : {}),
					...(spec.agent ? { agent: spec.agent } : {}),
					attempt,
					timestamp: startedAt,
				});

				const invocation: WorkflowAgentInvocation = {
					prompt: currentPrompt,
					...(spec.agent ? { agent: spec.agent } : {}),
					...(spec.name ? { name: spec.name } : {}),
					...(spec.model ? { model: spec.model } : {}),
					...(spec.context ? { context: spec.context } : {}),
					...(compiled ? { schema: compiled.jsonSchema } : {}),
					...(spec.isolation ? { isolation: spec.isolation } : {}),
					signal: callSignalHandle.signal,
					attempt,
					...(repairFeedback ? { repairFeedback } : {}),
					...(spec.metadata ? { metadata: spec.metadata } : {}),
				};

				let rawOutput: WorkflowAgentRunOutput;
				try {
					rawOutput = await untilAborted(callSignalHandle.signal, () => options.runner!.run(invocation));
				} catch (error) {
					const endedAt = Date.now();
					const durationMs = Math.max(0, endedAt - startedAt);
					const aborted = isAbortFailure(error, callSignalHandle.signal);
					emitEvent({
						type: "workflow.agent.end",
						runId,
						...(activePhaseId ? { phaseId: activePhaseId } : {}),
						callId,
						...(spec.name ? { name: spec.name } : {}),
						...(spec.agent ? { agent: spec.agent } : {}),
						attempt,
						status: aborted ? "aborted" : "failed",
						durationMs,
						timestamp: endedAt,
						error: errorMessage(error),
					});
					if (aborted && callSignalHandle.signal.aborted && !(error instanceof WorkflowAbortError)) {
						throw new WorkflowAbortError(callSignalHandle.signal);
					}
					throw error;
				}

				if (!compiled) {
					const endedAt = Date.now();
					emitEvent({
						type: "workflow.agent.end",
						runId,
						...(activePhaseId ? { phaseId: activePhaseId } : {}),
						callId,
						...(spec.name ? { name: spec.name } : {}),
						...(spec.agent ? { agent: spec.agent } : {}),
						attempt,
						status: "done",
						durationMs: Math.max(0, endedAt - startedAt),
						timestamp: endedAt,
					});
					return (rawOutput.data !== undefined ? rawOutput.data : (rawOutput.text ?? "")) as T;
				}

				const extracted = extractJsonFromAgentOutput(rawOutput);
				let issues: WorkflowSchemaIssue[];
				let summary: string;
				let candidateValue: unknown;

				if (!extracted.ok) {
					candidateValue = rawOutput.text ?? "";
					issues = [{ path: "(root)", segments: [], message: extracted.error, keyword: "json" }];
					summary = formatWorkflowSchemaIssues(issues);
				} else {
					candidateValue = extracted.value;
					const validation = compiled.validate<T>(candidateValue);
					if (validation.ok) {
						const endedAt = Date.now();
						emitEvent({
							type: "workflow.agent.end",
							runId,
							...(activePhaseId ? { phaseId: activePhaseId } : {}),
							callId,
							...(spec.name ? { name: spec.name } : {}),
							...(spec.agent ? { agent: spec.agent } : {}),
							attempt,
							status: "done",
							durationMs: Math.max(0, endedAt - startedAt),
							timestamp: endedAt,
						});
						return validation.value;
					}
					issues = validation.issues;
					summary = validation.summary;
				}

				const endedAt = Date.now();
				const durationMs = Math.max(0, endedAt - startedAt);
				const hasMoreRetries = attempt <= maxRepairRetries;
				emitEvent({
					type: "workflow.agent.end",
					runId,
					...(activePhaseId ? { phaseId: activePhaseId } : {}),
					callId,
					...(spec.name ? { name: spec.name } : {}),
					...(spec.agent ? { agent: spec.agent } : {}),
					attempt,
					status: hasMoreRetries ? "retrying" : "failed",
					durationMs,
					timestamp: endedAt,
					error: summary,
				});

				if (!hasMoreRetries) {
					throw new WorkflowSchemaValidationError({
						issues,
						summary,
						attempts: attempt,
						rawOutput: candidateValue,
						label: spec.name ?? spec.agent,
					});
				}

				repairFeedback = { previousOutput: candidateValue, issues, summary };
				currentPrompt = buildSchemaRepairPrompt(spec.prompt, compiled.jsonSchema, candidateValue, issues);
			}

			throw new Error("Unreachable: agent retry loop exited without result");
		} finally {
			callSignalHandle.dispose();
		}
	};

	const emit = (kind: string, payload?: unknown): void => {
		const activePhaseId = phaseStorage.getStore()?.id;
		emitEvent({
			type: "workflow.custom",
			runId,
			...(activePhaseId ? { phaseId: activePhaseId } : {}),
			kind,
			...(payload !== undefined ? { payload } : {}),
			timestamp: Date.now(),
		});
	};

	const log = (level: "info" | "warn" | "error", message: string, data?: unknown): void => {
		const activePhaseId = phaseStorage.getStore()?.id;
		emitEvent({
			type: "workflow.log",
			runId,
			...(activePhaseId ? { phaseId: activePhaseId } : {}),
			level,
			message,
			...(data !== undefined ? { data } : {}),
			timestamp: Date.now(),
		});
	};

	return {
		runId,
		signal,
		state,
		phase,
		parallel,
		pipeline,
		agent,
		emit,
		log,
		getPhases: () => phases.map(entry => ({ ...entry })),
		getEvents: () => [...events],
		emitEvent,
		dispose: () => signalHandle.dispose(),
	};
}
