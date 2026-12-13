---
title: update_group
status: living
summary: Change one group's setup: its name, shared bulletin, who answers, its members, or who administers it.
scope:
  - packages/coding-agent/src/tools/bot-team.ts
---

# update_group

> Change one group's setup: its name, shared bulletin, who answers, its members, or who administers it.

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/update-group.md`

## Behavior

Change one group's setup: its name, shared bulletin, who answers, its members, or who administers it.

- **`group`** (required) — the group id, or its display name when unambiguous (from `list_bots`, which also shows each group's admins).
- **`name`** — rename. **`bulletin`** — replace the shared notice every member reads before speaking; an empty string clears it.
- **`responder` + `responderBot`** — who answers when nobody is named: `member` (one bot, defaulting to the first member), `everyone`, `mentions`, or `auto` (a decider model, falling back to `responderBot`). `responderBot` must end up a member of the group.
- **`addMembers` / `removeMembers`** — bots by id or unambiguous display name. A room always keeps at least one member. Removing an admin removes their adminship with them.
- **`admins`** — replace the admin list wholesale (members only, at least one). Admins can change the group's setup; the main bot always can, admin or not.
- **`goal`** — set the room's shared objective (one sentence every member works toward; it rides into each member's context every turn and heads the island). Setting it replaces any current goal and marks it `active` — an active goal starts its autonomous run: the coordinator (first admin) advances it turn by turn, up to 20 turns, until it is marked done. **`goalStatus`** — `paused` shelves it (and pauses the run), `done` archives it, `active` resumes it (and restarts a paused run), without touching the objective.
- **`hold`** — `true` holds the room: nobody can post into it and the goal run stops; `false` resumes. Leave unset to keep the current state.

Only the main bot or one of the group's admins may change it — a refusal names the admins to ask instead. A direct (two-bot) room's membership and responder are fixed by what it is; only its name and bulletin change. Posting is unchanged: anyone who is a member can still `post_to_group`.
