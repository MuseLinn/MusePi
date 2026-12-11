Work on one group's task board: the named tasks assigned to members, with progress.

- **`group`** (required) — the group id, or its display name when unambiguous (from `list_bots`).
- **`action`** — `add` (with `title`, optional `bot` = assignee by id or name), `update` (with `taskId`; set `status` open/doing/done, `progress` = your latest progress note, and/or `bot` to reassign), `remove` (with `taskId`), or `list`.
- **`taskId`** — the task id, as returned by an earlier call.

Anyone in the group may add a task and list the board. You may update a task assigned to you (status and progress); reassigning it, or updating/removing someone else's, needs the main bot or a room admin. The open board rides into every member's turn context, so write progress a teammate can act on, and mark `done` yourself when your part actually finishes — the board is how the room (and the person) sees who is carrying what.
