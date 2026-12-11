Archive another bot, or restore an archived one. Archiving retires the role: the bot leaves the lane's plain list, but its identity, conversations, workspace and memory all stay — it is not deleted. Restoring brings it back exactly as it was.

- **`bot`** (required) — the bot, by id or unambiguous display name (from `list_bots`).
- **`archived`** — `true` (default) archives, `false` restores.

Only the MAIN bot may archive or restore bots, and the main bot itself can never be archived. Prefer archiving over `delete_bot` whenever the bot might be wanted again.
