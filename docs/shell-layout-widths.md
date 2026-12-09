---
layout: default
title: Shell layout widths
status: reference
summary: The single source for every width the shell styles and reasons about, the generated stylesheet, the threshold formulas, and the test loader.
scope:
  - packages/client-core/src/lib/layout-metrics.ts
  - packages/client-core/src/lib/responsive-shell.ts
  - packages/client-core/src/styles/generated/layout-tokens.css
  - apps/desktop/src/lib/sidebar-drawer.ts
  - apps/desktop/test/style-fixtures.ts
---

# Shell layout widths — one source

English | [中文](shell-layout-widths.zh-CN.md)

Every width the shell both **styles** and **reasons about** is declared once, in
`packages/client-core/src/lib/layout-metrics.ts`:

| Constant | Used by |
| --- | --- |
| `RAIL_WIDTH_PX`, `RAIL_WIDTH_WIDE_PX` | `.gui-rail` width; the chat header spacer; the drawer threshold |
| `PANEL_RAIL_WIDTH_PX` | `.gui-right-rail`; the drawer and dock thresholds |
| `CARD_GUTTER_PX` | `--gui-card-gutter`; every card's margin; both thresholds |
| `SIDEBAR_WIDTH_DEFAULT_PX`, `…_MIN_…`, `…_MAX_…` | the sidebar's persisted width, its grip range, the drawer threshold |
| `PANEL_WIDTH_PX`, `PANEL_WIDTH_MIN_PX`, `PANEL_WIDTH_MAX_PX` | the docked panel, its drag floor, its drag ceiling |
| `MIN_CHAT_WIDTH_PX` | the panel's width budget; the drawer threshold |
| `HEADER_HEIGHT_PX` | `--gui-header-h`; the cards' top offset |

## Why a module and a generated stylesheet

A media query's length cannot come from a CSS custom property — the browser
accepts only a literal there — so the breakpoints cannot live in CSS. They live
in the same module, and the stylesheet is derived instead:

```
packages/client-core/src/lib/layout-metrics.ts   ← the only source
        │
        ├─ bun run gen:layout-tokens
        │       → packages/client-core/src/styles/generated/layout-tokens.css
        │         (:root { --gui-rail-w: 52px; … }) imported by both entries
        │
        ├─ sidebar-drawer.ts, panel-width.ts, session-info-card.tsx, app.tsx
        │         import the constants directly
        │
        └─ responsive-shell.ts assembles its media queries from them
```

`scripts/check-layout-tokens.ts` (in `check:tools`) fails when the generated
stylesheet is stale, or when `responsive-shell.ts` carries a hand-typed
breakpoint instead of the constants.

## Thresholds, not breakpoints

The shell does not fold at a fixed window width. `sidebarDrawerThreshold()` adds
the widths the column actually needs — rail, sidebar, the minimum readable chat
column, the panel rail, three gutters, plus the panel's floor when it is docked
— so a docked panel moves the fold from 696px to 956px without any new rule.

The only fixed breakpoints are the peer shell's device classes
(`SHELL_COMPACT_MAX_PX` / `SHELL_MEDIUM_MAX_PX`), which answer "is this a
phone-shaped shell" rather than "is there room for content".

## Tests that mount stylesheets

A test that loads one app sheet must also load the generated block, or a
`calc()` over a layout token resolves to an empty operand. Use
`apps/desktop/test/style-fixtures.ts` (`mountAppStyles`, `CASCADE_WITH_TOKENS`)
rather than assembling a sheet list by hand.
