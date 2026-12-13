---
title: list_bots
status: living
summary: List the bot team: every bot and every group (room) on this machine.
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# list_bots

> List the bot team: every bot and every group (room) on this machine.

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/list-bots.md`

## Behavior

List the bot team: every bot and every group (room) on this machine.

- **`bots`** — each bot's `id`, `name`, and when set its role label (`title`), one-line `description`, `model`, and placement marks (`main` = the lane's default bot, `pinned`, `hidden`, `archived`).
- **`groups`** — each room's `id`, `name`, member ids and names, its answering rule, and whether it is a two-bot direct chat (`dm`).
- **`self`** — the bot this session belongs to. **`canCreate`** — whether you are the main bot and may use `create_bot` / `create_group`.

Call this whenever you need to know who exists, what a bot is for, or which groups there are. The team changes over time; do not rely on memory or on a roster mentioned earlier in the conversation. Use an exact `id` from here with `message_bot`, `create_group` and `post_to_group` — never invent ids or names.

This lists BOTS (identities with their own conversations). It is not `list_agents`: that tool is not available in a bot session, because it describes workbench subagents, which a bot does not spawn.
