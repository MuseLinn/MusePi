---
title: bot_history
status: living
summary: Read back this bot's earlier conversation parts — what was said and done before the current part began.
scope:
  - packages/coding-agent/src/tools/bot-history.ts
---

# bot_history

> Read back this bot's earlier conversation parts — what was said and done before the current part began.

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/bot-history.md`

## Behavior

Read back this bot's earlier conversation parts — what was said and done before the current part began.

Your conversation with the user continues across parts: when the context fills up (or the user runs /new-part), the daemon archives the finished part whole and opens a fresh one, seeded with a short handoff. The archived parts are NOT in your current context — this tool is how you get them back.

Modes:
- `query`: keyword-search every part (archived and current) and return the newest matching messages. Use it when the user refers to something from before that you cannot see, or when you need a fact, decision, or wording from earlier work.
- Browse (no query): list recent messages of one part (`part` is 1-based, oldest part first; omit it for the current part). `tail: false` reads from that part's beginning instead.

Hits are labeled with their part number and timestamp so you can cite and sequence them. Content is truncated; narrow the query instead of raising limits when results flood. Memory (`learn`) is still the place for durable facts — this tool reads the raw conversation record.
