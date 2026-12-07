# `@musepi/client-ui-settings-migration`

The data-migration settings page: export an archive prompt, import from another
install.

## What this package owns

- `index.ts` — the Cordis plugin; registers the settings page.
- `page.tsx` — the page. Copying the archive prompt and the restore prompt into a
  session is the whole workflow: the daemon's agent has file tools, so packing and
  unpacking run as a prompted step rather than as an opaque background job.
- `locale/{zh-CN,en-US}.json` — the display name and description in the plugin list.

## Why it is a package

It is the first plugin that needed **no host imports at all**, which makes it the
proof of the dependency-inversion strategy rather than a happy accident:

1. its props were narrowed from the host's `SlotComponentProps` (22 members) to the
   single `rpc` field it reads;
2. that field's type, `RpcClient`, moved to `@musepi/client-core` so the plugin does
   not reach into `apps/desktop` for a type;
3. with both done, its whole import list is `react` and `@musepi/client-core`.

## The rule this follows

**A plugin may not import `apps/desktop`.** When it needs a host module, ask how many
consumers the module has: more than one means the module moves to a shared package and
the plugin depends on that; a single consumer means absorb it. A type-only dependency
counts — reaching for one member of a host interface drags the whole interface in.

## Verification

`bun run --cwd=apps/desktop build:plugins` lists
`packages/client/ui-settings-migration/index.ts` in its manifest (43 artifacts, one
moved rather than added), and the settings page renders with its copy buttons working.
