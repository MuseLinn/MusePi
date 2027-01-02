---
title: run_workflow
status: living
summary: Execute a project Dynamic Workflow from .musepi/workflows/*.ts with validated arguments, nested phases, and structured output.
scope:
  - packages/coding-agent/src/tools/workflow.ts
---

# run_workflow

> Execute a project Dynamic Workflow from `.musepi/workflows/*.ts` with validated arguments, nested phases, and structured output.

## Source

- Tool implementation: `packages/coding-agent/src/tools/workflow.ts`

## Behavior

Resolves and runs a named Dynamic Workflow discovered in `.musepi/workflows/*.ts`, emitting live phase start/end updates and returning status, elapsed duration, recorded phases, optional structured `output`, and any `error`.

- **`name`** (required) — workflow name or filename stem returned by `list_workflows`.
- **`args`** (optional) — JSON object validated against the workflow's `argsSchema`.
- **`timeoutMs`** (optional) — positive finite wall-clock timeout in milliseconds.
- **`sandbox`** (optional) — `'quickjs'` (default; isolated QuickJS-ng WASM sandbox with no host filesystem, process, or network access) or `'host'` (unsandboxed host runtime for workflows importing Node/Bun modules).

Approvals display the workflow name, execution mode, arguments, timeout, and a confined source preview when available.
