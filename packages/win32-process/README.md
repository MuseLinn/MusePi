# `@musepi/pi-win32-process`

Win32 process control over koffi FFI: restricted tokens, SID construction, and confined
child spawn.

## What this package owns

- `ffi.ts` / `koffi.ts` — the koffi bindings and their lazy loading, so a non-Windows host
  never touches a DLL.
- `token.ts` — the restricted token: `CreateRestrictedToken` with a restricting SID list,
  which is what makes a child unable to write where the token does not name.
- `acl.ts` — per-workspace ACL grants (the ACEs that allow writes under a directory).
- `spawn.ts` / `control-stdio.ts` — starting a child under that token and the channel it
  uses to report back.
- `abi.ts` / `win32-abi.ts` — the raw Win32 structures, declared once.

## Why it is a package

It is the only part of the sandbox that talks to the operating system through FFI, and it
has no opinion about *policy* — it takes a token and spawns a process. Keeping it separate
means the policy and provider layers stay free of Win32 detail, and a host that never runs
this backend never loads the bindings.

`koffi` rather than a compiled addon is deliberate: a native `.node` would need a build per
architecture per platform, which is exactly the distribution problem `pi-natives` already
has. FFI reaches the same APIs from one artifact.

## Verification

`test/` in `@musepi/pi-sandbox-windows-acl` drives this layer end to end on Windows: a
confined child tries to write outside its allowed directory and the OS refuses. Those cases
skip off `win32` rather than mocking — a mocked restricted token would prove nothing about
whether the host can produce a real one.
