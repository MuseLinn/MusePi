Give up a delegation handed to YOU (`delegate_bot`): your current turn on it stops, and the record is marked abandoned instead of done.

- **`workId`** (required) — the delegation reference (from the `[Delegate …]` line that woke you).

Use it when the work cannot be done as asked — wrong assumptions, missing access, a better owner exists — rather than quietly producing a weak attempt. The delegator reads the abandoned status in `check_work` and can re-assign it, fix the brief, or `resume_work` it back to you later. Finishing is still the default: abandon only when you are actually not going to do it.
