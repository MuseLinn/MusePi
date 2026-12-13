---
title: job_output
status: living
summary: Read a background job's settled output, or block until it settles.
scope:
  - packages/coding-agent/src/tools/coordination/job-output.ts
---

# job_output

> Read a background job's settled output, or block until it settles.

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/process.md` (shared process/job prose)

## Behavior

Supervise project-scoped long-running processes shared by every musepi instance in the same directory. Main agent is `Main`; subagents inherit task ID.

A long-running service, watcher, debugger, REPL, or process needing later input MUST use `op:"start"`, not `bash`.

Peer messaging is the separate `send_message` tool; background jobs are `job_list`/`job_kill`/`job_output`.

# Processes

- **`start`** launches `application` + `args` directly. `cwd` defaults to the session directory; `pty` defaults true.
  - `ready.log` is a JavaScript `RegExp` compiled with the `u` flag; PCRE inline modifiers such as `(?i)` are REJECTED — use `[Rr]eady` instead. `ready.port` is a TCP port. Both supplied? BOTH MUST pass. `ready.timeout` is seconds. Readiness MUST be observed; process creation alone is not readiness.
  - Names are unique per project directory. A completed name MAY be started again; a live name MUST be stopped or restarted.
  - `restart` policy defaults `no`; `on-failure` and `always` use bounded backoff.
  - `persist: true` opts out of last-musepi teardown; `detached: true` survives broker shutdown and all musepi exits (implies persist, disables PTY input). Omit both unless their survival guarantees are required.
- **`ps`**, **`logs`**, **`wait`** (with `name`), **`send`** (with `name`), **`stop`**, **`restart`**, and **`describe`** address the stable `name`.
- **`logs`** defaults to the last 100 lines. `head: true` reads the beginning. `grep` is a JavaScript `RegExp` compiled with the `u` flag (no inline modifiers such as `(?i)`). `follow: true` waits for output after `cursor`; reuse the returned cursor on the next call.
- **`wait`** with `name` blocks until readiness/exit/`pattern` or `timeout` (seconds). `pattern` is a JavaScript `RegExp` compiled with the `u` flag (no inline modifiers such as `(?i)`).
- **`send`** with `name` writes a process's stdin; `name` is required. `text` writes it (`enter` defaults true); `keys` supports ENTER, TAB, ESCAPE, CTRL_C, CTRL_D, UP, DOWN, LEFT, RIGHT; `signal` supports SIGINT, SIGTERM, SIGHUP, SIGQUIT, SIGKILL. PTY input is serialized; writes share one input stream.
- **`stop`** performs graceful process-tree termination before hard-kill; NEVER kill an unverified PID through bash. **`restart`** reuses the retained launch spec.

# Waiting without a name

`op: "wait"` with no `name` is a peer-only wait: it blocks until an incoming agent message arrives, the window elapses, or a steering interrupt. Use it only when completely blocked; to wait on jobs use `job_output`.
