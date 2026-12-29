# Process Sandbox

Wraps a command's argv so it runs inside an OS-level file-effect boundary (`bwrap`, Landlock, Seatbelt, or Windows ACL).

## Key Capabilities

- **Cordis Service** (`sandbox`): publishes the `sandbox` service (`provide: ["sandbox"]`) so consumers can confine command execution or query whether OS sandboxing is available without coupling to platform backends.
- **Lazy Backend Selection**: selects the platform runner lazily on first `confine()`.

## Configuration

Optional service config keys include `runnerCommand`, `runnerFailureSignatures`, and `probeTimeoutMs` for overriding the default platform runner chain.
