# `@musepi/pi-sandbox`

The process-sandbox contract: modes, policy types, and the provider seam every enforcing
backend implements.

## What this package owns

- `index.ts` — `SandboxMode` (`read-only` / `workspace-write` / `danger-full-access`),
  `SandboxPolicy`, the abstract `SandboxProvider`, `SandboxUnavailableError`, and the
  failure-classification helpers a consumer uses to tell "the runner refused" from "the
  command failed".
- `roots.ts` — what a policy's writable roots ARE once canonicalised, plus
  `SandboxInvalidRootError`. A boundary computed from a path that does not exist is not a
  boundary, so this checks.
- `escalation.ts` — the vocabulary for "the call was denied, may I have one level more":
  which targets may be asked for, and what the request looks like.
- `vendor/` — the few shared helpers all five sandbox packages speak (`HarnessError`,
  `SessionId`, lazy loading, the confined-child control literals).

## Why it is a package

It is the part the other four agree on. A backend depends on this and nothing else from
the family; a consumer depends on this and picks a backend at runtime. Without the split,
"which layer does this file belong to" is answered by reading imports.

`SandboxProvider` is a Cordis service (`ctx.sandbox`), which is how dsh composes it and how
this host composes its other capabilities — one provider per host, chosen by platform.

## Verification

Types only; the behaviour lives in the backends. `@musepi/pi-sandbox-policy` tests the
resolution rule, `@musepi/pi-sandbox-local` the platform profiles, and
`@musepi/pi-sandbox-windows-acl` the real confinement on Windows.
