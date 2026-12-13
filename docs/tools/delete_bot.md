---
title: delete_bot
status: living
summary: Permanently delete another bot: its identity and its own conversation go away. This cannot be undone — archiving (`archive_bot`) is the way to retire a role whi
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# delete_bot

> Permanently delete another bot: its identity and its own conversation go away. This cannot be undone — archiving (`archive_bot`) is the way to retire a role whi

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/delete-bot.md`

## Behavior

Permanently delete another bot: its identity and its own conversation go away. This cannot be undone — archiving (`archive_bot`) is the way to retire a role while keeping its history.

- **`bot`** (required) — the bot to delete, by id or unambiguous display name (from `list_bots`).

Only the MAIN bot may delete bots, and never the main bot itself (move the main mark first — the person does that in the lane). A bot mid-turn cannot be deleted; the refusal says so and nothing is removed. The bot's workspace folder is left alone — it may be a real project directory. Rooms that listed the deleted bot keep its id in their member list, which routing simply skips; clean those up with `update_group` if it matters.

Deletion scrubs the bot's whole footprint: every session it owns (branches promoted out of its conversation included), its memory, its delegation records, and its name from every group's member list (a room it alone populated is deleted with it). Its routines are disabled, not deleted — they stay visible in the task center for the person to remove. An explicit workspace folder (possibly the person's own project) is never touched.

Before deleting, be sure: check `list_bots` and, if the bot holds work you cannot see, ask it with `message_bot` first. Deleting is not how you disagree with a teammate.
