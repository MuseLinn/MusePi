# Claude Code Subagent

Runs the native Claude Code CLI as an external subagent through the existing `task` tool.

## Key Capabilities

- **Subagent Provider** (`claude-code` by default): registers via `ctx.subagents.register` and invokes `claude -p --output-format stream-json --verbose`.
- **Executable Probe**: registers an RPC probe for checking local `claude` CLI availability.

## Configuration

- `providerName`: registered subagent name (defaults to `claude-code`).
- `executable`: optional path override for the `claude` binary.
- `model`: optional model identifier passed via `--model`.
- `permissionMode`: CLI `--permission-mode` value (defaults to `dontAsk`).
- `env`: extra environment variables for the child process.
- `disposeGraceMs`: graceful shutdown timeout in milliseconds.
