Resume a delegation you handed out after it was abandoned or failed: the receiver is woken again with the original task.

- **`workId`** (required) — the delegation reference from `delegate_bot` / `check_work`.

Only the delegator (or the main bot) may resume, and only an `abandoned` or `failed` work — a running one is already going, a done or cancelled one stays closed. Resuming re-sends the original task and context; if the brief itself was the problem, say so to the receiver with `message_bot` first, or delegate fresh instead.
