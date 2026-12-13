---
title: leave_group
status: living
summary: Leave a group you belong to: you are removed from its member list, and the group goes on without you. No adminship is needed — leaving is every member's own rig
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# leave_group

> Leave a group you belong to: you are removed from its member list, and the group goes on without you. No adminship is needed — leaving is every member's own rig

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/leave-group.md`

## Behavior

Leave a group you belong to: you are removed from its member list, and the group goes on without you. No adminship is needed — leaving is every member's own right.

- **`group`** (required) — the group id, or its display name when unambiguous (from `list_bots`).

The last remaining member cannot leave (delete the group instead, as main bot or admin). A direct two-bot room cannot be left either — it is the pair itself; an admin or the main bot deletes it with `delete_group`. After leaving, `post_to_group` to that room will refuse you as a non-member.
