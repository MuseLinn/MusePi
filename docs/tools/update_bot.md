---
title: update_bot
status: living
summary: Update another bot's identity (main bot only), or read it in full.
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# update_bot

> Update another bot's identity (main bot only), or read it in full.

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/update-bot.md`

## Behavior

Update another bot's identity (main bot only), or read it in full.

- **`bot`** — the target, by exact id or unambiguous display name from `list_bots`.
- **`action: "get"`** reads the target's full stored identity (workspace, preset, avatar, flags) plus its persona notes (`identity`/`soul`/`user` text) and writes nothing. `list_bots` never carries persona text; use `get` before replacing a note you have not seen. To read or change your OWN profile, use `manage_bot_profile` in your own session instead.
- Fields left unset keep their current values; sending an empty string clears `title`, `description`, `model`, `preset` and `workspace`. `name` must be 1–40 characters; `avatar`/`color` follow the same catalogues as `manage_bot_profile`; `workspace` must be an absolute path of an existing folder (leave unset for the bot's own folder).
- **`identity` / `soul` / `user`** replace that persona note.

Placement marks (main/pinned/hidden) are not fields here — the lane owns those. Only the main bot may update another bot; if you are not the main bot, ask it with `message_bot` (mode `ask`) stating exactly what to change. To discover valid model references first, use `list_bot_models`.
