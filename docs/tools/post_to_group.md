---
title: post_to_group
status: living
summary: Post a message into a group (room) you belong to, and collect who answered.
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# post_to_group

> Post a message into a group (room) you belong to, and collect who answered.

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/post-to-group.md`

## Behavior

Post a message into a group (room) you belong to, and collect who answered.

- **`group`** — the room's exact id or unambiguous name from `list_bots`. You must be a member; a bot cannot post into a room it is not in.
- **`message`** — what to say, self-contained: members read it in the room without seeing this conversation.

Your line lands in the room timeline under YOUR name (never disguised as the person's), then the room's routing — an `@name` in the text, or the room's answering rule — decides who replies. You never answer your own post. Replies are returned in `spoke` (who said what), with `failed` listing members whose turn broke and `skipped` when nobody was routed to answer.

Use this to actually run a group conversation: post a question or task, read the answers here, and only then report to the person. For a private exchange with one bot, use `message_bot` instead — a group post is visible to every member.
