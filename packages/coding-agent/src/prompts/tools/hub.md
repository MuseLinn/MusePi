Agent coordination: peer messaging and supervised long-running processes. Main agent is `Main`; subagents inherit task ID.
Use `op: "list"` to discover peers. Address peers by exact roster ID — NEVER invent names.

# Messaging

Background jobs auto-deliver when they finish. You NEVER need to poll; if `job_list`/`job_output` observes a settled job first, that snapshot is the delivery and suppresses duplicate `async-result`.

- **`send`** (with `to`): fire-and-forget, NEVER blocks. Delivery receipts (`delivered`/`failed`) immediate; `failed` → peer gone, don't retry.
  Sending wakes `idle`/`parked` peers. Answering: lead with answer, NEVER quote, set `replyTo`.
- **Format**: plain prose ONLY. No JSON status objects. Share paths via `local://`/`artifact://` URLs, not pasted blobs.
- **`wait`** (with `from`, or bare while peers are running): use ONLY when completely blocked on a peer with no other work. Returns on the FIRST of: an incoming message, the wait window elapsing, or a steering interrupt; re-issue to keep waiting.
  - Prefer `send` with `await: true` for a round-trip; `wait` is for when you already sent and are waiting on whoever answers.
  - To wait on a job (or on a job OR a message, whichever comes first), use `job_output` — not `hub wait`.
- **`inbox`**: drain queued messages without blocking.
- Job rows are process-local and expire roughly five minutes after settlement. Afterward, use the agent ID with `send`, `agent://<id>`, or `history://<id>`.
- `completed` means successful yield/job exit, not artifact acceptance. Verify claimed changes.
- NEVER use shell tools, grep, or read other sessions' files to figure out what a peer is doing. Message them directly.
- NEVER use hub messaging for something a tool can answer (e.g., grepping codebase, running a build).

# Background Jobs

Job control lives in its own tools, not in `hub`:
- **`job_list`**: status snapshot of every job without waiting. A settled row consumes auto-delivery. Also names running subagents with no job entry — coordinate with those via `send`.
- **`job_kill`**: kill background jobs by `ids` when they have hung, stalled, or are no longer needed. Returns immediately.
- **`job_output`**: wait for job output. Returns on the FIRST settled job or the window elapsing, not when all jobs finish; re-issue to keep waiting. Add `awaitMessages: true` to also settle on an incoming peer message — whichever arrives first.

# Processes

Project-scoped long-running processes shared by every musepi instance in the same directory. A long-running service, watcher, debugger, REPL, or process needing later input MUST use `op:"start"`, not `bash`.

- **`start`** launches `application` + `args` directly. `cwd` defaults to the session directory; `pty` defaults true.
  - `ready.log` is a JavaScript `RegExp` compiled with the `u` flag; PCRE inline modifiers such as `(?i)` are REJECTED — use `[Rr]eady` instead. `ready.port` is a TCP port. Both supplied? BOTH MUST pass. `ready.timeout` is seconds. Readiness MUST be observed; process creation alone is not readiness.
  - Names are unique per project directory. A completed name MAY be started again; a live name MUST be stopped or restarted.
  - `restart` policy defaults `no`; `on-failure` and `always` use bounded backoff.
  - `persist: true` opts out of last-musepi teardown; `detached: true` survives broker shutdown and all musepi exits (implies persist, disables PTY input). Omit both unless their survival guarantees are required.
- **`ps`**, **`logs`**, **`wait`** (with `name`), **`send`** (with `name`), **`stop`**, **`restart`**, and **`describe`** address the stable `name`.
- **`logs`** defaults to the last 100 lines. `head: true` reads the beginning. `grep` is a JavaScript `RegExp` compiled with the `u` flag (no inline modifiers such as `(?i)`). `follow: true` waits for output after `cursor`; reuse the returned cursor on the next call.
- **`wait`** with `name` blocks until readiness/exit/`pattern` or `timeout` (seconds). `pattern` is a JavaScript `RegExp` compiled with the `u` flag (no inline modifiers such as `(?i)`).
- **`send`** with `name`: `text` writes stdin (`enter` defaults true); `keys` supports ENTER, TAB, ESCAPE, CTRL_C, CTRL_D, UP, DOWN, LEFT, RIGHT; `signal` supports SIGINT, SIGTERM, SIGHUP, SIGQUIT, SIGKILL. PTY input is serialized; writes share one input stream.
- **`stop`** performs graceful process-tree termination before hard-kill; NEVER kill an unverified PID through bash. **`restart`** reuses the retained launch spec.
