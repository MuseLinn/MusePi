---
title: message_bot
status: living
summary: Message a peer agent (bot lane).
scope:
  - packages/coding-agent/src/tools/message-bot.ts
---

# message_bot

> Message a peer agent (bot lane).

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/send-message.md` (shared peer-messaging prose)

## Behavior

Message a peer agent. Main agent is `Main`; subagents inherit task ID.

- **`to`** — recipient id, or `"all"` to broadcast. Get exact ids from `list_agents`; NEVER invent names.
- **`message`** — plain prose ONLY. No JSON status objects. Share paths via `local://`/`artifact://` URLs, not pasted blobs.
- **`await: true`** — wait for the recipient's reply when you cannot proceed without it (invalid with `to: "all"`).
- **`replyTo`** — set it to the id of the message you are answering.

Fire-and-forget by default: the call NEVER blocks. Delivery receipts (`delivered`/`failed`) are immediate; `failed` → the peer is gone, don't retry. Sending wakes `idle`/`parked` peers.

When answering: lead with the answer, NEVER quote.

# Rules

- Replies arrive on their own — peer messages inject at each step boundary, and a stranded one wakes a turn. You never have to poll for them.
- Use `check_inbox` only to inspect the mailbox deliberately (and `peek: true` to look without consuming).
- NEVER use shell tools, grep, or read other sessions' files to figure out what a peer is doing. Ask it, or `list_agents`.
- NEVER use messaging for something a tool can answer (e.g., grepping the codebase, running a build).
- To block until something happens rather than to send, use `job_output` (jobs, optionally also messages) or `process` with `op: "wait"` (a long-running process).
- Job rows are process-local and expire roughly five minutes after settlement. Afterward, use the agent ID with `send_message`, `agent://<id>`, or `history://<id>`.
- `completed` means successful yield/job exit, not artifact acceptance. Verify claimed changes.
