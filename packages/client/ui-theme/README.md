# `@musepi/client-ui-theme`

The renderer-side theme bundle: the scrollbar skin catalog, its CSS recipes, and the
appearance settings card.

## What this package owns

- `index.ts` — the Cordis plugin; registers the appearance card.
- `skins.ts` — the scrollbar skin catalog and the registry the overlay reads. It is a
  host-module contract entry (`scrollbar-skins`), so the compiler resolves a plugin's
  import to THIS instance rather than bundling a copy.
- `skins.css` — the skin recipes. The app shell imports this stylesheet, so a skin
  added here reaches the overlay without a second registration path.
- `settings.tsx` — the appearance card.
- `skills/theme/` — the built-in `theme` skill (`SKILL.md` + standalone `scripts/validate-theme.ts`).
- `commands/theme.md` — the `/theme` slash command discovered by the `musepi-plugins` provider.
- `locale/{zh-CN,en-US}.json` — the display name and description in the plugin list.

## Why it is a package

`skins.ts` is shared mutable state: the appearance picker writes the catalog, and every
scroll overlay reads it. Two copies would be two catalogs — a skin selected in settings
that the overlay never applies. That is why the module is in the host contract, and why
the package must be the one that owns it rather than the app.

`skins.css` travels with it for the same reason a component ships its own module: the
recipes and the catalog are one feature, and splitting them across a package boundary
is how a skin ends up listed but unstyled.

## The rule this follows

**A plugin may not import `apps/desktop`.** A module whose identity must be shared goes
into `EXTENSION_HOST_MODULES`; the package that owns it then publishes it, and the
contract entry names the bare specifier (`@musepi/client-ui-theme/skins`) rather than an
app-relative path.

## Verification

`bun run --cwd=apps/desktop build:plugins` lists `packages/client/ui-theme/index.ts`
(43 artifacts), the appearance card renders its skin picker, and selecting a skin
reaches the overlay through the one shared registry.
