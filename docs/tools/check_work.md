---
title: check_work
status: living
summary: Check delegations you handed out with `delegate_bot`.
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# check_work

> Check delegations you handed out with `delegate_bot`.

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/check-work.md`

## Behavior

Check delegations you handed out with `delegate_bot`.

- **`workId`** — one reference (from `delegate_bot`'s result to get its status and, when `done`, the reply it recorded. Leave unset to list your delegations, newest first.

Statuses: `running` (still working; a `question` field shows a blocking question the receiver asked that `ask_delegator` already answered), `done` (with `reply`), `failed` (with `error`), `cancelled`. Only your own delegations are visible here — another bot's work is its own business.
