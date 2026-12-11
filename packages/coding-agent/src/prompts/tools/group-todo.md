Work on one group's shared to-do list: the checklist every member can see and tick.

- **`group`** (required) — the group id, or its display name when unambiguous (from `list_bots`).
- **`action`** — `add` (with `text`, at most 500 characters), `check` (with `todoId` and an explicit `done` boolean — not a toggle), `remove` (with `todoId`), `clear` (drops completed items only), or `list` (read the current list without changing it).
- **`todoId`** — the id of an item, as returned by an earlier call.

Only a member of the group (or the main bot) may use it — a refusal names the group's members instead. `list` answers with the whole list; mutations answer with the list after the change, so you always see the result you caused. Open items also ride into every member's turn context, so add an item when the room takes on work in conversation, and tick it yourself when you finish your part — do not leave the person to keep the list for you.
