# `@musepi/client-ui-settings-shortcuts`

The keyboard shortcut editor: rebind an action, see conflicts, reset.

## What this package owns

- `index.ts` — the Cordis plugin. Registers its settings page and declares the surfaces it compiles.
- `page.tsx` — the editor. One row per action, capture-the-next-press rebinding, and conflict reporting that names the action already holding the key.
- `locale/{zh-CN,en-US}.json` — the display name and description shown in the plugin list.

## Why it is a package

It started as a folder in `apps/desktop/src/plugins/`. A folder cannot be versioned, tested or reused on its own, and its imports reach back into the application — so the plugin could not move without first moving what it depended on:

1. `lib/shortcuts.ts` (platform-aware labels) → `@musepi/client-ui-primitives`, with the platform **injected** rather than read from the Electron bridge.
2. `lib/shortcut-registry.ts` (the action registry and its stored overrides) → the same package, because it has eight consumers and a plugin is not one of them by right.

With both in the shared package, this plugin has no host-relative imports and can live here.

## The rule this follows

**A plugin may not import `apps/desktop`.** When one entry needs a host module, ask first who else uses it: if the answer is more than one consumer, the module belongs in a shared package and the plugin depends on that; if the answer is truly this plugin alone, absorb it. Never leave the package reaching back into the app.

## Verification

`bun run --cwd=apps/desktop build:plugins` must list
`packages/client/ui-settings-shortcuts/index.ts` in its manifest, and the settings
page must render with every shortcut labelled for the host's platform.
