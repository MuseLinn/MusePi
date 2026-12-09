# process

> Supervise project-scoped long-running processes shared by every musepi instance in the
> same directory.

A long-running service, watcher, debugger, REPL, or process needing later input MUST use
`op: "start"`, not `bash`.

Named `process` rather than dsh's `terminal_*` on purpose. dsh's terminals are
owner-isolated, one-shot PTYs with no restart policy, no `persist`, and no readiness gate.
MusePi's launch broker is project-scoped and shared: every musepi instance in the directory
sees and drives the same daemons, with `restart`, `persist`/`detached`, and
`ready.log`/`ready.port`. Renaming that to `terminal_*` would attach dsh's word to
different semantics.

## Source
- Entry: `packages/coding-agent/src/tools/coordination/index.ts` (schema, `ProcessTool`, renderer dispatch)
- Launch half: `packages/coding-agent/src/tools/coordination/launch.ts`
- Shared wait: `packages/coding-agent/src/tools/coordination/wait.ts`
- Shared types: `packages/coding-agent/src/tools/coordination/types.ts`
- Model-facing prompt: `packages/coding-agent/src/prompts/tools/process.md`
- Renderer: `processToolRenderer` in `packages/coding-agent/src/tools/coordination/index.ts`
- Key collaborators:
  - `packages/coding-agent/src/launch/client.ts` / `broker.ts` / `presence.ts` / `protocol.ts` — process-supervision broker.
  - `packages/coding-agent/src/config/settings-schema.ts` — `launch.enabled`.

## Inputs

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `op` | `"start" \| "ps" \| "logs" \| "stop" \| "restart" \| "describe" \| "send" \| "wait"` | Yes | Operation. |
| `name` | `string` | Yes for every op | Stable project-scoped name (1-48 chars). |
| `application`, `args`, `env`, `cwd`, `pty`, `ready`, `restart`, `persist`, `detached` | — | `start` | Launch spec. |
| `lines`, `head`, `grep`, `follow`, `cursor` | — | `logs` | Log window controls. |
| `for`, `pattern` | — | `wait` | Process lifecycle condition / output regex. |
| `text`, `enter`, `keys`, `signal` | — | `send` | Process stdin / terminal keys / signal. |
| `timeout` | `number` | No | `logs`/`stop`/`wait`: seconds; default 30 (stop: 5). |

## Behavior
- **`start`** launches `application` + `args` directly — no shell quoting needed. `cwd` defaults to the session directory, `args: []`, `env: {}`, `pty: true`, `restart: "no"`, `persist: false`, `detached: false`.
  - Readiness: `ready.log` is a JavaScript `RegExp` compiled with the `u` flag (PCRE inline modifiers such as `(?i)` are rejected); `ready.port` probes TCP at `ready.host` (default `127.0.0.1`); both supplied means both must pass; `ready.timeout` in seconds. Process creation alone is not readiness.
  - Names are unique within one project directory. A live name must be stopped or restarted; starting a completed name creates a new launch and rotates its prior output log.
  - `detached: true` implies `persist`, forces `pty: false`, and disables stdin.
- **`ps`**, **`logs`**, **`send`**, **`stop`**, **`restart`**, **`describe`** address the stable `name`.
- **`logs`** returns a byte cursor; `follow: true` waits until output advances past it, the process exits, or the timeout elapses. The broker keeps a 25 MiB current log plus one rotated log.
- **`stop`** performs graceful process-tree termination before hard-kill. NEVER kill an unverified PID through `bash`.

## Waiting on a process
`op: "wait"` with a `name` blocks until readiness, exit, `pattern`, or `timeout`.

There is deliberately **no** bare `wait` here: an unnamed wait for a peer message is a
different job, and `job_output` owns waiting on background jobs. A second, quietly
different way to wait was exactly the confusion the `hub` split removed.

## Outputs
`details: LaunchToolDetails` — `{ op, daemon?, daemons?, cursor?, timedOut?, state?, terminalRows?, matched?, spec? }`.

## Availability
Requires `launch.enabled`; otherwise it returns `Process supervision is disabled (launch.enabled=false).`

## Approval
Per-call: `start`, `stop`, `restart`, and `send` are `exec`; `ps`, `logs`, `describe`, and
`wait` are `read`.

## Cross-instance lifecycle
The first process op starts a detached broker over a private socket under
`~/.musepi/run/daemons/<project-hash>/`; every musepi instance in the project shares names,
logs, and state. After the last musepi process exits, the broker stops non-persistent
processes and exits. `persist: true` opts out of last-client teardown; restart policies
(`no`/`on-failure`/`always`) use bounded exponential backoff up to 30 s.

## Limits & Caps
- Launch names 1-48 chars; `ready.port` 1..65535; `logs`/`wait`/`stop` timeouts capped at one hour.
- Keys: `ENTER`, `TAB`, `ESCAPE`, `CTRL_C`, `CTRL_D`, arrows. Signals: `SIGINT`, `SIGTERM`, `SIGHUP`, `SIGQUIT`, `SIGKILL`. Input is one shared stream across all project clients.

## Errors
Launch validation (missing `name`/`application`, bad `ready.port`, unsupported key) throws
`ToolError`. A `wait` timeout is a normal result, never an error.

## Notes
TUI rendering is unchanged from the former `launch` tool (launch frames render
byte-identically); the renderer only dispatches to them.