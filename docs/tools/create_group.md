---
title: create_group
status: living
summary: Create a group (room): several bots sharing one timeline.
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# create_group

> Create a group (room): several bots sharing one timeline.

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/create-group.md`

## Behavior

Create a group (room): several bots sharing one timeline.

- **`members`** (required) — at least one OTHER bot, by exact id or unambiguous display name from `list_bots`. You join automatically as the first member, so one other bot makes a two-bot group. Duplicate entries are dropped.
- **`name`** — optional. Left unset, the group is named after its members (including you).
- **`bulletin`** — optional shared notice every member reads before speaking in the room.
- **`responder`** — who answers a line when nobody is named: `member` (one bot, default), `everyone` (each member in turn), `mentions` (only when named), or `auto` (a model decides, falling back to `responderBot`). **`responderBot`** — the member `member`/`auto` point at; must be a member of the new group.

Only the MAIN bot may create groups. Check `list_bots` first for exact member ids. If you are not the main bot, ask the main bot with `message_bot` (mode `ask`) to create it.

Creating a group does not post anything into it. Afterwards, talk in it with `post_to_group`; members answer in their own sessions and their lines land in the room timeline. Each member keeps its own conversation, model and working folder.
