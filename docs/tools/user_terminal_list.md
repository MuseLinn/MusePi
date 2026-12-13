---
title: user_terminal_list
status: living
summary: List the terminals the user controls in this session (their own dock terminals, plus agent terminals they have taken over), with starting directory and whether 
scope:
  - packages/coding-agent/src/tools/terminal.ts
---

# user_terminal_list

> List the terminals the user controls in this session (their own dock terminals, plus agent terminals they have taken over), with starting directory and whether 

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/user_terminal_list.md`

## Behavior

List the terminals the user controls in this session (their own dock terminals, plus agent terminals they have taken over), with starting directory and whether a command is running. Read-only; never writes. Subagents cannot use it.
