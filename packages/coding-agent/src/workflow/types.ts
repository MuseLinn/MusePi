/**
 * Types for the Bun/TypeScript dynamic workflows runtime.
 */

/** Lifecycle status of a workflow run. */
export type WorkflowStatus = "running" | "done" | "failed" | "aborted";

/** Lifecycle status of a single workflow execution phase. */
export type WorkflowPhaseStatus = "running" | "done" | "failed" | "aborted";

/** JSON Schema (object or boolean) accepted by workflow argument and agent output contracts. */
export type WorkflowJsonSchema = Record<string, unknown> | boolean;

/** Structured field-level validation issue produced by JSON Schema validation. */
export interface WorkflowSchemaIssue {
	/** Dot-separated field path, or `"(root)"` for root-level issues. */
	path: string;
	/** Raw property path segments from the schema validator. */
	segments: readonly PropertyKey[];
	/** Human-readable description of the constraint violation. */
	message: string;
	/** Optional JSON Schema keyword that failed (e.g. `"type"`, `"required"`). */
	keyword?: string;
}

/** Recorded timing and status for one `phase()` invocation. */
export interface WorkflowPhaseRecord {
	id: string;
	name: string;
	parentId?: string;
	depth: number;
	status: WorkflowPhaseStatus;
	startedAt: number;
	endedAt?: number;
	durationMs?: number;
	error?: string;
}

/** Structured events emitted during workflow execution for UI and telemetry consumers. */
export type WorkflowEvent =
	| {
			type: "workflow.start";
			runId: string;
			workflowName: string;
			timestamp: number;
			args?: Record<string, unknown>;
	  }
	| {
			type: "workflow.end";
			runId: string;
			workflowName: string;
			status: Exclude<WorkflowStatus, "running">;
			durationMs: number;
			timestamp: number;
			error?: string;
	  }
	| {
			type: "workflow.phase.start";
			runId: string;
			phaseId: string;
			parentPhaseId?: string;
			name: string;
			depth: number;
			timestamp: number;
	  }
	| {
			type: "workflow.phase.end";
			runId: string;
			phaseId: string;
			parentPhaseId?: string;
			name: string;
			depth: number;
			status: Exclude<WorkflowPhaseStatus, "running">;
			durationMs: number;
			timestamp: number;
			error?: string;
	  }
	| {
			type: "workflow.agent.start";
			runId: string;
			phaseId?: string;
			callId: string;
			name?: string;
			agent?: string;
			attempt: number;
			timestamp: number;
	  }
	| {
			type: "workflow.agent.end";
			runId: string;
			phaseId?: string;
			callId: string;
			name?: string;
			agent?: string;
			attempt: number;
			status: "done" | "failed" | "aborted" | "retrying";
			durationMs: number;
			timestamp: number;
			error?: string;
	  }
	| {
			type: "workflow.log";
			runId: string;
			phaseId?: string;
			level: "info" | "warn" | "error";
			message: string;
			data?: unknown;
			timestamp: number;
	  }
	| {
			type: "workflow.custom";
			runId: string;
			phaseId?: string;
			kind: string;
			payload?: unknown;
			timestamp: number;
	  };

/** Subscriber callback receiving workflow lifecycle and progress events. */
export type WorkflowEventListener = (event: WorkflowEvent) => void;

/** Options controlling `parallel()` fan-out concurrency and error handling. */
export interface WorkflowParallelOptions {
	/** Maximum concurrent executions (default: 4). */
	concurrency?: number;
	/** `"fail-fast"` (default) rejects on the first failure; `"all-settled"` collects all item outcomes. */
	settle?: "fail-fast" | "all-settled";
}

/** Named or anonymous stage in a stage-based `pipeline()`. */
export interface WorkflowStage<I = never, O = unknown> {
	/** Optional stage name; when present, wraps stage execution in a nested `phase()`. */
	name?: string;
	run: (input: I, index: number, signal: AbortSignal) => Promise<O> | O;
}

/** Function shorthand for an anonymous stage in `pipeline()`. */
export type WorkflowStageFn<I = never, O = unknown> = (input: I, index: number, signal: AbortSignal) => Promise<O> | O;

/** Either a {@link WorkflowStage} object or a bare stage function. */
export type WorkflowStageEntry<I = never, O = unknown> = WorkflowStage<I, O> | WorkflowStageFn<I, O>;

/** Validation failure context forwarded to a runner on schema-repair retries. */
export interface WorkflowAgentRepairFeedback {
	previousOutput: unknown;
	issues: readonly WorkflowSchemaIssue[];
	summary: string;
}

/** Isolation controls forwarded to `runStructuredSubagent` when a workflow agent modifies files. */
export interface WorkflowAgentIsolation {
	requested?: boolean;
	merge?: "patch" | "branch";
	apply?: boolean;
}

/** Specification passed to `ctx.agent<T>(spec)`. */
export interface WorkflowAgentSpec<T = unknown> {
	/** Complete, self-contained instructions for the isolated child agent. */
	prompt: string;
	/** Optional agent persona/type name (e.g. `"scout"`, `"task"`). */
	agent?: string;
	/** Optional human-readable label surfaced in events and logs. */
	name?: string;
	/** Optional model override (`provider/id` or role alias). */
	model?: string;
	/** Optional shared context forwarded to the child agent. */
	context?: string;
	/** Optional JSON Schema enforced on the agent's structured output. */
	schema?: WorkflowJsonSchema;
	/**
	 * Maximum schema-repair retries when `schema` validation fails.
	 * Defaults to `1` when `schema` is provided, `0` otherwise.
	 */
	schemaRepairRetries?: number;
	/** Optional worktree/patch isolation controls for parallel file-editing agents. */
	isolation?: WorkflowAgentIsolation;
	/** Optional per-call timeout in milliseconds. */
	timeoutMs?: number;
	/** Optional runner-specific metadata. */
	metadata?: Record<string, unknown>;
	/** Compile-time phantom type carrier for `agent<T>(...)`. Never required at runtime. */
	readonly __type?: T;
}

/** Normalized invocation passed to a {@link WorkflowAgentRunner}. */
export interface WorkflowAgentInvocation {
	prompt: string;
	agent?: string;
	name?: string;
	model?: string;
	context?: string;
	schema?: WorkflowJsonSchema;
	isolation?: WorkflowAgentIsolation;
	signal: AbortSignal;
	/** 1-based attempt number (`1` is the initial call; `2+` are schema-repair retries). */
	attempt: number;
	/** Present on schema-repair retry attempts (`attempt > 1`). */
	repairFeedback?: WorkflowAgentRepairFeedback;
	metadata?: Record<string, unknown>;
}

/** Raw output returned by a {@link WorkflowAgentRunner}. */
export interface WorkflowAgentRunOutput {
	/** Structured data returned directly by the runner (preferred over parsing `text`). */
	data?: unknown;
	/** Raw text output (parsed as JSON when a schema is active and `data` is absent). */
	text?: string;
	/** Optional subagent identifier for diagnostics. */
	agentId?: string;
}

/** Injectable runner interface decoupling workflow orchestration from subagent transport. */
export interface WorkflowAgentRunner {
	run(invocation: WorkflowAgentInvocation): Promise<WorkflowAgentRunOutput>;
}

/** Options for {@link createWorkflowContext}. */
export interface WorkflowContextOptions<TState extends Record<string, unknown> = Record<string, unknown>> {
	runId?: string;
	runner?: WorkflowAgentRunner;
	onEvent?: WorkflowEventListener;
	signal?: AbortSignal;
	timeoutMs?: number;
	initialState?: TState;
}

/** Execution context injected into every workflow `run(ctx, args)` body. */
export interface WorkflowContext<TState extends Record<string, unknown> = Record<string, unknown>> {
	readonly runId: string;
	readonly signal: AbortSignal;
	readonly state: TState;

	/** Execute a named phase (supports nesting and concurrent sibling phases). */
	phase<T>(name: string, fn: () => Promise<T> | T): Promise<T>;

	/** Bounded concurrent fan-out preserving input order (fail-fast mode). */
	parallel<I, O>(
		items: readonly I[],
		fn: (item: I, index: number, signal: AbortSignal) => Promise<O>,
		opts?: { concurrency?: number; settle?: "fail-fast" },
	): Promise<O[]>;
	/** Bounded concurrent fan-out preserving input order (all-settled mode). */
	parallel<I, O>(
		items: readonly I[],
		fn: (item: I, index: number, signal: AbortSignal) => Promise<O>,
		opts: { concurrency?: number; settle: "all-settled" },
	): Promise<PromiseSettledResult<O>[]>;
	/** Bounded concurrent fan-out preserving input order. */
	parallel<I, O>(
		items: readonly I[],
		fn: (item: I, index: number, signal: AbortSignal) => Promise<O>,
		opts?: WorkflowParallelOptions,
	): Promise<O[] | PromiseSettledResult<O>[]>;

	/** Sequential per-item execution threading the previous item's output. */
	pipeline<I, O>(
		items: readonly I[],
		fn: (item: I, index: number, prev: O | undefined, signal: AbortSignal) => Promise<O> | O,
	): Promise<O[]>;
	/** Sequential stage execution with uniform input/output type. */
	pipeline<T>(stages: readonly WorkflowStageEntry<T, T>[], initial: T): Promise<T>;
	/** Sequential heterogeneous stage execution starting from `initial`. */
	pipeline<TOut = unknown>(stages: readonly WorkflowStageEntry<never, unknown>[], initial: unknown): Promise<TOut>;

	/** Delegate an isolated child agent run with optional strict JSON Schema validation and repair retry. */
	agent<T = unknown>(spec: WorkflowAgentSpec<T>): Promise<T>;

	/** Emit a custom structured event tagged with the active phase and run id. */
	emit(kind: string, payload?: unknown): void;

	/** Emit a structured log event tagged with the active phase and run id. */
	log(level: "info" | "warn" | "error", message: string, data?: unknown): void;

	/** Snapshot of all recorded phases so far. */
	getPhases(): WorkflowPhaseRecord[];

	/** Snapshot of all emitted events so far. */
	getEvents(): WorkflowEvent[];
}

/** Internal context handle returned by `createWorkflowContext` with lifecycle cleanup and event hook. */
export interface WorkflowContextHandle<
	TState extends Record<string, unknown> = Record<string, unknown>,
> extends WorkflowContext<TState> {
	/** Emit a low-level workflow lifecycle event (used by the runner). */
	emitEvent(event: WorkflowEvent): void;
	/** Release any internal timeout timer associated with this context. */
	dispose(): void;
}

/** Declarative workflow module contract produced by `defineWorkflow()`. */
export interface WorkflowDefinition<TArgs = Record<string, unknown>, TOutput = unknown> {
	readonly name: string;
	readonly description: string;
	readonly argsSchema?: WorkflowJsonSchema;
	readonly run: (ctx: WorkflowContext, args: TArgs) => Promise<TOutput>;
}

/** Static metadata discovered from a `.musepi/workflows/*.ts` file without executing it. */
export interface WorkflowMetadata {
	name: string;
	description: string;
	argsSchema?: WorkflowJsonSchema;
	filePath: string;
	/** File stem relative to `.musepi/workflows/` without extension. */
	stem: string;
}

/** Non-fatal warning recorded while scanning `.musepi/workflows/`. */
export interface WorkflowDiscoveryWarning {
	filePath: string;
	message: string;
}

/** Result of scanning a project's `.musepi/workflows/` directory. */
export interface WorkflowDiscoveryResult {
	dir: string;
	workflows: WorkflowMetadata[];
	warnings: WorkflowDiscoveryWarning[];
}

/** Options passed to `runWorkflow()`. */
export interface RunWorkflowOptions<TArgs = Record<string, unknown>> {
	args?: TArgs;
	runner?: WorkflowAgentRunner;
	onEvent?: WorkflowEventListener;
	signal?: AbortSignal;
	timeoutMs?: number;
	initialState?: Record<string, unknown>;
	runId?: string;
}

/** Structured outcome returned by `runWorkflow()`. */
export interface WorkflowRunResult<TOutput = unknown> {
	runId: string;
	workflowName: string;
	status: Exclude<WorkflowStatus, "running">;
	output?: TOutput;
	phases: WorkflowPhaseRecord[];
	events: WorkflowEvent[];
	durationMs: number;
	error?: string;
}
