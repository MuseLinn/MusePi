# OpenCode Subagent

Runs the native OpenCode CLI through the existing `task` tool without relaxing non-interactive permissions.

## Key Capabilities

- **Subagent Provider** (`opencode` by default): registers via `ctx.subagents.register` and invokes `opencode run --format json`. Non-interactive permission requests remain denied.
- **Executable Probe**: registers an RPC probe for checking local `opencode` CLI availability.

## Configuration

- `providerName`: registered subagent name (defaults to `opencode`).
- `executable`: optional path override for the `opencode` binary.
- `model`: optional model identifier passed via `--model`.
- `env`: extra environment variables for the child process.
- `disposeGraceMs`: graceful shutdown timeout in milliseconds.
