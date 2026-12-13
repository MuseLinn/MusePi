---
title: terminal_send
status: living
summary: Type text into a visible terminal and wait for its output to settle. Returns the output produced since the send plus a status: `idle` (shell back at prompt), `s
scope:
  - packages/coding-agent/src/tools/terminal.ts
---

# terminal_send

> Type text into a visible terminal and wait for its output to settle. Returns the output produced since the send plus a status: `idle` (shell back at prompt), `s

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/terminal_send.md`

## Behavior

Type text into a visible terminal and wait for its output to settle. Returns the output produced since the send plus a status: `idle` (shell back at prompt), `stdin_read` (a program is waiting for input), `timeout` (still running when the wait expired), or `session_exit`. Fails while the user controls the terminal — read it with `terminal_read` instead. Cancelling interrupts the command this send started.
