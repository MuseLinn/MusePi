---
title: check_work
status: living
summary: Check delegations you handed out with `delegate_bot` on demand. Finished work returns its result automatically to your conversation (including failures); you do not need to poll this tool to receive it.
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# check_work

> Check delegations you handed out with `delegate_bot` on demand. Finished work returns its result automatically to your conversation (including failures); you do not need to poll this tool to receive it.

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/check-work.md`

## Behavior

Check delegations you handed out with `delegate_bot` on demand. Finished work returns its result automatically to your conversation (including failures); you do not need to poll this tool to receive it.

- **`workId`** — one reference from `delegate_bot`. Returns its current status and, when `done`, the recorded reply; use it to check progress/state or to fetch the full result when a returned turn was truncated. Leave unset to list your delegations, newest first.

Statuses: `running` (still working; a `question` field shows a blocking question the receiver asked that `ask_delegator` already answered), `done` (with `reply`), `failed` (with `error`), `cancelled`. Only your own delegations are visible here — another bot's work is its own business.
