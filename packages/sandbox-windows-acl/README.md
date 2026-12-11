# `@musepi/sandbox-windows-acl`

The Windows sandbox backend: a restricted token plus per-workspace ACL grants.

## What this package owns

- `index.ts` — `AclSandbox`: builds the restricted token, provisions the workspace ACE once
  per workspace, grants a private temp directory per session, and spawns confined children.
  Nothing happens until `init()`; `dispose()` revokes the temp grants and leaves the
  workspace grant standing by design (it is the cross-session reuse cache, matching
  upstream DSH). Grants are journaled so residue can be reclaimed manually with
  `musepi sandbox doctor`; `grantWrite` refuses overly broad roots (fewer than
  three segments below the drive).
- `workspace-sid.ts` — the two identities: the workspace SID derived from the canonical
  workspace path (so two sessions in one workspace share an ACE) and the per-directory temp
  SID (so one session cannot write into another's temp space).
- `grant.ts`, `token.ts`, `spawn.ts`, `path-boundary.ts`, `runner.ts` — the pieces above.
- `abi.ts` / `win32-abi.ts` — no; those live in `@musepi/win32-process`. This package
  uses that layer rather than re-declaring Win32.

## Why it is a package

It is the largest rung (about 2,000 lines) and the only one that cannot be verified by
reading arguments: its correctness is "did the OS refuse the write". Separating it means the
other backends compile and run on hosts where this one cannot even load.

The enforcement is honestly **partial**, and the contract says so: NTFS hard links alias one
file object across paths, reads stay unconfined, and a tree another AppContainer tool has
ACL'd with a package SID is not readable by the Low-integrity child.

## Verification

`test/acl.test.ts` on Windows: construction refusals (read-only rejects write SIDs,
workspace-write demands one, a missing directory is refused), SID stability per path, and —
the decisive case — **a confined child cannot write outside its allowed directory**, with
the OS refusing and the file absent. Skipped off `win32` rather than mocked.
