# `@musepi/client-session-info`

The session info card's three sections — plugins, subagents, resources — each an
independently switchable component.

## What this package owns

- `index.ts` — the Cordis plugin.
- `plugins/`, `agents/`, `resources/` — one section each, with its own `entry.ts`. The
  manifest lists them as `components[]`, so each is a separate mount unit: a section can
  be enabled, disabled or reloaded without touching the others.
- `resources/ui/` — the resource readout rendering and its stylesheet.
- `locale/` — the display copy.

## Why it is a package

Two of its sections render the host's session-info projection, and that projection is
now `SessionInfoSlotData` in `@musepi/client-ui-slots` — contract, not implementation.
Before that type moved, each section imported the desktop slot host to name the data it
renders, which is the coupling that kept 29 plugins inside the app.

`resources/ui/resource-rows.ts` stays here: it is the section's own rendering of the
sample it is given, not shared contract.

## The rule this follows

**A plugin may not import `apps/desktop`** — including for a type. A shape that crosses
the slot boundary belongs in the slot contract package; the plugin then depends on the
contract rather than on the app that happens to produce it.

## Verification

`build:plugins` compiles the three component entries, each section toggles
independently in the card, and the resource readout renders its samples.
