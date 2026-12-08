# `@musepi/pi-sandbox-policy`

Resolves which sandbox policy one call runs under.

## What this package owns

- `resolve.ts` — `resolveSandboxPolicy(options, request)`, a pure function.

The rule, in order: an explicitly approved mode wins, then the session's own mode, then the
deployment default. The workspace root resolves the same way — the session's directory when
it has one, else the configured root, and a relative path is an error rather than a silent
join.

## Why it is a package

It is the answer to "what policy does this call get", and it is separable from both the
contract and the backends. dsh's version of this package also registers a session
projection and injects a system-prompt section; those are host plumbing, not the rule, and
this host does them differently. Keeping the rule alone means it can be tested as a
function — no daemon, no session, no Cordis.

What is deliberately NOT here: escalation bookkeeping (the contract package owns the
vocabulary), and anything that reads session state (the caller passes the facts).

## Verification

`test/resolve.test.ts`, 11 checks: the precedence order, the directory fallback, the
relative-path refusal, and that read-only grants nothing whatever the roots say.
