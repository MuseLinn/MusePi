# Codex Subagent

Runs Codex through the existing `task` tool using the official `codex app-server --stdio` protocol.

## Key Capabilities

- **Subagent Provider** (`codex` by default): registers via `ctx.subagents.register` for one-shot coding tasks over `codex app-server --stdio`.
- **Executable Probe**: registers an RPC probe for checking local `codex` CLI availability.

## Configuration

- `providerName`: registered subagent name (defaults to `codex`).
- `executable`: optional path override for the `codex` binary.
- `model`: optional model identifier passed to the app server.
- `permissionMode`: permission mode passed to the app server (defaults to `never`).
- `env`: extra environment variables for the child process.
- `disposeGraceMs`: graceful shutdown timeout in milliseconds.
