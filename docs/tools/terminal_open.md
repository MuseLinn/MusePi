---
title: terminal_open
status: living
summary: Open a persistent terminal that appears as a tab in the user's dock. The user can watch it and type into it; once the user types, you can only read it until the
scope:
  - packages/coding-agent/src/tools/terminal.ts
---

# terminal_open

> Open a persistent terminal that appears as a tab in the user's dock. The user can watch it and type into it; once the user types, you can only read it until the

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/terminal_open.md`

## Behavior

Open a persistent terminal that appears as a tab in the user's dock. The user can watch it and type into it; once the user types, you can only read it until they hand it back (`terminal_list` shows `control=user`, and `control=agent` once it is yours again). After a hand-back, read the terminal before you send — the user may have left a program running or text on the input line. `terminal_close` on a user-controlled terminal only removes it from your list; its shell keeps running for the user and can no longer be handed back.

Use visible terminals for long-running processes the user should see (dev servers, watchers); keep using `bash` for short commands whose output you need now. Commands in these terminals run under the session sandbox policy and cannot request more access; when one is denied permission, run it with `bash` instead. Never type passwords or one-time codes; ask the user to enter them in the terminal.
