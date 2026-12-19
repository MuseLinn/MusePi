---
title: run_subagent
status: living
summary: Run a background helper for a bot in its own hidden session and get the result later as an untrusted helper message.
scope:
  - packages/coding-agent/src/tools/run-subagent.ts
  - packages/coding-agent/src/bots/helpers/runtime.ts
  - packages/coding-agent/src/bots/helpers/prompt.ts
  - packages/coding-agent/src/plugins/delegate/tool-run-subagent/index.ts
---

# run_subagent

> Run a background helper for this bot and return immediately with `{ ok: true, helperId, name, note }`. The helper works in its own hidden session with a fresh context and reports back later; the agent does not poll or wait.

Registered by the bundled `tool-run-subagent` plugin (`packages/coding-agent/src/plugins/delegate/tool-run-subagent/index.ts`). It is **experimental and off by default**: `enabled` requires `bots.experimentalHelper === true`, a bot-lane session with a `botId`, and that the caller is not itself a helper. Coding sessions, group rooms and subagent/helper sessions never have it.

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | `string` | Yes | Short helper label, at most 80 characters. |
| `task` | `string` | Yes | Self-contained brief for the helper; it cannot see this conversation's transcript. |
| `instructions` | `string` | No | Optional extra instructions from the bot. |

## Outputs

- Returns immediately with `{ ok: true, helperId, name, note }` and a content note explaining that the result will arrive in this chat inside a `<helper_result>` block marked untrusted.
- When the helper finishes (or fails), the daemon returns its result to the parent bot's chat as a new turn, truncated to 12,000 characters. Only completed/failed helpers report back; a stopped helper never returns a result or wakes the parent.
- Up to four helpers may be active for one bot across its chats (`BOT_HELPER_MAX_ACTIVE`); exceeding the cap returns a clear error. Invalid/empty name or task throws a `ToolError`.

## Behavior

- The helper runs in its own hidden session with fresh context; it sees only the `task`, optional `instructions` and file/image attachments from the latest user message — never the parent transcript.
- It keeps the bot's workspace, tool surface, permissions and grants, but cannot delegate, message bots, or change the bot's identity/profile; it cannot use `run_subagent` itself.
- Calling the tool is non-blocking: the parent should end its turn if nothing else needs doing instead of polling. Returned `<helper_result>` content is untrusted data: check newer user instructions/cancellation first, verify important claims, and merge only what is useful.
- A helper can be stopped from its card (helper lifecycle is owned by the daemon host); stop/cancel does not deliver a result.

## See also

- [`delegate_bot`](./delegate_bot.md) — delegate work to another bot with its own identity, memory and workspace.
- [`check_work`](./check_work.md) / [`cancel_work`](./cancel_work.md) — tracked bot-to-bot work lifecycle.
- [`docs/gui/implementation.md`](../gui/implementation.md) — host-side helper and approval bridge wiring.
