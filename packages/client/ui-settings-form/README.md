# `@musepi/client-ui-settings-form`

The schema-driven settings form and its controls, shared by every settings page.

## What this package owns

- `schema.tsx` — `SchemaTabSection`: fetch a settings schema for some tabs, render it,
  write back. This is what a settings page imports.
- `SchemaSettings.tsx` — the form itself: one row per schema item, from a toggle to an
  ordered list editor.
- `LadderSlider.tsx`, `RollingNumber.tsx`, `ValueLists.tsx` — the controls.
- `LadderSliderBase.tsx` — the *thinking-level* slider, a different component from the
  settings ladder. Both are exported, under names that say which is which
  (`ThinkingLadderSlider` / `SettingsLadderSlider`), because they were once both called
  `LadderSlider` and a page picked the wrong one.
- `thinking-selector-shared.ts` — the level table and its labels.
- `dnd-axis.ts`, `ordered-options.ts`, `settings-events.ts`, `approval-rule-sample.ts` —
  the helpers the form and the shell both call.

## Why it is a package

Ten files, ~1,700 lines, one feature: render a settings schema. Nine plugin pages import
`SchemaTabSection` and nothing in the tree is desktop business logic — it is generic
form rendering.

The decisive detail is `settings-events.ts`. It is a **module-level event bus**: a page
writes a setting, the shell hears about it. Two copies would be two buses, and a write
from a plugin page would never reach the shell's listeners. That makes it shared
identity, not a helper, and the whole form travels with it.

`thinking-selector-shared.ts` proved the same rule the hard way: while an app copy and a
package copy existed, the desktop selector passed a value typed by one into a control
typed by the other and TypeScript refused it. One definition, one type.

## The rule this follows

**A plugin may not import `apps/desktop`.** When several plugins need the same form, the
form is a package. dsh composes the equivalent props from declared shares
(`PropsRuntime` + `PropsRenderSlots`) instead of handing a page the host's whole
interface; the package boundary gives the same guarantee here — a page depends on the
form, not on the app that renders it.

## Verification

`apps/desktop` and this package typecheck at zero errors; `build:plugins` 43 artifacts;
`plugin-locale-coverage` + `ui-seat-contracts` 6/6. Every settings page renders its rows
and a write reaches the shell (the shared bus), and the two ladder sliders are distinct
exports so a page cannot pick the wrong one by name.
