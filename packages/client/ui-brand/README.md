# `@musepi/client-ui-brand`

Brand surfaces as plugin contributions: the dot-matrix welcome backdrop.

## What this package owns

- `index.ts` — the Cordis plugin. It registers one contribution into the `conversation.hero.frame` seat and declares the surfaces it compiles.
- `hero-frame.tsx` — the seat occupant. It paints the backdrop and renders the host's children untouched, so the contribution adds no box and the hero keeps its own flex layout. Dropping `children` would blank the whole welcome surface.
- `welcome-backdrop.tsx` — the backdrop itself: the dot-matrix mark, plus the preference read and change subscription that repaint it when the setting toggles.

## Why the backdrop lives here

It used to sit in `apps/desktop/src/lib/`. A plugin that imports app internals cannot leave the app: it cannot be versioned, tested, or reused by another host. This module imports only `@musepi/client-core` and React, so it travels with the plugin that owns it. That is the rule for promoting a plugin out of `apps/desktop/src/plugins/` — **absorb the host modules it needs, or move them to a shared package first; never import `apps/desktop` from a package**.

## Seats

| Slot | Occupants | Contract |
| --- | --- | --- |
| `conversation.hero.frame` | one (hoc wrapper) | Owns the layer behind the hero content; must render `children` |

## Fallback

Disabling this plugin, or a compile failure, leaves the host's own welcome backdrop in place, so the welcome never loses its background.

## Verification

The plugin build discovers this package by the `musepi` block in `package.json` — the same declaration the app's in-tree plugins use. `bun run --cwd=apps/desktop build:plugins` must list its artifact, and the welcome page must paint the dot matrix.
