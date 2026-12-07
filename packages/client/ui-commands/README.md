# `@musepi/client-ui-commands`

The slash-command catalog: every `/` command and skill, grouped by category.

## What this package owns

- `index.ts` — the Cordis plugin; registers the settings page.
- `page.tsx` — the catalog. It reads the daemon's builtin registry and the skill
  list through `rpc`, groups them, and offers a search field.
- `locale/{zh-CN,en-US}.json` — the display name and description in the plugin list.

## Why it is a package

Its import list is `react` and `@musepi/client-core` — nothing from `apps/desktop`.
That was not true before the props were narrowed: the page took the host's
`SlotComponentProps` (22 members) to reach one field, `rpc`, and the type of that field
lived in the app. Narrowing the props and moving `RpcClient` into `client-core` removed
the last reason for the plugin to be inside the app.

## The rule this follows

**A plugin may not import `apps/desktop`.** A type-only import counts: reaching for one
member of a host interface drags the whole interface in, which is what kept 29 plugins
in the app tree.

## Verification

`bun run --cwd=apps/desktop build:plugins` lists
`packages/client/ui-commands/index.ts` in its manifest (43 artifacts, one moved rather
than added), and the page renders its categories and search.
