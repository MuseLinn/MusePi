---
title: terminal_read
status: living
summary: Read a visible terminal's rendered screen (scrollback plus visible lines), without sending input. Works even while the user controls the terminal. Use `lines` t
scope:
  - packages/coding-agent/src/tools/terminal.ts
---

# terminal_read

> Read a visible terminal's rendered screen (scrollback plus visible lines), without sending input. Works even while the user controls the terminal. Use `lines` t

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/terminal_read.md`

## Behavior

Read a visible terminal's rendered screen (scrollback plus visible lines), without sending input. Works even while the user controls the terminal. Use `lines` to limit the tail returned.
