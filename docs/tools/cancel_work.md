---
title: cancel_work
status: living
summary: Cancel a delegation you handed out with `delegate_bot`, by its work reference.
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# cancel_work

> Cancel a delegation you handed out with `delegate_bot`, by its work reference.

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/cancel-work.md`

## Behavior

Cancel a delegation you handed out with `delegate_bot`, by its work reference.

Only a `running` work can be cancelled: its receiver's current turn is aborted and the work is marked `cancelled` (a reply that lands anyway after the abort is discarded). A cancelled work sends no automatic result back to you. Cancelling a finished work is harmless — it answers with the status it already had. Only the delegating bot can cancel its own work.
