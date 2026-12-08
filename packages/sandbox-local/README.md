# `@musepi/pi-sandbox-local`

The local backends: bwrap and Landlock on Linux, Seatbelt on macOS, the ACL runner on
Windows.

## What this package owns

- `profiles.ts` — the three profile builders. Each turns a policy into the argv or profile
  text its platform's runner takes, and each is a pure function of the policy.
- `index.ts` — the provider: picks a platform runner chain (Linux prefers `bwrap`, falling
  back to Landlock; macOS has Seatbelt only), probes a candidate once, and reports each
  wrap's enforcement plus how to classify a runner failure.
- Platform runners, one per entry in the chain, each implementing the contract's
  `confine()`.

## Why it is a package

It is the only layer that knows platform mechanics, and the profile builders are the part
worth testing in isolation: a profile that is well-formed but grants nothing confides
nothing while looking like it does. As pure functions they can be asserted directly, on any
host, without spawning a process.

Linux relies on `bwrap` being present, which is what dsh and OpenMausBot both do. When it is
not, the Landlock launcher from `@deepseek-ai/node-addon-system` is the fallback; when
neither is usable the provider fails closed rather than running unconfined.

## Verification

`test/profiles.test.ts`, 9 checks: each mode produces different argv, `read-only` grants no
write root, `workspace-write` names its workspace, and extra roots appear alongside it.
