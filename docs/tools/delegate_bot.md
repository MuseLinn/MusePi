---
title: delegate_bot
status: living
summary: Delegate a tracked piece of work to another bot. Returns immediately with a work reference (`w3-1a2b`); the receiver is woken with the task and your reference i
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# delegate_bot

> Delegate a tracked piece of work to another bot. Returns immediately with a work reference (`w3-1a2b`); the receiver is woken with the task and your reference i

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/delegate-bot.md`

## Behavior

Delegate a tracked piece of work to another bot. Returns immediately with a work reference (`w3-1a2b`); the receiver is woken with the task and your reference in its prompt.

- **`to`** — the bot, by id or unambiguous display name from `list_bots`.
- **`task`** — what to do, self-contained: the receiver does not see this conversation.
- **`context`** — optional one-line label (a task name, a decision id) kept with the work.

Use this when the work will take a while or you can continue without its answer: check it later with `check_work`, stop it with `cancel_work`. When you need the answer before you can proceed, `message_bot` (mode `ask`) blocks and returns the reply directly. The receiver can ask you one blocking question mid-work with `ask_delegator`; your answer goes back and it continues. The work's final reply is recorded on the reference — `check_work` returns it once the status is `done`.
