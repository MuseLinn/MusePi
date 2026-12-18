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
- **`when`** — optional busy lane for the receiver: `now` (default) starts the work in the receiver's current turn if it is busy (steer); `queue` makes it the receiver's own turn after the current one finishes. This changes only when the receiver starts; the result still returns automatically.

The result comes back automatically to this conversation as a new turn once the work settles — success or failure (including an unreachable receiver, an error, an empty reply or a timeout). If you are busy or waiting on a user card it is queued as a follow-up and handled after that turn; otherwise it wakes you. Do not poll, wait for it, or call `check_work` just to retrieve it — continue with other work or end your turn. When the result arrives, decide the next step from the latest user conversation and whether the work was cancelled or redirected. `cancel_work` stops a running delegation and no result is returned for a cancelled work.

`check_work` remains available on demand for checking progress/state or reading the recorded status and full result (for example when a long reply was truncated in the returned turn). When you need the answer before you can proceed, `message_bot` (mode `ask`) blocks and returns the reply directly. The receiver can ask you one blocking question mid-work with `ask_delegator`; your answer goes back and it continues.
