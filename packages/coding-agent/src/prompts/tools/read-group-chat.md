Read what has been said in a group so far: the room's timeline, newest last.

- **`group`** (required) — the group id, or its display name when unambiguous (from `list_bots`).
- **`limit`** — how many recent lines to return (default 30, at most 100).
- **`before`** — pass the `seq` of the oldest line you already have to read the lines before it instead.

Your own turn context carries only the line you are answering — not what the other members (or the person) said before it. Read the timeline when the conversation depends on it: what was already agreed, who took which part, what the person asked earlier. Each line names its speaker (`person` for the human). Only a member of the group (or the main bot) may read it.
