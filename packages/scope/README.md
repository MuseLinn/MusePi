# `@musepi/scope`

A scoped-context primitive: mint a Cordis context that tags its registrations with an opaque
identity, and route events within that identity.

Ported from dsh's `@deepseek-ai/dsh-scope` (MIT). The port is deliberate — see "Why a port"
below — and the only changes are the package name and this tree's test runner.

## What this package owns

- `createScope(ctx, key)` — opens a Cordis fiber and extends its context with a scope tag.
  **A scope is a fiber**: disposing the scope is disposing the fiber, and everything the
  scope registered goes with it.
- `scopeOf(ctx)` — the nearest scope tag a context inherited, or `undefined` when unscoped.
- `scopeTarget(subject, key)` — an opaque, routing-only receiver that admits untagged
  listeners globally and tagged listeners for a matching key **or any ancestor**. Events flow
  up the chain, never down: one standing composition observes every agent composed under it,
  while an agent never sees its siblings.
- `bindScopeParent` / `scopeParentOf` / `scopeChainOf` — the parent link, cycle-checked.
- `NamedEntries`, `AnonymousEntries`, `ScopedLayers` — the tables behind registration views
  and per-scope layers.

## Why a port, and not a dependency

Cordis gives every plugin a context, but it has no notion of "this session's registrations"
versus "that session's". dsh answers that with this package, and so must any host that
composes more than one session under one application.

The alternative — a hand-written `Map` keyed by session id — is what this host had, and it is
provably weaker: a map has no lifecycle, so nothing is disposed when a session ends, and no
parent chain, so a subagent cannot inherit its parent's registrations while staying invisible
to its siblings.

**A scope is a fiber, and that is the whole design.** It is why lifecycle is not a separate
concern here: the fiber's disposal is the scope's disposal.

## Verification

dsh's own tests run unchanged: **21 pass / 0 fail**. Only `expectTypeOf` (a vitest export
with no `bun:test` equivalent) became a compile-time assertion — assigning the carrier to its
declared type fails to compile if the two ever diverge, which is the same guarantee.
