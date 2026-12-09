Message a peer agent, or read your mailbox and roster. Main agent is `Main`; subagents inherit task ID.

- **`list: true`** — discover peers and what each is doing now. Address peers by exact roster ID; NEVER invent names.
- **`inbox: true`** — drain queued messages without blocking. `peek: true` reads them without consuming.
- **`to`** — send. Fire-and-forget, NEVER blocks. Delivery receipts (`delivered`/`failed`) are immediate; `failed` → the peer is gone, don't retry.
  Sending wakes `idle`/`parked` peers. When answering: lead with the answer, NEVER quote, and set `replyTo`.
- **`await: true`** — wait for the recipient's reply when you cannot proceed without it (invalid with `to: "all"`).

`list`, `inbox` and `to` are mutually exclusive — pick one per call.

# Format

Plain prose ONLY. No JSON status objects. Share paths via `local://`/`artifact://` URLs, not pasted blobs.

# Rules

- NEVER use shell tools, grep, or read other sessions' files to figure out what a peer is doing. Message them directly.
- NEVER use messaging for something a tool can answer (e.g., grepping the codebase, running a build).
- To block until something happens rather than to send, use `job_output` (jobs, optionally also messages) or `process` with `op: "wait"` (a long-running process).
- Job rows are process-local and expire roughly five minutes after settlement. Afterward, use the agent ID with `send_message`, `agent://<id>`, or `history://<id>`.
- `completed` means successful yield/job exit, not artifact acceptance. Verify claimed changes.
