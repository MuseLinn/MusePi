---
title: manage_bot_profile
status: living
summary: Read or update this bot's own display name, avatar, colour and model.
scope:
  - packages/coding-agent/src/tools/manage-bot-profile.ts
---

# manage_bot_profile

> Read or update this bot's own display name, avatar, colour and model.

## Source

- Entry: `packages/coding-agent/src/tools/manage-bot-profile.ts`

## Behavior

Read or update this bot's display name, avatar, colour and model. `get` returns the current values (including model) plus the families, Aora styles and colours you may legally set. `update` writes only the fields you send — you may change your own model (provider/id, optional `:level` thinking suffix; empty clears to the inherited default), but not your preset, workspace or flags, and never another bot. The avatar also accepts a photo as a data URL or an image file path inside your workspace. Optional identity, soul and user fields replace the matching persona note. Allowed in this bot's own session without a confirmation prompt; invalid values are rejected.
