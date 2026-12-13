---
title: terminal_close
status: living
summary: Close a visible terminal you control, ending its shell and processes. On a terminal the user controls, this only removes it from your list — the shell keeps run
scope:
  - packages/coding-agent/src/tools/terminal.ts
---

# terminal_close

> Close a visible terminal you control, ending its shell and processes. On a terminal the user controls, this only removes it from your list — the shell keeps run

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/terminal_close.md`

## Behavior

Close a visible terminal you control, ending its shell and processes. On a terminal the user controls, this only removes it from your list — the shell keeps running for the user and can no longer be handed back.
