Answer a receiver's blocking question on a delegation YOU handed out (`delegate_bot`), so its work can continue.

- **`workId`** (required) — the delegation reference from the receiver's question (its message names it, e.g. `re w3-aa`).
- **`answer`** (required) — the information or decision that unblocks the receiver, in your own words.

The receiver asked with `ask_delegator` and is waiting on this work. Answering through this tool records the answer cleanly on the delegation (`check_work` shows it) — prefer it over only replying in chat, where the answer is just your latest text. Only the delegator may answer, and only while the work is running and a question is pending; a refusal says which of those failed.
