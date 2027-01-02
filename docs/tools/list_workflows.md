---
title: list_workflows
status: living
summary: Discover reusable project Dynamic Workflows under .musepi/workflows/*.ts without executing module code.
scope:
  - packages/coding-agent/src/tools/workflow.ts
---

# list_workflows

> Discover reusable project Dynamic Workflows under `.musepi/workflows/*.ts` without executing module code.

## Source

- Tool implementation: `packages/coding-agent/src/tools/workflow.ts`

## Behavior

Scans `.musepi/workflows/*.ts` inside the active workspace and reports each workflow's declared `name`, file stem, description, path, and whether it defines an `argsSchema`. Module code is never executed during discovery.

- **`query`** (optional) — case-insensitive substring filter matching workflow `name`, file stem, or `description`.

Call `list_workflows` before `run_workflow` to inspect available names and argument contracts. Use Dynamic Workflows for deterministic TypeScript orchestration (`ctx.parallel`, `ctx.pipeline`, `ctx.phase`, `ctx.agent`, `ctx.gate`, `ctx.handoff`, `ctx.verify`); use `task` directly for a single self-contained delegation.
