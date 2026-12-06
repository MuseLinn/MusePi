# `@musepi/client-ui-seasonal-touches`

Seasonal composer skins: interactive snow, sakura, fireflies and autumn leaves.

## What this package owns

- `index.ts` — the Cordis plugin. Registers the seasonal settings card into `settings.item.appearance.seasonal`.
- `settings.tsx` — the card: one enable switch, and the season picker while it is on.
- `locale/{zh-CN,en-US}.json` — the display name and description in the plugin list.

## Where the behaviour lives

Not here. The state, the season resolution and the subscription are
`seasonalTouches` in `@musepi/client-ui-primitives`, because the module has five
consumers — the composer frame and the mock preview among them — and a shared
module does not belong inside one plugin. This package contributes the settings
card and depends on that package for everything else.

## Why it is a package

It started as a folder in `apps/desktop/src/plugins/`. Moving it out required
first moving `lib/seasonal-touches.ts` to the primitives package: with the plugin
still importing it from the app, the plugin could not leave.

## The rule this follows

**A plugin may not import `apps/desktop`.** When a plugin needs a host module,
check how many consumers the module has — more than one means it moves to a shared
package, and the plugin depends on that.

## Verification

`bun run --cwd=apps/desktop build:plugins` must list
`packages/client/ui-seasonal-touches/index.ts`, and the composer must show the
season's decoration while the setting is on.
