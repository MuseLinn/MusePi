---
title: list_bot_templates
status: living
summary: List the bot creation templates `create_bot` can start from: each template's id, name and one-line description. Built-ins are marked `builtin`; the person's own
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# list_bot_templates

> List the bot creation templates `create_bot` can start from: each template's id, name and one-line description. Built-ins are marked `builtin`; the person's own

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/list-bot-templates.md`

## Behavior

List the bot creation templates `create_bot` can start from: each template's id, name and one-line description. Built-ins are marked `builtin`; the person's own templates from their `bot-templates/` folder are listed the same way.

Call this before `create_bot` whenever the ask sounds like a role ("a researcher", "someone to review releases") rather than a bespoke brief — starting from the closest template and overriding the few fields that differ beats writing a persona from scratch. Pass the chosen id as `template` to `create_bot`.
