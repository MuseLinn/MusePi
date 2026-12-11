Stop another bot right now: end its running turn, cancel the delegations it is working on, and leave it a silent note saying why. It is not woken to reply.

- **`bot`** (required) — the bot to stop, by id or unambiguous display name (from `list_bots`).
- **`reason`** — why it was stopped; the bot reads it silently in its own context next time it runs.

Main bot only, and you cannot stop yourself. If the bot is not running anything, the call refuses instead of pretending — use `delegate_bot` to give it work. Prefer `cancel_work` when only one delegation of theirs should stop; `stop_bot` is for a bot that must not go on at all right now.
