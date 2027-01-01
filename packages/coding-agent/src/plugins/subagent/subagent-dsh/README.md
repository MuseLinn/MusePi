# DeepSeek Harness Subagent

Runs the DeepSeek Harness (`dsh`) CLI in headless JSON mode through the existing `task` tool without relaxing non-interactive permissions.

## Key Capabilities

- **Subagent Provider** (`dsh` by default): registers via `ctx.subagents.register` and invokes `dsh --profile headless --json --approval-policy never`.
- **Executable Probe**: registers an RPC probe for checking local `dsh` CLI availability.

## Configuration

- `providerName`: registered subagent name (defaults to `dsh`).
- `executable`: optional path override for the `dsh` binary.
- `permissionMode`: optional permission preset passed via `--permission-mode`.
- `env`: extra environment variables for the child process.
- `disposeGraceMs`: graceful shutdown timeout in milliseconds.
