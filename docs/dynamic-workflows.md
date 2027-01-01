---
layout: default
title: Dynamic workflows
status: living
summary: Bun/TypeScript dynamic workflows runtime, orchestration primitives, static project discovery, and agent tool contract.
scope:
  - packages/coding-agent/src/workflow
  - packages/coding-agent/src/tools/workflow.ts
---

# Dynamic workflows

This guide owns the Bun/TypeScript dynamic workflows runtime in `packages/coding-agent/src/workflow/` and its agent-facing tool contract in `packages/coding-agent/src/tools/workflow.ts`. Single-shot subagent delegation stays in `packages/coding-agent/src/task/`; use dynamic workflows when the orchestration structure itself belongs in deterministic TypeScript code (fan-out, multi-stage pipelines, nested progress phases, and schema-validated agent calls).

## When to use dynamic workflows vs `task`

| Need | Use |
| --- | --- |
| One self-contained subagent delegation | `task` tool directly |
| Bounded fan-out over many independent items preserving order | Dynamic workflow (`ctx.parallel`) |
| Multi-stage pipeline passing structured output between stages | Dynamic workflow (`ctx.pipeline`) |
| Structured progress phases consumed by UI surfaces | Dynamic workflow (`ctx.phase`) |
| Strict JSON Schema output validation with automatic 1-shot repair retry | Dynamic workflow (`ctx.agent({ schema })`) |

## Authoring a project workflow

Place reusable TypeScript workflows under `<workspace>/.musepi/workflows/*.ts`. Files prefixed with `_` and test/declaration files (`*.test.ts`, `*.spec.ts`, `*.d.ts`) are ignored by discovery.

Export a default `defineWorkflow(...)` definition with static `name`, `description`, optional JSON Schema `argsSchema`, and an async `run(ctx, args)` body:

```ts
import { defineWorkflow } from "@musepi/pi-coding-agent/workflow";

interface ReviewFinding {
	file: string;
	severity: "low" | "medium" | "high";
	summary: string;
}

const findingSchema = {
	type: "object",
	additionalProperties: false,
	required: ["file", "severity", "summary"],
	properties: {
		file: { type: "string" },
		severity: { type: "string", enum: ["low", "medium", "high"] },
		summary: { type: "string", minLength: 1 },
	},
} as const;

export default defineWorkflow<{ files: string[] }, { total: number; findings: ReviewFinding[] }>({
	name: "module-audit",
	description: "Fan out isolated audits across files and synthesize a ranked report.",
	argsSchema: {
		type: "object",
		additionalProperties: false,
		required: ["files"],
		properties: {
			files: { type: "array", items: { type: "string" }, minItems: 1 },
		},
	},
	async run(ctx, args) {
		const findings = await ctx.phase("audit-files", () =>
			ctx.parallel(
				args.files,
				async (file, _index, signal) => {
					return ctx.phase(`audit:${file}`, () =>
						ctx.agent<ReviewFinding>({
							name: `audit-${file}`,
							agent: "scout",
							prompt: `Audit ${file} for bugs and return JSON matching the schema.`,
							schema: findingSchema,
						}),
					);
				},
				{ concurrency: 4 },
			),
		);

		const ranked = await ctx.phase("rank-findings", () =>
			ctx.pipeline(
				[
					{
						name: "sort-by-severity",
						run: (items: ReviewFinding[]) => {
							const order = { high: 0, medium: 1, low: 2 };
							return [...items].sort((a, b) => order[a.severity] - order[b.severity]);
						},
					},
					{
						name: "summarize",
						run: (items: ReviewFinding[]) => ({ total: items.length, findings: items }),
					},
				],
				findings,
			),
		);

		ctx.emit("audit.complete", { total: ranked.total });
		return ranked;
	},
});
```

## Core primitives

`createWorkflowContext(options)` builds the execution context injected into `run(ctx, args)`:

- `ctx.phase(name, fn)` — executes a named phase, supports arbitrary nesting and concurrent sibling phases (tracked via `AsyncLocalStorage`), records `startedAt`/`endedAt`/`durationMs`/`status` (`running | done | failed | aborted`), and emits `workflow.phase.start` and `workflow.phase.end`.
- `ctx.parallel(items, fn, opts)` — bounded concurrent fan-out (default `concurrency: 4`) preserving input order and honoring `ctx.signal`.
  - `settle: "fail-fast"` (default): aborts in-flight siblings on the first failure and rejects with `WorkflowParallelItemError` carrying `itemIndex`, `item`, and `cause`.
  - `settle: "all-settled"`: waits for all items and returns `PromiseSettledResult<O>[]` in input order, attributing rejected items with `WorkflowParallelItemError`.
- `ctx.pipeline(...)` — deterministic sequential execution supporting two forms:
  - Item form: `ctx.pipeline(items, (item, index, prev, signal) => ...)` runs sequentially, passing each step's output as `prev` to the next item and returning `O[]`.
  - Stage form: `ctx.pipeline(stages, initial)` threads the output of each stage into the next. Named `{ name, run }` stages automatically execute inside a nested `ctx.phase(name, ...)`.
- `ctx.agent<T>(spec)` — delegates an isolated child agent call through the injectable `WorkflowAgentRunner` interface.
  - Supports optional `spec.isolation` (`{ requested?, merge?, apply? }`) forwarded to `runStructuredSubagent` for worktree-isolated edits and patch/branch merging.
  - When `spec.schema` is provided, the schema is compiled up front using MusePi's canonical `buildOutputValidator` (`@musepi/pi-ai/utils/schema`).
  - Agent outputs (`data` or raw/fenced JSON `text`) are strictly validated. On pure schema validation failure, `ctx.agent` performs up to `schemaRepairRetries` retries (default `1`) with field-level error feedback before throwing `WorkflowSchemaValidationError`. Process crashes, non-zero exit codes, or isolated apply failures are propagated directly rather than swallowed as schema retries.
- `ctx.emit(kind, payload)` / `ctx.log(level, message, data)` — emit custom and log `WorkflowEvent` entries tagged with `runId` and the active `phaseId`.
- `ctx.signal` / `ctx.state` — combined abort/timeout `AbortSignal` and mutable run-scoped state map.

## Discovery and execution

- `discoverWorkflows(cwd)` scans `<cwd>/.musepi/workflows/*.ts` using `@babel/parser` to statically extract `name`, `description`, and `argsSchema` without executing module top-level code or side effects. Syntax errors or invalid schemas are returned as non-fatal `warnings`.
- `loadWorkflow(filePath, allowedRootDir?)` / `findWorkflowByName(cwd, name)` dynamically import and validate the module only when it is about to run. When `allowedRootDir` is provided (always set by `findWorkflowByName`), `fs.realpath` verifies the target file stays confined inside `.musepi/workflows/` so symlinks cannot escape the workflow root.
- `runWorkflow(definition, options)` validates `args` against `definition.argsSchema`, executes `definition.run(ctx, args)` with `signal`/`timeoutMs` handling, cleans up timers in `finally`, and returns a structured `WorkflowRunResult` (`runId`, `workflowName`, `status`, `output`, `phases`, `events`, `durationMs`, `error`).
- `createSubagentWorkflowRunner(session)` wires `WorkflowAgentRunner` into `coding-agent`'s `runStructuredSubagent` executor (enforcing hard `turnBudget` ceilings, `keepAlive: false`, `shareEvalSession: false`, and `isolation` forwarding); tests inject a deterministic in-memory `WorkflowAgentRunner` stub without module mocking.

## Agent tool contract & slash command

`packages/coding-agent/src/tools/workflow.ts` exports two `AgentTool` classes registered in `BUILTIN_TOOLS` (`list_workflows`, `run_workflow`):

- `ListWorkflowsTool` (`list_workflows`, read-only): discovers project workflows statically with optional `query` filtering.
- `RunWorkflowTool` (`run_workflow`, `approval: "exec"`): validates arguments, previews the host-execution notice and truncated workflow source in approval dialogs (`formatApprovalDetails`), executes a workflow by name, streams live phase transitions via `onUpdate`, and returns sanitized TUI-safe summaries plus structured `details`. Gated by `task.maxRecursionDepth` and denied in Bot Lane (`BOT_DENIED_TOOL_NAMES`).
- `/run-workflow` (aliases `/wf`, `/workflowz`, plus the standalone `workflowz` magic keyword): lists `.musepi/workflows/*.ts` when called with no args or `list`, runs a matching project workflow via `run_workflow`, or routes ad-hoc multi-subagent tasks through `eval` orchestration.
- `WORKFLOW_TOOL_GUIDANCE`: static prompt guidance shared by both tools.
- `createWorkflowTools(session, options?)`: returns `[ListWorkflowsTool, RunWorkflowTool]` for standalone/test registration.

## Implementation

- `packages/coding-agent/src/workflow/types.ts`
- `packages/coding-agent/src/workflow/schema.ts`
- `packages/coding-agent/src/workflow/primitives.ts`
- `packages/coding-agent/src/workflow/discovery.ts`
- `packages/coding-agent/src/workflow/runner.ts`
- `packages/coding-agent/src/workflow/index.ts`
- `packages/coding-agent/src/workflow/workflow.test.ts`
- `packages/coding-agent/src/tools/workflow.ts`
