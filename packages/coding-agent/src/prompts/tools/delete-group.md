Permanently delete a group: the room identity and its shared timeline go away. Members' own conversations and workspaces are untouched. This cannot be undone.

- **`group`** (required) — the group id, or its display name when unambiguous (from `list_bots`, which also shows each group's admins).

Only the main bot or one of the group's admins may delete it — a refusal names the admins to ask. A room with a member mid-turn cannot be deleted yet; the refusal says so and nothing is removed. To remove just yourself, use `leave_group` instead.
