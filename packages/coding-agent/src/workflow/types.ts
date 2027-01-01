/**
 * Types for the Bun/TypeScript dynamic workflows runtime.
 */

/** Lifecycle status of a workflow run. */
export type WorkflowStatus = "running" | "done" | "failed" | "aborted";

/** Execution isolation mode for loading project `.musepi/workflows/*.ts` modules. */
export type WorkflowSandboxMode = "quickjs" | "host";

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
			type: "workflow.gate.start";
			runId: string;
			phaseId?: string;
			gateId: string;
			title: string;
			message: string;
			details?: Record<string, unknown>;
			timestamp: number;
	  }
	| {
			type: "workflow.gate.end";
			runId: string;
			phaseId?: string;
			gateId: string;
			title: string;
			approved: boolean;
			source: "handler" | "default";
			reason?: string;
			durationMs: number;
			timestamp: number;
	  }
	| {
			type: "workflow.handoff.start";
			runId: string;
			phaseId?: string;
			handoffId: string;
			from?: string;
			to: string;
			goal: string;
			timestamp: number;
	  }
	| {
			type: "workflow.handoff.end";
			runId: string;
			phaseId?: string;
			handoffId: string;
			from?: string;
			to: string;
			status: "done" | "failed" | "aborted";
			durationMs: number;
			timestamp: number;
			error?: string;
	  }
	| {
			type: "workflow.verify.attempt";
			runId: string;
			phaseId?: string;
			verifyId: string;
			name: string;
			attempt: number;
			maxAttempts: number;
			passed: boolean;
			summary?: string;
			issues: readonly string[];
			durationMs: number;
			timestamp: number;
	  }
	| {
			type: "workflow.verify.end";
			runId: string;
			phaseId?: string;
			verifyId: string;
			name: string;
			passed: boolean;
			attempts: number;
			durationMs: number;
			summary?: string;
			timestamp: number;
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

/** Request payload passed to a {@link WorkflowGateHandler}. */
export interface WorkflowGateRequest {
	readonly gateId: string;
	readonly runId: string;
	readonly phaseId?: string;
	readonly title: string;
	readonly message: string;
	readonly details?: Record<string, unknown>;
	readonly timeoutMs?: number;
	readonly signal: AbortSignal;
}

/** Structured decision returned by a {@link WorkflowGateHandler}. */
export interface WorkflowGateHandlerResult {
	approved: boolean;
	reason?: string;
}

/** Injectable approval handler backing `ctx.gate()`. */
export type WorkflowGateHandler = (
	request: WorkflowGateRequest,
) => Promise<WorkflowGateHandlerResult | boolean> | WorkflowGateHandlerResult | boolean;

/** Specification passed to `ctx.gate(spec)`. */
export interface WorkflowGateSpec {
	/** Short human-readable title for the approval gate. */
	title: string;
	/** Detailed rationale or preview presented to the approver. */
	message: string;
	/** Optional structured metadata attached to gate events and handler requests. */
	details?: Record<string, unknown>;
	/** Optional per-gate timeout in milliseconds. */
	timeoutMs?: number;
	/**
	 * Decision used when no `gateHandler` is configured.
	 * Defaults to `"reject"` (fail closed) so headless runs never silently approve risky steps.
	 */
	defaultDecision?: "approve" | "reject";
	/** When `true`, throws {@link WorkflowGateRejectedError} if the gate is rejected. Defaults to `false`. */
	throwOnReject?: boolean;
}

/** Outcome returned by `ctx.gate()`. */
export interface WorkflowGateDecision {
	readonly gateId: string;
	readonly approved: boolean;
	readonly source: "handler" | "default";
	readonly reason?: string;
	readonly durationMs: number;
}

/** Artifact reference included in a `ctx.handoff()` context packet. */
export interface WorkflowHandoffArtifact {
	/** Human-readable label for the artifact (e.g. `"plan"`, `"diff"`). */
	label: string;
	/** Optional workspace path to the artifact. */
	path?: string;
	/** Optional inline excerpt or serialized content. */
	content?: string;
}

/** Specification passed to `ctx.handoff<T>(spec)`. */
export interface WorkflowHandoffSpec<T = unknown> {
	/** Target agent persona/role name receiving the handoff (e.g. `"reviewer"`, `"task"`). */
	to: string;
	/** Optional source role/label initiating the handoff (e.g. `"planner"`). */
	from?: string;
	/** Concrete goal for the receiving agent to accomplish. */
	goal: string;
	/** Optional condensed summary of prior work leading into the handoff. */
	summary?: string;
	/** Optional structured artifacts forwarded to the receiving agent. */
	artifacts?: readonly WorkflowHandoffArtifact[];
	/** Optional extra context appended to the handoff packet. */
	context?: string;
	/** Optional human-readable label surfaced in events and logs. */
	name?: string;
	/** Optional model override (`provider/id` or role alias). */
	model?: string;
	/** Optional JSON Schema enforced on the receiving agent's structured output. */
	schema?: WorkflowJsonSchema;
	/** Maximum schema-repair retries when `schema` validation fails. */
	schemaRepairRetries?: number;
	/** Optional worktree/patch isolation controls when the receiving agent edits files. */
	isolation?: WorkflowAgentIsolation;
	/** Optional per-handoff timeout in milliseconds. */
	timeoutMs?: number;
	/** Optional runner-specific metadata. */
	metadata?: Record<string, unknown>;
	/** Compile-time phantom type carrier for `handoff<T>(...)`. Never required at runtime. */
	readonly __type?: T;
}

/** Structured outcome returned by `ctx.handoff<T>()`. */
export interface WorkflowHandoffResult<T = unknown> {
	readonly handoffId: string;
	readonly from?: string;
	readonly to: string;
	readonly output: T;
	readonly durationMs: number;
}

/** Structured verification verdict returned by a `ctx.verify()` verifier callback. */
export interface WorkflowVerifyOutcome {
	passed: boolean;
	summary?: string;
	issues?: readonly string[];
	score?: number;
	details?: unknown;
}

/** Failure context forwarded to `produce(attempt, feedback)` on repair attempts (`attempt > 1`). */
export interface WorkflowVerifyFeedback<T = unknown> {
	readonly attempt: number;
	readonly previousValue: T;
	readonly summary?: string;
	readonly issues: readonly string[];
	readonly score?: number;
	readonly details?: unknown;
}

/** Per-attempt audit record collected by `ctx.verify()`. */
export interface WorkflowVerifyAttemptRecord {
	readonly attempt: number;
	readonly passed: boolean;
	readonly summary?: string;
	readonly issues: readonly string[];
	readonly score?: number;
	readonly durationMs: number;
}

/** Specification passed to `ctx.verify<T>(spec)`. */
export interface WorkflowVerifySpec<T = unknown> {
	/** Optional human-readable name for the verification loop (defaults to `"verify"`). */
	name?: string;
	/** Produces the candidate artifact/result for attempt `1..maxAttempts`. */
	produce: (attempt: number, feedback?: WorkflowVerifyFeedback<T>) => Promise<T> | T;
	/** Independently verifies the produced candidate (deterministic check or verifier agent). */
	verify: (
		candidate: T,
		attempt: number,
		signal: AbortSignal,
	) => Promise<WorkflowVerifyOutcome | boolean> | WorkflowVerifyOutcome | boolean;
	/** Maximum produce+verify attempts before giving up (default: `2`, minimum `1`). */
	maxAttempts?: number;
	/** When `true`, throws {@link WorkflowVerificationError} if all attempts fail. Defaults to `false`. */
	throwOnFail?: boolean;
}

/** Structured outcome returned by `ctx.verify<T>()`. */
export interface WorkflowVerifyResult<T = unknown> {
	readonly verifyId: string;
	readonly name: string;
	readonly passed: boolean;
	readonly value: T;
	readonly attempts: number;
	readonly summary?: string;
	readonly issues: readonly string[];
	readonly score?: number;
	readonly details?: unknown;
	readonly history: readonly WorkflowVerifyAttemptRecord[];
	readonly durationMs: number;
}

/** Options for {@link createWorkflowContext}. */
export interface WorkflowContextOptions<TState extends Record<string, unknown> = Record<string, unknown>> {
	runId?: string;
	runner?: WorkflowAgentRunner;
	gateHandler?: WorkflowGateHandler;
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

	/** Request an explicit approval decision (fails closed when no `gateHandler` is configured unless overridden). */
	gate(spec: WorkflowGateSpec): Promise<WorkflowGateDecision>;

	/** Transfer work to another agent persona with a structured handoff packet and audit events. */
	handoff<T = unknown>(spec: WorkflowHandoffSpec<T>): Promise<WorkflowHandoffResult<T>>;

	/** Run an independent produce-verify-repair loop with structured feedback across attempts. */
	verify<T = unknown>(spec: WorkflowVerifySpec<T>): Promise<WorkflowVerifyResult<T>>;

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
	gateHandler?: WorkflowGateHandler;
	onEvent?: WorkflowEventListener;
	signal?: AbortSignal;
	timeoutMs?: number;
	initialState?: Record<string, unknown>;
	runId?: string;
	/** Sandbox mode used by `runWorkflowByName()` (defaults to `"host"` for direct SDK calls; `RunWorkflowTool` defaults to `"quickjs"`). */
	sandbox?: WorkflowSandboxMode;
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
